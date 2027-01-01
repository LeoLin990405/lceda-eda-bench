import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyChangedEprj3File,
  computeWatchDelta,
  planIncrementalWatchActions,
  summarizeJlcSessions,
} from '../core/live-watch.js';
import type { EdaDriverPort, SessionInfo } from '../core/types.js';
import { appendDecision } from '../ledger/decision-store.js';
import { executeMcpTool } from '../mcp/tools.js';
import { discoverActiveJlcGuiProjects, startEprj3Watch, type WatchEvent } from '../runners/watch-runner.js';
import { startStudioServer } from '../studio/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAD0lEQVR42mNk+M9QzwAEAAgAAf8m+qIAAAAASUVORK5CYII=';

async function waitForEvent<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function makeWatchMockDriver(opts: {
  userSessions?: SessionInfo[];
  r1ValueRef?: { current: string };
  failFormatValidate?: { current: boolean };
} = {}): EdaDriverPort {
  const r1Val = opts.r1ValueRef ?? { current: '4.7k' };
  const failL1 = opts.failFormatValidate ?? { current: false };
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      if (failL1.current) {
        return {
          ok: true,
          value: {
            ok: false,
            summary: { error: 1, warning: 0, info: 0 },
            problems: [{ severity: 'error', code: 'E_SYNTAX', message: 'Invalid token in .esch2', fileLine: 42 }],
          },
        };
      }
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: opts.userSessions ?? [] };
    },
    async invokeCode<T>() {
      const netlist = JSON.stringify({
        version: '2.0.0',
        projectId: 'day1-watch-test',
        components: {
          r1: {
            props: { Designator: 'R1', Value: r1Val.current, FootprintName: 'R0603', 'Supplier Part': 'C23162' },
            pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SDA' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
          },
        },
      });
      return {
        ok: true,
        value: {
          projectUuid: 'watch-uuid',
          persisted: { ok: true },
          consistent: { ok: true, timeout: false },
          overlaps: { checkedCount: 1, sheetCount: 1, overlaps: [] },
          drcViolations: [],
          netlistText: netlist,
          bomCsvText: `Quantity,Designator,Value,Supplier Part\n1,R1,${r1Val.current},C23162\n`,
          pngBase64: TINY_PNG_B64,
          exportErrors: {},
        } as T,
      };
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
}

