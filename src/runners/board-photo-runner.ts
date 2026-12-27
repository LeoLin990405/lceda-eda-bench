import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  normalizeSilkscreenQuery,
  type BoardVisionAnalysis,
  type BoardVisionMode,
} from '../core/board-vision.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';
import { EventLedger } from '../ledger/hash-ledger.js';
import {
  inspectBoardImagesWithVlm,
  type VisionImageInput,
  type VisionInspectResponse,
} from '../providers/vision-inspector.js';

export interface SilkscreenLcscMatch {
  silkscreenMarking: string;
  searchQuery: string;
  matches: LcscCatalogPart[];
}

export interface BoardPhotoInspectionResult {
  runId: string;
  mode: BoardVisionMode;
  vendorId: string;
  model: string;
  durationMs: number;
  ok: boolean;
  parseWarning?: string;
  analysis: BoardVisionAnalysis;
  lcscMatches: SilkscreenLcscMatch[];
  inputTokens: number;
  outputTokens: number;
  reportJsonPath: string;
  ledgerPath: string;
}

export interface RunBoardPhotoOptions {
  runId: string;
  outDir: string;
  mode: BoardVisionMode;
  vendorId: string;
  modelOverride?: string;
  images: VisionImageInput[];
  boardLabel?: string;
  regionLabel?: string;
  expectedBomSummary?: string;
  lookupLcsc?: boolean;
  vlmInspector?: (req: Parameters<typeof inspectBoardImagesWithVlm>[0]) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
}

/**
 * End-to-end real-board optical inspection runner:
 * 1. Sends DSLR photo (or lossless ROI crop + optional CAD reference) to VLM via Vercel AI SDK v7;
 * 2. Cross-queries every readable IC silkscreen against live JLCPCB/LCSC stock & pricing;
 * 3. Writes SHA-256 tamper-evident EventLedger + vision-report.json.
 */
export async function runBoardPhotoInspection(opts: RunBoardPhotoOptions): Promise<BoardPhotoInspectionResult> {
  await mkdir(opts.outDir, { recursive: true });
  const ledgerPath = path.join(opts.outDir, 'events.jsonl');
  const ledger = new EventLedger(opts.runId, ledgerPath);
  await ledger.record('RUN_START', {
    stage: 'VISION_START',
    mode: opts.mode,
    vendorId: opts.vendorId,
    boardLabel: opts.boardLabel ?? '',
    regionLabel: opts.regionLabel ?? 'full-board',
    imageCount: opts.images.length,
  });

  const inspector = opts.vlmInspector ?? inspectBoardImagesWithVlm;
  const vlmRes = await inspector({
    vendorId: opts.vendorId,
    modelOverride: opts.modelOverride,
    mode: opts.mode,
    images: opts.images,
    boardLabel: opts.boardLabel,
    regionLabel: opts.regionLabel,
    expectedBomSummary: opts.expectedBomSummary,
  });

  await ledger.record('LAYER_COMPLETE', {
    stage: 'VISION_VLM_DONE',
    ok: vlmRes.ok,
    vendorId: vlmRes.vendorId,
    model: vlmRes.model,
    durationMs: vlmRes.durationMs,
    componentsDetected: vlmRes.analysis.detectedComponents.length,
    defectsSuspected: vlmRes.analysis.suspectedDefects.length,
  });

  const lcscMatches: SilkscreenLcscMatch[] = [];
  if (opts.lookupLcsc !== false && vlmRes.analysis.detectedComponents.length > 0) {
    const client = new LcscCatalogClient();
    const searchFn = opts.lcscSearchFn ?? ((q: string) => client.searchByKeyword(q, 3));
    const seenQueries = new Set<string>();
    for (const comp of vlmRes.analysis.detectedComponents.slice(0, 12)) {
      const q = normalizeSilkscreenQuery(comp.silkscreenMarking);
      if (!q || q.length < 4 || seenQueries.has(q.toUpperCase())) continue;
      seenQueries.add(q.toUpperCase());
      const matches = await searchFn(q).catch(() => []);
      lcscMatches.push({
        silkscreenMarking: comp.silkscreenMarking,
        searchQuery: q,
        matches,
      });
    }
    await ledger.record('LAYER_COMPLETE', {
      stage: 'VISION_LCSC_MATCHED',
      queriesCount: lcscMatches.length,
      matchedCount: lcscMatches.filter((m) => m.matches.length > 0).length,
    });
  }

  const reportJsonPath = path.join(opts.outDir, 'vision-report.json');
  const payload: BoardPhotoInspectionResult = {
    runId: opts.runId,
    mode: opts.mode,
    vendorId: vlmRes.vendorId,
    model: vlmRes.model,
    durationMs: vlmRes.durationMs,
    ok: vlmRes.ok,
    parseWarning: vlmRes.parseWarning,
    analysis: vlmRes.analysis,
    lcscMatches,
    inputTokens: vlmRes.inputTokens,
    outputTokens: vlmRes.outputTokens,
    reportJsonPath,
    ledgerPath,
  };
  await writeFile(reportJsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await ledger.record('RUN_COMPLETE', { reportJsonPath });
  return payload;
}
