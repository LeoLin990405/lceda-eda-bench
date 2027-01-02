import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluatePcbDrc, evaluatePcbSyncAndFab } from '../core/pcb-evaluator.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { EdaDriverPort, LayerResult, PcbProbeSnapshot } from '../core/types.js';
import { evaluateSessionListEnvelope, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { buildHeadlessProbeJs, type HeadlessProbeResult } from '../judge/headless-probe.js';
import {
  evaluateL2Layout,
  evaluateL3Drc,
  mergePcbSyncAndFabIntoL4,
} from '../judge/layer-evaluators.js';
import {
  installCompanionEextIntoJlc,
  uninstallCompanionEextFromJlc,
  type ExtensionCliExecFn,
} from '../runners/extension-packager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

type AsyncProbeFn = (eda: Record<string, unknown>) => Promise<HeadlessProbeResult>;
const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
  argName: string,
  body: string,
) => AsyncProbeFn;

function makeMockEda(failKey: string | null, opts?: { emptyPcbs?: boolean; realPcbDrcFail?: boolean }) {
  const ok = async () => ({ ok: true });
  const empty = async () => [];
  const bad = async () => {
    throw new Error('BRIDGE_DISCONNECTED');
  };
  return {
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ uuid: 'demo-proj' }),
      waitForReady: ok,
    },
    dmt_Schematic: {
      getAllSchematicsInfo: async () => [{ page: [{ uuid: 'sch-1', name: 'P1' }] }],
    },
    dmt_EditorControl: {
      openDocument: ok,
      waitForDocumentReady: ok,
    },
    sch_Document: {
      checkComponentOverlaps:
        failKey === 'overlap' ? bad : async () => ({ checkedCount: 4, overlaps: [] }),
      waitForAllDocsConsistent: ok,
    },
    sch_SourceDocument: {
      waitForPersistReady: ok,
    },
    sch_Drc: {
      check: failKey === 'schDrc' ? bad : empty,
    },
    sch_ManufactureData: {
      getNetlistFile: async () => null,
      getBomFile: async () => null,
      getPngFile: async () => null,
    },
    dmt_Pcb: {
      getAllPcbsInfo:
        failKey === 'pcb'
          ? bad
          : opts?.emptyPcbs
            ? empty
            : async () => [{ uuid: 'pcb-1', name: 'PCB1' }],
    },
    pcb_PrimitiveComponent: {
      getAll: failKey === 'components' ? bad : empty,
    },
    pcb_Document: {
      getRatlines: failKey === 'ratlines' ? bad : empty,
    },
    pcb_Drc: {
      check:
        failKey === 'drc'
          ? bad
          : async (_a: unknown, _b: unknown, tree: boolean) =>
              tree ? [] : opts?.realPcbDrcFail ? false : true,
    },
    pcb_ManufactureData: {
      getGerberFile: failKey === 'gerber' ? bad : async () => null,
      getPickAndPlaceFile: failKey === 'pickAndPlace' ? bad : async () => null,
    },
  };
}

function makePassL4(): LayerResult {
  return {
    layer: 'L4_TOPOLOGY_BOM',
    verdict: 'PASS',
    summary: 'Base L4 OK',
    durationMs: 0,
    metrics: {},
    findings: [],
  };
}

