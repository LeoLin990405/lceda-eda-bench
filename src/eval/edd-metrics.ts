import type { ContextMode, TrialSummaryRecord, Verdict } from '../core/types.js';

export interface EddLabeledTrial {
  taskId: string;
  expectedVerdict: 'PASS' | 'FAIL';
  actualVerdict: Verdict;
  durationMs: number;
  /** Optional relative/source path recorded when collected from disk (e.g. unreadable Oracle report). */
  sourcePath?: string;
  /** Optional diagnostic message when an Oracle report could not be read, parsed, or validated. */
  readError?: string;
}

export interface EddConfusionMetrics {
  total: number;
  decisiveCount: number;
  truePositive: number; // expected FAIL & actual FAIL
  falseNegative: number; // expected FAIL & actual PASS
  trueNegative: number; // expected PASS & actual PASS
  falsePositive: number; // expected PASS & actual FAIL
  inconclusiveCount: number;
  errorCount: number;
  /** FP / (FP + TN), 0..100 */
  fprPct: number;
  /** FN / (FN + TP), 0..100 */
  fnrPct: number;
  /** TP / (TP + FP), 0..100 */
  precisionPct: number;
  /** TP / (TP + FN), 0..100 */
  recallPct: number;
  /** inconclusive / total, 0..100 */
  abstentionRatePct: number;
  /** error / total, 0..100 */
  infraErrorRatePct: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  /** Optional list of unreadable/invalid Oracle report paths folded into errorCount */
  unreadablePaths?: string[];
  /** INV-EDD-4: calibrationReady iff raw counts fp=0, fn=0, errorCount=0, inconclusiveCount=0, decisiveCount>=2 */
  calibrationReady: boolean;
}

export function computeLatencyPercentiles(values: number[]): { p50: number; p95: number } {
  if (values.length === 0) return { p50: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return Math.round(sorted[idx]!);
  };
  return { p50: pick(0.5), p95: pick(0.95) };
}

/**
 * Computes strict 4-state EDD confusion metrics enforcing SPEC-02 INV-EDD-1..4.
 * ERROR and INCONCLUSIVE never enter TP/FP/TN/FN denominators.
 */
export function computeEddConfusionMetrics(trials: EddLabeledTrial[]): EddConfusionMetrics {
  let tp = 0;
  let fn = 0;
  let tn = 0;
  let fp = 0;
  let inconclusiveCount = 0;
  let errorCount = 0;
  const unreadablePaths: string[] = [];

  for (const t of trials) {
    if (t.readError && t.sourcePath) {
      unreadablePaths.push(t.sourcePath);
    }
    if (t.actualVerdict === 'ERROR') {
      errorCount++;
      continue;
    }
    if (t.actualVerdict === 'INCONCLUSIVE') {
      inconclusiveCount++;
      continue;
    }
    if (t.actualVerdict !== 'PASS' && t.actualVerdict !== 'FAIL') {
      errorCount++;
      continue;
    }
    if (t.expectedVerdict === 'FAIL') {
      if (t.actualVerdict === 'FAIL') tp++;
      else fn++;
    } else {
      if (t.actualVerdict === 'PASS') tn++;
      else fp++;
    }
  }

  const total = trials.length;
  const decisiveCount = tp + fn + tn + fp;
  const fprPct = fp + tn > 0 ? Number(((fp / (fp + tn)) * 100).toFixed(2)) : 0;
  const fnrPct = fn + tp > 0 ? Number(((fn / (fn + tp)) * 100).toFixed(2)) : 0;
  const precisionPct = tp + fp > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(2)) : 100;
  const recallPct = tp + fn > 0 ? Number(((tp / (tp + fn)) * 100).toFixed(2)) : 100;
  const abstentionRatePct = total > 0 ? Number(((inconclusiveCount / total) * 100).toFixed(2)) : 0;
  const infraErrorRatePct = total > 0 ? Number(((errorCount / total) * 100).toFixed(2)) : 0;
  const { p50, p95 } = computeLatencyPercentiles(trials.map((t) => t.durationMs));

  // INV-EDD-4 (BUG-AUD-10): gate strictly on raw integer counts, never rounded display percentages
  const calibrationReady =
    decisiveCount >= 2 &&
    fp === 0 &&
    fn === 0 &&
    errorCount === 0 &&
    inconclusiveCount === 0;

  return {
    total,
    decisiveCount,
    truePositive: tp,
    falseNegative: fn,
    trueNegative: tn,
    falsePositive: fp,
    inconclusiveCount,
    errorCount,
    fprPct,
    fnrPct,
    precisionPct,
    recallPct,
    abstentionRatePct,
    infraErrorRatePct,
    latencyP50Ms: p50,
    latencyP95Ms: p95,
    ...(unreadablePaths.length > 0 ? { unreadablePaths } : {}),
    calibrationReady,
  };
}

