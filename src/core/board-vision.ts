import { z } from 'zod';

export type BoardVisionMode = 'inventory_silkscreen' | 'design_vs_pcba';

export interface Point2D {
  x: number;
  y: number;
}

export interface TileBox {
  id: string;
  row: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  normBox: [number, number, number, number];
}

export const VisionComponentSchema = z.object({
  designatorGuess: z.string().trim().optional().default(''),
  silkscreenMarking: z.string().trim().min(1),
  category: z
    .enum(['mcu_soc', 'pmic_power', 'memory', 'wireless_rf', 'interface_phy', 'connector', 'passive', 'crystal', 'other'])
    .optional()
    .default('other'),
  packageGuess: z.string().trim().optional().default('unknown'),
  confidence: z.number().min(0).max(1).optional().default(0.75),
  bboxNorm: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  notes: z.string().trim().optional().default(''),
});

export const VisionDefectSchema = z.object({
  kind: z
    .enum([
      'missing_part',
      'misaligned',
      'polarity_suspect',
      'solder_bridge',
      'tombstone',
      'silkscreen_mismatch',
      'damage',
      'other',
    ])
    .optional()
    .default('other'),
  severity: z.enum(['error', 'warn', 'info']).optional().default('warn'),
  locationLabel: z.string().trim().min(1),
  bboxNorm: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  rationale: z.string().trim().min(1),
});

export const BoardVisionAnalysisSchema = z.object({
  boardIdentityGuess: z.string().trim().optional().default(''),
  estimatedComplexity: z.string().trim().optional().default(''),
  detectedComponents: z.array(VisionComponentSchema).default([]),
  suspectedDefects: z.array(VisionDefectSchema).default([]),
  powerAndInterfaces: z.array(z.string().trim()).default([]),
  overallNotes: z.string().trim().optional().default(''),
});

export type VisionComponent = z.infer<typeof VisionComponentSchema>;
export type VisionDefect = z.infer<typeof VisionDefectSchema>;
export type BoardVisionAnalysis = z.infer<typeof BoardVisionAnalysisSchema>;

/**
 * Plans overlapping high-resolution tile boxes for 24MP–60MP DSLR PCB photos
 * so fine 0402/QFN/BGA laser markings are never truncated across tile boundaries.
 * Pure math, zero I/O (INV-SDD-1).
 */
export function planHighResTileGrid(
  imageWidth: number,
  imageHeight: number,
  opts?: { targetTilePx?: number; overlapRatio?: number; maxTiles?: number },
): TileBox[] {
  const w = Math.max(1, Math.round(imageWidth));
  const h = Math.max(1, Math.round(imageHeight));
  const targetTilePx = Math.max(256, Math.round(opts?.targetTilePx ?? 1600));
  const overlapRatio = Math.min(0.4, Math.max(0.05, opts?.overlapRatio ?? 0.15));
  const maxTiles = Math.max(1, Math.round(opts?.maxTiles ?? 16));

  let cols = Math.max(1, Math.ceil(w / targetTilePx));
  let rows = Math.max(1, Math.ceil(h / targetTilePx));
  while (cols * rows > maxTiles) {
    if (cols >= rows && cols > 1) cols--;
    else if (rows > 1) rows--;
    else break;
  }

  const tileW = cols === 1 ? w : Math.min(w, Math.ceil(w / (cols - (cols - 1) * overlapRatio)));
  const tileH = rows === 1 ? h : Math.min(h, Math.ceil(h / (rows - (rows - 1) * overlapRatio)));
  const stepX = cols === 1 ? 0 : (w - tileW) / (cols - 1);
  const stepY = rows === 1 ? 0 : (h - tileH) / (rows - 1);

  const tiles: TileBox[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = Math.round(c * stepX);
      const y = Math.round(r * stepY);
      const bw = Math.min(tileW, w - x);
      const bh = Math.min(tileH, h - y);
      tiles.push({
        id: `R${r + 1}C${c + 1}`,
        row: r,
        col: c,
        x,
        y,
        width: bw,
        height: bh,
        normBox: [
          Number((x / w).toFixed(4)),
          Number((y / h).toFixed(4)),
          Number(((x + bw) / w).toFixed(4)),
          Number(((y + bh) / h).toFixed(4)),
        ],
      });
    }
  }
  return tiles;
}

