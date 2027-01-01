import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeEddConfusionMetrics, type EddLabeledTrial } from '../eval/edd-metrics.js';
import { aggregateVerdict, computeDeterministicScore } from '../core/verdict.js';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { decideRepairLoopStep } from '../core/repair-loop.js';
import { parseFormalCertificateJson } from '../eval/scorecard-parser.js';
import type { JudgeReport, LayerId, LayerResult, Verdict } from '../core/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const ALL_LAYERS: LayerId[] = [
  'L1_FORMAT',
  'L2_CONSISTENCY_LAYOUT',
  'L3_DRC',
  'L4_TOPOLOGY_BOM',
  'L5_EVIDENCE',
];

function makeLayer(layer: LayerId, verdict: Verdict, errCode?: string): LayerResult {
  return {
    layer,
    verdict,
    summary: verdict,
    durationMs: 1,
    metrics: {},
    findings: errCode ? [{ severity: 'error', code: errCode, message: errCode }] : [],
  };
}

function makeReport(score: number, verdict: Verdict, errCode?: string): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: `audit-w2-${score}`,
    taskId: 'T_AUDIT_W2_FORMAL',
    timestamp: '2027-01-01T00:00:00Z',
    projectPath: '/tmp/sample.eprj3',
    cliVersion: '4.1.148',
    verdict,
    score,
    totalDurationMs: 50,
    layers: [makeLayer('L4_TOPOLOGY_BOM', verdict, errCode)],
    artifacts: { reportJsonPath: '', reportMdPath: '' },
  };
}

