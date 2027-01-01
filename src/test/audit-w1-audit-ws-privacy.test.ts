import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { parseBoardVisionJson } from '../core/board-vision.js';
import { computeUnifiedBoardScorecard } from '../core/bom-reconcile.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { renderAuditCertificateHtml } from '../report/audit-certificate.js';
import {
  runBoardPhotoInspection,
  runMultiTileBoardInspection,
  verifyBoardUnified,
} from '../runners/board-photo-runner.js';
import { auditProject } from '../runners/project-auditor.js';
import { StudioJobBus } from '../studio/job-bus.js';
import { registerWorkspaceRoutes } from '../studio/routes-workspaces.js';
import {
  computeWorkspaceScorecard,
  loadWorkspace,
  saveWorkspace,
  updateWorkspaceAtomic,
  type BoardWorkspaceRecord,
} from '../studio/workspace-store.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ/0AAAAASUVORK5CYII=',
  'base64',
);

const BOARD_30MM_GKO =
  '%FSLAX45Y45*%\n%MOMM*%\nD10*X0Y0D02*X3000000Y0D01*X3000000Y3000000D01*X0Y3000000D01*X0Y0D01*M02*';

const CLEAN_DRL = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX3.0Y2.0\nM30';

function makeGerberZipBase64(): string {
  return buildStoredZip({
    'o.GKO': BOARD_30MM_GKO,
    'a.GTL': 'G04 top*M02*',
    'a.GBL': 'G04 bot*M02*',
    'a.GTS': 'G04 mask*M02*',
    'a.GBS': 'G04 mask*M02*',
    't.DRL': CLEAN_DRL,
  }).toString('base64');
}

function makeEpcb2WithCopperLayers(layerCount: number): string {
  const layerIds = [1, 2, 15, 16, 17, 18].slice(0, layerCount);
  return [
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    ...layerIds.map((id) => `${JSON.stringify({ type: 'LAYER', id: JSON.stringify(['LAYER', id]) })}||{"use":true}|`),
  ].join('\n');
}

function makePcbAuditDriver(opts: {
  dnpLeaked?: boolean;
  onInvoke?: () => Promise<void> | void;
}): EdaDriverPort {
  const r1Value = opts.dnpLeaked ? 'DNP' : '1k';
  const netlistText = JSON.stringify({
    version: '2.0.0',
    components: {
      r1: {
        props: { Designator: 'R1', Value: r1Value, FootprintName: 'R0603' },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'GND' },
          '2': { number: '2', name: '2', net: 'SIG' },
        },
      },
    },
  });
  const bomCsvText = `Quantity,Designator,Value\n1,R1,${r1Value}\n`;
  const pickAndPlaceCsv = 'Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nR1,4,4,T,0,R0603,1k\n';
  const gerberBase64 = makeGerberZipBase64();

  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      await opts.onInvoke?.();
      return {
        ok: true,
        value: {
          projectUuid: 'demo-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 1, overlaps: [] },
          drcViolations: [],
          exportErrors: {},
          netlistText,
          bomCsvText,
          pngBase64: TINY_PNG.toString('base64'),
          pcb: {
            pcbName: 'PCB1',
            drcPassed: true,
            drcCategories: [],
            ratlineCount: 0,
            componentDesignators: ['R1'],
            gerberBytes: Buffer.from(gerberBase64, 'base64').length,
            gerberBase64,
            pickAndPlaceBytes: pickAndPlaceCsv.length,
            pickAndPlaceCsv,
            exportErrors: {},
          },
        } as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('mock-sid');
      try {
        return await fn('mock-sid');
      } finally {
        await hooks?.onClose?.('mock-sid', true);
      }
    },
  };
}

