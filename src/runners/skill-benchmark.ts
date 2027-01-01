import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseCliAgentUsage } from '../core/cli-token-parser.js';
import {
  buildNativeAgentInvocation,
  buildSandboxNativeAgentPrompt,
  extractNativeAgentSummary,
  type NativeAgentId,
} from '../core/native-agents.js';
import {
  compareSkillAbRuns,
  renderSkillAbMarkdown,
  synthesizeSkillPatchSuggestions,
  type SkillEvolutionReport,
  type SkillFailureEvidence,
  type SkillRunOutcome,
} from '../core/skill-eval.js';
import type { EdaDriverPort, JudgeReport, TaskSpec } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { judgeProject } from '../judge/five-layer-judge.js';

export interface SkillAgentExecContext {
  arm: 'baseline' | 'with-skill';
  command: string;
  args: string[];
  prompt: string;
  cwd: string;
  eprj3Path: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  skillInstalledPath?: string;
}

export interface SkillAgentExecResult {
  exitCode: number;
  timedOut: boolean;
  infraError?: string;
  stdout: string;
  stderr: string;
  durationMs?: number;
}

export type SkillCustomExecutor = (ctx: SkillAgentExecContext) => Promise<SkillAgentExecResult>;

export type SkillCustomJudge = (opts: {
  arm: 'baseline' | 'with-skill';
  eprj3Path: string;
  outDir: string;
  task?: TaskSpec;
  includePcb?: boolean;
  verifyLcsc?: boolean;
}) => Promise<JudgeReport>;

export interface SkillAbBenchmarkOptions {
  repoRoot: string;
  projectPath: string;
  skillPath: string;
  agentId?: NativeAgentId | string;
  customCommand?: string;
  task?: TaskSpec;
  includePcb?: boolean;
  verifyLcsc?: boolean;
  outDir: string;
  timeoutMs?: number;
  driver?: EdaDriverPort;
  customExecutor?: SkillCustomExecutor;
  customJudge?: SkillCustomJudge;
}

export interface SkillAbBenchmarkResult {
  report: SkillEvolutionReport;
  baselineJudgeReport: JudgeReport;
  withSkillJudgeReport: JudgeReport;
  reportJsonPath: string;
  reportMdPath: string;
  suggestedPatchPath: string;
}

async function resolveProjectTarget(projectPath: string): Promise<{ fixtureDir: string; eprj3Filename: string; boardName: string }> {
  const abs = path.resolve(projectPath);
  if ((await stat(abs)).isDirectory()) {
    const eprj3 = (await readdir(abs)).find((f) => f.endsWith('.eprj3'));
    if (!eprj3) throw new Error(`NO_EPRJ3_IN_DIR: expected a .eprj3 file inside ${abs}`);
    return { fixtureDir: abs, eprj3Filename: eprj3, boardName: path.basename(eprj3, '.eprj3') };
  }
  return { fixtureDir: path.dirname(abs), eprj3Filename: path.basename(abs), boardName: path.basename(abs, '.eprj3') };
}

function extractSkillName(skillMarkdown: string, skillPath: string): string {
  const fm = skillMarkdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  const nameLine = fm?.[1]?.match(/^\s*name:\s*['"]?([^'"\r\n]+)['"]?\s*$/m);
  if (nameLine?.[1]?.trim()) return nameLine[1].trim();
  const base = path.basename(skillPath);
  return base.toUpperCase() === 'SKILL.MD' ? path.basename(path.dirname(path.resolve(skillPath))) : path.basename(skillPath, path.extname(skillPath));
}

function buildCleanEnv(extra: Record<string, string | undefined>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k !== 'CLAUDECODE' && !k.startsWith('CLAUDE_CODE_')) env[k] = v;
  }
  return { ...env, ...extra };
}

function firstStderrLine(stderr: string): string {
  return stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 240) ?? '';
}

function detectExecInfraError(execRes: SkillAgentExecResult, command: string): string | undefined {
  if (execRes.infraError && execRes.infraError.trim()) return execRes.infraError.trim();
  if (execRes.timedOut) return `AGENT_TIMEOUT: ${command}`;
  if (execRes.stderr.includes('SPAWN_ERROR:')) {
    const line = execRes.stderr.split(/\r?\n/).find((l) => l.includes('SPAWN_ERROR:'))?.trim();
    return line || `SPAWN_ERROR: ${command}`;
  }
  if (execRes.exitCode === 127) {
    return `SPAWN_ENOENT (exit 127): ${firstStderrLine(execRes.stderr) || command}`;
  }
  if (execRes.exitCode === 126) {
    return `SPAWN_EACCES (exit 126): ${firstStderrLine(execRes.stderr) || command}`;
  }
  if (
    process.platform === 'win32' &&
    (execRes.exitCode === 9009 || /is not recognized as an internal or external command/i.test(execRes.stderr))
  ) {
    return `SPAWN_ENOENT (exit ${execRes.exitCode}): ${firstStderrLine(execRes.stderr) || command}`;
  }
  return undefined;
}

