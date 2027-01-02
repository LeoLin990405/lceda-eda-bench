import type { PickAndPlaceAnalysis } from './dfm-parser.js';
import type { DeratingProfile, FabGateStatus, FabSignOffGateResult, HumanSignOffItem } from './fab-verify.js';
import type { PhysicalGateStatus } from './mechanical-fit.js';
import type { BomRow } from './netlist-parser.js';
import type { Verdict } from './types.js';

export type EffectiveFabGateStatus = 'PASS' | 'NEEDS_SIGN_OFF' | 'FAIL' | 'ERROR';
export type InvalidSignOffAckReason = 'BOARD_HASH_MISMATCH' | 'PROFILE_TOO_WEAK' | 'MISSING_METADATA' | 'REVOKED';
export type PcbaReleaseStatus = 'READY' | 'NEEDS_SIGN_OFF' | 'BLOCKED_FAIL' | 'BLOCKED_INCONCLUSIVE' | 'BLOCKED_ERROR';
export type UnifiedBoardReleaseStatus = 'READY' | 'NEEDS_SIGN_OFF' | 'INCONCLUSIVE' | 'NOT_READY' | 'INFRA_ERROR';
export interface UnifiedReleaseOutcomeInput {
  fiveLayerVerdict?: Verdict | string;
  fabGateStatus?: FabGateStatus | EffectiveFabGateStatus | 'NOT_RUN' | string;
  physicalGateStatus?: PhysicalGateStatus;
  hasInfraError?: boolean; hasOtherHardFail?: boolean; overallReady?: boolean;
}
export interface UnifiedReleaseOutcome { releaseStatus: UnifiedBoardReleaseStatus; auditVerdict: Verdict; exitCode: 0 | 1 | 2; }

export interface SignOffAckRecord {
  id: string; itemId: string; boardFingerprint: string; profile: DeratingProfile;
  signedBy: string; rationale: string; signedAt: string;
  designators?: string[]; evidenceRef?: string; revoked?: boolean; revokedReason?: string;
}
export interface SignOffLedgerEntry { seq: number; prevHash: string; entryHash: string; ack: SignOffAckRecord; }
export interface BoardFingerprintFileInput { relPath: string; contentHexOrUtf8: Uint8Array | string; }
export interface BoardFingerprintResult { fingerprint: string; fileCount: number; fileList: string[]; }
export interface RejectedSignOffAck { ackId: string; itemId: string; reason: InvalidSignOffAckReason; detail: string; }

export interface SignOffEvaluationResult {
  rawGateStatus: FabGateStatus; effectiveGateStatus: EffectiveFabGateStatus; releaseReady: boolean;
  profile: DeratingProfile; boardFingerprint: string; ledgerValid: boolean; ledgerError?: string;
  requiredCount: number; signedOffCount: number;
  requiredItems: HumanSignOffItem[]; advisoryItems: HumanSignOffItem[];
  acceptedAcks: SignOffAckRecord[]; rejectedAcks: RejectedSignOffAck[];
  pendingItems: HumanSignOffItem[]; summary: string;
}

export interface PcbaReleaseGateInput {
  judgeVerdict: Verdict; signOff: SignOffEvaluationResult;
  hasGerber: boolean; hasBom: boolean; hasPnp: boolean;
  physicalGateStatus?: PhysicalGateStatus; physicalBlockingReasons?: string[];
}
export interface PcbaReleaseEligibility { allowed: boolean; status: PcbaReleaseStatus; blockingReasons: string[]; }
export interface PcbaManifestFileEntry { path: string; bytes: number; sha256: string; required: boolean; }

export interface PcbaReleaseManifest {
  schemaVersion: 'eda-bench.pcba-release-pack/v1';
  projectName: string; boardFingerprint: string; boardFileCount: number;
  profile: DeratingProfile; judgeVerdict: Verdict;
  fabGateStatus: FabGateStatus; effectiveGateStatus: EffectiveFabGateStatus;
  ledgerValid: boolean; ledgerHeadHash: string; signedOffItemIds: string[];
  dnpDesignators: string[]; pnpIncludedCount: number; bomLineCount: number;
  files: PcbaManifestFileEntry[];
}

export interface CleanPnpCsvResult { csv: string; includedCount: number; strippedDesignators: string[]; }
export interface JlcBomCsvResult { csv: string; lineCount: number; strippedDesignators: string[]; }

