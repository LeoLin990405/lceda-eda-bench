import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { EdaDriverPort, LlmProviderPort, SessionInfo, TaskSpec } from '../core/types.js';
import {
  overrideComponentAttrInEsch2,
  overrideComponentAttrInEsch2Detailed,
} from '../drivers/esch2-mutator.js';
import { locateInLiveEditor } from '../runners/editor-locator.js';
import { runReferenceHarness } from '../runners/reference-harness.js';

function makeLocatorDriver(sessions: SessionInfo[]) {
  const invokedSessions: string[] = [];
  let headlessOpened = 0;

  const driver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: sessions };
    },
    async invokeCode<T>(sid: string) {
      invokedSessions.push(sid);
      return {
        ok: true,
        value: {
          ok: true,
          mode: 'locate',
          tabId: `tab-${sid}`,
          crossProbedSch: true,
          crossProbedPcb: true,
          highlightedNets: [],
          markersPlaced: 0,
          markersCleared: false,
          zoomed: true,
          toastShown: true,
          warnings: [],
        } as unknown as T,
      };
    },
    async withHeadlessSession<T>(_p: string | undefined, fn: (sid: string) => Promise<T>) {
      headlessOpened++;
      return await fn(`headless-${headlessOpened}`);
    },
  };

  return {
    driver,
    invokedSessions,
    getHeadlessOpened: () => headlessOpened,
  };
}

// ---------------------------------------------------------------------------
// BUG-AUD-33: locateInLiveEditor strict projectPath matching (no A-for-B fallback)
// ---------------------------------------------------------------------------

test('BUG-AUD-33: explicit projectPath B.eprj3 MUST NOT fall back to open GUI session A.eprj3 (zero invokeCode calls)', async () => {
  const { driver, invokedSessions, getHeadlessOpened } = makeLocatorDriver([
    { sessionId: 'A', path: '/demo/A.eprj3', origin: 'user', headless: false, status: 'open' },
  ]);

  const res = await locateInLiveEditor({
    projectPath: '/demo/B.eprj3',
    target: { components: ['R1'] },
    driver,
  });

  assert.equal(res.ok, false);
  assert.ok(res.error?.startsWith('TARGET_PROJECT_NOT_OPEN:'), `Unexpected error: ${res.error}`);
  assert.equal(res.attachedMode, 'none');
  assert.equal(res.sessionId, null);
  assert.equal(res.projectPath, '/demo/B.eprj3', 'Returned projectPath must stay the requested target, not A.eprj3');
  assert.equal(res.execution, null);
  assert.deepEqual(invokedSessions, [], 'Unrelated user GUI session A must receive ZERO invokeCode calls');
  assert.equal(getHeadlessOpened(), 0);
});

