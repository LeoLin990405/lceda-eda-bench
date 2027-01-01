import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { Hono } from 'hono';
import {
  buildClientErrorExplainerJs,
  explainDiagnosticEntry,
  renderExplainedDiagnosticHtml,
} from '../core/error-explainer.js';
import { computeGerberDiffSummary, extractGerberScene } from '../core/gerber-primitives.js';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import type { JudgeReport } from '../core/types.js';
import { computeEddConfusionMetrics } from '../eval/edd-metrics.js';
import { parseEddScorecardMarkdown } from '../eval/scorecard-parser.js';
import { renderEddScorecardMarkdown } from '../eval/scorecard.js';
import { renderAuditCertificateHtml } from '../report/audit-certificate.js';
import { renderHardwareDiffHtml, renderHardwareDiffMarkdown } from '../report/diff-report.js';
import {
  renderGerberStackupWidget,
  renderGerberViewerWidget,
  renderStandaloneGerberViewerHtml,
} from '../report/gerber-viewer.js';
import { StudioJobBus } from '../studio/job-bus.js';
import { renderStudioHtml } from '../studio/studio-ui.js';
import { STUDIO_APP_JS } from '../studio/ui-app.js';
import { STUDIO_CSS } from '../studio/ui-styles.js';
import { buildStoredZip } from './test-helpers.js';

function parseSseFrames(text: string): Array<{ event: string; payload: Record<string, unknown> }> {
  const frames: Array<{ event: string; payload: Record<string, unknown> }> = [];
  for (const chunk of text.split(/\n\n+/)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const evLine = trimmed.split('\n').find((l) => l.startsWith('event: '));
    const dataLine = trimmed.split('\n').find((l) => l.startsWith('data: '));
    if (!evLine || !dataLine) continue;
    const parsed = JSON.parse(dataLine.slice('data: '.length)) as { payload: Record<string, unknown> };
    frames.push({ event: evLine.slice('event: '.length), payload: parsed.payload });
  }
  return frames;
}

function makeSampleReport(verdict: 'PASS' | 'FAIL' = 'FAIL', score = 60): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'w2-ui-stream-run',
    timestamp: '2027-01-01T00:00:00.000Z',
    taskId: null,
    projectPath: '/Users/example/private-workspace/board.eprj3',
    cliVersion: '4.1.148',
    verdict,
    score,
    totalDurationMs: 1234,
    layers: [
      { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'Validated 2 .esch2 files with 0 ERROR', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'Persist & canvas consistent; 8 components checked, 0 overlaps.', durationMs: 20, metrics: {}, findings: [] },
      {
        layer: 'L3_DRC',
        verdict,
        summary: verdict === 'PASS' ? '0 electrical DRC errors, 0 disallowed warnings' : 'DRC failed: SCH=0, PCB=2 error(s), ratlines=1.',
        durationMs: 30,
        metrics: { pcbDrcErrorCount: verdict === 'PASS' ? 0 : 2, pcbRatlineCount: verdict === 'PASS' ? 0 : 1 },
        findings:
          verdict === 'PASS'
            ? []
            : [
                {
                  severity: 'error',
                  code: 'PCB_DRC_ERROR',
                  location: 'U1_VERY_LONG_DESIGNATOR_NET_SEGMENT_IDENTIFIER',
                  message: 'Clearance violation between NET_SUPER_LONG_HIGH_SPEED_DIFFERENTIAL_PAIR_P and GND_SHIELD_PLANE',
                },
              ],
      },
      { layer: 'L4_TOPOLOGY_BOM', verdict: 'PASS', summary: 'All 4 topology/no-short/BOM assertions passed', durationMs: 40, metrics: {}, findings: [] },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'Evidence artifacts archived', durationMs: 50, metrics: {}, findings: [] },
    ],
    artifacts: {},
  };
}

