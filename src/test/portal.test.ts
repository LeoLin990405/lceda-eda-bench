import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { VendorLeaderboardRow } from '../eval/edd-metrics.js';
import {
  aggregateCalibrationSuites,
  aggregateCrossOsCalibration,
  parseCrossOsCalibrationJson,
  parseEddScorecardMarkdown,
  type CrossOsCalibrationRecord,
} from '../eval/scorecard-parser.js';
import { VENDOR_PRESETS } from '../providers/presets.js';
import { collectTrialEvidenceBundle } from '../report/collector.js';
import { renderHtmlLeaderboard } from '../report/html-editorial.js';
import { buildPortalSite } from '../report/portal-builder.js';
import {
  renderCalibrationPortalHtml,
  renderTaskCatalogHtml,
} from '../report/portal-pages.js';
import { PORTAL_THEME_SYNC_JS } from '../report/portal-styles.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeScorecardMd(suiteName: string, total: number, tp: number, tn: number): string {
  return `# EDD Evaluation Scorecard · ${suiteName}
- **Calibration Gate (INV-EDD-4)**: ✅ CALIBRATION READY
- **Total Labeled Trials**: ${total} (Decisive: ${total}, Inconclusive: 0, Infra Error: 0)
| True Positive (Fault Caught) | ${tp} | — |
| True Negative (Clean Passed) | ${tn} | — |
| False Positive (False Alarm) | 0 (**FPR 0%**) | 0% |
| False Negative (Missed Defect) | 0 (**FNR 0%**) | 0% |
| Precision / Recall | 100% / 100% | 100% / 100% |
| Latency P50 / P95 | 6100 ms / 7200 ms | — |`;
}

function makeCrossOsRecord(overrides: Partial<CrossOsCalibrationRecord> = {}): CrossOsCalibrationRecord {
  return {
    os: 'macOS',
    host: 'Apple Silicon M5',
    arch: 'arm64',
    nodeVersion: 'v22.14.0',
    cliVersion: 'lceda-pro v4.1.128',
    mode: 'HALF_OFFLINE',
    unitTestsPassed: 43,
    unitTestsTotal: 43,
    tasksVerified: 26,
    trialsTotal: 52,
    truePositive: 26,
    trueNegative: 26,
    falsePositive: 0,
    falseNegative: 0,
    fprPct: 0,
    fnrPct: 0,
    errorCount: 0,
    latencyP50Ms: 5800,
    latencyP95Ms: 8900,
    activeSessionsRemaining: 0,
    calibrationReady: true,
    scorecardFile: 'macos-26task-edd-scorecard.md',
    verifiedAt: '2026-12-25T03:00:00Z',
    ...overrides,
  };
}

test('P2-I pure scorecard-parser parses EDD scorecards and aggregates global FPR/FNR safely', () => {
  const sampleA = `# EDD Evaluation Scorecard · suite-alpha
- **Calibration Gate (INV-EDD-4)**: ✅ CALIBRATION READY
- **Total Labeled Trials**: 8 (Decisive: 8, Inconclusive: 0, Infra Error: 0)
| True Positive (Fault Caught) | 4 | — |
| True Negative (Clean Passed) | 4 | — |
| False Positive (False Alarm) | 0 (**FPR 0%**) | 0% |
| False Negative (Missed Defect) | 0 (**FNR 0%**) | 0% |
| Precision / Recall | 100% / 100% | 100% / 100% |
| Latency P50 / P95 | 6100 ms / 7200 ms | — |`;

  const sampleB = `# EDD Evaluation Scorecard · suite-beta
- **Calibration Gate (INV-EDD-4)**: ❌ NOT READY
- **Total Labeled Trials**: 6 (Decisive: 5, Inconclusive: 0, Infra Error: 1)
| True Positive (Fault Caught) | 2 | — |
| True Negative (Clean Passed) | 2 | — |
| False Positive (False Alarm) | 1 (**FPR 33.3%**) | 0% |
| False Negative (Missed Defect) | 0 (**FNR 0%**) | 0% |
| Precision / Recall | 66.7% / 100% | 100% / 100% |
| Latency P50 / P95 | 8000 ms / 9500 ms | — |`;

  assert.equal(parseEddScorecardMarkdown('invalid.md', '# Not an EDD scorecard'), null);

  const a = parseEddScorecardMarkdown('a.md', sampleA);
  const b = parseEddScorecardMarkdown('b.md', sampleB);
  assert.ok(a && b);
  assert.equal(a.calibrationReady, true);
  assert.equal(b.calibrationReady, false);
  assert.equal(b.errorCount, 1);

  const agg = aggregateCalibrationSuites([a, b]);
  assert.equal(agg.suiteCount, 2);
  assert.equal(agg.allCalibrationReady, false);
  assert.equal(agg.totalTrials, 14);
  assert.equal(agg.totalError, 1);
  assert.equal(agg.truePositive, 6);
  assert.equal(agg.trueNegative, 6);
  assert.equal(agg.falsePositive, 1);
  assert.equal(agg.globalFprPct, 14.3);
  assert.equal(agg.maxP95Ms, 9500);
});

