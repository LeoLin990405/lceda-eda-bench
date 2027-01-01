import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { REFERENCE_BOARD_CONTRACTS } from '../core/bom-reconcile.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { appendDecision } from '../ledger/decision-store.js';
import { MCP_PROMPTS, MCP_RESOURCES } from '../mcp/resources-prompts.js';
import { createMcpStdioServer, handleMcpRequest, type JsonRpcResponse } from '../mcp/stdio-server.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const MOCK_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'mcp-unit-test',
  components: {
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-3.3', 'Supplier Part': 'C6186', FootprintName: 'SOT-223' },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
      },
    },
    c1: {
      props: { Designator: 'C1', Value: '10uF', 'Supplier Part': 'C15850', FootprintName: 'C0805' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
  },
});

function createMockDriver(): EdaDriverPort {
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [{ sessionId: 'gui-tab', headless: false, origin: 'gui', status: 'open' }] };
    },
    async invokeCode() {
      return {
        ok: true,
        value: {
          projectUuid: 'mcp-mock-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 2, overlaps: [] },
          drcViolations: [],
          netlistText: MOCK_NETLIST,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,U1,AMS1117-3.3,C6186\n1,C1,10uF,C15850\n',
          pngBase64: Buffer.from('mock-png').toString('base64'),
          exportErrors: {},
          pcb: {
            pcbUuid: 'mock-pcb-uuid',
            pcbName: 'PCB1',
            componentDesignators: ['U1', 'C1'],
            ratlineCount: 0,
            drcPassed: true,
            drcCategories: [],
            gerberBase64: buildStoredZip({
              'Gerber_TopLayer.GTL': 'G04 top*M02*',
              'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
              'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
              'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
              'Gerber_BoardOutlineLayer.GKO': '%FSLAX45Y45*%%MOMM*%G01X0Y0D02*G01X3000000Y0D01*G01X3000000Y2000000D01*G01X0Y2000000D01*G01X0Y0D01*M02*',
              'Drill_PTH_Through.DRL': 'M48\nMETRIC\nT01C0.305\n%\nT01\nX10.0Y10.0\nM30',
            }).toString('base64'),
            gerberBytes: 640,
            pickAndPlaceCsv: 'Designator,Mid X,Mid Y,Layer,Rotation\nU1,10,10,T,0\nC1,15,10,T,0\n',
            pickAndPlaceBytes: 68,
            exportErrors: {},
          },
        } as never,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('mcp-mock-sid');
      try {
        return await fn('mcp-mock-sid');
      } finally {
        await hooks?.onClose?.('mcp-mock-sid', true);
      }
    },
  };
}