/**
 * Solves an 8-DOF projective homography matrix H (3x3 row-major) mapping 4 source
 * board corners to 4 destination corners using Gaussian elimination with partial pivoting.
 * Pure math, zero I/O (INV-SDD-1).
 */
export function computeHomography3x3(src: Point2D[], dst: Point2D[]): number[] | null {
  if (src.length !== 4 || dst.length !== 4) return null;
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const s = src[i]!;
    const d = dst[i]!;
    A.push([s.x, s.y, 1, 0, 0, 0, -d.x * s.x, -d.x * s.y]);
    b.push(d.x);
    A.push([0, 0, 0, s.x, s.y, 1, -d.y * s.x, -d.y * s.y]);
    b.push(d.y);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotVal = Math.abs(A[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r]![col]!);
      if (v > pivotVal) {
        pivotVal = v;
        pivotRow = r;
      }
    }
    if (pivotVal < 1e-10) return null;
    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow]!, A[col]!];
      [b[col], b[pivotRow]] = [b[pivotRow]!, b[col]!];
    }

    const diag = A[col]![col]!;
    for (let j = col; j < n; j++) A[col]![j]! /= diag;
    b[col]! /= diag;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = A[r]![col]!;
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = col; j < n; j++) A[r]![j]! -= factor * A[col]![j]!;
      b[r]! -= factor * b[col]!;
    }
  }

  return [b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!, 1];
}

export function applyHomography(H: number[], pt: Point2D): Point2D | null {
  if (H.length !== 9) return null;
  const w = H[6]! * pt.x + H[7]! * pt.y + H[8]!;
  if (Math.abs(w) < 1e-10) return null;
  return {
    x: (H[0]! * pt.x + H[1]! * pt.y + H[2]!) / w,
    y: (H[3]! * pt.x + H[4]! * pt.y + H[5]!) / w,
  };
}

/**
 * Extracts a clean searchable IC/part token from a laser-etched PCB silkscreen marking
 * (e.g. "RK3566 2345A" -> "RK3566", "RP2350A / QFN60" -> "RP2350A", "AMS1117-3.3" -> "AMS1117-3.3").
 */
export function normalizeSilkscreenQuery(marking: string): string {
  const cleaned = marking
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[()[\],;]/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  // Prefer the first token containing both letters and digits of length >= 4
  const primary = tokens.find((t) => /[A-Za-z]/.test(t) && /\d/.test(t) && t.length >= 4) ?? tokens[0] ?? '';
  return primary.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.+-]+$/g, '').slice(0, 32);
}

/**
 * Builds deterministic structured JSON instructions for multimodal PCB optical inspection.
 */
