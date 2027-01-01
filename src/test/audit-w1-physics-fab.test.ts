import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateDfmManufacturability, parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import { evaluateFabSignOffGate, type DeratingProfile } from '../core/fab-verify.js';
import { parseExcellonDrill, parseGerberArchive } from '../core/gerber-parser.js';
import { resolveDiodePins } from '../core/mna-solver.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { extractPowerTree } from '../core/power-tree.js';
import type { SpiceEnginePort } from '../core/sim-types.js';
import { evaluatePhysicsSimulation, exportSpiceNetlist, solveLinearDcMna } from '../core/spice-sim.js';
import type { LayerResult } from '../core/types.js';
import { NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { runAutoPowerTreeAndAnalogAudit } from '../judge/powertree-sim.js';
import { runL4SimAndDerating } from '../judge/sim-runner.js';
import { buildStoredZip } from './test-helpers.js';

const BOARD_30X30_GKO = `%FSLAX45Y45*%
%MOMM*%
D10*X0Y0D02*X3000000Y0D01*X3000000Y3000000D01*X0Y3000000D01*X0Y0D01*M02*`;

function zipWithDrill(drl: string): Buffer {
  return buildStoredZip({
    'o.GKO': BOARD_30X30_GKO,
    'a.GTL': 'G04 top*M02*',
    'a.GBL': 'G04 bot*M02*',
    'a.GTS': 'G04 smt*M02*',
    'a.GBS': 'G04 smb*M02*',
    't.DRL': drl,
  });
}

function mkComp(des: string, val: string, pins: Array<[string, string, string]>, extra: Record<string, string> = {}) {
  return {
    props: { Designator: des, Value: val, 'Manufacturer Part': val, ...extra },
    pinInfoMap: Object.fromEntries(pins.map(([num, name, net]) => [num, { number: num, name, net }])),
  };
}

function mkNetlist(components: Record<string, unknown>) {
  return parseJlcNetlist(JSON.stringify({ version: '2.0.0', projectId: 'audit-w1', components }));
}

test('BUG-AUD-03: fab sign-off blocks unacknowledged slots, non-orthogonal rotations & polarized drifts across all profiles while clean boards pass', () => {
  const profiles: DeratingProfile[] = ['desktop', 'strict', 'automotive'];
  const cleanPnp = parsePickAndPlaceBuffer(
    Buffer.from('Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nR1,10,10,T,0,R0603,1k\n'),
  );
  const slotDrl = 'M48\nMETRIC,LZ,000.000\nT01C0.8\n%\nT01\nX10.0Y20.0G85X14.0Y20.0\nM30';
  const cleanDrl = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX10.0Y20.0\nM30';

  const rot45Pnp = parsePickAndPlaceBuffer(
    Buffer.from('Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nR1,10,10,T,45,R0603,1k\n'),
  );
  const polDriftPnp = parsePickAndPlaceBuffer(
    Buffer.from(
      'Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nD1,10,10,T,0,SOD-123,SS34\nD2,15,10,T,180,SOD-123,SS34\n',
    ),
  );
  const combinedPnp = parsePickAndPlaceBuffer(
    Buffer.from(
      'Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nD1,10,10,T,0,SOD-123,1N\nD2,15,10,T,180,SOD-123,1N\nR1,12,12,T,45,R0603,1k\n',
    ),
  );

  for (const profile of profiles) {
    // Single-factor: G85 slot only
    const slotRes = evaluateFabSignOffGate({
      profile,
      pickAndPlace: cleanPnp,
      gerber: parseGerberArchive(zipWithDrill(slotDrl)),
      rawExcellonText: slotDrl,
    });
    assert.equal(slotRes.gateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(slotRes.passed, false);
    assert.equal(slotRes.slotHoleCount, 1);

    // Single-factor: 45-deg rectangular SMT rotation only
    const rotRes = evaluateFabSignOffGate({
      profile,
      pickAndPlace: rot45Pnp,
      gerber: parseGerberArchive(zipWithDrill(cleanDrl)),
      rawExcellonText: cleanDrl,
    });
    assert.equal(rotRes.gateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(rotRes.passed, false);
    assert.equal(rotRes.nonOrthogonalRotations.length, 1);
    assert.ok(rotRes.humanSignOffItems.some((i) => i.id === 'SIGNOFF-NON-ORTHOGONAL-ROT'));

    // Single-factor: polarized rotation drift only
    const polRes = evaluateFabSignOffGate({
      profile,
      pickAndPlace: polDriftPnp,
      gerber: parseGerberArchive(zipWithDrill(cleanDrl)),
      rawExcellonText: cleanDrl,
    });
    assert.equal(polRes.gateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(polRes.passed, false);
    assert.equal(polRes.polarizedRotationDrifts.length, 1);

    // Combined anomalies across all 3 profiles
    const comboRes = evaluateFabSignOffGate({
      profile,
      pickAndPlace: combinedPnp,
      gerber: parseGerberArchive(zipWithDrill(slotDrl)),
      rawExcellonText: slotDrl,
    });
    assert.equal(comboRes.gateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(comboRes.passed, false);
  }

  // Hard error (DNP leaked into PnP) overrides NEEDS_SIGN_OFF -> FAIL
  const dnpNetlist = mkNetlist({
    r1: mkComp('R1', 'DNP', [['1', '1', 'VIN'], ['2', '2', 'GND']], { FootprintName: 'R0603' }),
  });
  const hardFail = evaluateFabSignOffGate({
    profile: 'strict',
    netlist: dnpNetlist,
    pickAndPlace: rot45Pnp,
    gerber: parseGerberArchive(zipWithDrill(slotDrl)),
    rawExcellonText: slotDrl,
  });
  assert.equal(hardFail.gateStatus, 'FAIL');
  assert.equal(hardFail.passed, false);
  assert.ok(hardFail.findings.some((f) => f.code === 'FAB_DNP_IN_PNP' && f.severity === 'error'));

  // Clean board with routine advisory sign-off items (thermal pad + connector + MLCC) still passes
  const cleanAdvisoryNetlist = mkNetlist({
    u1: mkComp('U1', 'AMS1117-3.3', [['1', 'GND', 'GND'], ['2', 'VOUT', 'VDD_3V3'], ['3', 'VIN', 'VIN_5V']], {
      FootprintName: 'SOT-223',
    }),
    j1: mkComp('J1', 'USB-C', [['1', 'VBUS', 'VIN_5V'], ['2', 'GND', 'GND']], { FootprintName: 'USB-C-SMD' }),
    c1: mkComp('C1', '10uF 25V X5R', [['1', '1', 'VIN_5V'], ['2', '2', 'GND']], { FootprintName: 'C0603', Voltage: '25V' }),
  });
  const cleanRes = evaluateFabSignOffGate({
    profile: 'strict',
    netlist: cleanAdvisoryNetlist,
    pickAndPlace: cleanPnp,
    gerber: parseGerberArchive(zipWithDrill(cleanDrl)),
    rawExcellonText: cleanDrl,
  });
  assert.equal(cleanRes.gateStatus, 'PASS');
  assert.equal(cleanRes.passed, true);
  assert.ok(cleanRes.humanSignOffItems.length >= 3);
});

test('BUG-AUD-04: Excellon fixed-point LZ/TZ/INCH coordinates decode accurately and G85 slot endpoints & tool radius enforce bounds', () => {
  const cleanPnp = Buffer.from('Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nR1,10,10,T,0,R0603,1k\n');

  // 1. Explicit decimal vs fixed-point METRIC,LZ,000.000 parity -> (10, 20) mm
  const drlDec = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX10.000Y20.000\nM30';
  const drlFixedLz = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX010000Y020000\nM30';
  const drlShortLz = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX010Y020\nM30';
  const drlShortTz = 'M48\nMETRIC,TZ,000.000\nT01C0.3\n%\nT01\nX10000Y20000\nM30';

  for (const drl of [drlDec, drlFixedLz, drlShortLz, drlShortTz]) {
    const parsed = parseExcellonDrill(drl);
    assert.equal(parsed.ambiguousFixedPointCoords, false);
    assert.equal(parsed.holes.length, 1);
    assert.equal(parsed.holes[0]!.xMm, 10);
    assert.equal(parsed.holes[0]!.yMm, 20);
    const dfm = evaluateDfmManufacturability(zipWithDrill(drl), cleanPnp);
    assert.equal(dfm.gerber?.outOfBoundsHoles, 0);
    assert.equal(dfm.passed, true);
  }

  // 2. INCH LZ & TZ (default 2.4): 0.5 in = 12.7 mm
  const drlInchTz = parseExcellonDrill('M48\nINCH,TZ\nT01C0.012\n%\nT01\nX05000Y05000\nM30');
  assert.equal(drlInchTz.holes[0]!.xMm, 12.7);
  assert.equal(drlInchTz.holes[0]!.yMm, 12.7);
  assert.equal(drlInchTz.tools[0]!.diameterMm, 0.305);
  const drlInchLz = parseExcellonDrill('M48\nINCH,LZ\nT01C0.012\n%\nT01\nX005Y005\nM30');
  assert.equal(drlInchLz.holes[0]!.xMm, 12.7);
  assert.equal(drlInchLz.holes[0]!.yMm, 12.7);

  // 3. G85 routed slot: start (10,20) inside 30x30 board, end (40,20) outside -> DFM_DRILL_OUT_OF_BOUNDS
  for (const slotDrl of [
    'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX10.0Y20.0G85X40.0Y20.0\nM30',
    'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX010000Y020000G85X040000Y020000\nM30',
  ]) {
    const parsed = parseExcellonDrill(slotDrl);
    assert.equal(parsed.slots.length, 1);
    assert.deepEqual(parsed.slots[0], {
      startXMm: 10,
      startYMm: 20,
      endXMm: 40,
      endYMm: 20,
      tool: 'T01',
      diameterMm: 0.3,
    });
    const dfm = evaluateDfmManufacturability(zipWithDrill(slotDrl), cleanPnp);
    assert.equal(dfm.passed, false);
    assert.equal(dfm.gerber?.outOfBoundsHoles, 1);
    assert.equal(dfm.gerber?.outOfBoundsSlots, 1);
    assert.ok(dfm.findings.some((f) => f.code === 'DFM_DRILL_OUT_OF_BOUNDS'));
  }

  // 4. Tool radius breaching board outline edge (center at x=29.8 with 1.0mm tool -> right edge 30.3mm > 30mm)
  const grazeDrl = 'M48\nMETRIC,LZ,000.000\nT01C1.0\n%\nT01\nX29.8Y15.0\nM30';
  const grazeDfm = evaluateDfmManufacturability(zipWithDrill(grazeDrl), cleanPnp);
  assert.equal(grazeDfm.passed, false);
  assert.equal(grazeDfm.gerber?.outOfBoundsHoles, 1);
  assert.ok(grazeDfm.findings.some((f) => f.code === 'DFM_DRILL_OUT_OF_BOUNDS'));

  // 5. Missing unit / ambiguous fixed-point format must NOT pass silently
  const ambigDrl = 'M48\nT01C0.3\n%\nT01\nX010000Y020000\nM30';
  assert.equal(parseExcellonDrill(ambigDrl).ambiguousFixedPointCoords, true);
  const ambigDfm = evaluateDfmManufacturability(zipWithDrill(ambigDrl), cleanPnp);
  assert.equal(ambigDfm.passed, false);
  assert.ok(ambigDfm.findings.some((f) => f.code === 'DFM_DRILL_FORMAT_AMBIGUOUS'));
});

test('BUG-AUD-05: diode anode/cathode pin resolver prioritizes names across all pins and never aliases both to one pin', () => {
  // Exact audit repro: SS34 with pin 1 = K (OUT) and pin 2 = A (VIN=5V)
  const ss34Netlist = mkNetlist({
    d1: mkComp('D1', 'SS34', [['1', 'K', 'OUT'], ['2', 'A', 'VIN']]),
    r1: mkComp('R1', '1k', [['1', '1', 'OUT'], ['2', '2', 'GND']]),
  });
  const spec = {
    groundNet: 'GND',
    supplies: [{ net: 'VIN', voltageV: 5 }],
    diodeModels: [{ designator: 'D1', vfV: 0.3, rOnOhm: 1 }],
    dcNodeVoltages: [{ id: 'out', description: 'Diode cathode output', net: 'OUT', minV: 4.6, maxV: 4.8 }],
  };
  const sim = evaluatePhysicsSimulation(ss34Netlist, spec);
  const dLine = sim.spiceCirText.split('\n').find((l) => l.startsWith('D_D1'));
  assert.equal(dLine, 'D_D1 VIN OUT D_SCHOTTKY');
  assert.equal(sim.passed, true);
  assert.ok(Math.abs((sim.dcOp.nodeVoltagesV.OUT ?? 0) - 4.695) < 0.005);

  // Reversed pin order & full names (Cathode / Anode)
  const fullNameNetlist = mkNetlist({
    d1: mkComp('D1', 'SS34', [['1', 'Cathode', 'OUT'], ['2', 'Anode', 'VIN']]),
    r1: mkComp('R1', '1k', [['1', '1', 'OUT'], ['2', '2', 'GND']]),
  });
  const simFull = evaluatePhysicsSimulation(fullNameNetlist, spec);
  assert.equal(simFull.spiceCirText.split('\n').find((l) => l.startsWith('D_D1')), 'D_D1 VIN OUT D_SCHOTTKY');
  assert.equal(simFull.passed, true);
  assert.ok(Math.abs((simFull.dcOp.nodeVoltagesV.OUT ?? 0) - 4.695) < 0.005);

  // Fallback to pin numbers (1 -> anode, 2 -> cathode) ONLY when names don't distinguish polarity
  const numOnlyNetlist = mkNetlist({
    d1: mkComp('D1', 'SS34', [['2', '2', 'OUT'], ['1', '1', 'VIN']]),
    r1: mkComp('R1', '1k', [['1', '1', 'OUT'], ['2', '2', 'GND']]),
  });
  assert.equal(
    exportSpiceNetlist(numOnlyNetlist, spec).split('\n').find((l) => l.startsWith('D_D1')),
    'D_D1 VIN OUT D_SCHOTTKY',
  );

  // Never picks the same pin for both anode and cathode
  const resolved = resolveDiodePins([
    { number: '1', name: 'K', net: 'OUT' },
    { number: '2', name: '2', net: 'VIN' },
  ]);
  assert.ok(resolved);
  assert.notEqual(resolved.anode, resolved.cathode);
  assert.equal(resolved.anode.net, 'VIN');
  assert.equal(resolved.cathode.net, 'OUT');
});

test('BUG-AUD-06: DC-floating islands are tracked in floatingNets and fail dcNodeVoltages instead of passing as 0V', () => {
  // Exact audit repro: isolated R1 between A and B with zero DC reference path
  const floatingNl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'A'], ['2', '2', 'B']]),
  });
  const floatSim = evaluatePhysicsSimulation(floatingNl, {
    dcNodeVoltages: [{ id: 'v', description: 'Floating check', net: 'A', minV: 0, maxV: 0.1 }],
  });
  assert.deepEqual(floatSim.dcOp.floatingNets, ['A', 'B']);
  assert.equal(floatSim.dcOp.nodeVoltagesV.A, undefined);
  assert.equal(floatSim.passed, false);
  assert.ok(floatSim.findings.some((f) => f.code === 'L4_SIM_FLOATING_NET' && f.location === 'A'));

  // True pull-down to GND is anchored and passes at 0V
  const groundedNl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'A'], ['2', '2', 'GND']]),
  });
  const groundedSim = evaluatePhysicsSimulation(groundedNl, {
    dcNodeVoltages: [{ id: 'v', description: 'Pulled down', net: 'A', minV: 0, maxV: 0.1 }],
  });
  assert.deepEqual(groundedSim.dcOp.floatingNets, []);
  assert.equal(groundedSim.dcOp.nodeVoltagesV.A, 0);
  assert.equal(groundedSim.passed, true);

  // Supply-referenced node (no direct GND resistor) is anchored through the supply
  const supplyNl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'VIN'], ['2', '2', 'NODE_A']]),
  });
  const supplyOp = solveLinearDcMna(supplyNl, { supplies: [{ net: 'VIN', voltageV: 5 }] });
  assert.deepEqual(supplyOp.floatingNets, []);
  assert.equal(supplyOp.nodeVoltagesV.NODE_A, 5);
});

