import type { JudgeReport } from './types.js';

export type CrossProbeSeverity = 'error' | 'warn' | 'info' | 'success';
export type CrossProbeDocKind = 'auto' | 'sch' | 'pcb';

export interface CanvasMarkerInput {
  /** Coordinate in millimetres (auto-converted to PCB mil: mm / 0.0254). */
  xMm?: number;
  yMm?: number;
  radiusMm?: number;
  /** Raw JLCEDA canvas coordinate (mil on PCB, 0.01 inch on Schematic). */
  xRaw?: number;
  yRaw?: number;
  radiusRaw?: number;
  label?: string;
}

export interface CanvasCircleMarker {
  type: 'circle';
  x: number;
  y: number;
  r: number;
}

export interface IndicatorMarkerColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface CrossProbeTarget {
  components?: string[];
  pins?: string[];
  nets?: string[];
  markers?: CanvasMarkerInput[];
  severity?: CrossProbeSeverity;
  message?: string;
  clearMarkers?: boolean;
  docKind?: CrossProbeDocKind;
  zoom?: boolean;
  /** Optional bottom panel tab to open alongside toast (drcResult | schDrcResult | log). */
  bottomPanel?: 'drcResult' | 'schDrcResult' | 'log';
}

export interface ExtractedReportTargets {
  target: CrossProbeTarget;
  findingCount: number;
  designatorsFound: string[];
  netsFound: string[];
  markersCount: number;
}

export function mmToPcbMil(mm: number): number {
  return Math.round((mm / 0.0254) * 100) / 100;
}

export function severityToMarkerColor(severity: CrossProbeSeverity = 'error'): IndicatorMarkerColor {
  switch (severity) {
    case 'error':
      return { r: 220, g: 38, b: 38, alpha: 255 };
    case 'warn':
      return { r: 217, g: 119, b: 6, alpha: 255 };
    case 'success':
      return { r: 22, g: 163, b: 74, alpha: 255 };
    default:
      return { r: 2, g: 132, b: 199, alpha: 255 };
  }
}

export function convertMarkerToCanvasCircle(
  marker: CanvasMarkerInput,
  docKind: CrossProbeDocKind = 'auto',
): CanvasCircleMarker | null {
  if (typeof marker.xRaw === 'number' && typeof marker.yRaw === 'number') {
    const defaultR = docKind === 'sch' ? 60 : 120;
    const r =
      typeof marker.radiusRaw === 'number' && marker.radiusRaw > 0
        ? Math.round(marker.radiusRaw * 100) / 100
        : defaultR;
    return {
      type: 'circle',
      x: Math.round(marker.xRaw * 100) / 100,
      y: Math.round(marker.yRaw * 100) / 100,
      r,
    };
  }
  if (typeof marker.xMm === 'number' && typeof marker.yMm === 'number') {
    const r =
      typeof marker.radiusMm === 'number' && marker.radiusMm > 0
        ? mmToPcbMil(marker.radiusMm)
        : 120;
    return {
      type: 'circle',
      x: mmToPcbMil(marker.xMm),
      y: mmToPcbMil(marker.yMm),
      r,
    };
  }
  return null;
}