export function buildBoardVisionPrompt(
  mode: BoardVisionMode,
  ctx?: {
    boardLabel?: string;
    regionLabel?: string;
    expectedBomSummary?: string;
  },
): { system: string; user: string } {
  const system = [
    'You are a senior SMT/PCBA Optical Inspection (AOI) and hardware reverse-engineering engineer.',
    'Analyze the provided high-resolution PCB photograph(s) strictly from visual evidence.',
    'NEVER invent silkscreen text you cannot actually read; if partially blurry, lower confidence and note it.',
    'Return ONLY a valid JSON object matching this schema (no markdown fences, no extra prose):',
    '{',
    '  "boardIdentityGuess": "string",',
    '  "estimatedComplexity": "string",',
    '  "detectedComponents": [',
    '    { "designatorGuess": "U1", "silkscreenMarking": "RP2350A", "category": "mcu_soc|pmic_power|memory|wireless_rf|interface_phy|connector|passive|crystal|other", "packageGuess": "QFN-60", "confidence": 0.92, "bboxNorm": [x1, y1, x2, y2], "notes": "string" }',
    '  ],',
    '  "suspectedDefects": [',
    '    { "kind": "missing_part|misaligned|polarity_suspect|solder_bridge|tombstone|silkscreen_mismatch|damage|other", "severity": "error|warn|info", "locationLabel": "U2 pin 1", "bboxNorm": [x1, y1, x2, y2], "rationale": "string" }',
    '  ],',
    '  "powerAndInterfaces": ["USB-C", "DDR4", "GbE"],',
    '  "overallNotes": "concise Chinese engineering summary"',
    '}',
    'Coordinates in bboxNorm must be normalized [0..1] relative to the inspected photo/crop.',
  ].join('\n');

  const lines: string[] = [];
  if (mode === 'design_vs_pcba') {
    lines.push(
      'Mode: DESIGN_VS_PCBA Optical AOI. Image 1 (when provided) is the CAD/Gerber reference render; the final image is the real DSLR PCBA photograph (or ROI crop).',
      'Compare populated parts, polarity dots/notches, alignment, solder bridges, and missing components.',
    );
  } else {
    lines.push(
      'Mode: REAL_BOARD_SILKSCREEN_INVENTORY. Inspect this high-resolution DSLR photograph (or zoomed ROI crop) of a real PCB.',
      'Extract every readable IC/regulator/flash/PHY/connector marking with accurate package guesses and normalized bounding boxes, plus any visible soldering/assembly anomalies.',
    );
  }
  if (ctx?.boardLabel) lines.push(`Board Label: ${ctx.boardLabel}`);
  if (ctx?.regionLabel) lines.push(`Inspected Region: ${ctx.regionLabel}`);
  if (ctx?.expectedBomSummary) lines.push(`Expected BOM Context:\n${ctx.expectedBomSummary}`);

  return { system, user: lines.join('\n') };
}

/**
 * Extracts and Zod-validates structured `BoardVisionAnalysis` from raw VLM output.
 */