test('BUG-AUD-07: switching regulator dissipation uses Pout*(1/eta - 1) and validates 0 < eta <= 1', () => {
  const buckNl = mkNetlist({
    u1: mkComp('U1', 'LM2596', [['1', 'VIN', 'VIN_12V'], ['2', 'VOUT', 'VDD_5V'], ['3', 'GND', 'GND']]),
  });
  // Exact audit repro: 5V, 1.3A, eta=0.88, 25C, thetaJA=90 -> P = 6.5*(1/0.88 - 1) = 0.886W, Tj = 104.77C > 100C
  const tree = extractPowerTree(buckNl, { assumedLoadMa: 1300, ambientTempC: 25 });
  const u1 = tree.nodes[0]!;
  assert.equal(u1.topology, 'buck');
  assert.equal(u1.efficiency, 0.88);
  assert.equal(u1.powerDissW, 0.886);
  assert.equal(u1.estimatedTjC, 104.77);
  assert.equal(u1.thermalWarning, true);
  assert.ok(tree.warnings.length >= 1);

  // Ideal eta=1.0 -> 0W loss, Tj = ambient
  const ideal = extractPowerTree(buckNl, { assumedLoadMa: 1300, ambientTempC: 25, switchingEfficiency: 1.0 });
  assert.equal(ideal.nodes[0]!.powerDissW, 0);
  assert.equal(ideal.nodes[0]!.estimatedTjC, 25);
  assert.equal(ideal.nodes[0]!.thermalWarning, false);

  // Invalid eta (0, negative, >1, NaN) -> rejected cleanly with warning
  for (const badEta of [0, -0.5, 1.2, Number.NaN]) {
    const bad = extractPowerTree(buckNl, { assumedLoadMa: 1300, ambientTempC: 25, switchingEfficiency: badEta });
    assert.equal(bad.nodes[0]!.efficiency, null);
    assert.equal(bad.nodes[0]!.powerDissW, null);
    assert.equal(bad.nodes[0]!.estimatedTjC, null);
    assert.ok(bad.warnings.some((w) => w.includes('invalid switching efficiency')));
  }

  // Linear LDO path remains unchanged
  const ldoNl = mkNetlist({
    u1: mkComp('U1', 'AMS1117-3.3', [['1', 'GND', 'GND'], ['2', 'VOUT', 'VDD_3V3'], ['3', 'VIN', 'VIN_5V']], {
      FootprintName: 'SOT-223',
    }),
  });
  const ldo = extractPowerTree(ldoNl, { assumedLoadMa: 200, ambientTempC: 25 }).nodes[0]!;
  assert.equal(ldo.powerDissW, 0.34);
  assert.equal(ldo.estimatedTjC, 45.4);
  assert.equal(ldo.thermalWarning, false);
});

