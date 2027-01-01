/**
 * Pure Multi-Agent Native Plugin Distribution Kit & Official EasyEDA Viewer
 * Integration Helper. Zero I/O — strictly obeys INV-SDD-1.
 */

export type AgentTargetId = 'claude-code' | 'codex' | 'cursor' | 'opencode' | 'antigravity';
export type AgentCliTarget = 'claude' | 'codex' | 'cursor' | 'opencode' | 'antigravity';

export interface AgentTargetDescriptor {
  id: AgentTargetId;
  cliTarget: AgentCliTarget;
  displayName: string;
  configPaths: { project: string; user: string };
  manifestPaths: readonly string[];
  installCommands: readonly string[];
  skillPath: string;
  supportsDualMcp: boolean;
}

export interface StdioMcpServerEntry {
  command: string;
  args: string[];
}

export interface StandardMcpConfig {
  mcpServers: {
    'eda-bench': StdioMcpServerEntry;
    'lceda-pro': StdioMcpServerEntry;
  };
}

export interface CodexMcpConfig extends StandardMcpConfig {
  configToml: string;
}

export interface OpenCodeMcpConfig {
  $schema: string;
  instructions: string[];
  mcp: {
    'eda-bench': { type: 'local'; command: string[]; enabled: boolean };
    'lceda-pro': { type: 'local'; command: string[]; enabled: boolean };
  };
}

export interface AgentMcpConfigBundle {
  repoRoot: string;
  cliEntryPath: string;
  skillFilePath: string;
  claudeCode: StandardMcpConfig;
  codex: CodexMcpConfig;
  cursor: StandardMcpConfig;
  opencode: OpenCodeMcpConfig;
  antigravity: StandardMcpConfig;
}

export interface FixtureBoardInput {
  fixtureName: string;
  eprj3Filename: string;
  title: string;
  layers: string;
}

export interface EasyedaViewerBoardLink extends FixtureBoardInput {
  repoRelativePath: string;
  githubTreeUrl: string;
  githubRawEprj3Url: string;
  viewerRepoUrl: string;
  viewerReleaseUrl: string;
  offlineInstructions: { zh: string; en: string };
}

export interface EasyedaViewerLinksBundle {
  repoBaseUrl: string;
  viewerRepoUrl: string;
  viewerReleaseUrl: string;
  offlineGuide: { zh: string[]; en: string[] };
  boards: EasyedaViewerBoardLink[];
}

export const EDA_BENCH_REPO_URL = 'https://github.com/LeoLin990405/lceda-eda-bench';
export const EASYEDA_VIEWER_REPO_URL = 'https://github.com/easyeda/easyeda-viewer';
export const EASYEDA_VIEWER_RELEASE_URL = 'https://github.com/easyeda/easyeda-viewer/releases/latest';
const SKILL_REL = 'skills/eda-bench-verify/SKILL.md';

