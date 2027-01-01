import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { AutoBoardAuditResult } from '../core/auto-board-rules.js';
import { optimizeBomForJlcpcb } from '../core/bom-optimizer.js';
import { buildDeterministicFixPlan } from '../core/fix-planner.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import type { SignOffEvaluationResult } from '../core/signoff-ack.js';
import type { JudgeReport } from '../core/types.js';
import { parseFormalCertificateJson } from '../eval/scorecard-parser.js';
import { MCP_PROMPTS, MCP_RESOURCES } from '../mcp/resources-prompts.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { VENDOR_PRESETS } from '../providers/presets.js';
import { renderAuditCertificateHtml } from '../report/audit-certificate.js';
import { renderCalibrationPortalHtml, renderTaskCatalogHtml } from '../report/portal-pages.js';
import { verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { startStudioServer } from '../studio/server.js';
import { renderStudioHtml } from '../studio/studio-ui.js';
import { STUDIO_APP_JS } from '../studio/ui-app.js';
import { STUDIO_CSS } from '../studio/ui-styles.js';
import {
  computeWorkspaceScorecard,
  extractOptionalAuditExtras,
  getWorkspaceSignOffStorePath,
  loadWorkspace,
  saveWorkspace,
  type BoardWorkspaceRecord,
} from '../studio/workspace-store.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeSampleGerberZip(): Buffer {
  const gko =
    '%FSLAX35Y35*%\n%MOMM*%\n%ADD10C,0.2*%\nG54D10*\nG01X0Y0D02*\nG01X4000000Y0D01*\nG01X4000000Y3000000D01*\nG01X0Y3000000D01*\nG01X0Y0D01*\nM02*';
  const gtl =
    '%FSLAX35Y35*%\n%MOMM*%\n%ADD10C,0.3*%\nG54D10*\nG01X500000Y500000D02*\nG01X2000000Y500000D01*\nM02*';
  const drl = 'M48\nMETRIC,LZ,0000.00000\nT01C0.30000\n%\nT01\nX10.000Y10.000\nM30';
  return buildStoredZip({ 'outline.GKO': gko, 'top.GTL': gtl, 'drill.DRL': drl });
}

function makeSampleEnet(): string {
  return JSON.stringify({
    version: '1.0',
    components: {
      e1: {
        props: {
          Designator: 'U1',
          Value: 'STM32F405',
          FootprintName: 'LQFP-64',
          'Supplier Part': 'C15742',
        },
        pinInfoMap: {
          '1': { name: 'VDD', number: '1', net: 'VDD_3V3' },
          '2': { name: 'GND', number: '2', net: 'GND' },
        },
      },
      e2: {
        props: {
          Designator: 'R1',
          Value: '10k',
          FootprintName: 'R0603',
          'Supplier Part': 'C999999',
          'JLCPCB Part Class': 'Extended Part',
          Description: '10k 0603 100mW ±1% Thick Film Resistor',
        },
        pinInfoMap: {
          '1': { name: '1', number: '1', net: 'VDD_3V3' },
          '2': { name: '2', number: '2', net: 'GND' },
        },
      },
      e3: {
        props: {
          Designator: 'Q1',
          Value: '2N7002',
          FootprintName: 'SOT-23',
          'Supplier Part': 'C8545',
        },
        pinInfoMap: {
          '1': { name: 'G', number: '1', net: 'VDD_3V3' },
          '2': { name: 'S', number: '2', net: 'GND' },
          '3': { name: 'D', number: '3', net: 'SIG_OUT' },
        },
      },
      e4: {
        props: {
          Designator: 'R9',
          Value: 'DNP',
          FootprintName: '0603',
          'Supplier Part': 'C25804',
        },
        pinInfoMap: {
          '1': { name: '1', number: '1', net: 'VDD_3V3' },
          '2': { name: '2', number: '2', net: 'GND' },
        },
      },
    },
  });
}

function makeSampleBomCsv(): string {
  return [
    'Designator,Comment,Footprint,LCSC Part #',
    'U1,STM32F405,LQFP-64,C15742',
    'R1,10k,0603,C999999',
    'Q1,2N7002,SOT-23,C8545',
    'R9,DNP,0603,C25804',
  ].join('\n');
}

function makeSampleCleanPnpCsv(): string {
  return [
    'Designator,Mid X,Mid Y,Layer,Rotation',
    'U1,15.00mm,15.00mm,Top,0',
    'R1,22.00mm,15.00mm,Top,90',
    'Q1,28.00mm,18.00mm,Top,45',
  ].join('\n');
}

function makeSampleJudgeReport(verdict: 'PASS' | 'FAIL' = 'PASS', score = 100): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'v12-cert-run',
    timestamp: '2027-01-01T00:00:00.000Z',
    taskId: null,
    projectPath: '/Users/example/private/board.eprj3',
    cliVersion: '4.1.148',
    verdict,
    score,
    totalDurationMs: 1450,
    layers: [
      { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'Format OK', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'Layout OK', durationMs: 20, metrics: {}, findings: [] },
      { layer: 'L3_DRC', verdict, summary: verdict === 'PASS' ? '0 DRC errors' : '1 DRC error', durationMs: 30, metrics: {}, findings: [] },
      { layer: 'L4_TOPOLOGY_BOM', verdict: 'PASS', summary: 'Topology OK', durationMs: 40, metrics: {}, findings: [] },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'Evidence OK', durationMs: 50, metrics: {}, findings: [] },
    ],
    artifacts: {},
  };
}

