import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import {
  compareModelPredictionsToPhysics,
  DERATING_PROFILES,
  evaluateFabSignOffGate,
} from '../core/fab-verify.js';
import { parseGerberArchive } from '../core/gerber-parser.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import { buildStoredZip } from './test-helpers.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const OUTLINE_50X33_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X0Y0D02*
G01X5000000Y0D01*
G01X5000000Y3300000D01*
G01X0Y3300000D01*
G01X0Y0D01*
M02*`;

const OUTLINE_120X80_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X0Y0D02*
G01X12000000Y0D01*
G01X12000000Y8000000D01*
G01X0Y8000000D01*
G01X0Y0D01*
M02*`;

const CLEAN_DRL = `M48
METRIC,LZ,0000.00000
T01C0.30
T02C0.90
%
T01
X10.0Y10.0
T02
X20.0Y15.0
M30`;

const SLOT_DRL = `M48
METRIC,LZ,0000.00000
T01C0.80
%
T01
X12.0Y8.0G85X15.0Y8.0
X22.0Y8.0G85X25.0Y8.0
M30`;

function makeGerber(outlineGko: string, drl: string, extraFiles: Record<string, string> = {}) {
  const zip = buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': outlineGko,
    'Drill_PTH_Through.DRL': drl,
    ...extraFiles,
  });
  return parseGerberArchive(zip);
}

test('Track C: DNP leakage into Pick&Place fails gate with FAB_DNP_IN_PNP', () => {
  const netlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      components: {
        r1: {
          props: { Designator: 'R1', Value: '10k', FootprintName: 'R0603' },
          pinInfoMap: { '1': { net: 'VDD_3V3' }, '2': { net: 'SIG1' } },
        },
        r2: {
          props: { Designator: 'R2', Value: 'DNP', FootprintName: 'R0603', Description: 'Do Not Populate' },
          pinInfoMap: { '1': { net: 'VDD_3V3' }, '2': { net: 'SIG2' } },
        },
        r3: {
          props: { Designator: 'R3', Value: '0R (不贴)', FootprintName: 'R0603' },
          pinInfoMap: { '1': { net: 'SIG1' }, '2': { net: 'GND' } },
        },
      },
    }),
  );
  const bom = parseBomCsv(
    [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k,10k,R0603,RC0603,C25804',
      '1,R2,DNP,NC,R0603,DNP,',
      '1,R4,空贴,NM,R0603,,',
    ].join('\n'),
  );
  const pnp = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'R1,R0603,10mm,10mm,T,0,10k',
        'R2,R0603,14mm,10mm,T,90,DNP',
        'R4,R0603,18mm,10mm,T,0,NM',
      ].join('\n'),
      'utf8',
    ),
  );

  const res = evaluateFabSignOffGate({ netlist, bom, pickAndPlace: pnp, gerber: makeGerber(OUTLINE_50X33_GKO, CLEAN_DRL) });
  assert.equal(res.passed, false);
  assert.equal(res.gateStatus, 'FAIL');
  assert.deepEqual(res.dnpDesignators, ['R2', 'R3', 'R4']);
  assert.deepEqual(res.dnpLeakedInPnp, ['R2', 'R4']);
  const dnpFinding = res.findings.find((f) => f.code === 'FAB_DNP_IN_PNP');
  assert.ok(dnpFinding);
  assert.equal(dnpFinding.severity, 'error');
});