test('Day 1 pure live-watch logic: file classification, incremental planning, session isolation & save delta', () => {
  // 1. File classification
  assert.equal(classifyChangedEprj3File('sch/Schematic1/P1.esch2'), 'schematic');
  assert.equal(classifyChangedEprj3File('pcb\\PCB1.epcb2'), 'pcb');
  assert.equal(classifyChangedEprj3File('panel/Pnl1.epan2'), 'panel');
  assert.equal(classifyChangedEprj3File('rules.ecfg'), 'config');
  assert.equal(classifyChangedEprj3File('MyBoard.eprj3'), 'manifest');
  assert.equal(classifyChangedEprj3File('.git/index'), 'ignore');
  assert.equal(classifyChangedEprj3File('runs/audit/report.json'), 'ignore');
  assert.equal(classifyChangedEprj3File('sch/Schematic1/~P1.esch2.tmp'), 'ignore');
  assert.equal(classifyChangedEprj3File('README.md'), 'ignore');

  // 2. Incremental plan auto-enables PCB gate when .epcb2 changes, ignores noise bursts
  const noisePlan = planIncrementalWatchActions(['.git/HEAD', 'sch/~autosave.tmp']);
  assert.equal(noisePlan.shouldRun, false);

  const schPlan = planIncrementalWatchActions(['sch/Schematic1/P1.esch2', 'sch/Schematic1/P1.esch2'], {
    alwaysIncludePcb: false,
    projectHasPcb: true,
  });
  assert.equal(schPlan.shouldRun, true);
  assert.equal(schPlan.includePcb, false);
  assert.deepEqual(schPlan.fastValidateRelPaths, ['sch/Schematic1/P1.esch2']);

  const pcbPlan = planIncrementalWatchActions(['pcb/PCB1.epcb2'], {
    alwaysIncludePcb: false,
    projectHasPcb: true,
  });
  assert.equal(pcbPlan.shouldRun, true);
  assert.equal(pcbPlan.includePcb, true);
  assert.deepEqual(pcbPlan.fastValidateRelPaths, ['pcb/PCB1.epcb2']);

  // 3. Session summary strictly separates visible GUI windows (both origin=user and CLI-opened visible windows)
  //    from headless CLI sandboxes & closed sessions
  const summary = summarizeJlcSessions([
    { sessionId: 'gui-1', origin: 'user', headless: false, status: 'open', path: '/workspace/demo-user/Demo.eprj3', title: 'Demo' },
    { sessionId: 'gui-dup', origin: 'user', headless: false, status: 'open', path: '/workspace/demo-user/Demo.eprj3', title: 'Demo' },
    { sessionId: 'gui-cli-visible', origin: 'cli', headless: false, status: 'alive', path: '/workspace/demo-user/OpenedViaCli.eprj3', title: 'JLCEDA Pro' },
    { sessionId: 'gui-home', origin: 'user', headless: false, status: 'open', path: '', title: 'Home' },
    { sessionId: 'cli-1', origin: 'cli', headless: true, status: 'open', path: '/tmp/_eda_bench_sandbox/Demo.eprj3' },
    { sessionId: 'old-1', origin: 'user', headless: false, status: 'closed', path: '/workspace/demo-user/Old.eprj3' },
  ]);
  assert.equal(summary.activeUserGuiSessions.length, 4);
  assert.equal(summary.activeCliSessions.length, 1);
  assert.equal(summary.closedHistoricalCount, 1);
  assert.equal(summary.watchableProjects.length, 2);
  assert.equal(summary.watchableProjects[0]?.projectName, 'Demo');
  assert.equal(summary.watchableProjects[1]?.projectName, 'OpenedViaCli');

  // 4. Delta computation across baseline -> regression -> recovery
  const snap1 = {
    cycleNumber: 1,
    timestamp: '2026-12-29T00:00:00Z',
    verdict: 'PASS' as const,
    score: 100,
    failingLayers: [],
    decisionBlocked: false,
    decisionViolations: [],
    fastL1Errors: 0,
    changedFiles: [],
  };
  const d1 = computeWatchDelta(null, snap1);
  assert.equal(d1.severity, 'steady_pass');

  const snap2 = {
    ...snap1,
    cycleNumber: 2,
    verdict: 'FAIL' as const,
    score: 65,
    failingLayers: ['L3'],
    decisionBlocked: true,
    decisionViolations: ['DEC-R1: expected 4.7k'],
  };
  const d2 = computeWatchDelta(snap1, snap2);
  assert.equal(d2.severity, 'regressed');
  assert.equal(d2.scoreDelta, -35);
  assert.deepEqual(d2.newlyBrokenLayers, ['L3']);
  assert.equal(d2.newDecisionViolations.length, 1);

  const d3 = computeWatchDelta(snap2, { ...snap1, cycleNumber: 3 });
  assert.equal(d3.severity, 'improved');
  assert.equal(d3.scoreDelta, 35);
  assert.deepEqual(d3.newlyFixedLayers, ['L3']);
});

