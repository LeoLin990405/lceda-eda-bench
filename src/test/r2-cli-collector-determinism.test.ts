import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildDeterministicFixPlan } from '../core/fix-planner.js';
import { computeWatchDelta, type WatchCycleSnapshot } from '../core/live-watch.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { computeClosureMetrics, renderClosureMetricsMarkdown } from '../eval/closure-metrics.js';
import { executeMcpTool } from '../mcp/tools.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const FIXTURE_4L = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub');

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/;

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

test('BUG-R2-10: all 8 CLI commands with missing args return exit 2, single-line UTF-8 JSON on stdout, zero ANSI', async () => {
  const cases: Array<{ label: string; argv: string[] }> = [
    { label: 'signoff (no subcmd)', argv: ['signoff'] },
    { label: 'signoff ack (missing args)', argv: ['signoff', 'ack'] },
    { label: 'signoff verify (missing args)', argv: ['signoff', 'verify'] },
    { label: 'export-pcba-pack', argv: ['export-pcba-pack'] },
    { label: 'verify-pcba-pack', argv: ['verify-pcba-pack'] },
    { label: 'optimize-bom', argv: ['optimize-bom'] },
    { label: 'suggest-fixes', argv: ['suggest-fixes'] },
    { label: 'check-geometry', argv: ['check-geometry'] },
    { label: 'check-fit', argv: ['check-fit'] },
    { label: 'closure-metrics', argv: ['closure-metrics'] },
  ];

  for (const c of cases) {
    const res = await runCli(c.argv);
    assert.equal(res.code, 2, `${c.label}: expected exit code 2, got ${res.code}`);
    assert.doesNotMatch(res.stdout, ANSI_RE, `${c.label}: stdout must contain zero ANSI escape codes`);
    assert.doesNotMatch(res.stderr, ANSI_RE, `${c.label}: stderr must contain zero ANSI escape codes`);

    const trimmed = res.stdout.trim();
    assert.ok(trimmed.length > 0, `${c.label}: stdout must emit structured JSON`);
    assert.equal(trimmed.includes('\n'), false, `${c.label}: stdout must be single-line JSON`);

    const parsed = JSON.parse(trimmed) as { ok: boolean; error: string; message: string; usage: string };
    assert.equal(parsed.ok, false, `${c.label}: ok must be false`);
    assert.equal(parsed.error, 'INVALID_ARGS', `${c.label}: error must be INVALID_ARGS`);
    assert.ok(typeof parsed.message === 'string' && parsed.message.length > 0, `${c.label}: message must be non-empty`);
    assert.ok(typeof parsed.usage === 'string' && parsed.usage.startsWith('Usage:'), `${c.label}: usage must start with Usage:`);
    assert.ok(res.stderr.includes('Usage:'), `${c.label}: stderr must include Usage:`);
  }
});