test('BUG-AUD-33: two open projects, containing directory match, unique basename match, and ambiguous basename rejection', async () => {
  const sessions: SessionInfo[] = [
    { sessionId: 'sess-A', path: '/work/alpha/A.eprj3', origin: 'user', headless: false, status: 'open' },
    { sessionId: 'sess-B', path: '/work/beta/B.eprj3', origin: 'user', headless: false, status: 'open' },
  ];

  // 1. Exact path selects B only, zero calls on A
  {
    const { driver, invokedSessions } = makeLocatorDriver(sessions);
    const res = await locateInLiveEditor({
      projectPath: '/work/beta/B.eprj3',
      target: { components: ['U1'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.attachedMode, 'gui-session');
    assert.equal(res.sessionId, 'sess-B');
    assert.equal(res.projectPath, '/work/beta/B.eprj3');
    assert.deepEqual(invokedSessions, ['sess-B']);
  }

  // 2. Containing directory (with trailing slash) selects B only, zero calls on A
  {
    const { driver, invokedSessions } = makeLocatorDriver(sessions);
    const res = await locateInLiveEditor({
      projectPath: '/work/beta/',
      target: { components: ['R2'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionId, 'sess-B');
    assert.deepEqual(invokedSessions, ['sess-B']);
  }

  // 3. Unique .eprj3 basename selects B only, zero calls on A
  {
    const { driver, invokedSessions } = makeLocatorDriver(sessions);
    const res = await locateInLiveEditor({
      projectPath: 'B.eprj3',
      target: { components: ['C1'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionId, 'sess-B');
    assert.deepEqual(invokedSessions, ['sess-B']);
  }

  // 4. Non-existent project C when A & B are open fails with TARGET_PROJECT_NOT_OPEN and zero calls
  {
    const { driver, invokedSessions } = makeLocatorDriver(sessions);
    const res = await locateInLiveEditor({
      projectPath: '/work/gamma/C.eprj3',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(res.ok, false);
    assert.ok(res.error?.startsWith('TARGET_PROJECT_NOT_OPEN:'));
    assert.deepEqual(invokedSessions, []);
  }

  // 5. Ambiguous bare basename when two different directories have Board.eprj3 refuses to guess
  {
    const dupSessions: SessionInfo[] = [
      { sessionId: 'v1', path: '/work/v1/Board.eprj3', origin: 'user', headless: false, status: 'open' },
      { sessionId: 'v2', path: '/work/v2/Board.eprj3', origin: 'user', headless: false, status: 'open' },
    ];
    const { driver, invokedSessions } = makeLocatorDriver(dupSessions);
    const ambig = await locateInLiveEditor({
      projectPath: 'Board.eprj3',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(ambig.ok, false);
    assert.ok(ambig.error?.startsWith('TARGET_PROJECT_AMBIGUOUS:'));
    assert.deepEqual(invokedSessions, []);

    // Exact path disambiguates to v2 only
    const exact = await locateInLiveEditor({
      projectPath: '/work/v2/Board.eprj3',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(exact.ok, true);
    assert.equal(exact.sessionId, 'v2');
    assert.deepEqual(invokedSessions, ['v2']);
  }
});

test('BUG-AUD-33: cross-platform path normalization (Windows backslashes, drive casing, dot segments, macOS /private/var)', async () => {
  const winSessions: SessionInfo[] = [
    { sessionId: 'win-A', path: 'C:\\Users\\Alice\\Boards\\BoardA\\A.eprj3', origin: 'user', headless: false, status: 'open' },
    { sessionId: 'win-B', path: 'C:\\Users\\Alice\\Boards\\BoardB\\B.eprj3', origin: 'user', headless: false, status: 'open' },
  ];

  // Forward slashes + lowercase drive letter + dot segment matches win-B, zero calls on win-A
  {
    const { driver, invokedSessions } = makeLocatorDriver(winSessions);
    const res = await locateInLiveEditor({
      projectPath: 'c:/users/alice/boards/tmp/../BoardB/B.eprj3',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionId, 'win-B');
    assert.deepEqual(invokedSessions, ['win-B']);
  }

  // Windows containing directory with trailing slash matches win-B
  {
    const { driver, invokedSessions } = makeLocatorDriver(winSessions);
    const res = await locateInLiveEditor({
      projectPath: 'c:/Users/Alice/Boards/BoardB/',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionId, 'win-B');
    assert.deepEqual(invokedSessions, ['win-B']);
  }

  // macOS /private/var alias matches /var
  {
    const { driver, invokedSessions } = makeLocatorDriver([
      { sessionId: 'mac-A', path: '/private/var/folders/demo/A.eprj3', origin: 'user', headless: false, status: 'open' },
      { sessionId: 'mac-B', path: '/private/var/folders/demo/B.eprj3', origin: 'user', headless: false, status: 'open' },
    ]);
    const res = await locateInLiveEditor({
      projectPath: '/var/folders/demo/B.eprj3',
      target: { components: ['R1'] },
      driver,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sessionId, 'mac-B');
    assert.deepEqual(invokedSessions, ['mac-B']);
  }
});

test('BUG-AUD-33: omitted projectPath auto-selects deterministically with warning when multiple GUI sessions are open', async () => {
  const { driver, invokedSessions } = makeLocatorDriver([
    { sessionId: 'first', path: '/demo/First.eprj3', origin: 'user', headless: false, status: 'open' },
    { sessionId: 'second', path: '/demo/Second.eprj3', origin: 'user', headless: false, status: 'open' },
  ]);

  const res = await locateInLiveEditor({
    target: { components: ['R1'] },
    driver,
  });

  assert.equal(res.ok, true);
  assert.equal(res.sessionId, 'first');
  assert.deepEqual(invokedSessions, ['first']);
  assert.ok(res.warnings.some((w) => w.includes('Multiple open JLCEDA GUI sessions')));
});

test('BUG-AUD-33: allowHeadlessProbe with unmatched projectPath skips unrelated GUI session A and probes isolated sandbox', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud33-headless-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-b');
    await mkdir(path.join(projDir, 'sch', 'Schematic1'), { recursive: true });
    const eprj3 = path.join(projDir, 'B.eprj3');
    await writeFile(eprj3, '{"version":"3"}', 'utf8');
    await writeFile(path.join(projDir, 'sch', 'Schematic1', 'P1.esch2'), '{"type":"DOCHEAD"}||{}|\n', 'utf8');

    const { driver, invokedSessions, getHeadlessOpened } = makeLocatorDriver([
      { sessionId: 'user-A', path: '/demo/A.eprj3', origin: 'user', headless: false, status: 'open' },
    ]);

    const res = await locateInLiveEditor({
      projectPath: eprj3,
      allowHeadlessProbe: true,
      target: { components: ['R1'] },
      driver,
    });

    assert.equal(res.ok, true);
    assert.equal(res.attachedMode, 'headless-sandbox');
    assert.equal(getHeadlessOpened(), 1);
    assert.ok(!invokedSessions.includes('user-A'), 'Unrelated user GUI session A must never be invoked');
    assert.deepEqual(invokedSessions, ['headless-1']);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// BUG-AUD-34: esch2-mutator CRLF/EOF preservation, strict mode, instance isolation
// ---------------------------------------------------------------------------

test('BUG-AUD-34: strict mode aborts on missing key with zero partial mutation; CRLF and trailing newline are preserved', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud34-crlf-'));
  try {
    // Audit repro: CRLF without trailing newline, only Designator + Value on R1
    const fileNoTrail = path.join(tmp, 'P1_no_trail.esch2');
    const originalCrlfNoTrail = [
      '{"type":"ATTR"}||{"parentId":"r","key":"Designator","value":"R1"}|',
      '{"type":"ATTR"}||{"parentId":"r","key":"Value","value":"1k"}|',
    ].join('\r\n');
    await writeFile(fileNoTrail, originalCrlfNoTrail, 'utf8');

    // 1. strict: true aborts completely when Supplier Part is missing
    const strictRes = await overrideComponentAttrInEsch2Detailed(
      fileNoTrail,
      'R1',
      { Value: '2k', 'Supplier Part': 'C23162' },
      { strict: true },
    );
    assert.deepEqual(strictRes, {
      ok: false,
      matchedKeys: ['Value'],
      missingKeys: ['Supplier Part'],
      updatedCount: 0,
    });
    assert.equal(
      await readFile(fileNoTrail, 'utf8'),
      originalCrlfNoTrail,
      'strict: true must leave every byte untouched when any requested key is missing',
    );

    // 2. non-strict detailed reports missingKeys AND preserves CRLF & lack of trailing newline
    const partialRes = await overrideComponentAttrInEsch2Detailed(
      fileNoTrail,
      'R1',
      { Value: '2k', 'Supplier Part': 'C23162' },
      { strict: false },
    );
    assert.deepEqual(partialRes, {
      ok: false,
      matchedKeys: ['Value'],
      missingKeys: ['Supplier Part'],
      updatedCount: 1,
    });
    const afterPartial = await readFile(fileNoTrail, 'utf8');
    assert.ok(afterPartial.includes('"value":"2k"'));
    assert.ok(afterPartial.includes('\r\n'), 'CRLF separator must be preserved');
    assert.ok(!afterPartial.endsWith('\n'), 'Absence of trailing newline must be preserved');

    // 3. Default overrideComponentAttrInEsch2 stays backwards compatible AND preserves CRLF
    const legacyCount = await overrideComponentAttrInEsch2(fileNoTrail, 'R1', { Value: '3.3k' });
    assert.equal(legacyCount, 1);
    const afterLegacy = await readFile(fileNoTrail, 'utf8');
    assert.ok(afterLegacy.includes('"value":"3.3k"'));
    assert.ok(afterLegacy.includes('\r\n'));
    assert.ok(!afterLegacy.endsWith('\n'));

    // 4. CRLF WITH trailing newline preserves trailing \r\n
    const fileCrlfTrail = path.join(tmp, 'P1_crlf_trail.esch2');
    const origCrlfTrail = `${originalCrlfNoTrail}\r\n`;
    await writeFile(fileCrlfTrail, origCrlfTrail, 'utf8');
    const resTrail = await overrideComponentAttrInEsch2Detailed(fileCrlfTrail, 'R1', { Value: '4.7k' }, { strict: true });
    assert.deepEqual(resTrail, { ok: true, matchedKeys: ['Value'], missingKeys: [], updatedCount: 1 });
    const afterCrlfTrail = await readFile(fileCrlfTrail, 'utf8');
    assert.ok(afterCrlfTrail.endsWith('\r\n'));
    assert.equal(afterCrlfTrail.split('\r\n').length, 3);

    // 5. LF WITH trailing newline preserves \n and trailing \n
    const fileLfTrail = path.join(tmp, 'P1_lf_trail.esch2');
    const origLfTrail = [
      '{"type":"ATTR"}||{"parentId":"r","key":"Designator","value":"R1"}|',
      '{"type":"ATTR"}||{"parentId":"r","key":"Value","value":"1k"}|',
    ].join('\n') + '\n';
    await writeFile(fileLfTrail, origLfTrail, 'utf8');
    await overrideComponentAttrInEsch2(fileLfTrail, 'R1', { Value: '5.1k' });
    const afterLfTrail = await readFile(fileLfTrail, 'utf8');
    assert.ok(!afterLfTrail.includes('\r'));
    assert.ok(afterLfTrail.endsWith('\n'));
    assert.ok(afterLfTrail.includes('"value":"5.1k"'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-34: multi-instance shared DEVICE template, duplicate keys, and exact byte invariance outside target parentId', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud34-isolation-'));
  try {
    const file = path.join(tmp, 'P1.esch2');
    const lines = [
      '{"type":"DOCHEAD","v":2}||{"docType":"SCH"}|',
      // Cached DEVICE template & template ATTRs with empty parentId — MUST NEVER be modified
      '{"type":"DEVICE","id":"dev-r0603"}||{"name":"R0603","props":{"Value":"1k","Supplier Part":"C_TMPL"}}|',
      '{"type":"ATTR","id":"tmpl-des"}||{"parentId":"","key":"Designator","value":"R?"}|',
      '{"type":"ATTR","id":"tmpl-val"}||{"parentId":"","key":"Value","value":"1k"}|',
      '{"type":"ATTR","id":"tmpl-sp"}||{"parentId":"","key":"Supplier Part","value":"C_TMPL"}|',
      // Tombstone empty-payload ATTR line seen in real JLCEDA fixtures
      '{"type":"ATTR","ticket":34,"id":"e536"}|||',
      // Instance R1 (parentId: "p-r1") with duplicate Value ATTR lines
      '{"type":"ATTR","id":"r1-des"}||{"parentId":"p-r1","key":"Designator","value":"R1"}|',
      '{"type":"ATTR","id":"r1-val-1"}||{"parentId":"p-r1","key":"Value","value":"1k"}|',
      '{"type":"ATTR","id":"r1-val-2"}||{"parentId":"p-r1","key":"Value","value":"1k"}|',
      '{"type":"ATTR","id":"r1-sp"}||{"parentId":"p-r1","key":"Supplier Part","value":"C1111"}|',
      '{"type":"ATTR","id":"r1-fp"}||{"parentId":"p-r1","key":"Footprint","value":"R0603"}|',
      // Sibling instance R2 (same template, different parentId)
      '{"type":"ATTR","id":"r2-des"}||{"parentId":"p-r2","key":"Designator","value":"R2"}|',
      '{"type":"ATTR","id":"r2-val"}||{"parentId":"p-r2","key":"Value","value":"1k"}|',
      '{"type":"ATTR","id":"r2-sp"}||{"parentId":"p-r2","key":"Supplier Part","value":"C1111"}|',
      // Prefix-similar sibling R10 (must not collide with R1)
      '{"type":"ATTR","id":"r10-des"}||{"parentId":"p-r10","key":"Designator","value":"R10"}|',
      '{"type":"ATTR","id":"r10-val"}||{"parentId":"p-r10","key":"Value","value":"1k"}|',
    ];
    await writeFile(file, lines.join('\r\n'), 'utf8');

    const res = await overrideComponentAttrInEsch2Detailed(
      file,
      'R1',
      { Value: '4.7k', 'Supplier Part': 'C23162' },
      { strict: true },
    );
    assert.deepEqual(res, {
      ok: true,
      matchedKeys: ['Value', 'Supplier Part'],
      missingKeys: [],
      updatedCount: 3, // 2 duplicate Value lines + 1 Supplier Part line
    });

    const outRaw = await readFile(file, 'utf8');
    assert.ok(outRaw.includes('\r\n'));
    assert.ok(!outRaw.endsWith('\n'));
    const outLines = outRaw.split('\r\n');
    assert.equal(outLines.length, lines.length);

    // Every line outside indices 7, 8, 9 (R1's Value x2 and Supplier Part) must be byte-for-byte identical
    const mutatedIndices = new Set([7, 8, 9]);
    for (let i = 0; i < lines.length; i++) {
      if (mutatedIndices.has(i)) {
        assert.notEqual(outLines[i], lines[i], `Expected line ${i} to be updated`);
      } else {
        assert.equal(outLines[i], lines[i], `Untouched line ${i} must remain byte-for-byte identical`);
      }
    }
    assert.ok(outLines[7]!.includes('"value":"4.7k"'));
    assert.ok(outLines[8]!.includes('"value":"4.7k"'));
    assert.ok(outLines[9]!.includes('"value":"C23162"'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('BUG-AUD-34: reference-harness override_component_attr surfaces missingKeys instead of silent partial success', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-aud34-harness-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    // Minimal synthetic .eprj3 fixture whose P1.esch2 uses CRLF and lacks Supplier Part on R1
    const fixtureDir = path.join(tmp, 'fixture');
    await mkdir(path.join(fixtureDir, 'sch', 'Schematic1'), { recursive: true });
    await writeFile(path.join(fixtureDir, 'Demo.eprj3'), '{"version":"3"}', 'utf8');
    const esch2Orig = [
      '{"type":"DOCHEAD"}||{"docType":"SCH"}|',
      '{"type":"ATTR"}||{"parentId":"p-r1","key":"Designator","value":"R1"}|',
      '{"type":"ATTR"}||{"parentId":"p-r1","key":"Value","value":"1k"}|',
    ].join('\r\n');
    await writeFile(path.join(fixtureDir, 'sch', 'Schematic1', 'P1.esch2'), esch2Orig, 'utf8');

    const task: TaskSpec = {
      id: 'T-aud34-harness-missing-attr',
      title: 'BUG-AUD-34 test',
      category: 'T2_SCOPED_ECO',
      difficulty: 'easy',
      fixtureName: 'fixture',
      eprj3Filename: 'Demo.eprj3',
      prompt: 'Update R1 to 2k and Supplier Part C23162.',
      assertions: {
        requiredDesignators: ['R1'],
        connections: [],
        noShorts: [],
        bomConstraints: [{ id: 'r1-val', designator: 'R1', description: 'R1=2k', expectedPattern: '^2k$' }],
      },
    };

    const toolOutputs: Array<Record<string, unknown>> = [];
    let turn = 0;
    const providerPort: LlmProviderPort = {
      vendorId: 'mock',
      displayName: 'MockLLM',
      model: 'mock-1',
      async complete(messages) {
        turn++;
        if (turn === 1) {
          return {
            content: 'Updating Value and Supplier Part on R1',
            toolCalls: [
              {
                id: 'tc-1',
                name: 'override_component_attr',
                arguments: { designator: 'R1', value: '2k', supplierPart: 'C23162' },
              },
            ],
            inputTokens: 10,
            outputTokens: 10,
            estimatedUsd: 0,
          };
        }
        const lastTool = messages.filter((m) => m.role === 'tool').pop();
        if (lastTool) {
          toolOutputs.push(JSON.parse(lastTool.content) as Record<string, unknown>);
        }
        if (turn === 2) {
          // After seeing missingKeys, retry with only the valid key (Value)
          return {
            content: 'Retrying with Value only',
            toolCalls: [
              {
                id: 'tc-2',
                name: 'override_component_attr',
                arguments: { designator: 'R1', value: '2k' },
              },
            ],
            inputTokens: 10,
            outputTokens: 10,
            estimatedUsd: 0,
          };
        }
        return { content: 'Done', toolCalls: [], inputTokens: 10, outputTokens: 5, estimatedUsd: 0 };
      },
    };

    const driverPort: EdaDriverPort = {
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
      async invokeCode() {
        return {
          ok: true,
          value: {
            projectUuid: 'demo',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: [],
            exportErrors: {},
            netlistText: JSON.stringify({
              version: '2.0.0',
              components: {
                r1: {
                  props: { Designator: 'R1', Value: '2k' },
                  pinInfoMap: {
                    '1': { number: '1', name: '1', net: 'GND' },
                    '2': { number: '2', name: '2', net: 'SIG' },
                  },
                },
              },
            }),
            bomCsvText: 'Quantity,Designator,Value\n1,R1,2k\n',
            pngBase64: Buffer.from('png').toString('base64'),
          } as never,
        };
      },
    };

    const exportedSandbox = path.join(tmp, 'exported-sandbox');
    const res = await runReferenceHarness({
      task,
      fixtureDir,
      outDir: path.join(tmp, 'out'),
      vendor: 'mock',
      contextMode: 'managed',
      injectFault: false,
      enableDecisionGate: false,
      providerPort,
      driverPort,
      exportSandboxDir: exportedSandbox,
    });

    assert.equal(toolOutputs.length, 2);
    // Turn 1: MUST explicitly surface missingKeys and ok: false (not silently report ok: true, updatedKeys: 1!)
    assert.equal(toolOutputs[0]!.ok, false);
    assert.equal(toolOutputs[0]!.error, 'MISSING_COMPONENT_ATTR_KEYS');
    assert.deepEqual(toolOutputs[0]!.matchedKeys, ['Value']);
    assert.deepEqual(toolOutputs[0]!.missingKeys, ['Supplier Part']);
    assert.equal(toolOutputs[0]!.updatedCount, 0);

    // Turn 2: Succeeds cleanly when only valid key is requested
    assert.equal(toolOutputs[1]!.ok, true);
    assert.deepEqual(toolOutputs[1]!.matchedKeys, ['Value']);
    assert.deepEqual(toolOutputs[1]!.missingKeys, []);
    assert.equal(toolOutputs[1]!.updatedCount, 1);

    assert.equal(res.summary.failedToolCalls, 1);
    assert.equal(res.summary.verdict, 'PASS');

    // Verify exported sandbox P1.esch2 preserved CRLF & lack of trailing newline
    const finalEsch2 = await readFile(path.join(exportedSandbox, 'sch', 'Schematic1', 'P1.esch2'), 'utf8');
    assert.ok(finalEsch2.includes('"value":"2k"'));
    assert.ok(finalEsch2.includes('\r\n'), 'CRLF must be preserved through harness tool call');
    assert.ok(!finalEsch2.endsWith('\n'), 'Trailing newline state must be preserved');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
