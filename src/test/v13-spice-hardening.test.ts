import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyzeActivePowerTelemetry,
  buildActivePowerChainDeck,
  parseActivePowerTrace,
} from '../core/active-spice.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { CopperSegmentMm } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry, type PcbNetRoutingStats } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary } from '../core/pcb-stackup.js';
import { injectParasiticsIntoActivePowerDeck } from '../core/post-layout-parasitics.js';
import type { ActivePowerAssertion, SpiceEnginePort } from '../core/sim-types.js';
import type { JudgeReport, LayerResult, TaskAssertions } from '../core/types.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { buildAutoActivePowerWaveform, runActivePowerSimChecks } from '../judge/active-lcsc-runner.js';
import { buildAutoAuditEnhancements, runL4SimAndDerating } from '../judge/sim-runner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const LDO_NETLIST_JSON = JSON.stringify({
  version: '2.0.0',
  projectId: 'v13-spice-hardening',
  components: {
    r1: {
      props: { Designator: 'R1', Value: '1kΩ', FootprintName: 'R0603' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
    d1: {
      props: { Designator: 'D1', Value: 'SS34', FootprintName: 'SMA' },
      pinInfoMap: {
        '1': { number: '1', name: 'A', net: 'VBUS_RAW' },
        '2': { number: '2', name: 'K', net: 'VIN_5V' },
      },
    },
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223' },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
        '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
      },
    },
    c2: {
      props: { Designator: 'C2', Value: '10uF', FootprintName: 'C0805', Description: '额定电压:25V;X5R;' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
  },
});

const ACTIVE_ASSERTION: ActivePowerAssertion = {
  id: 'ldo-main',
  description: 'SS34 + AMS1117-3.3 regulation and ripple check',
  vinVolts: 5.0,
  vinRippleVpp: 0.12,
  schottkyDesignator: 'D1',
  ldoDesignator: 'U1',
  voutTargetVolts: 3.3,
  dropoutVolts: 1.1,
  outputCapDesignator: 'C2',
  loadCurrentMa: 200,
  loadStepMa: 200,
  minVoutVolts: 3.15,
  maxRippleMv: 140,
  maxJunctionTempC: 100,
};

function makeBaseL4(): LayerResult {
  return {
    layer: 'L4_TOPOLOGY_BOM',
    verdict: 'PASS',
    summary: 'Topology OK',
    durationMs: 1,
    metrics: {},
    findings: [],
  };
}

function makeTaskAssertions(check: ActivePowerAssertion = ACTIVE_ASSERTION): TaskAssertions {
  return {
    requiredDesignators: [],
    connections: [],
    noShorts: [],
    bomConstraints: [],
    physicsSim: {
      groundNet: 'GND',
      activePowerChecks: [check],
    },
  };
}

function makeValidActiveNgspiceStdout(rows = 24): string {
  const lines = [
    'Transient Analysis',
    '----------------------------------------------------------------',
    'Index   time            v(vin)          v(v_post_d)     v(vout)         i(v_sense)',
    '----------------------------------------------------------------',
  ];
  for (let i = 0; i < rows; i++) {
    const t = (i / Math.max(1, rows - 1)) * 8e-4;
    const vout = 3.285 + (i % 2 === 0 ? -0.015 : 0.015);
    lines.push(`${i}\t${t.toExponential(6)}\t5.000000e+00\t4.740000e+00\t${vout.toExponential(6)}\t2.000000e-01`);
  }
  return `${lines.join('\n')}\n`;
}

function makeValidRcNgspiceStdout(): string {
  return [
    'Transient Analysis',
    '---------------------------------',
    'Index   time            v(out)',
    '---------------------------------',
    '0\t0.000000e+00\t0.000000e+00',
    '1\t2.000000e-08\t9.900000e-01',
    '2\t6.000000e-08\t2.310000e+00',
    '3\t2.000000e-07\t3.250000e+00',
    '4\t5.000000e-07\t3.299000e+00',
    'AC Analysis',
    '---------------------------------',
    'Index   frequency       vm(out)         vdb(out)',
    '---------------------------------',
    '0\t1.000000e+04\t9.990000e-01\t-1.00000e-02',
    '1\t1.000000e+06\t9.500000e-01\t-4.50000e-01',
    '2\t3.180000e+06\t7.071000e-01\t-3.01000e+00',
    '3\t1.000000e+07\t3.000000e-01\t-1.04500e+01',
    '4\t5.000000e+07\t6.000000e-02\t-2.44000e+01',
    '',
  ].join('\n');
}

