import type { Box2DMm, CopperSegmentMm, WorldPadMm } from './pcb-geometry-deep.js';
import type { ParsedPcbGeometry } from './pcb-layout-quality.js';
import type { PcbStackupSummary } from './pcb-stackup.js';

export const [COPPER_RHO_20C, COPPER_TEMPCO, OZ_TO_MM, VIA_R_OHM, DEFAULT_CONTACT_EPS_MM] = [1.68e-8, 0.00393, 0.035, 0.0005, 0.01];
const [MIN_R_OHM, DEFAULT_VIA_OUTER_MM] = [1e-6, 0.6];

export interface CopperTerminalHint { xMm: number; yMm: number; layerId?: number; }
export interface ViaLocationHint { netName: string; xMm: number; yMm: number; layers?: number[]; outerMm?: number; holeMm?: number; }
export interface PcbCopperNode { id: number; layerId: number; xMm: number; yMm: number; kind: 'endpoint' | 'split' | 'pad' | 'via' | 'pour'; widthMm: number; }
export interface PcbCopperEdge { from: number; to: number; lengthMm: number; layerTransition: number; resistanceOhm: number; kind: 'segment' | 'contact' | 'via' | 'tht_pad' | 'pour' | 'inferred_via'; }
export interface CopperConductanceSolution {
  solved: boolean; resistanceOhm: number | null; seriesSumResistanceOhm: number;
  estimationMethod: 'nodal_solved' | 'series_upper_bound'; evidenceLevel: 'solved_network' | 'heuristic_estimate';
  componentCount: number; nodeCount: number; hasPour: boolean;
  fragmented?: boolean; disconnectedExplicitTerminals?: boolean;
  confirmedOpenCircuit?: boolean; terminalSnapMissing?: boolean;
  hasUnpouredOutline?: boolean; boundsMm?: Box2DMm | null;
}
export interface NetCopperGraph {
  netName: string; nodes: PcbCopperNode[]; edges: PcbCopperEdge[]; adj: Array<Array<{ to: number; edgeIdx: number }>>;
  padNodeIds: Set<number>; viaNodeIds: Set<number>; segEndpointIds: Set<number>;
  padIdGroups: Map<WorldPadMm, number[]>; seriesSumResistanceOhm: number; hasPour: boolean; hasUnpouredOutline: boolean;
}

const round3 = (n: number): number => Number(n.toFixed(3));
const isInnerLayer = (id: number): boolean => id >= 15 && id <= 46;

export function resolveCopperOz(layerId: number, stackup?: PcbStackupSummary | null, outerOz?: number, innerOz?: number): number {
  const inner = isInnerLayer(layerId);
  if (!inner && outerOz !== undefined && Number.isFinite(outerOz) && outerOz > 0) return outerOz;
  if (inner && innerOz !== undefined && Number.isFinite(innerOz) && innerOz > 0) return innerOz;
  const exact = stackup?.layers.find((l) => l.kind === 'copper' && l.layerId === layerId && l.thicknessMm > 0);
  if (exact) return exact.thicknessMm / OZ_TO_MM;
  if (!inner) return stackup && stackup.outerCopperThicknessMm > 0 ? stackup.outerCopperThicknessMm / OZ_TO_MM : 1;
  const anyIn = stackup?.layers.find((l) => l.kind === 'copper' && isInnerLayer(l.layerId) && l.thicknessMm > 0);
  return anyIn ? anyIn.thicknessMm / OZ_TO_MM : 0.5;
}
export function computeCopperResistanceOhm(lengthMm: number, widthMm: number, copperOz = 1, tempC = 25): number {
  if (!Number.isFinite(lengthMm) || lengthMm <= 0) return 0;
  const [tC, oz, wMm] = [Number.isFinite(tempC) ? tempC : 25, Number.isFinite(copperOz) && copperOz > 0 ? copperOz : 1, Number.isFinite(widthMm) ? Math.max(0.02, widthMm) : 0.02];
  return (COPPER_RHO_20C * (1 + COPPER_TEMPCO * (tC - 20)) * (lengthMm * 1e-3)) / (wMm * 1e-3 * (oz * 35e-6));
}
function closestOnSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq)) : 0;
  return { x: x1 + t * dx, y: y1 + t * dy, t, dist: Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)) };
}
function segIntersect(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number): [number, number] | null {
  const [dax, day, dbx, dby] = [ax2 - ax1, ay2 - ay1, bx2 - bx1, by2 - by1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-9) return null;
  const [t, u] = [((bx1 - ax1) * dby - (by1 - ay1) * dbx) / denom, ((bx1 - ax1) * day - (by1 - ay1) * dax) / denom];
  return t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 ? [ax1 + t * dax, ay1 + t * day] : null;
}
const distToBox = (px: number, py: number, b: Box2DMm): number => Math.hypot(px - Math.max(b.minX, Math.min(px, b.maxX)), py - Math.max(b.minY, Math.min(py, b.maxY)));
const boxDist = (a: Box2DMm, b: Box2DMm): number => Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY));
function segToBoxContact(s: CopperSegmentMm, b: Box2DMm): { x: number; y: number; t: number; dist: number } {
  const [dx, dy] = [s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm];
  let [t0, t1] = [0, 1];
  for (const [p, q] of [[-dx, s.x1Mm - b.minX], [dx, b.maxX - s.x1Mm], [-dy, s.y1Mm - b.minY], [dy, b.maxY - s.y1Mm]] as const) {
    if (Math.abs(p) < 1e-12) { if (q < 0) { t0 = 2; break; } } else { const r = q / p; if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r); }
  }
  if (t0 <= t1) { const tb = Math.max(t0, Math.min(t1, closestOnSeg((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm).t)); return { x: s.x1Mm + tb * dx, y: s.y1Mm + tb * dy, t: tb, dist: 0 }; }
  let best = { x: s.x1Mm, y: s.y1Mm, t: 0, dist: distToBox(s.x1Mm, s.y1Mm, b) };
  const d2 = distToBox(s.x2Mm, s.y2Mm, b); if (d2 < best.dist) best = { x: s.x2Mm, y: s.y2Mm, t: 1, dist: d2 };
  for (const [cx, cy] of [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]] as const) { const c = closestOnSeg(cx, cy, s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm); if (c.dist < best.dist) best = c; }
  return best;
}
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
function padNearPoly(pad: WorldPadMm, poly: Array<[number, number]>, tol: number): boolean {
  const b = pad.box;
  if ([[(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2], [b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].some(([x, y]) => pointNearPoly(x!, y!, poly, tol))) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (segToBoxContact({ netName: '', layerId: pad.layerId, x1Mm: poly[j]![0], y1Mm: poly[j]![1], x2Mm: poly[i]![0], y2Mm: poly[i]![1], widthMm: 0 }, b).dist <= tol) return true;
  return false;
}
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
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const c = closestOnSeg(px, py, poly[j]![0], poly[j]![1], poly[i]![0], poly[i]![1]); if (c.dist < best.dist) best = { x: c.x, y: c.y, dist: c.dist }; }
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
  for (let k = 0; k + 1 < ts.length; k++) { const tm = (ts[k]! + ts[k + 1]!) / 2; if (ts[k + 1]! - ts[k]! > 1e-6 && !pointNearPoly(ax + tm * (bx - ax), ay + tm * (by - ay), poly, eps)) return false; }
  return true;
}

