import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildConstraintLedgerBlock,
  compactManagedMessages,
  summarizeToolResultForManagedMode,
} from '../core/context-policy.js';
import type { ChatMessage, EdaDriverPort, LlmProviderPort } from '../core/types.js';
import { overrideComponentAttrInEsch2 } from '../drivers/esch2-mutator.js';
import { parseVersionHeader } from '../drivers/lceda-cli.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { EventLedger, verifyEventLedger } from '../ledger/hash-ledger.js';
import { ProviderInfraError } from '../providers/presets.js';
import { runReferenceHarness } from '../runners/reference-harness.js';
import { findTask } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('INV-NDD-2: SHA-256 EventLedger catches 1-byte tampering and resets cleanly on re-run', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-ledger-'));
  try {
    const file = path.join(tmp, 'events.jsonl');
    const l1 = new EventLedger('run-1', file);
    await l1.record('RUN_START', { task: 'T1' });
    await l1.record('RUN_COMPLETE', { verdict: 'PASS', score: 100 });
    assert.equal((await verifyEventLedger(file)).ok, true);

    // Tamper 1 byte -> must fail at exact seq 1
    const tampered = (await readFile(file, 'utf8')).replace('"score":100', '"score":999');
    await writeFile(file, tampered, 'utf8');
    const bad = await verifyEventLedger(file);
    assert.equal(bad.ok, false);
    assert.equal(bad.brokenAtSeq, 1);

    // Re-running a fresh EventLedger into the same path must reset cleanly at seq 0
    const l2 = new EventLedger('run-2', file);
    await l2.record('RUN_START', { task: 'T2' });
    const resetOk = await verifyEventLedger(file);
    assert.equal(resetOk.ok, true);
    assert.equal(resetOk.eventCount, 1);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-1 & INV-NDD-2: L1 format corruption short-circuits L2..L4 without opening headless session', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-l1-'));
  let openCalled = false;
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return {
        ok: true,
        value: {
          ok: false,
          summary: { error: 1, warning: 0, info: 0 },
          problems: [{ severity: 'error', code: 'JSON_SYNTAX', message: 'Malformed line', fileLine: 42 }],
        },
      };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      throw new Error('Should not invoke when L1 failed');
    },
    async withHeadlessSession() {
      openCalled = true;
      throw new Error('Should not open headless session when L1 failed');
    },
  };

  try {
    const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');
    const report = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: tmp,
      driver: mockDriver,
      task: findTask('T4-555-corrupt-esch2'),
    });
    assert.equal(openCalled, false, 'Headless session MUST NOT be opened on L1 corruption');
    assert.equal(report.verdict, 'FAIL');
    assert.equal(report.layers.find((l) => l.layer === 'L1_FORMAT')?.verdict, 'FAIL');
    assert.equal(report.layers.find((l) => l.layer === 'L2_CONSISTENCY_LAYOUT')?.verdict, 'INCONCLUSIVE');
    assert.equal((await verifyEventLedger(path.join(tmp, 'events.jsonl'))).ok, true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-2: Headless bridge crash yields ERROR (never coerced to FAIL)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-crash-'));
  const crashingDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      throw new Error('BRIDGE_DISCONNECTED');
    },
    async withHeadlessSession() {
      throw new Error('BRIDGE_DISCONNECTED');
    },
  };

  try {
    const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');
    const report = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: tmp,
      driver: crashingDriver,
    });
    assert.equal(report.verdict, 'ERROR');
    assert.equal(report.score, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-2: Provider HTTP 429 rate-limit in Reference Harness yields ERROR + verified SHA-256 ledger', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-429-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const rateLimitedProvider: LlmProviderPort = {
    vendorId: 'mock-429',
    displayName: 'Mock 429 Vendor',
    model: 'mock-model',
    async complete() {
      throw new ProviderInfraError('HTTP_429', 'Rate limit exceeded');
    },
  };
  const noopDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      return { ok: true, value: {} as never };
    },
    async withHeadlessSession(_p, fn) {
      return await fn('mock-sid');
    },
  };

  try {
    const task = findTask('T1-555-broken-cc1')!;
    const res = await runReferenceHarness({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir: path.join(tmp, 'run'),
      vendor: 'mock-429',
      contextMode: 'managed',
      injectFault: true,
      providerPort: rateLimitedProvider,
      driverPort: noopDriver,
    });
    assert.equal(res.summary.verdict, 'ERROR');
    assert.equal(res.summary.failureMode, 'INFRA_ERROR');
    assert.equal(res.summary.ledgerVerified, true);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-2: Managed context policy bounds oversized tool output and preserves pinned constraint ledger', () => {
  const task = findTask('T5-555-multiturn-cmos-drift')!;
  const huge = 'X'.repeat(5000);
  const compressed = summarizeToolResultForManagedMode('read_esch2_lines', huge);
  assert.ok(compressed.length < 2000);
  assert.match(compressed, /managed-context truncated/);

  const longMsgs: ChatMessage[] = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 14; i++) {
    longMsgs.push({ role: 'user', content: `turn ${i}` });
  }
  const compacted = compactManagedMessages(longMsgs, task, 10, 6);
  assert.equal(compacted.length, 8); // sys + ledger notice + 6 recent
  assert.ok(compacted[1]!.content.includes('[CONSTRAINT_LEDGER'));
  assert.ok(buildConstraintLedgerBlock(task).includes('TLC555'));

  // format_validate compressor must preserve tail ERROR even after >2000 bytes of benign warnings
  const bigFmt = JSON.stringify({
    ok: false,
    summary: { error: 1, warning: 40, info: 0 },
    problems: [
      ...Array.from({ length: 40 }, (_, i) => ({
        severity: 'warning',
        code: 'BENIGN_WARN',
        message: 'x'.repeat(80),
        fileLine: i + 1,
      })),
      { severity: 'error', code: 'JSON_SYNTAX', message: 'Corrupt tail line', fileLine: 3056 },
    ],
  });
  const fmtSummary = summarizeToolResultForManagedMode('format_validate', bigFmt);
  assert.ok(fmtSummary.includes('3056'), 'Tail error line 3056 must never be truncated');
  assert.ok(fmtSummary.length < 1000, 'Benign warnings should be compressed away');

  // read_esch2_lines compressor must preserve tail lines while truncating individual huge lines
  const linesSummary = summarizeToolResultForManagedMode(
    'read_esch2_lines',
    JSON.stringify({ totalLines: 3056, lines: [`3055: ${'A'.repeat(1500)}`, '3056: CORRUPT_TAIL'] }),
  );
  assert.ok(linesSummary.includes('3056: CORRUPT_TAIL'));

  // compactManagedMessages must NEVER leave an orphaned role:"tool" message at the start of recent slice
  const toolHistory: ChatMessage[] = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 6; i++) {
    toolHistory.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 't', arguments: {} }] });
    toolHistory.push({ role: 'tool', toolCallId: `c${i}`, toolName: 't', content: 'ok' });
  }
  const safeCompacted = compactManagedMessages(toolHistory, task, 10, 5);
  assert.notEqual(safeCompacted[2]!.role, 'tool', 'Compacted slice must never start with orphaned tool result');
});

