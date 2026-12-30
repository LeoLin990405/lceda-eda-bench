import type { TrialSummaryRecord, Verdict } from '../core/types.js';
import { computeLatencyPercentiles } from './edd-metrics.js';

export type TaskComparisonStatus =
  | 'IMPROVED'
  | 'REGRESSED'
  | 'UNCHANGED_PASS'
  | 'UNCHANGED_FAIL'
  | 'INFRA_ERROR'
  | 'ONLY_IN_BASELINE'
  | 'ONLY_IN_CANDIDATE';

export interface TaskComparisonEntry {
  taskId: string;
  baselineVerdict: Verdict | null;
  candidateVerdict: Verdict | null;
  baselineScore: number | null;
  candidateScore: number | null;
  deltaScore: number | null;
  baselineDurationMs: number | null;
  candidateDurationMs: number | null;
  baselineTokens: number;
  candidateTokens: number;
  status: TaskComparisonStatus;
}

export interface AgentSideStats {
  label: string;
  trialsTotal: number;
  decisiveCount: number;
  passCount: number;
  errorCount: number;
  decisivePassRatePct: number;
  endToEndPassRatePct: number;
  avgScore: number;
  latencyP50Ms: number;
  totalTokens: number;
  totalUsd: number;
  usdPerVerifiedPass: number | null;
}

export interface AgentRunComparison {
  baseline: AgentSideStats;
  candidate: AgentSideStats;
  sharedTasks: number;
  improvedCount: number;
  regressedCount: number;
  unchangedPassCount: number;
  unchangedFailCount: number;
  infraErrorCount: number;
  deltaDecisivePassRatePct: number;
  deltaEndToEndPassRatePct: number;
  deltaAvgScore: number;
  deltaP50LatencyMs: number;
  deltaTokensPct: number | null;
  ciGate: 'PASS' | 'REGRESSION' | 'INCONCLUSIVE';
  tasks: TaskComparisonEntry[];
}

function summarizeSide(label: string, records: TrialSummaryRecord[]): AgentSideStats {
  let passCount = 0;
  let decisiveCount = 0;
  let errorCount = 0;
  let scoreSum = 0;
  let scoreCount = 0;
  let totalTokens = 0;
  let totalUsd = 0;
  const durations: number[] = [];

  for (const r of records) {
    durations.push(r.totalDurationMs);
    totalTokens += r.inputTokens + r.outputTokens;
    totalUsd += r.estimatedUsd;
    if (r.verdict === 'PASS') {
      passCount++;
      decisiveCount++;
      scoreSum += r.score;
      scoreCount++;
    } else if (r.verdict === 'FAIL') {
      decisiveCount++;
      scoreSum += r.score;
      scoreCount++;
    } else if (r.verdict === 'ERROR') {
      errorCount++;
    }
  }

  const total = records.length;
  const { p50 } = computeLatencyPercentiles(durations);
  return {
    label,
    trialsTotal: total,
    decisiveCount,
    passCount,
    errorCount,
    decisivePassRatePct: decisiveCount > 0 ? Number(((passCount / decisiveCount) * 100).toFixed(1)) : 0,
    endToEndPassRatePct: total > 0 ? Number(((passCount / total) * 100).toFixed(1)) : 0,
    avgScore: scoreCount > 0 ? Number((scoreSum / scoreCount).toFixed(1)) : 0,
    latencyP50Ms: p50,
    totalTokens,
    totalUsd: Number(totalUsd.toFixed(6)),
    usdPerVerifiedPass: passCount > 0 ? Number((totalUsd / passCount).toFixed(4)) : null,
  };
}

function indexLatestByTask(records: TrialSummaryRecord[]): Map<string, TrialSummaryRecord> {
  const map = new Map<string, TrialSummaryRecord>();
  const sorted = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.runId.localeCompare(b.runId));
  for (const r of sorted) {
    map.set(r.taskId, r);
  }
  return map;
}

