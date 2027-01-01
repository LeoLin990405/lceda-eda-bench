import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareSkillAbRuns, type SkillRunOutcome } from '../core/skill-eval.js';
import type { EdaDriverPort, JudgeReport, LayerResult, TrialSummaryRecord, Verdict } from '../core/types.js';
import {
  buildVendorLeaderboard,
  computeEddConfusionMetrics,
  type EddLabeledTrial,
} from '../eval/edd-metrics.js';
import { resolveSuiteProfile } from '../eval/suite-profiles.js';
import { collectOracleLabeledTrials } from '../report/collector.js';
import { runByoAgent } from '../runners/byo-agent.js';
import { runSkillAbBenchmark } from '../runners/skill-benchmark.js';
import { runEvaluationSuite } from '../runners/suite-runner.js';
import { findTask } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeLayer(layer: LayerResult['layer'], verdict: Verdict, findings: LayerResult['findings'] = []): LayerResult {
  return { layer, verdict, summary: `${layer}=${verdict}`, durationMs: 10, metrics: {}, findings };
}

function makeJudgeReport(eprj3Path: string, verdict: Verdict, score: number, layers: LayerResult[]): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: `mock-judge-${verdict}`,
    timestamp: '2027-01-01T00:00:00.000Z',
    taskId: null,
    projectPath: eprj3Path,
    cliVersion: 'mock-4.1',
    verdict,
    score,
    totalDurationMs: 25,
    layers,
    artifacts: {},
  };
}

function makeBadFormatDriver(): EdaDriverPort {
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return {
        ok: true,
        value: {
          ok: false,
          summary: { error: 1, warning: 0, info: 0 },
          problems: [{ severity: 'error', code: 'JSON_SYNTAX', message: 'fixture format error' }],
        },
      };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      throw new Error('should not invoke when L1 format failed');
    },
    async withHeadlessSession() {
      throw new Error('should not open headless session when L1 format failed');
    },
  };
}

function makeCleanPassDriver(): EdaDriverPort {
  const netlistText = JSON.stringify({
    version: '2.0.0',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '5.1k', FootprintName: 'R0603' },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'CC1' },
          '2': { number: '2', name: '2', net: 'GND' },
        },
      },
    },
  });
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return {
        ok: true,
        value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] },
      };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async withHeadlessSession(_p, fn) {
      return fn('mock-session');
    },
    async invokeCode<T>() {
      return {
        ok: true,
        value: {
          projectUuid: 'demo',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 1, overlaps: [] },
          drcViolations: [],
          exportErrors: {},
          netlistText,
          bomCsvText: 'Quantity,Designator,Value\n1,R1,5.1k\n',
          pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ/0AAAAASUVORK5CYII=',
        } as T,
      };
    },
  };
}

// ============================================================================
// BUG-AUD-10: calibrationReady MUST use raw integer counts, never rounded pct
// ============================================================================