function makeSyntheticPcb(segments: CopperSegmentMm[]): ParsedPcbGeometry {
  const tracksByNet: Record<string, PcbNetRoutingStats> = {};
  for (const s of segments) {
    const len = Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm);
    const cur = tracksByNet[s.netName] ?? {
      netName: s.netName,
      segmentCount: 0,
      minWidthMm: Infinity,
      maxWidthMm: 0,
      totalLengthMm: 0,
      layersUsed: [],
      viaCount: 0,
      minViaHoleMm: null,
    };
    cur.segmentCount += 1;
    cur.minWidthMm = Math.min(cur.minWidthMm, s.widthMm);
    cur.maxWidthMm = Math.max(cur.maxWidthMm, s.widthMm);
    cur.totalLengthMm = Number((cur.totalLengthMm + len).toFixed(3));
    if (!cur.layersUsed.includes(s.layerId)) cur.layersUsed.push(s.layerId);
    tracksByNet[s.netName] = cur;
  }
  return {
    components: [],
    componentsByDesignator: {},
    tracksByNet,
    totalTrackSegments: segments.length,
    totalVias: 0,
    globalMinTrackWidthMm: segments.length > 0 ? Math.min(...segments.map((s) => s.widthMm)) : null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 50, heightMm: 40 },
    deep: { segments, arcs: [], pours: [], worldPads: [], componentBodies: [], silkLabels: [] },
  };
}

function parseRowsWithVinCurrent(stdout: string): Array<{
  timeS: number;
  vIn: number;
  vPostD: number;
  vOut: number;
  iLoadA: number;
  absIinA: number;
}> {
  const rows: Array<{
    timeS: number;
    vIn: number;
    vPostD: number;
    vOut: number;
    iLoadA: number;
    absIinA: number;
  }> = [];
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
    if (cols.length < 7 || !/^\d+$/.test(cols[0]!)) continue;
    const vals = cols.slice(1, 7).map((c) => Number.parseFloat(c));
    if (vals.every(Number.isFinite)) {
      rows.push({
        timeS: vals[0]!,
        vIn: vals[1]!,
        vPostD: vals[2]!,
        vOut: vals[3]!,
        iLoadA: Math.abs(vals[4]!),
        absIinA: Math.abs(vals[5]!),
      });
    }
  }
  return rows;
}

