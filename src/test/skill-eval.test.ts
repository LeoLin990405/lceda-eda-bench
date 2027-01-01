import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compareSkillAbRuns,
  renderSkillAbMarkdown,
  synthesizeSkillPatchSuggestions,
  type SkillEvolutionReport,
  type SkillRunOutcome,
} from '../core/skill-eval.js';
import type { JudgeReport, LayerResult, Verdict } from '../core/types.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { runSkillAbBenchmark } from '../runners/skill-benchmark.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SKILL_META = {
  name: 'eda-bench-verify',
  path: 'skills/eda-bench-verify/SKILL.md',
  sha256: 'deadbeef0123456789abcdef',
};

function makeLayer(layer: LayerResult['layer'], verdict: Verdict, findings: LayerResult['findings'] = []): LayerResult {
  return { layer, verdict, summary: `${layer}=${verdict}`, durationMs: 25, metrics: {}, findings };
}

function makeOutcome(
  arm: 'baseline' | 'with-skill',
  verdict: Verdict,
  score: number,
  layers: LayerResult[],
  extra?: Partial<SkillRunOutcome>,
): SkillRunOutcome {
  return { arm, verdict, score, durationMs: arm === 'baseline' ? 12000 : 10500, layers, ...extra };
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
    totalDurationMs: 120,
    layers,
    artifacts: {},
  };
}

test('compareSkillAbRuns classifies SKILL_IMPROVED, SKILL_NEUTRAL, SKILL_REGRESSED, and isolates INFRA_ERROR (INV-NDD-2)', () => {
  const passLayers = [
    makeLayer('L1_FORMAT', 'PASS'),
    makeLayer('L2_CONSISTENCY_LAYOUT', 'PASS'),
    makeLayer('L3_DRC', 'PASS'),
    makeLayer('L4_TOPOLOGY_BOM', 'PASS'),
    makeLayer('L5_EVIDENCE', 'PASS'),
  ];
  const failL3L4Layers = [
    makeLayer('L1_FORMAT', 'PASS'),
    makeLayer('L2_CONSISTENCY_LAYOUT', 'PASS'),
    makeLayer('L3_DRC', 'FAIL', [{ severity: 'error', code: 'PCB_DRC', message: 'Clearance < 0.15mm', location: 'U1' }]),
    makeLayer('L4_TOPOLOGY_BOM', 'FAIL', [{ severity: 'error', code: 'LCSC_OOS', message: 'C12345 out of stock', location: 'R1' }]),
    makeLayer('L5_EVIDENCE', 'PASS'),
  ];

  const improved = compareSkillAbRuns(
    makeOutcome('baseline', 'FAIL', 45, failL3L4Layers),
    makeOutcome('with-skill', 'PASS', 100, passLayers),
    SKILL_META,
  );
  assert.equal(improved.verdict, 'SKILL_IMPROVED');
  assert.equal(improved.scoreDelta, 55);
  assert.equal(improved.durationDeltaMs, -1500);
  assert.deepEqual(improved.layersFixed, ['L3_DRC', 'L4_TOPOLOGY_BOM']);
  assert.deepEqual(improved.layersRegressed, []);
  assert.deepEqual(improved.findingsResolved, ['LCSC_OOS', 'PCB_DRC']);
  assert.deepEqual(improved.findingsIntroduced, []);

  const neutral = compareSkillAbRuns(
    makeOutcome('baseline', 'PASS', 100, passLayers),
    makeOutcome('with-skill', 'PASS', 100, passLayers),
    SKILL_META,
  );
  assert.equal(neutral.verdict, 'SKILL_NEUTRAL');
  assert.equal(neutral.scoreDelta, 0);

  const regressed = compareSkillAbRuns(
    makeOutcome('baseline', 'PASS', 100, passLayers),
    makeOutcome('with-skill', 'FAIL', 45, failL3L4Layers),
    SKILL_META,
  );
  assert.equal(regressed.verdict, 'SKILL_REGRESSED');
  assert.equal(regressed.scoreDelta, -55);
  assert.deepEqual(regressed.layersRegressed, ['L3_DRC', 'L4_TOPOLOGY_BOM']);
  assert.deepEqual(regressed.findingsIntroduced, ['LCSC_OOS', 'PCB_DRC']);

  // INV-NDD-2: ERROR / INCONCLUSIVE on either arm MUST be isolated as INFRA_ERROR
  const infraBaselineErr = compareSkillAbRuns(
    makeOutcome('baseline', 'ERROR', 0, [makeLayer('L1_FORMAT', 'ERROR')]),
    makeOutcome('with-skill', 'PASS', 100, passLayers),
    SKILL_META,
  );
  assert.equal(infraBaselineErr.verdict, 'INFRA_ERROR');

  const infraSkillInconclusive = compareSkillAbRuns(
    makeOutcome('baseline', 'PASS', 100, passLayers),
    makeOutcome('with-skill', 'INCONCLUSIVE', 50, [makeLayer('L5_EVIDENCE', 'INCONCLUSIVE')]),
    SKILL_META,
  );
  assert.equal(infraSkillInconclusive.verdict, 'INFRA_ERROR');

  // L1 FAIL short-circuiting L2-L4 to INCONCLUSIVE still yields decisive FAIL -> PASS = SKILL_IMPROVED
  const l1FailShortCircuit = [
    makeLayer('L1_FORMAT', 'FAIL', [{ severity: 'error', code: 'L1_FORMAT', message: 'Invalid JSONL' }]),
    makeLayer('L2_CONSISTENCY_LAYOUT', 'INCONCLUSIVE'),
    makeLayer('L3_DRC', 'INCONCLUSIVE'),
    makeLayer('L4_TOPOLOGY_BOM', 'INCONCLUSIVE'),
    makeLayer('L5_EVIDENCE', 'PASS'),
  ];
  const l1Fixed = compareSkillAbRuns(
    makeOutcome('baseline', 'FAIL', 33, l1FailShortCircuit),
    makeOutcome('with-skill', 'PASS', 100, passLayers),
    SKILL_META,
  );
  assert.equal(l1Fixed.verdict, 'SKILL_IMPROVED');
  assert.deepEqual(l1Fixed.layersFixed, ['L1_FORMAT']);
});