function makeTinyGerberZip(): Buffer {
  const gko = '%FSLAX35Y35*%\n%MOMM*%\n%ADD10C,0.2*%\nG54D10*\nG01X0Y0D02*\nG01X4000000Y0D01*\nG01X4000000Y3000000D01*\nG01X0Y3000000D01*\nG01X0Y0D01*\nM02*';
  const gtl = '%FSLAX35Y35*%\n%MOMM*%\n%ADD10C,0.3*%\nG54D10*\nG01X500000Y500000D02*\nG01X2000000Y500000D01*\nM02*';
  const drl = 'M48\nMETRIC,LZ,0000.00000\nT01C0.30000\n%\nT01\nX10.000Y10.000\nM30';
  return buildStoredZip({ 'o.GKO': gko, 't.GTL': gtl, 'd.DRL': drl });
}

// ============================================================================
// BUG-AUD-37: StudioJobBus SSE mid-replay race & listener teardown
// ============================================================================

test('BUG-AUD-37: StudioJobBus delivers terminal done/error emitted mid-replay exactly once and cleans up listeners', async () => {
  // 1. Mid-replay `done` (exact audit.md / evidence.md repro)
  {
    const app = new Hono();
    const bus = new StudioJobBus();
    const job = bus.create('audit', 'audit');
    app.get('/events', (c) => bus.stream(c, job.id));

    bus.emit(job, 'stage', { step: 1 });
    const res = await app.request('/events');
    bus.emit(job, 'done', { ok: true });
    const sse = await res.text();

    const frames = parseSseFrames(sse);
    assert.deepEqual(
      frames.map((f) => f.event),
      ['stage', 'done'],
      'Mid-replay done event must never be dropped',
    );
    assert.equal(frames[0]!.payload.step, 1);
    assert.equal(frames[1]!.payload.ok, true);
    assert.equal(job.status, 'done');
    assert.equal(job.listeners.size, 0);
  }

  // 2. Multiple events + terminal `error` emitted mid-replay stay strictly ordered & deduplicated
  {
    const app = new Hono();
    const bus = new StudioJobBus();
    const job = bus.create('audit', 'audit');
    app.get('/events', (c) => bus.stream(c, job.id));

    bus.emit(job, 'stage', { seq: 0 });
    const res = await app.request('/events');
    bus.emit(job, 'stage', { seq: 1 });
    bus.emit(job, 'log', { seq: 2 });
    bus.emit(job, 'error', { seq: 3, message: 'boom' });
    const frames = parseSseFrames(await res.text());

    assert.deepEqual(
      frames.map((f) => [f.event, f.payload.seq]),
      [
        ['stage', 0],
        ['stage', 1],
        ['log', 2],
        ['error', 3],
      ],
    );
    assert.equal(job.status, 'error');
    assert.equal(job.listeners.size, 0);
  }

  // 3. Pre-completed job replays cleanly through terminal event with zero leaked listeners
  {
    const app = new Hono();
    const bus = new StudioJobBus();
    const job = bus.create('audit', 'audit');
    app.get('/events', (c) => bus.stream(c, job.id));

    bus.emit(job, 'stage', { step: 1 });
    bus.emit(job, 'done', { ok: true });
    const res = await app.request('/events');
    const frames = parseSseFrames(await res.text());

    assert.deepEqual(
      frames.map((f) => f.event),
      ['stage', 'done'],
    );
    assert.equal(job.listeners.size, 0);
  }

  // 4. Live events emitted AFTER replay completes + disconnect/reconnect cleans up listeners to 0
  {
    const app = new Hono();
    const bus = new StudioJobBus();
    const job = bus.create('audit', 'audit');
    app.get('/events', (c) => bus.stream(c, job.id));

    bus.emit(job, 'stage', { step: 1 });
    const firstRes = await app.request('/events');
    const reader = firstRes.body!.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);
    assert.ok(new TextDecoder().decode(firstChunk.value).includes('"step":1'));
    assert.equal(job.listeners.size, 1);

    // Client disconnects mid-job
    await reader.cancel();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(job.listeners.size, 0, 'Disconnected client must unsubscribe immediately');

    // Reconnect and receive subsequent live events + done
    const secondRes = await app.request('/events');
    const secondReader = secondRes.body!.getReader();
    const dec = new TextDecoder();
    let collected = '';
    const c1 = await secondReader.read();
    collected += dec.decode(c1.value);

    bus.emit(job, 'stage', { step: 2 });
    bus.emit(job, 'done', { ok: true });

    while (true) {
      const next = await secondReader.read();
      if (next.done) break;
      collected += dec.decode(next.value);
    }

    const frames = parseSseFrames(collected);
    assert.deepEqual(
      frames.map((f) => f.event),
      ['stage', 'stage', 'done'],
    );
    assert.equal(frames[0]!.payload.step, 1);
    assert.equal(frames[1]!.payload.step, 2);
    assert.equal(job.listeners.size, 0);
  }

  // 5. Request AbortSignal tears down listener cleanly
  {
    const app = new Hono();
    const bus = new StudioJobBus();
    const job = bus.create('audit', 'audit');
    app.get('/events', (c) => bus.stream(c, job.id));

    const ac = new AbortController();
    const res = await app.request('/events', { signal: ac.signal });
    assert.equal(job.listeners.size, 1);
    ac.abort();
    await res.body?.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(job.listeners.size, 0, 'AbortSignal must drop listener count to 0');
  }
});

