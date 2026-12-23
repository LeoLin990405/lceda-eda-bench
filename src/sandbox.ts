import { appendFile, cp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TrialEvent } from './types.js';

export class EventLedger {
  constructor(
    public readonly runId: string,
    public readonly filePath: string,
  ) {}

  async record(type: TrialEvent['type'], data: Record<string, unknown> = {}): Promise<void> {
    const ev: TrialEvent = {
      ts: new Date().toISOString(),
      runId: this.runId,
      type,
      data,
    };
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(ev)}\n`, 'utf8');
  }
}

export interface SandboxHandle {
  runId: string;
  sandboxDir: string;
  eprj3Path: string;
  cleanup: () => Promise<void>;
}

/**
 * Resolves the sandbox root inside LCEDA-Pro's allowed projects folder when present,
 * falling back to os.tmpdir() on machines where the default folder does not exist yet.
 */
function resolveSandboxRoot(): string {
  const custom = process.env.EDA_BENCH_SANDBOX_ROOT?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), 'Documents', 'LCEDA-Pro', 'projects', '_eda_bench_sandbox');
}

export async function createSandboxCopy(
  fixtureDir: string,
  eprj3Filename: string,
  runId: string,
): Promise<SandboxHandle> {
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const root = resolveSandboxRoot();
  const sandboxDir = path.join(root, safeId);
  await rm(sandboxDir, { recursive: true, force: true });
  await mkdir(sandboxDir, { recursive: true });
  await cp(fixtureDir, sandboxDir, { recursive: true });

  const eprj3Path = path.join(sandboxDir, eprj3Filename);
  return {
    runId,
    sandboxDir,
    eprj3Path,
    cleanup: async () => {
      await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
