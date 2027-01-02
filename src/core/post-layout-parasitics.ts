import type { Box2DMm, WorldPadMm } from './pcb-geometry-deep.js';
import type { ParsedPcbGeometry } from './pcb-layout-quality.js';
import type { PcbStackupSummary } from './pcb-stackup.js';
import { inferRailVoltageV } from './power-tree.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];
const [COPPER_RHO_20C, COPPER_TEMPCO, OZ_TO_MM, VIA_R_OHM, VIA_L_NH] = [1.68e-8, 0.00393, 0.035, 0.0005, 0.8];
const GND_RETURN_RE = /^(?:GND|PGND|DGND|AGND)$/i;

export interface NetParasiticSummary {
  netName: string; segmentCount: number; totalLengthMm: number; minWidthMm: number; viaCount: number;
  seriesResistanceOhm: number; seriesInductanceNh: number; copperThicknessUm: number; tempC: number;
}
export interface PostLayoutPowerDropResult {
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED'; passed: boolean;
  netParasitics: Record<string, NetParasiticSummary>;
  powerDropChecks: Array<{
    powerNet: string; returnNet: string; loadCurrentA: number; loopResistanceOhm: number; loopInductanceNh: number;
    irDropMv: number; railVoltageV: number | null; irDropPct: number | null; status: 'PASS' | 'WARN' | 'FAIL';
  }>;
  findings: LayerResult['findings']; summary: string;
}
export interface ReturnPathCheckSpec {
  id: string; netName: string; fromDesignator: string; fromPin: string; toDesignator: string; toPin: string;
  requireSameLayer?: boolean; maxLengthMm?: number;
}
export interface ReturnPathTraceResult {
  id: string; netName: string; connected: boolean; shortestPathMm: number | null; layerTransitions: number;
  layersTraversed: number[]; sameLayerContinuous: boolean; passed: boolean; reason: string;
}
export interface ReturnPathEvaluationResult {
  status: 'PASS' | 'FAIL' | 'SKIPPED'; passed: boolean; traces: ReturnPathTraceResult[];
  findings: LayerResult['findings']; summary: string;
}
export interface ViaLocationHint { netName: string; xMm: number; yMm: number; layers?: number[]; }

const round3 = (n: number): number => Number(n.toFixed(3));
const round6 = (n: number): number => Number(n.toFixed(6));
const isInnerLayer = (id: number): boolean => id >= 15 && id <= 46;

/** Exact copper segment DC resistance (Ohm) and Rosa rectangular strip self-inductance (nH). */
export function computeCopperSegmentParasitics(seg: {
  lengthMm: number; widthMm: number; copperOz?: number; tempC?: number;
}): { resistanceOhm: number; inductanceNh: number } {
  if (!Number.isFinite(seg.lengthMm) || seg.lengthMm <= 0) return { resistanceOhm: 0, inductanceNh: 0 };
  const tempC = Number.isFinite(seg.tempC) ? (seg.tempC as number) : 25;
  const oz = Number.isFinite(seg.copperOz) && (seg.copperOz as number) > 0 ? (seg.copperOz as number) : 1;
  const wMm = Number.isFinite(seg.widthMm) ? Math.max(0.02, seg.widthMm) : 0.02;
  const rho = COPPER_RHO_20C * (1 + COPPER_TEMPCO * (tempC - 20));
  const resistanceOhm = (rho * (seg.lengthMm * 1e-3)) / (wMm * 1e-3 * (oz * 35e-6));
  const inductanceNh = Math.max(0, 0.2 * seg.lengthMm * (Math.log((2 * seg.lengthMm) / (wMm + oz * OZ_TO_MM)) + 0.5));
  return { resistanceOhm, inductanceNh };
}

