#!/usr/bin/env node
/**
 * Pure Node ESM CI metric computation & documentation consistency checker.
 * Zero third-party dependencies.
 *
 * Usage:
 *   node scripts/sync-doc-metrics.mjs [--json] [--check] [--files a.md,b.md]
 *
 * Optional environment variable:
 *   EDA_BENCH_PRIVATE_DENYLIST=token1,token2   Comma-separated local private tokens to block
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const MANDATORY_CONTEST_TAG = '#嘉立创EDA AI生态热身赛';

export const DEFAULT_CHECK_FILES = [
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
];

export const HISTORICAL_CHECK_FILES = ['docs/DEMO_VIDEO_SCRIPT.md'];

export const HISTORICAL_BASELINE_START_MARKER = '<!-- HISTORICAL_BASELINE_START -->';
export const HISTORICAL_BASELINE_END_MARKER = '<!-- HISTORICAL_BASELINE_END -->';

export const COMPETITION_TAG_FILES = [
  'README.md',
  'docs/JUDGES_GUIDE.md',
  'docs/ACCEPTANCE.md',
  'docs/BENCHMARK_COMPARISON.md',
  'docs/COMPETITION_AUDIT.md',
  'docs/CROSS_PLATFORM_REPORT.md',
  'docs/DUAL_MCP_SYNERGY.md',
  'docs/FORMAL_VERIFICATION.md',
  'docs/DEMO_VIDEO_SCRIPT.md',
];

const OFFICIAL_LCEDA_MCP_TOOLS_COUNT = 3;

function normalizeRelLabel(docLabel) {
  const normalized = path.isAbsolute(docLabel)
    ? path.relative(REPO_ROOT, docLabel)
    : docLabel;
  return normalized.replace(/\\/g, '/').replace(/^\.\//, '');
}

function escapeRegex(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripEmbeddedDataUris(text) {
  return text.replace(/data:[a-zA-Z0-9/+.-]+;base64,[A-Za-z0-9+/=\s]+/g, 'data:embedded;base64,REDACTED');
}

export function stripHistoricalBaselineBlocks(text) {
  const startRe = /<!--\s*HISTORICAL_BASELINE_START\s*-->/g;
  const endRe = /<!--\s*HISTORICAL_BASELINE_END\s*-->/g;
  const starts = [...text.matchAll(startRe)];
  const ends = [...text.matchAll(endRe)];
  const balanced =
    starts.length === ends.length &&
    starts.every((s, idx) => s.index < ends[idx].index && (idx === 0 || ends[idx - 1].index < s.index));
  const stripped = text.replace(
    /<!--\s*HISTORICAL_BASELINE_START\s*-->[\s\S]*?<!--\s*HISTORICAL_BASELINE_END\s*-->/g,
    '',
  );
  return { stripped, blockCount: starts.length, balanced };
}

export function buildPrivateLeakRules(denylistEnv = process.env.EDA_BENCH_PRIVATE_DENYLIST) {
  const rules = [
    { label: 'macOS personal home path', re: /\/Users\/[A-Za-z0-9._-]+\//g },
    { label: 'Linux personal home path', re: /\/home\/[A-Za-z0-9._-]+\//g },
    { label: 'Windows personal home path', re: /C:\\Users\\[A-Za-z0-9._-]+\\/gi },
    { label: 'private Tailscale hostname', re: /\b[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net\b/gi },
  ];

  if (typeof denylistEnv === 'string' && denylistEnv.trim()) {
    const tokens = denylistEnv
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const escaped = escapeRegex(token);
      const needsWordBoundary = /^[A-Za-z0-9_]/.test(token) && /[A-Za-z0-9_]$/.test(token);
      const pattern = needsWordBoundary ? `\\b${escaped}\\b` : escaped;
      rules.push({
        label: 'local private denylist token',
        re: new RegExp(pattern, 'gi'),
      });
    }
  }
  return rules;
}

async function countTasksFromSource() {
  const boardsDir = path.join(REPO_ROOT, 'src', 'tasks', 'boards');
  const boardFiles = (await readdir(boardsDir)).filter((f) => f.endsWith('.ts')).map((f) => path.join(boardsDir, f));
  const candidates = [...boardFiles, path.join(REPO_ROOT, 'src', 'tasks', 't10-ecosystem-tasks.ts')];
  let total = 0;
  for (const file of candidates) {
    const src = await readFile(file, 'utf8');
    const matches = src.match(/^\s+id:\s*['"]T\d+/gm);
    total += matches ? matches.length : 0;
  }
  return total;
}

async function computeTasksCount() {
  try {
    const modUrl = pathToFileURL(path.join(REPO_ROOT, 'dist', 'tasks', 'registry.js')).href;
    const mod = await import(modUrl);
    if (Array.isArray(mod.TASK_REGISTRY) && mod.TASK_REGISTRY.length > 0) {
      return mod.TASK_REGISTRY.length;
    }
  } catch {
    // Fallback to source scan when dist/ has not been compiled yet.
  }
  return countTasksFromSource();
}

async function computeBoardsCount() {
  const entries = await readdir(path.join(REPO_ROOT, 'fixtures'), { withFileTypes: true });
  return entries.filter((e) => e.isDirectory() && e.name.startsWith('board-')).length;
}

async function computeMcpCounts() {
  try {
    const toolsMod = await import(pathToFileURL(path.join(REPO_ROOT, 'dist', 'mcp', 'tools.js')).href);
    const rpMod = await import(pathToFileURL(path.join(REPO_ROOT, 'dist', 'mcp', 'resources-prompts.js')).href);
    if (Array.isArray(toolsMod.MCP_TOOLS)) {
      return {
        mcpToolsCount: toolsMod.MCP_TOOLS.length,
        mcpResourcesCount: Array.isArray(rpMod.MCP_RESOURCES) ? rpMod.MCP_RESOURCES.length : 0,
        mcpPromptsCount: Array.isArray(rpMod.MCP_PROMPTS) ? rpMod.MCP_PROMPTS.length : 0,
      };
    }
  } catch {
    // Fallback to source regex scan when dist/ is absent.
  }
  const toolsSrc = await readFile(path.join(REPO_ROOT, 'src', 'mcp', 'tools.ts'), 'utf8');
  const toolBlock = toolsSrc.slice(toolsSrc.indexOf('export const MCP_TOOLS'), toolsSrc.indexOf('export async function executeMcpTool'));
  const mcpToolsCount = (toolBlock.match(/name:\s*'eda_[a-z0-9_]+'/g) ?? []).length;

  const rpSrc = await readFile(path.join(REPO_ROOT, 'src', 'mcp', 'resources-prompts.ts'), 'utf8');
  const resBlock = rpSrc.slice(rpSrc.indexOf('export const MCP_RESOURCES'), rpSrc.indexOf('export const MCP_PROMPTS'));
  const promptBlock = rpSrc.slice(rpSrc.indexOf('export const MCP_PROMPTS'), rpSrc.indexOf('export async function readMcpResource'));
  const mcpResourcesCount = (resBlock.match(/uri:\s*'eda-bench:\/\//g) ?? []).length;
  const mcpPromptsCount = (promptBlock.match(/^\s+name:\s*'[a-z0-9-]+'/gm) ?? []).length;
  return { mcpToolsCount, mcpResourcesCount, mcpPromptsCount };
}

async function readJson(relPath) {
  return JSON.parse(await readFile(path.join(REPO_ROOT, relPath), 'utf8'));
}

async function countLeanTheoremsFallback() {
  try {
    const leanSrc = await readFile(path.join(REPO_ROOT, 'formal', 'lean', 'EdaBenchFormal', 'JudgeAxioms.lean'), 'utf8');
    return (leanSrc.match(/^\s*theorem\s+[A-Za-z0-9_]+/gm) ?? []).length;
  } catch {
    return 0;
  }
}

export async function collectCanonicalMetrics() {
  const [tasksCount, boardsCount, mcpCounts, formalCert, realWorld, leanFallbackCount] = await Promise.all([
    computeTasksCount(),
    computeBoardsCount(),
    computeMcpCounts(),
    readJson('reports/formal-verification-certificate.json'),
    readJson('reports/real-world-stress.json'),
    countLeanTheoremsFallback(),
  ]);

  const crossOsDir = path.join(REPO_ROOT, 'reports', 'cross-os');
  const crossOsFiles = (await readdir(crossOsDir)).filter((f) => f.endsWith('.json')).sort();
  let crossOsTrialsCount = 0;
  for (const f of crossOsFiles) {
    const rec = JSON.parse(await readFile(path.join(crossOsDir, f), 'utf8'));
    crossOsTrialsCount += Number(rec.trialsTotal ?? 0);
  }

  const certTheorems = Number(formalCert.summary?.leanTheoremsProved ?? 0);
  return {
    tasksCount,
    boardsCount,
    mcpToolsCount: mcpCounts.mcpToolsCount,
    mcpResourcesCount: mcpCounts.mcpResourcesCount,
    mcpPromptsCount: mcpCounts.mcpPromptsCount,
    dualMcpToolsCount: mcpCounts.mcpToolsCount + OFFICIAL_LCEDA_MCP_TOOLS_COUNT,
    formalTheoremsCount: certTheorems > 0 ? certTheorems : leanFallbackCount,
    formalZ3ProofsCount: Number(formalCert.summary?.z3ProofsProved ?? 0),
    formalHypothesisSuitesCount: Number(formalCert.summary?.hypothesisSuitesPassed ?? 0),
    formalEnginesPassed: Number(formalCert.summary?.enginesPassed ?? 0),
    formalBugsFixedCount: Number(formalCert.summary?.realBugsCaughtAndFixed ?? 0),
    crossOsPlatformsCount: crossOsFiles.length,
    crossOsTrialsCount,
    realWorldBoardsCount: Number(realWorld.summary?.boardsTested ?? 0),
    realWorldRawL1Errors: Number(realWorld.summary?.totalRawUpstreamL1Errors ?? 0),
    realWorldHardenedL1Errors: Number(realWorld.summary?.totalV1HardenedL1Errors ?? 0),
  };
}

export function checkDocText(docLabel, text, metrics, options = {}) {
  const errors = [];
  const relLabel = normalizeRelLabel(docLabel);
  const requireContestTag = options.requireContestTag ?? COMPETITION_TAG_FILES.includes(relLabel);
  const isHistorical = options.historical ?? HISTORICAL_CHECK_FILES.includes(relLabel);

  // 1. Privacy & personal-path hygiene (strip embedded base64 data URIs first to prevent image false positives)
  const sanitizedText = stripEmbeddedDataUris(text);
  const leakRules = buildPrivateLeakRules(options.privateDenylist);
  for (const rule of leakRules) {
    const matches = [...sanitizedText.matchAll(rule.re)];
    for (const m of matches) {
      errors.push(`${docLabel}: forbidden ${rule.label} detected -> "${m[0]}"`);
    }
  }

  // 2. Mandatory competition hashtag check on competition deliverables
  if (requireContestTag && !text.includes(MANDATORY_CONTEST_TAG)) {
    errors.push(`${docLabel}: missing mandatory competition hashtag "${MANDATORY_CONTEST_TAG}"`);
  }

  // 3. Historical documents (e.g., recorded v0.8 demo video script) must carry explicit version & date baseline notice
  //    AND wrap ONLY the historical baseline snapshot inside <!-- HISTORICAL_BASELINE_START --> ... <!-- HISTORICAL_BASELINE_END -->.
  //    Never skip the whole file: any stale "current" capability metric outside historical markers MUST still be caught!
  const histExtract = stripHistoricalBaselineBlocks(text);
  if (!histExtract.balanced) {
    errors.push(
      `${docLabel}: unbalanced ${HISTORICAL_BASELINE_START_MARKER} / ${HISTORICAL_BASELINE_END_MARKER} markers`,
    );
  }
  if (isHistorical) {
    const hasBaselineTag = /<!--\s*eda-bench:historical-baseline\s+version=v\d+\.\d+(?:\.\d+)?\s+date=202\d-\d{2}-\d{2}\s*-->/i.test(text);
    const hasVisibleNotice = /(?:历史基线声明|Historical Baseline Notice)/i.test(text);
    if (!hasBaselineTag || !hasVisibleNotice) {
      errors.push(
        `${docLabel}: historical baseline document must include both an explicit baseline metadata comment (version + date) and visible historical notice`,
      );
    }
    if (histExtract.blockCount === 0) {
      errors.push(
        `${docLabel}: historical baseline document must wrap its historical section in ${HISTORICAL_BASELINE_START_MARKER} ... ${HISTORICAL_BASELINE_END_MARKER}`,
      );
    }
  }

  const metricText = histExtract.stripped;
  const checkNumericPattern = (label, re, expected) => {
    for (const m of metricText.matchAll(re)) {
      const found = Number.parseInt(m[1], 10);
      if (Number.isFinite(found) && found !== expected) {
        errors.push(`${docLabel}: stale ${label} "${m[0].trim()}" (found ${found}, canonical=${expected})`);
      }
    }
  };

  checkNumericPattern('tasksCount', /(\d+)\s*(?:道分级|道基准|道真实|题基准|道实机校准任务|-Task\b)/g, metrics.tasksCount);
  checkNumericPattern('tasksCount (× N 题)', /×\s*(\d+)\s*题/g, metrics.tasksCount);
  checkNumericPattern('tasksCount (English boards & tasks)', /\ball\s+\d+\s+real\s+boards\s*&\s*(\d+)\s+tasks\b/gi, metrics.tasksCount);
  checkNumericPattern('tasksCount (N tasks / M boards)', /\b(\d+)\s*tasks?\s*\/\s*\d+\s*boards?\b/gi, metrics.tasksCount);

  checkNumericPattern('boardsCount', /(\d+)\s*块真实[^。\n]{0,20}?\.eprj3/g, metrics.boardsCount);
  checkNumericPattern('boardsCount (English real boards)', /\ball\s+(\d+)\s+real\s+boards\b/gi, metrics.boardsCount);
  checkNumericPattern('boardsCount (N tasks / M boards)', /\b\d+\s*tasks?\s*\/\s*(\d+)\s*boards?\b/gi, metrics.boardsCount);

  checkNumericPattern('mcpToolsCount', /(\d+)\s*(?:MCP\s*Tools|个原生\s*Tools|个?工具\s*`?eda-bench mcp`?)/gi, metrics.mcpToolsCount);

  const checkMcpTriple = (label, re) => {
    for (const m of metricText.matchAll(re)) {
      const tools = Number.parseInt(m[1], 10);
      const resources = Number.parseInt(m[2], 10);
      const prompts = Number.parseInt(m[3], 10);
      if (
        tools !== metrics.mcpToolsCount ||
        resources !== metrics.mcpResourcesCount ||
        prompts !== metrics.mcpPromptsCount
      ) {
        errors.push(
          `${docLabel}: stale ${label} "${m[0].trim()}" (found ${tools}/${resources}/${prompts}, canonical=${metrics.mcpToolsCount}/${metrics.mcpResourcesCount}/${metrics.mcpPromptsCount})`,
        );
      }
    }
  };
  checkMcpTriple(
    'mcpCapabilities',
    /(\d+)\s*(?:MCP\s*)?Tools\s*[+/]\s*(\d+)\s*Resources(?:\s*\([^)]*\))?\s*[+/]\s*(\d+)\s*Prompts/gi,
  );
  checkMcpTriple('mcpCapabilities (compact)', /\b(\d+)T\+(\d+)R\+(\d+)P\b/g);

  const expectedDualTools = metrics.dualMcpToolsCount ?? metrics.mcpToolsCount + OFFICIAL_LCEDA_MCP_TOOLS_COUNT;
  checkNumericPattern('dualMcpToolsCount', /Dual-MCP\s*(?:共|合计|总计)?\s*\(?(\d+)\s*(?:个)?(?:工具|Tools)\)?/gi, expectedDualTools);
  checkNumericPattern('dualMcpToolsCount', /(\d+)\s*(?:个)?工具(?:(?:零|0)\s*冲突)?\s*(?:双\s*MCP|Dual-MCP)/gi, expectedDualTools);

  checkNumericPattern('formalTheoremsCount', /Lean\s*4[^\n]{0,200}?(\d+)\s*(?:条)?(?:定理|theorems?)/gi, metrics.formalTheoremsCount);
  if (Number.isFinite(metrics.formalZ3ProofsCount) && metrics.formalZ3ProofsCount > 0) {
    checkNumericPattern('formalZ3ProofsCount', /Z3(?:\s*SMT)?\s*[·(（:\s]*(\d+)\s*(?:\/\d+)?\s*(?:条|个)?(?:SMT\s*)?(?:定理|证明|proofs?)/gi, metrics.formalZ3ProofsCount);
  }
  if (Number.isFinite(metrics.formalHypothesisSuitesCount) && metrics.formalHypothesisSuitesCount > 0) {
    checkNumericPattern('formalHypothesisSuitesCount', /Hypothesis\s*[·(（:\s]*(\d+)\s*(?:\/\d+)?\s*(?:套|个)?(?:性质)?(?:套件|suites?)/gi, metrics.formalHypothesisSuitesCount);
  }
  checkNumericPattern('realWorldBoardsCount', /(\d+)\s*块真实\s*MIT/g, metrics.realWorldBoardsCount);

  // Check 3-OS Oracle trial ratio (e.g., 360/360) without tripping on unit test ratios
  for (const m of metricText.matchAll(/(?:3-OS|三端)[^。\n]{0,80}?(\d{3,4})\s*\/\s*(\d{3,4})/g)) {
    const num = Number.parseInt(m[1], 10);
    const den = Number.parseInt(m[2], 10);
    if (num !== metrics.crossOsTrialsCount || den !== metrics.crossOsTrialsCount) {
      errors.push(
        `${docLabel}: stale crossOsTrialsCount "${m[0].trim()}" (found ${num}/${den}, canonical=${metrics.crossOsTrialsCount}/${metrics.crossOsTrialsCount})`,
      );
    }
  }

  return errors;
}

async function main() {
  const args = process.argv.slice(2);
  const wantJson = args.includes('--json');
  const wantCheck = args.includes('--check');
  const filesIdx = args.indexOf('--files');
  const targetFiles =
    filesIdx >= 0 && args[filesIdx + 1]
      ? args[filesIdx + 1].split(',').map((s) => s.trim()).filter(Boolean)
      : [...DEFAULT_CHECK_FILES, ...HISTORICAL_CHECK_FILES];

  const metrics = await collectCanonicalMetrics();

  if (wantCheck) {
    const allErrors = [];
    for (const rel of targetFiles) {
      const abs = path.isAbsolute(rel) ? rel : path.join(REPO_ROOT, rel);
      const text = await readFile(abs, 'utf8');
      allErrors.push(...checkDocText(rel, text, metrics));
    }
    if (wantJson) {
      console.log(JSON.stringify({ ok: allErrors.length === 0, metrics, checkedFiles: targetFiles, errors: allErrors }, null, 2));
    } else if (allErrors.length === 0) {
      console.log(
        `[OK] Doc metrics & privacy checks passed for ${targetFiles.join(', ')} (tasks=${metrics.tasksCount}, boards=${metrics.boardsCount}, mcp=${metrics.mcpToolsCount}T/${metrics.mcpResourcesCount}R/${metrics.mcpPromptsCount}P, dualMcp=${metrics.dualMcpToolsCount}, formalTheorems=${metrics.formalTheoremsCount}, formalZ3=${metrics.formalZ3ProofsCount}, formalHypothesis=${metrics.formalHypothesisSuitesCount}, crossOsTrials=${metrics.crossOsTrialsCount}, realWorldBoards=${metrics.realWorldBoardsCount}).`,
      );
    } else {
      for (const err of allErrors) console.error(`[FAIL] ${err}`);
    }
    process.exit(allErrors.length === 0 ? 0 : 1);
  }

  if (wantJson) {
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  console.log('EDA-Bench Canonical Repository Metrics:');
  for (const [k, v] of Object.entries(metrics)) {
    console.log(`  ${k}: ${v}`);
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[ERROR] sync-doc-metrics failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
