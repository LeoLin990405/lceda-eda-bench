import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildDualMcpClosedLoopPrompt } from '../core/dual-mcp.js';
import { DIAGNOSTIC_CODE_CATALOG } from '../core/error-catalog.js';
import { CLOSURE_DIAGNOSTIC_CATALOG } from '../core/error-catalog-closure.js';
import { explainDiagnosticEntry, renderExplainedDiagnosticHtml } from '../core/error-explainer.js';
import { buildDeterministicFixPlan } from '../core/fix-planner.js';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import { auditProject } from '../runners/project-auditor.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const FIXTURE_4L = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub');

const MOCK_NETLIST_4L = JSON.stringify({
  version: '2.0.0',
  projectId: 'v13-closure-4l',
  components: {
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-3.3', 'Supplier Part': 'C6186', FootprintName: 'SOT-223' },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
        '3': { number: '3', name: 'VIN', net: 'VBUS_5V' },
      },
    },
    c1: {
      props: { Designator: 'C1', Value: '10uF 25V', 'Supplier Part': 'C15850', FootprintName: 'C0805' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
    j1: {
      props: { Designator: 'J1', Value: 'USB-C', 'Supplier Part': 'C165948', FootprintName: 'USB-C-SMD' },
      pinInfoMap: {
        '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
        '2': { number: '2', name: 'GND', net: 'GND' },
      },
    },
  },
});

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      env: process.env,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === 'number' ? e.code : 2,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

function makePassReport(runId: string): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId,
    timestamp: '2026-12-31T00:00:00.000Z',
    taskId: null,
    projectPath: '/tmp/v13.eprj3',
    cliVersion: '4.1.128-mock',
    verdict: 'PASS',
    score: 100,
    totalDurationMs: 250,
    layers: [
      { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L3_DRC', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: { pcbDrcErrorCount: 0, pcbRatlineCount: 0 }, findings: [] },
      { layer: 'L4_TOPOLOGY_BOM', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: { pcbMissingFootprints: 0 }, findings: [] },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
    ],
    artifacts: {},
  };
}

function createMockDriver(): EdaDriverPort {
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      return {
        ok: true,
        value: {
          projectUuid: 'v13-closure-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 3, overlaps: [] },
          drcViolations: [],
          netlistText: MOCK_NETLIST_4L,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,U1,AMS1117-3.3,C6186\n1,C1,10uF 25V,C15850\n',
          pngBase64: Buffer.from('mock-png').toString('base64'),
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('v13-sid');
      try {
        return await fn('v13-sid');
      } finally {
        await hooks?.onClose?.('v13-sid', true);
      }
    },
  };
}

function shrinkC0805Pads(rawEpcb2: string): string {
  const mutated = rawEpcb2.replace(
    /"defaultPad":\{"padType":"RECT","width":55\.512,"height":53\.15,"radius":0\}/g,
    '"defaultPad":{"padType":"RECT","width":40,"height":40,"radius":0}',
  );
  assert.notEqual(mutated, rawEpcb2, 'Expected C0805 defaultPad dimensions to be mutated');
  return mutated;
}

