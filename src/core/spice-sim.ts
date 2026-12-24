import {
  parseEngineeringValue,
  solveLinearDcMna,
  type DcOperatingPoint,
} from './mna-solver.js';
import type { ParsedNetlist } from './netlist-parser.js';
import type { LayerResult, PhysicsSimSpec } from './types.js';

export { parseEngineeringValue, solveLinearDcMna, type DcOperatingPoint };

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

function sanitizeSpiceNode(net: string, groundNet: string): string {
  if (net === groundNet) return '0';
  return net.replace(/[^a-zA-Z0-9_]/g, '_') || 'NC';
}

/**
 * Exports a real JLCEDA Pro .enet netlist + stimulus spec to a standard SPICE (.cir) deck.
 */
export function exportSpiceNetlist(netlist: ParsedNetlist, spec: PhysicsSimSpec): string {
  const gnd = spec.groundNet ?? 'GND';
  const lines: string[] = [
    `* EDA-Bench L4-SIM SPICE Export (ground=${gnd})`,
    '.model D_LED D(IS=1e-18 N=2.2 RS=15)',
    '.model D_SCHOTTKY D(IS=1e-6 N=1.05 RS=0.15)',
  ];

  for (const sup of spec.supplies ?? []) {
    const node = sanitizeSpiceNode(sup.net, gnd);
    lines.push(`V_${node} ${node} 0 DC ${sup.voltageV}`);
  }

  const comps = [...netlist.componentsByDesignator.values()].sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );
  for (const c of comps) {
    if (c.pins.length < 2) continue;
    const p1 = sanitizeSpiceNode(c.pins[0]!.net, gnd);
    const p2 = sanitizeSpiceNode(c.pins[1]!.net, gnd);
    const siVal = parseEngineeringValue(c.value || c.comment || '');

    if (/^R\d+/i.test(c.designator) && siVal !== null && siVal > 0) {
      lines.push(`${c.designator} ${p1} ${p2} ${siVal}`);
    } else if (/^C\d+/i.test(c.designator) && siVal !== null && siVal > 0) {
      lines.push(`${c.designator} ${p1} ${p2} ${siVal}`);
    } else if (/^(LED|D)\d+/i.test(c.designator)) {
      const anode = c.pins.find((p) => /^A$/i.test(p.name) || p.number === '1') ?? c.pins[0]!;
      const cathode = c.pins.find((p) => /^K$/i.test(p.name) || p.number === '2') ?? c.pins[1]!;
      const model = /^LED/i.test(c.designator) ? 'D_LED' : 'D_SCHOTTKY';
      lines.push(`D_${c.designator} ${sanitizeSpiceNode(anode.net, gnd)} ${sanitizeSpiceNode(cathode.net, gnd)} ${model}`);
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

  for (const vCheck of spec.dcNodeVoltages ?? []) {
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
        message: `[${vCheck.id}] ${vCheck.description}: V(${vCheck.net})=${actual}V outside [${vCheck.minV}, ${vCheck.maxV}]V.`,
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
