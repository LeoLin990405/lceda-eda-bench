#!/usr/bin/env node
/**
 * Cross-platform zero-dependency SPEC-04 Fast Gate runner & wall-clock timer.
 *
 * Reads the exact `scripts['test:fast']` test list from package.json and executes
 * `node --test ...` directly via `process.execPath` so wall-clock measurements
 * reflect pure test execution across macOS, Ubuntu, and Windows without
 * `/usr/bin/time` or `npm` wrapper overhead.
 *
 * Usage:
 *   node scripts/run-fast-gate.mjs [--max-ms <N>] [--report-only] [--json]
 */
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function printHelp() {
  console.log(`Usage: node scripts/run-fast-gate.mjs [options]

Options:
  --max-ms <N>     Maximum allowed wall-clock duration in milliseconds (default: 2000)
  --report-only    Report wall-clock timing without failing on budget overrun (still fails if any test fails)
  --json           Emit a machine-readable JSON summary line after test output
  -h, --help       Show this help message`);
}

function parseCliArgs(argv) {
  let maxMs = 2000;
  let reportOnly = false;
  let emitJson = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    } else if (arg === '--report-only') {
      reportOnly = true;
    } else if (arg === '--json') {
      emitJson = true;
    } else if (arg === '--max-ms') {
      const raw = argv[++i];
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
        console.error(`[fast-gate] ERROR: --max-ms requires a positive finite number, got "${raw ?? ''}"`);
        process.exit(2);
      }
      maxMs = parsed;
    } else if (arg.startsWith('--max-ms=')) {
      const raw = arg.slice('--max-ms='.length);
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
        console.error(`[fast-gate] ERROR: --max-ms requires a positive finite number, got "${raw}"`);
        process.exit(2);
      }
      maxMs = parsed;
    } else {
      console.error(`[fast-gate] ERROR: Unknown argument "${arg}"`);
      printHelp();
      process.exit(2);
    }
  }

  return { maxMs, reportOnly, emitJson };
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function parseFastTestCommand(scriptCmd) {
  if (typeof scriptCmd !== 'string' || !scriptCmd.trim()) {
    throw new Error('package.json is missing scripts["test:fast"]');
  }
  const tokens = scriptCmd.trim().split(/\s+/);
  if (tokens[0] === 'node') tokens.shift();
  if (!tokens.includes('--test')) {
    throw new Error(`Expected scripts["test:fast"] to invoke "node --test ...", got: ${scriptCmd}`);
  }
  const testFiles = tokens.filter((t) => !t.startsWith('-') && (t.endsWith('.js') || t.endsWith('.mjs')));
  if (testFiles.length === 0) {
    throw new Error(`No compiled test files found in scripts["test:fast"]: ${scriptCmd}`);
  }
  return { nodeArgs: tokens, testFiles };
}

