import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { parseJlcNetlist, type ParsedNetlist } from '../core/netlist-parser.js';
import {
  computeRepairConvergenceMetrics,
  decideRepairLoopStep,
  type RepairConvergenceMetrics,
  type RepairIterationTelemetry,
} from '../core/repair-loop.js';
import { classifyFailure } from '../core/taxonomy.js';
import type {
  EdaDriverPort,
  JudgeReport,
  LlmProviderPort,
  ProviderProtocol,
  TaskSpec,
  TrialSummaryRecord,
} from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { EventLedger, verifyEventLedger } from '../ledger/hash-ledger.js';
import { runReferenceHarness } from './reference-harness.js';

export interface RepairPatchContext {
  attempt: number;
  sandboxDir: string;
  eprj3Path: string;
  feedbackPrompt: string;
  attemptOutDir: string;
}

export interface RepairPatchOutcome {
  inputTokens?: number;
  outputTokens?: number;
  estimatedUsd?: number;
  turns?: number;
  toolCalls?: number;
  failedToolCalls?: number;
}

export interface GuardedRepairOptions {
  task: TaskSpec;
  fixtureDir: string;
  outDir: string;
  vendor: string;
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  protocol?: ProviderProtocol;
  injectFault: boolean;
  maxAttempts?: number;
  maxStepsPerAttempt?: number;
  decisionsPath?: string;
  /** Optional custom patch runner (for BYO agents or deterministic testing) */
  patchRunner?: (ctx: RepairPatchContext) => Promise<RepairPatchOutcome | void>;
  providerPort?: LlmProviderPort;
  driverPort?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface GuardedRepairResult {
  summary: TrialSummaryRecord;
  finalReport: JudgeReport;
  convergence: RepairConvergenceMetrics;
  iterations: RepairIterationTelemetry[];
  trajectoryPath: string;
}

async function copyDirClean(srcDir: string, dstDir: string): Promise<void> {
  await rm(dstDir, { recursive: true, force: true });
  await mkdir(path.dirname(dstDir), { recursive: true });
  await cp(srcDir, dstDir, { recursive: true });
}

async function loadOptionalNetlist(netlistPath?: string): Promise<ParsedNetlist | null> {
  if (!netlistPath) return null;
  try {
    return parseJlcNetlist(await readFile(netlistPath, 'utf8'));
  } catch {
    return null;
  }
}

function extractInfraDetail(report: JudgeReport): string {
  for (const layer of report.layers) {
    if (layer.verdict === 'ERROR') {
      const errFinding = layer.findings.find((f) => f.severity === 'error');
      return errFinding ? `${errFinding.code}: ${errFinding.message}` : layer.summary;
    }
  }
  return 'Infrastructure ERROR';
}

/**
 * Conductor-inspired Verify -> Diff-Gate Rollback -> Targeted Repair closed-loop orchestrator.
 * Snapshots the sandbox before each attempt; if an attempt introduces regressions, atomically
 * restores the last valid checkpoint and feeds the exact diff back to the next attempt.
 */
export async function runGuardedRepairLoop(opts: GuardedRepairOptions): Promise<GuardedRepairResult> {
  const startMs = Date.now();
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const runId = `repair-${opts.vendor}-${opts.task.id}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const ledgerPath = path.join(outDir, 'events.jsonl');
  const ledger = new EventLedger(runId, ledgerPath);
  await ledger.record('RUN_START', {
    mode: 'guarded-repair-loop',
    taskId: opts.task.id,
    vendor: opts.vendor,
    maxAttempts,
  });

  const sandbox = await createSandboxCopy(opts.fixtureDir, opts.task.eprj3Filename, runId);
  const checkpointDir = path.join(outDir, '_checkpoint_best');
  await ledger.record('SANDBOX_CREATED', { sandboxDir: sandbox.sandboxDir });

  let totalIn = 0;
  let totalOut = 0;
  let totalUsd = 0;
  let totalTurns = 0;
  let totalToolCalls = 0;
  let totalFailedTools = 0;
  const iterations: RepairIterationTelemetry[] = [];

  try {
    if (opts.injectFault && opts.task.faultInjection) {
      await opts.task.faultInjection.apply(sandbox.sandboxDir);
    }

    // 1. Initial baseline verification + atomic checkpoint snapshot
    let bestReport = await judgeProject({
      eprj3Path: sandbox.eprj3Path,
      outDir: path.join(outDir, 'attempt-0-baseline'),
      task: opts.task,
      runId: `${runId}-baseline`,
      driver: opts.driverPort,
      cliVersionOverride: opts.cliVersionOverride,
    });
    let bestNetlist = await loadOptionalNetlist(bestReport.artifacts.netlistPath);
    const initialScore = bestReport.score;

    await copyDirClean(sandbox.sandboxDir, checkpointDir);
    await ledger.record('SNAPSHOT_CREATED', {
      checkpoint: 'initial',
      verdict: bestReport.verdict,
      score: bestReport.score,
    });

    let infraAbortReport: JudgeReport | null = null;
    if (bestReport.verdict === 'ERROR') {
      infraAbortReport = bestReport;
      await ledger.record('RUN_ERROR', {
        kind: 'REPAIR_INFRA_ERROR',
        attempt: 0,
        source: 'baseline-judge',
        candidateVerdict: bestReport.verdict,
        infraDetail: extractInfraDetail(bestReport),
        reason: 'Infrastructure ERROR during baseline verification; aborting repair loop cleanly without coercing to FAIL.',
      });
    }

    let feedbackPrompt = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (bestReport.verdict === 'PASS' || infraAbortReport !== null) break;
      const iterStart = Date.now();
      const attemptDir = path.join(outDir, `attempt-${attempt}`);
      await mkdir(attemptDir, { recursive: true });

      let exportedSnapshotDir: string | null = null;
      try {
        let candidateReport: JudgeReport;
        let candidateSnapshotDir: string | null = null;
        let candidateSource: 'patch-runner' | 'reference-harness';

        if (opts.patchRunner) {
          candidateSource = 'patch-runner';
          const res = await opts.patchRunner({
            attempt,
            sandboxDir: sandbox.sandboxDir,
            eprj3Path: sandbox.eprj3Path,
            feedbackPrompt,
            attemptOutDir: attemptDir,
          });
          if (res) {
            totalIn += res.inputTokens ?? 0;
            totalOut += res.outputTokens ?? 0;
            totalUsd += res.estimatedUsd ?? 0;
            totalTurns += res.turns ?? 1;
            totalToolCalls += res.toolCalls ?? 1;
            totalFailedTools += res.failedToolCalls ?? 0;
          }

          candidateReport = await judgeProject({
            eprj3Path: sandbox.eprj3Path,
            outDir: path.join(attemptDir, 'judge'),
            task: opts.task,
            runId: `${runId}-attempt-${attempt}`,
            driver: opts.driverPort,
            cliVersionOverride: opts.cliVersionOverride,
          });
        } else {
          candidateSource = 'reference-harness';
          // Run Reference Harness against current checkpoint copy and capture its mutated snapshot + report
          const attemptTask: TaskSpec = {
            ...opts.task,
            prompt: feedbackPrompt ? `${opts.task.prompt}\n\n${feedbackPrompt}` : opts.task.prompt,
          };
          const harnessOut = path.join(attemptDir, 'harness');
          exportedSnapshotDir = path.join(attemptDir, '_candidate_sandbox');
          const res = await runReferenceHarness({
            task: attemptTask,
            fixtureDir: sandbox.sandboxDir,
            outDir: harnessOut,
            vendor: opts.vendor,
            model: opts.model,
            baseUrl: opts.baseUrl,
            apiKeyEnv: opts.apiKeyEnv,
            protocol: opts.protocol,
            contextMode: 'managed',
            injectFault: false,
            maxSteps: opts.maxStepsPerAttempt ?? 8,
            decisionsPath: opts.decisionsPath,
            enableDecisionGate: true,
            providerPort: opts.providerPort,
            driverPort: opts.driverPort,
            cliVersionOverride: opts.cliVersionOverride,
            exportSandboxDir: exportedSnapshotDir,
          });
          totalIn += res.summary.inputTokens;
          totalOut += res.summary.outputTokens;
          totalUsd += res.summary.estimatedUsd;
          totalTurns += res.summary.turns;
          totalToolCalls += res.summary.toolCalls;
          totalFailedTools += res.summary.failedToolCalls;

          // Handle inner infrastructure ERROR explicitly first (BUG-AUD-12 / INV-NDD-2):
          // NEVER re-judge the unchanged outer sandbox to overwrite ERROR with baseline FAIL.
          candidateReport = res.report;
          if (res.report.verdict !== 'ERROR') {
            candidateSnapshotDir = exportedSnapshotDir;
          }
        }

        const candidateNetlist =
          candidateReport.verdict === 'ERROR'
            ? null
            : await loadOptionalNetlist(candidateReport.artifacts.netlistPath);

        const diff = computeHardwareDiff({
          baseLabel: `checkpoint-${attempt - 1}`,
          headLabel: `attempt-${attempt}`,
          baseReport: bestReport,
          headReport: candidateReport,
          baseNetlist: bestNetlist,
          headNetlist: candidateNetlist,
          immutableDesignators: opts.task.assertions.immutableDesignators,
          includePcb: Boolean(opts.task.assertions.pcb),
        });

        const step = decideRepairLoopStep({
          attempt,
          maxAttempts,
          baselineReport: bestReport,
          candidateReport,
          diff,
        });

        // Unified strict action dispatch across both patchRunner and referenceHarness branches (BUG-AUD-02 / BUG-AUD-12)
        let rolledBack = false;
        switch (step.action) {
          case 'ROLLBACK_AND_RETRY': {
            rolledBack = true;
            await copyDirClean(checkpointDir, sandbox.sandboxDir);
            await ledger.record('REGRESSION_ROLLBACK', {
              attempt,
              source: candidateSource,
              baselineScore: diff.baseScore,
              candidateScore: candidateReport.score,
              candidateVerdict: candidateReport.verdict,
              diffGateVerdict: diff.gateVerdict,
              immutableViolations: diff.immutableViolations.map((v) => v.designator),
              reason: step.reason,
            });
            break;
          }
          case 'ACCEPT_AND_CONTINUE': {
            if (candidateSnapshotDir) {
              await copyDirClean(candidateSnapshotDir, sandbox.sandboxDir);
            }
            bestReport = candidateReport;
            bestNetlist = candidateNetlist;
            await copyDirClean(sandbox.sandboxDir, checkpointDir);
            await ledger.record('CHECKPOINT_PROMOTED', {
              attempt,
              source: candidateSource,
              score: bestReport.score,
              verdict: bestReport.verdict,
            });
            break;
          }
          case 'ACCEPT_AND_STOP': {
            if (candidateSnapshotDir) {
              await copyDirClean(candidateSnapshotDir, sandbox.sandboxDir);
            }
            bestReport = candidateReport;
            bestNetlist = candidateNetlist;
            await copyDirClean(sandbox.sandboxDir, checkpointDir);
            await ledger.record('REPAIR_CONVERGED', {
              attempt,
              source: candidateSource,
              score: bestReport.score,
              verdict: bestReport.verdict,
            });
            break;
          }
          case 'ABORT_INFRA_ERROR': {
            // Keep bestReport & checkpointDir uncorrupted for rollback safety while surfacing terminal ERROR
            infraAbortReport = candidateReport;
            await copyDirClean(checkpointDir, sandbox.sandboxDir);
            await ledger.record('RUN_ERROR', {
              kind: 'REPAIR_INFRA_ERROR',
              attempt,
              source: candidateSource,
              candidateVerdict: candidateReport.verdict,
              checkpointVerdict: bestReport.verdict,
              checkpointScore: bestReport.score,
              infraDetail: extractInfraDetail(candidateReport),
              reason: step.reason,
            });
            break;
          }
          default: {
            const _exhaustive: never = step.action;
            throw new Error(`Unhandled RepairLoopAction: ${String(_exhaustive)}`);
          }
        }

        iterations.push({
          attempt,
          baselineScore: diff.baseScore,
          candidateScore: candidateReport.score,
          scoreDelta: diff.scoreDelta,
          candidateVerdict: candidateReport.verdict,
          diffGateVerdict: diff.gateVerdict,
          action: step.action,
          rolledBack,
          reason: step.reason,
          newFindingsCount: step.action === 'ABORT_INFRA_ERROR' ? 0 : diff.newFindings.length,
          resolvedFindingsCount: step.action === 'ABORT_INFRA_ERROR' ? 0 : diff.resolvedFindings.length,
          durationMs: Date.now() - iterStart,
        });

        feedbackPrompt = step.feedbackPrompt;
        if (step.action === 'ACCEPT_AND_STOP' || step.action === 'ABORT_INFRA_ERROR') {
          break;
        }
      } finally {
        if (exportedSnapshotDir) {
          await rm(exportedSnapshotDir, { recursive: true, force: true });
        }
      }
    }

    const terminalReport = infraAbortReport ?? bestReport;
    const convergence = computeRepairConvergenceMetrics(initialScore, iterations);
    await ledger.record('RUN_COMPLETE', {
      verdict: terminalReport.verdict,
      score: terminalReport.score,
      checkpointVerdict: bestReport.verdict,
      checkpointScore: bestReport.score,
      converged: convergence.converged,
      rollbackCount: convergence.rollbackCount,
    });
    const ledgerCheck = await verifyEventLedger(ledgerPath);
    const tax = classifyFailure(terminalReport);
    const l4 = terminalReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const l4Checked = Number(l4?.metrics.assertionsChecked ?? 0);
    const l4Failed = Number(l4?.metrics.assertionsFailed ?? 0);
    const constraintRetentionPct =
      l4Checked > 0 ? Number((((l4Checked - l4Failed) / l4Checked) * 100).toFixed(1)) : null;

    const summary: TrialSummaryRecord = {
      runId,
      timestamp: new Date().toISOString(),
      vendor: `${opts.vendor} [Conductor-Loop]`,
      model: opts.model ?? opts.providerPort?.model ?? 'guarded-loop',
      agentKind: 'reference-harness',
      contextMode: 'managed',
      taskId: opts.task.id,
      taskCategory: opts.task.category,
      verdict: terminalReport.verdict,
      score: terminalReport.score,
      failureMode: tax.primary,
      totalDurationMs: Date.now() - startMs,
      inputTokens: totalIn,
      outputTokens: totalOut,
      estimatedUsd: Number(totalUsd.toFixed(6)),
      turns: totalTurns,
      toolCalls: totalToolCalls,
      failedToolCalls: totalFailedTools,
      constraintRetentionPct,
      ledgerVerified: ledgerCheck.ok,
      reproCommand: `node dist/cli.js repair-loop --vendor ${opts.vendor} --task ${opts.task.id} --max-attempts ${maxAttempts}`,
      schematicPngRelPath: terminalReport.artifacts.schematicPngPath
        ? path.relative(outDir, terminalReport.artifacts.schematicPngPath)
        : undefined,
    };

    const trajectoryPath = path.join(outDir, 'repair-trajectory.json');
    await writeFile(
      trajectoryPath,
      `${JSON.stringify({ runId, taskId: opts.task.id, convergence, iterations, summary }, null, 2)}\n`,
      'utf8',
    );
    await writeFile(path.join(outDir, 'trial-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    return {
      summary,
      finalReport: terminalReport,
      convergence,
      iterations,
      trajectoryPath,
    };
  } finally {
    await rm(checkpointDir, { recursive: true, force: true });
    await sandbox.cleanup();
    await ledger.record('SANDBOX_CLEANED', { sandboxDir: sandbox.sandboxDir });
  }
}
