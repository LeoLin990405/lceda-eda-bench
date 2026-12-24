import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  resolveActiveDecisions,
  type HardwareDecisionRecord,
} from '../core/decision-guard.js';

export interface DecisionLedgerEntry {
  seq: number;
  prevHash: string;
  hash: string;
  record: HardwareDecisionRecord;
}

export interface DecisionLedgerSnapshot {
  ok: boolean;
  storePath: string;
  totalRecords: number;
  activeDecisions: HardwareDecisionRecord[];
  headHash: string;
  brokenAtLine?: number;
  reason?: string;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Loads and cryptographically verifies an append-only SHA-256 hash-chained
 * hardware decision ledger (`.eda-bench/decisions.jsonl`).
 */
export async function loadDecisionLedger(storePath: string): Promise<DecisionLedgerSnapshot> {
  const abs = path.resolve(storePath);
  let raw: string;
  try {
    raw = await readFile(abs, 'utf8');
  } catch {
    return {
      ok: true,
      storePath: abs,
      totalRecords: 0,
      activeDecisions: [],
      headHash: 'GENESIS',
    };
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let expectedPrev = 'GENESIS';
  const records: HardwareDecisionRecord[] = [];

  for (let i = 0; i < lines.length; i++) {
    let entry: DecisionLedgerEntry;
    try {
      entry = JSON.parse(lines[i]!) as DecisionLedgerEntry;
    } catch {
      return {
        ok: false,
        storePath: abs,
        totalRecords: i,
        activeDecisions: resolveActiveDecisions(records),
        headHash: expectedPrev,
        brokenAtLine: i + 1,
        reason: 'Malformed JSON line in decision ledger.',
      };
    }

    if (entry.prevHash !== expectedPrev) {
      return {
        ok: false,
        storePath: abs,
        totalRecords: i,
        activeDecisions: resolveActiveDecisions(records),
        headHash: expectedPrev,
        brokenAtLine: i + 1,
        reason: `Broken prevHash chain at line ${i + 1}.`,
      };
    }

    const recomputed = sha256(
      JSON.stringify({ seq: entry.seq, prevHash: entry.prevHash, record: entry.record }),
    );
    if (recomputed !== entry.hash) {
      return {
        ok: false,
        storePath: abs,
        totalRecords: i,
        activeDecisions: resolveActiveDecisions(records),
        headHash: expectedPrev,
        brokenAtLine: i + 1,
        reason: `SHA-256 tamper detected at line ${i + 1}.`,
      };
    }

    expectedPrev = entry.hash;
    records.push(entry.record);
  }

  return {
    ok: true,
    storePath: abs,
    totalRecords: records.length,
    activeDecisions: resolveActiveDecisions(records),
    headHash: expectedPrev,
  };
}

/**
 * Appends a new decision record onto the SHA-256 hash-chained decision ledger.
 * Refuses to write if the existing ledger chain has been tampered with.
 */
export async function appendDecision(
  storePath: string,
  record: HardwareDecisionRecord,
): Promise<DecisionLedgerEntry> {
  const abs = path.resolve(storePath);
  const current = await loadDecisionLedger(abs);
  if (!current.ok) {
    throw new Error(
      `Refusing to append to tampered decision ledger ${abs}: ${current.reason ?? 'chain invalid'}`,
    );
  }

  await mkdir(path.dirname(abs), { recursive: true });
  const seq = current.totalRecords + 1;
  const prevHash = current.headHash;
  const hash = sha256(JSON.stringify({ seq, prevHash, record }));
  const entry: DecisionLedgerEntry = { seq, prevHash, hash, record };
  await appendFile(abs, `${JSON.stringify(entry)}\n`, 'utf8');
  return entry;
}

export async function supersedeDecision(
  storePath: string,
  decisionId: string,
  rationale: string,
  sourceQuote: string,
): Promise<DecisionLedgerEntry> {
  const current = await loadDecisionLedger(storePath);
  const existing = current.activeDecisions.find((d) => d.id === decisionId);
  if (!existing) {
    throw new Error(`Active decision "${decisionId}" not found in ${storePath}`);
  }
  return appendDecision(storePath, {
    ...existing,
    id: `${decisionId}-SUPERSEDED-${Date.now()}`,
    createdAt: new Date().toISOString(),
    status: 'superseded',
    supersedesId: decisionId,
    rationale,
    sourceQuote,
  });
}