function parseNodeTestSummary(rawOutput) {
  const clean = stripAnsi(rawOutput);
  const readInt = (label) => {
    const matches = [...clean.matchAll(new RegExp(`(?:^|\\n)\\s*(?:ℹ|i|#)\\s*${label}\\s+(\\d+)`, 'g'))];
    const last = matches.at(-1);
    return last ? Number.parseInt(last[1], 10) : null;
  };
  const durMatches = [...clean.matchAll(/(?:^|\n)\s*(?:ℹ|i|#)\s*duration_ms\s+([0-9.]+)/g)];
  const lastDur = durMatches.at(-1);
  return {
    total: readInt('tests'),
    pass: readInt('pass'),
    fail: readInt('fail'),
    skipped: readInt('skipped'),
    runnerDurationMs: lastDur ? Number.parseFloat(lastDur[1]) : null,
  };
}

async function runNodeTests(nodeArgs) {
  return await new Promise((resolve, reject) => {
    let combined = '';
    const t0 = performance.now();
    const child = spawn(process.execPath, nodeArgs, {
      cwd: REPO_ROOT,
      stdio: ['inherit', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      combined += text;
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      combined += text;
      process.stderr.write(chunk);
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code, signal) => {
      const elapsedMs = performance.now() - t0;
      resolve({
        exitCode: code ?? (signal ? 1 : 0),
        signal: signal ?? null,
        elapsedMs,
        output: combined,
      });
    });
  });
}

async function main() {
  const { maxMs, reportOnly, emitJson } = parseCliArgs(process.argv.slice(2));
  const pkgPath = path.join(REPO_ROOT, 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  const { nodeArgs, testFiles } = parseFastTestCommand(pkg.scripts?.['test:fast']);

  // Verify build artifacts exist before timing
  const { FAST_GATE_TEST_FILES } = await import('./fast-suite.mjs').catch(() => ({ FAST_GATE_TEST_FILES: [] }));
  const usesShards = testFiles.some((f) => f.includes('fast-suite.mjs') || f.includes('fast-shard-'));
  const filesToCheck = usesShards && FAST_GATE_TEST_FILES.length > 0
    ? FAST_GATE_TEST_FILES
    : testFiles;
  for (const rel of filesToCheck) {
    try {
      await access(path.join(REPO_ROOT, rel));
    } catch {
      console.error(`[fast-gate] ERROR: Missing compiled test file "${rel}". Run "npm run build" first.`);
      process.exit(1);
    }
  }

  const run = await runNodeTests(nodeArgs);
  const stats = parseNodeTestSummary(run.output);
  const elapsedSec = run.elapsedMs / 1000;
  const testsFailed =
    run.exitCode !== 0 ||
    run.signal !== null ||
    (stats.fail !== null && stats.fail > 0) ||
    stats.total === 0;
  const budgetExceeded = run.elapsedMs > maxMs;

  const summary = {
    ok: !testsFailed && (reportOnly || !budgetExceeded),
    mode: reportOnly ? 'report-only' : 'enforced',
    platform: process.platform,
    nodeVersion: process.version,
    fileCount: filesToCheck.length,
    tests: stats.total,
    pass: stats.pass,
    fail: stats.fail,
    skipped: stats.skipped,
    wallClockMs: Number(run.elapsedMs.toFixed(2)),
    wallClockSec: Number(elapsedSec.toFixed(3)),
    runnerDurationMs: stats.runnerDurationMs !== null ? Number(stats.runnerDurationMs.toFixed(2)) : null,
    maxMs,
    withinBudget: !budgetExceeded,
    exitCode: run.exitCode,
  };

  const countLabel =
    stats.total !== null
      ? `tests=${stats.total} (pass=${stats.pass ?? '?'}, fail=${stats.fail ?? '?'}, skipped=${stats.skipped ?? 0})`
      : 'tests=unknown';
  const runnerLabel =
    stats.runnerDurationMs !== null ? ` | node_runner=${stats.runnerDurationMs.toFixed(1)} ms` : '';
  const modeLabel = reportOnly ? `budget=${maxMs} ms (REPORT-ONLY)` : `budget<=${maxMs} ms (ENFORCED)`;
  const statusTag = testsFailed
    ? 'FAIL (TESTS)'
    : budgetExceeded
      ? reportOnly
        ? 'REPORT-ONLY (OVER BUDGET)'
        : 'FAIL (SLOW)'
      : 'PASS';

  console.log(
    `[fast-gate] ${statusTag} | wall=${run.elapsedMs.toFixed(1)} ms (${elapsedSec.toFixed(3)} s)${runnerLabel} | ${modeLabel} | ${countLabel} | files=${filesToCheck.length} | platform=${process.platform}`,
  );

  if (emitJson) {
    console.log(JSON.stringify(summary));
  }

  if (testsFailed) {
    console.error(`[fast-gate] Fast test suite failed (exit=${run.exitCode}${run.signal ? `, signal=${run.signal}` : ''}).`);
    process.exit(run.exitCode || 1);
  }
  if (!reportOnly && budgetExceeded) {
    console.error(
      `[fast-gate] SPEC-04 wall-clock ${run.elapsedMs.toFixed(1)} ms (${elapsedSec.toFixed(3)} s) exceeded enforced budget ${maxMs} ms.`,
    );
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(`[fast-gate] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
