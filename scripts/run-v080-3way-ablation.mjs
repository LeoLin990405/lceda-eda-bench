#!/usr/bin/env node
/**
 * v0.8.0 3-Way Ablation Benchmark Runner:
 *   Mode 1: `raw`             (unbounded conversation history, no pinned constraint ledger)
 *   Mode 2: `managed`         (FreeHand bounded tool output + pinned [CONSTRAINT_LEDGER])
 *   Mode 3: `conductor-loop`  (memfw Pre-Write Decision Gate + Conductor atomic snapshot rollback loop)
 *
 * Usage:
 *   node scripts/run-v080-3way-ablation.mjs --vendor deepseek --tasks T5-ldo-multiturn-constraint-retention,T8-sim-i2c-led-overcurrent --out runs/v080-3way
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveProviderConfig } from '../dist/providers/presets.js';
import { HttpLlmProvider } from '../dist/providers/http-client.js';
import { runReferenceHarness } from '../dist/runners/reference-harness.js';
import { runGuardedRepairLoop } from '../dist/runners/repair-orchestrator.js';
import { findTask } from '../dist/tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function getArg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const vendor = getArg('vendor', 'deepseek');
  const model = getArg('model', undefined);
  const taskIds = getArg(
    'tasks',
    'T5-ldo-multiturn-constraint-retention,T8-sim-i2c-led-overcurrent',
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const outRoot = path.resolve(getArg('out', path.join(REPO_ROOT, 'runs', `v080-3way-${Date.now()}`)));
  await mkdir(outRoot, { recursive: true });

  const cfg = resolveProviderConfig({ vendorId: vendor, model });
  const provider = new HttpLlmProvider(cfg);
  const rows = [];

  for (const tid of taskIds) {
    const task = findTask(tid);
    if (!task) throw new Error(`Unknown task: ${tid}`);

    for (const mode of ['raw', 'managed']) {
      const res = await runReferenceHarness({
        task,
        provider,
        repoRoot: REPO_ROOT,
        outDir: path.join(outRoot, `${tid}-${mode}`),
        contextMode: mode,
        injectFault: true,
      });
      rows.push({
        taskId: tid,
        arm: mode,
        verdict: res.summary.verdict,
        score: res.summary.score,
        tokens: res.summary.inputTokens + res.summary.outputTokens,
        usd: res.summary.estimatedUsd,
        durationMs: res.summary.totalDurationMs,
        rollbacks: 0,
      });
    }

    const loopRes = await runGuardedRepairLoop({
      task,
      provider,
      repoRoot: REPO_ROOT,
      outDir: path.join(outRoot, `${tid}-conductor-loop`),
      maxAttempts: 3,
      injectFault: true,
    });
    rows.push({
      taskId: tid,
      arm: 'conductor-loop',
      verdict: loopRes.finalVerdict,
      score: loopRes.finalScore,
      tokens: loopRes.totalInputTokens + loopRes.totalOutputTokens,
      usd: loopRes.totalEstimatedUsd,
      durationMs: loopRes.totalDurationMs,
      rollbacks: loopRes.rollbacksTriggered,
    });
  }

  const md = [
    `# v0.8.0 3-Way Ablation Report (${vendor} / ${cfg.model})`,
    '',
    '| Task | Arm | Verdict | Score | Total Tokens | Est. USD | Duration (s) | Rollbacks |',
    '|---|---|---|---:|---:|---:|---:|---:|',
    ...rows.map(
      (r) =>
        `| \`${r.taskId}\` | \`${r.arm}\` | **${r.verdict}** | ${r.score} | ${r.tokens} | $${r.usd.toFixed(4)} | ${(r.durationMs / 1000).toFixed(1)} | ${r.rollbacks} |`,
    ),
    '',
  ].join('\n');

  await writeFile(path.join(outRoot, 'ablation-3way.json'), `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
  await writeFile(path.join(outRoot, 'ablation-3way.md'), md, 'utf8');
  console.log(md);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
