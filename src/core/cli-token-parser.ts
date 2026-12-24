export type CliUsageFormat =
  | 'claude-json'
  | 'codex-jsonl'
  | 'qwen-json'
  | 'openai-json'
  | 'generic-json'
  | 'none';

export interface ParsedCliUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  estimatedUsd: number;
  turns: number;
  detectedFormat: CliUsageFormat;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function tryParseJson(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function extractFromObject(obj: Record<string, unknown>): ParsedCliUsage | null {
  // 1. Claude Code `--output-format json` / `stream-json` result object
  const usage =
    obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)
      ? (obj.usage as Record<string, unknown>)
      : null;

  if (usage && ('input_tokens' in usage || 'output_tokens' in usage)) {
    const inputTokens = num(usage.input_tokens);
    const outputTokens = num(usage.output_tokens);
    const cachedInputTokens =
      num(usage.cache_read_input_tokens) +
      num(usage.cache_creation_input_tokens) +
      num(usage.cached_input_tokens);
    const cost = num(obj.total_cost_usd) || num(obj.cost_usd) || num(obj.estimatedUsd);
    const turns = num(obj.num_turns) || num(obj.turns) || 1;
    const isCodex = obj.type === 'turn.completed' || 'cached_input_tokens' in usage;
    const isClaude = 'total_cost_usd' in obj || 'cache_read_input_tokens' in usage || obj.type === 'result';
    return {
      inputTokens,
      outputTokens,
      cachedInputTokens,
      estimatedUsd: cost,
      turns,
      detectedFormat: isCodex ? 'codex-jsonl' : isClaude ? 'claude-json' : 'generic-json',
    };
  }

  // 2. OpenAI / Qwen / Generic `prompt_tokens` & `completion_tokens`
  if (usage && ('prompt_tokens' in usage || 'completion_tokens' in usage)) {
    const promptDetails =
      usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object'
        ? (usage.prompt_tokens_details as Record<string, unknown>)
        : null;
    return {
      inputTokens: num(usage.prompt_tokens),
      outputTokens: num(usage.completion_tokens),
      cachedInputTokens: num(promptDetails?.cached_tokens),
      estimatedUsd: num(obj.total_cost_usd) || num(obj.estimatedUsd),
      turns: num(obj.num_turns) || num(obj.turns) || 1,
      detectedFormat: 'openai-json',
    };
  }

  // 3. Qwen CLI / Gemini CLI `stats.models.<name>.tokens.{prompt,candidates,cached}`
  const stats =
    obj.stats && typeof obj.stats === 'object' && !Array.isArray(obj.stats)
      ? (obj.stats as Record<string, unknown>)
      : null;
  const models =
    stats?.models && typeof stats.models === 'object' && !Array.isArray(stats.models)
      ? (stats.models as Record<string, unknown>)
      : null;
  if (models) {
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    let turns = 0;
    for (const m of Object.values(models)) {
      if (!m || typeof m !== 'object') continue;
      const rec = m as Record<string, unknown>;
      const tokens =
        rec.tokens && typeof rec.tokens === 'object' ? (rec.tokens as Record<string, unknown>) : null;
      const api =
        rec.api && typeof rec.api === 'object' ? (rec.api as Record<string, unknown>) : null;
      if (tokens) {
        inputTokens += num(tokens.prompt) + num(tokens.input);
        outputTokens += num(tokens.candidates) + num(tokens.output);
        cachedInputTokens += num(tokens.cached);
      }
      if (api) {
        turns += num(api.totalRequests);
      }
    }
    if (inputTokens > 0 || outputTokens > 0) {
      return {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        estimatedUsd: num(obj.total_cost_usd) || num(obj.estimatedUsd),
        turns: turns || 1,
        detectedFormat: 'qwen-json',
      };
    }
  }

  // 4. Flat generic JSON `{ inputTokens, outputTokens, estimatedUsd }`
  if ('inputTokens' in obj || 'outputTokens' in obj || 'input_tokens' in obj || 'output_tokens' in obj) {
    return {
      inputTokens: num(obj.inputTokens) || num(obj.input_tokens),
      outputTokens: num(obj.outputTokens) || num(obj.output_tokens),
      cachedInputTokens: num(obj.cachedInputTokens) || num(obj.cached_input_tokens),
      estimatedUsd: num(obj.estimatedUsd) || num(obj.total_cost_usd) || num(obj.cost_usd),
      turns: num(obj.turns) || num(obj.num_turns) || 1,
      detectedFormat: 'generic-json',
    };
  }

  return null;
}

/**
 * Pure zero-I/O parser extracting real token & cost telemetry from external CLI agent
 * stdout/stderr (Claude Code JSON/stream-json, Codex JSONL, Qwen/Gemini CLI JSON, Cursor JSON).
 * Never throws; returns zeroed `detectedFormat: 'none'` for plain-text agents.
 */
export function parseCliAgentUsage(stdout: string, stderr = ''): ParsedCliUsage {
  const empty: ParsedCliUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    estimatedUsd: 0,
    turns: 1,
    detectedFormat: 'none',
  };

  for (const streamText of [stdout, stderr]) {
    if (!streamText || !streamText.trim()) continue;

    // Try whole-document JSON first (claude -p --output-format json, qwen -o json)
    const whole = tryParseJson(streamText);
    if (whole && typeof whole === 'object' && !Array.isArray(whole)) {
      const parsed = extractFromObject(whole as Record<string, unknown>);
      if (parsed) return parsed;
    }
    if (Array.isArray(whole)) {
      for (let i = whole.length - 1; i >= 0; i--) {
        const item = whole[i];
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const parsed = extractFromObject(item as Record<string, unknown>);
          if (parsed) return parsed;
        }
      }
    }

    // Try NDJSON / JSONL event streams (codex exec --json, claude --output-format stream-json)
    const lines = streamText.split(/\r?\n/);
    let summedCodexIn = 0;
    let summedCodexOut = 0;
    let summedCodexCached = 0;
    let codexTurns = 0;
    let lastValid: ParsedCliUsage | null = null;

    for (const line of lines) {
      const obj = tryParseJson(line);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      const rec = obj as Record<string, unknown>;
      // Final summary event (Claude stream-json `type: "result"`) takes precedence
      if (rec.type === 'result') {
        const parsed = extractFromObject(rec);
        if (parsed) return parsed;
      }
      if (rec.type === 'turn.completed') {
        const parsed = extractFromObject(rec);
        if (parsed) {
          summedCodexIn += parsed.inputTokens;
          summedCodexOut += parsed.outputTokens;
          summedCodexCached += parsed.cachedInputTokens;
          codexTurns++;
          continue;
        }
      }
      const parsed = extractFromObject(rec);
      if (parsed) lastValid = parsed;
    }

    if (codexTurns > 0) {
      return {
        inputTokens: summedCodexIn,
        outputTokens: summedCodexOut,
        cachedInputTokens: summedCodexCached,
        estimatedUsd: 0,
        turns: codexTurns,
        detectedFormat: 'codex-jsonl',
      };
    }
    if (lastValid) return lastValid;
  }

  return empty;
}