test('Track C: SMT non-orthogonal rotation, polarized rotation drift, G85 slots & JLCPCB free-proto gate', () => {
  const pnp = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'R1,R0603,10mm,10mm,T,45,4.7k',
        'U1,QFN-24-EP,20mm,15mm,T,30,STM32G0',
        'D1,SOD-123,25mm,10mm,T,0,1N5819',
        'D2,SOD-123,28mm,10mm,T,180,1N5819',
        'LED1,LED0603,30mm,12mm,T,90,Green',
        'LED2,LED0603,34mm,12mm,T,270,Green',
        'C1,CP_Tantalum_Case-A,36mm,12mm,T,0,10uF',
        'C2,CP_Tantalum_Case-A,40mm,12mm,T,180,10uF',
        'C3,C0603,42mm,12mm,T,0,100nF',
        'C4,C0603,45mm,12mm,T,90,100nF',
      ].join('\n'),
      'utf8',
    ),
  );

  const gerber2L = makeGerber(OUTLINE_50X33_GKO, SLOT_DRL);
  const res2L = evaluateFabSignOffGate({ pickAndPlace: pnp, gerber: gerber2L, rawExcellonText: SLOT_DRL });
  assert.equal(res2L.gateStatus, 'NEEDS_SIGN_OFF');
  assert.equal(res2L.passed, false);
  assert.equal(res2L.nonOrthogonalRotations.length, 2);
  assert.ok(res2L.findings.some((f) => f.code === 'FAB_PNP_NON_ORTHOGONAL_ROT' && f.location === 'R1'));
  assert.ok(res2L.findings.some((f) => f.code === 'FAB_PNP_NON_ORTHOGONAL_ROT' && f.location === 'U1'));
  // D1/D2, LED1/LED2, and polarized C1/C2 drift; non-polarized C3/C4 must NOT drift
  assert.equal(res2L.polarizedRotationDrifts.length, 3);
  assert.ok(res2L.findings.some((f) => f.code === 'FAB_POLARIZED_ROTATION_DRIFT'));
  assert.equal(res2L.slotHoleCount, 2);
  assert.ok(res2L.findings.some((f) => f.code === 'FAB_SLOT_HOLE_DETECTED'));
  assert.equal(res2L.jlcFreeProtoEligible, true);
  assert.ok(res2L.findings.some((f) => f.code === 'FAB_FREE_PROTO_ELIGIBLE' && f.severity === 'info'));
  assert.ok(res2L.humanSignOffItems.some((i) => i.id === 'SIGNOFF-ROUTED-SLOTS'));

  // 4-layer <=100x100mm board stays eligible with 4-layer coupon note; oversized 120x80mm fails eligibility
  const gerber4L = makeGerber(OUTLINE_50X33_GKO, CLEAN_DRL, {
    'Gerber_InnerLayer1.G1': 'G04 in1*M02*',
    'Gerber_InnerLayer2.G2': 'G04 in2*M02*',
  });
  const res4L = evaluateFabSignOffGate({ gerber: gerber4L });
  assert.equal(res4L.gateStatus, 'PASS');
  assert.equal(res4L.passed, true);
  assert.equal(res4L.inferredCopperLayers, 4);
  assert.equal(res4L.jlcFreeProtoEligible, true);
  assert.ok(res4L.checklist.some((c) => c.item.includes('Free-Proto') && c.detail.includes('4-layer')));

  const resBig = evaluateFabSignOffGate({ gerber: makeGerber(OUTLINE_120X80_GKO, CLEAN_DRL) });
  assert.equal(resBig.jlcFreeProtoEligible, false);
  assert.ok(resBig.findings.some((f) => f.code === 'FAB_FREE_PROTO_ELIGIBLE' && f.severity === 'warn'));
});