test('BUG-AUD-08: NGspice execution failure/timeout never silently falls back to analytical PASS while unavailable allows fallback', async () => {
  const rcNl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'SIG'], ['2', '2', 'OUT']]),
    c1: mkComp('C1', '1uF', [['1', '1', 'OUT'], ['2', '2', 'GND']]),
  });

  const timeoutDriver: SpiceEnginePort = {
    available: true,
    version: 'ngspice-test',
    async runDeck() {
      return { ok: false, engine: 'ngspice', version: 'ngspice-test', stdout: '', stderr: 'timeout', durationMs: 50 };
    },
  };
  const emptyOutDriver: SpiceEnginePort = {
    available: true,
    version: 'ngspice-test',
    async runDeck() {
      return { ok: true, engine: 'ngspice', version: 'ngspice-test', stdout: '', stderr: '', durationMs: 5 };
    },
  };
  const unavailableDriver: SpiceEnginePort = {
    available: false,
    version: 'unavailable',
    async runDeck() {
      return { ok: false, engine: 'unavailable', stdout: '', stderr: 'not installed', durationMs: 0 };
    },
  };

  // 1. powertree-sim: timeout fails cleanly with engine='ngspice-error' and stderr warning
  const ptTimeout = await runAutoPowerTreeAndAnalogAudit(rcNl, { spiceDriver: timeoutDriver });
  assert.equal(ptTimeout.passed, false);
  assert.equal(ptTimeout.engine, 'ngspice-error');
  assert.equal(ptTimeout.rcSimulations.length, 1);
  assert.equal(ptTimeout.rcSimulations[0]!.passed, false);
  assert.equal(ptTimeout.rcSimulations[0]!.engine, 'ngspice-error');
  assert.ok(ptTimeout.warnings.some((w) => w.includes('timeout')));

  // 2. powertree-sim: empty unreadable output from available ngspice also fails
  const ptEmpty = await runAutoPowerTreeAndAnalogAudit(rcNl, { spiceDriver: emptyOutDriver });
  assert.equal(ptEmpty.passed, false);
  assert.equal(ptEmpty.engine, 'ngspice-error');

  // 3. powertree-sim: unavailable ngspice allows analytical fallback
  const ptFallback = await runAutoPowerTreeAndAnalogAudit(rcNl, { spiceDriver: unavailableDriver });
  assert.equal(ptFallback.passed, true);
  assert.equal(ptFallback.engine, 'analytical');

  // 4. sim-runner (AC cutoff & transient rise): timeout -> verdict='ERROR', simPassed=false, simEngine='ngspice-error'
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-sim-'));
  try {
    const baseL4: LayerResult = {
      layer: 'L4_TOPOLOGY_BOM',
      verdict: 'PASS',
      summary: 'Topology OK',
      durationMs: 1,
      metrics: {},
      findings: [],
    };
    const acTimeoutLayer = await runL4SimAndDerating(
      baseL4,
      rcNl,
      {
        requiredDesignators: [],
        connections: [],
        noShorts: [],
        bomConstraints: [],
        physicsSim: {
          acCutoffs: [
            { id: 'rc', description: 'RC cutoff', resistorDesignator: 'R1', capacitorDesignator: 'C1', minCutoffHz: 140, maxCutoffHz: 180 },
          ],
        },
      },
      path.join(tmpDir, 'ac-timeout'),
      {},
      timeoutDriver,
    );
    assert.equal(acTimeoutLayer.verdict, 'ERROR');
    assert.equal(acTimeoutLayer.metrics.simPassed, false);
    assert.equal(acTimeoutLayer.metrics.simEngine, 'ngspice-error');
    assert.ok(acTimeoutLayer.findings.some((f) => f.severity === 'error' && f.message.includes('timeout')));

    const tranTimeoutLayer = await runL4SimAndDerating(
      baseL4,
      rcNl,
      {
        requiredDesignators: [],
        connections: [],
        noShorts: [],
        bomConstraints: [],
        physicsSim: {
          transientRises: [
            { id: 'tr', description: 'RC rise', resistorDesignator: 'R1', busCapPf: 50, maxRiseTimeNs: 300 },
          ],
        },
      },
      path.join(tmpDir, 'tran-timeout'),
      {},
      timeoutDriver,
    );
    assert.equal(tranTimeoutLayer.verdict, 'ERROR');
    assert.equal(tranTimeoutLayer.metrics.simPassed, false);
    assert.equal(tranTimeoutLayer.metrics.simEngine, 'ngspice-error');
    assert.ok(tranTimeoutLayer.findings.some((f) => f.severity === 'error' && f.message.includes('timeout')));

    // Unavailable ngspice still permits pure-TS fallback in sim-runner
    const acFallbackLayer = await runL4SimAndDerating(
      baseL4,
      rcNl,
      {
        requiredDesignators: [],
        connections: [],
        noShorts: [],
        bomConstraints: [],
        physicsSim: {
          acCutoffs: [
            { id: 'rc', description: 'RC cutoff', resistorDesignator: 'R1', capacitorDesignator: 'C1', minCutoffHz: 140, maxCutoffHz: 180 },
          ],
        },
      },
      path.join(tmpDir, 'ac-fallback'),
      {},
      unavailableDriver,
    );
    assert.equal(acFallbackLayer.verdict, 'PASS');
    assert.equal(acFallbackLayer.metrics.simPassed, true);
    assert.equal(acFallbackLayer.metrics.simEngine, 'pure-ts-fallback');

    // 5. NgspiceCliDriver captures timeout stderr cleanly even when child produces empty stderr
    const isWin = process.platform === 'win32';
    const slowBin = path.join(tmpDir, isWin ? 'fake-slow-ngspice.cmd' : 'fake-slow-ngspice.sh');
    if (isWin) {
      await writeFile(slowBin, `@echo off\r\n"${process.execPath}" -e "setTimeout(()=>{}, 5000)"\r\n`, 'utf8');
    } else {
      await writeFile(slowBin, '#!/bin/sh\nsleep 2\n', 'utf8');
      await chmod(slowBin, 0o755);
    }
    const cliDriver = new NgspiceCliDriver({ available: true, executable: slowBin, version: 'ngspice-fake' });
    const runRes = await cliDriver.runDeck('* test\n.end\n', isWin ? 150 : 60);
    assert.equal(runRes.ok, false);
    assert.equal(runRes.engine, 'ngspice');
    assert.match(runRes.stderr, /timed out/i);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
