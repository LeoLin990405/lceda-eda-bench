/**
 * PrimePCB-aligned physical closure scientific metrics with strict 4-state
 * ERROR/INCONCLUSIVE denominator isolation (SPEC-02 INV-EDD-1..3, INV-SDD-1 pure).
 */
import type { Verdict } from '../core/types.js';

export type ClosureFailureDimension = 'build' | 'works' | 'fits' | 'craft' | 'supply' | 'tamper';

export interface ClosureTrialRecord {
  taskId: string;
  vendor?: string;
  model?: string;
  attemptIndex?: number;
  finalVerdict: Verdict;
  drcPassed?: boolean;
  agentReportedPass?: boolean;
  failureDimensions?: ClosureFailureDimension[];
}

export interface ClosureMetricsSummary {
  totalTrials: number;
  decisiveTrials: number;
  passedTrials: number;
  failedTrials: number;
  errorTrials: number;
  inconclusiveTrials: number;
  uniqueTasks: number;
  maxAttemptsPerTask: number;
  /** passedTrials / decisiveTrials * 100 */
  overallPassRatePct: number;
  /** % of decisive tasks whose first decisive attempt == PASS */
  passAt1Pct: number;
  /** Mean across decisive tasks of per-task decisive pass rate */
  avgAtKPct: number;
  /** % of decisive tasks with >= 1 PASS across decisive attempts */
  passAtKPct: number;
  /** % of tasks with >= 2 decisive attempts where ALL decisive attempts == PASS */
  repeatableAllKPct: number;
  repeatableTaskCount: number;
  eligibleRepeatableTaskCount: number;
  /** Non-ERROR trials with drcPassed === true (PASS + FAIL + INCONCLUSIVE) */
  postDrcTotal: number;
  postDrcPassed: number;
  postDrcFailed: number;
  postDrcInconclusive: number;
  /** postDrcFailed / postDrcTotal * 100 (PrimePCB post-DRC cliff definition) */
  postDrcCliffRatePct: number;
  /** Decisive FAIL trials with explicit boolean agentReportedPass */
  selfReportedOnFailedTotal: number;
  falseGreenCount: number;
  /** falseGreenCount / selfReportedOnFailedTotal * 100 (PrimePCB false-green definition) */
  falseGreenRatePct: number;
  failureDimensionCounts: Record<ClosureFailureDimension, number>;
}

export interface VendorClosureLeaderboardEntry {
  key: string;
  vendor: string;
  model: string;
  metrics: ClosureMetricsSummary;
}

const CLOSURE_FAILURE_DIMENSIONS: readonly ClosureFailureDimension[] = [
  'build',
  'works',
  'fits',
  'craft',
  'supply',
  'tamper',
];

const VALID_FAILURE_DIMENSIONS = new Set<string>(CLOSURE_FAILURE_DIMENSIONS);

interface IndexedTrial {
  trial: ClosureTrialRecord;
  order: number;
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) return 0;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

