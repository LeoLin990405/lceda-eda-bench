import type { ParsedNetlist, ParsedPin } from './netlist-parser.js';
import type { PhysicsSimSpec } from './types.js';

export interface DcOperatingPoint {
  converged: boolean;
  groundNet: string;
  nodeVoltagesV: Record<string, number>;
  floatingNets: string[];
  resistorCurrentsMa: Record<string, number>;
  resistorPowerMw: Record<string, number>;
}

export interface ResolvedDiodePins {
  anode: ParsedPin;
  cathode: ParsedPin;
  resolvedBy: 'pin_name' | 'pin_number' | 'positional_fallback';
}

const DIODE_ANODE_NAME_RE = /^A(?:NODE)?$/i;
const DIODE_CATHODE_NAME_RE = /^K$|^C(?:ATHODE)?$/i;

/**
 * Resolves diode/LED anode and cathode pins without ever aliasing both roles to the same pin.
 * Priority: (1) pin names across all pins -> (2) pin numbers '1'/'2' -> (3) distinct positional fallback.
 */
export function resolveDiodePins(pins: readonly ParsedPin[]): ResolvedDiodePins | null {
  if (pins.length < 2) return null;

  const namedAnode = pins.find((p) => DIODE_ANODE_NAME_RE.test(p.name.trim()));
  const namedCathode = pins.find((p) => DIODE_CATHODE_NAME_RE.test(p.name.trim()) && p !== namedAnode);
  if (namedAnode && namedCathode) {
    return { anode: namedAnode, cathode: namedCathode, resolvedBy: 'pin_name' };
  }
  if (namedAnode) {
    const other = pins.find((p) => p !== namedAnode)!;
    return { anode: namedAnode, cathode: other, resolvedBy: 'pin_name' };
  }
  if (namedCathode) {
    const other = pins.find((p) => p !== namedCathode)!;
    return { anode: other, cathode: namedCathode, resolvedBy: 'pin_name' };
  }

  const numAnode = pins.find((p) => p.number.trim() === '1');
  const numCathode = pins.find((p) => p.number.trim() === '2' && p !== numAnode);
  if (numAnode && numCathode) {
    return { anode: numAnode, cathode: numCathode, resolvedBy: 'pin_number' };
  }
  if (numAnode) {
    const other = pins.find((p) => p !== numAnode)!;
    return { anode: numAnode, cathode: other, resolvedBy: 'pin_number' };
  }
  if (numCathode) {
    const other = pins.find((p) => p !== numCathode)!;
    return { anode: other, cathode: numCathode, resolvedBy: 'pin_number' };
  }

  return { anode: pins[0]!, cathode: pins[1]!, resolvedBy: 'positional_fallback' };
}

const SI_MULT: Record<string, number> = {
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  'µ': 1e-6,
  'μ': 1e-6,
  m: 1e-3,
  r: 1,
  R: 1,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
};

const UNIT_SUFFIX_RE = /\s*(?:ohms|ohm|Ω|Ω|farads|farad|henries|henry|f|h)$/i;
const SHORTHAND_VAL_RE = /^(\d+)([pnuµμmrRkKMG])(\d+)$/;
const STD_VAL_RE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([pnuµμmrRkKMG])?$/;

/**
 * Parses real engineering component values into SI base units (Ohms, Farads, Henries).
 * Supports "4.7kΩ", "4.7kohm", "10ohms", "4k7", "2.4k", "100Ω", "510R", "22uF", "10µF", "100nF", "22pF", "10M".
 * Rejects malformed numbers such as multiple decimal points ("1.2.3k", "1..2k").
 */
export function parseEngineeringValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const withoutUnit = trimmed.replace(UNIT_SUFFIX_RE, '').trim();
  if (!withoutUnit) return null;

  const shorthand = withoutUnit.match(SHORTHAND_VAL_RE);
  if (shorthand?.[1] && shorthand[2] && shorthand[3]) {
    const val = Number.parseFloat(`${shorthand[1]}.${shorthand[3]}`);
    const mult = SI_MULT[shorthand[2]] ?? 1;
    const out = val * mult;
    return Number.isFinite(out) ? out : null;
  }

  const std = withoutUnit.match(STD_VAL_RE);
  if (std?.[1]) {
    const val = Number.parseFloat(std[1]);
    const mult = std[2] ? (SI_MULT[std[2]] ?? 1) : 1;
    const out = val * mult;
    return Number.isFinite(out) ? out : null;
  }
  return null;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-15) return null;
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const diag = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r]![col]! / diag;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r]![n]!;
    for (let c = r + 1; c < n; c++) sum -= M[r]![c]! * x[c]!;
    x[r] = sum / M[r]![r]!;
  }
  return x;
}

/**
 * Pure zero-dependency Modified Nodal Analysis (MNA) linear DC operating point solver.
 * Solves resistors, independent voltage sources, and linearized forward-drop diodes/LEDs.
 */
