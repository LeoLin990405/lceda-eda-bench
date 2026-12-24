import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import {
  computeRepairConvergenceMetrics,
  decideRepairLoopStep,
} from '../core/repair-loop.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { runGuardedRepairLoop } from '../runners/repair-orchestrator.js';
import { findTask } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeReport(verdict: 'PASS' | 'FAIL' | 'ERROR', score: number, errCode?: string): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'r',
    timestamp: '2026-12-24T00:00:00.000Z',
    taskId: 't1',
    projectPath: '/tmp/p.eprj3',
    cliVersion: '4.1.128',
    verdict,
    score,
    totalDurationMs: 500,
    layers: [
      {
        layer: 'L1_FORMAT',
        verdict: errCode === 'SYNTAX_ERR' ? 'FAIL' : 'PASS',
        summary: errCode === 'SYNTAX_ERR' ? 'corrupt' : 'ok',
        durationMs: 10,
        metrics: {},
        findings: errCode === 'SYNTAX_ERR' ? [{ severity: 'error', code: 'SYNTAX_ERR', message: 'bad json' }] : [],
      },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L3_DRC', verdict: verdict === 'ERROR' ? 'ERROR' : 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: errCode === 'NET_OPEN' ? 'FAIL' : 'PASS',
        summary: errCode === 'NET_OPEN' ? 'open net' : 'ok',
        durationMs: 10,
        metrics: {},
        findings: errCode === 'NET_OPEN' ? [{ severity: 'error', code: 'NET_OPEN', message: 'broken SDA' }] : [],
      },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
    ],
    artifacts: {},
  };
}

test('P2-F pure repair-loop controller handles ROLLBACK_AND_RETRY, ACCEPT_AND_STOP, and ABORT_INFRA_ERROR', () => {
  const baseFail = makeReport('FAIL', 70, 'NET_OPEN');
  const regressed = makeReport('FAIL', 46, 'SYNTAX_ERR');
  const fixed = makeReport('PASS', 100);
  const crashed = makeReport('ERROR', 0);

  // 1. Regression triggers rollback + structured feedback
  const d1 = computeHardwareDiff({ baseLabel: 'c0', headLabel: 'a1', baseReport: baseFail, headReport: regressed });
  const s1 = decideRepairLoopStep({ attempt: 1, maxAttempts: 3, baselineReport: baseFail, candidateReport: regressed, diff: d1 });
  assert.equal(s1.action, 'ROLLBACK_AND_RETRY');
  assert.ok(s1.feedbackPrompt.includes('ROLLED BACK'));

  // 2. Convergence triggers ACCEPT_AND_STOP
  const d2 = computeHardwareDiff({ baseLabel: 'c0', headLabel: 'a2', baseReport: baseFail, headReport: fixed });
  const s2 = decideRepairLoopStep({ attempt: 2, maxAttempts: 3, baselineReport: baseFail, candidateReport: fixed, diff: d2 });
  assert.equal(s2.action, 'ACCEPT_AND_STOP');

  // 3. Infra error triggers ABORT_INFRA_ERROR (INV-EDD-1/2)
  const d3 = computeHardwareDiff({ baseLabel: 'c0', headLabel: 'a1', baseReport: baseFail, headReport: crashed });
  const s3 = decideRepairLoopStep({ attempt: 1, maxAttempts: 3, baselineReport: baseFail, candidateReport: crashed, diff: d3 });
  assert.equal(s3.action, 'ABORT_INFRA_ERROR');

  const conv = computeRepairConvergenceMetrics(70, [
    {
      attempt: 1,
      baselineScore: 70,
      candidateScore: 46,
      scoreDelta: -24,
      candidateVerdict: 'FAIL',
      diffGateVerdict: 'REGRESSION',
      action: 'ROLLBACK_AND_RETRY',
      rolledBack: true,
      reason: s1.reason,
      newFindingsCount: 1,
      resolvedFindingsCount: 0,
      durationMs: 100,
    },
    {
      attempt: 2,
      baselineScore: 70,
      candidateScore: 100,
      scoreDelta: 30,
      candidateVerdict: 'PASS',
      diffGateVerdict: 'IMPROVED',
      action: 'ACCEPT_AND_STOP',
      rolledBack: false,
      reason: s2.reason,
      newFindingsCount: 0,
      resolvedFindingsCount: 1,
      durationMs: 100,
    },
  ]);
  assert.equal(conv.passAt1, false);
  assert.equal(conv.converged, true);
  assert.equal(conv.rollbackCount, 1);
  assert.deepEqual(conv.scoreTrajectory, [70, 46, 100]);
  assert.equal(conv.netScoreGain, 30);
});

