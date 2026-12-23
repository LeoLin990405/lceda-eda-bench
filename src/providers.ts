export type ProviderProtocol = 'openai-chat' | 'anthropic-messages' | 'gemini-generate';

export interface VendorPreset {
  id: string;
  displayName: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  apiKeyEnv: string;
  /** Indicative USD per 1M tokens for Jev Cost-to-Outcome accounting */
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export const VENDOR_PRESETS: Record<string, VendorPreset> = {
  anthropic: {
    id: 'anthropic',
    displayName: 'Anthropic (Claude)',
    protocol: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    inputUsdPer1M: 3.0,
    outputUsdPer1M: 15.0,
  },
  openai: {
    id: 'openai',
    displayName: 'OpenAI',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    apiKeyEnv: 'OPENAI_API_KEY',
    inputUsdPer1M: 2.0,
    outputUsdPer1M: 8.0,
  },
  google: {
    id: 'google',
    displayName: 'Google (Gemini)',
    protocol: 'gemini-generate',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-pro',
    apiKeyEnv: 'GEMINI_API_KEY',
    inputUsdPer1M: 1.25,
    outputUsdPer1M: 10.0,
  },
  deepseek: {
    id: 'deepseek',
    displayName: 'DeepSeek',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    inputUsdPer1M: 0.27,
    outputUsdPer1M: 1.1,
  },
  qwen: {
    id: 'qwen',
    displayName: 'Alibaba (Qwen)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    inputUsdPer1M: 0.4,
    outputUsdPer1M: 1.2,
  },
  kimi: {
    id: 'kimi',
    displayName: 'Moonshot (Kimi)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2-0711-preview',
    apiKeyEnv: 'MOONSHOT_API_KEY',
    inputUsdPer1M: 0.6,
    outputUsdPer1M: 2.5,
  },
  glm: {
    id: 'glm',
    displayName: 'Zhipu (GLM)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5',
    apiKeyEnv: 'ZHIPU_API_KEY',
    inputUsdPer1M: 0.5,
    outputUsdPer1M: 2.0,
  },
  minimax: {
    id: 'minimax',
    displayName: 'MiniMax',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    defaultModel: 'MiniMax-M1',
    apiKeyEnv: 'MINIMAX_API_KEY',
    inputUsdPer1M: 0.4,
    outputUsdPer1M: 2.2,
  },
  doubao: {
    id: 'doubao',
    displayName: 'ByteDance (豆包)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-1-6-250615',
    apiKeyEnv: 'ARK_API_KEY',
    inputUsdPer1M: 0.35,
    outputUsdPer1M: 1.4,
  },
  stepfun: {
    id: 'stepfun',
    displayName: 'StepFun (阶跃星辰)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.stepfun.com/v1',
    defaultModel: 'step-2-16k',
    apiKeyEnv: 'STEPFUN_API_KEY',
    inputUsdPer1M: 0.5,
    outputUsdPer1M: 2.0,
  },
  mimo: {
    id: 'mimo',
    displayName: 'Xiaomi (MiMo)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2-flash',
    apiKeyEnv: 'MIMO_API_KEY',
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.6,
  },
  ollama: {
    id: 'ollama',
    displayName: 'Ollama (Local)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
};

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ProviderResponse {
  content: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
}

export class ProviderInfraError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderInfraError';
  }
}

