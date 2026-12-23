import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TrialEvent } from './types.js';

export interface ChainedTrialEvent extends TrialEvent {
  seq: number;
  prevHash: string;
  hash: string;
}

function hashEvent(seq: number, prevHash: string, ev: TrialEvent): string {
  const payload = JSON.stringify({
    seq,
    prevHash,
    ts: ev.ts,
    runId: ev.runId,
    type: ev.type,
    data: ev.data,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Append-only SHA-256 hash-linked audit ledger (memfw-inspired provenance chain).
 * Each line links to the previous event's SHA-256 so benchmark runs are tamper-evident.
 */
export class EventLedger {
  private seq = 0;
  private prevHash = 'GENESIS';

  constructor(
    public readonly runId: string,
    public readonly filePath: string,
  ) {}

  async record(type: TrialEvent['type'], data: Record<string, unknown> = {}): Promise<ChainedTrialEvent> {
    const base: TrialEvent = {
      ts: new Date().toISOString(),
      runId: this.runId,
      type,
      data,
    };
    const seq = this.seq++;
    const hash = hashEvent(seq, this.prevHash, base);
    const chained: ChainedTrialEvent = {
      ...base,
      seq,
      prevHash: this.prevHash,
      hash,
    };
    this.prevHash = hash;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    if (seq === 0) {
      await writeFile(this.filePath, `${JSON.stringify(chained)}\n`, 'utf8');
    } else {
      await appendFile(this.filePath, `${JSON.stringify(chained)}\n`, 'utf8');
    }
    return chained;
  }

  getHeadHash(): string {
    return this.prevHash;
  }
}

export interface LedgerVerification {
  ok: boolean;
  filePath: string;
  eventCount: number;
  headHash: string;
  brokenAtSeq?: number;
  error?: string;
}

export async function verifyEventLedger(filePath: string): Promise<LedgerVerification> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      filePath,
      eventCount: 0,
      headHash: '',
      error: `Unable to read ledger: ${String(err)}`,
    };
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let expectedPrev = 'GENESIS';
  for (let i = 0; i < lines.length; i++) {
    let parsed: ChainedTrialEvent;
    try {
      parsed = JSON.parse(lines[i]!) as ChainedTrialEvent;
    } catch {
      return {
        ok: false,
        filePath,
        eventCount: lines.length,
        headHash: expectedPrev,
        brokenAtSeq: i,
        error: `Malformed JSON at line ${i + 1}`,
      };
    }

    if (parsed.seq !== i || parsed.prevHash !== expectedPrev) {
      return {
        ok: false,
        filePath,
        eventCount: lines.length,
        headHash: expectedPrev,
        brokenAtSeq: i,
        error: `Chain discontinuity at seq ${i} (got seq=${parsed.seq}, prevHash mismatch)`,
      };
    }

    const expectedHash = hashEvent(parsed.seq, parsed.prevHash, {
      ts: parsed.ts,
      runId: parsed.runId,
      type: parsed.type,
      data: parsed.data,
    });

    if (parsed.hash !== expectedHash) {
      return {
        ok: false,
        filePath,
        eventCount: lines.length,
        headHash: expectedPrev,
        brokenAtSeq: i,
        error: `Hash mismatch at seq ${i} (tampered payload detected)`,
      };
    }

    expectedPrev = parsed.hash;
  }

  return {
    ok: true,
    filePath,
    eventCount: lines.length,
    headHash: expectedPrev,
  };
}

export interface SandboxHandle {
  runId: string;
  sandboxDir: string;
  eprj3Path: string;
  cleanup: () => Promise<void>;
}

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