test('BUG-AUD-01 [P0]: Fab Sign-Off DNP leakage blocks audit summary, certificate, unified scorecard, and workspace scorecard', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud01-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const project = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3');
    const dnpDriver = makePcbAuditDriver({ dnpLeaked: true });

    // 1. All 3 derating profiles must block DNP leakage while preserving raw 5-layer report
    for (const profile of ['desktop', 'strict', 'automotive'] as const) {
      const outDir = path.join(tmp, `audit-${profile}`);
      const res = await auditProject({
        projectPath: project,
        outDir,
        runId: `aud01-${profile}`,
        includePcb: true,
        profile,
        driver: dnpDriver,
        cliVersionOverride: '4.1.128-mock',
      });

      assert.equal(res.report.verdict, 'PASS', `Raw 5-layer report should stay PASS (${profile})`);
      assert.equal(res.report.score, 100);
      assert.equal(res.fabSignOff?.passed, false);
      assert.deepEqual(res.fabSignOff?.dnpLeakedInPnp, ['R1']);
      assert.equal(res.summary.fiveLayerVerdict, 'PASS');
      assert.equal(res.summary.fabGateStatus, 'FAIL');
      assert.equal(res.summary.verdict, 'FAIL', `Merged summary must FAIL on DNP leakage (${profile})`);
      assert.ok(res.summary.score < 100, `Merged score must be penalized below 100 (${profile})`);
      assert.equal(res.summary.failureMode, 'DFM_MANUFACTURABILITY');

      const certHtml = await readFile(res.summary.certificateHtmlPath, 'utf8');
      assert.ok(certHtml.includes('FAIL · '), 'Certificate header badge must show FAIL');
      assert.ok(!certHtml.includes('PASS · 100/100'), 'Certificate must NOT show PASS 100/100 when Fab Gate fails');
    }

    // 2. verifyBoardUnified must propagate Fab Sign-Off block into unified scorecard (NEVER READY!)
    const verified = await verifyBoardUnified({
      projectPath: project,
      outDir: path.join(tmp, 'verify-dnp'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: dnpDriver,
    });
    assert.equal(verified.fabSignOff?.passed, false);
    assert.equal(verified.designAuditDetail?.verdict, 'FAIL');
    assert.equal(verified.designAuditDetail?.fiveLayerVerdict, 'PASS');
    assert.equal(verified.designAuditDetail?.fabGateStatus, 'FAIL');
    assert.equal(verified.scorecard.stages[0]?.status, 'FAIL');
    assert.equal(verified.scorecard.overallGate, 'ACTION_REQUIRED');
    assert.ok(
      verified.scorecard.blockingIssues.some((b) => b.includes('[制板签核阻断]') && b.includes('R1')),
      'Unified scorecard blockingIssues must explicitly cite [制板签核阻断] and leaked DNP R1',
    );
    assert.ok((verified.scorecard.compositeScore ?? 100) < 100);

    // 3. computeUnifiedBoardScorecard directly blocks NEEDS_SIGN_OFF and DNP FAIL even if designAudit says PASS 100
    const signOffCard = computeUnifiedBoardScorecard({
      workspaceId: 'ws-signoff',
      boardName: 'SignOffBoard',
      kind: 'eprj3',
      designAudit: { verdict: 'PASS', score: 100, componentCount: 4, netCount: 4, ledgerVerified: true, failingLayers: [] },
      fabSignOff: { passed: false, profile: 'strict', gateStatus: 'NEEDS_SIGN_OFF', summary: 'G85 slot awaits human sign-off' },
    });
    assert.equal(signOffCard.overallGate, 'ACTION_REQUIRED');
    assert.ok(signOffCard.blockingIssues.some((b) => b.includes('[制板签核阻断]')));
    assert.ok((signOffCard.compositeScore ?? 100) < 100);

    // 4. Workspace scorecard also enforces fabSignOff gate
    const wsRecord: BoardWorkspaceRecord = {
      id: 'ws-fab-block',
      name: 'FabBlockedBoard',
      subtitle: 'test',
      kind: 'eprj3',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      truth: { bom: [] },
      photos: [],
      latestAudit: {
        verdict: 'PASS',
        score: 100,
        componentCount: 1,
        netCount: 2,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
        certificateUrl: '',
        ranAt: new Date().toISOString(),
        fabSignOff: {
          profile: 'strict',
          passed: false,
          gateStatus: 'FAIL',
          jlcFreeProtoEligible: true,
          dnpLeakedInPnp: ['R1'],
          findings: [{ severity: 'error', code: 'FAB_DNP_IN_PNP', message: 'R1 leaked' }],
          humanSignOffItems: [],
          checklist: [],
        },
      },
    };
    const wsCard = computeWorkspaceScorecard(wsRecord);
    assert.equal(wsCard.overallGate, 'ACTION_REQUIRED');
    assert.ok(wsCard.blockingIssues.some((b) => b.includes('[制板签核阻断]')));
    assert.ok((wsCard.compositeScore ?? 100) < 100);

    // 5. Clean control board with no DNP leakage stays PASS + READY + 100
    const cleanDriver = makePcbAuditDriver({ dnpLeaked: false });
    const cleanVerify = await verifyBoardUnified({
      projectPath: project,
      outDir: path.join(tmp, 'verify-clean'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'desktop',
      driver: cleanDriver,
    });
    assert.equal(cleanVerify.fabSignOff?.passed, true);
    assert.equal(cleanVerify.designAuditDetail?.verdict, 'PASS');
    assert.equal(cleanVerify.scorecard.stages[0]?.status, 'PASS');
    assert.equal(cleanVerify.scorecard.overallGate, 'READY');
    assert.equal(cleanVerify.scorecard.compositeScore, 100);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-17 [P1]: Missing CLI / designAudit ERROR maps to stage ERROR and overallGate INFRA_ERROR (not FAIL / ACTION_REQUIRED)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud17-'));
  const prevCli = process.env.EDA_BENCH_CLI;
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_CLI = path.join(tmp, 'nonexistent-lceda-pro');
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const project = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3');
    const res = await verifyBoardUnified({
      projectPath: project,
      outDir: path.join(tmp, 'verify-nocli'),
      verifyLcsc: false,
    });

    assert.equal(res.designAuditDetail?.verdict, 'ERROR');
    assert.equal(res.scorecard.stages[0]?.status, 'ERROR');
    assert.equal(res.scorecard.overallGate, 'INFRA_ERROR');
    assert.equal(res.scorecard.compositeScore, null);
    assert.ok(res.scorecard.agentFixPrompt.includes('INFRA_ERROR'));
    assert.ok(res.scorecard.agentFixPrompt.includes('eda-bench doctor'));
    assert.ok(res.scorecard.agentFixPrompt.includes('请勿误改设计文件'));

    // Contrast: real design FAIL still maps to stage FAIL & overallGate ACTION_REQUIRED
    const failCard = computeUnifiedBoardScorecard({
      workspaceId: 'ws-fail',
      boardName: 'BrokenBoard',
      kind: 'eprj3',
      designAudit: { verdict: 'FAIL', score: 45, componentCount: 3, netCount: 4, ledgerVerified: true, failingLayers: ['L3_DRC'] },
    });
    assert.equal(failCard.stages[0]?.status, 'FAIL');
    assert.equal(failCard.overallGate, 'ACTION_REQUIRED');
    assert.equal(failCard.compositeScore, 45);

    // INCONCLUSIVE must not become READY
    const incCard = computeUnifiedBoardScorecard({
      workspaceId: 'ws-inc',
      boardName: 'IncBoard',
      kind: 'eprj3',
      designAudit: { verdict: 'INCONCLUSIVE', score: 50, componentCount: 0, netCount: 0, ledgerVerified: true, failingLayers: [] },
    });
    assert.equal(incCard.stages[0]?.status, 'WARN');
    assert.equal(incCard.overallGate, 'ACTION_REQUIRED');
  } finally {
    if (prevCli === undefined) delete process.env.EDA_BENCH_CLI;
    else process.env.EDA_BENCH_CLI = prevCli;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-20 [P1]: L4 and audit-certificate.html read the same immutable sandbox PCB stackup snapshot', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud20-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const projectDir = path.join(tmp, 'project');
    await cp(path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus'), projectDir, { recursive: true });
    await mkdir(path.join(projectDir, 'pcb'), { recursive: true });
    const pcbPath = path.join(projectDir, 'pcb', 'PCB1.epcb2');
    await writeFile(pcbPath, makeEpcb2WithCopperLayers(2), 'utf8');

    // Mutate source .epcb2 from 2-layer -> 4-layer MID-AUDIT while invokeCode is running
    const mutatingDriver = makePcbAuditDriver({
      dnpLeaked: false,
      onInvoke: async () => {
        await writeFile(pcbPath, makeEpcb2WithCopperLayers(4), 'utf8');
      },
    });

    const first = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-1'),
      runId: 'aud20-1',
      includePcb: true,
      driver: mutatingDriver,
      cliVersionOverride: '4.1.128-mock',
    });
    const html1 = await readFile(first.summary.certificateHtmlPath, 'utf8');
    const l4Layers1 = first.report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM')?.metrics.pcbCopperLayers;
    const certLayers1 = html1.match(/Physical PCB Layer Stackup \((\d+)-Layer/)?.[1];
    assert.equal(l4Layers1, 2);
    assert.equal(certLayers1, '2', 'Certificate stackup must match the 2-layer sandbox snapshot, not the later 4-layer edit');

    // Next audit sees the updated 4-layer version consistently across both L4 and certificate
    const second = await auditProject({
      projectPath: projectDir,
      outDir: path.join(tmp, 'audit-2'),
      runId: 'aud20-2',
      includePcb: true,
      driver: makePcbAuditDriver({ dnpLeaked: false }),
      cliVersionOverride: '4.1.128-mock',
    });
    const html2 = await readFile(second.summary.certificateHtmlPath, 'utf8');
    const l4Layers2 = second.report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM')?.metrics.pcbCopperLayers;
    const certLayers2 = html2.match(/Physical PCB Layer Stackup \((\d+)-Layer/)?.[1];
    assert.equal(l4Layers2, 4);
    assert.equal(certLayers2, '4');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-21 [P1]: Concurrent workspace photo uploads and atomic mutations never lose updates', async () => {
  const runsDir = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud21-'));
  try {
    const app = new Hono();
    const bus = new StudioJobBus();
    registerWorkspaceRoutes(app, {
      runsDir,
      repoRoot: REPO_ROOT,
      decisionsStorePath: path.join(runsDir, 'decisions.jsonl'),
      jobBus: bus,
      listWorkspacesFn: async () => [],
    });

    const seedWs: BoardWorkspaceRecord = {
      id: 'ws-concurrent',
      kind: 'real_board_contract',
      name: 'Concurrent Test Board',
      subtitle: 'race test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      truth: { bom: [] },
      photos: [],
    };
    await saveWorkspace(runsDir, seedWs);

    const upload = async (side: 'top' | 'bottom' | 'detail', fname: string) => {
      const form = new FormData();
      form.set('side', side);
      form.set('file', new File([TINY_PNG], fname, { type: 'image/png' }));
      const res = await app.request('/api/workspaces/ws-concurrent/photos', { method: 'POST', body: form });
      const body = (await res.json()) as { ok: boolean; photo?: { id: string } };
      return { status: res.status, ok: body.ok, photoId: body.photo?.id };
    };

    const results = await Promise.all([
      upload('top', 'top.png'),
      upload('bottom', 'bottom.png'),
      upload('detail', 'detail.png'),
    ]);
    for (const r of results) {
      assert.equal(r.status, 201);
      assert.equal(r.ok, true);
      assert.ok(r.photoId);
    }

    const saved = await loadWorkspace(runsDir, 'ws-concurrent');
    assert.ok(saved);
    assert.equal(saved.photos.length, 3, 'All 3 concurrent photo uploads must be preserved');
    assert.deepEqual(saved.photos.map((p) => p.side).sort(), ['bottom', 'detail', 'top']);
    assert.equal(new Set(saved.photos.map((p) => p.photoId)).size, 3);

    // Interleaved slow update + fast update + failing mutator must preserve both and not corrupt JSON
    const [rSlow, rFail, rFast] = await Promise.allSettled([
      updateWorkspaceAtomic(runsDir, 'ws-concurrent', async (ws) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        ws.tips = 'slow-mutator-applied';
      }),
      updateWorkspaceAtomic(runsDir, 'ws-concurrent', async () => {
        throw new Error('simulated-mutator-failure');
      }),
      updateWorkspaceAtomic(runsDir, 'ws-concurrent', (ws) => {
        ws.subtitle = 'fast-mutator-applied';
      }),
    ]);
    assert.equal(rSlow.status, 'fulfilled');
    assert.equal(rFail.status, 'rejected');
    assert.equal(rFast.status, 'fulfilled');

    const afterMix = await loadWorkspace(runsDir, 'ws-concurrent');
    assert.ok(afterMix);
    assert.equal(afterMix.tips, 'slow-mutator-applied');
    assert.equal(afterMix.subtitle, 'fast-mutator-applied');
    assert.equal(afterMix.photos.length, 3);

    // No orphan temp files left in studio-workspaces/
    const files = await readdir(path.join(runsDir, 'studio-workspaces'));
    assert.ok(files.every((f) => !f.endsWith('.tmp')), `Orphan .tmp files found: ${files.join(', ')}`);
  } finally {
    await rm(runsDir, { recursive: true, force: true });
  }
});

test('BUG-AUD-22 [P1]: Multi-tile vision propagates tile parse errors, and single/tile provider rejections write RUN_ERROR + report', async () => {
  const runsDir = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud22-'));
  try {
    const emptyParsed = parseBoardVisionJson('');
    assert.equal(emptyParsed.ok, false);
    assert.equal(emptyParsed.parseWarning, 'Empty vision response');

    const tile1 = { tileId: 'R1C1', normBox: [0, 0, 0.5, 1] as [number, number, number, number], mediaType: 'image/png', bytes: TINY_PNG };
    const tile2 = { tileId: 'R1C2', normBox: [0.5, 0, 1, 1] as [number, number, number, number], mediaType: 'image/png', bytes: TINY_PNG };

    // 1. All tiles empty -> ok=false + parseWarning preserved
    const allEmpty = await runMultiTileBoardInspection({
      runId: 'tile-all-empty',
      outDir: path.join(runsDir, 'multi-empty'),
      vendorId: 'stub',
      boardLabel: 'Sample',
      expectedBom: [],
      tiles: [tile1],
      lookupLcsc: false,
      vlmInspector: async () => ({
        ...emptyParsed,
        vendorId: 'mock',
        model: 'mock',
        durationMs: 5,
        rawText: '',
        inputTokens: 0,
        outputTokens: 0,
      }),
    });
    assert.equal(allEmpty.visionResult.ok, false);
    assert.ok(allEmpty.visionResult.parseWarning?.includes('Empty vision response'));
    assert.equal((await verifyEventLedger(allEmpty.visionResult.ledgerPath)).ok, true);

    // 2. Partial failure (tile1 ok, tile2 empty) -> ok=false + warning identifies R1C2
    let idx = 0;
    const partialFail = await runMultiTileBoardInspection({
      runId: 'tile-partial',
      outDir: path.join(runsDir, 'multi-partial'),
      vendorId: 'stub',
      boardLabel: 'Sample',
      expectedBom: [],
      tiles: [tile1, tile2],
      lookupLcsc: false,
      vlmInspector: async () => {
        idx++;
        if (idx === 1) {
          return {
            ok: true,
            vendorId: 'mock',
            model: 'mock',
            durationMs: 5,
            rawText: '{}',
            inputTokens: 10,
            outputTokens: 10,
            analysis: {
              boardIdentityGuess: 'Board',
              estimatedComplexity: '2L',
              detectedComponents: [],
              suspectedDefects: [],
              powerAndInterfaces: [],
              overallNotes: 'clean tile',
            },
          };
        }
        return {
          ...emptyParsed,
          vendorId: 'mock',
          model: 'mock',
          durationMs: 5,
          rawText: '',
          inputTokens: 0,
          outputTokens: 0,
        };
      },
    });
    assert.equal(partialFail.visionResult.ok, false);
    assert.ok(partialFail.visionResult.parseWarning?.includes('R1C2'));

    // 3. Normal empty board (ok: true, 0 components) -> ok=true, no parseWarning
    const normalEmpty = await runMultiTileBoardInspection({
      runId: 'tile-normal-empty',
      outDir: path.join(runsDir, 'multi-ok-empty'),
      vendorId: 'stub',
      boardLabel: 'BlankBoard',
      expectedBom: [],
      tiles: [tile1],
      lookupLcsc: false,
      vlmInspector: async () => ({
        ok: true,
        vendorId: 'mock',
        model: 'mock',
        durationMs: 5,
        rawText: '{}',
        inputTokens: 10,
        outputTokens: 5,
        analysis: {
          boardIdentityGuess: 'BlankBoard',
          estimatedComplexity: '2L',
          detectedComponents: [],
          suspectedDefects: [],
          powerAndInterfaces: [],
          overallNotes: 'No components populated',
        },
      }),
    });
    assert.equal(normalEmpty.visionResult.ok, true);
    assert.equal(normalEmpty.visionResult.parseWarning, undefined);

    // 4. Single-image provider rejection (HTTP 503) writes RUN_ERROR + vision-report.json before rethrowing
    const singleOut = path.join(runsDir, 'single-503');
    await assert.rejects(
      runBoardPhotoInspection({
        runId: 'single-503',
        outDir: singleOut,
        mode: 'inventory_silkscreen',
        vendorId: 'stub',
        boardLabel: 'Sample',
        images: [{ bytes: TINY_PNG, mediaType: 'image/png' }],
        lookupLcsc: false,
        vlmInspector: async () => {
          throw new Error('HTTP 503');
        },
      }),
      /HTTP 503/,
    );
    const ledgerText = await readFile(path.join(singleOut, 'events.jsonl'), 'utf8');
    assert.ok(ledgerText.includes('RUN_START'));
    assert.ok(ledgerText.includes('RUN_ERROR'));
    const ledgerCheck = await verifyEventLedger(path.join(singleOut, 'events.jsonl'));
    assert.equal(ledgerCheck.ok, true);
    assert.equal(ledgerCheck.eventCount, 2);

    const errReport = JSON.parse(await readFile(path.join(singleOut, 'vision-report.json'), 'utf8')) as {
      ok: boolean;
      parseWarning?: string;
    };
    assert.equal(errReport.ok, false);
    assert.ok(errReport.parseWarning?.includes('HTTP 503'));

    // 5. Studio /reconcile-tiles emits SSE error & records ok=false on workspace when tile parsing fails
    const app = new Hono();
    const bus = new StudioJobBus();
    registerWorkspaceRoutes(app, {
      runsDir,
      repoRoot: REPO_ROOT,
      decisionsStorePath: path.join(runsDir, 'decisions.jsonl'),
      jobBus: bus,
      listWorkspacesFn: async () => [],
      vlmInspector: async () => ({
        ...emptyParsed,
        vendorId: 'mock',
        model: 'mock',
        durationMs: 5,
        rawText: '',
        inputTokens: 0,
        outputTokens: 0,
      }),
    });
    app.get('/api/events/:jobId', (c) => bus.stream(c, c.req.param('jobId')));
    await saveWorkspace(runsDir, {
      id: 'ws-tile-err',
      kind: 'real_board_contract',
      name: 'TileErrBoard',
      subtitle: 'test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      truth: { bom: [] },
      photos: [],
    });

    const tileReq = await app.request('/api/workspaces/ws-tile-err/reconcile-tiles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        photoId: 'p1',
        vendorId: 'google',
        lookupLcsc: false,
        tiles: [{ tileId: 'R1C1', normBox: [0, 0, 1, 1], dataUrl: `data:image/png;base64,${TINY_PNG.toString('base64')}` }],
      }),
    });
    assert.equal(tileReq.status, 202);
    const { jobId } = (await tileReq.json()) as { jobId: string };
    const sseText = await (await app.request(`/api/events/${jobId}`)).text();
    assert.ok(sseText.includes('event: error'), 'SSE must terminate with error when tile vision parsing fails');
    assert.ok(!sseText.includes('event: done'));

    const wsAfterErr = await loadWorkspace(runsDir, 'ws-tile-err');
    assert.equal(wsAfterErr?.latestVisionReconcile?.ok, false);
    assert.ok(wsAfterErr?.latestVisionReconcile?.parseWarning?.includes('Empty vision response'));
    assert.equal(computeWorkspaceScorecard(wsAfterErr!).overallGate, 'INFRA_ERROR');
  } finally {
    await rm(runsDir, { recursive: true, force: true });
  }
});

