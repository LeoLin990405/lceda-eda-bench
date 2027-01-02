import {
  buildNetCopperGraph,
  computeCopperResistanceOhm,
  DEFAULT_CONTACT_EPS_MM,
  OZ_TO_MM,
  resolveCopperOz,
  solveNetEffectiveDcResistanceOhm,
  VIA_R_OHM,
  type CopperTerminalHint,
  type ViaLocationHint,
} from './pcb-copper-graph.js';
import type { Box2DMm } from './pcb-geometry-deep.js';
import type { ParsedPcbGeometry } from './pcb-layout-quality.js';
import type { PcbStackupSummary } from './pcb-stackup.js';
import { inferRailVoltageV } from './power-tree.js';
import type { LayerResult } from './types.js';

export type { CopperTerminalHint, ViaLocationHint };
export type PowerDropEvidenceLevel = 'solved_network' | 'heuristic_estimate';
export type ReturnPathStatus = 'nodal_solved' | 'solid_pour_verified' | 'series_upper_bound' | 'missing_unverified' | 'fragmented_unverified' | 'remote_unverified';

type Finding = LayerResult['findings'][number];
const VIA_L_NH = 0.8;
const MAX_LOCAL_RETURN_DIST_MM = 25;
const GND_RETURN_RE = /^(?:GND|PGND|DGND|AGND)$/i;
const boxDist = (a: Box2DMm, b: Box2DMm): number => Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY));

export interface NetParasiticSummary {
  netName: string; segmentCount: number; totalLengthMm: number; minWidthMm: number; viaCount: number;
  seriesResistanceOhm: number; seriesInductanceNh: number; copperThicknessUm: number; tempC: number;
}
export interface PowerDropCheckEntry {
  powerNet: string; returnNet: string; loadCurrentA: number; loopResistanceOhm: number; loopInductanceNh: number;
  irDropMv: number; railVoltageV: number | null; irDropPct: number | null; status: 'PASS' | 'WARN' | 'FAIL';
  powerResistanceOhm?: number; returnResistanceOhm?: number | null; returnPathStatus?: ReturnPathStatus;
  estimationMethod?: 'nodal_solved' | 'series_upper_bound'; evidenceLevel?: PowerDropEvidenceLevel;
  openCircuitConfirmed?: boolean;
}
export interface PostLayoutPowerDropResult {
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED'; passed: boolean;
  evidenceLevel?: PowerDropEvidenceLevel;
  netParasitics: Record<string, NetParasiticSummary>;
  powerDropChecks: PowerDropCheckEntry[];
  findings: LayerResult['findings']; summary: string;
}
export interface ReturnPathCheckSpec {
  id: string; netName: string; fromDesignator: string; fromPin: string; toDesignator: string; toPin: string;
  requireSameLayer?: boolean; maxLengthMm?: number;
}
export interface ReturnPathTraceResult {
  id: string; netName: string; connected: boolean; shortestPathMm: number | null; layerTransitions: number;
  layersTraversed: number[]; sameLayerContinuous: boolean; passed: boolean; reason: string;
  evidenceLevel?: 'verified_physical' | 'inferred_unverified' | 'unpoured_outline_unverified';
}
export interface ReturnPathEvaluationResult {
  status: 'PASS' | 'FAIL' | 'SKIPPED'; passed: boolean; traces: ReturnPathTraceResult[];
  findings: LayerResult['findings']; summary: string;
}

const round3 = (n: number): number => Number(n.toFixed(3));
const round6 = (n: number): number => Number(n.toFixed(6));