test('BUG-R2-09: uppercase nested pcb/PCB1.EPCB2 and .EPRJ3 resolve identically in discoverEprj3Files, CLI check-fit, and MCP eda_check_mechanical_fit', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-upper-'));
  try {
    const lowerDir = path.join(tmp, 'lower-board');
    const upperDir = path.join(tmp, 'upper-board');
    await cp(FIXTURE_4L, lowerDir, { recursive: true });
    await cp(FIXTURE_4L, upperDir, { recursive: true });

    // Helper for two-step rename so case-insensitive filesystems (macOS APFS) actually update directory entry casing
    const renameCase = async (dir: string, fromName: string, toName: string): Promise<void> => {
      await rename(path.join(dir, fromName), path.join(dir, `${toName}.tmp`));
      await rename(path.join(dir, `${toName}.tmp`), path.join(dir, toName));
    };

    // Rename manifest to uppercase .EPRJ3 and nested .EPCB2, .ESCH2, .EPAN2, .ECFG
    const rootEntries = await readdir(upperDir);
    const eprj3Orig = rootEntries.find((f) => f.toLowerCase().endsWith('.eprj3'));
    assert.ok(eprj3Orig, 'Fixture must contain a .eprj3 file');
    const eprj3Upper = eprj3Orig.replace(/\.eprj3$/i, '.EPRJ3');
    await renameCase(upperDir, eprj3Orig, eprj3Upper);

    const pcbDir = path.join(upperDir, 'pcb');
    const epcb2Orig = (await readdir(pcbDir)).find((f) => f.toLowerCase().endsWith('.epcb2'));
    assert.ok(epcb2Orig, 'Fixture must contain pcb/*.epcb2');
    const epcb2Upper = epcb2Orig.replace(/\.epcb2$/i, '.EPCB2');
    await renameCase(pcbDir, epcb2Orig, epcb2Upper);

    const schDir = path.join(upperDir, 'sch', 'Schematic1');
    await renameCase(schDir, 'P1.esch2', 'P1.ESCH2');
    await renameCase(schDir, 'Schematic1.ecfg', 'Schematic1.ECFG');
    await renameCase(path.join(upperDir, 'panel'), 'Panel1.epan2', 'Panel1.EPAN2');

    const discovered = await discoverEprj3Files(path.join(upperDir, eprj3Upper));
    assert.equal(discovered.epcb2Files.length, 1);
    assert.equal(path.basename(discovered.epcb2Files[0]!), epcb2Upper, 'Exact original uppercase .EPCB2 filename must be preserved');
    assert.equal(discovered.epan2Files.length, 1);
    assert.equal(path.basename(discovered.epan2Files[0]!), 'Panel1.EPAN2');
    assert.equal(discovered.ecfgFiles.length, 1);
    assert.equal(path.basename(discovered.ecfgFiles[0]!), 'Schematic1.ECFG');
    assert.equal(discovered.esch2Files.length, 2);
    assert.ok(discovered.esch2Files.some((p) => path.basename(p) === 'P1.ESCH2'));

    // CLI check-fit: uppercase vs lowercase must produce identical PASS & component counts
    const cliLower = await runCli(['check-fit', '--project', lowerDir, '--ceiling-mm', '20', '--min-clearance-mm', '0']);
    const cliUpper = await runCli(['check-fit', '--project', upperDir, '--ceiling-mm', '20', '--min-clearance-mm', '0']);
    assert.equal(cliLower.code, 0, cliLower.stderr || cliLower.stdout);
    assert.equal(cliUpper.code, 0, cliUpper.stderr || cliUpper.stdout);
    const cliLowerJson = JSON.parse(cliLower.stdout) as { status: string; passed: boolean; componentsAnalyzed: number; pcbPath: string };
    const cliUpperJson = JSON.parse(cliUpper.stdout) as { status: string; passed: boolean; componentsAnalyzed: number; pcbPath: string };
    assert.equal(cliLowerJson.status, 'PASS');
    assert.equal(cliUpperJson.status, 'PASS');
    assert.equal(cliUpperJson.passed, true);
    assert.equal(cliUpperJson.componentsAnalyzed, 20);
    assert.equal(cliUpperJson.componentsAnalyzed, cliLowerJson.componentsAnalyzed);
    assert.equal(path.basename(cliUpperJson.pcbPath), epcb2Upper);

    // Also pass explicit uppercase .EPRJ3 file path directly
    const cliUpperFile = await runCli(['check-fit', '--project', path.join(upperDir, eprj3Upper), '--ceiling-mm', '20', '--min-clearance-mm', '0']);
    assert.equal(cliUpperFile.code, 0);
    assert.equal(JSON.parse(cliUpperFile.stdout).componentsAnalyzed, 20);

    // MCP eda_check_mechanical_fit: uppercase dir & explicit .EPRJ3 file match lowercase
    const mcpLower = await executeMcpTool('eda_check_mechanical_fit', {
      projectPath: lowerDir,
      enclosureCeilingMm: 20,
      minPlugClearanceMm: 0,
    });
    const mcpUpper = await executeMcpTool('eda_check_mechanical_fit', {
      projectPath: upperDir,
      enclosureCeilingMm: 20,
      minPlugClearanceMm: 0,
    });
    const mcpUpperFile = await executeMcpTool('eda_check_mechanical_fit', {
      projectPath: path.join(upperDir, eprj3Upper),
      enclosureCeilingMm: 20,
      minPlugClearanceMm: 0,
    });
    assert.ok(!mcpLower.isError);
    assert.ok(!mcpUpper.isError);
    assert.ok(!mcpUpperFile.isError);
    const mcpLowerJson = JSON.parse(mcpLower.content[0]!.text) as { status: string; componentsAnalyzed: number };
    const mcpUpperJson = JSON.parse(mcpUpper.content[0]!.text) as { status: string; componentsAnalyzed: number; pcbPath: string };
    const mcpUpperFileJson = JSON.parse(mcpUpperFile.content[0]!.text) as { status: string; componentsAnalyzed: number };
    assert.equal(mcpUpperJson.status, 'PASS');
    assert.equal(mcpUpperJson.componentsAnalyzed, 20);
    assert.equal(mcpUpperJson.componentsAnalyzed, mcpLowerJson.componentsAnalyzed);
    assert.equal(mcpUpperFileJson.componentsAnalyzed, 20);
    assert.equal(path.basename(mcpUpperJson.pcbPath), epcb2Upper);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-06 + BUG-R2-01 pickup: truncated trial-summary.json fails closed (CLI exit 2, MCP isError true) and audit-summary physical gates map to fits/works', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-collector-'));
  try {
    // 1. Truncated trial-summary.json alongside 1 valid PASS trial-summary.json
    const runsDir = path.join(tmp, 'runs-corrupt');
    await mkdir(path.join(runsDir, 'run-good'), { recursive: true });
    await mkdir(path.join(runsDir, 'run-corrupt'), { recursive: true });

    await writeFile(
      path.join(runsDir, 'run-good', 'trial-summary.json'),
      JSON.stringify({
        taskId: 'T1-good',
        vendor: 'alpha',
        model: 'm1',
        verdict: 'PASS',
        drcPassed: true,
      }),
      'utf8',
    );
    await writeFile(
      path.join(runsDir, 'run-corrupt', 'trial-summary.json'),
      '{"taskId":"T2-broken","verdict":"PA', // truncated mid-JSON
      'utf8',
    );

    // Direct collector check
    const col = await collectClosureFromRunsDir(runsDir);
    assert.equal(col.complete, false);
    assert.equal(col.expectedFiles, 2);
    assert.equal(col.loadedCount, 1);
    assert.equal(col.droppedCount, 1);
    assert.equal(col.unreadableFiles.length, 1);
    assert.equal(col.unreadableFiles[0]!.path, 'run-corrupt/trial-summary.json');
    assert.ok(col.warnings.length >= 1);
    assert.equal(col.metrics.passedTrials, 1);
    assert.equal(col.metrics.failedTrials, 0, 'Parse corruption must NEVER be counted as a design FAIL');
    assert.equal(col.metrics.errorTrials, 1, 'Parse corruption must be accounted for as an ERROR trial');
    assert.equal(col.metrics.fixedKPassAt1Pct, 50, 'Fixed-K pass@1 must not be inflated to 100% when 1 of 2 tasks is corrupt');

    // CLI closure-metrics -> MUST return exit 2 with full structured JSON
    const cliRes = await runCli(['closure-metrics', '--runs-dir', runsDir]);
    assert.equal(cliRes.code, 2, 'CLI must exit 2 when summary files are corrupt/incomplete');
    const cliJson = JSON.parse(cliRes.stdout) as {
      complete: boolean;
      droppedCount: number;
      unreadableFiles: Array<{ path: string; error: string }>;
      warnings: string[];
      metrics: { passedTrials: number; failedTrials: number; errorTrials: number; fixedKPassAt1Pct: number };
    };
    assert.equal(cliJson.complete, false);
    assert.equal(cliJson.droppedCount, 1);
    assert.equal(cliJson.unreadableFiles.length, 1);
    assert.ok(cliJson.warnings.length >= 1);
    assert.equal(cliJson.metrics.errorTrials, 1);
    assert.equal(cliJson.metrics.failedTrials, 0);
    assert.equal(cliJson.metrics.fixedKPassAt1Pct, 50);

    // MCP eda_closure_metrics -> MUST return isError: true with full structured JSON
    const mcpRes = await executeMcpTool('eda_closure_metrics', { runsDir });
    assert.equal(mcpRes.isError, true, 'MCP must set isError: true when summary files are corrupt/incomplete');
    const mcpJson = JSON.parse(mcpRes.content[0]!.text) as typeof cliJson;
    assert.equal(mcpJson.complete, false);
    assert.equal(mcpJson.droppedCount, 1);
    assert.equal(mcpJson.unreadableFiles.length, 1);
    assert.equal(mcpJson.metrics.errorTrials, 1);
    assert.equal(mcpJson.metrics.failedTrials, 0);

    // 2. BUG-R2-01 metric pickup: audit-summary.json mechanicalFit/postLayoutParasitics FAIL -> fits / works dimensions
    const physRunsDir = path.join(tmp, 'runs-phys');
    await mkdir(path.join(physRunsDir, 'audit-mech-fail'), { recursive: true });
    await mkdir(path.join(physRunsDir, 'audit-pi-fail'), { recursive: true });
    await writeFile(
      path.join(physRunsDir, 'audit-mech-fail', 'audit-summary.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.audit-summary/v1',
        projectName: 'board-mech-tall',
        verdict: 'PASS', // even if legacy verdict said PASS, physical gate FAIL must be reflected as FAIL!
        fiveLayerVerdict: 'PASS',
        drcErrors: 0,
        mechanicalFit: { status: 'FAIL', findings: [{ severity: 'error', code: 'MECH_HEIGHT_EXCEEDED', message: 'Tall cap' }] },
      }),
      'utf8',
    );
    await writeFile(
      path.join(physRunsDir, 'audit-pi-fail', 'audit-summary.json'),
      JSON.stringify({
        schemaVersion: 'eda-bench.audit-summary/v1',
        projectName: 'board-ir-drop',
        verdict: 'FAIL',
        fiveLayerVerdict: 'PASS',
        drcErrors: 0,
        postLayoutParasitics: { status: 'FAIL', findings: [{ severity: 'error', code: 'POST_LAYOUT_IR_DROP', message: 'High IR drop' }] },
      }),
      'utf8',
    );

    const physCol = await collectClosureFromRunsDir(physRunsDir);
    assert.equal(physCol.complete, true);
    assert.equal(physCol.metrics.failedTrials, 2);
    assert.equal(physCol.metrics.passedTrials, 0);
    assert.equal(physCol.metrics.failureDimensionCounts.fits, 1);
    assert.equal(physCol.metrics.failureDimensionCounts.works, 1);
    assert.equal(physCol.metrics.postDrcTotal, 2);
    assert.equal(physCol.metrics.postDrcFailed, 2);
    assert.equal(physCol.metrics.postDrcCliffRatePct, 100);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-08: fix-planner canonical tie-breaking produces byte-identical JSON on reversed tied items and preserves both causes', async () => {
  const causeA = {
    severity: 'error' as const,
    code: 'UNREGISTERED_DIAGNOSTIC_X',
    designator: 'R1',
    message: 'Cause A: R1 footprint pad solderability mismatch detected',
  };
  const causeB = {
    severity: 'error' as const,
    code: 'UNREGISTERED_DIAGNOSTIC_X',
    designator: 'R1',
    message: 'Cause B: R1 thermal relief spoke width below minimum threshold',
  };

  const ab = buildDeterministicFixPlan({ findings: [causeA, causeB] });
  const ba = buildDeterministicFixPlan({ findings: [causeB, causeA] });

  assert.equal(JSON.stringify(ab), JSON.stringify(ba), 'Reversing tied items must produce byte-for-byte identical JSON');
  assert.equal(ab.totalActions, 2, 'Both distinct causes must be preserved');
  assert.equal(ab.actions[0]!.id, 'FIX-001');
  assert.equal(ab.actions[1]!.id, 'FIX-002');
  const allSteps = ab.actions.map((a) => a.stepsZh.join(' '));
  assert.ok(allSteps.some((s) => s.includes('Cause A')), 'Cause A must be preserved');
  assert.ok(allSteps.some((s) => s.includes('Cause B')), 'Cause B must be preserved');

  // Verify fix-planner.ts stays <= 380 LOC
  const src = await readFile(path.join(REPO_ROOT, 'src', 'core', 'fix-planner.ts'), 'utf8');
  assert.ok(src.split('\n').length <= 380, `fix-planner.ts LOC=${src.split('\n').length} exceeds 380`);
});