test('Track C: Derating profiles (desktop / strict / automotive) and explicit Human Sign-Off Ledger', () => {
  assert.equal(DERATING_PROFILES.desktop.capVoltageMultiplier, 1.5);
  assert.equal(DERATING_PROFILES.strict.capVoltageMultiplier, 2.0);
  assert.equal(DERATING_PROFILES.automotive.capVoltageMultiplier, 2.5);
  assert.equal(DERATING_PROFILES.desktop.resistorPowerLimitPct, 50);
  assert.equal(DERATING_PROFILES.strict.resistorPowerLimitPct, 40);
  assert.equal(DERATING_PROFILES.automotive.resistorPowerLimitPct, 30);
  assert.equal(DERATING_PROFILES.desktop.maxJunctionTempC, 105);
  assert.equal(DERATING_PROFILES.strict.maxJunctionTempC, 85);
  assert.equal(DERATING_PROFILES.automotive.maxJunctionTempC, 75);

  const netlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      components: {
        u1: {
          props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223', Description: 'LDO' },
          pinInfoMap: { '1': { net: 'GND' }, '2': { net: 'VDD_3V3' }, '3': { net: 'VIN_5V' } },
        },
        j1: {
          props: { Designator: 'J1', Value: 'TYPE-C-16P', FootprintName: 'USB-C-SMD', Description: 'USB-C' },
          pinInfoMap: { '1': { net: 'VIN_5V' }, '2': { net: 'GND' } },
        },
        c1: {
          props: { Designator: 'C1', Value: '10uF 10V X5R', FootprintName: 'C0603', Voltage: '10V' },
          pinInfoMap: { '1': { net: 'VIN_5V' }, '2': { net: 'GND' } },
        },
      },
    }),
  );

  // 10V cap on 5V rail -> 2.0x ratio: passes desktop (1.5x) and strict (2.0x), fails automotive (2.5x)
  const desktopRes = evaluateFabSignOffGate({ netlist, profile: 'desktop' });
  const strictRes = evaluateFabSignOffGate({ netlist, profile: 'strict' });
  const autoRes = evaluateFabSignOffGate({ netlist, profile: 'automotive' });

  assert.equal(desktopRes.gateStatus, 'PASS');
  assert.equal(desktopRes.passed, true);
  assert.equal(strictRes.gateStatus, 'PASS');
  assert.equal(strictRes.passed, true);
  assert.equal(autoRes.gateStatus, 'FAIL');
  assert.equal(autoRes.passed, false);
  assert.ok(autoRes.findings.some((f) => f.code === 'BOM_CAP_VOLTAGE_DERATING'));

  // Human sign-off items separate thermal pad, mechanical connector, pin-1, and profile-gated MLCC DC-bias
  const desktopIds = new Set(desktopRes.humanSignOffItems.map((i) => i.id));
  const strictIds = new Set(strictRes.humanSignOffItems.map((i) => i.id));
  assert.ok(desktopIds.has('SIGNOFF-THERMAL-PAD'));
  assert.ok(desktopIds.has('SIGNOFF-MECH-CLEARANCE'));
  assert.ok(desktopIds.has('SIGNOFF-PIN1-ORIENTATION'));
  assert.equal(desktopIds.has('SIGNOFF-MLCC-DC-BIAS'), false);
  assert.equal(strictIds.has('SIGNOFF-MLCC-DC-BIAS'), true);
  assert.ok(autoRes.humanSignOffItems.some((i) => i.id === 'SIGNOFF-MLCC-DC-BIAS' && i.designators.includes('C1')));
});

test('Track C: compareModelPredictionsToPhysics catches numerical hallucinations & scales SI units cleanly', () => {
  const ledger = compareModelPredictionsToPhysics(
    [
      { metric: 'ldo_vout', designator: 'U1', claimedValue: 3300, unit: 'mV' }, // 3.30V vs 3.28V -> 0.61% accurate
      { metric: 'led_current', designator: 'D1', claimedValue: 5.0, unit: 'mA' }, // 5mA vs 59mA -> 91.53% HALLUCINATED
      { metric: 'rc_cutoff', designator: 'R1', claimedValue: 1.59, unit: 'kHz' }, // 1590Hz vs 1591.5Hz -> 0.09% accurate
      { metric: 'i2c_rise_time', designator: 'R2', claimedValue: 180, unit: 'ns' }, // 180ns vs 4200ns -> 95.71% HALLUCINATED
      { metric: 'unmatched_claim', claimedValue: 42, unit: 'V' },
    ],
    [
      { metric: 'ldo_vout', designator: 'U1', actualValue: 3.28, unit: 'V' },
      { metric: 'led_current', designator: 'D1', actualValue: 59.0, unit: 'mA' },
      { metric: 'rc_cutoff', designator: 'R1', actualValue: 1591.5, unit: 'Hz' },
      { metric: 'i2c_rise_time', designator: 'R2', actualValue: 4200, unit: 'ns' },
    ],
    15,
  );

  assert.equal(ledger.totalPredictions, 5);
  assert.equal(ledger.totalCompared, 4);
  assert.equal(ledger.unmatchedPredictions, 1);
  assert.equal(ledger.accurateCount, 2);
  assert.equal(ledger.hallucinatedCount, 2);
  assert.equal(ledger.accuracyPct, 50);
  assert.equal(ledger.passed, false);

  const ledRow = ledger.rows.find((r) => r.metric === 'led_current')!;
  assert.equal(ledRow.hallucinated, true);
  assert.ok(ledRow.relativeErrorPct > 90);

  const voutRow = ledger.rows.find((r) => r.metric === 'ldo_vout')!;
  assert.equal(voutRow.hallucinated, false);
  assert.ok(voutRow.relativeErrorPct < 1);
});

