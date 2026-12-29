import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { zipSync } from 'fflate';
import {
  applyHomography,
  computeHomography3x3,
  mapTileBboxToBoard,
  mergeMultiTileVisionAnalyses,
  normalizeSilkscreenQuery,
  parseBoardVisionJson,
  planHighResTileGrid,
} from '../core/board-vision.js';
import {
  computeUnifiedBoardScorecard,
  reconcileBomWithVision,
  REFERENCE_BOARD_CONTRACTS,
} from '../core/bom-reconcile.js';
import type { EdaDriverPort } from '../core/types.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { startStudioServer } from '../studio/server.js';
import { STUDIO_APP_JS } from '../studio/ui-app.js';
import { VISION_CANVAS_JS } from '../studio/ui-vision-canvas.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAD0lEQVR42mNk+M9QzwAEAAgAAf8m+qIAAAAASUVORK5CYII=',
  'base64',
);

function makeMockDriver(): EdaDriverPort {
  const netlist = JSON.stringify({
    version: '2.0.0',
    projectId: 'upload-test',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '4.7k', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
      },
    },
  });
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return {
        ok: true,
        value: {
          persisted: { ok: true },
          consistent: { ok: true, timeout: false },
          overlaps: { checkedCount: 1, sheetCount: 1, overlaps: [] },
          drcViolations: [],
          netlistText: netlist,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7k,C23162\n',
          pngBase64: TINY_PNG_BYTES.toString('base64'),
          exportErrors: {},
        } as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('s1');
      try {
        return await fn('s1');
      } finally {
        await hooks?.onClose?.('s1', true);
      }
    },
  };
}

test('v1.0.0 Studio v2 modular JS assets compile cleanly via node:vm', () => {
  assert.doesNotThrow(() => new vm.Script(VISION_CANVAS_JS), 'VISION_CANVAS_JS failed compilation');
  assert.doesNotThrow(() => new vm.Script(STUDIO_APP_JS), 'STUDIO_APP_JS failed compilation');
});

test('v1.0.0 pure board-vision math: DSLR tile grid, 8-DOF homography, silkscreen normalization & JSON parser', () => {
  // 1. High-res 6000x4000 DSLR tile grid covers full bounds with overlap
  const tiles = planHighResTileGrid(6000, 4000, { targetTilePx: 1600, overlapRatio: 0.15, maxTiles: 16 });
  assert.ok(tiles.length >= 6 && tiles.length <= 16);
  assert.equal(tiles[0]!.x, 0);
  assert.equal(tiles[0]!.y, 0);
  const last = tiles[tiles.length - 1]!;
  assert.equal(last.x + last.width, 6000);
  assert.equal(last.y + last.height, 4000);

  // 2. 4-point projective homography exact mapping
  const src = [
    { x: 100, y: 120 },
    { x: 900, y: 150 },
    { x: 940, y: 680 },
    { x: 80, y: 660 },
  ];
  const dst = [
    { x: 0, y: 0 },
    { x: 1000, y: 0 },
    { x: 1000, y: 600 },
    { x: 0, y: 600 },
  ];
  const H = computeHomography3x3(src, dst);
  assert.ok(H && H.length === 9);
  for (let i = 0; i < 4; i++) {
    const mapped = applyHomography(H, src[i]!);
    assert.ok(mapped);
    assert.ok(Math.abs(mapped.x - dst[i]!.x) < 1e-6);
    assert.ok(Math.abs(mapped.y - dst[i]!.y) < 1e-6);
  }

  // 3. Silkscreen normalization
  assert.equal(normalizeSilkscreenQuery('RK3566 2345A F01'), 'RK3566');
  assert.equal(normalizeSilkscreenQuery('RP2350A / QFN60'), 'RP2350A');
  assert.equal(normalizeSilkscreenQuery('AMS1117-3.3'), 'AMS1117-3.3');

  // 4. Structured VLM JSON parsing
  const good = parseBoardVisionJson('```json\n{"boardIdentityGuess":"小宝 NAS RK3566","detectedComponents":[{"silkscreenMarking":"RK3566","packageGuess":"FCBGA-576","confidence":0.95,"bboxNorm":[0.2,0.2,0.5,0.5]}],"suspectedDefects":[],"powerAndInterfaces":["GbE","SATA"]}\n```');
  assert.equal(good.ok, true);
  assert.equal(good.analysis.detectedComponents[0]!.silkscreenMarking, 'RK3566');

  const bad = parseBoardVisionJson('not valid json at all');
  assert.equal(bad.ok, false);
  assert.ok(bad.parseWarning);
});

