import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DeratingProfile } from '../core/fab-verify.js';
import {
  computeBoardFingerprintFromFiles,
  type BoardFingerprintFileInput,
  type BoardFingerprintResult,
  type SignOffAckRecord,
  type SignOffLedgerEntry,
} from '../core/signoff-ack.js';

export interface BoardDirFingerprintResult extends BoardFingerprintResult {
  projectDir: string;
  eprj3Path: string;
}

export interface SignOffLedgerSnapshot {
  valid: boolean; storePath: string; totalEntries: number;
  entries: SignOffLedgerEntry[]; acks: SignOffAckRecord[];
  headHash: string; brokenAtLine?: number; error?: string;
}

export interface SignOffLedgerVerification {
  valid: boolean; storePath: string; entryCount: number;
  headHash: string; brokenAtLine?: number; error?: string;
}

export type AppendSignOffAckInput = Omit<SignOffAckRecord, 'id' | 'signedAt'> & {
  signedAt?: string;
  id?: string;
};

const DESIGN_FILE_RE = /\.(?:eprj3|esch2|epcb2|epan2|ecfg)$/i;
const SKIP_DIRS = new Set(['.git', '.eda-bench', 'node_modules']);
const VALID_PROFILES = new Set<DeratingProfile>(['desktop', 'strict', 'automotive']);

const sha256Hex = (payload: string): string => createHash('sha256').update(payload).digest('hex');
const computeEntryHash = (seq: number, prevHash: string, ack: SignOffAckRecord): string =>
  sha256Hex(JSON.stringify({ seq, prevHash, ack }));
const isPlainObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function isValidAckShape(v: unknown): v is SignOffAckRecord {
  if (!isPlainObj(v)) return false;
  return (
    typeof v.id === 'string' &&
    typeof v.itemId === 'string' &&
    typeof v.boardFingerprint === 'string' &&
    typeof v.profile === 'string' &&
    typeof v.signedBy === 'string' &&
    typeof v.rationale === 'string' &&
    typeof v.signedAt === 'string'
  );
}

function invalidSnapshot(
  storePath: string,
  totalEntries: number,
  headHash: string,
  error: string,
  brokenAtLine?: number,
): SignOffLedgerSnapshot {
  return {
    valid: false, storePath, totalEntries, entries: [], acks: [], headHash,
    ...(brokenAtLine !== undefined ? { brokenAtLine } : {}),
    error,
  };
}

async function resolveEprj3ProjectDir(inputPath: string): Promise<{ projectDir: string; eprj3Path: string }> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isDirectory()) {
    const matches = (await readdir(abs, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.eprj3'))
      .map((e) => e.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (matches.length !== 1) {
      throw new Error(`Expected exactly 1 .eprj3 file in directory ${abs}, found ${matches.length}. Pass the explicit .eprj3 file path.`);
    }
    return { projectDir: abs, eprj3Path: path.join(abs, matches[0]!) };
  }
  if (st.isFile() && abs.toLowerCase().endsWith('.eprj3')) {
    return { projectDir: path.dirname(abs), eprj3Path: abs };
  }
  throw new Error(`Expected a .eprj3 project file or directory, got: ${abs}`);
}

/**
 * Resolves a `.eprj3` project dir, walks all design source files (`.eprj3`, `.esch2`, `.epcb2`, `.epan2`, `.ecfg`),
 * and returns a deterministic SHA-256 board fingerprint with sorted POSIX `fileList`.
 */
export async function computeBoardFingerprintFromDir(projectPath: string): Promise<BoardDirFingerprintResult> {
  const { projectDir, eprj3Path } = await resolveEprj3ProjectDir(projectPath);
  const fileInputs: BoardFingerprintFileInput[] = [];

  async function walk(dir: string): Promise<void> {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) await walk(full);
      } else if (ent.isFile() && DESIGN_FILE_RE.test(ent.name)) {
        const relPath = path.relative(projectDir, full).split(path.sep).join('/');
        fileInputs.push({ relPath, contentHexOrUtf8: await readFile(full) });
      }
    }
  }

  await walk(projectDir);
  const nativeSha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
  return { ...computeBoardFingerprintFromFiles(fileInputs, nativeSha256), projectDir, eprj3Path };
}

/**
 * Loads and cryptographically verifies an append-only SHA-256 hash-chained human sign-off ledger.
 * Missing file (`ENOENT`) returns a valid empty ledger (`valid: true, entries: []`).
 */
