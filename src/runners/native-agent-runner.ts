import { execFile, spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseCliAgentUsage } from '../core/cli-token-parser.js';
import {
  buildNativeAgentInvocation,
  buildSandboxNativeAgentPrompt,
  NATIVE_AGENT_ADAPTERS,
  parseNativeAgentVersion,
  type NativeAgentId,
  type NativeAgentStatus,
} from '../core/native-agents.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import type { VisionInspectResponse } from '../providers/vision-inspector.js';
import { verifyBoardUnified } from './board-photo-runner.js';

const execFileAsync = promisify(execFile);

export type NativeAgentProbeFn = (
  command: string,
  args: string[],
) => Promise<{ ok: boolean; version?: string }>;

export type NativeAgentExecFn = (opts: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  onChunk?: (line: string) => void;
}) => Promise<{ exitCode: number; timedOut: boolean; stdout: string; stderr: string }>;

export interface NativeAgentSandboxRunOptions {
  agentId: NativeAgentId | string;
  repoRoot: string;
  boardName: string;
  projectPath?: string;
  contractId?: string;
  photoPath?: string;
  goal?: string;
  includePcb?: boolean;
  verifyLcsc?: boolean;
  decisionsStorePath?: string;
  outDir: string;
  timeoutMs?: number;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  vlmInspector?: (req: unknown) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
  onStage?: (stage: string, message: string) => void;
  execAgentFn?: NativeAgentExecFn;
}

export interface NativeAgentSandboxRunResult {
  agentId: NativeAgentId;
  agentName: string;
  agentVersion?: string;
  command: string;
  argsCount: number;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd?: number;
  turns: number;
  stdoutTail: string;
  stderrTail: string;
  prompt: string;
  verifyResult: Awaited<ReturnType<typeof verifyBoardUnified>>;
  summaryPath: string;
}

