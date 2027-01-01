import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, type LanguageModel } from 'ai';
import {
  buildBoardVisionPrompt,
  parseBoardVisionJson,
  type BoardVisionAnalysis,
  type BoardVisionMode,
} from '../core/board-vision.js';
import { resolveProviderConfig, VENDOR_PRESETS, type ResolvedProviderConfig } from './presets.js';

export interface VisionImageInput {
  bytes: Buffer;
  mediaType: string;
  label?: string;
}

export interface VisionVendorStatus {
  id: string;
  displayName: string;
  model: string;
  configured: boolean;
  envKeyHint: string;
}

export interface VisionInspectRequest {
  vendorId: string;
  modelOverride?: string;
  mode: BoardVisionMode;
  images: VisionImageInput[];
  boardLabel?: string;
  regionLabel?: string;
  expectedBomSummary?: string;
  timeoutMs?: number;
}

export interface VisionInspectResponse {
  ok: boolean;
  vendorId: string;
  model: string;
  durationMs: number;
  analysis: BoardVisionAnalysis;
  rawText: string;
  parseWarning?: string;
  inputTokens: number;
  outputTokens: number;
}

const VISION_VENDOR_DEFAULTS: Array<{ id: string; visionModel?: string }> = [
  { id: 'google', visionModel: 'gemini-2.5-flash' },
  { id: 'anthropic' },
  { id: 'openai' },
  { id: 'qwen', visionModel: 'qwen-vl-max' },
  { id: 'doubao' },
  { id: 'kimi' },
  { id: 'glm', visionModel: 'glm-4v-plus' },
  { id: 'ollama', visionModel: 'qwen3.5:9b' },
];

export function listVisionVendors(env: NodeJS.ProcessEnv = process.env): VisionVendorStatus[] {
  const out: VisionVendorStatus[] = [];
  for (const item of VISION_VENDOR_DEFAULTS) {
    const preset = VENDOR_PRESETS[item.id];
    if (!preset) continue;
    const isLocal = preset.id === 'ollama' || /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(preset.defaultBaseUrl);
    const configured = Boolean(isLocal || (preset.apiKeyEnv && env[preset.apiKeyEnv]?.trim()));
    out.push({
      id: preset.id,
      displayName: preset.displayName,
      model: item.visionModel ?? preset.defaultModel,
      configured,
      envKeyHint: isLocal ? 'LOCAL' : preset.apiKeyEnv,
    });
  }
  return out;
}

function buildVisionModel(cfg: ResolvedProviderConfig): LanguageModel {
  if (cfg.protocol === 'anthropic-messages') {
    return createAnthropic({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey })(cfg.model);
  }
  if (cfg.protocol === 'gemini-generate') {
    return createGoogleGenerativeAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey })(cfg.model);
  }
  if (cfg.vendorId === 'openai') {
    return createOpenAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey }).chat(cfg.model);
  }
  return createOpenAICompatible({
    name: cfg.vendorId,
    baseURL: cfg.baseUrl,
    apiKey: cfg.apiKey,
  }).chatModel(cfg.model);
}

/**
 * Multimodal PCB Optical Inspection adapter built on Vercel AI SDK v7.
 * Accepts single high-res DSLR photo/ROI crop or dual-image [reference, realPhoto] pairs.
 */
export async function inspectBoardImagesWithVlm(
  req: VisionInspectRequest,
): Promise<VisionInspectResponse> {
  const defaultOverride = VISION_VENDOR_DEFAULTS.find((v) => v.id === req.vendorId)?.visionModel;
  const cfg = resolveProviderConfig({
    vendor: req.vendorId,
    model: req.modelOverride ?? defaultOverride,
  });
  const model = buildVisionModel(cfg);
  const prompts = buildBoardVisionPrompt(req.mode, {
    boardLabel: req.boardLabel,
    regionLabel: req.regionLabel,
    expectedBomSummary: req.expectedBomSummary,
  });

  const userContent: Array<
    | { type: 'text'; text: string }
    | { type: 'file'; data: Uint8Array; mediaType: string }
  > = [{ type: 'text', text: prompts.user }];

  for (const img of req.images) {
    if (img.label) {
      userContent.push({ type: 'text', text: `Attached image: ${img.label}` });
    }
    userContent.push({
      type: 'file',
      data: new Uint8Array(img.bytes),
      mediaType: img.mediaType,
    });
  }

  const isLocal = cfg.vendorId === 'ollama' || /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(cfg.baseUrl);
  const t0 = Date.now();
  const result = await generateText({
    model,
    system: prompts.system,
    messages: [{ role: 'user', content: userContent }],
    temperature: 0.1,
    maxOutputTokens: 8192,
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(req.timeoutMs ?? (isLocal ? 180_000 : 90_000)),
  });
  const durationMs = Date.now() - t0;

  const rawText = result.text ?? '';
  const parsed = parseBoardVisionJson(rawText);
  const finishReason = (result as { finishReason?: string }).finishReason;
  const parseWarning =
    parsed.parseWarning ??
    (finishReason === 'error' || finishReason === 'content-filter'
      ? `Vision provider finished abnormally (${finishReason})`
      : undefined);
  return {
    ok: parsed.ok && !parseWarning,
    vendorId: cfg.vendorId,
    model: cfg.model,
    durationMs,
    analysis: parsed.analysis,
    rawText,
    parseWarning,
    inputTokens: result.usage?.inputTokens ?? 0,
    outputTokens: result.usage?.outputTokens ?? 0,
  };
}
