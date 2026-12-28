import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EdaDriverPort } from '../core/types.js';
import { createMcpStdioServer, type JsonRpcResponse } from '../mcp/stdio-server.js';
import { MCP_TOOLS } from '../mcp/tools.js';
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
    const init = byId.get(1)!.result as { protocolVersion: string; serverInfo: { name: string } };
    assert.equal(init.protocolVersion, '2025-03-26');
    assert.equal(init.serverInfo.name, 'eda-bench');

    assert.deepEqual(byId.get(2)!.result, {});

    const toolList = byId.get(3)!.result as { tools: typeof MCP_TOOLS };
    assert.equal(toolList.tools.length, 10);

    const doctorPayload = JSON.parse((byId.get(4)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(doctorPayload.ok, true);
    assert.equal(doctorPayload.activeHeadlessSessions, 0);

    const taskPayload = JSON.parse((byId.get(5)!.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.equal(taskPayload.count, 6);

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