async function defaultProbeCommand(command: string, args: string[]): Promise<{ ok: boolean; version?: string }> {
  try {
    const res = await execFileAsync(command, args, {
      timeout: 3500,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    return { ok: true, version: parseNativeAgentVersion(out) };
  } catch {
    return { ok: false };
  }
}

/**
 * Probes locally installed native AI Agent CLIs in parallel (non-invasive `--version` check).
 */
export async function detectNativeAgents(probeFn: NativeAgentProbeFn = defaultProbeCommand): Promise<NativeAgentStatus[]> {
  return Promise.all(
    NATIVE_AGENT_ADAPTERS.map(async (adapter) => {
      const probed = await probeFn(adapter.command, adapter.versionArgs);
      return {
        id: adapter.id,
        displayName: adapter.displayName,
        command: adapter.command,
        available: probed.ok,
        version: probed.version,
        supportsMcpConfig: adapter.supportsMcpConfig,
      };
    }),
  );
}

function defaultExecAgent(opts: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  onChunk?: (line: string) => void;
}): Promise<{ exitCode: number; timedOut: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env as NodeJS.ProcessEnv,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500).unref();
    }, opts.timeoutMs);

    const pushChunk = (buf: Buffer, isErr: boolean): void => {
      const text = buf.toString('utf8');
      if (isErr) {
        if (stderr.length < 512 * 1024) stderr += text;
      } else if (stdout.length < 2 * 1024 * 1024) {
        stdout += text;
      }
      const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (line && opts.onChunk) opts.onChunk(line.slice(0, 180));
    };

    child.stdout?.on('data', (b: Buffer) => pushChunk(b, false));
    child.stderr?.on('data', (b: Buffer) => pushChunk(b, true));

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, timedOut, stdout, stderr });
    };

    child.on('error', (err) => {
      stderr += `\nSPAWN_ERROR: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => {
      finish(typeof code === 'number' ? code : timedOut ? 124 : 1);
    });
  });
}

function tailText(text: string, maxChars = 1600): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `…${trimmed.slice(trimmed.length - maxChars)}`;
}

/**
 * Runs a user's native AI Agent CLI (Claude Code / Codex / Cursor Agent / OpenCode / Gemini CLI)
 * inside an isolated EDA-Bench sandbox copy of the target board, then independently judges
 * the sandbox outcome with EDA-Bench's deterministic 5-layer hardware verification pipeline.
 */
export async function runNativeAgentInSandbox(
  opts: NativeAgentSandboxRunOptions,
): Promise<NativeAgentSandboxRunResult> {
  const startMs = Date.now();
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const runId = `native-${String(opts.agentId).replace(/[^a-z0-9_-]/gi, '_')}-${Date.now()}`;
  const cliEntryPath = path.join(path.resolve(opts.repoRoot), 'dist', 'cli.js');
  const mcpConfigPath = path.join(outDir, 'eda-bench-mcp.json');
  await writeFile(
    mcpConfigPath,
    `${JSON.stringify(
      {
        mcpServers: {
          'eda-bench': {
            command: 'node',
            args: [cliEntryPath, 'mcp'],
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  let sandboxCleanup: (() => Promise<void>) | undefined;
  let sandboxDir: string;
  let sandboxEprj3Path: string | undefined;

  if (opts.projectPath) {
    const absProj = path.resolve(opts.projectPath);
    const fixtureDir = absProj.toLowerCase().endsWith('.eprj3') ? path.dirname(absProj) : absProj;
    const eprj3Filename = absProj.toLowerCase().endsWith('.eprj3') ? path.basename(absProj) : `${opts.boardName}.eprj3`;
    const sandbox = await createSandboxCopy(fixtureDir, eprj3Filename, runId);
    sandboxDir = sandbox.sandboxDir;
    sandboxEprj3Path = sandbox.eprj3Path;
    sandboxCleanup = () => sandbox.cleanup();
  } else {
    sandboxDir = path.join(os.tmpdir(), `eda-native-sandbox-${runId}`);
    await mkdir(sandboxDir, { recursive: true });
    sandboxCleanup = () => rm(sandboxDir, { recursive: true, force: true });
  }

  try {
    const prompt = buildSandboxNativeAgentPrompt({
      boardName: opts.boardName,
      sandboxEprj3Path,
      photoPath: opts.photoPath,
      contractId: opts.contractId,
      goal: opts.goal,
      includePcb: opts.includePcb,
    });

    const invocation = buildNativeAgentInvocation(opts.agentId, {
      prompt,
      mcpConfigPath: mcpConfigPath,
    });

    opts.onStage?.('AGENT_START', `${invocation.adapter.displayName} 正在隔离沙箱中运行…`);

    const cleanEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) continue;
      cleanEnv[k] = v;
    }
    cleanEnv.EDA_BENCH_SANDBOX_DIR = sandboxDir;
    if (sandboxEprj3Path) cleanEnv.EDA_BENCH_PROJECT = sandboxEprj3Path;

    const execFn = opts.execAgentFn ?? defaultExecAgent;
    const agentRes = await execFn({
      command: invocation.command,
      args: invocation.args,
      cwd: sandboxDir,
      env: cleanEnv,
      timeoutMs: opts.timeoutMs ?? 180_000,
      onChunk: (line) => opts.onStage?.('AGENT_OUTPUT', line),
    });

    await writeFile(path.join(outDir, 'native-agent-stdout.log'), agentRes.stdout, 'utf8');
    await writeFile(path.join(outDir, 'native-agent-stderr.log'), agentRes.stderr, 'utf8');

    opts.onStage?.('DETERMINISTIC_JUDGE', '原生 Agent 已结束，正在用确定性 5 层引擎客观裁决…');

    const verifyResult = await verifyBoardUnified({
      projectPath: sandboxEprj3Path,
      contractId: !sandboxEprj3Path ? opts.contractId : undefined,
      photoPath: opts.photoPath,
      includePcb: opts.includePcb !== false,
      verifyLcsc: opts.verifyLcsc !== false,
      decisionsStorePath: opts.decisionsStorePath,
      outDir: path.join(outDir, 'verify'),
      driver: opts.driver,
      catalogClient: opts.catalogClient,
      vlmInspector: opts.vlmInspector as Parameters<typeof verifyBoardUnified>[0]['vlmInspector'],
      lcscSearchFn: opts.lcscSearchFn,
    });

    const usage = parseCliAgentUsage(agentRes.stdout, agentRes.stderr);
    const result: NativeAgentSandboxRunResult = {
      agentId: invocation.adapter.id,
      agentName: invocation.adapter.displayName,
      command: invocation.command,
      argsCount: invocation.args.length,
      exitCode: agentRes.exitCode,
      timedOut: agentRes.timedOut,
      durationMs: Date.now() - startMs,
      inputTokens: usage.inputTokens + usage.cachedInputTokens,
      outputTokens: usage.outputTokens,
      estimatedUsd: usage.estimatedUsd,
      turns: usage.turns,
      stdoutTail: tailText(agentRes.stdout),
      stderrTail: tailText(agentRes.stderr, 800),
      prompt,
      verifyResult,
      summaryPath: path.join(outDir, 'native-agent-run.json'),
    };

    await writeFile(
      result.summaryPath,
      `${JSON.stringify({ ...result, verifyResult: { boardName: verifyResult.boardName, scorecard: verifyResult.scorecard } }, null, 2)}\n`,
      'utf8',
    );
    return result;
  } finally {
    if (sandboxCleanup) await sandboxCleanup().catch(() => {});
  }
}
