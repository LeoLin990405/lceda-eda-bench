/**
 * Pure declarative registry for native AI Agent CLIs (Claude Code, Codex CLI,
 * Cursor Agent, OpenCode, Gemini CLI). Zero I/O — obeys INV-SDD-1.
 *
 * Design philosophy: EDA-Bench never builds a proprietary toy agent; instead it
 * wraps the user's native Agent CLI inside an isolated hardware sandbox, feeds it
 * encapsulated EDA-Bench MCP/Skill prompts, and judges the outcome deterministically.
 */

export type NativeAgentId = 'claude' | 'codex' | 'cursor-agent' | 'opencode' | 'gemini';

export interface NativeAgentAdapter {
  id: NativeAgentId;
  displayName: string;
  command: string;
  versionArgs: string[];
  supportsMcpConfig: boolean;
  homepage: string;
  buildArgs: (opts: {
    prompt: string;
    mcpConfigPath?: string;
    maxTurns?: number;
  }) => string[];
}

export interface NativeAgentStatus {
  id: NativeAgentId;
  displayName: string;
  command: string;
  available: boolean;
  version?: string;
  supportsMcpConfig: boolean;
}

export const NATIVE_AGENT_ADAPTERS: readonly NativeAgentAdapter[] = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    supportsMcpConfig: true,
    homepage: 'https://docs.anthropic.com/en/docs/claude-code',
    buildArgs: ({ prompt, mcpConfigPath }) => {
      const args = ['-p', prompt, '--output-format', 'json'];
      if (mcpConfigPath) {
        args.push('--mcp-config', mcpConfigPath);
      }
      return args;
    },
  },
  {
    id: 'codex',
    displayName: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    homepage: 'https://github.com/openai/codex',
    buildArgs: ({ prompt }) => ['exec', '--json', prompt],
  },
  {
    id: 'cursor-agent',
    displayName: 'Cursor Agent',
    command: 'cursor-agent',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    homepage: 'https://cursor.com',
    buildArgs: ({ prompt }) => ['-p', '--output-format', 'json', prompt],
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    homepage: 'https://opencode.ai',
    buildArgs: ({ prompt }) => ['run', '--format', 'json', prompt],
  },
  {
    id: 'gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    homepage: 'https://github.com/google-gemini/gemini-cli',
    buildArgs: ({ prompt }) => ['-p', prompt, '--output-format', 'json'],
  },
];

export function getNativeAgentAdapter(id: string): NativeAgentAdapter | undefined {
  const clean = id.trim().toLowerCase();
  return NATIVE_AGENT_ADAPTERS.find((a) => a.id === clean);
}

export function buildNativeAgentInvocation(
  agentId: string,
  opts: { prompt: string; mcpConfigPath?: string; maxTurns?: number },
): { adapter: NativeAgentAdapter; command: string; args: string[] } {
  const adapter = getNativeAgentAdapter(agentId);
  if (!adapter) {
    throw new Error(`UNKNOWN_NATIVE_AGENT:${agentId}`);
  }
  return {
    adapter,
    command: adapter.command,
    args: adapter.buildArgs(opts),
  };
}

/**
 * Pure parser for first-line CLI `--version` output (strips ANSI escapes and extra whitespace).
 */
export function parseNativeAgentVersion(rawOutput: string): string {
  const clean = rawOutput
    .replace(/\u001B\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!clean) return 'installed';
  return clean.slice(0, 48);
}

/**
 * Builds the encapsulated `drop-and-run` prompt handed to a native Agent running inside
 * an isolated EDA-Bench sandbox copy of a board project or real-board photo contract.
 */
export function buildSandboxNativeAgentPrompt(opts: {
  boardName: string;
  sandboxEprj3Path?: string;
  photoPath?: string;
  contractId?: string;
  goal?: string;
  includePcb?: boolean;
}): string {
  const lines: string[] = [
    `You are operating inside an isolated EDA-Bench hardware sandbox for board: ${opts.boardName}.`,
    'Your workspace is a temporary sandbox copy — original user files are protected.',
  ];
  if (opts.goal && opts.goal.trim()) {
    lines.push(`User goal: ${opts.goal.trim()}`);
  }
  if (opts.sandboxEprj3Path) {
    lines.push(`Target JLCEDA Pro project inside sandbox: ${opts.sandboxEprj3Path}`);
    lines.push(
      'Instructions:',
      '1. Use EDA-Bench MCP tools (eda_verify_board / eda_audit_project / eda_check_decisions) if connected, or inspect the .eprj3 / .esch2 / .epcb2 files directly in this sandbox.',
      `2. Check schematic, PCB (${opts.includePcb !== false ? 'enabled' : 'optional'}), BOM LCSC parts, and design integrity. Fix any concrete defects you discover inside this sandbox without breaking valid nets or locked parts.`,
      '3. When you finish, EDA-Bench will independently run its deterministic 5-layer hardware judge (JLCEDA Pro CLI + @tracespace + NGspice + LCSC + SHA-256 ledger) on this sandbox and display the verified verdict in Studio.',
      '4. End with a concise 3-5 line summary of what you verified or fixed.',
    );
  } else {
    lines.push(
      `Target real-board contract: ${opts.contractId ?? opts.boardName}${opts.photoPath ? ` (photo: ${opts.photoPath})` : ''}`,
      'Instructions:',
      '1. Use EDA-Bench MCP tools (eda_reconcile_photo / eda_verify_board) to reconcile observed board components against expected BOM and LCSC truth.',
      '2. Mark unreadable fine-pitch markings honestly as UNVERIFIED rather than guessing.',
      '3. End with a concise 3-5 line summary of findings and procurement/assembly risks.',
    );
  }
  return lines.join('\n');
}
