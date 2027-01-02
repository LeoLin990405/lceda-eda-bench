import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { decodePickAndPlaceText, parsePickAndPlaceBuffer, type PickAndPlaceAnalysis } from '../core/dfm-parser.js';
import { DERATING_PROFILES, evaluateFabSignOffGate, validateMountableBomPnpCoverage, type DeratingProfile, type FabGateStatus, type FabSignOffGateResult } from '../core/fab-verify.js';
import { parseGerberArchive, type GerberArchiveAnalysis } from '../core/gerber-parser.js';
import { parseBomCsv, type BomRow } from '../core/netlist-parser.js';
import {
  buildCleanPnpCsv, buildJlcBomCsv, evaluatePcbaReleaseGate, evaluateSignOffAgainstFabGate, isProfileAtLeastAsStrict,
  type EffectiveFabGateStatus, type PcbaManifestFileEntry, type PcbaReleaseEligibility, type PcbaReleaseManifest,
  type PcbaReleaseStatus, type RejectedSignOffAck, type SignOffAckRecord, type SignOffEvaluationResult,
} from '../core/signoff-ack.js';
import type { EdaDriverPort, Verdict } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import { computeBoardFingerprintFromDir, loadSignOffLedger } from '../ledger/signoff-store.js';
import { auditProject, derivePhysicalGate, type AuditFabSignOffSummary, type AuditSummaryRecord } from './project-auditor.js';

const DETERMINISTIC_ZIP_MTIME = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
const REQUIRED_PACK_FILES = ['gerber.zip', 'jlcpcb-bom.csv', 'jlcpcb-pnp.csv', 'signoff-receipt.json'] as const;

export interface ExportVerifiedPcbaPackOptions {
  projectPath: string; outZipPath: string; signOffStorePath?: string; profile?: DeratingProfile;
  auditResult?: AuditSummaryRecord; gerberZipPath?: string; bomCsvPath?: string;
  pnpCsvPath?: string; certificateHtmlPath?: string; includePcb?: boolean; driver?: EdaDriverPort;
}
export interface PcbaSignOffReceipt {
  schemaVersion: 'eda-bench.signoff-receipt/v1';
  projectName: string; boardFingerprint: string; boardFileCount: number; boardFileList: string[];
  profile: DeratingProfile; judgeVerdict: Verdict; rawFabGateStatus: FabGateStatus;
  effectiveGateStatus: EffectiveFabGateStatus; ledgerValid: boolean; ledgerHeadHash: string;
  ledgerEntryCount: number; dnpDesignators: string[]; pnpStrippedDesignators: string[];
  bomStrippedDesignators: string[];
  requiredSignOffItems: Array<{ id: string; category: string; designators: string[] }>;
  advisorySignOffItems?: Array<{ id: string; category: string; designators: string[] }>;
  acceptedAcks: SignOffAckRecord[]; rejectedAcks: RejectedSignOffAck[];
  auditRunId?: string; auditTimestamp?: string;
}
export interface ExportVerifiedPcbaPackResult {
  allowed: boolean; status: PcbaReleaseStatus; exitCode: 0 | 1 | 2;
  outZipPath: string | null; zipSha256: string | null; zipBytes: number;
  boardFingerprint: string; boardFileCount: number; profile: DeratingProfile;
  signOffStorePath: string; ledgerHeadHash: string;
  signOff: SignOffEvaluationResult; releaseGate: PcbaReleaseEligibility;
  manifest: PcbaReleaseManifest | null; blockingReasons: string[];
}
export interface VerifyPcbaPackResult {
  valid: boolean; zipPath: string; manifest: PcbaReleaseManifest | null; receipt: PcbaSignOffReceipt | null;
  verifiedFiles: string[]; dnpLeakedInPnp: string[]; dnpLeakedInBom: string[]; errors: string[];
}

const sha256Buf = (buf: Uint8Array): string => createHash('sha256').update(buf).digest('hex');
const cmpAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const VALID_DES_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function hasUnbalancedCsvQuotes(text: string): boolean {
  const s = text.replace(/^\uFEFF/, ''), first = s.split(/\r?\n/, 1)[0] ?? '';
  if (first.includes('\t')) return s.split(/\r?\n/).some((l) => l.split('\t').some((c) => { const t = c.trim(); return t.startsWith('"') && (t.length < 2 || !t.endsWith('"')); }));
  let inQ = false;
  for (let i = 0; i < s.length; i++) { if (s[i] !== '"') continue; if (inQ && s[i + 1] === '"') { i++; continue; } inQ = !inQ; }
  return inQ;
}

