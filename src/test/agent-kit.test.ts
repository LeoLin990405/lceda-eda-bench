import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import {
  BENCHMARK_FIXTURE_BOARDS,
  buildAgentMcpConfig,
  buildEasyedaViewerLinks,
  EASYEDA_VIEWER_RELEASE_URL,
  SUPPORTED_AGENT_TARGETS,
  type FixtureBoardInput,
} from '../core/agent-distribution.js';
import { parseSkillAbJson } from '../eval/skill-ab-parser.js';
import { VENDOR_PRESETS } from '../providers/presets.js';
import { renderCalibrationPortalHtml, renderTaskCatalogHtml } from '../report/portal-pages.js';
import { PORTAL_BASE_CSS } from '../report/portal-styles.js';
import { renderStudioHtml } from '../studio/studio-ui.js';
import { STUDIO_APP_JS } from '../studio/ui-app.js';
import { STUDIO_CSS } from '../studio/ui-styles.js';
import {
  extractOptionalAuditExtras,
  loadWorkspace,
  saveWorkspace,
  syncVerifyBoardToStudioWorkspace,
} from '../studio/workspace-store.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PRIVATE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'macOS /Users/<name>/ path', regex: /\/Users\/[A-Za-z0-9._-]+\//i },
  { label: 'Linux /home/<name>/ path', regex: /\/home\/[A-Za-z0-9._-]+\//i },
  { label: 'Windows C:\\Users\\<name>\\ path', regex: /[A-Z]:\\Users\\[A-Za-z0-9._-]+\\/i },
  { label: 'synthetic private hostname token', regex: /\bPRIVATE_TEST_HOST\b/i },
];

const MANIFEST_FILES = [
  '.mcp.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.codex-plugin/plugin.json',
  '.cursor/mcp.json',
  '.cursor/rules/eda-bench.mdc',
  '.opencode/opencode.json',
] as const;

