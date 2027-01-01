import type { HardwareDiffReport } from './hardware-diff.js';
import type { JudgeReport, Verdict } from './types.js';

export type RepairLoopAction =
  | 'ACCEPT_AND_STOP'
  | 'ACCEPT_AND_CONTINUE'
  | 'ROLLBACK_AND_RETRY'
  | 'ABORT_INFRA_ERROR';

export interface RepairIterationTelemetry {
  attempt: number;
  baselineScore: number;
  candidateScore: number;
  scoreDelta: number;
  candidateVerdict: Verdict;
  diffGateVerdict: HardwareDiffReport['gateVerdict'];
  action: RepairLoopAction;
  rolledBack: boolean;
  reason: string;
  newFindingsCount: number;
  resolvedFindingsCount: number;
  durationMs: number;
}

export interface RepairStepDecision {
  action: RepairLoopAction;
  reason: string;
  feedbackPrompt: string;
}

export interface RepairConvergenceMetrics {
  attemptsUsed: number;
  passAt1: boolean;
  converged: boolean;
  rollbackCount: number;
  checkpointPromotions: number;
  initialScore: number;
  finalScore: number;
  netScoreGain: number;
  scoreTrajectory: number[];
}

function summarizeFailingFindings(report: JudgeReport): string {
  const lines: string[] = [];
  for (const l of report.layers) {
    if (l.verdict === 'FAIL' || l.verdict === 'ERROR') {
      lines.push(`- [${l.layer}: ${l.verdict}] ${l.summary}`);
      for (const f of l.findings.filter((x) => x.severity === 'error').slice(0, 6)) {
        lines.push(`  * ${f.code}: ${f.message}${f.location ? ` (${f.location})` : ''}`);
      }
    }
  }
  return lines.length > 0 ? lines.join('\n') : '(no failing findings)';
}

/**
 * Pure Conductor-style closed-loop controller (SPEC-01 / INV-SDD-1).
 * Decides after each candidate verification whether to converge, promote the checkpoint,
 * atomically roll back a regression, or abort cleanly on infrastructure ERROR.
 */
