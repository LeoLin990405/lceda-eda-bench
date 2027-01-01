import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { zipSync } from 'fflate';
import iconv from 'iconv-lite';
import { parseCliArgs } from '../cli/args.js';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import { parseBomCsv } from '../core/netlist-parser.js';
import { readZipEntries } from '../core/zip-reader.js';
import { handleMcpRequest } from '../mcp/stdio-server.js';
import { HttpLlmProvider, ProviderInfraError } from '../providers/http-client.js';

test('v0.10.0 fflate ZIP + csv-parse quoted BOM + iconv-lite UTF-16BE/LE Pick&Place work end-to-end', () => {
  // 1. Real DEFLATE-compressed ZIP produced by fflate
  const zipped = zipSync({
    'Gerber_TopLayer.GTL': new TextEncoder().encode('G04 top*M02*'),
    'nested/Drill_PTH.DRL': new TextEncoder().encode('M48\nMETRIC\nM30\n'),
  });
  const entries = readZipEntries(Buffer.from(zipped));
  assert.equal(entries.size, 2);
  assert.equal(entries.get('Gerber_TopLayer.GTL')?.data.toString('utf8'), 'G04 top*M02*');
  assert.ok(entries.get('nested/Drill_PTH.DRL')?.data.toString('utf8').includes('METRIC'));

  // 2. Quoted CSV commas in BOM ("R1, R2", "10k, 1%") via csv-parse/sync
  const bom = parseBomCsv(
    '\uFEFFQuantity,Designator,Value,Footprint,"Manufacturer Part","Supplier Part"\n' +
      '2,"R1, R2","10k, 1%",R0603,"RC0603FR-0710KL",C25804\n',
  );
  assert.equal(bom.length, 1);
  assert.deepEqual(bom[0]?.designators, ['R1', 'R2']);
  assert.equal(bom[0]?.value, '10k, 1%');
  assert.equal(bom[0]?.supplierPart, 'C25804');

  // 3. UTF-16BE BOM Pick&Place via iconv-lite + csv-parse/sync
  const pnpRaw = 'Designator\tMid X\tMid Y\tLayer\tRotation\nU1\t12.5mm\t8.25mm\tT\t90\n';
  const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(pnpRaw, 'utf16-be')]);
  const pnp = parsePickAndPlaceBuffer(utf16be);
  assert.equal(pnp.encoding, 'utf16be');
  assert.equal(pnp.rows.length, 1);
  assert.equal(pnp.rows[0]?.designator, 'U1');
  assert.equal(pnp.rows[0]?.midXMm, 12.5);
  assert.equal(pnp.rows[0]?.rotationDeg, 90);
});

test('v0.10.0 commander CLI parser handles boolean flags, --no-fault negation, and positional args', () => {
  const p1 = parseCliArgs([
    'run-model',
    '--vendor',
    'deepseek',
    '--task',
    'T1-555-broken-cc1',
    '--no-fault',
    '--context-mode',
    'managed',
  ]);
  assert.equal(p1.cmd, 'run-model');
  assert.equal(p1.flags.vendor, 'deepseek');
  assert.equal(p1.flags['no-fault'], true);
  assert.equal(p1.flags['context-mode'], 'managed');

  const p2 = parseCliArgs(['audit', 'fixtures/board-555-typec', '--include-pcb']);
  assert.equal(p2.cmd, 'audit');
  assert.deepEqual(p2.positional, ['fixtures/board-555-typec']);
  assert.equal(p2.flags['include-pcb'], true);
  assert.equal(p2.flags['no-fault'], undefined);
});

