import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ALL_AGENT_CLI_TARGETS,
  resolveAgentInstallTargets,
  SUPPORTED_AGENT_TARGETS,
} from '../core/agent-distribution.js';
import {
  mergeNativeAndMirrorCatalogPart,
  parseJlcNativeDeviceItems,
} from '../core/jlc-native-lib.js';
import {
  deriveLcscStockStatus,
  evaluateLcscPartTruth,
  parseJlcSearchPayload,
} from '../core/lcsc-truth.js';
import {
  buildNativeAgentInvocation,
  NATIVE_AGENT_ADAPTERS,
} from '../core/native-agents.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { LcscCatalogPart, LcscCatalogPort } from '../core/sim-types.js';
import { MCP_PROMPTS, MCP_RESOURCES } from '../mcp/resources-prompts.js';
import { buildMcpServerInstructions, handleMcpRequest } from '../mcp/stdio-server.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SIMPLE_NETLIST = parseJlcNetlist(
  JSON.stringify({
    version: '2.0.0',
    projectId: 'w2-mcp-dist-test',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '4.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'SDA' } },
      },
      r2: {
        props: { Designator: 'R2', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C25804' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'SCL' } },
      },
      r3: {
        props: { Designator: 'R3', Value: '1kΩ', FootprintName: 'R0603', 'Supplier Part': 'C21190' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'LED' } },
      },
    },
  }),
);