/** Builds physical 3D copper connectivity & conductance graph for one net (no air-gap bridging, no fabricated vias). */
export function buildNetCopperGraph(
  pcb: ParsedPcbGeometry,
  netName: string,
  opts?: {
    stackup?: PcbStackupSummary | null; copperOzOuter?: number; copperOzInner?: number; tempC?: number;
    viaLocations?: ViaLocationHint[]; contactEpsMm?: number; allowInferredVias?: boolean;
    explicitPads?: WorldPadMm[]; includePourVerticesAlways?: boolean; detectTouchingPads?: boolean; explicitTerminals?: CopperTerminalHint[];
  },
): NetCopperGraph {
  const [eps, tempC] = [opts?.contactEpsMm ?? DEFAULT_CONTACT_EPS_MM, opts?.tempC ?? 25];
  const ozOf = (l: number) => resolveCopperOz(l, opts?.stackup, opts?.copperOzOuter, opts?.copperOzInner);
  const netSegs = pcb.deep.segments.filter((s) => s.netName === netName && [s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm].every(Number.isFinite));
  const netPours = pcb.deep.pours.filter((p) => p.netName === netName && p.polygonMm.length >= 3 && p.hasPouredResult !== false);
  const hasUnpouredOutline = pcb.deep.pours.some((p) => p.netName === netName && p.polygonMm.length >= 3 && p.hasPouredResult === false);
  const viaMap = new Map<string, { xMm: number; yMm: number; outerMm: number; layers?: number[] }>();
  for (const v of pcb.vias ?? []) if (v.netName === netName && Number.isFinite(v.xMm) && Number.isFinite(v.yMm)) viaMap.set(`${round3(v.xMm)}:${round3(v.yMm)}`, { xMm: v.xMm, yMm: v.yMm, outerMm: v.outerMm > 0 ? v.outerMm : DEFAULT_VIA_OUTER_MM });
  for (const v of opts?.viaLocations ?? []) if (v.netName === netName && Number.isFinite(v.xMm) && Number.isFinite(v.yMm)) {
    const k = `${round3(v.xMm)}:${round3(v.yMm)}`; const prev = viaMap.get(k);
    viaMap.set(k, { xMm: v.xMm, yMm: v.yMm, outerMm: v.outerMm && v.outerMm > 0 ? v.outerMm : prev?.outerMm ?? DEFAULT_VIA_OUTER_MM, ...(v.layers?.length ? { layers: v.layers } : prev?.layers ? { layers: prev.layers } : {}) });
  }
  const netVias = [...viaMap.values()];
  const activeLayers = new Set<number>([1, 2, ...netSegs.map((s) => s.layerId), ...netPours.map((p) => p.layerId), ...netVias.flatMap((v) => v.layers ?? [])]);
  const [nodes, edges, adj]: [PcbCopperNode[], PcbCopperEdge[], Array<Array<{ to: number; edgeIdx: number }>>] = [[], [], []];
  const [padNodeIds, viaNodeIds, segEndpointIds, padByNodeId, padIdGroups] = [new Set<number>(), new Set<number>(), new Set<number>(), new Map<number, WorldPadMm>(), new Map<WorldPadMm, number[]>()];
  const addNode = (layerId: number, xMm: number, yMm: number, kind: PcbCopperNode['kind'], widthMm: number): number => {
    for (const n of nodes) if (n.layerId === layerId && Math.hypot(n.xMm - xMm, n.yMm - yMm) <= 1e-3) { if (widthMm > n.widthMm) n.widthMm = widthMm; return n.id; }
    const id = nodes.length; nodes.push({ id, layerId, xMm, yMm, kind, widthMm }); adj.push([]); return id;
  };
  const addEdge = (from: number, to: number, lengthMm: number, layerTransition: number, resistanceOhm: number, kind: PcbCopperEdge['kind']) => {
    if (from === to) return;
    const edgeIdx = edges.length; edges.push({ from, to, lengthMm, layerTransition, resistanceOhm: Math.max(MIN_R_OHM, resistanceOhm), kind });
    adj[from]!.push({ to, edgeIdx }); adj[to]!.push({ to: from, edgeIdx });
  };
  const linkClique = (ids: number[], tr: number, rOhm: number, kind: PcbCopperEdge['kind']) => { for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) addEdge(ids[i]!, ids[j]!, 0, tr, rOhm, kind); };
  const expPads = opts?.explicitPads ?? [];
  for (const pad of expPads) {
    const [cx, cy, pw] = [(pad.box.minX + pad.box.maxX) / 2, (pad.box.minY + pad.box.maxY) / 2, Math.max(pad.box.maxX - pad.box.minX, pad.box.maxY - pad.box.minY)];
    const ids = (pad.layerId === 12 ? [...activeLayers] : [pad.layerId]).map((l) => { const id = addNode(l, cx, cy, 'pad', pw); padNodeIds.add(id); padByNodeId.set(id, pad); return id; });
    padIdGroups.set(pad, ids); linkClique(ids, 1, VIA_R_OHM, 'tht_pad');
  }
  for (let i = 0; i < expPads.length; i++) for (let j = i + 1; j < expPads.length; j++) if (boxDist(expPads[i]!.box, expPads[j]!.box) <= eps) for (const aId of padIdGroups.get(expPads[i]!) ?? []) for (const bId of padIdGroups.get(expPads[j]!) ?? []) if (nodes[aId]!.layerId === nodes[bId]!.layerId) addEdge(aId, bId, Math.hypot(nodes[aId]!.xMm - nodes[bId]!.xMm, nodes[aId]!.yMm - nodes[bId]!.yMm), 0, MIN_R_OHM, 'contact');
  const viaRecs = netVias.map((v) => {
    const layerNodes = new Map<number, number>();
    const ids = (v.layers?.length ? [...new Set(v.layers)] : [...activeLayers]).map((l) => { const id = addNode(l, v.xMm, v.yMm, 'via', v.outerMm); viaNodeIds.add(id); layerNodes.set(l, id); return id; });
    linkClique(ids, 1, VIA_R_OHM, 'via'); return { xMm: v.xMm, yMm: v.yMm, radius: v.outerMm / 2, layerNodes };
  });
  if (opts?.detectTouchingPads && (netSegs.length > 0 || netPours.length > 0)) {
    const isExp = (p: WorldPadMm) => expPads.some((ep) => ep === p || (ep.designator === p.designator && ep.padNum === p.padNum && ep.layerId === p.layerId));
    for (const pad of pcb.deep.worldPads) {
      if (pad.layerId !== 12 || isExp(pad)) continue;
      const segLayers = new Set<number>();
      for (const s of netSegs) if (segToBoxContact(s, pad.box).dist <= s.widthMm / 2 + eps) segLayers.add(s.layerId);
      const pourLayers = netPours.filter((p) => padNearPoly(pad, p.polygonMm, eps)).map((p) => p.layerId);
      const expLayers = expPads.filter((ep) => boxDist(ep.box, pad.box) <= eps).flatMap((ep) => (padIdGroups.get(ep) ?? []).map((id) => nodes[id]!.layerId));
      if (segLayers.size === 0 && pourLayers.length === 0 && expLayers.length === 0) continue;
      if (segLayers.size === 0 && expLayers.length === 0) {
        const otherNet = pcb.deep.segments.some((s) => s.netName !== netName && segToBoxContact(s, pad.box).dist <= s.widthMm / 2 + eps)
          || (pcb.vias ?? []).some((v) => v.netName !== netName && distToBox(v.xMm, v.yMm, pad.box) <= (v.outerMm > 0 ? v.outerMm / 2 : DEFAULT_VIA_OUTER_MM / 2) + eps);
        if (otherNet) continue;
      }
      const contactedLayers = new Set<number>([...segLayers, ...pourLayers, ...expLayers]);
      for (const vr of viaRecs) if (distToBox(vr.xMm, vr.yMm, pad.box) <= vr.radius + eps) for (const l of vr.layerNodes.keys()) contactedLayers.add(l);
      if (segLayers.size === 0 && expLayers.length === 0 && contactedLayers.size < 2) continue;
      const [cx, cy, pw] = [(pad.box.minX + pad.box.maxX) / 2, (pad.box.minY + pad.box.maxY) / 2, Math.max(pad.box.maxX - pad.box.minX, pad.box.maxY - pad.box.minY)];
      const ids = [...contactedLayers].map((l) => { const id = addNode(l, cx, cy, 'pad', pw); padNodeIds.add(id); padByNodeId.set(id, pad); return id; });
      padIdGroups.set(pad, ids); linkClique(ids, 1, VIA_R_OHM, 'tht_pad');
      for (const ep of expPads) if (boxDist(ep.box, pad.box) <= eps) for (const aId of ids) for (const bId of padIdGroups.get(ep) ?? []) if (nodes[aId]!.layerId === nodes[bId]!.layerId) addEdge(aId, bId, Math.hypot(nodes[aId]!.xMm - nodes[bId]!.xMm, nodes[aId]!.yMm - nodes[bId]!.yMm), 0, MIN_R_OHM, 'contact');
    }
  }
  const expTerms = (opts?.explicitTerminals ?? []).filter((q) => Number.isFinite(q.xMm) && Number.isFinite(q.yMm));
  const splits = netSegs.map((s) => [{ x: s.x1Mm, y: s.y1Mm, t: 0 }, { x: s.x2Mm, y: s.y2Mm, t: 1 }]);
  for (const q of expTerms) for (let i = 0; i < netSegs.length; i++) {
    const s = netSegs[i]!; if (q.layerId !== undefined && s.layerId !== q.layerId) continue;
    const c = closestOnSeg(q.xMm, q.yMm, s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm); if (c.dist <= s.widthMm / 2 + eps) splits[i]!.push(c);
  }
  const contacts: Array<{ layerId: number; ax: number; ay: number; bx: number; by: number; dist: number; widthMm: number }> = [];
  for (let i = 0; i < netSegs.length; i++) {
    const a = netSegs[i]!;
    for (let j = i + 1; j < netSegs.length; j++) {
      const [b, margin] = [netSegs[j]!, (a.widthMm + netSegs[j]!.widthMm) / 2 + eps];
      if (a.layerId !== b.layerId || Math.max(a.x1Mm, a.x2Mm) + margin < Math.min(b.x1Mm, b.x2Mm) || Math.max(b.x1Mm, b.x2Mm) + margin < Math.min(a.x1Mm, a.x2Mm) || Math.max(a.y1Mm, a.y2Mm) + margin < Math.min(b.y1Mm, b.y2Mm) || Math.max(b.y1Mm, b.y2Mm) + margin < Math.min(a.y1Mm, a.y2Mm)) continue;
      const hit = segIntersect(a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm);
      if (hit) { splits[i]!.push(closestOnSeg(hit[0], hit[1], a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm)); splits[j]!.push(closestOnSeg(hit[0], hit[1], b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm)); continue; }
      const cands = [
        { p: closestOnSeg(a.x1Mm, a.y1Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm), dst: j, sx: a.x1Mm, sy: a.y1Mm }, { p: closestOnSeg(a.x2Mm, a.y2Mm, b.x1Mm, b.y1Mm, b.x2Mm, b.y2Mm), dst: j, sx: a.x2Mm, sy: a.y2Mm },
        { p: closestOnSeg(b.x1Mm, b.y1Mm, a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm), dst: i, sx: b.x1Mm, sy: b.y1Mm }, { p: closestOnSeg(b.x2Mm, b.y2Mm, a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm), dst: i, sx: b.x2Mm, sy: b.y2Mm },
      ];
      let touched = false; for (const c of cands) if (c.p.dist <= 1e-3) { touched = true; splits[c.dst]!.push(c.p); }
      if (touched) continue;
      const best = cands.reduce((x, y) => (y.p.dist < x.p.dist ? y : x));
      if (best.p.dist <= margin) { splits[best.dst]!.push(best.p); contacts.push({ layerId: a.layerId, ax: best.sx, ay: best.sy, bx: best.p.x, by: best.p.y, dist: best.p.dist, widthMm: Math.max(a.widthMm, b.widthMm) }); }
    }
    for (const [nid, pad] of padByNodeId) if (nodes[nid]!.layerId === a.layerId) {
      const c = segToBoxContact(a, pad.box);
      if (c.dist <= a.widthMm / 2 + eps) { splits[i]!.push(c); const [cx, cy] = [(pad.box.minX + pad.box.maxX) / 2, (pad.box.minY + pad.box.maxY) / 2]; const dc = Math.hypot(c.x - cx, c.y - cy); if (dc > 1e-3) contacts.push({ layerId: a.layerId, ax: c.x, ay: c.y, bx: cx, by: cy, dist: dc, widthMm: Math.max(a.widthMm, 0.4) }); }
    }
    for (const vr of viaRecs) if (vr.layerNodes.has(a.layerId)) { const c = closestOnSeg(vr.xMm, vr.yMm, a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm); if (c.dist <= vr.radius + a.widthMm / 2 + eps) { splits[i]!.push(c); if (c.dist > 1e-3) contacts.push({ layerId: a.layerId, ax: c.x, ay: c.y, bx: vr.xMm, by: vr.yMm, dist: c.dist, widthMm: Math.max(a.widthMm, vr.radius * 2) }); } }
    for (const pour of netPours) if (pour.layerId === a.layerId) for (let pi = 0, pj = pour.polygonMm.length - 1; pi < pour.polygonMm.length; pj = pi++) { const hit = segIntersect(a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm, pour.polygonMm[pj]![0], pour.polygonMm[pj]![1], pour.polygonMm[pi]![0], pour.polygonMm[pi]![1]); if (hit) splits[i]!.push(closestOnSeg(hit[0], hit[1], a.x1Mm, a.y1Mm, a.x2Mm, a.y2Mm)); }
  }

  let seriesSumResistanceOhm = 0;
  for (let i = 0; i < netSegs.length; i++) {
    const [s, oz] = [netSegs[i]!, ozOf(netSegs[i]!.layerId)];
    seriesSumResistanceOhm += computeCopperResistanceOhm(Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm), s.widthMm, oz, tempC);
    const pts = splits[i]!.sort((p1, p2) => p1.t - p2.t);
    for (let k = 0, prevId = -1; k < pts.length; k++) {
      const id = addNode(s.layerId, pts[k]!.x, pts[k]!.y, k === 0 || k === pts.length - 1 ? 'endpoint' : 'split', s.widthMm);
      if (k === 0 || k === pts.length - 1) segEndpointIds.add(id);
      if (prevId >= 0 && prevId !== id) { const len = Math.hypot(nodes[id]!.xMm - nodes[prevId]!.xMm, nodes[id]!.yMm - nodes[prevId]!.yMm); addEdge(prevId, id, len, 0, computeCopperResistanceOhm(len, s.widthMm, oz, tempC), 'segment'); }
      prevId = id;
    }
  }
  for (const c of contacts) addEdge(addNode(c.layerId, c.ax, c.ay, 'split', c.widthMm), addNode(c.layerId, c.bx, c.by, 'split', c.widthMm), c.dist, 0, computeCopperResistanceOhm(c.dist, c.widthMm, ozOf(c.layerId), tempC), 'contact');
  for (const vr of viaRecs) for (const [nid, pad] of padByNodeId) {
    const vid = vr.layerNodes.get(nodes[nid]!.layerId);
    if (vid !== undefined && distToBox(vr.xMm, vr.yMm, pad.box) <= vr.radius + eps) { const d = Math.hypot(vr.xMm - nodes[nid]!.xMm, vr.yMm - nodes[nid]!.yMm); addEdge(vid, nid, d, 0, computeCopperResistanceOhm(d, Math.max(0.4, vr.radius * 2), ozOf(nodes[nid]!.layerId), tempC), 'contact'); }
  }
  if (opts?.detectTouchingPads && netSegs.length > 0) {
    for (const id of segEndpointIds) {
      const n = nodes[id]!;
      for (const pad of pcb.deep.worldPads) if ((pad.layerId === n.layerId || pad.layerId === 12) && distToBox(n.xMm, n.yMm, pad.box) <= n.widthMm / 2 + eps) { padNodeIds.add(id); break; }
    }
  }
  if (opts?.allowInferredVias === true) {
    const epsList = [...segEndpointIds];
    for (let i = 0; i < epsList.length; i++) for (let j = i + 1; j < epsList.length; j++) { const [a, b] = [nodes[epsList[i]!]!, nodes[epsList[j]!]!]; const d = Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm); if (a.layerId !== b.layerId && d <= (a.widthMm + b.widthMm) / 2 + eps) addEdge(a.id, b.id, d, 1, VIA_R_OHM, 'inferred_via'); }
  }
  for (const pour of netPours) {
    const poly = pour.polygonMm;
    const touching = nodes.filter((n) => n.layerId === pour.layerId && ((padByNodeId.has(n.id) && padNearPoly(padByNodeId.get(n.id)!, poly, eps)) || pointNearPoly(n.xMm, n.yMm, poly, (n.widthMm > 0 ? n.widthMm / 2 : 0) + eps)));
    const expPourPts = expTerms.filter((q) => (q.layerId === undefined || pour.layerId === q.layerId) && pointNearPoly(q.xMm, q.yMm, poly, eps)).map((q) => (pointNearPoly(q.xMm, q.yMm, poly, 1e-5) ? { x: q.xMm, y: q.yMm } : closestOnPolyBoundary(q.xMm, q.yMm, poly)));
    if (touching.length === 0 && expPourPts.length === 0 && !opts?.includePourVerticesAlways) continue;
    const [oz, wEff, pourNodeIds] = [ozOf(pour.layerId), Math.max(1, Math.sqrt(Math.max(1, pour.areaMm2))), new Set<number>()];
    for (const n of touching) {
      if (pointNearPoly(n.xMm, n.yMm, poly, 1e-5)) pourNodeIds.add(n.id);
      else { const e = closestOnPolyBoundary(n.xMm, n.yMm, poly); const eid = addNode(pour.layerId, e.x, e.y, 'pour', 0); addEdge(n.id, eid, e.dist, 0, computeCopperResistanceOhm(e.dist, Math.max(0.2, n.widthMm), oz, tempC), 'contact'); pourNodeIds.add(eid); }
    }
    for (const p of expPourPts) pourNodeIds.add(addNode(pour.layerId, p.x, p.y, 'pour', 0));
    const vertIds = poly.map(([vx, vy]) => addNode(pour.layerId, vx, vy, 'pour', 0));
    for (const vid of vertIds) pourNodeIds.add(vid);
    const plist = [...pourNodeIds].map((id) => nodes[id]!);
    const connectPair = (a: PcbCopperNode, b: PcbCopperNode) => { if (a.id !== b.id && segmentInsidePolygon(a.xMm, a.yMm, b.xMm, b.yMm, poly)) { const d = Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm); addEdge(a.id, b.id, d, 0, Math.max(1e-5, computeCopperResistanceOhm(d, wEff, oz, tempC)), 'pour'); } };
    if (plist.length <= 80) { for (let i = 0; i < plist.length; i++) for (let j = i + 1; j < plist.length; j++) connectPair(plist[i]!, plist[j]!); }
    else for (const a of plist) { for (const vid of vertIds) connectPair(a, nodes[vid]!); for (const b of plist.filter((x) => x.id !== a.id).sort((x, y) => Math.hypot(x.xMm - a.xMm, x.yMm - a.yMm) - Math.hypot(y.xMm - a.xMm, y.yMm - a.yMm)).slice(0, 12)) connectPair(a, b); }
  }
  return { netName, nodes, edges, adj, padNodeIds, viaNodeIds, segEndpointIds, padIdGroups, seriesSumResistanceOhm, hasPour: netPours.length > 0, hasUnpouredOutline };
}

