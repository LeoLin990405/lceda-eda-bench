import {
  parseEngineeringValue,
  resolveDiodePins,
  solveLinearDcMna,
  type DcOperatingPoint,
  type ResolvedDiodePins,
} from './mna-solver.js';
import type { ParsedNetlist } from './netlist-parser.js';
import type { LayerResult, PhysicsSimSpec } from './types.js';

export {
  parseEngineeringValue,
  resolveDiodePins,
  solveLinearDcMna,
  type DcOperatingPoint,
  type ResolvedDiodePins,
};

type Finding = LayerResult['findings'][number];

export interface PhysicsMeasurement {
  id: string;
  kind: 'dc_voltage' | 'dc_current' | 'i2c_risetime' | 'rc_freq';
  actual: number;
  unit: string;
  passed: boolean;
  detail: string;
}

export interface PhysicsSimResult {
  passed: boolean;
  spiceCirText: string;
  dcOp: DcOperatingPoint;
  measurements: PhysicsMeasurement[];
  findings: Finding[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function rawSpiceNodeBase(net: string): string {
  const replaced = net
    .replace(/\+/g, '_P')
    .replace(/-/g, '_N')
    .replace(/[^a-zA-Z0-9_]/g, '_');
  return replaced || 'NC';
}

function createSpiceNodeMapper(
  netlist: ParsedNetlist,
  spec: PhysicsSimSpec,
): (net: string) => string {
  const groundNet = spec.groundNet ?? 'GND';
  const netToNode = new Map<string, string>([[groundNet, '0']]);
  // SPICE node identifiers are case-insensitive; reserve '0' for groundNet.
  const usedLower = new Set<string>(['0']);

  const rawNets = new Set<string>();
  for (const sup of spec.supplies ?? []) rawNets.add(sup.net);
  for (const c of netlist.componentsByDesignator.values()) {
    for (const p of c.pins) rawNets.add(p.net);
  }
  rawNets.delete(groundNet);

  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const isCleanIdent = (n: string): boolean => n.length > 0 && /^[a-zA-Z0-9_]+$/.test(n) && n !== '0';
  const ordered = [
    ...[...rawNets].filter(isCleanIdent).sort(cmp),
    ...[...rawNets].filter((n) => !isCleanIdent(n)).sort(cmp),
  ];

  const resolve = (net: string): string => {
    const existing = netToNode.get(net);
    if (existing !== undefined) return existing;
    const base = rawSpiceNodeBase(net);
    let candidate = base;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix}`;
      suffix++;
    }
    usedLower.add(candidate.toLowerCase());
    netToNode.set(net, candidate);
    return candidate;
  };

  for (const net of ordered) resolve(net);
  return resolve;
}

/**
 * Exports a real JLCEDA Pro .enet netlist + stimulus spec to a standard SPICE (.cir) deck.
 */
export function exportSpiceNetlist(netlist: ParsedNetlist, spec: PhysicsSimSpec): string {
  const gnd = spec.groundNet ?? 'GND';
  const nodeFor = createSpiceNodeMapper(netlist, spec);
  const lines: string[] = [
    `* EDA-Bench L4-SIM SPICE Export (ground=${gnd})`,
    '.model D_LED D(IS=1e-18 N=2.2 RS=15)',
    '.model D_SCHOTTKY D(IS=1e-6 N=1.05 RS=0.15)',
  ];

  for (const sup of spec.supplies ?? []) {
    const node = nodeFor(sup.net);
    lines.push(`V_${node} ${node} 0 DC ${sup.voltageV}`);
  }

  const comps = [...netlist.componentsByDesignator.values()].sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );
  for (const c of comps) {
    if (c.pins.length < 2) continue;
    const p1 = nodeFor(c.pins[0]!.net);
    const p2 = nodeFor(c.pins[1]!.net);
    const siVal = parseEngineeringValue(c.value || c.comment || '');

    if (/^R\d+/i.test(c.designator) && siVal !== null && siVal > 0) {
      lines.push(`${c.designator} ${p1} ${p2} ${siVal}`);
    } else if (/^C\d+/i.test(c.designator) && siVal !== null && siVal > 0) {
      lines.push(`${c.designator} ${p1} ${p2} ${siVal}`);
    } else if (/^(LED|D)\d+/i.test(c.designator)) {
      const resolved = resolveDiodePins(c.pins);
      if (resolved) {
        const model = /^LED/i.test(c.designator) ? 'D_LED' : 'D_SCHOTTKY';
        lines.push(
          `D_${c.designator} ${nodeFor(resolved.anode.net)} ${nodeFor(resolved.cathode.net)} ${model}`,
        );
      }
    }
  }

  lines.push('.op', '.end');
  return `${lines.join('\n')}\n`;
}

/**
 * Evaluates all L4-SIM real circuit physics assertions (DC MNA, I2C RC rise-time, 555/RC frequency).
 */
export function evaluatePhysicsSimulation(
  netlist: ParsedNetlist,
  spec: PhysicsSimSpec,
): PhysicsSimResult {
  const spiceCirText = exportSpiceNetlist(netlist, spec);
  const dcOp = solveLinearDcMna(netlist, spec);
  const measurements: PhysicsMeasurement[] = [];
  const findings: Finding[] = [];

  if (!dcOp.converged && ((spec.dcNodeVoltages?.length ?? 0) > 0 || (spec.dcBranchCurrents?.length ?? 0) > 0)) {
    findings.push({
      severity: 'error',
      code: 'SIM_DC_SINGULAR_MATRIX',
      message: 'MNA DC operating point failed to converge (singular circuit matrix).',
    });
  }

  const floatingSet = new Set(dcOp.floatingNets);
  for (const vCheck of spec.dcNodeVoltages ?? []) {
    if (floatingSet.has(vCheck.net)) {
      findings.push({
        severity: 'error',
        code: 'L4_SIM_FLOATING_NET',
        message: `[${vCheck.id}] ${vCheck.description ? `${vCheck.description}: ` : ''}Net "${vCheck.net}" has no DC reference path to "${dcOp.groundNet}" or any voltage source (floating island); absolute DC voltage is undefined.`,
        location: vCheck.net,
      });
      continue;
    }
    const actual = dcOp.nodeVoltagesV[vCheck.net];
    if (actual === undefined) {
      findings.push({
        severity: 'error',
        code: 'SIM_NODE_MISSING',
        message: `[${vCheck.id}] Node "${vCheck.net}" not found in DC operating point.`,
        location: vCheck.net,
      });
      continue;
    }
    const ok = actual >= vCheck.minV && actual <= vCheck.maxV;
    measurements.push({
      id: vCheck.id,
      kind: 'dc_voltage',
      actual,
      unit: 'V',
      passed: ok,
      detail: `V(${vCheck.net}) = ${actual}V (expected ${vCheck.minV}..${vCheck.maxV}V)`,
    });
    if (!ok) {
      findings.push({
        severity: 'error',
        code: 'SIM_VOLTAGE_OUT_OF_RANGE',
        message: `[${vCheck.id}] ${vCheck.description ? `${vCheck.description}: ` : ''}V(${vCheck.net})=${actual}V outside [${vCheck.minV}, ${vCheck.maxV}]V.`,
        location: vCheck.net,
      });
    }
  }

  for (const iCheck of spec.dcBranchCurrents ?? []) {
    const actualMa = dcOp.resistorCurrentsMa[iCheck.designator];
    const powerMw = dcOp.resistorPowerMw[iCheck.designator] ?? 0;
    if (actualMa === undefined) {
      findings.push({
        severity: 'error',
        code: 'SIM_COMPONENT_UNPARSABLE',
        message: `[${iCheck.id}] Resistor ${iCheck.designator} missing or unparsable value for DC MNA current check.`,
        location: iCheck.designator,
      });
      continue;
    }
    const ok =
      actualMa >= iCheck.minMa &&
      actualMa <= iCheck.maxMa &&
      (iCheck.maxPowerMw === undefined || powerMw <= iCheck.maxPowerMw);
    measurements.push({
      id: iCheck.id,
      kind: 'dc_current',
      actual: actualMa,
      unit: 'mA',
      passed: ok,
      detail: `I(${iCheck.designator}) = ${actualMa}mA, P = ${powerMw}mW`,
    });
    if (!ok) {
      findings.push({
        severity: 'error',
        code: 'SIM_CURRENT_OUT_OF_RANGE',
        message: `[${iCheck.id}] ${iCheck.description}: I(${iCheck.designator})=${actualMa}mA (P=${powerMw}mW) violates [${iCheck.minMa}, ${iCheck.maxMa}]mA.`,
        location: iCheck.designator,
      });
    }
  }

  for (const rc of spec.i2cRiseTimes ?? []) {
    const comp = netlist.componentsByDesignator.get(rc.resistorDesignator);
    const ohms = comp ? parseEngineeringValue(comp.value || comp.comment || '') : null;
    if (ohms === null || ohms <= 0) {
      findings.push({
        severity: 'error',
        code: 'SIM_COMPONENT_UNPARSABLE',
        message: `[${rc.id}] Pull-up ${rc.resistorDesignator} has missing or non-physical resistance value.`,
        location: rc.resistorDesignator,
      });
      continue;
    }
    const riseNs = round3(0.8473 * ohms * (rc.busCapPf * 1e-12) * 1e9);
    const ok = riseNs <= rc.maxRiseTimeNs && (rc.minResistanceOhm === undefined || ohms >= rc.minResistanceOhm);
    measurements.push({
      id: rc.id,
      kind: 'i2c_risetime',
      actual: riseNs,
      unit: 'ns',
      passed: ok,
      detail: `t_r(${rc.resistorDesignator}=${ohms}Ω, C=${rc.busCapPf}pF) = ${riseNs}ns (max ${rc.maxRiseTimeNs}ns)`,
    });
    if (!ok) {
      findings.push({
        severity: 'error',
        code: 'SIM_RC_RISETIME_EXCEEDED',
        message: `[${rc.id}] ${rc.description}: t_r=${riseNs}ns (R=${ohms}Ω, C=${rc.busCapPf}pF) violates max ${rc.maxRiseTimeNs}ns.`,
        location: rc.resistorDesignator,
      });
    }
  }

  for (const osc of spec.rcOscillators ?? []) {
    const rComp = netlist.componentsByDesignator.get(osc.resistorDesignator);
    const cComp = netlist.componentsByDesignator.get(osc.capacitorDesignator);
    const ohms = rComp ? parseEngineeringValue(rComp.value || rComp.comment || '') : null;
    const farads = cComp ? parseEngineeringValue(cComp.value || cComp.comment || '') : null;
    if (ohms === null || ohms <= 0 || farads === null || farads <= 0) {
      findings.push({
        severity: 'error',
        code: 'SIM_COMPONENT_UNPARSABLE',
        message: `[${osc.id}] Missing or unparsable RC timing components (${osc.resistorDesignator}, ${osc.capacitorDesignator}).`,
        location: `${osc.resistorDesignator}/${osc.capacitorDesignator}`,
      });
      continue;
    }
    const freqHz = round3(
      osc.topology === 'cmos555_50pct'
        ? 1 / (2 * Math.LN2 * ohms * farads)
        : 1 / (2 * Math.PI * ohms * farads),
    );
    const ok = freqHz >= osc.minHz && freqHz <= osc.maxHz;
    measurements.push({
      id: osc.id,
      kind: 'rc_freq',
      actual: freqHz,
      unit: 'Hz',
      passed: ok,
      detail: `f(${osc.resistorDesignator}=${ohms}Ω, ${osc.capacitorDesignator}=${farads}F) = ${freqHz}Hz`,
    });
    if (!ok) {
      findings.push({
        severity: 'error',
        code: 'SIM_RC_FREQ_OUT_OF_RANGE',
        message: `[${osc.id}] ${osc.description}: f=${freqHz}Hz outside [${osc.minHz}, ${osc.maxHz}]Hz.`,
        location: `${osc.resistorDesignator}/${osc.capacitorDesignator}`,
      });
    }
  }

  return {
    passed: findings.every((f) => f.severity !== 'error'),
    spiceCirText,
    dcOp,
    measurements,
    findings,
  };
}
