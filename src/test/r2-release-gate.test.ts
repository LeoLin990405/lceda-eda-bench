import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PostLayoutPowerDropResult, ReturnPathEvaluationResult } from '../core/post-layout-parasitics.js';
import type { EdaDriverPort } from '../core/types.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject, derivePhysicalGate } from '../runners/project-auditor.js';
import { startStudioServer } from '../studio/server.js';
import { saveWorkspace, type BoardWorkspaceRecord } from '../studio/workspace-store.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ/0AAAAASUVORK5CYII=';

const CLEAN_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X0Y0D02*
G01X5000000Y0D01*
G01X5000000Y4000000D01*
G01X0Y4000000D01*
G01X0Y0D01*
M02*`;

const CLEAN_DRL = `M48
METRIC,LZ,0000.00000
T01C0.30
%
T01
X10.0Y10.0
M30`;

function makeCleanGerberZipBuf(): Buffer {
  return buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': CLEAN_GKO,
    'Drill_PTH_Through.DRL': CLEAN_DRL,
  });
}

/**
 * Builds a minimal .eprj3 + .esch2 + .epcb2 project for Codex P1.1 / P1.2 / BUG-R2-13 verification.
 * J1 at x=1000 mil (25.400 mm), C1 at x=1000+spacingMil mil.
 * - With `realCourtyards: false`: only COMPONENT placements -> 2.000x2.000 mm fallback box -> 88 mil gives 0.235 mm gap.
 * - With `realCourtyards: true`: embedded FOOTPRINT PAD definitions spanning exact 2.000x2.000 mm (78.7402 mil) -> 88 mil gives 0.235 mm real gap; 100 mil gives 0.540 mm gap (>= 0.45 mm).
 */
function buildP11Epcb2(spacingMil: number, realCourtyards: boolean): string {
  const lines: string[] = [];
  if (realCourtyards) {
    lines.push(
      '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc"}|',
      '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
      '{"type":"PAD","id":"p1"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":78.7402,"height":78.7402}}|',
      '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603"}|',
      '{"type":"META","id":"META"}||{"title":"C0603"}|',
      '{"type":"PAD","id":"p2"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
      '{"type":"PAD","id":"p3"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    );
  }
  lines.push(
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    ...(realCourtyards ? ['{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc"}|'] : []),
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${1000 + spacingMil},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    ...(realCourtyards ? ['{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603"}|'] : []),
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":1000,"startY":1000,"endX":${1000 + spacingMil},"endY":1000}|`,
    `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":24,"startX":1000,"startY":1000,"endX":${1000 + spacingMil},"endY":1000}|`,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Builds a minimal board where U1.1 (L1, GND) and J1.1 (L1, GND) are connected ONLY via
 * L1 -> VIA1 -> L2 -> VIA2 -> L1 (2 layer transitions, violating same-layer return path continuity).
 * Components are spaced > 15 mm apart so mechanicalFit is PASS.
 */
function buildReturnPathHopEpcb2(): string {
  // 1000 mil = 25.4 mm, 1800 mil = 45.72 mm (> 20 mm apart -> mechanicalFit PASS)
  // U1.1 pad center at (1000, 1000) mil; VIA1 at (1200, 1000) mil; VIA2 at (1600, 1000) mil; J1.1 at (1800, 1000) mil
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-23"}|',
    '{"type":"PAD","id":"pu1"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-wide"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,2500,0,2500,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1"}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1800,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-wide"}|',
    '{"type":"LINE","id":"seg_l1_a"}||{"netName":"GND","layerId":1,"width":16,"startX":1000,"startY":1000,"endX":1200,"endY":1000}|',
    '{"type":"VIA","id":"via_1"}||{"netName":"GND","centerX":1200,"centerY":1000,"holeDiameter":12,"viaDiameter":24}|',
    '{"type":"LINE","id":"seg_l2_mid"}||{"netName":"GND","layerId":2,"width":16,"startX":1200,"startY":1000,"endX":1600,"endY":1000}|',
    '{"type":"VIA","id":"via_2"}||{"netName":"GND","centerX":1600,"centerY":1000,"holeDiameter":12,"viaDiameter":24}|',
    '{"type":"LINE","id":"seg_l1_b"}||{"netName":"GND","layerId":1,"width":16,"startX":1600,"startY":1000,"endX":1800,"endY":1000}|',
    '{"type":"LINE","id":"seg_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":1000,"startY":1100,"endX":1800,"endY":1100}|',
  ].join('\n');
}

