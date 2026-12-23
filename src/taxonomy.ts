import type { ContextMode, JudgeReport, Verdict } from './types.js';

export type FailureMode =
  | 'NONE'
  | 'FORMAT_CORRUPTION'
  | 'LAYOUT_OVERLAP'
  | 'ELECTRICAL_DRC'
  | 'TOPOLOGY_DISCONNECT'
  | 'POWER_SHORT'
  | 'CONSTRAINT_DRIFT'
  | 'MISSING_COMPONENT'
  | 'INFRA_ERROR'
  | 'INCONCLUSIVE';

export interface TaxonomyResult {
  primary: FailureMode;
  secondary: FailureMode[];
}

export function classifyFailure(report: JudgeReport): TaxonomyResult {
  if (report.verdict === 'PASS') return { primary: 'NONE', secondary: [] };
  if (report.verdict === 'ERROR') return { primary: 'INFRA_ERROR', secondary: [] };

  const modes: FailureMode[] = [];
  const add = (m: FailureMode): void => {
    if (!modes.includes(m)) modes.push(m);
  };

  for (const layer of report.layers) {
    if (layer.verdict === 'ERROR') {
      add('INFRA_ERROR');
      continue;
    }
    if (layer.verdict !== 'FAIL') continue;

    if (layer.layer === 'L1_FORMAT') add('FORMAT_CORRUPTION');
    else if (layer.layer === 'L2_CONSISTENCY_LAYOUT') add('LAYOUT_OVERLAP');
    else if (layer.layer === 'L3_DRC') add('ELECTRICAL_DRC');
    else if (layer.layer === 'L4_TOPOLOGY_BOM') {
      for (const f of layer.findings) {
        if (f.code === 'SHORT_CIRCUIT') add('POWER_SHORT');
        else if (f.code === 'BOM_VALUE_MISMATCH' || f.code === 'BOM_SUPPLIER_MISMATCH') {
          add('CONSTRAINT_DRIFT');
        } else if (f.code === 'MISSING_COMPONENT' || f.code === 'BOM_COMPONENT_MISSING') {
          add('MISSING_COMPONENT');
        } else if (
          f.code === 'NET_DISCONNECTED' ||
          f.code === 'PIN_UNCONNECTED' ||
          f.code === 'PIN_NOT_FOUND' ||
          f.code === 'NET_NAME_MISMATCH'
        ) {
          add('TOPOLOGY_DISCONNECT');
        }
      }
      if (modes.length === 0) add('TOPOLOGY_DISCONNECT');
    }
  }

  if (modes.length === 0) {
    return {
      primary: report.verdict === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'ELECTRICAL_DRC',
      secondary: [],
    };
  }
  return { primary: modes[0]!, secondary: modes.slice(1) };
}

export interface TrialSummaryRecord {
  runId: string;
  timestamp: string;
  vendor: string;
  model: string;
  agentKind: 'reference-harness' | 'byo-agent' | 'oracle';
  contextMode: ContextMode;
  taskId: string;
  taskCategory?: string;
  verdict: Verdict;
  score: number;
  failureMode: FailureMode;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  turns: number;
  toolCalls: number;
  failedToolCalls: number;
  constraintRetentionPct: number | null;
  ledgerVerified: boolean;
  reproCommand: string;
  schematicPngRelPath?: string;
}

export interface VendorLeaderboardRow {
  vendor: string;
  model: string;
  agentKind: string;
  contextMode: ContextMode;
  trialsTotal: number;
  trialsScored: number; // excludes ERROR
  passCount: number;
  failCount: number;
  inconclusiveCount: number;
  errorCount: number;
  verifiedPassRate: number; // 0..100 over scored trials
  avgScore: number; // 0..100 over scored trials
  avgLatencyMs: number;
  totalTokens: number;
  totalUsd: number;
  /** Jev Cost-to-Outcome: USD spent per verified PASS (null if 0 passes) */
  usdPerVerifiedPass: number | null;
  tokensPerVerifiedPass: number | null;
  /** Tool waste ratio: failed tool calls / total tool calls (0..100%) */
  toolWastePct: number;
  avgConstraintRetentionPct: number | null;
  failureCounts: Record<string, number>;
}

/**
 * Computes Jev Cost-to-Outcome leaderboard rows grouped by (vendor, model, agentKind, contextMode).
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
    const scored = recs.filter((r) => r.verdict !== 'ERROR');
    const trialsScored = scored.length;

    const verifiedPassRate = trialsScored > 0 ? (passCount / trialsScored) * 100 : 0;
    const avgScore =
      trialsScored > 0 ? scored.reduce((s, r) => s + r.score, 0) / trialsScored : 0;
    const avgLatencyMs =
      recs.length > 0 ? recs.reduce((s, r) => s + r.totalDurationMs, 0) / recs.length : 0;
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
      trialsTotal: recs.length,
      trialsScored,
      passCount,
      failCount,
      inconclusiveCount,
      errorCount,
      verifiedPassRate: Number(verifiedPassRate.toFixed(1)),
      avgScore: Number(avgScore.toFixed(1)),
      avgLatencyMs: Math.round(avgLatencyMs),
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
    if (b.verifiedPassRate !== a.verifiedPassRate) return b.verifiedPassRate - a.verifiedPassRate;
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return (a.usdPerVerifiedPass ?? Infinity) - (b.usdPerVerifiedPass ?? Infinity);
  });
  return rows;
}
