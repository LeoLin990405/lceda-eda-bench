import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { DIAGNOSTIC_CODE_CATALOG } from '../core/error-catalog.js';
import { explainDiagnosticEntry } from '../core/error-explainer.js';
import { evaluateFabSignOffGate, type DeratingProfile, type FabSignOffGateResult } from '../core/fab-verify.js';
import { parseGerberArchive } from '../core/gerber-parser.js';
import { parseBomCsv } from '../core/netlist-parser.js';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import type { EdaDriverPort } from '../core/types.js';
import * as sdk from '../index.js';
import { appendSignOffAck, computeBoardFingerprintFromDir } from '../ledger/signoff-store.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { exportVerifiedPcbaPack } from '../runners/pcba-packager.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { auditProject, type AuditSummaryRecord } from '../runners/project-auditor.js';
import { buildStoredZip } from './test-helpers.js';

const execFileAsync = promisify(execFile);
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

function makeGerberZip(drl: string): Buffer {
  return buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': OUTLINE_50X33_GKO,
    'Drill_PTH_Through.DRL': drl,
  });
}

async function runCliInProc(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => {
    outLines.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    errLines.push(args.map(String).join(' '));
  };
  try {
    const code = await dispatchCommand(parseCliArgs(argv), REPO_ROOT);
    return { code, stdout: outLines.join('\n'), stderr: errLines.join('\n') };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

function makeMockDriver(opts: { dnpLeakInPnp?: boolean; drl?: string } = {}): EdaDriverPort {
  const gerberBuf = makeGerberZip(opts.drl ?? SLOT_DRL);
  const pnpLines = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'R1,R0603,10mm,10mm,T,0,10k',
    'C1,C0603,14mm,10mm,T,0,100nF',
    ...(opts.dnpLeakInPnp ? ['R2,R0603,18mm,10mm,T,0,DNP'] : []),
  ];
  const pnpBuf = Buffer.from(`${pnpLines.join('\n')}\n`, 'utf8');
  const netlistJson = JSON.stringify({
    version: '2.0.0',
    projectId: 'v12-mock',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '10k', FootprintName: 'R0603', 'Supplier Part': 'C25804' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'SIG1' } },
      },
      r2: {
        props: { Designator: 'R2', Value: 'DNP', FootprintName: 'R0603', Description: 'Do Not Populate' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'SIG1' }, '2': { number: '2', name: '2', net: 'GND' } },
      },
      c1: {
        props: { Designator: 'C1', Value: '100nF 50V X7R', FootprintName: 'C0603', Voltage: '50V', 'Supplier Part': 'C14663' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
      },
    },
  });
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,R1,10k,10k,R0603,RC0603,C25804',
    '1,R2,DNP,NC,R0603,DNP,',
    '1,C1,100nF 50V X7R,100nF,C0603,CC0603,C14663',
  ].join('\n');

  return {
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
          projectUuid: 'u-v12',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 3, overlaps: [] },
          drcViolations: [],
          netlistText: netlistJson,
          bomCsvText: bomText,
          pngBase64: Buffer.from('mock-png').toString('base64'),
          pcb: {
            pcbUuid: 'pcb-v12',
            pcbName: 'PCB1',
            componentDesignators: ['R1', 'R2', 'C1'],
            ratlineCount: 0,
            drcPassed: true,
            drcCategories: [],
            gerberBase64: gerberBuf.toString('base64'),
            gerberBytes: gerberBuf.byteLength,
            pickAndPlaceCsv: null,
            pickAndPlaceBase64: pnpBuf.toString('base64'),
            pickAndPlaceBytes: pnpBuf.byteLength,
            exportErrors: {},
          },
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(_p, fn, hooks) {
      await hooks?.onOpen?.('sid-v12');
      try {
        return await fn('sid-v12');
      } finally {
        await hooks?.onClose?.('sid-v12', true);
      }
    },
  };
}

