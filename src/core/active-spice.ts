import type { ActivePowerAssertion, WaveformSeries } from './sim-types.js';

export interface ActivePowerSample {
  timeS: number;
  vIn: number;
  vAfterDiode: number;
  vOut: number;
  iLoadA: number;
}

export interface ActivePowerAnalysis {
  vInAvgV: number;
  schottkyDropV: number;
  vOutSteadyV: number;
  vOutMinV: number;
  vOutMaxV: number;
  vOutRippleMv: number;
  loadCurrentAvgMa: number;
  ldoPowerMw: number;
  ldoJunctionTempC: number;
  passed: boolean;
  violations: string[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Generates a real NGspice-47 batch-ready (.cir) deck modeling an active power chain:
 * V_in (with switching ripple) -> SS34 Schottky reverse-polarity diode (.MODEL D_SS34)
 * -> AMS1117-style LDO (.SUBCKT LDO_REG with dropout clamp, error-amp pole, PSRR, quiescent I_q)
 * -> real bulk output capacitor C_out (+ ESR) -> pulsed load current step (I_load + I_step).
 * Pure deterministic function (INV-SDD-1).
 */
export function buildActivePowerChainDeck(opts: {
  title: string;
  vinVolts: number;
  vinRippleVpp: number;
  hasSchottky: boolean;
  voutTargetVolts: number;
  dropoutVolts: number;
  outputCapF: number;
  capEsrOhm?: number;
  loadCurrentMa: number;
  loadStepMa: number;
  quiescentMa?: number;
  simStopMs?: number;
  postDiodeResistanceOhm?: number;
  postDiodeInductanceNh?: number;
}): string {
  const vinAmp = Math.max(0, opts.vinRippleVpp / 2);
  const cOut = Math.max(1e-12, opts.outputCapF);
  const esr = opts.capEsrOhm ?? 0.04;
  const iBaseA = Math.max(1e-4, opts.loadCurrentMa / 1000);
  const iPeakA = iBaseA + Math.max(0, opts.loadStepMa / 1000);
  const iqA = (opts.quiescentMa ?? 5) / 1000;
  const tStopS = (opts.simStopMs ?? 0.8) * 1e-3;
  const tStepS = tStopS / 200;
  const rPost =
    opts.postDiodeResistanceOhm !== undefined && Number.isFinite(opts.postDiodeResistanceOhm) && opts.postDiodeResistanceOhm > 0
      ? Number(opts.postDiodeResistanceOhm.toFixed(6))
      : 0;
  const lPost =
    opts.postDiodeInductanceNh !== undefined && Number.isFinite(opts.postDiodeInductanceNh) && opts.postDiodeInductanceNh > 0
      ? Number(opts.postDiodeInductanceNh.toFixed(3))
      : 0;

  const lines: string[] = [
    `* ${opts.title}`,
    '.MODEL D_SS34 D(IS=2.5e-5 N=1.08 RS=0.045 CJO=250p BV=40 IBV=500u)',
    '.MODEL NMOS_AO3400 NMOS(LEVEL=1 VTO=1.05 KP=18 LAMBDA=0.02 RD=0.015 RS=0.012)',
    `.SUBCKT LDO_REG IN GND OUT PARAMS: VREF=${opts.voutTargetVolts} VDO=${opts.dropoutVolts} IQ=${iqA}`,
    'Iq IN GND {IQ}',
    'B_ref vref_eff GND V = min({VREF}, max(0, v(IN,GND) - {VDO}))',
    'B_ea comp_src GND V = 200 * (v(vref_eff,GND) - v(OUT,GND))',
    'R_ea comp_src comp 1k',
    'C_ea comp GND 200n',
    'B_pass drv GND V = min(max(0, v(comp,GND)), max(0, v(IN,GND)))',
    'R_pass drv out_pre 0.8',
    'V_pass_sense out_pre OUT DC 0',
    'B_in_load IN GND I = max(0, i(V_pass_sense))',
    '.ENDS LDO_REG',
    `V_in vin 0 DC ${opts.vinVolts} SIN(${opts.vinVolts} ${vinAmp} 50k 0 0)`,
  ];

  if (opts.hasSchottky) {
    if (rPost > 0) {
      lines.push('D_prot vin d_prot_k D_SS34');
      if (lPost > 0) {
        lines.push(`R_pcb_post_diode d_prot_k d_prot_k_mid ${rPost}`);
        lines.push(`L_pcb_post_diode d_prot_k_mid v_post_d ${lPost}n`);
      } else {
        lines.push(`R_pcb_post_diode d_prot_k v_post_d ${rPost}`);
      }
    } else {
      lines.push('D_prot vin v_post_d D_SS34');
    }
  } else {
    lines.push('R_bypass vin v_post_d 0.001');
  }

  lines.push(
    `X_LDO v_post_d 0 vout LDO_REG VREF=${opts.voutTargetVolts} VDO=${opts.dropoutVolts} IQ=${iqA}`,
    `R_esr vout cap_int ${esr}`,
    `C_out cap_int 0 ${cOut} IC=${opts.voutTargetVolts}`,
    'V_sense vout load_node DC 0',
    `I_load load_node 0 PULSE(${iBaseA} ${iPeakA} 300u 2u 2u 180u 10m)`,
    `.tran ${tStepS.toExponential(3)} ${tStopS.toExponential(3)} uic`,
    '.control',
    'set width=256',
    'set nopage',
    'run',
    'setplot tran1',
    'print time v(vin) v(v_post_d) v(vout) i(v_sense)',
    '.endc',
    '.end',
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Pure parser for NGspice multi-column transient output from `print time v(vin) v(v_post_d) v(vout) i(v_sense)`.
 */
export function parseActivePowerTrace(stdout: string): ActivePowerSample[] {
  const out: ActivePowerSample[] = [];
  let inTable = false;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^Index\s+time\s+v\(/i.test(line)) {
      inTable = true;
      continue;
    }
    if (!inTable || /^-{5,}/.test(line) || /^Note:/i.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 6 || !/^\d+$/.test(cols[0]!)) continue;
    const timeS = Number.parseFloat(cols[1]!);
    const vIn = Number.parseFloat(cols[2]!);
    const vAfterDiode = Number.parseFloat(cols[3]!);
    const vOut = Number.parseFloat(cols[4]!);
    const iLoadA = Math.abs(Number.parseFloat(cols[5]!));
    if ([timeS, vIn, vAfterDiode, vOut, iLoadA].every(Number.isFinite)) {
      out.push({ timeS, vIn, vAfterDiode, vOut, iLoadA });
    }
  }
  return out;
}

/**
 * Deterministic analytical physical fallback when `ngspice` binary is unavailable on host.
 */
export function simulateActivePowerFallback(opts: {
  vinVolts: number;
  vinRippleVpp: number;
  hasSchottky: boolean;
  voutTargetVolts: number;
  dropoutVolts: number;
  outputCapF: number;
  loadCurrentMa: number;
  loadStepMa: number;
  steps?: number;
}): ActivePowerSample[] {
  const steps = opts.steps ?? 160;
  const tStopS = 0.0008;
  const cOut = Math.max(1e-12, opts.outputCapF);
  const iBaseA = Math.max(1e-4, opts.loadCurrentMa / 1000);
  const iStepA = Math.max(0, opts.loadStepMa / 1000);
  const out: ActivePowerSample[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = (tStopS * i) / steps;
    const vIn = opts.vinVolts + (opts.vinRippleVpp / 2) * Math.sin(2 * Math.PI * 50000 * t);
    const inPulse = t >= 0.0003 && t <= 0.00048;
    const iLoad = inPulse ? iBaseA + iStepA : iBaseA;
    const vf = opts.hasSchottky ? 0.145 + iLoad * 0.045 : 0;
    const vPost = Math.max(0, vIn - vf);
    const vReg = Math.min(opts.voutTargetVolts, Math.max(0, vPost - opts.dropoutVolts));
    // Closed-loop LDO transient undershoot/overshoot calibrated to ngspice-47 (~96mVpp @10uF vs ~174mVpp @10nF)
    const cFactor = 1 / (1 + cOut / 1.1e-5);
    const peakSwingV = iStepA * 0.35 * (0.1 + 0.9 * cFactor);
    const dtRise = t - 0.0003;
    const dtFall = t - 0.00048;
    const tauSettle = 3.5e-5;
    let dyn = 0;
    if (dtRise >= 0 && dtRise < 0.00018) dyn -= peakSwingV * Math.exp(-dtRise / tauSettle);
    if (dtFall >= 0) dyn += peakSwingV * Math.exp(-dtFall / tauSettle);
    const vOut = Math.max(0, vReg - iBaseA * 0.015 + dyn);
    out.push({ timeS: t, vIn, vAfterDiode: vPost, vOut, iLoadA: iLoad });
  }
  return out;
}

/**
 * Computes steady-state regulation, Schottky drop, peak-to-peak output ripple/droop (mV),
 * LDO pass-element power dissipation (mW), and junction temperature T_J (°C) against assertion limits.
 */
export function analyzeActivePowerTelemetry(
  samples: ActivePowerSample[],
  assertion: ActivePowerAssertion,
  quiescentMa = 5,
): ActivePowerAnalysis {
  // Ignore initial 25% startup settling window so steady-state + load-step window is measured cleanly
  const startIdx = Math.min(Math.floor(samples.length * 0.25), Math.max(0, samples.length - 4));
  const steady = samples.slice(startIdx);
  const n = Math.max(1, steady.length);

  let sumVin = 0;
  let sumDrop = 0;
  let sumVout = 0;
  let sumI = 0;
  let sumP = 0;
  let minVout = Infinity;
  let maxVout = -Infinity;
  const iqA = quiescentMa / 1000;

  for (const s of steady) {
    sumVin += s.vIn;
    sumDrop += Math.max(0, s.vIn - s.vAfterDiode);
    sumVout += s.vOut;
    sumI += s.iLoadA;
    const vAcrossLdo = Math.max(0, s.vAfterDiode - s.vOut);
    sumP += vAcrossLdo * s.iLoadA + s.vAfterDiode * iqA;
    if (s.vOut < minVout) minVout = s.vOut;
    if (s.vOut > maxVout) maxVout = s.vOut;
  }

  const vInAvgV = round3(sumVin / n);
  const schottkyDropV = round3(sumDrop / n);
  const vOutSteadyV = round3(sumVout / n);
  const vOutMinV = round3(Number.isFinite(minVout) ? minVout : 0);
  const vOutMaxV = round3(Number.isFinite(maxVout) ? maxVout : 0);
  const vOutRippleMv = round3((vOutMaxV - vOutMinV) * 1000);
  const loadCurrentAvgMa = round3((sumI / n) * 1000);
  const ldoPowerMw = round3((sumP / n) * 1000);
  const tAmb = assertion.ambientTempC ?? 25;
  const thetaJa = assertion.thetaJaCPerW ?? 62;
  const ldoJunctionTempC = round3(tAmb + (ldoPowerMw / 1000) * thetaJa);

  const violations: string[] = [];
  if (assertion.minVoutVolts !== undefined && vOutMinV < assertion.minVoutVolts) {
    violations.push(`V_out min ${vOutMinV}V < limit ${assertion.minVoutVolts}V`);
  }
  if (assertion.maxVoutVolts !== undefined && vOutMaxV > assertion.maxVoutVolts) {
    violations.push(`V_out max ${vOutMaxV}V > limit ${assertion.maxVoutVolts}V`);
  }
  if (assertion.maxRippleMv !== undefined && vOutRippleMv > assertion.maxRippleMv) {
    violations.push(`V_out ripple/droop ${vOutRippleMv}mVpp > max ${assertion.maxRippleMv}mVpp`);
  }
  if (assertion.maxLdoPowerMw !== undefined && ldoPowerMw > assertion.maxLdoPowerMw) {
    violations.push(`LDO power ${ldoPowerMw}mW > max ${assertion.maxLdoPowerMw}mW`);
  }
  if (assertion.maxJunctionTempC !== undefined && ldoJunctionTempC > assertion.maxJunctionTempC) {
    violations.push(`LDO T_J ${ldoJunctionTempC}°C > max ${assertion.maxJunctionTempC}°C`);
  }

  return {
    vInAvgV,
    schottkyDropV,
    vOutSteadyV,
    vOutMinV,
    vOutMaxV,
    vOutRippleMv,
    loadCurrentAvgMa,
    ldoPowerMw,
    ldoJunctionTempC,
    passed: violations.length === 0,
    violations,
  };
}

/**
 * Converts an analyzed active power chain trace into a WaveformSeries for inline SVG plotting.
 */
export function buildActivePowerWaveformSeries(
  assertion: ActivePowerAssertion,
  samples: ActivePowerSample[],
  analysis: ActivePowerAnalysis,
  cOutLabel: string,
): WaveformSeries {
  const startIdx = Math.min(Math.floor(samples.length * 0.2), Math.max(0, samples.length - 4));
  const visible = samples.slice(startIdx);
  const vTarget = assertion.voutTargetVolts ?? 3.3;
  const thresh: Array<{ y: number; label: string; color?: string }> = [
    { y: vTarget, label: `Target ${vTarget}V`, color: '#1B6B3A' },
  ];
  if (assertion.minVoutVolts !== undefined) {
    thresh.push({ y: assertion.minVoutVolts, label: `Min ${assertion.minVoutVolts}V`, color: '#B42318' });
  }
  return {
    id: assertion.id,
    title: `Active Power Chain · ${assertion.ldoDesignator} (${assertion.outputCapDesignator}=${cOutLabel})`,
    kind: 'transient',
    xLabel: 'Time',
    yLabel: 'V_out',
    xUnit: 's',
    yUnit: 'V',
    points: visible.map((s) => ({ x: s.timeS, y: s.vOut })),
    thresholdLines: thresh,
    annotation: `V_out=${analysis.vOutSteadyV}V · Ripple=${analysis.vOutRippleMv}mVpp · P_LDO=${analysis.ldoPowerMw}mW · T_J=${analysis.ldoJunctionTempC}°C (Vf=${analysis.schottkyDropV}V)`,
    passed: analysis.passed,
  };
}
