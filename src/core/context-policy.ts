import type { ChatMessage, TaskSpec } from './types.js';

/**
 * Builds the pinned Hardware Constraint Ledger injected in `managed` context mode
 * (memfw provenance + Conductor FreeHand context decoupling).
 */
export function buildConstraintLedgerBlock(task: TaskSpec): string {
  const lines = [
    '[CONSTRAINT_LEDGER · PINNED ACROSS TURNS]',
    `Task: ${task.id} (${task.category})`,
    `Immutable Designators: ${(task.assertions.immutableDesignators ?? []).join(', ') || 'none'}`,
    'Key Electrical & BOM Invariants:',
    ...task.assertions.bomConstraints.map((b) => `- [${b.id}] ${b.designator}: ${b.description}`),
    ...task.assertions.noShorts.map((s) => `- [${s.id}] NO-SHORT: ${s.description}`),
    'Rule: Always verify with format_validate and inspect_schematic before finishing. Never edit cached DEVICE template rows; edit instance ATTR records or net labels.',
  ];
  return lines.join('\n');
}

/**
 * Pure FreeHand-style tool output compressor for `managed` context mode.
 * Preserves critical error/tail signals while stripping verbose benign warnings and SVG/coordinate noise.
 */
export function summarizeToolResultForManagedMode(toolName: string, rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (toolName === 'format_validate') {
      const problems = (parsed.problems as Array<Record<string, unknown>> | undefined) ?? [];
      const errors = problems.filter((p) => p.severity === 'error');
      const warningCount = problems.filter((p) => p.severity === 'warning').length;
      return JSON.stringify({
        ok: Boolean(parsed.ok),
        summary: parsed.summary ?? { error: errors.length, warning: warningCount },
        errors: errors.slice(0, 12),
        benignWarningsOmitted: warningCount,
      });
    }
    if (toolName === 'read_esch2_lines' && Array.isArray(parsed.lines)) {
      const bounded = (parsed.lines as string[]).map((l) =>
        l.length > 320 ? `${l.slice(0, 320)}...[line-truncated]` : l,
      );
      return JSON.stringify({ totalLines: parsed.totalLines, matchedCount: parsed.matchedCount, lines: bounded });
    }
    if (toolName === 'inspect_schematic' && parsed.ok && rawJson.length > 1800) {
      const comps = (parsed.components as Array<Record<string, unknown>> | undefined) ?? [];
      const drc = (parsed.drc as Array<Record<string, unknown>> | undefined) ?? [];
      const compact = {
        ok: true,
        componentCount: comps.length,
        drcCount: drc.length,
        drcTop: drc.slice(0, 8),
        components: comps.map((c) => ({
          des: c.designator,
          val: c.value,
          mpn: c.manufacturerPart,
          lcsc: c.supplierPart,
          nets: c.nets,
        })),
      };
      return JSON.stringify(compact).slice(0, 3600);
    }
  } catch {
    // fall through to bounded slice
  }
  if (rawJson.length <= 1800) return rawJson;
  return `${rawJson.slice(0, 1600)}\n...[managed-context truncated ${rawJson.length - 1600} chars]`;
}

/**
 * Pure bounded compaction for long multi-turn histories in `managed` mode.
 * Preserves the system message, injects the pinned Constraint Ledger, and keeps the latest N messages
 * while NEVER orphaning a `role: "tool"` message from its preceding `assistant` toolCalls turn.
 */
export function compactManagedMessages(
  messages: ChatMessage[],
  task: TaskSpec,
  maxMessages = 10,
  keepRecent = 6,
): ChatMessage[] {
  if (messages.length <= maxMessages) return messages;
  const sys = messages[0]!;
  let startIdx = Math.max(1, messages.length - keepRecent);
  // Advance past any leading orphan tool results whose assistant tool_calls turn was compacted away
  while (startIdx < messages.length && messages[startIdx]!.role === 'tool') {
    startIdx++;
  }
  const recent = messages.slice(startIdx);
  return [
    sys,
    {
      role: 'user',
      content: `[CONTEXT_COMPACTED: earlier turns summarized; rely on fresh tool outputs and pinned constraint ledger]\n${buildConstraintLedgerBlock(task)}`,
    },
    ...recent,
  ];
}