test('synthesizeSkillPatchSuggestions maps all L1-L5 failure codes, sorts by evidence count, and deduplicates covered rules', () => {
  const failures = [
    { taskId: 'T7-a', layer: 'L4_TOPOLOGY_BOM', code: 'DFM_DRILL_TOO_SMALL', message: 'Drill 0.10mm < 0.15mm', location: 'Drill.DRL' },
    { taskId: 'T7-b', layer: 'L4_TOPOLOGY_BOM', code: 'DFM_DRILL_TOO_SMALL', message: 'Via drill 0.12mm < 0.15mm', location: 'Via2' },
    { taskId: 'T7-c', layer: 'L4_TOPOLOGY_BOM', code: 'DFM_DRILL_TOO_SMALL', message: 'Pad drill 0.11mm < 0.15mm', location: 'J1' },
    { taskId: 'T6-a', layer: 'L3_DRC', code: 'PCB_RATLINE', message: '2 unrouted ratlines', location: 'PCB1.epcb2' },
    { taskId: 'T6-b', layer: 'L3_DRC', code: 'PCB_UNROUTED_RATLINES', message: '1 unrouted ratline', location: 'PCB2.epcb2' },
    { taskId: 'T1-a', layer: 'L1_FORMAT', code: 'L1_FORMAT', message: 'Malformed record', location: 'Sheet1.esch2' },
    { taskId: 'T6-c', layer: 'L3_DRC', code: 'PCB_DRC', message: 'Clearance violation', location: 'U1' },
    { taskId: 'T8-a', layer: 'L4_TOPOLOGY_BOM', code: 'L4_SIM_I2C', message: 'I2C rise time 420ns > 300ns', location: 'R3' },
    { taskId: 'T10-a', layer: 'L4_TOPOLOGY_BOM', code: 'LCSC_NOTFOUND', message: 'C9999999 not found', location: 'U3' },
    { taskId: 'T10-b', layer: 'L4_TOPOLOGY_BOM', code: 'LCSC_OOS', message: 'C99999 stock=0', location: 'U2' },
    { taskId: 'T10-c', layer: 'L4_TOPOLOGY_BOM', code: 'LCSC_PKG_MISMATCH', message: 'R0603 vs 0805', location: 'R2' },
    { taskId: 'T5-a', layer: 'L4_TOPOLOGY_BOM', code: 'DECISION_VIOLATION', message: 'Modified locked R1', location: 'R1' },
    { taskId: 'T7-d', layer: 'L4_TOPOLOGY_BOM', code: 'DFM_PNP_OUT_OF_BOUNDS', message: 'U5 outside outline', location: 'pick-and-place.csv' },
    { taskId: 'T7-e', layer: 'L4_TOPOLOGY_BOM', code: 'FAB_DNP_IN_PNP', message: 'DNP part R9 exported in PnP', location: 'R9' },
    { taskId: 'T10-d', layer: 'L4_TOPOLOGY_BOM', code: 'BOM_CAP_DERATING', message: '6.3V cap on 5V rail', location: 'C4' },
    { taskId: 'T9-a', layer: 'L4_TOPOLOGY_BOM', code: 'PIN_CONTRACT_MISMATCH', message: 'PA9 net mismatch', location: 'U1.PA9' },
    { taskId: 'T10-e', layer: 'L4_TOPOLOGY_BOM', code: 'PCB_PI_NARROW_POWER_RAIL', message: 'VCC width 0.18mm < 0.30mm', location: 'VCC' },
  ];

  const existingSkill = [
    '# Custom Hardware Skill',
    '- Check live inventory to eliminate LCSC_OOS assembly blockers.',
    '- [SKILL-RULE-DECISION-VIOLATION] Never touch locked parts.',
  ].join('\n');

  const firstPass = synthesizeSkillPatchSuggestions(failures, existingSkill);
  assert.equal(firstPass.suggestions.length, 12);
  assert.ok(!firstPass.suggestions.some((s) => s.code === 'LCSC_OOS'));
  assert.ok(!firstPass.suggestions.some((s) => s.code === 'DECISION_VIOLATION'));

  assert.equal(firstPass.suggestions[0]?.code, 'DFM_DRILL_TOO_SMALL');
  assert.equal(firstPass.suggestions[0]?.evidenceCount, 3);
  assert.equal(firstPass.suggestions[1]?.code, 'PCB_RATLINE');
  assert.equal(firstPass.suggestions[1]?.evidenceCount, 2);
  assert.deepEqual(firstPass.suggestions[1]?.matchedCodes, ['PCB_RATLINE', 'PCB_UNROUTED_RATLINES']);

  for (const expectedMarker of [
    'SKILL-RULE-L1-FORMAT',
    'SKILL-RULE-PCB-DRC',
    'SKILL-RULE-PCB-RATLINE',
    'SKILL-RULE-L4-SIM-I2C',
    'SKILL-RULE-LCSC-NOTFOUND',
    'SKILL-RULE-LCSC-PKG-MISMATCH',
    'SKILL-RULE-DFM-PNP-BOUNDS',
    'SKILL-RULE-DFM-DRILL-MIN',
    'SKILL-RULE-FAB-DNP-PNP',
    'SKILL-RULE-BOM-DERATING',
    'SKILL-RULE-PIN-CONTRACT',
    'SKILL-RULE-PCB-PI-RAIL',
  ]) {
    assert.ok(firstPass.patchMarkdown.includes(expectedMarker), `Missing marker ${expectedMarker}`);
  }

  // Idempotence: applying the generated patch eliminates all pending suggestions
  const secondPass = synthesizeSkillPatchSuggestions(failures, `${existingSkill}\n\n${firstPass.patchMarkdown}`);
  assert.equal(secondPass.suggestions.length, 0);

  const cmp = compareSkillAbRuns(
    makeOutcome('baseline', 'FAIL', 40, [makeLayer('L4_TOPOLOGY_BOM', 'FAIL')]),
    makeOutcome('with-skill', 'PASS', 100, [makeLayer('L4_TOPOLOGY_BOM', 'PASS')]),
    SKILL_META,
  );
  const fullReport: SkillEvolutionReport = {
    schemaVersion: 'eda-bench.skill-eval/v1',
    timestamp: '2027-01-01T00:00:00.000Z',
    projectPath: '/mock/board.eprj3',
    agentId: 'claude',
    comparison: cmp,
    suggestions: firstPass.suggestions,
    patchMarkdown: firstPass.patchMarkdown,
  };
  const md = renderSkillAbMarkdown(fullReport);
  assert.ok(md.includes('## A/B Scorecard'));
  assert.ok(md.includes('## Layer Diff (L1–L5)'));
  assert.ok(md.includes('## Verifier-Guided Skill Patch'));
  assert.ok(md.includes('SKILL_IMPROVED'));
});

