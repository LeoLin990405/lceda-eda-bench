import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  APICallError,
  generateText,
  jsonSchema,
  RetryError,
  tool,
  type JSONSchema7,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import type {
  ChatMessage,
  LlmProviderPort,
  ProviderResponse,
  ToolCall,
  ToolDef,
} from '../core/types.js';
import { ProviderInfraError, type ResolvedProviderConfig } from './presets.js';

export { ProviderInfraError };

function estimateCost(cfg: ResolvedProviderConfig, inTok: number, outTok: number): number {
  return (inTok / 1_000_000) * cfg.inputUsdPer1M + (outTok / 1_000_000) * cfg.outputUsdPer1M;
}

function safeRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { _raw: raw };
    }
  }
  return {};
}

function buildLanguageModel(cfg: ResolvedProviderConfig): LanguageModel {
  if (cfg.protocol === 'anthropic-messages') {
    const anthropic = createAnthropic({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey });
    return anthropic(cfg.model);
  }
  if (cfg.protocol === 'gemini-generate') {
    const google = createGoogleGenerativeAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey });
    return google(cfg.model);
  }
  if (cfg.vendorId === 'openai') {
    const openai = createOpenAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey });
    return openai.chat(cfg.model);
  }
  const compat = createOpenAICompatible({
    name: cfg.vendorId,
    baseURL: cfg.baseUrl,
    apiKey: cfg.apiKey,
  });
  return compat.chatModel(cfg.model);
}

function toModelPrompt(messages: ChatMessage[]): { instructions?: string; messages: ModelMessage[] } {
  const systemParts: string[] = [];
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content);
    } else if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (m.toolCalls && m.toolCalls.length > 0) {
        const parts: Array<
          | { type: 'text'; text: string }
          | { type: 'tool-call'; toolCallId: string; toolName: string; input: Record<string, unknown> }
        > = [];
        if (m.content) parts.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) {
          parts.push({
            type: 'tool-call',
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.arguments,
          });
        }
        out.push({ role: 'assistant', content: parts });
      } else {
        out.push({ role: 'assistant', content: m.content });
      }
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: m.toolCallId ?? 'call_0',
            toolName: m.toolName ?? 'tool',
            output: { type: 'text', value: m.content },
          },
        ],
      });
    }
  }
  return {
    instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    messages: out,
  };
}

function toAiSdkTools(tools: ToolDef[]): ToolSet | undefined {
  if (tools.length === 0) return undefined;
  const set: ToolSet = {};
  for (const t of tools) {
    set[t.name] = tool({
      description: t.description,
      inputSchema: jsonSchema<Record<string, unknown>>(t.parameters as JSONSchema7),
    });
  }
  return set;
}

function extractFallbackToolCalls(text: string, allowedNames: Set<string>): ToolCall[] {
  if (!text || allowedNames.size === 0) return [];
  const calls: ToolCall[] = [];
  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) candidates.push(trimmed);

  const tryParseObj = (obj: Record<string, unknown>, idx: number): void => {
    const fnObj =
      obj.function && typeof obj.function === 'object' ? (obj.function as Record<string, unknown>) : obj;
    const rawName =
      typeof fnObj.name === 'string'
        ? fnObj.name
        : typeof obj.function === 'string'
          ? obj.function
          : typeof obj.tool === 'string'
            ? obj.tool
            : '';
    const name = rawName.trim();
    if (!name || !allowedNames.has(name)) return;
    let args: Record<string, unknown> = {};
    const rawArgs = fnObj.arguments ?? fnObj.parameters ?? obj.arguments ?? obj.parameters;
    if (typeof rawArgs === 'string') {
      try {
        args = safeRecord(JSON.parse(rawArgs));
      } catch {
        // ignore
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      args = safeRecord(rawArgs);
    } else {
      for (const [k, v] of Object.entries(fnObj)) {
        if (k !== 'name' && k !== 'function' && k !== 'tool' && k !== 'type' && k !== 'description') args[k] = v;
      }
    }
    calls.push({ id: `fallback_call_${idx}`, name, arguments: args });
  };

  for (const rawCand of candidates) {
    const cand = rawCand.replace(/^(?:tool_calls|tool_call|function_call)\s*:\s*/i, '').trim();
    try {
      const parsed = JSON.parse(cand) as unknown;
      if (Array.isArray(parsed)) {
        parsed.forEach((item, i) => {
          if (item && typeof item === 'object') tryParseObj(item as Record<string, unknown>, calls.length + i);
        });
      } else if (parsed && typeof parsed === 'object') {
        tryParseObj(parsed as Record<string, unknown>, calls.length);
      }
      if (calls.length > 0) break;
    } catch {
      // ignore prose blocks
    }
  }
  return calls;
}