export interface ResolvedProviderConfig {
  vendorId: string;
  displayName: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export function resolveProviderConfig(opts: {
  vendor: string;
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  protocol?: ProviderProtocol;
}): ResolvedProviderConfig {
  const key = opts.vendor.toLowerCase();
  const preset = VENDOR_PRESETS[key];
  const protocol: ProviderProtocol = opts.protocol ?? preset?.protocol ?? 'openai-chat';
  const baseUrl = (opts.baseUrl ?? preset?.defaultBaseUrl ?? '').replace(/\/+$/, '');
  const model = opts.model ?? preset?.defaultModel ?? '';
  const envName = opts.apiKeyEnv ?? preset?.apiKeyEnv ?? `${key.toUpperCase()}_API_KEY`;
  const apiKey = process.env[envName] ?? (key === 'ollama' ? 'ollama' : '');

  if (!baseUrl) {
    throw new ProviderInfraError(
      'MISSING_BASE_URL',
      `Unknown vendor "${opts.vendor}" without --base-url`,
    );
  }
  if (!model) {
    throw new ProviderInfraError('MISSING_MODEL', `No model specified for vendor "${opts.vendor}"`);
  }
  if (!apiKey && key !== 'ollama') {
    throw new ProviderInfraError(
      'MISSING_API_KEY',
      `Environment variable ${envName} is not set for vendor "${opts.vendor}"`,
    );
  }

  return {
    vendorId: key,
    displayName: preset?.displayName ?? opts.vendor,
    protocol,
    baseUrl,
    model,
    apiKey,
    inputUsdPer1M: preset?.inputUsdPer1M ?? 0,
    outputUsdPer1M: preset?.outputUsdPer1M ?? 0,
  };
}

function estimateCost(cfg: ResolvedProviderConfig, inTok: number, outTok: number): number {
  return (inTok / 1_000_000) * cfg.inputUsdPer1M + (outTok / 1_000_000) * cfg.outputUsdPer1M;
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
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

export async function callProvider(
  cfg: ResolvedProviderConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  timeoutMs = 90_000,
): Promise<ProviderResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (cfg.protocol === 'openai-chat') {
      return await callOpenAiCompatible(cfg, messages, tools, controller.signal);
    }
    if (cfg.protocol === 'anthropic-messages') {
      return await callAnthropic(cfg, messages, tools, controller.signal);
    }
    return await callGemini(cfg, messages, tools, controller.signal);
  } catch (err) {
    if (err instanceof ProviderInfraError) throw err;
    throw new ProviderInfraError('PROVIDER_REQUEST_FAILED', String(err));
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAiCompatible(
  cfg: ResolvedProviderConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  signal: AbortSignal,
): Promise<ProviderResponse> {
  const oaiMessages = messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.toolCallId ?? 'call_0',
        content: m.content,
      };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });

  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: oaiMessages,
    temperature: 0,
  };
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new ProviderInfraError(`HTTP_${res.status}`, `${cfg.vendorId} HTTP ${res.status}: ${txt.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const msg = data.choices?.[0]?.message;
  const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc, idx) => ({
    id: tc.id ?? `call_${idx}`,
    name: tc.function?.name ?? '',
    arguments: safeParseArgs(tc.function?.arguments),
  }));

  const inputTokens = data.usage?.prompt_tokens ?? 0;
  const outputTokens = data.usage?.completion_tokens ?? 0;
  return {
    content: msg?.content ?? '',
    toolCalls,
    inputTokens,
    outputTokens,
    estimatedUsd: estimateCost(cfg, inputTokens, outputTokens),
  };
}

async function callAnthropic(
  cfg: ResolvedProviderConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  signal: AbortSignal,
): Promise<ProviderResponse> {
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const anthMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      anthMessages.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
      }
      anthMessages.push({ role: 'assistant', content: blocks.length > 0 ? blocks : m.content });
    } else if (m.role === 'tool') {
      anthMessages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.toolCallId ?? 'call_0', content: m.content }],
      });
    }
  }

  const res = await fetch(`${cfg.baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: 4096,
      temperature: 0,
      system: systemText,
      messages: anthMessages,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
    }),
    signal,
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new ProviderInfraError(`HTTP_${res.status}`, `anthropic HTTP ${res.status}: ${txt.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const blk of data.content ?? []) {
    if (blk.type === 'text' && blk.text) textParts.push(blk.text);
    else if (blk.type === 'tool_use' && blk.name) {
      toolCalls.push({
        id: blk.id ?? `tu_${toolCalls.length}`,
        name: blk.name,
        arguments: safeParseArgs(blk.input),
      });
    }
  }
  const inputTokens = data.usage?.input_tokens ?? 0;
  const outputTokens = data.usage?.output_tokens ?? 0;
  return {
    content: textParts.join('\n'),
    toolCalls,
    inputTokens,
    outputTokens,
    estimatedUsd: estimateCost(cfg, inputTokens, outputTokens),
  };
}

async function callGemini(
  cfg: ResolvedProviderConfig,
  messages: ChatMessage[],
  tools: ToolDef[],
  signal: AbortSignal,
): Promise<ProviderResponse> {
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.content }] });
    } else if (m.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
      }
      contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: m.toolName ?? 'tool', response: { output: m.content } } }],
      });
    }
  }

  const url = `${cfg.baseUrl}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
      contents,
      tools:
        tools.length > 0
          ? [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
          : undefined,
      generationConfig: { temperature: 0 },
    }),
    signal,
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new ProviderInfraError(`HTTP_${res.status}`, `google HTTP ${res.status}: ${txt.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name?: string; args?: unknown };
        }>;
      };
    }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };

  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const part of data.candidates?.[0]?.content?.parts ?? []) {
    if (part.text) textParts.push(part.text);
    if (part.functionCall?.name) {
      toolCalls.push({
        id: `gc_${toolCalls.length}`,
        name: part.functionCall.name,
        arguments: safeParseArgs(part.functionCall.args),
      });
    }
  }
  const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
  return {
    content: textParts.join('\n'),
    toolCalls,
    inputTokens,
    outputTokens,
    estimatedUsd: estimateCost(cfg, inputTokens, outputTokens),
  };
}