export function compareAgentRuns(
  baselineRecords: TrialSummaryRecord[],
  candidateRecords: TrialSummaryRecord[],
  opts?: { baselineLabel?: string; candidateLabel?: string },
): AgentRunComparison {
  const baseMap = indexLatestByTask(baselineRecords);
  const candMap = indexLatestByTask(candidateRecords);
  const allTaskIds = [...new Set([...baseMap.keys(), ...candMap.keys()])].sort();

  const tasks: TaskComparisonEntry[] = [];
  let sharedTasks = 0;
  let improvedCount = 0;
  let regressedCount = 0;
  let unchangedPassCount = 0;
  let unchangedFailCount = 0;
  let infraErrorCount = 0;

  for (const taskId of allTaskIds) {
    const b = baseMap.get(taskId);
    const c = candMap.get(taskId);
    let status: TaskComparisonStatus;

    if (b && !c) {
      status = 'ONLY_IN_BASELINE';
    } else if (!b && c) {
      status = 'ONLY_IN_CANDIDATE';
    } else {
      sharedTasks++;
      const bv = b!.verdict;
      const cv = c!.verdict;
      if (bv === 'ERROR' || cv === 'ERROR' || bv === 'INCONCLUSIVE' || cv === 'INCONCLUSIVE') {
        status = 'INFRA_ERROR';
        infraErrorCount++;
      } else if (bv === 'FAIL' && cv === 'PASS') {
        status = 'IMPROVED';
        improvedCount++;
      } else if (bv === 'PASS' && cv === 'FAIL') {
        status = 'REGRESSED';
        regressedCount++;
      } else if (bv === 'PASS' && cv === 'PASS') {
        status = 'UNCHANGED_PASS';
        unchangedPassCount++;
      } else {
        status = 'UNCHANGED_FAIL';
        unchangedFailCount++;
      }
    }

    tasks.push({
      taskId,
      baselineVerdict: b?.verdict ?? null,
      candidateVerdict: c?.verdict ?? null,
      baselineScore: b ? b.score : null,
      candidateScore: c ? c.score : null,
      deltaScore: b && c ? Number((c.score - b.score).toFixed(1)) : null,
      baselineDurationMs: b ? b.totalDurationMs : null,
      candidateDurationMs: c ? c.totalDurationMs : null,
      baselineTokens: b ? b.inputTokens + b.outputTokens : 0,
      candidateTokens: c ? c.inputTokens + c.outputTokens : 0,
      status,
    });
  }

  const baseStats = summarizeSide(opts?.baselineLabel ?? 'baseline', [...baseMap.values()]);
  const candStats = summarizeSide(opts?.candidateLabel ?? 'candidate', [...candMap.values()]);
  const deltaDecisivePassRatePct = Number((candStats.decisivePassRatePct - baseStats.decisivePassRatePct).toFixed(1));
  const deltaEndToEndPassRatePct = Number((candStats.endToEndPassRatePct - baseStats.endToEndPassRatePct).toFixed(1));
  const deltaAvgScore = Number((candStats.avgScore - baseStats.avgScore).toFixed(1));
  const deltaP50LatencyMs = candStats.latencyP50Ms - baseStats.latencyP50Ms;
  const deltaTokensPct =
    baseStats.totalTokens > 0
      ? Number((((candStats.totalTokens - baseStats.totalTokens) / baseStats.totalTokens) * 100).toFixed(1))
      : null;

  let ciGate: 'PASS' | 'REGRESSION' | 'INCONCLUSIVE' = 'PASS';
  if (sharedTasks === 0) {
    ciGate = 'INCONCLUSIVE';
  } else if (regressedCount > 0 || deltaDecisivePassRatePct < 0) {
    ciGate = 'REGRESSION';
  } else if (infraErrorCount > 0 && improvedCount === 0 && unchangedPassCount === 0) {
    ciGate = 'INCONCLUSIVE';
  }

  return {
    baseline: baseStats,
    candidate: candStats,
    sharedTasks,
    improvedCount,
    regressedCount,
    unchangedPassCount,
    unchangedFailCount,
    infraErrorCount,
    deltaDecisivePassRatePct,
    deltaEndToEndPassRatePct,
    deltaAvgScore,
    deltaP50LatencyMs,
    deltaTokensPct,
    ciGate,
    tasks,
  };
}

