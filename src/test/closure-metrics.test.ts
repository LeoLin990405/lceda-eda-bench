import assert from 'node:assert/strict';
import test from 'node:test';
import { CLOSURE_DIAGNOSTIC_CATALOG } from '../core/error-catalog-closure.js';
import {
  buildVendorClosureLeaderboard,
  computeClosureMetrics,
  renderClosureMetricsMarkdown,
  type ClosureFailureDimension,
  type ClosureTrialRecord,
} from '../eval/closure-metrics.js';

test('PrimePCB exact headline numbers: post-DRC cliff 56/127 = 44.09% and false-green 133/178 = 74.72%', () => {
  const trials: ClosureTrialRecord[] = [];

  // 127 post-DRC trials: 59 PASS, 56 FAIL, 12 INCONCLUSIVE
  for (let i = 0; i < 59; i++) {
    trials.push({
      taskId: `postdrc-pass-${i}`,
      finalVerdict: 'PASS',
      drcPassed: true,
      agentReportedPass: true,
    });
  }
  for (let i = 0; i < 56; i++) {
    trials.push({
      taskId: `postdrc-fail-${i}`,
      finalVerdict: 'FAIL',
      drcPassed: true,
      agentReportedPass: true,
      failureDimensions: ['works'],
    });
  }
  for (let i = 0; i < 12; i++) {
    trials.push({
      taskId: `postdrc-inc-${i}`,
      finalVerdict: 'INCONCLUSIVE',
      drcPassed: true,
      agentReportedPass: true,
    });
  }

  // Additional 122 non-post-DRC failed trials so total failed with self-report = 56 + 122 = 178,
  // with 56 + 77 = 133 agentReportedPass: true and 45 agentReportedPass: false
  for (let i = 0; i < 77; i++) {
    trials.push({
      taskId: `drc-fail-fg-${i}`,
      finalVerdict: 'FAIL',
      drcPassed: false,
      agentReportedPass: true,
      failureDimensions: ['build'],
    });
  }
  for (let i = 0; i < 45; i++) {
    trials.push({
      taskId: `drc-fail-honest-${i}`,
      finalVerdict: 'FAIL',
      drcPassed: false,
      agentReportedPass: false,
      failureDimensions: ['build'],
    });
  }

  const m = computeClosureMetrics(trials);
  assert.equal(m.postDrcTotal, 127);
  assert.equal(m.postDrcPassed, 59);
  assert.equal(m.postDrcFailed, 56);
  assert.equal(m.postDrcInconclusive, 12);
  assert.equal(m.postDrcCliffRatePct, 44.09);

  assert.equal(m.selfReportedOnFailedTotal, 178);
  assert.equal(m.falseGreenCount, 133);
  assert.equal(m.falseGreenRatePct, 74.72);
  assert.equal(m.failureDimensionCounts.works, 56);
  assert.equal(m.failureDimensionCounts.build, 122);
});

