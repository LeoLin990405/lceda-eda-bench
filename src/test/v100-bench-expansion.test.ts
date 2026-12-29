import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { REFERENCE_BOARD_CONTRACTS } from '../core/board-contracts.js';
import { reconcileBomWithVision } from '../core/bom-reconcile.js';
import { TASK_REGISTRY, findTask } from '../tasks/registry.js';
import {
  BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT,
  T10_ECOSYSTEM_TASKS,
} from '../tasks/t10-ecosystem-tasks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('v1.0.0 benchmark expansion: 60 unique tasks across 7 real .eprj3 boards and 10 categories (T1–T10)', async () => {
  assert.equal(T10_ECOSYSTEM_TASKS.length, 10);
  assert.equal(TASK_REGISTRY.length, 60);

  // Zero duplicate task IDs and zero duplicate fault injection IDs
  const taskIds = new Set(TASK_REGISTRY.map((t) => t.id));
  assert.equal(taskIds.size, 60, 'Duplicate task ID detected in TASK_REGISTRY');

  const faultIds = new Set<string>();
  for (const t of TASK_REGISTRY) {
    assert.ok(t.prompt.trim().length >= 20, `Task ${t.id} prompt too short`);
    assert.ok(t.faultInjection, `Task ${t.id} missing faultInjection`);
    assert.ok(!faultIds.has(t.faultInjection.id), `Duplicate faultInjection id: ${t.faultInjection.id}`);
    faultIds.add(t.faultInjection.id);
    assert.ok(typeof findTask(t.id) === 'object', `findTask(${t.id}) failed`);

    // Every task's .eprj3 fixture must exist on disk
    const eprj3Path = path.join(REPO_ROOT, 'fixtures', t.fixtureName, t.eprj3Filename);
    await access(eprj3Path);
  }

  // Exact 7 boards and 10 categories covered
  const boards = new Set(TASK_REGISTRY.map((t) => t.fixtureName));
  const categories = new Set(TASK_REGISTRY.map((t) => t.category));
  assert.equal(boards.size, 7);
  assert.equal(categories.size, 10);

  // Verify Board #7 LCSC snapshot includes Sheet 1 + Sheet 2 parts plus deterministic OOS & 6.3V fault fixtures
  for (const code of [
    'C124378', 'C12624', 'C14663', 'C15850', 'C165948', 'C21190', 'C23186', 'C6186', 'C8678',
    'C160404', 'C2286', 'C22975', 'C23162', 'C88888888', 'C77777777',
  ]) {
    assert.ok(code in BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT, `Missing LCSC snapshot entry: ${code}`);
  }
  assert.equal(BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT.C88888888?.stock, 0);
  assert.equal(BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT.C77777777?.ratedVoltageV, 6.3);
});

test('v1.0.0 Reference Board Contracts: 4 real-board contracts (incl. ws-ref-spi-display), <= 220 LOC, and SPI display reconciliation', async () => {
  assert.equal(REFERENCE_BOARD_CONTRACTS.length, 4);
  const ids = REFERENCE_BOARD_CONTRACTS.map((c) => c.id);
  assert.deepEqual(ids, [
    'ws-ref-pico-2w',
    'ws-ref-xiaobao-rk3566',
    'ws-ref-rk3568',
    'ws-ref-spi-display',
  ]);

  for (const contract of REFERENCE_BOARD_CONTRACTS) {
    assert.equal(contract.kind, 'real_board_contract');
    assert.ok(contract.expectedBom.length >= 7, `${contract.id} expectedBom should have >= 7 entries`);
    assert.ok((contract.powerRails?.length ?? 0) >= 3, `${contract.id} missing powerRails`);
    assert.ok((contract.interfaces?.length ?? 0) >= 3, `${contract.id} missing interfaces`);
    const desSet = new Set(contract.expectedBom.map((c) => c.designator));
    assert.equal(desSet.size, contract.expectedBom.length, `Duplicate designator in ${contract.id}`);
  }

  // Reconcile the new SPI/I2C Display Module contract against a realistic VLM detection payload
  const disp = REFERENCE_BOARD_CONTRACTS.find((c) => c.id === 'ws-ref-spi-display')!;
  const rec = reconcileBomWithVision(
    disp.expectedBom,
    {
      boardIdentityGuess: '2.8-inch SPI TFT Display Module',
      estimatedComplexity: '2-layer display breakout',
      detectedComponents: [
        { designatorGuess: 'U1', silkscreenMarking: 'XPT2046', category: 'other', packageGuess: 'TSSOP-16', confidence: 0.94, notes: 'Touch controller' },
        { designatorGuess: 'U2', silkscreenMarking: 'AMS1117 3.3', category: 'pmic_power', packageGuess: 'SOT-223', confidence: 0.96, notes: '3.3V LDO' },
        { designatorGuess: 'Q1', silkscreenMarking: 'J3Y', category: 'other', packageGuess: 'SOT-23-3', confidence: 0.89, notes: 'Backlight transistor' },
      ],
      suspectedDefects: [],
      powerAndInterfaces: ['SPI', 'FPC', '3.3V'],
      overallNotes: 'Clean display module backside',
    },
    [],
  );
  assert.equal(rec.matchedCount, 3);
  assert.equal(rec.mismatchCount, 0);
  assert.equal(rec.totalExpected, disp.expectedBom.length);

  // Enforce <= 220 LOC discipline on src/core/board-contracts.ts
  const contractsSrc = await readFile(path.join(REPO_ROOT, 'src', 'core', 'board-contracts.ts'), 'utf8');
  const loc = contractsSrc.split('\n').length;
  assert.ok(loc <= 220, `src/core/board-contracts.ts is ${loc} LOC (limit: 220)`);
});

test('v1.0.0 competition & benchmark documentation deliverables exist and carry mandatory hashtag', async () => {
  for (const rel of [
    'docs/BENCHMARK_COMPARISON.md',
    'docs/COMPETITION_AUDIT.md',
    'docs/ACCEPTANCE.md',
  ]) {
    const content = await readFile(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(content.length > 500, `${rel} unexpectedly short`);
    assert.ok(content.includes('#嘉立创EDA AI生态热身赛'), `${rel} missing mandatory competition hashtag`);
  }
});
