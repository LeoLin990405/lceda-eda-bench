import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseCliAgentUsage } from '../core/cli-token-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type {
  ContextMode,
  EdaDriverPort,
  FailureMode,
  JudgeReport,
  TaskSpec,
  TrialSummaryRecord,
  Verdict,
} from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { detectCli } from '../drivers/lceda-cli.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { EventLedger, verifyEventLedger } from '../ledger/hash-ledger.js';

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
  driver?: EdaDriverPort;
}

export interface ByoRunResult {
  summary: TrialSummaryRecord;
  report: JudgeReport;
  agentExitCode: number;
  timedOut: boolean;
  spawnError?: string;
  signal?: NodeJS.Signals | null;
}

interface ByoSubprocessResult {
  exitCode: number;
  timedOut: boolean;
  spawnError?: string;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function firstNonEmptyLine(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 240) ?? '';
}

function runByoSubprocess(
  command: string,
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<ByoSubprocessResult> {
  const MAX_STDOUT = 32 * 1024 * 1024;
  const MAX_STDERR = 4 * 1024 * 1024;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError: string | undefined;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    const isPosix = process.platform !== 'win32';

    const child = spawn(command, [], {
      cwd: opts.cwd,
      env: opts.env,
      shell: true,
      detached: isPosix,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const terminateChild = (sig: NodeJS.Signals): void => {
      if (isPosix && typeof child.pid === 'number') {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // fall back to direct child signal
        }
      } else if (!isPosix && typeof child.pid === 'number') {
        try {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          return;
        } catch {
          // fall back to child.kill
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore if already exited
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild('SIGTERM');
      killTimer = setTimeout(() => {
        terminateChild('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 500);
      killTimer.unref();
    }, opts.timeoutMs);

    child.stdout?.on('data', (b: Buffer) => {
      if (stdout.length < MAX_STDOUT) stdout += b.toString('utf8');
    });
    child.stderr?.on('data', (b: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += b.toString('utf8');
    });

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);

      if (timedOut) {
        resolve({ exitCode: 124, timedOut: true, spawnError, signal, stdout, stderr });
        return;
      }
      if (spawnError) {
        resolve({ exitCode: typeof code === 'number' ? code : 127, timedOut: false, spawnError, signal, stdout, stderr });
        return;
      }
      if (code === 127) {
        const msg = `ENOENT: command not found (exit 127): ${firstNonEmptyLine(stderr) || command}`;
        resolve({ exitCode: 127, timedOut: false, spawnError: msg, signal, stdout, stderr });
        return;
      }
      if (code === 126) {
        const msg = `EACCES: command not executable (exit 126): ${firstNonEmptyLine(stderr) || command}`;
        resolve({ exitCode: 126, timedOut: false, spawnError: msg, signal, stdout, stderr });
        return;
      }
      if (
        process.platform === 'win32' &&
        (code === 9009 || /is not recognized as an internal or external command/i.test(stderr))
      ) {
        const exitCode = typeof code === 'number' ? code : 127;
        const msg = `ENOENT: command not found (exit ${exitCode}): ${firstNonEmptyLine(stderr) || command}`;
        resolve({ exitCode, timedOut: false, spawnError: msg, signal, stdout, stderr });
        return;
      }
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        timedOut: false,
        spawnError: undefined,
        signal,
        stdout,
        stderr,
      });
    };

    child.on('error', (err: NodeJS.ErrnoException) => {
      const codeTag = err.code ?? 'SPAWN_ERROR';
      spawnError = `${codeTag}: ${err.message}`;
      stderr += `${stderr ? '\n' : ''}SPAWN_ERROR: ${spawnError}`;
      finish(127, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export async function runByoAgent(opts: ByoRunOptions): Promise<ByoRunResult> {
  const startMs = Date.now();
  const safeAgent = opts.agentName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const runId = `byo-${safeAgent}-${opts.task.id}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const ledger = new EventLedger(runId, path.join(outDir, 'events.jsonl'));
  let cliExecutable: string;
  if (opts.driver) {
    cliExecutable = opts.driver.executable;
  } else {
    const detection = await detectCli();
    if (!detection.ok) throw new Error(`CLI_NOT_FOUND: ${detection.warnings.join('; ')}`);
    cliExecutable = detection.executable;
  }

  const sandbox = await createSandboxCopy(opts.fixtureDir, opts.task.eprj3Filename, runId);
  await ledger.record('SANDBOX_CREATED', {
    agentName: opts.agentName,
    taskId: opts.task.id,
    sandboxDir: sandbox.sandboxDir,
  });

  let agentExitCode = 0;
  let timedOut = false;
  let spawnError: string | undefined;
  let signal: NodeJS.Signals | null = null;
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

    const proc = await runByoSubprocess(opts.command, {
      cwd: sandbox.sandboxDir,
      timeoutMs: opts.timeoutMs ?? 240_000,
      env: {
        ...cleanEnv,
        EDA_BENCH_PROJECT: sandbox.eprj3Path,
        EDA_BENCH_DIR: sandbox.sandboxDir,
        EDA_BENCH_PROMPT: opts.task.prompt,
        EDA_BENCH_CLI: cliExecutable,
        EDA_BENCH_TASK_ID: opts.task.id,
        EDA_BENCH_TASK_JSON: taskMetaPath,
        EDA_BENCH_CONTEXT_MODE: opts.contextMode ?? 'managed',
        EDA_BENCH_USAGE_OUT: usagePath,
      },
    });
    agentExitCode = proc.exitCode;
    timedOut = proc.timedOut;
    spawnError = proc.spawnError;
    signal = proc.signal;
    stdout = proc.stdout;
    stderr = proc.stderr;

    await writeFile(path.join(outDir, 'agent-stdout.log'), stdout, 'utf8');
    await writeFile(
      path.join(outDir, 'agent-stderr.log'),
      stderr || (spawnError ? `${spawnError}\n` : timedOut ? `AGENT_TIMEOUT after ${opts.timeoutMs ?? 240_000}ms\n` : ''),
      'utf8',
    );

    const report = await judgeProject({
      eprj3Path: sandbox.eprj3Path,
      outDir: path.join(outDir, 'judge'),
      task: opts.task,
      runId: `${runId}-judge`,
      driver: opts.driver,
    });

    const isAgentInfraError = timedOut || Boolean(spawnError);
    const tax = classifyFailure(report);
    const summaryVerdict: Verdict = isAgentInfraError ? 'ERROR' : report.verdict;
    const summaryScore = isAgentInfraError ? 0 : report.score;
    const summaryFailureMode: FailureMode = timedOut
      ? ('INFRA_AGENT_TIMEOUT' as unknown as FailureMode)
      : spawnError
        ? ('INFRA_AGENT_SPAWN_ERROR' as unknown as FailureMode)
        : tax.primary;

    if (isAgentInfraError) {
      await ledger.record('RUN_ERROR', {
        agentExitCode,
        timedOut,
        spawnError: spawnError ?? null,
        signal,
        failureMode: summaryFailureMode,
        diagnosticReportVerdict: report.verdict,
        diagnosticReportScore: report.score,
      });
    }
    await ledger.record('RUN_COMPLETE', {
      agentExitCode,
      timedOut,
      spawnError: spawnError ?? null,
      signal,
      verdict: summaryVerdict,
      score: summaryScore,
      failureMode: summaryFailureMode,
      diagnosticReportVerdict: report.verdict,
      diagnosticReportScore: report.score,
    });
    const ledgerCheck = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
    const l4 = report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const l4Checked = Number(l4?.metrics.assertionsChecked ?? 0);
    const l4Failed = Number(l4?.metrics.assertionsFailed ?? 0);
    const constraintRetentionPct =
      !isAgentInfraError && l4Checked > 0
        ? Number((((l4Checked - l4Failed) / l4Checked) * 100).toFixed(1))
        : null;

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
      verdict: summaryVerdict,
      score: summaryScore,
      failureMode: summaryFailureMode,
      totalDurationMs: Date.now() - startMs,
      inputTokens,
      outputTokens,
      estimatedUsd,
      turns,
      toolCalls: usageStats.toolCalls ?? turns,
      failedToolCalls: agentExitCode === 0 && !isAgentInfraError ? 0 : 1,
      constraintRetentionPct,
      ledgerVerified: ledgerCheck.ok,
      reproCommand: `node dist/cli.js run-byo --agent-name "${opts.agentName}" --model "${opts.modelLabel}" --context-mode ${opts.contextMode ?? 'managed'} --task ${opts.task.id} --cmd "${opts.command.replace(/"/g, '\\"')}"`,
      schematicPngRelPath: report.artifacts.schematicPngPath
        ? path.relative(outDir, report.artifacts.schematicPngPath)
        : undefined,
    };

    await writeFile(path.join(outDir, 'trial-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    return { summary, report, agentExitCode, timedOut, spawnError, signal };
  } finally {
    await sandbox.cleanup();
    await ledger.record('SANDBOX_CLEANED', { sandboxDir: sandbox.sandboxDir });
  }
}