export function renderAgentComparisonMarkdown(diff: AgentRunComparison): string {
  const fmtSigned = (n: number, suffix = ''): string => `${n > 0 ? '+' : ''}${n}${suffix}`;
  const gateBadge =
    diff.ciGate === 'PASS' ? '✅ PASS' : diff.ciGate === 'REGRESSION' ? '❌ REGRESSION' : '⚠️ INCONCLUSIVE';
  const lines: string[] = [
    `# EDA-Bench Agent A/B 回归对比报告 · ${diff.baseline.label} vs ${diff.candidate.label}`,
    '',
    `- **CI 门禁结论**：${gateBadge}（共同任务 ${diff.sharedTasks} 题：提升 ${diff.improvedCount} · 回归 ${diff.regressedCount} · 持平通过 ${diff.unchangedPassCount} · 持平失败 ${diff.unchangedFailCount} · 基础设施隔离 ${diff.infraErrorCount}）`,
    '',
    '| 指标 | Baseline (`' + diff.baseline.label + '`) | Candidate (`' + diff.candidate.label + '`) | 变化 (Δ) |',
    '|---|---:|---:|---:|',
    `| 决断通过率 (Capability) | ${diff.baseline.decisivePassRatePct}% (${diff.baseline.passCount}/${diff.baseline.decisiveCount}) | **${diff.candidate.decisivePassRatePct}%** (${diff.candidate.passCount}/${diff.candidate.decisiveCount}) | ${fmtSigned(diff.deltaDecisivePassRatePct, '%')} |`,
    `| 端到端可用率 (Reliability) | ${diff.baseline.endToEndPassRatePct}% (${diff.baseline.passCount}/${diff.baseline.trialsTotal}) | **${diff.candidate.endToEndPassRatePct}%** (${diff.candidate.passCount}/${diff.candidate.trialsTotal}) | ${fmtSigned(diff.deltaEndToEndPassRatePct, '%')} |`,
    `| 五层均分 | ${diff.baseline.avgScore} | **${diff.candidate.avgScore}** | ${fmtSigned(diff.deltaAvgScore)} |`,
    `| P50 耗时 | ${diff.baseline.latencyP50Ms} ms | ${diff.candidate.latencyP50Ms} ms | ${fmtSigned(diff.deltaP50LatencyMs, ' ms')} |`,
    `| 总 Token | ${diff.baseline.totalTokens} | ${diff.candidate.totalTokens} | ${diff.deltaTokensPct !== null ? fmtSigned(diff.deltaTokensPct, '%') : '—'} |`,
    '',
    '## 逐题回归明细',
    '',
    '| 任务 ID | Baseline | Candidate | 得分变化 | 状态 |',
    '|---|---|---|---|---|',
  ];

  for (const t of diff.tasks) {
    const bStr = t.baselineVerdict ? `${t.baselineVerdict} (${t.baselineScore})` : '—';
    const cStr = t.candidateVerdict ? `${t.candidateVerdict} (${t.candidateScore})` : '—';
    const dStr = t.deltaScore !== null ? fmtSigned(t.deltaScore) : '—';
    lines.push(`| \`${t.taskId}\` | ${bStr} | ${cStr} | ${dStr} | **${t.status}** |`);
  }
  return `${lines.join('\n')}\n`;
}

function escXml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function renderEvaluationBadgeSvg(opts: {
  label?: string;
  suiteId: string;
  passCount: number;
  totalCount: number;
  errorCount?: number;
}): string {
  const left = opts.label ?? 'EDA-Bench';
  const pct = opts.totalCount > 0 ? Math.round((opts.passCount / opts.totalCount) * 100) : 0;
  const right = `${opts.suiteId} ${opts.passCount}/${opts.totalCount} (${pct}%)`;
  const color =
    (opts.errorCount ?? 0) > 0
      ? '#B7791F'
      : pct >= 80
        ? '#1C7C54'
        : pct >= 50
          ? '#C87828'
          : '#C53030';
  const leftW = Math.max(76, left.length * 7.2 + 16);
  const rightW = Math.max(118, right.length * 6.8 + 18);
  const totalW = Math.round(leftW + rightW);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="22" role="img" aria-label="${escXml(left)}: ${escXml(right)}">
  <linearGradient id="g" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".08"/>
    <stop offset="1" stop-opacity=".12"/>
  </linearGradient>
  <clipPath id="r"><rect width="${totalW}" height="22" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${Math.round(leftW)}" height="22" fill="#181A1F"/>
    <rect x="${Math.round(leftW)}" width="${Math.round(rightW)}" height="22" fill="${color}"/>
    <rect width="${totalW}" height="22" fill="url(#g)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="600">
    <text x="${Math.round(leftW / 2)}" y="15">${escXml(left)}</text>
    <text x="${Math.round(leftW + rightW / 2)}" y="15">${escXml(right)}</text>
  </g>
</svg>
`;
}