test('BUG-AUD-35: native library parser emits consistent 3-state stockStatus (never stockUnknown=true + inStock=true) and truth gate separates unknown vs OOS', async () => {
  // Exact audit reproducer: native item without warehouse stock metadata
  const parsed = parseJlcNativeDeviceItems([
    { uuid: 'u', name: 'R0603', supplierId: 'C23162', footprintName: '0603' },
    { uuid: 'u2', name: 'R0603-zero', supplierId: 'C25804', footprintName: '0603', stock: 0 },
    { uuid: 'u3', name: 'R0603-instock', supplierId: 'C21190', footprintName: '0603', stock: 420 },
  ]);
  assert.equal(parsed.length, 3);

  const [unknownPart, zeroPart, inStockPart] = parsed;
  assert.equal(unknownPart!.stock, -1);
  assert.equal(unknownPart!.stockUnknown, true);
  assert.equal(unknownPart!.inStock, false);
  assert.equal(unknownPart!.stockStatus, 'unknown');

  assert.equal(zeroPart!.stock, 0);
  assert.equal(zeroPart!.stockUnknown, false);
  assert.equal(zeroPart!.inStock, false);
  assert.equal(zeroPart!.stockStatus, 'out_of_stock');

  assert.equal(inStockPart!.stock, 420);
  assert.equal(inStockPart!.stockUnknown, false);
  assert.equal(inStockPart!.inStock, true);
  assert.equal(inStockPart!.stockStatus, 'in_stock');

  // Online jlcsearch payload also carries explicit 3-state stockStatus
  const online = parseJlcSearchPayload({
    components: [
      { lcsc: 25804, mfr: 'YAGEO', package: '0603', description: '10k 0603', stock: 0, is_basic: true },
      { lcsc: 21190, mfr: 'UNI-ROYAL', package: '0603', description: '1k 0603', stock: 12000, is_basic: true },
    ],
  });
  assert.equal(online[0]?.stockStatus, 'out_of_stock');
  assert.equal(online[0]?.inStock, false);
  assert.equal(online[1]?.stockStatus, 'in_stock');
  assert.equal(online[1]?.inStock, true);

  // Dual-source merge preserves exact 3-state contract
  const fusedOos = mergeNativeAndMirrorCatalogPart(unknownPart, online[0]);
  assert.equal(fusedOos?.stockStatus, 'out_of_stock');
  assert.equal(fusedOos?.stockUnknown, false);
  assert.equal(fusedOos?.inStock, false);
  assert.equal(fusedOos?.stock, 0);

  const fusedInStock = mergeNativeAndMirrorCatalogPart(unknownPart, online[1]);
  assert.equal(fusedInStock?.stockStatus, 'in_stock');
  assert.equal(fusedInStock?.stockUnknown, false);
  assert.equal(fusedInStock?.inStock, true);

  const nativeOnlyMerged = mergeNativeAndMirrorCatalogPart(unknownPart, null);
  assert.equal(nativeOnlyMerged?.stockStatus, 'unknown');
  assert.equal(nativeOnlyMerged?.stockUnknown, true);
  assert.equal(nativeOnlyMerged?.inStock, false);

  // evaluateLcscPartTruth checks stockUnknown BEFORE !inStock:
  // R1 (stockUnknown=true, inStock=false) MUST stay VERIFIED/unknown (NOT false OOS),
  // while R2 (stock=0, inStock=false) MUST fail with LCSC_OUT_OF_STOCK.
  const truth = evaluateLcscPartTruth(SIMPLE_NETLIST, {
    C23162: unknownPart!,
    C25804: online[0]!,
    C21190: online[1]!,
  });
  assert.equal(truth.passed, false);
  assert.equal(truth.outOfStockCount, 1);
  assert.equal(truth.verifiedCount, 2);
  const r1Row = truth.rows.find((r) => r.designator === 'R1');
  const r2Row = truth.rows.find((r) => r.designator === 'R2');
  const r3Row = truth.rows.find((r) => r.designator === 'R3');
  assert.equal(r1Row?.status, 'VERIFIED');
  assert.equal(r1Row?.stockUnknown, true);
  assert.equal(r1Row?.stockStatus, 'unknown');
  assert.equal(r2Row?.status, 'OUT_OF_STOCK');
  assert.equal(r2Row?.stockUnknown, false);
  assert.equal(r2Row?.stockStatus, 'out_of_stock');
  assert.equal(r3Row?.status, 'VERIFIED');
  assert.equal(r3Row?.stockStatus, 'in_stock');

  // MCP eda_search_jlc_library normalizes legacy contradictory items to consistent 3-state stockStatus
  const legacyClient: LcscCatalogPort = {
    async lookupParts() {
      return { parts: {}, onlineQueried: false, warnings: [] };
    },
    async searchByKeyword() {
      return [
        {
          lcscCode: 'C23162',
          mfr: 'UNI-ROYAL',
          packageName: '0603',
          description: '4.7k 0603',
          stock: -1,
          stockUnknown: true,
          inStock: true, // intentionally contradictory legacy payload
          unitPriceUsd: null,
          isBasic: true,
          isPreferred: false,
          category: 'Resistors',
          subcategory: '',
          ratedVoltageV: null,
          ratedPowerMw: null,
          source: 'jlc-native',
        } satisfies LcscCatalogPart,
        online[0]!,
        online[1]!,
      ];
    },
  };
  const mcpRes = await executeMcpTool('eda_search_jlc_library', { query: '0603' }, { catalogClient: legacyClient });
  assert.ok(!mcpRes.isError);
  const mcpJson = JSON.parse(mcpRes.content[0]!.text) as {
    items: Array<{ lcscCode: string; stock: number; stockUnknown: boolean; inStock: boolean; stockStatus: string }>;
  };
  assert.equal(mcpJson.items[0]?.stock, -1);
  assert.equal(mcpJson.items[0]?.stockUnknown, true);
  assert.equal(mcpJson.items[0]?.inStock, false);
  assert.equal(mcpJson.items[0]?.stockStatus, 'unknown');
  assert.equal(mcpJson.items[1]?.stockStatus, 'out_of_stock');
  assert.equal(mcpJson.items[1]?.inStock, false);
  assert.equal(mcpJson.items[2]?.stockStatus, 'in_stock');
  assert.equal(mcpJson.items[2]?.inStock, true);
  assert.equal(deriveLcscStockStatus({ stock: -1, stockUnknown: true }), 'unknown');
});