test('Cross-OS parser validates JSON payloads, rejects malformed inputs, and aggregates 3-OS metrics', () => {
  const mac = makeCrossOsRecord({ os: ' macOS ', host: ' Apple Silicon M5 ' });
  const parsedMac = parseCrossOsCalibrationJson(JSON.stringify(mac));
  assert.ok(parsedMac);
  assert.equal(parsedMac.os, 'macOS');
  assert.equal(parsedMac.host, 'Apple Silicon M5');
  assert.equal(parsedMac.tasksVerified, 26);
  assert.equal(parsedMac.trialsTotal, 52);

  // Malformed / invalid JSON cases
  assert.equal(parseCrossOsCalibrationJson('{bad json'), null);
  assert.equal(parseCrossOsCalibrationJson('[]'), null);
  assert.equal(parseCrossOsCalibrationJson('null'), null);
  assert.equal(parseCrossOsCalibrationJson(JSON.stringify({ ...mac, os: '   ' })), null);
  assert.equal(parseCrossOsCalibrationJson(JSON.stringify({ ...mac, trialsTotal: -1 })), null);
  assert.equal(parseCrossOsCalibrationJson(JSON.stringify({ ...mac, calibrationReady: 'true' })), null);
  assert.equal(parseCrossOsCalibrationJson(JSON.stringify({ ...mac, scorecardFile: '' })), null);

  // Empty aggregate
  const emptyAgg = aggregateCrossOsCalibration([]);
  assert.deepEqual(emptyAgg, {
    osCount: 0,
    totalTrials: 0,
    totalTasksPerOs: 0,
    allReady: false,
    zeroLeakedSessions: false,
    globalFprPct: 0,
    globalFnrPct: 0,
  });

  // 3-OS healthy aggregate
  const linux = makeCrossOsRecord({
    os: 'Ubuntu Linux',
    host: 'Ubuntu 26.04 LTS · x86_64',
    arch: 'x64',
    scorecardFile: 'linux-26task-edd-scorecard.md',
  });
  const win = makeCrossOsRecord({
    os: 'Windows 11',
    host: 'Intel N305 · x86_64',
    arch: 'x64',
    cliVersion: 'lceda-pro.exe v4.1.128',
    scorecardFile: 'windows-26task-edd-scorecard.md',
  });
  const healthyAgg = aggregateCrossOsCalibration([parsedMac, linux, win]);
  assert.deepEqual(healthyAgg, {
    osCount: 3,
    totalTrials: 156,
    totalTasksPerOs: 26,
    allReady: true,
    zeroLeakedSessions: true,
    globalFprPct: 0,
    globalFnrPct: 0,
  });

  // Degraded OS record with FP, FN, and leaked session
  const degraded = makeCrossOsRecord({
    os: 'Windows 11',
    tasksVerified: 20,
    trialsTotal: 40,
    truePositive: 19,
    trueNegative: 19,
    falsePositive: 1,
    falseNegative: 1,
    fprPct: 5,
    fnrPct: 5,
    activeSessionsRemaining: 2,
    calibrationReady: false,
  });
  const mixedAgg = aggregateCrossOsCalibration([parsedMac, degraded]);
  assert.equal(mixedAgg.osCount, 2);
  assert.equal(mixedAgg.totalTrials, 92);
  assert.equal(mixedAgg.totalTasksPerOs, 20);
  assert.equal(mixedAgg.allReady, false);
  assert.equal(mixedAgg.zeroLeakedSessions, false);
  assert.equal(mixedAgg.globalFprPct, 2.2);
  assert.equal(mixedAgg.globalFnrPct, 2.2);
});