export const BENCHMARK_FIXTURE_BOARDS: readonly FixtureBoardInput[] = [
  { fixtureName: 'board-555-typec', eprj3Filename: 'Warmup_555_Breathing_LED.eprj3', title: '555 Type-C Breathing LED', layers: '2-layer' },
  { fixtureName: 'board-ldo-3v3-power', eprj3Filename: 'LDO_3V3_Power_Module.eprj3', title: 'AMS1117 3.3V LDO Power Module', layers: '2-layer' },
  { fixtureName: 'board-i2c-sensor-bus', eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3', title: '3.3V I2C Sensor Bus Hub', layers: '2-layer' },
  { fixtureName: 'board-i2c-routed-pcb', eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3', title: 'Routed I2C Sensor Bus PCB', layers: '2-layer' },
  { fixtureName: 'board-multisheet-sensor-node', eprj3Filename: 'MultiSheet_Sensor_Node.eprj3', title: 'Multi-Sheet Hierarchical Sensor Node', layers: '2-layer' },
  { fixtureName: 'board-usb-power-sensor-pcb', eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3', title: 'Industrial USB-C Power & Sensor PCB', layers: '2-layer' },
  { fixtureName: 'board-4layer-usb-sensor-hub', eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3', title: '4-Layer USB Sensor Hub (JLC04161H-7628)', layers: '4-layer' },
];

function mkTarget(
  id: AgentTargetId,
  cliTarget: AgentTargetDescriptor['cliTarget'],
  displayName: string,
  project: string,
  user: string,
  manifestPaths: readonly string[],
): AgentTargetDescriptor {
  return {
    id,
    cliTarget,
    displayName,
    configPaths: { project, user },
    manifestPaths,
    installCommands: [
      `node scripts/install-agent-kit.mjs --target ${cliTarget} --dry-run`,
      `node scripts/install-agent-kit.mjs --target ${cliTarget} --apply`,
    ],
    skillPath: SKILL_REL,
    supportsDualMcp: true,
  };
}

export const SUPPORTED_AGENT_TARGETS: readonly AgentTargetDescriptor[] = [
  mkTarget('claude-code', 'claude', 'Claude Code', '.mcp.json', '~/.claude.json', [
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.mcp.json',
    SKILL_REL,
  ]),
  mkTarget('codex', 'codex', 'Codex CLI', '.codex-plugin/plugin.json', '~/.codex/config.toml', [
    '.codex-plugin/plugin.json',
    '.mcp.json',
    SKILL_REL,
  ]),
  mkTarget('cursor', 'cursor', 'Cursor', '.cursor/mcp.json', '~/.cursor/mcp.json', [
    '.cursor/mcp.json',
    '.cursor/rules/eda-bench.mdc',
    SKILL_REL,
  ]),
  mkTarget('opencode', 'opencode', 'OpenCode', '.opencode/opencode.json', '~/.config/opencode/opencode.json', [
    '.opencode/opencode.json',
    SKILL_REL,
  ]),
  mkTarget('antigravity', 'antigravity', 'Antigravity', '.mcp.json', '~/.gemini/antigravity/mcp_config.json', [
    '.mcp.json',
    SKILL_REL,
  ]),
];

export const ALL_AGENT_CLI_TARGETS: readonly AgentCliTarget[] = SUPPORTED_AGENT_TARGETS.map((t) => t.cliTarget);

/**
 * Resolves `--target` specifications (`all`, single target, `claude-code` alias, or
 * comma-separated lists) against `SUPPORTED_AGENT_TARGETS` with deterministic deduplication.
 */
export function resolveAgentInstallTargets(rawTarget: string): AgentCliTarget[] {
  const aliasMap = new Map<string, AgentCliTarget>();
  for (const desc of SUPPORTED_AGENT_TARGETS) {
    aliasMap.set(desc.cliTarget, desc.cliTarget);
    aliasMap.set(desc.id, desc.cliTarget);
  }
  const tokens = rawTarget
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error(`Invalid --target "${rawTarget}". Expected one of: ${ALL_AGENT_CLI_TARGETS.join('|')}|all`);
  }
  const out: AgentCliTarget[] = [];
  const seen = new Set<AgentCliTarget>();
  const add = (cliTarget: AgentCliTarget): void => {
    if (!seen.has(cliTarget)) {
      seen.add(cliTarget);
      out.push(cliTarget);
    }
  };
  for (const token of tokens) {
    if (token === 'all') {
      for (const t of ALL_AGENT_CLI_TARGETS) add(t);
      continue;
    }
    const resolved = aliasMap.get(token);
    if (!resolved) {
      throw new Error(`Invalid --target "${rawTarget}". Expected one of: ${ALL_AGENT_CLI_TARGETS.join('|')}|all`);
    }
    add(resolved);
  }
  return out;
}

function joinPortablePath(root: string, segments: readonly string[]): string {
  const cleanRoot = root.trim().replace(/[\\/]+$/, '') || '.';
  const sep = cleanRoot.includes('\\') && !cleanRoot.includes('/') ? '\\' : '/';
  return [cleanRoot, ...segments].join(sep);
}

/** Generates Dual-MCP configs for Claude Code, Codex, Cursor, OpenCode & Antigravity. */
export function buildAgentMcpConfig(repoRootAbs: string): AgentMcpConfigBundle {
  const repoRoot = repoRootAbs.trim().replace(/[\\/]+$/, '') || '.';
  const cliEntryPath = joinPortablePath(repoRoot, ['dist', 'cli.js']);
  const skillFilePath = joinPortablePath(repoRoot, ['skills', 'eda-bench-verify', 'SKILL.md']);
  const makeStd = (): StandardMcpConfig => ({
    mcpServers: {
      'eda-bench': { command: 'node', args: [cliEntryPath, 'mcp'] },
      'lceda-pro': { command: 'lceda-pro', args: ['--mcp', 'stdio'] },
    },
  });
  const configToml = [
    '[mcp_servers.eda-bench]',
    'command = "node"',
    `args = [${JSON.stringify(cliEntryPath)}, "mcp"]`,
    '',
    '[mcp_servers.lceda-pro]',
    'command = "lceda-pro"',
    'args = ["--mcp", "stdio"]',
  ].join('\n');

  return {
    repoRoot,
    cliEntryPath,
    skillFilePath,
    claudeCode: makeStd(),
    codex: { ...makeStd(), configToml },
    cursor: makeStd(),
    opencode: {
      $schema: 'https://opencode.ai/config.json',
      instructions: [skillFilePath],
      mcp: {
        'eda-bench': { type: 'local', command: ['node', cliEntryPath, 'mcp'], enabled: true },
        'lceda-pro': { type: 'local', command: ['lceda-pro', '--mcp', 'stdio'], enabled: true },
      },
    },
    antigravity: makeStd(),
  };
}

/** Builds GitHub + official `easyeda/easyeda-viewer` offline links (zero external CDNs). */
export function buildEasyedaViewerLinks(
  fixtureBoards: ReadonlyArray<FixtureBoardInput>,
): EasyedaViewerLinksBundle {
  const boards: EasyedaViewerBoardLink[] = fixtureBoards.map((board) => {
    const cleanFixture = board.fixtureName.trim().replace(/^\/+|\/+$/g, '');
    const cleanFile = board.eprj3Filename.trim().replace(/^\/+/, '');
    const repoRelativePath = `fixtures/${cleanFixture}/${cleanFile}`;
    const encFixture = encodeURIComponent(cleanFixture);
    const encFile = encodeURIComponent(cleanFile);
    return {
      fixtureName: cleanFixture,
      eprj3Filename: cleanFile,
      title: board.title.trim(),
      layers: board.layers.trim(),
      repoRelativePath,
      githubTreeUrl: `${EDA_BENCH_REPO_URL}/tree/main/fixtures/${encFixture}`,
      githubRawEprj3Url: `https://raw.githubusercontent.com/LeoLin990405/lceda-eda-bench/main/fixtures/${encFixture}/${encFile}`,
      viewerRepoUrl: EASYEDA_VIEWER_REPO_URL,
      viewerReleaseUrl: EASYEDA_VIEWER_RELEASE_URL,
      offlineInstructions: {
        zh: `1) 从官方 Release (${EASYEDA_VIEWER_RELEASE_URL}) 安装 easyeda-viewer；2) 克隆仓库后直接将 fixtures/${cleanFixture} 或 ${repoRelativePath} 拖入 easyeda-viewer 离线查看原理图与 PCB（无第三方 CDN 依赖）；3) 运行 node dist/cli.js audit fixtures/${cleanFixture} --include-pcb 执行五层确定性审计。`,
        en: `1) Install official easyeda-viewer from ${EASYEDA_VIEWER_RELEASE_URL}; 2) Clone this repo and drag-and-drop fixtures/${cleanFixture} or ${repoRelativePath} into easyeda-viewer for offline schematic/PCB inspection (zero CDN assumptions); 3) Run node dist/cli.js audit fixtures/${cleanFixture} --include-pcb for 5-layer deterministic verification.`,
      },
    };
  });

  return {
    repoBaseUrl: EDA_BENCH_REPO_URL,
    viewerRepoUrl: EASYEDA_VIEWER_REPO_URL,
    viewerReleaseUrl: EASYEDA_VIEWER_RELEASE_URL,
    offlineGuide: {
      zh: [
        `下载官方开源 easyeda-viewer：${EASYEDA_VIEWER_RELEASE_URL}`,
        '本地克隆仓库后，直接将 fixtures/<board-dir>/ 文件夹或 .eprj3 文件拖入 Viewer 窗口即可离线查看（零第三方 CDN 依赖）。',
        '配合嘉立创 EDA 专业版 (lceda-pro) 与 EDA-Bench MCP (eda_verify_board) 可完成闭环编辑与五层确定性裁判。',
      ],
      en: [
        `Download official open-source easyeda-viewer: ${EASYEDA_VIEWER_RELEASE_URL}`,
        'Clone locally and drag-and-drop any fixtures/<board-dir>/ folder or .eprj3 file into the viewer window for offline inspection with zero external CDN assumptions.',
        'Pair with JLCEDA Pro (lceda-pro) and EDA-Bench MCP (eda_verify_board) for closed-loop editing and 5-layer deterministic verification.',
      ],
    },
    boards,
  };
}
