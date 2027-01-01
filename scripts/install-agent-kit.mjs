#!/usr/bin/env node
/**
 * One-Click Multi-Agent Plugin & Dual-MCP Installer for EDA-Bench.
 * Pure Node ESM, zero third-party dependencies.
 *
 * Usage:
 *   node scripts/install-agent-kit.mjs --target claude|codex|cursor|opencode|all [--dry-run] [--apply] [--print-json] [--home <dir>]
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VALID_TARGETS = new Set(['claude', 'claude-code', 'codex', 'cursor', 'opencode', 'antigravity', 'all']);
const ALL_TARGETS = ['claude', 'codex', 'cursor', 'opencode'];

function parseArgs(argv) {
  let target = 'all';
  let dryRunFlag = false;
  let applyFlag = false;
  let printJson = false;
  let homeOverride = '';
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      dryRunFlag = true;
    } else if (arg === '--apply') {
      applyFlag = true;
    } else if (arg === '--print-json') {
      printJson = true;
    } else if (arg === '--target' && argv[i + 1]) {
      target = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length);
    } else if (arg === '--home' && argv[i + 1]) {
      homeOverride = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--home=')) {
      homeOverride = arg.slice('--home='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const normalized = target.trim().toLowerCase();
  if (!VALID_TARGETS.has(normalized)) {
    throw new Error(`Invalid --target "${target}". Expected one of: claude|codex|cursor|opencode|antigravity|all`);
  }

  // Safe by default: preview unless --apply is explicitly requested (and --dry-run always wins).
  const dryRun = dryRunFlag || !applyFlag;
  const targets =
    normalized === 'all'
      ? [...ALL_TARGETS]
      : [normalized === 'claude-code' ? 'claude' : normalized];

  return {
    help,
    requestedTarget: normalized,
    targets,
    dryRun,
    printJson,
    homeDir: homeOverride ? path.resolve(homeOverride) : os.homedir(),
  };
}

function buildFallbackAgentMcpConfig(repoRootAbs) {
  const repoRoot = path.resolve(repoRootAbs);
  const cliEntryPath = path.join(repoRoot, 'dist', 'cli.js');
  const skillFilePath = path.join(repoRoot, 'skills', 'eda-bench-verify', 'SKILL.md');
  const std = () => ({
    mcpServers: {
      'eda-bench': { command: 'node', args: [cliEntryPath, 'mcp'] },
      'lceda-pro': { command: 'lceda-pro', args: ['--mcp', 'stdio'] },
    },
  });
  const configToml = [
    '[mcp_servers.eda-bench]',
    'command = "node"',
    `args = [${JSON.stringify(cliEntryPath)}, "mcp"]`,
    '',
    '[mcp_servers.lceda-pro]',
    'command = "lceda-pro"',
    'args = ["--mcp", "stdio"]',
  ].join('\n');

  return {
    repoRoot,
    cliEntryPath,
    skillFilePath,
    claudeCode: std(),
    codex: { ...std(), configToml },
    cursor: std(),
    opencode: {
      $schema: 'https://opencode.ai/config.json',
      instructions: [skillFilePath],
      mcp: {
        'eda-bench': { type: 'local', command: ['node', cliEntryPath, 'mcp'], enabled: true },
        'lceda-pro': { type: 'local', command: ['lceda-pro', '--mcp', 'stdio'], enabled: true },
      },
    },
    antigravity: std(),
  };
}

async function loadAgentMcpConfig(repoRootAbs) {
  const distModPath = path.join(repoRootAbs, 'dist', 'core', 'agent-distribution.js');
  try {
    const mod = await import(pathToFileURL(distModPath).href);
    if (typeof mod.buildAgentMcpConfig === 'function') {
      return mod.buildAgentMcpConfig(repoRootAbs);
    }
  } catch {
    // Allow running installer before `npm run build`.
  }
  return buildFallbackAgentMcpConfig(repoRootAbs);
}

async function readJsonOrEmpty(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

async function mergeMcpServersJson(filePath, mcpServers) {
  const existing = await readJsonOrEmpty(filePath);
  const prevServers =
    existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers)
      ? existing.mcpServers
      : {};
  const merged = {
    ...existing,
    mcpServers: {
      ...prevServers,
      ...mcpServers,
    },
  };
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

async function mergeOpenCodeJson(filePath, opencodeConfig) {
  const existing = await readJsonOrEmpty(filePath);
  const prevMcp =
    existing.mcp && typeof existing.mcp === 'object' && !Array.isArray(existing.mcp) ? existing.mcp : {};
  const prevInstructions = Array.isArray(existing.instructions) ? existing.instructions : [];
  const nextInstructions = [...prevInstructions];
  for (const instr of opencodeConfig.instructions) {
    if (!nextInstructions.includes(instr)) {
      nextInstructions.push(instr);
    }
  }
  const merged = {
    $schema: existing.$schema || opencodeConfig.$schema,
    ...existing,
    instructions: nextInstructions,
    mcp: {
      ...prevMcp,
      ...opencodeConfig.mcp,
    },
  };
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

function upsertTomlSection(tomlText, header, sectionLines) {
  const normalized = tomlText.replace(/\r\n/g, '\n');
  const lines = normalized ? normalized.split('\n') : [];
  const startIdx = lines.findIndex((line) => line.trim() === header);
  const blockLines = [header, ...sectionLines];
  if (startIdx >= 0) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !/^\s*\[/.test(lines[endIdx])) {
      endIdx += 1;
    }
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const combined = [...before, ...blockLines, ...(after.length > 0 ? ['', ...after] : [])];
    return `${combined.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
  }
  const trimmed = normalized.trimEnd();
  return trimmed ? `${trimmed}\n\n${blockLines.join('\n')}\n` : `${blockLines.join('\n')}\n`;
}

async function mergeCodexToml(filePath, cliEntryPath) {
  let current = '';
  try {
    current = await readFile(filePath, 'utf8');
  } catch (err) {
    if (!err || typeof err !== 'object' || err.code !== 'ENOENT') throw err;
  }
  let next = upsertTomlSection(current, '[mcp_servers.eda-bench]', [
    'command = "node"',
    `args = [${JSON.stringify(cliEntryPath)}, "mcp"]`,
  ]);
  next = upsertTomlSection(next, '[mcp_servers.lceda-pro]', [
    'command = "lceda-pro"',
    'args = ["--mcp", "stdio"]',
  ]);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${next.trimEnd()}\n`, 'utf8');
  return next;
}

async function installSkillDir(sourceDir, targetDir) {
  await mkdir(path.dirname(targetDir), { recursive: true });
  await cp(sourceDir, targetDir, { recursive: true, force: true });
}

function buildTargetPlan(target, homeDir, skillSourceDir, bundle) {
  switch (target) {
    case 'claude':
      return {
        target: 'claude',
        agentId: 'claude-code',
        configPath: path.join(homeDir, '.claude.json'),
        skillTargetDir: path.join(homeDir, '.claude', 'skills', 'eda-bench-verify'),
        projectManifests: ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.mcp.json'],
        config: bundle.claudeCode,
      };
    case 'codex':
      return {
        target: 'codex',
        agentId: 'codex',
        configPath: path.join(homeDir, '.codex', 'config.toml'),
        skillTargetDir: path.join(homeDir, '.codex', 'skills', 'eda-bench-verify'),
        projectManifests: ['.codex-plugin/plugin.json', '.mcp.json'],
        config: bundle.codex,
      };
    case 'cursor':
      return {
        target: 'cursor',
        agentId: 'cursor',
        configPath: path.join(homeDir, '.cursor', 'mcp.json'),
        ruleSourcePath: path.join(bundle.repoRoot, '.cursor', 'rules', 'eda-bench.mdc'),
        projectManifests: ['.cursor/mcp.json', '.cursor/rules/eda-bench.mdc'],
        config: bundle.cursor,
      };
    case 'opencode':
      return {
        target: 'opencode',
        agentId: 'opencode',
        configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
        projectManifests: ['.opencode/opencode.json'],
        config: bundle.opencode,
      };
    case 'antigravity':
      return {
        target: 'antigravity',
        agentId: 'antigravity',
        configPath: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
        skillTargetDir: path.join(homeDir, '.gemini', 'config', 'skills', 'eda-bench-verify'),
        projectManifests: ['.mcp.json'],
        config: bundle.antigravity,
      };
    default:
      throw new Error(`Unsupported target: ${target}`);
  }
}

async function applyTargetPlan(plan, skillSourceDir, bundle) {
  if (plan.target === 'claude' || plan.target === 'cursor' || plan.target === 'antigravity') {
    await mergeMcpServersJson(plan.configPath, plan.config.mcpServers);
  } else if (plan.target === 'codex') {
    await mergeCodexToml(plan.configPath, bundle.cliEntryPath);
  } else if (plan.target === 'opencode') {
    await mergeOpenCodeJson(plan.configPath, plan.config);
  }
  if (plan.skillTargetDir) {
    await installSkillDir(skillSourceDir, plan.skillTargetDir);
  }
}

function printHumanSummary(report) {
  const modeLabel = report.mode === 'dry-run' ? 'DRY-RUN (no files modified)' : 'APPLIED';
  console.log(`EDA-Bench Multi-Agent Kit Installer — ${modeLabel}`);
  console.log(`Repo Root : ${report.repoRoot}`);
  console.log(`CLI Entry : ${report.cliEntryPath}`);
  console.log(`Skill Dir : ${report.skillSourceDir}`);
  console.log('');
  for (const item of report.targets) {
    console.log(`[${item.target}] (${item.agentId}) -> ${item.action}`);
    console.log(`  Config : ${item.configPath}`);
    if (item.skillTargetDir) {
      console.log(`  Skill  : ${item.skillTargetDir}`);
    }
    if (item.ruleSourcePath) {
      console.log(`  Rule   : ${item.ruleSourcePath}`);
    }
  }
  if (report.mode === 'dry-run') {
    console.log('\nRun with --apply to write/merge into your user config directories, or --print-json for raw JSON.');
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/install-agent-kit.mjs --target claude|codex|cursor|opencode|antigravity|all [--dry-run] [--apply] [--print-json] [--home <dir>]',
    );
    return;
  }

  const skillSourceDir = path.join(REPO_ROOT, 'skills', 'eda-bench-verify');
  const bundle = await loadAgentMcpConfig(REPO_ROOT);
  const results = [];

  for (const target of opts.targets) {
    const plan = buildTargetPlan(target, opts.homeDir, skillSourceDir, bundle);
    if (!opts.dryRun) {
      await applyTargetPlan(plan, skillSourceDir, bundle);
    }
    results.push({
      ...plan,
      action: opts.dryRun ? 'preview' : 'applied',
    });
  }

  const report = {
    ok: true,
    mode: opts.dryRun ? 'dry-run' : 'apply',
    repoRoot: bundle.repoRoot,
    cliEntryPath: bundle.cliEntryPath,
    skillSourceDir,
    requestedTarget: opts.requestedTarget,
    targets: results,
  };

  if (opts.printJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanSummary(report);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
});