test('BUG-AUD-10: 20,002 trials with 1 FP, 1 FN, 1 ERROR, or 1 INCONCLUSIVE MUST yield calibrationReady=false even when rounded pct=0', () => {
  const mk = (expectedVerdict: 'PASS' | 'FAIL', actualVerdict: Verdict): EddLabeledTrial => ({
    taskId: 'T-large',
    expectedVerdict,
    actualVerdict,
    durationMs: 10,
  });

  // 1) 1 FP out of 20,001 clean PASS -> fprPct rounds to 0, yet fp=1 MUST block calibrationReady
  const with1Fp: EddLabeledTrial[] = [
    ...Array.from({ length: 20_000 }, () => mk('PASS', 'PASS')),
    mk('PASS', 'FAIL'),
    mk('FAIL', 'FAIL'),
  ];
  const mFp = computeEddConfusionMetrics(with1Fp);
  assert.equal(mFp.total, 20_002);
  assert.equal(mFp.falsePositive, 1);
  assert.equal(mFp.fprPct, 0);
  assert.equal(mFp.calibrationReady, false);

  // 2) 1 FN out of 20,001 fault FAIL -> fnrPct rounds to 0, yet fn=1 MUST block calibrationReady
  const with1Fn: EddLabeledTrial[] = [
    ...Array.from({ length: 20_000 }, () => mk('FAIL', 'FAIL')),
    mk('FAIL', 'PASS'),
    mk('PASS', 'PASS'),
  ];
  const mFn = computeEddConfusionMetrics(with1Fn);
  assert.equal(mFn.total, 20_002);
  assert.equal(mFn.falseNegative, 1);
  assert.equal(mFn.fnrPct, 0);
  assert.equal(mFn.calibrationReady, false);

  // 3) 1 ERROR out of 20,002 -> infraErrorRatePct rounds to 0, yet errorCount=1 MUST block calibrationReady
  const with1Err: EddLabeledTrial[] = [
    ...Array.from({ length: 20_000 }, () => mk('PASS', 'PASS')),
    mk('PASS', 'ERROR'),
    mk('FAIL', 'FAIL'),
  ];
  const mErr = computeEddConfusionMetrics(with1Err);
  assert.equal(mErr.total, 20_002);
  assert.equal(mErr.errorCount, 1);
  assert.equal(mErr.infraErrorRatePct, 0);
  assert.equal(mErr.calibrationReady, false);

  // 4) 1 INCONCLUSIVE out of 20,002 -> abstentionRatePct rounds to 0, yet inconclusiveCount=1 MUST block calibrationReady
  const with1Inc: EddLabeledTrial[] = [
    ...Array.from({ length: 20_000 }, () => mk('FAIL', 'FAIL')),
    mk('FAIL', 'INCONCLUSIVE'),
    mk('PASS', 'PASS'),
  ];
  const mInc = computeEddConfusionMetrics(with1Inc);
  assert.equal(mInc.total, 20_002);
  assert.equal(mInc.inconclusiveCount, 1);
  assert.equal(mInc.abstentionRatePct, 0);
  assert.equal(mInc.calibrationReady, false);

  // 5) Clean boundaries: 0 and 1 decisive -> false; 2 clean and 20,002 clean -> true
  assert.equal(computeEddConfusionMetrics([]).calibrationReady, false);
  assert.equal(computeEddConfusionMetrics([mk('PASS', 'PASS')]).calibrationReady, false);
  assert.equal(computeEddConfusionMetrics([mk('PASS', 'PASS'), mk('FAIL', 'FAIL')]).calibrationReady, true);
  const allClean: EddLabeledTrial[] = [
    ...Array.from({ length: 10_001 }, () => mk('PASS', 'PASS')),
    ...Array.from({ length: 10_001 }, () => mk('FAIL', 'FAIL')),
  ];
  assert.equal(computeEddConfusionMetrics(allClean).calibrationReady, true);
});

// ============================================================================
// BUG-AUD-11: Unreadable / truncated / invalid Oracle reports MUST NOT be dropped
// ============================================================================

