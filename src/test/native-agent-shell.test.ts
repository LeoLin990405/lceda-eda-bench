import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildNativeAgentInvocation,
  buildSandboxNativeAgentPrompt,
  extractNativeAgentSummary,
  NATIVE_AGENT_ADAPTERS,
  parseNativeAgentVersion,
} from '../core/native-agents.js';
import type { EdaDriverPort } from '../core/types.js';
import { detectNativeAgents } from '../runners/native-agent-runner.js';
import { startStudioServer } from '../studio/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeMockDriver(): EdaDriverPort {
  const mockNetlist = JSON.stringify({
    version: '2.0.0',
    projectId: 'native-shell-mock',
    components: {
      r1: {
        props: {
          Designator: 'R1',
          Value: '4.7kΩ',
          FootprintName: 'R0603',
          'Supplier Part': 'C23162',
          'JLCPCB Part Class': 'Basic Part',
          Description: '功率:100mW;',
        },
        pinInfoMap: { '1': { net: 'VCC_3V3' }, '2': { net: 'SDA' } },
      },
      u1: {
        props: {
          Designator: 'U1',
          Value: 'BME280',
          FootprintName: 'LGA-8',
          'Supplier Part': 'C92489',
        },
        pinInfoMap: { '1': { net: 'VCC_3V3' }, '2': { net: 'SDA' }, '3': { net: 'GND' } },
      },
    },
  });
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return {
        ok: true,
        value: {
          persisted: { ok: true },
          consistent: { ok: true, timeout: false },
          overlaps: { checkedCount: 2, sheetCount: 1, overlaps: [] },
          drcViolations: [],
          netlistText: mockNetlist,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7kΩ,C23162\n1,U1,BME280,C92489\n',
          pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          exportErrors: {},
        } as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      const sid = 'mock-native-sess';
      await hooks?.onOpen?.(sid);
      try {
        return await fn(sid);
      } finally {
        await hooks?.onClose?.(sid, true);
      }
    },
  };
}

