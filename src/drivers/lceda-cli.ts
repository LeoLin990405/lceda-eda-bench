import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  CliDetection,
  CliEnvelope,
  EdaDriverPort,
  FormatValidateValue,
  SessionInfo,
} from '../core/types.js';

const execFileAsync = promisify(execFile);

interface ExecResult {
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

async function runRaw(executable: string, args: string[], timeoutMs = 30_000): Promise<ExecResult> {
  try {
    const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable);
    const cmd = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : executable;
    const cmdArgs = isWinBatch ? ['/d', '/c', executable, ...args] : args;
    const { stdout, stderr } = await execFileAsync(cmd, cmdArgs, {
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

export function parseVersionHeader(helpText: string): {
  edition: 'mainland' | 'international' | 'unknown';
  version: string;
} {
  const nonEmptyLines = helpText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  for (const line of nonEmptyLines) {
    const jlcMatch = line.match(/JLCEDA\s+Pro\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9a-f]+)?)/i);
    if (jlcMatch?.[1]) return { edition: 'mainland', version: jlcMatch[1] };
    const easyMatch = line.match(/EasyEDA\s+Pro\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9a-f]+)?)/i);
    if (easyMatch?.[1]) return { edition: 'international', version: easyMatch[1] };
  }
  return { edition: 'unknown', version: '' };
}

function candidateExecutables(): Array<{ path: string; command: 'lceda-pro' | 'easyeda-pro'; onPath: boolean }> {
  const list: Array<{ path: string; command: 'lceda-pro' | 'easyeda-pro'; onPath: boolean }> = [];
  const seen = new Set<string>();
  const pushUnique = (p: string, command: 'lceda-pro' | 'easyeda-pro', onPath: boolean) => {
    const key = process.platform === 'linux' ? p : p.toLowerCase();
    if (!p || seen.has(key)) return;
    seen.add(key);
    list.push({ path: p, command, onPath });
  };

  const envOverride = process.env.EDA_BENCH_CLI?.trim();
  if (envOverride) {
    const cmd = envOverride.toLowerCase().includes('easyeda') ? 'easyeda-pro' : 'lceda-pro';
    pushUnique(envOverride, cmd, false);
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
      pushUnique(path.join(dir, item.name), item.cmd, true);
    }
  }

  if (process.platform === 'darwin') {
    pushUnique('/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro', 'lceda-pro', false);
    pushUnique('/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA-Pro', 'easyeda-pro', false);
    pushUnique(path.join(os.homedir(), '.local', 'bin', 'lceda-pro'), 'lceda-pro', false);
    pushUnique(path.join(os.homedir(), '.local', 'bin', 'easyeda-pro'), 'easyeda-pro', false);
  } else if (process.platform === 'win32') {
    const roots = [
      process.env.ProgramFiles ?? 'C:\\Program Files',
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
    ].filter((v): v is string => Boolean(v));
    for (const root of roots) {
      pushUnique(path.join(root, 'lceda-pro', 'lceda-pro.exe'), 'lceda-pro', false);
      pushUnique(path.join(root, 'JLCEDA Pro', 'lceda-pro.exe'), 'lceda-pro', false);
      pushUnique(path.join(root, 'easyeda-pro', 'easyeda-pro.exe'), 'easyeda-pro', false);
      pushUnique(path.join(root, 'EasyEDA Pro', 'easyeda-pro.exe'), 'easyeda-pro', false);
    }
  } else {
    const homeBin = path.join(os.homedir(), '.local', 'bin');
    for (const [p, cmd] of [
      ['/opt/apps/lceda-pro/lceda-pro', 'lceda-pro'],
      ['/opt/lceda-pro/lceda-pro', 'lceda-pro'],
      ['/usr/lib/lceda-pro/lceda-pro', 'lceda-pro'],
      ['/usr/local/bin/lceda-pro', 'lceda-pro'],
      ['/usr/bin/lceda-pro', 'lceda-pro'],
      [path.join(homeBin, 'lceda-pro'), 'lceda-pro'],
      ['/opt/apps/easyeda-pro/easyeda-pro', 'easyeda-pro'],
      ['/opt/easyeda-pro/easyeda-pro', 'easyeda-pro'],
      ['/usr/lib/easyeda-pro/easyeda-pro', 'easyeda-pro'],
      ['/usr/local/bin/easyeda-pro', 'easyeda-pro'],
      ['/usr/bin/easyeda-pro', 'easyeda-pro'],
      [path.join(homeBin, 'easyeda-pro'), 'easyeda-pro'],
    ] as const) {
      pushUnique(p, cmd, false);
    }
  }

  return list;
}

