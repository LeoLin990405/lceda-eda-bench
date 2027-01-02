import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateBomDeratingAndCost, type BomDeratingResult } from '../core/bom-derating.js';
import type { ParsedNetlist } from '../core/netlist-parser.js';
import type { ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import type { PcbStackupSummary } from '../core/pcb-stackup.js';
import {
  evaluateCrossSheetPorts,
  evaluatePinContract,
  extractCrossSheetTopology,
} from '../core/pin-contract.js';
import type { SpiceEnginePort, WaveformSeries } from '../core/sim-types.js';
import { evaluatePhysicsSimulation, parseEngineeringValue } from '../core/spice-sim.js';
import type { JudgeReport, LayerResult, TaskAssertions, Verdict } from '../core/types.js';
import {
  buildRcSpiceDeck,
  measureAcCutoffHz,
  measureRiseTimeNs,
  parseNgspicePrintTable,
  renderWaveformSvg,
  simulateAcBodeFallback,
  simulateTransientFallback,
} from '../core/waveform-sim.js';
import {
  buildAutoActivePowerWaveform,
  runActivePowerSimChecks,
  runLcscTruthCheck,
  type RawPcbSimContext,
} from './active-lcsc-runner.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';

type Finding = LayerResult['findings'][number];

let cachedDriverPromise: Promise<SpiceEnginePort> | null = null;
async function getDefaultSpiceDriver(): Promise<SpiceEnginePort> {
  if (!cachedDriverPromise) {
    cachedDriverPromise = detectNgspice().then((d) => new NgspiceCliDriver(d));
  }
  return cachedDriverPromise;
}

export async function runL4SimAndDerating(
  baseL4: LayerResult,
  netlist: ParsedNetlist,
  assertions: TaskAssertions | undefined,
  artDir: string,
  artifacts: JudgeReport['artifacts'],
  spiceDriverOverride?: SpiceEnginePort,
  schematicSheets?: Array<{ name: string; text: string }>,
  pcbGeometry?: ParsedPcbGeometry | null,
  stackup?: PcbStackupSummary | null,
  rawPcb?: RawPcbSimContext,
): Promise<LayerResult> {
  let l4 = baseL4;
  const simSpec = assertions?.physicsSim;
  const deratingSpec = assertions?.bomDerating;
  const lcscTruthSpec = assertions?.lcscTruth;
  const pinContractSpec = assertions?.pinContract;
  const crossSheetSpec = assertions?.crossSheetPorts;
  if (!simSpec && !deratingSpec && !lcscTruthSpec && !pinContractSpec && !crossSheetSpec) return l4;

  await mkdir(artDir, { recursive: true });
  const spice = spiceDriverOverride ?? (await getDefaultSpiceDriver());
  const findings: Finding[] = [];
  const metrics: Record<string, number | string | boolean | null> = {};
  const notes: string[] = [];
  const waveforms: WaveformSeries[] = [];
  let dcOpVoltages: Record<string, number> | undefined;
  let dcOpPowerMw: Record<string, number> | undefined;
  let simEngineUsed = 'mna-pure-ts';
  let ngspiceInfraError = false;

  if (simSpec) {
    const baseSim = evaluatePhysicsSimulation(netlist, simSpec);
    dcOpVoltages = baseSim.dcOp.nodeVoltagesV;
    dcOpPowerMw = baseSim.dcOp.resistorPowerMw;
    artifacts.spiceCirPath = path.join(artDir, 'circuit.cir');
    await writeFile(artifacts.spiceCirPath, baseSim.spiceCirText, 'utf8');
    findings.push(...baseSim.findings);
    metrics.simChecks = baseSim.measurements.length;
    for (const m of baseSim.measurements) {
      metrics[`sim_${m.id}`] = m.actual;
      notes.push(m.detail);
    }

    const recordNgspiceError = (id: string, kind: string, loc: string, detail: string): void => {
      ngspiceInfraError = true;
      simEngineUsed = 'ngspice-error';
      metrics[`sim_${id}`] = -1;
      notes.push(`${kind}(${id}) ngspice-error: ${detail}`);
      findings.push({
        severity: 'error',
        code: 'SIM_NGSPICE_EXECUTION_ERROR',
        message: `[${id}] NGspice ${kind} simulation failed (${spice.version}): ${detail}`,
        location: loc,
      });
    };

    for (const tr of simSpec.transientRises ?? []) {
      const rComp = netlist.componentsByDesignator.get(tr.resistorDesignator);
      const rOhm = rComp ? parseEngineeringValue(rComp.value || rComp.comment || '') : null;
      if (rOhm === null || rOhm <= 0) {
        findings.push({
          severity: 'error',
          code: 'SIM_COMPONENT_UNPARSABLE',
          message: `[${tr.id}] Resistor ${tr.resistorDesignator} unparsable for transient rise check.`,
          location: tr.resistorDesignator,
        });
        continue;
      }
      const vdd = tr.vddVolts ?? 3.3;
      const capF = tr.busCapPf * 1e-12;
      const deck = buildRcSpiceDeck({
        title: `Transient ${tr.id} (${tr.resistorDesignator}=${rOhm}Ohm, C=${tr.busCapPf}pF)`,
        resistanceOhm: rOhm, capacitanceF: capF, vddVolts: vdd, runTran: true,
      });
      let samples: Array<{ timeS: number; vOut: number }> = [];
      if (spice.available) {
        const res = await spice.runDeck(deck);
        if (!res.ok) {
          recordNgspiceError(tr.id, 'transient', tr.resistorDesignator, res.stderr.trim() || 'NGspice execution failed');
          continue;
        }
        samples = parseNgspicePrintTable(res.stdout).transient;
        if (samples.length < 4) {
          recordNgspiceError(tr.id, 'transient', tr.resistorDesignator, `insufficient data (${samples.length} points)`);
          continue;
        }
        simEngineUsed = res.version ?? spice.version;
      } else {
        samples = simulateTransientFallback(rOhm, capF, vdd);
        simEngineUsed = 'pure-ts-fallback';
      }
      const lowRatio = tr.lowThresholdRatio ?? 0.3;
      const highRatio = tr.highThresholdRatio ?? 0.7;
      const riseNs = measureRiseTimeNs(samples, vdd * lowRatio, vdd * highRatio);
      const ok =
        riseNs !== null &&
        riseNs <= tr.maxRiseTimeNs &&
        (tr.minRiseTimeNs === undefined || riseNs >= tr.minRiseTimeNs);
      metrics[`sim_${tr.id}`] = riseNs ?? -1;
      notes.push(`tran t_r(${tr.resistorDesignator})=${riseNs ?? 'N/A'}ns`);
      waveforms.push({
        id: tr.id,
        title: `Transient Step · ${tr.resistorDesignator} (${rOhm}Ω) + ${tr.busCapPf}pF`,
        kind: 'transient', xLabel: 'Time', yLabel: 'Voltage', xUnit: 's', yUnit: 'V',
        points: samples.map((s) => ({ x: s.timeS, y: s.vOut })),
        thresholdLines: [
          { y: vdd * lowRatio, label: `V_IL ${(lowRatio * 100).toFixed(0)}%`, color: '#8A8882' },
          { y: vdd * highRatio, label: `V_IH ${(highRatio * 100).toFixed(0)}%`, color: '#1B6B3A' },
        ],
        annotation: `t_r = ${riseNs ?? 'N/A'} ns (limit <= ${tr.maxRiseTimeNs} ns)`,
        passed: ok,
      });
      if (!ok) {
        findings.push({
          severity: 'error',
          code: 'SIM_TRANSIENT_RISETIME_EXCEEDED',
          message: `[${tr.id}] ${tr.description}: measured t_r=${riseNs ?? 'N/A'}ns violates max ${tr.maxRiseTimeNs}ns (engine=${simEngineUsed}).`,
          location: tr.resistorDesignator,
        });
      }
    }

    for (const ac of simSpec.acCutoffs ?? []) {
      const rComp = netlist.componentsByDesignator.get(ac.resistorDesignator);
      const cComp = ac.capacitorDesignator ? netlist.componentsByDesignator.get(ac.capacitorDesignator) : undefined;
      const rOhm = rComp ? parseEngineeringValue(rComp.value || rComp.comment || '') : null;
      const capF = cComp
        ? parseEngineeringValue(cComp.value || cComp.comment || '')
        : ac.busCapPf
          ? ac.busCapPf * 1e-12
          : null;
      if (rOhm === null || rOhm <= 0 || capF === null || capF <= 0) {
        findings.push({
          severity: 'error',
          code: 'SIM_COMPONENT_UNPARSABLE',
          message: `[${ac.id}] Missing/unparsable RC values for AC Bode sweep (${ac.resistorDesignator}).`,
          location: ac.resistorDesignator,
        });
        continue;
      }
      const deck = buildRcSpiceDeck({
        title: `AC Bode ${ac.id} (${ac.resistorDesignator}=${rOhm}Ohm)`,
        resistanceOhm: rOhm, capacitanceF: capF, runAc: true, acStartHz: ac.startHz, acStopHz: ac.stopHz,
      });
      let samples: Array<{ freqHz: number; vMag: number; vDb: number }> = [];
      if (spice.available) {
        const res = await spice.runDeck(deck);
        if (!res.ok) {
          recordNgspiceError(ac.id, 'AC Bode', ac.resistorDesignator, res.stderr.trim() || 'NGspice execution failed');
          continue;
        }
        samples = parseNgspicePrintTable(res.stdout).ac;
        if (samples.length < 4) {
          recordNgspiceError(ac.id, 'AC Bode', ac.resistorDesignator, `insufficient data (${samples.length} points)`);
          continue;
        }
        simEngineUsed = res.version ?? spice.version;
      } else {
        samples = simulateAcBodeFallback(rOhm, capF, ac.startHz, ac.stopHz);
        simEngineUsed = 'pure-ts-fallback';
      }
      const fcHz = measureAcCutoffHz(samples);
      const ok = fcHz !== null && fcHz >= ac.minCutoffHz && fcHz <= ac.maxCutoffHz;
      metrics[`sim_${ac.id}`] = fcHz ?? -1;
      notes.push(`ac f_c=${fcHz ?? 'N/A'}Hz`);
      waveforms.push({
        id: ac.id,
        title: `AC Bode · ${ac.resistorDesignator}${ac.capacitorDesignator ? ` / ${ac.capacitorDesignator}` : ''}`,
        kind: 'ac_bode', xLabel: 'Frequency', yLabel: 'Gain', xUnit: 'Hz', yUnit: 'dB', logX: true,
        points: samples.map((s) => ({ x: s.freqHz, y: s.vDb })),
        thresholdLines: [{ y: -3.01, label: '-3dB cutoff', color: '#D97757' }],
        annotation: `f_c(-3dB) = ${fcHz ?? 'N/A'} Hz (target ${ac.minCutoffHz}..${ac.maxCutoffHz} Hz)`,
        passed: ok,
      });
      if (!ok) {
        findings.push({
          severity: 'error',
          code: 'SIM_AC_CUTOFF_OUT_OF_RANGE',
          message: `[${ac.id}] ${ac.description}: f_c(-3dB)=${fcHz ?? 'N/A'}Hz outside [${ac.minCutoffHz}, ${ac.maxCutoffHz}]Hz (engine=${simEngineUsed}).`,
          location: ac.resistorDesignator,
        });
      }
    }

    if (simSpec.activePowerChecks && simSpec.activePowerChecks.length > 0) {
      const actRes = await runActivePowerSimChecks(netlist, simSpec.activePowerChecks, spice, waveforms, pcbGeometry, stackup, artDir, rawPcb);
      findings.push(...actRes.findings);
      Object.assign(metrics, actRes.metrics);
      notes.push(...actRes.notes);
      if (actRes.infraError) {
        ngspiceInfraError = true;
        simEngineUsed = 'ngspice-error';
      } else if (!ngspiceInfraError && (actRes.engineUsed !== 'pure-ts-fallback' || simEngineUsed === 'mna-pure-ts')) {
        simEngineUsed = actRes.engineUsed;
      }
    }

    metrics.simEngine = ngspiceInfraError ? 'ngspice-error' : simEngineUsed;
    metrics.simPassed = !ngspiceInfraError && findings.every((f) => f.severity !== 'error');
  }

  if (waveforms.length > 0) {
    const svg = renderWaveformSvg(waveforms, simEngineUsed);
    artifacts.waveformSvgPath = path.join(artDir, 'waveform.svg');
    await writeFile(artifacts.waveformSvgPath, svg, 'utf8');
  }

  if (lcscTruthSpec && lcscTruthSpec.enabled !== false) {
    const lcscRes = await runLcscTruthCheck(netlist, lcscTruthSpec, artDir, artifacts);
    findings.push(...lcscRes.findings);
    Object.assign(metrics, lcscRes.metrics);
    notes.push(...lcscRes.notes);
  }

  if (deratingSpec && deratingSpec.enabled !== false) {
    const derating = evaluateBomDeratingAndCost(netlist, {
      ...deratingSpec,
      nodeVoltagesV: { ...(dcOpVoltages ?? {}), ...(deratingSpec.nodeVoltagesV ?? {}) },
      resistorPowerMw: { ...(dcOpPowerMw ?? {}), ...(deratingSpec.resistorPowerMw ?? {}) },
    });
    artifacts.deratingJsonPath = path.join(artDir, 'derating.json');
    await writeFile(artifacts.deratingJsonPath, `${JSON.stringify(derating, null, 2)}\n`, 'utf8');
    findings.push(...derating.findings);
    Object.assign(metrics, derating.metrics);
    notes.push(derating.summary);
  }

  if (pinContractSpec && pinContractSpec.enabled !== false) {
    const pinRes = evaluatePinContract(netlist, pinContractSpec);
    findings.push(...pinRes.findings);
    Object.assign(metrics, pinRes.metrics);
    notes.push(pinRes.summary);
  }

  if (crossSheetSpec && crossSheetSpec.enabled !== false && schematicSheets && schematicSheets.length > 0) {
    const topo = extractCrossSheetTopology(schematicSheets);
    const csRes = evaluateCrossSheetPorts(topo, crossSheetSpec);
    findings.push(...csRes.findings);
    Object.assign(metrics, csRes.metrics);
    notes.push(csRes.summary);
  }

  const allOk = !ngspiceInfraError && findings.every((f) => f.severity !== 'error');
  const verdict: Verdict = ngspiceInfraError || l4.verdict === 'ERROR' ? 'ERROR' : l4.verdict === 'PASS' && allOk ? 'PASS' : 'FAIL';
  l4 = {
    ...l4,
    verdict,
    summary: `${l4.summary} | ${ngspiceInfraError ? 'L4-SIM NGSPICE ERROR' : allOk ? 'L4-SIM/Derating OK' : 'L4-SIM/Derating FAILED'} (${notes.join('; ') || 'checked'}).`,
    metrics: { ...l4.metrics, ...metrics },
    findings: [...l4.findings, ...findings],
  };
  return l4;
}

export interface AutoAuditEnhancements {
  derating: BomDeratingResult;
  waveformSvg: string;
  simEngine: string;
  infraError?: boolean;
  parasiticInjected?: boolean;
  injectedLoopResistanceOhm?: number | null;
  injectedLoopInductanceNh?: number | null;
}

/**
 * Task-agnostic BOM derating + SMT feeder cost audit + auto-inferred RC/LDO SVG waveform
 * for `eda-bench audit` HTML certificates.
 */
export async function buildAutoAuditEnhancements(
  netlist: ParsedNetlist,
  spiceDriverOverride?: SpiceEnginePort,
  pcbGeometry?: ParsedPcbGeometry | null,
  stackup?: PcbStackupSummary | null,
): Promise<AutoAuditEnhancements> {
  const derating = evaluateBomDeratingAndCost(netlist);
  const spice = spiceDriverOverride ?? (await getDefaultSpiceDriver());
  const resistors = [...netlist.componentsByDesignator.values()]
    .filter((c) => /^R\d+/i.test(c.designator))
    .map((c) => ({ c, ohms: parseEngineeringValue(c.value || c.comment || '') }))
    .filter((x): x is { c: typeof x.c; ohms: number } => x.ohms !== null && x.ohms > 0)
    .sort((a, b) => a.c.designator.localeCompare(b.c.designator, undefined, { numeric: true }));

  const targetR = resistors[0];
  const series: WaveformSeries[] = [];
  let simEngine = spice.available ? spice.version : 'pure-ts-fallback';

  if (targetR) {
    const [capF, vdd] = [50e-12, 3.3];
    const deck = buildRcSpiceDeck({
      title: `Auto Audit RC Probe (${targetR.c.designator}=${targetR.ohms}Ohm, C_load=50pF)`,
      resistanceOhm: targetR.ohms, capacitanceF: capF, vddVolts: vdd, runTran: true, runAc: true,
    });
    let tranSamples: Array<{ timeS: number; vOut: number }> = [];
    let acSamples: Array<{ freqHz: number; vMag: number; vDb: number }> = [];
    if (spice.available) {
      const res = await spice.runDeck(deck);
      if (!res.ok) return { derating, waveformSvg: '', simEngine: 'ngspice-error', infraError: true, parasiticInjected: false, injectedLoopResistanceOhm: null, injectedLoopInductanceNh: null };
      const parsed = parseNgspicePrintTable(res.stdout);
      if (parsed.transient.length < 4 || parsed.ac.length < 4) {
        return { derating, waveformSvg: '', simEngine: 'ngspice-error', infraError: true, parasiticInjected: false, injectedLoopResistanceOhm: null, injectedLoopInductanceNh: null };
      }
      tranSamples = parsed.transient;
      acSamples = parsed.ac;
      simEngine = res.version ?? spice.version;
    } else {
      tranSamples = simulateTransientFallback(targetR.ohms, capF, vdd);
      acSamples = simulateAcBodeFallback(targetR.ohms, capF);
      simEngine = 'pure-ts-fallback';
    }
    const riseNs = measureRiseTimeNs(tranSamples, vdd * 0.3, vdd * 0.7);
    const fcHz = measureAcCutoffHz(acSamples);
    series.push(
      {
        id: 'auto-tran',
        title: `RC Step Response · ${targetR.c.designator} (${targetR.c.value || `${targetR.ohms}Ω`}) + 50pF Load`,
        kind: 'transient', xLabel: 'Time', yLabel: 'Voltage', xUnit: 's', yUnit: 'V',
        points: tranSamples.map((s) => ({ x: s.timeS, y: s.vOut })),
        thresholdLines: [
          { y: vdd * 0.3, label: '30% V_DD', color: '#8A8882' },
          { y: vdd * 0.7, label: '70% V_DD', color: '#1B6B3A' },
        ],
        annotation: `Measured 30%->70% rise time: ${riseNs ?? 'N/A'} ns`,
        passed: true,
      },
      {
        id: 'auto-ac',
        title: `AC Bode Transfer · ${targetR.c.designator} (${targetR.c.value || `${targetR.ohms}Ω`}) + 50pF Load`,
        kind: 'ac_bode', xLabel: 'Frequency', yLabel: 'Gain', xUnit: 'Hz', yUnit: 'dB', logX: true,
        points: acSamples.map((s) => ({ x: s.freqHz, y: s.vDb })),
        thresholdLines: [{ y: -3.01, label: '-3dB cutoff', color: '#D97757' }],
        annotation: `Measured -3dB bandwidth: ${fcHz !== null ? `${Math.round(fcHz)} Hz` : 'N/A'}`,
        passed: true,
      },
    );
  }

  const activeLdo = await buildAutoActivePowerWaveform(netlist, spice, pcbGeometry, stackup);
  if (activeLdo.infraError) {
    return {
      derating, waveformSvg: '', simEngine: 'ngspice-error', infraError: true,
      parasiticInjected: activeLdo.parasiticInjected,
      injectedLoopResistanceOhm: activeLdo.injectedLoopResistanceOhm,
      injectedLoopInductanceNh: activeLdo.injectedLoopInductanceNh,
    };
  }
  if (activeLdo.series) {
    series.push(activeLdo.series);
    if (activeLdo.engineUsed && (activeLdo.engineUsed !== 'pure-ts-fallback' || !targetR)) {
      simEngine = activeLdo.engineUsed;
    }
  }
  return {
    derating,
    waveformSvg: series.length > 0 ? renderWaveformSvg(series, simEngine) : '',
    simEngine,
    infraError: false,
    parasiticInjected: activeLdo.parasiticInjected,
    injectedLoopResistanceOhm: activeLdo.injectedLoopResistanceOhm,
    injectedLoopInductanceNh: activeLdo.injectedLoopInductanceNh,
  };
}