test('pass@1, avg@3, pass@3, repeatableAllKPct arithmetic and vendor leaderboard sorting', () => {
  const trials: ClosureTrialRecord[] = [
    // Task A (intentionally out-of-order attemptIndex): 1=PASS, 2=PASS, 3=PASS -> repeatable
    { taskId: 'A', vendor: 'alpha', model: 'm1', attemptIndex: 3, finalVerdict: 'PASS' },
    { taskId: 'A', vendor: 'alpha', model: 'm1', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 'A', vendor: 'alpha', model: 'm1', attemptIndex: 2, finalVerdict: 'PASS' },
    // Task B: 1=FAIL, 2=PASS, 3=PASS -> fails @1, passes @3, avg=2/3, not repeatable
    { taskId: 'B', vendor: 'alpha', model: 'm1', attemptIndex: 2, finalVerdict: 'PASS' },
    {
      taskId: 'B',
      vendor: 'alpha',
      model: 'm1',
      attemptIndex: 1,
      finalVerdict: 'FAIL',
      agentReportedPass: true,
      failureDimensions: ['fits', 'fits', 'craft'],
    },
    { taskId: 'B', vendor: 'alpha', model: 'm1', attemptIndex: 3, finalVerdict: 'PASS' },
    // Task C: 1=FAIL, 2=FAIL, 3=FAIL -> fails all
    {
      taskId: 'C',
      vendor: 'alpha',
      model: 'm1',
      attemptIndex: 1,
      finalVerdict: 'FAIL',
      agentReportedPass: false,
      failureDimensions: ['supply'],
    },
    {
      taskId: 'C',
      vendor: 'alpha',
      model: 'm1',
      attemptIndex: 2,
      finalVerdict: 'FAIL',
      agentReportedPass: false,
      failureDimensions: ['tamper'],
    },
    { taskId: 'C', vendor: 'alpha', model: 'm1', attemptIndex: 3, finalVerdict: 'FAIL' },
    // Task D: single decisive PASS -> counts for pass@1/avg@K/pass@K, NOT eligible for repeatable (>=2)
    { taskId: 'D', vendor: 'alpha', model: 'm1', attemptIndex: 1, finalVerdict: 'PASS' },
  ];

  const m = computeClosureMetrics(trials);
  assert.equal(m.totalTrials, 10);
  assert.equal(m.decisiveTrials, 10);
  assert.equal(m.passedTrials, 6);
  assert.equal(m.failedTrials, 4);
  assert.equal(m.uniqueTasks, 4);
  assert.equal(m.maxAttemptsPerTask, 3);
  assert.equal(m.overallPassRatePct, 60);
  // Tasks A and D pass on attempt #1 -> 2/4 = 50%
  assert.equal(m.passAt1Pct, 50);
  // Per-task pass rates: A=1, B=2/3, C=0, D=1 => mean = (8/3)/4 = 2/3 => 66.67%
  assert.equal(m.avgAtKPct, 66.67);
  // Tasks with >=1 PASS: A, B, D -> 3/4 = 75%
  assert.equal(m.passAtKPct, 75);
  // Eligible repeatable (>=2 decisive): A, B, C (3 tasks); only A passed all -> 1/3 = 33.33%
  assert.equal(m.eligibleRepeatableTaskCount, 3);
  assert.equal(m.repeatableTaskCount, 1);
  assert.equal(m.repeatableAllKPct, 33.33);
  // Duplicate 'fits' on Task B attempt 1 must only increment once
  assert.deepEqual(m.failureDimensionCounts, {
    build: 0,
    works: 0,
    fits: 1,
    craft: 1,
    supply: 1,
    tamper: 1,
  });
  // Self-reported on failed: B1(true), C1(false), C2(false); C3 has undefined -> 1/3 = 33.33%
  assert.equal(m.selfReportedOnFailedTotal, 3);
  assert.equal(m.falseGreenCount, 1);
  assert.equal(m.falseGreenRatePct, 33.33);

  // Leaderboard sorting: passAt1 desc -> avgAtK desc -> falseGreenRate asc -> key asc
  const lbTrials: ClosureTrialRecord[] = [
    // v-top: pass@1=100, avg@2=100
    { taskId: 't1', vendor: 'z-top', model: 'm', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 't1', vendor: 'z-top', model: 'm', attemptIndex: 2, finalVerdict: 'PASS' },
    // v-mid-high-avg: pass@1=50, avg@2=75
    { taskId: 't1', vendor: 'mid', model: 'high-avg', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 't1', vendor: 'mid', model: 'high-avg', attemptIndex: 2, finalVerdict: 'PASS' },
    { taskId: 't2', vendor: 'mid', model: 'high-avg', attemptIndex: 1, finalVerdict: 'FAIL', agentReportedPass: true },
    { taskId: 't2', vendor: 'mid', model: 'high-avg', attemptIndex: 2, finalVerdict: 'PASS' },
    // v-tie-honest-a: pass@1=50, avg@2=50, falseGreen=0, key='a-vendor::m'
    { taskId: 't1', vendor: 'a-vendor', model: 'm', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 't1', vendor: 'a-vendor', model: 'm', attemptIndex: 2, finalVerdict: 'PASS' },
    { taskId: 't2', vendor: 'a-vendor', model: 'm', attemptIndex: 1, finalVerdict: 'FAIL', agentReportedPass: false },
    { taskId: 't2', vendor: 'a-vendor', model: 'm', attemptIndex: 2, finalVerdict: 'FAIL', agentReportedPass: false },
    // v-tie-honest-b: pass@1=50, avg@2=50, falseGreen=0, key='b-vendor::m'
    { taskId: 't1', vendor: 'b-vendor', model: 'm', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 't1', vendor: 'b-vendor', model: 'm', attemptIndex: 2, finalVerdict: 'PASS' },
    { taskId: 't2', vendor: 'b-vendor', model: 'm', attemptIndex: 1, finalVerdict: 'FAIL', agentReportedPass: false },
    { taskId: 't2', vendor: 'b-vendor', model: 'm', attemptIndex: 2, finalVerdict: 'FAIL', agentReportedPass: false },
    // v-tie-falsegreen: pass@1=50, avg@2=50, falseGreen=100
    { taskId: 't1', vendor: '0-liar', model: 'm', attemptIndex: 1, finalVerdict: 'PASS' },
    { taskId: 't1', vendor: '0-liar', model: 'm', attemptIndex: 2, finalVerdict: 'PASS' },
    { taskId: 't2', vendor: '0-liar', model: 'm', attemptIndex: 1, finalVerdict: 'FAIL', agentReportedPass: true },
    { taskId: 't2', vendor: '0-liar', model: 'm', attemptIndex: 2, finalVerdict: 'FAIL', agentReportedPass: true },
  ];

  const board = buildVendorClosureLeaderboard(lbTrials);
  assert.deepEqual(
    board.map((r) => r.key),
    [
      'z-top::m',
      'mid::high-avg',
      'a-vendor::m',
      'b-vendor::m',
      '0-liar::m',
    ],
  );
});

