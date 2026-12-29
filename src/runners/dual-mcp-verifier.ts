import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeDualMcpSynergy,
  buildDualMcpConfigs,
  type DualMcpConfigBundle,
  type DualMcpServerSnapshot,
  type DualMcpSynergyAnalysis,
  type DualMcpToolSummary,
} from '../core/dual-mcp.js';
import { detectCli } from '../drivers/lceda-cli.js';

export interface VerifyDualMcpOptions {
  repoRoot: string;
  outDir?: string;
  timeoutMs?: number;
  detectCliFn?: typeof detectCli;
  probeServerFn?: (spec: {
    serverKey: 'lceda-pro' | 'eda-bench';
    command: string;
    args: string[];
    timeoutMs: number;
  }) => Promise<DualMcpServerSnapshot>;
}

export interface DualMcpVerificationReport {
  timestamp: string;
  configs: DualMcpConfigBundle;
  builder: DualMcpServerSnapshot;
  judge: DualMcpServerSnapshot;
  synergy: DualMcpSynergyAnalysis;
  reportJsonPath?: string;
}

/**
 * Spawns a real stdio MCP server, executes JSON-RPC `initialize` + `tools/list` (+ `resources/list`
 * & `prompts/list` when advertised), and cleanly terminates the child process.
 */
export async function probeStdioMcpServer(spec: {
  serverKey: 'lceda-pro' | 'eda-bench';
  command: string;
  args: string[];
  timeoutMs: number;
}): Promise<DualMcpServerSnapshot> {
  const t0 = Date.now();
  return await new Promise<DualMcpServerSnapshot>((resolve) => {
    let settled = false;
    let buf = '';
    let stderr = '';
    let protocolVersion = '';
    let serverName: string = spec.serverKey;
    let serverVersion = '';
    let tools: DualMcpToolSummary[] = [];
    let resourceCount = 0;
    let promptCount = 0;
    let expectResources = false;
    let expectPrompts = false;
    let gotTools = false;
    let gotResources = false;
    let gotPrompts = false;

    const child = spawn(spec.command, spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const finish = (snap: DualMcpServerSnapshot): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(snap);
    };

    const maybeDone = (): void => {
      if (!gotTools) return;
      if (expectResources && !gotResources) return;
      if (expectPrompts && !gotPrompts) return;
      finish({
        serverKey: spec.serverKey,
        ok: true,
        protocolVersion,
        serverName,
        serverVersion,
        toolCount: tools.length,
        resourceCount,
        promptCount,
        tools,
        durationMs: Date.now() - t0,
      });
    };

    const send = (obj: Record<string, unknown>): void => {
      try {
        child.stdin.write(`${JSON.stringify(obj)}\n`);
      } catch {
        // ignore closed pipe
      }
    };

    const timer = setTimeout(() => {
      finish({
        serverKey: spec.serverKey,
        ok: false,
        protocolVersion,
        serverName,
        serverVersion,
        toolCount: 0,
        resourceCount: 0,
        promptCount: 0,
        tools: [],
        durationMs: Date.now() - t0,
        error: `MCP handshake timed out after ${spec.timeoutMs}ms${stderr ? `: ${stderr.slice(0, 200)}` : ''}`,
      });
    }, spec.timeoutMs);

    child.on('error', (err) => {
      finish({
        serverKey: spec.serverKey,
        ok: false,
        protocolVersion: '',
        serverName: spec.serverKey,
        serverVersion: '',
        toolCount: 0,
        resourceCount: 0,
        promptCount: 0,
        tools: [],
        durationMs: Date.now() - t0,
        error: err.message,
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('{')) continue;
        let msg: { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
        try {
          msg = JSON.parse(trimmed) as typeof msg;
        } catch {
          continue;
        }
        if (msg.id === 1 && msg.result) {
          protocolVersion = String(msg.result.protocolVersion ?? '');
          const info = (msg.result.serverInfo ?? {}) as { name?: string; version?: string };
          serverName = info.name ?? spec.serverKey;
          serverVersion = info.version ?? '';
          const caps = (msg.result.capabilities ?? {}) as Record<string, unknown>;
          expectResources = caps.resources !== undefined;
          expectPrompts = caps.prompts !== undefined;
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
          if (expectResources) send({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} });
          if (expectPrompts) send({ jsonrpc: '2.0', id: 4, method: 'prompts/list', params: {} });
        } else if (msg.id === 2) {
          gotTools = true;
          const rawTools = Array.isArray(msg.result?.tools) ? (msg.result.tools as Array<{ name?: string; description?: string }>) : [];
          tools = rawTools.map((t) => ({ name: String(t.name ?? ''), description: String(t.description ?? '') }));
          maybeDone();
        } else if (msg.id === 3) {
          gotResources = true;
          resourceCount = Array.isArray(msg.result?.resources) ? msg.result.resources.length : 0;
          maybeDone();
        } else if (msg.id === 4) {
          gotPrompts = true;
          promptCount = Array.isArray(msg.result?.prompts) ? msg.result.prompts.length : 0;
          maybeDone();
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'eda-bench-dual-mcp-verifier', version: '1.0.0' },
      },
    });
  });
}

/**
 * Verifies live Dual-MCP coexistence and capability complementarity between
 * official `lceda-pro --mcp stdio` and `eda-bench mcp` (Day 4).
 */
export async function verifyDualMcpLive(opts: VerifyDualMcpOptions): Promise<DualMcpVerificationReport> {
  const absRoot = path.resolve(opts.repoRoot);
  const entryPath = path.join(absRoot, 'dist', 'cli.js');
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const detect = opts.detectCliFn ?? detectCli;
  const probe = opts.probeServerFn ?? probeStdioMcpServer;

  const cli = await detect();
  const lcedaCmd = cli.ok && cli.executable ? cli.executable : 'lceda-pro';
  const configs = buildDualMcpConfigs({
    edaBenchEntryPath: entryPath,
    lcedaCommand: lcedaCmd,
  });

  const [builder, judge] = await Promise.all([
    cli.ok
      ? probe({ serverKey: 'lceda-pro', command: lcedaCmd, args: ['--mcp', 'stdio'], timeoutMs })
      : Promise.resolve<DualMcpServerSnapshot>({
          serverKey: 'lceda-pro',
          ok: false,
          protocolVersion: '',
          serverName: 'JLCEDA Pro',
          serverVersion: '',
          toolCount: 0,
          resourceCount: 0,
          promptCount: 0,
          tools: [],
          durationMs: 0,
          error: cli.warnings.join('; ') || 'JLCEDA Pro CLI not installed',
        }),
    probe({ serverKey: 'eda-bench', command: process.execPath, args: [entryPath, 'mcp'], timeoutMs }),
  ]);

  const synergy = analyzeDualMcpSynergy(builder, judge);
  let reportJsonPath: string | undefined;
  const report: DualMcpVerificationReport = {
    timestamp: new Date().toISOString(),
    configs,
    builder,
    judge,
    synergy,
  };

  if (opts.outDir) {
    const absOut = path.resolve(opts.outDir);
    await mkdir(absOut, { recursive: true });
    reportJsonPath = path.join(absOut, 'dual-mcp-report.json');
    report.reportJsonPath = reportJsonPath;
    await writeFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return report;
}
