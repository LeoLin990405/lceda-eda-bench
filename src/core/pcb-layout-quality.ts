import { evaluateDeepPcbRules } from './pcb-deep-rules.js';
import {
  detectBodyCollisions,
  detectSilkscreenOnPads,
  parseEpcb2DeepGeometry,
  type DeepPcbGeometry,
} from './pcb-geometry-deep.js';
import type { PcbStackupSummary } from './pcb-stackup.js';
import type { LayerResult, PcbLayoutQualitySpec } from './types.js';

type Finding = LayerResult['findings'][number];

const MIL_TO_MM = 0.0254;
const POWER_NET_RE = /^(VDD|VCC|VBUS|VIN|VSYS|VBAT|3V3|5V|12V|24V|\+3V3|\+5V|PWR(?!_LED))/i;

export interface PcbComponentPlacement { id: string; designator: string; xMm: number; yMm: number; layerId: number; angle: number; }
export interface PcbViaMm { netName: string; xMm: number; yMm: number; holeMm: number; outerMm: number; }
export interface PcbNetRoutingStats {
  netName: string;
  segmentCount: number;
  minWidthMm: number;
  maxWidthMm: number;
  totalLengthMm: number;
  layersUsed: number[];
  viaCount: number;
  minViaHoleMm: number | null;
}
export interface ParsedPcbGeometry {
  components: PcbComponentPlacement[];
  componentsByDesignator: Record<string, PcbComponentPlacement>;
  tracksByNet: Record<string, PcbNetRoutingStats>;
  totalTrackSegments: number;
  totalVias: number;
  globalMinTrackWidthMm: number | null;
  globalMinViaHoleMm: number | null;
  boardOutlineMm: { widthMm: number; heightMm: number } | null;
  boardOutlineBoxMm?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  vias?: PcbViaMm[];
  deep: DeepPcbGeometry;
}
export interface PcbLayoutQualityResult {
  passed: boolean;
  rulesChecked: number;
  rulesFailed: number;
  findings: Finding[];
  summary: string;
  metrics: {
    pcbTrackSegments: number;
    pcbArcSegments: number;
    pcbPourCount: number;
    pcbViaCount: number;
    pcbGlobalMinTrackMm: number | null;
    pcbPowerMinTrackMm: number | null;
    pcbBodyCollisions: number;
    pcbSilkOnPadHits: number;
    pcbLayoutRulesChecked: number;
    pcbLayoutRulesFailed: number;
  };
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function parseBoardOutlineFromPoly(
  pathArr: unknown,
): { widthMm: number; heightMm: number; box: { minX: number; minY: number; maxX: number; maxY: number } } | null {
  if (!Array.isArray(pathArr)) return null;
  const nums = pathArr.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length < 6) return null;
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const [x, y] = [nums[i]!, nums[i + 1]!];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Number.isFinite(minX) && maxX > minX && maxY > minY
    ? {
        widthMm: round3((maxX - minX) * MIL_TO_MM),
        heightMm: round3((maxY - minY) * MIL_TO_MM),
        box: { minX: round3(minX * MIL_TO_MM), minY: round3(minY * MIL_TO_MM), maxX: round3(maxX * MIL_TO_MM), maxY: round3(maxY * MIL_TO_MM) },
      }
    : null;
}

/**
 * Pure parser for JLCEDA Pro `.epcb2` PCB geometry (SPEC-01 / INV-SDD-1).
 * Reads only the `DOCHEAD` (`docType === "PCB"`) section, converting mil units to mm.
 */