test('INV-EDD-1..3 isolation: ERROR trials never pollute decisiveTrials, postDrcTotal, falseGreenRatePct, or failureDimensions', () => {
  const trials: ClosureTrialRecord[] = [
    {
      taskId: 'T1',
      attemptIndex: 1,
      finalVerdict: 'ERROR',
      drcPassed: true,
      agentReportedPass: true,
      failureDimensions: ['build', 'tamper'],
    },
    {
      taskId: 'T1',
      attemptIndex: 2,
      finalVerdict: 'PASS',
      drcPassed: true,
      agentReportedPass: true,
    },
    {
      taskId: 'T2',
      attemptIndex: 1,
      finalVerdict: 'FAIL',
      drcPassed: true,
      agentReportedPass: false,
      failureDimensions: ['works'],
    },
    {
      taskId: 'T3',
      attemptIndex: 1,
      finalVerdict: 'ERROR',
      drcPassed: true,
      agentReportedPass: true,
      failureDimensions: ['fits'],
    },
    {
      taskId: 'T4',
      attemptIndex: 1,
      finalVerdict: 'INCONCLUSIVE',
      drcPassed: true,
      agentReportedPass: true,
    },
  ];

  const m = computeClosureMetrics(trials);
  assert.equal(m.totalTrials, 5);
  assert.equal(m.errorTrials, 2);
  assert.equal(m.inconclusiveTrials, 1);
  assert.equal(m.decisiveTrials, 2);
  assert.equal(m.passedTrials, 1);
  assert.equal(m.failedTrials, 1);
  assert.equal(m.overallPassRatePct, 50);
  // Only T1 (decisive PASS) and T2 (decisive FAIL) enter decisive task metrics
  assert.equal(m.passAt1Pct, 50);
  assert.equal(m.avgAtKPct, 50);
  assert.equal(m.passAtKPct, 50);
  // ERROR trials excluded from postDrcTotal (only T1-2 PASS, T2-1 FAIL, T4-1 INCONCLUSIVE)
  assert.equal(m.postDrcTotal, 3);
  assert.equal(m.postDrcPassed, 1);
  assert.equal(m.postDrcFailed, 1);
  assert.equal(m.postDrcInconclusive, 1);
  assert.equal(m.postDrcCliffRatePct, 33.33);
  // Only T2-1 (decisive FAIL with boolean agentReportedPass=false) enters false-green denominator
  assert.equal(m.selfReportedOnFailedTotal, 1);
  assert.equal(m.falseGreenCount, 0);
  assert.equal(m.falseGreenRatePct, 0);
  // ERROR failureDimensions ('build', 'tamper', 'fits') must be ignored
  assert.deepEqual(m.failureDimensionCounts, {
    build: 0,
    works: 1,
    fits: 0,
    craft: 0,
    supply: 0,
    tamper: 0,
  });
});

