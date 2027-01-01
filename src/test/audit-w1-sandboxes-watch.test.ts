import assert from 'node:assert/strict';
import { access, chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EdaDriverPort } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { startEprj3Watch, type WatchEvent } from '../runners/watch-runner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const I2C_FIXTURE_DIR = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus');
const I2C_EPRJ3_FILE = 'I2C_Sensor_Bus_Hub.eprj3';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAD0lEQVR42mNk+M9QzwAEAAgAAf8m+qIAAAAASUVORK5CYII=';

function pathExists(target: string): Promise<boolean> {
  return access(target).then(
    () => true,
    () => false,
  );
}

function makeDeferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeProbePayload(r1Value = '4.7k') {
  const netlist = JSON.stringify({
    version: '2.0.0',
    projectId: 'audit-w1-watch-test',
    components: {
      r1: {
        props: { Designator: 'R1', Value: r1Value, FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'I2C_SDA' },
          '2': { number: '2', name: '2', net: 'VDD_3V3' },
        },
      },
    },
  });
  return {
    projectUuid: 'watch-uuid',
    persisted: { ok: true },
    consistent: { ok: true, timeout: false },
    overlaps: { checkedCount: 1, sheetCount: 1, overlaps: [] },
    drcViolations: [],
    netlistText: netlist,
    bomCsvText: `Quantity,Designator,Value,Supplier Part\n1,R1,${r1Value},C23162\n`,
    pngBase64: TINY_PNG_B64,
    exportErrors: {},
  };
}