test('v1.0.0 Studio v2 handles project ZIP upload, Zip-Slip rejection, DSLR photo upload, ecosystem kit, and ROI vision inspection SSE', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-studio-v2-'));
  const runsDir = path.join(tmpDir, 'runs');
  const handle = await startStudioServer({
    repoRoot: REPO_ROOT,
    workspaceDir: REPO_ROOT,
    runsDir,
    decisionsStorePath: path.join(tmpDir, 'decisions.jsonl'),
    port: 0,
    driver: makeMockDriver(),
    cliVersionOverride: 'mock-4.1.128',
    vlmInspector: async () => ({
      ok: true,
      vendorId: 'google',
      model: 'gemini-2.5-flash',
      durationMs: 420,
      rawText: '{}',
      inputTokens: 800,
      outputTokens: 180,
      analysis: {
        boardIdentityGuess: '小宝 NAS RK3566',
        estimatedComplexity: '6-layer ARM NAS board',
        detectedComponents: [
          {
            designatorGuess: 'U1',
            silkscreenMarking: 'RK3566 2345A',
            category: 'mcu_soc',
            packageGuess: 'FCBGA-576',
            confidence: 0.96,
            bboxNorm: [0.3, 0.3, 0.6, 0.6],
            notes: 'Main SoC',
          },
          {
            designatorGuess: 'U2',
            silkscreenMarking: 'RK809-5',
            category: 'pmic_power',
            packageGuess: 'QFN-68',
            confidence: 0.91,
            bboxNorm: [0.65, 0.25, 0.8, 0.45],
            notes: 'PMIC',
          },
        ],
        suspectedDefects: [],
        powerAndInterfaces: ['DC-12V', 'GbE', 'eMMC'],
        overallNotes: '实板焊点整齐，主控 RK3566 与 PMIC RK809-5 丝印清晰可读。',
      },
    }),
    lcscSearchFn: async (q) =>
      q.includes('RK809')
        ? [
            {
              lcscCode: 'C2875244',
              mfr: 'Rockchip',
              packageName: 'QFN-68',
              stock: 3200,
              unitPriceUsd: 1.85,
              isBasic: false,
              isPreferred: false,
              category: 'Power Management',
              subcategory: 'PMIC',
              inStock: true,
              ratedVoltageV: 5,
              ratedPowerMw: null,
              description: 'Rockchip RK809-5 PMIC',
              source: 'live-api',
            },
          ]
        : [],
  });

  try {
    // 1. Modular assets & ecosystem kit
    const [cssRes, vcRes, appRes, ecoRes, photosRes] = await Promise.all([
      fetch(`${handle.url}/assets/studio.css`),
      fetch(`${handle.url}/assets/vision-canvas.js`),
      fetch(`${handle.url}/assets/studio-app.js`),
      fetch(`${handle.url}/api/ecosystem`),
      fetch(`${handle.url}/api/uploads/board-photos`),
    ]);
    assert.equal(cssRes.status, 200);
    assert.equal(vcRes.status, 200);
    assert.equal(appRes.status, 200);
    assert.equal(ecoRes.status, 200);
    const eco = (await ecoRes.json()) as { mcpConfigJson: string; personas: unknown[] };
    assert.ok(eco.mcpConfigJson.includes('eda-bench'));
    assert.equal(eco.personas.length, 4);

    const photosInit = (await photosRes.json()) as { profiles: Array<{ name: string }> };
    assert.ok(photosInit.profiles.some((p) => p.name.includes('Pico 2 W')));
    assert.ok(photosInit.profiles.some((p) => p.name.includes('RK3566')));
    assert.ok(photosInit.profiles.some((p) => p.name.includes('RK3568')));

    // 2. Upload valid zipped .eprj3 project and audit it
    const eprj3Sample = await readFile(
      path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3'),
    );
    const schSample = await readFile(
      path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'sch', 'Schematic1', 'P1.esch2'),
    );
    const goodZip = zipSync({
      'myboard/I2C_Sensor_Bus_Hub.eprj3': new Uint8Array(eprj3Sample),
      'myboard/sch/Schematic1/P1.esch2': new Uint8Array(schSample),
    });
    const zipForm = new FormData();
    zipForm.append('file', new Blob([goodZip], { type: 'application/zip' }), 'myboard.zip');
    const upProjRes = await fetch(`${handle.url}/api/uploads/project`, { method: 'POST', body: zipForm });
    assert.equal(upProjRes.status, 201);
    const upProj = (await upProjRes.json()) as { ok: boolean; upload: { kind: string; eprj3Path: string } };
    assert.equal(upProj.ok, true);
    assert.equal(upProj.upload.kind, 'eprj3');

    const auditUploaded = await fetch(`${handle.url}/api/audit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath: upProj.upload.eprj3Path, includePcb: false }),
    });
    assert.equal(auditUploaded.status, 202);
    const { jobId: auditJobId } = (await auditUploaded.json()) as { jobId: string };
    const auditSse = await (await fetch(`${handle.url}/api/events/${auditJobId}`)).text();
    assert.ok(auditSse.includes('event: done'));

    // 3. Reject Zip-Slip path traversal in uploaded ZIP
    const evilZip = zipSync({ '../../escape.txt': new TextEncoder().encode('nope') });
    const evilForm = new FormData();
    evilForm.append('file', new Blob([evilZip], { type: 'application/zip' }), 'evil.zip');
    const evilRes = await fetch(`${handle.url}/api/uploads/project`, { method: 'POST', body: evilForm });
    assert.equal(evilRes.status, 400);

    // 4. Upload DSLR photo + run ROI optical inspection via SSE + verify SHA-256 ledger
    const photoForm = new FormData();
    photoForm.append('file', new Blob([TINY_PNG_BYTES], { type: 'image/png' }), 'rk3566_top.png');
    photoForm.append('boardLabel', '小宝 NAS RK3566');
    photoForm.append('side', 'top');
    const upPhotoRes = await fetch(`${handle.url}/api/uploads/board-photo`, { method: 'POST', body: photoForm });
    assert.equal(upPhotoRes.status, 201);
    const upPhoto = (await upPhotoRes.json()) as { ok: boolean; photo: { id: string; url: string; boardLabel: string } };
    assert.equal(upPhoto.photo.boardLabel, '小宝 NAS RK3566');

    const imgFetch = await fetch(`${handle.url}${upPhoto.photo.url}`);
    assert.equal(imgFetch.status, 200);

    const inspectRes = await fetch(`${handle.url}/api/vision/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        photoId: upPhoto.photo.id,
        mode: 'inventory_silkscreen',
        vendorId: 'google',
        regionLabel: 'ROI PMIC区',
        roiDataUrl: `data:image/png;base64,${TINY_PNG_BYTES.toString('base64')}`,
        lookupLcsc: true,
      }),
    });
    assert.equal(inspectRes.status, 202);
    const { jobId } = (await inspectRes.json()) as { jobId: string };
    const sseText = await (await fetch(`${handle.url}/api/events/${jobId}`)).text();
    assert.ok(sseText.includes('event: done'));
    const doneMatch = sseText.match(/event: done\ndata: (.+)\n/);
    assert.ok(doneMatch?.[1]);
    const donePayload = JSON.parse(doneMatch[1]) as {
      payload: { result: { ledgerPath: string; lcscMatches: Array<{ searchQuery: string; matches: Array<{ lcscCode: string }> }> } };
    };
    assert.ok(donePayload.payload.result.lcscMatches.some((m) => m.searchQuery === 'RK809-5' && m.matches[0]?.lcscCode === 'C2875244'));
    const ledgerCheck = await verifyEventLedger(donePayload.payload.result.ledgerPath);
    assert.equal(ledgerCheck.ok, true);

    // 5. Unified Board Workspace full closed-loop:
    //    seeded Reference Board Contracts + custom screen contract + design truth extraction + BOM-bound photo reconciliation
    const wsListRes = await fetch(`${handle.url}/api/workspaces`);
    assert.equal(wsListRes.status, 200);
    const wsList = (await wsListRes.json()) as {
      workspaces: Array<{ workspace: { id: string; name: string; kind: string; truth: { bom: unknown[] } } }>;
    };
    const rkWs = wsList.workspaces.find((w) => w.workspace.id === 'ws-ref-xiaobao-rk3566');
    assert.ok(rkWs, 'Expected built-in 小宝 NAS RK3566 Reference Contract workspace');
    assert.ok(rkWs.workspace.truth.bom.length >= 6);

    // Create custom screen module contract
    const screenRes = await fetch(`${handle.url}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '3.5寸 SPI 屏幕驱动板',
        subtitle: 'ILI9488 + AMS1117-3.3',
        expectedBom: [
          { designator: 'U1', value: 'ILI9488', footprint: 'QFN-48' },
          { designator: 'U2', value: 'AMS1117-3.3', footprint: 'SOT-223' },
        ],
      }),
    });
    assert.equal(screenRes.status, 201);

    // Verify design on an .eprj3 workspace -> auto-extracts BOM + locks component
    const eprjWs = wsList.workspaces.find((w) => w.workspace.kind === 'eprj3');
    assert.ok(eprjWs);
    const vdRes = await fetch(`${handle.url}/api/workspaces/${eprjWs.workspace.id}/verify-design`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ includePcb: false, verifyLcsc: false, runDecisionCheck: true }),
    });
    assert.equal(vdRes.status, 202);
    const { jobId: vdJobId } = (await vdRes.json()) as { jobId: string };
    const vdSse = await (await fetch(`${handle.url}/api/events/${vdJobId}`)).text();
    assert.ok(vdSse.includes('event: done'));

    const lockRes = await fetch(`${handle.url}/api/workspaces/${eprjWs.workspace.id}/lock-component`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ designator: 'R1', expectedValue: '4.7k', rationale: '锁定测试上拉' }),
    });
    assert.equal(lockRes.status, 201);

    // Attach DSLR photo directly to 小宝 NAS RK3566 workspace & reconcile against its real BOM contract!
    const wsPhotoForm = new FormData();
    wsPhotoForm.append('file', new Blob([TINY_PNG_BYTES], { type: 'image/png' }), 'xiaobao_rk3566_dslr.png');
    wsPhotoForm.append('side', 'top');
    const attachRes = await fetch(`${handle.url}/api/workspaces/ws-ref-xiaobao-rk3566/photos`, {
      method: 'POST',
      body: wsPhotoForm,
    });
    assert.equal(attachRes.status, 201);
    const attached = (await attachRes.json()) as { photo: { id: string } };

    const recRes = await fetch(`${handle.url}/api/workspaces/ws-ref-xiaobao-rk3566/reconcile-photo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        photoId: attached.photo.id,
        vendorId: 'google',
        regionLabel: '主控+PMIC ROI',
        roiDataUrl: `data:image/png;base64,${TINY_PNG_BYTES.toString('base64')}`,
        lookupLcsc: true,
      }),
    });
    assert.equal(recRes.status, 202);
    const { jobId: recJobId } = (await recRes.json()) as { jobId: string };
    const recSse = await (await fetch(`${handle.url}/api/events/${recJobId}`)).text();
    assert.ok(recSse.includes('event: done'));
    const recDoneMatch = recSse.match(/event: done\ndata: (.+)\n/);
    assert.ok(recDoneMatch?.[1]);
    const recPayload = JSON.parse(recDoneMatch[1]) as {
      payload: {
        reconciliation: { matchedCount: number; totalExpected: number };
        scorecard: { overallGate: string; agentFixPrompt: string };
      };
    };
    assert.equal(recPayload.payload.reconciliation.matchedCount, 2);
    assert.ok(recPayload.payload.reconciliation.totalExpected >= 6);
    assert.equal(recPayload.payload.scorecard.overallGate, 'READY');
    assert.ok(recPayload.payload.scorecard.agentFixPrompt.includes('小宝 NAS RK3566'));

    // 6. Multi-Tile Auto-Scan SSE endpoint (/api/workspaces/:id/reconcile-tiles)
    const tileRes = await fetch(`${handle.url}/api/workspaces/ws-ref-xiaobao-rk3566/reconcile-tiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        photoId: attached.photo.id,
        vendorId: 'google',
        lookupLcsc: true,
        tiles: [
          { tileId: 'R1C1', normBox: [0, 0, 0.6, 1], dataUrl: `data:image/png;base64,${TINY_PNG_BYTES.toString('base64')}` },
          { tileId: 'R1C2', normBox: [0.4, 0, 1, 1], dataUrl: `data:image/png;base64,${TINY_PNG_BYTES.toString('base64')}` },
        ],
      }),
    });
    assert.equal(tileRes.status, 202);
    const { jobId: tileJobId } = (await tileRes.json()) as { jobId: string };
    const tileSse = await (await fetch(`${handle.url}/api/events/${tileJobId}`)).text();
    assert.ok(tileSse.includes('TILE_1_2'));
    assert.ok(tileSse.includes('TILE_2_2'));
    assert.ok(tileSse.includes('event: done'));
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('v1.0.0 pure multi-tile merge deduplicates border overlaps and 11-tool MCP eda_reconcile_photo works end-to-end', async () => {
  assert.equal(MCP_TOOLS.length, 11);
  const mapped = mapTileBboxToBoard([0.5, 0.5, 1.0, 1.0], [0, 0, 0.5, 0.5]);
  assert.deepEqual(mapped, [0.25, 0.25, 0.5, 0.5]);

  // Same RK3566 detected in overlap region of R1C1 and R1C2 -> deduplicated to higher confidence
  const merged = mergeMultiTileVisionAnalyses([
    {
      tileId: 'R1C1',
      tileNormBox: [0, 0, 0.6, 1],
      analysis: {
        boardIdentityGuess: '小宝 NAS RK3566',
        estimatedComplexity: '6L',
        detectedComponents: [
          { designatorGuess: 'U1', silkscreenMarking: 'RK3566', category: 'mcu_soc', packageGuess: 'BGA', confidence: 0.82, bboxNorm: [0.75, 0.4, 0.95, 0.6], notes: '' },
        ],
        suspectedDefects: [],
        powerAndInterfaces: ['GbE'],
        overallNotes: 'left',
      },
    },
    {
      tileId: 'R1C2',
      tileNormBox: [0.4, 0, 1, 1],
      analysis: {
        boardIdentityGuess: '小宝 NAS RK3566',
        estimatedComplexity: '6L',
        detectedComponents: [
          { designatorGuess: 'U1', silkscreenMarking: 'RK3566 2345A', category: 'mcu_soc', packageGuess: 'BGA', confidence: 0.96, bboxNorm: [0.08, 0.4, 0.28, 0.6], notes: '' },
          { designatorGuess: 'U2', silkscreenMarking: 'RK809-5', category: 'pmic_power', packageGuess: 'QFN', confidence: 0.91, bboxNorm: [0.5, 0.3, 0.7, 0.5], notes: '' },
        ],
        suspectedDefects: [],
        powerAndInterfaces: ['SATA', 'GbE'],
        overallNotes: 'right',
      },
    },
  ]);
  assert.equal(merged.detectedComponents.length, 2, 'Overlapping RK3566 detections across R1C1/R1C2 must deduplicate');
  assert.equal(merged.detectedComponents[0]!.confidence, 0.96);
  assert.deepEqual(merged.powerAndInterfaces.sort(), ['GbE', 'SATA']);

  // End-to-end MCP eda_reconcile_photo tool test
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-mcp-vision-'));
  try {
    const fakePhoto = path.join(tmpDir, 'pico2w.png');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(fakePhoto, TINY_PNG_BYTES);
    const mcpRes = await executeMcpTool(
      'eda_reconcile_photo',
      { photoPath: fakePhoto, contractId: 'pico-2w', vendorId: 'ollama', outDir: path.join(tmpDir, 'out') },
      {
        vlmInspector: async () => ({
          ok: true,
          vendorId: 'ollama',
          model: 'gemma4:26b',
          durationMs: 200,
          rawText: '{}',
          inputTokens: 300,
          outputTokens: 90,
          analysis: {
            boardIdentityGuess: 'Raspberry Pi Pico 2 W',
            estimatedComplexity: '2L',
            detectedComponents: [
              { designatorGuess: 'U1', silkscreenMarking: 'RP2350A', category: 'mcu_soc', packageGuess: 'QFN-60', confidence: 0.95, notes: '' },
            ],
            suspectedDefects: [],
            powerAndInterfaces: ['Micro-USB'],
            overallNotes: 'OK',
          },
        }),
        lcscSearchFn: async () => [],
      },
    );
    assert.ok(!mcpRes.isError);
    const parsed = JSON.parse(mcpRes.content[0]!.text) as {
      boardName: string;
      reconciliation: { matchedCount: number };
      scorecard: { overallGate: string };
    };
    assert.equal(parsed.boardName, 'Raspberry Pi Pico 2 W');
    assert.equal(parsed.reconciliation.matchedCount, 1);
    assert.equal(parsed.scorecard.overallGate, 'READY');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('v1.0.0 pure BOM-to-Vision reconciliation detects MATCHED, MISMATCH, UNVERIFIED, EXTRA and builds Unified Scorecard', () => {
  const rkContract = REFERENCE_BOARD_CONTRACTS.find((c) => c.id === 'ws-ref-xiaobao-rk3566')!;
  const report = reconcileBomWithVision(
    rkContract.expectedBom,
    {
      boardIdentityGuess: '小宝 NAS RK3566',
      estimatedComplexity: '6-layer',
      detectedComponents: [
        { designatorGuess: 'U1', silkscreenMarking: 'RK3566 2345A', category: 'mcu_soc', packageGuess: 'BGA', confidence: 0.97, notes: '' },
        { designatorGuess: 'U2', silkscreenMarking: 'WRONG_IC_999', category: 'pmic_power', packageGuess: 'QFN', confidence: 0.85, notes: '' },
        { designatorGuess: 'U99', silkscreenMarking: 'CH340C', category: 'interface_phy', packageGuess: 'SOP-16', confidence: 0.9, notes: 'Extra debug chip' },
      ],
      suspectedDefects: [
        { kind: 'solder_bridge', severity: 'error', locationLabel: 'U2 pin 4-5', rationale: 'Bridge observed' },
      ],
      powerAndInterfaces: ['GbE'],
      overallNotes: 'Test',
    },
    [],
  );
  assert.equal(report.matchedCount, 1);
  assert.equal(report.mismatchCount, 1);
  assert.equal(report.extraObservedCount, 1);
  assert.equal(report.unverifiedCount, rkContract.expectedBom.length - 2);

  const scorecard = computeUnifiedBoardScorecard({
    workspaceId: rkContract.id,
    boardName: rkContract.name,
    kind: 'real_board_contract',
    realBoardReconcile: report,
  });
  assert.equal(scorecard.overallGate, 'ACTION_REQUIRED');
  assert.ok(scorecard.blockingIssues.some((b) => b.includes('疑似错件=1')));
  assert.ok(scorecard.agentFixPrompt.includes('需要立即修复的阻塞项'));
});
