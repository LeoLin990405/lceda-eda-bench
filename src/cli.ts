#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectCli, LcedaCliDriver } from './cli-driver.js';
import { judgeProject } from './judge.js';
import { createSandboxCopy } from './sandbox.js';
import { findTask, TASK_REGISTRY } from './tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseFlags(argv: string[]): { cmd: string; flags: Record<string, string | boolean> } {
  const cmd = argv[0] ?? 'help';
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
    }
  }
  return { cmd, flags };
}

function printHelp(): void {
  console.log(`EDA-Bench CLI v0.1.0 (#嘉立创EDA AI生态热身赛)

Usage:
  eda-bench doctor
  eda-bench list-tasks
  eda-bench judge --project <path/to/Project.eprj3> [--task <task-id>] [--out <dir>]
  eda-bench verify-oracle [--task <task-id>] [--out <dir>]

Exit codes:
  0  PASS / command succeeded
  1  FAIL (deterministic defect detected or oracle mismatch)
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
    hasFaultInjector: Boolean(t.faultInjection),
    title: t.title,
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
  console.log(
    JSON.stringify(
      {
        runId: report.runId,
        verdict: report.verdict,
        score: report.score,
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
  const tasks = taskId ? [findTask(taskId)].filter((x): x is NonNullable<typeof x> => Boolean(x)) : TASK_REGISTRY;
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
    oracleOk: boolean;
  }> = [];

  let allOk = true;

  for (const task of tasks) {
    const fixtureDir = path.join(REPO_ROOT, 'fixtures', task.fixtureName);

    // 1. Golden fixture must PASS
    const goldenSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-golden-${Date.now()}`);
    let goldenReport;
    try {
      goldenReport = await judgeProject({
        eprj3Path: goldenSb.eprj3Path,
        outDir: path.join(baseOut, task.id, 'golden'),
        task,
        runId: `${task.id}-golden`,
      });
    } finally {
      await goldenSb.cleanup();
    }

    // 2. Fault-injected fixture must FAIL and include the expected failing layer
    let faultedVerdict = 'SKIPPED';
    let actualFaultLayers: string[] = [];
    let faultOk = true;

    if (task.faultInjection) {
      const faultSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-fault-${Date.now()}`);
      try {
        await task.faultInjection.apply(faultSb.sandboxDir);
        const faultReport = await judgeProject({
          eprj3Path: faultSb.eprj3Path,
          outDir: path.join(baseOut, task.id, 'fault'),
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
      } finally {
        await faultSb.cleanup();
      }
    }

    const oracleOk = goldenReport.verdict === 'PASS' && faultOk;
    if (!oracleOk) allOk = false;
    results.push({
      taskId: task.id,
      goldenVerdict: goldenReport.verdict,
      faultedVerdict,
      expectedFaultLayer: task.faultInjection?.expectedFailingLayer ?? 'NONE',
      actualFaultLayers,
      oracleOk,
    });
  }

  // Verify zero active/leaked CLI sessions remain
  const driver = new LcedaCliDriver(detection.executable);
  const sessList = await driver.listSessions();
  const activeSessions = (sessList.value ?? []).filter((s) => s.status !== 'closed');

  console.log(
    JSON.stringify(
      {
        oraclePassed: allOk && activeSessions.length === 0,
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

async function main(): Promise<void> {
  const { cmd, flags } = parseFlags(process.argv.slice(2));
  let code = 0;
  switch (cmd) {
    case 'doctor':
      code = await cmdDoctor();
      break;
    case 'list-tasks':
      code = cmdListTasks();
      break;
    case 'judge':
      code = await cmdJudge(flags);
      break;
    case 'verify-oracle':
      code = await cmdVerifyOracle(flags);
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
