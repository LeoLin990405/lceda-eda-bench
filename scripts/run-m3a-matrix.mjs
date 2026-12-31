#!/usr/bin/env node
/**
 * Standardized M3-A Multi-Vendor & Raw-vs-Managed Benchmark Runner for EDA-Bench.
 * Runs the exact same codebase (v0.3.0) and task suite sequentially against the local JLCEDA Pro bridge
 * so there is zero headless session contention. Resumable: skips runs that already have trial-summary.json.
 */
import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..');

function getArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const mode = getArg('--mode', 'matrix'); // matrix | ablation | skill | hard-suite
const defaultTasks =
  mode === 'hard-suite'
    ? 'T6-pcb-power-trace-neckdown,T7-dfm-missing-board-outline,T8-sim-i2c-led-overcurrent,T9-multisheet-cross-page-power-break'
    : 'T1-i2c-missing-sda-pullup,T2-ldo-power-led-resistor,T4-555-corrupt-esch2';
const tasksArg = getArg('--tasks', defaultTasks);
const tasks = tasksArg.split(',').map((s) => s.trim()).filter(Boolean);
const onlyVendors = getArg('--vendors', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const outRoot = path.resolve(
  REPO,
  getArg(
    '--out-root',
    mode === 'ablation'
      ? 'runs/m3a-ablation'
      : mode === 'skill'
        ? 'runs/m3a-skill'
        : mode === 'hard-suite'
          ? 'runs/m3a/hard-suite'
          : 'runs/m3a-matrix',
  ),
);

const MATRIX_VENDORS = [
  {
    id: 'anthropic',
    kind: 'byo',
    agentName: 'Anthropic (Claude)',
    model: 'claude-code-2.1',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli claude`,
  },
  {
    id: 'openai',
    kind: 'byo',
    agentName: 'OpenAI (Codex)',
    model: 'codex-0.180',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli codex`,
  },
  {
    id: 'google',
    kind: 'http',
    vendor: 'google',
    model: 'gemma4:26b',
    baseUrl: 'http://127.0.0.1:11434/v1',
  },
  {
    id: 'xai',
    kind: 'byo',
    agentName: 'xAI (Grok via Cursor)',
    model: 'grok-auto',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli cursor-agent --model auto`,
  },
  {
    id: 'deepseek',
    kind: 'byo',
    agentName: 'DeepSeek',
    model: 'deepseek-v4-1-flash-261214',
    cmd: `node ${REPO}/scripts/arkcli-byo-adapter.mjs --model deepseek-v4-1-flash-261214 --in-usd 0.27 --out-usd 1.1`,
  },
  {
    id: 'bytedance',
    kind: 'byo',
    agentName: 'ByteDance (豆包)',
    model: 'doubao-seed-evolving',
    cmd: `node ${REPO}/scripts/arkcli-byo-adapter.mjs --model doubao-seed-evolving --in-usd 0.35 --out-usd 1.4`,
  },
  {
    id: 'alibaba-online',
    kind: 'byo',
    agentName: 'Alibaba (Qwen4-Max Online)',
    model: 'qwen4-max',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli qwen --model qwen4-max`,
  },
  {
    id: 'alibaba',
    kind: 'http',
    vendor: 'qwen',
    model: 'qwen4:35b-a3b',
    baseUrl: 'http://127.0.0.1:11434/v1',
  },
  {
    id: 'moonshot',
    kind: 'byo',
    agentName: 'Moonshot (Kimi)',
    model: 'kimi-k3-1-pro-261024',
    cmd: `node ${REPO}/scripts/arkcli-byo-adapter.mjs --model kimi-k3-1-pro-261024 --in-usd 0.6 --out-usd 2.5`,
  },
  {
    id: 'zhipu',
    kind: 'byo',
    agentName: 'Zhipu (GLM)',
    model: 'glm-5-4-261123',
    cmd: `node ${REPO}/scripts/arkcli-byo-adapter.mjs --model glm-5-4-261123 --in-usd 0.5 --out-usd 2.0`,
  },
  {
    id: 'minimax',
    kind: 'byo',
    agentName: 'MiniMax (MCode)',
    model: 'mcode-exec',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli mcode`,
  },
  {
    id: 'stepfun',
    kind: 'byo',
    agentName: 'StepFun (阶跃星辰)',
    model: 'step-cli',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli step`,
  },
  {
    id: 'xiaomi',
    kind: 'byo',
    agentName: 'Xiaomi (MiMo)',
    model: 'mimo-v2.6-pro',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli mimo`,
  },
  {
    id: 'muse',
    kind: 'http',
    vendor: 'muse',
    model: 'muse-glimmer-1.5:latest',
    baseUrl: 'http://127.0.0.1:11434/v1',
  },
];

const ABLATION_VENDORS = MATRIX_VENDORS.filter((v) =>
  ['google', 'alibaba', 'muse', 'deepseek', 'bytedance', 'moonshot', 'zhipu'].includes(v.id),
);

const SKILL_VENDORS = [
  {
    id: 'community-easyeda-cli-kimi',
    kind: 'byo',
    agentName: 'Community Skill (easyeda-cli + Kimi)',
    model: 'easyeda-cli-skill/kimi-2.10',
    cmd: `node ${REPO}/scripts/cli-agent-wrapper.mjs --cli kimi --skill-dir ${process.env.EASYEDA_CLI_SKILL_DIR || path.join(os.homedir(), '.agents', 'skills', 'easyeda-cli')}`,
  },
];

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function runOne(spec, taskId, contextMode) {
  const runDir = path.join(outRoot, `${spec.id}__${taskId}__${contextMode}`);
  const summaryPath = path.join(runDir, 'trial-summary.json');
  if (await exists(summaryPath)) {
    const prev = JSON.parse(await readFile(summaryPath, 'utf8'));
    console.log(`[SKIP] ${spec.id} | ${taskId} | ${contextMode} => ${prev.verdict} (score=${prev.score})`);
    return prev;
  }

  const cliArgs =
    spec.kind === 'http'
      ? [
          path.join(REPO, 'dist/cli.js'),
          'run-model',
          '--vendor',
          spec.vendor,
          '--model',
          spec.model,
          '--base-url',
          spec.baseUrl,
          '--context-mode',
          contextMode,
          '--task',
          taskId,
          '--out',
          runDir,
        ]
      : [
          path.join(REPO, 'dist/cli.js'),
          'run-byo',
          '--agent-name',
          spec.agentName,
          '--model',
          spec.model,
          '--context-mode',
          contextMode,
          '--task',
          taskId,
          '--cmd',
          spec.cmd,
          '--out',
          runDir,
        ];

  const t0 = Date.now();
  try {
    await execFileAsync('node', cliArgs, {
      cwd: REPO,
      timeout: 300_000,
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    // CLI returns exit 1 on FAIL and 2 on ERROR; summary JSON is still written
  }

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (await exists(summaryPath)) {
    const rec = JSON.parse(await readFile(summaryPath, 'utf8'));
    console.log(
      `[DONE] ${spec.id.padEnd(14)} | ${taskId.padEnd(28)} | ${contextMode.padEnd(7)} => ${rec.verdict.padEnd(5)} score=${String(rec.score).padStart(3)} fail=${rec.failureMode} tok=${rec.inputTokens + rec.outputTokens} (${dt}s)`,
    );
    return rec;
  }
  console.log(`[MISS] ${spec.id} | ${taskId} | ${contextMode} (${dt}s, no summary written)`);
  return null;
}

const HARD_SUITE_VENDORS = [
  ...MATRIX_VENDORS.filter((v) => ['anthropic', 'openai', 'alibaba-online'].includes(v.id)),
  ...SKILL_VENDORS,
];

const pool =
  mode === 'ablation'
    ? ABLATION_VENDORS
    : mode === 'skill'
      ? SKILL_VENDORS
      : mode === 'hard-suite'
        ? onlyVendors.length > 0
          ? HARD_SUITE_VENDORS.filter((v) => onlyVendors.includes(v.id))
          : HARD_SUITE_VENDORS
        : onlyVendors.length > 0
          ? MATRIX_VENDORS.filter((v) => onlyVendors.includes(v.id))
          : MATRIX_VENDORS;

const modes = mode === 'ablation' ? ['raw', 'managed'] : ['managed'];

console.log(`=== EDA-Bench M3-A Runner (mode=${mode}, vendors=${pool.length}, tasks=${tasks.length}, modes=${modes.join(',')}) ===`);
let pass = 0;
let total = 0;
for (const taskId of tasks) {
  for (const spec of pool) {
    for (const cm of modes) {
      const rec = await runOne(spec, taskId, cm);
      total++;
      if (rec?.verdict === 'PASS') pass++;
    }
  }
}
console.log(`=== FINISHED: ${pass}/${total} PASS ===`);