test('P2-I Portal v3 renders 26-task catalog, calibration dashboard + CLI builder, and escapes XSS', async () => {
  const xssTask = {
    ...TASK_REGISTRY[0]!,
    id: 'T1-xss-probe',
    title: 'XSS </script><img src=x onerror=alert(1)>',
  };
  const catalogHtml = renderTaskCatalogHtml([...TASK_REGISTRY, xssTask]);
  assert.ok(catalogHtml.includes('T9-multisheet-cross-page-power-break'));
  assert.ok(catalogHtml.includes('tasks.html'));
  assert.ok(catalogHtml.includes('calibration.html'));
  assert.ok(!catalogHtml.includes('</script><img'), 'Raw </script> injection must be escaped');

  const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-portal-'));
  try {
    const res = await buildPortalSite({
      reportsDir: path.join(REPO_ROOT, 'reports'),
      outDir: tmpOut,
    });
    assert.equal(res.taskCount, TASK_REGISTRY.length);
    assert.ok(res.suiteCount >= 5, `Expected >=5 EDD scorecards, got ${res.suiteCount}`);
    assert.ok(res.totalOracleTrials >= 48, `Expected >=48 oracle trials, got ${res.totalOracleTrials}`);
    assert.equal(res.allCalibrationReady, true);

    const tasksHtml = await readFile(res.tasksHtmlPath, 'utf8');
    const calHtml = await readFile(res.calibrationHtmlPath, 'utf8');
    assert.ok(tasksHtml.includes('#嘉立创EDA AI生态热身赛'));
    assert.ok(calHtml.includes('ALL READY'));
    assert.ok(calHtml.includes('hardware-pr-gate.yml'));
    assert.ok(calHtml.includes('p2c-multisheet-edd-scorecard.md'));

    // Test standalone renderer with XSS & URL-injection payloads in Cross-OS fields
    const xssRecords = [
      makeCrossOsRecord({
        os: 'macOS <script>alert(1)</script>',
        host: 'apple-silicon" onmouseover="alert(2)',
        arch: 'arm64<img src=x onerror=alert(3)>',
        cliVersion: 'v4.1.128<b>bold</b>',
        nodeVersion: 'v22\'single\'',
        mode: 'HALF_OFFLINE<svg onload=alert(4)>',
        scorecardFile: 'javascript:alert(5)',
        verifiedAt: '2026-12-25<script>',
      }),
      makeCrossOsRecord({
        os: 'Linux-tab',
        scorecardFile: 'java\tscript:alert(6)',
      }),
      makeCrossOsRecord({
        os: 'Linux-newline',
        scorecardFile: 'java\nscript:alert(7)',
      }),
      makeCrossOsRecord({
        os: 'Linux-ctrl',
        scorecardFile: '\u0001javascript:alert(8)',
      }),
      makeCrossOsRecord({
        os: 'Win-backslash',
        scorecardFile: '\\\\evil.com/phish.md',
      }),
    ];
    const xssCal = renderCalibrationPortalHtml(
      res.suites,
      TASK_REGISTRY,
      Object.values(VENDOR_PRESETS),
      xssRecords,
    );
    assert.ok(xssCal.includes('deepseek'));
    assert.ok(!xssCal.includes('<script>alert(1)</script>'), 'Raw <script> in OS field must be escaped');
    assert.ok(!xssCal.includes('" onmouseover="alert(2)'), 'Raw attribute breakout in host must be escaped');
    assert.ok(!xssCal.includes('<img src=x onerror=alert(3)>'), 'Raw <img> in arch must be escaped');
    assert.ok(!xssCal.includes('<svg onload=alert(4)>'), 'Raw <svg> in mode must be escaped');
    assert.ok(!xssCal.includes('href="javascript:alert(5)"'), 'javascript: scheme in scorecardFile href must be blocked');
    assert.ok(!xssCal.includes('href="java\tscript:alert(6)"'), 'Tab-obfuscated javascript: href must be blocked');
    assert.ok(!xssCal.includes('href="java\nscript:alert(7)"'), 'Newline-obfuscated javascript: href must be blocked');
    assert.ok(!xssCal.includes('href="\u0001javascript:alert(8)"'), 'Control-char-prefixed javascript: href must be blocked');
    assert.ok(!xssCal.includes('href="\\\\evil.com/phish.md"'), 'Backslash protocol-relative href must be blocked');
    const safeHrefCount = (xssCal.match(/href="#"/g) ?? []).length;
    assert.equal(safeHrefCount, 5, 'All 5 malicious scorecardFile hrefs must degrade to #');
    assert.ok(xssCal.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
  }
});

test('buildPortalSite loads reports/cross-os/*.json, renders 3-OS banner/cards, and prevents double-counting', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-cross-os-'));
  const reportsDir = path.join(tmpDir, 'reports');
  const crossOsDir = path.join(reportsDir, 'cross-os');
  const outDir = path.join(tmpDir, 'out');

  try {
    await mkdir(crossOsDir, { recursive: true });

    // 2 milestone scorecards (8 + 6 = 14 trials)
    await writeFile(path.join(reportsDir, 'edd-scorecard.md'), makeScorecardMd('milestone-base', 8, 4, 4), 'utf8');
    await writeFile(path.join(reportsDir, 'p2a-dfm-edd-scorecard.md'), makeScorecardMd('milestone-dfm', 6, 3, 3), 'utf8');

    // 3 full-suite OS scorecards (52 each = 156 trials) — must NOT be double-counted into milestone KPIs
    await writeFile(
      path.join(reportsDir, 'macos-26task-edd-scorecard.md'),
      makeScorecardMd('macos-26task', 52, 26, 26),
      'utf8',
    );
    await writeFile(
      path.join(reportsDir, 'linux-26task-edd-scorecard.md'),
      makeScorecardMd('linux-26task', 52, 26, 26),
      'utf8',
    );
    await writeFile(
      path.join(reportsDir, 'windows-26task-edd-scorecard.md'),
      makeScorecardMd('windows-26task', 52, 26, 26),
      'utf8',
    );
    // Extra custom-named OS scorecard referenced by JSON (also must not double-count if referenced)
    await writeFile(
      path.join(reportsDir, 'ubuntu-full-edd-scorecard.md'),
      makeScorecardMd('ubuntu-full', 52, 26, 26),
      'utf8',
    );

    // 3 valid cross-os JSONs + 1 malformed JSON (ignored safely)
    await writeFile(
      path.join(crossOsDir, 'windows-26task.json'),
      JSON.stringify(
        makeCrossOsRecord({
          os: 'Windows 11',
          host: 'Intel N305 · x86_64',
          arch: 'x64',
          nodeVersion: 'v22.11.0',
          cliVersion: 'lceda-pro.exe v4.1.128',
          latencyP50Ms: 12100,
          latencyP95Ms: 19400,
          scorecardFile: 'windows-26task-edd-scorecard.md',
        }),
      ),
      'utf8',
    );
    await writeFile(
      path.join(crossOsDir, 'ubuntu-26task.json'),
      JSON.stringify(
        makeCrossOsRecord({
          os: 'Ubuntu Linux',
          host: 'Ubuntu 26.04 LTS · x86_64',
          arch: 'x64',
          nodeVersion: 'v22.12.0',
          cliVersion: 'lceda-pro v4.1.128',
          latencyP50Ms: 7300,
          latencyP95Ms: 11200,
          scorecardFile: 'ubuntu-full-edd-scorecard.md',
        }),
      ),
      'utf8',
    );
    await writeFile(
      path.join(crossOsDir, 'macos-26task.json'),
      JSON.stringify(
        makeCrossOsRecord({
          os: 'macOS',
          host: 'Apple Silicon M5',
          arch: 'arm64',
          nodeVersion: 'v22.14.0',
          cliVersion: 'lceda-pro v4.1.128',
          latencyP50Ms: 5400,
          latencyP95Ms: 8800,
          scorecardFile: 'macos-26task-edd-scorecard.md',
        }),
      ),
      'utf8',
    );
    await writeFile(path.join(crossOsDir, 'corrupt.json'), '{not valid json', 'utf8');
    // Stray directory ending in .json must be skipped without aborting sibling JSON files
    await mkdir(path.join(crossOsDir, 'stray-dir.json'), { recursive: true });

    const res = await buildPortalSite({ reportsDir, outDir });
    // Anti-double-counting: only the 2 milestone suites (14 trials) counted in milestone KPIs
    assert.equal(res.suiteCount, 2);
    assert.equal(res.totalOracleTrials, 14);
    assert.deepEqual(
      res.suites.map((s) => s.filename),
      ['edd-scorecard.md', 'p2a-dfm-edd-scorecard.md'],
    );
    // Cross-OS 3-platform matrix counts
    assert.equal(res.crossOsCount, 3);
    assert.equal(res.crossOsTotalTrials, 156);
    // Canonical platform display ordering: macOS -> Ubuntu Linux -> Windows 11
    assert.deepEqual(
      res.crossOsRecords.map((r) => r.os),
      ['macOS', 'Ubuntu Linux', 'Windows 11'],
    );

    const calHtml = await readFile(res.calibrationHtmlPath, 'utf8');
    assert.ok(
      calHtml.includes('3 OS × 26 Tasks = 156/156 Oracle Trials · 0% FPR / 0% FNR · 0 Leaked Sessions'),
      'Expected aggregate 3-OS banner in calibration.html',
    );
    assert.ok(calHtml.includes('macOS'));
    assert.ok(calHtml.includes('Ubuntu Linux'));
    assert.ok(calHtml.includes('Windows 11'));
    assert.ok(calHtml.includes('lceda-pro.exe v4.1.128'));
    assert.ok(calHtml.includes('v22.14.0'));
    assert.ok(calHtml.includes('43/43'));
    assert.ok(calHtml.includes('12100ms / 19400ms'));
    assert.ok(calHtml.includes('href="macos-26task-edd-scorecard.md"'));
    assert.ok(calHtml.includes('href="ubuntu-full-edd-scorecard.md"'));
    assert.ok(calHtml.includes('href="windows-26task-edd-scorecard.md"'));

    // Also test graceful fallback + regex anti-double-counting when reports/cross-os is absent
    await rm(crossOsDir, { recursive: true, force: true });
    await rm(path.join(reportsDir, 'ubuntu-full-edd-scorecard.md'));
    const fallbackOut = path.join(tmpDir, 'out-fallback');
    const fallbackRes = await buildPortalSite({ reportsDir, outDir: fallbackOut });
    assert.equal(fallbackRes.suiteCount, 2, 'OS-prefixed scorecards must stay excluded even without cross-os/*.json');
    assert.equal(fallbackRes.totalOracleTrials, 14);
    assert.equal(fallbackRes.crossOsCount, 0);
    assert.equal(fallbackRes.crossOsTotalTrials, 0);

    const fallbackHtml = await readFile(fallbackRes.calibrationHtmlPath, 'utf8');
    assert.ok(fallbackHtml.includes('macOS arm64 (Apple Silicon)'), 'Expected static fallback matrix when cross-os JSONs absent');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

function extractExecutableInlineScripts(html: string): string[] {
  const scripts: string[] = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? '';
    if (/type\s*=\s*["']application\/json["']/i.test(attrs)) continue;
    const body = (m[2] ?? '').trim();
    if (body) scripts.push(body);
  }
  return scripts;
}

test('Portal inline <script> gate: every emitted script compiles via node:vm and themeToggle switches on first click under dark OS', () => {
  const sampleRows: VendorLeaderboardRow[] = Array.from({ length: 16 }, (_, i) => ({
    vendor: `Vendor${i + 1}`,
    model: `model-${i + 1}`,
    contextMode: i % 2 === 0 ? 'managed' : 'raw',
    agentKind: 'reference',
    trialsTotal: 4,
    trialsScored: 4,
    decisiveCount: 4,
    passCount: i < 10 ? 4 : 0,
    failCount: i < 10 ? 0 : 4,
    inconclusiveCount: 0,
    errorCount: 0,
    decisivePassRate: i < 10 ? 100 : 0,
    endToEndPassRate: i < 10 ? 100 : 0,
    verifiedPassRate: i < 10 ? 100 : 0,
    infraErrorRatePct: 0,
    abstentionRatePct: 0,
    avgScore: i < 10 ? 100 : 25,
    avgLatencyMs: 6000 + i * 500,
    latencyP50Ms: 6000,
    latencyP95Ms: 8000,
    totalTokens: 12000 + (i % 5) * 4000,
    totalUsd: 0.02,
    usdPerVerifiedPass: i < 10 ? 0.005 : null,
    tokensPerVerifiedPass: i < 10 ? 3000 : null,
    toolWastePct: 0,
    avgConstraintRetentionPct: 100,
    failureCounts: {},
  }));

  const pages: Array<[string, string]> = [
    ['index.html', renderHtmlLeaderboard(sampleRows, [])],
    ['tasks.html', renderTaskCatalogHtml(TASK_REGISTRY)],
    [
      'calibration.html',
      renderCalibrationPortalHtml([], TASK_REGISTRY, Object.values(VENDOR_PRESETS), [
        makeCrossOsRecord(),
      ]),
    ],
  ];

  for (const [pageName, html] of pages) {
    const scripts = extractExecutableInlineScripts(html);
    assert.ok(scripts.length >= 1, `Expected at least 1 inline script in ${pageName}`);
    for (let i = 0; i < scripts.length; i++) {
      assert.doesNotThrow(
        () => new vm.Script(scripts[i]!, { filename: `${pageName}#script-${i}` }),
        `Inline <script> #${i} in ${pageName} failed vm.Script syntax compilation`,
      );
    }
  }

  // Verify first-click #themeToggle switches dark OS -> light immediately in PORTAL_THEME_SYNC_JS
  let clickHandler: (() => void) | null = null;
  let dataTheme: string | null = null;
  const storage = new Map<string, string>();
  const ctx = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
    },
    window: {
      matchMedia: (q: string) => ({ matches: q.includes('dark') }),
    },
    document: {
      documentElement: {
        getAttribute: () => dataTheme,
        setAttribute: (_k: string, v: string) => {
          dataTheme = v;
        },
      },
      getElementById: (id: string) =>
        id === 'themeToggle'
          ? {
              addEventListener: (_ev: string, fn: () => void) => {
                clickHandler = fn;
              },
            }
          : null,
    },
  };
  vm.runInNewContext(PORTAL_THEME_SYNC_JS, ctx);
  assert.ok(clickHandler, 'Expected #themeToggle click listener to be attached');
  (clickHandler as () => void)();
  assert.equal(dataTheme, 'light', 'First click under prefers-color-scheme:dark must switch to light');
  assert.equal(storage.get('eda-bench-portal-theme'), 'light');
  (clickHandler as () => void)();
  assert.equal(dataTheme, 'dark', 'Second click must toggle back to dark');

  // Verify drawer narrow-viewport CSS guards + Pareto SVG zero label overlaps
  const lbHtml = pages[0]![1];
  assert.ok(lbHtml.includes('.drawer-body code { overflow-wrap: anywhere; word-break: break-all; }'));
  assert.ok(lbHtml.includes('#closeDrawerBtn { white-space: nowrap; flex-shrink: 0; }'));

  const boxes: Array<{ x1: number; y1: number; x2: number; y2: number; label: string }> = [];
  const textRe = /<text class="pareto-lbl" x="([\d.-]+)" y="([\d.-]+)" text-anchor="(start|end)"[^>]*>([^<]+)<\/text>/g;
  let tm: RegExpExecArray | null;
  while ((tm = textRe.exec(lbHtml)) !== null) {
    const x = Number.parseFloat(tm[1]!);
    const y = Number.parseFloat(tm[2]!);
    const anchor = tm[3]!;
    const label = tm[4]!;
    const estW = Math.max(36, label.length * 6.4 + 4);
    const box =
      anchor === 'start'
        ? { x1: x, y1: y - 10, x2: x + estW, y2: y + 2, label }
        : { x1: x - estW, y1: y - 10, x2: x, y2: y + 2, label };
    boxes.push(box);
  }
  assert.equal(boxes.length, 16, 'Expected 16 rendered Pareto vendor labels');
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlap = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
      assert.equal(overlap, false, `Pareto labels overlapped: "${a.label}" vs "${b.label}"`);
    }
  }
});