function resolveCopperOz(layerId: number, stackup: PcbStackupSummary | null | undefined, outerOz?: number, innerOz?: number): number {
  const inner = isInnerLayer(layerId);
  if (!inner && outerOz !== undefined && outerOz > 0) return outerOz;
  if (inner && innerOz !== undefined && innerOz > 0) return innerOz;
  const exact = stackup?.layers.find((l) => l.kind === 'copper' && l.layerId === layerId && l.thicknessMm > 0);
  if (exact) return exact.thicknessMm / OZ_TO_MM;
  if (!inner) return stackup && stackup.outerCopperThicknessMm > 0 ? stackup.outerCopperThicknessMm / OZ_TO_MM : 1;
  const anyInner = stackup?.layers.find((l) => l.kind === 'copper' && isInnerLayer(l.layerId) && l.thicknessMm > 0);
  return anyInner ? anyInner.thicknessMm / OZ_TO_MM : 0.5;
}

/** Extracts per-net copper trace + arc + via series R (Ohm) and L (nH) from parsed `.epcb2` geometry. */
export function extractNetTraceParasitics(
  pcb: ParsedPcbGeometry,
  opts?: { stackup?: PcbStackupSummary | null; tempC?: number; outerCopperOz?: number; innerCopperOz?: number },
): Record<string, NetParasiticSummary> {
  const tempC = opts?.tempC ?? 25;
  const accMap = new Map<string, { segs: number; lenMm: number; minW: number; rOhm: number; lNh: number; thickLen: number }>();
  const ensure = (net: string) => {
    let e = accMap.get(net);
    if (!e) { e = { segs: 0, lenMm: 0, minW: Infinity, rOhm: 0, lNh: 0, thickLen: 0 }; accMap.set(net, e); }
    return e;
  };
  const addPiece = (net: string, layerId: number, lenMm: number, widthMm: number) => {
    const oz = resolveCopperOz(layerId, opts?.stackup, opts?.outerCopperOz, opts?.innerCopperOz);
    const p = computeCopperSegmentParasitics({ lengthMm: lenMm, widthMm, copperOz: oz, tempC });
    const e = ensure(net);
    e.segs += 1; e.lenMm += Math.max(0, lenMm); e.rOhm += p.resistanceOhm; e.lNh += p.inductanceNh;
    if (widthMm > 0 && widthMm < e.minW) e.minW = widthMm;
    e.thickLen += Math.max(0, lenMm) * (oz * 35);
  };
  for (const s of pcb.deep.segments) addPiece(s.netName, s.layerId, Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm), s.widthMm);
  for (const a of pcb.deep.arcs) addPiece(a.netName, a.layerId, a.lengthMm, a.widthMm);
  for (const [netName, st] of Object.entries(pcb.tracksByNet)) {
    if (accMap.has(netName) || (st.segmentCount === 0 && st.viaCount === 0)) continue;
    if (st.segmentCount > 0 && st.totalLengthMm > 0) {
      addPiece(netName, st.layersUsed[0] ?? 1, st.totalLengthMm, st.minWidthMm || 0.25);
      accMap.get(netName)!.segs = st.segmentCount;
    } else ensure(netName);
  }
  const out: Record<string, NetParasiticSummary> = {};
  const defaultUm = resolveCopperOz(1, opts?.stackup, opts?.outerCopperOz, opts?.innerCopperOz) * 35;
  for (const netName of [...accMap.keys()].sort()) {
    const e = accMap.get(netName)!;
    const viaCount = pcb.tracksByNet[netName]?.viaCount ?? 0;
    out[netName] = {
      netName, segmentCount: e.segs, totalLengthMm: round3(e.lenMm),
      minWidthMm: Number.isFinite(e.minW) ? round3(e.minW) : 0, viaCount,
      seriesResistanceOhm: round6(e.rOhm + viaCount * VIA_R_OHM),
      seriesInductanceNh: round3(e.lNh + viaCount * VIA_L_NH),
      copperThicknessUm: e.lenMm > 0 ? round3(e.thickLen / e.lenMm) : round3(defaultUm), tempC,
    };
  }
  return out;
}

