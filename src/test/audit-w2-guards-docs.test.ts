import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface SyncDocMetricsModule {
  MANDATORY_CONTEST_TAG: string;
  DEFAULT_CHECK_FILES: string[];
  HISTORICAL_CHECK_FILES: string[];
  COMPETITION_TAG_FILES: string[];
  stripEmbeddedDataUris: (text: string) => string;
  stripHistoricalBaselineBlocks: (text: string) => { stripped: string; blockCount: number; balanced: boolean };
  buildPrivateLeakRules: (denylistEnv?: string) => Array<{ label: string; re: RegExp }>;
  collectCanonicalMetrics: () => Promise<Record<string, number>>;
  checkDocText: (
    docLabel: string,
    text: string,
    metrics: Record<string, number>,
    options?: { requireContestTag?: boolean; historical?: boolean; privateDenylist?: string },
  ) => string[];
}

async function loadSyncMetricsModule(): Promise<SyncDocMetricsModule> {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'sync-doc-metrics.mjs')).href;
  return (await import(modUrl)) as SyncDocMetricsModule;
}

function parseSpec01Registry(markdown: string): Map<string, string[]> {
  const start = markdown.indexOf('## 2. Canonical Module & Export Registry');
  assert.ok(start >= 0);
  const end = markdown.indexOf('\n## ', start + 1);
  const body = end >= 0 ? markdown.slice(start, end) : markdown.slice(start);
  const map = new Map<string, string[]>();
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('| `src/')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const mod = cells[0]!.match(/^`(src\/[^`]+\.ts)`$/)?.[1];
    if (!mod) continue;
    const syms = [...cells[1]!.matchAll(/`([A-Za-z0-9_$]+)`/g)].map((m) => m[1]!);
    map.set(mod, syms);
  }
  return map;
}

function diffContractMaps(
  specMap: Map<string, string[]>,
  expectedMap: Map<string, string[]>,
): {
  specOnlyModules: string[];
  expectedOnlyModules: string[];
  symbolMismatches: Array<{ mod: string; missingInExpected: string[]; extraInExpected: string[] }>;
} {
  const specOnlyModules = [...specMap.keys()].filter((k) => !expectedMap.has(k)).sort();
  const expectedOnlyModules = [...expectedMap.keys()].filter((k) => !specMap.has(k)).sort();
  const symbolMismatches: Array<{ mod: string; missingInExpected: string[]; extraInExpected: string[] }> = [];
  for (const [mod, specSyms] of specMap.entries()) {
    const expSyms = expectedMap.get(mod);
    if (!expSyms) continue;
    const missingInExpected = specSyms.filter((s) => !expSyms.includes(s)).sort();
    const extraInExpected = expSyms.filter((s) => !specSyms.includes(s)).sort();
    if (missingInExpected.length > 0 || extraInExpected.length > 0) {
      symbolMismatches.push({ mod, missingInExpected, extraInExpected });
    }
  }
  return { specOnlyModules, expectedOnlyModules, symbolMismatches };
}

test('BUG-AUD-40: SPEC-01 Section 2 covers new modules and bidirectional contract diff detects additions, deletions, and renames', async () => {
  const specText = await readFile(path.join(REPO_ROOT, 'docs', 'specs', 'SPEC-01-modular-architecture.md'), 'utf8');
  const sddTestText = await readFile(path.join(REPO_ROOT, 'src', 'test', 'sdd-architecture.test.ts'), 'utf8');
  const specMap = parseSpec01Registry(specText);

  // Guard must actually read SPEC-01 from disk
  assert.ok(sddTestText.includes('SPEC-01-modular-architecture.md'));
  assert.ok(sddTestText.includes('parseSpec01ModuleTable'));

  // Key recently added modules MUST be documented in SPEC-01 Section 2
  for (const requiredMod of [
    'src/core/error-catalog.ts',
    'src/core/error-explainer.ts',
    'src/core/power-tree.ts',
    'src/core/fab-verify.ts',
    'src/core/skill-eval.ts',
    'src/core/agent-distribution.ts',
    'src/core/mna-solver.ts',
    'src/core/native-agents.ts',
    'src/core/gerber-scene.ts',
    'src/core/pcb-copper-graph.ts',
    'src/runners/closure-collector.ts',
    'src/eval/skill-ab-parser.ts',
    'src/eval/real-world-parser.ts',
  ]) {
    assert.ok(specMap.has(requiredMod), `SPEC-01 missing canonical module ${requiredMod}`);
  }
  assert.ok(
    specMap.get('src/core/kicad-bridge.ts')?.includes('normalizeConvertedEsch2'),
    'SPEC-01 kicad-bridge.ts must include normalizeConvertedEsch2',
  );

  // Synthetic mutation tests: adding, deleting, or renaming a module/symbol MUST be flagged
  const baseline = new Map<string, string[]>([
    ['src/core/verdict.ts', ['aggregateVerdict', 'computeDeterministicScore']],
  ]);
  const addedMod = new Map(baseline);
  addedMod.set('src/core/undocumented-new.ts', ['foo']);
  assert.deepEqual(diffContractMaps(baseline, addedMod).expectedOnlyModules, ['src/core/undocumented-new.ts']);

  const deletedMod = new Map<string, string[]>();
  assert.deepEqual(diffContractMaps(baseline, deletedMod).specOnlyModules, ['src/core/verdict.ts']);

  const renamedSym = new Map<string, string[]>([
    ['src/core/verdict.ts', ['aggregateVerdict', 'computeScoreRenamed']],
  ]);
  const renameDiff = diffContractMaps(baseline, renamedSym);
  assert.equal(renameDiff.symbolMismatches.length, 1);
  assert.deepEqual(renameDiff.symbolMismatches[0]!.missingInExpected, ['computeDeterministicScore']);
  assert.deepEqual(renameDiff.symbolMismatches[0]!.extraInExpected, ['computeScoreRenamed']);
});

test('BUG-AUD-42: waitForEvent clears timeout handles on normal completion AND rejects cleanly on timeout', async () => {
  const watchTestSrc = await readFile(path.join(REPO_ROOT, 'src', 'test', 'day1-live-watch.test.ts'), 'utf8');
  assert.ok(watchTestSrc.includes('clearTimeout('), 'day1-live-watch.test.ts must clear timeout handles');
  assert.ok(watchTestSrc.includes('finally'), 'day1-live-watch.test.ts must clear timeout in finally');

  async function waitWithCleanup<T>(promise: Promise<T>, timeoutMs: number, msg: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_r, reject) => {
          timer = setTimeout(() => reject(new Error(msg)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const getTimeoutCount = () => {
    const fn = (process as unknown as { getActiveResourcesInfo?: () => string[] }).getActiveResourcesInfo;
    return typeof fn === 'function' ? fn().filter((r) => r === 'Timeout').length : null;
  };

  const before = getTimeoutCount();
  const started = Date.now();
  const val = await waitWithCleanup(Promise.resolve('fast-ok'), 15_000, 'should not time out');
  assert.equal(val, 'fast-ok');
  assert.ok(Date.now() - started < 500, 'Fast completion must not stall');
  const after = getTimeoutCount();
  if (before !== null && after !== null) {
    assert.equal(after, before, 'No dangling Timeout handle may remain after waitWithCleanup resolves');
  }

  // Timeout path also rejects cleanly and releases timer handle
  await assert.rejects(
    () => waitWithCleanup(new Promise<void>(() => {}), 25, 'EXPECTED_TIMEOUT'),
    /EXPECTED_TIMEOUT/,
  );
  const afterTimeout = getTimeoutCount();
  if (before !== null && afterTimeout !== null) {
    assert.equal(afterTimeout, before, 'No dangling Timeout handle may remain after waitWithCleanup times out');
  }
});

test('BUG-AUD-43: sync-doc-metrics checks all current release docs, historical notice, contest hashtag, and every stale metric class', async () => {
  const mod = await loadSyncMetricsModule();
  const metrics = await mod.collectCanonicalMetrics();

  // Default check list MUST cover all 10 current release docs + historical demo script (total 11 docs)
  for (const doc of [
    'README.md',
    'docs/JUDGES_GUIDE.md',
    'AGENTS.md',
    'docs/ACCEPTANCE.md',
    'docs/ARCHITECTURE.md',
    'docs/BENCHMARK_COMPARISON.md',
    'docs/COMPETITION_AUDIT.md',
    'docs/CROSS_PLATFORM_REPORT.md',
    'docs/DUAL_MCP_SYNERGY.md',
    'docs/FORMAL_VERIFICATION.md',
  ]) {
    assert.ok(mod.DEFAULT_CHECK_FILES.includes(doc), `DEFAULT_CHECK_FILES missing ${doc}`);
  }
  assert.ok(mod.HISTORICAL_CHECK_FILES.includes('docs/DEMO_VIDEO_SCRIPT.md'));

  // CLI default --check --json must pass on clean repo and report all 11 docs
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'sync-doc-metrics.mjs');
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--check', '--json'], { cwd: REPO_ROOT });
  const cliResult = JSON.parse(stdout) as { ok: boolean; checkedFiles: string[]; errors: string[] };
  assert.equal(cliResult.ok, true, `Expected clean repo check to pass, got: ${cliResult.errors.join('; ')}`);
  assert.equal(cliResult.checkedFiles.length, 11);

  // Every metric category must fail when drifted
  const driftCases: Array<[string, string, RegExp]> = [
    ['tasksCount-zh', `${mod.MANDATORY_CONTEST_TAG}\n共有 40 道基准任务`, /stale tasksCount/],
    ['tasksCount-en', `${mod.MANDATORY_CONTEST_TAG}\nacross all 7 real boards & 12 tasks`, /stale tasksCount/],
    ['boardsCount-zh', `${mod.MANDATORY_CONTEST_TAG}\n5 块真实 .eprj3 板`, /stale boardsCount/],
    ['boardsCount-en', `${mod.MANDATORY_CONTEST_TAG}\nacross all 3 real boards & 60 tasks`, /stale boardsCount/],
    ['mcpToolsCount', `${mod.MANDATORY_CONTEST_TAG}\n支持 11 MCP Tools`, /stale mcpToolsCount/],
    ['mcpTuple', `${mod.MANDATORY_CONTEST_TAG}\n14 Tools + 4 Resources + 4 Prompts`, /stale mcpCapabilities/],
    ['mcpCompact', `${mod.MANDATORY_CONTEST_TAG}\nMCP 14T+4R+4P`, /stale mcpCapabilities/],
    ['dualMcpTools', `${mod.MANDATORY_CONTEST_TAG}\nDual-MCP 共 17 工具`, /stale dualMcpToolsCount/],
    ['formalTheorems', `${mod.MANDATORY_CONTEST_TAG}\nLean 4 5 定理`, /stale formalTheoremsCount/],
    ['realWorldBoards', `${mod.MANDATORY_CONTEST_TAG}\n3 块真实 MIT 多层板`, /stale realWorldBoardsCount/],
    ['crossOsTrials', `${mod.MANDATORY_CONTEST_TAG}\n三端实机 300/300 全量校准`, /stale crossOsTrialsCount/],
  ];

  for (const [label, sample, expectedErr] of driftCases) {
    const errs = mod.checkDocText('docs/BENCHMARK_COMPARISON.md', sample, metrics);
    assert.ok(
      errs.some((e) => expectedErr.test(e)),
      `Drift case "${label}" must fail with ${expectedErr}, got: ${JSON.stringify(errs)}`,
    );
  }

  // Missing mandatory competition hashtag must fail on competition docs
  const missingTagErrs = mod.checkDocText('docs/COMPETITION_AUDIT.md', '60 道基准任务 · 24 Tools + 4 Resources + 6 Prompts', metrics);
  assert.ok(missingTagErrs.some((e) => e.includes('missing mandatory competition hashtag')));

  // BUG-R2-11: Historical baseline document strips ONLY <!-- HISTORICAL_BASELINE_START -->...<!-- HISTORICAL_BASELINE_END -->;
  // stale "current" metrics outside those markers MUST still be caught, while v0.8 baseline text inside markers is preserved.
  const demoText = await readFile(path.join(REPO_ROOT, 'docs', 'DEMO_VIDEO_SCRIPT.md'), 'utf8');
  const histParse = mod.stripHistoricalBaselineBlocks(demoText);
  assert.equal(histParse.balanced, true, 'DEMO_VIDEO_SCRIPT.md historical baseline markers must be balanced');
  assert.equal(histParse.blockCount, 1, 'DEMO_VIDEO_SCRIPT.md must contain exactly 1 historical baseline block');
  assert.deepEqual(mod.checkDocText('docs/DEMO_VIDEO_SCRIPT.md', demoText, metrics), []);

  const driftedCurrentDemo = demoText.replace('24 MCP Tools', '18 MCP Tools');
  const driftedCurrentErrs = mod.checkDocText('docs/DEMO_VIDEO_SCRIPT.md', driftedCurrentDemo, metrics);
  assert.ok(
    driftedCurrentErrs.some((e) => /stale mcpToolsCount/.test(e)),
    `Stale current capability count outside HISTORICAL_BASELINE markers must fail, got: ${JSON.stringify(driftedCurrentErrs)}`,
  );

  const unbalancedDemo = demoText.replace('<!-- HISTORICAL_BASELINE_END -->', '');
  const unbalancedErrs = mod.checkDocText('docs/DEMO_VIDEO_SCRIPT.md', unbalancedDemo, metrics);
  assert.ok(
    unbalancedErrs.some((e) => e.includes('unbalanced')),
    `Unbalanced HISTORICAL_BASELINE markers must fail, got: ${JSON.stringify(unbalancedErrs)}`,
  );

  const strippedDemo = demoText
    .replace(/<!--\s*eda-bench:historical-baseline[^>]*-->/gi, '')
    .replace(/历史基线声明/g, '说明');
  const strippedErrs = mod.checkDocText('docs/DEMO_VIDEO_SCRIPT.md', strippedDemo, metrics);
  assert.ok(strippedErrs.some((e) => e.includes('historical baseline document')));
});

test('BUG-AUD-44: privacy guard has zero real personal paths in rules/tests, supports EDA_BENCH_PRIVATE_DENYLIST, and avoids base64 image false positives', async () => {
  const mod = await loadSyncMetricsModule();
  const metrics = await mod.collectCanonicalMetrics();

  // Rules script and test files themselves MUST contain zero personal home paths or private Tailscale domains
  const genericRules = mod.buildPrivateLeakRules('');
  for (const rel of [
    'scripts/sync-doc-metrics.mjs',
    'src/test/day1-live-watch.test.ts',
    'src/test/fab-verify.test.ts',
    'AGENTS.md',
    'README.md',
    'docs/JUDGES_GUIDE.md',
    'docs/ARCHITECTURE.md',
    'docs/BENCHMARK_COMPARISON.md',
    'docs/COMPETITION_AUDIT.md',
    'docs/CROSS_PLATFORM_REPORT.md',
    'docs/DUAL_MCP_SYNERGY.md',
    'docs/DEMO_VIDEO_SCRIPT.md',
  ]) {
    const raw = await readFile(path.join(REPO_ROOT, rel), 'utf8');
    const clean = mod.stripEmbeddedDataUris(raw);
    for (const rule of genericRules) {
      const matches = [...clean.matchAll(rule.re)].map((m) => m[0]);
      assert.deepEqual(matches, [], `${rel} matched privacy rule "${rule.label}": ${matches.join(', ')}`);
    }
  }

  // Synthetic home paths (macOS, Linux, Windows) and Tailscale domains must be caught
  const macSample = ['', 'Users', 'demo-person', 'proj'].join('/');
  const linuxSample = ['', 'home', 'demo-person', 'proj'].join('/');
  const winSample = ['C:', 'Users', 'demo-person', 'proj'].join('\\');
  const tsSample = 'node-demo.tail12ab34.ts.net';

  for (const [sample, expectedLabel] of [
    [macSample, 'macOS personal home path'],
    [linuxSample, 'Linux personal home path'],
    [winSample, 'Windows personal home path'],
    [tsSample, 'private Tailscale hostname'],
  ] as const) {
    const errs = mod.checkDocText('synthetic.md', `Text containing ${sample}\n`, metrics, {
      requireContestTag: false,
    });
    assert.ok(
      errs.some((e) => e.includes(expectedLabel)),
      `Expected privacy check to catch "${sample}" as ${expectedLabel}, got: ${JSON.stringify(errs)}`,
    );
  }

  // Synthetic local EDA_BENCH_PRIVATE_DENYLIST token caught in prose, IGNORED inside embedded base64 data:image URI
  const synthToken = 'SYNTHPRIVATEHOST99';
  const b64SafeDoc = `<img src="data:image/png;base64,AAAA${synthToken}BBBB==" alt="preview" />\n`;
  assert.deepEqual(
    mod.checkDocText('report.html', b64SafeDoc, metrics, {
      requireContestTag: false,
      privateDenylist: synthToken,
    }),
    [],
    'Embedded base64 image payload must not trigger false-positive privacy errors',
  );

  // End-to-end CLI invocation with EDA_BENCH_PRIVATE_DENYLIST env var catches prose leak
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-aud44-denylist-'));
  try {
    const leakedDoc = path.join(tmpDir, 'leak.md');
    await writeFile(leakedDoc, `Deployed on ${synthToken} cluster\n`, 'utf8');
    let failed = false;
    try {
      await execFileAsync(
        process.execPath,
        [path.join(REPO_ROOT, 'scripts', 'sync-doc-metrics.mjs'), '--check', '--files', leakedDoc],
        {
          cwd: REPO_ROOT,
          env: { ...process.env, EDA_BENCH_PRIVATE_DENYLIST: `${synthToken},OTHER_SYNTH_TOKEN` },
        },
      );
    } catch (err) {
      failed = true;
      const e = err as { code?: number; stderr?: string };
      assert.equal(e.code, 1);
      assert.ok((e.stderr ?? '').includes('local private denylist token'));
    }
    assert.equal(failed, true, 'Expected CLI --check to fail on EDA_BENCH_PRIVATE_DENYLIST match');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('BUG-AUD-49: package-lock.json root version and dependency declarations stay synced with package.json', async () => {
  const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const lock = JSON.parse(await readFile(path.join(REPO_ROOT, 'package-lock.json'), 'utf8')) as {
    name: string;
    version: string;
    packages?: Record<
      string,
      {
        name?: string;
        version?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }
    >;
  };

  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version, 'package-lock.json root version must match package.json');
  assert.equal(lock.packages?.['']?.version, pkg.version, 'package-lock.json packages[""].version must match package.json');
  assert.deepEqual(lock.packages?.['']?.dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages?.['']?.devDependencies, pkg.devDependencies);
});