test('Track C: docs/JUDGES_GUIDE.md exists, includes contest tag, and has zero personal home paths or private endpoints', async () => {
  const guidePath = path.join(REPO_ROOT, 'docs', 'JUDGES_GUIDE.md');
  const text = await readFile(guidePath, 'utf8');
  assert.ok(text.includes('#嘉立创EDA AI生态热身赛'), 'JUDGES_GUIDE.md must include contest hashtag');
  assert.ok(text.includes('https://leolin990405.github.io/lceda-eda-bench/'), 'must link live cloud portal');
  assert.ok(text.includes('node dist/cli.js studio --port 4546'), 'must document Studio command');
  assert.ok(text.includes('FORMAL_VERIFICATION.md'), 'must link formal verification report');
  assert.ok(text.includes('REAL_WORLD_ENGINEERING_BENCHMARK.md'), 'must link real-world report');
  assert.doesNotMatch(text, /\/Users\/[A-Za-z0-9._-]+\//, 'must not leak macOS personal home paths');
  assert.doesNotMatch(text, /\/home\/[A-Za-z0-9._-]+\//, 'must not leak Linux personal home paths');
  assert.doesNotMatch(text, /C:\\Users\\[A-Za-z0-9._-]+\\/i, 'must not leak Windows personal home paths');
  assert.doesNotMatch(
    text,
    /\b[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net\b/i,
    'must not leak private Tailscale hostnames',
  );
});

test('Track C: scripts/sync-doc-metrics.mjs --json & --check return canonical metrics and catch drift/leaks', async () => {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'sync-doc-metrics.mjs');
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--json'], { cwd: REPO_ROOT });
  const metrics = JSON.parse(stdout) as Record<string, number>;
  assert.equal(metrics.tasksCount, 60);
  assert.equal(metrics.boardsCount, 7);
  assert.equal(metrics.mcpToolsCount, 24);
  assert.equal(metrics.formalTheoremsCount, 23);
  assert.equal(metrics.formalZ3ProofsCount, 9);
  assert.equal(metrics.formalHypothesisSuitesCount, 21);
  assert.equal(metrics.crossOsTrialsCount, 360);
  assert.equal(metrics.realWorldBoardsCount, 5);

  // Clean repo docs must pass --check
  const checkRes = await execFileAsync(process.execPath, [scriptPath, '--check'], { cwd: REPO_ROOT });
  assert.ok(checkRes.stdout.includes('[OK]'));

  // Synthetic poisoned doc must fail --check with exit code 1
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-metrics-'));
  try {
    const badDoc = path.join(tmpDir, 'bad.md');
    const syntheticHomePath = ['', 'Users', 'sample-user', 'secret'].join('/');
    await writeFile(badDoc, `Stale doc with 40 道基准任务 and ${syntheticHomePath}\n`, 'utf8');
    let failed = false;
    try {
      await execFileAsync(process.execPath, [scriptPath, '--check', '--files', badDoc], { cwd: REPO_ROOT });
    } catch (err) {
      failed = true;
      const e = err as { code?: number; stderr?: string };
      assert.equal(e.code, 1);
      assert.ok((e.stderr ?? '').includes('stale tasksCount'));
      assert.ok((e.stderr ?? '').includes('forbidden macOS personal home path'));
    }
    assert.equal(failed, true, 'Expected --check to fail on stale count and personal path');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