// ============================================================================
// BUG-AUD-38: Verbatim rawLog preservation, zero dedup, detail label & order
// ============================================================================

test('BUG-AUD-38: error-explainer preserves verbatim rawLog without trim/duplication and renders action before explanation', () => {
  // Exact evidence.md repro case
  const reproInput = {
    code: 'PCB_DRC_ERROR',
    severity: 'error',
    location: 'U1',
    message: 'Probe failed',
    rawLog: '  Probe failed\n    at R1\n',
  };
  const ex = explainDiagnosticEntry(reproInput);
  assert.equal(ex.hasVerbatimRawLog, true);
  assert.equal(ex.rawLog, '  Probe failed\n    at R1\n');
  assert.ok(ex.rawDetail.includes('  Probe failed\n    at R1\n'), 'Verbatim indentation & trailing newline must remain intact');
  assert.equal((ex.rawDetail.match(/Probe failed/g) ?? []).length, 1, 'Message must not be duplicated before rawLog');

  const html = renderExplainedDiagnosticHtml(reproInput, 'zh');
  const posHead = html.indexOf('diag-head');
  const posAction = html.indexOf('diag-action');
  const posDesc = html.indexOf('diag-desc');
  const posFold = html.indexOf('raw-log-fold');
  assert.ok(posHead >= 0 && posAction > posHead && posDesc > posAction && posFold > posDesc, `Expected Head < Action < Desc < Fold, got ${posHead}, ${posAction}, ${posDesc}, ${posFold}`);
  assert.ok(html.includes('<details class="raw-log-fold"><summary>查看具体原始日志</summary>'));
  assert.ok(!html.includes('<details class="raw-log-fold" open'));
  assert.ok(html.includes('<pre class="raw-log-pre">  Probe failed\n    at R1\n</pre>'));

  // CRLF preservation + unknown code
  const crlfInput = {
    code: 'CUSTOM_UNKNOWN_TOOL_ERR',
    severity: 'warn',
    location: 'J2',
    message: 'Line A\nLine B',
    rawLog: '  Line A\r\nLine B\r\n    detail\r\n',
  };
  const exCrlf = explainDiagnosticEntry(crlfInput);
  assert.equal(exCrlf.hasVerbatimRawLog, true);
  assert.equal(exCrlf.rawLog, '  Line A\r\nLine B\r\n    detail\r\n');
  assert.equal((exCrlf.rawDetail.match(/Line A/g) ?? []).length, 1);

  // Without rawLog -> hasVerbatimRawLog=false and summary reads 诊断详情 / diagnostic detail
  const noRawInput = {
    code: 'PCB_DRC_ERROR',
    severity: 'error',
    location: 'U1',
    message: 'Probe failed',
  };
  const exNoRaw = explainDiagnosticEntry(noRawInput);
  assert.equal(exNoRaw.hasVerbatimRawLog, false);
  assert.equal(exNoRaw.rawLog, undefined);
  const zhNoRawHtml = renderExplainedDiagnosticHtml(noRawInput, 'zh');
  const enNoRawHtml = renderExplainedDiagnosticHtml(noRawInput, 'en');
  assert.ok(zhNoRawHtml.includes('<summary>查看诊断详情</summary>'));
  assert.ok(!zhNoRawHtml.includes('查看具体原始日志'));
  assert.ok(enNoRawHtml.includes('<summary>View diagnostic detail</summary>'));
  assert.ok(!enNoRawHtml.includes('View raw log'));

  // Client JS helper parity via node:vm
  const clientCtx: Record<string, unknown> = {};
  vm.createContext(clientCtx);
  vm.runInContext(buildClientErrorExplainerJs(), clientCtx);
  const clientExplain = clientCtx.__edaExplainDiag as (item: unknown, isEn: boolean) => {
    hasVerbatimRawLog: boolean;
    rawLog: string;
    raw: string;
  };
  const clientFold = clientCtx.__edaRenderDiagFold as (exObj: unknown, isEn: boolean) => string;

  const cRepro = clientExplain(reproInput, false);
  assert.equal(cRepro.hasVerbatimRawLog, true);
  assert.equal(cRepro.rawLog, '  Probe failed\n    at R1\n');
  assert.equal((cRepro.raw.match(/Probe failed/g) ?? []).length, 1);
  const cReproFold = clientFold(cRepro, false);
  assert.ok(cReproFold.includes('<summary>查看具体原始日志</summary>'));
  assert.ok(cReproFold.includes('<pre class="raw-log-pre">  Probe failed\n    at R1\n</pre>'));

  const cNoRaw = clientExplain(noRawInput, false);
  assert.equal(cNoRaw.hasVerbatimRawLog, false);
  assert.ok(clientFold(cNoRaw, false).includes('<summary>查看诊断详情</summary>'));
  assert.ok(clientFold(cNoRaw, true).includes('<summary>View diagnostic detail</summary>'));

  // Studio client JS renders diag-action BEFORE kb-item-desc and compiles cleanly
  assert.doesNotThrow(() => new vm.Script(STUDIO_APP_JS));
  const riskCardIdx = STUDIO_APP_JS.indexOf('kb-item-card');
  const riskSlice = STUDIO_APP_JS.slice(riskCardIdx, riskCardIdx + 600);
  assert.ok(riskSlice.indexOf('diag-action') > 0);
  assert.ok(riskSlice.indexOf('diag-action') < riskSlice.indexOf('kb-item-desc'));
});