test('v1.3 integration: computeHardwareDiff & runDiffJudge catch silent pad-shrink tamper as REGRESSION', async () => {
  const epcb2Raw = await readFile(path.join(FIXTURE_4L, 'pcb', 'PCB1.epcb2'), 'utf8');
  const basePcb = parseEpcb2Geometry(epcb2Raw);
  const tamperedPcb = parseEpcb2Geometry(shrinkC0805Pads(epcb2Raw));

  // 1. Pure computeHardwareDiff: both PASS reports, yet pad shrink forces REGRESSION
  const diffTamper = computeHardwareDiff({
    baseLabel: 'base-4l',
    headLabel: 'tampered-4l',
    baseReport: makePassReport('base'),
    headReport: makePassReport('head'),
    basePcb,
    headPcb: tamperedPcb,
    lockFixedConnectors: true,
  });
  assert.equal(diffTamper.gateVerdict, 'REGRESSION');
  assert.ok(diffTamper.geometryTamper);
  assert.equal(diffTamper.geometryTamper.passed, false);
  assert.ok(diffTamper.geometryTamper.tamperCount >= 1);
  assert.ok(diffTamper.geometryTamper.tamperedDesignators.includes('C1'));
  assert.ok(diffTamper.geometryTamper.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'C1'));
  assert.ok(diffTamper.gateReasons.some((r) => r.includes('Protected geometry tampered')));

  // Clean identical PCB passes unchanged
  const diffClean = computeHardwareDiff({
    baseLabel: 'base-4l',
    headLabel: 'clean-4l',
    baseReport: makePassReport('base'),
    headReport: makePassReport('head'),
    basePcb,
    headPcb: basePcb,
    lockFixedConnectors: true,
  });
  assert.equal(diffClean.gateVerdict, 'PASS_UNCHANGED');
  assert.equal(diffClean.geometryTamper?.passed, true);
  assert.equal(diffClean.geometryTamper?.tamperCount, 0);

  // 2. Full runDiffJudge catches pad shrink tamper across real .eprj3 directories
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v13-diff-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const headDir = path.join(tmp, 'head-project');
    await cp(FIXTURE_4L, headDir, { recursive: true });
    const headPcbPath = path.join(headDir, 'pcb', 'PCB1.epcb2');
    await writeFile(headPcbPath, shrinkC0805Pads(await readFile(headPcbPath, 'utf8')), 'utf8');

    const res = await runDiffJudge({
      baseProjectPath: FIXTURE_4L,
      headProjectPath: headDir,
      outDir: path.join(tmp, 'diff-out'),
      driver: createMockDriver(),
      cliVersionOverride: '4.1.128-mock',
    });
    assert.equal(res.diff.gateVerdict, 'REGRESSION');
    assert.ok(res.diff.geometryTamper);
    assert.equal(res.diff.geometryTamper.passed, false);
    assert.ok(res.diff.geometryTamper.tamperCount >= 1);
    assert.ok(res.diff.geometryTamper.tamperedDesignators.includes('C1'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('v1.3 integration: auditProject returns mechanicalFit & postLayoutParasitics and wires findings into fixPlan', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v13-audit-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const outDir = path.join(tmp, 'audit-out');
    const res = await auditProject({
      projectPath: FIXTURE_4L,
      outDir,
      profile: 'strict',
      driver: createMockDriver(),
      cliVersionOverride: '4.1.128-mock',
    });

    assert.ok(res.mechanicalFit, 'Expected AuditProjectResult.mechanicalFit');
    assert.ok(res.postLayoutParasitics, 'Expected AuditProjectResult.postLayoutParasitics');
    assert.ok(res.summary.mechanicalFit, 'Expected AuditSummaryRecord.mechanicalFit');
    assert.ok(res.summary.postLayoutParasitics, 'Expected AuditSummaryRecord.postLayoutParasitics');
    assert.equal(res.mechanicalFit.profile, 'strict');
    assert.ok(res.mechanicalFit.componentsAnalyzed >= 20);
    assert.ok(res.mechanicalFit.connectorsChecked >= 1);
    assert.ok(Object.keys(res.postLayoutParasitics.netParasitics).length > 0);
    assert.ok(res.fixPlan);

    // Artifacts & shareable audit-summary.json persisted
    await access(path.join(outDir, 'artifacts', 'mechanical-fit.json'));
    await access(path.join(outDir, 'artifacts', 'post-layout-parasitics.json'));
    const diskSummary = JSON.parse(await readFile(path.join(outDir, 'audit-summary.json'), 'utf8')) as {
      mechanicalFit?: { componentsAnalyzed: number };
      postLayoutParasitics?: { status: string };
    };
    assert.ok(diskSummary.mechanicalFit && diskSummary.mechanicalFit.componentsAnalyzed >= 20);
    assert.ok(diskSummary.postLayoutParasitics && diskSummary.postLayoutParasitics.status);

    // Any error/warn findings from mechanicalFit or postLayoutParasitics must appear in fixPlan
    const closureCodes = new Set([
      ...res.mechanicalFit.findings.filter((f) => f.severity !== 'info').map((f) => f.code),
      ...res.postLayoutParasitics.findings.filter((f) => f.severity !== 'info').map((f) => f.code),
    ]);
    for (const c of closureCodes) {
      assert.ok(
        res.fixPlan.actions.some((a) => a.sourceCode === c),
        `Expected fixPlan to include finding code ${c}`,
      );
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('v1.3 integration: CLI check-geometry, check-fit, and closure-metrics return exact 0/1/2 exit codes & UTF-8 JSON', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v13-cli-'));
  try {
    const headTampered = path.join(tmp, 'head-tampered');
    await cp(FIXTURE_4L, headTampered, { recursive: true });
    const headPcbPath = path.join(headTampered, 'pcb', 'PCB1.epcb2');
    await writeFile(headPcbPath, shrinkC0805Pads(await readFile(headPcbPath, 'utf8')), 'utf8');

    const schOnlyDir = path.join(tmp, 'sch-only');
    await mkdir(schOnlyDir, { recursive: true });
    await writeFile(path.join(schOnlyDir, 'OnlySch.eprj3'), JSON.stringify({ name: 'OnlySch' }), 'utf8');

    // 1. check-geometry: 0 (pass), 1 (tampered), 2 (missing PCB / error)
    const cgPass = await runCli(['check-geometry', '--base', FIXTURE_4L, '--head', FIXTURE_4L, '--auto-lock-connectors']);
    assert.equal(cgPass.code, 0, cgPass.stderr || cgPass.stdout);
    const cgPassJson = JSON.parse(cgPass.stdout) as { passed: boolean; tamperCount: number };
    assert.equal(cgPassJson.passed, true);
    assert.equal(cgPassJson.tamperCount, 0);

    const cgFail = await runCli(['check-geometry', '--base', FIXTURE_4L, '--head', headTampered, '--fixed', 'J1,J2']);
    assert.equal(cgFail.code, 1, cgFail.stderr || cgFail.stdout);
    const cgFailJson = JSON.parse(cgFail.stdout) as { passed: boolean; tamperCount: number; tamperedDesignators: string[] };
    assert.equal(cgFailJson.passed, false);
    assert.ok(cgFailJson.tamperCount >= 1);
    assert.ok(cgFailJson.tamperedDesignators.includes('C1'));

    const cgMissingPcb = await runCli(['check-geometry', '--base', FIXTURE_4L, '--head', schOnlyDir]);
    assert.equal(cgMissingPcb.code, 2);

    const cgMissingArgs = await runCli(['check-geometry', '--base', FIXTURE_4L]);
    assert.equal(cgMissingArgs.code, 2);

    // 2. check-fit: 0 (PASS/WARN/SKIPPED), 1 (FAIL), 2 (error)
    const cfPass = await runCli(['check-fit', '--project', FIXTURE_4L, '--ceiling-mm', '20', '--min-clearance-mm', '0', '--profile', 'desktop']);
    assert.equal(cfPass.code, 0, cfPass.stderr || cfPass.stdout);
    const cfPassJson = JSON.parse(cfPass.stdout) as { status: string; passed: boolean; componentsAnalyzed: number };
    assert.equal(cfPassJson.passed, true);
    assert.ok(cfPassJson.componentsAnalyzed >= 20);

    const cfFail = await runCli(['check-fit', '--project', FIXTURE_4L, '--ceiling-mm', '0.5', '--profile', 'strict']);
    assert.equal(cfFail.code, 1, cfFail.stderr || cfFail.stdout);
    const cfFailJson = JSON.parse(cfFail.stdout) as { status: string; heightViolations: number; findings: Array<{ code: string }> };
    assert.equal(cfFailJson.status, 'FAIL');
    assert.ok(cfFailJson.heightViolations > 0);
    assert.ok(cfFailJson.findings.some((f) => f.code === 'MECH_HEIGHT_EXCEEDED'));

    const cfSkipped = await runCli(['check-fit', '--project', schOnlyDir]);
    assert.equal(cfSkipped.code, 0, cfSkipped.stderr || cfSkipped.stdout);
    assert.equal(JSON.parse(cfSkipped.stdout).status, 'SKIPPED');

    const cfErr = await runCli(['check-fit', '--project', path.join(tmp, 'does-not-exist')]);
    assert.equal(cfErr.code, 2);

    const cfBadProfile = await runCli(['check-fit', '--project', FIXTURE_4L, '--profile', 'invalid-tier']);
    assert.equal(cfBadProfile.code, 2);

    // 3. closure-metrics: 0 (valid runs dir + optional Markdown), 2 (error)
    const runsDir = path.join(tmp, 'closure-runs');
    await mkdir(path.join(runsDir, 'trial-summary-dir', 'judge'), { recursive: true });
    // Direct ClosureTrialRecord array file
    await writeFile(
      path.join(runsDir, 'direct-trials.json'),
      JSON.stringify([
        { taskId: 'T1', vendor: 'alpha', model: 'm1', attemptIndex: 1, finalVerdict: 'PASS', drcPassed: true, agentReportedPass: true },
        { taskId: 'T1', vendor: 'alpha', model: 'm1', attemptIndex: 2, finalVerdict: 'PASS', drcPassed: true, agentReportedPass: true },
        { taskId: 'T2', vendor: 'alpha', model: 'm1', attemptIndex: 1, finalVerdict: 'FAIL', drcPassed: true, agentReportedPass: true, failureDimensions: ['works'] },
        { taskId: 'T3', vendor: 'beta', model: 'm2', attemptIndex: 1, finalVerdict: 'ERROR' },
      ]),
      'utf8',
    );
    // Standard trial-summary.json + sibling judge/report.json (must NOT double count!)
    await writeFile(
      path.join(runsDir, 'trial-summary-dir', 'trial-summary.json'),
      JSON.stringify({
        runId: 'run-beta-1',
        timestamp: '2026-12-31T00:00:00.000Z',
        vendor: 'beta',
        model: 'm2',
        agentKind: 'reference-harness',
        contextMode: 'managed',
        taskId: 'T2',
        verdict: 'INCONCLUSIVE',
        score: 0,
        failureMode: 'INCONCLUSIVE',
        totalDurationMs: 100,
        inputTokens: 0,
        outputTokens: 0,
        estimatedUsd: 0,
        turns: 1,
        toolCalls: 1,
        failedToolCalls: 0,
        constraintRetentionPct: null,
        ledgerVerified: true,
        reproCommand: 'node dist/cli.js',
      }),
      'utf8',
    );
    await writeFile(
      path.join(runsDir, 'trial-summary-dir', 'judge', 'report.json'),
      JSON.stringify(makePassReport('run-beta-1')),
      'utf8',
    );

    const outMd = path.join(tmp, 'closure-report.md');
    const cmOk = await runCli(['closure-metrics', '--runs-dir', runsDir, '--out', outMd]);
    assert.equal(cmOk.code, 0, cmOk.stderr || cmOk.stdout);
    const cmJson = JSON.parse(cmOk.stdout) as {
      trialCount: number;
      metrics: {
        totalTrials: number;
        decisiveTrials: number;
        passedTrials: number;
        failedTrials: number;
        errorTrials: number;
        inconclusiveTrials: number;
        postDrcCliffRatePct: number;
        falseGreenRatePct: number;
      };
      leaderboard: Array<{ vendor: string; model: string }>;
      outMarkdownPath: string;
    };
    assert.equal(cmJson.trialCount, 5);
    assert.equal(cmJson.metrics.decisiveTrials, 3);
    assert.equal(cmJson.metrics.passedTrials, 2);
    assert.equal(cmJson.metrics.failedTrials, 1);
    assert.equal(cmJson.metrics.errorTrials, 1);
    assert.equal(cmJson.metrics.inconclusiveTrials, 1);
    assert.equal(cmJson.metrics.falseGreenRatePct, 100);
    assert.equal(cmJson.leaderboard.length, 2);
    assert.equal(cmJson.leaderboard[0]!.vendor, 'alpha');
    assert.equal(cmJson.outMarkdownPath, outMd);
    const mdText = await readFile(outMd, 'utf8');
    assert.ok(mdText.includes('# Physical Closure Metrics'));
    assert.ok(mdText.includes('Post-DRC Cliff Rate'));

    const cmErr = await runCli(['closure-metrics', '--runs-dir', path.join(tmp, 'nonexistent-runs')]);
    assert.equal(cmErr.code, 2);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('v1.3 integration: MCP tools #22-#24 (24 tools total; Dual-MCP 27 tools) work end-to-end', async () => {
  assert.equal(MCP_TOOLS.length, 24);
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_check_geometry_tamper'));
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_check_mechanical_fit'));
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_closure_metrics'));

  const prompt = buildDualMcpClosedLoopPrompt('/proj/test.eprj3', 'Verify physical closure');
  assert.ok(prompt.includes('24 '));
  assert.ok(prompt.includes('27 '));

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v13-mcp-'));
  try {
    const headTampered = path.join(tmp, 'head-tampered');
    await cp(FIXTURE_4L, headTampered, { recursive: true });
    const headPcbPath = path.join(headTampered, 'pcb', 'PCB1.epcb2');
    await writeFile(headPcbPath, shrinkC0805Pads(await readFile(headPcbPath, 'utf8')), 'utf8');

    // #22 eda_check_geometry_tamper
    const gPass = await executeMcpTool('eda_check_geometry_tamper', {
      baseProjectPath: FIXTURE_4L,
      headProjectPath: FIXTURE_4L,
      autoLockConnectors: true,
    });
    assert.ok(!gPass.isError);
    assert.equal(JSON.parse(gPass.content[0]!.text).passed, true);

    const gTamper = await executeMcpTool('eda_check_geometry_tamper', {
      baseProjectPath: FIXTURE_4L,
      headProjectPath: headTampered,
      fixedDesignators: ['J1'],
      autoLockConnectors: true,
    });
    assert.equal(gTamper.isError, true);
    const gTamperJson = JSON.parse(gTamper.content[0]!.text) as { passed: boolean; tamperCount: number; tamperedDesignators: string[] };
    assert.equal(gTamperJson.passed, false);
    assert.ok(gTamperJson.tamperCount >= 1);
    assert.ok(gTamperJson.tamperedDesignators.includes('C1'));

    // #23 eda_check_mechanical_fit
    const mPass = await executeMcpTool('eda_check_mechanical_fit', {
      projectPath: FIXTURE_4L,
      enclosureCeilingMm: 20,
      minPlugClearanceMm: 0,
      profile: 'desktop',
    });
    assert.ok(!mPass.isError);
    assert.equal(JSON.parse(mPass.content[0]!.text).passed, true);

    const mFail = await executeMcpTool('eda_check_mechanical_fit', {
      projectPath: FIXTURE_4L,
      enclosureCeilingMm: 0.4,
      profile: 'automotive',
    });
    assert.equal(mFail.isError, true);
    const mFailJson = JSON.parse(mFail.content[0]!.text) as { status: string; heightViolations: number };
    assert.equal(mFailJson.status, 'FAIL');
    assert.ok(mFailJson.heightViolations > 0);

    // #24 eda_closure_metrics
    const runsDir = path.join(tmp, 'runs');
    await mkdir(runsDir, { recursive: true });
    await writeFile(
      path.join(runsDir, 'trials.json'),
      JSON.stringify([
        { taskId: 'T1', vendor: 'v1', model: 'm1', attemptIndex: 1, finalVerdict: 'PASS', drcPassed: true, agentReportedPass: true },
        { taskId: 'T2', vendor: 'v1', model: 'm1', attemptIndex: 1, finalVerdict: 'FAIL', drcPassed: true, agentReportedPass: true, failureDimensions: ['tamper'] },
      ]),
      'utf8',
    );
    const outMd = path.join(tmp, 'mcp-closure.md');
    const cRes = await executeMcpTool('eda_closure_metrics', { runsDir, outMarkdownPath: outMd });
    assert.ok(!cRes.isError);
    const cJson = JSON.parse(cRes.content[0]!.text) as {
      trialCount: number;
      metrics: { postDrcCliffRatePct: number; falseGreenRatePct: number; failureDimensionCounts: { tamper: number } };
      leaderboard: unknown[];
      outMarkdownPath: string;
    };
    assert.equal(cJson.trialCount, 2);
    assert.equal(cJson.metrics.postDrcCliffRatePct, 50);
    assert.equal(cJson.metrics.falseGreenRatePct, 100);
    assert.equal(cJson.metrics.failureDimensionCounts.tamper, 1);
    assert.equal(cJson.leaderboard.length, 1);
    assert.equal(cJson.outMarkdownPath, outMd);
    await access(outMd);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('v1.3 integration: error-explainer resolves all 18 CLOSURE_DIAGNOSTIC_CATALOG codes in Chinese', () => {
  const codes = Object.keys(CLOSURE_DIAGNOSTIC_CATALOG);
  assert.equal(codes.length, 18);
  for (const code of codes) {
    assert.ok(code in DIAGNOSTIC_CODE_CATALOG, `DIAGNOSTIC_CODE_CATALOG missing ${code}`);
    const explained = explainDiagnosticEntry({
      code,
      severity: 'error',
      location: 'C1',
      message: `Synthetic ${code} finding for verification.`,
    });
    assert.equal(explained.zhTitle, CLOSURE_DIAGNOSTIC_CATALOG[code]!.zhTitle);
    assert.ok(/[\u4e00-\u9fff]/.test(explained.zhTitle), `Expected Chinese zhTitle for ${code}`);
    assert.ok(!explained.zhTitle.includes('工程诊断告警'), `Fallback title leaked for ${code}`);
    assert.ok(explained.zhAction && /[\u4e00-\u9fff]/.test(explained.zhAction), `Expected Chinese zhAction for ${code}`);
    const html = renderExplainedDiagnosticHtml({ code, severity: 'error', message: `Raw ${code}` }, 'zh');
    assert.ok(html.includes(CLOSURE_DIAGNOSTIC_CATALOG[code]!.zhTitle));
  }
});

test('v1.3 integration: fix-planner generates deterministic fixes for GEOM_PAD_TAMPERED, MECH_CONNECTOR_CLEARANCE, POST_LAYOUT_IR_DROP, RETURN_PATH_LAYER_HOP', () => {
  const plan = buildDeterministicFixPlan({
    profile: 'strict',
    findings: [
      {
        severity: 'error',
        code: 'GEOM_PAD_TAMPERED',
        designator: 'C1',
        location: 'C1',
        message: 'Component C1 pad geometry tampered (pad 1 size 1.35x1.41mm->1.016x1.016mm; tol=0.03mm).',
      },
      {
        severity: 'error',
        code: 'MECH_CONNECTOR_CLEARANCE',
        location: 'J1 <-> C4',
        measuredMm: 0.15,
        limitMm: 0.4,
        message: 'Connector J1 clearance to C4 on layer 1 is 0.150 mm < 0.400 mm (strict).',
      },
      {
        severity: 'error',
        code: 'POST_LAYOUT_IR_DROP',
        net: 'VDD_3V3',
        location: 'VDD_3V3',
        message: 'Rail "VDD_3V3" (+GND) IR drop 185mV (5.61%) @ 1.2A exceeds 150mV / 3%.',
      },
      {
        severity: 'error',
        code: 'RETURN_PATH_LAYER_HOP',
        net: 'GND',
        location: 'U1.2->J1.4',
        message: '[RP-1] Net "GND" shortest return path (14.2mm) from U1.2->J1.4 has 2 layer transition(s) (L1->L2->L1).',
      },
    ],
  });

  assert.equal(plan.totalActions, 4);
  assert.equal(plan.blockerCount, 4);
  const byCode = (code: string) => plan.actions.find((a) => a.sourceCode === code);

  const padFix = byCode('GEOM_PAD_TAMPERED');
  assert.ok(padFix);
  assert.equal(padFix.priority, 'P0_BLOCKER');
  assert.equal(padFix.targetKind, 'pcb_placement');
  assert.equal(padFix.targetRef, 'C1');
  assert.ok(padFix.titleZh.includes('焊盘'));
  assert.equal(padFix.agentPatchIntent.tool, 'eda_locate_in_editor');

  const mechFix = byCode('MECH_CONNECTOR_CLEARANCE');
  assert.ok(mechFix);
  assert.equal(mechFix.priority, 'P0_BLOCKER');
  assert.equal(mechFix.targetKind, 'pcb_placement');
  assert.ok(mechFix.titleZh.includes('净空'));
  assert.match(mechFix.formula ?? '', /0\.15mm < strict 要求 0\.4mm/);

  const irFix = byCode('POST_LAYOUT_IR_DROP');
  assert.ok(irFix);
  assert.equal(irFix.priority, 'P0_BLOCKER');
  assert.equal(irFix.targetKind, 'pcb_track');
  assert.equal(irFix.targetRef, 'VDD_3V3');
  assert.ok(irFix.titleZh.includes('IR Drop'));
  assert.match(irFix.formula ?? '', /185mV/);

  const rpFix = byCode('RETURN_PATH_LAYER_HOP');
  assert.ok(rpFix);
  assert.equal(rpFix.priority, 'P0_BLOCKER');
  assert.equal(rpFix.targetKind, 'pcb_track');
  assert.ok(rpFix.titleZh.includes('缝合过孔'));
});

test('v1.3 regression: L1-failed audit-summary.json with drcErrors=0 (L3 skipped) must NOT inflate postDrcTotal in CLI or MCP', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v13-l1-skip-'));
  try {
    // Case 1: L1-failed audit-summary.json + sibling report.json (L1_FORMAT: FAIL, L3_DRC skipped / not PASS)
    const l1WithReportDir = path.join(tmp, 'runs-l1-with-report', 'audit-l1-fail');
    await mkdir(l1WithReportDir, { recursive: true });
    await writeFile(
      path.join(l1WithReportDir, 'audit-summary.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.audit-summary/v1',
        runId: 'audit-l1-fail-1',
        timestamp: '2027-01-01T00:00:00.000Z',
        projectName: 'broken-l1-board',
        verdict: 'FAIL',
        score: 0,
        failureMode: 'FORMAT_ERROR',
        drcErrors: 0,
      }),
      'utf8',
    );
    await writeFile(
      path.join(l1WithReportDir, 'report.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.judge-report/v1',
        runId: 'audit-l1-fail-1',
        timestamp: '2027-01-01T00:00:00.000Z',
        taskId: 'broken-l1-board',
        projectPath: '/tmp/broken.eprj3',
        cliVersion: '4.1.148',
        verdict: 'FAIL',
        score: 0,
        totalDurationMs: 120,
        layers: [
          {
            layer: 'L1_FORMAT',
            verdict: 'FAIL',
            summary: 'Format validation failed',
            durationMs: 120,
            metrics: { errorCount: 2 },
            findings: [{ severity: 'error', code: 'L1_FORMAT_ERROR', message: 'Invalid JSONL schema' }],
          },
          {
            layer: 'L3_DRC',
            verdict: 'INCONCLUSIVE',
            summary: 'Skipped because L1 failed',
            durationMs: 0,
            metrics: {},
            findings: [],
          },
        ],
        artifacts: {},
      }),
      'utf8',
    );

    // Case 2: Standalone L1-failed audit-summary.json (no sibling report.json, verdict=FAIL, drcErrors=0)
    const l1NoReportDir = path.join(tmp, 'runs-l1-with-report', 'audit-l1-standalone');
    await mkdir(l1NoReportDir, { recursive: true });
    await writeFile(
      path.join(l1NoReportDir, 'audit-summary.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.audit-summary/v1',
        runId: 'audit-l1-fail-2',
        timestamp: '2027-01-01T00:00:00.000Z',
        projectName: 'broken-l1-standalone',
        verdict: 'FAIL',
        score: 0,
        failureMode: 'FORMAT_ERROR',
        drcErrors: 0,
      }),
      'utf8',
    );

    const runsRoot = path.join(tmp, 'runs-l1-with-report');
    const cliRes = await runCli(['closure-metrics', '--runs-dir', runsRoot]);
    assert.equal(cliRes.code, 0, cliRes.stderr || cliRes.stdout);
    const cliJson = JSON.parse(cliRes.stdout) as {
      trialCount: number;
      metrics: {
        failedTrials: number;
        postDrcTotal: number;
        postDrcFailed: number;
        postDrcCliffRatePct: number;
        failureDimensionCounts: { build: number };
      };
    };
    assert.equal(cliJson.trialCount, 2, 'Sibling report.json must not be double-counted');
    assert.equal(cliJson.metrics.failedTrials, 2);
    assert.equal(cliJson.metrics.postDrcTotal, 0, 'CLI must NOT count L1-failed skipped-L3 audits in postDrcTotal');
    assert.equal(cliJson.metrics.postDrcFailed, 0);
    assert.equal(cliJson.metrics.postDrcCliffRatePct, 0);
    assert.equal(cliJson.metrics.failureDimensionCounts.build, 2);

    const mcpRes = await executeMcpTool('eda_closure_metrics', { runsDir: runsRoot });
    assert.ok(!mcpRes.isError);
    const mcpJson = JSON.parse(mcpRes.content[0]!.text) as {
      trialCount: number;
      metrics: { failedTrials: number; postDrcTotal: number; postDrcFailed: number; postDrcCliffRatePct: number };
    };
    assert.equal(mcpJson.trialCount, 2);
    assert.equal(mcpJson.metrics.failedTrials, 2);
    assert.equal(mcpJson.metrics.postDrcTotal, 0, 'MCP must NOT count L1-failed skipped-L3 audits in postDrcTotal');
    assert.equal(mcpJson.metrics.postDrcFailed, 0);
    assert.equal(mcpJson.metrics.postDrcCliffRatePct, 0);

    // Case 3: Genuine post-DRC cliff (audit-summary.json FAIL + sibling report.json with L3_DRC: PASS, L4: FAIL)
    const realCliffDir = path.join(tmp, 'runs-real-cliff', 'audit-l4-fail');
    await mkdir(realCliffDir, { recursive: true });
    await writeFile(
      path.join(realCliffDir, 'audit-summary.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.audit-summary/v1',
        runId: 'audit-l4-fail-1',
        timestamp: '2027-01-01T00:00:00.000Z',
        projectName: 'post-drc-cliff-board',
        verdict: 'FAIL',
        score: 70,
        failureMode: 'TOPOLOGY_DISCONNECT',
        drcErrors: 0,
      }),
      'utf8',
    );
    await writeFile(
      path.join(realCliffDir, 'report.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.judge-report/v1',
        runId: 'audit-l4-fail-1',
        timestamp: '2027-01-01T00:00:00.000Z',
        taskId: null,
        projectPath: '/tmp/cliff.eprj3',
        cliVersion: '4.1.148',
        verdict: 'FAIL',
        score: 70,
        totalDurationMs: 250,
        layers: [
          { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
          { layer: 'L3_DRC', verdict: 'PASS', summary: '0 DRC errors', durationMs: 20, metrics: { drcFatalOrError: 0 }, findings: [] },
          {
            layer: 'L4_TOPOLOGY_BOM',
            verdict: 'FAIL',
            summary: 'Disconnected net',
            durationMs: 30,
            metrics: {},
            findings: [{ severity: 'error', code: 'TOPOLOGY_DISCONNECT', message: 'SDA disconnected' }],
          },
        ],
        artifacts: {},
      }),
      'utf8',
    );
    const cliffCli = await runCli(['closure-metrics', '--runs-dir', path.join(tmp, 'runs-real-cliff')]);
    assert.equal(cliffCli.code, 0, cliffCli.stderr || cliffCli.stdout);
    const cliffJson = JSON.parse(cliffCli.stdout) as {
      trialCount: number;
      metrics: { postDrcTotal: number; postDrcFailed: number; postDrcCliffRatePct: number };
    };
    assert.equal(cliffJson.trialCount, 1);
    assert.equal(cliffJson.metrics.postDrcTotal, 1);
    assert.equal(cliffJson.metrics.postDrcFailed, 1);
    assert.equal(cliffJson.metrics.postDrcCliffRatePct, 100);

    // Case 4: Case-insensitive uppercase .EPCB2 filename resolution in CLI & MCP (Windows compatibility)
    const upperDir = path.join(tmp, 'upper-case-board');
    await mkdir(upperDir, { recursive: true });
    const epcbRaw = await readFile(path.join(FIXTURE_4L, 'pcb', 'PCB1.epcb2'), 'utf8');
    const upperPcbPath = path.join(upperDir, 'BOARD.EPCB2');
    await writeFile(upperPcbPath, epcbRaw, 'utf8');
    const upperCli = await runCli(['check-geometry', '--base', upperPcbPath, '--head', upperDir]);
    assert.equal(upperCli.code, 0, upperCli.stderr || upperCli.stdout);
    assert.equal(JSON.parse(upperCli.stdout).passed, true);
    const upperMcp = await executeMcpTool('eda_check_geometry_tamper', {
      baseProjectPath: upperPcbPath,
      headProjectPath: upperDir,
    });
    assert.ok(!upperMcp.isError);
    assert.equal(JSON.parse(upperMcp.content[0]!.text).passed, true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
