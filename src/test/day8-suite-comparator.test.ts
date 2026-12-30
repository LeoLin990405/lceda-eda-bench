import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { TrialSummaryRecord } from '../core/types.js';
import {
  buildVendorCategoryHeatmap,
  listSuiteProfiles,
  resolveSuiteProfile,
} from '../eval/suite-profiles.js';
import {
  compareAgentRuns,
  renderAgentComparisonMarkdown,
  renderEvaluationBadgeSvg,
} from '../eval/run-comparator.js';
import { compareRunsFromDisk, runEvaluationSuite } from '../runners/suite-runner.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

function makeRecord(overrides: Partial<TrialSummaryRecord>): TrialSummaryRecord {
  return {
    runId: `run-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: '2026-12-30T06:00:00.000Z',
    vendor: 'TestVendor',
    model: 'test-model',
    agentKind: 'reference-harness',
    contextMode: 'managed',
    taskId: 'T2-555-prog-resistor',
    taskCategory: 'T2_CONTROLLED_ECO',
    verdict: 'PASS',
    score: 100,
    failureMode: 'NONE',
    totalDurationMs: 12000,
    inputTokens: 1000,
    outputTokens: 200,
    estimatedUsd: 0.001,
    turns: 2,
    toolCalls: 2,
    failedToolCalls: 0,
    constraintRetentionPct: 100,
    ledgerVerified: true,
    reproCommand: 'node dist/cli.js run-model --vendor test',
    ...overrides,
  };
}

test('Day8 Suite Profiles: all 5 named suites resolve cleanly and reference valid canonical tasks', () => {
  const suites = listSuiteProfiles();
  assert.equal(suites.length, 5);
  const validIds = new Set(TASK_REGISTRY.map((t) => t.id));
  for (const s of suites) {
    assert.ok(resolveSuiteProfile(s.id), `expected suite ${s.id} to resolve`);
    assert.ok(s.taskIds.length >= 3, `suite ${s.id} should contain >= 3 tasks`);
    for (const id of s.taskIds) {
      assert.ok(validIds.has(id), `suite ${s.id} references unknown task ${id}`);
    }
  }
});

test('Day8 Heatmap: aggregates Vendor x T1..T10 capability matrix, excludes raw runs, and isolates ERROR', () => {
  const records: TrialSummaryRecord[] = [
    makeRecord({ vendor: 'Alpha', taskId: 'T1-a', verdict: 'PASS' }),
    makeRecord({ vendor: 'Alpha', taskId: 'T2-a', verdict: 'PASS' }),
    makeRecord({ vendor: 'Alpha', taskId: 'T8-a', verdict: 'FAIL', score: 70 }),
    makeRecord({ vendor: 'Alpha', taskId: 'T1-raw', contextMode: 'raw', verdict: 'FAIL', score: 70 }),
    makeRecord({ vendor: 'Beta', taskId: 'T2-a', verdict: 'ERROR', score: 0 }),
  ];
  const hm = buildVendorCategoryHeatmap(records);
  assert.deepEqual(hm.categories, ['T1', 'T2', 'T8']);
  assert.equal(hm.rows.length, 2);
  assert.equal(hm.rows[0]?.vendor, 'Alpha');
  assert.equal(hm.rows[0]?.totalPass, 2);
  assert.equal(hm.rows[0]?.totalDecisive, 3);
  assert.equal(hm.rows[0]?.cells.T1?.passRatePct, 100);
  assert.equal(hm.rows[0]?.cells.T8?.passRatePct, 0);
  assert.equal(hm.rows[1]?.vendor, 'Beta');
  assert.equal(hm.rows[1]?.cells.T2?.errorCount, 1);
  assert.equal(hm.rows[1]?.cells.T2?.passRatePct, null);
});

test('Day8 Comparator: computes IMPROVED, REGRESSED, INFRA_ERROR, CI gate, Markdown, and SVG badge', () => {
  const base = [
    makeRecord({ taskId: 'T1-a', verdict: 'PASS', score: 100, inputTokens: 1000, outputTokens: 500 }),
    makeRecord({ taskId: 'T2-a', verdict: 'FAIL', score: 70, inputTokens: 1000, outputTokens: 500 }),
    makeRecord({ taskId: 'T8-a', verdict: 'PASS', score: 100, inputTokens: 1000, outputTokens: 500 }),
  ];
  const candImproved = [
    makeRecord({ taskId: 'T1-a', verdict: 'PASS', score: 100, inputTokens: 800, outputTokens: 300 }),
    makeRecord({ taskId: 'T2-a', verdict: 'PASS', score: 100, inputTokens: 800, outputTokens: 300 }),
    makeRecord({ taskId: 'T8-a', verdict: 'PASS', score: 100, inputTokens: 800, outputTokens: 300 }),
  ];
  const diffPass = compareAgentRuns(base, candImproved, { baselineLabel: 'v1', candidateLabel: 'v2' });
  assert.equal(diffPass.ciGate, 'PASS');
  assert.equal(diffPass.improvedCount, 1);
  assert.equal(diffPass.regressedCount, 0);
  assert.equal(diffPass.unchangedPassCount, 2);
  assert.ok(diffPass.deltaDecisivePassRatePct > 30);
  assert.ok((diffPass.deltaTokensPct ?? 0) < 0);

  const md = renderAgentComparisonMarkdown(diffPass);
  assert.ok(md.includes('PASS') && md.includes('IMPROVED') && md.includes('T2-a'));

  const candRegressed = [
    makeRecord({ taskId: 'T1-a', verdict: 'FAIL', score: 70 }),
    makeRecord({ taskId: 'T2-a', verdict: 'FAIL', score: 70 }),
    makeRecord({ taskId: 'T8-a', verdict: 'ERROR', score: 0 }),
  ];
  const diffReg = compareAgentRuns(base, candRegressed);
  assert.equal(diffReg.ciGate, 'REGRESSION');
  assert.equal(diffReg.regressedCount, 1);
  assert.equal(diffReg.infraErrorCount, 1);

  const svg = renderEvaluationBadgeSvg({ suiteId: 'smoke-3', passCount: 3, totalCount: 3 });
  assert.ok(svg.startsWith('<svg') && svg.includes('smoke-3 3/3 (100%)') && svg.includes('#1C7C54'));
});

test('Day8 Runner & MCP #16: compareRunsFromDisk, eda_compare_agent_runs, and eval-suite --resume work end-to-end', async () => {
  assert.equal(MCP_TOOLS.length, 16);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-day8-'));
  try {
    const runsDir = path.join(tmpDir, 'runs');
    const r1 = path.join(runsDir, 'base-t2');
    const r2 = path.join(runsDir, 'cand-t2');
    await mkdir(r1, { recursive: true });
    await mkdir(r2, { recursive: true });
    await writeFile(
      path.join(r1, 'trial-summary.json'),
      JSON.stringify(makeRecord({ vendor: 'Mistral AI', model: 'mistral:7b', taskId: 'T2-555-prog-resistor', verdict: 'FAIL', score: 70 })),
    );
    await writeFile(
      path.join(r2, 'trial-summary.json'),
      JSON.stringify(makeRecord({ vendor: 'Mistral AI', model: 'mistral-nemo:12b', taskId: 'T2-555-prog-resistor', verdict: 'PASS', score: 100 })),
    );

    const outMd = path.join(tmpDir, 'compare.md');
    const cmp = await compareRunsFromDisk({
      baseline: 'mistral:7b',
      candidate: 'mistral-nemo:12b',
      runsDir,
      outPath: outMd,
    });
    assert.equal(cmp.comparison.ciGate, 'PASS');
    assert.equal(cmp.comparison.improvedCount, 1);
    assert.ok((await readFile(outMd, 'utf8')).includes('IMPROVED'));

    const mcpRes = await executeMcpTool(
      'eda_compare_agent_runs',
      { baseline: 'mistral:7b', candidate: 'mistral-nemo:12b', runsDir },
      { repoRoot: tmpDir },
    );
    assert.ok(!mcpRes.isError);
    const parsedMcp = JSON.parse(mcpRes.content[0]!.text) as { comparison: { improvedCount: number } };
    assert.equal(parsedMcp.comparison.improvedCount, 1);

    // Test eval-suite --resume reusing pre-verified passing tasks without hitting any LLM/EDA
    const suiteDir = path.join(tmpDir, 'suite-smoke');
    const smoke = resolveSuiteProfile('smoke-3')!;
    for (const tid of smoke.taskIds) {
      const td = path.join(suiteDir, tid);
      await mkdir(td, { recursive: true });
      await writeFile(
        path.join(td, 'trial-summary.json'),
        JSON.stringify(makeRecord({ taskId: tid, verdict: 'PASS', score: 100, ledgerVerified: true })),
      );
    }
    const suiteRes = await runEvaluationSuite({
      suiteId: 'smoke-3',
      vendor: 'deepseek',
      outDir: suiteDir,
      repoRoot: process.cwd(),
      resume: true,
    });
    assert.equal(suiteRes.resumedCount, 3);
    assert.equal(suiteRes.passCount, 3);
    assert.equal(suiteRes.decisivePassRatePct, 100);
    assert.ok((await readFile(suiteRes.badgePath, 'utf8')).includes('smoke-3 3/3 (100%)'));
    assert.ok((await readFile(suiteRes.scorecardPath, 'utf8')).includes('#嘉立创EDA AI生态热身赛'));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