// ============================================================================
// BUG-AUD-39: Zero horizontal overflow guards at 320px/375px/390px in diff & cert
// ============================================================================

test('BUG-AUD-39: diff-report and audit-certificate enforce responsive grids, wrapped headers, word-break, and scrollable tables', () => {
  const baseRep = makeSampleReport('PASS', 100);
  const headRep = makeSampleReport('FAIL', 60);
  const diff = computeHardwareDiff({
    baseLabel: 'Base_Long_Branch_Name_Without_Spaces_v1_0_0_rc1',
    headLabel: 'Head_Long_Branch_Name_Without_Spaces_v1_0_0_rc2',
    baseReport: baseRep,
    headReport: headRep,
  });

  const scene = extractGerberScene(makeTinyGerberZip());
  const gerberDiff = computeGerberDiffSummary(scene, scene);
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ/0AAAAASUVORK5CYII=';

  const diffHtml = renderHardwareDiffHtml(diff, {
    baseSourcePath: 'fixtures/base.eprj3',
    headSourcePath: 'fixtures/head.eprj3',
    baseLedgerHash: 'a'.repeat(64),
    headLedgerHash: 'b'.repeat(64),
    baseLedgerVerified: true,
    headLedgerVerified: true,
    basePngBase64: tinyPng,
    headPngBase64: tinyPng,
    baseGerberScene: scene,
    headGerberScene: scene,
    gerberDiffSummary: gerberDiff,
    reproCommand: 'node dist/cli.js diff-judge --base fixtures/base/VeryLongFilename.eprj3 --head fixtures/head/VeryLongFilename.eprj3',
  });

  const certHtml = renderAuditCertificateHtml({
    projectName: 'Super_Long_Project_Name_Without_Spaces_4Layer_USB_Sensor_Hub',
    sourceProjectPath: '/Users/example/private-dir/USB_4Layer_Sensor_Hub.eprj3',
    report: headRep,
    health: {
      componentCount: 1,
      netCount: 2,
      powerNets: ['VDD_3V3'],
      unconnectedPinCount: 0,
      danglingNets: [],
      missingPassiveValueDesignators: [],
      missingLcscDesignators: [],
      sameLcscConflicts: [],
      i2cPullupFindings: [],
      decoupledPowerRails: ['VDD_3V3'],
      undecoupledIcRails: [],
      bomRowCount: 1,
      components: [
        {
          designator: 'U1',
          value: 'STM32F405RGT6_VERY_LONG_PART_DESCRIPTOR',
          manufacturerPart: 'STM32F405RGT6TR',
          supplierPart: 'C15742',
          footprint: 'LQFP-64_10x10mm_P0.5mm',
          pinCount: 64,
          nets: ['VDD_3V3', 'I2C1_SDA_LONG_SIGNAL_NAME', 'I2C1_SCL_LONG_SIGNAL_NAME'],
        },
      ],
    },
    ledger: { ok: true, filePath: 'events.jsonl', eventCount: 5, headHash: 'f'.repeat(64) },
    gerberScene: scene,
    gerberStackup: {
      topSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
      bottomSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
      viewBox: [0, 0, 100, 100],
      layerCount: 2,
      identifiedLayers: [{ filename: 'o.GKO', side: 'all', type: 'outline' }],
    },
    pcbStackup: {
      copperLayerCount: 4,
      copperLayerIds: [1, 15, 16, 2],
      totalThicknessMm: 1.6,
      outerDielectricHeightMm: 0.2,
      outerDielectricEr: 4.4,
      outerCopperThicknessMm: 0.035,
      dielectricKnown: true,
      dielectricThicknessMm: 0.2,
      dielectricEr: 4.4,
      source: 'epcb2-4layer-jlc-default',
      layers: [
        {
          layerId: 1,
          layerName: 'TopLayer',
          layerType: 'SIGNAL',
          kind: 'copper',
          material: 'Copper',
          thicknessMm: 0.035,
          permittivity: 0,
          lossTangent: 0,
          zIndex: 0,
        },
      ],
    },
    fabSignOff: {
      profile: 'strict',
      passed: false,
      gateStatus: 'FAIL',
      jlcFreeProtoEligible: true,
      slotHoleCount: 0,
      dnpDesignators: ['R1'],
      dnpLeakedInPnp: ['R1'],
      findings: [],
      humanSignOffItems: [],
      checklist: [{ item: 'DNP Exclusion', status: 'FAIL', detail: 'R1 leaked into PnP CSV' }],
      summary: 'DNP R1 leaked into PnP',
    },
    reproCommand: 'node dist/cli.js audit --project /Users/example/private-dir/USB_4Layer_Sensor_Hub.eprj3 --out /Users/example/private-out',
  });

  for (const [label, html] of [
    ['diff-report.html', diffHtml],
    ['audit-certificate.html', certHtml],
  ] as const) {
    assert.ok(!html.includes('minmax(320px'), `${label} must not use fixed minmax(320px, 1fr)`);
    assert.ok(!html.includes('minmax(360px'), `${label} must not use fixed minmax(360px, 1fr)`);
    assert.ok(html.includes('minmax(min(100%'), `${label} must clamp grid tracks with min(100%, ...)`);
    assert.ok(/flex-wrap:\s*wrap/.test(html), `${label} must allow header/flex containers to wrap`);
    assert.ok(/overflow-wrap:\s*anywhere/.test(html), `${label} must wrap long unbroken strings`);
    assert.ok(html.includes('.table-wrap'), `${label} must define .table-wrap scroll container`);

    const totalTables = (html.match(/<table\b/g) ?? []).length;
    const wrappedTables = (html.match(/<div class="table-wrap">\s*<table\b/g) ?? []).length;
    assert.ok(totalTables > 0, `${label} should render at least one table`);
    assert.equal(wrappedTables, totalTables, `${label}: every <table> (${totalTables}) must be wrapped in .table-wrap (found ${wrappedTables})`);
  }

  // Confirm Track 6 BUG-AUD-01/23 guarantees in audit-certificate.ts remain intact
  assert.ok(!certHtml.includes('/Users/example/private-dir'));
  assert.ok(!certHtml.includes('/Users/example/private-out'));
  assert.ok(certHtml.includes('FAIL'));
});