function solveKclResistanceOhm(g: NetCopperGraph, compSet: Set<number>, srcId: number, loadId: number): number | null {
  if (srcId === loadId) return 0;
  const cond = new Map<number, Map<number, number>>([...compSet].map((id) => [id, new Map()]));
  const addC = (u: number, v: number, val: number) => { if (u !== v && val > 0) { const m = cond.get(u)!; m.set(v, (m.get(v) ?? 0) + val); } };
  for (const e of g.edges) if (compSet.has(e.from) && compSet.has(e.to)) { const val = 1 / Math.max(MIN_R_OHM, e.resistanceOhm); addC(e.from, e.to, val); addC(e.to, e.from, val); }
  const q = [...cond.keys()].filter((id) => id !== srcId && id !== loadId && (cond.get(id)?.size ?? 0) <= 2);
  while (q.length > 0) {
    const u = q.pop()!; const nbrs = cond.get(u);
    if (!nbrs || u === srcId || u === loadId || nbrs.size > 2) continue;
    const ent = [...nbrs.entries()]; cond.delete(u);
    for (const [v] of ent) cond.get(v)?.delete(u);
    if (ent.length === 2) { const geq = (ent[0]![1] * ent[1]![1]) / (ent[0]![1] + ent[1]![1]); addC(ent[0]![0], ent[1]![0], geq); addC(ent[1]![0], ent[0]![0], geq); }
    for (const [v] of ent) if (v !== srcId && v !== loadId && (cond.get(v)?.size ?? 0) <= 2) q.push(v);
  }
  const active = [...cond.keys()].filter((id) => id !== loadId);
  const idx = new Map<number, number>(active.map((id, i) => [id, i]));
  const srcRow = idx.get(srcId);
  if (srcRow === undefined || active.length === 0 || active.length > 600) return null;
  const [n, mat, rhs] = [active.length, new Float64Array(active.length * active.length), new Float64Array(active.length)];
  rhs[srcRow] = 1;
  for (const [u, nbrs] of cond) {
    const ru = idx.get(u);
    for (const [v, val] of nbrs) { if (ru !== undefined) mat[ru * n + ru] = mat[ru * n + ru]! + val; const rv = idx.get(v); if (ru !== undefined && rv !== undefined) mat[ru * n + rv] = mat[ru * n + rv]! - val; }
  }
  for (let col = 0; col < n; col++) {
    let [piv, bestAbs] = [col, Math.abs(mat[col * n + col]!)];
    for (let r = col + 1; r < n; r++) { const a = Math.abs(mat[r * n + col]!); if (a > bestAbs) { bestAbs = a; piv = r; } }
    if (bestAbs < 1e-18) return null;
    if (piv !== col) { for (let c = col; c < n; c++) { const tmp = mat[col * n + c]!; mat[col * n + c] = mat[piv * n + c]!; mat[piv * n + c] = tmp; } const tb = rhs[col]!; rhs[col] = rhs[piv]!; rhs[piv] = tb; }
    const diag = mat[col * n + col]!;
    for (let r = col + 1; r < n; r++) { const f = mat[r * n + col]! / diag; if (Math.abs(f) < 1e-18) continue; for (let c = col + 1; c < n; c++) mat[r * n + c] = mat[r * n + c]! - f * mat[col * n + c]!; rhs[r] = rhs[r]! - f * rhs[col]!; }
  }
  const sol = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let sum = rhs[r]!; for (let c = r + 1; c < n; c++) sum -= mat[r * n + c]! * sol[c]!; sol[r] = sum / mat[r * n + r]!; }
  return Number.isFinite(sol[srcRow]!) && sol[srcRow]! > 0 ? sol[srcRow]! : null;
}

