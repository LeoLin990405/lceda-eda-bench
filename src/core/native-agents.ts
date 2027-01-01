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
  supportsMaxTurns: boolean;
  homepage: string;
  buildArgs: (opts: {
    prompt: string;
    mcpConfigPath?: string;
    maxTurns?: number;
  }) => string[];
}

export interface NativeAgentInvocation {
  adapter: NativeAgentAdapter;
  command: string;
  args: string[];
  warnings?: string[];
}

export interface NativeAgentStatus {
  id: NativeAgentId;
  displayName: string;
  command: string;
  available: boolean;
  version?: string;
  supportsMcpConfig: boolean;
  supportsMaxTurns?: boolean;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export const NATIVE_AGENT_ADAPTERS: readonly NativeAgentAdapter[] = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    supportsMcpConfig: true,
    supportsMaxTurns: true,
    homepage: 'https://docs.anthropic.com/en/docs/claude-code',
    buildArgs: ({ prompt, mcpConfigPath, maxTurns }) => {
      const args = ['-p', prompt, '--output-format', 'json'];
      if (mcpConfigPath) {
        args.push('--mcp-config', mcpConfigPath);
      }
      if (isPositiveInteger(maxTurns)) {
        args.push('--max-turns', String(maxTurns));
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
    supportsMaxTurns: false,
    homepage: 'https://github.com/openai/codex',
    buildArgs: ({ prompt }) => ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json', prompt],
  },
  {
    id: 'cursor-agent',
    displayName: 'Cursor Agent',
    command: 'cursor-agent',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    supportsMaxTurns: false,
    homepage: 'https://cursor.com',
    buildArgs: ({ prompt }) => ['-p', '--output-format', 'json', prompt],
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    supportsMaxTurns: false,
    homepage: 'https://opencode.ai',
    buildArgs: ({ prompt }) => ['run', '--format', 'json', prompt],
  },
  {
    id: 'gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    versionArgs: ['--version'],
    supportsMcpConfig: false,
    supportsMaxTurns: false,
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
): NativeAgentInvocation {
  const adapter = getNativeAgentAdapter(agentId);
  if (!adapter) {
    throw new Error(`UNKNOWN_NATIVE_AGENT:${agentId}`);
  }
  const warnings: string[] = [];
  if (opts.maxTurns !== undefined) {
    if (!isPositiveInteger(opts.maxTurns)) {
      warnings.push(
        `Ignored invalid maxTurns=${String(opts.maxTurns)} for native agent "${adapter.id}": expected a positive integer.`,
      );
    } else if (!adapter.supportsMaxTurns) {
      warnings.push(
        `Native agent "${adapter.id}" (${adapter.displayName}) does not support a CLI turn-cap flag (supportsMaxTurns=false); requested maxTurns=${opts.maxTurns} was not applied.`,
      );
    }
  }
  return {
    adapter,
    command: adapter.command,
    args: adapter.buildArgs(opts),
    ...(warnings.length > 0 ? { warnings } : {}),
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

/**
 * Pure parser that extracts a clean human-readable summary from native Agent JSON / JSONL
 * stdout/stderr (Claude Code, Codex CLI, Cursor Agent, OpenCode, Gemini CLI) so the folded
 * Studio log drawer never shows raw telemetry JSON blobs when structured fields exist.
 */
export function extractNativeAgentSummary(stdout: string, stderr: string, maxChars = 1400): string {
  const clip = (s: string): string => {
    const t = s.trim();
    return t.length <= maxChars ? t : `${t.slice(0, maxChars - 1)}…`;
  };
  const tryObj = (obj: Record<string, unknown>): string | undefined => {
    if (typeof obj.result === 'string' && obj.result.trim()) return obj.result.trim();
    if (typeof obj.response === 'string' && obj.response.trim()) return obj.response.trim();
    if (typeof obj.text === 'string' && obj.text.trim()) return obj.text.trim();
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (obj.item && typeof obj.item === 'object' && typeof (obj.item as Record<string, unknown>).text === 'string') {
      return String((obj.item as Record<string, unknown>).text).trim();
    }
    if (typeof obj.error === 'string' && obj.error.trim()) return `ERROR: ${obj.error.trim()}`;
    if (obj.error && typeof obj.error === 'object' && typeof (obj.error as Record<string, unknown>).message === 'string') {
      return `ERROR: ${String((obj.error as Record<string, unknown>).message).trim()}`;
    }
    if (typeof obj.terminal_reason === 'string' && obj.terminal_reason.trim()) {
      return `Agent terminated (${obj.terminal_reason.trim()})`;
    }
    return undefined;
  };

  const rawOut = stdout.trim();
  if (rawOut.startsWith('{') && rawOut.endsWith('}')) {
    try {
      const parsed = JSON.parse(rawOut) as Record<string, unknown>;
      const msg = tryObj(parsed);
      if (msg) return clip(msg);
    } catch {
      // fall through to JSONL parsing
    }
  }

  const extractedLines: string[] = [];
  for (const line of rawOut.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const msg = tryObj(parsed);
      if (msg) extractedLines.push(msg);
    } catch {
      // ignore non-JSON line
    }
  }
  if (extractedLines.length > 0) {
    return clip(extractedLines.slice(-3).join('\n'));
  }

  if (rawOut) return clip(rawOut);
  if (stderr.trim()) return clip(stderr);
  return '';
}

