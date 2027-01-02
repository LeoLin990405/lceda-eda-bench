import { mkdir, writeFile } from 'node:fs/promises';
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
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary, type PcbStackupSummary, type RawLiveStackup } from '../core/pcb-stackup.js';
import {
  evaluatePostRoutePowerDrop,
  injectParasiticsIntoActivePowerDeck,
} from '../core/post-layout-parasitics.js';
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
const GND_NET_RE = /^(?:GND|PGND|DGND|AGND)$/i;
const PWR_NET_RE = /^(?:VIN|VBUS|VCC|VDD|VSYS|VBAT|PWR|5V|3V3|\+5V|\+3V3)/i;

export interface ActivePowerRunSummary {
  findings: Finding[];
  metrics: Record<string, number | string | boolean | null>;
  notes: string[];
  engineUsed: string;
  infraError: boolean;
  parasiticInjected: boolean;
  injectedLoopResistanceOhm: number | null;
  injectedLoopInductanceNh: number | null;
}

export interface RawPcbSimContext { epcb2Text?: string; liveStackup?: RawLiveStackup | null; liveStackupJson?: string; }

function resolvePcbContextForSim(
  pcbGeometry: ParsedPcbGeometry | null | undefined, stackup: PcbStackupSummary | null | undefined, rawPcb?: RawPcbSimContext,
): { pcbGeometry: ParsedPcbGeometry | null; stackup: PcbStackupSummary | null } {
  const epcb2Text = rawPcb?.epcb2Text;
  let effPcb = pcbGeometry ?? null;
  let effStackup = stackup ?? null;
  if (!effPcb && epcb2Text) try { effPcb = parseEpcb2Geometry(epcb2Text); } catch { effPcb = null; }
  if (!effStackup && epcb2Text) {
    let live: RawLiveStackup | null = rawPcb?.liveStackup ?? null;
    if (!live && rawPcb?.liveStackupJson) try { live = JSON.parse(rawPcb.liveStackupJson) as RawLiveStackup; } catch { live = null; }
    try { effStackup = parseEpcb2StackupSummary(epcb2Text, live); } catch { effStackup = null; }
  }
  return { pcbGeometry: effPcb, stackup: effStackup };
}

function resolveActivePowerLoopParasitics(
  pcbGeometry: ParsedPcbGeometry | null | undefined,
  stackup: PcbStackupSummary | null | undefined,
  netlist: ParsedNetlist,
  chk: ActivePowerAssertion,
): { loopResistanceOhm: number; loopInductanceNh: number; powerNet: string | null } {
  if (!pcbGeometry) return { loopResistanceOhm: 0, loopInductanceNh: 0, powerNet: null };
  const pd = evaluatePostRoutePowerDrop({ pcb: pcbGeometry, stackup });
  const nets = pd.netParasitics;

  const candidateNets = new Set<string>();
  const capComp = netlist.componentsByDesignator.get(chk.outputCapDesignator);
  const outNet = capComp?.pins.find((p) => p.net.trim() && !GND_NET_RE.test(p.net.trim()))?.net.trim();
  const addCompNets = (des: string | undefined) => {
    const comp = des ? netlist.componentsByDesignator.get(des) : undefined;
    if (!comp) return;
    for (const p of comp.pins) {
      const n = p.net.trim();
      if (!n || GND_NET_RE.test(n) || (outNet && n === outNet)) continue;
      if (des === chk.ldoDesignator && /^(?:VOUT|V_?OUT|OUT|VO)$/i.test(p.name.trim())) continue;
      candidateNets.add(n);
    }
  };
  addCompNets(chk.schottkyDesignator);
  addCompNets(chk.ldoDesignator);

  const directChecks = pd.powerDropChecks.filter((c) => candidateNets.has(c.powerNet) && c.loopResistanceOhm > 0);
  if (directChecks.length > 0) {
    directChecks.sort((a, b) => b.loopResistanceOhm - a.loopResistanceOhm);
    const best = directChecks[0]!;
    return { loopResistanceOhm: best.loopResistanceOhm, loopInductanceNh: best.loopInductanceNh, powerNet: best.powerNet };
  }

  const gndNet = Object.keys(nets).find((n) => /^GND$/i.test(n)) ?? Object.keys(nets).find((n) => GND_NET_RE.test(n));
  const gndP = gndNet ? nets[gndNet] : undefined;
  let bestDirect: { r: number; l: number; net: string } | null = null;
  for (const cn of candidateNets) {
    const p = nets[cn];
    if (!p || (p.segmentCount === 0 && p.viaCount === 0)) continue;
    const r = Number((p.seriesResistanceOhm + (gndP?.seriesResistanceOhm ?? 0)).toFixed(6));
    const l = Number((p.seriesInductanceNh + (gndP?.seriesInductanceNh ?? 0)).toFixed(3));
    if (r > 0 && (!bestDirect || r > bestDirect.r)) bestDirect = { r, l, net: cn };
  }
  if (bestDirect) return { loopResistanceOhm: bestDirect.r, loopInductanceNh: bestDirect.l, powerNet: bestDirect.net };

  const positiveChecks = pd.powerDropChecks.filter((c) => c.loopResistanceOhm > 0);
  if (positiveChecks.length > 0) {
    const targetVin = chk.vinVolts ?? 5.0;
    positiveChecks.sort((a, b) => {
      const da = a.railVoltageV !== null ? Math.abs(a.railVoltageV - targetVin) : 999;
      const db = b.railVoltageV !== null ? Math.abs(b.railVoltageV - targetVin) : 999;
      return da !== db ? da - db : b.loopResistanceOhm - a.loopResistanceOhm;
    });
    const best = positiveChecks[0]!;
    return { loopResistanceOhm: best.loopResistanceOhm, loopInductanceNh: best.loopInductanceNh, powerNet: best.powerNet };
  }

  for (const [netName, p] of Object.entries(nets)) {
    if (!PWR_NET_RE.test(netName) || GND_NET_RE.test(netName)) continue;
    const r = Number((p.seriesResistanceOhm + (gndP?.seriesResistanceOhm ?? 0)).toFixed(6));
    const l = Number((p.seriesInductanceNh + (gndP?.seriesInductanceNh ?? 0)).toFixed(3));
    if (r > 0) return { loopResistanceOhm: r, loopInductanceNh: l, powerNet: netName };
  }

  return { loopResistanceOhm: 0, loopInductanceNh: 0, powerNet: null };
}