test('runSkillAbBenchmark runs isolated baseline vs with-skill sandboxes, writes all 3 artifacts, and cleans up sandboxes', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'eda-skill-bench-test-'));
  const prevSandboxRoot = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmpRoot, 'sandboxes');

  try {
    const projectDir = path.join(tmpRoot, 'demo-board');
    await mkdir(path.join(projectDir, 'sch'), { recursive: true });
    const projectPath = path.join(projectDir, 'DemoBoard.eprj3');
    await writeFile(projectPath, JSON.stringify({ name: 'DemoBoard' }), 'utf8');
    await writeFile(path.join(projectDir, 'sch', 'Sheet1.esch2'), '["DOCTYPE","SCH","1.1"]\n', 'utf8');

    const skillDir = path.join(tmpRoot, 'my-skill');
    await mkdir(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, 'SKILL.md');
    await writeFile(
      skillPath,
      ['---', 'name: hardware-qa-skill', '---', '# Hardware QA Skill', '- Always run `eda_verify_bom` to prevent LCSC_OOS failures.'].join('\n'),
      'utf8',
    );

    const outDir = path.join(tmpRoot, 'out');
    const capturedCwds: Record<string, string> = {};
    const capturedPrompts: Record<string, string> = {};
    let withSkillInstalledExists = false;
    let baselineInstalledExists = false;

    const result = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath,
      skillPath,
      agentId: 'claude',
      includePcb: true,
      verifyLcsc: true,
      outDir,
      customExecutor: async (ctx) => {
        capturedCwds[ctx.arm] = ctx.cwd;
        capturedPrompts[ctx.arm] = ctx.prompt;
        const exists = await access(path.join(ctx.cwd, '.agents', 'skills', 'target', 'SKILL.md')).then(() => true, () => false);
        if (ctx.arm === 'with-skill') withSkillInstalledExists = exists;
        else baselineInstalledExists = exists;
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({
            result: ctx.arm === 'with-skill' ? 'Fixed LCSC_OOS using skill rules.' : 'Attempted baseline edit.',
            usage: { input_tokens: 800, output_tokens: 200 },
          }),
          stderr: '',
          durationMs: ctx.arm === 'with-skill' ? 900 : 1100,
        };
      },
      customJudge: async ({ arm, eprj3Path }) => {
        if (arm === 'baseline') {
          return makeJudgeReport(eprj3Path, 'FAIL', 45, [
            makeLayer('L1_FORMAT', 'PASS'),
            makeLayer('L2_CONSISTENCY_LAYOUT', 'PASS'),
            makeLayer('L3_DRC', 'FAIL', [{ severity: 'error', code: 'PCB_DRC', message: 'Trace clearance violation' }]),
            makeLayer('L4_TOPOLOGY_BOM', 'FAIL', [
              { severity: 'error', code: 'LCSC_OOS', message: 'C11111 out of stock', location: 'R1' },
              { severity: 'error', code: 'DFM_DRILL_TOO_SMALL', message: 'Drill 0.10mm < 0.15mm', location: 'Drill.DRL' },
            ]),
            makeLayer('L5_EVIDENCE', 'PASS'),
          ]);
        }
        return makeJudgeReport(eprj3Path, 'FAIL', 70, [
          makeLayer('L1_FORMAT', 'PASS'),
          makeLayer('L2_CONSISTENCY_LAYOUT', 'PASS'),
          makeLayer('L3_DRC', 'PASS'),
          makeLayer('L4_TOPOLOGY_BOM', 'FAIL', [
            { severity: 'error', code: 'DFM_DRILL_TOO_SMALL', message: 'Drill 0.10mm < 0.15mm', location: 'Drill.DRL' },
          ]),
          makeLayer('L5_EVIDENCE', 'PASS'),
        ]);
      },
    });

    assert.ok(capturedCwds.baseline && capturedCwds['with-skill']);
    assert.notEqual(capturedCwds.baseline, capturedCwds['with-skill']);
    assert.ok(!capturedCwds.baseline.startsWith(projectDir));
    assert.ok(!capturedCwds['with-skill'].startsWith(projectDir));
    assert.equal(baselineInstalledExists, false);
    assert.equal(withSkillInstalledExists, true);
    assert.ok(!capturedPrompts.baseline?.includes('# Hardware QA Skill'));
    assert.ok(capturedPrompts['with-skill']?.includes('# Hardware QA Skill'));

    assert.equal(await access(capturedCwds.baseline).then(() => true, () => false), false);
    assert.equal(await access(capturedCwds['with-skill']).then(() => true, () => false), false);

    assert.equal(result.report.comparison.skill.name, 'hardware-qa-skill');
    assert.equal(result.report.comparison.skill.sha256?.length, 64);
    assert.equal(result.report.comparison.verdict, 'SKILL_IMPROVED');
    assert.equal(result.report.comparison.scoreDelta, 25);
    assert.deepEqual(result.report.comparison.layersFixed, ['L3_DRC']);
    assert.deepEqual(result.report.comparison.findingsResolved, ['LCSC_OOS', 'PCB_DRC']);
    assert.equal(result.report.suggestions.length, 1);
    assert.equal(result.report.suggestions[0]?.code, 'DFM_DRILL_TOO_SMALL');

    const parsedJson = JSON.parse(await readFile(result.reportJsonPath, 'utf8')) as SkillEvolutionReport;
    assert.equal(parsedJson.schemaVersion, 'eda-bench.skill-eval/v1');
    assert.equal(parsedJson.comparison.verdict, 'SKILL_IMPROVED');

    const mdRaw = await readFile(result.reportMdPath, 'utf8');
    assert.ok(mdRaw.includes('hardware-qa-skill') && mdRaw.includes('SKILL_IMPROVED') && mdRaw.includes('DFM_DRILL_TOO_SMALL'));

    const patchRaw = await readFile(result.suggestedPatchPath, 'utf8');
    assert.ok(patchRaw.includes('SKILL-RULE-DFM-DRILL-MIN') && !patchRaw.includes('SKILL-RULE-LCSC-OOS'));

    // Also verify timeout isolation (INV-NDD-2) end-to-end
    const outDirTimeout = path.join(tmpRoot, 'out-timeout');
    const timeoutRes = await runSkillAbBenchmark({
      repoRoot: REPO_ROOT,
      projectPath: projectDir,
      skillPath,
      customCommand: 'echo mock',
      outDir: outDirTimeout,
      customExecutor: async (ctx) => ({
        exitCode: ctx.arm === 'baseline' ? 124 : 0,
        timedOut: ctx.arm === 'baseline',
        stdout: '',
        stderr: '',
        durationMs: 500,
      }),
      customJudge: async ({ eprj3Path }) =>
        makeJudgeReport(eprj3Path, 'PASS', 100, [makeLayer('L1_FORMAT', 'PASS')]),
    });
    assert.equal(timeoutRes.report.agentId, 'custom');
    assert.equal(timeoutRes.report.comparison.verdict, 'INFRA_ERROR');

    // Verify MCP #18 eda_eval_skill (both patch-synthesis mode and A/B benchmark mode)
    assert.equal(MCP_TOOLS.length, 18);
    assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_eval_skill'));

    const synthRes = await executeMcpTool(
      'eda_eval_skill',
      {
        failures: [
          { layer: 'L4_TOPOLOGY_BOM', code: 'LCSC_OOS', message: 'C11111 out of stock', location: 'R1' },
          { layer: 'L4_TOPOLOGY_BOM', code: 'DFM_DRILL_TOO_SMALL', message: 'Drill 0.10mm < 0.15mm', location: 'Drill.DRL' },
        ],
        skillPath,
      },
      { repoRoot: REPO_ROOT },
    );
    assert.ok(!synthRes.isError);
    const synthPayload = JSON.parse(synthRes.content[0]!.text) as {
      mode: string;
      suggestions: Array<{ code: string }>;
      patchMarkdown: string;
    };
    assert.equal(synthPayload.mode, 'synthesize-patch');
    assert.equal(synthPayload.suggestions.length, 1);
    assert.equal(synthPayload.suggestions[0]?.code, 'DFM_DRILL_TOO_SMALL');
    assert.ok(synthPayload.patchMarkdown.includes('SKILL-RULE-DFM-DRILL-MIN'));

    const mcpAbRes = await executeMcpTool(
      'eda_eval_skill',
      {
        projectPath,
        skillPath,
        agentId: 'codex',
        outDir: path.join(tmpRoot, 'out-mcp-ab'),
      },
      {
        repoRoot: REPO_ROOT,
        skillCustomExecutor: async () => ({ exitCode: 0, timedOut: false, stdout: '{}', stderr: '', durationMs: 250 }),
        skillCustomJudge: async ({ arm, eprj3Path }) =>
          arm === 'baseline'
            ? makeJudgeReport(eprj3Path, 'FAIL', 60, [makeLayer('L4_TOPOLOGY_BOM', 'FAIL', [{ severity: 'error', code: 'L4_SIM_I2C', message: 'slow' }])])
            : makeJudgeReport(eprj3Path, 'PASS', 100, [makeLayer('L4_TOPOLOGY_BOM', 'PASS')]),
      },
    );
    assert.ok(!mcpAbRes.isError);
    const mcpAbPayload = JSON.parse(mcpAbRes.content[0]!.text) as {
      mode: string;
      report: SkillEvolutionReport;
    };
    assert.equal(mcpAbPayload.mode, 'ab-benchmark');
    assert.equal(mcpAbPayload.report.comparison.verdict, 'SKILL_IMPROVED');
  } finally {
    if (prevSandboxRoot === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandboxRoot;
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