test('BUG-AUD-36 (+ BUG-AUD-44): install-agent-kit --target all matches 5-target SUPPORTED_AGENT_TARGETS union, deduplicates claude-code alias, and dry-run writes zero files', async () => {
  const canonicalTargets = SUPPORTED_AGENT_TARGETS.map((t) => t.cliTarget);
  assert.deepEqual(canonicalTargets, ['claude', 'codex', 'cursor', 'opencode', 'antigravity']);
  assert.deepEqual([...ALL_AGENT_CLI_TARGETS], canonicalTargets);
  assert.deepEqual(resolveAgentInstallTargets('all'), canonicalTargets);
  assert.deepEqual(resolveAgentInstallTargets('claude-code'), ['claude']);
  assert.deepEqual(resolveAgentInstallTargets('claude,claude-code,antigravity'), ['claude', 'antigravity']);
  assert.deepEqual(resolveAgentInstallTargets('all,claude-code'), canonicalTargets);
  assert.throws(() => resolveAgentInstallTargets('unknown-target'), /Invalid --target/);

  const scriptPath = path.join(REPO_ROOT, 'scripts', 'install-agent-kit.mjs');
  const dryHome = await mkdtemp(path.join(os.tmpdir(), 'eda-w2-dryrun-home-'));
  try {
    const runDry = async (targetArgs: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [
        scriptPath,
        ...targetArgs,
        '--dry-run',
        '--print-json',
        '--home',
        dryHome,
      ]);
      return JSON.parse(stdout) as {
        ok: boolean;
        mode: string;
        targets: Array<{ target: string; agentId: string; configPath: string; action: string }>;
      };
    };

    const allPlan = await runDry(['--target', 'all']);
    assert.equal(allPlan.ok, true);
    assert.equal(allPlan.mode, 'dry-run');
    assert.deepEqual(
      allPlan.targets.map((t) => t.target),
      canonicalTargets,
    );

    // Union of individual single-target dry-runs matches `--target all` 1:1
    const perTargetUnion = [];
    for (const target of canonicalTargets) {
      const single = await runDry(['--target', target]);
      assert.equal(single.targets.length, 1);
      perTargetUnion.push(single.targets[0]);
    }
    assert.deepEqual(allPlan.targets, perTargetUnion);

    // claude-code alias deduplication (comma list and repeated flags)
    const dedupComma = await runDry(['--target', 'claude,claude-code,antigravity']);
    assert.deepEqual(
      dedupComma.targets.map((t) => t.target),
      ['claude', 'antigravity'],
    );
    const dedupRepeated = await runDry(['--target', 'claude', '--target', 'claude-code']);
    assert.deepEqual(
      dedupRepeated.targets.map((t) => t.target),
      ['claude'],
    );

    // Dry-run must NEVER write anything into --home
    const written = await readdir(dryHome);
    assert.deepEqual(written, []);
  } finally {
    await rm(dryHome, { recursive: true, force: true });
  }

  // BUG-AUD-44 guard: agent-kit.test.ts must not embed hardcoded private homelab hostnames
  const agentKitTestSrc = await readFile(path.join(REPO_ROOT, 'src', 'test', 'agent-kit.test.ts'), 'utf8');
  assert.doesNotMatch(agentKitTestSrc, /\/Users\/[A-Za-z0-9._-]+\//);
  assert.match(agentKitTestSrc, /PRIVATE_TEST_HOST/);
});

test('BUG-AUD-45: MCP initialize instructions, SKILL.md, references/mcp-tools.md, and marketplace.json stay synced with live 24/4/6 registry', async () => {
  const initRes = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', clientInfo: { name: 'audit-w2', version: '1.0' }, capabilities: {} },
  });
  const toolsRes = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const resourcesRes = await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
  const promptsRes = await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'prompts/list' });

  const instructions = (initRes?.result as { instructions?: string })?.instructions ?? '';
  const tools = (toolsRes?.result as { tools: typeof MCP_TOOLS }).tools;
  const resources = (resourcesRes?.result as { resources: typeof MCP_RESOURCES }).resources;
  const prompts = (promptsRes?.result as { prompts: typeof MCP_PROMPTS }).prompts;

  assert.equal(tools.length, 24);
  assert.equal(resources.length, 4);
  assert.equal(prompts.length, 6);
  assert.equal(instructions, buildMcpServerInstructions());
  assert.ok(instructions.includes(`${tools.length} Tools`));
  assert.ok(instructions.includes(`${resources.length} Resources`));
  assert.ok(instructions.includes(`${prompts.length} Prompts`));
  for (const r of resources) {
    assert.ok(instructions.includes(r.uri), `initialize instructions missing resource URI ${r.uri}`);
  }
  for (const p of prompts) {
    assert.ok(instructions.includes(p.name), `initialize instructions missing prompt name ${p.name}`);
  }

  const skillMd = await readFile(path.join(REPO_ROOT, 'skills', 'eda-bench-verify', 'SKILL.md'), 'utf8');
  const mcpToolsMd = await readFile(
    path.join(REPO_ROOT, 'skills', 'eda-bench-verify', 'references', 'mcp-tools.md'),
    'utf8',
  );
  const marketplace = JSON.parse(
    await readFile(path.join(REPO_ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'),
  ) as { plugins: Array<{ name: string; description: string }> };

  // Counts match live registry across all 3 distribution docs
  assert.ok(skillMd.includes(`${tools.length} tools, ${resources.length} resources, and ${prompts.length} prompts`));
  assert.ok(!skillMd.includes('17 tools'));
  assert.ok(mcpToolsMd.includes(`(${tools.length} Tools · ${resources.length} Resources · ${prompts.length} Prompts)`));
  assert.ok(mcpToolsMd.includes(`## Tools Reference (${tools.length} Tools)`));
  assert.ok(mcpToolsMd.includes(`## Prompts Reference (${prompts.length} Prompts)`));

  const pluginDesc = marketplace.plugins.find((p) => p.name === 'eda-bench')?.description ?? '';
  assert.ok(
    pluginDesc.includes(`${tools.length} MCP tools + ${resources.length} resources + ${prompts.length} prompts`),
    `marketplace.json description out of sync: ${pluginDesc}`,
  );

  // Every live tool, resource URI, and prompt name is documented in both SKILL.md and references/mcp-tools.md
  for (const t of tools) {
    assert.ok(skillMd.includes(`\`${t.name}\``), `SKILL.md missing tool ${t.name}`);
    assert.ok(mcpToolsMd.includes(`\`${t.name}\``), `references/mcp-tools.md missing tool ${t.name}`);
  }
  for (const r of resources) {
    assert.ok(skillMd.includes(`\`${r.uri}\``), `SKILL.md missing resource ${r.uri}`);
    assert.ok(mcpToolsMd.includes(`\`${r.uri}\``), `references/mcp-tools.md missing resource ${r.uri}`);
  }
  for (const p of prompts) {
    assert.ok(skillMd.includes(`\`${p.name}\``), `SKILL.md missing prompt ${p.name}`);
    assert.ok(mcpToolsMd.includes(`\`${p.name}\``), `references/mcp-tools.md missing prompt ${p.name}`);
  }
});

