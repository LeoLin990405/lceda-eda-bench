import type { Readable, Writable } from 'node:stream';
import { executeMcpTool, MCP_TOOLS, type McpServerDeps } from './tools.js';

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
export const MCP_SERVER_INFO = {
  name: 'eda-bench',
  version: '0.8.0',
} as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpStdioServerOptions {
  input?: Readable;
  output?: Writable;
  stderr?: Writable;
  deps?: McpServerDeps;
}

function makeError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

export async function handleMcpRequest(
  msg: JsonRpcRequest,
  deps: McpServerDeps = {},
): Promise<JsonRpcResponse | null> {
  const isNotification = msg.id === undefined;
  const id = msg.id ?? null;

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return isNotification ? null : makeError(id, -32600, 'Invalid JSON-RPC 2.0 request');
  }

  switch (msg.method) {
    case 'initialize': {
      const requested = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      const protocolVersion = (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: MCP_SERVER_INFO,
          instructions:
            'EDA-Bench MCP Server for JLCEDA Pro (.eprj3) deterministic 5-layer hardware auditing, benchmark judging, and SHA-256 ledger verification.',
        },
      };
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;

    case 'ping':
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return isNotification ? null : { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

    case 'resources/list':
      return isNotification ? null : { jsonrpc: '2.0', id, result: { resources: [] } };

    case 'prompts/list':
      return isNotification ? null : { jsonrpc: '2.0', id, result: { prompts: [] } };

    case 'tools/call': {
      const name = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const rawArgs = msg.params?.arguments;
      const toolArgs =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      if (!name) {
        return isNotification ? null : makeError(id, -32602, 'Invalid params: missing tool name');
      }
      try {
        const result = await executeMcpTool(name, toolArgs, deps);
        return isNotification ? null : { jsonrpc: '2.0', id, result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith('UNKNOWN_TOOL:')) {
          return isNotification ? null : makeError(id, -32602, `Unknown tool: ${name}`);
        }
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
                isError: true,
              },
            };
      }
    }

    default:
      return isNotification ? null : makeError(id, -32601, `Method not found: ${msg.method}`);
  }
}

type FramingMode = 'ndjson' | 'content-length';

function writeFramedResponse(output: Writable, res: JsonRpcResponse, mode: FramingMode): void {
  const payload = JSON.stringify(res);
  if (mode === 'content-length') {
    const byteLen = Buffer.byteLength(payload, 'utf8');
    output.write(`Content-Length: ${byteLen}\r\n\r\n${payload}`);
  } else {
    output.write(`${payload}\n`);
  }
}

/**
 * Zero-dependency MCP stdio server supporting both standard MCP newline-delimited JSON
 * and Content-Length framed JSON-RPC 2.0 messages. Strictly reserves stdout for JSON-RPC.
 */
export function createMcpStdioServer(options: McpStdioServerOptions = {}): {
  start: () => Promise<void>;
} {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const deps = options.deps ?? {};

  const start = async (): Promise<void> => {
    stderr.write(`[eda-bench-mcp] Ready on stdio (${MCP_SERVER_INFO.name} v${MCP_SERVER_INFO.version}, ${MCP_TOOLS.length} tools)\n`);

    let buffer = Buffer.alloc(0);
    let queue = Promise.resolve();

    const enqueueRawJson = (rawJson: string, mode: FramingMode): void => {
      queue = queue.then(async () => {
        let parsed: JsonRpcRequest;
        try {
          parsed = JSON.parse(rawJson) as JsonRpcRequest;
        } catch (err) {
          writeFramedResponse(
            output,
            makeError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`),
            mode,
          );
          return;
        }
        try {
          const response = await handleMcpRequest(parsed, deps);
          if (response) {
            writeFramedResponse(output, response, mode);
          }
        } catch (err) {
          if (parsed.id !== undefined) {
            writeFramedResponse(
              output,
              makeError(parsed.id ?? null, -32603, err instanceof Error ? err.message : String(err)),
              mode,
            );
          }
        }
      });
    };

    const drainBuffer = (): void => {
      while (buffer.length > 0) {
        // Trim leading CR/LF whitespace between frames
        let startIdx = 0;
        while (startIdx < buffer.length && (buffer[startIdx] === 0x0a || buffer[startIdx] === 0x0d)) {
          startIdx++;
        }
        if (startIdx > 0) {
          buffer = buffer.subarray(startIdx);
        }
        if (buffer.length === 0) break;

        // Detect Content-Length framing vs NDJSON
        const headAscii = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
        if (headAscii.toLowerCase().startsWith('content-length:')) {
          const headerEnd = buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) break;
          const headerText = buffer.subarray(0, headerEnd).toString('ascii');
          const match = headerText.match(/content-length:\s*(\d+)/i);
          if (!match?.[1]) {
            buffer = buffer.subarray(headerEnd + 4);
            continue;
          }
          const contentLen = Number.parseInt(match[1], 10);
          const bodyStart = headerEnd + 4;
          if (buffer.length < bodyStart + contentLen) break;
          const body = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
          buffer = buffer.subarray(bodyStart + contentLen);
          enqueueRawJson(body, 'content-length');
        } else {
          const nlIdx = buffer.indexOf(0x0a);
          if (nlIdx === -1) break;
          const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
          buffer = buffer.subarray(nlIdx + 1);
          if (line.length > 0) {
            enqueueRawJson(line, 'ndjson');
          }
        }
      }
    };

    await new Promise<void>((resolve, reject) => {
      input.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        buffer = Buffer.concat([buffer, buf]);
        drainBuffer();
      });
      input.on('end', () => {
        // Handle a trailing NDJSON line without trailing newline
        const tail = buffer.toString('utf8').trim();
        if (tail.length > 0 && !tail.toLowerCase().startsWith('content-length:')) {
          enqueueRawJson(tail, 'ndjson');
          buffer = Buffer.alloc(0);
        }
        queue.then(resolve, reject);
      });
      input.on('error', reject);
    });
  };

  return { start };
}
