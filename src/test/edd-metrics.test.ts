import assert from 'node:assert/strict';
import test from 'node:test';
import type { TrialSummaryRecord } from '../core/types.js';
import {
  buildVendorLeaderboard,
  computeEddConfusionMetrics,
  computeLatencyPercentiles,
  type EddLabeledTrial,
} from '../eval/edd-metrics.js';
import { renderEddScorecardMarkdown } from '../eval/scorecard.js';

test('INV-EDD-1 & INV-EDD-2: ERROR and INCONCLUSIVE never pollute TP/FP/TN/FN confusion matrix', () => {
  const trials: EddLabeledTrial[] = [
    { taskId: 'T1', expectedVerdict: 'PASS', actualVerdict: 'PASS', durationMs: 1000 },
    { taskId: 'T1', expectedVerdict: 'FAIL', actualVerdict: 'FAIL', durationMs: 1200 },
    { taskId: 'T2', expectedVerdict: 'PASS', actualVerdict: 'ERROR', durationMs: 500 },
    { taskId: 'T2', expectedVerdict: 'FAIL', actualVerdict: 'INCONCLUSIVE', durationMs: 600 },
  ];

  const m = computeEddConfusionMetrics(trials);
  assert.equal(m.total, 4);
  assert.equal(m.decisiveCount, 2);
  assert.equal(m.truePositive, 1);
  assert.equal(m.trueNegative, 1);
  assert.equal(m.falsePositive, 0);
  assert.equal(m.falseNegative, 0);
  assert.equal(m.fprPct, 0);
  assert.equal(m.fnrPct, 0);
  assert.equal(m.errorCount, 1);
  assert.equal(m.inconclusiveCount, 1);
  assert.equal(m.infraErrorRatePct, 25);
  assert.equal(m.abstentionRatePct, 25);
  // INV-EDD-4: non-zero error/abstention MUST fail calibration readiness
  assert.equal(m.calibrationReady, false);
});

test('INV-EDD-4: clean oracle suite passes calibrationReady gate and renders scorecard', () => {
  const clean: EddLabeledTrial[] = [
    { taskId: 'T1', expectedVerdict: 'PASS', actualVerdict: 'PASS', durationMs: 4200 },
    { taskId: 'T1', expectedVerdict: 'FAIL', actualVerdict: 'FAIL', durationMs: 5100 },
    { taskId: 'T2', expectedVerdict: 'PASS', actualVerdict: 'PASS', durationMs: 3900 },
    { taskId: 'T2', expectedVerdict: 'FAIL', actualVerdict: 'FAIL', durationMs: 6300 },
  ];
  const m = computeEddConfusionMetrics(clean);
  assert.equal(m.calibrationReady, true);
  assert.equal(m.fprPct, 0);
  assert.equal(m.fnrPct, 0);
  assert.equal(m.latencyP50Ms, 4200);
  assert.equal(m.latencyP95Ms, 6300);

  const md = renderEddScorecardMarkdown('oracle-v2', m);
  assert.match(md, /EDD Evaluation Scorecard/);
  assert.match(md, /CALIBRATION READY/);
});

test('INV-EDD-3: dual-denominator leaderboard exposes flaky APIs via endToEndPassRate without corrupting decisivePassRate', () => {
  const mk = (id: string, verdict: TrialSummaryRecord['verdict'], usd: number, ms: number): TrialSummaryRecord => ({
    runId: id,
    timestamp: '2026-12-23T10:00:00Z',
    vendor: 'FlakyVendor',
    model: 'flaky-1',
    agentKind: 'reference-harness',
    contextMode: 'managed',
    taskId: id,
    verdict,
    score: verdict === 'PASS' ? 100 : 0,
    failureMode: verdict === 'ERROR' ? 'INFRA_ERROR' : 'NONE',
    totalDurationMs: ms,
    inputTokens: 1000,
    outputTokens: 200,
    estimatedUsd: usd,
    turns: 1,
    toolCalls: 2,
    failedToolCalls: 0,
    constraintRetentionPct: verdict === 'PASS' ? 100 : null,
    ledgerVerified: true,
    reproCommand: 'node dist/cli.js',
  });

  const rows = buildVendorLeaderboard([
    mk('t1', 'PASS', 0.002, 1000),
    mk('t2', 'ERROR', 0, 500),
    mk('t3', 'ERROR', 0, 500),
    mk('t4', 'ERROR', 0, 500),
  ]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.decisiveCount, 1);
  assert.equal(rows[0]?.decisivePassRate, 100);
  assert.equal(rows[0]?.endToEndPassRate, 25);
  assert.equal(rows[0]?.infraErrorRatePct, 75);
  assert.equal(rows[0]?.usdPerVerifiedPass, 0.002);
  assert.deepEqual(computeLatencyPercentiles([100, 200, 300, 400, 500]), { p50: 300, p95: 500 });
});