test('Day 1 real filesystem watcher triggers fast L1, sandbox audit, decision guard regression, and stops cleanly', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day1-watch-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const projectDir = path.join(tmp, 'board');
    await cp(path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus'), projectDir, { recursive: true });
    const eprj3Path = path.join(projectDir, 'I2C_Sensor_Bus_Hub.eprj3');
    const esch2Path = path.join(projectDir, 'sch', 'Schematic1', 'P1.esch2');

    const decisionsStore = path.join(tmp, 'decisions.jsonl');
    await appendDecision(decisionsStore, {
      id: 'DEC-R1-PULLUP',
      createdAt: new Date().toISOString(),
      status: 'active',
      targetType: 'component',
      targetId: 'R1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: '4\\.7k' },
      rationale: 'I2C 400kHz pull-up locked at 4.7k',
      sourceQuote: 'Keep R1 = 4.7k',
      author: 'human',
    });

    const r1ValueRef = { current: '4.7k' };
    const driver = makeWatchMockDriver({ r1ValueRef });
    const events: WatchEvent[] = [];

    let resolveCycle2: (() => void) | null = null;
    const cycle2Done = new Promise<void>((resolve) => {
      resolveCycle2 = resolve;
    });

    const handle = await startEprj3Watch({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'watch-out'),
      decisionsStorePath: decisionsStore,
      debounceMs: 80,
      runInitialCheck: true,
      driver,
      cliVersionOverride: '4.1.128-mock',
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'cycle_done' && ev.result.snapshot.cycleNumber >= 2) {
          resolveCycle2?.();
        }
      },
    });

    try {
      const initial = handle.getLatest();
      assert.ok(initial);
      assert.equal(initial.snapshot.verdict, 'PASS');
      assert.equal(initial.snapshot.decisionBlocked, false);
      assert.equal(initial.delta.severity, 'steady_pass');

      // Allow macOS FSEvents / Linux inotify watcher registration to settle before mutating
      await new Promise((r) => setTimeout(r, 150));

      // Simulate user saving a bad edit in JLCEDA Pro GUI (R1 changed from 4.7k to 100k)
      r1ValueRef.current = '100k';
      const origText = await readFile(esch2Path, 'utf8');
      await writeFile(esch2Path, `${origText}\n`, 'utf8');

      await waitForEvent(cycle2Done, 8000, 'Timed out waiting for cycle 2');

      const fastL1Event = events.find((e) => e.type === 'fast_l1');
      assert.ok(fastL1Event && fastL1Event.type === 'fast_l1');
      assert.equal(fastL1Event.totalErrors, 0);

      const cycle2Event = events.find((e) => e.type === 'cycle_done' && e.result.snapshot.cycleNumber === 2);
      assert.ok(cycle2Event && cycle2Event.type === 'cycle_done');
      assert.equal(cycle2Event.result.snapshot.decisionBlocked, true);
      assert.equal(cycle2Event.result.delta.severity, 'regressed');
      assert.ok(cycle2Event.result.delta.newDecisionViolations.length >= 1);
    } finally {
      await handle.stop();
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('Day 1 MCP #12 eda_list_gui_sessions + Studio GUI session attach & live watch endpoints work end-to-end', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day1-studio-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const externalBoardDir = path.join(tmp, 'desktop-board');
  await cp(path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus'), externalBoardDir, { recursive: true });
  const demoEprj3 = path.join(externalBoardDir, 'I2C_Sensor_Bus_Hub.eprj3');
  const mockSessions: SessionInfo[] = [
    {
      sessionId: 'gui-live-001',
      origin: 'user',
      headless: false,
      status: 'open',
      path: demoEprj3,
      title: 'I2C_Sensor_Bus_Hub',
    },
    {
      sessionId: 'cli-temp-999',
      origin: 'cli',
      headless: true,
      status: 'open',
      path: '/tmp/sandbox/other.eprj3',
    },
  ];
  const driver = makeWatchMockDriver({ userSessions: mockSessions });
  const detectCliFn = async () => ({
    ok: true,
    edition: 'mainland' as const,
    command: 'lceda-pro' as const,
    executable: '/mock/lceda-pro',
    onPath: true,
    version: '4.1.128-mock',
    mode: 'HALF_OFFLINE' as const,
    warnings: [],
  });

  // 1. Direct discovery helper + MCP Tool #12 eda_list_gui_sessions
  const discovered = await discoverActiveJlcGuiProjects({ driver, detectCliFn });
  assert.equal(discovered.cliOk, true);
  assert.equal(discovered.summary.watchableProjects.length, 1);
  assert.equal(discovered.summary.watchableProjects[0]?.sessionId, 'gui-live-001');

  const mcpRes = await executeMcpTool('eda_list_gui_sessions', {}, { driver, detectCliFn });
  assert.ok(!mcpRes.isError);
  const mcpJson = JSON.parse(mcpRes.content[0]!.text) as {
    cliOk: boolean;
    summary: { watchableProjects: Array<{ sessionId: string; projectName: string }>; activeCliSessions: unknown[] };
  };
  assert.equal(mcpJson.cliOk, true);
  assert.equal(mcpJson.summary.watchableProjects.length, 1);
  assert.equal(mcpJson.summary.watchableProjects[0]?.projectName, 'I2C_Sensor_Bus_Hub');
  assert.equal(mcpJson.summary.activeCliSessions.length, 1);

  // 2. Studio HTTP endpoints: /api/jlc-sessions, /api/jlc-sessions/attach, /api/workspaces/:id/watch/start, /api/watch/stop
  const handle = await startStudioServer({
    repoRoot: REPO_ROOT,
    workspaceDir: REPO_ROOT,
    runsDir: path.join(tmp, 'runs'),
    decisionsStorePath: path.join(tmp, 'decisions.jsonl'),
    port: 0,
    driver,
    cliVersionOverride: '4.1.128-mock',
  });

  try {
    const sessRes = await fetch(`${handle.url}/api/jlc-sessions`);
    assert.equal(sessRes.status, 200);
    const sessData = (await sessRes.json()) as {
      cliOk: boolean;
      summary: { watchableProjects: Array<{ sessionId: string; projectName: string }> };
      activeWatch: { running: boolean; workspaceId: string | null; cyclesCompleted: number } | null;
    };
    assert.equal(sessData.cliOk, true);
    assert.equal(sessData.summary.watchableProjects.length, 1);
    assert.equal(sessData.activeWatch, null);

    // Reject unknown sessionId cleanly
    const badAttach = await fetch(`${handle.url}/api/jlc-sessions/attach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'does-not-exist' }),
    });
    assert.equal(badAttach.status, 404);

    // Attach active user GUI session into a live Workspace + start watch
    const attachRes = await fetch(`${handle.url}/api/jlc-sessions/attach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'gui-live-001', startWatch: true, includePcb: false }),
    });
    assert.equal(attachRes.status, 200);
    const attached = (await attachRes.json()) as {
      ok: boolean;
      workspace: { id: string; name: string; eprj3Path: string };
      scorecard: { workspaceId: string };
    };
    assert.equal(attached.ok, true);
    assert.ok(attached.workspace.name.includes('[桌面实时]'));
    assert.equal(attached.workspace.eprj3Path, demoEprj3);

    const activeSessRes = await fetch(`${handle.url}/api/jlc-sessions`);
    const activeSessData = (await activeSessRes.json()) as {
      activeWatch: { running: boolean; workspaceId: string; cyclesCompleted: number } | null;
    };
    assert.equal(activeSessData.activeWatch?.running, true);
    assert.equal(activeSessData.activeWatch?.workspaceId, attached.workspace.id);
    assert.ok((activeSessData.activeWatch?.cyclesCompleted ?? 0) >= 1);

    // Stop active watch cleanly
    const stopRes = await fetch(`${handle.url}/api/watch/stop`, { method: 'POST' });
    assert.equal(stopRes.status, 200);
    const stopped = (await stopRes.json()) as { ok: boolean; stopped: boolean };
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);

    const afterStopData = (await (await fetch(`${handle.url}/api/jlc-sessions`)).json()) as {
      activeWatch: unknown;
    };
    assert.equal(afterStopData.activeWatch, null);
  } finally {
    await handle.close();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