test('collectTrialEvidenceBundle prioritizes highest-frequency PNGs in pngPool regardless of walk order', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-pngpool-'));
  try {
    const rarePng = Buffer.from('PNG_RARE_SINGLE_TRIAL_PAYLOAD');
    const commonPng = Buffer.from('PNG_COMMON_SHARED_BOARD_PAYLOAD');

    const writeTrial = async (folder: string, runId: string, pngBytes: Buffer): Promise<void> => {
      const trialDir = path.join(tmpDir, folder);
      await mkdir(path.join(trialDir, 'judge', 'artifacts'), { recursive: true });
      await writeFile(path.join(trialDir, 'judge', 'artifacts', 'schematic.png'), pngBytes);
      await writeFile(
        path.join(trialDir, 'trial-summary.json'),
        JSON.stringify({
          runId,
          taskId: 'T6-pcb-power-trace-neckdown',
          vendor: 'deepseek',
          model: 'deepseek-chat',
          contextMode: 'managed',
          agentKind: 'byo',
          verdict: 'PASS',
          score: 100,
          failureMode: 'NONE',
          ledgerVerified: true,
          schematicPngRelPath: 'judge/artifacts/schematic.png',
          reproCommand: 'node dist/cli.js audit .',
          timestamp: '2026-12-25T00:00:00Z',
        }),
        'utf8',
      );
    };

    // Rare PNG sorts first alphabetically; common PNG appears across 3 later trials
    await writeTrial('a-rare-trial', 'run-rare', rarePng);
    await writeTrial('z-common-1', 'run-c1', commonPng);
    await writeTrial('z-common-2', 'run-c2', commonPng);
    await writeTrial('z-common-3', 'run-c3', commonPng);

    const bundle = await collectTrialEvidenceBundle(tmpDir, 1);
    assert.equal(Object.keys(bundle.pngPool).length, 1, 'Expected pngPool capped at maxUniquePngs=1');
    assert.equal(bundle.byRunId['run-rare']?.pngHash, undefined, 'Rare count-1 PNG should not evict count-3 PNG');
    assert.ok(bundle.byRunId['run-c1']?.pngHash, 'Common PNG must be embedded for run-c1');
    assert.equal(bundle.byRunId['run-c1']?.pngHash, bundle.byRunId['run-c2']?.pngHash);
    assert.equal(bundle.byRunId['run-c2']?.pngHash, bundle.byRunId['run-c3']?.pngHash);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