function selectGroundReturnNet(powerNet: string, nets: Record<string, NetParasiticSummary>): string {
  const gnds = Object.keys(nets).filter((n) => GND_RETURN_RE.test(n));
  if (gnds.length === 0) return 'GND';
  const ci = (t: string) => gnds.find((n) => n.toUpperCase() === t);
  if (/^A(?:VDD|VCC|PWR)/i.test(powerNet)) return ci('AGND') ?? ci('GND') ?? gnds[0]!;
  if (/^P(?:VDD|VCC|WR)/i.test(powerNet)) return ci('PGND') ?? ci('GND') ?? gnds[0]!;
  if (/^D(?:VDD|VCC)/i.test(powerNet)) return ci('DGND') ?? ci('GND') ?? gnds[0]!;
  return ci('GND') ?? ci('PGND') ?? ci('DGND') ?? ci('AGND') ?? gnds[0]!;
}

/** Evaluates post-route copper IR drop & loop inductance across positive power rails paired with GND. */
export function evaluatePostRoutePowerDrop(input: {
  pcb?: ParsedPcbGeometry | null; stackup?: PcbStackupSummary | null; defaultLoadCurrentA?: number;
  loadCurrentByNetA?: Record<string, number>; tempC?: number; warnDropMv?: number; maxDropMv?: number; maxDropPct?: number;
}): PostLayoutPowerDropResult {
  if (!input.pcb) {
    return { status: 'SKIPPED', passed: true, netParasitics: {}, powerDropChecks: [], findings: [], summary: 'Post-layout power drop check skipped (no parsed PCB geometry).' };
  }
  const [tempC, defaultLoadA, warnDropMv, maxDropMv, maxDropPct] = [
    input.tempC ?? 25, input.defaultLoadCurrentA ?? 0.5, input.warnDropMv ?? 50, input.maxDropMv ?? 150, input.maxDropPct ?? 3,
  ];
  const netParasitics = extractNetTraceParasitics(input.pcb, { stackup: input.stackup, tempC });
  const findings: Finding[] = [];
  const powerDropChecks: PostLayoutPowerDropResult['powerDropChecks'] = [];
  for (const netName of Object.keys(netParasitics).sort()) {
    const pwr = netParasitics[netName]!;
    if (pwr.segmentCount === 0 && pwr.viaCount === 0) continue;
    const railVoltageV = inferRailVoltageV(netName);
    const hasExplicit = input.loadCurrentByNetA !== undefined && Object.prototype.hasOwnProperty.call(input.loadCurrentByNetA, netName) && !GND_RETURN_RE.test(netName);
    if ((railVoltageV === null || railVoltageV <= 0) && !hasExplicit) continue;
    const returnNet = selectGroundReturnNet(netName, netParasitics);
    const gnd = netParasitics[returnNet];
    const [loopR, loopL] = [pwr.seriesResistanceOhm + (gnd?.seriesResistanceOhm ?? 0), pwr.seriesInductanceNh + (gnd?.seriesInductanceNh ?? 0)];
    const loadCurrentA = input.loadCurrentByNetA?.[netName] ?? defaultLoadA;
    const irDropMv = round3(loadCurrentA * loopR * 1000);
    const effV = railVoltageV !== null && railVoltageV > 0 ? railVoltageV : null;
    const irDropPct = effV !== null ? round3((irDropMv / (effV * 1000)) * 100) : null;
    let checkStatus: 'PASS' | 'WARN' | 'FAIL' = 'PASS';
    if (irDropMv > maxDropMv || (irDropPct !== null && irDropPct > maxDropPct)) {
      checkStatus = 'FAIL';
      findings.push({ severity: 'error', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" (+${returnNet}) IR drop ${irDropMv}mV${irDropPct !== null ? ` (${irDropPct}%)` : ''} @ ${loadCurrentA}A exceeds ${maxDropMv}mV / ${maxDropPct}%.` });
    } else if (irDropMv > warnDropMv) {
      checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" (+${returnNet}) IR drop ${irDropMv}mV${irDropPct !== null ? ` (${irDropPct}%)` : ''} @ ${loadCurrentA}A exceeds warn ${warnDropMv}mV.` });
    }
    if (loopL > 80) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_LOOP_INDUCTANCE', location: netName, message: `Rail "${netName}" (+${returnNet}) loop inductance ${round3(loopL)}nH exceeds 80nH.` });
    }
    powerDropChecks.push({ powerNet: netName, returnNet, loadCurrentA, loopResistanceOhm: round6(loopR), loopInductanceNh: round3(loopL), irDropMv, railVoltageV: effV, irDropPct, status: checkStatus });
  }
  const hasFail = findings.some((f) => f.severity === 'error');
  const status = hasFail ? 'FAIL' : findings.some((f) => f.severity === 'warn') ? 'WARN' : 'PASS';
  return { status, passed: !hasFail, netParasitics, powerDropChecks, findings, summary: `Post-layout PI (${powerDropChecks.length} rail(s), status=${status}, findings=${findings.length}).` };
}

/** Deterministically injects series PCB trace impedance (`R_pcb_trace`, optional `L_pcb_trace`) into an active power NGspice deck. */
export function injectParasiticsIntoActivePowerDeck(baseDeck: string, loopResistanceOhm: number, loopInductanceNh?: number): string {
  const rVal = round6(Math.max(1e-6, Number.isFinite(loopResistanceOhm) ? loopResistanceOhm : 1e-6));
  const lVal = loopInductanceNh !== undefined && Number.isFinite(loopInductanceNh) && loopInductanceNh > 0 ? round3(loopInductanceNh) : 0;
  const makeInject = (src = 'vin') =>
    lVal > 0 ? [`R_pcb_trace ${src} vin_pcb_mid ${rVal}`, `L_pcb_trace vin_pcb_mid vin_pcb ${lVal}n`] : [`R_pcb_trace ${src} vin_pcb ${rVal}`];
  const trailingNl = baseDeck.endsWith('\n');
  const lines = (trailingNl ? baseDeck.slice(0, -1) : baseDeck).split(/\r?\n/);
  const out: string[] = [];
  let [inSubckt, inControl, inserted] = [false, false, false];
  for (const line of lines) {
    const t = line.trim();
    if (/^\.subckt\b/i.test(t)) inSubckt = true;
    else if (/^\.ends\b/i.test(t)) inSubckt = false;
    else if (/^\.control\b/i.test(t)) inControl = true;
    else if (/^\.endc\b/i.test(t)) inControl = false;
    if (!inSubckt && !inControl && (/^V_in\b/i.test(t) || (!inserted && /^V\S*\s+vin\s+0(?:\s|$)/i.test(t)))) {
      const srcNode = t.match(/^V\S*\s+(?:0\s+)?(vin)(?:\s|$)/i)?.[1] ?? 'vin';
      out.push(line, ...makeInject(srcNode)); inserted = true; continue;
    }
    if (!inSubckt && !inControl && /^[A-Za-z]/.test(t) && !/^(?:R_pcb_trace|L_pcb_trace)\b/i.test(t)) { out.push(line.replace(/(?<=\s)vin(?=\s|$)/gi, 'vin_pcb')); continue; }
    if (!inserted && !inSubckt && !inControl && /^\.(?:tran|end)\b/i.test(t)) { out.push(...makeInject()); inserted = true; }
    out.push(line);
  }
  return out.join('\n') + (trailingNl ? '\n' : '');
}

function closestOnSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq)) : 0;
  const [x, y] = [x1 + t * dx, y1 + t * dy];
  return { x, y, t, dist: Math.hypot(px - x, py - y) };
}
function segIntersect(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number): [number, number] | null {
  const [dax, day, dbx, dby] = [ax2 - ax1, ay2 - ay1, bx2 - bx1, by2 - by1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-9) return null;
  const [t, u] = [((bx1 - ax1) * dby - (by1 - ay1) * dbx) / denom, ((bx1 - ax1) * day - (by1 - ay1) * dax) / denom];
  return t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 ? [ax1 + t * dax, ay1 + t * day] : null;
}
const distToBox = (px: number, py: number, b: Box2DMm): number =>
  Math.hypot(px - Math.max(b.minX, Math.min(px, b.maxX)), py - Math.max(b.minY, Math.min(py, b.maxY)));