test('BUG-AUD-11: collectOracleLabeledTrials records truncated, empty, and invalid-verdict oracle reports as ERROR and blocks calibrationReady', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-audit-b11-'));
  try {
    // Valid 2-trial subset + non-Oracle directory should pass cleanly
    const validDir = path.join(tmpDir, 'valid-subset');
    await mkdir(path.join(validDir, 'x', 'golden'), { recursive: true });
    await mkdir(path.join(validDir, 'x', 'fault'), { recursive: true });
    await mkdir(path.join(validDir, 'non-oracle'), { recursive: true });
    await writeFile(path.join(validDir, 'x', 'golden', 'report.json'), JSON.stringify({ verdict: 'PASS', totalDurationMs: 12 }));
    await writeFile(path.join(validDir, 'x', 'fault', 'report.json'), JSON.stringify({ verdict: 'FAIL', totalDurationMs: 15 }));
    await writeFile(path.join(validDir, 'non-oracle', 'report.json'), '{"verdict":');

    const cleanTrials = await collectOracleLabeledTrials(validDir);
    assert.equal(cleanTrials.length, 2);
    const cleanMetrics = computeEddConfusionMetrics(cleanTrials);
    assert.equal(cleanMetrics.total, 2);
    assert.equal(cleanMetrics.errorCount, 0);
    assert.equal(cleanMetrics.calibrationReady, true);

    // Add truncated JSON oracle report (exact audit repro: x/golden PASS, x/fault FAIL, y/golden truncated)
    const truncatedDir = path.join(tmpDir, 'truncated-suite');
    await mkdir(path.join(truncatedDir, 'x', 'golden'), { recursive: true });
    await mkdir(path.join(truncatedDir, 'x', 'fault'), { recursive: true });
    await mkdir(path.join(truncatedDir, 'y', 'golden'), { recursive: true });
    await writeFile(path.join(truncatedDir, 'x', 'golden', 'report.json'), JSON.stringify({ verdict: 'PASS', totalDurationMs: 1 }));
    await writeFile(path.join(truncatedDir, 'x', 'fault', 'report.json'), JSON.stringify({ verdict: 'FAIL', totalDurationMs: 1 }));
    await writeFile(path.join(truncatedDir, 'y', 'golden', 'report.json'), '{"verdict":');

    const truncTrials = await collectOracleLabeledTrials(truncatedDir);
    assert.equal(truncTrials.length, 3);
    const badTrial = truncTrials.find((t) => t.taskId === 'y');
    assert.ok(badTrial, 'Expected unreadable oracle report y/golden/report.json to be recorded');
    assert.equal(badTrial.expectedVerdict, 'PASS');
    assert.equal(badTrial.actualVerdict, 'ERROR');
    assert.equal(badTrial.durationMs, 0);
    assert.equal(badTrial.sourcePath, 'y/golden/report.json');
    assert.ok(badTrial.readError && badTrial.readError.includes('y/golden/report.json'));

    const truncMetrics = computeEddConfusionMetrics(truncTrials);
    assert.equal(truncMetrics.total, 3);
    assert.equal(truncMetrics.decisiveCount, 2);
    assert.equal(truncMetrics.errorCount, 1);
    assert.equal(truncMetrics.calibrationReady, false);
    assert.deepEqual(truncMetrics.unreadablePaths, ['y/golden/report.json']);

    // Verify CLI `edd-eval` exits non-zero on truncated oracle report
    const cli = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'dist', 'cli.js'), 'edd-eval', '--runs-dir', truncatedDir],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(cli.status, 1, `Expected CLI edd-eval to exit 1 when an oracle report is unreadable; stderr=${cli.stderr}`);
    const cliJson = JSON.parse(cli.stdout) as { total: number; errorCount: number; calibrationReady: boolean; unreadablePaths?: string[] };
    assert.equal(cliJson.total, 3);
    assert.equal(cliJson.errorCount, 1);
    assert.equal(cliJson.calibrationReady, false);
    assert.deepEqual(cliJson.unreadablePaths, ['y/golden/report.json']);

    // Empty file + invalid verdict string + missing verdict object
    const badKindsDir = path.join(tmpDir, 'bad-kinds');
    await mkdir(path.join(badKindsDir, 'a', 'golden'), { recursive: true });
    await mkdir(path.join(badKindsDir, 'a', 'fault'), { recursive: true });
    await mkdir(path.join(badKindsDir, 'empty', 'fault'), { recursive: true });
    await mkdir(path.join(badKindsDir, 'invalid', 'golden'), { recursive: true });
    await mkdir(path.join(badKindsDir, 'missing', 'fault'), { recursive: true });
    await writeFile(path.join(badKindsDir, 'a', 'golden', 'report.json'), JSON.stringify({ verdict: 'PASS', totalDurationMs: 5 }));
    await writeFile(path.join(badKindsDir, 'a', 'fault', 'report.json'), JSON.stringify({ verdict: 'FAIL', totalDurationMs: 5 }));
    await writeFile(path.join(badKindsDir, 'empty', 'fault', 'report.json'), '');
    await writeFile(path.join(badKindsDir, 'invalid', 'golden', 'report.json'), JSON.stringify({ verdict: 'MAYBE', totalDurationMs: 9 }));
    await writeFile(path.join(badKindsDir, 'missing', 'fault', 'report.json'), JSON.stringify({ score: 100 }));

    const badKindTrials = await collectOracleLabeledTrials(badKindsDir);
    assert.equal(badKindTrials.length, 5);
    const badKindMetrics = computeEddConfusionMetrics(badKindTrials);
    assert.equal(badKindMetrics.total, 5);
    assert.equal(badKindMetrics.decisiveCount, 2);
    assert.equal(badKindMetrics.errorCount, 3);
    assert.equal(badKindMetrics.calibrationReady, false);
    assert.equal(badKindMetrics.unreadablePaths?.length, 3);
  } finally {
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

// ============================================================================
// BUG-AUD-15: BYO agent timeout / spawn error isolated as ERROR (never FAIL)
// ============================================================================

test('BUG-AUD-15: BYO timeout and spawn error set verdict=ERROR with explicit failureMode, while normal exit 1 keeps design FAIL, and suite-runner isolates ERROR', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-audit-b15-'));
  const prevSandboxRoot = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmpDir, 'sandboxes');

  try {
    const task = findTask('T1-555-broken-cc1')!;
    const fixtureDir = path.join(REPO_ROOT, 'fixtures', task.fixtureName);
    const badDriver = makeBadFormatDriver();
    const cleanDriver = makeCleanPassDriver();

    const sleepCmd = `"${process.execPath}" -e "setTimeout(()=>{}, 5000)"`;
    const isNotFoundExit = (code: number): boolean =>
      code === 127 || (process.platform === 'win32' && (code === 1 || code === 9009));

    // 1) Timeout + bad board -> summary ERROR / INFRA_AGENT_TIMEOUT; diagnostic report remains FAIL
    const timeoutBad = await runByoAgent({
      task,
      fixtureDir,
      outDir: path.join(tmpDir, 'byo-timeout-bad'),
      agentName: 'dummy-byo',
      modelLabel: 'local',
      injectFault: true,
      command: sleepCmd,
      timeoutMs: 120,
      driver: badDriver,
    });
    assert.equal(timeoutBad.timedOut, true);
    assert.notEqual(timeoutBad.agentExitCode, 1, 'Timeout must not collapse into exit code 1');
    assert.equal(timeoutBad.agentExitCode, 124);
    assert.equal(timeoutBad.report.verdict, 'FAIL', 'Diagnostic board report should remain FAIL');
    assert.equal(timeoutBad.summary.verdict, 'ERROR');
    assert.equal(timeoutBad.summary.score, 0);
    assert.equal(timeoutBad.summary.failureMode, 'INFRA_AGENT_TIMEOUT');
    assert.equal(timeoutBad.summary.ledgerVerified, true);
    const timeoutLedger = await readFile(path.join(tmpDir, 'byo-timeout-bad', 'events.jsonl'), 'utf8');
    assert.ok(timeoutLedger.includes('"RUN_ERROR"') && timeoutLedger.includes('"INFRA_AGENT_TIMEOUT"'));

    // 2) Timeout + good board -> STILL ERROR / INFRA_AGENT_TIMEOUT (never coerced to PASS)
    const simpleCleanTask = {
      ...task,
      faultInjection: undefined,
      assertions: { requiredDesignators: ['R1'], connections: [], noShorts: [], bomConstraints: [] },
    };
    const timeoutGood = await runByoAgent({
      task: simpleCleanTask,
      fixtureDir,
      outDir: path.join(tmpDir, 'byo-timeout-good'),
      agentName: 'dummy-byo',
      modelLabel: 'local',
      injectFault: false,
      command: sleepCmd,
      timeoutMs: 120,
      driver: cleanDriver,
    });
    assert.equal(timeoutGood.timedOut, true);
    assert.equal(timeoutGood.report.verdict, 'PASS', 'Diagnostic board report should remain PASS');
    assert.equal(timeoutGood.summary.verdict, 'ERROR');
    assert.equal(timeoutGood.summary.score, 0);
    assert.equal(timeoutGood.summary.failureMode, 'INFRA_AGENT_TIMEOUT');

    // 3) Spawn error (nonexistent command / exit 127) -> ERROR / INFRA_AGENT_SPAWN_ERROR
    const spawnFail = await runByoAgent({
      task,
      fixtureDir,
      outDir: path.join(tmpDir, 'byo-spawn-err'),
      agentName: 'dummy-byo',
      modelLabel: 'local',
      injectFault: true,
      command: 'eda-bench-nonexistent-byo-cmd-07893f8',
      timeoutMs: 5000,
      driver: badDriver,
    });
    assert.equal(spawnFail.timedOut, false);
    assert.ok(spawnFail.spawnError && spawnFail.spawnError.length > 0);
    assert.ok(isNotFoundExit(spawnFail.agentExitCode), `Expected not-found exit code, got ${spawnFail.agentExitCode}`);
    assert.equal(spawnFail.summary.verdict, 'ERROR');
    assert.equal(spawnFail.summary.score, 0);
    assert.equal(spawnFail.summary.failureMode, 'INFRA_AGENT_SPAWN_ERROR');

    // 4) Normal exit 1 + bad board -> STILL decisive design FAIL (NOT infra error!)
    const normalExit1 = await runByoAgent({
      task,
      fixtureDir,
      outDir: path.join(tmpDir, 'byo-exit-1'),
      agentName: 'dummy-byo',
      modelLabel: 'local',
      injectFault: true,
      command: 'exit 1',
      timeoutMs: 5000,
      driver: badDriver,
    });
    assert.equal(normalExit1.timedOut, false);
    assert.equal(normalExit1.spawnError, undefined);
    assert.equal(normalExit1.agentExitCode, 1);
    assert.equal(normalExit1.summary.verdict, 'FAIL');
    assert.equal(normalExit1.summary.failureMode, 'FORMAT_CORRUPTION');

    // 5) suite-runner + leaderboard dual-denominator isolation:
    // Seed 1 resumed PASS task + 2 timed-out BYO tasks in smoke-3 -> decisivePassRate=100%, endToEndPassRate=33.3%
    const suiteDir = path.join(tmpDir, 'suite-byo');
    const smoke = resolveSuiteProfile('smoke-3')!;
    const firstTaskId = smoke.taskIds[0]!;
    const seededRecord: TrialSummaryRecord = {
      runId: 'seeded-pass',
      timestamp: '2027-01-01T00:00:00.000Z',
      vendor: 'dummy-byo',
      model: 'local',
      agentKind: 'byo-agent',
      contextMode: 'managed',
      taskId: firstTaskId,
      verdict: 'PASS',
      score: 100,
      failureMode: 'NONE',
      totalDurationMs: 100,
      inputTokens: 100,
      outputTokens: 20,
      estimatedUsd: 0,
      turns: 1,
      toolCalls: 1,
      failedToolCalls: 0,
      constraintRetentionPct: 100,
      ledgerVerified: true,
      reproCommand: 'node dist/cli.js run-byo',
    };
    await mkdir(path.join(suiteDir, firstTaskId), { recursive: true });
    await writeFile(path.join(suiteDir, firstTaskId, 'trial-summary.json'), JSON.stringify(seededRecord));

    const suiteRes = await runEvaluationSuite({
      suiteId: 'smoke-3',
      outDir: suiteDir,
      repoRoot: REPO_ROOT,
      byoCmd: sleepCmd,
      byoName: 'dummy-byo',
      model: 'local',
      resume: true,
      timeoutMs: 120,
      driver: badDriver,
    });
    assert.equal(suiteRes.tasksTotal, 3);
    assert.equal(suiteRes.passCount, 1);
    assert.equal(suiteRes.failCount, 0, 'Timed-out BYO tasks MUST NOT count as decisive FAIL');
    assert.equal(suiteRes.errorCount, 2);
    assert.equal(suiteRes.decisiveCount, 1);
    assert.equal(suiteRes.decisivePassRatePct, 100);
    assert.equal(suiteRes.endToEndPassRatePct, 33.3);

    const lbRows = buildVendorLeaderboard(suiteRes.records);
    assert.equal(lbRows.length, 1);
    assert.equal(lbRows[0]?.decisiveCount, 1);
    assert.equal(lbRows[0]?.decisivePassRate, 100);
    assert.equal(lbRows[0]?.endToEndPassRate, 33.3);
    assert.equal(lbRows[0]?.errorCount, 2);
    assert.equal(lbRows[0]?.failureCounts.INFRA_AGENT_TIMEOUT, 2);
  } finally {
    if (prevSandboxRoot === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandboxRoot;
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

// ============================================================================
// BUG-AUD-16: Skill A/B spawn errors & timeouts MUST yield INFRA_ERROR (never SKILL_NEUTRAL)
// ============================================================================

test('BUG-AUD-16: compareSkillAbRuns and runSkillAbBenchmark isolate exitCode=127, spawn errors, and timeouts as INFRA_ERROR with zero synthesized patch rules', async () => {
  const passLayers = [makeLayer('L1_FORMAT', 'PASS'), makeLayer('L4_TOPOLOGY_BOM', 'PASS')];
  const failLayers = [
    makeLayer('L1_FORMAT', 'PASS'),
    makeLayer('L3_DRC', 'FAIL', [{ severity: 'error', code: 'PCB_DRC', message: 'Clearance < 0.15mm' }]),
  ];
  const meta = { name: 'eda-bench-verify', path: 'skills/eda-bench-verify/SKILL.md' };
  const mkArm = (arm: 'baseline' | 'with-skill', extra: Partial<SkillRunOutcome> = {}): SkillRunOutcome => ({
    arm,
    verdict: 'PASS',
    score: 100,
    durationMs: 100,
    layers: passLayers,
    ...extra,
  });

  // Pure compareSkillAbRuns: even if arm verdict was erroneously left as PASS, exitCode 127 / timedOut / infraError -> INFRA_ERROR
  assert.equal(compareSkillAbRuns(mkArm('baseline', { exitCode: 127 }), mkArm('with-skill', { exitCode: 127 }), meta).verdict, 'INFRA_ERROR');
  assert.equal(compareSkillAbRuns(mkArm('baseline', { exitCode: 127 }), mkArm('with-skill', { exitCode: 0 }), meta).verdict, 'INFRA_ERROR');
  assert.equal(compareSkillAbRuns(mkArm('baseline', { exitCode: 0 }), mkArm('with-skill', { timedOut: true }), meta).verdict, 'INFRA_ERROR');
  assert.equal(compareSkillAbRuns(mkArm('baseline', { infraError: 'SPAWN_ENOENT: missing binary' }), mkArm('with-skill'), meta).verdict, 'INFRA_ERROR');
  assert.equal(compareSkillAbRuns(mkArm('baseline', { exitCode: 0 }), mkArm('with-skill', { exitCode: 0 }), meta).verdict, 'SKILL_NEUTRAL');

  // End-to-end runSkillAbBenchmark tests
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-audit-b16-'));
  const prevSandboxRoot = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmpDir, 'sandboxes');

  try {
    const projectDir = path.join(tmpDir, 'demo-board');
    await mkdir(path.join(projectDir, 'sch'), { recursive: true });
    const projectPath = path.join(projectDir, 'DemoBoard.eprj3');
    await writeFile(projectPath, JSON.stringify({ name: 'DemoBoard' }), 'utf8');
    await writeFile(path.join(projectDir, 'sch', 'Sheet1.esch2'), '["DOCTYPE","SCH","1.1"]\n', 'utf8');

    const skillPath = path.join(tmpDir, 'SKILL.md');
    await writeFile(skillPath, '# Empty Skill\n- Be careful.\n', 'utf8');

    // 1) Both arms absent command (exact audit repro: --custom-cmd eda-bench-nonexistent-task-07893f8)
    const isNotFoundExit16 = (code: number | undefined): boolean =>
      code === 127 || (process.platform === 'win32' && (code === 1 || code === 9009));
    const absentBoth = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath,
      skillPath,
      customCommand: 'eda-bench-nonexistent-task-07893f8',
      outDir: path.join(tmpDir, 'out-absent-both'),
      customJudge: async ({ eprj3Path }) => makeJudgeReport(eprj3Path, 'PASS', 100, passLayers),
    });
    assert.ok(isNotFoundExit16(absentBoth.report.comparison.baseline.exitCode));
    assert.ok(isNotFoundExit16(absentBoth.report.comparison.withSkill.exitCode));
    assert.equal(absentBoth.report.comparison.baseline.verdict, 'ERROR');
    assert.equal(absentBoth.report.comparison.withSkill.verdict, 'ERROR');
    assert.ok(absentBoth.report.comparison.baseline.infraError);
    assert.ok(absentBoth.report.comparison.withSkill.infraError);
    assert.equal(absentBoth.report.comparison.verdict, 'INFRA_ERROR');
    assert.equal(absentBoth.report.suggestions.length, 0);

    // 2) Only baseline fails to launch (exit 127) while with-skill runs on a FAIL board -> INFRA_ERROR and NO misleading patch rules!
    const oneArmFail = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath,
      skillPath,
      customCommand: 'mock-cmd',
      outDir: path.join(tmpDir, 'out-one-arm-fail'),
      customExecutor: async (ctx) =>
        ctx.arm === 'baseline'
          ? { exitCode: 127, timedOut: false, stdout: '', stderr: '/bin/sh: mock-cmd: command not found', durationMs: 10 }
          : { exitCode: 0, timedOut: false, stdout: 'done', stderr: '', durationMs: 20 },
      customJudge: async ({ eprj3Path }) => makeJudgeReport(eprj3Path, 'FAIL', 45, failLayers),
    });
    assert.equal(oneArmFail.report.comparison.baseline.verdict, 'ERROR');
    assert.equal(oneArmFail.report.comparison.withSkill.verdict, 'FAIL');
    assert.equal(oneArmFail.report.comparison.verdict, 'INFRA_ERROR');
    assert.equal(
      oneArmFail.report.suggestions.length,
      0,
      'Must NOT synthesize patch suggestions when comparison verdict is INFRA_ERROR',
    );
    const patchMd = await readFile(oneArmFail.suggestedPatchPath, 'utf8');
    assert.ok(patchMd.includes('INFRA_ERROR'));

    // 3) Real shell command timeout via defaultExecuteAgent
    const sleepCmd16 = `"${process.execPath}" -e "setTimeout(()=>{}, 5000)"`;
    const timedOutBoth = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath,
      skillPath,
      customCommand: sleepCmd16,
      timeoutMs: 120,
      outDir: path.join(tmpDir, 'out-timeout-both'),
      customJudge: async ({ eprj3Path }) => makeJudgeReport(eprj3Path, 'FAIL', 45, failLayers),
    });
    assert.equal(timedOutBoth.report.comparison.baseline.timedOut, true);
    assert.equal(timedOutBoth.report.comparison.withSkill.timedOut, true);
    assert.equal(timedOutBoth.report.comparison.baseline.verdict, 'ERROR');
    assert.equal(timedOutBoth.report.comparison.withSkill.verdict, 'ERROR');
    assert.equal(timedOutBoth.report.comparison.verdict, 'INFRA_ERROR');
    assert.equal(timedOutBoth.report.suggestions.length, 0);

    // 4) Direct non-shell spawn ENOENT (native agent binary absent from PATH)
    const emptyBinDir = path.join(tmpDir, 'empty-bin');
    await mkdir(emptyBinDir, { recursive: true });
    const prevPath = process.env.PATH;
    process.env.PATH = emptyBinDir;
    let enoentNative;
    try {
      enoentNative = await runSkillAbBenchmark({
        repoRoot: REPO_ROOT,
        projectPath,
        skillPath,
        agentId: 'claude',
        outDir: path.join(tmpDir, 'out-enoent-native'),
        customJudge: async ({ eprj3Path }) => makeJudgeReport(eprj3Path, 'PASS', 100, passLayers),
      });
    } finally {
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    }
    assert.equal(enoentNative.report.comparison.baseline.exitCode, 127);
    assert.equal(enoentNative.report.comparison.baseline.verdict, 'ERROR');
    assert.ok(enoentNative.report.comparison.baseline.infraError?.includes('ENOENT'));
    assert.equal(enoentNative.report.comparison.withSkill.verdict, 'ERROR');
    assert.equal(enoentNative.report.comparison.verdict, 'INFRA_ERROR');
    assert.equal(enoentNative.report.suggestions.length, 0);

    // 5) Control: both arms launch and exit cleanly with tied PASS -> SKILL_NEUTRAL
    const validTie = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath,
      skillPath,
      customCommand: `"${process.execPath}" -e "process.exit(0)"`,
      outDir: path.join(tmpDir, 'out-valid-tie'),
      customJudge: async ({ eprj3Path }) => makeJudgeReport(eprj3Path, 'PASS', 100, passLayers),
    });
    assert.equal(validTie.report.comparison.baseline.exitCode, 0);
    assert.equal(validTie.report.comparison.withSkill.exitCode, 0);
    assert.equal(validTie.report.comparison.baseline.verdict, 'PASS');
    assert.equal(validTie.report.comparison.withSkill.verdict, 'PASS');
    assert.equal(validTie.report.comparison.verdict, 'SKILL_NEUTRAL');
  } finally {
    if (prevSandboxRoot === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandboxRoot;
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
