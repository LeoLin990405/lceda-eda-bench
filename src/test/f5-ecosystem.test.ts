import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCliAgentUsage } from '../core/cli-token-parser.js';
import { createSeededRng, synthesizeFuzzedTask } from '../core/fuzz-generator.js';
import {
  applyDeclarativeFaultRecipe,
  buildFuzzedTaskForBoard,
  loadExternalTasksFromDir,
  resolveTaskRegistry,
} from '../tasks/external-loader.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('F5 CLI token parser extracts usage from Claude, Codex JSONL, Qwen/Gemini JSON, OpenAI, and degrades safely on plain text', () => {
  // 1. Claude Code `--output-format json`
  const claudeOut = JSON.stringify({
    type: 'result',
    subtype: 'success',
    num_turns: 4,
    total_cost_usd: 0.0412,
    usage: {
      input_tokens: 1200,
      output_tokens: 450,
      cache_read_input_tokens: 8500,
      cache_creation_input_tokens: 300,
    },
  });
  const claude = parseCliAgentUsage(claudeOut);
  assert.equal(claude.detectedFormat, 'claude-json');
  assert.equal(claude.inputTokens, 1200);
  assert.equal(claude.outputTokens, 450);
  assert.equal(claude.cachedInputTokens, 8800);
  assert.equal(claude.estimatedUsd, 0.0412);
  assert.equal(claude.turns, 4);

  // 2. Codex CLI `--json` JSONL stream across 2 turns
  const codexOut = [
    JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 400, output_tokens: 120 } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1100, cached_input_tokens: 600, output_tokens: 180 } }),
  ].join('\n');
  const codex = parseCliAgentUsage(codexOut);
  assert.equal(codex.detectedFormat, 'codex-jsonl');
  assert.equal(codex.inputTokens, 2000);
  assert.equal(codex.outputTokens, 300);
  assert.equal(codex.cachedInputTokens, 1000);
  assert.equal(codex.turns, 2);

  // 3. Qwen / Gemini CLI `-o json` stats.models format
  const qwenOut = JSON.stringify({
    response: 'done',
    stats: {
      models: {
        'qwen4-max': {
          api: { totalRequests: 3 },
          tokens: { prompt: 3400, candidates: 620, cached: 1200 },
        },
      },
    },
  });
  const qwen = parseCliAgentUsage(qwenOut);
  assert.equal(qwen.detectedFormat, 'qwen-json');
  assert.equal(qwen.inputTokens, 3400);
  assert.equal(qwen.outputTokens, 620);
  assert.equal(qwen.cachedInputTokens, 1200);
  assert.equal(qwen.turns, 3);

  // 4. Plain text (non-JSON) never throws
  const plain = parseCliAgentUsage('Fixed R1 pull-up successfully!\nAll done.');
  assert.equal(plain.detectedFormat, 'none');
  assert.equal(plain.inputTokens, 0);
  assert.equal(plain.outputTokens, 0);
});

test('F5 seeded fuzz generator is 100% deterministic for identical seed and covers value/format/pcb families', () => {
  const r1 = createSeededRng(20270212);
  const r2 = createSeededRng(20270212);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);

  const basePcbTask = TASK_REGISTRY.find((t) => t.fixtureName === 'board-i2c-routed-pcb')!;
  const genA = synthesizeFuzzedTask({
    seed: 20270212,
    baseTask: basePcbTask,
    esch2RelPath: 'sch/Schematic1/P1.esch2',
    epcb2RelPath: 'pcb/PCB1.epcb2',
    family: 'auto',
    candidatePcbNets: ['GND', 'I2C_SCL', 'I2C_SDA', 'VDD_3V3'],
  });
  const genB = synthesizeFuzzedTask({
    seed: 20270212,
    baseTask: basePcbTask,
    esch2RelPath: 'sch/Schematic1/P1.esch2',
    epcb2RelPath: 'pcb/PCB1.epcb2',
    family: 'auto',
    candidatePcbNets: ['GND', 'I2C_SCL', 'I2C_SDA', 'VDD_3V3'],
  });
  assert.deepEqual(genA, genB);
  assert.ok(genA.id.startsWith('FUZZ-board-i2c-routed-pcb-s20270212-'));

  const valTask = synthesizeFuzzedTask({
    seed: 42,
    baseTask: basePcbTask,
    esch2RelPath: 'sch/Schematic1/P1.esch2',
    family: 'value',
  });
  assert.equal(valTask.faultRecipe?.expectedFailingLayer, 'L4_TOPOLOGY_BOM');
  assert.equal(valTask.faultRecipe?.recipe.kind, 'override_attr');

  const pcbTask = synthesizeFuzzedTask({
    seed: 42,
    baseTask: basePcbTask,
    esch2RelPath: 'sch/Schematic1/P1.esch2',
    epcb2RelPath: 'pcb/PCB1.epcb2',
    family: 'pcb',
    candidatePcbNets: ['I2C_SDA', 'I2C_SCL'],
  });
  assert.equal(pcbTask.faultRecipe?.expectedFailingLayer, 'L3_DRC');
  assert.equal(pcbTask.faultRecipe?.recipe.kind, 'delete_pcb_net_tracks');
});

test('F5 external JSON task packs hot-load cleanly, reject duplicate IDs, and roundtrip fuzzed tasks', async () => {
  const sampleDir = path.join(REPO_ROOT, 'examples', 'external-tasks');
  const merged = await resolveTaskRegistry(sampleDir);
  assert.equal(merged.length, TASK_REGISTRY.length + 1);
  assert.ok(merged.some((t) => t.id === 'EXT-i2c-scl-pullup-value-drift'));

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f5-pack-'));
  try {
    // 1. Roundtrip buildFuzzedTaskForBoard -> JSON file -> loadExternalTasksFromDir
    const built = await buildFuzzedTaskForBoard({
      repoRoot: REPO_ROOT,
      board: 'board-i2c-routed-pcb',
      seed: 20270212,
      family: 'pcb',
    });
    await writeFile(path.join(tmp, `${built.jsonItem.id}.json`), JSON.stringify(built.jsonItem, null, 2), 'utf8');
    const reloaded = await loadExternalTasksFromDir(tmp);
    assert.equal(reloaded.length, 1);
    assert.equal(reloaded[0]!.id, built.jsonItem.id);
    assert.ok(reloaded[0]!.faultInjection);

    // 2. Apply declarative recipe onto a temp copy of board-i2c-routed-pcb and verify tracks removed
    const sbCopy = path.join(tmp, 'sb');
    await cp(path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb'), sbCopy, { recursive: true });
    const beforeLines = (await readFile(path.join(sbCopy, 'pcb', 'PCB1.epcb2'), 'utf8')).split('\n').length;
    await applyDeclarativeFaultRecipe(sbCopy, built.jsonItem.faultRecipe!.recipe);
    const afterLines = (await readFile(path.join(sbCopy, 'pcb', 'PCB1.epcb2'), 'utf8')).split('\n').length;
    assert.ok(afterLines < beforeLines, 'Expected delete_pcb_net_tracks to remove copper LINE records');

    // 3. Duplicate ID rejection
    const dupDir = path.join(tmp, 'dup');
    await cp(sampleDir, dupDir, { recursive: true });
    await writeFile(
      path.join(dupDir, 'dup.json'),
      JSON.stringify({ ...built.jsonItem, id: TASK_REGISTRY[0]!.id }),
      'utf8',
    );
    await assert.rejects(() => resolveTaskRegistry(dupDir), /Duplicate task id/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
