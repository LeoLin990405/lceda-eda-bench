import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeRepairConvergenceMetrics,
} from '../core/repair-loop.js';
import type {
  EdaDriverPort,
  LlmProviderPort,
  TaskSpec,
  TrialSummaryRecord,
} from '../core/types.js';
import { buildVendorLeaderboard } from '../eval/edd-metrics.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { ProviderInfraError } from '../providers/http-client.js';
import { runGuardedRepairLoop } from '../runners/repair-orchestrator.js';
import { findTask } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function mkComp(
  designator: string,
  value: string,
  pins: Array<[string, string]>,
): Record<string, unknown> {
  return {
    props: { Designator: designator, Value: value, 'Manufacturer Part': value },
    pinInfoMap: Object.fromEntries(
      pins.map(([name, net], i) => [String(i + 1), { number: String(i + 1), name, net }]),
    ),
  };
}

function mkNetlist(components: Record<string, unknown>): string {
  return JSON.stringify({ version: '2.0.0', components });
}

function makeImmutableR1Task(): TaskSpec {
  const base = findTask('T1-555-broken-cc1')!;
  return {
    ...base,
    assertions: {
      requiredDesignators: ['R1'],
      immutableDesignators: ['R1'],
      connections: [],
      noShorts: [],
      bomConstraints: [],
    },
  };
}

function makeNoopProvider(onPrompt?: (prompt: string) => void): LlmProviderPort {
  return {
    vendorId: 'dummy',
    displayName: 'Dummy Provider',
    model: 'stub-model',
    async complete(messages) {
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => m.content)
        .join('\n');
      onPrompt?.(userText);
      return { content: 'done', toolCalls: [], inputTokens: 10, outputTokens: 5, estimatedUsd: 0 };
    },
  };
}