test('BUG-AUD-23 [P1]: Shareable audit-certificate.html and audit-summary.json never leak host absolute paths', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-aud23-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const srcMarker = 'SECRET_SRC_HOST_MARKER_98765';
    const outMarker = 'SECRET_OUT_HOST_MARKER_54321';
    const externalProjDir = path.join(tmp, srcMarker, 'my-board');
    const externalOutDir = path.join(tmp, outMarker, 'audit-out');
    await cp(path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus'), externalProjDir, { recursive: true });

    const res = await auditProject({
      projectPath: externalProjDir,
      outDir: externalOutDir,
      runId: 'aud23-privacy-1',
      includePcb: false,
      driver: makePcbAuditDriver({ dnpLeaked: false }),
      cliVersionOverride: '4.1.128-mock',
    });

    // Local in-memory certificateHtmlPath remains readable on disk
    const certHtml = await readFile(res.summary.certificateHtmlPath, 'utf8');
    const summaryDiskRaw = await readFile(path.join(externalOutDir, 'audit-summary.json'), 'utf8');
    const summaryDisk = JSON.parse(summaryDiskRaw) as {
      sourceProjectPath: string;
      certificateHtmlPath: string;
      reportJsonPath: string;
      reproCommand: string;
    };

    for (const [label, content] of [
      ['audit-certificate.html', certHtml],
      ['audit-summary.json', summaryDiskRaw],
    ] as const) {
      assert.ok(!content.includes(srcMarker), `${label} must not leak source host marker`);
      assert.ok(!content.includes(outMarker), `${label} must not leak output host marker`);
      assert.ok(!content.includes(path.resolve(externalProjDir)), `${label} must not leak absolute project dir`);
      assert.ok(!content.includes(path.resolve(externalOutDir)), `${label} must not leak absolute out dir`);
    }

    assert.equal(summaryDisk.sourceProjectPath, '<project-dir>/I2C_Sensor_Bus_Hub.eprj3');
    assert.equal(summaryDisk.certificateHtmlPath, 'audit-certificate.html');
    assert.equal(summaryDisk.reportJsonPath, 'report.json');
    assert.ok(summaryDisk.reproCommand.includes('--project "<project-dir>/I2C_Sensor_Bus_Hub.eprj3"'));
    assert.ok(summaryDisk.reproCommand.includes('--out "runs/audit-aud23-privacy-1"'));

    // Project inside cwd uses clean relative path (not absolute)
    const inCwdProject = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3');
    const resInCwd = await auditProject({
      projectPath: inCwdProject,
      outDir: path.join(tmp, outMarker, 'audit-in-cwd'),
      runId: 'aud23-incwd',
      includePcb: false,
      driver: makePcbAuditDriver({ dnpLeaked: false }),
      cliVersionOverride: '4.1.128-mock',
    });
    const inCwdHtml = await readFile(resInCwd.summary.certificateHtmlPath, 'utf8');
    assert.ok(!inCwdHtml.includes(path.resolve(inCwdProject)), 'In-cwd certificate must not contain absolute project path');
    assert.ok(!inCwdHtml.includes(outMarker), 'In-cwd certificate must not contain absolute outDir marker');
    assert.ok(!path.isAbsolute(resInCwd.summary.sourceProjectPath), 'In-cwd sourceProjectPath must be relative');

    // Direct call to renderAuditCertificateHtml also strips raw absolute paths defensively
    const dummyReport: JudgeReport = {
      schemaVersion: 'eda-bench.judge-report/v1',
      runId: 'direct-cert-1',
      timestamp: '2027-01-01T00:00:00.000Z',
      taskId: null,
      projectPath: '/Users/alice/PRIVATE_HOST_DIR/Demo.eprj3',
      cliVersion: '4.1.128',
      verdict: 'PASS',
      score: 100,
      totalDurationMs: 100,
      layers: [],
      artifacts: {},
    };
    const directHtml = renderAuditCertificateHtml({
      projectName: 'Demo',
      sourceProjectPath: '/Users/alice/PRIVATE_HOST_DIR/Demo.eprj3',
      report: dummyReport,
      health: null,
      ledger: { ok: true, filePath: 'events.jsonl', eventCount: 1, headHash: '0'.repeat(64) },
      reproCommand: 'node dist/cli.js audit --project "/Users/alice/PRIVATE_HOST_DIR/Demo.eprj3" --out "/Users/alice/PRIVATE_OUT_DIR/run1"',
    });
    assert.ok(!directHtml.includes('PRIVATE_HOST_DIR'));
    assert.ok(!directHtml.includes('PRIVATE_OUT_DIR'));
    assert.ok(!directHtml.includes('/Users/alice'));
    assert.ok(directHtml.includes('&lt;project-dir&gt;/Demo.eprj3'));
    assert.ok(directHtml.includes('runs/audit-direct-cert-1'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