test('BUG-AUD-46: native agent adapters expose supportsMaxTurns, claude forwards --max-turns, and unsupported adapters emit explicit warnings', () => {
  const byId = new Map(NATIVE_AGENT_ADAPTERS.map((a) => [a.id, a]));
  assert.equal(byId.get('claude')?.supportsMaxTurns, true);
  for (const unsupportedId of ['codex', 'cursor-agent', 'opencode', 'gemini'] as const) {
    assert.equal(byId.get(unsupportedId)?.supportsMaxTurns, false);
  }

  // Claude forwards --max-turns when maxTurns is a positive integer, and omits it when absent
  const claudeDefault = buildNativeAgentInvocation('claude', { prompt: 'demo' });
  assert.ok(!claudeDefault.args.includes('--max-turns'));
  assert.equal(claudeDefault.warnings, undefined);

  const claude1 = buildNativeAgentInvocation('claude', { prompt: 'demo', maxTurns: 1 });
  const claude10 = buildNativeAgentInvocation('claude', { prompt: 'demo', maxTurns: 10 });
  assert.notEqual(JSON.stringify(claude1.args), JSON.stringify(claude10.args));
  assert.deepEqual(claude1.args.slice(-2), ['--max-turns', '1']);
  assert.deepEqual(claude10.args.slice(-2), ['--max-turns', '10']);
  assert.equal(claude1.warnings, undefined);
  assert.equal(claude10.warnings, undefined);

  // Invalid maxTurns values are rejected with explicit warning and never forwarded
  for (const bad of [0, -3, 1.5, Number.NaN]) {
    const inv = buildNativeAgentInvocation('claude', { prompt: 'demo', maxTurns: bad });
    assert.ok(!inv.args.includes('--max-turns'));
    assert.ok(Array.isArray(inv.warnings) && inv.warnings.length === 1);
    assert.match(inv.warnings[0]!, /invalid maxTurns/i);
  }

  // Unsupported adapters NEVER silently drop maxTurns — they emit explicit warnings
  for (const id of ['codex', 'cursor-agent', 'opencode', 'gemini'] as const) {
    const noCap = buildNativeAgentInvocation(id, { prompt: 'demo' });
    assert.equal(noCap.warnings, undefined);

    const cap1 = buildNativeAgentInvocation(id, { prompt: 'demo', maxTurns: 1 });
    const cap10 = buildNativeAgentInvocation(id, { prompt: 'demo', maxTurns: 10 });
    assert.equal(cap1.adapter.supportsMaxTurns, false);
    assert.ok(Array.isArray(cap1.warnings) && cap1.warnings.length === 1);
    assert.match(cap1.warnings[0]!, /supportsMaxTurns=false/);
    assert.match(cap1.warnings[0]!, /maxTurns=1/);
    assert.notEqual(JSON.stringify(cap1), JSON.stringify(cap10));
  }
});
