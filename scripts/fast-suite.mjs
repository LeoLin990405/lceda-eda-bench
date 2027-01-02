#!/usr/bin/env node
/**
 * Single-process SPEC-04 Fast Gate suite loader (Node >= 22 compatible, zero experimental flags).
 * Imports all 23 pure/offline fast test modules into one `node --test` worker so
 * 2-vCPU CI runners avoid 23x V8 cold-start overhead while executing all 111+ tests.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const FAST_GATE_TEST_FILES = [
  'dist/test/sdd-architecture.test.js',
  'dist/test/edd-metrics.test.js',
  'dist/test/signoff-pcba.test.js',
  'dist/test/auto-board-rules.test.js',
  'dist/test/bom-optimizer.test.js',
  'dist/test/fix-planner.test.js',
  'dist/test/geometry-guard.test.js',
  'dist/test/mechanical-fit.test.js',
  'dist/test/post-layout-parasitics.test.js',
  'dist/test/closure-metrics.test.js',
  'dist/test/error-explainer.test.js',
  'dist/test/power-tree.test.js',
  'dist/test/decision-guard.test.js',
  'dist/test/core-parser-l4.test.js',
  'dist/test/spice-sim.test.js',
  'dist/test/pcb-deep-engine.test.js',
  'dist/test/pcb-layout-quality.test.js',
  'dist/test/dfm.test.js',
  'dist/test/repair-loop.test.js',
  'dist/test/v050-spice-derating.test.js',
  'dist/test/v080-pin-contract.test.js',
  'dist/test/day10-formal-hardening.test.js',
  'dist/test/ndd-negative.test.js',
];

if (process.argv.some((arg) => arg.endsWith('fast-suite.mjs'))) {
  for (const rel of FAST_GATE_TEST_FILES) {
    await import(pathToFileURL(path.join(REPO_ROOT, rel)).href);
  }
}