test('v0.10.0 official @modelcontextprotocol/sdk handleMcpRequest negotiates 2025-11-25 with 21 tools, 4 resources, and 6 prompts', async () => {
  const initRes = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 10,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'v010-test', version: '1.0.0' },
    },
  });
  assert.ok(initRes?.result);
  const resObj = initRes.result as {
    protocolVersion: string;
    serverInfo: { name: string; version: string };
    capabilities: { tools?: unknown; resources?: unknown; prompts?: unknown };
  };
  assert.equal(resObj.protocolVersion, '2025-11-25');
  assert.equal(resObj.serverInfo.name, 'eda-bench');
  assert.equal(resObj.serverInfo.version, '1.0.0-rc1');
  assert.ok(resObj.capabilities.tools);
  assert.ok(resObj.capabilities.resources !== undefined);
  assert.ok(resObj.capabilities.prompts !== undefined);

  const toolsRes = await handleMcpRequest({ jsonrpc: '2.0', id: 11, method: 'tools/list' });
  const tools = (toolsRes?.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 21);
  assert.ok(tools.some((t) => t.name === 'eda_eval_skill'));
  assert.ok(tools.some((t) => t.name === 'eda_verify_board'));
  assert.ok(tools.some((t) => t.name === 'eda_list_gui_sessions'));
  assert.ok(tools.some((t) => t.name === 'eda_search_jlc_library'));
  assert.ok(tools.some((t) => t.name === 'eda_export_manufacture_pack'));

  const resList = await handleMcpRequest({ jsonrpc: '2.0', id: 12, method: 'resources/list' });
  assert.equal((resList?.result as { resources: unknown[] }).resources.length, 4);

  const promptList = await handleMcpRequest({ jsonrpc: '2.0', id: 13, method: 'prompts/list' });
  assert.equal((promptList?.result as { prompts: unknown[] }).prompts.length, 6);
});

test('v0.10.0 Vercel AI SDK HttpLlmProvider parses tool calls and isolates HTTP 429 as ProviderInfraError', async () => {
  let mode: 'ok' | 'text_fallback' | 'rate_limit' = 'ok';
  const mockServer = http.createServer((_req, res) => {
    if (mode === 'rate_limit') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }));
      return;
    }
    if (mode === 'text_fallback') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-v015-fb',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'llama3.2:3b',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '{"name":"read_file","path":"sch/P1.esch2"}',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 18, total_tokens: 108 },
        }),
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-v010',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'deepseek-chat',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'Inspecting R1 value now.',
              tool_calls: [
                {
                  id: 'call_r1',
                  type: 'function',
                  function: { name: 'read_file', arguments: JSON.stringify({ path: 'sch/P1.esch2' }) },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 35, total_tokens: 155 },
      }),
    );
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = (mockServer.address() as AddressInfo).port;

  try {
    const provider = new HttpLlmProvider(
      {
        vendorId: 'deepseek',
        displayName: 'DeepSeek',
        protocol: 'openai-chat',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'sk-test-mock',
        model: 'deepseek-chat',
        inputUsdPer1M: 0.27,
        outputUsdPer1M: 1.1,
      },
      0,
    );

    const okRes = await provider.complete(
      [
        { role: 'system', content: 'You are an EDA engineer.' },
        { role: 'user', content: 'Check R1.' },
      ],
      [
        {
          name: 'read_file',
          description: 'Read a file in sandbox',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
          },
        },
      ],
      10_000,
    );
    assert.equal(okRes.content, 'Inspecting R1 value now.');
    assert.equal(okRes.toolCalls.length, 1);
    assert.equal(okRes.toolCalls[0]?.name, 'read_file');
    assert.deepEqual(okRes.toolCalls[0]?.arguments, { path: 'sch/P1.esch2' });
    assert.equal(okRes.inputTokens, 120);
    assert.equal(okRes.outputTokens, 35);

    mode = 'text_fallback';
    const fbRes = await provider.complete(
      [{ role: 'user', content: 'Inspect P1' }],
      [
        {
          name: 'read_file',
          description: 'Read a file in sandbox',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      ],
      10_000,
    );
    assert.equal(fbRes.toolCalls.length, 1);
    assert.equal(fbRes.toolCalls[0]?.name, 'read_file');
    assert.deepEqual(fbRes.toolCalls[0]?.arguments, { path: 'sch/P1.esch2' });

    mode = 'rate_limit';
    await assert.rejects(
      () => provider.complete([{ role: 'user', content: 'Retry' }], [], 10_000),
      (err: unknown) => err instanceof ProviderInfraError && err.code === 'HTTP_429',
    );
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});
