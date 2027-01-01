import type { Readable, Writable } from 'node:stream';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import {
  getMcpPrompt,
  MCP_PROMPTS,
  MCP_RESOURCES,
  readMcpResource,
} from './resources-prompts.js';
import { executeMcpTool, MCP_TOOLS, type McpServerDeps } from './tools.js';

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = SUPPORTED_PROTOCOL_VERSIONS;
export const MCP_SERVER_INFO = {
  name: 'eda-bench',
  version: '1.0.0-rc1',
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

type FramingMode = 'ndjson' | 'content-length';

/**
 * Dynamically builds the MCP `initialize` instructions string directly from the live
 * `MCP_TOOLS`, `MCP_RESOURCES`, and `MCP_PROMPTS` registries so capability counts,
 * resource URIs, and prompt names never drift (BUG-AUD-45).
 */
export function buildMcpServerInstructions(): string {
  const resourceUris = MCP_RESOURCES.map((r) => r.uri).join(', ');
  const promptNames = MCP_PROMPTS.map((p) => p.name).join(', ');
  return (
    'EDA-Bench MCP Server for JLCEDA Pro (.eprj3) deterministic 5-layer hardware auditing, live LCSC BOM truth, ' +
    'memfw decision locks, Sim-to-Real DSLR optical reconciliation, benchmark judging, and SHA-256 ledger verification. ' +
    `Exposes ${MCP_TOOLS.length} Tools (discover via tools/list), ` +
    `${MCP_RESOURCES.length} Resources (${resourceUris}), ` +
    `and ${MCP_PROMPTS.length} Prompts (${promptNames}).`
  );
}

/**
 * Instantiates the official `@modelcontextprotocol/sdk` Server wired to EDA-Bench's
 * full capability triad (`MCP_TOOLS`, `MCP_RESOURCES`, and `MCP_PROMPTS`).
 */
export function createSdkMcpServer(deps: McpServerDeps = {}): Server {
  const server = new Server(
    { name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: {},
        prompts: {},
      },
      instructions: buildMcpServerInstructions(),
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: MCP_RESOURCES,
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (!uri) {
      throw new McpError(ErrorCode.InvalidParams, 'Invalid params: missing resource uri');
    }
    try {
      const result = readMcpResource(uri, deps);
      return { contents: result.contents };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('UNKNOWN_RESOURCE:')) {
        throw new McpError(ErrorCode.InvalidParams, `Unknown resource: ${uri}`);
      }
      throw new McpError(ErrorCode.InternalError, message);
    }
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: MCP_PROMPTS,
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const name = request.params.name;
    if (!name) {
      throw new McpError(ErrorCode.InvalidParams, 'Invalid params: missing prompt name');
    }
    const rawArgs = request.params.arguments;
    const promptArgs: Record<string, string | undefined> = {};
    if (rawArgs && typeof rawArgs === 'object') {
      for (const [k, v] of Object.entries(rawArgs)) {
        promptArgs[k] = typeof v === 'string' ? v : undefined;
      }
    }
    try {
      const result = getMcpPrompt(name, promptArgs);
      return { description: result.description, messages: result.messages };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('UNKNOWN_PROMPT:') || message.startsWith('INVALID_PROMPT_ARGS:')) {
        throw new McpError(ErrorCode.InvalidParams, message);
      }
      throw new McpError(ErrorCode.InternalError, message);
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const rawArgs = request.params.arguments;
    const toolArgs =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    if (!name) {
      throw new McpError(ErrorCode.InvalidParams, 'Invalid params: missing tool name');
    }
    try {
      const result = await executeMcpTool(name, toolArgs, deps);
      return {
        content: result.content,
        ...(result.isError ? { isError: true } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('UNKNOWN_TOOL:')) {
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ error: message }, null, 2) }],
        isError: true,
      };
    }
  });

  return server;
}

function writeFramedMessage(output: Writable, msg: unknown, mode: FramingMode): void {
  const payload = JSON.stringify(msg);
  if (mode === 'content-length') {
    const byteLen = Buffer.byteLength(payload, 'utf8');
    output.write(`Content-Length: ${byteLen}\r\n\r\n${payload}`);
  } else {
    output.write(`${payload}\n`);
  }
}

/**
 * Official `@modelcontextprotocol/sdk` Transport implementation over Node streams
 * supporting both standard MCP NDJSON and legacy LSP Content-Length framing,
 * with ordered draining on EOF.
 */
class DualFramingStdioTransport implements Transport {
  public onclose?: () => void;
  public onerror?: (error: Error) => void;
  public onmessage?: (message: JSONRPCMessage) => void;

  private buffer = Buffer.alloc(0);
  private framing: FramingMode = 'ndjson';
  private pendingIds = new Set<string>();
  private inFlight = new Map<string, () => void>();
  private queue: Promise<void> = Promise.resolve();
  private inputEnded = false;
  private doneResolve?: () => void;
  private doneReject?: (err: Error) => void;
  public readonly done: Promise<void>;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {
    this.done = new Promise<void>((resolve, reject) => {
      this.doneResolve = resolve;
      this.doneReject = reject;
    });
  }

  private checkComplete(): void {
    if (this.inputEnded && this.pendingIds.size === 0) {
      this.onclose?.();
      this.doneResolve?.();
    }
  }