test('v1.2 error-catalog covers all 17 new Chinese codes, stays <= 420 LOC, and index.ts exports Wave A APIs', async () => {
  const newCodes = [
    'AUTO_DECAP_MISSING',
    'AUTO_DECAP_DISTANCE',
    'AUTO_ESD_MISSING',
    'AUTO_ESD_DISTANCE',
    'AUTO_XTAL_DISTANCE',
    'AUTO_XTAL_LOAD_MISMATCH',
    'AUTO_HV_CLEARANCE',
    'AUTO_POWER_TRACK_NECK',
    'AUTO_POWER_SINGLE_VIA',
    'BOM_OPT_MISSING_LCSC',
    'BOM_OPT_STOCK_RISK',
    'BOM_OPT_HIGH_COST_EXTENDED',
    'BOM_OPT_MIXED_TH_SMT',
    'SIGNOFF_PENDING',
    'SIGNOFF_STALE',
    'SIGNOFF_TAMPERED',
    'PCBA_PACK_BLOCKED',
  ];
  for (const code of newCodes) {
    const entry = DIAGNOSTIC_CODE_CATALOG[code];
    assert.ok(entry, `Missing DIAGNOSTIC_CODE_CATALOG entry for ${code}`);
    assert.ok(entry.zhTitle.length >= 4, `Empty zhTitle for ${code}`);
    assert.ok(entry.zhExplain.length >= 8, `Empty zhExplain for ${code}`);
    assert.ok(entry.zhAction && entry.zhAction.length >= 6, `Empty zhAction for ${code}`);
    assert.ok(entry.enTitle.length >= 4, `Empty enTitle for ${code}`);
    const explained = explainDiagnosticEntry({ code, severity: 'warn', message: `Synthetic ${code}` });
    assert.equal(explained.zhTitle, entry.zhTitle);
  }

  const catalogLoc = (await readFile(path.join(REPO_ROOT, 'src/core/error-catalog.ts'), 'utf8')).split('\n').length;
  const dualMcpLoc = (await readFile(path.join(REPO_ROOT, 'src/core/dual-mcp.ts'), 'utf8')).split('\n').length;
  assert.ok(catalogLoc <= 420, `error-catalog.ts LOC ${catalogLoc} > 420`);
  assert.ok(dualMcpLoc <= 420, `dual-mcp.ts LOC ${dualMcpLoc} > 420`);

  assert.equal(typeof sdk.evaluateSignOffAgainstFabGate, 'function');
  assert.equal(typeof sdk.computeBoardFingerprintFromDir, 'function');
  assert.equal(typeof sdk.exportVerifiedPcbaPack, 'function');
  assert.equal(typeof sdk.verifyPcbaPackZip, 'function');
  assert.equal(typeof sdk.evaluateAutoBoardRules, 'function');
  assert.equal(typeof sdk.optimizeBomForJlcpcb, 'function');
  assert.equal(typeof sdk.buildDeterministicFixPlan, 'function');
});

