#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runByoAgent } from './byo-runner.js';
import { detectCli, LcedaCliDriver } from './cli-driver.js';
import { runReferenceHarness } from './harness.js';
import { judgeProject } from './judge.js';
import { VENDOR_PRESETS, type ProviderProtocol } from './providers.js';
import { generateReports } from './report-html.js';
import { createSandboxCopy, verifyEventLedger } from './sandbox.js';
import { findTask, TASK_REGISTRY } from './tasks/registry.js';
import { classifyFailure, type TrialSummaryRecord } from './taxonomy.js';
import type { ContextMode } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseFlags(argv: string[]): {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const cmd = argv[0] ?? 'help';
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, positional, flags };
}

function printHelp(): void {
  console.log(`EDA-Bench CLI v0.2.0 (#嘉立创EDA AI生态热身赛)

Usage:
  eda-bench doctor
  eda-bench list-tasks
  eda-bench list-vendors
  eda-bench judge --project <path/to/Project.eprj3> [--task <task-id>] [--out <dir>]
  eda-bench verify-oracle [--task <task-id>] [--out <dir>]
  eda-bench verify-ledger <path/to/events.jsonl>
  eda-bench run-model --vendor <id> --task <task-id> [--model <name>] [--context-mode raw|managed] [--base-url <url>] [--api-key-env <ENV>] [--no-fault] [--out <dir>]
  eda-bench run-byo --agent-name <name> --task <task-id> --cmd "<command>" [--model <label>] [--no-fault] [--out <dir>]
  eda-bench report --runs-dir <dir> [--out-dir <dir>]

Exit codes:
  0  PASS / command succeeded
  1  FAIL (deterministic defect detected or oracle/ledger mismatch)
  2  ERROR / INCONCLUSIVE (infrastructure or CLI error)
`);
}

async function cmdDoctor(): Promise<number> {
  const info = await detectCli();
  console.log(JSON.stringify(info, null, 2));
  return info.ok ? 0 : 2;
}

function cmdListTasks(): number {
  const rows = TASK_REGISTRY.map((t) => ({
    id: t.id,
    category: t.category,
    difficulty: t.difficulty,
    fixture: t.fixtureName,
    turns: 1 + (t.followUpTurns?.length ?? 0),
    hasFaultInjector: Boolean(t.faultInjection),
    title: t.title,
  }));
  console.log(JSON.stringify(rows, null, 2));
  return 0;
}

function cmdListVendors(): number {
  const rows = Object.values(VENDOR_PRESETS).map((v) => ({
    id: v.id,
    displayName: v.displayName,
    protocol: v.protocol,
    defaultModel: v.defaultModel,
    apiKeyEnv: v.apiKeyEnv,
    keyConfigured: Boolean(process.env[v.apiKeyEnv]) || v.id === 'ollama',
  }));
  console.log(JSON.stringify(rows, null, 2));
  return 0;
}

async function cmdJudge(flags: Record<string, string | boolean>): Promise<number> {
  const project = typeof flags.project === 'string' ? flags.project : '';
  if (!project) {
    console.error('Missing required flag: --project <path/to/Project.eprj3>');
    return 2;
  }
  const taskId = typeof flags.task === 'string' ? flags.task : undefined;
  const task = taskId ? findTask(taskId) : undefined;
  if (taskId && !task) {
    console.error(`Unknown task id: ${taskId}`);
    return 2;
  }
  const outDir =
    typeof flags.out === 'string'
      ? path.resolve(flags.out)
      : path.join(REPO_ROOT, 'runs', `judge-${Date.now()}`);

  const report = await judgeProject({ eprj3Path: project, outDir, task });
  const tax = classifyFailure(report);
  console.log(
    JSON.stringify(
      {
        runId: report.runId,
        verdict: report.verdict,
        score: report.score,
        failureMode: tax.primary,
        totalDurationMs: report.totalDurationMs,
        layers: report.layers.map((l) => ({
          layer: l.layer,
          verdict: l.verdict,
          summary: l.summary,
        })),
        artifacts: report.artifacts,
      },
      null,
      2,
    ),
  );
  if (report.verdict === 'PASS') return 0;
  if (report.verdict === 'FAIL') return 1;
  return 2;
}

