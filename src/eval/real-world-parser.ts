import { z } from 'zod';

export interface RealWorldBoardStressRecord {
  boardName: string;
  upstreamRepo: string;
  license: string;
  description: string;
  sheets: number;
  rawUpstreamL1Errors: number;
  v012ResidualL1Errors: number;
  v1HardenedL1Errors: number;
  auditDurationMs: number;
  verdict: string;
  score: number;
  layerVerdicts: Record<string, string>;
  l4Metrics: {
    componentCount?: number;
    netCount?: number;
    pcbCopperLayers?: number;
    dfmBoardWidthMm?: number;
    dfmBoardHeightMm?: number;
    pcbTrackSegments?: number;
    pcbViaCount?: number;
    dfmTotalHoles?: number;
    pcbGerberBytes?: number;
    dfmPassed?: boolean;
  };
  l4FindingCodes: string[];
}

export interface RealWorldStressReport {
  schemaVersion: 'eda-bench.real-world-stress/v1';
  generatedAt: string;
  cliVersion: string;
  converter: string;
  summary: {
    boardsTested: number;
    uniqueRepositories: number;
    totalRawUpstreamL1Errors: number;
    totalV012ResidualL1Errors: number;
    totalV1HardenedL1Errors: number;
    l1PassRateBeforePct: number;
    l1PassRateAfterPct: number;
    infraErrorCountBeforeFix: number;
    infraErrorCountAfterFix: number;
    realWorldBugsUncoveredAndFixed: string[];
  };
  boards: RealWorldBoardStressRecord[];
}

const nonNeg = z.number().finite().nonnegative();

const RealWorldStressSchema = z.object({
  schemaVersion: z.literal('eda-bench.real-world-stress/v1'),
  generatedAt: z.string().trim().min(1),
  cliVersion: z.string().trim().min(1),
  converter: z.string().trim().min(1),
  summary: z.object({
    boardsTested: nonNeg,
    uniqueRepositories: nonNeg,
    totalRawUpstreamL1Errors: nonNeg,
    totalV012ResidualL1Errors: nonNeg,
    totalV1HardenedL1Errors: nonNeg,
    l1PassRateBeforePct: nonNeg,
    l1PassRateAfterPct: nonNeg,
    infraErrorCountBeforeFix: nonNeg,
    infraErrorCountAfterFix: nonNeg,
    realWorldBugsUncoveredAndFixed: z.array(z.string()),
  }),
  boards: z.array(
    z.object({
      boardName: z.string().trim().min(1),
      upstreamRepo: z.string().trim().min(1),
      license: z.string().trim().min(1),
      description: z.string().trim().min(1),
      sheets: nonNeg,
      rawUpstreamL1Errors: nonNeg,
      v012ResidualL1Errors: nonNeg,
      v1HardenedL1Errors: nonNeg,
      auditDurationMs: nonNeg,
      verdict: z.string().trim().min(1),
      score: nonNeg,
      layerVerdicts: z.record(z.string(), z.string()),
      l4Metrics: z
        .object({
          componentCount: nonNeg.optional(),
          netCount: nonNeg.optional(),
          pcbCopperLayers: nonNeg.optional(),
          dfmBoardWidthMm: nonNeg.optional(),
          dfmBoardHeightMm: nonNeg.optional(),
          pcbTrackSegments: nonNeg.optional(),
          pcbViaCount: nonNeg.optional(),
          dfmTotalHoles: nonNeg.optional(),
          pcbGerberBytes: nonNeg.optional(),
          dfmPassed: z.boolean().optional(),
        })
        .passthrough(),
      l4FindingCodes: z.array(z.string()),
    }),
  ),
});

/**
 * Pure Zod-validated parser for `reports/real-world-stress.json`.
 * Zero filesystem/network I/O (INV-SDD-1).
 */
export function parseRealWorldStressJson(rawJson: string): RealWorldStressReport | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const result = RealWorldStressSchema.safeParse(parsed);
  return result.success ? result.data : null;
}