test('INV-NDD-2: Cross-OS CRLF .esch2 mutation and Windows leading-blank-line --help header', async () => {
  // Windows lceda-pro.exe --help emits a leading blank line before the version header
  const winHelp = '\r\nJLCEDA Pro 4.1.128.eafc08c8\r\n\r\nUsage:\r\n  lceda-pro <command>\r\n';
  assert.deepEqual(parseVersionHeader(winHelp), { edition: 'mainland', version: '4.1.128.eafc08c8' });
  const intlHelp = '\nEasyEDA Pro 4.1.128.abcd1234\nUsage:\n';
  assert.deepEqual(parseVersionHeader(intlHelp), { edition: 'international', version: '4.1.128.abcd1234' });

  // Windows Git CRLF checkout must not break instance-level ATTR JSON parsing in .esch2
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-crlf-'));
  try {
    const file = path.join(tmp, 'P1.esch2');
    const crlfEsch2 = [
      '{"type":"ATTR","id":"a1"}||{"parentId":"p1","key":"Designator","value":"R1"}|',
      '{"type":"ATTR","id":"a2"}||{"parentId":"p1","key":"Value","value":"1.2k"}|',
    ].join('\r\n');
    await writeFile(file, crlfEsch2, 'utf8');
    const touched = await overrideComponentAttrInEsch2(file, 'R1', { Value: '10k' });
    assert.equal(touched, 1);
    const out = await readFile(file, 'utf8');
    assert.ok(out.includes('"value":"10k"}|'));
    assert.ok(!out.includes('\r'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-2: Transient REQUEST_TIMEOUT retries once with SESSION_RETRY ledger audit and still yields ERROR if persistent', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-retry-'));
  let calls = 0;
  const persistentTimeoutDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      calls++;
      return { ok: false, error: { code: 'REQUEST_TIMEOUT', message: 'invoke timed out' } };
    },
    async withHeadlessSession(_p, fn, hooks) {
      await hooks?.onOpen?.(`sid-${calls + 1}`);
      try {
        return await fn(`sid-${calls + 1}`);
      } finally {
        await hooks?.onClose?.(`sid-${calls + 1}`, true);
      }
    },
  };
  try {
    const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');
    const report = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: tmp,
      driver: persistentTimeoutDriver,
    });
    assert.equal(calls, 2, 'Should retry transient REQUEST_TIMEOUT exactly once');
    assert.equal(report.verdict, 'ERROR');
    const ledgerText = await readFile(path.join(tmp, 'events.jsonl'), 'utf8');
    assert.ok(ledgerText.includes('"SESSION_RETRY"'));
    assert.equal((await verifyEventLedger(path.join(tmp, 'events.jsonl'))).ok, true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