function parseFlexibleBomBuffer(buf: Buffer): BomRow[] | null {
  const { text } = decodePickAndPlaceText(buf);
  if (hasUnbalancedCsvQuotes(text)) return null;
  const nl = text.indexOf('\n'), head = nl >= 0 ? text.slice(0, nl) : text;
  const norm = !/supplier part/i.test(head) && /lcsc part\s*#/i.test(head) ? `${head.replace(/lcsc part\s*#/i, 'Supplier Part')}${nl >= 0 ? text.slice(nl) : ''}` : text;
  return parseBomCsv(norm);
}

function extractExcellon(zipBuf: Buffer): string | null {
  const chunks: string[] = [];
  for (const [name, entry] of readZipEntries(zipBuf).entries()) {
    if (/\.(?:drl|xln|txt)$/i.test(name) && /drill|pth|npth|m48|g85/i.test(`${name}\n${entry.data.subarray(0, 256).toString('utf8')}`)) {
      chunks.push(entry.data.toString('utf8'));
    }
  }
  return chunks.length > 0 ? chunks.join('\n') : null;
}

function summaryToFabGate(s: AuditFabSignOffSummary, profile: DeratingProfile, rawGateHint?: FabGateStatus): FabSignOffGateResult {
  const hasHardErr = s.dnpLeakedInPnp.length > 0 || s.findings.some((f) => f.severity === 'error');
  const hasAnomalies = s.slotHoleCount > 0 || s.nonOrthogonalRotations.length > 0 || s.polarizedRotationDrifts.length > 0;
  const gateStatus: FabGateStatus = hasHardErr ? 'FAIL' : (rawGateHint ?? (hasAnomalies ? 'NEEDS_SIGN_OFF' : (s.gateStatus ?? (s.passed ? 'PASS' : 'FAIL'))));
  return {
    passed: gateStatus === 'PASS', gateStatus, profile, profileConfig: DERATING_PROFILES[profile],
    jlcFreeProtoEligible: s.jlcFreeProtoEligible, inferredCopperLayers: null, slotHoleCount: s.slotHoleCount,
    dnpDesignators: [...s.dnpDesignators], dnpLeakedInPnp: [...s.dnpLeakedInPnp],
    nonOrthogonalRotations: [...s.nonOrthogonalRotations], polarizedRotationDrifts: [...s.polarizedRotationDrifts],
    checklist: [...s.checklist], humanSignOffItems: [...s.humanSignOffItems], findings: [...s.findings], summary: s.summary,
  };
}

async function loadArtifacts(gerberPath?: string, bomPath?: string, pnpPath?: string): Promise<{
  gerberBuf: Buffer | null; parsedGerber: GerberArchiveAnalysis | null; rawExcellonText: string | null;
  parsedBom: BomRow[] | null; parsedPnp: PickAndPlaceAnalysis | null;
}> {
  let gerberBuf: Buffer | null = null, parsedGerber: GerberArchiveAnalysis | null = null, rawExcellonText: string | null = null;
  if (gerberPath) {
    try {
      const buf = await readFile(path.resolve(gerberPath));
      if (buf.length > 0 && readZipEntries(buf).size > 0) {
        gerberBuf = buf;
        try { parsedGerber = parseGerberArchive(buf); rawExcellonText = extractExcellon(buf); } catch { parsedGerber = null; }
      }
    } catch { gerberBuf = null; }
  }
  let parsedBom: BomRow[] | null = null;
  if (bomPath) { try { const raw = parseFlexibleBomBuffer(await readFile(path.resolve(bomPath))); const rows = raw?.filter((r) => r.designators.some((d) => d.trim().length > 0)) ?? []; if (rows.length > 0 && rows.every((r) => r.designators.every((d) => VALID_DES_RE.test(d.trim())))) parsedBom = rows; } catch { parsedBom = null; } }
  let parsedPnp: PickAndPlaceAnalysis | null = null;
  if (pnpPath) {
    try {
      const buf = await readFile(path.resolve(pnpPath));
      if (buf.length > 0 && !(buf[0] === 0x50 && buf[1] === 0x4b)) {
        const p = parsePickAndPlaceBuffer(buf);
        if (p.rows.length > 0 || (p.blankDesignatorLines?.length ?? 0) > 0 || (p.malformedLines?.length ?? 0) > 0 || p.invalidCoordDesignators.length > 0 || (p.invalidRotationDesignators?.length ?? 0) > 0) parsedPnp = p;
      }
    } catch { parsedPnp = null; }
  }
  return { gerberBuf, parsedGerber, rawExcellonText, parsedBom, parsedPnp };
}