export function parseEpcb2Geometry(epcb2Text: string): ParsedPcbGeometry {
  const lines = epcb2Text.split(/\r?\n/);
  let currentDocType = '';

  const rawComponents = new Map<string, { id: string; x: number; y: number; layerId: number; angle: number }>();
  const designatorByParent = new Map<string, string>();
  const tracksAcc = new Map<
    string,
    {
      segmentCount: number;
      minWidthMm: number;
      maxWidthMm: number;
      totalLengthMm: number;
      layers: Set<number>;
      viaCount: number;
      minViaHoleMm: number | null;
    }
  >();

  let totalTrackSegments = 0;
  let totalVias = 0;
  const vias: PcbViaMm[] = [];
  let globalMinTrackWidthMm: number | null = null;
  let globalMinViaHoleMm: number | null = null;
  let boardOutlineMm: { widthMm: number; heightMm: number } | null = null;
  let boardOutlineBoxMm: { minX: number; minY: number; maxX: number; maxY: number } | null = null;

  const ensureNet = (netName: string) => {
    let entry = tracksAcc.get(netName);
    if (!entry) {
      entry = {
        segmentCount: 0,
        minWidthMm: Infinity,
        maxWidthMm: 0,
        totalLengthMm: 0,
        layers: new Set<number>(),
        viaCount: 0,
        minViaHoleMm: null,
      };
      tracksAcc.set(netName, entry);
    }
    return entry;
  };

  for (const line of lines) {
    const idx = line.indexOf('||');
    if (idx < 0) continue;
    let head: Record<string, unknown>;
    let body: Record<string, unknown>;
    try {
      head = JSON.parse(line.slice(0, idx)) as Record<string, unknown>;
      const rest = line.slice(idx + 2);
      const trimmed = rest.endsWith('|') ? rest.slice(0, -1) : rest;
      body = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
    } catch {
      continue;
    }

    const type = typeof head.type === 'string' ? head.type : '';
    if (type === 'DOCHEAD') {
      currentDocType = typeof body.docType === 'string' ? body.docType : '';
      continue;
    }
    if (currentDocType !== 'PCB') continue;

    if (type === 'COMPONENT' && typeof head.id === 'string') {
      rawComponents.set(head.id, {
        id: head.id,
        x: Number(body.x ?? 0),
        y: Number(body.y ?? 0),
        layerId: Number(body.layerId ?? 1),
        angle: Number(body.angle ?? 0),
      });
    } else if (type === 'ATTR' && body.key === 'Designator' && typeof body.parentId === 'string') {
      if (typeof body.value === 'string' && body.value.trim()) designatorByParent.set(body.parentId, body.value.trim());
    } else if (type === 'LINE') {
      const netName = typeof body.netName === 'string' ? body.netName.trim() : '';
      const widthMil = Number(body.width ?? 0);
      if (!netName || !Number.isFinite(widthMil) || widthMil <= 0) continue;
      const widthMm = round3(widthMil * MIL_TO_MM);
      const lenMm = Math.hypot((Number(body.endX ?? 0) - Number(body.startX ?? 0)) * MIL_TO_MM, (Number(body.endY ?? 0) - Number(body.startY ?? 0)) * MIL_TO_MM);
      const acc = ensureNet(netName);
      acc.segmentCount += 1;
      if (widthMm < acc.minWidthMm) acc.minWidthMm = widthMm;
      if (widthMm > acc.maxWidthMm) acc.maxWidthMm = widthMm;
      acc.totalLengthMm += lenMm;
      acc.layers.add(Number(body.layerId ?? 1));
      totalTrackSegments += 1;
      if (globalMinTrackWidthMm === null || widthMm < globalMinTrackWidthMm) globalMinTrackWidthMm = widthMm;
    } else if (type === 'VIA') {
      const netName = typeof body.netName === 'string' ? body.netName.trim() : '';
      const holeMil = Number(body.holeDiameter ?? 0);
      const holeMm = Number.isFinite(holeMil) && holeMil > 0 ? round3(holeMil * MIL_TO_MM) : null;
      const [cxMil, cyMil] = [Number(body.centerX ?? body.x), Number(body.centerY ?? body.y)];
      const outerMil = Number(body.viaDiameter ?? body.outerDiameter ?? body.diameter ?? 0);
      if (Number.isFinite(cxMil) && Number.isFinite(cyMil)) {
        const h = holeMm ?? 0;
        const outerMm = Number.isFinite(outerMil) && outerMil > 0 ? round3(outerMil * MIL_TO_MM) : h > 0 ? round3(h * 1.8) : 0.6;
        vias.push({ netName, xMm: round3(cxMil * MIL_TO_MM), yMm: round3(cyMil * MIL_TO_MM), holeMm: h, outerMm });
      }
      totalVias += 1;
      if (holeMm !== null && (globalMinViaHoleMm === null || holeMm < globalMinViaHoleMm)) globalMinViaHoleMm = holeMm;
      if (netName) {
        const acc = ensureNet(netName);
        acc.viaCount += 1;
        if (holeMm !== null && (acc.minViaHoleMm === null || holeMm < acc.minViaHoleMm)) acc.minViaHoleMm = holeMm;
      }
    } else if (type === 'POLY' && Number(body.layerId) === 11 && !boardOutlineMm) {
      const parsedOutline = parseBoardOutlineFromPoly(body.path);
      if (parsedOutline) {
        boardOutlineMm = { widthMm: parsedOutline.widthMm, heightMm: parsedOutline.heightMm };
        boardOutlineBoxMm = parsedOutline.box;
      }
    }
  }

  const components: PcbComponentPlacement[] = [];
  const componentsByDesignator: Record<string, PcbComponentPlacement> = {};
  for (const [id, c] of rawComponents) {
    const designator = designatorByParent.get(id) ?? id;
    const placed: PcbComponentPlacement = {
      id,
      designator,
      xMm: round3(c.x * MIL_TO_MM),
      yMm: round3(c.y * MIL_TO_MM),
      layerId: c.layerId,
      angle: c.angle,
    };
    components.push(placed);
    componentsByDesignator[designator] = placed;
  }

  const deep = parseEpcb2DeepGeometry(epcb2Text);
  for (const arc of deep.arcs) {
    const acc = ensureNet(arc.netName);
    acc.segmentCount += 1;
    if (arc.widthMm < acc.minWidthMm) acc.minWidthMm = arc.widthMm;
    if (arc.widthMm > acc.maxWidthMm) acc.maxWidthMm = arc.widthMm;
    acc.totalLengthMm += arc.lengthMm;
    acc.layers.add(arc.layerId);
    totalTrackSegments += 1;
    if (globalMinTrackWidthMm === null || arc.widthMm < globalMinTrackWidthMm) {
      globalMinTrackWidthMm = arc.widthMm;
    }
  }

  const tracksByNet: Record<string, PcbNetRoutingStats> = {};
  for (const [netName, acc] of tracksAcc) {
    tracksByNet[netName] = {
      netName,
      segmentCount: acc.segmentCount,
      minWidthMm: Number.isFinite(acc.minWidthMm) ? round3(acc.minWidthMm) : 0,
      maxWidthMm: round3(acc.maxWidthMm),
      totalLengthMm: round3(acc.totalLengthMm),
      layersUsed: [...acc.layers].sort((a, b) => a - b),
      viaCount: acc.viaCount,
      minViaHoleMm: acc.minViaHoleMm,
    };
  }

  return {
    components,
    componentsByDesignator,
    tracksByNet,
    totalTrackSegments,
    totalVias,
    globalMinTrackWidthMm,
    globalMinViaHoleMm,
    boardOutlineMm,
    boardOutlineBoxMm,
    vias,
    deep,
  };
}

