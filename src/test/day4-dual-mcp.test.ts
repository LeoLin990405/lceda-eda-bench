import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyzeDualMcpSynergy,
  buildDualMcpClosedLoopPrompt,
  buildDualMcpConfigs,
  type DualMcpServerSnapshot,
} from '../core/dual-mcp.js';
import { handleMcpRequest } from '../mcp/stdio-server.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { verifyDualMcpLive } from '../runners/dual-mcp-verifier.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('Day 4 pure Dual-MCP config generator, namespace collision guard & closed-loop prompt', () => {
  const bundle = buildDualMcpConfigs({
    edaBenchEntryPath: '/abs/lceda-eda-bench/dist/cli.js',
    lcedaCommand: 'lceda-pro',
  });
  const parsed = JSON.parse(bundle.mcpServersJson) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  assert.equal(parsed.mcpServers['lceda-pro']?.command, 'lceda-pro');
  assert.deepEqual(parsed.mcpServers['lceda-pro']?.args, ['--mcp', 'stdio']);
  assert.equal(parsed.mcpServers['eda-bench']?.command, 'node');
  assert.deepEqual(parsed.mcpServers['eda-bench']?.args, ['/abs/lceda-eda-bench/dist/cli.js', 'mcp']);
  assert.ok(bundle.codexToml.includes('[mcp_servers.lceda-pro]'));
  assert.ok(bundle.codexToml.includes('[mcp_servers.eda-bench]'));

  const builderSnap: DualMcpServerSnapshot = {
    serverKey: 'lceda-pro',
    ok: true,
    protocolVersion: '2025-06-18',
    serverName: 'JLCEDA Pro',
    serverVersion: '4.1.148.7025a4ca',
    toolCount: 3,
    resourceCount: 0,
    promptCount: 0,
    tools: [
      { name: 'LCEDA-Pro.help', description: 'help' },
      { name: 'LCEDA-Pro.discover', description: 'discover' },
      { name: 'LCEDA-Pro.call', description: 'call' },
    ],
    durationMs: 120,
  };
  const judgeSnap: DualMcpServerSnapshot = {
    serverKey: 'eda-bench',
    ok: true,
    protocolVersion: '2025-03-26',
    serverName: 'eda-bench',
    serverVersion: '1.0.0-rc1',
    toolCount: MCP_TOOLS.length,
    resourceCount: 4,
    promptCount: 4,
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
    durationMs: 80,
  };

  const synergy = analyzeDualMcpSynergy(builderSnap, judgeSnap);
  assert.equal(synergy.ready, true);
  assert.equal(synergy.nameCollisions.length, 0);
  assert.equal(synergy.totalCombinedTools, 3 + MCP_TOOLS.length);
  assert.equal(synergy.closedLoopCoverage.designEdit, true);
  assert.equal(synergy.closedLoopCoverage.preWriteGuard, true);
  assert.equal(synergy.closedLoopCoverage.deterministicJudge, true);
  assert.equal(synergy.closedLoopCoverage.nativeLibraryAndMfg, true);
  assert.equal(synergy.closedLoopCoverage.realBoardAoi, true);

  // Detect namespace collision if two servers ever expose same tool name
  const collided = analyzeDualMcpSynergy(
    { ...builderSnap, tools: [...builderSnap.tools, { name: 'eda_doctor', description: 'dup' }] },
    judgeSnap,
  );
  assert.equal(collided.ready, false);
  assert.deepEqual(collided.nameCollisions, ['eda_doctor']);

  const promptText = buildDualMcpClosedLoopPrompt('/tmp/board.eprj3', 'Add 4.7k pull-up and export 3D STEP');
  assert.ok(promptText.includes('LCEDA-Pro.call'));
  assert.ok(promptText.includes('eda_check_decisions'));
  assert.ok(promptText.includes('eda_export_manufacture_pack'));
});

test('Day 4 MCP Resource #4 (eda-bench://dual-mcp), Prompt #4 (dual-mcp-build-and-verify), and verifyDualMcpLive', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day4-dualmcp-'));
  try {
    // 1. MCP Resource #4
    const res = await handleMcpRequest(
      { jsonrpc: '2.0', id: 401, method: 'resources/read', params: { uri: 'eda-bench://dual-mcp' } },
      { repoRoot: REPO_ROOT },
    );
    const json = JSON.parse(
      (res?.result as { contents: Array<{ text: string }> }).contents[0]!.text,
    ) as { mcpServersJson: string; codexToml: string; closedLoopSteps: string[] };
    assert.ok(json.mcpServersJson.includes('lceda-pro'));
    assert.ok(json.mcpServersJson.includes('eda-bench'));
    assert.ok(json.codexToml.includes('[mcp_servers.lceda-pro]'));
    assert.equal(json.closedLoopSteps.length, 6);

    // 2. MCP Prompt #4
    const promptRes = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 402,
        method: 'prompts/get',
        params: {
          name: 'dual-mcp-build-and-verify',
          arguments: { projectPath: '/tmp/MyBoard.eprj3', goal: 'Route USB pair and export ODB++' },
        },
      },
      { repoRoot: REPO_ROOT },
    );
    const text = (promptRes?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    assert.ok(text.includes('LCEDA-Pro.call'));
    assert.ok(text.includes('Route USB pair and export ODB++'));

    // 3. verifyDualMcpLive with real eda-bench stdio spawn + mocked lceda-pro builder (works offline in CI!)
    const report = await verifyDualMcpLive({
      repoRoot: REPO_ROOT,
      outDir: path.join(tmp, 'out'),
      detectCliFn: async () => ({
        ok: true,
        edition: 'mainland',
        command: 'lceda-pro',
        executable: '/mock/lceda-pro',
        onPath: true,
        version: '4.1.148.7025a4ca',
        mode: 'HALF_OFFLINE',
        warnings: [],
      }),
      probeServerFn: async (spec) => {
        if (spec.serverKey === 'lceda-pro') {
          return {
            serverKey: 'lceda-pro',
            ok: true,
            protocolVersion: '2025-06-18',
            serverName: 'JLCEDA Pro',
            serverVersion: '4.1.148.7025a4ca',
            toolCount: 3,
            resourceCount: 0,
            promptCount: 0,
            tools: [
              { name: 'LCEDA-Pro.help', description: 'help' },
              { name: 'LCEDA-Pro.discover', description: 'discover' },
              { name: 'LCEDA-Pro.call', description: 'call' },
            ],
            durationMs: 42,
          };
        }
        // Spawn REAL dist/cli.js mcp!
        const { probeStdioMcpServer } = await import('../runners/dual-mcp-verifier.js');
        return await probeStdioMcpServer(spec);
      },
    });

    assert.equal(report.builder.ok, true);
    assert.equal(report.judge.ok, true);
    assert.equal(report.judge.toolCount, 17);
    assert.equal(report.judge.resourceCount, 4);
    assert.equal(report.judge.promptCount, 4);
    assert.equal(report.synergy.ready, true);
    assert.equal(report.synergy.totalCombinedTools, 20);
    assert.ok(report.reportJsonPath);
    await access(report.reportJsonPath);
    const doc = await readFile(path.join(REPO_ROOT, 'docs', 'DUAL_MCP_SYNERGY.md'), 'utf8');
    assert.ok(doc.includes('#嘉立创EDA AI生态热身赛'));
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
