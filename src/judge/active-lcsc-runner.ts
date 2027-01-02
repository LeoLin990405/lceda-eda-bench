import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeActivePowerTelemetry, buildActivePowerChainDeck, buildActivePowerWaveformSeries,
  parseActivePowerTrace, simulateActivePowerFallback, type ActivePowerSample,
} from '../core/active-spice.js';
import { evaluateLcscPartTruth, normalizeLcscCode, type LcscTruthResult } from '../core/lcsc-truth.js';
import type { ParsedNetlist } from '../core/netlist-parser.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary, type PcbStackupSummary, type RawLiveStackup } from '../core/pcb-stackup.js';
import { evaluatePostRoutePowerDrop, injectParasiticsIntoActivePowerDeck } from '../core/post-layout-parasitics.js';
import type {
  ActivePowerAssertion, LcscCatalogPart, LcscCatalogPort, LcscTruthSpec, SpiceEnginePort, WaveformSeries,
} from '../core/sim-types.js';
import { parseEngineeringValue } from '../core/spice-sim.js';
import type { JudgeReport, LayerResult } from '../core/types.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';

type Finding = LayerResult['findings'][number];
const GND_NET_RE = /^(?:GND|PGND|DGND|AGND)$/i;
const PWR_NET_RE = /^(?:VIN|VBUS|VCC|VDD|VSYS|VBAT|PWR|5V|3V3|\+5V|\+3V3)/i;
const LDO_OUT_PIN_RE = /^(?:VOUT|V_?OUT|OUT|VO)$/i;
const LDO_IN_PIN_RE = /^(?:VIN|V_?IN|PVIN|AVIN|IN|VI)$/i;
const LDO_AUX_PIN_RE = /^(?:EN|SHDN|FB|ADJ|NC|BP|BYP|PG|SS|NR)$/i;
const round3 = (n: number): number => Number(n.toFixed(3));
const round6 = (n: number): number => Number(n.toFixed(6));

interface ActivePowerLoopParasitics {
  preLoopResistanceOhm: number;
  preLoopInductanceNh: number;
  postDiodeResistanceOhm: number;
  postDiodeInductanceNh: number;
  totalLoopResistanceOhm: number;
  totalLoopInductanceNh: number;
  powerNet: string | null;
  topologyNote: string | null;
}