export function parseBoardVisionJson(rawText: string): {
  ok: boolean;
  analysis: BoardVisionAnalysis;
  parseWarning?: string;
} {
  const empty: BoardVisionAnalysis = {
    boardIdentityGuess: '',
    estimatedComplexity: '',
    detectedComponents: [],
    suspectedDefects: [],
    powerAndInterfaces: [],
    overallNotes: '',
  };
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, analysis: empty, parseWarning: 'Empty vision response' };

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenceMatch?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { ok: false, analysis: { ...empty, overallNotes: trimmed.slice(0, 600) }, parseWarning: 'No JSON object found' };
  }

  try {
    const rawObj = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    const parsed = BoardVisionAnalysisSchema.safeParse(rawObj);
    if (parsed.success) {
      return { ok: true, analysis: parsed.data };
    }
    return {
      ok: false,
      analysis: { ...empty, overallNotes: trimmed.slice(0, 600) },
      parseWarning: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    };
  } catch (err) {
    // Best-effort recovery of complete component objects if a reasoning model hit maxOutputTokens mid-JSON
    const recovered: VisionComponent[] = [];
    const compMatches = candidate.matchAll(/\{[^{}]*"silkscreenMarking"\s*:\s*"[^"]+"[^{}]*\}/g);
    for (const m of compMatches) {
      try {
        const obj = VisionComponentSchema.safeParse(JSON.parse(m[0]!));
        if (obj.success) recovered.push(obj.data);
      } catch {
        // ignore incomplete object
      }
    }
    return {
      ok: recovered.length > 0,
      analysis: { ...empty, detectedComponents: recovered, overallNotes: trimmed.slice(0, 600) },
      parseWarning: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Remaps a tile-local normalized bounding box [x1,y1,x2,y2] back to full-board [0..1] space.
 */
export function mapTileBboxToBoard(
  bboxNorm: [number, number, number, number] | undefined,
  tileNormBox: [number, number, number, number],
): [number, number, number, number] | undefined {
  if (!bboxNorm || bboxNorm.length !== 4) return undefined;
  const [tx1, ty1, tx2, ty2] = tileNormBox;
  const tw = tx2 - tx1;
  const th = ty2 - ty1;
  const clamp01 = (v: number): number => Number(Math.max(0, Math.min(1, v)).toFixed(4));
  return [
    clamp01(tx1 + bboxNorm[0] * tw),
    clamp01(ty1 + bboxNorm[1] * th),
    clamp01(tx1 + bboxNorm[2] * tw),
    clamp01(ty1 + bboxNorm[3] * th),
  ];
}

function boxIou(a?: [number, number, number, number], b?: [number, number, number, number]): number {
  if (!a || !b) return 0;
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function boxCenterDist(a?: [number, number, number, number], b?: [number, number, number, number]): number {
  if (!a || !b) return 1;
  const cxA = (a[0] + a[2]) / 2;
  const cyA = (a[1] + a[3]) / 2;
  const cxB = (b[0] + b[2]) / 2;
  const cyB = (b[1] + b[3]) / 2;
  return Math.hypot(cxA - cxB, cyA - cyB);
}

/**
 * Merges and deduplicates multi-tile high-res DSLR inspection results across overlapping
 * tile borders into one canonical full-board `BoardVisionAnalysis` (pure, zero I/O — INV-SDD-1).
 */
export function mergeMultiTileVisionAnalyses(
  tileResults: Array<{
    tileId: string;
    tileNormBox: [number, number, number, number];
    analysis: BoardVisionAnalysis;
  }>,
): BoardVisionAnalysis {
  const mergedComps: VisionComponent[] = [];
  const mergedDefects: VisionDefect[] = [];
  const interfaces = new Set<string>();
  const identityVotes: string[] = [];
  const notes: string[] = [];

  for (const tr of tileResults) {
    if (tr.analysis.boardIdentityGuess) identityVotes.push(tr.analysis.boardIdentityGuess);
    if (tr.analysis.overallNotes) notes.push(`[${tr.tileId}] ${tr.analysis.overallNotes}`);
    for (const p of tr.analysis.powerAndInterfaces ?? []) {
      if (p.trim()) interfaces.add(p.trim());
    }

    for (const comp of tr.analysis.detectedComponents ?? []) {
      const fullBox = mapTileBboxToBoard(comp.bboxNorm, tr.tileNormBox);
      const normKey = normalizeSilkscreenQuery(comp.silkscreenMarking).toUpperCase();
      const dupIdx = mergedComps.findIndex((existing) => {
        const exKey = normalizeSilkscreenQuery(existing.silkscreenMarking).toUpperCase();
        if (!normKey || normKey !== exKey) return false;
        if (!fullBox || !existing.bboxNorm) return true;
        return boxIou(existing.bboxNorm, fullBox) >= 0.25 || boxCenterDist(existing.bboxNorm, fullBox) < 0.08;
      });
      const candidate: VisionComponent = { ...comp, bboxNorm: fullBox };
      if (dupIdx >= 0) {
        if ((candidate.confidence ?? 0) > (mergedComps[dupIdx]!.confidence ?? 0)) {
          mergedComps[dupIdx] = candidate;
        }
      } else {
        mergedComps.push(candidate);
      }
    }

    for (const def of tr.analysis.suspectedDefects ?? []) {
      const fullBox = mapTileBboxToBoard(def.bboxNorm, tr.tileNormBox);
      const dup = mergedDefects.some(
        (ex) =>
          ex.kind === def.kind &&
          (boxIou(ex.bboxNorm, fullBox) >= 0.25 || boxCenterDist(ex.bboxNorm, fullBox) < 0.06),
      );
      if (!dup) mergedDefects.push({ ...def, bboxNorm: fullBox });
    }
  }

  return {
    boardIdentityGuess: identityVotes[0] ?? '',
    estimatedComplexity: tileResults.find((t) => t.analysis.estimatedComplexity)?.analysis.estimatedComplexity ?? '',
    detectedComponents: mergedComps,
    suspectedDefects: mergedDefects,
    powerAndInterfaces: [...interfaces],
    overallNotes: notes.slice(0, 6).join(' '),
  };
}
