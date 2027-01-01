import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { EdaDriverPort } from '../core/types.js';
import { startStudioServer } from '../studio/server.js';
import { renderStudioHtml } from '../studio/studio-ui.js';
import { getWorkspacesRevision, syncVerifyBoardToStudioWorkspace } from '../studio/workspace-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeMockStudioDriver(): EdaDriverPort {
  const mockNetlist = JSON.stringify({
    version: '2.0.0',
    projectId: 'studio-mock',
    components: {
      r1: {
        props: {
          Designator: 'R1',
          Value: '4.7kΩ',
          FootprintName: 'R0603',
          'Supplier Part': 'C23162',
          'JLCPCB Part Class': 'Basic Part',
          Description: '功率:100mW;',
        },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'VDD_3V3' },
          '2': { number: '2', name: '2', net: 'I2C_SDA' },
        },
      },
      c1: {
        props: {
          Designator: 'C1',
          Value: '100nF',
          FootprintName: 'C0603',
          'Supplier Part': 'C14663',
          'JLCPCB Part Class': 'Basic Part',
          Description: '额定电压:50V;温度系数:X7R;',
        },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'VDD_3V3' },
          '2': { number: '2', name: '2', net: 'GND' },
        },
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
          overlaps: { checkedCount: 2, sheetCount: 1, overlaps: [] },
          drcViolations: [],
          netlistText: mockNetlist,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7kΩ,C23162\n1,C1,100nF,C14663\n',
          pngBase64: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64').toString('base64'),
          exportErrors: {},
        } as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      const sid = 'studio-mock-sess';
      await hooks?.onOpen?.(sid);
      try {
        return await fn(sid);
      } finally {
        await hooks?.onClose?.(sid, true);
      }
    },
  };
}

test('v0.7.0 Studio UI inline <script> passes node:vm syntax compilation', () => {
  const html = renderStudioHtml();
  let scripts = 0;
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    scripts++;
    assert.doesNotThrow(() => new vm.Script(m[1] ?? ''), `Studio script #${scripts} failed to compile`);
  }
  assert.equal(scripts, 1);
  assert.ok(html.includes('EDA-Bench Studio'));
  assert.ok(html.includes('#嘉立创EDA AI生态热身赛'));
  assert.ok(html.includes('id="mode-kanban"'), 'Studio v4.0 must render the minimal Drop-to-AI view');
  assert.ok(html.includes('id="kbDropBar"'), 'Studio v4.0 must expose a zero-config Drop-to-AI bar');
  assert.ok(html.includes('<details class="kb-fold" id="kbDetailsFold">'), 'Studio v4.0 must keep secondary details folded by default');
  assert.ok(/id="mode-workspace"[^>]*class="[^"]*hidden/.test(html), 'Studio v4.0 must collapse the manual Engineering Toolbox by default');
});