async function assertRepoFileExists(relPath: string): Promise<void> {
  const normalized = relPath.replace(/^\.\//, '');
  await access(path.join(REPO_ROOT, normalized));
}

test('Track D: all native plugin manifests parse cleanly, reference real repo paths, and leak zero personal/machine paths', async () => {
  for (const rel of [...MANIFEST_FILES, 'src/core/agent-distribution.ts', 'scripts/install-agent-kit.mjs']) {
    const abs = path.join(REPO_ROOT, rel);
    const raw = await readFile(abs, 'utf8');
    for (const check of PRIVATE_PATTERNS) {
      assert.doesNotMatch(raw, check.regex, `Leaked ${check.label} in ${rel}`);
    }
  }

  // .mcp.json
  const rootMcp = JSON.parse(await readFile(path.join(REPO_ROOT, '.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  assert.equal(rootMcp.mcpServers['eda-bench']?.command, 'node');
  assert.deepEqual(rootMcp.mcpServers['eda-bench']?.args, ['./dist/cli.js', 'mcp']);
  assert.equal(rootMcp.mcpServers['lceda-pro']?.command, 'lceda-pro');
  assert.deepEqual(rootMcp.mcpServers['lceda-pro']?.args, ['--mcp', 'stdio']);

  // .claude-plugin/plugin.json
  const claudePlugin = JSON.parse(
    await readFile(path.join(REPO_ROOT, '.claude-plugin/plugin.json'), 'utf8'),
  ) as { name: string; skills: string[]; mcpServers: string };
  assert.equal(claudePlugin.name, 'eda-bench');
  assert.ok(claudePlugin.skills.includes('./skills/eda-bench-verify'));
  assert.equal(claudePlugin.mcpServers, './.mcp.json');
  await assertRepoFileExists('./skills/eda-bench-verify/SKILL.md');
  await assertRepoFileExists(claudePlugin.mcpServers);

  // .claude-plugin/marketplace.json
  const claudeMarketplace = JSON.parse(
    await readFile(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'),
  ) as {
    name: string;
    plugins: Array<{ name: string; skills: string[]; mcpServers: string }>;
  };
  const listed = claudeMarketplace.plugins.find((p) => p.name === 'eda-bench');
  assert.ok(listed, 'Expected eda-bench entry in .claude-plugin/marketplace.json');
  assert.ok(listed.skills.includes('./skills/eda-bench-verify'));
  assert.equal(listed.mcpServers, './.mcp.json');

  // .codex-plugin/plugin.json
  const codexPlugin = JSON.parse(
    await readFile(path.join(REPO_ROOT, '.codex-plugin/plugin.json'), 'utf8'),
  ) as { name: string; skills: string; mcpServers: string };
  assert.equal(codexPlugin.name, 'eda-bench');
  assert.equal(codexPlugin.skills, './skills/eda-bench-verify');
  assert.equal(codexPlugin.mcpServers, './.mcp.json');
  await assertRepoFileExists(`${codexPlugin.skills}/SKILL.md`);
  await assertRepoFileExists(codexPlugin.mcpServers);

  // .cursor/mcp.json & .cursor/rules/eda-bench.mdc
  const cursorMcp = JSON.parse(await readFile(path.join(REPO_ROOT, '.cursor/mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  assert.deepEqual(cursorMcp.mcpServers['eda-bench'], { command: 'node', args: ['./dist/cli.js', 'mcp'] });
  assert.deepEqual(cursorMcp.mcpServers['lceda-pro'], { command: 'lceda-pro', args: ['--mcp', 'stdio'] });

  const cursorRule = await readFile(path.join(REPO_ROOT, '.cursor/rules/eda-bench.mdc'), 'utf8');
  assert.ok(cursorRule.includes('eda_verify_board'));
  assert.ok(cursorRule.includes('eda_audit_project'));
  assert.ok(cursorRule.includes('skills/eda-bench-verify/SKILL.md'));

  // .opencode/opencode.json
  const openCode = JSON.parse(await readFile(path.join(REPO_ROOT, '.opencode/opencode.json'), 'utf8')) as {
    instructions: string[];
    mcp: Record<string, { type: string; command: string[]; enabled: boolean }>;
  };
  assert.ok(openCode.instructions.includes('skills/eda-bench-verify/SKILL.md'));
  for (const instr of openCode.instructions) {
    await assertRepoFileExists(instr);
  }
  assert.deepEqual(openCode.mcp['eda-bench']?.command, ['node', './dist/cli.js', 'mcp']);
  assert.deepEqual(openCode.mcp['lceda-pro']?.command, ['lceda-pro', '--mcp', 'stdio']);
});

test('Track D: SUPPORTED_AGENT_TARGETS and buildAgentMcpConfig() wire Dual-MCP cleanly across all agents', async () => {
  const ids = SUPPORTED_AGENT_TARGETS.map((t) => t.id);
  assert.deepEqual(ids, ['claude-code', 'codex', 'cursor', 'opencode', 'antigravity']);
  for (const target of SUPPORTED_AGENT_TARGETS) {
    assert.ok(target.configPaths.project.length > 0);
    assert.ok(target.configPaths.user.length > 0);
    assert.ok(target.installCommands.length > 0);
    for (const mf of target.manifestPaths) {
      await assertRepoFileExists(mf);
    }
  }

  const cfg = buildAgentMcpConfig('/opt/eda-bench/');
  assert.equal(cfg.repoRoot, '/opt/eda-bench');
  assert.equal(cfg.cliEntryPath, '/opt/eda-bench/dist/cli.js');
  assert.deepEqual(cfg.claudeCode.mcpServers['eda-bench'], {
    command: 'node',
    args: ['/opt/eda-bench/dist/cli.js', 'mcp'],
  });
  assert.deepEqual(cfg.claudeCode.mcpServers['lceda-pro'], {
    command: 'lceda-pro',
    args: ['--mcp', 'stdio'],
  });
  assert.deepEqual(cfg.cursor.mcpServers, cfg.claudeCode.mcpServers);
  assert.deepEqual(cfg.codex.mcpServers, cfg.claudeCode.mcpServers);
  assert.ok(cfg.codex.configToml.includes('[mcp_servers.eda-bench]'));
  assert.ok(cfg.codex.configToml.includes('[mcp_servers.lceda-pro]'));
  assert.deepEqual(cfg.opencode.mcp['eda-bench'].command, ['node', '/opt/eda-bench/dist/cli.js', 'mcp']);
  assert.deepEqual(cfg.opencode.mcp['lceda-pro'].command, ['lceda-pro', '--mcp', 'stdio']);
  assert.deepEqual(cfg.opencode.instructions, ['/opt/eda-bench/skills/eda-bench-verify/SKILL.md']);
});

test('Track D: buildEasyedaViewerLinks() covers all 7 real fixtures with GitHub + official easyeda-viewer links', async () => {
  const fixtureEntries = (await readdir(path.join(REPO_ROOT, 'fixtures'), { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  assert.equal(fixtureEntries.length, 7, 'Expected 7 real fixture directories under fixtures/');

  const discoveredBoards: FixtureBoardInput[] = [];
  for (const fixtureName of fixtureEntries) {
    const files = await readdir(path.join(REPO_ROOT, 'fixtures', fixtureName));
    const eprj3 = files.find((f) => f.endsWith('.eprj3'));
    assert.ok(eprj3, `Expected .eprj3 file in fixtures/${fixtureName}`);
    const known = BENCHMARK_FIXTURE_BOARDS.find((b) => b.fixtureName === fixtureName);
    assert.ok(known, `Expected ${fixtureName} in BENCHMARK_FIXTURE_BOARDS`);
    assert.equal(known.eprj3Filename, eprj3);
    discoveredBoards.push(known);
  }

  const bundle = buildEasyedaViewerLinks(discoveredBoards);
  assert.equal(bundle.boards.length, 7);
  assert.equal(bundle.viewerReleaseUrl, EASYEDA_VIEWER_RELEASE_URL);
  assert.ok(bundle.offlineGuide.zh.length >= 2);
  assert.ok(bundle.offlineGuide.en.length >= 2);

  for (const link of bundle.boards) {
    assert.equal(
      link.githubTreeUrl,
      `https://github.com/LeoLin990405/lceda-eda-bench/tree/main/fixtures/${link.fixtureName}`,
    );
    assert.equal(link.viewerReleaseUrl, 'https://github.com/easyeda/easyeda-viewer/releases/latest');
    assert.ok(link.githubRawEprj3Url.endsWith(`/${link.eprj3Filename}`));
    assert.doesNotMatch(link.githubTreeUrl, /cdn\.|jsdelivr|unpkg|cdnjs/i);
    assert.doesNotMatch(link.githubRawEprj3Url, /cdn\.|jsdelivr|unpkg|cdnjs/i);
    assert.ok(link.offlineInstructions.zh.includes(link.fixtureName));
    assert.ok(link.offlineInstructions.en.includes(link.fixtureName));
    await assertRepoFileExists(link.repoRelativePath);
  }
});

test('Track D: install-agent-kit.mjs --target all --dry-run --print-json emits valid JSON with exit 0 and --apply merges cleanly in temp HOME', async () => {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'install-agent-kit.mjs');
  const { stdout } = await execFileAsync(process.execPath, [
    scriptPath,
    '--target',
    'all',
    '--dry-run',
    '--print-json',
  ]);
  const preview = JSON.parse(stdout) as {
    ok: boolean;
    mode: string;
    repoRoot: string;
    targets: Array<{ target: string; action: string; configPath: string }>;
  };
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'dry-run');
  assert.equal(preview.repoRoot, REPO_ROOT);
  const expectedCliTargets = SUPPORTED_AGENT_TARGETS.map((t) => t.cliTarget);
  assert.deepEqual(expectedCliTargets, ['claude', 'codex', 'cursor', 'opencode', 'antigravity']);
  assert.deepEqual(
    preview.targets.map((t) => t.target),
    expectedCliTargets,
  );
  assert.ok(preview.targets.every((t) => t.action === 'preview'));

  // Exercise --apply against an isolated temporary HOME directory (never touches real $HOME)
  const fakeHome = await mkdtemp(path.join(os.tmpdir(), 'eda-agent-kit-home-'));
  try {
    await writeFile(
      path.join(fakeHome, '.claude.json'),
      JSON.stringify({ mcpServers: { 'existing-tool': { command: 'echo', args: ['hi'] } } }, null, 2),
      'utf8',
    );
    const appliedRes = await execFileAsync(process.execPath, [
      scriptPath,
      '--target',
      'all',
      '--apply',
      '--home',
      fakeHome,
      '--print-json',
    ]);
    const applied = JSON.parse(appliedRes.stdout) as {
      ok: boolean;
      mode: string;
      targets: Array<{ target: string; action: string }>;
    };
    assert.equal(applied.ok, true);
    assert.equal(applied.mode, 'apply');
    assert.deepEqual(
      applied.targets.map((t) => t.target),
      expectedCliTargets,
    );
    assert.ok(applied.targets.every((t) => t.action === 'applied'));

    const mergedClaude = JSON.parse(await readFile(path.join(fakeHome, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    assert.ok('existing-tool' in mergedClaude.mcpServers, 'Must preserve existing user MCP entries');
    assert.ok('eda-bench' in mergedClaude.mcpServers);
    assert.ok('lceda-pro' in mergedClaude.mcpServers);

    const codexToml = await readFile(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.ok(codexToml.includes('[mcp_servers.eda-bench]'));
    assert.ok(codexToml.includes('[mcp_servers.lceda-pro]'));

    // Re-run --apply to verify idempotent merges (no duplicated TOML blocks or instructions)
    await execFileAsync(process.execPath, [
      scriptPath,
      '--target',
      'all',
      '--apply',
      '--home',
      fakeHome,
      '--print-json',
    ]);
    const codexTomlTwice = await readFile(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.equal(codexTomlTwice, codexToml, 'Codex config.toml upsert must be idempotent');

    const openCodeJson = JSON.parse(
      await readFile(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), 'utf8'),
    ) as { instructions: string[]; mcp: Record<string, unknown> };
    assert.equal(openCodeJson.instructions.filter((s) => s.endsWith('SKILL.md')).length, 1);
    assert.ok('eda-bench' in openCodeJson.mcp);
    assert.ok('lceda-pro' in openCodeJson.mcp);

    const antigravityJson = JSON.parse(
      await readFile(path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8'),
    ) as { mcpServers: Record<string, unknown> };
    assert.ok('eda-bench' in antigravityJson.mcpServers);
    assert.ok('lceda-pro' in antigravityJson.mcpServers);

    await access(path.join(fakeHome, '.claude', 'skills', 'eda-bench-verify', 'SKILL.md'));
    await access(path.join(fakeHome, '.codex', 'skills', 'eda-bench-verify', 'SKILL.md'));
    await access(path.join(fakeHome, '.gemini', 'config', 'skills', 'eda-bench-verify', 'SKILL.md'));
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }
});

test('Wave 2B: pure skill-ab-parser, Portal v9 (easyeda-viewer + Skill A/B + Agent Kit), and Studio v4.4 compile & render cleanly', async () => {
  const parserSrc = await readFile(path.join(REPO_ROOT, 'src', 'eval', 'skill-ab-parser.ts'), 'utf8');
  assert.ok(parserSrc.split('\n').length <= 140, 'src/eval/skill-ab-parser.ts must stay <= 140 LOC');
  assert.equal(parseSkillAbJson(null), null);
  assert.equal(parseSkillAbJson('{bad json'), null);

  const sampleAb = {
    schemaVersion: 'eda-bench.skill-ab/v1',
    generatedAt: '2026-12-31T12:00:00Z',
    agentId: 'codex',
    taskOrBoard: 'T3-i2c-bad-pullup',
    cliVersion: '4.1.148.7025a4ca',
    skillMeta: { name: 'eda-bench-verify', path: 'skills/eda-bench-verify/SKILL.md' },
    baseline: { arm: 'baseline', verdict: 'FAIL', score: 45, durationMs: 12400 },
    withSkill: { arm: 'with-skill', verdict: 'PASS', score: 100, durationMs: 11200 },
    comparison: {
      verdict: 'SKILL_IMPROVED',
      scoreDelta: 55,
      durationDeltaMs: -1200,
      layersFixed: ['L4_TOPOLOGY_BOM'],
      layersRegressed: [],
      findingsResolved: ['L4_SIM_I2C'],
      findingsIntroduced: [],
      summary: 'With-Skill resolved I2C pull-up fault (+55 score).',
    },
    suggestions: [
      {
        ruleId: 'SKILL-RULE-L4-SIM-I2C',
        code: 'L4_SIM_I2C',
        matchedCodes: ['L4_SIM_I2C'],
        layer: 'L4_TOPOLOGY_BOM',
        title: 'I2C Pull-Up Compliance',
        ruleMarkdown: 'Size I2C pull-ups between 2.2k and 4.7k for 400kHz.',
        evidenceCount: 2,
        sampleMessages: ['t_r exceeded 300ns'],
        locations: ['R1'],
        taskIds: ['T3-i2c-bad-pullup'],
      },
    ],
  };

  const parsedAb = parseSkillAbJson(JSON.stringify(sampleAb));
  assert.ok(parsedAb);
  assert.equal(parsedAb.comparison.verdict, 'SKILL_IMPROVED');
  assert.equal(parsedAb.baseline.score, 45);
  assert.equal(parsedAb.withSkill.score, 100);
  assert.equal(parsedAb.suggestions.length, 1);

  // Portal v9 tasks.html (zh + en) includes easyeda-viewer & all 7 boards
  for (const lang of ['zh', 'en'] as const) {
    const tasksHtml = renderTaskCatalogHtml(TASK_REGISTRY, lang);
    assert.ok(tasksHtml.includes('id="easyedaViewerBar"'));
    assert.ok(tasksHtml.includes(EASYEDA_VIEWER_RELEASE_URL));
    for (const b of BENCHMARK_FIXTURE_BOARDS) {
      assert.ok(tasksHtml.includes(b.fixtureName), `tasks.html (${lang}) missing ${b.fixtureName}`);
    }

    const calHtml = renderCalibrationPortalHtml(
      [],
      TASK_REGISTRY,
      Object.values(VENDOR_PRESETS),
      [],
      null,
      lang,
      null,
      parsedAb,
    );
    assert.ok(calHtml.includes('id="skillAbSection"'));
    assert.ok(calHtml.includes('SKILL_IMPROVED'));
    assert.ok(calHtml.includes('id="agentKitSection"'));
    assert.ok(calHtml.includes('docs/JUDGES_GUIDE.md'));
    assert.ok(calHtml.includes('data-wf="skill-kit"'));
    assert.ok(calHtml.includes('install-agent-kit.mjs'));
    if (lang === 'en') {
      const skillStart = calHtml.indexOf('id="skillAbSection"');
      const agentEnd = calHtml.indexOf('</section>', calHtml.indexOf('id="agentKitSection"'));
      const slice = calHtml.slice(skillStart, agentEnd);
      assert.ok(!slice.includes('：'), 'EN Skill A/B and Agent Kit cards must use ASCII colons, not full-width ：');
    }
  }
  assert.ok(PORTAL_BASE_CSS.includes('section.card[id] { scroll-margin-top: 76px; }'));

  // Studio v4.4 HTML + JS vm compilation + folded Power Tree & Fab Sign-Off + Skill dropdown
  const studioHtml = renderStudioHtml();
  assert.ok(studioHtml.includes('id="kbSkillSelect"'));
  assert.ok(studioHtml.includes('id="kbPowerTreeBox" class="kb-history-box kb-info-box hidden"'));
  assert.ok(studioHtml.includes('id="kbFabSignOffBox" class="kb-history-box kb-info-box hidden"'));
  assert.ok(STUDIO_CSS.includes('.kb-info-box { padding: 10px 12px; overflow-x: hidden; }'));
  assert.ok(STUDIO_CSS.includes('.kb-signoff-list'));
  assert.ok(STUDIO_CSS.includes('.kb-signoff-desc'));
  assert.doesNotThrow(() => new vm.Script(STUDIO_APP_JS), 'STUDIO_APP_JS must compile cleanly');

  const extras = extractOptionalAuditExtras({
    powerTree: {
      asciiTree: 'VBUS (5.0V) -> U1 AMS1117-3.3 -> VDD_3V3 (3.3V)',
      nodes: [{ designator: 'U1', partName: 'AMS1117-3.3', topology: 'ldo', inputRail: 'VBUS', outputRail: 'VDD_3V3', estimatedTjC: 52.4 }],
      rcSimResults: [{ id: 'RC1', calculatedCutoffHz: 1591.5, simulatedCutoffHz: 1591.2, engine: 'ngspice', errorPct: 0.02, passed: true }],
    },
    fabSignOff: {
      profile: 'strict',
      passed: true,
      jlcFreeProtoEligible: true,
      slotHoleCount: 0,
      dnpLeakedInPnp: [],
      findings: [],
      humanSignOffItems: [{ id: 'HS-1', category: 'thermal', designators: ['U1'], reason: 'SOT-223 tab', requiredAction: 'Check stencil' }],
      checklist: [{ item: 'DNP isolation', status: 'PASS', detail: '0 leaked' }],
    },
  });
  assert.ok(extras.powerTree?.asciiTree.includes('AMS1117-3.3'));
  assert.equal(extras.powerTree?.rcSimResults[0]?.engine, 'ngspice');
  assert.equal(extras.fabSignOff?.profile, 'strict');
  assert.equal(extras.fabSignOff?.humanSignOffItems.length, 1);

  // Regression test: sibling fixture dirs under fixtures/ NEVER cross-contaminate Studio workspaces
  const tmpRuns = await mkdtemp(path.join(os.tmpdir(), 'eda-ws-sibling-'));
  try {
    const i2cDir = path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb');
    const ldoDir = path.join(REPO_ROOT, 'fixtures', 'board-ldo-3v3-power');
    const ldoFile = path.join(ldoDir, 'LDO_3V3_Power_Module.eprj3');
    const now = new Date().toISOString();

    await saveWorkspace(tmpRuns, {
      id: 'ws-board-board-i2c-routed-pcb',
      name: 'I2C_Sensor_Bus_Hub',
      subtitle: 'Sibling dir stored without .eprj3 suffix',
      kind: 'eprj3',
      eprj3Path: i2cDir,
      hasPcb: true,
      createdAt: now,
      updatedAt: now,
      truth: { bom: [] },
      photos: [],
    });
    await saveWorkspace(tmpRuns, {
      id: 'ws-board-ldo-3v3-power-module',
      name: 'LDO_3V3_Power_Module',
      subtitle: 'Target LDO workspace',
      kind: 'eprj3',
      eprj3Path: ldoFile,
      hasPcb: true,
      createdAt: now,
      updatedAt: now,
      truth: { bom: [] },
      photos: [],
    });

    const synced = await syncVerifyBoardToStudioWorkspace(tmpRuns, {
      boardName: 'LDO_3V3_Power_Module',
      projectPath: ldoDir,
      expectedBom: [],
      designAuditDetail: {
        resolvedProjectPath: ldoFile,
        verdict: 'PASS',
        score: 100,
        componentCount: 11,
        netCount: 6,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
        powerTree: extras.powerTree,
        fabSignOff: extras.fabSignOff,
      },
    });
    assert.equal(synced.workspaceId, 'ws-board-ldo-3v3-power-module');

    const i2cAfter = await loadWorkspace(tmpRuns, 'ws-board-board-i2c-routed-pcb');
    const ldoAfter = await loadWorkspace(tmpRuns, 'ws-board-ldo-3v3-power-module');
    assert.equal(i2cAfter?.latestAudit, undefined, 'Sibling I2C workspace must NEVER be overwritten by LDO sync');
    assert.equal(ldoAfter?.latestAudit?.score, 100);
    assert.equal(ldoAfter?.latestAudit?.fabSignOff?.profile, 'strict');
    assert.ok(ldoAfter?.latestAudit?.powerTree?.asciiTree.includes('AMS1117-3.3'));
  } finally {
    await rm(tmpRuns, { recursive: true, force: true });
  }
});