export async function detectCli(): Promise<CliDetection> {
  const warnings: string[] = [];
  for (const cand of candidateExecutables()) {
    if (!(await isExecutable(cand.path))) continue;
    const help = await runRaw(cand.path, ['--help'], 15_000);
    if (help.exitCode !== 0 || !help.stdout.trim()) {
      const sandboxHint = help.stderr.includes('chrome-sandbox')
        ? ' (Linux Electron SUID sandbox misconfigured: run sudo chown root:root /opt/apps/lceda-pro/chrome-sandbox && sudo chmod 4755 /opt/apps/lceda-pro/chrome-sandbox)'
        : '';
      warnings.push(`Found ${cand.path} but --help failed (exit=${help.exitCode})${sandboxHint}`);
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

export interface SessionListEvaluation {
  ok: boolean;
  activeHeadlessSessions: SessionInfo[];
  activeSessionsRemaining: number | null;
  error?: string;
}

/**
 * Evaluates a `listSessions()` envelope without masking bridge/CLI errors as zero leaked sessions.
 * Only counts open headless/CLI sessions; user GUI desktop sessions are never counted or touched.
 */
export function evaluateSessionListEnvelope(
  envelope: CliEnvelope<SessionInfo[]>,
): SessionListEvaluation {
  if (!envelope.ok || !Array.isArray(envelope.value)) {
    const code = envelope.error?.code ?? 'SESSION_LIST_UNAVAILABLE';
    const message = envelope.error?.message ?? 'session list unavailable or non-array value';
    return {
      ok: false,
      activeHeadlessSessions: [],
      activeSessionsRemaining: null,
      error: `${code}: ${message}`,
    };
  }
  const activeHeadlessSessions = envelope.value.filter(
    (s) => s.status !== 'closed' && (s.headless === true || s.origin === 'cli'),
  );
  return {
    ok: true,
    activeHeadlessSessions,
    activeSessionsRemaining: activeHeadlessSessions.length,
  };
}

export class LcedaCliDriver implements EdaDriverPort {
  constructor(public readonly executable: string) {}

  async formatValidate(filePath: string, timeoutMs = 30_000): Promise<CliEnvelope<FormatValidateValue>> {
    return parseEnvelope<FormatValidateValue>(
      await runRaw(this.executable, ['format', 'validate', '--file', filePath], timeoutMs),
    );
  }

  async listSessions(timeoutMs = 15_000): Promise<CliEnvelope<SessionInfo[]>> {
    const res = parseEnvelope<SessionInfo[]>(
      await runRaw(this.executable, ['session', 'list'], timeoutMs),
    );
    if (!res.ok) return res;
    if (!Array.isArray(res.value)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SESSION_LIST',
          message: 'CLI session list returned ok:true without an array value',
        },
      };
    }
    return res;
  }

  async openHeadless(projectPath?: string, timeoutMs = 30_000): Promise<CliEnvelope<{ sessionId: string }>> {
    const args = ['open', '--headless', 'true'];
    if (projectPath) args.push('--path', projectPath);
    return parseEnvelope<{ sessionId: string }>(await runRaw(this.executable, args, timeoutMs));
  }

  async closeSession(sessionId: string, timeoutMs = 20_000): Promise<CliEnvelope<unknown>> {
    const closeRes = parseEnvelope(
      await runRaw(this.executable, ['session', 'close', '--session', sessionId, '--destroy'], timeoutMs),
    );
    if (closeRes.ok) return closeRes;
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
      const cliArgs = ['invoke', '--session', sessionId, '--timeout', String(timeoutMs), '--code-file', codeFile];
      if (argsObj !== undefined) cliArgs.push('--args', JSON.stringify(argsObj));
      return parseEnvelope<T>(await runRaw(this.executable, cliArgs, timeoutMs + 15_000));
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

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
    let hasPrimaryError = false;
    try {
      await hooks?.onOpen?.(sessionId);
      return await fn(sessionId);
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      const closed = await this.closeSession(sessionId).catch(() => ({ ok: false }));
      try {
        await hooks?.onClose?.(sessionId, Boolean(closed.ok));
      } catch (closeHookErr) {
        if (!hasPrimaryError) throw closeHookErr;
      }
    }
  }
}