test('BUG-R2-02: active SPICE never falls back silently when NGspice is available; only absent permits analytical fallback', async () => {
  const netlist = parseJlcNetlist(LDO_NETLIST_JSON);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-02-'));
  try {
    // 1. Absent (available: false) -> analytical fallback PASS with 0 calls to runDeck
    let absentCalls = 0;
    const absentDriver: SpiceEnginePort = {
      available: false,
      version: 'unavailable',
      async runDeck() {
        absentCalls += 1;
        return { ok: false, engine: 'unavailable', stdout: '', stderr: 'not installed', durationMs: 0 };
      },
    };
    const absentArtifacts: JudgeReport['artifacts'] = {};
    const absentL4 = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'absent'),
      absentArtifacts,
      absentDriver,
    );
    assert.equal(absentCalls, 0);
    assert.equal(absentL4.verdict, 'PASS');
    assert.equal(absentL4.metrics.simPassed, true);
    assert.equal(absentL4.metrics.simEngine, 'pure-ts-fallback');
    assert.ok(absentArtifacts.waveformSvgPath);

    const autoAbsent = await buildAutoActivePowerWaveform(netlist, absentDriver);
    assert.equal(absentCalls, 0);
    assert.equal(autoAbsent.infraError, false);
    assert.equal(autoAbsent.engineUsed, 'pure-ts-fallback');
    assert.ok(autoAbsent.series);

    // 2. Timeout (available: true, ok: false) -> verdict='ERROR', simPassed=false, SIM_ENGINE_EXECUTION_ERROR
    const timeoutDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-mock',
      async runDeck() {
        return {
          ok: false,
          engine: 'ngspice',
          version: 'ngspice-47-mock',
          stdout: '',
          stderr: 'ngspice timed out after 10000ms',
          durationMs: 10000,
        };
      },
    };
    const timeoutArtifacts: JudgeReport['artifacts'] = {};
    const timeoutL4 = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'timeout'),
      timeoutArtifacts,
      timeoutDriver,
    );
    assert.equal(timeoutL4.verdict, 'ERROR');
    assert.equal(timeoutL4.metrics.simPassed, false);
    assert.equal(timeoutL4.metrics.simEngine, 'ngspice-error');
    assert.equal(timeoutArtifacts.waveformSvgPath, undefined);
    assert.ok(
      timeoutL4.findings.some(
        (f) => f.severity === 'error' && f.code === 'SIM_ENGINE_EXECUTION_ERROR' && /timeout/i.test(f.message),
      ),
    );

    const autoTimeout = await buildAutoActivePowerWaveform(netlist, timeoutDriver);
    assert.equal(autoTimeout.series, null);
    assert.equal(autoTimeout.infraError, true);
    assert.equal(autoTimeout.engineUsed, 'ngspice-error');
    assert.ok(autoTimeout.findings.some((f) => f.code === 'SIM_ENGINE_EXECUTION_ERROR'));

    // Also verify buildAutoAuditEnhancements surfaces ngspice-error if RC passes but active LDO times out
    let deckCount = 0;
    const rcOkLdoFailDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-mock',
      async runDeck(cir) {
        deckCount += 1;
        if (cir.includes('.SUBCKT LDO_REG')) {
          return { ok: false, engine: 'ngspice', version: 'ngspice-47-mock', stdout: '', stderr: 'timed out', durationMs: 50 };
        }
        return { ok: true, engine: 'ngspice', version: 'ngspice-47-mock', stdout: makeValidRcNgspiceStdout(), stderr: '', durationMs: 5 };
      },
    };
    const autoEnhErr = await buildAutoAuditEnhancements(netlist, rcOkLdoFailDriver);
    assert.equal(deckCount, 2);
    assert.equal(autoEnhErr.simEngine, 'ngspice-error');
    assert.equal(autoEnhErr.infraError, true);
    assert.equal(autoEnhErr.waveformSvg, '');

    // 3. Empty stdout (available: true, ok: true, stdout: '') -> verdict='ERROR', simPassed=false
    const emptyDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-mock',
      async runDeck() {
        return { ok: true, engine: 'ngspice', version: 'ngspice-47-mock', stdout: '   \n', stderr: '', durationMs: 3 };
      },
    };
    const emptyL4 = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'empty'),
      {},
      emptyDriver,
    );
    assert.equal(emptyL4.verdict, 'ERROR');
    assert.equal(emptyL4.metrics.simPassed, false);
    assert.equal(emptyL4.metrics.simEngine, 'ngspice-error');
    assert.ok(
      emptyL4.findings.some(
        (f) => f.severity === 'error' && f.code === 'SIM_ENGINE_EXECUTION_ERROR' && /empty/i.test(f.message),
      ),
    );

    const autoEmpty = await buildAutoActivePowerWaveform(netlist, emptyDriver);
    assert.equal(autoEmpty.series, null);
    assert.equal(autoEmpty.infraError, true);
    assert.equal(autoEmpty.engineUsed, 'ngspice-error');

    // 4. Truncated output (<10 samples) -> verdict='ERROR', simPassed=false
    const truncatedDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-mock',
      async runDeck() {
        return {
          ok: true,
          engine: 'ngspice',
          version: 'ngspice-47-mock',
          stdout: makeValidActiveNgspiceStdout(6),
          stderr: '',
          durationMs: 4,
        };
      },
    };
    const truncL4 = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'truncated'),
      {},
      truncatedDriver,
    );
    assert.equal(truncL4.verdict, 'ERROR');
    assert.equal(truncL4.metrics.simPassed, false);
    assert.equal(truncL4.metrics.simEngine, 'ngspice-error');
    assert.ok(
      truncL4.findings.some(
        (f) => f.severity === 'error' && f.code === 'SIM_ENGINE_EXECUTION_ERROR' && /truncated|6 samples/i.test(f.message),
      ),
    );

    // Direct runActivePowerSimChecks check on truncated output
    const directTrunc = await runActivePowerSimChecks(netlist, [ACTIVE_ASSERTION], truncatedDriver, []);
    assert.equal(directTrunc.infraError, true);
    assert.equal(directTrunc.engineUsed, 'ngspice-error');
    assert.equal(directTrunc.metrics.simPassed, false);

    // 5. Valid NGspice waveform (>= 10 samples) -> PASS
    const validDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-mock',
      async runDeck() {
        return {
          ok: true,
          engine: 'ngspice',
          version: 'ngspice-47-mock',
          stdout: makeValidActiveNgspiceStdout(30),
          stderr: '',
          durationMs: 6,
        };
      },
    };
    const validArtifacts: JudgeReport['artifacts'] = {};
    const validL4 = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'valid'),
      validArtifacts,
      validDriver,
    );
    assert.equal(validL4.verdict, 'PASS');
    assert.equal(validL4.metrics.simPassed, true);
    assert.equal(validL4.metrics.simEngine, 'ngspice-47-mock');
    assert.ok(validArtifacts.waveformSvgPath);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('BUG-R2-03: live NGspice LDO_REG draws full I_load + I_q from IN, showing exact 0.18 Ohm drop & SS34 load sensitivity', async (t) => {
  const det = await detectNgspice();
  if (!det.available) {
    t.skip('ngspice binary not installed on host');
    return;
  }
  const drv = new NgspiceCliDriver(det);

  const runLiveWithIin = async (deck: string) => {
    const probed = deck.replace(
      /^print time v\(vin\) v\(v_post_d\) v\(vout\) i\(v_sense\)$/m,
      'print time v(vin) v(v_post_d) v(vout) i(v_sense) i(v_in)',
    );
    assert.notEqual(probed, deck, 'Expected print statement in active power deck');
    const res = await drv.runDeck(probed);
    assert.equal(res.ok, true, `NGspice failed: ${res.stderr}`);
    const rows = parseRowsWithVinCurrent(res.stdout);
    assert.ok(rows.length >= 40, `Expected >= 40 transient rows, got ${rows.length}`);
    const steady = rows.slice(Math.floor(rows.length * 0.5));
    const avg = (fn: (r: (typeof steady)[number]) => number) =>
      steady.reduce((acc, r) => acc + fn(r), 0) / steady.length;
    return {
      vIn: avg((r) => r.vIn),
      vPostD: avg((r) => r.vPostD),
      vOut: avg((r) => r.vOut),
      iLoadA: avg((r) => r.iLoadA),
      absIinA: avg((r) => r.absIinA),
    };
  };

  // 1. Codex exact P2 repro: 5V, 0.18 Ohm series trace, hasSchottky: false, Iq = 5mA, 100mA vs 1000mA
  const base100 = buildActivePowerChainDeck({
    title: 'BUG-R2-03 Repro 100mA',
    vinVolts: 5.0,
    vinRippleVpp: 0,
    hasSchottky: false,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapF: 10e-6,
    loadCurrentMa: 100,
    loadStepMa: 0,
    quiescentMa: 5,
  });
  const base1000 = buildActivePowerChainDeck({
    title: 'BUG-R2-03 Repro 1000mA',
    vinVolts: 5.0,
    vinRippleVpp: 0,
    hasSchottky: false,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapF: 10e-6,
    loadCurrentMa: 1000,
    loadStepMa: 0,
    quiescentMa: 5,
  });
  const deck100 = injectParasiticsIntoActivePowerDeck(base100, 0.18);
  const deck1000 = injectParasiticsIntoActivePowerDeck(base1000, 0.18);

  const m100 = await runLiveWithIin(deck100);
  const m1000 = await runLiveWithIin(deck1000);

  assert.ok(Math.abs(m100.absIinA - 0.105) < 0.002, `100mA |I_in| expected ~0.105A, got ${m100.absIinA}`);
  assert.ok(Math.abs(m1000.absIinA - 1.005) < 0.002, `1000mA |I_in| expected ~1.005A, got ${m1000.absIinA}`);
  assert.ok(Math.abs(m100.vPostD - 4.981) < 0.003, `100mA v_post_d expected ~4.981V, got ${m100.vPostD}`);
  assert.ok(Math.abs(m1000.vPostD - 4.8185) < 0.003, `1000mA v_post_d expected ~4.818-4.819V, got ${m1000.vPostD}`);

  const seriesDropIncreaseMv = (m100.vPostD - m1000.vPostD) * 1000;
  assert.ok(
    seriesDropIncreaseMv >= 158 && seriesDropIncreaseMv <= 168,
    `Expected ~162mV series IR drop increase from 100mA->1000mA across 0.18 Ohm, got ${seriesDropIncreaseMv.toFixed(2)}mV`,
  );
  // Output stays regulated at ~3.28V at both loads (4.818V - 1.1V = 3.718V > 3.3V)
  assert.ok(m100.vOut > 3.25 && m100.vOut < 3.32, `Expected regulated 100mA Vout, got ${m100.vOut}`);
  assert.ok(m1000.vOut > 3.25 && m1000.vOut < 3.32, `Expected regulated 1000mA Vout, got ${m1000.vOut}`);

  // 2. Schottky D_SS34 carries full load current -> forward drop rises significantly from 100mA to 1000mA
  const sch100 = await runLiveWithIin(
    buildActivePowerChainDeck({
      title: 'BUG-R2-03 Schottky 100mA',
      vinVolts: 5.0,
      vinRippleVpp: 0,
      hasSchottky: true,
      voutTargetVolts: 3.3,
      dropoutVolts: 1.1,
      outputCapF: 10e-6,
      loadCurrentMa: 100,
      loadStepMa: 0,
      quiescentMa: 5,
    }),
  );
  const sch1000 = await runLiveWithIin(
    buildActivePowerChainDeck({
      title: 'BUG-R2-03 Schottky 1000mA',
      vinVolts: 5.0,
      vinRippleVpp: 0,
      hasSchottky: true,
      voutTargetVolts: 3.3,
      dropoutVolts: 1.1,
      outputCapF: 10e-6,
      loadCurrentMa: 1000,
      loadStepMa: 0,
      quiescentMa: 5,
    }),
  );
  assert.ok(Math.abs(sch100.absIinA - 0.105) < 0.002);
  assert.ok(Math.abs(sch1000.absIinA - 1.005) < 0.002);
  const vf100Mv = (sch100.vIn - sch100.vPostD) * 1000;
  const vf1000Mv = (sch1000.vIn - sch1000.vPostD) * 1000;
  assert.ok(vf100Mv > 200 && vf100Mv < 280, `Expected SS34 Vf@100mA ~238mV, got ${vf100Mv.toFixed(1)}mV`);
  assert.ok(vf1000Mv > 310 && vf1000Mv < 400, `Expected SS34 Vf@1000mA ~341mV, got ${vf1000Mv.toFixed(1)}mV`);
  assert.ok(vf1000Mv - vf100Mv >= 75, `Expected SS34 Vf increase >=75mV, got ${(vf1000Mv - vf100Mv).toFixed(1)}mV`);

  // 3. Dropout condition & heavy parasitic IR drop pushing LDO into dropout (zero convergence failure)
  const dropout = await runLiveWithIin(
    injectParasiticsIntoActivePowerDeck(
      buildActivePowerChainDeck({
        title: 'BUG-R2-03 Parasitic Dropout',
        vinVolts: 5.0,
        vinRippleVpp: 0,
        hasSchottky: false,
        voutTargetVolts: 3.3,
        dropoutVolts: 1.1,
        outputCapF: 10e-6,
        loadCurrentMa: 1000,
        loadStepMa: 0,
        quiescentMa: 5,
      }),
      1.0,
    ),
  );
  assert.ok(dropout.vPostD < 4.05, `Expected 1 Ohm trace to pull v_post_d < 4.05V, got ${dropout.vPostD}`);
  assert.ok(dropout.vOut < 2.95 && dropout.vOut > 2.8, `Expected LDO dropout Vout ~2.88V, got ${dropout.vOut}`);

  // 4. Transient load step with Schottky + 10uF (PASS) vs 10nF (FAIL) using unmodified deck parser
  const stepDeck10u = buildActivePowerChainDeck({
    title: 'BUG-R2-03 Step 10uF',
    vinVolts: 5.0,
    vinRippleVpp: 0.12,
    hasSchottky: true,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapF: 10e-6,
    loadCurrentMa: 200,
    loadStepMa: 250,
  });
  const stepRun = await drv.runDeck(stepDeck10u);
  assert.equal(stepRun.ok, true, `Step 10uF failed: ${stepRun.stderr}`);
  const stepSamples = parseActivePowerTrace(stepRun.stdout);
  assert.ok(stepSamples.length >= 40);
  const stepAnalysis = analyzeActivePowerTelemetry(stepSamples, { ...ACTIVE_ASSERTION, maxRippleMv: 130 });
  assert.equal(stepAnalysis.passed, true, `Expected 10uF step pass, got ${JSON.stringify(stepAnalysis)}`);
});