function pointNearPoly(px: number, py: number, poly: Array<[number, number]>, tol: number): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [poly[i]!, poly[j]!];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    if (closestOnSeg(px, py, xj, yj, xi, yi).dist <= tol) return true;
  }
  return inside;
}
const padNearPoly = (pad: WorldPadMm, poly: Array<[number, number]>, tol: number): boolean => {
  const b = pad.box;
  return [[(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2], [b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].some(([x, y]) => pointNearPoly(x!, y!, poly, tol));
};
function strictSegCross(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number): boolean {
  if (Math.max(ax1, ax2) < Math.min(bx1, bx2) - 1e-6 || Math.max(bx1, bx2) < Math.min(ax1, ax2) - 1e-6 || Math.max(ay1, ay2) < Math.min(by1, by2) - 1e-6 || Math.max(by1, by2) < Math.min(ay1, ay2) - 1e-6) return false;
  const [dax, day, dbx, dby] = [ax2 - ax1, ay2 - ay1, bx2 - bx1, by2 - by1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-12) return false;
  const [t, u] = [((bx1 - ax1) * dby - (by1 - ay1) * dbx) / denom, ((bx1 - ax1) * day - (by1 - ay1) * dax) / denom];
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}
function closestOnPolyBoundary(px: number, py: number, poly: Array<[number, number]>) {
  let best = { x: poly[0]![0], y: poly[0]![1], dist: Infinity };
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const c = closestOnSeg(px, py, poly[j]![0], poly[j]![1], poly[i]![0], poly[i]![1]);
    if (c.dist < best.dist) best = { x: c.x, y: c.y, dist: c.dist };
  }
  return best;
}
function segmentInsidePolygon(ax: number, ay: number, bx: number, by: number, poly: Array<[number, number]>): boolean {
  const eps = 1e-5;
  if (!pointNearPoly(ax, ay, poly, eps) || !pointNearPoly(bx, by, poly, eps)) return false;
  if (Math.hypot(bx - ax, by - ay) <= eps) return true;
  const ts = [0, 1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [poly[i]!, poly[j]!];
    if (strictSegCross(ax, ay, bx, by, xj, yj, xi, yi)) return false;
    const hit = closestOnSeg(xi, yi, ax, ay, bx, by);
    if (hit.dist <= eps && hit.t > 1e-6 && hit.t < 1 - 1e-6) ts.push(hit.t);
  }
  ts.sort((a, b) => a - b);
  for (let k = 0; k + 1 < ts.length; k++) {
    const tm = (ts[k]! + ts[k + 1]!) / 2;
    if (ts[k + 1]! - ts[k]! > 1e-6 && !pointNearPoly(ax + tm * (bx - ax), ay + tm * (by - ay), poly, eps)) return false;
  }
  return true;
}

/** Traces shortest 3D full-copper return path (segments + pours + pads + vias) and counts exact layer transitions. */
export function traceGroundReturnPath(
  pcb: ParsedPcbGeometry, spec: ReturnPathCheckSpec, opts?: { viaLocations?: ViaLocationHint[]; snapTolMm?: number },
): ReturnPathTraceResult {
  const snapTol = opts?.snapTolMm ?? 0.25;
  const fromPads = pcb.deep.worldPads.filter((p) => p.designator === spec.fromDesignator && p.padNum === spec.fromPin);
  const toPads = pcb.deep.worldPads.filter((p) => p.designator === spec.toDesignator && p.padNum === spec.toPin);
  const fail = (reason: string): ReturnPathTraceResult => ({
    id: spec.id, netName: spec.netName, connected: false, shortestPathMm: null,
    layerTransitions: 0, layersTraversed: [], sameLayerContinuous: false, passed: false, reason,
  });
  if (fromPads.length === 0 || toPads.length === 0) {
    return fail(`Pad not found in worldPads: ${fromPads.length === 0 ? `${spec.fromDesignator}.${spec.fromPin}` : `${spec.toDesignator}.${spec.toPin}`}.`);
  }
  const netSegs = pcb.deep.segments.filter((s) => s.netName === spec.netName);
  const netPours = pcb.deep.pours.filter((p) => p.netName === spec.netName && p.polygonMm.length >= 3);
  const netVias = (opts?.viaLocations ?? []).filter((v) => v.netName === spec.netName);
  const activeLayers = new Set<number>([1, 2, ...netSegs.map((s) => s.layerId), ...netPours.map((p) => p.layerId), ...netVias.flatMap((v) => v.layers ?? [])]);
  const nodes: Array<{ id: number; layerId: number; x: number; y: number }> = [];
  const adj: Array<Array<{ to: number; dist: number; transition: number }>> = [];
  const segEndpointIds = new Set<number>();
  const padNodeMap = new Map<number, WorldPadMm>();

  const addNode = (layerId: number, x: number, y: number): number => {
    for (const n of nodes) if (n.layerId === layerId && Math.hypot(n.x - x, n.y - y) <= 1e-3) return n.id;
    const id = nodes.length;
    nodes.push({ id, layerId, x, y }); adj.push([]);
    return id;
  };
  const addEdge = (a: number, b: number, dist: number, transition: number) => {
    if (a !== b) { adj[a]!.push({ to: b, dist, transition }); adj[b]!.push({ to: a, dist, transition }); }
  };
  const linkClique = (ids: number[], dist: number, transition: number) => {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) addEdge(ids[i]!, ids[j]!, dist, transition);
  };
  const registerPad = (pad: WorldPadMm): number[] => {
    const [cx, cy] = [(pad.box.minX + pad.box.maxX) / 2, (pad.box.minY + pad.box.maxY) / 2];
    const ids = (pad.layerId === 12 ? [...activeLayers] : [pad.layerId]).map((l) => { const id = addNode(l, cx, cy); padNodeMap.set(id, pad); return id; });
    linkClique(ids, 0, 1);
    return ids;
  };
  const [startIds, goalIds] = [new Set<number>(fromPads.flatMap(registerPad)), new Set<number>(toPads.flatMap(registerPad))];
  const viaNodeIds: number[] = [];
  for (const v of netVias) {
    const ids = (v.layers && v.layers.length > 0 ? [...new Set(v.layers)] : [...activeLayers]).map((l) => addNode(l, v.xMm, v.yMm));
    viaNodeIds.push(...ids); linkClique(ids, 0, 1);
  }
  const splits = netSegs.map((s) => [{ x: s.x1Mm, y: s.y1Mm, t: 0 }, { x: s.x2Mm, y: s.y2Mm, t: 1 }]);
  const snapPtToSeg = (idx: number, px: number, py: number, box?: Box2DMm) => {
    const s = netSegs[idx]!;
    const p = closestOnSeg(px, py, s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm);
    if (p.dist <= snapTol || (box && distToBox(p.x, p.y, box) <= snapTol)) splits[idx]!.push(p);
  };
  for (let i = 0; i < netSegs.length; i++) {
    const a = netSegs[i]!;
    for (let j = i + 1; j < netSegs.length; j++) {
      const b = netSegs[j]!;
      if (a.layerId !== b.layerId) continue;
      if (Math.max(a.x1Mm, a.x2Mm) + snapTol < Math.min(b.x1Mm, b.x2Mm) || Math.max(b.x1Mm, b.x2Mm) + snapTol < Math.min(a.x1Mm, a.x2Mm)) continue;
      if (Math.max(a.y1Mm, a.y2Mm) + snapTol < Math.min(b.y1Mm, b.y2Mm) || Math.max(b.y1Mm, b.y2Mm) + snapTol < Math.min(a.y1Mm, a.y2Mm)) continue;
      const hit = segIntersect(a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm);
      if (hit) { snapPtToSeg(i, hit[0], hit[1]); snapPtToSeg(j, hit[0], hit[1]); }
      snapPtToSeg(j, a.x1Mm, a.y1Mm); snapPtToSeg(j, a.x2Mm, a.y2Mm); snapPtToSeg(i, b.x1Mm, b.y1Mm); snapPtToSeg(i, b.x2Mm, b.y2Mm);
    }
    for (const [nid, pad] of padNodeMap) if (nodes[nid]!.layerId === a.layerId) snapPtToSeg(i, nodes[nid]!.x, nodes[nid]!.y, pad.box);
    for (const vid of viaNodeIds) if (nodes[vid]!.layerId === a.layerId) snapPtToSeg(i, nodes[vid]!.x, nodes[vid]!.y);
  }
  for (let i = 0; i < netSegs.length; i++) {
    const pts = splits[i]!.sort((p1, p2) => p1.t - p2.t);
    for (let k = 0, prevId = -1; k < pts.length; k++) {
      const id = addNode(netSegs[i]!.layerId, pts[k]!.x, pts[k]!.y);
      if (k === 0 || k === pts.length - 1) segEndpointIds.add(id);
      if (prevId >= 0 && prevId !== id) addEdge(prevId, id, Math.hypot(nodes[id]!.x - nodes[prevId]!.x, nodes[id]!.y - nodes[prevId]!.y), 0);
      prevId = id;
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    const [a, padA] = [nodes[i]!, padNodeMap.get(i)];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (a.layerId === b.layerId) {
        const padB = padNodeMap.get(j);
        if (d <= snapTol || (padA && distToBox(b.x, b.y, padA.box) <= snapTol) || (padB && distToBox(a.x, a.y, padB.box) <= snapTol)) addEdge(i, j, d, 0);
      } else if (d <= snapTol && segEndpointIds.has(i) && segEndpointIds.has(j)) addEdge(i, j, d, 1);
    }
  }
  for (const pour of netPours) {
    const poly = pour.polygonMm;
    const touching = nodes.filter((n) => n.layerId === pour.layerId && (pointNearPoly(n.x, n.y, poly, snapTol) || (padNodeMap.has(n.id) && padNearPoly(padNodeMap.get(n.id)!, poly, snapTol))));
    if (touching.length === 0) continue;
    const pourNodeIds = new Set<number>();
    for (const n of touching) {
      if (pointNearPoly(n.x, n.y, poly, 1e-5)) pourNodeIds.add(n.id);
      else { const entry = closestOnPolyBoundary(n.x, n.y, poly); const eid = addNode(pour.layerId, entry.x, entry.y); addEdge(n.id, eid, entry.dist, 0); pourNodeIds.add(eid); }
    }
    for (const [vx, vy] of poly) pourNodeIds.add(addNode(pour.layerId, vx, vy));
    const plist = [...pourNodeIds].map((id) => nodes[id]!);
    for (let i = 0; i < plist.length; i++) for (let j = i + 1; j < plist.length; j++) {
      const [a, b] = [plist[i]!, plist[j]!];
      if (segmentInsidePolygon(a.x, a.y, b.x, b.y, poly)) addEdge(a.id, b.id, Math.hypot(a.x - b.x, a.y - b.y), 0);
    }
  }

  const nCount = nodes.length;
  const [dist, trans, prev, used] = [new Float64Array(nCount).fill(Infinity), new Int32Array(nCount).fill(0x3fffffff), new Int32Array(nCount).fill(-1), new Uint8Array(nCount)];
  const isBetter = (d1: number, t1: number, d2: number, t2: number) => d1 < d2 - 1e-7 || (Math.abs(d1 - d2) <= 1e-7 && t1 < t2);
  for (const s of startIds) { dist[s] = 0; trans[s] = 0; }
  for (let step = 0; step < nCount; step++) {
    let u = -1;
    for (let i = 0; i < nCount; i++) if (!used[i] && Number.isFinite(dist[i]!) && (u < 0 || isBetter(dist[i]!, trans[i]!, dist[u]!, trans[u]!))) u = i;
    if (u < 0) break;
    used[u] = 1;
    for (const e of adj[u]!) {
      const [nd, nt] = [dist[u]! + e.dist, trans[u]! + e.transition];
      if (isBetter(nd, nt, dist[e.to]!, trans[e.to]!)) { dist[e.to] = nd; trans[e.to] = nt; prev[e.to] = u; }
    }
  }
  let bestGoal = -1;
  for (const g of goalIds) if (Number.isFinite(dist[g]!) && (bestGoal < 0 || isBetter(dist[g]!, trans[g]!, dist[bestGoal]!, trans[bestGoal]!))) bestGoal = g;
  if (bestGoal < 0) return fail(`No copper path on "${spec.netName}" from ${spec.fromDesignator}.${spec.fromPin} to ${spec.toDesignator}.${spec.toPin}.`);
  const chain: number[] = [];
  for (let cur = bestGoal; cur >= 0; cur = prev[cur]!) chain.push(cur);
  chain.reverse();
  const layersTraversed: number[] = [];
  for (const nid of chain) if (layersTraversed[layersTraversed.length - 1] !== nodes[nid]!.layerId) layersTraversed.push(nodes[nid]!.layerId);
  const [shortestPathMm, layerTransitions] = [round3(dist[bestGoal]!), trans[bestGoal]!];
  const [hopFail, lenFail] = [spec.requireSameLayer !== false && layerTransitions > 0, spec.maxLengthMm !== undefined && shortestPathMm > spec.maxLengthMm + 1e-4];
  const passed = !hopFail && !lenFail;
  const lDesc = layersTraversed.map((l) => `L${l}`).join('->');
  const reason = passed ? `Continuous return path (${shortestPathMm}mm, ${layerTransitions} layer transition(s), ${lDesc}).`
    : hopFail ? `Shortest return path (${shortestPathMm}mm) crosses ${layerTransitions} layer transition(s) (${lDesc}), violating same-layer continuity.`
    : `Shortest return path (${shortestPathMm}mm) exceeds maxLengthMm (${spec.maxLengthMm}mm).`;
  return { id: spec.id, netName: spec.netName, connected: true, shortestPathMm, layerTransitions, layersTraversed, sameLayerContinuous: layerTransitions === 0, passed, reason };
}

