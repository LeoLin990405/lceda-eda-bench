import assert from 'node:assert/strict';
import { chmod, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildConstraintLedgerBlock,
  compactManagedMessages,
  summarizeToolResultForManagedMode,
} from '../core/context-policy.js';
import type { ChatMessage, CliEnvelope, EdaDriverPort, FormatValidateValue, LlmProviderPort } from '../core/types.js';
import { overrideComponentAttrInEsch2 } from '../drivers/esch2-mutator.js';
import { evaluateSessionListEnvelope, LcedaCliDriver, parseVersionHeader } from '../drivers/lceda-cli.js';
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
    assert.ok(out.includes('\r\n'), 'CRLF line endings must be preserved on Windows checkout');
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

async function validateRealEsch2Records(filePath: string): Promise<CliEnvelope<FormatValidateValue>> {
  const raw = await readFile(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const problems: FormatValidateValue['problems'] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!.trim();
    if (!line) continue;
    const sep = line.indexOf('||');
    if (sep < 0) {
      problems.push({
        severity: 'error',
        code: 'ESCH2_RECORD_DELIMITER',
        message: 'Missing || header/payload delimiter',
        fileLine: idx + 1,
      });
      continue;
    }
    const header = line.slice(0, sep);
    let payload = line.slice(sep + 2);
    if (payload.endsWith('|')) payload = payload.slice(0, -1);
    try {
      JSON.parse(header);
      if (payload.length > 0) JSON.parse(payload);
    } catch (err) {
      problems.push({
        severity: 'error',
        code: 'JSON_SYNTAX',
        message: err instanceof Error ? err.message : String(err),
        fileLine: idx + 1,
      });
    }
  }
  return {
    ok: true,
    value: {
      ok: problems.length === 0,
      summary: { error: problems.length, warning: 0, info: 0 },
      problems,
    },
  };
}

