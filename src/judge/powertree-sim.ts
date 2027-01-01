import type { ParsedNetlist } from '../core/netlist-parser.js';
import {
  discoverAnalogRcStages,
  extractPowerTree,
  renderPowerTreeAscii,
  type AnalogRcStage,
  type PowerTreeAnalysis,
} from '../core/power-tree.js';
import type { SpiceEnginePort } from '../core/sim-types.js';
import {
  buildRcSpiceDeck,
  measureAcCutoffHz,
  parseNgspicePrintTable,
  simulateAcBodeFallback,
} from '../core/waveform-sim.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';

export interface AnalogRcSimResult {
  stage: AnalogRcStage;
  calculatedCutoffHz: number;
  simulatedCutoffHz: number;
  engine: 'ngspice' | 'analytical' | 'ngspice-error';
  errorPct: number;
  passed: boolean;
  error?: string;
}

export interface AutoPowerTreeAndAnalogAuditResult {
  powerTree: PowerTreeAnalysis;
  powerTreeAscii: string;
  discoveredStagesCount: number;
  rcStages: AnalogRcStage[];
  rcSimulations: AnalogRcSimResult[];
  engine: 'ngspice' | 'analytical' | 'ngspice-error';
  ngspiceVersion: string;
  passed: boolean;
  warnings: string[];
}

export interface AutoPowerTreeAuditOptions {
  ambientTempC?: number;
  assumedLoadMa?: number;
  maxRcStages?: number;
  maxCutoffErrorPct?: number;
  spiceDriver?: SpiceEnginePort;
}

const MAX_AUTO_RC_STAGES = 6;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

let cachedDriverPromise: Promise<SpiceEnginePort> | null = null;
async function getDefaultSpiceDriver(): Promise<SpiceEnginePort> {
  cachedDriverPromise ??= detectNgspice().then((d) => new NgspiceCliDriver(d));
  return cachedDriverPromise;
}

function buildHighPassAcDeck(title: string, rOhm: number, cF: number, acStartHz: number, acStopHz: number): string {
  return [
    `* ${title}`,
    'Vsrc in 0 DC 0 AC 1',
    `C_DUT in out ${cF}`,
    `R_DUT out 0 ${rOhm}`,
    `.ac dec 20 ${acStartHz.toExponential(3)} ${acStopHz.toExponential(3)}`,
    '.control',
    'set width=256',
    'set nopage',
    'run',
    'setplot ac1',
    'print frequency vm(out) vdb(out)',
    '.endc',
    '.end',
    '',
  ].join('\n');
}

function simulateHighPassFallback(rOhm: number, cF: number, startHz: number, stopHz: number, points = 80) {
  const tau = Math.max(1e-12, rOhm * cF);
  const log0 = Math.log10(startHz);
  const log1 = Math.log10(stopHz);
  const out: Array<{ freqHz: number; vMag: number; vDb: number }> = [];
  for (let i = 0; i <= points; i++) {
    const f = 10 ** (log0 + ((log1 - log0) * i) / points);
    const wTau = 2 * Math.PI * f * tau;
    const mag = wTau / Math.sqrt(1 + wTau * wTau);
    out.push({ freqHz: f, vMag: mag, vDb: 20 * Math.log10(Math.max(mag, 1e-12)) });
  }
  return out;
}

function measureHighPassCutoffHz(samples: Array<{ freqHz: number; vDb: number }>, thresholdDb = -3.0103): number | null {
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!;
    const cur = samples[i]!;
    if (prev.vDb <= thresholdDb && cur.vDb >= thresholdDb && cur.vDb > prev.vDb) {
      const frac = (thresholdDb - prev.vDb) / (cur.vDb - prev.vDb);
      return round3(10 ** (Math.log10(prev.freqHz) + frac * (Math.log10(cur.freqHz) - Math.log10(prev.freqHz))));
    }
  }
  return null;
}