/** Evaluates multiple ground return-path continuity specs and emits structured error findings. */
export function evaluateReturnPathContinuity(
  pcb: ParsedPcbGeometry | null | undefined, checks: ReturnPathCheckSpec[], opts?: { viaLocations?: ViaLocationHint[]; snapTolMm?: number },
): ReturnPathEvaluationResult {
  if (!pcb) return { status: 'SKIPPED', passed: true, traces: [], findings: [], summary: 'Return-path continuity check skipped (no parsed PCB geometry).' };
  const traces: ReturnPathTraceResult[] = [];
  const findings: Finding[] = [];
  for (const spec of checks) {
    const trace = traceGroundReturnPath(pcb, spec, opts);
    traces.push(trace);
    const loc = `${spec.fromDesignator}.${spec.fromPin}->${spec.toDesignator}.${spec.toPin}`;
    if (!trace.connected) { findings.push({ severity: 'error', code: 'RETURN_PATH_DISCONNECTED', message: `[${spec.id}] ${trace.reason}`, location: loc }); continue; }
    if (spec.requireSameLayer !== false && trace.layerTransitions > 0) {
      findings.push({ severity: 'error', code: 'RETURN_PATH_LAYER_HOP', location: loc, message: `[${spec.id}] Net "${spec.netName}" shortest return path (${trace.shortestPathMm}mm) from ${loc} has ${trace.layerTransitions} layer transition(s) (${trace.layersTraversed.map((l) => `L${l}`).join('->')}).` });
    }
    if (spec.maxLengthMm !== undefined && trace.shortestPathMm !== null && trace.shortestPathMm > spec.maxLengthMm + 1e-4) {
      findings.push({ severity: 'error', code: 'RETURN_PATH_TOO_LONG', location: loc, message: `[${spec.id}] Net "${spec.netName}" shortest return path (${trace.shortestPathMm}mm) from ${loc} exceeds max ${spec.maxLengthMm}mm.` });
    }
  }
  const passed = findings.every((f) => f.severity !== 'error');
  return { status: passed ? 'PASS' : 'FAIL', passed, traces, findings, summary: `Return-path continuity (${traces.filter((t) => t.passed).length}/${traces.length} passed, ${findings.length} error(s)).` };
}
