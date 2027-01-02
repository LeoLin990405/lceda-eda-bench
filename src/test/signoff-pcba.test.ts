import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import { evaluateFabSignOffGate, type DeratingProfile, type FabSignOffGateResult } from '../core/fab-verify.js';
import { parseGerberArchive } from '../core/gerber-parser.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import {
  buildCleanPnpCsv,
  buildJlcBomCsv,
  computeBoardFingerprintFromFiles,
  evaluatePcbaReleaseGate,
  evaluateSignOffAgainstFabGate,
  isProfileAtLeastAsStrict,
  sha256HexPure,
  type PcbaReleaseManifest,
  type SignOffAckRecord,
} from '../core/signoff-ack.js';
import type { EdaDriverPort } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import {
  appendSignOffAck,
  computeBoardFingerprintFromDir,
  loadSignOffLedger,
  verifySignOffLedger,
} from '../ledger/signoff-store.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import type { AuditSummaryRecord } from '../runners/project-auditor.js';
import { buildStoredZip } from './test-helpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE_USB_PCB = path.join(REPO_ROOT, 'fixtures', 'board-usb-power-sensor-pcb');

const OUTLINE_50X33_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X0Y0D02*
G01X5000000Y0D01*
G01X5000000Y3300000D01*
G01X0Y3300000D01*
G01X0Y0D01*
M02*`;

const SLOT_DRL = `M48
METRIC,LZ,0000.00000
T01C0.80
%
T01
X12.0Y8.0G85X15.0Y8.0
M30`;

const CLEAN_DRL = `M48
METRIC,LZ,0000.00000
T01C0.30
%
T01
X10.0Y10.0
M30`;

function makeGerberZipBuf(drl: string): Buffer {
  return buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': OUTLINE_50X33_GKO,
    'Drill_PTH_Through.DRL': drl,
  });
}

function makeNeedsSignOffFabGate(profile: DeratingProfile = 'desktop'): FabSignOffGateResult {
  const gerberBuf = makeGerberZipBuf(SLOT_DRL);
  const pnp = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'R1,R0603,10mm,10mm,T,45,10k',
        'C1,C0603,15mm,10mm,T,0,100nF',
      ].join('\n'),
      'utf8',
    ),
  );
  const bom = parseBomCsv(
    [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k,10k,R0603,RC0603,C25804',
      '1,R2,DNP,NC,R0603,DNP,',
      '1,C1,100nF,100nF,C0603,CL10B104,C14663',
    ].join('\n'),
  );
  return evaluateFabSignOffGate({
    bom,
    pickAndPlace: pnp,
    gerber: parseGerberArchive(gerberBuf),
    rawExcellonText: SLOT_DRL,
    profile,
  });
}

function makeAuditSummaryFromFab(
  fab: FabSignOffGateResult,
  opts: { fiveLayerVerdict?: AuditSummaryRecord['verdict']; verdict?: AuditSummaryRecord['verdict'] } = {},
): AuditSummaryRecord {
  const fiveLayerVerdict = opts.fiveLayerVerdict ?? 'PASS';
  const verdict = opts.verdict ?? (fiveLayerVerdict === 'ERROR' ? 'ERROR' : fab.passed ? fiveLayerVerdict : 'FAIL');
  return {
    schemaVersion: 'eda-bench.audit-summary/v1',
    runId: 'audit-signoff-test-001',
    timestamp: '2026-01-01T00:00:00.000Z',
    projectName: 'USB_Power_Sensor_Industrial',
    sourceProjectPath: 'fixtures/board-usb-power-sensor-pcb/USB_Power_Sensor_Industrial.eprj3',
    cliVersion: 'mock-3.2.0',
    verdict,
    fiveLayerVerdict,
    fabGateStatus: fab.gateStatus,
    score: 95,
    failureMode: 'NONE',
    totalDurationMs: 120,
    componentCount: 3,
    netCount: 4,
    danglingNetCount: 0,
    missingLcscCount: 0,
    drcErrors: 0,
    overlaps: 0,
    ledgerVerified: true,
    ledgerEventCount: 5,
    ledgerRootHash: 'a'.repeat(64),
    certificateHtmlPath: '',
    reportJsonPath: '',
    reproCommand: 'node dist/cli.js audit',
    fabSignOff: {
      profile: fab.profile,
      passed: fab.passed,
      gateStatus: fab.gateStatus,
      jlcFreeProtoEligible: fab.jlcFreeProtoEligible,
      slotHoleCount: fab.slotHoleCount,
      dnpDesignators: fab.dnpDesignators,
      dnpLeakedInPnp: fab.dnpLeakedInPnp,
      nonOrthogonalCount: fab.nonOrthogonalRotations.length,
      polarizedDriftCount: fab.polarizedRotationDrifts.length,
      nonOrthogonalRotations: fab.nonOrthogonalRotations,
      polarizedRotationDrifts: fab.polarizedRotationDrifts,
      findings: fab.findings,
      humanSignOffItems: fab.humanSignOffItems,
      checklist: fab.checklist,
      summary: fab.summary,
    },
  };
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

test('INV-SDD-1 & LOC budgets: pure signoff-ack has zero node imports and all 3 modules obey LOC limits', async () => {
  const coreSrc = await readFile(path.join(REPO_ROOT, 'src/core/signoff-ack.ts'), 'utf8');
  const storeSrc = await readFile(path.join(REPO_ROOT, 'src/ledger/signoff-store.ts'), 'utf8');
  const packSrc = await readFile(path.join(REPO_ROOT, 'src/runners/pcba-packager.ts'), 'utf8');

  assert.doesNotMatch(coreSrc, /from\s+['"]node:/, 'src/core/signoff-ack.ts must not import any node:* module');
  assert.doesNotMatch(
    coreSrc,
    /from\s+['"]\.\.?\/(drivers|providers|runners|judge|cli|ledger)\//,
    'src/core/signoff-ack.ts must not import imperative layers',
  );
  assert.ok(coreSrc.split('\n').length <= 380, `signoff-ack.ts LOC ${coreSrc.split('\n').length} > 380`);
  assert.ok(storeSrc.split('\n').length <= 260, `signoff-store.ts LOC ${storeSrc.split('\n').length} > 260`);
  assert.ok(packSrc.split('\n').length <= 340, `pcba-packager.ts LOC ${packSrc.split('\n').length} > 340`);
});

test('sha256HexPure matches node:crypto FIPS 180-4 across boundary lengths, UTF-8, and sliced views', () => {
  const cases: Array<string | Uint8Array> = [
    '',
    'abc',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(63),
    'a'.repeat(64),
    'a'.repeat(65),
    '嘉立创EDA PCBA 签核防篡改测试 2026',
    new Uint8Array(Array.from({ length: 4096 }, (_, i) => (i * 37 + 13) & 0xff)),
  ];
  for (const input of cases) {
    const expected = createHash('sha256').update(input).digest('hex');
    assert.equal(sha256HexPure(input), expected);
  }
  // Sliced Uint8Array with non-zero byteOffset
  const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const slice = backing.subarray(3, 8);
  assert.equal(sha256HexPure(slice), createHash('sha256').update(slice).digest('hex'));
});

test('isProfileAtLeastAsStrict enforces desktop < strict < automotive lattice and rejects unknown profiles', () => {
  assert.equal(isProfileAtLeastAsStrict('desktop', 'desktop'), true);
  assert.equal(isProfileAtLeastAsStrict('desktop', 'strict'), false);
  assert.equal(isProfileAtLeastAsStrict('desktop', 'automotive'), false);
  assert.equal(isProfileAtLeastAsStrict('strict', 'desktop'), true);
  assert.equal(isProfileAtLeastAsStrict('strict', 'strict'), true);
  assert.equal(isProfileAtLeastAsStrict('strict', 'automotive'), false);
  assert.equal(isProfileAtLeastAsStrict('automotive', 'desktop'), true);
  assert.equal(isProfileAtLeastAsStrict('automotive', 'strict'), true);
  assert.equal(isProfileAtLeastAsStrict('automotive', 'automotive'), true);
  assert.equal(isProfileAtLeastAsStrict('unknown' as DeratingProfile, 'desktop'), false);
});

test('Board fingerprint is deterministic across path separators/copies and invalidated by 1-byte mutation', async () => {
  // Pure file-based canonical sorting, extension filtering, and path normalization
  const fp1 = computeBoardFingerprintFromFiles([
    { relPath: 'sch\\Schematic1\\P1.esch2', contentHexOrUtf8: 'schematic-data' },
    { relPath: './board.eprj3', contentHexOrUtf8: '{"name":"demo"}' },
    { relPath: 'README.md', contentHexOrUtf8: 'ignored-doc' },
    { relPath: '.eda-bench/signoffs.jsonl', contentHexOrUtf8: 'ignored-ledger' },
  ]);
  const fp2 = computeBoardFingerprintFromFiles([
    { relPath: 'board.eprj3', contentHexOrUtf8: Buffer.from('{"name":"demo"}', 'utf8') },
    { relPath: 'sch/Schematic1/P1.esch2', contentHexOrUtf8: 'schematic-data' },
    { relPath: 'firmware/pins.h', contentHexOrUtf8: 'ignored-header' },
  ]);
  assert.equal(fp1.fingerprint, fp2.fingerprint);
  assert.equal(fp1.fileCount, 2);
  assert.deepEqual(fp1.fileList, ['board.eprj3', 'sch/Schematic1/P1.esch2']);

  assert.throws(
    () => computeBoardFingerprintFromFiles([{ relPath: '../escape.esch2', contentHexOrUtf8: 'x' }]),
    /traversal/i,
  );
  assert.throws(
    () =>
      computeBoardFingerprintFromFiles([
        { relPath: 'a.esch2', contentHexOrUtf8: '1' },
        { relPath: './a.esch2', contentHexOrUtf8: '2' },
      ]),
    /Duplicate/,
  );

  // Real fixture copy invariance + 1-byte mutation invalidation
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-signoff-fp-'));
  try {
    const copyA = path.join(tmp, 'copy-alpha');
    const copyB = path.join(tmp, 'nested', 'copy-beta');
    await cp(FIXTURE_USB_PCB, copyA, { recursive: true });
    await cp(FIXTURE_USB_PCB, copyB, { recursive: true });

    const dirFpA = await computeBoardFingerprintFromDir(copyA);
    const dirFpB = await computeBoardFingerprintFromDir(path.join(copyB, 'USB_Power_Sensor_Industrial.eprj3'));
    assert.equal(dirFpA.fingerprint, dirFpB.fingerprint);
    assert.ok(dirFpA.fileCount >= 5);
    assert.ok(dirFpA.fileList.includes('USB_Power_Sensor_Industrial.eprj3'));
    assert.ok(dirFpA.fileList.includes('pcb/PCB1.epcb2'));

    // Adding .eda-bench/signoffs.jsonl inside project dir MUST NOT change board fingerprint
    await appendSignOffAck(path.join(copyA, '.eda-bench', 'signoffs.jsonl'), {
      itemId: 'SIGNOFF-ROUTED-SLOTS',
      boardFingerprint: dirFpA.fingerprint,
      profile: 'desktop',
      signedBy: 'alice@hw',
      rationale: 'Verified in CAM preview',
      signedAt: '2026-01-01T00:00:00.000Z',
    });
    const afterLedgerFp = await computeBoardFingerprintFromDir(copyA);
    assert.equal(afterLedgerFp.fingerprint, dirFpA.fingerprint);

    // Mutating 1 byte in a schematic invalidates fingerprint immediately
    const schPath = path.join(copyB, 'sch', 'Schematic1', 'P1.esch2');
    const raw = await readFile(schPath);
    raw[raw.length - 1] = (raw[raw.length - 1]! ^ 0x01) & 0xff;
    await writeFile(schPath, raw);
    const mutatedFp = await computeBoardFingerprintFromDir(copyB);
    assert.notEqual(mutatedFp.fingerprint, dirFpA.fingerprint);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('evaluateSignOffAgainstFabGate enforces tamper->ERROR, hard FAIL unwaivable, hash/profile/revocation/metadata rules', () => {
  const fp = 'a'.repeat(64);
  const fabStrict = makeNeedsSignOffFabGate('strict');
  assert.equal(fabStrict.gateStatus, 'NEEDS_SIGN_OFF');
  assert.ok(fabStrict.humanSignOffItems.length >= 2);

  // 1. Corrupt ledger ALWAYS yields ERROR even if fabGate is PASS
  const passFab = evaluateFabSignOffGate({ gerber: parseGerberArchive(makeGerberZipBuf(CLEAN_DRL)), profile: 'desktop' });
  assert.equal(passFab.gateStatus, 'PASS');
  const errOnPass = evaluateSignOffAgainstFabGate(passFab, [], {
    boardFingerprint: fp,
    ledgerValid: false,
    ledgerError: 'SHA-256 tamper at line 1',
  });
  assert.equal(errOnPass.effectiveGateStatus, 'ERROR');
  assert.equal(errOnPass.releaseReady, false);

  // 2. Hard FAIL (DNP leaked in PnP) is NEVER waivable even with valid acks for every item
  const failNetlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      components: {
        r2: { props: { Designator: 'R2', Value: 'DNP', FootprintName: 'R0603' }, pinInfoMap: {} },
      },
    }),
  );
  const failPnp = parsePickAndPlaceBuffer(Buffer.from('Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value\nR2,R0603,10mm,10mm,T,45,DNP\n'));
  const failFab = evaluateFabSignOffGate({
    netlist: failNetlist,
    pickAndPlace: failPnp,
    gerber: parseGerberArchive(makeGerberZipBuf(SLOT_DRL)),
    rawExcellonText: SLOT_DRL,
    profile: 'desktop',
  });
  assert.equal(failFab.gateStatus, 'FAIL');
  const allFailAcks: SignOffAckRecord[] = failFab.humanSignOffItems.map((item, idx) => ({
    id: `ACK-${idx}`,
    itemId: item.id,
    boardFingerprint: fp,
    profile: 'automotive',
    signedBy: 'lead-eng',
    rationale: 'Attempted waiver',
    signedAt: '2026-01-01T00:00:00.000Z',
  }));
  const evalFail = evaluateSignOffAgainstFabGate(failFab, allFailAcks, { boardFingerprint: fp, ledgerValid: true });
  assert.equal(evalFail.effectiveGateStatus, 'FAIL');
  assert.equal(evalFail.releaseReady, false);

  // 3. Profile desktop -> strict rejected as PROFILE_TOO_WEAK; strict -> desktop accepted
  const desktopAcks: SignOffAckRecord[] = fabStrict.humanSignOffItems.map((item, idx) => ({
    id: `ACK-D-${idx}`,
    itemId: item.id,
    boardFingerprint: fp,
    profile: 'desktop',
    signedBy: 'alice',
    rationale: 'Checked on desktop profile',
    signedAt: '2026-01-01T00:00:00.000Z',
  }));
  const weakEval = evaluateSignOffAgainstFabGate(fabStrict, desktopAcks, { boardFingerprint: fp, ledgerValid: true });
  assert.equal(weakEval.effectiveGateStatus, 'NEEDS_SIGN_OFF');
  assert.equal(weakEval.releaseReady, false);
  assert.ok(weakEval.rejectedAcks.every((r) => r.reason === 'PROFILE_TOO_WEAK'));

  const fabDesktop = makeNeedsSignOffFabGate('desktop');
  const strictAcks: SignOffAckRecord[] = fabDesktop.humanSignOffItems.map((item, idx) => ({
    id: `ACK-S-${idx}`,
    itemId: item.id,
    boardFingerprint: fp,
    profile: 'strict',
    signedBy: 'alice',
    rationale: 'Checked under strict derating and CAM preview',
    signedAt: '2026-01-01T00:00:00.000Z',
  }));
  const upgradedEval = evaluateSignOffAgainstFabGate(fabDesktop, strictAcks, { boardFingerprint: fp, ledgerValid: true });
  assert.equal(upgradedEval.effectiveGateStatus, 'PASS');
  assert.equal(upgradedEval.releaseReady, true);
  assert.equal(upgradedEval.signedOffCount, fabDesktop.humanSignOffItems.length);

  // 4. Stale board hash, missing metadata, and chronological revocation
  const badHashEval = evaluateSignOffAgainstFabGate(fabDesktop, strictAcks, {
    boardFingerprint: 'b'.repeat(64),
    ledgerValid: true,
  });
  assert.equal(badHashEval.effectiveGateStatus, 'NEEDS_SIGN_OFF');
  assert.ok(badHashEval.rejectedAcks.every((r) => r.reason === 'BOARD_HASH_MISMATCH'));

  const missingMetaEval = evaluateSignOffAgainstFabGate(
    fabDesktop,
    [{ ...strictAcks[0]!, signedBy: '   ', rationale: '' }],
    { boardFingerprint: fp, ledgerValid: true },
  );
  assert.equal(missingMetaEval.rejectedAcks[0]!.reason, 'MISSING_METADATA');

  const revokedHistory: SignOffAckRecord[] = [
    ...strictAcks,
    {
      id: 'ACK-REV-1',
      itemId: fabDesktop.humanSignOffItems[0]!.id,
      boardFingerprint: fp,
      profile: 'desktop',
      signedBy: 'alice',
      rationale: 'Found slot width issue',
      signedAt: '2026-01-01T01:00:00.000Z',
      revoked: true,
      revokedReason: 'Slot plating mismatch',
    },
  ];
  const revokedEval = evaluateSignOffAgainstFabGate(fabDesktop, revokedHistory, { boardFingerprint: fp, ledgerValid: true });
  assert.equal(revokedEval.effectiveGateStatus, 'NEEDS_SIGN_OFF');
  assert.equal(revokedEval.releaseReady, false);
  assert.equal(revokedEval.pendingItems.length, 1);
  assert.equal(revokedEval.pendingItems[0]!.id, fabDesktop.humanSignOffItems[0]!.id);
  assert.ok(revokedEval.rejectedAcks.some((r) => r.reason === 'REVOKED'));

  // 5. Synthetic NEEDS_SIGN_OFF with 0 declared items must NEVER falsely auto-pass
  const emptyNeedsSignOff: FabSignOffGateResult = { ...fabDesktop, humanSignOffItems: [] };
  const emptyEval = evaluateSignOffAgainstFabGate(emptyNeedsSignOff, [], { boardFingerprint: fp, ledgerValid: true });
  assert.equal(emptyEval.effectiveGateStatus, 'NEEDS_SIGN_OFF');
  assert.equal(emptyEval.releaseReady, false);
});

test('buildCleanPnpCsv & buildJlcBomCsv strip DNP designators case-insensitively and format valid JLCPCB CSV', () => {
  const pnp = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'R1,R0603,10mm,20mm,T,-90,10k',
        'R2,R0603,14mm,20mm,T,0,DNP',
        'C1,C0603,18.5mm,5.25mm,B,360,100nF',
        'r4,R0402,22mm,5mm,T,90,NC',
      ].join('\n'),
      'utf8',
    ),
  );
  const cleanPnp = buildCleanPnpCsv(pnp, [' r2 ', 'R4']);
  assert.equal(cleanPnp.includedCount, 2);
  assert.deepEqual(cleanPnp.strippedDesignators, ['R2', 'r4']);
  assert.ok(cleanPnp.csv.startsWith('Designator,Mid X,Mid Y,Layer,Rotation\n'));
  const reparsed = parsePickAndPlaceBuffer(Buffer.from(cleanPnp.csv, 'utf8'));
  assert.deepEqual(
    reparsed.rows.map((r) => ({ d: r.designator, l: r.layer, rot: r.rotationDeg })),
    [
      { d: 'C1', l: 'Bottom', rot: 0 },
      { d: 'R1', l: 'Top', rot: 270 },
    ],
  );

  const bom = parseBomCsv(
    [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '3,"R1, R2, R3","10k, 1%",10k,R0603,RC0603,C25804',
      '1,R4,DNP,NC,R0603,DNP,',
      '1,C1,100nF,100nF,C0603,CL10B104,C14663',
    ].join('\n'),
  );
  const jlcBom = buildJlcBomCsv(bom, ['r2', 'R4']);
  assert.equal(jlcBom.lineCount, 2);
  assert.deepEqual(jlcBom.strippedDesignators, ['R2', 'R4']);
  assert.ok(jlcBom.csv.startsWith('Comment,Designator,Footprint,LCSC Part #\n'));
  assert.ok(jlcBom.csv.includes('"10k, 1%","R1, R3",R0603,C25804'));
  assert.ok(!jlcBom.csv.includes('R2'));
  assert.ok(!jlcBom.csv.includes('R4'));
});

test('evaluatePcbaReleaseGate enforces strict ERROR > FAIL > INCONCLUSIVE > NEEDS_SIGN_OFF > READY precedence', () => {
  const fp = 'c'.repeat(64);
  const passFab = evaluateFabSignOffGate({ gerber: parseGerberArchive(makeGerberZipBuf(CLEAN_DRL)), profile: 'desktop' });
  const passSignOff = evaluateSignOffAgainstFabGate(passFab, [], { boardFingerprint: fp, ledgerValid: true });
  const errSignOff = evaluateSignOffAgainstFabGate(passFab, [], { boardFingerprint: fp, ledgerValid: false, ledgerError: 'corrupt' });
  const needsFab = makeNeedsSignOffFabGate('desktop');
  const needsSignOff = evaluateSignOffAgainstFabGate(needsFab, [], { boardFingerprint: fp, ledgerValid: true });

  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'ERROR', signOff: passSignOff, hasGerber: true, hasBom: true, hasPnp: true }).status,
    'BLOCKED_ERROR',
  );
  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'PASS', signOff: errSignOff, hasGerber: true, hasBom: true, hasPnp: true }).status,
    'BLOCKED_ERROR',
  );
  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'FAIL', signOff: passSignOff, hasGerber: true, hasBom: true, hasPnp: true }).status,
    'BLOCKED_FAIL',
  );
  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'INCONCLUSIVE', signOff: passSignOff, hasGerber: true, hasBom: true, hasPnp: true }).status,
    'BLOCKED_INCONCLUSIVE',
  );
  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'PASS', signOff: passSignOff, hasGerber: false, hasBom: true, hasPnp: true }).status,
    'BLOCKED_FAIL',
  );
  assert.equal(
    evaluatePcbaReleaseGate({ judgeVerdict: 'PASS', signOff: needsSignOff, hasGerber: true, hasBom: true, hasPnp: true }).status,
    'NEEDS_SIGN_OFF',
  );
  const ready = evaluatePcbaReleaseGate({ judgeVerdict: 'PASS', signOff: passSignOff, hasGerber: true, hasBom: true, hasPnp: true });
  assert.equal(ready.allowed, true);
  assert.equal(ready.status, 'READY');
  assert.deepEqual(ready.blockingReasons, []);
});

test('SHA-256 signoff-store handles missing file, valid chaining, 1-byte tamper, malformed JSON, and append refusal', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-signoff-ledger-'));
  try {
    const storePath = path.join(tmp, '.eda-bench', 'signoffs.jsonl');
    const empty = await loadSignOffLedger(storePath);
    assert.equal(empty.valid, true);
    assert.deepEqual(empty.entries, []);
    assert.equal(empty.headHash, 'GENESIS');

    // Reading a directory path (EISDIR) is NOT treated as valid empty ledger
    const dirErr = await loadSignOffLedger(tmp);
    assert.equal(dirErr.valid, false);
    assert.ok(dirErr.error);

    const e1 = await appendSignOffAck(storePath, {
      itemId: 'SIGNOFF-ROUTED-SLOTS',
      boardFingerprint: 'd'.repeat(64),
      profile: 'strict',
      signedBy: 'alice@lab',
      rationale: 'Verified 0.8mm plated slot width',
      signedAt: '2026-01-01T00:00:00.000Z',
    });
    const e2 = await appendSignOffAck(storePath, {
      itemId: 'SIGNOFF-NON-ORTHOGONAL-ROT',
      boardFingerprint: 'd'.repeat(64),
      profile: 'strict',
      signedBy: 'bob@lab',
      rationale: 'Verified 45deg resistor in 3D preview',
      signedAt: '2026-01-01T00:05:00.000Z',
    });
    assert.equal(e1.seq, 1);
    assert.equal(e1.prevHash, 'GENESIS');
    assert.equal(e2.seq, 2);
    assert.equal(e2.prevHash, e1.entryHash);

    const verified = await verifySignOffLedger(storePath);
    assert.equal(verified.valid, true);
    assert.equal(verified.entryCount, 2);
    assert.equal(verified.headHash, e2.entryHash);

    // 1-byte tamper detection & append refusal
    const raw = await readFile(storePath, 'utf8');
    await writeFile(storePath, raw.replace('0.8mm', '0.9mm'), 'utf8');
    const tampered = await loadSignOffLedger(storePath);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.brokenAtLine, 1);
    assert.deepEqual(tampered.entries, []);
    assert.deepEqual(tampered.acks, []);
    await assert.rejects(
      () =>
        appendSignOffAck(storePath, {
          itemId: 'SIGNOFF-NEW',
          boardFingerprint: 'd'.repeat(64),
          profile: 'desktop',
          signedBy: 'eve',
          rationale: 'should fail',
        }),
      /tampered sign-off ledger/,
    );

    // Malformed JSON detection
    const badJsonPath = path.join(tmp, 'malformed.jsonl');
    await writeFile(badJsonPath, '{not-valid-json\n', 'utf8');
    const malformed = await verifySignOffLedger(badJsonPath);
    assert.equal(malformed.valid, false);
    assert.equal(malformed.brokenAtLine, 1);
    assert.match(malformed.error ?? '', /Malformed JSON/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('exportVerifiedPcbaPack & verifyPcbaPackZip enforce gating, determinism, DNP zero-leak, and tamper detection', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-pcba-pack-'));
  try {
    const projectDir = path.join(tmp, 'project');
    await cp(FIXTURE_USB_PCB, projectDir, { recursive: true });
    const storePath = path.join(projectDir, '.eda-bench', 'signoffs.jsonl');
    const gerberPath = path.join(tmp, 'gerber.zip');
    const bomPath = path.join(tmp, 'bom.csv');
    const pnpPath = path.join(tmp, 'pnp.csv');
    const certPath = path.join(tmp, 'audit-certificate.html');

    await writeFile(gerberPath, makeGerberZipBuf(SLOT_DRL));
    await writeFile(
      bomPath,
      [
        'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
        '1,R1,10k,10k,R0603,RC0603,C25804',
        '1,R2,DNP,NC,R0603,DNP,',
        '1,C1,100nF,100nF,C0603,CL10B104,C14663',
      ].join('\n'),
      'utf8',
    );
    // Write UTF-16LE BOM TSV Pick&Place (matching real JLCEDA Pro export format!) including a DNP part to verify stripping
    const utf16PnpText = [
      'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\tValue',
      'R1\tR0603\t10mm\t10mm\tT\t45\t10k',
      'R2\tR0603\t12mm\t10mm\tT\t0\tDNP',
      'C1\tC0603\t15mm\t10mm\tB\t90\t100nF',
    ].join('\n');
    await writeFile(pnpPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16PnpText, 'utf16le')]));
    await writeFile(certPath, '<!doctype html><html><body>EDA-Bench Certificate</body></html>\n', 'utf8');

    const fabStrict = makeNeedsSignOffFabGate('strict');
    const auditStrict = makeAuditSummaryFromFab(fabStrict);
    const blockedZip = path.join(tmp, 'blocked.zip');

    // 1. Unsigned NEEDS_SIGN_OFF blocks export (exitCode 1) and does NOT create ZIP
    const unsignedRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: blockedZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
      certificateHtmlPath: certPath,
    });
    assert.equal(unsignedRes.allowed, false);
    assert.equal(unsignedRes.status, 'NEEDS_SIGN_OFF');
    assert.equal(unsignedRes.exitCode, 1);
    assert.equal(await fileExists(blockedZip), false);

    // 2. Sign all items under 'strict' profile -> READY, deterministic ZIP, passes verifyPcbaPackZip
    for (const item of fabStrict.humanSignOffItems) {
      await appendSignOffAck(storePath, {
        itemId: item.id,
        boardFingerprint: unsignedRes.boardFingerprint,
        profile: 'strict',
        signedBy: 'chief-hw-eng',
        rationale: `Verified ${item.id} on JLCPCB CAM & 3D preview`,
        signedAt: '2026-01-01T00:00:00.000Z',
      });
    }

    const okZip1 = path.join(tmp, 'release-1.zip');
    const okZip2 = path.join(tmp, 'release-2.zip');
    const pack1 = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: okZip1,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
      certificateHtmlPath: certPath,
    });
    const pack2 = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: okZip2,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
      certificateHtmlPath: certPath,
    });
    assert.equal(pack1.allowed, true);
    assert.equal(pack1.status, 'READY');
    assert.equal(pack1.exitCode, 0);
    assert.equal(pack1.zipSha256, pack2.zipSha256, 'PCBA Release Pack ZIP must be deterministic byte-for-byte');
    assert.deepEqual(await readFile(okZip1), await readFile(okZip2));

    const verifyOk = await verifyPcbaPackZip(okZip1);
    assert.equal(verifyOk.valid, true, `Expected valid pack, got errors: ${verifyOk.errors.join('; ')}`);
    assert.deepEqual(verifyOk.verifiedFiles, [
      'audit-certificate.html',
      'gerber.zip',
      'jlcpcb-bom.csv',
      'jlcpcb-pnp.csv',
      'signoff-receipt.json',
    ]);
    assert.deepEqual(verifyOk.dnpLeakedInPnp, []);
    assert.deepEqual(verifyOk.dnpLeakedInBom, []);
    assert.deepEqual(verifyOk.manifest?.dnpDesignators, ['R2']);

    // Verify zero DNP present in packaged CSVs
    const entries = readZipEntries(await readFile(okZip1));
    assert.ok(!entries.get('jlcpcb-pnp.csv')!.data.toString('utf8').includes('R2'));
    assert.ok(!entries.get('jlcpcb-bom.csv')!.data.toString('utf8').includes('R2'));

    // 3. Weaker audit profile (desktop audit requested as strict release) is blocked
    const desktopAudit = makeAuditSummaryFromFab(makeNeedsSignOffFabGate('desktop'));
    const weakAuditZip = path.join(tmp, 'weak-audit.zip');
    const weakAuditRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: weakAuditZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: desktopAudit,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(weakAuditRes.allowed, false);
    assert.equal(weakAuditRes.exitCode, 1);
    assert.equal(await fileExists(weakAuditZip), false);

    // 4. Adversarial ZIP tamper tests on verifyPcbaPackZip
    // 4a. 1-byte tamper in gerber.zip
    const tamperGerberMap: Record<string, Uint8Array> = {};
    for (const [k, v] of entries.entries()) tamperGerberMap[k] = new Uint8Array(v.data);
    const gBytes = tamperGerberMap['gerber.zip']!;
    gBytes[0] = (gBytes[0]! ^ 0xff) & 0xff;
    const tamperGerberZip = path.join(tmp, 'tamper-gerber.zip');
    await writeFile(tamperGerberZip, zipSync(tamperGerberMap));
    const vGerber = await verifyPcbaPackZip(tamperGerberZip);
    assert.equal(vGerber.valid, false);
    assert.ok(vGerber.errors.some((e) => e.includes('Integrity mismatch for gerber.zip')));

    // 4a-bis. Missing required file (signoff-receipt.json removed from ZIP and manifest)
    const missingReqMap: Record<string, Uint8Array> = {};
    for (const [k, v] of entries.entries()) if (k !== 'signoff-receipt.json') missingReqMap[k] = new Uint8Array(v.data);
    const strippedManifest: PcbaReleaseManifest = JSON.parse(entries.get('pcba-manifest.json')!.data.toString('utf8'));
    strippedManifest.files = strippedManifest.files.filter((f) => f.path !== 'signoff-receipt.json');
    missingReqMap['pcba-manifest.json'] = strToU8(`${JSON.stringify(strippedManifest, null, 2)}\n`);
    const missingReqZip = path.join(tmp, 'missing-receipt.zip');
    await writeFile(missingReqZip, zipSync(missingReqMap));
    const vMissingReq = await verifyPcbaPackZip(missingReqZip);
    assert.equal(vMissingReq.valid, false);
    assert.ok(vMissingReq.errors.some((e) => e.includes('Required file missing')));

    // 4a-ter. Manifest vs receipt boardFingerprint mismatch (even when hashes updated)
    const fpMismatchMap: Record<string, Uint8Array> = {};
    for (const [k, v] of entries.entries()) fpMismatchMap[k] = new Uint8Array(v.data);
    const forgedReceipt = JSON.parse(entries.get('signoff-receipt.json')!.data.toString('utf8')) as { boardFingerprint: string };
    forgedReceipt.boardFingerprint = 'f'.repeat(64);
    fpMismatchMap['signoff-receipt.json'] = strToU8(`${JSON.stringify(forgedReceipt, null, 2)}\n`);
    const mismatchManifest: PcbaReleaseManifest = JSON.parse(entries.get('pcba-manifest.json')!.data.toString('utf8'));
    const recMeta = mismatchManifest.files.find((f) => f.path === 'signoff-receipt.json')!;
    recMeta.bytes = fpMismatchMap['signoff-receipt.json'].byteLength;
    recMeta.sha256 = createHash('sha256').update(fpMismatchMap['signoff-receipt.json']).digest('hex');
    fpMismatchMap['pcba-manifest.json'] = strToU8(`${JSON.stringify(mismatchManifest, null, 2)}\n`);
    const fpMismatchZip = path.join(tmp, 'fp-mismatch.zip');
    await writeFile(fpMismatchZip, zipSync(fpMismatchMap));
    const vFpMismatch = await verifyPcbaPackZip(fpMismatchZip);
    assert.equal(vFpMismatch.valid, false);
    assert.ok(vFpMismatch.errors.some((e) => e.includes('boardFingerprint mismatch')));

    // 4a-quater. Corrupt non-ZIP payload
    const corruptZip = path.join(tmp, 'corrupt.zip');
    await writeFile(corruptZip, 'not a zip file at all', 'utf8');
    const vCorrupt = await verifyPcbaPackZip(corruptZip);
    assert.equal(vCorrupt.valid, false);
    assert.ok(vCorrupt.errors.length > 0);

    // 3b. Hard FAIL audit is blocked (exitCode 1, BLOCKED_FAIL) even when all sign-off acks exist
    const hardFailFab: FabSignOffGateResult = { ...fabStrict, passed: false, gateStatus: 'FAIL', dnpLeakedInPnp: ['R2'] };
    const hardFailZip = path.join(tmp, 'hard-fail.zip');
    const hardFailRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: hardFailZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: makeAuditSummaryFromFab(hardFailFab),
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(hardFailRes.allowed, false);
    assert.equal(hardFailRes.status, 'BLOCKED_FAIL');
    assert.equal(hardFailRes.exitCode, 1);
    assert.equal(await fileExists(hardFailZip), false);

    // 3c. Missing required Gerber artifact is blocked (exitCode 1, BLOCKED_FAIL)
    const missingGerberZip = path.join(tmp, 'missing-gerber.zip');
    const missingGerberRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: missingGerberZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(missingGerberRes.allowed, false);
    assert.equal(missingGerberRes.status, 'BLOCKED_FAIL');
    assert.equal(missingGerberRes.exitCode, 1);
    assert.equal(await fileExists(missingGerberZip), false);

    // 4b. Unmanifested rogue file injection
    const rogueMap: Record<string, Uint8Array> = {};
    for (const [k, v] of entries.entries()) rogueMap[k] = new Uint8Array(v.data);
    rogueMap['rogue-extra.txt'] = strToU8('injected');
    const rogueZip = path.join(tmp, 'rogue.zip');
    await writeFile(rogueZip, zipSync(rogueMap));
    const vRogue = await verifyPcbaPackZip(rogueZip);
    assert.equal(vRogue.valid, false);
    assert.ok(vRogue.errors.some((e) => e.includes('Unexpected unmanifested file')));

    // 4c. Re-hashed DNP smuggling attack into jlcpcb-pnp.csv
    const smuggleMap: Record<string, Uint8Array> = {};
    for (const [k, v] of entries.entries()) smuggleMap[k] = new Uint8Array(v.data);
    const poisonedPnp = `${entries.get('jlcpcb-pnp.csv')!.data.toString('utf8')}R2,12mm,10mm,Top,0\n`;
    smuggleMap['jlcpcb-pnp.csv'] = strToU8(poisonedPnp);
    const forgedManifest: PcbaReleaseManifest = JSON.parse(entries.get('pcba-manifest.json')!.data.toString('utf8'));
    forgedManifest.pnpIncludedCount += 1;
    const pnpMeta = forgedManifest.files.find((f) => f.path === 'jlcpcb-pnp.csv')!;
    pnpMeta.bytes = smuggleMap['jlcpcb-pnp.csv'].byteLength;
    pnpMeta.sha256 = createHash('sha256').update(smuggleMap['jlcpcb-pnp.csv']).digest('hex');
    smuggleMap['pcba-manifest.json'] = strToU8(`${JSON.stringify(forgedManifest, null, 2)}\n`);
    const smuggleZip = path.join(tmp, 'smuggle-dnp.zip');
    await writeFile(smuggleZip, zipSync(smuggleMap));
    const vSmuggle = await verifyPcbaPackZip(smuggleZip);
    assert.equal(vSmuggle.valid, false);
    assert.deepEqual(vSmuggle.dnpLeakedInPnp, ['R2']);

    // 5. Post-sign-off 1-byte board edit invalidates acks and blocks export (exitCode 1)
    const epcbPath = path.join(projectDir, 'pcb', 'PCB1.epcb2');
    const epcbRaw = await readFile(epcbPath);
    epcbRaw[epcbRaw.length - 1] = (epcbRaw[epcbRaw.length - 1]! ^ 0x01) & 0xff;
    await writeFile(epcbPath, epcbRaw);
    const postEditZip = path.join(tmp, 'post-edit.zip');
    const postEditRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: postEditZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(postEditRes.allowed, false);
    assert.equal(postEditRes.status, 'NEEDS_SIGN_OFF');
    assert.equal(postEditRes.exitCode, 1);
    assert.ok(postEditRes.signOff.rejectedAcks.every((r) => r.reason === 'BOARD_HASH_MISMATCH'));
    assert.equal(await fileExists(postEditZip), false);

    // 6. Tampered sign-off ledger returns BLOCKED_ERROR (exitCode 2) and refuses to write ZIP
    const ledgerRaw = await readFile(storePath, 'utf8');
    await writeFile(storePath, ledgerRaw.replace('chief-hw-eng', 'impostor-eng'), 'utf8');
    const tamperLedgerZip = path.join(tmp, 'tamper-ledger.zip');
    const tamperLedgerRes = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: tamperLedgerZip,
      signOffStorePath: storePath,
      profile: 'strict',
      auditResult: auditStrict,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(tamperLedgerRes.allowed, false);
    assert.equal(tamperLedgerRes.status, 'BLOCKED_ERROR');
    assert.equal(tamperLedgerRes.exitCode, 2);
    assert.equal(await fileExists(tamperLedgerZip), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('exportVerifiedPcbaPack works end-to-end with injected mock EdaDriverPort when auditResult is omitted', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-pcba-driver-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projectDir = path.join(tmp, 'proj');
    await cp(FIXTURE_USB_PCB, projectDir, { recursive: true });
    const cleanGerberBuf = makeGerberZipBuf(CLEAN_DRL);
    const cleanPnpBuf = Buffer.from(
      'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value\nR1,R0603,10mm,10mm,T,0,10k\n',
      'utf8',
    );
    const cleanGerberB64 = cleanGerberBuf.toString('base64');
    const cleanPnpB64 = cleanPnpBuf.toString('base64');
    const netlistJson = JSON.stringify({
      version: '2.0.0',
      projectId: 'mock-pcba',
      components: {
        r1: {
          props: { Designator: 'R1', Value: '10k', FootprintName: 'R0603', 'Supplier Part': 'C25804' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VCC' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
      },
    });
    const bomText = 'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part\n1,R1,10k,10k,R0603,RC0603,C25804\n';

    const mockDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async invokeCode() {
        return {
          ok: true,
          value: {
            projectUuid: 'u1',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: [],
            netlistText: netlistJson,
            bomCsvText: bomText,
            pngBase64: Buffer.from('png').toString('base64'),
            pcb: {
              pcbUuid: 'pcb-1',
              pcbName: 'PCB1',
              componentDesignators: ['R1'],
              ratlineCount: 0,
              drcPassed: true,
              drcCategories: [],
              gerberBase64: cleanGerberB64,
              gerberBytes: cleanGerberBuf.byteLength,
              pickAndPlaceCsv: null,
              pickAndPlaceBase64: cleanPnpB64,
              pickAndPlaceBytes: cleanPnpBuf.byteLength,
              exportErrors: {},
            },
            exportErrors: {},
          } as never,
        };
      },
      async withHeadlessSession(_p, fn, hooks) {
        await hooks?.onOpen?.('sid');
        try {
          return await fn('sid');
        } finally {
          await hooks?.onClose?.('sid', true);
        }
      },
    };

    const outZip = path.join(tmp, 'driver-pack.zip');
    const res = await exportVerifiedPcbaPack({
      projectPath: projectDir,
      outZipPath: outZip,
      profile: 'desktop',
      driver: mockDriver,
    });
    assert.equal(res.allowed, true, `Unexpected block: ${res.blockingReasons.join('; ')}`);
    assert.equal(res.exitCode, 0);
    const ver = await verifyPcbaPackZip(outZip);
    assert.equal(ver.valid, true, `Verify errors: ${ver.errors.join('; ')}`);
    assert.ok(ver.verifiedFiles.includes('audit-certificate.html'));
    assert.ok(ver.verifiedFiles.includes('gerber.zip'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