test('v0.7.0 Studio HTTP + SSE server handles overview, SHA-256 decisions, live audit SSE, and blocks path traversal', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-studio-test-'));
  const runsDir = path.join(tmpDir, 'runs');
  const decisionsStorePath = path.join(tmpDir, 'decisions.jsonl');
  const handle = await startStudioServer({
    repoRoot: REPO_ROOT,
    workspaceDir: REPO_ROOT,
    runsDir,
    decisionsStorePath,
    port: 0,
    driver: makeMockStudioDriver(),
    cliVersionOverride: 'mock-4.1.128',
  });

  try {
    // 1. Root HTML + local Chart.js UMD asset
    const rootRes = await fetch(`${handle.url}/`);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.includes('EDA-Bench Studio'));
    assert.ok(rootHtml.includes('/assets/chart.umd.min.js'));
    const chartRes = await fetch(`${handle.url}/assets/chart.umd.min.js`);
    assert.equal(chartRes.status, 200);
    assert.ok((await chartRes.text()).length > 10000);

    // 2. Overview API
    const ovRes = await fetch(`${handle.url}/api/overview`);
    assert.equal(ovRes.status, 200);
    const ov = (await ovRes.json()) as {
      version: string;
      tasks: Array<{ id: string }>;
      projects: Array<{ eprj3Path: string }>;
      categoryStats: Array<{ category: string; count: number }>;
      crossOs: Array<{ os: string }>;
      cli: { ok: boolean };
    };
    assert.equal(ov.version, '1.0.0-rc1');
    assert.equal(ov.tasks.length, 60);
    assert.ok(ov.projects.length >= 7);
    assert.equal(ov.categoryStats.length, 10);
    assert.equal(ov.crossOs.length, 3);
    assert.equal(ov.cli.ok, true);

    // 3. Decision Ledger CRUD (append + list + supersede)
    const addRes = await fetch(`${handle.url}/api/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'DEC-STUDIO-1',
        target: 'R1',
        ruleKind: 'require_attr_pattern',
        key: 'Value',
        pattern: '4\\.7k',
        rationale: 'I2C Fast-Mode pullup',
        sourceQuote: 'Human: lock R1 at 4.7k',
      }),
    });
    assert.equal(addRes.status, 201);
    const addJson = (await addRes.json()) as { ok: boolean; snapshot: { ok: boolean; activeDecisions: unknown[] } };
    assert.equal(addJson.ok, true);
    assert.equal(addJson.snapshot.ok, true);
    assert.equal(addJson.snapshot.activeDecisions.length, 1);

    const supRes = await fetch(`${handle.url}/api/decisions/supersede`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'DEC-STUDIO-1' }),
    });
    assert.equal(supRes.status, 200);
    const supJson = (await supRes.json()) as { snapshot: { ok: boolean; activeDecisions: unknown[]; totalRecords: number } };
    assert.equal(supJson.snapshot.ok, true);
    assert.equal(supJson.snapshot.totalRecords, 2);
    assert.equal(supJson.snapshot.activeDecisions.length, 0);

    // 4. Live Audit job + SSE stream + static certificate retrieval
    const boardPath = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3');
    const auditRes = await fetch(`${handle.url}/api/audit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath: boardPath, includePcb: false }),
    });
    assert.equal(auditRes.status, 202);
    const { jobId } = (await auditRes.json()) as { jobId: string };
    assert.ok(jobId.startsWith('audit-'));

    const sseRes = await fetch(`${handle.url}/api/events/${jobId}`);
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('event: stage'));
    assert.ok(sseText.includes('event: done'));
    const doneMatch = sseText.match(/event: done\ndata: (.+)\n/);
    assert.ok(doneMatch?.[1]);
    const doneEvent = JSON.parse(doneMatch[1]) as { payload: { summary: { verdict: string }; certificateUrl: string } };
    assert.equal(doneEvent.payload.summary.verdict, 'PASS');

    const certRes = await fetch(`${handle.url}${doneEvent.payload.certificateUrl}`);
    assert.equal(certRes.status, 200);
    assert.ok((await certRes.text()).includes('EDA-Bench Audit Certificate'));

    // 4b. Hardware PR Diff endpoint (/api/diff-judge) + SSE stream
    const diffRes = await fetch(`${handle.url}/api/diff-judge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ basePath: boardPath, headPath: boardPath, includePcb: false }),
    });
    assert.equal(diffRes.status, 202);
    const { jobId: diffJobId } = (await diffRes.json()) as { jobId: string };
    const diffSse = await (await fetch(`${handle.url}/api/events/${diffJobId}`)).text();
    assert.ok(diffSse.includes('event: done'));
    assert.ok(diffSse.includes('PASS_UNCHANGED'));

    // 4c. Live LCSC BOM Check endpoint (/api/verify-bom offline) + SSE stream
    const bomRes = await fetch(`${handle.url}/api/verify-bom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath: boardPath, offline: true }),
    });
    assert.equal(bomRes.status, 202);
    const { jobId: bomJobId } = (await bomRes.json()) as { jobId: string };
    const bomSse = await (await fetch(`${handle.url}/api/events/${bomJobId}`)).text();
    assert.ok(bomSse.includes('event: done'));

    // 5. Security: block path traversal on /runs/* and out-of-workspace projectPath on /api/audit & /api/diff-judge
    const travRes = await fetch(`${handle.url}/runs/..%2F..%2Fpackage.json`);
    assert.equal(travRes.status, 403);
    const badAudit = await fetch(`${handle.url}/api/audit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath: '/etc/passwd' }),
    });
    assert.equal(badAudit.status, 403);
    const badDiff = await fetch(`${handle.url}/api/diff-judge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ basePath: '/etc/passwd', headPath: boardPath }),
    });
    assert.equal(badDiff.status, 403);
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('Studio v4.0 MCP live sync mirrors PCB SVGs into runs/, bumps /api/workspaces/revision, and updates scorecard', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-studio-v4-sync-'));
  const runsDir = path.join(tmpDir, 'runs');
  const extOutDir = path.join(tmpDir, 'external-mcp-out');
  const decisionsStorePath = path.join(tmpDir, 'decisions.jsonl');
  const handle = await startStudioServer({
    repoRoot: REPO_ROOT,
    workspaceDir: REPO_ROOT,
    runsDir,
    decisionsStorePath,
    port: 0,
    driver: makeMockStudioDriver(),
    cliVersionOverride: 'mock-4.1.148',
  });

  try {
    // 1. Trigger initial workspace seed & read initial revision
    const wsInitRes = await fetch(`${handle.url}/api/workspaces`);
    assert.equal(wsInitRes.status, 200);
    const rev1 = (await (await fetch(`${handle.url}/api/workspaces/revision`)).json()) as {
      revision: string;
      count: number;
    };
    assert.ok(rev1.count >= 7);

    // 2. Simulate an external AI Agent writing artifacts outside runsDir and syncing via MCP
    await mkdtemp(path.join(os.tmpdir(), 'eda-noop-')).then((p) => rm(p, { recursive: true, force: true }));
    const { mkdir } = await import('node:fs/promises');
    await mkdir(extOutDir, { recursive: true });
    const fakeTopSvg = path.join(extOutDir, 'pcb-top.svg');
    const fakeCertHtml = path.join(extOutDir, 'audit-certificate.html');
    await writeFile(fakeTopSvg, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>', 'utf8');
    await writeFile(fakeCertHtml, '<!doctype html><title>Audit Cert</title>', 'utf8');

    // Wait 15ms so mtimeMs visibly advances on all filesystems
    await new Promise((r) => setTimeout(r, 20));
    const board4L = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'USB_4Layer_Sensor_Hub.eprj3');
    const synced = await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: 'USB_4Layer_Sensor_Hub',
      projectPath: board4L,
      expectedBom: [{ designator: 'U1', value: 'CH340C', footprint: 'SOP-16', lcscCode: 'C84681', required: true }],
      designAuditDetail: {
        resolvedProjectPath: board4L,
        verdict: 'PASS',
        score: 98,
        componentCount: 12,
        netCount: 18,
        ledgerVerified: true,
        failingLayers: [],
        layers: [{ layer: 'L1', verdict: 'PASS', summary: 'Format OK' }],
        certificateHtmlPath: fakeCertHtml,
        topSvgPath: fakeTopSvg,
      },
    });
    assert.equal(synced.synced, true);

    const rev2 = await getWorkspacesRevision(runsDir);
    assert.notEqual(rev2.revision, rev1.revision);

    // 3. Verify Studio serves the mirrored SVG and reports score 98
    const wsAfter = (await (await fetch(`${handle.url}/api/workspaces`)).json()) as {
      workspaces: Array<{ workspace: { id: string; truth: { topSvgUrl?: string }; latestAudit?: { score: number } } }>;
    };
    const target = wsAfter.workspaces.find((w) => w.workspace.id === synced.workspaceId);
    assert.ok(target);
    assert.equal(target.workspace.latestAudit?.score, 98);
    assert.ok(target.workspace.truth.topSvgUrl?.includes('/runs/studio-workspaces/artifacts/'));
    const svgRes = await fetch(`${handle.url}${target.workspace.truth.topSvgUrl}`);
    assert.equal(svgRes.status, 200);
    assert.ok((await svgRes.text()).includes('<svg'));
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