async function defaultExecuteAgent(ctx: SkillAgentExecContext, useShellCommand: boolean): Promise<SkillAgentExecResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnInfraError: string | undefined;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    const isPosix = process.platform !== 'win32';

    const child = spawn(ctx.command, useShellCommand ? [] : ctx.args, {
      cwd: ctx.cwd,
      env: ctx.env as NodeJS.ProcessEnv,
      shell: useShellCommand,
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
          // fall back to direct signal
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
    }, ctx.timeoutMs);

    child.stdout?.on('data', (b: Buffer) => { if (stdout.length < 2 * 1024 * 1024) stdout += b.toString('utf8'); });
    child.stderr?.on('data', (b: Buffer) => { if (stderr.length < 512 * 1024) stderr += b.toString('utf8'); });

    const finish = (rawCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const exitCode = timedOut ? 124 : typeof rawCode === 'number' ? rawCode : spawnInfraError ? 127 : 1;
      const draft: SkillAgentExecResult = {
        exitCode,
        timedOut,
        infraError: spawnInfraError,
        stdout,
        stderr,
        durationMs: Date.now() - t0,
      };
      const infraError = detectExecInfraError(draft, ctx.command);
      resolve({
        ...draft,
        ...(infraError ? { infraError } : {}),
      });
    };

    child.on('error', (err: NodeJS.ErrnoException) => {
      const codeTag = err.code ?? 'SPAWN_ERROR';
      spawnInfraError = `SPAWN_${codeTag}: ${err.message}`;
      stderr += `${stderr ? '\n' : ''}SPAWN_ERROR: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => finish(code));
  });
}

function extractFailuresFromJudgeReport(report: JudgeReport): SkillFailureEvidence[] {
  const out: SkillFailureEvidence[] = [];
  for (const layer of report.layers) {
    for (const f of layer.findings) {
      if (f.severity !== 'info') out.push({ taskId: report.taskId ?? undefined, layer: layer.layer, code: f.code, message: f.message, location: f.location });
    }
  }
  return out;
}

/**
 * Isolated A/B hardware Skill benchmark runner (Arm A: baseline, Arm B: with-skill).
 * Judges both sandboxes independently with `judgeProject`, compares A/B outcomes (INV-NDD-2),
 * synthesizes verifier-guided patch rules, writes all 3 reports, and cleans up temporary sandboxes.
 */
export async function runSkillAbBenchmark(opts: SkillAbBenchmarkOptions): Promise<SkillAbBenchmarkResult> {
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const absSkillPath = path.resolve(opts.skillPath);
  const skillMarkdown = await readFile(absSkillPath, 'utf8');
  const skillSha256 = createHash('sha256').update(skillMarkdown, 'utf8').digest('hex');
  const skillName = extractSkillName(skillMarkdown, absSkillPath);

  const target = await resolveProjectTarget(opts.projectPath);
  const runPrefix = `skill-ab-${Date.now()}`;
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const resolvedAgentId = opts.customCommand ? 'custom' : String(opts.agentId ?? 'claude');

  const mcpConfigPath = path.join(outDir, 'eda-bench-mcp.json');
  const cliEntryPath = path.join(path.resolve(opts.repoRoot), 'dist', 'cli.js');
  await writeFile(mcpConfigPath, `${JSON.stringify({ mcpServers: { 'eda-bench': { command: 'node', args: [cliEntryPath, 'mcp'] } } }, null, 2)}\n`, 'utf8');

  const runArm = async (arm: 'baseline' | 'with-skill'): Promise<{ outcome: SkillRunOutcome; judgeReport: JudgeReport }> => {
    const armOutDir = path.join(outDir, arm);
    await mkdir(armOutDir, { recursive: true });
    const sandbox = await createSandboxCopy(target.fixtureDir, target.eprj3Filename, `${runPrefix}-${arm}`);
    const t0 = Date.now();
    try {
      let skillInstalledPath: string | undefined;
      if (arm === 'with-skill') {
        skillInstalledPath = path.join(sandbox.sandboxDir, '.agents', 'skills', 'target', 'SKILL.md');
        await mkdir(path.dirname(skillInstalledPath), { recursive: true });
        await writeFile(skillInstalledPath, skillMarkdown, 'utf8');
      }

      const basePrompt = buildSandboxNativeAgentPrompt({
        boardName: target.boardName,
        sandboxEprj3Path: sandbox.eprj3Path,
        goal: opts.task?.prompt,
        includePcb: opts.includePcb,
      });
      const prompt = arm === 'with-skill'
        ? `## Active Hardware Engineering Skill Rules\n\n${skillMarkdown.trim()}\n\n---\n\n${basePrompt}`
        : basePrompt;
      const inv = opts.customCommand ? null : buildNativeAgentInvocation(resolvedAgentId, { prompt, mcpConfigPath });
      const execCtx: SkillAgentExecContext = {
        arm,
        command: opts.customCommand ?? inv!.command,
        args: inv ? inv.args : [],
        prompt,
        cwd: sandbox.sandboxDir,
        eprj3Path: sandbox.eprj3Path,
        env: buildCleanEnv({
          EDA_BENCH_ARM: arm,
          EDA_BENCH_SANDBOX_DIR: sandbox.sandboxDir,
          EDA_BENCH_PROJECT: sandbox.eprj3Path,
          EDA_BENCH_PROMPT: prompt,
          ...(skillInstalledPath ? { EDA_BENCH_SKILL_PATH: skillInstalledPath } : {}),
        }),
        timeoutMs,
        skillInstalledPath,
      };
      const execRes = opts.customExecutor
        ? await opts.customExecutor(execCtx)
        : await defaultExecuteAgent(execCtx, Boolean(opts.customCommand));
      await writeFile(path.join(armOutDir, 'agent-stdout.log'), execRes.stdout, 'utf8');
      await writeFile(path.join(armOutDir, 'agent-stderr.log'), execRes.stderr, 'utf8');

      const judgeOutDir = path.join(armOutDir, 'judge');
      const judgeReport = opts.customJudge
        ? await opts.customJudge({ arm, eprj3Path: sandbox.eprj3Path, outDir: judgeOutDir, task: opts.task, includePcb: opts.includePcb, verifyLcsc: opts.verifyLcsc })
        : await judgeProject({ eprj3Path: sandbox.eprj3Path, outDir: judgeOutDir, task: opts.task, runId: `${runPrefix}-${arm}-judge`, includePcb: opts.includePcb, driver: opts.driver });

      const usage = parseCliAgentUsage(execRes.stdout, execRes.stderr);
      const infraError = detectExecInfraError(execRes, execCtx.command);
      const infraFailed = Boolean(infraError);
      const outcome: SkillRunOutcome = {
        arm,
        verdict: infraFailed ? 'ERROR' : judgeReport.verdict,
        score: infraFailed ? 0 : judgeReport.score,
        durationMs: execRes.durationMs ?? Date.now() - t0,
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        ...(infraError ? { infraError } : {}),
        inputTokens: usage.inputTokens + usage.cachedInputTokens,
        outputTokens: usage.outputTokens,
        layers: judgeReport.layers,
        summary: infraError ?? extractNativeAgentSummary(execRes.stdout, execRes.stderr),
      };
      return { outcome, judgeReport };
    } finally {
      await sandbox.cleanup();
    }
  };

  const baselineRun = await runArm('baseline');
  const withSkillRun = await runArm('with-skill');
  const comparison = compareSkillAbRuns(baselineRun.outcome, withSkillRun.outcome, { name: skillName, path: absSkillPath, sha256: skillSha256 });
  const { suggestions, patchMarkdown } = comparison.verdict === 'INFRA_ERROR'
    ? {
        suggestions: [],
        patchMarkdown: '## Verifier-Guided Skill Patch\n\nSkipped: A/B benchmark ended in `INFRA_ERROR` (no patch rules synthesized from an incomplete/unlaunched run).\n',
      }
    : synthesizeSkillPatchSuggestions(extractFailuresFromJudgeReport(withSkillRun.judgeReport), skillMarkdown);

  const report: SkillEvolutionReport = {
    schemaVersion: 'eda-bench.skill-eval/v1',
    timestamp: new Date().toISOString(),
    projectPath: path.resolve(opts.projectPath),
    agentId: resolvedAgentId,
    taskId: opts.task?.id ?? null,
    comparison,
    suggestions,
    patchMarkdown,
  };

  const reportJsonPath = path.join(outDir, 'skill-ab-report.json');
  const reportMdPath = path.join(outDir, 'skill-ab-report.md');
  const suggestedPatchPath = path.join(outDir, 'suggested-skill-patch.md');
  await writeFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(reportMdPath, renderSkillAbMarkdown(report), 'utf8');
  await writeFile(suggestedPatchPath, patchMarkdown, 'utf8');

  return { report, baselineJudgeReport: baselineRun.judgeReport, withSkillJudgeReport: withSkillRun.judgeReport, reportJsonPath, reportMdPath, suggestedPatchPath };
}