function dijkstraResistances(g: NetCopperGraph, compSet: Set<number>, src: number): Map<number, number> {
  const [dist, done] = [new Map<number, number>([[src, 0]]), new Set<number>()];
  while (done.size < compSet.size) {
    let [u, best] = [-1, Infinity];
    for (const [k, d] of dist) if (!done.has(k) && d < best) { best = d; u = k; }
    if (u < 0) break;
    done.add(u);
    for (const a of g.adj[u]!) if (compSet.has(a.to)) { const nd = best + g.edges[a.edgeIdx]!.resistanceOhm; if (nd < (dist.get(a.to) ?? Infinity)) dist.set(a.to, nd); }
  }
  return dist;
}

function pickTerminals(g: NetCopperGraph, comp: number[]): [number, number] | null {
  if (comp.length < 2) return null;
  const compSet = new Set(comp);
  const nbrCount = (id: number, set: Set<number>) => new Set(g.adj[id]!.map((a) => a.to).filter((t) => set.has(t))).size;
  const [padC, deg1C, juncC] = [comp.filter((id) => g.padNodeIds.has(id)), comp.filter((id) => nbrCount(id, compSet) === 1), comp.filter((id) => nbrCount(id, compSet) >= 3)];
  let cands: number[];
  if (padC.length >= 2) cands = padC;
  else if (deg1C.length >= 2) cands = deg1C;
  else if (juncC.length >= 2) cands = juncC;
  else {
    const [core, rem] = [new Set(comp), comp.filter((id) => nbrCount(id, compSet) <= 1)];
    while (rem.length > 0) { const u = rem.pop()!; if (!core.delete(u)) continue; for (const a of g.adj[u]!) if (core.has(a.to) && nbrCount(a.to, core) <= 1) rem.push(a.to); }
    cands = core.size >= 2 ? [...core] : comp;
  }
  const seeds = cands.length <= 40 ? cands : [...new Set([
    cands.reduce((a, b) => (g.nodes[b]!.xMm < g.nodes[a]!.xMm ? b : a)), cands.reduce((a, b) => (g.nodes[b]!.xMm > g.nodes[a]!.xMm ? b : a)),
    cands.reduce((a, b) => (g.nodes[b]!.yMm < g.nodes[a]!.yMm ? b : a)), cands.reduce((a, b) => (g.nodes[b]!.yMm > g.nodes[a]!.yMm ? b : a)),
  ])];
  let [bestPair, bestR]: [[number, number] | null, number] = [null, -1];
  const evalFrom = (s: number) => {
    const dmap = dijkstraResistances(g, compSet, s);
    let [far, farR] = [-1, -1];
    for (const t of cands) if (t !== s) { const r = dmap.get(t) ?? -1; if (r > farR + 1e-12) { farR = r; far = t; } if (r > bestR + 1e-12) { bestR = r; bestPair = [s, t]; } }
    return far;
  };
  for (const s of seeds) { const f = evalFrom(s); if (cands.length > 40 && f >= 0) evalFrom(f); }
  return bestPair;
}