/**
 * Executes active-device NGspice subcircuit checks (Schottky + closed-loop LDO + bulk cap + load step + thermal).
 * Analytical fallback is ONLY permitted when NGspice is absent (`!spice || !spice.available`); execution failures
 * when NGspice is available surface explicit `SIM_ENGINE_EXECUTION_ERROR` findings with `infraError = true`.
 */
export async function runActivePowerSimChecks(
  netlist: ParsedNetlist,
  checks: ActivePowerAssertion[],
  spice: SpiceEnginePort | null | undefined,
  waveforms: WaveformSeries[],
  pcbGeometry?: ParsedPcbGeometry | null,
  stackup?: PcbStackupSummary | null,
  artDir?: string,
  rawPcb?: RawPcbSimContext,
): Promise<ActivePowerRunSummary> {
  const { pcbGeometry: effPcbGeometry, stackup: effStackup } =
    checks.length > 0 ? resolvePcbContextForSim(pcbGeometry, stackup, rawPcb) : { pcbGeometry: pcbGeometry ?? null, stackup: stackup ?? null };
  const findings: Finding[] = [];
  const metrics: Record<string, number | string | boolean | null> = {};
  const notes: string[] = [];
  let engineUsed = 'pure-ts-fallback';
  let infraError = false;
  let parasiticInjected = false;
  let injectedLoopResistanceOhm: number | null = null;
  let injectedLoopInductanceNh: number | null = null;

  const recordEngineError = (chk: ActivePowerAssertion, reason: string): void => {
    infraError = true;
    engineUsed = 'ngspice-error';
    metrics[`sim_${chk.id}_voutV`] = -1;
    notes.push(`active(${chk.ldoDesignator}) ngspice-error: ${reason}`);
    findings.push({
      severity: 'error',
      code: 'SIM_ENGINE_EXECUTION_ERROR',
      message: `[${chk.id}] Active SPICE simulation failed (${spice?.version ?? 'ngspice'}): ${reason}.`,
      location: chk.ldoDesignator,
    });
  };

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

    const baseDeck = buildActivePowerChainDeck(deckOpts);
    const loop = resolveActivePowerLoopParasitics(effPcbGeometry, effStackup, netlist, chk);
    const useParasitics = loop.loopResistanceOhm > 0;
    const deck = useParasitics
      ? injectParasiticsIntoActivePowerDeck(
          baseDeck,
          loop.loopResistanceOhm,
          loop.loopInductanceNh > 0 ? loop.loopInductanceNh : undefined,
        )
      : baseDeck;

    if (useParasitics) {
      parasiticInjected = true;
      injectedLoopResistanceOhm = loop.loopResistanceOhm;
      injectedLoopInductanceNh = loop.loopInductanceNh;
    }

    if (artDir) {
      await mkdir(artDir, { recursive: true });
      const safeId = chk.id.replace(/[^A-Za-z0-9_.-]+/g, '_');
      const rawPath = path.join(artDir, `active-${safeId}-raw.cir`);
      await writeFile(rawPath, baseDeck, 'utf8');
      metrics[`sim_${chk.id}_rawCirPath`] = rawPath;
      if (useParasitics) {
        const parPath = path.join(artDir, `active-${safeId}-parasitic.cir`);
        await writeFile(parPath, deck, 'utf8');
        metrics[`sim_${chk.id}_parasiticCirPath`] = parPath;
      }
    }

    let samples: ActivePowerSample[] = [];
    if (!spice || !spice.available) {
      samples = simulateActivePowerFallback(deckOpts);
      if (!infraError) engineUsed = 'pure-ts-fallback';
    } else {
      let res: Awaited<ReturnType<SpiceEnginePort['runDeck']>>;
      try {
        res = await spice.runDeck(deck);
      } catch (err) {
        recordEngineError(chk, `exit error: ${String(err)}`);
        continue;
      }
      if (!res.ok) {
        const errText = res.stderr.trim();
        const reason = /timed?\s*out/i.test(errText)
          ? `timeout (${errText})`
          : `exit error (${errText || 'non-zero exit status'})`;
        recordEngineError(chk, reason);
        continue;
      }
      if (!res.stdout || res.stdout.trim().length === 0) {
        recordEngineError(chk, 'empty output (stdout was empty)');
        continue;
      }
      samples = parseActivePowerTrace(res.stdout);
      if (samples.length < 10) {
        recordEngineError(chk, `truncated output (${samples.length} samples < minimum 10)`);
        continue;
      }
      if (!infraError) engineUsed = res.version ?? spice.version;
    }

    const analysis = analyzeActivePowerTelemetry(samples, chk);
    metrics[`sim_${chk.id}_voutV`] = analysis.vOutSteadyV;
    metrics[`sim_${chk.id}_rippleMv`] = analysis.vOutRippleMv;
    metrics[`sim_${chk.id}_powerMw`] = analysis.ldoPowerMw;
    metrics[`sim_${chk.id}_tjC`] = analysis.ldoJunctionTempC;
    const parNote = useParasitics ? `, pcbR=${loop.loopResistanceOhm}Ω, pcbL=${loop.loopInductanceNh}nH` : '';
    notes.push(
      `active(${chk.ldoDesignator}): Vout=${analysis.vOutSteadyV}V, ripple=${analysis.vOutRippleMv}mVpp, P=${analysis.ldoPowerMw}mW, Tj=${analysis.ldoJunctionTempC}°C${parNote}`,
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

  const finalEngine = infraError ? 'ngspice-error' : engineUsed;
  metrics.parasiticInjected = parasiticInjected;
  metrics.injectedLoopResistanceOhm = injectedLoopResistanceOhm;
  metrics.injectedLoopInductanceNh = injectedLoopInductanceNh;
  metrics.simEngine = finalEngine;
  metrics.simPassed = !infraError && findings.every((f) => f.severity !== 'error');

  return { findings, metrics, notes, engineUsed: finalEngine, infraError, parasiticInjected, injectedLoopResistanceOhm, injectedLoopInductanceNh };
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
  spice: SpiceEnginePort | null | undefined,
  pcbGeometry?: ParsedPcbGeometry | null,
  stackup?: PcbStackupSummary | null,
): Promise<{
  series: WaveformSeries | null;
  engineUsed: string | null;
  infraError: boolean;
  findings: Finding[];
  parasiticInjected: boolean;
  injectedLoopResistanceOhm: number | null;
  injectedLoopInductanceNh: number | null;
}> {
  const comps = [...netlist.componentsByDesignator.values()];
  const ldo = comps.find((c) => /AMS1117|ME6211|XC6206|LDO|LM1117/i.test(`${c.value} ${c.comment} ${c.description}`));
  if (!ldo) {
    return { series: null, engineUsed: null, infraError: false, findings: [], parasiticInjected: false, injectedLoopResistanceOhm: null, injectedLoopInductanceNh: null };
  }

  const caps = comps
    .filter((c) => /^C\d+/i.test(c.designator))
    .map((c) => ({ c, farads: parseEngineeringValue(c.value || c.comment || '') }))
    .filter((x): x is { c: typeof x.c; farads: number } => x.farads !== null && x.farads >= 1e-6)
    .sort((a, b) => b.farads - a.farads);
  const outCap = caps[0];
  if (!outCap) {
    return { series: null, engineUsed: null, infraError: false, findings: [], parasiticInjected: false, injectedLoopResistanceOhm: null, injectedLoopInductanceNh: null };
  }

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
  const res = await runActivePowerSimChecks(netlist, [assertion], spice, waveforms, pcbGeometry, stackup);
  return {
    series: res.infraError ? null : (waveforms[0] ?? null),
    engineUsed: res.engineUsed,
    infraError: res.infraError,
    findings: res.findings,
    parasiticInjected: res.parasiticInjected,
    injectedLoopResistanceOhm: res.injectedLoopResistanceOhm,
    injectedLoopInductanceNh: res.injectedLoopInductanceNh,
  };
}