const singleLoop = (
  r: number, l: number, powerNet: string | null, topologyNote: string | null = null,
): ActivePowerLoopParasitics => ({
  preLoopResistanceOhm: r, preLoopInductanceNh: l,
  postDiodeResistanceOhm: 0, postDiodeInductanceNh: 0,
  totalLoopResistanceOhm: r, totalLoopInductanceNh: l,
  powerNet, topologyNote,
});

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
): ActivePowerLoopParasitics {
  if (!pcbGeometry) return singleLoop(0, 0, null);
  const capComp = netlist.componentsByDesignator.get(chk.outputCapDesignator);
  const ldoComp = netlist.componentsByDesignator.get(chk.ldoDesignator);
  const capOutNet = capComp?.pins.find((p) => p.net.trim() && !GND_NET_RE.test(p.net.trim()))?.net.trim();
  const ldoOutNet = ldoComp?.pins.find((p) => p.net.trim() && !GND_NET_RE.test(p.net.trim()) && LDO_OUT_PIN_RE.test(p.name.trim()))?.net.trim();
  const outNet = capOutNet || ldoOutNet;

  const ldoInPins = (ldoComp?.pins ?? []).filter((p) => {
    const n = p.net.trim();
    return Boolean(n) && !GND_NET_RE.test(n) && (!outNet || n !== outNet) && !LDO_OUT_PIN_RE.test(p.name.trim());
  });
  const ldoInNet = (
    ldoInPins.find((p) => LDO_IN_PIN_RE.test(p.name.trim())) ??
    ldoInPins.find((p) => !LDO_AUX_PIN_RE.test(p.name.trim())) ??
    ldoInPins[0]
  )?.net.trim();

  const schComp = chk.schottkyDesignator ? netlist.componentsByDesignator.get(chk.schottkyDesignator) : undefined;
  const schNets = schComp ? [...new Set(schComp.pins.map((p) => p.net.trim()).filter((n) => n && !GND_NET_RE.test(n)))] : [];
  const postNet = schNets.length === 2 && ldoInNet && schNets.includes(ldoInNet) ? ldoInNet : null;
  const preRaw = postNet ? (schNets.find((n) => n !== postNet) ?? null) : null;
  const preNet = preRaw && (!outNet || preRaw !== outNet) ? preRaw : null;

  const candidateNets = new Set<string>();
  for (const des of [chk.schottkyDesignator, chk.ldoDesignator]) {
    const comp = des ? netlist.componentsByDesignator.get(des) : undefined;
    for (const p of comp?.pins ?? []) {
      const n = p.net.trim();
      if (!n || GND_NET_RE.test(n) || (outNet && n === outNet)) continue;
      if (des === chk.ldoDesignator && LDO_OUT_PIN_RE.test(p.name.trim())) continue;
      candidateNets.add(n);
    }
  }

  const loadCurrentByNetA = preNet && postNet ? { [preNet]: 1, [postNet]: 1 } : undefined;
  const pd = evaluatePostRoutePowerDrop({ pcb: pcbGeometry, stackup, loadCurrentByNetA });
  const nets = pd.netParasitics;
  const checkByNet = new Map(pd.powerDropChecks.map((c) => [c.powerNet, c]));
  const gndNet = Object.keys(nets).find((n) => /^GND$/i.test(n)) ?? Object.keys(nets).find((n) => GND_NET_RE.test(n));
  const gndP = gndNet ? nets[gndNet] : undefined;

  if (preNet && postNet) {
    const [preChk, postChk, preP, postP] = [checkByNet.get(preNet), checkByNet.get(postNet), nets[preNet], nets[postNet]];
    const rPre = round6(preChk?.powerResistanceOhm ?? (preP && (preP.segmentCount > 0 || preP.viaCount > 0) ? preP.seriesResistanceOhm : 0));
    const rPost = round6(postChk?.powerResistanceOhm ?? (postP && (postP.segmentCount > 0 || postP.viaCount > 0) ? postP.seriesResistanceOhm : 0));
    const [lPre, lPost] = [preP?.seriesInductanceNh ?? 0, postP?.seriesInductanceNh ?? 0];
    const retNet = postChk?.returnNet ?? preChk?.returnNet ?? gndNet ?? null;
    const rGnd = (postChk?.returnResistanceOhm ?? preChk?.returnResistanceOhm ?? (retNet ? nets[retNet]?.seriesResistanceOhm : 0)) ?? 0;
    const lGnd = retNet ? (nets[retNet]?.seriesInductanceNh ?? 0) : 0;

    const noteParts: string[] = [];
    const postAttach = netlist.nets.get(postNet)?.map((e) => e.designator)
      ?? [...netlist.componentsByDesignator.values()].filter((c) => c.pins.some((p) => p.net.trim() === postNet)).map((c) => c.designator);
    const postBranches = [...new Set(postAttach)].filter((d) => d !== chk.schottkyDesignator && d !== chk.ldoDesignator && !/^C\d+/i.test(d));
    if (postBranches.length > 0) noteParts.push(`branched post-diode net "${postNet}" (extra loads: ${postBranches.join(', ')}; lumped 1-chain approximation)`);
    const watched = new Set([preNet, postNet, ...(retNet ? [retNet] : [])]);
    const fragNets = [...new Set(pd.findings
      .filter((f) => (f.code === 'POST_LAYOUT_NET_FRAGMENTED' || f.code === 'POST_LAYOUT_OPEN_CIRCUIT') && f.location && watched.has(f.location))
      .map((f) => f.location!))];
    if (fragNets.length > 0) noteParts.push(`fragmented/open copper on ${fragNets.join(', ')}`);
    if ((postChk?.returnPathStatus ?? preChk?.returnPathStatus) === 'missing_unverified') noteParts.push(`return net "${retNet ?? 'GND'}" missing copper (return R=0)`);
    if (preChk?.returnNet && postChk?.returnNet && preChk.returnNet !== postChk.returnNet) noteParts.push(`distinct return nets (${preChk.returnNet} vs ${postChk.returnNet}); counted ${retNet} once`);

    if (rPre > 0 && rPost > 0) {
      const [preLoopR, preLoopL, postL] = [round6(rPre + rGnd), round3(lPre + lGnd), round3(lPost)];
      return {
        preLoopResistanceOhm: preLoopR, preLoopInductanceNh: preLoopL,
        postDiodeResistanceOhm: rPost, postDiodeInductanceNh: postL,
        totalLoopResistanceOhm: round6(preLoopR + rPost), totalLoopInductanceNh: round3(preLoopL + postL),
        powerNet: `${preNet}->${postNet}`, topologyNote: noteParts.length > 0 ? noteParts.join('; ') : null,
      };
    }
    if (rPre > 0 || rPost > 0) {
      const [presentNet, missingNet, activeChk] = rPre > 0 ? [preNet, postNet, preChk] : [postNet, preNet, postChk];
      noteParts.push(`partial series copper: "${missingNet}" unrouted; modeled "${presentNet}" only`);
      const rSingle = activeChk ? activeChk.loopResistanceOhm : round6((rPre > 0 ? rPre : rPost) + rGnd);
      const lSingle = activeChk ? activeChk.loopInductanceNh : round3((rPre > 0 ? lPre : lPost) + lGnd);
      return singleLoop(rSingle, lSingle, presentNet, noteParts.join('; '));
    }
  }

  const directChecks = pd.powerDropChecks.filter((c) => candidateNets.has(c.powerNet) && c.loopResistanceOhm > 0);
  if (directChecks.length > 0) {
    directChecks.sort((a, b) => b.loopResistanceOhm - a.loopResistanceOhm);
    const best = directChecks[0]!;
    return singleLoop(best.loopResistanceOhm, best.loopInductanceNh, best.powerNet);
  }

  let bestDirect: { r: number; l: number; net: string } | null = null;
  for (const cn of candidateNets) {
    const p = nets[cn];
    if (!p || (p.segmentCount === 0 && p.viaCount === 0)) continue;
    const r = round6(p.seriesResistanceOhm + (gndP?.seriesResistanceOhm ?? 0));
    const l = round3(p.seriesInductanceNh + (gndP?.seriesInductanceNh ?? 0));
    if (r > 0 && (!bestDirect || r > bestDirect.r)) bestDirect = { r, l, net: cn };
  }
  if (bestDirect) return singleLoop(bestDirect.r, bestDirect.l, bestDirect.net);

  const positiveChecks = pd.powerDropChecks.filter((c) => c.loopResistanceOhm > 0);
  if (positiveChecks.length > 0) {
    const targetVin = chk.vinVolts ?? 5.0;
    positiveChecks.sort((a, b) => {
      const da = a.railVoltageV !== null ? Math.abs(a.railVoltageV - targetVin) : 999;
      const db = b.railVoltageV !== null ? Math.abs(b.railVoltageV - targetVin) : 999;
      return da !== db ? da - db : b.loopResistanceOhm - a.loopResistanceOhm;
    });
    const best = positiveChecks[0]!;
    return singleLoop(best.loopResistanceOhm, best.loopInductanceNh, best.powerNet);
  }

  for (const [netName, p] of Object.entries(nets)) {
    if (!PWR_NET_RE.test(netName) || GND_NET_RE.test(netName)) continue;
    const r = round6(p.seriesResistanceOhm + (gndP?.seriesResistanceOhm ?? 0));
    const l = round3(p.seriesInductanceNh + (gndP?.seriesInductanceNh ?? 0));
    if (r > 0) return singleLoop(r, l, netName);
  }

  return singleLoop(0, 0, null);
}

