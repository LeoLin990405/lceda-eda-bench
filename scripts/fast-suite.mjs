#!/usr/bin/env node
/**
 * Balanced 3-shard SPEC-04 Fast Gate manifest (Node >= 22 compatible, zero experimental flags).
 * Runs all 23 fast test files (111+ tests) across 3 parallel `node --test` workers so
 * 2-4 vCPU CI runners avoid both 23x V8 startup overhead and single-core serialization.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const FAST_GATE_SHARDS = [
  [
    'dist/test/sdd-architecture.test.js',
    'dist/test/edd-metrics.test.js',
    'dist/test/bom-optimizer.test.js',
    'dist/test/fix-planner.test.js',
  ],
  [
    'dist/test/signoff-pcba.test.js',
    'dist/test/geometry-guard.test.js',
    'dist/test/mechanical-fit.test.js',
    'dist/test/closure-metrics.test.js',
    'dist/test/error-explainer.test.js',
    'dist/test/power-tree.test.js',
    'dist/test/core-parser-l4.test.js',
    'dist/test/spice-sim.test.js',
  ],
  [
    'dist/test/auto-board-rules.test.js',
    'dist/test/post-layout-parasitics.test.js',
    'dist/test/decision-guard.test.js',
    'dist/test/pcb-deep-engine.test.js',
    'dist/test/pcb-layout-quality.test.js',
    'dist/test/dfm.test.js',
    'dist/test/repair-loop.test.js',
    'dist/test/v050-spice-derating.test.js',
    'dist/test/v080-pin-contract.test.js',
    'dist/test/day10-formal-hardening.test.js',
    'dist/test/ndd-negative.test.js',
  ],
];

export const FAST_GATE_TEST_FILES = FAST_GATE_SHARDS.flat();

export async function runFastShard(shardIndex) {
  const files = FAST_GATE_SHARDS[shardIndex] ?? [];
  for (const rel of files) {
    await import(pathToFileURL(path.join(REPO_ROOT, rel)).href);
  }
}