function makeWorkspaceFixture(overrides: Partial<BoardWorkspaceRecord> = {}): BoardWorkspaceRecord {
  return {
    id: 'ws-v12-unit',
    name: 'v12-test-board',
    subtitle: 'v1.2 test fixture',
    kind: 'eprj3',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    eprj3Path: 'fixtures/board-i2c-routed-pcb/board.eprj3',
    truth: { bom: [] },
    photos: [],
    latestAudit: {
      verdict: 'FAIL',
      fiveLayerVerdict: 'PASS',
      score: 85,
      componentCount: 3,
      netCount: 3,
      ledgerVerified: true,
      failingLayers: [],
      certificateUrl: '/files/audit-v12-demo/audit-certificate.html',
      ranAt: '2027-01-01T00:00:00.000Z',
      layers: [
        { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'OK', findings: [] },
        { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'OK', findings: [] },
        { layer: 'L3_DRC', verdict: 'PASS', summary: 'OK', findings: [] },
        { layer: 'L4_TOPOLOGY_BOM', verdict: 'PASS', summary: 'OK', findings: [] },
        { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'OK', findings: [] },
      ],
      fabSignOff: {
        profile: 'desktop',
        passed: false,
        gateStatus: 'NEEDS_SIGN_OFF',
        jlcFreeProtoEligible: true,
        slotHoleCount: 0,
        dnpDesignators: ['R9'],
        dnpLeakedInPnp: [],
        nonOrthogonalCount: 1,
        polarizedDriftCount: 0,
        findings: [],
        humanSignOffItems: [
          {
            id: 'SIGN_OFF_ROTATION_Q1',
            category: 'non_orthogonal_rotation',
            designators: ['Q1'],
            reason: 'Q1 placed at 45 deg',
            requiredAction: 'Confirm PnP orientation for Q1',
          },
        ],
        checklist: [{ item: 'Component Orientation', status: 'SIGN_OFF', detail: 'Q1 at 45 deg' }],
        summary: '1 human sign-off item pending',
      },
    },
    ...overrides,
  };
}

function getDesignStageStatus(scorecard: { stages: Array<{ stage: string; status: string }> }): string | undefined {
  return scorecard.stages.find((s) => s.stage === 'design_audit')?.status;
}

test('v1.2 workspace-store honors signOffEvaluation (ERROR/FAIL/NEEDS_SIGN_OFF/PASS) and extracts extras cleanly', () => {
  const emptyExtras = extractOptionalAuditExtras({});
  assert.equal(emptyExtras.boardFingerprint, undefined);
  assert.equal(emptyExtras.signOffEvaluation, undefined);
  assert.equal(emptyExtras.autoBoardAudit, undefined);
  assert.equal(emptyExtras.bomOptimization, undefined);
  assert.equal(emptyExtras.fixPlan, undefined);

  const fp = 'a'.repeat(64);
  const baseEval: SignOffEvaluationResult = {
    rawGateStatus: 'NEEDS_SIGN_OFF',
    effectiveGateStatus: 'NEEDS_SIGN_OFF',
    releaseReady: false,
    profile: 'desktop',
    boardFingerprint: fp,
    ledgerValid: true,
    requiredCount: 1,
    signedOffCount: 0,
    acceptedAcks: [],
    rejectedAcks: [],
    pendingItems: [
      {
        id: 'SIGN_OFF_ROTATION_Q1',
        category: 'non_orthogonal_rotation',
        designators: ['Q1'],
        reason: 'Q1 at 45 deg',
        requiredAction: 'Confirm Q1 orientation',
      },
    ],
    summary: '1 item pending',
  };

  // 1. NEEDS_SIGN_OFF -> ACTION_REQUIRED (never READY)
  const wsPending = makeWorkspaceFixture();
  wsPending.latestAudit!.signOffEvaluation = baseEval;
  const scPending = computeWorkspaceScorecard(wsPending);
  assert.equal(getDesignStageStatus(scPending), 'FAIL');
  assert.equal(scPending.overallGate, 'ACTION_REQUIRED');

  // 2. Validly signed off PASS -> lifts fab-only NEEDS_SIGN_OFF to READY
  const wsSigned = makeWorkspaceFixture();
  wsSigned.latestAudit!.signOffEvaluation = {
    ...baseEval,
    effectiveGateStatus: 'PASS',
    releaseReady: true,
    signedOffCount: 1,
    pendingItems: [],
    acceptedAcks: [
      {
        id: 'ack-1',
        itemId: 'SIGN_OFF_ROTATION_Q1',
        boardFingerprint: fp,
        profile: 'desktop',
        signedBy: 'Engineer-A',
        rationale: 'Checked pin-1 against datasheet',
        signedAt: '2027-01-01T00:05:00.000Z',
      },
    ],
    summary: 'All sign-off items verified',
  };
  const scSigned = computeWorkspaceScorecard(wsSigned);
  assert.equal(getDesignStageStatus(scSigned), 'PASS');
  assert.equal(scSigned.overallGate, 'READY');
  assert.ok((scSigned.compositeScore ?? 0) >= 85);

  // 3. Tampered ledger ERROR -> INFRA_ERROR with compositeScore === null
  const wsErr = makeWorkspaceFixture();
  wsErr.latestAudit!.signOffEvaluation = {
    ...baseEval,
    effectiveGateStatus: 'ERROR',
    ledgerValid: false,
    ledgerError: 'Hash mismatch at seq 1',
  };
  const scErr = computeWorkspaceScorecard(wsErr);
  assert.equal(getDesignStageStatus(scErr), 'ERROR');
  assert.equal(scErr.overallGate, 'INFRA_ERROR');
  assert.equal(scErr.compositeScore, null);

  // 4. Hard fab FAIL -> never READY even if signOffEvaluation were mis-supplied
  const wsHardFail = makeWorkspaceFixture();
  wsHardFail.latestAudit!.fabSignOff!.gateStatus = 'FAIL';
  wsHardFail.latestAudit!.fabSignOff!.dnpLeakedInPnp = ['R9'];
  wsHardFail.latestAudit!.signOffEvaluation = {
    ...baseEval,
    rawGateStatus: 'FAIL',
    effectiveGateStatus: 'FAIL',
  };
  const scHard = computeWorkspaceScorecard(wsHardFail);
  assert.equal(getDesignStageStatus(scHard), 'FAIL');
  assert.equal(scHard.overallGate, 'ACTION_REQUIRED');
});