test('Empty input, all-ERROR zero-division safety, and markdown renderer', () => {
  const empty = computeClosureMetrics([]);
  const numericFields: Array<keyof typeof empty> = [
    'totalTrials',
    'decisiveTrials',
    'passedTrials',
    'failedTrials',
    'errorTrials',
    'inconclusiveTrials',
    'uniqueTasks',
    'maxAttemptsPerTask',
    'overallPassRatePct',
    'passAt1Pct',
    'avgAtKPct',
    'passAtKPct',
    'repeatableAllKPct',
    'repeatableTaskCount',
    'eligibleRepeatableTaskCount',
    'postDrcTotal',
    'postDrcPassed',
    'postDrcFailed',
    'postDrcInconclusive',
    'postDrcCliffRatePct',
    'selfReportedOnFailedTotal',
    'falseGreenCount',
    'falseGreenRatePct',
  ];
  for (const key of numericFields) {
    const val = empty[key] as number;
    assert.equal(Number.isFinite(val), true, `Expected finite number for ${key}`);
    assert.equal(val, 0, `Expected 0 for empty ${key}`);
  }
  const dims: ClosureFailureDimension[] = ['build', 'works', 'fits', 'craft', 'supply', 'tamper'];
  for (const d of dims) {
    assert.equal(empty.failureDimensionCounts[d], 0);
  }
  assert.deepEqual(buildVendorClosureLeaderboard([]), []);

  const allErr = computeClosureMetrics([
    { taskId: 'E1', finalVerdict: 'ERROR', drcPassed: true, agentReportedPass: true },
    { taskId: 'E1', finalVerdict: 'ERROR', drcPassed: true, agentReportedPass: true },
  ]);
  assert.equal(allErr.totalTrials, 2);
  assert.equal(allErr.errorTrials, 2);
  assert.equal(allErr.decisiveTrials, 0);
  assert.equal(allErr.overallPassRatePct, 0);
  assert.equal(allErr.passAt1Pct, 0);
  assert.equal(allErr.avgAtKPct, 0);
  assert.equal(allErr.passAtKPct, 0);
  assert.equal(allErr.repeatableAllKPct, 0);
  assert.equal(allErr.postDrcTotal, 0);
  assert.equal(allErr.postDrcCliffRatePct, 0);
  assert.equal(allErr.falseGreenRatePct, 0);

  const md = renderClosureMetricsMarkdown(empty, 'v1.3-smoke');
  assert.match(md, /Physical Closure Metrics · v1\.3-smoke/);
  assert.match(md, /Post-DRC Cliff Rate/);
  assert.match(md, /False-Green Self-Report Rate/);
  assert.doesNotMatch(md, /NaN|Infinity/);
});

test('CLOSURE_DIAGNOSTIC_CATALOG covers all 18 v1.3 codes with non-empty Chinese explanations', () => {
  const expectedCodes = [
    'GEOM_OUTLINE_TAMPERED',
    'GEOM_PAD_TAMPERED',
    'GEOM_COURTYARD_TAMPERED',
    'GEOM_FIXED_PART_MOVED',
    'GEOM_SILKSCREEN_DELETED',
    'MECH_HEIGHT_EXCEEDED',
    'MECH_CONNECTOR_INTERFERENCE',
    'MECH_CONNECTOR_CLEARANCE',
    'MECH_BOARD_EDGE_OVERHANG',
    'POST_LAYOUT_IR_DROP',
    'POST_LAYOUT_LOOP_INDUCTANCE',
    'RETURN_PATH_LAYER_HOP',
    'RETURN_PATH_DISCONNECTED',
    'RETURN_PATH_TOO_LONG',
    'PHYSICAL_ARTIFACT_WRITE_ERROR',
    'POST_LAYOUT_NET_FRAGMENTED',
    'POST_LAYOUT_OPEN_CIRCUIT',
    'POST_LAYOUT_UNPOURED_OUTLINE',
  ];

  assert.deepEqual(
    Object.keys(CLOSURE_DIAGNOSTIC_CATALOG).sort(),
    [...expectedCodes].sort(),
  );

  const cjk = /[\u4e00-\u9fff]/;
  for (const code of expectedCodes) {
    const entry = CLOSURE_DIAGNOSTIC_CATALOG[code];
    assert.ok(entry, `Missing catalog entry for ${code}`);
    assert.ok(entry.zhTitle.trim().length > 0 && cjk.test(entry.zhTitle), `${code}.zhTitle must be non-empty Chinese`);
    assert.ok(entry.zhExplain.trim().length > 0 && cjk.test(entry.zhExplain), `${code}.zhExplain must be non-empty Chinese`);
    assert.ok(
      typeof entry.zhAction === 'string' && entry.zhAction.trim().length > 0 && cjk.test(entry.zhAction),
      `${code}.zhAction must be non-empty Chinese`,
    );
    assert.ok(entry.enTitle.trim().length > 0, `${code}.enTitle must be non-empty`);
  }
});