const DESIGNATOR_TOKEN_RE = /\b(?:R|C|L|U|D|Q|J|P|F|Y|SW|LED|TP|FB|VR|IC|CN|CON)\d{1,3}\b/g;
const NET_TOKEN_RE = /\b(?:VDD[A-Z0-9_]*|VCC[A-Z0-9_]*|GND[A-Z0-9_]*|I2C_[A-Z0-9_]+|SPI_[A-Z0-9_]+|USB_[A-Z0-9_]+|VBUS|VOUT|SDA|SCL|DP|DM|TXD|RXD|SWDIO|SWCLK)\b/g;
const COORD_MM_RE = /\((-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\)\s*mm/gi;

/**
 * Pure extractor: turns any JudgeReport's FAIL/WARN findings into a ready-to-execute
 * native JLCEDA Pro CrossProbeTarget (designators, nets, and mm->mil indicator circles).
 */
export function extractCrossProbeTargetsFromReport(report: JudgeReport): ExtractedReportTargets {
  const designators = new Set<string>();
  const nets = new Set<string>();
  const markers: CanvasMarkerInput[] = [];
  let findingCount = 0;
  let hasError = false;
  let hasPcbSignal = false;

  for (const layer of report.layers) {
    for (const f of layer.findings) {
      if (f.severity !== 'error' && f.severity !== 'warn') continue;
      findingCount++;
      if (f.severity === 'error') hasError = true;
      const text = `${f.code} ${f.message}`;
      if (/pcb|trace|track|pad|silkscreen|outline|via|pour|impedance|clearance|ratline/i.test(text)) {
        hasPcbSignal = true;
      }
      for (const m of text.matchAll(DESIGNATOR_TOKEN_RE)) {
        const tok = m[0];
        if (!/^L[1-5]$/.test(tok) && !/^P[12]$/.test(tok)) {
          designators.add(tok);
        }
      }
      for (const m of text.matchAll(NET_TOKEN_RE)) {
        nets.add(m[0]);
      }
      for (const m of text.matchAll(COORD_MM_RE)) {
        const xMm = Number(m[1]);
        const yMm = Number(m[2]);
        if (Number.isFinite(xMm) && Number.isFinite(yMm)) {
          markers.push({ xMm, yMm, radiusMm: 3.0, label: f.code });
        }
      }
    }
  }

  const designatorsFound = [...designators].slice(0, 16);
  const netsFound = [...nets].slice(0, 8);
  const cappedMarkers = markers.slice(0, 16);
  const severity: CrossProbeSeverity = hasError ? 'error' : findingCount > 0 ? 'warn' : 'success';
  const summaryParts: string[] = [];
  if (designatorsFound.length > 0) summaryParts.push(`器件: ${designatorsFound.slice(0, 5).join(', ')}`);
  if (netsFound.length > 0) summaryParts.push(`网络: ${netsFound.slice(0, 3).join(', ')}`);
  if (cappedMarkers.length > 0) summaryParts.push(`坐标标记: ${cappedMarkers.length} 处`);

  return {
    target: {
      components: designatorsFound,
      nets: netsFound,
      markers: cappedMarkers,
      severity,
      docKind: hasPcbSignal ? 'pcb' : 'auto',
      zoom: true,
      bottomPanel: hasError ? (hasPcbSignal ? 'drcResult' : 'schDrcResult') : undefined,
      message:
        findingCount > 0
          ? `EDA-Bench 定位 ${findingCount} 项发现${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}`
          : 'EDA-Bench: 全部检查通过，无缺陷需要定位',
    },
    findingCount,
    designatorsFound,
    netsFound,
    markersCount: cappedMarkers.length,
  };
}

/**
 * Generates an official JLCEDA Pro V4.1.148+ invoke script for live bidirectional
 * cross-probing, net highlighting, canvas indicator markers, zoom-to-selection, and native toast.
 */
export function buildCrossProbeInvokeScript(target: CrossProbeTarget): string {
  const docKind: CrossProbeDocKind = target.docKind ?? 'auto';
  const components = (target.components ?? []).map((s) => s.trim()).filter(Boolean);
  const pins = (target.pins ?? []).map((s) => s.trim()).filter(Boolean);
  const nets = (target.nets ?? []).map((s) => s.trim()).filter(Boolean);
  const circles = (target.markers ?? [])
    .map((m) => convertMarkerToCanvasCircle(m, docKind))
    .filter((c): c is CanvasCircleMarker => c !== null);
  const color = severityToMarkerColor(target.severity ?? 'error');
  const payload = {
    clearMarkers: target.clearMarkers === true,
    docKind,
    components,
    pins,
    nets,
    circles,
    color,
    zoom: target.zoom !== false,
    toastType: target.severity ?? (target.clearMarkers ? 'info' : 'warn'),
    message:
      target.message ??
      (target.clearMarkers
        ? 'EDA-Bench: 已清除画布指示标记与高亮'
        : `EDA-Bench 定位: ${[...components, ...pins, ...nets].slice(0, 6).join(', ') || `${circles.length} 处坐标`}`),
    bottomPanel: target.bottomPanel,
  };

  return `return await (async () => {
  const cfg = ${JSON.stringify(payload)};
  const warnings = [];
  const res = {
    ok: true,
    mode: cfg.clearMarkers ? 'clear' : 'locate',
    tabId: null,
    crossProbedSch: false,
    crossProbedPcb: false,
    highlightedNets: [],
    markersPlaced: 0,
    markersCleared: false,
    zoomed: false,
    toastShown: false,
    warnings,
  };

  const tryOpenPreferredTab = async () => {
    try {
      let cur = null;
      for (let i = 0; i < 24; i++) {
        cur = await eda.dmt_Project?.getCurrentProjectInfo?.().catch(() => null);
        if (cur && cur.uuid) break;
        await new Promise((r) =>
          eda.sys_Timer?.setTimeoutTimer
            ? eda.sys_Timer.setTimeoutTimer('wait-loc-' + Math.random(), 500, r)
            : setTimeout(r, 500),
        );
      }
      if (cur && cur.uuid && eda.dmt_Project?.waitForReady) {
        await eda.dmt_Project.waitForReady(cur.uuid, 60000);
      }
      if (cfg.docKind === 'pcb' || (cfg.docKind === 'auto' && cfg.circles.length > 0)) {
        const pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
        if (Array.isArray(pcbs) && pcbs[0]?.uuid) {
          const tid = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
          if (tid) await eda.dmt_EditorControl.waitForDocumentReady?.(tid, 30000);
          return tid;
        }
      }
      const schList = await eda.dmt_Schematic.getAllSchematicsInfo().catch(() => []);
      const pages = (Array.isArray(schList) ? schList : []).flatMap((s) => (Array.isArray(s.page) ? s.page : []));
      if (pages[0]?.uuid) {
        const tid = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
        if (tid) await eda.dmt_EditorControl.waitForDocumentReady?.(tid, 30000);
        return tid;
      }
    } catch (e) {
      warnings.push('tab_open:' + String(e));
    }
    return undefined;
  };

  const tabId = await tryOpenPreferredTab();
  if (tabId) res.tabId = tabId;

  if (cfg.clearMarkers) {
    try {
      res.markersCleared = Boolean(await eda.dmt_EditorControl.removeIndicatorMarkers(tabId));
    } catch (e) {
      warnings.push('removeIndicatorMarkers:' + String(e));
    }
    try { eda.sch_SelectControl?.clearSelected?.(); } catch {}
    try { await eda.pcb_SelectControl?.clearSelected?.(); } catch {}
    try { await eda.pcb_Net?.unhighlightAllNets?.(); } catch {}
    try {
      eda.sys_Message?.showToastMessage?.(cfg.message, 'info', 3);
      res.toastShown = true;
    } catch {}
    return res;
  }

  const compsArg = cfg.components.length > 0 ? cfg.components : undefined;
  const pinsArg = cfg.pins.length > 0 ? cfg.pins : undefined;
  const netsArg = cfg.nets.length > 0 ? cfg.nets : undefined;
  const hasSelection = Boolean(compsArg || pinsArg || netsArg);

  if (hasSelection) {
    if (cfg.docKind !== 'pcb') {
      try {
        res.crossProbedSch = Boolean(
          await eda.sch_SelectControl?.doCrossProbeSelect?.(compsArg, pinsArg, netsArg, true, true),
        );
      } catch (e) {
        warnings.push('sch_crossprobe:' + String(e));
      }
    }
    if (cfg.docKind !== 'sch') {
      try {
        res.crossProbedPcb = Boolean(
          await eda.pcb_SelectControl?.doCrossProbeSelect?.(compsArg, pinsArg, netsArg, true, true),
        );
      } catch (e) {
        warnings.push('pcb_crossprobe:' + String(e));
      }
    }
  }

  for (const net of cfg.nets) {
    try {
      const ok = await eda.pcb_Net?.highlightNet?.(net);
      if (ok) res.highlightedNets.push(net);
    } catch (e) {
      warnings.push('highlightNet:' + net + ':' + String(e));
    }
  }

  if (cfg.circles.length > 0) {
    try {
      await eda.dmt_EditorControl.removeIndicatorMarkers(tabId);
      const placed = await eda.dmt_EditorControl.generateIndicatorMarkers(
        cfg.circles,
        cfg.color,
        3,
        cfg.zoom,
        tabId,
      );
      if (placed) {
        res.markersPlaced = cfg.circles.length;
        if (cfg.zoom) res.zoomed = true;
      }
    } catch (e) {
      warnings.push('generateIndicatorMarkers:' + String(e));
    }
  } else if (cfg.zoom && (res.crossProbedSch || res.crossProbedPcb)) {
    try {
      const bounds = await eda.dmt_EditorControl.zoomToSelectedPrimitives(tabId);
      res.zoomed = Boolean(bounds);
    } catch (e) {
      warnings.push('zoomToSelectedPrimitives:' + String(e));
    }
  }

  try {
    eda.sys_Message?.showToastMessage?.(cfg.message, cfg.toastType, 5, cfg.bottomPanel);
    res.toastShown = true;
  } catch (e) {
    warnings.push('toast:' + String(e));
  }

  return res;
})()`;
}