test('auditProject & verifyBoardUnified integrate boardFingerprint, signOffEvaluation, autoBoardAudit, bomOptimization & fixPlan', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v12-audit-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const projectDir = path.join(tmp, 'board');
    await cp(FIXTURE_USB_PCB, projectDir, { recursive: true });
    const storePath = path.join(tmp, 'signoffs.jsonl');

    // 1. Unsigned NEEDS_SIGN_OFF (G85 slot in mock Gerber)
    const unsigned = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-1'),
      includePcb: true,
      profile: 'desktop',
      signOffStorePath: storePath,
      driver: makeMockDriver({ drl: SLOT_DRL }),
    });
    assert.match(unsigned.summary.boardFingerprint ?? '', /^[0-9a-f]{64}$/);
    assert.equal(unsigned.summary.verdict, 'FAIL');
    assert.equal(unsigned.summary.fabGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(unsigned.summary.signOffEvaluation?.effectiveGateStatus, 'NEEDS_SIGN_OFF');
    assert.ok(unsigned.summary.autoBoardAudit);
    assert.ok(unsigned.summary.bomOptimization);
    assert.ok(unsigned.summary.fixPlan && unsigned.summary.fixPlan.totalActions > 0);
    // Ensure audit-summary.json has no private host path leaks
    const savedSummaryRaw = await readFile(path.join(tmp, 'audit-1', 'audit-summary.json'), 'utf8');
    assert.doesNotMatch(savedSummaryRaw, /\/Users\/[A-Za-z0-9._-]+\//);

    // 2. Sign off all required items for exact boardFingerprint -> audit & verifyBoardUnified become PASS / READY
    for (const item of unsigned.fabSignOff?.humanSignOffItems ?? []) {
      await appendSignOffAck(storePath, {
        itemId: item.id,
        boardFingerprint: unsigned.summary.boardFingerprint!,
        profile: 'desktop',
        signedBy: 'alice@hw',
        rationale: `Checked ${item.id} on JLCPCB preview`,
      });
    }
    const signedAudit = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-2'),
      includePcb: true,
      profile: 'desktop',
      signOffStorePath: storePath,
      driver: makeMockDriver({ drl: SLOT_DRL }),
    });
    assert.equal(signedAudit.summary.verdict, 'PASS');
    assert.equal(signedAudit.summary.fabGateStatus, 'PASS');
    assert.equal(signedAudit.summary.signOffEvaluation?.effectiveGateStatus, 'PASS');

    // Verify audit-certificate.html emitted by auditProject renders v1.2 board fingerprint, sign-off, BOM opt, auto-board & fix plan
    const certHtml = await readFile(signedAudit.summary.certificateHtmlPath, 'utf8');
    assert.ok(certHtml.includes(unsigned.summary.boardFingerprint!.slice(0, 12)), 'Certificate must render boardFingerprint');
    assert.ok(certHtml.includes('人工签核') || certHtml.includes('Sign-Off'), 'Certificate must render sign-off evaluation');
    assert.ok(certHtml.includes('BOM') || certHtml.includes('优化'), 'Certificate must render BOM optimization');
    assert.ok(certHtml.includes('EMC') || certHtml.includes('PI') || certHtml.includes('自动'), 'Certificate must render auto-board audit');

    const verifiedBoard = await verifyBoardUnified({
      projectPath: projectDir,
      includePcb: true,
      verifyLcsc: false,
      profile: 'desktop',
      signOffStorePath: storePath,
      outDir: path.join(tmp, 'verify-ready'),
      driver: makeMockDriver({ drl: SLOT_DRL }),
    });
    assert.equal(verifiedBoard.scorecard.overallGate, 'READY');
    assert.equal(verifiedBoard.releaseStatus, 'READY');
    assert.equal(verifiedBoard.boardFingerprint, unsigned.summary.boardFingerprint);
    assert.equal(verifiedBoard.signOffEvaluation?.effectiveGateStatus, 'PASS');

    // 2b. Regression test (#101): signed-off auditProject().summary -> 1-byte board mutation -> exportVerifiedPcbaPack MUST block!
    const mutatedProjDir = path.join(tmp, 'board-mutated-after-signoff');
    await cp(projectDir, mutatedProjDir, { recursive: true });
    const mutPcb = path.join(mutatedProjDir, 'pcb', 'PCB1.epcb2');
    const mutRaw = await readFile(mutPcb);
    mutRaw[mutRaw.length - 1] = (mutRaw[mutRaw.length - 1]! ^ 0x01) & 0xff;
    await writeFile(mutPcb, mutRaw);
    const staleGerberPath = path.join(tmp, 'stale-gerber.zip');
    const staleBomPath = path.join(tmp, 'stale-bom.csv');
    const stalePnpPath = path.join(tmp, 'stale-pnp.csv');
    await writeFile(staleGerberPath, makeGerberZip(SLOT_DRL));
    await writeFile(staleBomPath, 'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part\n1,R1,10k,10k,R0603,RC0603,C25804\n', 'utf8');
    await writeFile(stalePnpPath, 'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value\nR1,R0603,10mm,10mm,T,0,10k\n', 'utf8');
    const blockedMutatedZip = path.join(tmp, 'mutated-should-block.zip');
    const blockedMutatedRes = await exportVerifiedPcbaPack({
      projectPath: mutatedProjDir,
      outZipPath: blockedMutatedZip,
      signOffStorePath: storePath,
      profile: 'desktop',
      auditResult: signedAudit.summary,
      gerberZipPath: staleGerberPath,
      bomCsvPath: staleBomPath,
      pnpCsvPath: stalePnpPath,
    });
    assert.equal(blockedMutatedRes.allowed, false, '1-byte board mutation MUST invalidate signed-off auditResult');
    assert.equal(blockedMutatedRes.exitCode, 1);
    assert.ok(blockedMutatedRes.signOff.rejectedAcks.some((r) => r.reason === 'BOARD_HASH_MISMATCH'));
    assert.ok(blockedMutatedRes.blockingReasons.some((r) => r.includes('boardFingerprint')));
    await assert.rejects(() => access(blockedMutatedZip));

    // Also test clean PASS board (0 sign-off anomalies) with stale auditResult.boardFingerprint -> MUST still block!
    const cleanAuditRes = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-clean'),
      includePcb: true,
      profile: 'desktop',
      driver: makeMockDriver({ drl: 'M48\nMETRIC,LZ,0000.00000\nT01C0.30\n%\nT01\nX10.0Y10.0\nM30' }),
    });
    assert.equal(cleanAuditRes.summary.verdict, 'PASS');
    const blockedCleanMutZip = path.join(tmp, 'clean-mutated-should-block.zip');
    const blockedCleanMut = await exportVerifiedPcbaPack({
      projectPath: mutatedProjDir,
      outZipPath: blockedCleanMutZip,
      profile: 'desktop',
      auditResult: cleanAuditRes.summary,
      gerberZipPath: staleGerberPath,
      bomCsvPath: staleBomPath,
      pnpCsvPath: stalePnpPath,
    });
    assert.equal(blockedCleanMut.allowed, false, 'Stale cached PASS auditResult MUST block after 1-byte board mutation');
    assert.equal(blockedCleanMut.status, 'BLOCKED_FAIL');
    assert.equal(blockedCleanMut.exitCode, 1);
    await assert.rejects(() => access(blockedCleanMutZip));

    // 3. Hard FAIL (DNP leaked in PnP) is NEVER waived by valid acks
    const hardFailAudit = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-fail'),
      includePcb: true,
      profile: 'desktop',
      signOffStorePath: storePath,
      driver: makeMockDriver({ dnpLeakInPnp: true, drl: SLOT_DRL }),
    });
    assert.equal(hardFailAudit.summary.verdict, 'FAIL');
    assert.equal(hardFailAudit.summary.fabGateStatus, 'FAIL');
    assert.equal(hardFailAudit.summary.signOffEvaluation?.effectiveGateStatus, 'FAIL');

    // 4. Tampered ledger -> verdict === 'ERROR' and verifyBoardUnified === 'INFRA_ERROR'
    const rawLedger = await readFile(storePath, 'utf8');
    await writeFile(storePath, rawLedger.replace('alice@hw', 'mallory@hw'), 'utf8');
    const tamperedAudit = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-tamper'),
      includePcb: true,
      profile: 'desktop',
      signOffStorePath: storePath,
      driver: makeMockDriver({ drl: SLOT_DRL }),
    });
    assert.equal(tamperedAudit.summary.verdict, 'ERROR');
    assert.equal(tamperedAudit.summary.signOffEvaluation?.effectiveGateStatus, 'ERROR');
    const tamperedCertHtml = await readFile(tamperedAudit.summary.certificateHtmlPath, 'utf8');
    assert.ok(tamperedCertHtml.includes('ERROR'), 'Tampered sign-off certificate must surface ERROR status');

    const tamperedBoard = await verifyBoardUnified({
      projectPath: projectDir,
      includePcb: true,
      verifyLcsc: false,
      profile: 'desktop',
      signOffStorePath: storePath,
      outDir: path.join(tmp, 'verify-tamper'),
      driver: makeMockDriver({ drl: SLOT_DRL }),
    });
    assert.equal(tamperedBoard.scorecard.overallGate, 'INFRA_ERROR');
    assert.equal(tamperedBoard.releaseStatus, 'INFRA_ERROR');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('v1.2 CLI commands (signoff, export-pcba-pack, verify-pcba-pack, optimize-bom, suggest-fixes) enforce exit codes 0/1/2', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v12-cli-'));
  try {
    const projectDir = path.join(tmp, 'proj');
    await cp(FIXTURE_USB_PCB, projectDir, { recursive: true });
    const storePath = path.join(tmp, 'signoffs.jsonl');
    const gerberPath = path.join(tmp, 'gerber.zip');
    const bomPath = path.join(tmp, 'bom.csv');
    const pnpPath = path.join(tmp, 'pnp.csv');
    const auditJsonPath = path.join(tmp, 'audit-summary.json');

    const gerberBuf = makeGerberZip(SLOT_DRL);
    const bomCsv = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k 1%,10k,R0603,RC0603,C990001',
      '1,R2,DNP,NC,R0603,DNP,',
      '1,C1,100nF 50V X7R,100nF,C0603,CC0603,C14663',
    ].join('\n');
    const pnpCsv = [
      'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
      'R1,R0603,10mm,10mm,T,45,10k',
      'C1,C0603,15mm,10mm,T,0,100nF',
    ].join('\n');
    await writeFile(gerberPath, gerberBuf);
    await writeFile(bomPath, bomCsv, 'utf8');
    await writeFile(pnpPath, pnpCsv, 'utf8');

    const fab: FabSignOffGateResult = evaluateFabSignOffGate({
      bom: parseBomCsv(bomCsv),
      pickAndPlace: parsePickAndPlaceBuffer(Buffer.from(pnpCsv, 'utf8')),
      gerber: parseGerberArchive(gerberBuf),
      rawExcellonText: SLOT_DRL,
      profile: 'desktop',
    });
    assert.equal(fab.gateStatus, 'NEEDS_SIGN_OFF');
    const syntheticAudit: AuditSummaryRecord = {
      schemaVersion: 'eda-bench.audit-summary/v1',
      runId: 'cli-test-1',
      timestamp: '2026-01-01T00:00:00.000Z',
      projectName: 'USB_Power_Sensor_Industrial',
      sourceProjectPath: 'proj/USB_Power_Sensor_Industrial.eprj3',
      cliVersion: 'mock',
      verdict: 'FAIL',
      fiveLayerVerdict: 'PASS',
      fabGateStatus: 'NEEDS_SIGN_OFF',
      score: 85,
      failureMode: 'DFM_MANUFACTURABILITY',
      totalDurationMs: 50,
      componentCount: 3,
      netCount: 2,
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
    await writeFile(auditJsonPath, `${JSON.stringify(syntheticAudit, null, 2)}\n`, 'utf8');

    // 1. signoff ack validation error -> exit 2
    const badAck = await runCliInProc(['signoff', 'ack', '--project', projectDir, '--item', 'SIGNOFF-ROUTED-SLOTS']);
    assert.equal(badAck.code, 2);

    // 2. export-pcba-pack blocked when unsigned -> exit 1
    const releaseZip = path.join(tmp, 'release.zip');
    const blockedPack = await runCliInProc([
      'export-pcba-pack', '--project', projectDir, '--out', releaseZip, '--signoff-store', storePath,
      '--report', auditJsonPath, '--gerber', gerberPath, '--bom', bomPath, '--pnp', pnpPath,
    ]);
    assert.equal(blockedPack.code, 1);
    assert.equal(JSON.parse(blockedPack.stdout).status, 'NEEDS_SIGN_OFF');

    // 3. signoff ack every required item -> exit 0, then signoff list & verify -> exit 0
    for (const item of fab.humanSignOffItems) {
      const ackRes = await runCliInProc([
        'signoff', 'ack', '--project', projectDir, '--item', item.id,
        '--by', 'eng@lab', '--rationale', `Verified ${item.id}`, '--profile', 'desktop', '--store', storePath,
      ]);
      assert.equal(ackRes.code, 0, ackRes.stderr);
    }
    const listRes = await runCliInProc(['signoff', 'list', '--project', projectDir, '--store', storePath]);
    assert.equal(listRes.code, 0);
    const listJson = JSON.parse(listRes.stdout) as { valid: boolean; acks: Array<{ matchesCurrentBoard: boolean }> };
    assert.equal(listJson.valid, true);
    assert.ok(listJson.acks.length === fab.humanSignOffItems.length);
    assert.ok(listJson.acks.every((a) => a.matchesCurrentBoard === true));

    const verifyLedgerRes = await runCliInProc(['signoff', 'verify', '--store', storePath, '--project', projectDir]);
    assert.equal(verifyLedgerRes.code, 0);
    assert.equal(JSON.parse(verifyLedgerRes.stdout).matchingBoardAckCount, fab.humanSignOffItems.length);

    // 4. export-pcba-pack now succeeds -> exit 0, verify-pcba-pack -> exit 0
    const okPack = await runCliInProc([
      'export-pcba-pack', '--project', projectDir, '--out', releaseZip, '--signoff-store', storePath,
      '--report', auditJsonPath, '--gerber', gerberPath, '--bom', bomPath, '--pnp', pnpPath,
    ]);
    assert.equal(okPack.code, 0);
    assert.equal(JSON.parse(okPack.stdout).status, 'READY');
    await access(releaseZip);

    const verifyZipRes = await runCliInProc(['verify-pcba-pack', releaseZip]);
    assert.equal(verifyZipRes.code, 0);
    assert.equal(JSON.parse(verifyZipRes.stdout).valid, true);

    // Real subprocess check for verify-pcba-pack
    const subProc = await execFileAsync(process.execPath, [path.join(REPO_ROOT, 'dist', 'cli.js'), 'verify-pcba-pack', releaseZip], {
      cwd: REPO_ROOT,
    });
    assert.equal(JSON.parse(subProc.stdout).valid, true);

    // Corrupt ZIP -> verify-pcba-pack returns exit 1
    const badZip = path.join(tmp, 'bad.zip');
    await writeFile(badZip, 'corrupt', 'utf8');
    const badZipRes = await runCliInProc(['verify-pcba-pack', badZip]);
    assert.equal(badZipRes.code, 1);

    // 5. optimize-bom offline with --bom & --qty -> exit 0; bad --qty -> exit 2
    const optBomRes = await runCliInProc(['optimize-bom', '--bom', bomPath, '--qty', '5,20,100']);
    assert.equal(optBomRes.code, 0);
    const optBomJson = JSON.parse(optBomRes.stdout) as { activeComponentCount: number; dnpExcludedCount: number; beforeBatchCosts: { tiers: Array<{ quantity: number }> } };
    assert.equal(optBomJson.activeComponentCount, 2);
    assert.equal(optBomJson.dnpExcludedCount, 1);
    assert.deepEqual(optBomJson.beforeBatchCosts.tiers.map((t) => t.quantity), [5, 20, 100]);

    const badQtyRes = await runCliInProc(['optimize-bom', '--bom', bomPath, '--qty', 'abc']);
    assert.equal(badQtyRes.code, 2);

    // 6. suggest-fixes on audit-summary.json -> exit 0; missing file -> exit 2
    const fixRes = await runCliInProc(['suggest-fixes', '--report', auditJsonPath, '--profile', 'strict']);
    assert.equal(fixRes.code, 0);
    const fixJson = JSON.parse(fixRes.stdout) as { profile: DeratingProfile; totalActions: number; actions: Array<{ id: string; titleZh: string }> };
    assert.equal(fixJson.profile, 'strict');
    assert.ok(fixJson.totalActions > 0);
    assert.equal(fixJson.actions[0]!.id, 'FIX-001');

    const badFixRes = await runCliInProc(['suggest-fixes', '--report', path.join(tmp, 'nonexistent.json')]);
    assert.equal(badFixRes.code, 2);

    // 7. Tampered ledger -> signoff verify exit 2 & export-pcba-pack exit 2
    const rawStore = await readFile(storePath, 'utf8');
    await writeFile(storePath, rawStore.replace('eng@lab', 'tampered@lab'), 'utf8');
    assert.equal((await runCliInProc(['signoff', 'verify', '--store', storePath])).code, 2);
    const errPack = await runCliInProc([
      'export-pcba-pack', '--project', projectDir, '--out', path.join(tmp, 'should-not-exist.zip'),
      '--signoff-store', storePath, '--report', auditJsonPath, '--gerber', gerberPath, '--bom', bomPath, '--pnp', pnpPath,
    ]);
    assert.equal(errPack.code, 2);
    assert.equal(JSON.parse(errPack.stdout).status, 'BLOCKED_ERROR');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('MCP tools #19 eda_export_pcba_pack, #20 eda_optimize_bom, #21 eda_suggest_fixes work end-to-end (21 tools total)', async () => {
  assert.equal(MCP_TOOLS.length, 21);
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_export_pcba_pack'));
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_optimize_bom'));
  assert.ok(MCP_TOOLS.some((t) => t.name === 'eda_suggest_fixes'));

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-v12-mcp-'));
  try {
    const projectDir = path.join(tmp, 'proj');
    await cp(FIXTURE_USB_PCB, projectDir, { recursive: true });
    const fp = (await computeBoardFingerprintFromDir(projectDir)).fingerprint;
    const storePath = path.join(tmp, 'signoffs.jsonl');
    const gerberPath = path.join(tmp, 'gerber.zip');
    const bomPath = path.join(tmp, 'bom.csv');
    const pnpPath = path.join(tmp, 'pnp.csv');
    const summaryPath = path.join(tmp, 'audit-summary.json');

    await writeFile(gerberPath, makeGerberZip(SLOT_DRL));
    const bomCsv = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k 1%,10k,R0603,RC0603,C990001',
      '1,C1,100nF 50V X7R,100nF,C0603,CC0603,C14663',
    ].join('\n');
    const pnpCsv = 'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value\nR1,R0603,10mm,10mm,T,0,10k\nC1,C0603,15mm,10mm,T,0,100nF\n';
    await writeFile(bomPath, bomCsv, 'utf8');
    await writeFile(pnpPath, pnpCsv, 'utf8');

    const fab = evaluateFabSignOffGate({
      bom: parseBomCsv(bomCsv),
      pickAndPlace: parsePickAndPlaceBuffer(Buffer.from(pnpCsv, 'utf8')),
      gerber: parseGerberArchive(makeGerberZip(SLOT_DRL)),
      rawExcellonText: SLOT_DRL,
      profile: 'desktop',
    });
    const summary: AuditSummaryRecord = {
      schemaVersion: 'eda-bench.audit-summary/v1',
      runId: 'mcp-v12',
      timestamp: '2026-01-01T00:00:00.000Z',
      projectName: 'USB_Power_Sensor_Industrial',
      sourceProjectPath: 'proj/USB_Power_Sensor_Industrial.eprj3',
      cliVersion: 'mock',
      verdict: 'FAIL',
      fiveLayerVerdict: 'PASS',
      fabGateStatus: 'NEEDS_SIGN_OFF',
      score: 85,
      failureMode: 'DFM_MANUFACTURABILITY',
      totalDurationMs: 40,
      componentCount: 2,
      netCount: 2,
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
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    // Tool #19: blocked when unsigned, READY when signed, verified offline via action="verify"
    const outZip = path.join(tmp, 'mcp-release.zip');
    const blocked = await executeMcpTool('eda_export_pcba_pack', {
      projectPath: projectDir,
      outZipPath: outZip,
      signOffStorePath: storePath,
      auditSummaryPath: summaryPath,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.equal(blocked.isError, true);

    for (const item of fab.humanSignOffItems) {
      await appendSignOffAck(storePath, {
        itemId: item.id,
        boardFingerprint: fp,
        profile: 'desktop',
        signedBy: 'mcp-signer',
        rationale: 'Approved for release',
      });
    }
    const exported = await executeMcpTool('eda_export_pcba_pack', {
      projectPath: projectDir,
      outZipPath: outZip,
      signOffStorePath: storePath,
      auditSummaryPath: summaryPath,
      gerberZipPath: gerberPath,
      bomCsvPath: bomPath,
      pnpCsvPath: pnpPath,
    });
    assert.ok(!exported.isError);
    assert.equal(JSON.parse(exported.content[0]!.text).status, 'READY');

    const verified = await executeMcpTool('eda_export_pcba_pack', { action: 'verify', zipPath: outZip });
    assert.ok(!verified.isError);
    assert.equal(JSON.parse(verified.content[0]!.text).valid, true);

    // Tool #20: eda_optimize_bom
    const optRes = await executeMcpTool('eda_optimize_bom', {
      bomCsvPath: bomPath,
      quantities: [5, 20, 100],
    });
    assert.ok(!optRes.isError);
    const optPayload = JSON.parse(optRes.content[0]!.text) as { activeComponentCount: number; beforeBatchCosts: { tiers: unknown[] } };
    assert.equal(optPayload.activeComponentCount, 2);
    assert.equal(optPayload.beforeBatchCosts.tiers.length, 3);

    // Tool #21: eda_suggest_fixes (inline findings + reportPath)
    const fixInline = await executeMcpTool('eda_suggest_fixes', {
      profile: 'strict',
      findings: [
        { severity: 'error', code: 'L4_SIM_I2C_RISETIME', designator: 'R1', message: 'I2C rise time exceeds max 300ns on C_bus=100pF Vdd=3.3V' },
        { severity: 'error', code: 'AUTO_HV_CLEARANCE', net: 'HV_48V', measuredMm: 0.15, limitMm: 0.6, message: 'Clearance 0.15mm < 0.6mm' },
      ],
    });
    assert.ok(!fixInline.isError);
    const fixInlinePayload = JSON.parse(fixInline.content[0]!.text) as { blockerCount: number; actions: Array<{ formula?: string }> };
    assert.equal(fixInlinePayload.blockerCount, 2);
    assert.ok(fixInlinePayload.actions.every((a) => Boolean(a.formula)));

    const fixFromReport = await executeMcpTool('eda_suggest_fixes', { reportPath: summaryPath });
    assert.ok(!fixFromReport.isError);
    assert.ok(JSON.parse(fixFromReport.content[0]!.text).totalActions > 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