async function cmdVerifyOracle(flags: Record<string, string | boolean>): Promise<number> {
  const taskId = typeof flags.task === 'string' ? flags.task : undefined;
  const tasks = taskId
    ? [findTask(taskId)].filter((x): x is NonNullable<typeof x> => Boolean(x))
    : TASK_REGISTRY;
  if (tasks.length === 0) {
    console.error(`Unknown task id: ${taskId}`);
    return 2;
  }

  const baseOut =
    typeof flags.out === 'string'
      ? path.resolve(flags.out)
      : path.join(REPO_ROOT, 'runs', `oracle-${Date.now()}`);

  const detection = await detectCli();
  if (!detection.ok) {
    console.error('CLI detection failed:', detection.warnings.join('; '));
    return 2;
  }

  const results: Array<{
    taskId: string;
    goldenVerdict: string;
    faultedVerdict: string;
    expectedFaultLayer: string;
    actualFaultLayers: string[];
    ledgerVerified: boolean;
    oracleOk: boolean;
  }> = [];

  let allOk = true;

  for (const task of tasks) {
    const fixtureDir = path.join(REPO_ROOT, 'fixtures', task.fixtureName);
    const goldenOut = path.join(baseOut, task.id, 'golden');
    const goldenSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-golden-${Date.now()}`);
    let goldenReport;
    try {
      goldenReport = await judgeProject({
        eprj3Path: goldenSb.eprj3Path,
        outDir: goldenOut,
        task,
        runId: `${task.id}-golden`,
      });
    } finally {
      await goldenSb.cleanup();
    }

    const goldenLedger = await verifyEventLedger(path.join(goldenOut, 'events.jsonl'));
    const gL4 = goldenReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const gChecked = Number(gL4?.metrics.assertionsChecked ?? 0);
    const gFailed = Number(gL4?.metrics.assertionsFailed ?? 0);
    const goldenSummary: TrialSummaryRecord = {
      runId: goldenReport.runId,
      timestamp: goldenReport.timestamp,
      vendor: 'Oracle (Golden Reference)',
      model: 'golden-fixture',
      agentKind: 'oracle',
      contextMode: 'managed',
      taskId: task.id,
      taskCategory: task.category,
      verdict: goldenReport.verdict,
      score: goldenReport.score,
      failureMode: classifyFailure(goldenReport).primary,
      totalDurationMs: goldenReport.totalDurationMs,
      inputTokens: 0,
      outputTokens: 0,
      estimatedUsd: 0,
      turns: 0,
      toolCalls: 0,
      failedToolCalls: 0,
      constraintRetentionPct: gChecked > 0 ? Number((((gChecked - gFailed) / gChecked) * 100).toFixed(1)) : 100,
      ledgerVerified: goldenLedger.ok,
      reproCommand: `node dist/cli.js verify-oracle --task ${task.id}`,
    };
    await writeFile(path.join(goldenOut, 'trial-summary.json'), `${JSON.stringify(goldenSummary, null, 2)}\n`, 'utf8');

    let faultedVerdict = 'SKIPPED';
    let actualFaultLayers: string[] = [];
    let faultOk = true;
    let faultLedgerOk = true;

    if (task.faultInjection) {
      const faultOut = path.join(baseOut, task.id, 'fault');
      const faultSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-fault-${Date.now()}`);
      try {
        await task.faultInjection.apply(faultSb.sandboxDir);
        const faultReport = await judgeProject({
          eprj3Path: faultSb.eprj3Path,
          outDir: faultOut,
          task,
          runId: `${task.id}-fault`,
        });
        faultedVerdict = faultReport.verdict;
        actualFaultLayers = faultReport.layers
          .filter((l) => l.verdict === 'FAIL')
          .map((l) => l.layer);
        faultOk =
          faultReport.verdict === 'FAIL' &&
          actualFaultLayers.includes(task.faultInjection.expectedFailingLayer);
        faultLedgerOk = (await verifyEventLedger(path.join(faultOut, 'events.jsonl'))).ok;
      } finally {
        await faultSb.cleanup();
      }
    }

    const ledgerVerified = goldenLedger.ok && faultLedgerOk;
    const oracleOk = goldenReport.verdict === 'PASS' && faultOk && ledgerVerified;
    if (!oracleOk) allOk = false;
    results.push({
      taskId: task.id,
      goldenVerdict: goldenReport.verdict,
      faultedVerdict,
      expectedFaultLayer: task.faultInjection?.expectedFailingLayer ?? 'NONE',
      actualFaultLayers,
      ledgerVerified,
      oracleOk,
    });
  }

  const driver = new LcedaCliDriver(detection.executable);
  const sessList = await driver.listSessions();
  const activeSessions = (sessList.value ?? []).filter((s) => s.status !== 'closed');

  console.log(
    JSON.stringify(
      {
        oraclePassed: allOk && activeSessions.length === 0,
        tasksVerified: results.length,
        activeSessionsRemaining: activeSessions.length,
        outDir: baseOut,
        results,
      },
      null,
      2,
    ),
  );
  return allOk && activeSessions.length === 0 ? 0 : 1;
}