export async function loadSignOffLedger(storePath: string): Promise<SignOffLedgerSnapshot> {
  const abs = path.resolve(storePath);
  let raw: string;
  try {
    raw = await readFile(abs, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { valid: true, storePath: abs, totalEntries: 0, entries: [], acks: [], headHash: 'GENESIS' };
    }
    return invalidSnapshot(abs, 0, 'GENESIS', `Unable to read sign-off ledger ${abs}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let expectedPrev = 'GENESIS';
  const entries: SignOffLedgerEntry[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]!);
    } catch {
      return invalidSnapshot(abs, i, expectedPrev, `Malformed JSON at line ${lineNo} in sign-off ledger.`, lineNo);
    }
    if (
      !isPlainObj(parsed) ||
      typeof parsed.seq !== 'number' ||
      typeof parsed.prevHash !== 'string' ||
      typeof parsed.entryHash !== 'string' ||
      !isValidAckShape(parsed.ack)
    ) {
      return invalidSnapshot(abs, i, expectedPrev, `Invalid sign-off ledger entry schema at line ${lineNo}.`, lineNo);
    }
    const entry = parsed as unknown as SignOffLedgerEntry;
    if (entry.seq !== lineNo) {
      return invalidSnapshot(abs, i, expectedPrev, `Sequence discontinuity at line ${lineNo}: expected seq=${lineNo}, got ${entry.seq}.`, lineNo);
    }
    if (entry.prevHash !== expectedPrev) {
      return invalidSnapshot(abs, i, expectedPrev, `Broken prevHash chain at line ${lineNo}.`, lineNo);
    }
    if (computeEntryHash(entry.seq, entry.prevHash, entry.ack) !== entry.entryHash) {
      return invalidSnapshot(abs, i, expectedPrev, `SHA-256 tamper detected at line ${lineNo}.`, lineNo);
    }
    expectedPrev = entry.entryHash;
    entries.push(entry);
  }

  return {
    valid: true, storePath: abs, totalEntries: entries.length,
    entries, acks: entries.map((e) => e.ack), headHash: expectedPrev,
  };
}

/** Cryptographically verifies a sign-off JSONL ledger and returns integrity metadata. */
export async function verifySignOffLedger(storePath: string): Promise<SignOffLedgerVerification> {
  const snap = await loadSignOffLedger(storePath);
  return {
    valid: snap.valid, storePath: snap.storePath, entryCount: snap.totalEntries, headHash: snap.headHash,
    ...(snap.brokenAtLine !== undefined ? { brokenAtLine: snap.brokenAtLine } : {}),
    ...(snap.error ? { error: snap.error } : {}),
  };
}

/**
 * Atomically appends a hash-chained human sign-off acknowledgment to `.eda-bench/signoffs.jsonl`.
 * Refuses to append if the existing ledger chain has been tampered with or corrupted.
 */
export async function appendSignOffAck(storePath: string, ackInput: AppendSignOffAckInput): Promise<SignOffLedgerEntry> {
  const abs = path.resolve(storePath);
  const current = await loadSignOffLedger(abs);
  if (!current.valid) {
    throw new Error(`Refusing to append to tampered sign-off ledger ${abs}: ${current.error ?? 'chain invalid'}`);
  }
  if (!VALID_PROFILES.has(ackInput.profile)) {
    throw new Error(`Invalid derating profile in sign-off ack: ${String(ackInput.profile)}`);
  }

  const seq = current.totalEntries + 1;
  const prevHash = current.headHash;
  const signedAt = ackInput.signedAt ?? new Date().toISOString();
  const id =
    ackInput.id?.trim() ||
    `ACK-${String(seq).padStart(4, '0')}-${sha256Hex(`${prevHash}:${ackInput.itemId}:${signedAt}`).slice(0, 8)}`;

  const ack: SignOffAckRecord = {
    id, itemId: ackInput.itemId, boardFingerprint: ackInput.boardFingerprint,
    profile: ackInput.profile, signedBy: ackInput.signedBy, rationale: ackInput.rationale, signedAt,
    ...(ackInput.designators !== undefined ? { designators: [...ackInput.designators] } : {}),
    ...(ackInput.evidenceRef !== undefined ? { evidenceRef: ackInput.evidenceRef } : {}),
    ...(ackInput.revoked !== undefined ? { revoked: ackInput.revoked } : {}),
    ...(ackInput.revokedReason !== undefined ? { revokedReason: ackInput.revokedReason } : {}),
  };
  const entry: SignOffLedgerEntry = { seq, prevHash, entryHash: computeEntryHash(seq, prevHash, ack), ack };

  await mkdir(path.dirname(abs), { recursive: true });
  let existingRaw = '';
  try {
    existingRaw = await readFile(abs, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  const prefix = existingRaw.length > 0 && !existingRaw.endsWith('\n') ? `${existingRaw}\n` : existingRaw;
  const tmpPath = `${abs}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, `${prefix}${JSON.stringify(entry)}\n`, 'utf8');
    await rename(tmpPath, abs);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  return entry;
}
