import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CliDetection, CliEnvelope } from './types.js';

const execFileAsync = promisify(execFile);

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function runRaw(
  executable: string,
  args: string[],
  timeoutMs = 30_000,
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, args, {
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: String(stdout), stderr: String(stderr), exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      stdout: e.stdout ? String(e.stdout) : '',
      stderr: e.stderr ? String(e.stderr) : e.message ?? String(err),
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  }
}

function parseEnvelope<T = unknown>(raw: ExecResult): CliEnvelope<T> {
  const text = raw.stdout.trim();
  if (!text) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_CLI_OUTPUT',
        message: raw.stderr.trim() || `CLI exited with code ${raw.exitCode} and empty stdout`,
      },
    };
  }
  try {
    return JSON.parse(text) as CliEnvelope<T>;
  } catch {
    // Some CLI builds emit diagnostic lines before JSON; scan last JSON line
    const lines = text.split(/\r?\n/).reverse();
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          return JSON.parse(trimmed) as CliEnvelope<T>;
        } catch {
          // keep scanning
        }
      }
    }
    return {
      ok: false,
      error: {
        code: 'INVALID_JSON_OUTPUT',
        message: `Unable to parse CLI JSON output: ${text.slice(0, 300)}`,
      },
    };
  }
}

function parseVersionHeader(helpText: string): {
  edition: 'mainland' | 'international' | 'unknown';
  version: string;
} {
  const firstLine = helpText.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const jlcMatch = firstLine.match(/JLCEDA\s+Pro\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9a-f]+)?)/i);
  if (jlcMatch?.[1]) {
    return { edition: 'mainland', version: jlcMatch[1] };
  }
  const easyMatch = firstLine.match(/EasyEDA\s+Pro\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9a-f]+)?)/i);
  if (easyMatch?.[1]) {
    return { edition: 'international', version: easyMatch[1] };
  }
  return { edition: 'unknown', version: '' };
}

function candidateExecutables(): Array<{ path: string; command: 'lceda-pro' | 'easyeda-pro'; onPath: boolean }> {
  const list: Array<{ path: string; command: 'lceda-pro' | 'easyeda-pro'; onPath: boolean }> = [];
  const envOverride = process.env.EDA_BENCH_CLI?.trim();
  if (envOverride) {
    const cmd = envOverride.toLowerCase().includes('easyeda') ? 'easyeda-pro' : 'lceda-pro';
    list.push({ path: envOverride, command: cmd, onPath: false });
    return list;
  }

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const pathNames: Array<{ name: string; cmd: 'lceda-pro' | 'easyeda-pro' }> =
    process.platform === 'win32'
      ? [
          { name: 'lceda-pro.exe', cmd: 'lceda-pro' },
          { name: 'easyeda-pro.exe', cmd: 'easyeda-pro' },
        ]
      : [
          { name: 'lceda-pro', cmd: 'lceda-pro' },
          { name: 'easyeda-pro', cmd: 'easyeda-pro' },
        ];

  for (const dir of pathDirs) {
    for (const item of pathNames) {
      list.push({ path: path.join(dir, item.name), command: item.cmd, onPath: true });
    }
  }

  if (process.platform === 'darwin') {
    list.push(
      {
        path: '/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro',
        command: 'lceda-pro',
        onPath: false,
      },
      {
        path: '/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA-Pro',
        command: 'easyeda-pro',
        onPath: false,
      },
    );
  } else if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    list.push(
      { path: path.join(pf, 'lceda-pro', 'lceda-pro.exe'), command: 'lceda-pro', onPath: false },
      { path: path.join(pf, 'easyeda-pro', 'easyeda-pro.exe'), command: 'easyeda-pro', onPath: false },
    );
  } else {
    list.push(
      { path: '/opt/lceda-pro/lceda-pro', command: 'lceda-pro', onPath: false },
      { path: '/opt/easyeda-pro/easyeda-pro', command: 'easyeda-pro', onPath: false },
    );
  }

  return list;
}

export async function detectCli(): Promise<CliDetection> {
  const warnings: string[] = [];
  const candidates = candidateExecutables();

  for (const cand of candidates) {
    if (!(await isExecutable(cand.path))) continue;
    const help = await runRaw(cand.path, ['--help'], 15_000);
    if (help.exitCode !== 0 || !help.stdout.trim()) {
      warnings.push(`Found ${cand.path} but --help failed (exit=${help.exitCode})`);
      continue;
    }
    const { edition, version } = parseVersionHeader(help.stdout);
    const docRes = parseEnvelope<{
      endpoint?: string;
      connected?: boolean;
      bridgeVersion?: string | null;
      versionMatch?: boolean | null;
    }>(await runRaw(cand.path, ['doctor'], 15_000));
    const modeRes = parseEnvelope<{ mode?: 'ONLINE' | 'HALF_OFFLINE' | 'OFFLINE' }>(
      await runRaw(cand.path, ['mode', 'query'], 15_000),
    );

    if (!cand.onPath) {
      warnings.push(`CLI detected at ${cand.path} (not on PATH); using absolute path.`);
    }

    return {
      ok: true,
      edition,
      command: cand.command,
      executable: cand.path,
      version,
      onPath: cand.onPath,
      mode: modeRes.ok ? (modeRes.value?.mode ?? 'UNKNOWN') : 'UNKNOWN',
      doctor: {
        ok: docRes.ok,
        connected: Boolean(docRes.value?.connected),
        endpoint: docRes.value?.endpoint ?? null,
        bridgeVersion: docRes.value?.bridgeVersion ?? null,
        versionMatch: docRes.value?.versionMatch ?? null,
      },
      warnings,
    };
  }

  return {
    ok: false,
    edition: 'unknown',
    command: '',
    executable: '',
    version: '',
    onPath: false,
    warnings: [
      ...warnings,
      'No JLCEDA Pro (lceda-pro) or EasyEDA Pro (easyeda-pro) v4.1.70+ executable detected.',
    ],
  };
}