test('P2-F runGuardedRepairLoop atomically rolls back corrupt patch on disk and converges on retry with verified SHA-256 ledger', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-p2f-loop-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const BROKEN_NL = JSON.stringify({
    version: '2.0.0',
    projectId: 'p2f-test',
    components: {
      j1: { props: { Designator: 'J1', Value: 'HDR-4P', 'Supplier Part': 'C125653' }, pinInfoMap: { '1': { number: '1', name: 'VDD', net: 'VDD_3V3' }, '2': { number: '2', name: 'GND', net: 'GND' }, '3': { number: '3', name: 'SDA', net: 'I2C_SDA' }, '4': { number: '4', name: 'SCL', net: 'I2C_SCL' } } },
      j2: { props: { Designator: 'J2', Value: 'QWIIC', 'Supplier Part': 'C171784' }, pinInfoMap: { '1': { number: '1', name: 'GND', net: 'GND' }, '2': { number: '2', name: 'VDD', net: 'VDD_3V3' }, '3': { number: '3', name: 'SDA', net: 'I2C_SDA' }, '4': { number: '4', name: 'SCL', net: 'I2C_SCL' } } },
      j3: { props: { Designator: 'J3', Value: 'QWIIC', 'Supplier Part': 'C171784' }, pinInfoMap: { '1': { number: '1', name: 'GND', net: 'GND' }, '2': { number: '2', name: 'VDD', net: 'VDD_3V3' }, '3': { number: '3', name: 'SDA', net: 'I2C_SDA' }, '4': { number: '4', name: 'SCL', net: 'I2C_SCL' } } },
      r1: { props: { Designator: 'R1', Value: '4.7k', 'Supplier Part': 'C23162' }, pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SDA_OPEN' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } } },
      r2: { props: { Designator: 'R2', Value: '4.7k', 'Supplier Part': 'C23162' }, pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SCL' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } } },
      r3: { props: { Designator: 'R3', Value: '2k', 'Supplier Part': 'C23702' }, pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'LED_A' } } },
      c1: { props: { Designator: 'C1', Value: '10uF', 'Supplier Part': 'C15850' }, pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } } },
      c2: { props: { Designator: 'C2', Value: '100nF', 'Supplier Part': 'C15331' }, pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } } },
      led1: { props: { Designator: 'LED1', Value: 'RED', 'Supplier Part': 'C2659' }, pinInfoMap: { A: { number: 'A', name: 'A', net: 'LED_A' }, K: { number: 'K', name: 'K', net: 'GND' } } },
    },
  });
  const FIXED_NL = BROKEN_NL.replace('I2C_SDA_OPEN', 'I2C_SDA');

  let activeEsch2 = '';
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate(filePath) {
      activeEsch2 = filePath;
      const content = await readFile(filePath, 'utf8');
      if (content.includes('BAD_CORRUPT_PATCH')) {
        return {
          ok: true,
          value: {
            ok: false,
            summary: { error: 1, warning: 0, info: 0 },
            problems: [{ severity: 'error', code: 'SYNTAX_CORRUPT', message: 'Corrupt patch line', fileLine: 999 }],
          },
        };
      }
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      const content = await readFile(activeEsch2, 'utf8');
      const isFixed = !content.includes('I2C_SDA_OPEN');
      return {
        ok: true,
        value: {
          projectUuid: 'u',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 9, overlaps: [] },
          drcViolations: [],
          netlistText: isFixed ? FIXED_NL : BROKEN_NL,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7k,C23162\n1,R2,4.7k,C23162\n1,R3,2k,C23702\n',
          pngBase64: Buffer.from('png').toString('base64'),
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(_p, fn, hooks) {
      await hooks?.onOpen?.('sid');
      try {
        return await fn('sid');
      } finally {
        await hooks?.onClose?.('sid', true);
      }
    },
  };

  try {
    const task = findTask('T1-i2c-missing-sda-pullup')!;
    let attempt2SawCleanDisk = false;
    let attempt2SawRollbackPrompt = false;

    const outDir = path.join(tmp, 'loop-out');
    const res = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir,
      vendor: 'mock-conductor',
      injectFault: true,
      maxAttempts: 3,
      driverPort: mockDriver,
      cliVersionOverride: '4.1.128-mock',
      patchRunner: async (ctx) => {
        const esch2 = path.join(ctx.sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        if (ctx.attempt === 1) {
          // Bad patch corrupts L1 format
          await appendFile(esch2, '\nBAD_CORRUPT_PATCH||BROKEN|\n', 'utf8');
        } else if (ctx.attempt === 2) {
          const text = await readFile(esch2, 'utf8');
          attempt2SawCleanDisk = !text.includes('BAD_CORRUPT_PATCH');
          attempt2SawRollbackPrompt = ctx.feedbackPrompt.includes('ROLLED BACK');
          await writeFile(esch2, text.replaceAll('I2C_SDA_OPEN', 'I2C_SDA'), 'utf8');
        }
        return { inputTokens: 200, outputTokens: 50, estimatedUsd: 0.0005, turns: 1, toolCalls: 1 };
      },
    });

    assert.equal(attempt2SawCleanDisk, true, 'Expected Attempt 2 to observe rolled-back clean P1.esch2 on disk');
    assert.equal(attempt2SawRollbackPrompt, true, 'Expected Attempt 2 to receive rollback feedback prompt');
    assert.equal(res.summary.verdict, 'PASS');
    assert.equal(res.convergence.passAt1, false);
    assert.equal(res.convergence.converged, true);
    assert.equal(res.convergence.rollbackCount, 1);
    assert.equal(res.iterations.length, 2);
    assert.equal(res.iterations[0]!.rolledBack, true);
    assert.equal(res.iterations[1]!.action, 'ACCEPT_AND_STOP');

    const ledgerRes = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
    assert.equal(ledgerRes.ok, true);
    const eventsText = await readFile(path.join(outDir, 'events.jsonl'), 'utf8');
    assert.ok(eventsText.includes('SNAPSHOT_CREATED'));
    assert.ok(eventsText.includes('REGRESSION_ROLLBACK'));
    assert.ok(eventsText.includes('REPAIR_CONVERGED'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
