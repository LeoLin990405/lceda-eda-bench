import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SpiceEnginePort, SpiceRunOutput } from '../core/sim-types.js';

const execFileAsync = promisify(execFile);

export interface NgspiceDetection {
  available: boolean;
  executable: string;
  version: string;
}

const CANDIDATES = ['ngspice', '/opt/homebrew/bin/ngspice', '/usr/local/bin/ngspice', '/usr/bin/ngspice'];

/**
 * Detects local `ngspice` executable (including Homebrew paths on macOS).
 */
export async function detectNgspice(): Promise<NgspiceDetection> {
  for (const bin of CANDIDATES) {
    if (bin.startsWith('/')) {
      const exists = await access(bin).then(() => true).catch(() => false);
      if (!exists) continue;
    }
    try {
      const { stdout, stderr } = await execFileAsync(bin, ['--version'], { timeout: 4000 });
      const text = `${stdout}\n${stderr}`;
      const match = text.match(/ngspice[- ]+([\d.]+)/i);
      return {
        available: true,
        executable: bin,
        version: match?.[1] ? `ngspice-${match[1]}` : 'ngspice',
      };
    } catch {
      continue;
    }
  }
  return { available: false, executable: '', version: 'unavailable' };
}

/**
 * Nondeterministic edge driver executing real `ngspice -b` batch simulations in an isolated temp dir.
 */
export class NgspiceCliDriver implements SpiceEnginePort {
  public readonly available: boolean;
  public readonly version: string;
  private readonly executable: string;

  constructor(detection: NgspiceDetection) {
    this.available = detection.available;
    this.executable = detection.executable;
    this.version = detection.version;
  }

  async runDeck(cirText: string, timeoutMs = 10_000): Promise<SpiceRunOutput> {
    const start = Date.now();
    if (!this.available || !this.executable) {
      return {
        ok: false,
        engine: 'unavailable',
        stdout: '',
        stderr: 'ngspice executable not found',
        durationMs: Date.now() - start,
      };
    }
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-spice-'));
    const cirPath = path.join(tmpDir, 'deck.cir');
    try {
      await writeFile(cirPath, cirText, 'utf8');
      const isWinBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(this.executable);
      const cmd = isWinBatch ? (process.env.ComSpec || 'cmd.exe') : this.executable;
      const cmdArgs = isWinBatch ? ['/d', '/c', this.executable, '-b', cirPath] : ['-b', cirPath];
      const { stdout, stderr } = await execFileAsync(cmd, cmdArgs, {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return {
        ok: true,
        engine: 'ngspice',
        version: this.version,
        stdout,
        stderr,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const e = err as {
        stdout?: string;
        stderr?: string;
        message?: string;
        killed?: boolean;
        signal?: string;
        code?: number | string;
      };
      const timedOut = Boolean(
        e.killed || e.signal === 'SIGTERM' || e.signal === 'SIGKILL' || e.code === 'ETIMEDOUT',
      );
      const rawErr = (e.stderr ?? '').trim() || (e.message ?? String(err)).trim();
      const stderr =
        timedOut && !/timeout|timed out/i.test(rawErr)
          ? `ngspice timed out after ${timeoutMs}ms${rawErr ? `: ${rawErr}` : ''}`
          : rawErr || 'ngspice execution failed';
      return {
        ok: false,
        engine: 'ngspice',
        version: this.version,
        stdout: e.stdout ?? '',
        stderr,
        durationMs: Date.now() - start,
      };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