/** Gated, deterministic JLCPCB PCBA Release Pack exporter with fingerprint, ledger, and zero-DNP enforcement. */
export async function exportVerifiedPcbaPack(options: ExportVerifiedPcbaPackOptions): Promise<ExportVerifiedPcbaPackResult> {
  const boardFp = await computeBoardFingerprintFromDir(options.projectPath);
  const projectName = path.basename(boardFp.eprj3Path).replace(/\.eprj3$/i, '');
  const signOffStorePath = options.signOffStorePath ? path.resolve(options.signOffStorePath) : path.join(boardFp.projectDir, '.eda-bench', 'signoffs.jsonl');
  const ledger = await loadSignOffLedger(signOffStorePath);

  let auditSummary = options.auditResult;
  let { gerberZipPath, bomCsvPath, pnpCsvPath, certificateHtmlPath } = options;
  let tempAuditDir: string | null = null;

  try {
    if (!auditSummary) {
      tempAuditDir = await mkdtemp(path.join(os.tmpdir(), 'eda-pcba-audit-'));
      const audited = await auditProject({ projectPath: boardFp.eprj3Path, outDir: tempAuditDir, includePcb: options.includePcb !== false, profile: options.profile ?? 'desktop', driver: options.driver });
      auditSummary = audited.summary;
      gerberZipPath = gerberZipPath ?? audited.report.artifacts.gerberPath;
      bomCsvPath = bomCsvPath ?? audited.report.artifacts.bomPath;
      pnpCsvPath = pnpCsvPath ?? audited.report.artifacts.pickAndPlacePath;
      certificateHtmlPath = certificateHtmlPath ?? audited.summary.certificateHtmlPath;
    } else if (!certificateHtmlPath && auditSummary.certificateHtmlPath) certificateHtmlPath = auditSummary.certificateHtmlPath;

    const profile: DeratingProfile = options.profile ?? auditSummary.fabSignOff?.profile ?? 'desktop';
    const judgeVerdict: Verdict = auditSummary.verdict === 'ERROR' ? 'ERROR' : (auditSummary.fiveLayerVerdict ?? auditSummary.verdict);
    const { gerberBuf, parsedGerber, rawExcellonText, parsedBom, parsedPnp } = await loadArtifacts(gerberZipPath, bomCsvPath, pnpCsvPath);

    const auditProfileTooWeak = Boolean(options.profile && auditSummary.fabSignOff && !isProfileAtLeastAsStrict(auditSummary.fabSignOff.profile, options.profile));
    const auditBoardStale = Boolean(auditSummary.boardFingerprint?.trim() && auditSummary.boardFingerprint.trim() !== boardFp.fingerprint);
    const fabGate: FabSignOffGateResult = auditSummary.fabSignOff
      ? summaryToFabGate(auditSummary.fabSignOff, profile, auditSummary.signOffEvaluation?.rawGateStatus)
      : evaluateFabSignOffGate({ bom: parsedBom, pickAndPlace: parsedPnp, gerber: parsedGerber, rawExcellonText, profile, requireBom: true });
    const signOff = evaluateSignOffAgainstFabGate(fabGate, ledger.acks, { boardFingerprint: boardFp.fingerprint, ledgerValid: ledger.valid, ledgerError: ledger.error });
    const phys = derivePhysicalGate({
      mechanicalFit: auditSummary.mechanicalFit, postLayoutParasitics: auditSummary.postLayoutParasitics, returnPathAudit: auditSummary.returnPathAudit,
      returnPathStatus: auditSummary.returnPathStatus, physicalGateStatus: auditSummary.physicalGateStatus, physicalBlockingReasons: auditSummary.physicalBlockingReasons, artifactWriteErrors: auditSummary.artifactWriteErrors,
    });
    const baseGate = evaluatePcbaReleaseGate({
      judgeVerdict, signOff, hasGerber: gerberBuf !== null, hasBom: parsedBom !== null, hasPnp: Boolean(parsedPnp?.rows.length),
      physicalGateStatus: phys.physicalGateStatus, physicalBlockingReasons: phys.physicalBlockingReasons,
    });
    const blockingReasons = [...baseGate.blockingReasons];
    if (parsedPnp && parsedPnp.rows.length === 0) blockingReasons.push(...validateMountableBomPnpCoverage([], [], undefined, parsedPnp).errors);
    let releaseStatus: PcbaReleaseStatus = baseGate.status;
    if (auditBoardStale && releaseStatus !== 'BLOCKED_ERROR') {
      blockingReasons.push(`Audit result boardFingerprint "${auditSummary.boardFingerprint!.slice(0, 12)}" does not match live board "${boardFp.fingerprint.slice(0, 12)}"; re-run audit.`);
      if (releaseStatus === 'READY') releaseStatus = 'BLOCKED_FAIL';
    }
    if (auditProfileTooWeak && releaseStatus !== 'BLOCKED_ERROR') {
      blockingReasons.push(`Audit result was evaluated under "${auditSummary.fabSignOff!.profile}" profile, weaker than required "${profile}"; re-run audit under "${profile}".`);
      if (releaseStatus === 'READY') releaseStatus = 'BLOCKED_FAIL';
    }
    const releaseGate: PcbaReleaseEligibility = { allowed: releaseStatus === 'READY' && blockingReasons.length === 0, status: releaseStatus, blockingReasons };
    const blocked = (gate: PcbaReleaseEligibility): ExportVerifiedPcbaPackResult => ({
      allowed: false, status: gate.status, exitCode: gate.status === 'BLOCKED_ERROR' || gate.status === 'BLOCKED_INCONCLUSIVE' ? 2 : 1,
      outZipPath: null, zipSha256: null, zipBytes: 0, boardFingerprint: boardFp.fingerprint, boardFileCount: boardFp.fileCount,
      profile, signOffStorePath, ledgerHeadHash: ledger.headHash, signOff, releaseGate: gate, manifest: null, blockingReasons: gate.blockingReasons,
    });
    if (!releaseGate.allowed) return blocked(releaseGate);

    const bomDnp = parsedBom ? evaluateFabSignOffGate({ bom: parsedBom, profile }).dnpDesignators : [];
    const dnpDesignators = [...new Set([...fabGate.dnpDesignators, ...bomDnp].map((d) => d.trim().toUpperCase()).filter(Boolean))].sort(cmpAscii);
    const cleanPnp = buildCleanPnpCsv(parsedPnp!, dnpDesignators);
    const cleanBom = buildJlcBomCsv(parsedBom!, dnpDesignators);
    const cov = validateMountableBomPnpCoverage(parsedBom!, parsedPnp!.rows, dnpDesignators, parsedPnp!);
    const fidelityErrs: string[] = [];
    const cleanParsed = parsePickAndPlaceBuffer(Buffer.from(cleanPnp.csv, 'utf8'));
    const dnpUp = new Set(dnpDesignators), cleanMap = new Map(cleanParsed.rows.map((r) => [r.designator.trim().toUpperCase(), r]));
    const normLayer = (l: string): string => { const x = l.trim().toLowerCase(); return /^(t|top|toplayer|f\.cu)$/.test(x) ? 'Top' : /^(b|bot|bottom|bottomlayer|b\.cu)$/.test(x) ? 'Bottom' : l.trim() || 'Top'; };
    const toUm = (mm: number): number => Math.round(mm * 1000), toCdeg = (d: number): number => ((Math.round(d * 100) % 36000) + 36000) % 36000;
    const cdegDiff = (a: number, b: number): number => { const d = Math.abs(toCdeg(a) - toCdeg(b)); return Math.min(d, 36000 - d); };
    if ((cleanParsed.rejectedRows?.length ?? 0) > 0 || cleanParsed.rows.length !== cleanPnp.includedCount) fidelityErrs.push('Sanitized jlcpcb-pnp.csv failed post-clean round-trip parsing.');
    for (const s of parsedPnp!.rows) {
      const k = s.designator.trim().toUpperCase(), c = cleanMap.get(k);
      if (!dnpUp.has(k) && (!c || Math.abs(toUm(c.midXMm) - toUm(s.midXMm)) > 1 || Math.abs(toUm(c.midYMm) - toUm(s.midYMm)) > 1 || normLayer(c.layer) !== normLayer(s.layer) || cdegDiff(c.rotationDeg, s.rotationDeg) > 1)) fidelityErrs.push(`Pick&Place field fidelity drift for ${s.designator}.`);
    }
    if ((cleanPnp.includedCount > 0 && cleanBom.lineCount === 0) || !cov.ok || fidelityErrs.length > 0) return blocked({ allowed: false, status: 'BLOCKED_FAIL', blockingReasons: [...blockingReasons, ...(cleanPnp.includedCount > 0 && cleanBom.lineCount === 0 ? [`Post-DNP jlcpcb-bom.csv has 0 mountable rows while jlcpcb-pnp.csv has ${cleanPnp.includedCount} mountable row(s).`] : []), ...cov.errors, ...fidelityErrs] });
    const mapItem = (i: { id: string; category: string; designators: string[] }) => ({ id: i.id, category: i.category, designators: [...i.designators] });
    const receipt: PcbaSignOffReceipt = {
      schemaVersion: 'eda-bench.signoff-receipt/v1', projectName,
      boardFingerprint: boardFp.fingerprint, boardFileCount: boardFp.fileCount, boardFileList: boardFp.fileList,
      profile, judgeVerdict, rawFabGateStatus: fabGate.gateStatus, effectiveGateStatus: signOff.effectiveGateStatus,
      ledgerValid: ledger.valid, ledgerHeadHash: ledger.headHash, ledgerEntryCount: ledger.totalEntries,
      dnpDesignators, pnpStrippedDesignators: cleanPnp.strippedDesignators, bomStrippedDesignators: cleanBom.strippedDesignators,
      requiredSignOffItems: signOff.requiredItems.map(mapItem), advisorySignOffItems: signOff.advisoryItems.map(mapItem),
      acceptedAcks: signOff.acceptedAcks, rejectedAcks: signOff.rejectedAcks,
      ...(auditSummary.runId ? { auditRunId: auditSummary.runId } : {}),
      ...(auditSummary.timestamp ? { auditTimestamp: auditSummary.timestamp } : {}),
    };

    const siblings: Record<string, { data: Uint8Array; required: boolean }> = {
      'gerber.zip': { data: new Uint8Array(gerberBuf!), required: true },
      'jlcpcb-bom.csv': { data: strToU8(cleanBom.csv), required: true },
      'jlcpcb-pnp.csv': { data: strToU8(cleanPnp.csv), required: true },
      'signoff-receipt.json': { data: strToU8(`${JSON.stringify(receipt, null, 2)}\n`), required: true },
    };
    if (certificateHtmlPath) {
      try { const certBuf = await readFile(path.resolve(certificateHtmlPath)); if (certBuf.length > 0) siblings['audit-certificate.html'] = { data: new Uint8Array(certBuf), required: false }; } catch { /* optional */ }
    }

    const sortedSiblings = Object.keys(siblings).sort(cmpAscii);
    const manifestFiles: PcbaManifestFileEntry[] = sortedSiblings.map((name) => ({
      path: name, bytes: siblings[name]!.data.byteLength, sha256: sha256Buf(siblings[name]!.data), required: siblings[name]!.required,
    }));
    const manifest: PcbaReleaseManifest = {
      schemaVersion: 'eda-bench.pcba-release-pack/v1', projectName,
      boardFingerprint: boardFp.fingerprint, boardFileCount: boardFp.fileCount, profile, judgeVerdict,
      fabGateStatus: fabGate.gateStatus, effectiveGateStatus: signOff.effectiveGateStatus,
      ledgerValid: ledger.valid, ledgerHeadHash: ledger.headHash,
      signedOffItemIds: [...new Set(signOff.acceptedAcks.map((a) => a.itemId))].sort(cmpAscii),
      dnpDesignators, pnpIncludedCount: cleanPnp.includedCount, bomLineCount: cleanBom.lineCount, files: manifestFiles,
    };

    const allFiles: Record<string, Uint8Array> = {};
    for (const name of [...sortedSiblings, 'pcba-manifest.json'].sort(cmpAscii)) {
      allFiles[name] = name === 'pcba-manifest.json' ? strToU8(`${JSON.stringify(manifest, null, 2)}\n`) : siblings[name]!.data;
    }
    const zipBytes = zipSync(allFiles, { level: 9, mtime: DETERMINISTIC_ZIP_MTIME });
    const absOut = path.resolve(options.outZipPath);
    await mkdir(path.dirname(absOut), { recursive: true });
    const tmpZip = `${absOut}.${process.pid}.${Date.now()}.tmp`;
    try { await writeFile(tmpZip, zipBytes); await rename(tmpZip, absOut); } catch (err) { await rm(tmpZip, { force: true }).catch(() => {}); throw err; }

    return {
      allowed: true, status: 'READY', exitCode: 0, outZipPath: absOut, zipSha256: sha256Buf(zipBytes),
      zipBytes: zipBytes.byteLength, boardFingerprint: boardFp.fingerprint, boardFileCount: boardFp.fileCount,
      profile, signOffStorePath, ledgerHeadHash: ledger.headHash, signOff, releaseGate, manifest, blockingReasons: [],
    };
  } finally {
    if (tempAuditDir) await rm(tempAuditDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Offline cryptographic, coverage & DNP-safety verifier for a PCBA Release Pack ZIP. */
export async function verifyPcbaPackZip(zipPath: string): Promise<VerifyPcbaPackResult> {
  const abs = path.resolve(zipPath);
  const errors: string[] = [], verifiedFiles: string[] = [], dnpLeakedInPnp: string[] = [], dnpLeakedInBom: string[] = [];
  const fail = (msg: string): VerifyPcbaPackResult => ({ valid: false, zipPath: abs, manifest: null, receipt: null, verifiedFiles, dnpLeakedInPnp, dnpLeakedInBom, errors: [msg] });
  let entries: ReturnType<typeof readZipEntries>;
  try { entries = readZipEntries(await readFile(abs)); } catch (err) { return fail(`Failed to read PCBA pack ZIP: ${err instanceof Error ? err.message : String(err)}`); }
  const manifestEntry = entries.get('pcba-manifest.json');
  if (!manifestEntry) return fail('Missing required pcba-manifest.json in PCBA release pack.');
  let manifest: PcbaReleaseManifest;
  try { manifest = JSON.parse(manifestEntry.data.toString('utf8')) as PcbaReleaseManifest; } catch { return fail('Malformed JSON in pcba-manifest.json.'); }
  if (manifest.schemaVersion !== 'eda-bench.pcba-release-pack/v1' || !Array.isArray(manifest.files)) errors.push('Invalid pcba-manifest.json schemaVersion or files list.');
  if (!manifest.ledgerValid || manifest.judgeVerdict !== 'PASS' || manifest.effectiveGateStatus !== 'PASS') errors.push('Manifest does not attest PASS verdict with valid ledger and PASS effectiveGateStatus.');
  if (!/^[0-9a-f]{64}$/i.test(manifest.boardFingerprint ?? '')) errors.push('Manifest boardFingerprint is missing or not a valid SHA-256 hex digest.');

  const listed = new Set<string>();
  for (const f of manifest.files ?? []) {
    if (!f.path || f.path === 'pcba-manifest.json' || f.path.includes('..') || f.path.startsWith('/')) { errors.push(`Invalid manifest file entry path: "${f.path}".`); continue; }
    if (listed.has(f.path)) { errors.push(`Duplicate manifest file entry: "${f.path}".`); continue; }
    listed.add(f.path);
    const z = entries.get(f.path);
    if (!z) { errors.push(`Missing manifested file in ZIP: ${f.path}`); continue; }
    const sha = sha256Buf(z.data);
    if (z.data.byteLength !== f.bytes || sha !== f.sha256) errors.push(`Integrity mismatch for ${f.path}: expected ${f.bytes}B/${f.sha256}, got ${z.data.byteLength}B/${sha}.`);
    else verifiedFiles.push(f.path);
  }
  for (const req of REQUIRED_PACK_FILES) {
    if (!listed.has(req)) errors.push(`Required file missing from pcba-manifest.json: ${req}`);
    if (!entries.has(req)) errors.push(`Required file missing from ZIP archive: ${req}`);
  }
  for (const name of entries.keys()) if (name !== 'pcba-manifest.json' && !listed.has(name)) errors.push(`Unexpected unmanifested file in ZIP archive: ${name}`);

  let receipt: PcbaSignOffReceipt | null = null;
  const receiptEntry = entries.get('signoff-receipt.json');
  if (receiptEntry) {
    try {
      receipt = JSON.parse(receiptEntry.data.toString('utf8')) as PcbaSignOffReceipt;
      if (receipt.schemaVersion !== 'eda-bench.signoff-receipt/v1') errors.push(`Invalid signoff-receipt.json schemaVersion: ${String(receipt.schemaVersion)}`);
      if (receipt.boardFingerprint !== manifest.boardFingerprint) errors.push('boardFingerprint mismatch between pcba-manifest.json and signoff-receipt.json.');
      if (receipt.profile !== manifest.profile) errors.push('profile mismatch between pcba-manifest.json and signoff-receipt.json.');
      if (receipt.ledgerHeadHash !== manifest.ledgerHeadHash) errors.push('ledgerHeadHash mismatch between pcba-manifest.json and signoff-receipt.json.');
      if (JSON.stringify([...(receipt.dnpDesignators ?? [])].sort(cmpAscii)) !== JSON.stringify([...(manifest.dnpDesignators ?? [])].sort(cmpAscii))) errors.push('dnpDesignators mismatch between pcba-manifest.json and signoff-receipt.json.');
      if (!receipt.ledgerValid || receipt.judgeVerdict !== 'PASS' || receipt.effectiveGateStatus !== 'PASS') errors.push('signoff-receipt.json does not attest PASS verdict and valid sign-off state.');
    } catch { errors.push('Malformed JSON in signoff-receipt.json.'); }
  }

  const dnpSet = new Set([...(receipt?.dnpDesignators ?? []), ...(manifest.dnpDesignators ?? [])].map((d) => d.trim().toUpperCase()).filter(Boolean));
  let parsedPnpObj: PickAndPlaceAnalysis | undefined, parsedPnpRows: Array<{ designator: string }> = [];
  const pnpEntry = entries.get('jlcpcb-pnp.csv');
  if (pnpEntry) {
    parsedPnpObj = parsePickAndPlaceBuffer(pnpEntry.data);
    parsedPnpRows = parsedPnpObj.rows;
    if (parsedPnpRows.length !== manifest.pnpIncludedCount) errors.push(`jlcpcb-pnp.csv row count mismatch: manifest=${manifest.pnpIncludedCount}, actual=${parsedPnpRows.length}.`);
    for (const r of parsedPnpRows) if (dnpSet.has(r.designator.trim().toUpperCase())) dnpLeakedInPnp.push(r.designator.trim());
    if (dnpLeakedInPnp.length > 0) errors.push(`DNP designator(s) leaked into jlcpcb-pnp.csv: ${dnpLeakedInPnp.join(', ')}`);
  }
  const bomEntry = entries.get('jlcpcb-bom.csv');
  if (bomEntry) {
    const parsedBom = parseFlexibleBomBuffer(bomEntry.data);
    if (!parsedBom) errors.push('Malformed CSV quotes in jlcpcb-bom.csv.');
    else {
      if (parsedBom.length !== manifest.bomLineCount) errors.push(`jlcpcb-bom.csv line count mismatch: manifest=${manifest.bomLineCount}, actual=${parsedBom.length}.`);
      const cov = validateMountableBomPnpCoverage(parsedBom, pnpEntry ? parsedPnpRows : [], dnpSet, parsedPnpObj);
      if (cov.blankBomRowCount > 0 || cov.invalidBomDesignators.length > 0) errors.push('Malformed or empty designator in jlcpcb-bom.csv.');
      if (pnpEntry && parsedPnpRows.length > 0 && parsedBom.length === 0) errors.push(`Inconsistent PCBA pack: jlcpcb-bom.csv has 0 mountable rows while jlcpcb-pnp.csv has ${parsedPnpRows.length} row(s).`);
      if (!cov.ok) errors.push(...cov.errors);
      for (const r of parsedBom) for (const d of r.designators) if (dnpSet.has(d.trim().toUpperCase())) dnpLeakedInBom.push(d.trim());
      if (dnpLeakedInBom.length > 0) errors.push(`DNP designator(s) leaked into jlcpcb-bom.csv: ${dnpLeakedInBom.join(', ')}`);
    }
  }
  const gerberEntry = entries.get('gerber.zip');
  if (gerberEntry) {
    try { if (readZipEntries(gerberEntry.data).size === 0) errors.push('Embedded gerber.zip contains 0 files.'); } catch (err) {
      errors.push(`Embedded gerber.zip is invalid: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    valid: errors.length === 0, zipPath: abs, manifest, receipt, verifiedFiles: verifiedFiles.sort(cmpAscii),
    dnpLeakedInPnp: [...new Set(dnpLeakedInPnp)].sort(cmpAscii), dnpLeakedInBom: [...new Set(dnpLeakedInBom)].sort(cmpAscii), errors,
  };
}