test('BUG-AUD-09: headless probe captures bridge exceptions into exportErrors and evaluators yield ERROR (never silent PASS or board FAIL)', async () => {
  const execProbe = new AsyncFunctionCtor('eda', buildHeadlessProbeJs(true));

  // 1. Clean empty results still PASS across L2, L3, L4
  const cleanProbe = await execProbe(makeMockEda(null));
  assert.deepEqual(cleanProbe.exportErrors, {});
  assert.deepEqual(cleanProbe.pcb?.exportErrors, {});
  assert.equal(evaluateL2Layout(cleanProbe, undefined, 10).verdict, 'PASS');
  assert.equal(evaluateL3Drc(cleanProbe, undefined, {}).verdict, 'PASS');
  assert.equal(
    mergePcbSyncAndFabIntoL4(makePassL4(), cleanProbe, [], {
      requireSchPcbSync: true,
      requireGerber: false,
      requirePickAndPlace: false,
    }).verdict,
    'PASS',
  );

  // 2. checkComponentOverlaps throws -> L2 ERROR with INFRA_PROBE_OVERLAPS_FAILED
  const ovProbe = await execProbe(makeMockEda('overlap'));
  assert.match(ovProbe.exportErrors.overlaps ?? '', /BRIDGE_DISCONNECTED/);
  const l2Ov = evaluateL2Layout(ovProbe, undefined, 10);
  assert.equal(l2Ov.verdict, 'ERROR');
  assert.ok(l2Ov.findings.some((f) => f.code === 'INFRA_PROBE_OVERLAPS_FAILED'));

  // 3. sch_Drc.check throws -> L3 ERROR with INFRA_PROBE_SCH_DRC_FAILED
  const schDrcProbe = await execProbe(makeMockEda('schDrc'));
  assert.match(schDrcProbe.exportErrors.schDrc ?? '', /BRIDGE_DISCONNECTED/);
  const l3Sch = evaluateL3Drc(schDrcProbe, undefined, {});
  assert.equal(l3Sch.verdict, 'ERROR');
  assert.ok(l3Sch.findings.some((f) => f.code === 'INFRA_PROBE_SCH_DRC_FAILED'));

  // 4. pcb_Document.getRatlines throws -> L3 ERROR (never silent PASS)
  const ratProbe = await execProbe(makeMockEda('ratlines'));
  assert.match(ratProbe.pcb?.exportErrors.ratlines ?? '', /BRIDGE_DISCONNECTED/);
  const l3Rat = evaluateL3Drc(ratProbe, undefined, {});
  assert.equal(l3Rat.verdict, 'ERROR');
  assert.ok(l3Rat.findings.some((f) => f.code === 'INFRA_PROBE_PCB_RATLINES_FAILED'));

  // 5. pcb_Drc.check throws -> L3 ERROR (never board PCB_DRC_FAILED)
  const drcProbe = await execProbe(makeMockEda('drc'));
  assert.match(drcProbe.pcb?.exportErrors.drc ?? '', /BRIDGE_DISCONNECTED/);
  const l3Drc = evaluateL3Drc(drcProbe, undefined, {});
  assert.equal(l3Drc.verdict, 'ERROR');
  assert.ok(l3Drc.findings.some((f) => f.code === 'INFRA_PROBE_PCB_DRC_FAILED'));
  assert.ok(!l3Drc.findings.some((f) => f.code === 'PCB_DRC_FAILED'));

  // 6. dmt_Pcb.getAllPcbsInfo throws -> L3 & L4 ERROR (never PCB_DOCUMENT_MISSING)
  const pcbProbe = await execProbe(makeMockEda('pcb'));
  assert.equal(pcbProbe.pcb, null);
  assert.match(pcbProbe.exportErrors.pcb ?? '', /BRIDGE_DISCONNECTED/);
  const l3Pcb = evaluateL3Drc(pcbProbe, undefined, {});
  assert.equal(l3Pcb.verdict, 'ERROR');
  assert.ok(l3Pcb.findings.some((f) => f.code === 'INFRA_PROBE_PCB_FAILED'));
  assert.ok(!l3Pcb.findings.some((f) => f.code === 'PCB_DOCUMENT_MISSING'));
  const l4Pcb = mergePcbSyncAndFabIntoL4(makePassL4(), pcbProbe, ['R1'], { requireSchPcbSync: true });
  assert.equal(l4Pcb.verdict, 'ERROR');
  assert.ok(l4Pcb.findings.some((f) => f.code === 'INFRA_PROBE_PCB_FAILED'));
  assert.ok(!l4Pcb.findings.some((f) => f.code === 'PCB_SYNC_DOCUMENT_MISSING'));

  // 7. pcb_PrimitiveComponent.getAll throws -> L4 ERROR (never PCB_SYNC_MISSING_FOOTPRINT)
  const compProbe = await execProbe(makeMockEda('components'));
  assert.match(compProbe.pcb?.exportErrors.components ?? '', /BRIDGE_DISCONNECTED/);
  const l4Comp = mergePcbSyncAndFabIntoL4(makePassL4(), compProbe, ['R1'], { requireSchPcbSync: true });
  assert.equal(l4Comp.verdict, 'ERROR');
  assert.ok(l4Comp.findings.some((f) => f.code === 'INFRA_PROBE_PCB_COMPONENTS_FAILED'));
  assert.ok(!l4Comp.findings.some((f) => f.code === 'PCB_SYNC_MISSING_FOOTPRINT'));

  // 8. getGerberFile / getPickAndPlaceFile throws -> L4 ERROR when required (never PCB_FAB_*_MISSING)
  const gerberProbe = await execProbe(makeMockEda('gerber'));
  assert.match(gerberProbe.pcb?.exportErrors.gerber ?? '', /BRIDGE_DISCONNECTED/);
  const l4Gerber = mergePcbSyncAndFabIntoL4(makePassL4(), gerberProbe, [], { requireGerber: true });
  assert.equal(l4Gerber.verdict, 'ERROR');
  assert.ok(l4Gerber.findings.some((f) => f.code === 'INFRA_PROBE_PCB_GERBER_FAILED'));
  assert.ok(!l4Gerber.findings.some((f) => f.code === 'PCB_FAB_GERBER_MISSING'));

  const pnpProbe = await execProbe(makeMockEda('pickAndPlace'));
  assert.match(pnpProbe.pcb?.exportErrors.pickAndPlace ?? '', /BRIDGE_DISCONNECTED/);
  const l4Pnp = mergePcbSyncAndFabIntoL4(makePassL4(), pnpProbe, [], { requirePickAndPlace: true });
  assert.equal(l4Pnp.verdict, 'ERROR');
  assert.ok(l4Pnp.findings.some((f) => f.code === 'INFRA_PROBE_PCB_PNP_FAILED'));
  assert.ok(!l4Pnp.findings.some((f) => f.code === 'PCB_FAB_PNP_MISSING'));

  // 9. Genuine design defects (without exportErrors) still yield FAIL with design codes
  const realDrcFailProbe = await execProbe(makeMockEda(null, { realPcbDrcFail: true }));
  const l3RealFail = evaluateL3Drc(realDrcFailProbe, undefined, {});
  assert.equal(l3RealFail.verdict, 'FAIL');
  assert.ok(l3RealFail.findings.some((f) => f.code === 'PCB_DRC_FAILED'));

  const emptyPcbProbe = await execProbe(makeMockEda(null, { emptyPcbs: true }));
  assert.equal(emptyPcbProbe.exportErrors.pcb, undefined);
  assert.equal(evaluateL3Drc(emptyPcbProbe, undefined, {}).verdict, 'FAIL');
  assert.equal(
    mergePcbSyncAndFabIntoL4(makePassL4(), emptyPcbProbe, [], {}).verdict,
    'FAIL',
  );

  // Genuine 0-byte Gerber (no bridge error) yields FAIL with PCB_FAB_GERBER_MISSING
  const emptyGerberL4 = mergePcbSyncAndFabIntoL4(makePassL4(), cleanProbe, [], { requireGerber: true });
  assert.equal(emptyGerberL4.verdict, 'FAIL');
  assert.ok(emptyGerberL4.findings.some((f) => f.code === 'PCB_FAB_GERBER_MISSING'));
});