/** Exact copper segment DC resistance (Ohm) and Rosa rectangular strip self-inductance (nH). */
export function computeCopperSegmentParasitics(seg: {
  lengthMm: number; widthMm: number; copperOz?: number; tempC?: number;
}): { resistanceOhm: number; inductanceNh: number } {
  if (!Number.isFinite(seg.lengthMm) || seg.lengthMm <= 0) return { resistanceOhm: 0, inductanceNh: 0 };
  const tempC = Number.isFinite(seg.tempC) ? (seg.tempC as number) : 25;
  const oz = Number.isFinite(seg.copperOz) && (seg.copperOz as number) > 0 ? (seg.copperOz as number) : 1;
  const wMm = Number.isFinite(seg.widthMm) ? Math.max(0.02, seg.widthMm) : 0.02;
  const resistanceOhm = computeCopperResistanceOhm(seg.lengthMm, wMm, oz, tempC);
  const inductanceNh = Math.max(0, 0.2 * seg.lengthMm * (Math.log((2 * seg.lengthMm) / (wMm + oz * OZ_TO_MM)) + 0.5));
  return { resistanceOhm, inductanceNh };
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

function selectGroundReturnNet(powerNet: string, nets: Record<string, NetParasiticSummary>, pcb: ParsedPcbGeometry): string {
  const gnds = [...new Set<string>([...Object.keys(nets), ...pcb.deep.pours.map((p) => p.netName)])].filter((n) => GND_RETURN_RE.test(n)).sort();
  if (gnds.length === 0) return 'GND';
  const ci = (t: string) => gnds.find((n) => n.toUpperCase() === t);
  if (/^A(?:VDD|VCC|PWR)/i.test(powerNet)) return ci('AGND') ?? ci('GND') ?? gnds[0]!;
  if (/^P(?:VDD|VCC|WR)/i.test(powerNet)) return ci('PGND') ?? ci('GND') ?? gnds[0]!;
  if (/^D(?:VDD|VCC)/i.test(powerNet)) return ci('DGND') ?? ci('GND') ?? gnds[0]!;
  return ci('GND') ?? ci('PGND') ?? ci('DGND') ?? ci('AGND') ?? gnds[0]!;
}

/** Evaluates post-route copper IR drop (via KCL nodal DC conductance solver) & loop inductance across positive power rails. */
export function evaluatePostRoutePowerDrop(input: {
  pcb?: ParsedPcbGeometry | null; stackup?: PcbStackupSummary | null; defaultLoadCurrentA?: number;
  loadCurrentByNetA?: Record<string, number>; viaLocations?: ViaLocationHint[];
  terminalsByNet?: Record<string, { sourceNode: CopperTerminalHint; loadNode: CopperTerminalHint }>;
  tempC?: number; warnDropMv?: number; maxDropMv?: number; maxDropPct?: number;
}): PostLayoutPowerDropResult {
  if (!input.pcb) {
    return {
      status: 'SKIPPED', passed: true, evidenceLevel: 'heuristic_estimate', netParasitics: {},
      powerDropChecks: [], findings: [], summary: 'Post-layout power drop check skipped (no parsed PCB geometry).',
    };
  }
  const hasExplicitDefaultLoad = input.defaultLoadCurrentA !== undefined && Number.isFinite(input.defaultLoadCurrentA) && input.defaultLoadCurrentA >= 0;
  const [tempC, defaultLoadA, warnDropMv, maxDropMv, maxDropPct] = [
    input.tempC ?? 25, hasExplicitDefaultLoad ? input.defaultLoadCurrentA! : 0.5,
    input.warnDropMv ?? 50, input.maxDropMv ?? 150, input.maxDropPct ?? 3,
  ];
  const netParasitics = extractNetTraceParasitics(input.pcb, { stackup: input.stackup, tempC });
  const findings: Finding[] = [];
  const powerDropChecks: PowerDropCheckEntry[] = [];
  const gndCache = new Map<string, ReturnType<typeof solveNetEffectiveDcResistanceOhm>>();
  const getTerms = (net: string) => (input.terminalsByNet && Object.prototype.hasOwnProperty.call(input.terminalsByNet, net) ? input.terminalsByNet[net] : undefined);
  const solveCached = (net: string) => {
    let sol = gndCache.get(net);
    if (!sol) {
      const terms = getTerms(net);
      sol = solveNetEffectiveDcResistanceOhm(input.pcb!, net, {
        stackup: input.stackup, tempC, viaLocations: input.viaLocations,
        ...(terms ? { sourceNode: terms.sourceNode, loadNode: terms.loadNode } : {}),
      });
      gndCache.set(net, sol);
    }
    return sol;
  };

  const candidateNets = [...new Set([...Object.keys(netParasitics), ...Object.keys(input.terminalsByNet ?? {})])].sort();
  for (const netName of candidateNets) {
    const pwr = netParasitics[netName];
    const netTerms = getTerms(netName);
    const hasExplicitTerminals = Boolean(netTerms && !GND_RETURN_RE.test(netName));
    if (!hasExplicitTerminals && (!pwr || (pwr.segmentCount === 0 && pwr.viaCount === 0))) continue;
    const railVoltageV = inferRailVoltageV(netName);
    const hasExplicitNetLoad = input.loadCurrentByNetA !== undefined && Object.prototype.hasOwnProperty.call(input.loadCurrentByNetA, netName) && Number.isFinite(input.loadCurrentByNetA[netName]) && !GND_RETURN_RE.test(netName);
    if ((railVoltageV === null || railVoltageV <= 0) && !hasExplicitNetLoad && !hasExplicitTerminals) continue;

    const pwrSol = solveNetEffectiveDcResistanceOhm(input.pcb, netName, {
      stackup: input.stackup, tempC, viaLocations: input.viaLocations,
      ...(netTerms ? { sourceNode: netTerms.sourceNode, loadNode: netTerms.loadNode } : {}),
    });
    const pwrOpenCircuit = pwrSol.confirmedOpenCircuit === true;
    const pwrSnapMissing = pwrSol.terminalSnapMissing === true && !pwrOpenCircuit;
    const pwrFragmented = pwrSol.fragmented === true || pwrSol.componentCount > 1;
    const pwrSolved = !pwrOpenCircuit && !pwrSnapMissing && !pwrFragmented && pwrSol.solved && pwrSol.resistanceOhm !== null && pwrSol.estimationMethod === 'nodal_solved';
    const powerR = pwrSolved ? pwrSol.resistanceOhm! : (pwr?.seriesResistanceOhm ?? 0);

    const returnNet = selectGroundReturnNet(netName, netParasitics, input.pcb);
    const gnd = netParasitics[returnNet];
    const gndSol = solveCached(returnNet);
    const gndOpenCircuit = gndSol.confirmedOpenCircuit === true;
    const gndSnapMissing = gndSol.terminalSnapMissing === true && !gndOpenCircuit;
    const gndHasCopper = gndSol.nodeCount > 0 || gndSol.hasPour || (gnd?.segmentCount ?? 0) > 0;
    const gndFragmented = gndSol.fragmented === true || gndSol.componentCount > 1;
    const gndDistMm = pwrSol.boundsMm && gndSol.boundsMm ? boxDist(pwrSol.boundsMm, gndSol.boundsMm) : null;
    const gndRemote = gndDistMm !== null && gndDistMm > MAX_LOCAL_RETURN_DIST_MM;
    let returnR: number | null;
    let returnPathStatus: ReturnPathStatus;
    if (!gndHasCopper) { returnR = null; returnPathStatus = 'missing_unverified'; }
    else if (gndOpenCircuit || gndFragmented) { returnR = gnd?.seriesResistanceOhm ?? gndSol.seriesSumResistanceOhm; returnPathStatus = 'fragmented_unverified'; }
    else if (gndSnapMissing) { returnR = gnd?.seriesResistanceOhm ?? gndSol.seriesSumResistanceOhm; returnPathStatus = 'series_upper_bound'; }
    else if (gndRemote) { returnR = gndSol.resistanceOhm ?? gnd?.seriesResistanceOhm ?? gndSol.seriesSumResistanceOhm; returnPathStatus = 'remote_unverified'; }
    else if (gndSol.solved && gndSol.resistanceOhm !== null) { returnR = gndSol.resistanceOhm; returnPathStatus = gndSol.hasPour && (gnd?.segmentCount ?? 0) === 0 ? 'solid_pour_verified' : 'nodal_solved'; }
    else if (gndSol.hasPour) { returnR = computeCopperResistanceOhm(1, 1, resolveCopperOz(2, input.stackup), tempC); returnPathStatus = 'solid_pour_verified'; }
    else { returnR = gnd?.seriesResistanceOhm ?? gndSol.seriesSumResistanceOhm; returnPathStatus = 'series_upper_bound'; }

    const gndVerified = returnPathStatus === 'nodal_solved' || returnPathStatus === 'solid_pour_verified';
    const estimationMethod: 'nodal_solved' | 'series_upper_bound' = pwrSolved && gndVerified ? 'nodal_solved' : 'series_upper_bound';
    const evidenceLevel: PowerDropEvidenceLevel = pwrSolved && gndVerified && (hasExplicitNetLoad || hasExplicitDefaultLoad) ? 'solved_network' : 'heuristic_estimate';
    const loadCurrentA = hasExplicitNetLoad ? input.loadCurrentByNetA![netName]! : defaultLoadA;
    const [loopR, loopL] = [powerR + (returnR ?? 0), (pwr?.seriesInductanceNh ?? 0) + (gnd?.seriesInductanceNh ?? 0)];
    const irDropMv = round3(loadCurrentA * loopR * 1000);
    const effV = railVoltageV !== null && railVoltageV > 0 ? railVoltageV : null;
    const irDropPct = effV !== null ? round3((irDropMv / (effV * 1000)) * 100) : null;

    const openCircuitConfirmed = pwrOpenCircuit || gndOpenCircuit;
    let checkStatus: 'PASS' | 'WARN' | 'FAIL' = 'PASS';
    if (pwrOpenCircuit) {
      checkStatus = 'FAIL';
      findings.push({ severity: 'error', code: 'POST_LAYOUT_OPEN_CIRCUIT', location: netName, message: `Rail "${netName}" has confirmed open circuit between snapped explicit source and load copper terminals (componentCount=${pwrSol.componentCount}).` });
    } else if (pwrSnapMissing) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_NET_FRAGMENTED', location: netName, message: `Rail "${netName}" explicit source/load terminal coordinate(s) did not snap to copper (componentCount=${pwrSol.componentCount}); nodal KCL cannot be promoted to solved_network.` });
    } else if (pwrFragmented) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_NET_FRAGMENTED', location: netName, message: `Rail "${netName}" has ${pwrSol.componentCount} disconnected copper components; nodal KCL cannot be promoted to solved_network.` });
    }
    if (gndOpenCircuit) {
      checkStatus = 'FAIL';
      findings.push({ severity: 'error', code: 'POST_LAYOUT_OPEN_CIRCUIT', location: returnNet, message: `Return net "${returnNet}" for rail "${netName}" has confirmed open circuit between snapped explicit source and load copper terminals (componentCount=${gndSol.componentCount}).` });
    } else if (gndSnapMissing) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_NET_FRAGMENTED', location: returnNet, message: `Return net "${returnNet}" for rail "${netName}" explicit source/load terminal coordinate(s) did not snap to copper (componentCount=${gndSol.componentCount}); nodal KCL cannot be promoted to solved_network.` });
    } else if (returnPathStatus === 'fragmented_unverified') {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_NET_FRAGMENTED', location: returnNet, message: `Return net "${returnNet}" for rail "${netName}" has ${gndSol.componentCount} disconnected copper components (fragmented_unverified); nodal KCL cannot be promoted to solved_network.` });
    }
    const unpouredNote = gndSol.hasUnpouredOutline ? ' (unpoured outline hasPouredResult=false ignored)' : '';
    const overFail = irDropMv > maxDropMv || (irDropPct !== null && irDropPct > maxDropPct);
    const overWarn = irDropMv > warnDropMv;
    if (overFail && evidenceLevel === 'solved_network') {
      checkStatus = 'FAIL';
      findings.push({ severity: 'error', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" (+${returnNet}) IR drop ${irDropMv}mV${irDropPct !== null ? ` (${irDropPct}%)` : ''} @ ${loadCurrentA}A exceeds ${maxDropMv}mV / ${maxDropPct}%.` });
    } else if (overFail || overWarn) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      const note = returnPathStatus === 'missing_unverified'
        ? ` (return net "${returnNet}" missing/unverified${unpouredNote})`
        : returnPathStatus === 'remote_unverified'
          ? ` (return net "${returnNet}" spatially remote ${round3(gndDistMm!)}mm > ${MAX_LOCAL_RETURN_DIST_MM}mm, unverified local return loop)`
          : returnPathStatus === 'fragmented_unverified'
            ? ` (return net "${returnNet}" fragmented_unverified)`
            : evidenceLevel === 'heuristic_estimate' ? ' (heuristic estimate)' : '';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" (+${returnNet}) IR drop ${irDropMv}mV${irDropPct !== null ? ` (${irDropPct}%)` : ''} @ ${loadCurrentA}A exceeds warn ${warnDropMv}mV${note}.` });
    } else if (returnPathStatus === 'missing_unverified') {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" return path "${returnNet}" has 0 copper segments/pours (returnResistanceOhm=null, missing_unverified)${unpouredNote}; power-only IR drop ${irDropMv}mV @ ${loadCurrentA}A.` });
    } else if (returnPathStatus === 'remote_unverified') {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_IR_DROP', location: netName, message: `Rail "${netName}" return path "${returnNet}" copper is spatially remote (${round3(gndDistMm!)}mm > ${MAX_LOCAL_RETURN_DIST_MM}mm) and unverified as a local return loop (remote_unverified); IR drop ${irDropMv}mV @ ${loadCurrentA}A.` });
    }
    if (loopL > 80) {
      if (checkStatus === 'PASS') checkStatus = 'WARN';
      findings.push({ severity: 'warn', code: 'POST_LAYOUT_LOOP_INDUCTANCE', location: netName, message: `Rail "${netName}" (+${returnNet}) loop inductance ${round3(loopL)}nH exceeds 80nH.` });
    }
    powerDropChecks.push({
      powerNet: netName, returnNet, loadCurrentA, powerResistanceOhm: round6(powerR),
      returnResistanceOhm: returnR !== null ? round6(returnR) : null, returnPathStatus,
      loopResistanceOhm: round6(loopR), loopInductanceNh: round3(loopL), irDropMv,
      railVoltageV: effV, irDropPct, estimationMethod, evidenceLevel,
      ...(openCircuitConfirmed ? { openCircuitConfirmed: true } : {}),
      status: checkStatus,
    });
  }
  const hasFail = findings.some((f) => f.severity === 'error');
  const status = hasFail ? 'FAIL' : findings.some((f) => f.severity === 'warn') ? 'WARN' : 'PASS';
  const topEvidence: PowerDropEvidenceLevel = powerDropChecks.length > 0 && powerDropChecks.every((c) => c.evidenceLevel === 'solved_network') ? 'solved_network' : 'heuristic_estimate';
  return {
    status, passed: !hasFail, evidenceLevel: topEvidence, netParasitics, powerDropChecks, findings,
    summary: `Post-layout PI (${powerDropChecks.length} rail(s), status=${status}, evidence=${topEvidence}, findings=${findings.length}).`,
  };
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