function evalLeanSnippet(leanSnippet: string): string[] {
  const env = {
    ...process.env,
    PATH: `${process.env.HOME ?? ''}/.elan/bin:${process.env.PATH ?? ''}`,
  };
  const proc = spawnSync('lake', ['env', 'lean', '--stdin'], {
    cwd: path.join(REPO_ROOT, 'formal', 'lean'),
    env,
    input: leanSnippet,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(
    proc.status,
    0,
    `lake env lean failed (status=${proc.status}): ${proc.stderr || proc.stdout}`,
  );
  return proc.stdout
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

test('BUG-AUD-29: Lean 4 stepConfusion matches TS computeEddConfusionMetrics defect-detection positive class cell-by-cell', async () => {
  const trial = (expectedVerdict: 'PASS' | 'FAIL', actualVerdict: Verdict): EddLabeledTrial => ({
    taskId: 'T-CELL',
    expectedVerdict,
    actualVerdict,
    durationMs: 10,
  });

  // Exact cell-by-cell verification for FF, PF, PP, FP, ERROR, INCONCLUSIVE
  const cases: Array<['PASS' | 'FAIL', Verdict, [number, number, number, number, number, number]]> = [
    ['FAIL', 'FAIL', [1, 0, 0, 0, 0, 0]], // TP = Fault Caught
    ['PASS', 'FAIL', [0, 1, 0, 0, 0, 0]], // FP = False Alarm
    ['PASS', 'PASS', [0, 0, 1, 0, 0, 0]], // TN = Clean Passed
    ['FAIL', 'PASS', [0, 0, 0, 1, 0, 0]], // FN = Missed Defect
    ['FAIL', 'ERROR', [0, 0, 0, 0, 1, 0]], // Isolated ERROR
    ['PASS', 'INCONCLUSIVE', [0, 0, 0, 0, 0, 1]], // Isolated INCONCLUSIVE
  ];

  for (const [exp, act, expectedVec] of cases) {
    const m = computeEddConfusionMetrics([trial(exp, act)]);
    assert.deepEqual(
      [m.truePositive, m.falsePositive, m.trueNegative, m.falseNegative, m.errorCount, m.inconclusiveCount],
      expectedVec,
      `Expected (${exp}, ${act}) -> ${JSON.stringify(expectedVec)}`,
    );
  }

  // Verify Lean 4 spec locks exact defect-detection positive class & zero sorry
  const leanSrc = await readFile(
    path.join(REPO_ROOT, 'formal', 'lean', 'EdaBenchFormal', 'JudgeAxioms.lean'),
    'utf8',
  );
  assert.doesNotMatch(leanSrc, /\bsorry\b/, 'JudgeAxioms.lean must have zero sorry');
  assert.match(
    leanSrc,
    /\|\s*Verdict\.FAIL\s*=>[\s\S]*?\|\s*ExpectedVerdict\.FAIL\s*=>\s*\{\s*c\s+with\s+tp\s*:=\s*c\.tp\s*\+\s*1\s*\}[\s\S]*?\|\s*ExpectedVerdict\.PASS\s*=>\s*\{\s*c\s+with\s+fp\s*:=\s*c\.fp\s*\+\s*1\s*\}/,
    'Lean stepConfusion must map (FAIL, FAIL) -> tp+1 and (PASS, FAIL) -> fp+1',
  );
  assert.match(
    leanSrc,
    /\|\s*Verdict\.PASS\s*=>[\s\S]*?\|\s*ExpectedVerdict\.PASS\s*=>\s*\{\s*c\s+with\s+tn\s*:=\s*c\.tn\s*\+\s*1\s*\}[\s\S]*?\|\s*ExpectedVerdict\.FAIL\s*=>\s*\{\s*c\s+with\s+fn\s*:=\s*c\.fn\s*\+\s*1\s*\}/,
    'Lean stepConfusion must map (PASS, PASS) -> tn+1 and (FAIL, PASS) -> fn+1',
  );
  assert.match(
    leanSrc,
    /theorem\s+confusion_positive_class_exact/,
    'Lean must include machine-checked confusion_positive_class_exact theorem',
  );

  if (process.env.EDA_BENCH_LIVE_FORMAL === '1') {
    const lines = evalLeanSnippet([
      'import EdaBenchFormal.JudgeAxioms',
      'open EdaBenchFormal',
      'def cell (e : ExpectedVerdict) (v : Verdict) :=',
      '  let c := stepConfusion {} ⟨e, v⟩',
      '  (c.tp, c.fp, c.tn, c.fn)',
      '#eval [cell .FAIL .FAIL, cell .PASS .FAIL, cell .PASS .PASS, cell .FAIL .PASS]',
    ].join('\n'));
    assert.equal(lines[0], '[(1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)]');
  }
});

test('BUG-AUD-30: Lean 4 layerWeight & half-up singleLayerPoints match TS computeDeterministicScore vectors exactly', async () => {
  const passVec = ALL_LAYERS.map((l) => computeDeterministicScore([makeLayer(l, 'PASS')]));
  const incVec = ALL_LAYERS.map((l) => computeDeterministicScore([makeLayer(l, 'INCONCLUSIVE')]));
  const failVec = ALL_LAYERS.map((l) => computeDeterministicScore([makeLayer(l, 'FAIL')]));
  const errVec = ALL_LAYERS.map((l) => computeDeterministicScore([makeLayer(l, 'ERROR')]));

  assert.deepEqual(passVec, [20, 15, 25, 30, 10]);
  assert.deepEqual(incVec, [10, 8, 13, 15, 5]);
  assert.deepEqual(failVec, [0, 0, 0, 0, 0]);
  assert.deepEqual(errVec, [0, 0, 0, 0, 0]);

  assert.equal(computeDeterministicScore(ALL_LAYERS.map((l) => makeLayer(l, 'PASS'))), 100);
  assert.equal(computeDeterministicScore(ALL_LAYERS.map((l) => makeLayer(l, 'INCONCLUSIVE'))), 51);

  // Deduplication + worst-case precedence + order invariance
  const dup = [
    makeLayer('L2_CONSISTENCY_LAYOUT', 'PASS'),
    makeLayer('L2_CONSISTENCY_LAYOUT', 'INCONCLUSIVE'),
    makeLayer('L3_DRC', 'INCONCLUSIVE'),
    makeLayer('L4_TOPOLOGY_BOM', 'PASS'),
    makeLayer('L4_TOPOLOGY_BOM', 'FAIL'),
  ];
  assert.equal(aggregateVerdict(dup), 'FAIL');
  assert.equal(computeDeterministicScore(dup), 8 + 13);
  assert.equal(computeDeterministicScore([...dup].reverse()), 8 + 13);

  // Verify Lean 4 spec locks exact weights [20,15,25,30,10], half-up (layerWeight id + 1) / 2, and theorem
  const leanSrc = await readFile(
    path.join(REPO_ROOT, 'formal', 'lean', 'EdaBenchFormal', 'JudgeAxioms.lean'),
    'utf8',
  );
  assert.match(leanSrc, /LayerId\.L1_FORMAT\s*=>\s*20/);
  assert.match(leanSrc, /LayerId\.L2_CONSISTENCY_LAYOUT\s*=>\s*15/);
  assert.match(leanSrc, /LayerId\.L3_DRC\s*=>\s*25/);
  assert.match(leanSrc, /LayerId\.L4_TOPOLOGY_BOM\s*=>\s*30/);
  assert.match(leanSrc, /LayerId\.L5_EVIDENCE\s*=>\s*10/);
  assert.match(leanSrc, /\(layerWeight\s+id\s*\+\s*1\)\s*\/\s*2/);
  assert.match(leanSrc, /theorem\s+layer_points_exact_vectors/);

  if (process.env.EDA_BENCH_LIVE_FORMAL === '1') {
    const lines = evalLeanSnippet([
      'import EdaBenchFormal.JudgeAxioms',
      'open EdaBenchFormal',
      '#eval allLayers.map (fun l => singleLayerPoints l [(l, .PASS)])',
      '#eval allLayers.map (fun l => singleLayerPoints l [(l, .INCONCLUSIVE)])',
    ].join('\n'));
    assert.equal(lines[0], '[20, 15, 25, 30, 10]');
    assert.equal(lines[1], '[10, 8, 13, 15, 5]');
  }
});

test('BUG-AUD-31: TLA+ & Quint diffGateVerdict + NoRegressionPromotion match TS FAIL 45 -> FAIL 70 REGRESSION rollback', async () => {
  // Exact audit counterexample: OLD error replaced by NEW error, score increases 45 -> 70, 0 immutable drift
  const baseRep = makeReport(45, 'FAIL', 'OLD');
  const candRep = makeReport(70, 'FAIL', 'NEW');
  const diff = computeHardwareDiff({
    baseLabel: 'Base',
    headLabel: 'Head',
    baseReport: baseRep,
    headReport: candRep,
    baseNetlist: null,
    headNetlist: null,
  });
  assert.equal(diff.gateVerdict, 'REGRESSION');
  assert.equal(diff.immutableViolations.length, 0);
  assert.equal(diff.scoreDelta, 25);

  const step = decideRepairLoopStep({
    attempt: 1,
    maxAttempts: 3,
    baselineReport: baseRep,
    candidateReport: candRep,
    diff,
  });
  assert.equal(step.action, 'ROLLBACK_AND_RETRY');

  // Even a PASS 100 candidate with diffGateVerdict = REGRESSION & 0 immutable drift MUST roll back
  const passCand = makeReport(100, 'PASS');
  const regPassStep = decideRepairLoopStep({
    attempt: 1,
    maxAttempts: 3,
    baselineReport: baseRep,
    candidateReport: passCand,
    diff: { ...diff, headVerdict: 'PASS', headScore: 100, scoreDelta: 55, gateVerdict: 'REGRESSION', newFindings: [] },
  });
  assert.equal(regPassStep.action, 'ROLLBACK_AND_RETRY');

  // ERROR diff gate MUST abort cleanly
  const errStep = decideRepairLoopStep({
    attempt: 1,
    maxAttempts: 3,
    baselineReport: baseRep,
    candidateReport: candRep,
    diff: { ...diff, gateVerdict: 'ERROR' },
  });
  assert.equal(errStep.action, 'ABORT_INFRA_ERROR');

  // Genuine IMPROVED candidate (OLD resolved, 0 new errors, 0 drift) promotes checkpoint
  const improvedCand = makeReport(70, 'FAIL');
  const diffImp = computeHardwareDiff({
    baseLabel: 'Base',
    headLabel: 'Head',
    baseReport: baseRep,
    headReport: improvedCand,
  });
  assert.equal(diffImp.gateVerdict, 'IMPROVED');
  const impStep = decideRepairLoopStep({
    attempt: 1,
    maxAttempts: 3,
    baselineReport: baseRep,
    candidateReport: improvedCand,
    diff: diffImp,
  });
  assert.equal(impStep.action, 'ACCEPT_AND_CONTINUE');

  // Verify TLA+ spec, TLA+ cfg, and Quint spec all explicitly model diffGateVerdict & NoRegressionPromotion
  const [tlaSrc, tlaCfg, quintSrc, certRaw] = await Promise.all([
    readFile(path.join(REPO_ROOT, 'formal', 'tla', 'ConductorRepair.tla'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'formal', 'tla', 'ConductorRepair.cfg'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'formal', 'quint', 'conductor_repair.qnt'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'reports', 'formal-verification-certificate.json'), 'utf8'),
  ]);

  assert.match(tlaSrc, /DiffGates\s*==\s*\{"IMPROVED",\s*"NEUTRAL",\s*"REGRESSION",\s*"ERROR"\}/);
  assert.match(tlaSrc, /EvaluateAndClose\(candVerdict,\s*candScore,\s*hasDrift,\s*diffGateVerdict\)/);
  assert.match(tlaSrc, /NoRegressionPromotion\s*==/);
  assert.match(tlaCfg, /\bNoRegressionPromotion\b/);

  assert.match(quintSrc, /type\s+DiffGate\s*=\s*str/);
  assert.match(quintSrc, /diffGateVerdict:\s*DiffGate/);
  assert.match(quintSrc, /val\s+NoRegressionPromotion\s*=/);
  assert.match(quintSrc, /allSafetyInvariants\s*=[\s\S]*?NoRegressionPromotion/);

  // Verify regenerated certificate passed all 5 engines and includes NoRegressionPromotion
  const cert = parseFormalCertificateJson(certRaw);
  assert.ok(cert, 'reports/formal-verification-certificate.json must parse');
  assert.equal(cert.allPassed, true);
  assert.equal(cert.summary.enginesPassed, 5);
  assert.equal(cert.summary.leanSorryCount, 0);
  const tlcEngine = cert.engines.find((e) => e.id === 'tla-tlc');
  const quintEngine = cert.engines.find((e) => e.id === 'quint');
  assert.ok(tlcEngine?.invariants.some((inv) => inv.includes('NoRegressionPromotion')));
  assert.ok(quintEngine?.invariants.some((inv) => inv.includes('NoRegressionPromotion')));
});