/** Pure deterministic PCB physical SI/PI/EMC evaluator (SPEC-01 / INV-SDD-1). */
export function evaluatePcbLayoutQuality(
  geometry: ParsedPcbGeometry,
  spec?: PcbLayoutQualitySpec,
  stackup?: PcbStackupSummary | null,
): PcbLayoutQualityResult {
  const findings: Finding[] = [];
  let rulesChecked = 0;
  let rulesFailed = 0;

  let pcbPowerMinTrackMm: number | null = null;
  for (const net of Object.values(geometry.tracksByNet)) {
    if (POWER_NET_RE.test(net.netName) && net.segmentCount > 0) {
      if (pcbPowerMinTrackMm === null || net.minWidthMm < pcbPowerMinTrackMm) {
        pcbPowerMinTrackMm = net.minWidthMm;
      }
    }
  }

  if (!spec) {
    const bodyHits = detectBodyCollisions(geometry.deep);
    const silkHits = detectSilkscreenOnPads(geometry.deep);
    if (pcbPowerMinTrackMm !== null && pcbPowerMinTrackMm < 0.3) {
      findings.push({
        severity: 'warn',
        code: 'PCB_PI_NARROW_POWER_RAIL',
        message: `Power rail minimum copper width is ${pcbPowerMinTrackMm}mm (< 0.30mm recommended).`,
        location: 'PCB1.epcb2',
      });
    }
    return {
      passed: true,
      rulesChecked: 0,
      rulesFailed: 0,
      findings,
      summary: `PI/SI telemetry (${geometry.totalTrackSegments} tracks, ${geometry.deep.arcs.length} arcs, ${geometry.deep.pours.length} pours, ${geometry.totalVias} vias, powerMin=${pcbPowerMinTrackMm ?? 'n/a'}mm, bodyCollisions=${bodyHits.length}).`,
      metrics: {
        pcbTrackSegments: geometry.totalTrackSegments,
        pcbArcSegments: geometry.deep.arcs.length,
        pcbPourCount: geometry.deep.pours.length,
        pcbViaCount: geometry.totalVias,
        pcbGlobalMinTrackMm: geometry.globalMinTrackWidthMm,
        pcbPowerMinTrackMm,
        pcbBodyCollisions: bodyHits.length,
        pcbSilkOnPadHits: silkHits.length,
        pcbLayoutRulesChecked: 0,
        pcbLayoutRulesFailed: 0,
      },
    };
  }

  for (const rule of spec.minTrackWidthRules ?? []) {
    rulesChecked += 1;
    const re = new RegExp(rule.netPattern);
    const matched = Object.values(geometry.tracksByNet).filter((n) => re.test(n.netName) && n.segmentCount > 0);
    if (matched.length === 0) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_PI_NET_NO_TRACKS', message: `[${rule.id}] ${rule.description}: no routed copper tracks found matching /${rule.netPattern}/.`, location: rule.netPattern });
      continue;
    }
    const worst = matched.reduce((a, b) => (b.minWidthMm < a.minWidthMm ? b : a));
    if (worst.minWidthMm + 1e-4 < rule.minWidthMm) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_PI_TRACE_TOO_NARROW', message: `[${rule.id}] ${rule.description}: net "${worst.netName}" has minimum track width ${worst.minWidthMm}mm < required ${rule.minWidthMm}mm.`, location: worst.netName });
    }
  }
  for (const rule of spec.maxComponentDistanceRules ?? []) {
    rulesChecked += 1;
    const a = geometry.componentsByDesignator[rule.designatorA];
    const b = geometry.componentsByDesignator[rule.designatorB];
    if (!a || !b) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_PI_COMPONENT_MISSING', message: `[${rule.id}] ${rule.description}: missing PCB placement for ${!a ? rule.designatorA : rule.designatorB}.`, location: `${rule.designatorA}-${rule.designatorB}` });
      continue;
    }
    const distMm = round3(Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm));
    if (distMm > rule.maxDistanceMm + 1e-4) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_PI_DECOUPLING_TOO_FAR', message: `[${rule.id}] ${rule.description}: distance(${rule.designatorA}, ${rule.designatorB}) = ${distMm}mm exceeds max ${rule.maxDistanceMm}mm.`, location: `${rule.designatorA}-${rule.designatorB}` });
    }
  }
  for (const rule of spec.maxNetLengthRules ?? []) {
    rulesChecked += 1;
    const re = new RegExp(rule.netPattern);
    for (const net of Object.values(geometry.tracksByNet).filter((n) => re.test(n.netName))) {
      if (net.totalLengthMm > rule.maxLengthMm + 1e-4) {
        rulesFailed += 1;
        findings.push({ severity: 'error', code: 'PCB_SI_NET_TOO_LONG', message: `[${rule.id}] ${rule.description}: net "${net.netName}" total copper length ${net.totalLengthMm}mm exceeds max ${rule.maxLengthMm}mm.`, location: net.netName });
      }
    }
  }
  for (const rule of spec.maxLengthSkewRules ?? []) {
    rulesChecked += 1;
    const a = geometry.tracksByNet[rule.netA];
    const b = geometry.tracksByNet[rule.netB];
    if (!a || !b) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_SI_SKEW_NET_MISSING', message: `[${rule.id}] ${rule.description}: missing routed tracks for ${!a ? rule.netA : rule.netB}.`, location: `${rule.netA}/${rule.netB}` });
      continue;
    }
    const skewMm = round3(Math.abs(a.totalLengthMm - b.totalLengthMm));
    if (skewMm > rule.maxSkewMm + 1e-4) {
      rulesFailed += 1;
      findings.push({ severity: 'error', code: 'PCB_SI_LENGTH_SKEW', message: `[${rule.id}] ${rule.description}: |${rule.netA}(${a.totalLengthMm}mm) - ${rule.netB}(${b.totalLengthMm}mm)| = ${skewMm}mm exceeds max skew ${rule.maxSkewMm}mm.`, location: `${rule.netA}/${rule.netB}` });
    }
  }
  for (const rule of spec.maxViasPerNetRules ?? []) {
    rulesChecked += 1;
    const re = new RegExp(rule.netPattern);
    for (const net of Object.values(geometry.tracksByNet).filter((n) => re.test(n.netName))) {
      if (net.viaCount > rule.maxVias) {
        rulesFailed += 1;
        findings.push({ severity: 'error', code: 'PCB_SI_EXCESS_VIAS', message: `[${rule.id}] ${rule.description}: net "${net.netName}" has ${net.viaCount} via(s), exceeding max ${rule.maxVias}.`, location: net.netName });
      }
    }
  }

  const deepRes = evaluateDeepPcbRules(geometry.tracksByNet, geometry.deep, spec, stackup);
  rulesChecked += deepRes.rulesChecked;
  rulesFailed += deepRes.rulesFailed;
  findings.push(...deepRes.findings);

  const passed = rulesFailed === 0;
  return {
    passed,
    rulesChecked,
    rulesFailed,
    findings,
    summary: passed
      ? `PCB PI/SI/EMC Quality OK (${rulesChecked}/${rulesChecked} rules passed, powerMin=${pcbPowerMinTrackMm ?? 'n/a'}mm, pours=${deepRes.pourCount}).`
      : `PCB PI/SI/EMC Quality FAILED (${rulesFailed}/${rulesChecked} rule(s) violated).`,
    metrics: {
      pcbTrackSegments: geometry.totalTrackSegments,
      pcbArcSegments: deepRes.arcCount,
      pcbPourCount: deepRes.pourCount,
      pcbViaCount: geometry.totalVias,
      pcbGlobalMinTrackMm: geometry.globalMinTrackWidthMm,
      pcbPowerMinTrackMm,
      pcbBodyCollisions: deepRes.bodyCollisionCount,
      pcbSilkOnPadHits: deepRes.silkOnPadCount,
      pcbLayoutRulesChecked: rulesChecked,
      pcbLayoutRulesFailed: rulesFailed,
    },
  };
}