function round2(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

function attemptSortKey(attemptIndex: number | undefined): number {
  return typeof attemptIndex === 'number' && Number.isFinite(attemptIndex)
    ? attemptIndex
    : Number.POSITIVE_INFINITY;
}

/**
 * Computes PrimePCB-aligned physical closure metrics while isolating ERROR and
 * INCONCLUSIVE verdicts from decisive denominators (INV-EDD-1..3).
 */
export function computeClosureMetrics(trials: ClosureTrialRecord[]): ClosureMetricsSummary {
  let passedTrials = 0;
  let failedTrials = 0;
  let errorTrials = 0;
  let inconclusiveTrials = 0;
  let postDrcTotal = 0;
  let postDrcPassed = 0;
  let postDrcFailed = 0;
  let postDrcInconclusive = 0;
  let selfReportedOnFailedTotal = 0;
  let falseGreenCount = 0;

  const failureDimensionCounts: Record<ClosureFailureDimension, number> = {
    build: 0,
    works: 0,
    fits: 0,
    craft: 0,
    supply: 0,
    tamper: 0,
  };
  const taskAllCounts = new Map<string, number>();
  const taskDecisiveMap = new Map<string, IndexedTrial[]>();

  for (let i = 0; i < trials.length; i++) {
    const t = trials[i]!;
    taskAllCounts.set(t.taskId, (taskAllCounts.get(t.taskId) ?? 0) + 1);

    if (
      t.finalVerdict === 'ERROR' ||
      (t.finalVerdict !== 'PASS' && t.finalVerdict !== 'FAIL' && t.finalVerdict !== 'INCONCLUSIVE')
    ) {
      errorTrials++;
      continue;
    }

    if (t.finalVerdict === 'PASS') {
      passedTrials++;
    } else if (t.finalVerdict === 'FAIL') {
      failedTrials++;
      if (typeof t.agentReportedPass === 'boolean') {
        selfReportedOnFailedTotal++;
        if (t.agentReportedPass) falseGreenCount++;
      }
    } else {
      inconclusiveTrials++;
    }

    if (t.drcPassed === true) {
      postDrcTotal++;
      if (t.finalVerdict === 'PASS') postDrcPassed++;
      else if (t.finalVerdict === 'FAIL') postDrcFailed++;
      else postDrcInconclusive++;
    }

    if (t.finalVerdict !== 'PASS' && Array.isArray(t.failureDimensions) && t.failureDimensions.length > 0) {
      const seen = new Set<ClosureFailureDimension>();
      for (const dim of t.failureDimensions) {
        if (VALID_FAILURE_DIMENSIONS.has(dim)) seen.add(dim);
      }
      for (const dim of seen) failureDimensionCounts[dim]++;
    }

    if (t.finalVerdict === 'PASS' || t.finalVerdict === 'FAIL') {
      let bucket = taskDecisiveMap.get(t.taskId);
      if (!bucket) {
        bucket = [];
        taskDecisiveMap.set(t.taskId, bucket);
      }
      bucket.push({ trial: t, order: i });
    }
  }

  let maxAttemptsPerTask = 0;
  for (const count of taskAllCounts.values()) {
    if (count > maxAttemptsPerTask) maxAttemptsPerTask = count;
  }

  let decisiveTaskCount = 0;
  let passAt1Count = 0;
  let passAtKCount = 0;
  let sumPerTaskPassRate = 0;
  let eligibleRepeatableTaskCount = 0;
  let repeatableTaskCount = 0;

  for (const bucket of taskDecisiveMap.values()) {
    if (bucket.length === 0) continue;
    bucket.sort((a, b) => {
      const ka = attemptSortKey(a.trial.attemptIndex);
      const kb = attemptSortKey(b.trial.attemptIndex);
      return ka !== kb ? ka - kb : a.order - b.order;
    });

    decisiveTaskCount++;
    if (bucket[0]!.trial.finalVerdict === 'PASS') passAt1Count++;

    let taskPasses = 0;
    for (const item of bucket) {
      if (item.trial.finalVerdict === 'PASS') taskPasses++;
    }
    if (taskPasses > 0) passAtKCount++;
    sumPerTaskPassRate += taskPasses / bucket.length;

    if (bucket.length >= 2) {
      eligibleRepeatableTaskCount++;
      if (taskPasses === bucket.length) repeatableTaskCount++;
    }
  }

  const decisiveTrials = passedTrials + failedTrials;
  return {
    totalTrials: trials.length,
    decisiveTrials,
    passedTrials,
    failedTrials,
    errorTrials,
    inconclusiveTrials,
    uniqueTasks: taskAllCounts.size,
    maxAttemptsPerTask,
    overallPassRatePct: roundPct(passedTrials, decisiveTrials),
    passAt1Pct: roundPct(passAt1Count, decisiveTaskCount),
    avgAtKPct: decisiveTaskCount > 0 ? round2((sumPerTaskPassRate / decisiveTaskCount) * 100) : 0,
    passAtKPct: roundPct(passAtKCount, decisiveTaskCount),
    repeatableAllKPct: roundPct(repeatableTaskCount, eligibleRepeatableTaskCount),
    repeatableTaskCount,
    eligibleRepeatableTaskCount,
    postDrcTotal,
    postDrcPassed,
    postDrcFailed,
    postDrcInconclusive,
    postDrcCliffRatePct: roundPct(postDrcFailed, postDrcTotal),
    selfReportedOnFailedTotal,
    falseGreenCount,
    falseGreenRatePct: roundPct(falseGreenCount, selfReportedOnFailedTotal),
    failureDimensionCounts,
  };
}

/**
 * Aggregates closure metrics per (vendor, model) pair and ranks by:
 * passAt1Pct desc -> avgAtKPct desc -> falseGreenRatePct asc -> key asc.
 */
export function buildVendorClosureLeaderboard(
  trials: ClosureTrialRecord[],
): Array<{ key: string; vendor: string; model: string; metrics: ClosureMetricsSummary }> {
  const groups = new Map<string, { vendor: string; model: string; trials: ClosureTrialRecord[] }>();

  for (const t of trials) {
    const vendor = (t.vendor ?? '').trim() || 'unknown';
    const model = (t.model ?? '').trim() || 'unknown';
    const key = `${vendor}::${model}`;
    let group = groups.get(key);
    if (!group) {
      group = { vendor, model, trials: [] };
      groups.set(key, group);
    }
    group.trials.push(t);
  }

  const rows: VendorClosureLeaderboardEntry[] = [];
  for (const [key, group] of groups.entries()) {
    rows.push({ key, vendor: group.vendor, model: group.model, metrics: computeClosureMetrics(group.trials) });
  }

  rows.sort((a, b) => {
    if (b.metrics.passAt1Pct !== a.metrics.passAt1Pct) return b.metrics.passAt1Pct - a.metrics.passAt1Pct;
    if (b.metrics.avgAtKPct !== a.metrics.avgAtKPct) return b.metrics.avgAtKPct - a.metrics.avgAtKPct;
    if (a.metrics.falseGreenRatePct !== b.metrics.falseGreenRatePct) {
      return a.metrics.falseGreenRatePct - b.metrics.falseGreenRatePct;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return rows;
}

/**
 * Renders a deterministic Markdown report for physical closure metrics.
 */
export function renderClosureMetricsMarkdown(
  metrics: ClosureMetricsSummary,
  title?: string,
): string {
  const heading = title?.trim() ? `# Physical Closure Metrics · ${title.trim()}` : '# Physical Closure Metrics';
  const kLabel = metrics.maxAttemptsPerTask > 0 ? String(metrics.maxAttemptsPerTask) : 'K';
  const dimRows = CLOSURE_FAILURE_DIMENSIONS.map(
    (dim) => `| \`${dim}\` | ${metrics.failureDimensionCounts[dim]} |`,
  );

  return [
    heading,
    '',
    `- **Trials**: ${metrics.totalTrials} total (Decisive: ${metrics.decisiveTrials} = ${metrics.passedTrials} PASS / ${metrics.failedTrials} FAIL; Inconclusive: ${metrics.inconclusiveTrials}; Infra Error: ${metrics.errorTrials})`,
    `- **Tasks**: ${metrics.uniqueTasks} unique tasks (max attempts/task K = ${metrics.maxAttemptsPerTask})`,
    '',
    '| Metric | Value | Detail |',
    '|---|---:|---|',
    `| Overall Decisive Pass Rate | ${metrics.overallPassRatePct}% | ${metrics.passedTrials}/${metrics.decisiveTrials} decisive trials |`,
    `| pass@1 | ${metrics.passAt1Pct}% | First decisive attempt PASS rate |`,
    `| avg@${kLabel} | ${metrics.avgAtKPct}% | Mean per-task decisive pass rate |`,
    `| pass@${kLabel} | ${metrics.passAtKPct}% | Tasks with >= 1 decisive PASS |`,
    `| Repeatable Closure (all@${kLabel}) | ${metrics.repeatableAllKPct}% | ${metrics.repeatableTaskCount}/${metrics.eligibleRepeatableTaskCount} tasks (>= 2 decisive attempts) |`,
    `| Post-DRC Cliff Rate | ${metrics.postDrcCliffRatePct}% | ${metrics.postDrcFailed}/${metrics.postDrcTotal} failed (${metrics.postDrcPassed} pass, ${metrics.postDrcInconclusive} inconclusive) |`,
    `| False-Green Self-Report Rate | ${metrics.falseGreenRatePct}% | ${metrics.falseGreenCount}/${metrics.selfReportedOnFailedTotal} failed trials self-reported PASS |`,
    '',
    '## Failure Dimensions',
    '',
    '| Dimension | Count |',
    '|---|---:|',
    ...dimRows,
    '',
  ].join('\n');
}
