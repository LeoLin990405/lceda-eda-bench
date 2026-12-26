import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeActivePowerTelemetry,
  buildActivePowerChainDeck,
  buildActivePowerWaveformSeries,
  parseActivePowerTrace,
  simulateActivePowerFallback,
  type ActivePowerSample,
} from '../core/active-spice.js';
import { evaluateLcscPartTruth, normalizeLcscCode, type LcscTruthResult } from '../core/lcsc-truth.js';
import type { ParsedNetlist } from '../core/netlist-parser.js';
import type {
  ActivePowerAssertion,
  LcscCatalogPart,
  LcscCatalogPort,
  LcscTruthSpec,
  SpiceEnginePort,
  WaveformSeries,
} from '../core/sim-types.js';
import { parseEngineeringValue } from '../core/spice-sim.js';
import type { JudgeReport, LayerResult } from '../core/types.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';

type Finding = LayerResult['findings'][number];

export interface ActivePowerRunSummary {
  findings: Finding[];
  metrics: Record<string, number | string | boolean | null>;
  notes: string[];
  engineUsed: string;
}

/**
 * Executes active-device NGspice subcircuit checks (Schottky + closed-loop LDO + bulk cap + load step + thermal)
 * with transparent pure-TS fallback when `ngspice` is unavailable.
 */
export async function runActivePowerSimChecks(
  netlist: ParsedNetlist,
  checks: ActivePowerAssertion[],
  spice: SpiceEnginePort,
  waveforms: WaveformSeries[],
): Promise<ActivePowerRunSummary> {
  const findings: Finding[] = [];
  const metrics: Record<string, number | string | boolean | null> = {};
  const notes: string[] = [];
  let engineUsed = 'pure-ts-fallback';

  for (const chk of checks) {
    const ldoComp = netlist.componentsByDesignator.get(chk.ldoDesignator);
    const capComp = netlist.componentsByDesignator.get(chk.outputCapDesignator);
    const capF = capComp ? parseEngineeringValue(capComp.value || capComp.comment || '') : null;

    if (!ldoComp) {
      findings.push({
        severity: 'error',
        code: 'SIM_ACTIVE_DEVICE_MISSING',
        message: `[${chk.id}] LDO component ${chk.ldoDesignator} not found in netlist.`,
        location: chk.ldoDesignator,
      });
      continue;
    }
    if (capF === null || capF <= 0) {
      findings.push({
        severity: 'error',
        code: 'SIM_COMPONENT_UNPARSABLE',
        message: `[${chk.id}] Output capacitor ${chk.outputCapDesignator} missing or unparsable for active LDO simulation.`,
        location: chk.outputCapDesignator,
      });
      continue;
    }

    const vTarget = chk.voutTargetVolts ?? 3.3;
    let loadCurrentMa = chk.loadCurrentMa ?? 200;
    if (chk.loadResistorDesignator) {
      const rComp = netlist.componentsByDesignator.get(chk.loadResistorDesignator);
      const rOhms = rComp ? parseEngineeringValue(rComp.value || rComp.comment || '') : null;
      if (rOhms !== null && rOhms > 0) {
        loadCurrentMa += (vTarget / rOhms) * 1000;
      }
    }

    const hasSchottky = chk.schottkyDesignator
      ? netlist.componentsByDesignator.has(chk.schottkyDesignator)
      : false;
    const deckOpts = {
      title: `Active Power Chain ${chk.id} (${chk.ldoDesignator}, ${chk.outputCapDesignator}=${capComp?.value || capF})`,
      vinVolts: chk.vinVolts ?? 5.0,
      vinRippleVpp: chk.vinRippleVpp ?? 0.12,
      hasSchottky,
      voutTargetVolts: vTarget,
      dropoutVolts: chk.dropoutVolts ?? 1.1,
      outputCapF: capF,
      loadCurrentMa,
      loadStepMa: chk.loadStepMa ?? 200,
    };

    const deck = buildActivePowerChainDeck(deckOpts);
    let samples: ActivePowerSample[] = [];
    if (spice.available) {
      const res = await spice.runDeck(deck);
      if (res.ok) {
        samples = parseActivePowerTrace(res.stdout);
        if (samples.length >= 10) engineUsed = res.version ?? spice.version;
      }
    }
    if (samples.length < 10) {
      samples = simulateActivePowerFallback(deckOpts);
    }

    const analysis = analyzeActivePowerTelemetry(samples, chk);
    metrics[`sim_${chk.id}_voutV`] = analysis.vOutSteadyV;
    metrics[`sim_${chk.id}_rippleMv`] = analysis.vOutRippleMv;
    metrics[`sim_${chk.id}_powerMw`] = analysis.ldoPowerMw;
    metrics[`sim_${chk.id}_tjC`] = analysis.ldoJunctionTempC;
    notes.push(
      `active(${chk.ldoDesignator}): Vout=${analysis.vOutSteadyV}V, ripple=${analysis.vOutRippleMv}mVpp, P=${analysis.ldoPowerMw}mW, Tj=${analysis.ldoJunctionTempC}°C`,
    );

    waveforms.push(
      buildActivePowerWaveformSeries(chk, samples, analysis, capComp?.value || `${capF}F`),
    );

    if (!analysis.passed) {
      findings.push({
        severity: 'error',
        code: 'SIM_ACTIVE_POWER_VIOLATION',
        message: `[${chk.id}] ${chk.description}: ${analysis.violations.join('; ')} (engine=${engineUsed}).`,
        location: chk.ldoDesignator,
      });
    }
  }

  return { findings, metrics, notes, engineUsed };
}