/** Traces shortest 3D full-copper return path (segments + pours + pads + real vias/THT) with strict physical contact. */
export function traceGroundReturnPath(
  pcb: ParsedPcbGeometry,
  spec: ReturnPathCheckSpec,
  opts?: { viaLocations?: ViaLocationHint[]; contactEpsMm?: number; allowInferredVias?: boolean; snapTolMm?: number },
): ReturnPathTraceResult {
  const fromPads = pcb.deep.worldPads.filter((p) => p.designator === spec.fromDesignator && p.padNum === spec.fromPin);
  const toPads = pcb.deep.worldPads.filter((p) => p.designator === spec.toDesignator && p.padNum === spec.toPin);
  const fail = (reason: string, evidenceLevel?: ReturnPathTraceResult['evidenceLevel']): ReturnPathTraceResult => ({
    id: spec.id, netName: spec.netName, connected: false, shortestPathMm: null, layerTransitions: 0,
    layersTraversed: [], sameLayerContinuous: false, passed: false, reason,
    ...(evidenceLevel !== undefined ? { evidenceLevel } : {}),
  });
  if (fromPads.length === 0 || toPads.length === 0) {
    return fail(`Pad not found in worldPads: ${fromPads.length === 0 ? `${spec.fromDesignator}.${spec.fromPin}` : `${spec.toDesignator}.${spec.toPin}`}.`);
  }
  const g = buildNetCopperGraph(pcb, spec.netName, {
    viaLocations: opts?.viaLocations, contactEpsMm: opts?.contactEpsMm ?? opts?.snapTolMm ?? DEFAULT_CONTACT_EPS_MM,
    allowInferredVias: opts?.allowInferredVias === true, explicitPads: [...fromPads, ...toPads], detectTouchingPads: true,
  });
  const [startIds, goalIds] = [new Set(fromPads.flatMap((p) => g.padIdGroups.get(p) ?? [])), new Set(toPads.flatMap((p) => g.padIdGroups.get(p) ?? []))];
  const n = g.nodes.length;
  const [dist, trans, prev, prevEdge, used] = [new Float64Array(n).fill(Infinity), new Int32Array(n).fill(0x3fffffff), new Int32Array(n).fill(-1), new Int32Array(n).fill(-1), new Uint8Array(n)];
  const isBetter = (d1: number, t1: number, d2: number, t2: number) => d1 < d2 - 1e-7 || (Math.abs(d1 - d2) <= 1e-7 && t1 < t2);
  for (const s of startIds) { dist[s] = 0; trans[s] = 0; }
  for (let step = 0; step < n; step++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!used[i] && Number.isFinite(dist[i]!) && (u < 0 || isBetter(dist[i]!, trans[i]!, dist[u]!, trans[u]!))) u = i;
    if (u < 0) break;
    used[u] = 1;
    for (const a of g.adj[u]!) {
      const e = g.edges[a.edgeIdx]!;
      const [nd, nt] = [dist[u]! + e.lengthMm, trans[u]! + e.layerTransition];
      if (isBetter(nd, nt, dist[a.to]!, trans[a.to]!)) { dist[a.to] = nd; trans[a.to] = nt; prev[a.to] = u; prevEdge[a.to] = a.edgeIdx; }
    }
  }
  let bestGoal = -1;
  for (const gid of goalIds) if (Number.isFinite(dist[gid]!) && (bestGoal < 0 || isBetter(dist[gid]!, trans[gid]!, dist[bestGoal]!, trans[bestGoal]!))) bestGoal = gid;
  if (bestGoal < 0) {
    const hasPhysicalNetCopper = g.hasPour || g.edges.some((e) => e.kind === 'segment') || g.segEndpointIds.size > 0;
    const unpouredOnly = g.hasUnpouredOutline && !g.hasPour;
    const unpouredNote = unpouredOnly ? ' (unpoured copper outline with hasPouredResult=false ignored)' : '';
    const evidenceLevel: ReturnPathTraceResult['evidenceLevel'] = unpouredOnly
      ? 'unpoured_outline_unverified'
      : hasPhysicalNetCopper ? 'verified_physical' : undefined;
    return fail(`No copper path on "${spec.netName}" from ${spec.fromDesignator}.${spec.fromPin} to ${spec.toDesignator}.${spec.toPin}${unpouredNote}.`, evidenceLevel);
  }
  const chain: number[] = [];
  let usedInferredVia = false;
  for (let cur = bestGoal; cur >= 0; cur = prev[cur]!) {
    chain.push(cur);
    if (prevEdge[cur]! >= 0 && g.edges[prevEdge[cur]!]!.kind === 'inferred_via') usedInferredVia = true;
  }
  chain.reverse();
  const layersTraversed: number[] = [];
  for (const nid of chain) if (layersTraversed[layersTraversed.length - 1] !== g.nodes[nid]!.layerId) layersTraversed.push(g.nodes[nid]!.layerId);
  const [shortestPathMm, layerTransitions] = [round3(dist[bestGoal]!), trans[bestGoal]!];
  const [hopFail, lenFail] = [spec.requireSameLayer !== false && layerTransitions > 0, spec.maxLengthMm !== undefined && shortestPathMm > spec.maxLengthMm + 1e-4];
  const passed = !hopFail && !lenFail;
  const lDesc = layersTraversed.map((l) => `L${l}`).join('->');
  const reason = passed ? `Continuous return path (${shortestPathMm}mm, ${layerTransitions} layer transition(s), ${lDesc}).`
    : hopFail ? `Shortest return path (${shortestPathMm}mm) crosses ${layerTransitions} layer transition(s) (${lDesc}), violating same-layer continuity.`
    : `Shortest return path (${shortestPathMm}mm) exceeds maxLengthMm (${spec.maxLengthMm}mm).`;
  return {
    id: spec.id, netName: spec.netName, connected: true, shortestPathMm, layerTransitions, layersTraversed,
    sameLayerContinuous: layerTransitions === 0, passed, reason,
    evidenceLevel: usedInferredVia ? 'inferred_unverified' : 'verified_physical',
  };
}

/** Evaluates multiple ground return-path continuity specs and emits structured error findings. */
export function evaluateReturnPathContinuity(
  pcb: ParsedPcbGeometry | null | undefined,
  checks: ReturnPathCheckSpec[],
  opts?: { viaLocations?: ViaLocationHint[]; contactEpsMm?: number; allowInferredVias?: boolean; snapTolMm?: number },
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
