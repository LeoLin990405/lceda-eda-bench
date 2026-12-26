import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluatePcbDrc,
  evaluatePcbSyncAndFab,
  isBenignUpstreamEpcb2Error,
} from '../core/pcb-evaluator.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { EdaDriverPort, PcbProbeSnapshot } from '../core/types.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { findTask, TASK_REGISTRY } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const CLEAN_PCB_SNAP: PcbProbeSnapshot = {
  pcbUuid: 'pcb-uuid-1',
  pcbName: 'PCB1',
  componentDesignators: ['C1', 'C2', 'J1', 'J2', 'J3', 'LED1', 'R1', 'R2', 'R3'],
  ratlineCount: 0,
  drcPassed: true,
  drcCategories: [],
  gerberBase64: Buffer.from('PK-gerber').toString('base64'),
  gerberBytes: 23667,
  pickAndPlaceCsv: 'Designator,Mid X,Mid Y\nR1,10,20\n',
  pickAndPlaceBytes: 7796,
  exportErrors: {},
};

test('F2 pure PCB evaluator catches unrouted ratlines, PCB DRC errors, missing footprints, and missing Gerber/PnP', () => {
  assert.equal(
    isBenignUpstreamEpcb2Error({ severity: 'error', code: 'SCHEMA_REQUIRED', id: 'PREFERENCE' }),
    true,
  );
  assert.equal(
    isBenignUpstreamEpcb2Error({ severity: 'error', code: 'HEAD_NOT_JSON', id: 'PREFERENCE' }),
    false,
  );

  const cleanDrc = evaluatePcbDrc(CLEAN_PCB_SNAP, { maxPcbDrcErrors: 0, maxRatlines: 0 });
  assert.equal(cleanDrc.passed, true);

  const brokenDrc = evaluatePcbDrc(
    {
      ...CLEAN_PCB_SNAP,
      drcPassed: false,
      ratlineCount: 4,
      drcCategories: [{ name: 'Connection Error', count: 4, samples: ['I2C_SDA'] }],
    },
    { maxPcbDrcErrors: 0, maxRatlines: 0 },
  );
  assert.equal(brokenDrc.passed, false);
  assert.equal(brokenDrc.pcbDrcErrorCount, 4);
  assert.equal(brokenDrc.ratlineCount, 4);

  const cleanSync = evaluatePcbSyncAndFab(
    CLEAN_PCB_SNAP,
    ['C1', 'C2', 'J1', 'J2', 'J3', 'LED1', 'R1', 'R2', 'R3'],
    { requireSchPcbSync: true, requireGerber: true, requirePickAndPlace: true },
  );
  assert.equal(cleanSync.passed, true);

  const missingFootprint = evaluatePcbSyncAndFab(
    { ...CLEAN_PCB_SNAP, componentDesignators: ['C2', 'J1'], gerberBytes: 0 },
    ['C1', 'C2', 'J1'],
    { requireSchPcbSync: true, requireGerber: true, requirePickAndPlace: true },
  );
  assert.equal(missingFootprint.passed, false);
  assert.deepEqual(missingFootprint.missingOnPcb, ['C1']);
  assert.equal(missingFootprint.gerberOk, false);
});

test('F2/P2-A/P2-B/P2-C/P2-D/v0.9.0 registry includes T6..T10 tasks (40 total across 6 boards) and L1 .epcb2 corruption short-circuits cleanly', async () => {
  assert.equal(TASK_REGISTRY.length, 42);
  const pcbTasks = TASK_REGISTRY.filter((t) => t.category === 'T6_PCB_LAYOUT_FAB');
  const dfmTasks = TASK_REGISTRY.filter((t) => t.category === 'T7_DFM_MANUFACTURING');
  const simTasks = TASK_REGISTRY.filter((t) => t.category === 'T8_PHYSICS_SIMULATION');
  const msTasks = TASK_REGISTRY.filter((t) => t.category === 'T9_MULTISHEET_SYSTEM');
  const indTasks = TASK_REGISTRY.filter((t) => t.category === 'T10_INDUSTRIAL_SI_PI_EMC');
  assert.equal(dfmTasks.length, 2);
  assert.equal(simTasks.length, 5);
  assert.equal(msTasks.length, 4);
  assert.equal(pcbTasks.length, 6);
  assert.equal(indTasks.length, 13);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f2-pcb-l1-'));
  let sessionOpened = false;
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate(filePath) {
      if (filePath.endsWith('.epcb2')) {
        return {
          ok: true,
          value: {
            ok: false,
            summary: { error: 5, warning: 0, info: 0 },
            problems: [
              { severity: 'error', code: 'SCHEMA_REQUIRED', message: 'benign', id: 'PREFERENCE' },
              { severity: 'error', code: 'HEAD_NOT_JSON', message: 'corrupt epcb2 line', fileLine: 999 },
            ],
          },
        };
      }
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      throw new Error('Must not invoke on L1 .epcb2 corruption');
    },
    async withHeadlessSession() {
      sessionOpened = true;
      throw new Error('Must not open headless session on L1 .epcb2 corruption');
    },
  };

  try {
    const task = findTask('T6-pcb-corrupt-epcb2-format')!;
    const report = await judgeProject({
      eprj3Path: path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb', 'I2C_Sensor_Bus_Hub.eprj3'),
      outDir: tmp,
      task,
      driver: mockDriver,
    });
    assert.equal(sessionOpened, false);
    assert.equal(report.verdict, 'FAIL');
    assert.equal(classifyFailure(report).primary, 'FORMAT_CORRUPTION');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