// ============================================================================
// BUG-AUD-47: Bilingual aria-label localization in Studio Kanban
// ============================================================================

test('BUG-AUD-47: Studio localizes aria-label on kbBoardSelect, mode-kanban, kbAgentSelect, and kbSkillSelect across ZH <-> EN', () => {
  const html = renderStudioHtml();
  const requiredControls: Array<[string, string]> = [
    ['kbBoardSelect', 'ariaBoardSelect'],
    ['mode-kanban', 'ariaKanbanPanel'],
    ['kbAgentSelect', 'ariaAgentSelect'],
    ['kbSkillSelect', 'ariaSkillSelect'],
  ];

  for (const [id, key] of requiredControls) {
    const tagRe = new RegExp(`<[^>]+id="${id}"[^>]*>`);
    const tag = html.match(tagRe)?.[0];
    assert.ok(tag, `Expected element with id="${id}" in renderStudioHtml()`);
    assert.ok(tag.includes(`data-i18n-aria="${key}"`), `Expected data-i18n-aria="${key}" on #${id}`);
  }

  // Preserve required STUDIO_CSS guard
  assert.ok(STUDIO_CSS.includes('.kb-info-box { padding: 10px 12px; overflow-x: hidden; }'));

  // Run STUDIO_APP_JS's i18n dictionary and applyStudioLang behavior in a minimal vm sandbox
  const i18nMatch = STUDIO_APP_JS.match(/var STUDIO_I18N = (\{[\s\S]*?\n  \});/);
  const applyMatch = STUDIO_APP_JS.match(/function applyStudioLang\(lang\) \{[\s\S]*?\n  \}/);
  assert.ok(i18nMatch && applyMatch, 'Expected STUDIO_I18N and applyStudioLang in STUDIO_APP_JS');

  interface FakeEl {
    id: string;
    attrs: Record<string, string>;
    textContent: string;
    getAttribute(name: string): string | null;
    setAttribute(name: string, val: string): void;
  }
  const makeEl = (id: string, ariaKey: string, initialAria: string): FakeEl => ({
    id,
    attrs: { 'data-i18n-aria': ariaKey, 'aria-label': initialAria },
    textContent: '',
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    },
    setAttribute(name: string, val: string) {
      this.attrs[name] = val;
    },
  });

  const els = [
    makeEl('kbBoardSelect', 'ariaBoardSelect', '切换板卡'),
    makeEl('mode-kanban', 'ariaKanbanPanel', 'AI 硬件极简看板'),
    makeEl('kbAgentSelect', 'ariaAgentSelect', '选择本机原生 Agent'),
    makeEl('kbSkillSelect', 'ariaSkillSelect', '选择伴生 Skill'),
  ];

  const storage = new Map<string, string>();
  const ctx: Record<string, unknown> = {
    state: { lang: 'zh' },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    $: () => null,
    document: {
      documentElement: {
        lang: 'zh-CN',
        attrs: {} as Record<string, string>,
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
        },
      },
      querySelectorAll(sel: string) {
        if (sel === '[data-i18n-aria]') return els;
        return [];
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${i18nMatch[0]}\n${applyMatch[0]}`, ctx);
  const applyStudioLang = ctx.applyStudioLang as (lang: string) => void;

  // Switch ZH -> EN
  applyStudioLang('en');
  for (const el of els) {
    const aria = el.getAttribute('aria-label') ?? '';
    assert.ok(aria.length > 0, `EN aria-label missing on ${el.id}`);
    assert.ok(!/[\u4e00-\u9fff]/.test(aria), `EN aria-label on ${el.id} must not contain CJK: "${aria}"`);
  }

  // Switch EN -> ZH
  applyStudioLang('zh');
  for (const el of els) {
    const aria = el.getAttribute('aria-label') ?? '';
    assert.ok(/[\u4e00-\u9fff]/.test(aria), `ZH aria-label on ${el.id} must restore Chinese: "${aria}"`);
  }
});

// ============================================================================
// BUG-AUD-48: Precision Paper visual system, zero emoji chrome, scorecard parity
// ============================================================================

test('BUG-AUD-48: diff-report, gerber-viewer, and scorecard use JLCEDA Precision Paper without emoji while parser stays backward-compatible', () => {
  const bannedEmoji = /[✅❌⚠️🔥🟢🔴🟠⛔📍]/u;

  // 1. Hardware Diff Markdown + HTML
  const basePass = makeSampleReport('PASS', 100);
  const headFail = makeSampleReport('FAIL', 60);
  const verdicts = [
    computeHardwareDiff({ baseLabel: 'a', headLabel: 'b', baseReport: basePass, headReport: headFail, immutableDesignators: ['U1'] }),
    computeHardwareDiff({ baseLabel: 'a', headLabel: 'b', baseReport: headFail, headReport: basePass }),
    computeHardwareDiff({ baseLabel: 'a', headLabel: 'b', baseReport: basePass, headReport: basePass }),
  ];

  for (const d of verdicts) {
    const md = renderHardwareDiffMarkdown(d);
    assert.equal(bannedEmoji.test(md), false, `Diff markdown (${d.gateVerdict}) must not contain banned emoji`);
    const html = renderHardwareDiffHtml(d, {
      baseSourcePath: 'a.eprj3',
      headSourcePath: 'b.eprj3',
      baseLedgerHash: 'a'.repeat(64),
      headLedgerHash: 'b'.repeat(64),
      baseLedgerVerified: true,
      headLedgerVerified: true,
      reproCommand: 'node dist/cli.js diff-judge',
    });
    assert.equal(bannedEmoji.test(html), false, `Diff HTML (${d.gateVerdict}) must not contain banned emoji`);
    assert.ok(!html.includes('#F5F4EF'), 'Diff HTML must not use legacy #F5F4EF background');
    assert.ok(!html.includes('#C96442'), 'Diff HTML must not use legacy #C96442 accent');
    assert.ok(!html.includes('Georgia'), 'Diff HTML must not use Georgia serif');
    assert.ok(html.includes('#F7F8FA') && html.includes('#FFFFFF') && html.includes('#1871FF'));
  }

  // 2. Gerber Viewer widget + standalone HTML
  const scene = extractGerberScene(makeTinyGerberZip());
  const markers = [
    {
      id: 'm1',
      layer: 'L3_DRC' as const,
      severity: 'error' as const,
      code: 'PCB_DRC_ERROR',
      message: 'Clearance failure',
      designator: 'U1',
      xMm: 10,
      yMm: 10,
    },
  ];
  const widgetHtml = renderGerberViewerWidget({ widgetId: 'w', scene, markers });
  const standaloneHtml = renderStandaloneGerberViewerHtml('Test Board', scene, markers);
  const stackupWidget = renderGerberStackupWidget({
    topSvg: '<svg></svg>',
    bottomSvg: '<svg></svg>',
    viewBox: [0, 0, 100, 100],
    layerCount: 2,
    identifiedLayers: [{ filename: 'o.GKO', side: 'all', type: 'outline' }],
  });

  assert.equal(bannedEmoji.test(widgetHtml), false, 'Gerber viewer widget must not contain emoji chrome');
  assert.equal(bannedEmoji.test(standaloneHtml), false, 'Standalone Gerber viewer HTML must not contain emoji chrome');
  assert.ok(!standaloneHtml.includes('#FAF9F5') && !standaloneHtml.includes('#D97757') && !standaloneHtml.includes('Georgia'));
  assert.ok(standaloneHtml.includes('#F7F8FA') && standaloneHtml.includes('#1871FF'));
  assert.ok(!stackupWidget.includes('minmax(320px'));

  // 3. EDD Scorecard emits clean CALIBRATION READY / NOT READY with zero emoji
  const readyMetrics = computeEddConfusionMetrics([
    { taskId: 'T1', expectedVerdict: 'PASS', actualVerdict: 'PASS', durationMs: 100 },
    { taskId: 'T1', expectedVerdict: 'FAIL', actualVerdict: 'FAIL', durationMs: 120 },
  ]);
  const notReadyMetrics = computeEddConfusionMetrics([
    { taskId: 'T1', expectedVerdict: 'PASS', actualVerdict: 'FAIL', durationMs: 100 },
    { taskId: 'T1', expectedVerdict: 'FAIL', actualVerdict: 'FAIL', durationMs: 120 },
  ]);

  const cleanReadyMd = renderEddScorecardMarkdown('clean-ready', readyMetrics);
  const cleanNotReadyMd = renderEddScorecardMarkdown('clean-not-ready', notReadyMetrics);
  assert.equal(bannedEmoji.test(cleanReadyMd), false);
  assert.equal(bannedEmoji.test(cleanNotReadyMd), false);
  assert.ok(cleanReadyMd.includes('CALIBRATION READY'));
  assert.ok(cleanNotReadyMd.includes('NOT READY'));

  // 4. Parser supports BOTH new clean scorecards and legacy emoji scorecards
  const parsedCleanReady = parseEddScorecardMarkdown('clean-ready.md', cleanReadyMd);
  const parsedCleanNotReady = parseEddScorecardMarkdown('clean-not-ready.md', cleanNotReadyMd);
  assert.equal(parsedCleanReady?.calibrationReady, true);
  assert.equal(parsedCleanNotReady?.calibrationReady, false);

  const legacyReadyMd = cleanReadyMd.replace('CALIBRATION READY', '✅ CALIBRATION READY');
  const legacyNotCalMd = cleanNotReadyMd.replace('NOT READY', '❌ NOT CALIBRATED');
  const legacyNotReadyMd = cleanNotReadyMd.replace('NOT READY', '❌ NOT READY');
  assert.equal(parseEddScorecardMarkdown('legacy-ready.md', legacyReadyMd)?.calibrationReady, true);
  assert.equal(parseEddScorecardMarkdown('legacy-not-cal.md', legacyNotCalMd)?.calibrationReady, false);
  assert.equal(parseEddScorecardMarkdown('legacy-not-ready.md', legacyNotReadyMd)?.calibrationReady, false);
});