const PROFILE_RANK: Record<DeratingProfile, number> = { desktop: 1, strict: 2, automotive: 3 };
const DESIGN_FILE_RE = /\.(?:eprj3|esch2|epcb2|epan2|ecfg)$/i;
const IGNORED_SEGMENTS = new Set(['.git', '.eda-bench', 'node_modules']);
const UTF8_ENC = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const cmpAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Pure FIPS 180-4 SHA-256 hex digest with zero Node.js I/O (INV-SDD-1). */
export function sha256HexPure(input: Uint8Array | string): string {
  const data = typeof input === 'string' ? UTF8_ENC.encode(input) : input;
  const len = data.byteLength;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false);
  view.setUint32(paddedLen - 4, (len << 3) >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const W = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15]!, w2 = W[i - 2]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + SHA256_K[i]! + W[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

/** Returns true iff `ackProfile` is at least as strict as `requiredProfile` (desktop < strict < automotive). */
export function isProfileAtLeastAsStrict(ackProfile: DeratingProfile, requiredProfile: DeratingProfile): boolean {
  const ackRank = PROFILE_RANK[ackProfile];
  const reqRank = PROFILE_RANK[requiredProfile];
  return ackRank !== undefined && reqRank !== undefined && ackRank >= reqRank;
}

function normalizePosixRelPath(raw: string): string {
  const posix = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const seg of posix.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') throw new Error(`Invalid relative board file path (traversal): ${raw}`);
    parts.push(seg);
  }
  return parts.join('/');
}

/**
 * Computes a deterministic SHA-256 content fingerprint over JLCEDA Pro design source files
 * (`.eprj3`, `.esch2`, `.epcb2`, `.epan2`, `.ecfg`), sorted canonically by normalized POSIX relPath.
 */
export function computeBoardFingerprintFromFiles(
  entries: BoardFingerprintFileInput[],
  hashSha256Hex: (data: Uint8Array | string) => string = sha256HexPure,
): BoardFingerprintResult {
  const seen = new Set<string>();
  const hashed: Array<{ path: string; bytes: number; sha256: string }> = [];

  for (const entry of entries) {
    const relPath = normalizePosixRelPath(entry.relPath);
    if (!relPath || !DESIGN_FILE_RE.test(relPath)) continue;
    if (relPath.split('/').some((seg) => IGNORED_SEGMENTS.has(seg))) continue;
    if (seen.has(relPath)) throw new Error(`Duplicate design file path in board fingerprint input: ${relPath}`);
    seen.add(relPath);
    const bytes =
      entry.contentHexOrUtf8 instanceof Uint8Array
        ? entry.contentHexOrUtf8
        : UTF8_ENC.encode(entry.contentHexOrUtf8);
    hashed.push({ path: relPath, bytes: bytes.byteLength, sha256: hashSha256Hex(bytes) });
  }

  hashed.sort((a, b) => cmpAscii(a.path, b.path));
  const canonical = JSON.stringify({ schema: 'eda-bench.board-fingerprint/v1', files: hashed });
  return { fingerprint: hashSha256Hex(canonical), fileCount: hashed.length, fileList: hashed.map((f) => f.path) };
}

/**
 * Pure Human Sign-Off Ledger evaluator against a FabSignOffGateResult (SPEC-01 / INV-SDD-1).
 * Hard rules: invalid ledger => ERROR; hard FAIL is NEVER waivable; acks bind boardFingerprint + profile.
 */