/**
 * Multi-vendor LLM provider backed by Vercel AI SDK (`ai` + `@ai-sdk/openai`,
 * `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`), preserving
 * strict 4-state `ProviderInfraError` isolation (INV-NDD-2).
 */
function buildPromptToolsBlock(tools: ToolDef[]): string {
  const specs = tools.map((t) => `- ${t.name}: ${t.description} | schema=${JSON.stringify(t.parameters)}`);
  return [
    'AVAILABLE TOOLS (prompt-JSON fallback mode):',
    ...specs,
    'To call a tool, output ONLY a fenced json block:',
    '```json',
    '{"name":"<tool_name>","arguments":{...}}',
    '```',
  ].join('\n');
}

function toPlainFallbackPrompt(
  messages: ChatMessage[],
  tools: ToolDef[],
): { instructions?: string; messages: ModelMessage[] } {
  const systemParts: string[] = [];
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content);
    } else if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const tcText =
        m.toolCalls && m.toolCalls.length > 0
          ? `\n${m.toolCalls.map((tc) => `\`\`\`json\n${JSON.stringify({ name: tc.name, arguments: tc.arguments })}\n\`\`\``).join('\n')}`
          : '';
      out.push({ role: 'assistant', content: `${m.content}${tcText}`.trim() || '(empty)' });
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: `Tool result (${m.toolName ?? 'tool'}): ${m.content}`,
      });
    }
  }
  if (tools.length > 0) systemParts.push(buildPromptToolsBlock(tools));
  return {
    instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    messages: out,
  };
}

export class HttpLlmProvider implements LlmProviderPort {
  public readonly vendorId: string;
  public readonly displayName: string;
  public readonly model: string;
  private readonly languageModel: LanguageModel;
  private promptToolFallback = false;

  constructor(
    private readonly cfg: ResolvedProviderConfig,
    private readonly maxRetries = 1,
  ) {
    this.vendorId = cfg.vendorId;
    this.displayName = cfg.displayName;
    this.model = cfg.model;
    this.languageModel = buildLanguageModel(cfg);
  }

  async complete(
    messages: ChatMessage[],
    tools: ToolDef[],
    timeoutMs = 90_000,
  ): Promise<ProviderResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const runRequest = async (useFallback: boolean) => {
      const prompt = useFallback ? toPlainFallbackPrompt(messages, tools) : toModelPrompt(messages);
      return await generateText({
        model: this.languageModel,
        ...(prompt.instructions ? { instructions: prompt.instructions } : {}),
        messages: prompt.messages,
        ...(useFallback ? {} : { tools: toAiSdkTools(tools) }),
        temperature: 0,
        maxRetries: this.maxRetries,
        abortSignal: controller.signal,
      });
    };

    try {
      let result;
      try {
        result = await runRequest(this.promptToolFallback);
      } catch (firstErr) {
        const root = RetryError.isInstance(firstErr) && firstErr.lastError ? firstErr.lastError : firstErr;
        const msg = APICallError.isInstance(root)
          ? `${root.responseBody ?? ''} ${root.message ?? ''}`
          : String(root);
        if (
          !this.promptToolFallback &&
          tools.length > 0 &&
          APICallError.isInstance(root) &&
          (root.statusCode ?? 0) === 400 &&
          /does not support tools|tools? (?:is|are) not supported/i.test(msg)
        ) {
          this.promptToolFallback = true;
          result = await runRequest(true);
        } else {
          throw firstErr;
        }
      }

      let toolCalls: ToolCall[] = (result.toolCalls ?? []).map((tc, idx) => ({
        id: tc.toolCallId || `call_${idx}`,
        name: tc.toolName,
        arguments: safeRecord(tc.input),
      }));
      if (toolCalls.length === 0 && result.text && tools.length > 0) {
        toolCalls = extractFallbackToolCalls(result.text, new Set(tools.map((t) => t.name)));
      }

      const inputTokens = result.usage?.inputTokens ?? 0;
      const outputTokens = result.usage?.outputTokens ?? 0;
      return {
        content: result.text ?? '',
        toolCalls,
        inputTokens,
        outputTokens,
        estimatedUsd: estimateCost(this.cfg, inputTokens, outputTokens),
      };
    } catch (err) {
      if (err instanceof ProviderInfraError) throw err;
      const rootErr = RetryError.isInstance(err) && err.lastError ? err.lastError : err;
      if (APICallError.isInstance(rootErr)) {
        const status = rootErr.statusCode ?? 500;
        const bodySnippet = (rootErr.responseBody ?? rootErr.message ?? '').slice(0, 300);
        throw new ProviderInfraError(`HTTP_${status}`, `${this.cfg.vendorId} HTTP ${status}: ${bodySnippet}`);
      }
      throw new ProviderInfraError('PROVIDER_REQUEST_FAILED', String(err));
    } finally {
      clearTimeout(timer);
    }
  }
}