test('BUG-R2-13: runL4SimAndDerating & buildAutoAuditEnhancements inject PCB parasitics (R_pcb_trace/L_pcb_trace) into submitted deck', async () => {
  const netlist = parseJlcNetlist(LDO_NETLIST_JSON);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-13-'));
  try {
    // 1. Synthetic PCB with VIN_5V + GND traces -> R_pcb_trace & L_pcb_trace injected
    const syntheticPcb = makeSyntheticPcb([
      { netName: 'VIN_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 45, y2Mm: 0, widthMm: 0.25 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 4, x2Mm: 45, y2Mm: 4, widthMm: 0.25 },
    ]);

    const capturedWithPcb: string[] = [];
    const capturingDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-capture',
      async runDeck(cirText) {
        capturedWithPcb.push(cirText);
        const stdout = cirText.includes('.SUBCKT LDO_REG')
          ? makeValidActiveNgspiceStdout(30)
          : makeValidRcNgspiceStdout();
        return { ok: true, engine: 'ngspice', version: 'ngspice-47-capture', stdout, stderr: '', durationMs: 4 };
      },
    };

    const artDirWithPcb = path.join(tmpDir, 'with-pcb');
    const l4WithPcb = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      artDirWithPcb,
      {},
      capturingDriver,
      undefined,
      syntheticPcb,
    );
    assert.equal(l4WithPcb.verdict, 'PASS');
    assert.equal(capturedWithPcb.length, 1);
    const submittedDeck = capturedWithPcb[0]!;
    assert.match(submittedDeck, /^R_pcb_trace vin vin_pcb_mid \d+\.\d+$/m);
    assert.match(submittedDeck, /^L_pcb_trace vin_pcb_mid vin_pcb \d+(?:\.\d+)?n$/m);
    assert.match(submittedDeck, /^D_prot vin_pcb v_post_d D_SS34$/m);
    assert.equal(l4WithPcb.metrics.parasiticInjected, true);
    assert.ok(
      typeof l4WithPcb.metrics.injectedLoopResistanceOhm === 'number' &&
        l4WithPcb.metrics.injectedLoopResistanceOhm > 0.1,
    );
    assert.ok(
      typeof l4WithPcb.metrics.injectedLoopInductanceNh === 'number' &&
        l4WithPcb.metrics.injectedLoopInductanceNh > 10,
    );

    // Verify both raw and parasitic-injected .cir decks were persisted on disk
    const rawCir = await readFile(path.join(artDirWithPcb, 'active-ldo-main-raw.cir'), 'utf8');
    const parCir = await readFile(path.join(artDirWithPcb, 'active-ldo-main-parasitic.cir'), 'utf8');
    assert.doesNotMatch(rawCir, /R_pcb_trace/);
    assert.match(parCir, /R_pcb_trace/);
    assert.equal(parCir, submittedDeck);

    // 2. Without PCB geometry -> parasiticInjected: false and no R_pcb_trace injected
    const capturedNoPcb: string[] = [];
    const noPcbDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-capture',
      async runDeck(cirText) {
        capturedNoPcb.push(cirText);
        return {
          ok: true,
          engine: 'ngspice',
          version: 'ngspice-47-capture',
          stdout: makeValidActiveNgspiceStdout(30),
          stderr: '',
          durationMs: 4,
        };
      },
    };
    const l4NoPcb = await runL4SimAndDerating(
      makeBaseL4(),
      netlist,
      makeTaskAssertions(),
      path.join(tmpDir, 'no-pcb'),
      {},
      noPcbDriver,
    );
    assert.equal(l4NoPcb.verdict, 'PASS');
    assert.equal(l4NoPcb.metrics.parasiticInjected, false);
    assert.equal(l4NoPcb.metrics.injectedLoopResistanceOhm, null);
    assert.equal(l4NoPcb.metrics.injectedLoopInductanceNh, null);
    assert.doesNotMatch(capturedNoPcb[0]!, /R_pcb_trace/);

    // 3. Real 4-layer fixture PCB + stackup via buildAutoAuditEnhancements
    const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
    const epcb2Raw = await readFile(epcb2Path, 'utf8');
    const realPcb = parseEpcb2Geometry(epcb2Raw);
    const realStackup = parseEpcb2StackupSummary(epcb2Raw);

    const autoDecks: string[] = [];
    const autoDriver: SpiceEnginePort = {
      available: true,
      version: 'ngspice-47-capture',
      async runDeck(cirText) {
        autoDecks.push(cirText);
        const stdout = cirText.includes('.SUBCKT LDO_REG')
          ? makeValidActiveNgspiceStdout(30)
          : makeValidRcNgspiceStdout();
        return { ok: true, engine: 'ngspice', version: 'ngspice-47-capture', stdout, stderr: '', durationMs: 4 };
      },
    };
    const autoEnh = await buildAutoAuditEnhancements(netlist, autoDriver, realPcb, realStackup);
    assert.equal(autoEnh.infraError, false);
    assert.equal(autoEnh.parasiticInjected, true);
    assert.ok(
      typeof autoEnh.injectedLoopResistanceOhm === 'number' && autoEnh.injectedLoopResistanceOhm > 0.01,
      `Expected real 4-layer VIN_5V+GND loop R > 0.01 Ohm, got ${autoEnh.injectedLoopResistanceOhm}`,
    );
    const ldoDeck = autoDecks.find((d) => d.includes('.SUBCKT LDO_REG'));
    assert.ok(ldoDeck, 'Expected active LDO deck to be submitted by buildAutoAuditEnhancements');
    const preMatch = ldoDeck.match(/^R_pcb_trace vin vin_pcb(?:_mid)? (\d+(?:\.\d+)?)$/m);
    const postMatch = ldoDeck.match(/^R_pcb_post_diode d_prot_k (?:d_prot_k_mid|v_post_d) (\d+(?:\.\d+)?)$/m);
    assert.ok(preMatch, `Expected R_pcb_trace in submitted 4-layer Schottky deck:\n${ldoDeck}`);
    assert.ok(postMatch, `Expected R_pcb_post_diode in submitted 4-layer Schottky deck:\n${ldoDeck}`);
    assert.match(ldoDeck, /^L_pcb_trace vin_pcb_mid vin_pcb \d+(?:\.\d+)?n$/m);
    const rPre = Number(preMatch[1]);
    const rPost = Number(postMatch[1]);
    assert.ok(rPre > 0 && rPost > 0, `Expected positive pre/post resistances, got rPre=${rPre}, rPost=${rPost}`);
    assert.equal(
      Number((rPre + rPost).toFixed(6)),
      autoEnh.injectedLoopResistanceOhm,
      `Expected R_pcb_trace (${rPre}) + R_pcb_post_diode (${rPost}) to equal injectedLoopResistanceOhm (${autoEnh.injectedLoopResistanceOhm})`,
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