test('INV-NDD-2 & INV-NDD-3 (BUG-AUD-41): production LcedaCliDriver.withHeadlessSession always closes owned session on invokeCode/onOpen/cancel/close failures without touching user GUI sessions', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-lifecycle-'));
  const userGuiSid = 'user-gui-keep-open';
  const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');

  try {
    // 1. Production withHeadlessSession inside judgeProject when invokeCode fails with bridge disconnect
    const closedOnInvokeFail: string[] = [];
    const driverInvokeFail = new LcedaCliDriver('/stub/lceda-pro');
    driverInvokeFail.formatValidate = async (filePath) => validateRealEsch2Records(filePath);
    driverInvokeFail.listSessions = async () => ({
      ok: true,
      value: [{ sessionId: userGuiSid, origin: 'user', headless: false, status: 'open', path: '/workspace/demo-user/Active.eprj3' }],
    });
    driverInvokeFail.openHeadless = async () => ({ ok: true, value: { sessionId: 'owned-invoke-fail-1' } });
    driverInvokeFail.invokeCode = async () => {
      throw new Error('BRIDGE_DISCONNECTED');
    };
    driverInvokeFail.closeSession = async (sid) => {
      closedOnInvokeFail.push(sid);
      return { ok: true, value: { closed: true } };
    };

    const report = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: path.join(tmp, 'invoke-fail'),
      driver: driverInvokeFail,
    });
    assert.equal(report.verdict, 'ERROR');
    assert.equal(report.score, 0);
    assert.deepEqual(closedOnInvokeFail, ['owned-invoke-fail-1'], 'closeSession MUST execute for owned headless session on invokeCode throw');
    assert.ok(!closedOnInvokeFail.includes(userGuiSid), 'User GUI session MUST never be closed');
    const ledgerPath = path.join(tmp, 'invoke-fail', 'events.jsonl');
    const ledgerText = await readFile(ledgerPath, 'utf8');
    assert.ok(ledgerText.includes('"SESSION_OPENED"'));
    assert.ok(ledgerText.includes('"SESSION_CLOSED"'));
    assert.equal((await verifyEventLedger(ledgerPath)).ok, true);

    // 2. Production withHeadlessSession when onOpen hook throws (e.g., ENOSPC ledger failure)
    const closedOnOpenFail: string[] = [];
    const onCloseEvents: Array<{ sid: string; ok: boolean }> = [];
    let fnCalledAfterOnOpenFail = false;
    const driverOnOpenFail = new LcedaCliDriver('/stub/lceda-pro');
    driverOnOpenFail.openHeadless = async () => ({ ok: true, value: { sessionId: 'owned-onopen-fail-2' } });
    driverOnOpenFail.closeSession = async (sid) => {
      closedOnOpenFail.push(sid);
      return { ok: true, value: { closed: true } };
    };

    await assert.rejects(
      () =>
        driverOnOpenFail.withHeadlessSession(
          fixtureEprj3,
          async () => {
            fnCalledAfterOnOpenFail = true;
            return 'unreachable';
          },
          {
            onOpen() {
              throw new Error('ENOSPC: ledger write failed');
            },
            onClose(sid, ok) {
              onCloseEvents.push({ sid, ok });
            },
          },
        ),
      /ENOSPC/,
    );
    assert.equal(fnCalledAfterOnOpenFail, false);
    assert.deepEqual(closedOnOpenFail, ['owned-onopen-fail-2']);
    assert.deepEqual(onCloseEvents, [{ sid: 'owned-onopen-fail-2', ok: true }]);
    assert.ok(!closedOnOpenFail.includes(userGuiSid));

    // 3. Cancellation / AbortError + closeSession rejection preserves primary error & reports onClose(sid, false)
    const closedOnCancel: string[] = [];
    const cancelOnClose: Array<{ sid: string; ok: boolean }> = [];
    const driverCancelAndCloseFail = new LcedaCliDriver('/stub/lceda-pro');
    driverCancelAndCloseFail.openHeadless = async () => ({ ok: true, value: { sessionId: 'owned-cancel-3' } });
    driverCancelAndCloseFail.closeSession = async (sid) => {
      closedOnCancel.push(sid);
      throw new Error('EPIPE_CLOSE_FAILED');
    };

    await assert.rejects(
      () =>
        driverCancelAndCloseFail.withHeadlessSession(
          fixtureEprj3,
          async () => {
            const err = new Error('Operation aborted by caller');
            err.name = 'AbortError';
            throw err;
          },
          {
            onClose(sid, ok) {
              cancelOnClose.push({ sid, ok });
            },
          },
        ),
      /Operation aborted by caller/,
    );
    assert.deepEqual(closedOnCancel, ['owned-cancel-3']);
    assert.deepEqual(cancelOnClose, [{ sid: 'owned-cancel-3', ok: false }]);
    assert.ok(!closedOnCancel.includes(userGuiSid));

    // 4. closeSession returning ok:false when fn succeeds still invokes closeSession & reports onClose(sid, false)
    const closedOnSoftFail: string[] = [];
    const softCloseHooks: Array<{ sid: string; ok: boolean }> = [];
    const driverCloseReturnsFalse = new LcedaCliDriver('/stub/lceda-pro');
    driverCloseReturnsFalse.openHeadless = async () => ({ ok: true, value: { sessionId: 'owned-close-soft-4' } });
    driverCloseReturnsFalse.closeSession = async (sid) => {
      closedOnSoftFail.push(sid);
      return { ok: false, error: { code: 'CLOSE_TIMEOUT', message: 'close timed out' } };
    };
    const okVal = await driverCloseReturnsFalse.withHeadlessSession(
      fixtureEprj3,
      async (sid) => `ran:${sid}`,
      {
        onClose(sid, ok) {
          softCloseHooks.push({ sid, ok });
        },
      },
    );
    assert.equal(okVal, 'ran:owned-close-soft-4');
    assert.deepEqual(closedOnSoftFail, ['owned-close-soft-4']);
    assert.deepEqual(softCloseHooks, [{ sid: 'owned-close-soft-4', ok: false }]);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('INV-NDD-1 & INV-NDD-2 (BUG-AUD-41): real corrupted .esch2 fixture copy fails L1 on exact corrupted line and never opens headless session', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-real-l1-'));
  try {
    const task = findTask('T4-555-corrupt-esch2')!;
    const goldenDir = path.join(tmp, 'golden');
    const corruptDir = path.join(tmp, 'corrupt');
    await cp(path.join(REPO_ROOT, 'fixtures', task.fixtureName), goldenDir, { recursive: true });
    await cp(path.join(REPO_ROOT, 'fixtures', task.fixtureName), corruptDir, { recursive: true });

    const goldenEsch2 = path.join(goldenDir, 'sch', 'Schematic1', 'P1.esch2');
    const goldenValidation = await validateRealEsch2Records(goldenEsch2);
    assert.equal(goldenValidation.ok, true);
    assert.equal(goldenValidation.value?.ok, true, 'Clean fixture P1.esch2 must parse with 0 record syntax errors');

    // Inject the real T4-555-corrupt-esch2 corruption onto the copied .esch2
    await task.faultInjection!.apply(corruptDir);

    let openCalls = 0;
    let invokeCalls = 0;
    let closeCalls = 0;
    const realFileDriver = new LcedaCliDriver('/stub/lceda-pro');
    realFileDriver.formatValidate = async (filePath) => validateRealEsch2Records(filePath);
    realFileDriver.openHeadless = async () => {
      openCalls++;
      return { ok: true, value: { sessionId: 'should-never-open' } };
    };
    realFileDriver.invokeCode = async () => {
      invokeCalls++;
      throw new Error('invokeCode MUST NOT run when real .esch2 fails L1');
    };
    realFileDriver.closeSession = async () => {
      closeCalls++;
      return { ok: true, value: {} };
    };

    const outDir = path.join(tmp, 'out');
    const report = await judgeProject({
      eprj3Path: path.join(corruptDir, task.eprj3Filename),
      outDir,
      driver: realFileDriver,
      task,
    });

    assert.equal(openCalls, 0, 'Real L1 corruption MUST short-circuit before openHeadless');
    assert.equal(invokeCalls, 0);
    assert.equal(closeCalls, 0);
    assert.equal(report.verdict, 'FAIL');
    const l1 = report.layers.find((l) => l.layer === 'L1_FORMAT');
    assert.equal(l1?.verdict, 'FAIL');
    assert.ok((l1?.findings.length ?? 0) >= 1);
    assert.match(
      l1!.findings[0]!.location ?? '',
      /^P1\.esch2:L3\d{3}$/,
      'Must point to real appended corruption line (>3000), not a hardcoded mock line',
    );
    assert.equal(report.layers.find((l) => l.layer === 'L2_CONSISTENCY_LAYOUT')?.verdict, 'INCONCLUSIVE');
    assert.equal(report.layers.find((l) => l.layer === 'L3_DRC')?.verdict, 'INCONCLUSIVE');
    assert.equal(report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM')?.verdict, 'INCONCLUSIVE');
    assert.equal((await verifyEventLedger(path.join(outDir, 'events.jsonl'))).ok, true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

interface CrashStubCliFixture {
  cliPath: string;
  logPath: string;
  openFlagPath: string;
  closeFailFlagPath: string;
}

async function writeCrashStubCli(
  dir: string,
  name: string,
  opts: { sessionId: string; userGuiSessionId: string },
): Promise<CrashStubCliFixture> {
  const isWin = process.platform === 'win32';
  const cliPath = path.join(dir, isWin ? `${name}.cmd` : `${name}.sh`);
  const logPath = path.join(dir, `${name}.calls.log`);
  const openFlagPath = path.join(dir, `${name}.open.flag`);
  const closeFailFlagPath = path.join(dir, `${name}.close-fail.flag`);

  const fmtOkJson = '{"ok":true,"value":{"ok":true,"summary":{"error":0,"warning":0,"info":0},"problems":[]}}';
  const openOkJson = `{"ok":true,"value":{"sessionId":"${opts.sessionId}"}}`;
  const invokeCrashJson = `{"ok":false,"error":{"code":"BRIDGE_DISCONNECTED","message":"Simulated bridge crash on ${opts.sessionId}"}}`;
  const closeOkJson = '{"ok":true,"value":{"closed":true}}';
  const closeFailJson = `{"ok":false,"error":{"code":"CLOSE_TIMEOUT","message":"Simulated close failure on ${opts.sessionId}"}}`;
  const abortOkJson = '{"ok":true,"value":{"aborted":true}}';
  const listCleanJson = `{"ok":true,"value":[{"sessionId":"${opts.userGuiSessionId}","origin":"user","headless":false,"status":"open"}]}`;
  const listLeakedJson = `{"ok":true,"value":[{"sessionId":"${opts.userGuiSessionId}","origin":"user","headless":false,"status":"open"},{"sessionId":"${opts.sessionId}","origin":"cli","headless":true,"status":"open"}]}`;

  if (isWin) {
    const cmdBody = [
      '@echo off',
      `>> "${logPath}" echo %~1 %~2 %~3 %~4 %~5`,
      'if "%~1"=="format" goto do_format',
      'if "%~1"=="open" goto do_open',
      'if "%~1"=="invoke" goto do_invoke',
      'if "%~1"=="session" goto do_session',
      'echo {"ok":true,"value":{}}',
      'exit /b 0',
      ':do_format',
      `echo ${fmtOkJson}`,
      'exit /b 0',
      ':do_open',
      `type nul > "${openFlagPath}"`,
      `echo ${openOkJson}`,
      'exit /b 0',
      ':do_invoke',
      `echo ${invokeCrashJson}`,
      'exit /b 1',
      ':do_session',
      'if "%~2"=="list" goto do_list',
      'if "%~2"=="close" goto do_close',
      'if "%~2"=="abort" goto do_abort',
      'echo {"ok":true,"value":{}}',
      'exit /b 0',
      ':do_close',
      `if exist "${closeFailFlagPath}" goto do_close_fail`,
      `if "%~4"=="${opts.sessionId}" if exist "${openFlagPath}" del /f /q "${openFlagPath}"`,
      `echo ${closeOkJson}`,
      'exit /b 0',
      ':do_close_fail',
      `echo ${closeFailJson}`,
      'exit /b 1',
      ':do_abort',
      `if "%~4"=="${opts.sessionId}" if exist "${openFlagPath}" del /f /q "${openFlagPath}"`,
      `echo ${abortOkJson}`,
      'exit /b 0',
      ':do_list',
      `if exist "${openFlagPath}" goto do_list_leaked`,
      `echo ${listCleanJson}`,
      'exit /b 0',
      ':do_list_leaked',
      `echo ${listLeakedJson}`,
      'exit /b 0',
      '',
    ].join('\r\n');
    await writeFile(cliPath, cmdBody, 'utf8');
  } else {
    const shBody = [
      '#!/bin/sh',
      `LOG_FILE=${JSON.stringify(logPath)}`,
      `OPEN_FLAG=${JSON.stringify(openFlagPath)}`,
      `CLOSE_FAIL_FLAG=${JSON.stringify(closeFailFlagPath)}`,
      `TARGET_SID=${JSON.stringify(opts.sessionId)}`,
      'printf "%s %s %s %s %s\\n" "$1" "$2" "$3" "$4" "$5" >> "$LOG_FILE"',
      'case "$1" in',
      '  format)',
      `    printf '%s\\n' '${fmtOkJson}'`,
      '    exit 0',
      '    ;;',
      '  open)',
      '    : > "$OPEN_FLAG"',
      `    printf '%s\\n' '${openOkJson}'`,
      '    exit 0',
      '    ;;',
      '  invoke)',
      `    printf '%s\\n' '${invokeCrashJson}'`,
      '    exit 1',
      '    ;;',
      '  session)',
      '    case "$2" in',
      '      close)',
      '        if [ -f "$CLOSE_FAIL_FLAG" ]; then',
      `          printf '%s\\n' '${closeFailJson}'`,
      '          exit 1',
      '        fi',
      '        if [ "$4" = "$TARGET_SID" ]; then rm -f "$OPEN_FLAG"; fi',
      `        printf '%s\\n' '${closeOkJson}'`,
      '        exit 0',
      '        ;;',
      '      abort)',
      '        if [ "$4" = "$TARGET_SID" ]; then rm -f "$OPEN_FLAG"; fi',
      `        printf '%s\\n' '${abortOkJson}'`,
      '        exit 0',
      '        ;;',
      '      list)',
      '        if [ -f "$OPEN_FLAG" ]; then',
      `          printf '%s\\n' '${listLeakedJson}'`,
      '        else',
      `          printf '%s\\n' '${listCleanJson}'`,
      '        fi',
      '        exit 0',
      '        ;;',
      '    esac',
      '    ;;',
      'esac',
      'printf \'{"ok":true,"value":{}}\\n\'',
      'exit 0',
      '',
    ].join('\n');
    await writeFile(cliPath, shBody, 'utf8');
    await chmod(cliPath, 0o700);
  }

  return { cliPath, logPath, openFlagPath, closeFailFlagPath };
}

test('INV-NDD-2 & INV-NDD-3 (BUG-AUD-41): real LcedaCliDriver execFile path isolates bridge crash as ERROR and closes or aborts sess-crash-41 with zero leaked sessions', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ndd-aud41-exec-'));
  const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');
  const targetSid = 'sess-crash-41';
  const userGuiSid = 'user-gui-keep-41';

  try {
    // Reuse a single fake CLI executable across all 3 scenarios to avoid repeated OS provenance checks
    const stub = await writeCrashStubCli(tmp, 'fake-cli-41', {
      sessionId: targetSid,
      userGuiSessionId: userGuiSid,
    });

    // Case 1: Unmodified real LcedaCliDriver via execFile — open returns sess-crash-41, invoke crashes, session close succeeds
    await writeFile(stub.logPath, '', 'utf8');
    const driverCloseOk = new LcedaCliDriver(stub.cliPath);
    const outCloseOk = path.join(tmp, 'out-close-ok');
    const reportCloseOk = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: outCloseOk,
      driver: driverCloseOk,
    });

    assert.equal(reportCloseOk.verdict, 'ERROR', 'Bridge crash must yield ERROR, never FAIL');
    assert.notEqual(reportCloseOk.verdict, 'FAIL');
    assert.equal(reportCloseOk.score, 0);

    const callsCloseOk = (await readFile(stub.logPath, 'utf8')).trim().split(/\r?\n/).map((l) => l.trim());
    assert.ok(callsCloseOk.some((l) => l.startsWith('open --headless true')), `Expected open --headless true, got: ${callsCloseOk.join(' | ')}`);
    assert.ok(callsCloseOk.some((l) => l.startsWith(`invoke --session ${targetSid}`)), `Expected invoke on ${targetSid}`);
    assert.ok(
      callsCloseOk.some((l) => l === `session close --session ${targetSid} --destroy`),
      `Expected session close --destroy for ${targetSid}, got: ${callsCloseOk.join(' | ')}`,
    );
    assert.ok(!callsCloseOk.some((l) => l.startsWith('session abort')), 'Should not invoke session abort when session close succeeds');

    const sessionsAfterCloseOk = await driverCloseOk.listSessions();
    const evalCloseOk = evaluateSessionListEnvelope(sessionsAfterCloseOk);
    assert.equal(evalCloseOk.ok, true);
    assert.equal(evalCloseOk.activeSessionsRemaining, 0, 'Zero headless sessions may leak after crash');
    assert.ok(sessionsAfterCloseOk.value?.some((s) => s.sessionId === userGuiSid), 'User GUI session must remain untouched');
    assert.equal((await verifyEventLedger(path.join(outCloseOk, 'events.jsonl'))).ok, true);

    // Case 2: Unmodified real LcedaCliDriver via execFile — open returns sess-crash-41, invoke crashes,
    // session close FAILS -> real closeSession MUST automatically fall back to session abort!
    await writeFile(stub.closeFailFlagPath, '1', 'utf8');
    await writeFile(stub.logPath, '', 'utf8');
    const driverAbortFallback = new LcedaCliDriver(stub.cliPath);
    const outAbortFallback = path.join(tmp, 'out-abort-fallback');
    const reportAbortFallback = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: outAbortFallback,
      driver: driverAbortFallback,
    });

    assert.equal(reportAbortFallback.verdict, 'ERROR', 'Bridge crash with close->abort fallback must yield ERROR');
    assert.notEqual(reportAbortFallback.verdict, 'FAIL');
    assert.equal(reportAbortFallback.score, 0);

    const callsAbort = (await readFile(stub.logPath, 'utf8')).trim().split(/\r?\n/).map((l) => l.trim());
    const idxOpen = callsAbort.findIndex((l) => l.startsWith('open --headless true'));
    const idxInvoke = callsAbort.findIndex((l) => l.startsWith(`invoke --session ${targetSid}`));
    const idxClose = callsAbort.findIndex((l) => l === `session close --session ${targetSid} --destroy`);
    const idxAbort = callsAbort.findIndex((l) => l === `session abort --session ${targetSid}`);
    assert.ok(idxOpen >= 0 && idxInvoke > idxOpen, `Expected open -> invoke sequence, got: ${callsAbort.join(' | ')}`);
    assert.ok(idxClose > idxInvoke, `Expected session close after invoke crash, got: ${callsAbort.join(' | ')}`);
    assert.ok(idxAbort > idxClose, `Expected session abort fallback immediately after failed close, got: ${callsAbort.join(' | ')}`);

    const sessionsAfterAbort = await driverAbortFallback.listSessions();
    const evalAbort = evaluateSessionListEnvelope(sessionsAfterAbort);
    assert.equal(evalAbort.ok, true);
    assert.equal(evalAbort.activeSessionsRemaining, 0, 'session abort fallback must eliminate leaked sess-crash-41');
    assert.ok(sessionsAfterAbort.value?.some((s) => s.sessionId === userGuiSid), 'User GUI session must remain untouched');
    const abortLedgerText = await readFile(path.join(outAbortFallback, 'events.jsonl'), 'utf8');
    assert.ok(abortLedgerText.includes(`"sessionId":"${targetSid}"`));
    assert.ok(abortLedgerText.includes('"SESSION_OPENED"'));
    assert.ok(abortLedgerText.includes('"SESSION_CLOSED"'));
    assert.equal((await verifyEventLedger(path.join(outAbortFallback, 'events.jsonl'))).ok, true);

    // Case 3: Direct invokeCode rejection (thrown Error) while openHeadless/closeSession/listSessions/withHeadlessSession
    // all run unmodified via real execFile (with close failing -> session abort fallback)
    await writeFile(stub.logPath, '', 'utf8');
    const driverReject = new LcedaCliDriver(stub.cliPath);
    driverReject.invokeCode = async (sid) => {
      assert.equal(sid, targetSid);
      throw new Error('BRIDGE_CRASH_ECONNRESET');
    };
    const outReject = path.join(tmp, 'out-invoke-reject');
    const reportReject = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: outReject,
      driver: driverReject,
    });

    assert.equal(reportReject.verdict, 'ERROR');
    assert.equal(reportReject.score, 0);
    const callsReject = (await readFile(stub.logPath, 'utf8')).trim().split(/\r?\n/).map((l) => l.trim());
    assert.ok(callsReject.some((l) => l === `session close --session ${targetSid} --destroy`));
    assert.ok(callsReject.some((l) => l === `session abort --session ${targetSid}`));
    const evalReject = evaluateSessionListEnvelope(await driverReject.listSessions());
    assert.equal(evalReject.ok, true);
    assert.equal(evalReject.activeSessionsRemaining, 0, 'Thrown invokeCode must still leave zero leaked sessions via abort fallback');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