async function simulateRcStage(stage: AnalogRcStage, spice: SpiceEnginePort, maxErrorPct: number): Promise<AnalogRcSimResult> {
  const fc = stage.calculatedCutoffHz;
  const acStartHz = Math.max(1e-3, fc / 100);
  const acStopHz = Math.min(1e9, fc * 100);
  const measure = stage.kind === 'low_pass' ? measureAcCutoffHz : measureHighPassCutoffHz;

  if (spice.available) {
    const deck =
      stage.kind === 'low_pass'
        ? buildRcSpiceDeck({
            title: `Auto RC LPF ${stage.resistorDesignator}/${stage.capacitorDesignator}`,
            resistanceOhm: stage.resistanceOhm,
            capacitanceF: stage.capacitanceF,
            runAc: true,
            acStartHz,
            acStopHz,
          })
        : buildHighPassAcDeck(
            `Auto RC HPF ${stage.capacitorDesignator}/${stage.resistorDesignator}`,
            stage.resistanceOhm,
            stage.capacitanceF,
            acStartHz,
            acStopHz,
          );
    const run = await spice.runDeck(deck);
    if (!run.ok) {
      return {
        stage,
        calculatedCutoffHz: fc,
        simulatedCutoffHz: 0,
        engine: 'ngspice-error',
        errorPct: 100,
        passed: false,
        error: run.stderr.trim() || 'NGspice execution failed',
      };
    }
    const ac = parseNgspicePrintTable(run.stdout).ac;
    const measured = ac.length >= 6 ? measure(ac) : null;
    if (measured === null || !Number.isFinite(measured) || measured <= 0) {
      return {
        stage,
        calculatedCutoffHz: fc,
        simulatedCutoffHz: 0,
        engine: 'ngspice-error',
        errorPct: 100,
        passed: false,
        error: run.stderr.trim() || `NGspice returned unreadable AC sweep (${ac.length} points)`,
      };
    }
    const errorPct = fc > 0 ? round3((Math.abs(measured - fc) / fc) * 100) : 0;
    return {
      stage,
      calculatedCutoffHz: fc,
      simulatedCutoffHz: measured,
      engine: 'ngspice',
      errorPct,
      passed: errorPct <= maxErrorPct,
    };
  }

  const fallback =
    stage.kind === 'low_pass'
      ? simulateAcBodeFallback(stage.resistanceOhm, stage.capacitanceF, acStartHz, acStopHz, 80)
      : simulateHighPassFallback(stage.resistanceOhm, stage.capacitanceF, acStartHz, acStopHz, 80);
  const simulatedCutoffHz = measure(fallback) ?? fc;
  const errorPct = fc > 0 ? round3((Math.abs(simulatedCutoffHz - fc) / fc) * 100) : 0;
  return {
    stage,
    calculatedCutoffHz: fc,
    simulatedCutoffHz,
    engine: 'analytical',
    errorPct,
    passed: Number.isFinite(simulatedCutoffHz) && simulatedCutoffHz > 0 && errorPct <= maxErrorPct,
  };
}

/**
 * Runs pure power-tree extraction + automatic passive analog RC stage discovery,
 * then verifies up to 6 discovered RC stages via live NGspice AC Bode sweep
 * (transparently falling back to analytical sweep when `ngspice` is unavailable).
 */
export async function runAutoPowerTreeAndAnalogAudit(
  netlist: ParsedNetlist,
  opts: AutoPowerTreeAuditOptions = {},
): Promise<AutoPowerTreeAndAnalogAuditResult> {
  const powerTree = extractPowerTree(netlist, { ambientTempC: opts.ambientTempC, assumedLoadMa: opts.assumedLoadMa });
  const powerTreeAscii = renderPowerTreeAscii(powerTree);
  const allStages = discoverAnalogRcStages(netlist);
  const cap = Math.max(0, Math.min(opts.maxRcStages ?? MAX_AUTO_RC_STAGES, MAX_AUTO_RC_STAGES));
  const selectedStages = allStages.slice(0, cap);
  const maxErr = opts.maxCutoffErrorPct ?? 5;
  const spice = opts.spiceDriver ?? (await getDefaultSpiceDriver());

  const rcSimulations: AnalogRcSimResult[] = [];
  for (const stage of selectedStages) rcSimulations.push(await simulateRcStage(stage, spice, maxErr));

  const warnings = [...powerTree.warnings];
  for (const sim of rcSimulations) {
    if (sim.engine === 'ngspice-error') {
      warnings.push(
        `RC ${sim.stage.kind} (${sim.stage.resistorDesignator}/${sim.stage.capacitorDesignator}) NGspice failed: ${sim.error ?? 'execution error'}`,
      );
    } else if (!sim.passed) {
      warnings.push(
        `RC ${sim.stage.kind} (${sim.stage.resistorDesignator}/${sim.stage.capacitorDesignator}) cutoff mismatch: sim=${sim.simulatedCutoffHz}Hz vs calc=${sim.calculatedCutoffHz}Hz (${sim.errorPct}%)`,
      );
    }
  }

  const engine: AutoPowerTreeAndAnalogAuditResult['engine'] = rcSimulations.some((r) => r.engine === 'ngspice-error')
    ? 'ngspice-error'
    : rcSimulations.some((r) => r.engine === 'ngspice')
      ? 'ngspice'
      : 'analytical';

  return {
    powerTree,
    powerTreeAscii,
    discoveredStagesCount: allStages.length,
    rcStages: selectedStages,
    rcSimulations,
    engine,
    ngspiceVersion: spice.available ? spice.version : 'unavailable',
    passed: warnings.length === 0 && rcSimulations.every((r) => r.passed),
    warnings,
  };
}