  async start(): Promise<void> {
    this.input.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      this.buffer = Buffer.concat([this.buffer, buf]);
      this.drainBuffer();
    });
    this.input.on('end', () => {
      const tail = this.buffer.toString('utf8').trim();
      if (tail.length > 0 && !tail.toLowerCase().startsWith('content-length:')) {
        this.dispatchRaw(tail, 'ndjson');
        this.buffer = Buffer.alloc(0);
      }
      this.queue = this.queue.then(() => {
        this.inputEnded = true;
        this.checkComplete();
      });
    });
    this.input.on('error', (err) => {
      this.onerror?.(err);
      this.doneReject?.(err);
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    writeFramedMessage(this.output, message, this.framing);
    if ('id' in message && message.id !== undefined && message.id !== null) {
      const key = String(message.id);
      this.pendingIds.delete(key);
      const release = this.inFlight.get(key);
      if (release) {
        this.inFlight.delete(key);
        release();
      }
      this.checkComplete();
    }
  }

  async close(): Promise<void> {
    this.onclose?.();
  }

  private dispatchRaw(rawJson: string, mode: FramingMode): void {
    this.queue = this.queue.then(async () => {
      this.framing = mode;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch (err) {
        writeFramedMessage(
          this.output,
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: ErrorCode.ParseError,
              message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
            },
          },
          mode,
        );
        return;
      }

      if (
        parsed &&
        typeof parsed === 'object' &&
        'id' in parsed &&
        (parsed as { id?: unknown }).id !== undefined &&
        (parsed as { id?: unknown }).id !== null
      ) {
        const key = String((parsed as { id: string | number }).id);
        this.pendingIds.add(key);
        const replied = new Promise<void>((resolve) => {
          this.inFlight.set(key, resolve);
        });
        this.onmessage?.(parsed as JSONRPCMessage);
        await replied;
        return;
      }

      this.onmessage?.(parsed as JSONRPCMessage);
    });
  }

  private drainBuffer(): void {
    while (this.buffer.length > 0) {
      let startIdx = 0;
      while (startIdx < this.buffer.length && (this.buffer[startIdx] === 0x0a || this.buffer[startIdx] === 0x0d)) {
        startIdx++;
      }
      if (startIdx > 0) this.buffer = this.buffer.subarray(startIdx);
      if (this.buffer.length === 0) break;

      const headAscii = this.buffer.subarray(0, Math.min(32, this.buffer.length)).toString('ascii');
      if (headAscii.toLowerCase().startsWith('content-length:')) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const headerText = this.buffer.subarray(0, headerEnd).toString('ascii');
        const match = headerText.match(/content-length:\s*(\d+)/i);
        if (!match?.[1]) {
          this.buffer = this.buffer.subarray(headerEnd + 4);
          continue;
        }
        const contentLen = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + 4;
        if (this.buffer.length < bodyStart + contentLen) break;
        const body = this.buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        this.buffer = this.buffer.subarray(bodyStart + contentLen);
        this.dispatchRaw(body, 'content-length');
      } else {
        const nlIdx = this.buffer.indexOf(0x0a);
        if (nlIdx === -1) break;
        const line = this.buffer.subarray(0, nlIdx).toString('utf8').trim();
        this.buffer = this.buffer.subarray(nlIdx + 1);
        if (line.length > 0) this.dispatchRaw(line, 'ndjson');
      }
    }
  }
}

/**
 * Single-request helper routed through the official `@modelcontextprotocol/sdk` Server.
 */
export async function handleMcpRequest(
  msg: JsonRpcRequest,
  deps: McpServerDeps = {},
): Promise<JsonRpcResponse | null> {
  if (msg.id === undefined) return null;
  const server = createSdkMcpServer(deps);
  let captured: JsonRpcResponse | null = null;
  let resolveReply: ((v: JsonRpcResponse | null) => void) | undefined;
  const replyPromise = new Promise<JsonRpcResponse | null>((resolve) => {
    resolveReply = resolve;
  });

  const memTransport: Transport = {
    async start() {},
    async send(message: JSONRPCMessage) {
      captured = message as unknown as JsonRpcResponse;
      resolveReply?.(captured);
    },
    async close() {},
  };

  await server.connect(memTransport);
  memTransport.onmessage?.(msg as unknown as JSONRPCMessage);
  const reply = await replyPromise;
  await server.close();
  return reply;
}

/**
 * Official `@modelcontextprotocol/sdk`-powered MCP stdio server supporting both
 * standard MCP NDJSON and Content-Length JSON-RPC 2.0 framing.
 */
export function createMcpStdioServer(options: McpStdioServerOptions = {}): {
  start: () => Promise<void>;
} {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const deps = options.deps ?? {};

  const start = async (): Promise<void> => {
    stderr.write(
      `[eda-bench-mcp] Ready on stdio (${MCP_SERVER_INFO.name} v${MCP_SERVER_INFO.version}, @modelcontextprotocol/sdk, ${MCP_TOOLS.length} tools, ${MCP_RESOURCES.length} resources, ${MCP_PROMPTS.length} prompts)\n`,
    );
    const server = createSdkMcpServer(deps);
    const transport = new DualFramingStdioTransport(input, output);
    await server.connect(transport);
    await transport.done;
    await server.close();
  };

  return { start };
}
