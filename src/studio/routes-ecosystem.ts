import path from 'node:path';
import { buildDualMcpConfigs } from '../core/dual-mcp.js';
import { MCP_PROMPTS, MCP_RESOURCES } from '../mcp/resources-prompts.js';
import { MCP_TOOLS } from '../mcp/tools.js';

export interface EcosystemMcpCapabilities {
  protocol: string;
  serverName: string;
  serverVersion: string;
  counts: {
    tools: number;
    resources: number;
    prompts: number;
  };
  tools: Array<{ name: string; description: string }>;
  resources: Array<{ uri: string; name: string; description: string; mimeType: string }>;
  prompts: Array<{
    name: string;
    description: string;
    arguments: Array<{ name: string; description: string; required?: boolean }>;
  }>;
}

export interface EcosystemIntegrationKit {
  repoRoot: string;
  cliEntryPath: string;
  skillPath: string;
  mcpConfigJson: string;
  dualMcpConfigJson: string;
  dualMcpCommand: string;
  extensionBuildCommand: string;
  extensionInstallCommand: string;
  extensionDownloadPath: string;
  mcpCapabilities: EcosystemMcpCapabilities;
  githubActionYaml: string;
  byoAgentCommand: string;
  quickstartCommand: string;
  auditCommand: string;
  watchCommand: string;
  searchLibCommand: string;
  exportMfgCommand: string;
  verifyBomCommand: string;
  verifyBoardCommand: string;
  inspectPhotoCommand: string;
  diffJudgeCommand: string;
  skillInstallCommand: string;
  personas: Array<{
    id: string;
    title: string;
    who: string;
    actionTab: string;
    summary: string;
  }>;
}

/**
 * Generates ready-to-copy, machine-specific integration snippets so any external user
 * (hardware engineer, Claude Code/Cursor user, CI maintainer, or judge) can adopt
 * EDA-Bench in under 30 seconds without hunting through docs.
 */
