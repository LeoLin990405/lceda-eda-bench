import type { EddConfusionMetrics } from './edd-metrics.js';

/**
 * Renders an EDD Calibration Scorecard aligned with SPEC-02 (INV-EDD-1..4).
 */
export function renderEddScorecardMarkdown(
  title: string,
  metrics: EddConfusionMetrics,
): string {
  const statusBadge = metrics.calibrationReady ? '✅ CALIBRATION READY' : '❌ NOT CALIBRATED';
  return [
    `# EDD Evaluation Scorecard · ${title}`,
    '',
    `- **Calibration Gate (INV-EDD-4)**: ${statusBadge}`,
    `- **Total Labeled Trials**: ${metrics.total} (Decisive: ${metrics.decisiveCount}, Inconclusive: ${metrics.inconclusiveCount}, Infra Error: ${metrics.errorCount})`,
    '',
    '| Metric | Value | Target |',
    '|---|---:|---:|',
    `| True Positive (Fault Caught) | ${metrics.truePositive} | — |`,
    `| True Negative (Clean Passed) | ${metrics.trueNegative} | — |`,
    `| False Positive (False Alarm) | ${metrics.falsePositive} (**FPR ${metrics.fprPct}%**) | 0% |`,
    `| False Negative (Missed Defect) | ${metrics.falseNegative} (**FNR ${metrics.fnrPct}%**) | 0% |`,
    `| Precision / Recall | ${metrics.precisionPct}% / ${metrics.recallPct}% | 100% / 100% |`,
    `| Abstention Rate (INCONCLUSIVE) | ${metrics.abstentionRatePct}% | 0% |`,
    `| Infra Error Rate (ERROR) | ${metrics.infraErrorRatePct}% | 0% |`,
    `| Latency P50 / P95 | ${metrics.latencyP50Ms} ms / ${metrics.latencyP95Ms} ms | — |`,
    '',
  ].join('\n');
}
