import type { ProviderProtocol } from '../core/types.js';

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
    defaultModel: 'qwen4:35b-a3b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  muse: {
    id: 'muse',
    displayName: 'Muse (Glimmer)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'muse-glimmer-1.5:latest',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  xai: {
    id: 'xai',
    displayName: 'xAI (Grok)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3',
    apiKeyEnv: 'XAI_API_KEY',
    inputUsdPer1M: 3.0,
    outputUsdPer1M: 15.0,
  },
  mistral: {
    id: 'mistral',
    displayName: 'Mistral AI',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    apiKeyEnv: 'MISTRAL_API_KEY',
    inputUsdPer1M: 2.0,
    outputUsdPer1M: 6.0,
  },
  meta: {
    id: 'meta',
    displayName: 'Meta (Llama)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.2:3b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  microsoft: {
    id: 'microsoft',
    displayName: 'Microsoft (Phi)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'phi4-mini:latest',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  cohere: {
    id: 'cohere',
    displayName: 'Cohere (Command)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    apiKeyEnv: 'COHERE_API_KEY',
    inputUsdPer1M: 2.5,
    outputUsdPer1M: 10.0,
  },
  ibm: {
    id: 'ibm',
    displayName: 'IBM (Granite)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'granite3.3:8b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  nvidia: {
    id: 'nvidia',
    displayName: 'NVIDIA (Nemotron)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'nemotron-mini:4b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  tii: {
    id: 'tii',
    displayName: 'TII (Falcon 3)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'falcon3:3b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  lg: {
    id: 'lg',
    displayName: 'LG AI Research (EXAONE)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'exaone3.5:2.4b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  huggingface: {
    id: 'huggingface',
    displayName: 'HuggingFace (SmolLM2)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'smollm2:1.7b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  yi: {
    id: 'yi',
    displayName: '01.AI (Yi)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'yi:6b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  allenai: {
    id: 'allenai',
    displayName: 'AllenAI (OLMo 2)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'olmo2:7b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    inputUsdPer1M: 0.0,
    outputUsdPer1M: 0.0,
  },
  openrouter: {
    id: 'openrouter',
    displayName: 'OpenRouter (Multi-Model Gateway)',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    inputUsdPer1M: 3.0,
    outputUsdPer1M: 15.0,
  },
};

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

export class ProviderInfraError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderInfraError';
  }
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
  const baseUrl = (opts.baseUrl ?? preset?.defaultBaseUrl ?? '').replace(/\/+$/, '');
  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseUrl);
  const protocol: ProviderProtocol =
    opts.protocol ?? (isLocalEndpoint ? 'openai-chat' : preset?.protocol ?? 'openai-chat');
  const model = opts.model ?? preset?.defaultModel ?? '';
  const envName = opts.apiKeyEnv ?? preset?.apiKeyEnv ?? `${key.toUpperCase()}_API_KEY`;
  const apiKey = process.env[envName] ?? (key === 'ollama' || isLocalEndpoint ? 'ollama' : '');

  if (!baseUrl) {
    throw new ProviderInfraError(
      'MISSING_BASE_URL',
      `Unknown vendor "${opts.vendor}" without --base-url`,
    );
  }
  if (!model) {
    throw new ProviderInfraError('MISSING_MODEL', `No model specified for vendor "${opts.vendor}"`);
  }
  if (!apiKey && key !== 'ollama' && !isLocalEndpoint) {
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
    inputUsdPer1M: isLocalEndpoint ? 0 : (preset?.inputUsdPer1M ?? 0),
    outputUsdPer1M: isLocalEndpoint ? 0 : (preset?.outputUsdPer1M ?? 0),
  };
}
