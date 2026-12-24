import { exec } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseCliAgentUsage } from '../core/cli-token-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { ContextMode, JudgeReport, TaskSpec, TrialSummaryRecord } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { detectCli } from '../drivers/lceda-cli.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { EventLedger, verifyEventLedger } from '../ledger/hash-ledger.js';

const execAsync = promisify(exec);

export interface ByoRunOptions {
  agentName: string;
  modelLabel: string;
  command: string;
  task: TaskSpec;
  fixtureDir: string;
  outDir: string;
  contextMode?: ContextMode;
  injectFault: boolean;
  timeoutMs?: number;
}

export interface ByoRunResult {
  summary: TrialSummaryRecord;
  report: JudgeReport;
  agentExitCode: number;
}

export async function runByoAgent(opts: ByoRunOptions): Promise<ByoRunResult> {
  const startMs = Date.now();
  const safeAgent = opts.agentName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const runId = `byo-${safeAgent}-${opts.task.id}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const ledger = new EventLedger(runId, path.join(outDir, 'events.jsonl'));
  const detection = await detectCli();
  if (!detection.ok) throw new Error(`CLI_NOT_FOUND: ${detection.warnings.join('; ')}`);

  const sandbox = await createSandboxCopy(opts.fixtureDir, opts.task.eprj3Filename, runId);
  await ledger.record('SANDBOX_CREATED', {
    agentName: opts.agentName,
    taskId: opts.task.id,
    sandboxDir: sandbox.sandboxDir,
  });

  let agentExitCode = 0;
  let stdout = '';
  let stderr = '';

  try {
    if (opts.injectFault && opts.task.faultInjection) {
      await opts.task.faultInjection.apply(sandbox.sandboxDir);
    }

    const taskMetaPath = path.join(outDir, 'task-context.json');
    await writeFile(
      taskMetaPath,
      `${JSON.stringify(
        {
          taskId: opts.task.id,
          title: opts.task.title,
          category: opts.task.category,
          prompt: opts.task.prompt,
          followUpTurns: opts.task.followUpTurns ?? [],
          eprj3Path: sandbox.eprj3Path,
          sandboxDir: sandbox.sandboxDir,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    const cleanEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) continue;
      cleanEnv[k] = v;
    }
    const usagePath = path.join(outDir, 'agent-usage.json');

    try {
      const res = await execAsync(opts.command, {
        cwd: sandbox.sandboxDir,
        timeout: opts.timeoutMs ?? 240_000,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...cleanEnv,
          EDA_BENCH_PROJECT: sandbox.eprj3Path,
          EDA_BENCH_DIR: sandbox.sandboxDir,
          EDA_BENCH_PROMPT: opts.task.prompt,
          EDA_BENCH_CLI: detection.executable,
          EDA_BENCH_TASK_ID: opts.task.id,
          EDA_BENCH_TASK_JSON: taskMetaPath,
          EDA_BENCH_CONTEXT_MODE: opts.contextMode ?? 'managed',
          EDA_BENCH_USAGE_OUT: usagePath,
        },
      });
      stdout = String(res.stdout ?? '');
      stderr = String(res.stderr ?? '');
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      agentExitCode = typeof e.code === 'number' ? e.code : 1;
      stdout = String(e.stdout ?? '');
      stderr = String(e.stderr ?? e.message ?? err);
    }

    await writeFile(path.join(outDir, 'agent-stdout.log'), stdout, 'utf8');
    await writeFile(path.join(outDir, 'agent-stderr.log'), stderr, 'utf8');

    const report = await judgeProject({
      eprj3Path: sandbox.eprj3Path,
      outDir: path.join(outDir, 'judge'),
      task: opts.task,
      runId: `${runId}-judge`,
    });

    await ledger.record('RUN_COMPLETE', { agentExitCode, verdict: report.verdict, score: report.score });
    const ledgerCheck = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
    const tax = classifyFailure(report);
    const l4 = report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const l4Checked = Number(l4?.metrics.assertionsChecked ?? 0);
    const l4Failed = Number(l4?.metrics.assertionsFailed ?? 0);
    const constraintRetentionPct =
      l4Checked > 0 ? Number((((l4Checked - l4Failed) / l4Checked) * 100).toFixed(1)) : null;

    let usageStats: {
      inputTokens?: number;
      outputTokens?: number;
      estimatedUsd?: number;
      turns?: number;
      toolCalls?: number;
    } = {};
    try {
      usageStats = JSON.parse(await readFile(usagePath, 'utf8'));
    } catch {
      // optional sidecar — fall back to auto-parsing CLI agent JSON/JSONL stdout/stderr
    }
    const parsedUsage = parseCliAgentUsage(stdout, stderr);
    const inputTokens =
      usageStats.inputTokens ?? parsedUsage.inputTokens + parsedUsage.cachedInputTokens;
    const outputTokens = usageStats.outputTokens ?? parsedUsage.outputTokens;
    const estimatedUsd = usageStats.estimatedUsd ?? parsedUsage.estimatedUsd;
    const turns = usageStats.turns ?? parsedUsage.turns;

    const summary: TrialSummaryRecord = {
      runId,
      timestamp: new Date().toISOString(),
      vendor: opts.agentName,
      model: opts.modelLabel,
      agentKind: 'byo-agent',
      contextMode: opts.contextMode ?? 'managed',
      taskId: opts.task.id,
      taskCategory: opts.task.category,
      verdict: report.verdict,
      score: report.score,
      failureMode: tax.primary,
      totalDurationMs: Date.now() - startMs,
      inputTokens,
      outputTokens,
      estimatedUsd,
      turns,
      toolCalls: usageStats.toolCalls ?? turns,
      failedToolCalls: agentExitCode === 0 ? 0 : 1,
      constraintRetentionPct,
      ledgerVerified: ledgerCheck.ok,
      reproCommand: `node dist/cli.js run-byo --agent-name "${opts.agentName}" --model "${opts.modelLabel}" --context-mode ${opts.contextMode ?? 'managed'} --task ${opts.task.id} --cmd "${opts.command.replace(/"/g, '\\"')}"`,
      schematicPngRelPath: report.artifacts.schematicPngPath
        ? path.relative(outDir, report.artifacts.schematicPngPath)
        : undefined,
    };

    await writeFile(path.join(outDir, 'trial-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    return { summary, report, agentExitCode };
  } finally {
    await sandbox.cleanup();
    await ledger.record('SANDBOX_CLEANED', { sandboxDir: sandbox.sandboxDir });
  }
}