test('Native Agent pure registry builds safe argv arrays without shell interpolation and parses versions', () => {
  assert.ok(NATIVE_AGENT_ADAPTERS.length >= 5);

  const claudeInv = buildNativeAgentInvocation('claude', {
    prompt: 'Verify board; rm -rf /',
    mcpConfigPath: '/tmp/mcp.json',
  });
  assert.equal(claudeInv.command, 'claude');
  assert.deepEqual(claudeInv.args, ['-p', 'Verify board; rm -rf /', '--output-format', 'json', '--mcp-config', '/tmp/mcp.json']);

  const codexInv = buildNativeAgentInvocation('codex', { prompt: 'Check PCB' });
  assert.equal(codexInv.command, 'codex');
  assert.deepEqual(codexInv.args, ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json', 'Check PCB']);

  assert.equal(parseNativeAgentVersion('\u001B[32m2.1.352 (Claude Code)\u001B[0m\nextra'), '2.1.352 (Claude Code)');
  assert.throws(() => buildNativeAgentInvocation('nonexistent-agent', { prompt: 'hi' }), /UNKNOWN_NATIVE_AGENT/);

  const projPrompt = buildSandboxNativeAgentPrompt({
    boardName: 'USB_4Layer_Sensor_Hub',
    sandboxEprj3Path: '/tmp/sb/USB_4Layer_Sensor_Hub.eprj3',
    goal: 'Check 4-layer impedance',
  });
  assert.ok(projPrompt.includes('isolated EDA-Bench hardware sandbox'));
  assert.ok(projPrompt.includes('Check 4-layer impedance'));
  assert.ok(projPrompt.includes('eda_verify_board'));

  const photoPrompt = buildSandboxNativeAgentPrompt({
    boardName: '小宝 NAS RK3566',
    contractId: 'ws-ref-xiaobao-rk3566',
    photoPath: '/tmp/rk3566.jpg',
  });
  assert.ok(photoPrompt.includes('eda_reconcile_photo'));
  assert.ok(photoPrompt.includes('UNVERIFIED'));

  assert.equal(
    extractNativeAgentSummary(JSON.stringify({ type: 'result', result: 'Fixed R1 pull-up.' }), ''),
    'Fixed R1 pull-up.',
  );
  assert.equal(
    extractNativeAgentSummary(JSON.stringify({ duration_api_ms: 0, terminal_reason: 'api_error' }), ''),
    'Agent terminated (api_error)',
  );
});

test('Studio v4.1 Native Agent shell detects local agents, runs sandboxed agent via SSE, and judges deterministically', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-native-shell-test-'));
  const runsDir = path.join(tmpDir, 'runs');
  const decisionsStorePath = path.join(tmpDir, 'decisions.jsonl');

  const probed = await detectNativeAgents(async (cmd) =>
    cmd === 'claude' || cmd === 'codex'
      ? { ok: true, version: cmd === 'claude' ? '2.1.352' : '0.180.0' }
      : { ok: false },
  );
  assert.equal(probed.filter((a) => a.available).length, 2);

  let capturedCwd = '';
  let capturedCmd = '';
  const handle = await startStudioServer({
    repoRoot: REPO_ROOT,
    workspaceDir: REPO_ROOT,
    runsDir,
    decisionsStorePath,
    port: 0,
    driver: makeMockDriver(),
    cliVersionOverride: 'mock-4.1.148',
    nativeAgentProbeFn: async (cmd) =>
      cmd === 'claude' ? { ok: true, version: '2.1.352 (Claude Code)' } : { ok: false },
    nativeAgentExecFn: async (opts) => {
      capturedCwd = opts.cwd;
      capturedCmd = opts.command;
      opts.onChunk?.('Inspecting isolated sandbox .eprj3...');
      // Simulate the native Agent fixing/writing a file inside the isolated sandbox
      await writeFile(path.join(opts.cwd, 'AGENT_REPAIR_NOTE.txt'), 'Fixed I2C pull-up inside sandbox.\n', 'utf8');
      return {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify({
          type: 'result',
          result: 'Verified board inside isolated sandbox. Applied fix.',
          usage: { input_tokens: 1200, output_tokens: 340 },
          total_cost_usd: 0.012,
        }),
        stderr: '',
      };
    },
  });

  try {
    // 1. Detect available native agents via API
    const agentsRes = await fetch(`${handle.url}/api/native-agents`);
    assert.equal(agentsRes.status, 200);
    const agentsJson = (await agentsRes.json()) as { agents: Array<{ id: string; available: boolean }> };
    assert.equal(agentsJson.agents.find((a) => a.id === 'claude')?.available, true);
    assert.equal(agentsJson.agents.find((a) => a.id === 'codex')?.available, false);

    // 2. Seed workspaces and pick a real fixture board
    const wsRes = await fetch(`${handle.url}/api/workspaces`);
    const wsJson = (await wsRes.json()) as { workspaces: Array<{ workspace: { id: string; eprj3Path?: string } }> };
    const boardWs = wsJson.workspaces.find((w) => w.workspace.eprj3Path?.includes('USB_4Layer_Sensor_Hub'))!;
    assert.ok(boardWs);

    // 3. Trigger sandboxed Native Agent run + deterministic judge via SSE
    const runRes = await fetch(`${handle.url}/api/workspaces/${boardWs.workspace.id}/run-native-agent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude', includePcb: false, verifyLcsc: false }),
    });
    assert.equal(runRes.status, 202);
    const { jobId } = (await runRes.json()) as { jobId: string };
    const sseText = await (await fetch(`${handle.url}/api/events/${jobId}`)).text();
    assert.ok(sseText.includes('event: stage'));
    assert.ok(sseText.includes('event: done'));

    // 4. Confirm agent ran inside an ISOLATED temp sandbox (never inside fixtures/)
    assert.equal(capturedCmd, 'claude');
    assert.ok(!capturedCwd.includes(path.join(REPO_ROOT, 'fixtures')));

    // 5. Confirm Studio workspace persisted both nativeAgentRun telemetry & deterministic audit score
    const afterRes = await fetch(`${handle.url}/api/workspaces/${boardWs.workspace.id}`);
    assert.equal(afterRes.status, 200);
    const afterJson = (await afterRes.json()) as {
      workspace: {
        latestAudit?: { score: number; verdict: string };
        latestNativeAgentRun?: {
          agentId: string;
          agentName: string;
          exitCode: number;
          inputTokens: number;
          outputTokens: number;
          modifiedFiles: string[];
          fixedBundleUrl?: string;
        };
      };
    };
    assert.equal(afterJson.workspace.latestNativeAgentRun?.agentId, 'claude');
    assert.equal(afterJson.workspace.latestNativeAgentRun?.exitCode, 0);
    assert.equal(afterJson.workspace.latestNativeAgentRun?.inputTokens, 1200);
    assert.equal(afterJson.workspace.latestNativeAgentRun?.outputTokens, 340);
    assert.ok(afterJson.workspace.latestNativeAgentRun?.modifiedFiles.includes('AGENT_REPAIR_NOTE.txt'));
    assert.ok(afterJson.workspace.latestNativeAgentRun?.fixedBundleUrl?.includes('/verified-project-'));
    assert.ok(typeof afterJson.workspace.latestAudit?.score === 'number');

    // 6. Verify downloadable verified-project.zip is served as valid application/zip (PK header)
    const zipRes = await fetch(`${handle.url}${afterJson.workspace.latestNativeAgentRun!.fixedBundleUrl}`);
    assert.equal(zipRes.status, 200);
    assert.ok((zipRes.headers.get('content-type') ?? '').includes('application/zip'));
    const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
    assert.equal(zipBytes[0], 0x50); // 'P'
    assert.equal(zipBytes[1], 0x4b); // 'K'

    // 7. Run a SECOND native Agent (codex) on the SAME board and verify nativeAgentHistory comparison table
    const run2Res = await fetch(`${handle.url}/api/workspaces/${boardWs.workspace.id}/run-native-agent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'codex', includePcb: false, verifyLcsc: false }),
    });
    assert.equal(run2Res.status, 202);
    const { jobId: jobId2 } = (await run2Res.json()) as { jobId: string };
    const sse2 = await (await fetch(`${handle.url}/api/events/${jobId2}`)).text();
    assert.ok(sse2.includes('event: done'));

    const histJson = (await (await fetch(`${handle.url}/api/workspaces/${boardWs.workspace.id}`)).json()) as {
      workspace: {
        nativeAgentHistory?: Array<{
          runId: string;
          agentId: string;
          fixedBundleUrl?: string;
        }>;
      };
    };
    assert.equal(histJson.workspace.nativeAgentHistory?.length, 2);
    assert.equal(histJson.workspace.nativeAgentHistory?.[0]?.agentId, 'codex');
    assert.equal(histJson.workspace.nativeAgentHistory?.[1]?.agentId, 'claude');
    assert.notEqual(
      histJson.workspace.nativeAgentHistory?.[0]?.fixedBundleUrl,
      histJson.workspace.nativeAgentHistory?.[1]?.fixedBundleUrl,
    );
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