export function evaluateSignOffAgainstFabGate(
  fabGate: FabSignOffGateResult,
  acks: SignOffAckRecord[],
  opts: { boardFingerprint: string; ledgerValid: boolean; ledgerError?: string },
): SignOffEvaluationResult {
  const boardFp = opts.boardFingerprint.trim();
  const base = { rawGateStatus: fabGate.gateStatus, profile: fabGate.profile, boardFingerprint: boardFp, ledgerValid: opts.ledgerValid };
  const isRawPass = fabGate.gateStatus === 'PASS' && fabGate.dnpLeakedInPnp.length === 0;
  const reqItems: HumanSignOffItem[] = isRawPass ? [] : [...fabGate.humanSignOffItems];
  const advItems: HumanSignOffItem[] = isRawPass ? [...fabGate.humanSignOffItems] : [];

  if (!opts.ledgerValid) {
    const ledgerError = opts.ledgerError ?? 'Sign-off ledger integrity verification failed.';
    return {
      ...base, effectiveGateStatus: 'ERROR', releaseReady: false, ledgerError,
      requiredCount: reqItems.length, signedOffCount: 0, requiredItems: reqItems, advisoryItems: advItems,
      acceptedAcks: [], rejectedAcks: [], pendingItems: [...reqItems],
      summary: `Sign-Off Gate ERROR: ledger invalid (${ledgerError}).`,
    };
  }

  const activeByItemId = new Map<string, SignOffAckRecord>();
  const rejectedAcks: RejectedSignOffAck[] = [];
  for (const ack of acks) {
    const itemId = (ack.itemId ?? '').trim();
    const ackFp = (ack.boardFingerprint ?? '').trim();
    if (ack.revoked === true) {
      rejectedAcks.push({ ackId: ack.id, itemId, reason: 'REVOKED', detail: ack.revokedReason?.trim() || `Sign-off ack ${ack.id} was revoked.` });
      if (itemId && (!ackFp || ackFp === boardFp)) activeByItemId.delete(itemId);
    } else if (!itemId || !(ack.signedBy ?? '').trim() || !(ack.rationale ?? '').trim()) {
      rejectedAcks.push({ ackId: ack.id, itemId, reason: 'MISSING_METADATA', detail: 'Sign-off ack requires non-empty itemId, signedBy, and rationale.' });
    } else if (!boardFp || ackFp !== boardFp) {
      rejectedAcks.push({ ackId: ack.id, itemId, reason: 'BOARD_HASH_MISMATCH', detail: `Ack boardFingerprint "${ackFp.slice(0, 12)}" does not match current board "${boardFp.slice(0, 12)}".` });
    } else if (!isProfileAtLeastAsStrict(ack.profile, fabGate.profile)) {
      rejectedAcks.push({ ackId: ack.id, itemId, reason: 'PROFILE_TOO_WEAK', detail: `Ack profile "${ack.profile}" is weaker than required "${fabGate.profile}".` });
    } else {
      activeByItemId.set(itemId, ack);
    }
  }
  const acceptedAcks = [...activeByItemId.values()].sort((a, b) => cmpAscii(a.itemId, b.itemId));

  if (fabGate.gateStatus === 'FAIL' || fabGate.dnpLeakedInPnp.length > 0) {
    const pendingItems = reqItems.filter((i) => !activeByItemId.has(i.id.trim()));
    return {
      ...base, effectiveGateStatus: 'FAIL', releaseReady: false,
      requiredCount: reqItems.length, signedOffCount: reqItems.length - pendingItems.length,
      requiredItems: reqItems, advisoryItems: advItems, acceptedAcks, rejectedAcks, pendingItems,
      summary: `Sign-Off Gate FAIL (${fabGate.profile}): hard fab errors cannot be waived by human sign-off.`,
    };
  }
  if (isRawPass) {
    return {
      ...base, effectiveGateStatus: 'PASS', releaseReady: true,
      requiredCount: 0, signedOffCount: acceptedAcks.length,
      requiredItems: [], advisoryItems: advItems, acceptedAcks, rejectedAcks, pendingItems: [],
      summary: `Sign-Off Gate PASS (${fabGate.profile}): no blocking manufacturing anomalies.`,
    };
  }

  const pendingItems = reqItems.filter((i) => !activeByItemId.has(i.id.trim()));
  const signedOffCount = reqItems.length - pendingItems.length;
  const allSignedOff = reqItems.length > 0 && pendingItems.length === 0;
  return {
    ...base, effectiveGateStatus: allSignedOff ? 'PASS' : 'NEEDS_SIGN_OFF', releaseReady: allSignedOff,
    requiredCount: reqItems.length, signedOffCount, requiredItems: reqItems, advisoryItems: advItems,
    acceptedAcks, rejectedAcks, pendingItems,
    summary: allSignedOff
      ? `Sign-Off Gate PASS (${fabGate.profile}): all ${signedOffCount}/${reqItems.length} human sign-off item(s) verified.`
      : reqItems.length === 0
        ? `Sign-Off Gate NEEDS_SIGN_OFF (${fabGate.profile}): unresolved sign-off state with 0 declared items.`
        : `Sign-Off Gate NEEDS_SIGN_OFF (${fabGate.profile}): ${signedOffCount}/${reqItems.length} signed off; pending: ${pendingItems.map((i) => i.id).join(', ')}.`,
  };
}

