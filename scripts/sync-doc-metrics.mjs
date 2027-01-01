#!/usr/bin/env node
/**
 * Pure Node ESM CI metric computation & documentation consistency checker.
 * Zero third-party dependencies.
 *
 * Usage:
 *   node scripts/sync-doc-metrics.mjs [--json] [--check] [--files a.md,b.md]
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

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

export async function collectCanonicalMetrics() {
  const [tasksCount, boardsCount, mcpCounts, formalCert, realWorld] = await Promise.all([
    computeTasksCount(),
    computeBoardsCount(),
    computeMcpCounts(),
    readJson('reports/formal-verification-certificate.json'),
    readJson('reports/real-world-stress.json'),
  ]);

  const crossOsDir = path.join(REPO_ROOT, 'reports', 'cross-os');
  const crossOsFiles = (await readdir(crossOsDir)).filter((f) => f.endsWith('.json')).sort();
  let crossOsTrialsCount = 0;
  for (const f of crossOsFiles) {
    const rec = JSON.parse(await readFile(path.join(crossOsDir, f), 'utf8'));
    crossOsTrialsCount += Number(rec.trialsTotal ?? 0);
  }

  return {
    tasksCount,
    boardsCount,
    mcpToolsCount: mcpCounts.mcpToolsCount,
    mcpResourcesCount: mcpCounts.mcpResourcesCount,
    mcpPromptsCount: mcpCounts.mcpPromptsCount,
    formalTheoremsCount: Number(formalCert.summary?.leanTheoremsProved ?? 0),
    formalZ3ProofsCount: Number(formalCert.summary?.z3ProofsProved ?? 0),
    formalEnginesPassed: Number(formalCert.summary?.enginesPassed ?? 0),
    formalBugsFixedCount: Number(formalCert.summary?.realBugsCaughtAndFixed ?? 0),
    crossOsPlatformsCount: crossOsFiles.length,
    crossOsTrialsCount,
    realWorldBoardsCount: Number(realWorld.summary?.boardsTested ?? 0),
    realWorldRawL1Errors: Number(realWorld.summary?.totalRawUpstreamL1Errors ?? 0),
    realWorldHardenedL1Errors: Number(realWorld.summary?.totalV1HardenedL1Errors ?? 0),
  };
}

const PRIVATE_LEAK_CHECKS = [
  { label: 'macOS personal home path', re: /\/Users\/[A-Za-z0-9._-]+/g },
  { label: 'Windows personal home path', re: /C:\\Users\\[A-Za-z0-9._-]+/gi },
  { label: 'private homelab hostname', re: /\b(?:m4a|nucbox|leo-0[123]|ha500|gen8|r4s-direct|datang-direct)\b/gi },
];

function checkDocText(docLabel, text, metrics) {
  const errors = [];

  for (const rule of PRIVATE_LEAK_CHECKS) {
    const matches = [...text.matchAll(rule.re)];
    for (const m of matches) {
      errors.push(`${docLabel}: forbidden ${rule.label} detected -> "${m[0]}"`);
    }
  }

  const checkNumericPattern = (label, re, expected) => {
    for (const m of text.matchAll(re)) {
      const found = Number.parseInt(m[1], 10);
      if (Number.isFinite(found) && found !== expected) {
        errors.push(`${docLabel}: stale ${label} "${m[0].trim()}" (found ${found}, canonical=${expected})`);
      }
    }
  };

  checkNumericPattern('tasksCount', /(\d+)\s*(?:道分级|道基准|道真实|题基准|-Task\b)/g, metrics.tasksCount);
  checkNumericPattern('tasksCount (× N 题)', /×\s*(\d+)\s*题/g, metrics.tasksCount);
  checkNumericPattern('boardsCount', /(\d+)\s*块真实[^。\n]{0,20}?\.eprj3/g, metrics.boardsCount);
  checkNumericPattern('mcpToolsCount', /(\d+)\s*(?:MCP\s*Tools|个原生\s*Tools|工具\s*`eda-bench mcp`)/g, metrics.mcpToolsCount);
  checkNumericPattern('formalTheoremsCount', /Lean\s*4[^。\n]{0,24}?(\d+)\s*(?:条)?定理/g, metrics.formalTheoremsCount);
  checkNumericPattern('realWorldBoardsCount', /(\d+)\s*块真实\s*MIT/g, metrics.realWorldBoardsCount);

  // Check 3-OS Oracle trial ratio (e.g., 360/360) without tripping on unit test ratios
  for (const m of text.matchAll(/(?:3-OS|三端)[^。\n]{0,80}?(\d{3,4})\s*\/\s*(\d{3,4})/g)) {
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
      : ['README.md', 'docs/JUDGES_GUIDE.md'];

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
        `[OK] Doc metrics & privacy checks passed for ${targetFiles.join(', ')} (tasks=${metrics.tasksCount}, boards=${metrics.boardsCount}, mcpTools=${metrics.mcpToolsCount}, formalTheorems=${metrics.formalTheoremsCount}, crossOsTrials=${metrics.crossOsTrialsCount}, realWorldBoards=${metrics.realWorldBoardsCount}).`,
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