export function decideRepairLoopStep(input: {
  attempt: number;
  maxAttempts: number;
  baselineReport: JudgeReport;
  candidateReport: JudgeReport;
  diff: HardwareDiffReport;
}): RepairStepDecision {
  const { attempt, maxAttempts, baselineReport, candidateReport, diff } = input;

  // 1. Strict INV-EDD-1/2 isolation: infrastructure ERROR never triggers false regression blame
  if (candidateReport.verdict === 'ERROR' || diff.gateVerdict === 'ERROR') {
    return {
      action: 'ABORT_INFRA_ERROR',
      reason: `Infrastructure ERROR during attempt ${attempt}; aborting repair loop cleanly without coercing to FAIL.`,
      feedbackPrompt: '',
    };
  }

  // 1b. Strict uncertainty isolation: NEVER promote an INCONCLUSIVE candidate into the clean checkpoint
  if (candidateReport.verdict === 'INCONCLUSIVE') {
    return {
      action: 'ROLLBACK_AND_RETRY',
      reason: `Attempt ${attempt} yielded INCONCLUSIVE verdict; rolled back to checkpoint without promoting uncertain state.`,
      feedbackPrompt: [
        `[CONDUCTOR INCONCLUSIVE ROLLBACK — ATTEMPT ${attempt}/${maxAttempts}]`,
        `Verification returned INCONCLUSIVE; checkpoint was preserved without promotion.`,
        `Directly address these baseline failures so all 5 layers produce a decisive verdict:`,
        summarizeFailingFindings(baselineReport),
      ].join('\n'),
    };
  }

  // 2. Full convergence: PASS + zero immutable guardrail drift + no diff regression / score drop
  const scoreDropped = candidateReport.score < baselineReport.score;
  const hasNewErrors = diff.newFindings.some((f) => f.severity === 'error');
  if (
    candidateReport.verdict === 'PASS' &&
    diff.immutableViolations.length === 0 &&
    diff.gateVerdict !== 'REGRESSION' &&
    !hasNewErrors &&
    !scoreDropped
  ) {
    return {
      action: 'ACCEPT_AND_STOP',
      reason: `Converged to PASS (score=${candidateReport.score}/100) on attempt ${attempt}/${maxAttempts}.`,
      feedbackPrompt: '',
    };
  }

  // 3. Regression or immutable guardrail drift detected -> atomic rollback to last checkpoint
  if (
    diff.gateVerdict === 'REGRESSION' ||
    diff.immutableViolations.length > 0 ||
    hasNewErrors ||
    scoreDropped
  ) {
    const regDetails = [
      ...diff.newFindings.slice(0, 6).map((f) => `  * [${f.layer}] ${f.code}: ${f.message}`),
      ...diff.immutableViolations.map((v) => `  * [IMMUTABLE] ${v.designator}: ${v.detail}`),
    ].join('\n');
    return {
      action: 'ROLLBACK_AND_RETRY',
      reason: `Attempt ${attempt} introduced regression (${baselineReport.score} -> ${candidateReport.score}, ${diff.newFindings.length} new finding(s), ${diff.immutableViolations.length} immutable drift); rolled back to checkpoint.`,
      feedbackPrompt: [
        `[CONDUCTOR REGRESSION ROLLBACK — ATTEMPT ${attempt}/${maxAttempts}]`,
        `Your previous patch was ROLLED BACK to the last valid checkpoint because it introduced regressions:`,
        regDetails || `  * Score dropped from ${baselineReport.score} to ${candidateReport.score}.`,
        `Remaining baseline issues to fix cleanly without introducing new errors:`,
        summarizeFailingFindings(baselineReport),
      ].join('\n'),
    };
  }

  // 4. Meaningful progress -> promote checkpoint and continue fixing remaining errors
  if (
    diff.gateVerdict === 'IMPROVED' ||
    candidateReport.score > baselineReport.score ||
    diff.resolvedFindings.length > 0
  ) {
    return {
      action: 'ACCEPT_AND_CONTINUE',
      reason: `Attempt ${attempt} improved board (${baselineReport.score} -> ${candidateReport.score}, resolved ${diff.resolvedFindings.length} finding(s)); promoted checkpoint.`,
      feedbackPrompt: [
        `[CONDUCTOR CHECKPOINT PROMOTED — ATTEMPT ${attempt}/${maxAttempts}]`,
        `Progress saved (score ${baselineReport.score} -> ${candidateReport.score}, resolved ${diff.resolvedFindings.length} finding(s)).`,
        `Fix the remaining deterministic failures below to reach PASS:`,
        summarizeFailingFindings(candidateReport),
      ].join('\n'),
    };
  }

  // 5. Stagnant attempt (no improvement, still failing) -> roll back dirty edits & retry with targeted findings
  return {
    action: 'ROLLBACK_AND_RETRY',
    reason: `Attempt ${attempt} made 0 measurable progress (score remained ${candidateReport.score}); rolled back and requesting a targeted fix.`,
    feedbackPrompt: [
      `[CONDUCTOR STAGNATION ROLLBACK — ATTEMPT ${attempt}/${maxAttempts}]`,
      `Your previous patch did not resolve any deterministic errors (score remained ${baselineReport.score}).`,
      `Workspace restored to checkpoint. Directly address these exact remaining failures:`,
      summarizeFailingFindings(baselineReport),
    ].join('\n'),
  };
}

/**
 * Pure convergence summary for pass@1 vs closed-loop self-healing telemetry.
 */
export function computeRepairConvergenceMetrics(
  initialScore: number,
  iterations: RepairIterationTelemetry[],
): RepairConvergenceMetrics {
  const scoreTrajectory = [initialScore, ...iterations.map((i) => i.candidateScore)];
  const passAt1 =
    iterations.length > 0 &&
    iterations[0]!.action === 'ACCEPT_AND_STOP' &&
    !iterations[0]!.rolledBack;
  const converged = iterations.some(
    (i) => i.action === 'ACCEPT_AND_STOP' && !i.rolledBack,
  );
  const rollbackCount = iterations.filter((i) => i.rolledBack).length;
  const checkpointPromotions = iterations.filter(
    (i) =>
      !i.rolledBack &&
      (i.action === 'ACCEPT_AND_CONTINUE' || i.action === 'ACCEPT_AND_STOP'),
  ).length;

  let finalScore = initialScore;
  for (const it of iterations) {
    if (
      !it.rolledBack &&
      (it.action === 'ACCEPT_AND_CONTINUE' || it.action === 'ACCEPT_AND_STOP')
    ) {
      finalScore = it.candidateScore;
    }
  }

  return {
    attemptsUsed: iterations.length,
    passAt1,
    converged,
    rollbackCount,
    checkpointPromotions,
    initialScore,
    finalScore,
    netScoreGain: finalScore - initialScore,
    scoreTrajectory,
  };
}