export interface VendorLeaderboardRow {
  vendor: string;
  model: string;
  agentKind: string;
  contextMode: ContextMode;
  trialsTotal: number;
  trialsScored: number; // decisive + inconclusive (excludes ERROR)
  decisiveCount: number; // PASS + FAIL only
  passCount: number;
  failCount: number;
  inconclusiveCount: number;
  errorCount: number;
  /** INV-EDD-3: pure model capability over decisive PASS+FAIL runs */
  decisivePassRate: number;
  /** INV-EDD-3: operational reliability over ALL attempted runs (exposes flaky APIs) */
  endToEndPassRate: number;
  /** Kept as alias to decisivePassRate for report readability */
  verifiedPassRate: number;
  infraErrorRatePct: number;
  abstentionRatePct: number;
  avgScore: number;
  avgLatencyMs: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalTokens: number;
  totalUsd: number;
  usdPerVerifiedPass: number | null;
  tokensPerVerifiedPass: number | null;
  toolWastePct: number;
  avgConstraintRetentionPct: number | null;
  failureCounts: Record<string, number>;
}

/**
 * Computes Jev Cost-to-Outcome & INV-EDD-3 dual-denominator leaderboard rows.
 */
export function buildVendorLeaderboard(records: TrialSummaryRecord[]): VendorLeaderboardRow[] {
  const groups = new Map<string, TrialSummaryRecord[]>();
  for (const r of records) {
    const key = `${r.vendor}::${r.model}::${r.agentKind}::${r.contextMode}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(r);
  }

  const rows: VendorLeaderboardRow[] = [];
  for (const recs of groups.values()) {
    const sample = recs[0]!;
    const passCount = recs.filter((r) => r.verdict === 'PASS').length;
    const failCount = recs.filter((r) => r.verdict === 'FAIL').length;
    const inconclusiveCount = recs.filter((r) => r.verdict === 'INCONCLUSIVE').length;
    const errorCount = recs.filter((r) => r.verdict === 'ERROR').length;
    const decisiveCount = passCount + failCount;
    const scored = recs.filter((r) => r.verdict !== 'ERROR');
    const trialsScored = scored.length;
    const trialsTotal = recs.length;

    const decisivePassRate = decisiveCount > 0 ? (passCount / decisiveCount) * 100 : 0;
    const endToEndPassRate = trialsTotal > 0 ? (passCount / trialsTotal) * 100 : 0;
    const infraErrorRatePct = trialsTotal > 0 ? (errorCount / trialsTotal) * 100 : 0;
    const abstentionRatePct = trialsTotal > 0 ? (inconclusiveCount / trialsTotal) * 100 : 0;

    const avgScore =
      trialsScored > 0 ? scored.reduce((s, r) => s + r.score, 0) / trialsScored : 0;
    const avgLatencyMs =
      trialsTotal > 0 ? recs.reduce((s, r) => s + r.totalDurationMs, 0) / trialsTotal : 0;
    const { p50, p95 } = computeLatencyPercentiles(recs.map((r) => r.totalDurationMs));

    const totalTokens = recs.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0);
    const totalUsd = recs.reduce((s, r) => s + r.estimatedUsd, 0);
    const totalToolCalls = recs.reduce((s, r) => s + r.toolCalls, 0);
    const failedToolCalls = recs.reduce((s, r) => s + r.failedToolCalls, 0);

    const retVals = scored
      .map((r) => r.constraintRetentionPct)
      .filter((x): x is number => x !== null && Number.isFinite(x));
    const avgConstraintRetentionPct =
      retVals.length > 0 ? retVals.reduce((a, b) => a + b, 0) / retVals.length : null;

    const failureCounts: Record<string, number> = {};
    for (const r of recs) {
      if (r.failureMode !== 'NONE') {
        failureCounts[r.failureMode] = (failureCounts[r.failureMode] ?? 0) + 1;
      }
    }

    rows.push({
      vendor: sample.vendor,
      model: sample.model,
      agentKind: sample.agentKind,
      contextMode: sample.contextMode,
      trialsTotal,
      trialsScored,
      decisiveCount,
      passCount,
      failCount,
      inconclusiveCount,
      errorCount,
      decisivePassRate: Number(decisivePassRate.toFixed(1)),
      endToEndPassRate: Number(endToEndPassRate.toFixed(1)),
      verifiedPassRate: Number(decisivePassRate.toFixed(1)),
      infraErrorRatePct: Number(infraErrorRatePct.toFixed(1)),
      abstentionRatePct: Number(abstentionRatePct.toFixed(1)),
      avgScore: Number(avgScore.toFixed(1)),
      avgLatencyMs: Math.round(avgLatencyMs),
      latencyP50Ms: p50,
      latencyP95Ms: p95,
      totalTokens,
      totalUsd: Number(totalUsd.toFixed(5)),
      usdPerVerifiedPass: passCount > 0 ? Number((totalUsd / passCount).toFixed(5)) : null,
      tokensPerVerifiedPass: passCount > 0 ? Math.round(totalTokens / passCount) : null,
      toolWastePct:
        totalToolCalls > 0 ? Number(((failedToolCalls / totalToolCalls) * 100).toFixed(1)) : 0,
      avgConstraintRetentionPct:
        avgConstraintRetentionPct !== null ? Number(avgConstraintRetentionPct.toFixed(1)) : null,
      failureCounts,
    });
  }

  rows.sort((a, b) => {
    if (b.endToEndPassRate !== a.endToEndPassRate) return b.endToEndPassRate - a.endToEndPassRate;
    if (b.decisivePassRate !== a.decisivePassRate) return b.decisivePassRate - a.decisivePassRate;
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return (a.usdPerVerifiedPass ?? Infinity) - (b.usdPerVerifiedPass ?? Infinity);
  });
  return rows;
}