test('BUG-R2-16: live-watch computeWatchDelta handles ERROR & INCONCLUSIVE truthfully and only mentions 决策锁 when decisionBlocked is true', () => {
  const makeSnap = (overrides: Partial<WatchCycleSnapshot>): WatchCycleSnapshot => ({
    cycleNumber: 1,
    timestamp: '2027-01-01T00:00:00.000Z',
    verdict: 'ERROR',
    score: 0,
    failingLayers: [],
    decisionBlocked: false,
    decisionViolations: [],
    fastL1Errors: 0,
    changedFiles: ['sch/P1.esch2'],
    ...overrides,
  });

  // 1. Consecutive ERROR with decisionBlocked: false -> NEVER says 决策锁, names ERROR
  const err1 = makeSnap({ cycleNumber: 1, verdict: 'ERROR' });
  const err2 = makeSnap({ cycleNumber: 2, verdict: 'ERROR' });
  const errBaseline = computeWatchDelta(null, err1);
  const errConsec = computeWatchDelta(err1, err2);
  assert.equal(errBaseline.headline.includes('决策锁'), false, `Baseline ERROR must not mention 决策锁: ${errBaseline.headline}`);
  assert.ok(errBaseline.headline.includes('环境/桥接异常：ERROR'), errBaseline.headline);
  assert.equal(errConsec.headline.includes('决策锁'), false, `Consecutive ERROR must not mention 决策锁: ${errConsec.headline}`);
  assert.ok(errConsec.headline.includes('环境/桥接异常：ERROR'), errConsec.headline);
  assert.equal(errConsec.severity, 'steady_fail');

  // 2. Consecutive INCONCLUSIVE with decisionBlocked: false -> NEVER says 决策锁, names INCONCLUSIVE
  const inc1 = makeSnap({ cycleNumber: 1, verdict: 'INCONCLUSIVE' });
  const inc2 = makeSnap({ cycleNumber: 2, verdict: 'INCONCLUSIVE' });
  const incBaseline = computeWatchDelta(null, inc1);
  const incConsec = computeWatchDelta(inc1, inc2);
  assert.equal(incBaseline.headline.includes('决策锁'), false, `Baseline INCONCLUSIVE must not mention 决策锁: ${incBaseline.headline}`);
  assert.ok(incBaseline.headline.includes('校验未决：INCONCLUSIVE'), incBaseline.headline);
  assert.equal(incConsec.headline.includes('决策锁'), false, `Consecutive INCONCLUSIVE must not mention 决策锁: ${incConsec.headline}`);
  assert.ok(incConsec.headline.includes('校验未决：INCONCLUSIVE'), incConsec.headline);
  assert.equal(incConsec.severity, 'steady_fail');

  // 3. Consecutive FAIL with empty failingLayers & decisionBlocked: false -> says 待排查, NEVER 决策锁
  const fail1 = makeSnap({ cycleNumber: 1, verdict: 'FAIL', score: 60, failingLayers: [], decisionBlocked: false });
  const fail2 = makeSnap({ cycleNumber: 2, verdict: 'FAIL', score: 60, failingLayers: [], decisionBlocked: false });
  const failConsec = computeWatchDelta(fail1, fail2);
  assert.equal(failConsec.headline.includes('决策锁'), false, `Unblocked FAIL must not mention 决策锁: ${failConsec.headline}`);
  assert.ok(failConsec.headline.includes('待排查'), failConsec.headline);

  // 4. Real decisionBlocked: true MUST mention 决策锁
  const locked1 = makeSnap({
    cycleNumber: 1,
    verdict: 'PASS',
    score: 100,
    failingLayers: [],
    decisionBlocked: true,
    decisionViolations: ['DEC-R1: expected 4.7k'],
  });
  const locked2 = makeSnap({
    cycleNumber: 2,
    verdict: 'PASS',
    score: 100,
    failingLayers: [],
    decisionBlocked: true,
    decisionViolations: ['DEC-R1: expected 4.7k'],
  });
  const lockedConsec = computeWatchDelta(locked1, locked2);
  assert.ok(lockedConsec.headline.includes('决策锁'), `Real decisionBlocked must mention 决策锁: ${lockedConsec.headline}`);
  assert.equal(lockedConsec.severity, 'steady_fail');
});