test('BUG-AUD-09: L2 requires consistent.ok === true && !timeout and pure PCB evaluators surface verdict=ERROR', async () => {
  const notConsistent = evaluateL2Layout(
    {
      projectUuid: 'p',
      persisted: { ok: true },
      consistent: { ok: false, timeout: false },
      overlaps: { checkedCount: 0, overlaps: [] },
      drcViolations: [],
      netlistText: null,
      bomCsvText: null,
      pngBase64: null,
      exportErrors: {},
    },
    undefined,
    5,
  );
  assert.equal(notConsistent.verdict, 'ERROR');
  assert.equal(notConsistent.metrics.consistentOk, false);
  assert.ok(notConsistent.findings.some((f) => f.code === 'CANVAS_NOT_CONSISTENT'));

  const timedOutConsistent = evaluateL2Layout(
    {
      projectUuid: 'p',
      persisted: { ok: true },
      consistent: { ok: true, timeout: true },
      overlaps: { checkedCount: 0, overlaps: [] },
      drcViolations: [],
      netlistText: null,
      bomCsvText: null,
      pngBase64: null,
      exportErrors: {},
    },
    undefined,
    5,
  );
  assert.equal(timedOutConsistent.verdict, 'ERROR');
  assert.equal(timedOutConsistent.metrics.consistentOk, false);
  assert.ok(timedOutConsistent.findings.some((f) => f.code === 'CANVAS_CONSISTENCY_TIMEOUT'));

  const baseSnap: PcbProbeSnapshot = {
    pcbUuid: 'pcb-1',
    pcbName: 'PCB1',
    componentDesignators: [],
    ratlineCount: 0,
    drcPassed: false,
    drcCategories: [],
    gerberBase64: null,
    gerberBytes: 0,
    pickAndPlaceCsv: null,
    pickAndPlaceBytes: 0,
    exportErrors: { drc: 'Error: BRIDGE_DISCONNECTED' },
  };
  const drcRes = evaluatePcbDrc(baseSnap, { maxPcbDrcErrors: 0, maxRatlines: 0 });
  assert.equal(drcRes.verdict, 'ERROR');
  assert.equal(drcRes.infraError, true);
  assert.equal(drcRes.passed, false);
  assert.ok(!drcRes.findings.some((f) => f.code === 'PCB_DRC_FAILED'));

  const syncRes = evaluatePcbSyncAndFab(
    { ...baseSnap, exportErrors: { gerber: 'Error: BRIDGE_DISCONNECTED' } },
    [],
    { requireSchPcbSync: true, requireGerber: true, requirePickAndPlace: false },
  );
  assert.equal(syncRes.verdict, 'ERROR');
  assert.equal(syncRes.infraError, true);
  assert.equal(syncRes.passed, false);

  // Full judgeProject integration: PCB bridge error stays ERROR (score 0, INFRA_ERROR)
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud09-judge-'));
  try {
    const netlist = JSON.stringify({
      version: '2.0.0',
      components: {
        r1: {
          props: { Designator: 'R1', Value: '1k' },
          pinInfoMap: { '1': { name: '1', number: '1', net: 'VCC' }, '2': { name: '2', number: '2', net: 'GND' } },
        },
      },
    });
    const mockDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async withHeadlessSession(_p, fn) {
        return await fn('owned-sid');
      },
      async invokeCode<T>() {
        const val: HeadlessProbeResult = {
          projectUuid: 'demo',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 1, overlaps: [] },
          drcViolations: [],
          netlistText: netlist,
          bomCsvText: 'Quantity,Designator,Value\n1,R1,1k\n',
          pngBase64: 'aQ==',
          exportErrors: {},
          pcb: {
            pcbUuid: 'pcb-1',
            pcbName: 'PCB1',
            componentDesignators: ['R1'],
            ratlineCount: 0,
            drcPassed: true,
            drcCategories: [],
            gerberBase64: null,
            gerberBytes: 0,
            pickAndPlaceCsv: 'Designator,Mid X,Mid Y\nR1,1,1\n',
            pickAndPlaceBytes: 32,
            exportErrors: { gerber: 'Error: BRIDGE_DISCONNECTED' },
          },
        };
        return { ok: true, value: val as unknown as T };
      },
    };
    const report = await judgeProject({
      eprj3Path: path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3'),
      outDir: tmp,
      includePcb: true,
      driver: mockDriver,
    });
    assert.equal(report.verdict, 'ERROR');
    assert.equal(report.score, 0);
    assert.equal(classifyFailure(report).primary, 'INFRA_ERROR');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-13: withHeadlessSession closes owned session when onOpen throws and extension-packager falls back to session abort', async () => {
  // 1. LcedaCliDriver.withHeadlessSession: onOpen throws ENOSPC -> closeSession STILL executes on owned session
  const driver = new LcedaCliDriver('stub-cli');
  const closedSids: string[] = [];
  const onCloseCalls: Array<{ sid: string; ok: boolean }> = [];
  driver.openHeadless = async () => ({ ok: true, value: { sessionId: 'owned-headless-1' } });
  driver.closeSession = async (sid: string) => {
    closedSids.push(sid);
    return { ok: true, value: { closed: true } };
  };

  await assert.rejects(
    () =>
      driver.withHeadlessSession(
        undefined,
        async () => {
          throw new Error('fn should not run when onOpen throws');
        },
        {
          onOpen() {
            throw new Error('ENOSPC');
          },
          onClose(sid, ok) {
            onCloseCalls.push({ sid, ok });
          },
        },
      ),
    /ENOSPC/,
  );
  assert.deepEqual(closedSids, ['owned-headless-1']);
  assert.deepEqual(onCloseCalls, [{ sid: 'owned-headless-1', ok: true }]);

  // 1b. If onClose ALSO throws during primary error unwinding, original onOpen error is preserved and closeSession still ran
  closedSids.length = 0;
  await assert.rejects(
    () =>
      driver.withHeadlessSession(
        undefined,
        async () => {},
        {
          onOpen() {
            throw new Error('ENOSPC_PRIMARY');
          },
          onClose() {
            throw new Error('ENOSPC_CLOSE_HOOK');
          },
        },
      ),
    /ENOSPC_PRIMARY/,
  );
  assert.deepEqual(closedSids, ['owned-headless-1']);

  // 2. uninstallCompanionEextFromJlc: close fails -> falls back to abort on owned session only
  const abortRecoverCalls: string[][] = [];
  const abortRecoverExec: ExtensionCliExecFn = async (_exe, args) => {
    abortRecoverCalls.push(args);
    if (args[0] === 'open') return { ok: true, value: { sessionId: 'owned-ext-1' } };
    if (args[0] === 'extension' && args[1] === 'uninstall') return { ok: true, value: true };
    if (args[0] === 'session' && args[1] === 'close') {
      return { ok: false, error: { code: 'CLOSE_TIMEOUT', message: 'close timed out' } };
    }
    if (args[0] === 'session' && args[1] === 'abort') {
      return { ok: true, value: { aborted: true } };
    }
    return { ok: false, error: { code: 'UNEXPECTED', message: args.join(' ') } };
  };
  const recovered = await uninstallCompanionEextFromJlc({
    executableOverride: 'stub',
    execCli: abortRecoverExec,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.sessionClosed, true);
  assert.equal(recovered.sessionCloseWarning, undefined);
  assert.deepEqual(
    abortRecoverCalls.map((a) => a.slice(0, 2).join(' ')),
    ['open --headless', 'extension uninstall', 'session close', 'session abort'],
  );
  for (const call of abortRecoverCalls.filter((a) => a[0] === 'session')) {
    assert.ok(call.includes('owned-ext-1'), 'Cleanup must target ONLY owned headless session');
  }

  // 3. uninstallCompanionEextFromJlc: BOTH close and abort fail -> surfaces error and ok=false, sessionClosed=false
  const bothFailCalls: string[][] = [];
  const bothFailExec: ExtensionCliExecFn = async (_exe, args) => {
    bothFailCalls.push(args);
    if (args[0] === 'open') return { ok: true, value: { sessionId: 'owned-ext-2' } };
    if (args[0] === 'extension' && args[1] === 'uninstall') return { ok: true, value: true };
    if (args[0] === 'session') {
      return { ok: false, error: { code: 'BRIDGE_ERR', message: `${args[1]} failed` } };
    }
    return { ok: false, error: { code: 'UNEXPECTED', message: args.join(' ') } };
  };
  const bothFailed = await uninstallCompanionEextFromJlc({
    executableOverride: 'stub',
    execCli: bothFailExec,
  });
  assert.equal(bothFailed.sessionClosed, false);
  assert.equal(bothFailed.ok, false);
  assert.match(bothFailed.sessionCloseWarning ?? '', /owned-ext-2/);
  assert.match(bothFailed.error ?? '', /owned-ext-2/);
  assert.deepEqual(
    bothFailCalls.map((a) => a.slice(0, 2).join(' ')),
    ['open --headless', 'extension uninstall', 'session close', 'session abort'],
  );

  // 4. installCompanionEextIntoJlc: close fails -> abort fallback succeeds
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud13-ext-'));
  try {
    const instCalls: string[][] = [];
    const instExec: ExtensionCliExecFn = async (_exe, args) => {
      instCalls.push(args);
      if (args[0] === 'auth') return { ok: true, value: { loggedIn: true } };
      if (args[0] === 'open') return { ok: true, value: { sessionId: 'owned-inst-1' } };
      if (args[0] === 'extension' && args[1] === 'install') return { ok: true, value: true };
      if (args[0] === 'extension' && args[1] === 'set-status') return { ok: true, value: true };
      if (args[0] === 'functions') return { ok: true, value: [{ uuid: 'edabench000000000000000000000001' }] };
      if (args[0] === 'invoke') return { ok: true, value: { ok: true } };
      if (args[0] === 'session' && args[1] === 'close') {
        return { ok: false, error: { code: 'CLOSE_FAILED', message: 'busy' } };
      }
      if (args[0] === 'session' && args[1] === 'abort') return { ok: true, value: true };
      return { ok: false, error: { code: 'UNEXPECTED', message: args.join(' ') } };
    };
    const instRes = await installCompanionEextIntoJlc({
      outDir: tmp,
      executableOverride: 'stub',
      execCli: instExec,
    });
    assert.equal(instRes.ok, true);
    assert.equal(instRes.sessionClosed, true);
    assert.ok(instCalls.some((a) => a[0] === 'session' && a[1] === 'close' && a.includes('owned-inst-1')));
    assert.ok(instCalls.some((a) => a[0] === 'session' && a[1] === 'abort' && a.includes('owned-inst-1')));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-14: LcedaCliDriver.listSessions preserves error envelopes and evaluateSessionListEnvelope distinguishes unknown vs zero leaked sessions', async () => {
  // Pure envelope evaluation across all 4 required scenarios
  const errEval = evaluateSessionListEnvelope({
    ok: false,
    error: { code: 'BRIDGE_DISCONNECTED', message: 'bridge offline' },
  });
  assert.equal(errEval.ok, false);
  assert.equal(errEval.activeSessionsRemaining, null);
  assert.match(errEval.error ?? '', /BRIDGE_DISCONNECTED/);

  const malformedEval = evaluateSessionListEnvelope({ ok: true });
  assert.equal(malformedEval.ok, false);
  assert.equal(malformedEval.activeSessionsRemaining, null);

  const emptyEval = evaluateSessionListEnvelope({ ok: true, value: [] });
  assert.equal(emptyEval.ok, true);
  assert.equal(emptyEval.activeSessionsRemaining, 0);

  const guiOnlyEval = evaluateSessionListEnvelope({
    ok: true,
    value: [{ sessionId: 'gui-tab', origin: 'user', headless: false, status: 'open' }],
  });
  assert.equal(guiOnlyEval.ok, true);
  assert.equal(guiOnlyEval.activeSessionsRemaining, 0);

  const leakedEval = evaluateSessionListEnvelope({
    ok: true,
    value: [
      { sessionId: 'gui-tab', origin: 'user', headless: false, status: 'open' },
      { sessionId: 'cli-leaked', origin: 'cli', headless: true, status: 'open' },
      { sessionId: 'cli-closed', origin: 'cli', headless: true, status: 'closed' },
    ],
  });
  assert.equal(leakedEval.ok, true);
  assert.equal(leakedEval.activeSessionsRemaining, 1);
  assert.deepEqual(
    leakedEval.activeHeadlessSessions.map((s) => s.sessionId),
    ['cli-leaked'],
  );

  // Live LcedaCliDriver.listSessions against stub executable
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud14-driver-'));
  try {
    const isWin = process.platform === 'win32';
    const makeStub = async (name: string, jsonPayload: string): Promise<string> => {
      const p = path.join(tmp, isWin ? `${name}.cmd` : name);
      const body = isWin
        ? `@echo off\r\necho ${jsonPayload}\r\n`
        : `#!/bin/sh\nprintf '%s\\n' '${jsonPayload}'\n`;
      await writeFile(p, body, 'utf8');
      if (!isWin) await chmod(p, 0o700);
      return p;
    };

    const errStub = await makeStub(
      'cli-err',
      '{"ok":false,"error":{"code":"BRIDGE_DISCONNECTED","message":"offline"}}',
    );
    const errRes = await new LcedaCliDriver(errStub).listSessions();
    assert.equal(errRes.ok, false);
    assert.equal(errRes.value, undefined);
    assert.equal(errRes.error?.code, 'BRIDGE_DISCONNECTED');

    const nonArrayStub = await makeStub('cli-nonarray', '{"ok":true}');
    const nonArrayRes = await new LcedaCliDriver(nonArrayStub).listSessions();
    assert.equal(nonArrayRes.ok, false);
    assert.equal(nonArrayRes.error?.code, 'INVALID_SESSION_LIST');

    const okStub = await makeStub(
      'cli-ok',
      '{"ok":true,"value":[{"sessionId":"gui-1","origin":"user","headless":false,"status":"open"}]}',
    );
    const okRes = await new LcedaCliDriver(okStub).listSessions();
    assert.equal(okRes.ok, true);
    assert.equal(Array.isArray(okRes.value), true);
    assert.equal(evaluateSessionListEnvelope(okRes).activeSessionsRemaining, 0);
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

test('BUG-AUD-41 (real execFile subprocess): LcedaCliDriver isolates bridge crash as ERROR and closes or aborts sess-crash-41 with zero leaked sessions', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud41-exec-'));
  const fixtureEprj3 = path.join(REPO_ROOT, 'fixtures', 'board-555-typec', 'Warmup_555_Breathing_LED.eprj3');
  const targetSid = 'sess-crash-41';
  const userGuiSid = 'user-gui-keep-41';

  try {
    const stub = await writeCrashStubCli(tmp, 'fake-cli-41', {
      sessionId: targetSid,
      userGuiSessionId: userGuiSid,
    });

    await writeFile(stub.logPath, '', 'utf8');
    const driverCloseOk = new LcedaCliDriver(stub.cliPath);
    const outCloseOk = path.join(tmp, 'out-close-ok');
    const reportCloseOk = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: outCloseOk,
      driver: driverCloseOk,
    });
    assert.equal(reportCloseOk.verdict, 'ERROR');
    assert.equal(reportCloseOk.score, 0);
    const callsCloseOk = (await readFile(stub.logPath, 'utf8')).trim().split(/\r?\n/).map((l) => l.trim());
    assert.ok(callsCloseOk.some((l) => l === `session close --session ${targetSid} --destroy`));
    assert.ok(!callsCloseOk.some((l) => l.startsWith('session abort')));
    const evalCloseOk = evaluateSessionListEnvelope(await driverCloseOk.listSessions());
    assert.equal(evalCloseOk.ok, true);
    assert.equal(evalCloseOk.activeSessionsRemaining, 0);
    assert.equal((await verifyEventLedger(path.join(outCloseOk, 'events.jsonl'))).ok, true);

    await writeFile(stub.closeFailFlagPath, '1', 'utf8');
    await writeFile(stub.logPath, '', 'utf8');
    const driverAbortFallback = new LcedaCliDriver(stub.cliPath);
    const outAbortFallback = path.join(tmp, 'out-abort-fallback');
    const reportAbortFallback = await judgeProject({
      eprj3Path: fixtureEprj3,
      outDir: outAbortFallback,
      driver: driverAbortFallback,
    });
    assert.equal(reportAbortFallback.verdict, 'ERROR');
    const callsAbort = (await readFile(stub.logPath, 'utf8')).trim().split(/\r?\n/).map((l) => l.trim());
    const idxClose = callsAbort.findIndex((l) => l === `session close --session ${targetSid} --destroy`);
    const idxAbort = callsAbort.findIndex((l) => l === `session abort --session ${targetSid}`);
    assert.ok(idxClose >= 0 && idxAbort > idxClose);
    const evalAbort = evaluateSessionListEnvelope(await driverAbortFallback.listSessions());
    assert.equal(evalAbort.ok, true);
    assert.equal(evalAbort.activeSessionsRemaining, 0);
    assert.equal((await verifyEventLedger(path.join(outAbortFallback, 'events.jsonl'))).ok, true);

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
    const evalReject = evaluateSessionListEnvelope(await driverReject.listSessions());
    assert.equal(evalReject.ok, true);
    assert.equal(evalReject.activeSessionsRemaining, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