test('v1.2 Studio HTTP sign-off, PCBA release pack, 1-byte mutation invalidation, tamper fail-closed & intelligence API', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-v12-studio-'));
  const runsDir = path.join(tmpDir, 'runs');
  const projDir = path.join(tmpDir, 'sample-board');
  const artDirRel = 'audit-v12-demo/artifacts';
  const artDirAbs = path.join(runsDir, artDirRel);
  await mkdir(projDir, { recursive: true });
  await mkdir(artDirAbs, { recursive: true });

  const eprj3Path = path.join(projDir, 'sample-board.eprj3');
  const epcbPath = path.join(projDir, 'board.epcb2');
  await writeFile(eprj3Path, JSON.stringify({ name: 'sample-board', version: 1 }), 'utf8');
  await writeFile(
    epcbPath,
    [
      '["DOCTYPE","PCB","1.0"]',
      '["COMPONENT","c1",1,0,0,1500,1500,0,0,{"Designator":"U1"}]',
      '["COMPONENT","c2",1,0,0,2200,1500,90,0,{"Designator":"R1"}]',
      '["COMPONENT","c3",1,0,0,2800,1800,45,0,{"Designator":"Q1"}]',
    ].join('\n'),
    'utf8',
  );

  await writeFile(path.join(artDirAbs, 'gerber.zip'), makeSampleGerberZip());
  await writeFile(path.join(artDirAbs, 'bom.csv'), makeSampleBomCsv(), 'utf8');
  await writeFile(path.join(artDirAbs, 'pick-and-place.csv'), makeSampleCleanPnpCsv(), 'utf8');
  await writeFile(path.join(artDirAbs, 'netlist.enet'), makeSampleEnet(), 'utf8');
  await writeFile(path.join(artDirAbs, 'audit-certificate.html'), '<html><body>cert</body></html>', 'utf8');

  const wsPending = makeWorkspaceFixture({
    id: 'ws-signoff-e2e',
    name: 'sample-board',
    eprj3Path,
    latestAudit: {
      ...makeWorkspaceFixture().latestAudit!,
      artifactDirRel: artDirRel,
    },
  });
  await saveWorkspace(runsDir, wsPending);

  const wsHardFail = makeWorkspaceFixture({
    id: 'ws-hard-fail-e2e',
    name: 'hard-fail-board',
    eprj3Path,
    latestAudit: {
      ...makeWorkspaceFixture().latestAudit!,
      artifactDirRel: artDirRel,
      fabSignOff: {
        ...makeWorkspaceFixture().latestAudit!.fabSignOff!,
        gateStatus: 'FAIL',
        dnpLeakedInPnp: ['R9'],
        summary: 'DNP R9 leaked in PnP',
      },
    },
  });
  await saveWorkspace(runsDir, wsHardFail);

  const handle = await startStudioServer({ repoRoot: REPO_ROOT, runsDir, port: 0 });
  try {
    const base = handle.url;

    // 1. GET /signoff before ack -> NEEDS_SIGN_OFF, PCBA blocked
    const getBefore = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`);
    assert.equal(getBefore.status, 200);
    const beforeData = (await getBefore.json()) as {
      ok: boolean;
      boardFingerprint: string;
      ledgerVerification: { valid: boolean };
      signOffEvaluation: SignOffEvaluationResult;
      pcbaReleaseEligibility: { allowed: boolean; status: string };
    };
    assert.equal(beforeData.ok, true);
    assert.match(beforeData.boardFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(beforeData.ledgerVerification.valid, true);
    assert.equal(beforeData.signOffEvaluation.effectiveGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(beforeData.signOffEvaluation.pendingItems.length, 1);
    assert.equal(beforeData.pcbaReleaseEligibility.allowed, false);
    assert.equal(beforeData.pcbaReleaseEligibility.status, 'NEEDS_SIGN_OFF');

    // 2. POST /signoff with empty rationale -> HTTP 400
    const badReq = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ itemId: 'SIGN_OFF_ROTATION_Q1', signedBy: 'Engineer-A', rationale: '   ' }),
    });
    assert.equal(badReq.status, 400);

    // 3. POST /export-pcba-pack BEFORE sign-off -> HTTP 409 with Chinese message
    const blockedExport = await fetch(`${base}/api/workspaces/ws-signoff-e2e/export-pcba-pack`, { method: 'POST' });
    assert.equal(blockedExport.status, 409);
    const blockedJson = (await blockedExport.json()) as {
      ok: boolean;
      status: string;
      error: string;
      blockingReasons: string[];
    };
    assert.equal(blockedJson.ok, false);
    assert.equal(blockedJson.status, 'NEEDS_SIGN_OFF');
    assert.ok(blockedJson.error.includes('人工签核'));
    assert.ok(blockedJson.blockingReasons.length >= 1);

    // 4. POST /signoff on hard-fail workspace -> HTTP 409 SIGNOFF_HARD_FAIL_BLOCKED
    const hardSign = await fetch(`${base}/api/workspaces/ws-hard-fail-e2e/signoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ itemId: 'SIGN_OFF_ROTATION_Q1', signedBy: 'Engineer-A', rationale: 'try waive' }),
    });
    assert.equal(hardSign.status, 409);
    const hardSignJson = (await hardSign.json()) as { ok: boolean; code: string };
    assert.equal(hardSignJson.code, 'SIGNOFF_HARD_FAIL_BLOCKED');

    const hardExport = await fetch(`${base}/api/workspaces/ws-hard-fail-e2e/export-pcba-pack`, { method: 'POST' });
    assert.equal(hardExport.status, 409);
    const hardExportJson = (await hardExport.json()) as { status: string };
    assert.equal(hardExportJson.status, 'BLOCKED_FAIL');

    // 5. POST /signoff with valid payload -> HTTP 201, scorecard -> READY
    const goodSign = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        itemId: 'SIGN_OFF_ROTATION_Q1',
        signedBy: 'Engineer-A',
        rationale: 'Verified 45-deg Q1 silkscreen and PnP nozzle clearance',
      }),
    });
    assert.equal(goodSign.status, 201);
    const signedData = (await goodSign.json()) as {
      ok: boolean;
      boardFingerprint: string;
      signOffEvaluation: SignOffEvaluationResult;
      pcbaReleaseEligibility: { allowed: boolean; status: string };
      scorecard: { overallGate: string; stages: Array<{ stage: string; status: string }> };
    };
    assert.equal(signedData.ok, true);
    assert.equal(signedData.signOffEvaluation.effectiveGateStatus, 'PASS');
    assert.equal(signedData.pcbaReleaseEligibility.allowed, true);
    assert.equal(signedData.pcbaReleaseEligibility.status, 'READY');
    assert.equal(getDesignStageStatus(signedData.scorecard), 'PASS');
    assert.equal(signedData.scorecard.overallGate, 'READY');

    // 6. POST /export-pcba-pack AFTER sign-off -> HTTP 200 application/zip passing verifyPcbaPackZip
    const exportOk = await fetch(`${base}/api/workspaces/ws-signoff-e2e/export-pcba-pack`, { method: 'POST' });
    assert.equal(exportOk.status, 200);
    assert.equal(exportOk.headers.get('content-type'), 'application/zip');
    assert.equal(exportOk.headers.get('x-board-fingerprint'), beforeData.boardFingerprint);
    assert.match(exportOk.headers.get('x-pcba-pack-sha256') ?? '', /^[0-9a-f]{64}$/);
    const zipBuf = Buffer.from(await exportOk.arrayBuffer());
    const downloadedZipPath = path.join(tmpDir, 'downloaded-pcba-release.zip');
    await writeFile(downloadedZipPath, zipBuf);
    const verified = await verifyPcbaPackZip(downloadedZipPath);
    assert.equal(verified.valid, true, `PCBA pack verification failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.manifest?.boardFingerprint, beforeData.boardFingerprint);
    assert.equal(verified.manifest?.effectiveGateStatus, 'PASS');
    assert.ok(verified.manifest?.signedOffItemIds.includes('SIGN_OFF_ROTATION_Q1'));
    assert.equal(verified.dnpLeakedInPnp.length, 0);
    assert.equal(verified.dnpLeakedInBom.length, 0);

    // 7. GET /intelligence computes deterministic autoBoardAudit, bomOptimization & fixPlan from artifacts
    const intelRes = await fetch(`${base}/api/workspaces/ws-signoff-e2e/intelligence`);
    assert.equal(intelRes.status, 200);
    const intelJson = (await intelRes.json()) as {
      ok: boolean;
      autoBoardAudit: AutoBoardAuditResult | null;
      bomOptimization: { basicSubstitutions: unknown[]; activeComponentCount: number } | null;
      fixPlan: { totalActions: number; actions: unknown[] } | null;
    };
    assert.equal(intelJson.ok, true);
    assert.ok(intelJson.autoBoardAudit, 'autoBoardAudit should be computed from .enet + .epcb2');
    assert.ok(intelJson.bomOptimization, 'bomOptimization should be computed from .enet + bom.csv');
    assert.ok(intelJson.bomOptimization.basicSubstitutions.length >= 1, 'R1 10k 0603 extended C999999 should get Basic drop-in');
    assert.ok(intelJson.fixPlan, 'fixPlan should be computed');

    // 8. 1-byte mutation to board.epcb2 invalidates sign-off and re-blocks PCBA export
    await appendFile(epcbPath, '\n', 'utf8');
    const getAfterMut = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`);
    assert.equal(getAfterMut.status, 200);
    const afterMutData = (await getAfterMut.json()) as {
      boardFingerprint: string;
      signOffEvaluation: SignOffEvaluationResult;
      pcbaReleaseEligibility: { allowed: boolean; status: string };
    };
    assert.notEqual(afterMutData.boardFingerprint, beforeData.boardFingerprint);
    assert.equal(afterMutData.signOffEvaluation.effectiveGateStatus, 'NEEDS_SIGN_OFF');
    assert.ok(afterMutData.signOffEvaluation.rejectedAcks.some((r) => r.reason === 'BOARD_HASH_MISMATCH'));
    assert.equal(afterMutData.pcbaReleaseEligibility.allowed, false);

    const exportAfterMut = await fetch(`${base}/api/workspaces/ws-signoff-e2e/export-pcba-pack`, { method: 'POST' });
    assert.equal(exportAfterMut.status, 409);

    // 8b. Regression (#104): Workspace seeded from a post-signoff verify-design (fabSignOff.gateStatus='PASS',
    //     signOffEvaluation.rawGateStatus='NEEDS_SIGN_OFF', boardFingerprint=H1) MUST still invalidate after 1-byte edit,
    //     AND a clean PASS workspace MUST block repeated export-pcba-pack calls without clobbering boardFingerprint!
    const mutatedFp = afterMutData.boardFingerprint;
    const wsPostSignOff = makeWorkspaceFixture({
      id: 'ws-post-signoff-mut',
      name: 'post-signoff-board',
      eprj3Path,
      latestAudit: {
        ...makeWorkspaceFixture().latestAudit!,
        verdict: 'PASS',
        fiveLayerVerdict: 'PASS',
        boardFingerprint: beforeData.boardFingerprint, // older H1 (before 1-byte mutation)
        artifactDirRel: artDirRel,
        fabSignOff: {
          ...makeWorkspaceFixture().latestAudit!.fabSignOff!,
          passed: true,
          gateStatus: 'PASS', // as persisted by signed-off auditProject()
          nonOrthogonalCount: 1,
        },
        signOffEvaluation: {
          rawGateStatus: 'NEEDS_SIGN_OFF',
          effectiveGateStatus: 'PASS',
          releaseReady: true,
          profile: 'desktop',
          boardFingerprint: beforeData.boardFingerprint,
          ledgerValid: true,
          requiredCount: 1,
          signedOffCount: 1,
          acceptedAcks: [
            {
              id: 'ack-h1',
              itemId: 'SIGN_OFF_ROTATION_Q1',
              boardFingerprint: beforeData.boardFingerprint,
              profile: 'desktop',
              signedBy: 'Engineer-A',
              rationale: 'Signed on H1',
              signedAt: '2027-01-01T00:05:00.000Z',
            },
          ],
          rejectedAcks: [],
          pendingItems: [],
          summary: 'Signed off on H1',
        },
      },
    });
    await saveWorkspace(runsDir, wsPostSignOff);
    // Copy H1 signoff ledger into ws-post-signoff-mut store so it has an ack bound to H1
    const srcStore = getWorkspaceSignOffStorePath(runsDir, (await loadWorkspace(runsDir, 'ws-signoff-e2e'))!);
    const dstStore = getWorkspaceSignOffStorePath(runsDir, wsPostSignOff);
    await mkdir(path.dirname(dstStore), { recursive: true });
    await writeFile(dstStore, await readFile(srcStore, 'utf8'), 'utf8');

    const postMutGet = await fetch(`${base}/api/workspaces/ws-post-signoff-mut/signoff`);
    assert.equal(postMutGet.status, 200);
    const postMutGetJson = (await postMutGet.json()) as {
      boardFingerprint: string;
      signOffEvaluation: SignOffEvaluationResult;
      pcbaReleaseEligibility: { allowed: boolean; status: string };
    };
    assert.equal(postMutGetJson.boardFingerprint, mutatedFp);
    assert.equal(postMutGetJson.signOffEvaluation.effectiveGateStatus, 'NEEDS_SIGN_OFF');
    assert.ok(postMutGetJson.signOffEvaluation.rejectedAcks.some((r) => r.reason === 'BOARD_HASH_MISMATCH'));
    assert.equal(postMutGetJson.pcbaReleaseEligibility.allowed, false);

    const postMutExport1 = await fetch(`${base}/api/workspaces/ws-post-signoff-mut/export-pcba-pack`, { method: 'POST' });
    assert.equal(postMutExport1.status, 409);
    const postMutExport2 = await fetch(`${base}/api/workspaces/ws-post-signoff-mut/export-pcba-pack`, { method: 'POST' });
    assert.equal(postMutExport2.status, 409, 'Second export call after 1-byte mutation must STILL stay blocked');

    // Clean 0-anomaly PASS workspace with stale boardFingerprint H1 must also stay blocked across repeated calls
    const wsCleanStale = makeWorkspaceFixture({
      id: 'ws-clean-stale',
      name: 'clean-stale-board',
      eprj3Path,
      latestAudit: {
        ...makeWorkspaceFixture().latestAudit!,
        verdict: 'PASS',
        fiveLayerVerdict: 'PASS',
        boardFingerprint: beforeData.boardFingerprint,
        artifactDirRel: artDirRel,
        fabSignOff: {
          profile: 'desktop',
          passed: true,
          gateStatus: 'PASS',
          jlcFreeProtoEligible: true,
          slotHoleCount: 0,
          dnpDesignators: ['R9'],
          dnpLeakedInPnp: [],
          nonOrthogonalCount: 0,
          polarizedDriftCount: 0,
          findings: [],
          humanSignOffItems: [],
          checklist: [{ item: 'DNP Exclusion', status: 'PASS', detail: 'OK' }],
          summary: 'Clean PASS',
        },
      },
    });
    await saveWorkspace(runsDir, wsCleanStale);
    const cleanStaleGet = await fetch(`${base}/api/workspaces/ws-clean-stale/signoff`);
    const cleanStaleGetJson = (await cleanStaleGet.json()) as { pcbaReleaseEligibility: { allowed: boolean } };
    assert.equal(cleanStaleGetJson.pcbaReleaseEligibility.allowed, false);
    const cleanStaleExp1 = await fetch(`${base}/api/workspaces/ws-clean-stale/export-pcba-pack`, { method: 'POST' });
    assert.equal(cleanStaleExp1.status, 409);
    const cleanStaleExp2 = await fetch(`${base}/api/workspaces/ws-clean-stale/export-pcba-pack`, { method: 'POST' });
    assert.equal(cleanStaleExp2.status, 409);

    // 9. Tamper signoffs.jsonl -> fail-closed ERROR (HTTP 500 on POST /signoff and /export-pcba-pack)
    const wsRec = (await loadWorkspace(runsDir, 'ws-signoff-e2e'))!;
    const storePath = getWorkspaceSignOffStorePath(runsDir, wsRec);
    const rawLedger = await readFile(storePath, 'utf8');
    await writeFile(storePath, rawLedger.replace('Engineer-A', 'Tampered-X'), 'utf8');

    const getTampered = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`);
    assert.equal(getTampered.status, 200);
    const tamperedData = (await getTampered.json()) as {
      ledgerVerification: { valid: boolean };
      signOffEvaluation: SignOffEvaluationResult;
      pcbaReleaseEligibility: { status: string };
    };
    assert.equal(tamperedData.ledgerVerification.valid, false);
    assert.equal(tamperedData.signOffEvaluation.effectiveGateStatus, 'ERROR');
    assert.equal(tamperedData.pcbaReleaseEligibility.status, 'BLOCKED_ERROR');

    const signTampered = await fetch(`${base}/api/workspaces/ws-signoff-e2e/signoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ itemId: 'SIGN_OFF_ROTATION_Q1', signedBy: 'Engineer-B', rationale: 'retry' }),
    });
    assert.equal(signTampered.status, 500);
    const signTamperedJson = (await signTampered.json()) as { code: string };
    assert.equal(signTamperedJson.code, 'SIGNOFF_TAMPERED');

    const exportTampered = await fetch(`${base}/api/workspaces/ws-signoff-e2e/export-pcba-pack`, { method: 'POST' });
    assert.equal(exportTampered.status, 500);
    const exportTamperedJson = (await exportTampered.json()) as { status: string };
    assert.equal(exportTamperedJson.status, 'BLOCKED_ERROR');
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('v1.2 Studio v4.5 UI HTML/CSS/JS includes sign-off, PCBA export, folded intelligence panels, and compiles cleanly', () => {
  const html = renderStudioHtml();
  assert.doesNotThrow(() => new vm.Script(STUDIO_APP_JS), 'STUDIO_APP_JS must compile via node:vm');
  assert.equal((html.match(/<script>[\s\S]*?<\/script>/g) ?? []).length, 1, 'Studio HTML must keep single inline <script>');

  for (const id of [
    'kbExportPcbaBtn',
    'kbPcbaGateRow',
    'kbSignOffPanel',
    'kbFixPlanFold',
    'kbFixPlanBox',
    'kbBomOptFold',
    'kbBomOptBox',
    'kbAutoBoardFold',
    'kbAutoBoardBox',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Studio HTML must expose #${id}`);
  }
  assert.ok(html.includes(`${MCP_TOOLS.length} Tools`), `Studio HTML must render dynamic MCP count (${MCP_TOOLS.length} Tools)`);
  assert.ok(!html.includes('<details class="kb-subfold hidden" id="kbFixPlanFold" open'), 'Fix plan fold must be closed by default');
  assert.ok(!html.includes('<details class="kb-subfold hidden" id="kbBomOptFold" open'), 'BOM opt fold must be closed by default');
  assert.ok(!html.includes('<details class="kb-subfold hidden" id="kbAutoBoardFold" open'), 'Auto-board fold must be closed by default');

  for (const forbidden of ['☁', '⚙', '✅', '❌', '🚀']) {
    assert.ok(!html.includes(forbidden), `Studio HTML must stay free of AI-slop emoji: ${forbidden}`);
  }
  assert.ok(STUDIO_CSS.includes('.kb-info-box { padding: 10px 12px; overflow-x: hidden; }'));
  assert.ok(STUDIO_CSS.includes('@media (max-width: 680px)'));
  assert.ok(STUDIO_APP_JS.includes('state.signOffCache[wsCacheKey(nextWs)] = j'), 'POST /signoff must seed signOffCache immediately');
  assert.ok(STUDIO_APP_JS.includes("panel.innerHTML = '';"), 'Hiding #kbSignOffPanel must clear stale DOM');
});

test('v1.2 Audit Certificate renders boardFingerprint, sign-off ledger, EMC rules, BOM optimizer & fix plan with 390px/print guards', () => {
  const netlist = parseJlcNetlist(makeSampleEnet());
  const bom = parseBomCsv(makeSampleBomCsv());
  const bomOpt = optimizeBomForJlcpcb({ netlist, bom });
  const autoBoard: AutoBoardAuditResult = {
    status: 'WARN',
    passed: true,
    profile: 'strict',
    rulesChecked: 5,
    rulesFailed: 0,
    warningCount: 1,
    errorCount: 0,
    ruleMetrics: [
      { ruleId: 'AUTO_DECAP', name: 'IC Decoupling Proximity', checked: 1, warnings: 1, errors: 0, status: 'WARN' },
    ],
    findings: [
      {
        severity: 'warn',
        code: 'AUTO_DECAP_DISTANCE',
        designator: 'U1',
        net: 'VDD_3V3',
        measuredMm: 11.4,
        limitMm: 8,
        xMm: 15,
        yMm: 15,
        message: 'U1 decoupling cap on VDD_3V3 is 11.4mm away (limit 8mm)',
      },
    ],
    summary: '5 rules checked: 1 warning, 0 errors',
  };
  const fixPlan = buildDeterministicFixPlan({
    profile: 'strict',
    findings: autoBoard.findings.map((f) => ({ layer: 'AUTO_BOARD_AUDIT', ...f })),
    bomSubstitutions: bomOpt.basicSubstitutions.map((s) => ({
      designators: s.designators,
      fromLcsc: s.fromLcscCode ?? undefined,
      toLcsc: s.candidate.lcsc,
      footprint: s.packageFamily,
      value: s.candidate.valueLabel,
      estimatedSavingsUsd: s.estimatedFeederFeeSavingsUsd,
      reason: s.rationale,
    })),
  });
  const fp = 'c'.repeat(64);
  const signOffEval: SignOffEvaluationResult = {
    rawGateStatus: 'NEEDS_SIGN_OFF',
    effectiveGateStatus: 'PASS',
    releaseReady: true,
    profile: 'strict',
    boardFingerprint: fp,
    ledgerValid: true,
    requiredCount: 1,
    signedOffCount: 1,
    acceptedAcks: [
      {
        id: 'ack-live',
        itemId: 'SIGN_OFF_ROTATION_Q1',
        boardFingerprint: fp,
        profile: 'strict',
        signedBy: 'Engineer-A',
        rationale: 'Checked pin-1 marker on stencil',
        signedAt: '2027-01-01T00:10:00.000Z',
      },
    ],
    rejectedAcks: [
      {
        ackId: 'ack-old',
        itemId: 'SIGN_OFF_ROTATION_Q1',
        reason: 'BOARD_HASH_MISMATCH',
        detail: 'Ack bound to older revision',
      },
    ],
    pendingItems: [],
    summary: 'All required sign-offs verified against current board SHA-256.',
  };

  const certHtml = renderAuditCertificateHtml({
    projectName: 'V12_Sensor_Hub',
    sourceProjectPath: '/Users/example/private/V12_Sensor_Hub.eprj3',
    report: makeSampleJudgeReport('PASS', 100),
    health: null,
    ledger: { ok: true, filePath: 'events.jsonl', eventCount: 4, headHash: 'd'.repeat(64) },
    fabSignOff: {
      profile: 'strict',
      passed: false,
      gateStatus: 'NEEDS_SIGN_OFF',
      jlcFreeProtoEligible: true,
      slotHoleCount: 0,
      dnpDesignators: ['R9'],
      dnpLeakedInPnp: [],
      findings: [],
      humanSignOffItems: [],
      checklist: [{ item: 'Orientation', status: 'SIGN_OFF', detail: 'Q1 at 45 deg' }],
      summary: 'Pending sign-off',
    },
    boardFingerprint: fp,
    signOffEvaluation: signOffEval,
    autoBoardAudit: autoBoard,
    bomOptimization: bomOpt,
    fixPlan,
    reproCommand: 'node dist/cli.js audit --project /Users/example/private/V12_Sensor_Hub.eprj3 --out /Users/example/private/out',
  });

  // Valid sign-off lifts verdict to PASS
  assert.ok(certHtml.includes('PASS · 100/100'), 'Valid sign-off should lift NEEDS_SIGN_OFF to PASS');
  assert.ok(certHtml.includes(fp.slice(0, 12)), 'Certificate header must display 12-char board SHA-256');
  assert.ok(certHtml.includes(fp), 'Certificate provenance must include full board SHA-256');
  assert.ok(certHtml.includes('Engineer-A'), 'Certificate must show accepted signer');
  assert.ok(certHtml.includes('BOARD_HASH_MISMATCH'), 'Certificate must surface stale/rejected sign-offs');
  assert.ok(certHtml.includes('AUTO_DECAP_DISTANCE'), 'Certificate must render auto-board findings');
  assert.ok(certHtml.includes('11.4mm'), 'Certificate must include measuredMm telemetry');
  assert.ok(certHtml.includes('BOM Optimizer'), 'Certificate must render BOM Optimizer section');
  assert.ok(certHtml.includes('Deterministic Fix Planner'), 'Certificate must render Fix Planner section');
  assert.ok(certHtml.includes('@media print'), 'Certificate must include print-friendly CSS');
  assert.ok(certHtml.includes('.table-wrap table { min-width:560px; }'), 'Certificate tables must keep readable min-width inside .table-wrap');
  assert.ok(certHtml.includes('.table-wrap table { min-width:0; }'), 'Print CSS must reset table min-width');

  // Strict BUG-AUD-39 & privacy invariants
  const totalTables = (certHtml.match(/<table\b/g) ?? []).length;
  const wrappedTables = (certHtml.match(/<div class="table-wrap">\s*<table\b/g) ?? []).length;
  assert.ok(totalTables >= 5, `Expected >= 5 tables in full v1.2 certificate, got ${totalTables}`);
  assert.equal(wrappedTables, totalTables, `Every <table> (${totalTables}) must be wrapped in .table-wrap (${wrappedTables})`);
  assert.ok(!certHtml.includes('minmax(320px'));
  assert.ok(!certHtml.includes('minmax(360px'));
  assert.ok(!certHtml.includes('/Users/example/private'));
  for (const emoji of ['✅', '❌', '☁', '⚙']) {
    assert.ok(!certHtml.includes(emoji), `Certificate must not contain emoji ${emoji}`);
  }

  // Tampered sign-off escalates certificate verdict to ERROR
  const errCert = renderAuditCertificateHtml({
    projectName: 'V12_Tampered',
    sourceProjectPath: 'fixtures/board.eprj3',
    report: makeSampleJudgeReport('PASS', 100),
    health: null,
    ledger: { ok: true, filePath: 'events.jsonl', eventCount: 4, headHash: 'e'.repeat(64) },
    signOffEvaluation: { ...signOffEval, effectiveGateStatus: 'ERROR', ledgerValid: false, ledgerError: 'Hash chain broken' },
    reproCommand: 'node dist/cli.js audit --project fixtures/board.eprj3',
  });
  assert.ok(errCert.includes('ERROR · 100/100'), 'Tampered sign-off ledger must escalate verdict to ERROR');
});

test('v1.2 Portal pages render dynamic MCP tool counts, Studio v4.5, and live formal theorem counts cleanly in ZH & EN', async () => {
  const formalRaw = await readFile(path.join(REPO_ROOT, 'reports', 'formal-verification-certificate.json'), 'utf8');
  const formalCert = parseFormalCertificateJson(formalRaw);
  assert.ok(formalCert, 'reports/formal-verification-certificate.json must parse cleanly');

  const dualTotal = MCP_TOOLS.length + 3;
  for (const lang of ['zh', 'en'] as const) {
    const calHtml = renderCalibrationPortalHtml([], TASK_REGISTRY, Object.values(VENDOR_PRESETS), [], formalCert, lang);
    const taskHtml = renderTaskCatalogHtml(TASK_REGISTRY, lang);

    assert.ok(calHtml.includes(`${MCP_TOOLS.length} MCP Tools`), `Calibration (${lang}) must explicitly show ${MCP_TOOLS.length} MCP Tools`);
    assert.ok(calHtml.includes(`Dual-MCP ${dualTotal} Tools`), `Calibration (${lang}) must show Dual-MCP ${dualTotal} Tools`);
    assert.ok(calHtml.includes(`${MCP_TOOLS.length}`), `Calibration (${lang}) must show dynamic MCP tool count`);
    assert.ok(calHtml.includes(`${MCP_RESOURCES.length}`), `Calibration (${lang}) must show dynamic MCP resource count`);
    assert.ok(calHtml.includes(`${MCP_PROMPTS.length}`), `Calibration (${lang}) must show dynamic MCP prompt count`);
    assert.ok(calHtml.includes('Studio v4.5'), `Calibration (${lang}) must reference Studio v4.5`);
    assert.ok(!calHtml.includes('Studio v4.3'), `Calibration (${lang}) must not contain stale Studio v4.3`);
    assert.ok(
      calHtml.includes(`${formalCert.summary.leanTheoremsProved} Theorems`) ||
        calHtml.includes(`Lean4 ${formalCert.summary.leanTheoremsProved} Thm`),
      `Calibration (${lang}) must reflect live Lean theorem count (${formalCert.summary.leanTheoremsProved})`,
    );
    assert.ok(!calHtml.includes('✅') && !calHtml.includes('❌') && !calHtml.includes('STAGE 0'));

    // Every inline <script> must compile cleanly via node:vm
    for (const [pageLabel, html] of [
      [`calibration-${lang}`, calHtml],
      [`tasks-${lang}`, taskHtml],
    ] as const) {
      const scripts = [...html.matchAll(/<script(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)];
      assert.ok(scripts.length >= 1, `${pageLabel} must contain at least one executable script`);
      for (const m of scripts) {
        assert.doesNotThrow(() => new vm.Script(m[1]!), `${pageLabel} inline script must compile cleanly`);
      }
    }
  }
});
