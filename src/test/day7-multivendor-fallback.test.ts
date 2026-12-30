import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { VENDOR_PRESETS, resolveProviderConfig, ProviderInfraError } from '../providers/presets.js';
import { HttpLlmProvider } from '../providers/http-client.js';
import type { ToolDef } from '../core/types.js';

const SAMPLE_TOOLS: ToolDef[] = [
  {
    name: 'override_component_attr',
    description: 'Override component attributes on a schematic designator',
    parameters: {
      type: 'object',
      properties: {
        designator: { type: 'string' },
        attrs: { type: 'object' },
      },
      required: ['designator'],
    },
  },
  {
    name: 'inspect_schematic',
    description: 'Inspect schematic components and nets',
    parameters: { type: 'object', properties: {} },
  },
];

async function withMockServer(
  handler: (reqBody: Record<string, unknown>, reqCount: number, res: http.ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  let count = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      count += 1;
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyStr) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      handler(parsed, count, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}/v1`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Day7 Multi-Vendor: preset registry includes >= 25 distinct vendor presets with local endpoint zero-cost resolution', () => {
  const keys = Object.keys(VENDOR_PRESETS);
  assert.ok(keys.length >= 25, `expected >= 25 vendor presets, got ${keys.length}`);
  for (const id of ['ibm', 'nvidia', 'tii', 'lg', 'huggingface', 'yi', 'allenai', 'cohere', 'meta', 'microsoft', 'mistral']) {
    const cfg = resolveProviderConfig({ vendor: id, baseUrl: 'http://127.0.0.1:11434/v1' });
    assert.equal(cfg.vendorId, id);
    assert.equal(cfg.protocol, 'openai-chat');
    assert.equal(cfg.inputUsdPer1M, 0);
    assert.equal(cfg.outputUsdPer1M, 0);
  }
});

test('Day7 Multi-Vendor: HTTP 400 "does not support tools" triggers automatic prompt-JSON fallback and parses fenced tool call', async () => {
  const seenRequests: Record<string, unknown>[] = [];
  await withMockServer(
    (body, reqCount, res) => {
      seenRequests.push(body);
      if (reqCount === 1) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'registry.ollama.ai/library/falcon3:3b does not support tools' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-fb-1',
          object: 'chat.completion',
          created: 1700000000,
          model: 'falcon3:3b',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: '```json\n{"name":"override_component_attr","arguments":{"designator":"R3","attrs":{"Value":"10k"}}}\n```',
              },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 },
        }),
      );
    },
    async (baseUrl) => {
      const cfg = resolveProviderConfig({ vendor: 'tii', model: 'falcon3:3b', baseUrl });
      const provider = new HttpLlmProvider(cfg, 0);
      const resp = await provider.complete(
        [
          { role: 'system', content: 'You are an EDA engineer.' },
          { role: 'user', content: 'Set R3 to 10k.' },
        ],
        SAMPLE_TOOLS,
        10_000,
      );
      assert.equal(seenRequests.length, 2, 'should retry once in prompt-JSON fallback mode');
      assert.ok(Array.isArray(seenRequests[0]?.tools), 'first request should send native tools');
      assert.equal(seenRequests[1]?.tools, undefined, 'fallback request should omit native tools');
      assert.equal(resp.toolCalls.length, 1);
      assert.equal(resp.toolCalls[0]?.name, 'override_component_attr');
      assert.equal(resp.toolCalls[0]?.arguments.designator, 'R3');
    },
  );
});

test('Day7 Multi-Vendor: fallback parser extracts "function": "<name>" and "tool_calls:" prefixed blocks', async () => {
  await withMockServer(
    (_body, _reqCount, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-fb-2',
          object: 'chat.completion',
          created: 1700000000,
          model: 'granite3.3:8b',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content:
                  '```json\ntool_calls: [{"function": "inspect_schematic", "arguments": {}}, {"tool": "override_component_attr", "parameters": {"designator": "R1", "attrs": {"value": "4.7k"}}}]\n```',
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 25, total_tokens: 45 },
        }),
      );
    },
    async (baseUrl) => {
      const cfg = resolveProviderConfig({ vendor: 'ibm', model: 'granite3.3:8b', baseUrl });
      const provider = new HttpLlmProvider(cfg, 0);
      const resp = await provider.complete([{ role: 'user', content: 'Inspect and update R1.' }], SAMPLE_TOOLS, 10_000);
      assert.equal(resp.toolCalls.length, 2);
      assert.equal(resp.toolCalls[0]?.name, 'inspect_schematic');
      assert.equal(resp.toolCalls[1]?.name, 'override_component_attr');
      assert.equal(resp.toolCalls[1]?.arguments.designator, 'R1');
    },
  );
});

test('Day7 Multi-Vendor (INV-NDD-2): HTTP 500 server crash is never masked by fallback and throws ProviderInfraError', async () => {
  await withMockServer(
    (_body, _reqCount, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'K cache type q8_0 does not divide n_embd_head_k=80' } }));
    },
    async (baseUrl) => {
      const cfg = resolveProviderConfig({ vendor: 'lg', model: 'exaone3.5:2.4b', baseUrl });
      const provider = new HttpLlmProvider(cfg, 0);
      await assert.rejects(
        () => provider.complete([{ role: 'user', content: 'Hello' }], SAMPLE_TOOLS, 10_000),
        (err: unknown) => err instanceof ProviderInfraError && err.code === 'HTTP_500',
      );
    },
  );
});
