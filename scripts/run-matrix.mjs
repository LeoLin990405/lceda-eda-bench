#!/usr/bin/env node
/**
 * Multi-vendor + raw/managed ablation batch matrix runner.
 * Usage:
 *   node scripts/run-matrix.mjs --vendors ollama,deepseek --tasks T1-555-broken-cc1,T2-555-prog-resistor --modes raw,managed
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_JS = path.join(REPO_ROOT, 'dist', 'cli.js');

function getFlag(name, fallback = '') {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const vendors = getFlag('vendors', 'ollama').split(',').map((s) => s.trim()).filter(Boolean);
const tasks = getFlag('tasks', 'T1-555-broken-cc1,T1-i2c-missing-sda-pullup,T4-555-corrupt-esch2')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const modes = getFlag('modes', 'managed,raw').split(',').map((s) => s.trim()).filter(Boolean);
const outRoot = path.resolve(getFlag('out-dir', path.join(REPO_ROOT, 'runs', `matrix-${Date.now()}`)));
const modelOverride = getFlag('model', '');

console.log(`Matrix run -> vendors=[${vendors.join(',')}] tasks=[${tasks.length}] modes=[${modes.join(',')}]`);
console.log(`Output root: ${outRoot}`);

for (const vendor of vendors) {
  for (const mode of modes) {
    for (const task of tasks) {
      const trialOut = path.join(outRoot, `${vendor}-${mode}`, task);
      const args = [
        CLI_JS,
        'run-model',
        '--vendor',
        vendor,
        '--task',
        task,
        '--context-mode',
        mode,
        '--out',
        trialOut,
      ];
      if (modelOverride && vendors.length === 1) {
        args.push('--model', modelOverride);
      }
      process.stdout.write(`-> [${vendor} | ${mode} | ${task}] ... `);
      try {
        const { stdout } = await execFileAsync(process.execPath, args, {
          cwd: REPO_ROOT,
          timeout: 240_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        const parsed = JSON.parse(stdout);
        console.log(`${parsed.verdict} (score=${parsed.score}, tokens=${parsed.inputTokens + parsed.outputTokens}, ${parsed.totalDurationMs}ms)`);
      } catch (err) {
        const e = err;
        let summary = `exit=${e.code ?? '?'}`;
        if (e.stdout) {
          try {
            const p = JSON.parse(String(e.stdout));
            summary = `${p.verdict} (score=${p.score}, failure=${p.failureMode}, ${p.totalDurationMs}ms)`;
          } catch {
            // keep exit code summary
          }
        }
        console.log(summary);
      }
    }
  }
}

console.log('Generating unified Markdown + HTML leaderboard...');
const { stdout: repOut } = await execFileAsync(process.execPath, [
  CLI_JS,
  'report',
  '--runs-dir',
  outRoot,
  '--out-dir',
  path.join(REPO_ROOT, 'reports'),
]);
console.log(repOut);