function escapeCsvCell(raw: string): string {
  const clean = raw.replace(/[\r\n]+/g, ' ');
  return /[",]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

function normalizePnpLayer(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (low === 't' || low === 'top' || low === 'toplayer' || low === 'f.cu') return 'Top';
  if (low === 'b' || low === 'bot' || low === 'bottom' || low === 'bottomlayer' || low === 'b.cu') return 'Bottom';
  return raw.trim() || 'Top';
}

const cleanZero = (n: number): number => (Object.is(n, -0) ? 0 : n);
const normRot = (deg: number): number => cleanZero((((Math.round(deg * 100) / 100) % 360) + 360) % 360);

/** Strips all DNP designators (case-insensitive trimmed) and emits deterministic JLCPCB Pick&Place CSV. */
export function buildCleanPnpCsv(pickAndPlace: PickAndPlaceAnalysis, dnpDesignators: string[]): CleanPnpCsvResult {
  const dnpSet = new Set(dnpDesignators.map((d) => d.trim().toUpperCase()).filter(Boolean));
  const stripped = new Set<string>();
  const kept = [];

  for (const row of pickAndPlace.rows) {
    const des = row.designator.trim();
    if (!des) continue;
    if (dnpSet.has(des.toUpperCase())) stripped.add(des);
    else kept.push(row);
  }
  kept.sort((a, b) => cmpAscii(a.designator.trim(), b.designator.trim()));

  const lines = ['Designator,Mid X,Mid Y,Layer,Rotation'];
  for (const r of kept) {
    lines.push([
      escapeCsvCell(r.designator.trim()), escapeCsvCell(`${cleanZero(r.midXMm)}mm`),
      escapeCsvCell(`${cleanZero(r.midYMm)}mm`), escapeCsvCell(normalizePnpLayer(r.layer)),
      escapeCsvCell(String(normRot(r.rotationDeg))),
    ].join(','));
  }
  return { csv: `${lines.join('\n')}\n`, includedCount: kept.length, strippedDesignators: [...stripped].sort(cmpAscii) };
}

/** Strips all DNP designators (case-insensitive trimmed) and emits deterministic JLCPCB BOM CSV. */
export function buildJlcBomCsv(bom: BomRow[], dnpDesignators: string[]): JlcBomCsvResult {
  const dnpSet = new Set(dnpDesignators.map((d) => d.trim().toUpperCase()).filter(Boolean));
  const stripped = new Set<string>();
  const rows: Array<{ comment: string; designator: string; footprint: string; lcsc: string }> = [];
  for (const row of bom) {
    const keptDes: string[] = [];
    for (const rawDes of row.designators) {
      const des = rawDes.trim();
      if (!des) continue;
      if (dnpSet.has(des.toUpperCase())) stripped.add(des);
      else keptDes.push(des);
    }
    if (keptDes.length === 0) continue;
    keptDes.sort(cmpAscii);
    rows.push({
      comment: (row.comment || row.value || row.manufacturerPart || '').trim(),
      designator: keptDes.join(', '), footprint: row.footprint.trim(), lcsc: row.supplierPart.trim(),
    });
  }
  rows.sort((a, b) => cmpAscii(a.designator, b.designator));
  const lines = ['Comment,Designator,Footprint,LCSC Part #'];
  for (const r of rows) lines.push([escapeCsvCell(r.comment), escapeCsvCell(r.designator), escapeCsvCell(r.footprint), escapeCsvCell(r.lcsc)].join(','));
  return { csv: `${lines.join('\n')}\n`, lineCount: rows.length, strippedDesignators: [...stripped].sort(cmpAscii) };
}

/** Canonical SPEC-02 5-state release precedence: ERROR (2) > Hard FAIL (1) > INCONCLUSIVE (2) > NEEDS_SIGN_OFF (1) > READY (0). */
export function resolveUnifiedReleaseOutcome(input: UnifiedReleaseOutcomeInput): UnifiedReleaseOutcome {
  if (input.fiveLayerVerdict === 'ERROR' || input.fabGateStatus === 'ERROR' || input.physicalGateStatus === 'ERROR' || Boolean(input.hasInfraError)) {
    return { releaseStatus: 'INFRA_ERROR', auditVerdict: 'ERROR', exitCode: 2 };
  }
  if (input.fiveLayerVerdict === 'FAIL' || input.fabGateStatus === 'FAIL' || input.physicalGateStatus === 'FAIL' || Boolean(input.hasOtherHardFail)) {
    return { releaseStatus: 'NOT_READY', auditVerdict: 'FAIL', exitCode: 1 };
  }
  if (input.fiveLayerVerdict === 'INCONCLUSIVE') return { releaseStatus: 'INCONCLUSIVE', auditVerdict: 'INCONCLUSIVE', exitCode: 2 };
  if (input.fabGateStatus === 'NEEDS_SIGN_OFF' || input.physicalGateStatus === 'NEEDS_SIGN_OFF') {
    return { releaseStatus: 'NEEDS_SIGN_OFF', auditVerdict: 'FAIL', exitCode: 1 };
  }
  if (input.overallReady === false) return { releaseStatus: 'NOT_READY', auditVerdict: 'FAIL', exitCode: 1 };
  return { releaseStatus: 'READY', auditVerdict: 'PASS', exitCode: 0 };
}

/** Evaluates final PCBA release pack eligibility (strict 5-state precedence: ERROR > FAIL > INCONCLUSIVE > NEEDS_SIGN_OFF > READY). */
export function evaluatePcbaReleaseGate(input: PcbaReleaseGateInput): PcbaReleaseEligibility {
  const blockingReasons: string[] = [];
  const pushPhys = (fallback: string): void => {
    if (input.physicalBlockingReasons?.length) blockingReasons.push(...input.physicalBlockingReasons);
    else blockingReasons.push(fallback);
  };
  const physErr = input.physicalGateStatus === 'ERROR';
  const hasError = input.judgeVerdict === 'ERROR' || !input.signOff.ledgerValid || input.signOff.effectiveGateStatus === 'ERROR' || physErr;
  if (input.judgeVerdict === 'ERROR') blockingReasons.push('Judge verdict is ERROR (harness/infrastructure failure).');
  if (!input.signOff.ledgerValid || input.signOff.effectiveGateStatus === 'ERROR') {
    blockingReasons.push(`Sign-off ledger error: ${input.signOff.ledgerError ?? 'corrupt or tampered sign-off ledger'}.`);
  }
  if (physErr) pushPhys('Physical closure gate is ERROR (physical computation or required artifact persistence failed).');

  const physFail = input.physicalGateStatus === 'FAIL';
  const physSignOff = input.physicalGateStatus === 'NEEDS_SIGN_OFF';
  const hasFail =
    input.judgeVerdict === 'FAIL' || input.signOff.effectiveGateStatus === 'FAIL' || physFail ||
    !input.hasGerber || !input.hasBom || !input.hasPnp;
  if (input.judgeVerdict === 'FAIL') blockingReasons.push('Judge verdict is FAIL (must be PASS for PCBA release).');
  if (input.signOff.effectiveGateStatus === 'FAIL') blockingReasons.push('Fab Sign-Off Gate is FAIL (hard manufacturing errors cannot be waived).');
  if (physFail) pushPhys('Physical closure gate is FAIL (confirmed mechanical fit / post-layout PI / return-path error).');
  if (!input.hasGerber) blockingReasons.push('Missing required Gerber archive (gerber.zip).');
  if (!input.hasBom) blockingReasons.push('Missing required BOM CSV artifact.');
  if (!input.hasPnp) blockingReasons.push('Missing required Pick&Place CSV artifact.');

  const isInconclusive = input.judgeVerdict === 'INCONCLUSIVE';
  if (isInconclusive) blockingReasons.push('Judge verdict is INCONCLUSIVE (incomplete verification evidence; must be PASS for PCBA release).');
  const fabNeedsSignOff = input.signOff.effectiveGateStatus === 'NEEDS_SIGN_OFF' || (!hasError && !hasFail && !isInconclusive && !input.signOff.releaseReady);
  if (fabNeedsSignOff) {
    const pendingList = input.signOff.pendingItems.map((i) => i.id).join(', ');
    blockingReasons.push(pendingList ? `Pending human sign-off for ${input.signOff.pendingItems.length} item(s): ${pendingList}.` : 'Pending human sign-off before PCBA release.');
  }
  if (physSignOff) pushPhys('Physical closure gate is NEEDS_SIGN_OFF (unconfirmed fallback-box clearance requires real footprint courtyard verification).');
  const needsSignOff = fabNeedsSignOff || physSignOff;
  const status: PcbaReleaseStatus = hasError
    ? 'BLOCKED_ERROR'
    : hasFail ? 'BLOCKED_FAIL' : isInconclusive ? 'BLOCKED_INCONCLUSIVE' : needsSignOff ? 'NEEDS_SIGN_OFF' : 'READY';
  return { allowed: status === 'READY' && blockingReasons.length === 0, status, blockingReasons };
}