export function buildEcosystemIntegrationKit(repoRoot: string): EcosystemIntegrationKit {
  const absRoot = path.resolve(repoRoot);
  const cliEntryPath = path.join(absRoot, 'dist', 'cli.js');
  const skillPath = path.join(absRoot, 'skills', 'eda-bench-verify', 'SKILL.md');

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'eda-bench': {
          command: 'node',
          args: [cliEntryPath, 'mcp'],
        },
      },
    },
    null,
    2,
  );

  const githubActionYaml = [
    'name: Hardware PR Gate (EDA-Bench)',
    'on: [pull_request]',
    'jobs:',
    '  eda-pr-diff:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    '          fetch-depth: 0',
    '      - uses: LeoLin990405/lceda-eda-bench@main',
    '        with:',
    '          mode: diff-judge',
    '          base-project: ./hardware/MyBoard.eprj3',
    '          head-project: ./hardware/MyBoard.eprj3',
    '          include-pcb: "true"',
    '          immutable-designators: "U1,J1"',
  ].join('\n');

  const dualBundle = buildDualMcpConfigs({ edaBenchEntryPath: cliEntryPath });
  const dualMcpConfigJson = dualBundle.mcpServersJson;
  const dualMcpCommand = `node "${cliEntryPath}" dual-mcp --verify`;
  const extensionBuildCommand = `node "${cliEntryPath}" extension build --out runs/extension`;
  const extensionInstallCommand = `node "${cliEntryPath}" extension install --out runs/extension`;
  const extensionDownloadPath = '/api/extension/download';
  const byoAgentCommand = `node "${cliEntryPath}" run-byo --agent-name "MyHardwareSkill" --task T10-4L-ref-plane-split-crossing --cmd "your-agent --project {{project}} --prompt {{prompt}}"`;
  const quickstartCommand = `node "${cliEntryPath}" quickstart --out runs/quickstart`;
  const auditCommand = `node "${cliEntryPath}" audit fixtures/board-4layer-usb-sensor-hub --include-pcb --verify-lcsc --out runs/audit-4layer`;
  const watchCommand = `node "${cliEntryPath}" watch --include-pcb --out runs/live-watch`;
  const searchLibCommand = `node "${cliEntryPath}" search-lib "4.7k 0603 basic" --limit 5`;
  const exportMfgCommand = `node "${cliEntryPath}" export-mfg --project fixtures/board-4layer-usb-sensor-hub --out runs/mfg-pack`;
  const verifyBomCommand = `node "${cliEntryPath}" verify-bom --project fixtures/board-4layer-usb-sensor-hub --out runs/verify-bom`;
  const verifyBoardCommand = `node "${cliEntryPath}" verify-board --project fixtures/board-4layer-usb-sensor-hub --include-pcb --verify-lcsc --out runs/verify-board`;
  const inspectPhotoCommand = `node "${cliEntryPath}" inspect-photo --photo <board-dslr.jpg> --contract xiaobao-rk3566 --vendor ollama --out runs/inspect-photo`;
  const diffJudgeCommand = `node "${cliEntryPath}" diff-judge --base <v1.eprj3> --head <v2.eprj3> --include-pcb --immutable U1,J1 --out runs/diff-pr`;
  const skillInstallCommand = `mkdir -p ~/.claude/skills && cp -R "${path.join(absRoot, 'skills', 'eda-bench-verify')}" ~/.claude/skills/eda-bench-verify`;

  const mcpCapabilities: EcosystemMcpCapabilities = {
    protocol: 'Model Context Protocol (@modelcontextprotocol/sdk)',
    serverName: 'eda-bench',
    serverVersion: '1.0.0-rc1',
    counts: {
      tools: MCP_TOOLS.length,
      resources: MCP_RESOURCES.length,
      prompts: MCP_PROMPTS.length,
    },
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
    resources: MCP_RESOURCES.map((r) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    })),
    prompts: MCP_PROMPTS.map((p) => ({
      name: p.name,
      description: p.description,
      arguments: p.arguments.map((a) => ({
        name: a.name,
        description: a.description,
        required: a.required,
      })),
    })),
  };

  return {
    repoRoot: absRoot,
    cliEntryPath,
    skillPath,
    mcpConfigJson,
    dualMcpConfigJson,
    dualMcpCommand,
    extensionBuildCommand,
    extensionInstallCommand,
    extensionDownloadPath,
    mcpCapabilities,
    githubActionYaml,
    byoAgentCommand,
    quickstartCommand,
    auditCommand,
    watchCommand,
    searchLibCommand,
    exportMfgCommand,
    verifyBomCommand,
    verifyBoardCommand,
    inspectPhotoCommand,
    diffJudgeCommand,
    skillInstallCommand,
    personas: [
      {
        id: 'engineer',
        title: '硬件工程师 / 学生（零命令行）',
        who: '手里有 .eprj3 工程或 Gerber 包',
        actionTab: 'audit',
        summary: '直接拖入 .zip，5 层体检 + 正反面实景图 + 立创商城实时库存查价 + 单文件审计证书。',
      },
      {
        id: 'pcba-aoi',
        title: '打板验收 / 开源开发板实拍玩家',
        who: '手里有单反拍的真实开发板照片（Pico 2 W / 小宝 NAS RK3566 / RK3568 等）',
        actionTab: 'vision',
        summary: '高清缩放 + 局部框选 ROI 切片防糊字 → 多模态读丝印并联动立创查料，或 4 点透视对齐设计稿卷帘核验。',
      },
      {
        id: 'agent-dev',
        title: 'AI 画板 Skill / Coding Agent 开发者',
        who: '使用 Claude Code / Cursor / Codex / Antigravity / OpenClaw',
        actionTab: 'ecosystem',
        summary: `一键复制本机 MCP JSON，挂上 ${MCP_TOOLS.length} 工具 + ${MCP_RESOURCES.length} 资源 + ${MCP_PROMPTS.length} Prompt 完整确定性裁判与 memfw 决策防误改账本，防止 AI 改 B 坏 A。`,
      },
      {
        id: 'reviewer',
        title: '团队 PR 审核 / 赛事评委',
        who: '对比两个版本或核查 16 厂商实测与三端校准',
        actionTab: 'diff',
        summary: '红绿可视化 PR 改版 Diff + 300/300 三端校准看板 + SHA-256 防篡改账本验签。',
      },
    ],
  };
}