test('BUG-AUD-18: concurrent createSandboxCopy with identical runId creates isolated dirs and scoped cleanup', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-18-iso-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const sourceCopy = path.join(tmp, 'source-board');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  try {
    await cp(I2C_FIXTURE_DIR, sourceCopy, { recursive: true });
    const origManifest = await readFile(path.join(sourceCopy, I2C_EPRJ3_FILE), 'utf8');

    // Sequential same-runId allocation must not clobber earlier sandbox
    const one = await createSandboxCopy(sourceCopy, I2C_EPRJ3_FILE, 'watch-1');
    const markerOne = path.join(one.sandboxDir, 'marker-one.txt');
    await writeFile(markerOne, 'owned-by-one', 'utf8');

    const two = await createSandboxCopy(sourceCopy, I2C_EPRJ3_FILE, 'watch-1');
    assert.notEqual(one.sandboxDir, two.sandboxDir, 'same runId must get distinct sandbox dirs');
    assert.equal(one.runId, 'watch-1');
    assert.equal(two.runId, 'watch-1');
    assert.ok(path.basename(one.sandboxDir).startsWith('watch-1-'));
    assert.ok(path.basename(two.sandboxDir).startsWith('watch-1-'));
    assert.equal(await pathExists(markerOne), true, 'second sandbox must not wipe first sandbox');

    // Concurrent parallel burst with identical runId
    const parallelHandles = await Promise.all(
      Array.from({ length: 4 }, () => createSandboxCopy(sourceCopy, I2C_EPRJ3_FILE, 'watch-1')),
    );
    const allHandles = [one, two, ...parallelHandles];
    const uniqueDirs = new Set(allHandles.map((h) => h.sandboxDir));
    assert.equal(uniqueDirs.size, allHandles.length, 'all concurrent sandboxes must be unique');

    // Interleaved mutation & cleanup must not affect sibling sandboxes or source
    await writeFile(one.eprj3Path, '{"mutated":true}', 'utf8');
    assert.equal(await readFile(two.eprj3Path, 'utf8'), origManifest);
    assert.equal(await readFile(path.join(sourceCopy, I2C_EPRJ3_FILE), 'utf8'), origManifest);

    await one.cleanup();
    assert.equal(await pathExists(one.sandboxDir), false, 'cleaned sandbox must be removed');
    assert.equal(await pathExists(two.eprj3Path), true, 'cleanup of sandbox 1 must not delete sandbox 2');
    assert.equal(await readFile(two.eprj3Path, 'utf8'), origManifest);

    // Idempotent double cleanup + full teardown
    await one.cleanup();
    await Promise.all(allHandles.slice(1).map((h) => h.cleanup()));
    const remaining = await readdir(sandboxRoot);
    assert.deepEqual(remaining, [], 'all sandboxes must be removed cleanly');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-18: failed createSandboxCopy cleans up empty or half-copied dir and sanitizes runId', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-18-fail-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  try {
    // 1. Missing source directory (ENOENT) leaves zero directories behind
    await assert.rejects(
      () => createSandboxCopy(path.join(tmp, 'does-not-exist'), I2C_EPRJ3_FILE, 'failed-copy'),
      (err: NodeJS.ErrnoException) => err.code === 'ENOENT',
    );
    assert.deepEqual(await readdir(sandboxRoot), [], 'ENOENT failure must leave zero sandbox dirs');

    // 2. Mid-copy failure (EACCES on POSIX non-root) leaves zero half-copied directories behind
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const partialSource = path.join(tmp, 'partial-source');
      await mkdir(partialSource, { recursive: true });
      const okFile = path.join(partialSource, '00-ok.txt');
      const blockedFile = path.join(partialSource, 'zz-blocked.txt');
      await writeFile(okFile, 'keep-me', 'utf8');
      await writeFile(blockedFile, 'secret', 'utf8');
      await chmod(blockedFile, 0o000);
      try {
        await assert.rejects(() => createSandboxCopy(partialSource, I2C_EPRJ3_FILE, 'half-copy'));
        assert.deepEqual(await readdir(sandboxRoot), [], 'partial copy failure must leave zero remnants');
        assert.equal(await readFile(okFile, 'utf8'), 'keep-me');
      } finally {
        await chmod(blockedFile, 0o644);
      }
    }

    // 3. Traversal/empty runIds stay strictly confined to sandboxRoot
    const escaped = await createSandboxCopy(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE, '../escape/../../id');
    const emptyId = await createSandboxCopy(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE, '');
    try {
      assert.equal(path.dirname(escaped.sandboxDir), path.resolve(sandboxRoot));
      assert.equal(path.dirname(emptyId.sandboxDir), path.resolve(sandboxRoot));
    } finally {
      await escaped.cleanup();
      await emptyId.cleanup();
    }
    assert.deepEqual(await readdir(sandboxRoot), []);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-19: overlapping manual triggerCheck calls serialize cleanly without regressing latest or delta', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-19-manual-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  const cycle1Entered = makeDeferred<void>();
  const releaseCycle1 = makeDeferred<void>();
  let formatValidateCalls = 0;

  const driver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      formatValidateCalls++;
      const callIdx = formatValidateCalls;
      if (callIdx === 1) {
        cycle1Entered.resolve();
        await releaseCycle1.promise;
        return {
          ok: true,
          value: {
            ok: false,
            summary: { error: 1, warning: 0, info: 0 },
            problems: [{ severity: 'error', code: 'E_SYNTAX', message: 'Cycle 1 error', fileLine: 10 }],
          },
        };
      }
      return {
        ok: true,
        value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] },
      };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return { ok: true, value: makeProbePayload('4.7k') as T };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('watch-sid');
      try {
        return await fn('watch-sid');
      } finally {
        await hooks?.onClose?.('watch-sid', true);
      }
    },
  };

  const cycleDoneNumbers: number[] = [];
  const handle = await startEprj3Watch({
    driver,
    projectPath: path.join(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE),
    outDir: path.join(tmp, 'watch-out'),
    runInitialCheck: false,
    cliVersionOverride: '4.1.128-mock',
    onEvent: (ev) => {
      if (ev.type === 'cycle_done') cycleDoneNumbers.push(ev.result.snapshot.cycleNumber);
    },
  });

  try {
    const firstPromise = handle.triggerCheck();
    await cycle1Entered.promise;

    // Trigger second manual check while cycle 1 is still blocked
    const secondPromise = handle.triggerCheck();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(formatValidateCalls, 1, 'second triggerCheck must wait for cycle 1 instead of racing it');
    assert.equal(handle.getLatest(), null, 'latest must not be published before cycle 1 finishes');

    releaseCycle1.resolve();
    const [r1, r2] = await Promise.all([firstPromise, secondPromise]);

    assert.equal(r1.snapshot.cycleNumber, 1);
    assert.equal(r1.snapshot.verdict, 'FAIL');
    assert.equal(r1.delta.severity, 'steady_fail');

    assert.equal(r2.snapshot.cycleNumber, 2);
    assert.equal(r2.snapshot.verdict, 'PASS');
    assert.equal(r2.delta.severity, 'improved', 'cycle 2 delta must compare against cycle 1 baseline');
    assert.equal(r2.delta.scoreDelta, r2.snapshot.score - r1.snapshot.score);

    assert.equal(handle.getLatest()?.snapshot.cycleNumber, 2, 'latest must stay monotonically at cycle 2');
    assert.equal(handle.getLatest()?.snapshot.verdict, 'PASS');
    assert.deepEqual(cycleDoneNumbers, [1, 2], 'cycle_done events must fire in strict monotonic order');
  } finally {
    releaseCycle1.resolve();
    await handle.stop();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-19: a throwing triggerCheck does not poison or hang subsequent queued checks', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-19-err-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  let calls = 0;
  const driver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      calls++;
      if (calls === 1) throw new Error('Simulated transient driver crash');
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return { ok: true, value: makeProbePayload('4.7k') as T };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('watch-sid');
      try {
        return await fn('watch-sid');
      } finally {
        await hooks?.onClose?.('watch-sid', true);
      }
    },
  };

  const handle = await startEprj3Watch({
    driver,
    projectPath: path.join(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE),
    outDir: path.join(tmp, 'watch-out'),
    runInitialCheck: false,
    cliVersionOverride: '4.1.128-mock',
  });

  try {
    const first = handle.triggerCheck();
    const second = handle.triggerCheck();
    await assert.rejects(() => first, /Simulated transient driver crash/);
    const r2 = await second;
    assert.equal(r2.snapshot.cycleNumber, 2);
    assert.equal(r2.snapshot.verdict, 'PASS');
    assert.equal(handle.getLatest()?.snapshot.cycleNumber, 2);
  } finally {
    await handle.stop();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-19: mixed FS-triggered save and manual triggerCheck coordinate monotonically without dropping events', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-19-mixed-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const projectDir = path.join(tmp, 'board');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  await cp(I2C_FIXTURE_DIR, projectDir, { recursive: true });
  const eprj3Path = path.join(projectDir, I2C_EPRJ3_FILE);
  const esch2Path = path.join(projectDir, 'sch', 'Schematic1', 'P1.esch2');

  const cycle1Entered = makeDeferred<void>();
  const releaseCycle1 = makeDeferred<void>();
  const cycle3Done = makeDeferred<void>();
  let auditInvocation = 0;

  const driver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate(filePath) {
      // Distinguish L1 sandbox validation (inside sandboxRoot) from fastL1 (inside projectDir)
      const relToSandbox = path.relative(sandboxRoot, filePath);
      if (!relToSandbox.startsWith('..') && !path.isAbsolute(relToSandbox)) {
        auditInvocation++;
        if (auditInvocation === 1) {
          cycle1Entered.resolve();
          await releaseCycle1.promise;
          return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
        }
        if (auditInvocation === 2) {
          return {
            ok: true,
            value: {
              ok: false,
              summary: { error: 1, warning: 0, info: 0 },
              problems: [{ severity: 'error', code: 'E_SYNTAX', message: 'Cycle 2 broken', fileLine: 5 }],
            },
          };
        }
      }
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return { ok: true, value: makeProbePayload('4.7k') as T };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('watch-sid');
      try {
        return await fn('watch-sid');
      } finally {
        await hooks?.onClose?.('watch-sid', true);
      }
    },
  };

  const completed: Array<{ cycle: number; verdict: string; severity: string }> = [];
  const handle = await startEprj3Watch({
    driver,
    projectPath: eprj3Path,
    outDir: path.join(tmp, 'watch-out'),
    debounceMs: 100,
    runInitialCheck: false,
    cliVersionOverride: '4.1.128-mock',
    onEvent: (ev) => {
      if (ev.type === 'cycle_done') {
        completed.push({
          cycle: ev.result.snapshot.cycleNumber,
          verdict: ev.result.snapshot.verdict,
          severity: ev.result.delta.severity,
        });
        if (ev.result.snapshot.cycleNumber >= 3) cycle3Done.resolve();
      }
    },
  });

  try {
    await new Promise((r) => setTimeout(r, 120));

    // Start manual cycle 1 (PASS) and hold it in flight
    const p1 = handle.triggerCheck();
    await Promise.race([
      cycle1Entered.promise,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for cycle 1')), 4000)),
    ]);

    // Queue manual cycle 2 (FAIL) AND mutate file on disk to queue FS cycle 3 (PASS)
    const p2 = handle.triggerCheck();
    const origSch = await readFile(esch2Path, 'utf8');
    await writeFile(esch2Path, `${origSch}\n`, 'utf8');

    // Wait past debounceMs while cycle 1 is still blocked so FS debounce fires mid-flight
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(auditInvocation, 1, 'no overlapping cycle may start while cycle 1 is active');

    releaseCycle1.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.snapshot.cycleNumber, 1);
    assert.equal(r2.snapshot.cycleNumber, 2);

    await Promise.race([
      cycle3Done.promise,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for FS cycle 3')), 8000)),
    ]);

    assert.deepEqual(
      completed.slice(0, 3),
      [
        { cycle: 1, verdict: 'PASS', severity: 'steady_pass' },
        { cycle: 2, verdict: 'FAIL', severity: 'regressed' },
        { cycle: 3, verdict: 'PASS', severity: 'improved' },
      ],
    );
    assert.equal(handle.getLatest()?.snapshot.cycleNumber, 3);
  } finally {
    releaseCycle1.resolve();
    await handle.stop();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-19: stop() blocks late publication of in-flight cycle and rejects queued/post-stop triggerCheck', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-19-stop-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  const cycle2Entered = makeDeferred<void>();
  const releaseCycle2 = makeDeferred<void>();
  let formatCalls = 0;

  const driver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      formatCalls++;
      if (formatCalls === 2) {
        cycle2Entered.resolve();
        await releaseCycle2.promise;
      }
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return { ok: true, value: makeProbePayload('4.7k') as T };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('watch-sid');
      try {
        return await fn('watch-sid');
      } finally {
        await hooks?.onClose?.('watch-sid', true);
      }
    },
  };

  const events: WatchEvent[] = [];
  const handle = await startEprj3Watch({
    driver,
    projectPath: path.join(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE),
    outDir: path.join(tmp, 'watch-out'),
    runInitialCheck: true,
    cliVersionOverride: '4.1.128-mock',
    onEvent: (ev) => events.push(ev),
  });

  try {
    assert.equal(handle.getLatest()?.snapshot.cycleNumber, 1);

    const inFlightCycle2 = handle.triggerCheck();
    await cycle2Entered.promise;
    const queuedCycle3 = handle.triggerCheck();

    await handle.stop();

    await assert.rejects(() => queuedCycle3, /stopped/i);
    await assert.rejects(() => handle.triggerCheck(), /stopped/i);

    const stoppedIdx = events.findIndex((e) => e.type === 'stopped');
    assert.ok(stoppedIdx >= 0, 'stopped event must be emitted');
    const stoppedEvent = events[stoppedIdx];
    assert.ok(stoppedEvent && stoppedEvent.type === 'stopped');
    assert.equal(stoppedEvent.cyclesCompleted, 1);

    releaseCycle2.resolve();
    const lateResult = await inFlightCycle2;
    assert.equal(lateResult.snapshot.cycleNumber, 2);
    assert.equal(handle.getLatest()?.snapshot.cycleNumber, 1, 'in-flight cycle finishing after stop must not overwrite latest');
    assert.equal(events.length, stoppedIdx + 1, 'no watch events may be emitted after stopped');
  } finally {
    releaseCycle2.resolve();
    await handle.stop();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('BUG-AUD-18 + BUG-AUD-19: two concurrent independent watchers sharing sandboxRoot do not collide on watch-1', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-bug-aud-18-19-dual-'));
  const sandboxRoot = path.join(tmp, 'sandboxes');
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  const bothEntered = makeDeferred<void>();
  const seenSandboxDirs = new Set<string>();

  const makeDriver = (): EdaDriverPort => ({
    executable: '/mock/lceda-pro',
    async formatValidate(eprj3Path) {
      seenSandboxDirs.add(path.dirname(eprj3Path));
      if (seenSandboxDirs.size >= 2) bothEntered.resolve();
      await Promise.race([
        bothEntered.promise,
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Dual watcher barrier timed out')), 4000)),
      ]);
      // Confirm this watcher's sandbox file still exists while the other watcher is concurrently active
      assert.equal(await pathExists(eprj3Path), true, `sandbox file vanished during concurrent watch: ${eprj3Path}`);
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return { ok: true, value: makeProbePayload('4.7k') as T };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('watch-sid');
      try {
        return await fn('watch-sid');
      } finally {
        await hooks?.onClose?.('watch-sid', true);
      }
    },
  });

  const [w1, w2] = await Promise.all([
    startEprj3Watch({
      driver: makeDriver(),
      projectPath: path.join(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE),
      outDir: path.join(tmp, 'watch-1'),
      runInitialCheck: true,
      cliVersionOverride: '4.1.128-mock',
    }),
    startEprj3Watch({
      driver: makeDriver(),
      projectPath: path.join(I2C_FIXTURE_DIR, I2C_EPRJ3_FILE),
      outDir: path.join(tmp, 'watch-2'),
      runInitialCheck: true,
      cliVersionOverride: '4.1.128-mock',
    }),
  ]);

  try {
    assert.equal(seenSandboxDirs.size, 2, 'two concurrent watch-1 cycles must use distinct sandboxes');
    assert.equal(w1.getLatest()?.snapshot.verdict, 'PASS');
    assert.equal(w2.getLatest()?.snapshot.verdict, 'PASS');
  } finally {
    await Promise.all([w1.stop(), w2.stop()]);
    assert.deepEqual(await readdir(sandboxRoot), [], 'all sandboxes must be cleaned up after concurrent watches');
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
