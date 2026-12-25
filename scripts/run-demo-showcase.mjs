#!/usr/bin/env node
/**
 * Reproducible Live Demo Showcase Runner for EDA-Bench v1.0.0 (#嘉立创EDA AI生态热身赛).
 * Executes real commands against local JLCEDA Pro (lceda-pro) & NGspice with zero mocked data
 * and saves verbatim stdout + HTML/SVG/JSON artifacts under runs/demo-showcase/.
 */
import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
    const res = await execFileAsync('node', args, { cwd: REPO, timeout: 240_000, maxBuffer: 16 * 1024 * 1024 });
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

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

// Prepare a real mutated copy of Board 6 (move decoupling cap C2 to 2300,220 mil) for live diff-judge + Red/Green Gerber overlay
const diffHeadDir = path.join(OUT, 'board6-head-mutated');
await cp(path.join(REPO, 'fixtures', 'board-usb-power-sensor-pcb'), diffHeadDir, { recursive: true });
const epcbPath = path.join(diffHeadDir, 'pcb', 'PCB1.epcb2');
const epcbLines = (await readFile(epcbPath, 'utf8')).split(/\r?\n/);
const epcbMutated = epcbLines
  .map((l) =>
    l.startsWith('{"type":"COMPONENT"') && l.includes('"id":"44b6cb35624b2665"')
      ? l.replace(/"x":[+-]?[\d.]+/, '"x":2300').replace(/"y":[+-]?[\d.]+/, '"y":220')
      : l,
  )
  .join('\n');
await writeFile(epcbPath, epcbMutated, 'utf8');

const results = [];
results.push(await runCmd('doctor', ['dist/cli.js', 'doctor']));
results.push(await runCmd('quickstart', ['dist/cli.js', 'quickstart', '--out', path.join(OUT, 'quickstart')]));
results.push(
  await runCmd('audit_industrial', [
    'dist/cli.js',
    'audit',
    'fixtures/board-usb-power-sensor-pcb',
    '--include-pcb',
    '--out',
    path.join(OUT, 'audit-industrial'),
  ]),
);
results.push(
  await runCmd('diff_industrial', [
    'dist/cli.js',
    'diff-judge',
    '--base',
    'fixtures/board-usb-power-sensor-pcb',
    '--head',
    diffHeadDir,
    '--include-pcb',
    '--out',
    path.join(OUT, 'diff-industrial'),
  ]),
);
results.push(
  await runCmd('check_pins', [
    'dist/cli.js',
    'check-pins',
    '--project',
    'fixtures/board-usb-power-sensor-pcb',
    '--contract',
    'fixtures/board-usb-power-sensor-pcb/firmware/pins.h',
    '--out',
    path.join(OUT, 'check-pins'),
  ]),
);
results.push(
  await runCmd('fuzz_task', [
    'dist/cli.js',
    'fuzz-task',
    '--seed',
    '20270212',
    '--board',
    'board-i2c-routed-pcb',
    '--verify',
    '--out',
    path.join(OUT, 'fuzz-demo'),
  ]),
);
results.push(
  await runCmd('oracle_t4_l1', [
    'dist/cli.js',
    'verify-oracle',
    '--task',
    'T4-555-corrupt-esch2',
    '--out',
    path.join(OUT, 'oracle-anomalies'),
  ]),
);
results.push(
  await runCmd('oracle_t10_ampacity', [
    'dist/cli.js',
    'verify-oracle',
    '--task',
    'T10-ind-ipc2221-ampacity-violation',
    '--out',
    path.join(OUT, 'oracle-anomalies'),
  ]),
);
results.push(
  await runCmd('oracle_t10_pins', [
    'dist/cli.js',
    'verify-oracle',
    '--task',
    'T10-ind-firmware-pin-contract-swap',
    '--out',
    path.join(OUT, 'oracle-anomalies'),
  ]),
);
results.push(
  await runCmd('oracle_t8_ngspice', [
    'dist/cli.js',
    'verify-oracle',
    '--task',
    'T8-sim-ngspice-ac-bode-bandwidth',
    '--out',
    path.join(OUT, 'oracle-anomalies'),
  ]),
);
results.push(
  await runCmd('edd_eval', ['dist/cli.js', 'edd-eval', '--runs-dir', path.join(OUT, 'oracle-anomalies')]),
);

await writeFile(path.join(OUT, 'showcase-logs.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log(`Saved verbatim v1.0.0 live showcase logs to ${path.join(OUT, 'showcase-logs.json')}`);