test('F3 MCP stdio server (NDJSON): initialize, tools/list, tools/call audit + verify-ledger, and JSON-RPC error codes', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f3-mcp-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    let stdoutText = '';
    output.on('data', (chunk: Buffer) => {
      stdoutText += chunk.toString('utf8');
    });

    const mockDriver = createMockDriver();
    const server = createMcpStdioServer({
      input,
      output,
      stderr,
      deps: {
        repoRoot: REPO_ROOT,
        driver: mockDriver,
        cliVersionOverride: '4.1.128-mock',
        detectCliFn: async () => ({
          ok: true,
          executable: '/mock/lceda-pro',
          edition: 'mainland',
          command: 'lceda-pro',
          onPath: true,
          version: '4.1.128-mock',
          mode: 'HALF_OFFLINE',
          warnings: [],
        }),
      },
    });

    const auditOutDir = path.join(tmp, 'mcp-audit-out');
    const serverDone = server.start();

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'eda_doctor', arguments: {} } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'eda_list_tasks', arguments: { category: 'T6_PCB_LAYOUT_FAB' } } },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'eda_audit_project',
          arguments: {
            projectPath: path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb'),
            includePcb: true,
            outDir: auditOutDir,
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'eda_verify_ledger',
          arguments: { ledgerPath: path.join(auditOutDir, 'events.jsonl') },
        },
      },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'nonexistent_tool', arguments: {} } },
      { jsonrpc: '2.0', id: 9, method: 'unknown/method' },
    ];

    for (const req of requests) {
      input.write(`${JSON.stringify(req)}\n`);
    }
    input.write('not valid json line\n');
    input.end();

    await serverDone;

    const responses = stdoutText
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as JsonRpcResponse);

    // 9 requests with ids + 1 parse error (notifications/initialized produces 0 responses)
    assert.equal(responses.length, 10);

    const byId = new Map(responses.map((r) => [r.id, r]));
    const init = byId.get(1)!.result as {
      protocolVersion: string;
      serverInfo: { name: string };
      capabilities: { tools?: unknown; resources?: unknown; prompts?: unknown };
    };
    assert.equal(init.protocolVersion, '2025-03-26');
    assert.equal(init.serverInfo.name, 'eda-bench');
    assert.ok(init.capabilities.tools);
    assert.ok(init.capabilities.resources !== undefined);
    assert.ok(init.capabilities.prompts !== undefined);

    assert.deepEqual(byId.get(2)!.result, {});

    const toolList = byId.get(3)!.result as { tools: typeof MCP_TOOLS };
    assert.equal(toolList.tools.length, 21);
    assert.ok(toolList.tools.some((t) => t.name === 'eda_eval_skill'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_export_pcba_pack'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_optimize_bom'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_suggest_fixes'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_verify_board'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_list_gui_sessions'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_search_jlc_library'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_export_manufacture_pack'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_compare_agent_runs'));
    assert.ok(toolList.tools.some((t) => t.name === 'eda_locate_in_editor'));

    const doctorPayload = JSON.parse((byId.get(4)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(doctorPayload.ok, true);
    assert.equal(doctorPayload.activeHeadlessSessions, 0);

    const expectedT6Count = TASK_REGISTRY.filter((t) => t.category === 'T6_PCB_LAYOUT_FAB').length;
    const taskPayload = JSON.parse((byId.get(5)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(taskPayload.count, expectedT6Count);

    const auditPayload = JSON.parse((byId.get(6)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(auditPayload.summary.verdict, 'PASS');
    assert.equal(auditPayload.summary.score, 100);
    assert.equal(auditPayload.summary.ledgerVerified, true);

    const ledgerPayload = JSON.parse((byId.get(7)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(ledgerPayload.ok, true);
    assert.ok(ledgerPayload.eventCount >= 5);

    assert.equal(byId.get(8)!.error?.code, -32602);
    assert.equal(byId.get(9)!.error?.code, -32601);
    assert.equal(byId.get(null)!.error?.code, -32700);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('F3 MCP stdio server supports chunked Content-Length framing cleanly', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  let stdoutText = '';
  output.on('data', (chunk: Buffer) => {
    stdoutText += chunk.toString('utf8');
  });

  const server = createMcpStdioServer({ input, output, stderr });
  const done = server.start();

  const payload = JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'ping' });
  const frame = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
  // Send split across 2 chunks to verify partial buffer accumulation
  input.write(frame.slice(0, 20));
  input.write(frame.slice(20));
  input.end();

  await done;
  assert.ok(stdoutText.startsWith('Content-Length: '));
  const sep = stdoutText.indexOf('\r\n\r\n');
  assert.ok(sep > 0);
  const body = JSON.parse(stdoutText.slice(sep + 4)) as JsonRpcResponse;
  assert.equal(body.id, 42);
  assert.deepEqual(body.result, {});
});

test('MCP full capability triad: resources/list, resources/read, prompts/list, prompts/get, and eda_verify_board', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-mcp-triad-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const mockCatalog: LcscCatalogPort = {
      async lookupParts(codes) {
        const parts: Record<string, import('../core/sim-types.js').LcscCatalogPart | null> = {};
        for (const code of codes) {
          if (code === 'C6186') {
            parts[code] = {
              lcscCode: 'C6186',
              mfr: 'AMS',
              packageName: 'SOT-223',
              description: 'AMS1117-3.3 1A LDO',
              stock: 50000,
              unitPriceUsd: 0.04,
              isBasic: true,
              isPreferred: false,
              category: 'PMIC',
              subcategory: 'LDO',
              inStock: true,
              ratedVoltageV: 15,
              ratedPowerMw: 1000,
              source: 'live-api' as const,
            };
          } else if (code === 'C15850') {
            parts[code] = {
              lcscCode: 'C15850',
              mfr: 'Samsung',
              packageName: '0805',
              description: '10uF 25V X5R 0805 MLCC',
              stock: 120000,
              unitPriceUsd: 0.01,
              isBasic: true,
              isPreferred: false,
              category: 'Capacitors',
              subcategory: 'MLCC',
              inStock: true,
              ratedVoltageV: 25,
              ratedPowerMw: null,
              source: 'live-api' as const,
            };
          } else {
            parts[code] = null;
          }
        }
        return { parts, onlineQueried: true, warnings: [] };
      },
    };

    const mockPhotoPath = path.join(tmp, 'board-top.png');
    await writeFile(mockPhotoPath, Buffer.from('mock-dslr-photo'));

    const decisionsStore = path.join(tmp, 'decisions.jsonl');
    await appendDecision(decisionsStore, {
      id: 'DEC-U1-LOCK',
      createdAt: new Date().toISOString(),
      status: 'active',
      targetType: 'component',
      targetId: 'U1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: 'AMS1117-3\\.3' },
      rationale: '3.3V rail LDO locked',
      sourceQuote: 'Keep AMS1117-3.3 on U1',
      author: 'human',
    });

    const deps = {
      repoRoot: REPO_ROOT,
      driver: createMockDriver(),
      catalogClient: mockCatalog,
      cliVersionOverride: '4.1.128-mock',
      vlmInspector: async () => ({
        ok: true,
        vendorId: 'ollama',
        model: 'gemma4:26b',
        durationMs: 120,
        inputTokens: 100,
        outputTokens: 60,
        rawText: '{}',
        analysis: {
          boardIdentityGuess: 'Mock Board',
          estimatedComplexity: '2L',
          detectedComponents: [
            {
              designatorGuess: 'U1',
              silkscreenMarking: 'AMS1117-3.3',
              category: 'pmic_power' as const,
              packageGuess: 'SOT-223',
              confidence: 0.95,
              bboxNorm: [0.1, 0.1, 0.3, 0.3] as [number, number, number, number],
              notes: '',
            },
          ],
          suspectedDefects: [],
          powerAndInterfaces: ['3.3V'],
          overallNotes: 'Clean board',
        },
      }),
      lcscSearchFn: async () => [],
    };

    // 1. resources/list
    const listRes = await handleMcpRequest({ jsonrpc: '2.0', id: 101, method: 'resources/list' }, deps);
    const resources = (listRes?.result as { resources: typeof MCP_RESOURCES }).resources;
    assert.equal(resources.length, 4);
    assert.deepEqual(
      resources.map((r) => r.uri),
      ['eda-bench://tasks', 'eda-bench://contracts', 'eda-bench://ecosystem', 'eda-bench://dual-mcp'],
    );

    // 2. resources/read for all 3 URIs + invalid URI
    const tasksRes = await handleMcpRequest(
      { jsonrpc: '2.0', id: 102, method: 'resources/read', params: { uri: 'eda-bench://tasks' } },
      deps,
    );
    const tasksJson = JSON.parse(
      (tasksRes?.result as { contents: Array<{ text: string }> }).contents[0]!.text,
    ) as { totalTasks: number; tasks: unknown[]; boards: unknown[]; categories: unknown[] };
    assert.equal(tasksJson.totalTasks, TASK_REGISTRY.length);
    assert.equal(tasksJson.tasks.length, TASK_REGISTRY.length);
    assert.ok(tasksJson.boards.length >= 5);
    assert.ok(tasksJson.categories.length >= 6);

    const contractsRes = await handleMcpRequest(
      { jsonrpc: '2.0', id: 103, method: 'resources/read', params: { uri: 'eda-bench://contracts' } },
      deps,
    );
    const contractsJson = JSON.parse(
      (contractsRes?.result as { contents: Array<{ text: string }> }).contents[0]!.text,
    ) as { count: number; contracts: Array<{ id: string }> };
    assert.equal(contractsJson.count, REFERENCE_BOARD_CONTRACTS.length);
    assert.ok(contractsJson.contracts.some((c) => c.id === 'ws-ref-pico-2w'));
    assert.ok(contractsJson.contracts.some((c) => c.id === 'ws-ref-xiaobao-rk3566'));
    assert.ok(contractsJson.contracts.some((c) => c.id === 'ws-ref-rk3568'));

    const ecoRes = await handleMcpRequest(
      { jsonrpc: '2.0', id: 104, method: 'resources/read', params: { uri: 'eda-bench://ecosystem' } },
      deps,
    );
    const ecoJson = JSON.parse(
      (ecoRes?.result as { contents: Array<{ text: string }> }).contents[0]!.text,
    ) as {
      mcpCapabilities: { counts: { tools: number; resources: number; prompts: number } };
      verifyBoardCommand: string;
      inspectPhotoCommand: string;
      skillInstallCommand: string;
    };
    assert.equal(ecoJson.mcpCapabilities.counts.tools, 21);
    assert.equal(ecoJson.mcpCapabilities.counts.resources, 4);
    assert.equal(ecoJson.mcpCapabilities.counts.prompts, 6);
    assert.ok(ecoJson.verifyBoardCommand.includes('verify-board'));
    assert.ok(ecoJson.inspectPhotoCommand.includes('inspect-photo'));
    assert.ok(ecoJson.skillInstallCommand.includes('eda-bench-verify'));

    const badRes = await handleMcpRequest(
      { jsonrpc: '2.0', id: 105, method: 'resources/read', params: { uri: 'eda-bench://nope' } },
      deps,
    );
    assert.equal(badRes?.error?.code, -32602);

    // 3. prompts/list + prompts/get for all 6 prompts + error cases
    const promptListRes = await handleMcpRequest({ jsonrpc: '2.0', id: 201, method: 'prompts/list' }, deps);
    const prompts = (promptListRes?.result as { prompts: typeof MCP_PROMPTS }).prompts;
    assert.equal(prompts.length, 6);
    assert.deepEqual(
      prompts.map((p) => p.name),
      [
        'audit-and-fix',
        'pr-hardware-review',
        'real-board-aoi',
        'dual-mcp-build-and-verify',
        'drop-and-run',
        'locate-and-fix-in-editor',
      ],
    );

    const pDropPhoto = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 206,
        method: 'prompts/get',
        params: { name: 'drop-and-run', arguments: { inputPath: '/tmp/rk3566_top.jpg', goal: 'verify silkscreen' } },
      },
      deps,
    );
    const pDropPhotoText = (pDropPhoto?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(pDropPhotoText.includes('eda_reconcile_photo'));
    assert.ok(pDropPhotoText.includes('eda_locate_in_editor'));

    const pLocate = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 207,
        method: 'prompts/get',
        params: { name: 'locate-and-fix-in-editor', arguments: { projectPath: '/tmp/board.eprj3', target: 'U1' } },
      },
      deps,
    );
    const pLocateText = (pLocate?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(pLocateText.includes('eda_list_gui_sessions'));
    assert.ok(pLocateText.includes('eda_locate_in_editor'));
    assert.ok(pLocateText.includes('U1'));

    const p1 = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 202,
        method: 'prompts/get',
        params: { name: 'audit-and-fix', arguments: { projectPath: '/tmp/my.eprj3', includePcb: 'true' } },
      },
      deps,
    );
    const p1Text = (p1?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(p1Text.includes('eda_verify_board'));
    assert.ok(p1Text.includes('eda_check_decisions'));
    assert.ok(p1Text.includes('/tmp/my.eprj3'));

    const p2 = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 203,
        method: 'prompts/get',
        params: {
          name: 'pr-hardware-review',
          arguments: { basePath: '/tmp/v1.eprj3', headPath: '/tmp/v2.eprj3', immutableDesignators: 'U1,J1' },
        },
      },
      deps,
    );
    const p2Text = (p2?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(p2Text.includes('eda_diff_judge'));
    assert.ok(p2Text.includes('["U1","J1"]'));

    const p3 = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 204,
        method: 'prompts/get',
        params: { name: 'real-board-aoi', arguments: { photoPath: '/tmp/board.jpg', contractId: 'xiaobao-rk3566' } },
      },
      deps,
    );
    const p3Text = (p3?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(p3Text.includes('eda-bench://contracts'));
    assert.ok(p3Text.includes('xiaobao-rk3566'));

    const badPrompt = await handleMcpRequest(
      { jsonrpc: '2.0', id: 205, method: 'prompts/get', params: { name: 'audit-and-fix', arguments: {} } },
      deps,
    );
    assert.equal(badPrompt?.error?.code, -32602);

    // 4. Tool #11: eda_verify_board end-to-end (Design Audit + LCSC + Decision Guard + Photo AOI)
    const verifyOutDir = path.join(tmp, 'verify-board-out');
    const verifyRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 301,
        method: 'tools/call',
        params: {
          name: 'eda_verify_board',
          arguments: {
            projectPath: path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb'),
            includePcb: true,
            verifyLcsc: true,
            decisionsStorePath: decisionsStore,
            photoPath: mockPhotoPath,
            vendorId: 'ollama',
            outDir: verifyOutDir,
          },
        },
      },
      deps,
    );
    const verifyContent = verifyRes?.result as { content: Array<{ text: string }>; isError?: boolean };
    assert.ok(!verifyContent.isError);
    const verifyPayload = JSON.parse(verifyContent.content[0]!.text) as {
      scorecard: { overallGate: string; completedStages: number; agentFixPrompt: string };
      agentFixPrompt: string;
      reconciliation?: { matchedCount: number };
      scorecardPath: string;
      fixPromptPath: string;
    };
    assert.equal(verifyPayload.scorecard.overallGate, 'READY');
    assert.ok(verifyPayload.scorecard.completedStages >= 4);
    assert.ok(verifyPayload.agentFixPrompt.includes('EDA-Bench'));
    assert.equal(verifyPayload.agentFixPrompt, verifyPayload.scorecard.agentFixPrompt);
    assert.equal(verifyPayload.reconciliation?.matchedCount, 1);
    await access(verifyPayload.scorecardPath);
    await access(verifyPayload.fixPromptPath);

    // 5. eda_verify_board returns isError when missing both projectPath and contractId
    const missingArgRes = await handleMcpRequest(
      { jsonrpc: '2.0', id: 302, method: 'tools/call', params: { name: 'eda_verify_board', arguments: {} } },
      deps,
    );
    assert.equal((missingArgRes?.result as { isError?: boolean }).isError, true);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