/**
 * Runs real LCSC / JLCPCB catalog truth verification against inline snapshots + cached/live API.
 */
export async function runLcscTruthCheck(
  netlist: ParsedNetlist,
  spec: LcscTruthSpec,
  artDir: string,
  artifacts: JudgeReport['artifacts'],
  catalogClient?: LcscCatalogPort,
): Promise<{ result: LcscTruthResult; findings: Finding[]; metrics: Record<string, number | string | boolean | null>; notes: string[] }> {
  const snapshot = spec.catalogSnapshot ?? {};
  const missingCodes = [...netlist.componentsByDesignator.values()]
    .map((c) => normalizeLcscCode(c.supplierPart))
    .filter((code): code is string => code !== null && !(code in snapshot));

  let fetchedParts: Record<string, LcscCatalogPart | null> = {};
  if (missingCodes.length > 0) {
    const client = catalogClient ?? new LcscCatalogClient();
    const res = await client.lookupParts(missingCodes);
    fetchedParts = res.parts;
  }

  const result = evaluateLcscPartTruth(netlist, fetchedParts, spec);
  artifacts.lcscTruthJsonPath = path.join(artDir, 'lcsc-truth.json');
  await writeFile(artifacts.lcscTruthJsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

  return {
    result,
    findings: result.findings,
    metrics: result.metrics,
    notes: [result.summary],
  };
}

/**
 * Auto-detects an LDO + output capacitor on any audited board and appends a live active power-chain
 * transient waveform series for `audit-certificate.html`.
 */
export async function buildAutoActivePowerWaveform(
  netlist: ParsedNetlist,
  spice: SpiceEnginePort,
): Promise<{ series: WaveformSeries | null; engineUsed: string | null }> {
  const comps = [...netlist.componentsByDesignator.values()];
  const ldo = comps.find((c) => /AMS1117|ME6211|XC6206|LDO|LM1117/i.test(`${c.value} ${c.comment} ${c.description}`));
  if (!ldo) return { series: null, engineUsed: null };

  const caps = comps
    .filter((c) => /^C\d+/i.test(c.designator))
    .map((c) => ({ c, farads: parseEngineeringValue(c.value || c.comment || '') }))
    .filter((x): x is { c: typeof x.c; farads: number } => x.farads !== null && x.farads >= 1e-6)
    .sort((a, b) => b.farads - a.farads);
  const outCap = caps[0];
  if (!outCap) return { series: null, engineUsed: null };

  const schottky = comps.find((c) => /^D\d+/i.test(c.designator) && /SS34|SS14|1N5819|Schottky|肖特基/i.test(`${c.value} ${c.comment} ${c.description}`));
  const assertion: ActivePowerAssertion = {
    id: 'auto-active-ldo',
    description: `Auto Active Power Chain (${ldo.designator} + ${outCap.c.designator})`,
    vinVolts: 5.0,
    vinRippleVpp: 0.12,
    schottkyDesignator: schottky?.designator,
    ldoDesignator: ldo.designator,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapDesignator: outCap.c.designator,
    loadCurrentMa: 200,
    loadStepMa: 200,
    maxRippleMv: 140,
    maxJunctionTempC: 100,
  };
  const waveforms: WaveformSeries[] = [];
  const res = await runActivePowerSimChecks(netlist, [assertion], spice, waveforms);
  return { series: waveforms[0] ?? null, engineUsed: res.engineUsed };
}
