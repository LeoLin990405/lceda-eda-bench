#!/usr/bin/env node
/**
 * Reproducible Live Demo Showcase Runner for EDA-Bench (#嘉立创EDA AI生态热身赛).
 * Executes real commands against local JLCEDA Pro (lceda-pro) with zero mocked data
 * and saves verbatim stdout + artifacts under runs/demo-showcase/.
 */
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..');
const OUT = path.join(REPO, 'runs', 'demo-showcase');

async function runCmd(label, args) {
  const t0 = Date.now();
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  try {
    const res = await execFileAsync('node', args, { cwd: REPO, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (err) {
    exitCode = typeof err.code === 'number' ? err.code : 1;
    stdout = String(err.stdout ?? '');
    stderr = String(err.stderr ?? '');
  }
  const ms = Date.now() - t0;
  const cmdStr = `node ${args.join(' ')}`;
  console.log(`[${label}] exit=${exitCode} (${ms}ms) :: ${cmdStr}`);
  return { label, cmdStr, exitCode, ms, stdout, stderr };
}

await mkdir(OUT, { recursive: true });

const results = [];
results.push(await runCmd('doctor', ['dist/cli.js', 'doctor']));
results.push(await runCmd('quickstart', ['dist/cli.js', 'quickstart', '--out', path.join(OUT, 'quickstart')]));
results.push(await runCmd('oracle_t4_l1', ['dist/cli.js', 'verify-oracle', '--task', 'T4-555-corrupt-esch2', '--out', path.join(OUT, 'oracle-anomalies')]));
results.push(await runCmd('oracle_t6_pi', ['dist/cli.js', 'verify-oracle', '--task', 'T6-pcb-power-trace-neckdown', '--out', path.join(OUT, 'oracle-anomalies')]));
results.push(await runCmd('oracle_t8_sim', ['dist/cli.js', 'verify-oracle', '--task', 'T8-sim-i2c-led-overcurrent', '--out', path.join(OUT, 'oracle-anomalies')]));
results.push(await runCmd('edd_eval', ['dist/cli.js', 'edd-eval', '--runs-dir', path.join(OUT, 'oracle-anomalies')]));

await writeFile(path.join(OUT, 'showcase-logs.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log(`Saved verbatim live showcase logs to ${path.join(OUT, 'showcase-logs.json')}`);
