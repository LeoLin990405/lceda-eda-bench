import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { evaluateL2Layout } from '../judge/layer-evaluators.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('P2-C discovers both P1.esch2 and P2.esch2 in 5th multi-sheet fixture and tracks multi-sheet L2 metrics', async () => {
  const eprj3 = path.join(REPO_ROOT, 'fixtures', 'board-multisheet-sensor-node', 'MultiSheet_Sensor_Node.eprj3');
  const files = await discoverEprj3Files(eprj3);
  assert.equal(files.esch2Files.length, 2);
  assert.ok(files.esch2Files.some((f) => f.endsWith('P1.esch2')));
  assert.ok(files.esch2Files.some((f) => f.endsWith('P2.esch2')));

  const l2 = evaluateL2Layout(
    {
      projectUuid: 'ms',
      persisted: { ok: true },
      consistent: { ok: true },
      overlaps: { checkedCount: 20, overlaps: [], sheetCount: 2, sheetNames: ['P1', 'P2'] },
      drcViolations: [],
      netlistText: null,
      bomCsvText: null,
      pngBase64: null,
      exportErrors: {},
    },
    undefined,
    120,
  );
  assert.equal(l2.verdict, 'PASS');
  assert.equal(l2.metrics.sheetCount, 2);
  assert.equal(l2.metrics.checkedComponents, 20);
  assert.ok(l2.summary.includes('across 2 sheets'));

  const msTasks = TASK_REGISTRY.filter((t) => t.category === 'T9_MULTISHEET_SYSTEM');
  assert.equal(msTasks.length, 3);
});