export function solveLinearDcMna(netlist: ParsedNetlist, spec: PhysicsSimSpec): DcOperatingPoint {
  const groundNet = spec.groundNet ?? 'GND';
  const supplies = spec.supplies ?? [];
  const diodeModels = spec.diodeModels ?? [];

  const nodeIndex = new Map<string, number>();
  const ensureNode = (net: string): number => {
    if (!net || net === groundNet) return -1;
    let idx = nodeIndex.get(net);
    if (idx === undefined) {
      idx = nodeIndex.size;
      nodeIndex.set(net, idx);
    }
    return idx;
  };

  const resistors: Array<{ designator: string; n1: string; n2: string; ohms: number }> = [];
  for (const sup of supplies) ensureNode(sup.net);
  for (const c of netlist.componentsByDesignator.values()) {
    if (/^R\d+/i.test(c.designator) && c.pins.length >= 2) {
      const ohms = parseEngineeringValue(c.value || c.comment || '');
      if (ohms !== null && ohms > 0 && c.pins[0]!.net && c.pins[1]!.net) {
        ensureNode(c.pins[0]!.net);
        ensureNode(c.pins[1]!.net);
        resistors.push({ designator: c.designator, n1: c.pins[0]!.net, n2: c.pins[1]!.net, ohms });
      }
    }
  }

  const diodes: Array<{ anode: string; cathode: string; vfV: number; rOnOhm: number }> = [];
  for (const dm of diodeModels) {
    const comp = netlist.componentsByDesignator.get(dm.designator);
    if (!comp || comp.pins.length < 2) continue;
    const resolved = resolveDiodePins(comp.pins);
    if (!resolved) continue;
    if (resolved.anode.net && resolved.cathode.net) {
      ensureNode(resolved.anode.net);
      ensureNode(resolved.cathode.net);
      diodes.push({
        anode: resolved.anode.net,
        cathode: resolved.cathode.net,
        vfV: dm.vfV,
        rOnOhm: dm.rOnOhm ?? 15,
      });
    }
  }

  const numNodes = nodeIndex.size;
  const numSources = supplies.length;
  const dim = numNodes + numSources;
  if (dim === 0) {
    return {
      converged: true,
      groundNet,
      nodeVoltagesV: { [groundNet]: 0 },
      floatingNets: [],
      resistorCurrentsMa: {},
      resistorPowerMw: {},
    };
  }

  // Detect DC-floating islands BEFORE stamping 1e-12 gmin stabilization.
  const dcAdj = new Map<string, Set<string>>();
  const addDcEdge = (a: string, b: string): void => {
    if (!a || !b || a === b) return;
    let sa = dcAdj.get(a);
    if (!sa) {
      sa = new Set();
      dcAdj.set(a, sa);
    }
    sa.add(b);
    let sb = dcAdj.get(b);
    if (!sb) {
      sb = new Set();
      dcAdj.set(b, sb);
    }
    sb.add(a);
  };
  for (const r of resistors) addDcEdge(r.n1, r.n2);
  for (const d of diodes) addDcEdge(d.anode, d.cathode);

  const anchored = new Set<string>([groundNet]);
  const queue: string[] = [groundNet];
  for (const sup of supplies) {
    if (sup.net && !anchored.has(sup.net)) {
      anchored.add(sup.net);
      queue.push(sup.net);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of dcAdj.get(cur) ?? []) {
      if (!anchored.has(next)) {
        anchored.add(next);
        queue.push(next);
      }
    }
  }
  const floatingNets = [...nodeIndex.keys()].filter((net) => !anchored.has(net)).sort();
  const floatingSet = new Set(floatingNets);

  const A = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
  const b = new Array<number>(dim).fill(0);
  for (let i = 0; i < numNodes; i++) A[i]![i] = 1e-12;

  const stampG = (netA: string, netB: string, g: number): void => {
    const i = ensureNode(netA);
    const j = ensureNode(netB);
    if (i >= 0) A[i]![i] = A[i]![i]! + g;
    if (j >= 0) A[j]![j] = A[j]![j]! + g;
    if (i >= 0 && j >= 0) {
      A[i]![j] = A[i]![j]! - g;
      A[j]![i] = A[j]![i]! - g;
    }
  };

  for (const r of resistors) stampG(r.n1, r.n2, 1 / r.ohms);
  for (const d of diodes) {
    const g = 1 / d.rOnOhm;
    stampG(d.anode, d.cathode, g);
    const iEq = d.vfV * g;
    const ia = ensureNode(d.anode);
    const ik = ensureNode(d.cathode);
    if (ia >= 0) b[ia] = b[ia]! + iEq;
    if (ik >= 0) b[ik] = b[ik]! - iEq;
  }
  for (let s = 0; s < numSources; s++) {
    const sup = supplies[s]!;
    const idx = ensureNode(sup.net);
    const row = numNodes + s;
    if (idx >= 0) {
      A[idx]![row] = 1;
      A[row]![idx] = 1;
      b[row] = sup.voltageV;
    }
  }

  const sol = solveLinearSystem(A, b);
  if (!sol) {
    return {
      converged: false,
      groundNet,
      nodeVoltagesV: { [groundNet]: 0 },
      floatingNets,
      resistorCurrentsMa: {},
      resistorPowerMw: {},
    };
  }

  const nodeVoltagesV: Record<string, number> = { [groundNet]: 0 };
  for (const [net, idx] of nodeIndex.entries()) {
    if (!floatingSet.has(net)) nodeVoltagesV[net] = round3(sol[idx]!);
  }

  const rawV = (net: string): number => {
    if (net === groundNet) return 0;
    const idx = nodeIndex.get(net);
    return idx === undefined ? 0 : (sol[idx] ?? 0);
  };
  const resistorCurrentsMa: Record<string, number> = {};
  const resistorPowerMw: Record<string, number> = {};
  for (const r of resistors) {
    const vDrop = Math.abs(rawV(r.n1) - rawV(r.n2));
    const iAmps = vDrop / r.ohms;
    resistorCurrentsMa[r.designator] = round3(iAmps * 1000);
    resistorPowerMw[r.designator] = round3(vDrop * iAmps * 1000);
  }
  return { converged: true, groundNet, nodeVoltagesV, floatingNets, resistorCurrentsMa, resistorPowerMw };
}