test('BUG-R2-12: closure-metrics exposes both 4-state decisive and PrimePCB fixed-K paper-comparison metrics', () => {
  const m = computeClosureMetrics([
    { taskId: 'T1', attemptIndex: 1, finalVerdict: 'ERROR' },
    { taskId: 'T1', attemptIndex: 2, finalVerdict: 'PASS' },
    { taskId: 'T1', attemptIndex: 3, finalVerdict: 'PASS' },
  ]);

  assert.equal(m.denominatorMode, 'four_state_decisive_with_fixed_k_comparison');
  assert.equal(m.uniqueTasks, 1);
  assert.equal(m.effectiveTaskCount, 1);
  assert.equal(m.fixedK, 3);
  assert.equal(m.errorTrials, 1);
  assert.equal(m.decisiveTrials, 2);

  // 4-state decisive metrics (existing semantics intact)
  assert.equal(m.passAt1Pct, 100);
  assert.equal(m.avgAtKPct, 100);
  assert.equal(m.passAtKPct, 100);
  assert.equal(m.repeatableAllKPct, 100);

  // PrimePCB fixed-K paper-comparison metrics (includes slot #1 ERROR)
  assert.equal(m.fixedKPassAt1Pct, 0);
  assert.equal(m.fixedKAvgAtKPct, 66.67);
  assert.equal(m.fixedKPassAtKPct, 100);
  assert.equal(m.fixedKRepeatableAllKPct, 0);

  const md = renderClosureMetricsMarkdown(m, 'R2-Comparison');
  assert.ok(md.includes('4-State Decisive Metrics'));
  assert.ok(md.includes('Fixed-K Paper-Comparison Metrics'));
  assert.ok(md.includes('Fixed-K pass@1 | 0%'));
  assert.ok(md.includes('Fixed-K avg@3 | 66.67%'));
  assert.ok(md.includes('Fixed-K Repeatable (all@3) | 0%'));
});