export interface FormatValidateValue {
  ok: boolean;
  input?: {
    kind?: string;
    bytes?: number;
    records?: number;
    path?: string;
  };
  summary?: {
    error: number;
    warning: number;
    info: number;
    byCode?: Record<string, number>;
  };
  problems?: Array<{
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
    hint?: string;
    field?: string;
    fileLine?: number;
    type?: string;
    id?: string;
  }>;
}

export interface SessionInfo {
  sessionId: string;
  renderId?: number;
  status?: string;
  headless?: boolean;
  origin?: string;
  path?: string | null;
  title?: string | null;
}

export class LcedaCliDriver {
  constructor(public readonly executable: string) {}

  async formatValidate(filePath: string, timeoutMs = 30_000): Promise<CliEnvelope<FormatValidateValue>> {
    const raw = await runRaw(
      this.executable,
      ['format', 'validate', '--file', filePath],
      timeoutMs,
    );
    return parseEnvelope<FormatValidateValue>(raw);
  }

  async listSessions(timeoutMs = 15_000): Promise<CliEnvelope<SessionInfo[]>> {
    const raw = await runRaw(this.executable, ['session', 'list'], timeoutMs);
    return parseEnvelope<SessionInfo[]>(raw);
  }

  async openHeadless(projectPath?: string, timeoutMs = 30_000): Promise<CliEnvelope<{ sessionId: string }>> {
    const args = ['open', '--headless', 'true'];
    if (projectPath) {
      args.push('--path', projectPath);
    }
    const raw = await runRaw(this.executable, args, timeoutMs);
    return parseEnvelope<{ sessionId: string }>(raw);
  }

  async closeSession(sessionId: string, timeoutMs = 20_000): Promise<CliEnvelope<unknown>> {
    const closeRes = parseEnvelope(
      await runRaw(
        this.executable,
        ['session', 'close', '--session', sessionId, '--destroy'],
        timeoutMs,
      ),
    );
    if (closeRes.ok) return closeRes;
    // Fallback watchdog abort for stuck CLI-owned headless session
    return parseEnvelope(
      await runRaw(this.executable, ['session', 'abort', '--session', sessionId], timeoutMs),
    );
  }

  async invokeCode<T = unknown>(
    sessionId: string,
    code: string,
    argsObj?: Record<string, unknown>,
    timeoutMs = 90_000,
  ): Promise<CliEnvelope<T>> {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-code-'));
    const codeFile = path.join(tmpDir, 'op.js');
    try {
      await writeFile(codeFile, code, 'utf8');
      const cliArgs = [
        'invoke',
        '--session',
        sessionId,
        '--timeout',
        String(timeoutMs),
        '--code-file',
        codeFile,
      ];
      if (argsObj !== undefined) {
        cliArgs.push('--args', JSON.stringify(argsObj));
      }
      const raw = await runRaw(this.executable, cliArgs, timeoutMs + 15_000);
      return parseEnvelope<T>(raw);
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Managed headless session lifecycle with guaranteed cleanup watchdog.
   */
  async withHeadlessSession<T>(
    projectPath: string | undefined,
    fn: (sessionId: string) => Promise<T>,
    hooks?: {
      onOpen?: (sessionId: string) => Promise<void> | void;
      onClose?: (sessionId: string, ok: boolean) => Promise<void> | void;
    },
  ): Promise<T> {
    const openRes = await this.openHeadless(projectPath);
    if (!openRes.ok || !openRes.value?.sessionId) {
      throw new Error(
        `CLI_OPEN_FAILED: ${openRes.error?.code ?? 'UNKNOWN'} ${openRes.error?.message ?? 'missing sessionId'}`,
      );
    }
    const sessionId = openRes.value.sessionId;
    await hooks?.onOpen?.(sessionId);
    try {
      return await fn(sessionId);
    } finally {
      const closed = await this.closeSession(sessionId).catch(() => ({ ok: false }));
      await hooks?.onClose?.(sessionId, Boolean(closed.ok));
    }
  }
}