async function cmdVerifyLedger(positional: string[]): Promise<number> {
  const filePath = positional[0];
  if (!filePath) {
    console.error('Usage: eda-bench verify-ledger <path/to/events.jsonl>');
    return 2;
  }
  const res = await verifyEventLedger(path.resolve(filePath));
  console.log(JSON.stringify(res, null, 2));
  return res.ok ? 0 : 1;
}

async function cmdRunModel(flags: Record<string, string | boolean>): Promise<number> {
  const vendor = typeof flags.vendor === 'string' ? flags.vendor : '';
  const taskId = typeof flags.task === 'string' ? flags.task : '';
  if (!vendor || !taskId) {
    console.error('Missing required flags: --vendor <id> --task <task-id>');
    return 2;
  }
  const task = findTask(taskId);
  if (!task) {
    console.error(`Unknown task id: ${taskId}`);
    return 2;
  }
  const contextMode: ContextMode = flags['context-mode'] === 'raw' ? 'raw' : 'managed';
  const outDir =
    typeof flags.out === 'string'
      ? path.resolve(flags.out)
      : path.join(REPO_ROOT, 'runs', `${vendor}-${taskId}-${contextMode}-${Date.now()}`);

  const res = await runReferenceHarness({
    task,
    fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
    outDir,
    vendor,
    model: typeof flags.model === 'string' ? flags.model : undefined,
    baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined,
    apiKeyEnv: typeof flags['api-key-env'] === 'string' ? flags['api-key-env'] : undefined,
    protocol: typeof flags.protocol === 'string' ? (flags.protocol as ProviderProtocol) : undefined,
    contextMode,
    injectFault: flags['no-fault'] !== true,
  });

  console.log(JSON.stringify(res.summary, null, 2));
  if (res.summary.verdict === 'PASS') return 0;
  if (res.summary.verdict === 'FAIL') return 1;
  return 2;
}

async function cmdRunByo(flags: Record<string, string | boolean>): Promise<number> {
  const agentName = typeof flags['agent-name'] === 'string' ? flags['agent-name'] : '';
  const taskId = typeof flags.task === 'string' ? flags.task : '';
  const command = typeof flags.cmd === 'string' ? flags.cmd : '';
  if (!agentName || !taskId || !command) {
    console.error('Missing required flags: --agent-name <name> --task <task-id> --cmd "<command>"');
    return 2;
  }
  const task = findTask(taskId);
  if (!task) {
    console.error(`Unknown task id: ${taskId}`);
    return 2;
  }
  const outDir =
    typeof flags.out === 'string'
      ? path.resolve(flags.out)
      : path.join(REPO_ROOT, 'runs', `byo-${agentName.replace(/[^a-zA-Z0-9_-]/g, '_')}-${taskId}-${Date.now()}`);

  const res = await runByoAgent({
    agentName,
    modelLabel: typeof flags.model === 'string' ? flags.model : 'external-cli',
    command,
    task,
    fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
    outDir,
    contextMode: flags['context-mode'] === 'raw' ? 'raw' : 'managed',
    injectFault: flags['no-fault'] !== true,
  });

  console.log(JSON.stringify(res.summary, null, 2));
  if (res.summary.verdict === 'PASS') return 0;
  if (res.summary.verdict === 'FAIL') return 1;
  return 2;
}

async function cmdReport(flags: Record<string, string | boolean>): Promise<number> {
  const runsDir =
    typeof flags['runs-dir'] === 'string' ? path.resolve(flags['runs-dir']) : path.join(REPO_ROOT, 'runs');
  const outDir =
    typeof flags['out-dir'] === 'string'
      ? path.resolve(flags['out-dir'])
      : path.join(REPO_ROOT, 'reports');

  const res = await generateReports(runsDir, outDir);
  console.log(JSON.stringify(res, null, 2));
  return 0;
}

async function main(): Promise<void> {
  const { cmd, positional, flags } = parseFlags(process.argv.slice(2));
  let code = 0;
  switch (cmd) {
    case 'doctor':
      code = await cmdDoctor();
      break;
    case 'list-tasks':
      code = cmdListTasks();
      break;
    case 'list-vendors':
      code = cmdListVendors();
      break;
    case 'judge':
      code = await cmdJudge(flags);
      break;
    case 'verify-oracle':
      code = await cmdVerifyOracle(flags);
      break;
    case 'verify-ledger':
      code = await cmdVerifyLedger(positional);
      break;
    case 'run-model':
      code = await cmdRunModel(flags);
      break;
    case 'run-byo':
      code = await cmdRunByo(flags);
      break;
    case 'report':
      code = await cmdReport(flags);
      break;
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      code = 0;
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      code = 2;
  }
  process.exit(code);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(2);
});
