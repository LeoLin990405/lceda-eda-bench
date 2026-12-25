import { parsePickAndPlaceBuffer } from './dfm-parser.js';
import { parseExcellonDrill, type BoundingBoxMm } from './gerber-parser.js';
import {
  parseGerberLayerPrimitives,
  type BoardViolationMarker,
  type GerberComponentPin,
  type GerberDiffSummary,
  type GerberDrillHole,
  type GerberLayerKey,
  type GerberLayerPrimitives,
  type GerberScene,
} from './gerber-primitives.js';
import type { JudgeReport } from './types.js';
import { readZipEntries } from './zip-reader.js';

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function mapGerberFilenameToKey(fileName: string): GerberLayerKey | null {
  const up = fileName.toUpperCase();
  if (up.endsWith('.GTL')) return 'GTL';
  if (up.endsWith('.GBL')) return 'GBL';
  if (up.endsWith('.GTS')) return 'GTS';
  if (up.endsWith('.GBS')) return 'GBS';
  if (up.endsWith('.GTO')) return 'GTO';
  if (up.endsWith('.GBO')) return 'GBO';
  if (up.endsWith('.GKO') || up.endsWith('.GM1')) return 'GKO';
  return null;
}

function parseFlyingProbeComponents(jsonText: string): GerberComponentPin[] {
  try {
    const data = JSON.parse(jsonText) as {
      lengthUnit?: string;
      components?: { rows?: Array<[number, string, string, number, number, number]> };
    };
    const scale = (data.lengthUnit ?? 'mil').toLowerCase() === 'mil' ? 0.0254 : 1;
    const out: GerberComponentPin[] = [];
    for (const row of data.components?.rows ?? []) {
      const des = String(row[1] ?? '').trim();
      const layer = String(row[2] ?? 'T').toUpperCase().startsWith('B') ? 'B' : 'T';
      const xMm = r3(Number(row[3] ?? 0) * scale);
      const yMm = r3(Number(row[4] ?? 0) * scale);
      const rotationDeg = Number(row[5] ?? 0) || 0;
      if (des && Number.isFinite(xMm) && Number.isFinite(yMm)) {
        out.push({ designator: des, layer, xMm, yMm, rotationDeg });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Extracts a complete browser-ready multi-layer PCB scene from a JLCEDA Pro Gerber ZIP + optional Pick&Place CSV.
 */
export function extractGerberScene(zipBuf: Buffer, pickAndPlaceBuf?: Buffer | null): GerberScene {
  const entries = readZipEntries(zipBuf);
  const layers: Partial<Record<GerberLayerKey, GerberLayerPrimitives>> = {};
  const drills: GerberDrillHole[] = [];
  let components: GerberComponentPin[] = [];

  for (const [name, entry] of entries.entries()) {
    const key = mapGerberFilenameToKey(name);
    if (key) {
      layers[key] = parseGerberLayerPrimitives(entry.data.toString('utf8'), key, name);
      continue;
    }
    const up = name.toUpperCase();
    if (up.endsWith('.DRL') || up.endsWith('.XLN')) {
      const plated = !up.includes('NPTH');
      const parsed = parseExcellonDrill(entry.data.toString('utf8'));
      const diamMap = new Map(parsed.tools.map((t) => [t.tool, t.diameterMm]));
      for (const h of parsed.holes) {
        drills.push({
          xMm: r3(h.xMm),
          yMm: r3(h.yMm),
          diameterMm: diamMap.get(h.tool) ?? 0.3,
          plated,
        });
      }
    } else if (name.toLowerCase() === 'flyingprobetesting.json') {
      components = parseFlyingProbeComponents(entry.data.toString('utf8'));
    }
  }

  if (pickAndPlaceBuf && pickAndPlaceBuf.length > 0) {
    const pnp = parsePickAndPlaceBuffer(pickAndPlaceBuf);
    if (pnp.rows.length > 0) {
      components = pnp.rows.map((r) => ({
        designator: r.designator,
        layer: r.layer === 'B' ? 'B' : 'T',
        xMm: r3(r.midXMm),
        yMm: r3(r.midYMm),
        rotationDeg: r.rotationDeg,
      }));
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let vertices = 0;
  const pushPt = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    vertices++;
  };

  const outlineLayer = layers.GKO;
  if (outlineLayer && (outlineLayer.segments.length > 0 || outlineLayer.polygons.length > 0)) {
    for (const s of outlineLayer.segments) {
      pushPt(s[0], s[1]);
      pushPt(s[2], s[3]);
    }
    for (const p of outlineLayer.polygons) {
      for (let i = 0; i + 1 < p.length; i += 2) pushPt(p[i]!, p[i + 1]!);
    }
  } else {
    for (const l of Object.values(layers)) {
      if (!l) continue;
      for (const s of l.segments) {
        pushPt(s[0], s[1]);
        pushPt(s[2], s[3]);
      }
      for (const f of l.flashes) pushPt(f[0], f[1]);
    }
    for (const c of components) pushPt(c.xMm, c.yMm);
  }

  const bounds: BoundingBoxMm = Number.isFinite(minX)
    ? {
        minX: r3(minX),
        maxX: r3(maxX),
        minY: r3(minY),
        maxY: r3(maxY),
        widthMm: Math.round((maxX - minX) * 100) / 100,
        heightMm: Math.round((maxY - minY) * 100) / 100,
        vertexCount: vertices,
      }
    : { minX: 0, maxX: 50, minY: 0, maxY: 50, widthMm: 50, heightMm: 50, vertexCount: 0 };

  return { bounds, layers, drills, components };
}

/**
 * Maps L3/L4 judge findings to exact physical board (xMm, yMm) coordinates via component placements.
 */
export function mapFindingsToBoardMarkers(
  report: JudgeReport,
  scene: GerberScene,
): BoardViolationMarker[] {
  const byDes = new Map(scene.components.map((c) => [c.designator.toUpperCase(), c]));
  const markers: BoardViolationMarker[] = [];
  const centerX = r3((scene.bounds.minX + scene.bounds.maxX) / 2);
  const centerY = r3((scene.bounds.minY + scene.bounds.maxY) / 2);
  let idx = 0;

  for (const layer of report.layers) {
    for (const f of layer.findings) {
      if (f.severity === 'info') continue;
      const hay = `${f.location ?? ''} ${f.message}`;
      let matched: GerberComponentPin | undefined;
      for (const m of hay.matchAll(/\b([A-Z]{1,4}\d{1,4})\b/g)) {
        const hit = byDes.get(m[1]!.toUpperCase());
        if (hit) {
          matched = hit;
          break;
        }
      }
      markers.push({
        id: `m-${++idx}`,
        layer: layer.layer,
        severity: f.severity,
        code: f.code,
        message: f.message,
        designator: matched?.designator,
        xMm: matched ? matched.xMm : centerX,
        yMm: matched ? matched.yMm : centerY,
      });
    }
  }
  return markers;
}

/**
 * Computes physical PCB geometry and component placement deltas between two GerberScenes.
 */
export function computeGerberDiffSummary(base: GerberScene, head: GerberScene): GerberDiffSummary {
  const baseComps = new Map(base.components.map((c) => [c.designator, c]));
  const headComps = new Map(head.components.map((c) => [c.designator, c]));
  const movedComponents: GerberDiffSummary['movedComponents'] = [];
  const addedComponents: string[] = [];
  const removedComponents: string[] = [];

  for (const [des, hc] of headComps.entries()) {
    const bc = baseComps.get(des);
    if (!bc) {
      addedComponents.push(des);
    } else {
      const deltaMm = r3(Math.hypot(hc.xMm - bc.xMm, hc.yMm - bc.yMm));
      if (deltaMm >= 0.05) {
        movedComponents.push({
          designator: des,
          fromX: bc.xMm,
          fromY: bc.yMm,
          toX: hc.xMm,
          toY: hc.yMm,
          deltaMm,
        });
      }
    }
  }
  for (const des of baseComps.keys()) {
    if (!headComps.has(des)) removedComponents.push(des);
  }
  movedComponents.sort((a, b) => b.deltaMm - a.deltaMm);
  addedComponents.sort();
  removedComponents.sort();

  const keys: GerberLayerKey[] = ['GTL', 'GBL', 'GTS', 'GBS', 'GTO', 'GBO', 'GKO'];
  const layerDeltas: GerberDiffSummary['layerDeltas'] = keys.map((k) => ({
    layer: k,
    baseSegments: base.layers[k]?.segments.length ?? 0,
    headSegments: head.layers[k]?.segments.length ?? 0,
    baseFlashes: base.layers[k]?.flashes.length ?? 0,
    headFlashes: head.layers[k]?.flashes.length ?? 0,
    basePolygons: base.layers[k]?.polygons.length ?? 0,
    headPolygons: head.layers[k]?.polygons.length ?? 0,
  }));

  return {
    movedComponents,
    addedComponents,
    removedComponents,
    layerDeltas,
    drillDelta: head.drills.length - base.drills.length,
  };
}