async function createMinimalProject(dir: string, name: string, epcb2Content: string): Promise<string> {
  await mkdir(path.join(dir, 'sch', 'Schematic1'), { recursive: true });
  await mkdir(path.join(dir, 'pcb'), { recursive: true });
  const eprj3Path = path.join(dir, `${name}.eprj3`);
  await writeFile(eprj3Path, JSON.stringify({ name, version: '1.0' }), 'utf8');
  await writeFile(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), '{"type":"DOCHEAD"}||{"docType":"SCHEMATIC"}|\n', 'utf8');
  await writeFile(path.join(dir, 'pcb', 'PCB1.epcb2'), epcb2Content, 'utf8');
  return eprj3Path;
}

function makeMockPcbDriver(opts: {
  includePng?: boolean;
  includeMlcc?: boolean;
  designators?: string[];
} = {}): EdaDriverPort {
  const includePng = opts.includePng !== false;
  const includeMlcc = opts.includeMlcc !== false;
  const gerberBuf = makeCleanGerberZipBuf();
  const netlistObj = {
    version: '2.0.0',
    projectId: 'r2-release-gate',
    components: {
      j1: {
        props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
        pinInfoMap: {
          '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
          '2': { number: '2', name: 'GND', net: 'GND' },
        },
      },
      ...(includeMlcc
        ? {
            c1: {
              props: {
                Designator: 'C1',
                Value: '100nF 25V X7R',
                FootprintName: 'C0603',
                'Supplier Part': 'C14663',
                Description: '100nF 25V X7R 0603 MLCC',
              },
              pinInfoMap: {
                '1': { number: '1', name: '1', net: 'VBUS_5V' },
                '2': { number: '2', name: '2', net: 'GND' },
              },
            },
          }
        : {
            u1: {
              props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-23', 'Supplier Part': 'C6186' },
              pinInfoMap: {
                '1': { number: '1', name: 'GND', net: 'GND' },
                '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
                '3': { number: '3', name: 'VIN', net: 'VBUS_5V' },
              },
            },
          }),
    },
  };
  const bomText = includeMlcc
    ? [
        'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
        '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
      ].join('\n')
    : [
        'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
        '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        '1,U1,AMS1117-3.3,AMS1117-3.3,SOT-23,AMS1117-3.3,C6186',
      ].join('\n');
  const pnpText = includeMlcc
    ? [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
        'C1,C0603,27.635mm,25.4mm,T,0,100nF',
      ].join('\n')
    : [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,45.72mm,25.4mm,T,0,USB-C',
        'U1,SOT-23,25.4mm,25.4mm,T,0,AMS1117-3.3',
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
          projectUuid: 'r2-gate-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 2, overlaps: [] },
          drcViolations: [],
          netlistText: JSON.stringify(netlistObj),
          bomCsvText: bomText,
          ...(includePng ? { pngBase64: TINY_PNG_B64 } : {}),
          pcb: {
            pcbUuid: 'pcb-r2',
            pcbName: 'PCB1',
            componentDesignators: opts.designators ?? (includeMlcc ? ['J1', 'C1'] : ['J1', 'U1']),
            ratlineCount: 0,
            drcPassed: true,
            drcCategories: [],
            gerberBase64: gerberBuf.toString('base64'),
            gerberBytes: gerberBuf.byteLength,
            pickAndPlaceCsv: pnpText,
            pickAndPlaceBase64: Buffer.from(pnpText, 'utf8').toString('base64'),
            pickAndPlaceBytes: Buffer.byteLength(pnpText, 'utf8'),
            exportErrors: {},
          },
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(_p, fn, hooks) {
      await hooks?.onOpen?.('r2-sid');
      try {
        return await fn('r2-sid');
      } finally {
        await hooks?.onClose?.('r2-sid', true);
      }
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

test('BUG-R2-01 (Codex P1.1a): J1 & C1 88 mil apart with fallback 2mm box blocks as NEEDS_SIGN_OFF across audit, verifyBoardUnified, packager & closure-metrics', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-p11a-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-fallback-88mil');
    const eprj3Path = await createMinimalProject(projDir, 'Fallback88Mil', buildP11Epcb2(88, false));
    const driver = makeMockPcbDriver({ includePng: true, includeMlcc: true });

    const auditOut = path.join(tmp, 'runs', 'audit-p11a');
    const audited = await auditProject({
      projectPath: eprj3Path,
      outDir: auditOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });

    assert.ok(audited.mechanicalFit);
    assert.equal(audited.mechanicalFit.status, 'FAIL');
    assert.equal(audited.mechanicalFit.physicalGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(audited.mechanicalFit.confirmedErrorCount, 0);
    assert.equal(audited.mechanicalFit.unconfirmedFallbackCount, 1);
    assert.equal(audited.mechanicalFit.items[0]?.evidenceSource, 'fallback_box');
    assert.equal(audited.mechanicalFit.items[0]?.measuredMm, 0.235);
    assert.equal(audited.mechanicalFit.items[0]?.limitMm, 0.4);
    assert.equal(audited.summary.fiveLayerVerdict, 'PASS');
    assert.equal(audited.summary.physicalGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(audited.summary.verdict, 'FAIL');
    assert.ok(audited.summary.failureDimensions?.includes('fits'));

    const verified = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'verify-p11a'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    assert.equal(verified.physicalGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(verified.mechanicalFit?.physicalGateStatus, 'NEEDS_SIGN_OFF');
    assert.equal(verified.releaseStatus, 'NEEDS_SIGN_OFF');
    assert.equal(verified.scorecard.overallGate, 'ACTION_REQUIRED');

    const outZip = path.join(tmp, 'p11a-should-block.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: outZip,
      profile: 'strict',
      includePcb: true,
      driver,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'NEEDS_SIGN_OFF');
    assert.equal(packed.exitCode, 1);
    assert.equal(await fileExists(outZip), false, 'Blocked fallback-box release must NOT write ZIP');

    const closure = await collectClosureFromRunsDir(path.join(tmp, 'runs'));
    assert.equal(closure.metrics.totalTrials, 1);
    assert.equal(closure.metrics.passedTrials, 0);
    assert.equal(closure.metrics.failedTrials, 1);
    assert.equal(closure.metrics.failureDimensionCounts.fits, 1);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-01 (Codex P1.1b): J1 & C1 88 mil apart with real .epcb2 courtyards hard-blocks as FAIL / BLOCKED_FAIL and HTTP 409 in Studio', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-p11b-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-courtyard-88mil');
    const eprj3Path = await createMinimalProject(projDir, 'Courtyard88Mil', buildP11Epcb2(88, true));
    const driver = makeMockPcbDriver({ includePng: true, includeMlcc: true });

    const auditOut = path.join(tmp, 'audit-p11b');
    const audited = await auditProject({
      projectPath: eprj3Path,
      outDir: auditOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.ok(audited.mechanicalFit);
    assert.equal(audited.mechanicalFit.physicalGateStatus, 'FAIL');
    assert.equal(audited.mechanicalFit.confirmedErrorCount, 1);
    assert.equal(audited.mechanicalFit.unconfirmedFallbackCount, 0);
    assert.equal(audited.mechanicalFit.items[0]?.evidenceSource, 'courtyard');
    assert.equal(audited.mechanicalFit.items[0]?.measuredMm, 0.235);
    assert.equal(audited.summary.verdict, 'FAIL');
    assert.equal(audited.summary.physicalGateStatus, 'FAIL');

    const verified = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'verify-p11b'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    assert.equal(verified.physicalGateStatus, 'FAIL');
    assert.equal(verified.releaseStatus, 'NOT_READY');
    assert.equal(verified.scorecard.overallGate, 'ACTION_REQUIRED');

    const outZip = path.join(tmp, 'p11b-should-block.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: outZip,
      profile: 'strict',
      includePcb: true,
      driver,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'BLOCKED_FAIL');
    assert.equal(packed.exitCode, 1);
    assert.equal(await fileExists(outZip), false, 'Hard-failed courtyard board must NOT write ZIP');

    // Studio HTTP end-to-end: GET /signoff blocks eligibility & POST /export-pcba-pack returns HTTP 409
    const runsDir = path.join(tmp, 'studio-runs');
    const artDirRel = 'p11b-art/artifacts';
    const artDirAbs = path.join(runsDir, artDirRel);
    await mkdir(artDirAbs, { recursive: true });
    await writeFile(path.join(artDirAbs, 'gerber.zip'), makeCleanGerberZipBuf());
    await writeFile(
      path.join(artDirAbs, 'bom.csv'),
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part\n1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948\n1,C1,100nF 25V,100nF 25V,C0603,CL10B104,C14663\n',
      'utf8',
    );
    await writeFile(
      path.join(artDirAbs, 'pick-and-place.csv'),
      'Designator,Mid X,Mid Y,Layer,Rotation\nJ1,25.4mm,25.4mm,Top,0\nC1,27.635mm,25.4mm,Top,0\n',
      'utf8',
    );

    const ws: BoardWorkspaceRecord = {
      id: 'ws-r2-p11b',
      name: 'Courtyard88Mil',
      subtitle: 'P1.1b courtyard violation',
      kind: 'eprj3',
      eprj3Path,
      hasPcb: true,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      truth: { bom: [] },
      photos: [],
      latestAudit: {
        verdict: audited.summary.verdict,
        fiveLayerVerdict: audited.summary.fiveLayerVerdict,
        score: audited.summary.score,
        componentCount: audited.summary.componentCount,
        netCount: audited.summary.netCount,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
        boardFingerprint: audited.summary.boardFingerprint,
        fabSignOff: audited.fabSignOff ?? undefined,
        mechanicalFit: audited.mechanicalFit,
        postLayoutParasitics: audited.postLayoutParasitics ?? undefined,
        physicalGateStatus: audited.summary.physicalGateStatus,
        physicalBlockingReasons: audited.summary.physicalBlockingReasons,
        artifactDirRel: artDirRel,
        certificateUrl: '',
        ranAt: '2027-01-01T00:00:00.000Z',
      },
    };
    await saveWorkspace(runsDir, ws);

    const handle = await startStudioServer({ repoRoot: REPO_ROOT, runsDir, port: 0, driver });
    try {
      const signoffRes = await fetch(`${handle.url}/api/workspaces/ws-r2-p11b/signoff`);
      assert.equal(signoffRes.status, 200);
      const signoffJson = (await signoffRes.json()) as {
        physicalGateStatus: string;
        pcbaReleaseEligibility: { allowed: boolean; status: string };
        scorecard: { overallGate: string };
      };
      assert.equal(signoffJson.physicalGateStatus, 'FAIL');
      assert.equal(signoffJson.pcbaReleaseEligibility.allowed, false);
      assert.equal(signoffJson.pcbaReleaseEligibility.status, 'BLOCKED_FAIL');
      assert.equal(signoffJson.scorecard.overallGate, 'ACTION_REQUIRED');

      const expRes = await fetch(`${handle.url}/api/workspaces/ws-r2-p11b/export-pcba-pack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile: 'strict' }),
      });
      assert.equal(expRes.status, 409);
      const expJson = (await expRes.json()) as { ok: boolean; status: string; physicalGateStatus: string };
      assert.equal(expJson.ok, false);
      assert.equal(expJson.status, 'BLOCKED_FAIL');
      assert.equal(expJson.physicalGateStatus, 'FAIL');

      // POST /signoff even with a valid Fab ack must NEVER lift physicalGateStatus=FAIL to READY
      const signRes = await fetch(`${handle.url}/api/workspaces/ws-r2-p11b/signoff`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          itemId: 'SIGNOFF-MECH-CLEARANCE',
          signedBy: 'lead-hw',
          rationale: 'Reviewed in 3D CAD',
          profile: 'strict',
        }),
      });
      assert.equal(signRes.status, 201);
      const signJson = (await signRes.json()) as {
        physicalGateStatus: string;
        pcbaReleaseEligibility: { allowed: boolean; status: string };
        scorecard: { overallGate: string };
      };
      assert.equal(signJson.physicalGateStatus, 'FAIL');
      assert.equal(signJson.pcbaReleaseEligibility.allowed, false);
      assert.equal(signJson.pcbaReleaseEligibility.status, 'BLOCKED_FAIL');
      assert.equal(signJson.scorecard.overallGate, 'ACTION_REQUIRED');
    } finally {
      await handle.close();
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-01 (P1.1c control) & BUG-R2-14 (Codex P1.2 advisory MLCC parity): clean >=0.45mm board gets READY exit 0 and clean receipt requiredSignOffItems=[] + advisory SIGNOFF-MLCC-DC-BIAS', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-p11c-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    // 100 mil spacing with 2.000mm real courtyards -> 2.540 - 2.000 = 0.540 mm (>= 0.45 mm)
    const projDir = path.join(tmp, 'board-clean-100mil');
    const eprj3Path = await createMinimalProject(projDir, 'Clean100Mil', buildP11Epcb2(100, true));
    const driver = makeMockPcbDriver({ includePng: true, includeMlcc: true });

    const verified = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'verify-clean'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    assert.equal(verified.mechanicalFit?.status, 'PASS');
    assert.equal(verified.mechanicalFit?.physicalGateStatus, 'PASS');
    assert.equal(verified.releaseStatus, 'READY');
    assert.equal(verified.scorecard.overallGate, 'READY');

    const outZip = path.join(tmp, 'clean-release.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: outZip,
      profile: 'strict',
      includePcb: true,
      driver,
    });
    assert.equal(packed.allowed, true, `Unexpected block: ${packed.blockingReasons.join('; ')}`);
    assert.equal(packed.status, 'READY');
    assert.equal(packed.exitCode, 0);
    assert.equal(packed.signOff.requiredCount, 0);
    assert.deepEqual(packed.signOff.requiredItems, []);
    assert.ok(
      packed.signOff.advisoryItems.some((i) => i.id === 'SIGNOFF-MLCC-DC-BIAS'),
      'strict profile PASS with MLCC must expose SIGNOFF-MLCC-DC-BIAS in advisoryItems',
    );

    const verifiedZip = await verifyPcbaPackZip(outZip);
    assert.equal(verifiedZip.valid, true, `Pack verify errors: ${verifiedZip.errors.join('; ')}`);
    assert.ok(verifiedZip.receipt);
    assert.deepEqual(verifiedZip.receipt.requiredSignOffItems, [], 'Receipt requiredSignOffItems must match signOff.requiredCount === 0');
    assert.ok(
      verifiedZip.receipt.advisorySignOffItems?.some((i) => i.id === 'SIGNOFF-MLCC-DC-BIAS'),
      'Receipt advisorySignOffItems must preserve SIGNOFF-MLCC-DC-BIAS',
    );
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-07 (Codex P1.2 INCONCLUSIVE): missing PNG yields BLOCKED_INCONCLUSIVE with allowed=false and exitCode=2', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-inconclusive-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-missing-png');
    const eprj3Path = await createMinimalProject(projDir, 'MissingPng', buildP11Epcb2(100, true));
    const driverNoPng = makeMockPcbDriver({ includePng: false, includeMlcc: true });

    const outZip = path.join(tmp, 'inconclusive.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: outZip,
      profile: 'strict',
      includePcb: true,
      driver: driverNoPng,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'BLOCKED_INCONCLUSIVE');
    assert.equal(packed.exitCode, 2);
    assert.equal(await fileExists(outZip), false);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-R2-13: auditProject wires returnPathChecks -> artifacts/return-path.json + physicalGateStatus=FAIL, and marks skipped_no_return_spec when omitted', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r2-return-path-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-rp-hop');
    const eprj3Path = await createMinimalProject(projDir, 'ReturnPathHop', buildReturnPathHopEpcb2());
    const driver = makeMockPcbDriver({ includePng: true, includeMlcc: false, designators: ['J1', 'U1'] });

    // 1. Omitted returnPathChecks on board with PCB + GND return pads -> explicit skipped_no_return_spec
    const omittedOut = path.join(tmp, 'audit-omitted');
    const omitted = await auditProject({
      projectPath: eprj3Path,
      outDir: omittedOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.equal(omitted.summary.returnPathStatus, 'skipped_no_return_spec');
    assert.equal(omitted.summary.verdict, 'PASS');
    assert.equal(await fileExists(path.join(omittedOut, 'artifacts', 'return-path.json')), false);

    // 2. Explicit returnPathChecks catching L1->L2->L1 layer hop -> writes artifacts/return-path.json & fails physical gate
    const checkedOut = path.join(tmp, 'audit-checked');
    const checked = await auditProject({
      projectPath: eprj3Path,
      outDir: checkedOut,
      includePcb: true,
      profile: 'strict',
      returnPathChecks: [
        {
          id: 'RP-GND-U1-J1',
          netName: 'GND',
          fromDesignator: 'U1',
          fromPin: '1',
          toDesignator: 'J1',
          toPin: '1',
          requireSameLayer: true,
        },
      ],
      driver,
    });
    const rpPath = path.join(checkedOut, 'artifacts', 'return-path.json');
    assert.equal(await fileExists(rpPath), true, 'Expected artifacts/return-path.json to be written');
    const rpDisk = JSON.parse(await readFile(rpPath, 'utf8')) as ReturnPathEvaluationResult;
    assert.equal(rpDisk.status, 'FAIL');
    assert.equal(rpDisk.traces[0]?.layerTransitions, 2);
    assert.ok(rpDisk.findings.some((f) => f.code === 'RETURN_PATH_LAYER_HOP'));

    assert.equal(checked.summary.returnPathStatus, 'FAIL');
    assert.equal(checked.summary.returnPathAudit?.status, 'FAIL');
    assert.equal(checked.summary.physicalGateStatus, 'FAIL');
    assert.equal(checked.summary.verdict, 'FAIL');
    assert.ok(checked.summary.failureDimensions?.includes('works'));
    assert.ok(checked.fixPlan?.actions.some((a) => a.sourceCode === 'RETURN_PATH_LAYER_HOP'));

    // Passing the return-path-failed auditResult into exportVerifiedPcbaPack must hard-block as BLOCKED_FAIL (exitCode 1)
    const rpBlockedZip = path.join(tmp, 'rp-blocked.zip');
    const rpPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: rpBlockedZip,
      profile: 'strict',
      auditResult: checked.summary,
      gerberZipPath: checked.report.artifacts.gerberPath,
      bomCsvPath: checked.report.artifacts.bomPath,
      pnpCsvPath: checked.report.artifacts.pickAndPlacePath,
    });
    assert.equal(rpPack.allowed, false);
    assert.equal(rpPack.status, 'BLOCKED_FAIL');
    assert.equal(rpPack.exitCode, 1);
    assert.equal(await fileExists(rpBlockedZip), false);

    // Also verify postLayoutParasitics evidence-gating: heuristic_estimate stays advisory WARN, solved_network FAIL blocks
    const heuristicPi: PostLayoutPowerDropResult = {
      status: 'FAIL',
      passed: false,
      evidenceLevel: 'heuristic_estimate',
      netParasitics: {},
      powerDropChecks: [
        {
          powerNet: 'VBUS_5V',
          returnNet: 'GND',
          loadCurrentA: 0.5,
          loopResistanceOhm: 0.4,
          loopInductanceNh: 20,
          irDropMv: 200,
          railVoltageV: 5,
          irDropPct: 4,
          status: 'WARN',
          evidenceLevel: 'heuristic_estimate',
        },
      ],
      findings: [{ severity: 'warn', code: 'POST_LAYOUT_IR_DROP', location: 'VBUS_5V', message: 'heuristic estimate' }],
      summary: 'heuristic estimate',
    };
    assert.equal(derivePhysicalGate({ postLayoutParasitics: heuristicPi }).physicalGateStatus, 'WARN');

    const solvedPi: PostLayoutPowerDropResult = {
      ...heuristicPi,
      evidenceLevel: 'solved_network',
      powerDropChecks: [{ ...heuristicPi.powerDropChecks[0]!, status: 'FAIL', evidenceLevel: 'solved_network' }],
      findings: [{ severity: 'error', code: 'POST_LAYOUT_IR_DROP', location: 'VBUS_5V', message: 'solved network > 150mV' }],
    };
    const solvedGate = derivePhysicalGate({ postLayoutParasitics: solvedPi });
    assert.equal(solvedGate.physicalGateStatus, 'FAIL');
    assert.deepEqual(solvedGate.physicalFailureDimensions, ['works']);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