/**
 * Executes active-device NGspice subcircuit checks (Schottky + closed-loop LDO + bulk cap + load step + thermal).
 * Analytical fallback is ONLY permitted when NGspice is absent (`!spice || !spice.available`); execution failures
 * when NGspice is available surface explicit `SIM_ENGINE_EXECUTION_ERROR` findings with `infraError = true`.
 */
export async function runActivePowerSimChecks(
  netlist: ParsedNetlist, checks: ActivePowerAssertion[], spice: SpiceEnginePort | null | undefined,
  waveforms: WaveformSeries[], pcbGeometry?: ParsedPcbGeometry | null, stackup?: PcbStackupSummary | null,
  artDir?: string, rawPcb?: RawPcbSimContext,
): Promise<ActivePowerRunSummary> {
  const { pcbGeometry: effPcbGeometry, stackup: effStackup } =
    checks.length > 0 ? resolvePcbContextForSim(pcbGeometry, stackup, rawPcb) : { pcbGeometry: pcbGeometry ?? null, stackup: stackup ?? null };
  const findings: Finding[] = [];
  const metrics: Record<string, number | string | boolean | null> = {};
  const notes: string[] = [];
  let [engineUsed, infraError, parasiticInjected] = ['pure-ts-fallback', false, false];
  let injectedLoopResistanceOhm: number | null = null;
  let injectedLoopInductanceNh: number | null = null;

  const recordEngineError = (chk: ActivePowerAssertion, reason: string): void => {
    infraError = true;
    engineUsed = 'ngspice-error';
    metrics[`sim_${chk.id}_voutV`] = -1;
    notes.push(`active(${chk.ldoDesignator}) ngspice-error: ${reason}`);
    findings.push({
      severity: 'error', code: 'SIM_ENGINE_EXECUTION_ERROR', location: chk.ldoDesignator,
      message: `[${chk.id}] Active SPICE simulation failed (${spice?.version ?? 'ngspice'}): ${reason}.`,
    });
  };

  for (const chk of checks) {
    const ldoComp = netlist.componentsByDesignator.get(chk.ldoDesignator);
    const capComp = netlist.componentsByDesignator.get(chk.outputCapDesignator);
    const capF = capComp ? parseEngineeringValue(capComp.value || capComp.comment || '') : null;

    if (!ldoComp) {
      findings.push({ severity: 'error', code: 'SIM_ACTIVE_DEVICE_MISSING', location: chk.ldoDesignator, message: `[${chk.id}] LDO component ${chk.ldoDesignator} not found in netlist.` });
      continue;
    }
    if (capF === null || capF <= 0) {
      findings.push({ severity: 'error', code: 'SIM_COMPONENT_UNPARSABLE', location: chk.outputCapDesignator, message: `[${chk.id}] Output capacitor ${chk.outputCapDesignator} missing or unparsable for active LDO simulation.` });
      continue;
    }

    const vTarget = chk.voutTargetVolts ?? 3.3;
    let loadCurrentMa = chk.loadCurrentMa ?? 200;
    if (chk.loadResistorDesignator) {
      const rComp = netlist.componentsByDesignator.get(chk.loadResistorDesignator);
      const rOhms = rComp ? parseEngineeringValue(rComp.value || rComp.comment || '') : null;
      if (rOhms !== null && rOhms > 0) loadCurrentMa += (vTarget / rOhms) * 1000;
    }

    const hasSchottky = chk.schottkyDesignator ? netlist.componentsByDesignator.has(chk.schottkyDesignator) : false;
    const deckOpts = {
      title: `Active Power Chain ${chk.id} (${chk.ldoDesignator}, ${chk.outputCapDesignator}=${capComp?.value || capF})`,
      vinVolts: chk.vinVolts ?? 5.0, vinRippleVpp: chk.vinRippleVpp ?? 0.12, hasSchottky,
      voutTargetVolts: vTarget, dropoutVolts: chk.dropoutVolts ?? 1.1, outputCapF: capF,
      loadCurrentMa, loadStepMa: chk.loadStepMa ?? 200,
    };

    const baseDeck = buildActivePowerChainDeck(deckOpts);
    const loop = resolveActivePowerLoopParasitics(effPcbGeometry, effStackup, netlist, chk);
    const useParasitics = loop.totalLoopResistanceOhm > 0;
    const parBaseDeck = useParasitics && loop.postDiodeResistanceOhm > 0
      ? buildActivePowerChainDeck({
          ...deckOpts,
          postDiodeResistanceOhm: loop.postDiodeResistanceOhm,
          postDiodeInductanceNh: loop.postDiodeInductanceNh > 0 ? loop.postDiodeInductanceNh : undefined,
        })
      : baseDeck;
    const deck = useParasitics
      ? injectParasiticsIntoActivePowerDeck(
          parBaseDeck,
          loop.preLoopResistanceOhm,
          loop.preLoopInductanceNh > 0 ? loop.preLoopInductanceNh : undefined,
        )
      : baseDeck;

    if (useParasitics) {
      parasiticInjected = true;
      injectedLoopResistanceOhm = loop.totalLoopResistanceOhm;
      injectedLoopInductanceNh = loop.totalLoopInductanceNh;
      if (loop.postDiodeResistanceOhm > 0) {
        metrics[`sim_${chk.id}_preLoopResistanceOhm`] = loop.preLoopResistanceOhm;
        metrics[`sim_${chk.id}_postDiodeResistanceOhm`] = loop.postDiodeResistanceOhm;
      }
    }
    if (loop.topologyNote) metrics[`sim_${chk.id}_parasiticTopologyNote`] = loop.topologyNote;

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
      try { res = await spice.runDeck(deck); }
      catch (err) { recordEngineError(chk, `exit error: ${String(err)}`); continue; }
      if (!res.ok) {
        const errText = res.stderr.trim();
        recordEngineError(chk, /timed?\s*out/i.test(errText) ? `timeout (${errText})` : `exit error (${errText || 'non-zero exit status'})`);
        continue;
      }
      if (!res.stdout || res.stdout.trim().length === 0) { recordEngineError(chk, 'empty output (stdout was empty)'); continue; }
      samples = parseActivePowerTrace(res.stdout);
      if (samples.length < 10) { recordEngineError(chk, `truncated output (${samples.length} samples < minimum 10)`); continue; }
      if (!infraError) engineUsed = res.version ?? spice.version;
    }

    const analysis = analyzeActivePowerTelemetry(samples, chk);
    metrics[`sim_${chk.id}_voutV`] = analysis.vOutSteadyV;
    metrics[`sim_${chk.id}_rippleMv`] = analysis.vOutRippleMv;
    metrics[`sim_${chk.id}_powerMw`] = analysis.ldoPowerMw;
    metrics[`sim_${chk.id}_tjC`] = analysis.ldoJunctionTempC;
    const parNote = useParasitics
      ? loop.postDiodeResistanceOhm > 0
        ? `, pcbR=${loop.totalLoopResistanceOhm}Ω (pre+ret=${loop.preLoopResistanceOhm}Ω, post=${loop.postDiodeResistanceOhm}Ω), pcbL=${loop.totalLoopInductanceNh}nH`
        : `, pcbR=${loop.totalLoopResistanceOhm}Ω, pcbL=${loop.totalLoopInductanceNh}nH`
      : '';
    const topoNote = loop.topologyNote ? `, topology=${loop.topologyNote}` : '';
    notes.push(`active(${chk.ldoDesignator}): Vout=${analysis.vOutSteadyV}V, ripple=${analysis.vOutRippleMv}mVpp, P=${analysis.ldoPowerMw}mW, Tj=${analysis.ldoJunctionTempC}°C${parNote}${topoNote}`);
    waveforms.push(buildActivePowerWaveformSeries(chk, samples, analysis, capComp?.value || `${capF}F`));

    if (!analysis.passed) {
      findings.push({
        severity: 'error', code: 'SIM_ACTIVE_POWER_VIOLATION', location: chk.ldoDesignator,
        message: `[${chk.id}] ${chk.description}: ${analysis.violations.join('; ')} (engine=${engineUsed}).`,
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

/** Runs real LCSC / JLCPCB catalog truth verification against inline snapshots + cached/live API. */
export async function runLcscTruthCheck(
  netlist: ParsedNetlist, spec: LcscTruthSpec, artDir: string, artifacts: JudgeReport['artifacts'], catalogClient?: LcscCatalogPort,
): Promise<{ result: LcscTruthResult; findings: Finding[]; metrics: Record<string, number | string | boolean | null>; notes: string[] }> {
  const snapshot = spec.catalogSnapshot ?? {};
  const missingCodes = [...netlist.componentsByDesignator.values()]
    .map((c) => normalizeLcscCode(c.supplierPart))
    .filter((code): code is string => code !== null && !(code in snapshot));

  let fetchedParts: Record<string, LcscCatalogPart | null> = {};
  if (missingCodes.length > 0) {
    const client = catalogClient ?? new LcscCatalogClient();
    fetchedParts = (await client.lookupParts(missingCodes)).parts;
  }

  const result = evaluateLcscPartTruth(netlist, fetchedParts, spec);
  artifacts.lcscTruthJsonPath = path.join(artDir, 'lcsc-truth.json');
  await writeFile(artifacts.lcscTruthJsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return { result, findings: result.findings, metrics: result.metrics, notes: [result.summary] };
}

/** Auto-detects an LDO + output capacitor on any audited board and appends a live active power-chain waveform series. */
export async function buildAutoActivePowerWaveform(
  netlist: ParsedNetlist, spice: SpiceEnginePort | null | undefined, pcbGeometry?: ParsedPcbGeometry | null, stackup?: PcbStackupSummary | null,
): Promise<{
  series: WaveformSeries | null; engineUsed: string | null; infraError: boolean; findings: Finding[];
  parasiticInjected: boolean; injectedLoopResistanceOhm: number | null; injectedLoopInductanceNh: number | null;
}> {
  const empty = { series: null, engineUsed: null, infraError: false, findings: [] as Finding[], parasiticInjected: false, injectedLoopResistanceOhm: null, injectedLoopInductanceNh: null };
  const comps = [...netlist.componentsByDesignator.values()];
  const ldo = comps.find((c) => /AMS1117|ME6211|XC6206|LDO|LM1117/i.test(`${c.value} ${c.comment} ${c.description}`));
  if (!ldo) return empty;
  const outCap = comps
    .filter((c) => /^C\d+/i.test(c.designator))
    .map((c) => ({ c, farads: parseEngineeringValue(c.value || c.comment || '') }))
    .filter((x): x is { c: typeof x.c; farads: number } => x.farads !== null && x.farads >= 1e-6)
    .sort((a, b) => b.farads - a.farads)[0];
  if (!outCap) return empty;

  const schottky = comps.find((c) => /^D\d+/i.test(c.designator) && /SS34|SS14|1N5819|Schottky|肖特基/i.test(`${c.value} ${c.comment} ${c.description}`));
  const assertion: ActivePowerAssertion = {
    id: 'auto-active-ldo', description: `Auto Active Power Chain (${ldo.designator} + ${outCap.c.designator})`,
    vinVolts: 5.0, vinRippleVpp: 0.12, schottkyDesignator: schottky?.designator, ldoDesignator: ldo.designator,
    voutTargetVolts: 3.3, dropoutVolts: 1.1, outputCapDesignator: outCap.c.designator,
    loadCurrentMa: 200, loadStepMa: 200, maxRippleMv: 140, maxJunctionTempC: 100,
  };
  const waveforms: WaveformSeries[] = [];
  const res = await runActivePowerSimChecks(netlist, [assertion], spice, waveforms, pcbGeometry, stackup);
  return {
    series: res.infraError ? null : (waveforms[0] ?? null), engineUsed: res.engineUsed, infraError: res.infraError,
    findings: res.findings, parasiticInjected: res.parasiticInjected,
    injectedLoopResistanceOhm: res.injectedLoopResistanceOhm, injectedLoopInductanceNh: res.injectedLoopInductanceNh,
  };
}