/** Exact KCL nodal DC conductance solver for a net's physical copper graph (parallel paths & dangling stubs handled accurately). */
export function solveNetEffectiveDcResistanceOhm(
  pcb: ParsedPcbGeometry,
  netName: string,
  opts?: {
    stackup?: PcbStackupSummary | null; copperOzOuter?: number; copperOzInner?: number; tempC?: number;
    viaLocations?: ViaLocationHint[]; contactEpsMm?: number; sourceNode?: CopperTerminalHint; loadNode?: CopperTerminalHint;
  },
): CopperConductanceSolution {
  const g = buildNetCopperGraph(pcb, netName, { ...opts, includePourVerticesAlways: true, detectTouchingPads: true, ...(opts?.sourceNode && opts?.loadNode ? { explicitTerminals: [opts.sourceNode, opts.loadNode] } : {}) });
  const ozDef = resolveCopperOz(1, opts?.stackup, opts?.copperOzOuter, opts?.copperOzInner);
  const arcR = pcb.deep.arcs.filter((a) => a.netName === netName).reduce((s, a) => s + computeCopperResistanceOhm(a.lengthMm, a.widthMm, resolveCopperOz(a.layerId, opts?.stackup, opts?.copperOzOuter, opts?.copperOzInner), opts?.tempC), 0);
  const fb = pcb.tracksByNet[netName];
  const statR = g.nodes.length === 0 && arcR === 0 && fb && fb.segmentCount > 0 && fb.totalLengthMm > 0 ? computeCopperResistanceOhm(fb.totalLengthMm, fb.minWidthMm > 0 ? fb.minWidthMm : 0.25, ozDef, opts?.tempC) : 0;
  const seriesSumResistanceOhm = g.seriesSumResistanceOhm + arcR + statR + (fb?.viaCount ?? 0) * VIA_R_OHM;
  const [seen, comps] = [new Set<number>(), [] as number[][]];
  for (const n of g.nodes) if (!seen.has(n.id)) {
    const [comp, st] = [[] as number[], [n.id]]; seen.add(n.id);
    while (st.length > 0) { const u = st.pop()!; comp.push(u); for (const a of g.adj[u]!) if (!seen.has(a.to)) { seen.add(a.to); st.push(a.to); } }
    comps.push(comp);
  }
  let boundsMm: Box2DMm | null = null;
  if (g.nodes.length > 0) {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of g.nodes) { if (n.xMm < minX) minX = n.xMm; if (n.xMm > maxX) maxX = n.xMm; if (n.yMm < minY) minY = n.yMm; if (n.yMm > maxY) maxY = n.yMm; }
    boundsMm = { minX, minY, maxX, maxY };
  }
  const fragmented = comps.length > 1;
  const fail = (r: number | null): CopperConductanceSolution => ({
    solved: false, resistanceOhm: r, seriesSumResistanceOhm, estimationMethod: 'series_upper_bound',
    evidenceLevel: 'heuristic_estimate', componentCount: comps.length, nodeCount: g.nodes.length, hasPour: g.hasPour,
    fragmented, hasUnpouredOutline: g.hasUnpouredOutline, boundsMm,
  });
  const [eps, padByNode] = [opts?.contactEpsMm ?? DEFAULT_CONTACT_EPS_MM, new Map<number, WorldPadMm>()];
  for (const [pad, ids] of g.padIdGroups) for (const id of ids) padByNode.set(id, pad);
  const snap = (q: CopperTerminalHint): number | null => {
    if (!Number.isFinite(q.xMm) || !Number.isFinite(q.yMm)) return null;
    let [bestId, bestD] = [-1, Infinity];
    for (const n of g.nodes) if (q.layerId === undefined || n.layerId === q.layerId) {
      const pad = padByNode.get(n.id);
      const d = pad ? distToBox(q.xMm, q.yMm, pad.box) : Math.hypot(n.xMm - q.xMm, n.yMm - q.yMm);
      if (d <= (pad || n.kind === 'pour' ? eps : n.widthMm / 2 + eps) && d < bestD) { bestD = d; bestId = n.id; }
    }
    if (bestId < 0 && padByNode.size > 0) for (const s of pcb.deep.segments) if (s.netName === netName && (q.layerId === undefined || s.layerId === q.layerId)) {
      const c = closestOnSeg(q.xMm, q.yMm, s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm);
      if (c.dist <= s.widthMm / 2 + eps && c.dist < bestD) { const hit = g.nodes.find((n) => n.layerId === s.layerId && Math.hypot(n.xMm - c.x, n.yMm - c.y) <= 1e-3); if (hit) { bestD = c.dist; bestId = hit.id; } }
    }
    return bestId >= 0 ? bestId : null;
  };
  let [targetComp, pair]: [number[] | null, [number, number] | null] = [null, null];
  if (opts?.sourceNode && opts?.loadNode) {
    const [sId, lId] = [snap(opts.sourceNode), snap(opts.loadNode)];
    if (sId === null || lId === null) return { ...fail(null), disconnectedExplicitTerminals: true, confirmedOpenCircuit: false, terminalSnapMissing: true };
    targetComp = comps.find((c) => c.includes(sId) && c.includes(lId)) ?? null;
    if (!targetComp) return { ...fail(null), disconnectedExplicitTerminals: true, confirmedOpenCircuit: true, terminalSnapMissing: false };
    pair = [sId, lId];
  } else {
    if (g.nodes.length < 2 || fragmented) return fail(seriesSumResistanceOhm > 0 ? seriesSumResistanceOhm : null);
    targetComp = comps[0]!;
    pair = pickTerminals(g, targetComp);
  }
  if (!targetComp || !pair) return fail(seriesSumResistanceOhm > 0 ? seriesSumResistanceOhm : null);
  const rEff = solveKclResistanceOhm(g, new Set(targetComp), pair[0], pair[1]);
  return rEff === null ? fail(seriesSumResistanceOhm > 0 ? seriesSumResistanceOhm : null)
    : {
      solved: true, resistanceOhm: rEff, seriesSumResistanceOhm, estimationMethod: 'nodal_solved',
      evidenceLevel: 'solved_network', componentCount: comps.length, nodeCount: g.nodes.length, hasPour: g.hasPour,
      fragmented, hasUnpouredOutline: g.hasUnpouredOutline, boundsMm,
    };
}