test('BUG-AUD-02 [P0]: Reference Harness PASS candidate with immutable designator drift MUST roll back and NEVER report converged/PASS', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud02-drift-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const task = makeImmutableR1Task();
    let invokeCount = 0;
    const driverPort: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async withHeadlessSession(_p, fn, hooks) {
        await hooks?.onOpen?.('owned');
        try {
          return await fn('owned');
        } finally {
          await hooks?.onClose?.('owned', true);
        }
      },
      async invokeCode() {
        invokeCount++;
        const isBaseline = invokeCount === 1;
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: isBaseline ? [{ type: 'error', rule: 'demo', message: 'fixture drc error' }] : [],
            exportErrors: {},
            // Candidate fixes DRC (so 5-layer verdict is PASS) but mutates immutable R1: 1k -> 2k
            netlistText: mkNetlist({
              r: mkComp('R1', isBaseline ? '1k' : '2k', [
                ['1', 'GND'],
                ['2', 'SIG'],
              ]),
            }),
            bomCsvText: `Quantity,Designator,Value\n1,R1,${isBaseline ? '1k' : '2k'}\n`,
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    const outDir = path.join(tmp, 'repair-out');
    const res = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir,
      vendor: 'dummy',
      injectFault: false,
      maxAttempts: 1,
      driverPort,
      providerPort: makeNoopProvider(),
    });

    assert.equal(invokeCount, 2, 'Should judge baseline once and candidate once without redundant re-judge');
    assert.equal(res.iterations.length, 1);
    assert.equal(res.iterations[0]!.candidateVerdict, 'PASS');
    assert.equal(res.iterations[0]!.diffGateVerdict, 'REGRESSION');
    assert.equal(res.iterations[0]!.action, 'ROLLBACK_AND_RETRY');
    assert.equal(res.iterations[0]!.rolledBack, true, 'Rejected PASS candidate MUST be marked rolledBack=true');

    // Budget exhausted -> MUST return last valid checkpoint (FAIL, score 75), NEVER PASS/100
    assert.equal(res.summary.verdict, 'FAIL');
    assert.equal(res.summary.score, 75);
    assert.equal(res.finalReport.verdict, 'FAIL');
    assert.equal(res.finalReport.score, 75);
    assert.equal(res.convergence.converged, false);
    assert.equal(res.convergence.passAt1, false);
    assert.equal(res.convergence.rollbackCount, 1);
    assert.equal(res.convergence.checkpointPromotions, 0);
    assert.equal(res.convergence.finalScore, 75);

    const diskSummary = JSON.parse(await readFile(path.join(outDir, 'trial-summary.json'), 'utf8')) as TrialSummaryRecord;
    assert.equal(diskSummary.verdict, 'FAIL');
    assert.equal(diskSummary.score, 75);

    const ledgerCheck = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
    assert.equal(ledgerCheck.ok, true);
    const eventsText = await readFile(path.join(outDir, 'events.jsonl'), 'utf8');
    assert.ok(eventsText.includes('REGRESSION_ROLLBACK'), 'Expected REGRESSION_ROLLBACK event in ledger');
    assert.ok(!eventsText.includes('REPAIR_CONVERGED'), 'Rejected candidate MUST NOT emit REPAIR_CONVERGED');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-02 [P0]: Rollback feeds immutable-drift feedback to attempt 2 and converges cleanly when drift is removed (plus clean pass@1 control)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud02-retry-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const task = makeImmutableR1Task();

    // Case A: attempt 1 drifts R1 (1k -> 2k) and rolls back; attempt 2 receives feedback and fixes cleanly with R1=1k
    let stepA = 0;
    const promptsSeen: string[] = [];
    const driverA: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async withHeadlessSession(_p, fn) {
        return await fn('owned');
      },
      async invokeCode() {
        stepA++;
        const r1Val = stepA === 2 ? '2k' : '1k';
        const drcViolations = stepA === 1 ? [{ type: 'error', rule: 'demo', message: 'fixture drc' }] : [];
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations,
            exportErrors: {},
            netlistText: mkNetlist({
              r: mkComp('R1', r1Val, [
                ['1', 'GND'],
                ['2', 'SIG'],
              ]),
            }),
            bomCsvText: `Quantity,Designator,Value\n1,R1,${r1Val}\n`,
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    const outA = path.join(tmp, 'retry-pass');
    const resA = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir: outA,
      vendor: 'dummy',
      injectFault: false,
      maxAttempts: 2,
      driverPort: driverA,
      providerPort: makeNoopProvider((p) => promptsSeen.push(p)),
    });

    assert.equal(resA.iterations.length, 2);
    assert.equal(resA.iterations[0]!.action, 'ROLLBACK_AND_RETRY');
    assert.equal(resA.iterations[0]!.rolledBack, true);
    assert.equal(resA.iterations[1]!.action, 'ACCEPT_AND_STOP');
    assert.equal(resA.iterations[1]!.rolledBack, false);
    assert.equal(resA.summary.verdict, 'PASS');
    assert.equal(resA.summary.score, 100);
    assert.equal(resA.convergence.converged, true);
    assert.equal(resA.convergence.passAt1, false);
    assert.equal(resA.convergence.rollbackCount, 1);
    assert.ok(
      promptsSeen.some((p) => p.includes('ROLLED BACK') && p.includes('R1')),
      'Attempt 2 prompt must include immutable-drift rollback feedback for R1',
    );
    const eventsA = await readFile(path.join(outA, 'events.jsonl'), 'utf8');
    assert.ok(eventsA.includes('REGRESSION_ROLLBACK'));
    assert.ok(eventsA.includes('REPAIR_CONVERGED'));
    assert.equal((await verifyEventLedger(path.join(outA, 'events.jsonl'))).ok, true);

    // Case B: clean pass@1 control (no immutable drift -> converges immediately)
    let stepB = 0;
    const driverB: EdaDriverPort = {
      ...driverA,
      async invokeCode() {
        stepB++;
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: stepB === 1 ? [{ type: 'error', rule: 'demo', message: 'fixture drc' }] : [],
            exportErrors: {},
            netlistText: mkNetlist({
              r: mkComp('R1', '1k', [
                ['1', 'GND'],
                ['2', 'SIG'],
              ]),
            }),
            bomCsvText: 'Quantity,Designator,Value\n1,R1,1k\n',
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    const outB = path.join(tmp, 'clean-pass');
    const resB = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir: outB,
      vendor: 'dummy',
      injectFault: false,
      maxAttempts: 1,
      driverPort: driverB,
      providerPort: makeNoopProvider(),
    });

    assert.equal(resB.summary.verdict, 'PASS');
    assert.equal(resB.summary.score, 100);
    assert.equal(resB.convergence.converged, true);
    assert.equal(resB.convergence.passAt1, true);
    assert.equal(resB.convergence.rollbackCount, 0);
    assert.equal(resB.iterations[0]!.action, 'ACCEPT_AND_STOP');
    assert.equal(resB.iterations[0]!.rolledBack, false);
    assert.ok((await readFile(path.join(outB, 'events.jsonl'), 'utf8')).includes('REPAIR_CONVERGED'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-02 [P0]: ACCEPT_AND_CONTINUE promotes partial progress in Reference Harness and preserves checkpoint if attempt 2 regresses', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud02-promote-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const task: TaskSpec = {
      ...findTask('T1-555-broken-cc1')!,
      assertions: {
        requiredDesignators: ['R1', 'R2'],
        immutableDesignators: ['R1'],
        connections: [],
        noShorts: [],
        bomConstraints: [{ id: 'r2-val', designator: 'R2', description: 'R2 must be 10k', expectedPattern: '\\b10k\\b' }],
      },
    };

    let invokeCount = 0;
    let attempt2SawPromotedMarker = false;
    let lastEsch2 = '';
    const driverPort: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate(filePath) {
        lastEsch2 = filePath;
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async withHeadlessSession(_p, fn) {
        return await fn('owned');
      },
      async invokeCode() {
        invokeCount++;
        const esch2Content = lastEsch2 ? await readFile(lastEsch2, 'utf8') : '';
        if (invokeCount === 3) {
          attempt2SawPromotedMarker = esch2Content.includes('PROMOTED_MARKER_ATTEMPT1');
        }
        // Baseline (1): DRC error + R2=1k (L3 FAIL + L4 FAIL -> score 45)
        // Attempt 1 (2): DRC fixed, R2 still 1k (L3 PASS, L4 FAIL -> score 70 -> ACCEPT_AND_CONTINUE)
        // Attempt 2 (3): DRC fixed, R2=10k (PASS 100), BUT immutable R1 drifted 1k -> 2k (-> ROLLBACK_AND_RETRY)
        const drcViolations = invokeCount === 1 ? [{ type: 'error', rule: 'demo', message: 'drc err' }] : [];
        const r1Val = invokeCount === 3 ? '2k' : '1k';
        const r2Val = invokeCount === 3 ? '10k' : '1k';
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 2, overlaps: [] },
            drcViolations,
            exportErrors: {},
            netlistText: mkNetlist({
              r1: mkComp('R1', r1Val, [
                ['1', 'GND'],
                ['2', 'SIG'],
              ]),
              r2: mkComp('R2', r2Val, [
                ['1', 'SIG'],
                ['2', 'VCC'],
              ]),
            }),
            bomCsvText: `Quantity,Designator,Value\n1,R1,${r1Val}\n1,R2,${r2Val}\n`,
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    // Provider inserts a harmless comment token via replace_esch2_text on attempt 1 so we verify disk sync!
    let turn = 0;
    const providerPort: LlmProviderPort = {
      vendorId: 'dummy',
      displayName: 'Dummy',
      model: 'stub',
      async complete() {
        turn++;
        if (turn === 1) {
          return {
            content: 'applying partial fix',
            toolCalls: [{ id: 'tc1', name: 'replace_esch2_text', arguments: { find: 'DOCHEAD', replace: 'DOCHEAD_PROMOTED_MARKER_ATTEMPT1' } }],
            inputTokens: 10,
            outputTokens: 10,
            estimatedUsd: 0,
          };
        }
        return { content: 'done', toolCalls: [], inputTokens: 10, outputTokens: 5, estimatedUsd: 0 };
      },
    };

    const outDir = path.join(tmp, 'promote-then-rollback');
    const res = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir,
      vendor: 'dummy',
      injectFault: false,
      maxAttempts: 2,
      driverPort,
      providerPort,
    });

    assert.equal(attempt2SawPromotedMarker, true, 'Attempt 2 harness sandbox must inherit Attempt 1 promoted checkpoint');
    assert.equal(res.iterations.length, 2);
    assert.equal(res.iterations[0]!.action, 'ACCEPT_AND_CONTINUE');
    assert.equal(res.iterations[0]!.rolledBack, false);
    assert.equal(res.iterations[1]!.candidateVerdict, 'PASS');
    assert.equal(res.iterations[1]!.action, 'ROLLBACK_AND_RETRY');
    assert.equal(res.iterations[1]!.rolledBack, true);

    // Budget exhausted after attempt 2 rollback -> returns attempt 1 promoted checkpoint (FAIL, score 70)
    assert.equal(res.summary.verdict, 'FAIL');
    assert.equal(res.summary.score, 70);
    assert.equal(res.convergence.converged, false);
    assert.equal(res.convergence.checkpointPromotions, 1);
    assert.equal(res.convergence.rollbackCount, 1);
    assert.equal(res.convergence.finalScore, 70);
    const eventsText = await readFile(path.join(outDir, 'events.jsonl'), 'utf8');
    assert.ok(eventsText.includes('CHECKPOINT_PROMOTED'));
    assert.ok(eventsText.includes('REGRESSION_ROLLBACK'));
    assert.ok(!eventsText.includes('REPAIR_CONVERGED'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-02 [P0]: patchRunner branch also rolls back PASS with immutable drift and restores disk checkpoint', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud02-patchrunner-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const task = makeImmutableR1Task();
    let invokeCount = 0;
    let attempt2SawRestoredDisk = false;
    const driverPort: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async withHeadlessSession(_p, fn) {
        return await fn('owned');
      },
      async invokeCode() {
        invokeCount++;
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: invokeCount === 1 ? [{ type: 'error', rule: 'demo', message: 'drc err' }] : [],
            exportErrors: {},
            netlistText: mkNetlist({
              r: mkComp('R1', invokeCount === 2 ? '2k' : '1k', [
                ['1', 'GND'],
                ['2', 'SIG'],
              ]),
            }),
            bomCsvText: 'Quantity,Designator,Value\n1,R1,1k\n',
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    const res = await runGuardedRepairLoop({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir: path.join(tmp, 'out'),
      vendor: 'patch-mock',
      injectFault: false,
      maxAttempts: 2,
      driverPort,
      patchRunner: async (ctx) => {
        const markerFile = path.join(ctx.sandboxDir, 'drifted.tmp');
        if (ctx.attempt === 1) {
          await writeFile(markerFile, 'dirty-r1-2k', 'utf8');
        } else if (ctx.attempt === 2) {
          attempt2SawRestoredDisk = await readFile(markerFile, 'utf8').then(
            () => false,
            () => true,
          );
        }
      },
    });

    assert.equal(attempt2SawRestoredDisk, true, 'Disk checkpoint must be restored after immutable-drift rollback');
    assert.equal(res.iterations[0]!.action, 'ROLLBACK_AND_RETRY');
    assert.equal(res.iterations[0]!.rolledBack, true);
    assert.equal(res.iterations[1]!.action, 'ACCEPT_AND_STOP');
    assert.equal(res.summary.verdict, 'PASS');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-12 [P1]: HTTP 429, HTTP 503, and Timeout inside Reference Harness preserve outer ERROR without re-judging sandbox, while normal un-repaired stays FAIL', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud12-infra-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const task = findTask('T1-555-broken-cc1')!;
    const fixtureDir = path.join(REPO_ROOT, 'fixtures', task.fixtureName);
    const badFormat = {
      ok: true,
      value: {
        ok: false,
        summary: { error: 1, warning: 0, info: 0 },
        problems: [{ severity: 'error' as const, code: 'JSON_SYNTAX', message: 'fixture format error' }],
      },
    };

    const infraCases: Array<{ label: string; makeError: () => Error }> = [
      { label: 'http-429', makeError: () => new ProviderInfraError('HTTP_429', 'Rate limit exceeded') },
      { label: 'http-503', makeError: () => new ProviderInfraError('HTTP_503', 'Service temporarily unavailable') },
      {
        label: 'timeout-infra',
        makeError: () => new ProviderInfraError('PROVIDER_REQUEST_FAILED', 'AbortError: request timed out'),
      },
      {
        label: 'timeout-raw',
        makeError: () => {
          const err = new Error('Socket timed out');
          err.name = 'TimeoutError';
          return err;
        },
      },
    ];

    for (const c of infraCases) {
      let formatCalls = 0;
      const driverPort: EdaDriverPort = {
        executable: '/mock/lceda-pro',
        async formatValidate() {
          formatCalls++;
          return badFormat;
        },
        async listSessions() {
          return { ok: true, value: [] };
        },
        async invokeCode() {
          throw new Error('invokeCode must not be called when L1 failed');
        },
        async withHeadlessSession() {
          throw new Error('withHeadlessSession must not be called when L1 failed');
        },
      };
      const providerPort: LlmProviderPort = {
        vendorId: 'dummy',
        displayName: 'Dummy',
        model: 'stub',
        async complete() {
          throw c.makeError();
        },
      };

      const outDir = path.join(tmp, c.label);
      const res = await runGuardedRepairLoop({
        task,
        fixtureDir,
        outDir,
        vendor: 'dummy',
        injectFault: true,
        maxAttempts: 2,
        driverPort,
        providerPort,
      });

      const innerSummary = JSON.parse(
        await readFile(path.join(outDir, 'attempt-1', 'harness', 'trial-summary.json'), 'utf8'),
      ) as TrialSummaryRecord;
      const outerSummary = JSON.parse(
        await readFile(path.join(outDir, 'trial-summary.json'), 'utf8'),
      ) as TrialSummaryRecord;

      assert.equal(innerSummary.verdict, 'ERROR', `${c.label}: inner verdict must be ERROR`);
      assert.equal(res.summary.verdict, 'ERROR', `${c.label}: outer summary verdict must be ERROR (never FAIL)`);
      assert.equal(outerSummary.verdict, 'ERROR', `${c.label}: persisted trial-summary.json must be ERROR`);
      assert.equal(res.summary.failureMode, 'INFRA_ERROR', `${c.label}: failureMode must be INFRA_ERROR`);
      assert.equal(res.finalReport.verdict, 'ERROR', `${c.label}: finalReport verdict must be ERROR`);
      assert.equal(formatCalls, 1, `${c.label}: MUST NOT re-judge unchanged sandbox after inner ERROR`);

      assert.equal(res.iterations.length, 1, `${c.label}: should abort cleanly after infra ERROR without burning retries`);
      assert.equal(res.iterations[0]!.candidateVerdict, 'ERROR');
      assert.equal(res.iterations[0]!.diffGateVerdict, 'ERROR');
      assert.equal(res.iterations[0]!.action, 'ABORT_INFRA_ERROR');
      assert.equal(res.iterations[0]!.rolledBack, false);
      assert.equal(res.iterations[0]!.newFindingsCount, 0);
      assert.equal(res.iterations[0]!.resolvedFindingsCount, 0);

      // Checkpoint safety: initial baseline checkpoint score is preserved uncorrupted
      assert.equal(res.convergence.converged, false);
      assert.equal(res.convergence.rollbackCount, 0);
      assert.equal(res.convergence.finalScore, res.convergence.initialScore);

      // Ledger integrity & event audit
      const ledgerCheck = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
      assert.equal(ledgerCheck.ok, true, `${c.label}: ledger must verify cleanly`);
      const eventsText = await readFile(path.join(outDir, 'events.jsonl'), 'utf8');
      assert.ok(eventsText.includes('RUN_ERROR'), `${c.label}: ledger must record RUN_ERROR`);
      assert.ok(eventsText.includes('REPAIR_INFRA_ERROR'), `${c.label}: ledger must tag REPAIR_INFRA_ERROR`);
      assert.ok(!eventsText.includes('REPAIR_CONVERGED'), `${c.label}: must not emit REPAIR_CONVERGED`);

      // Double-denominator isolation (INV-EDD-3 / INV-NDD-2): ERROR excluded from decisiveCount
      const lb = buildVendorLeaderboard([res.summary]);
      assert.equal(lb[0]!.decisiveCount, 0, `${c.label}: ERROR must not pollute decisive denominator`);
      assert.equal(lb[0]!.errorCount, 1, `${c.label}: ERROR must be counted in errorCount`);
    }

    // Control: normal un-repaired design failure MUST still report FAIL across both inner & outer summaries
    let failFormatCalls = 0;
    const failDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        failFormatCalls++;
        return badFormat;
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async invokeCode() {
        throw new Error('invokeCode must not be called when L1 failed');
      },
      async withHeadlessSession() {
        throw new Error('withHeadlessSession must not be called when L1 failed');
      },
    };

    const failOut = path.join(tmp, 'normal-unrepaired');
    const failRes = await runGuardedRepairLoop({
      task,
      fixtureDir,
      outDir: failOut,
      vendor: 'dummy',
      injectFault: true,
      maxAttempts: 2,
      driverPort: failDriver,
      providerPort: makeNoopProvider(),
    });

    const innerFail = JSON.parse(
      await readFile(path.join(failOut, 'attempt-1', 'harness', 'trial-summary.json'), 'utf8'),
    ) as TrialSummaryRecord;
    assert.equal(innerFail.verdict, 'FAIL');
    assert.equal(failRes.summary.verdict, 'FAIL');
    assert.equal(failRes.summary.failureMode, 'FORMAT_CORRUPTION');
    assert.equal(failRes.iterations.length, 2);
    assert.deepEqual(
      failRes.iterations.map((i) => [i.candidateVerdict, i.action, i.rolledBack]),
      [
        ['FAIL', 'ROLLBACK_AND_RETRY', true],
        ['FAIL', 'ROLLBACK_AND_RETRY', true],
      ],
    );
    // Baseline (1) + attempt-1 inner judge (1) + attempt-2 inner judge (1) = 3 (no duplicate outer re-judge!)
    assert.equal(failFormatCalls, 3);
    const lbFail = buildVendorLeaderboard([failRes.summary]);
    assert.equal(lbFail[0]!.decisiveCount, 1, 'Normal un-repaired FAIL must enter decisive denominator');
    assert.equal(lbFail[0]!.errorCount, 0);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Pure repair-loop metrics defense-in-depth: ROLLBACK_AND_RETRY never advances finalScore or converged even if rolledBack flag were stale', () => {
  const metrics = computeRepairConvergenceMetrics(75, [
    {
      attempt: 1,
      baselineScore: 75,
      candidateScore: 100,
      scoreDelta: 25,
      candidateVerdict: 'PASS',
      diffGateVerdict: 'REGRESSION',
      action: 'ROLLBACK_AND_RETRY',
      rolledBack: false,
      reason: 'immutable drift',
      newFindingsCount: 0,
      resolvedFindingsCount: 1,
      durationMs: 10,
    },
  ]);
  assert.equal(metrics.converged, false);
  assert.equal(metrics.passAt1, false);
  assert.equal(metrics.checkpointPromotions, 0);
  assert.equal(metrics.finalScore, 75);
  assert.equal(metrics.netScoreGain, 0);
});
