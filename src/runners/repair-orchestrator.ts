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

    let feedbackPrompt = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (bestReport.verdict === 'PASS') break;
      const iterStart = Date.now();
      const attemptDir = path.join(outDir, `attempt-${attempt}`);
      await mkdir(attemptDir, { recursive: true });

      if (opts.patchRunner) {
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
      } else {
        // Run Reference Harness directly against a copy of current checkpoint, then sync mutated files back
        const attemptTask: TaskSpec = {
          ...opts.task,
          prompt: feedbackPrompt ? `${opts.task.prompt}\n\n${feedbackPrompt}` : opts.task.prompt,
        };
        const harnessOut = path.join(attemptDir, 'harness');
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
        });
        totalIn += res.summary.inputTokens;
        totalOut += res.summary.outputTokens;
        totalUsd += res.summary.estimatedUsd;
        totalTurns += res.summary.turns;
        totalToolCalls += res.summary.toolCalls;
        totalFailedTools += res.summary.failedToolCalls;

        // If harness already converged on its isolated copy, use its report directly
        if (res.report.verdict === 'PASS') {
          const diff = computeHardwareDiff({
            baseLabel: `checkpoint-${attempt - 1}`,
            headLabel: `attempt-${attempt}`,
            baseReport: bestReport,
            headReport: res.report,
            baseNetlist: bestNetlist,
            headNetlist: await loadOptionalNetlist(res.report.artifacts.netlistPath),
            immutableDesignators: opts.task.assertions.immutableDesignators,
            includePcb: Boolean(opts.task.assertions.pcb),
          });
          const step = decideRepairLoopStep({
            attempt,
            maxAttempts,
            baselineReport: bestReport,
            candidateReport: res.report,
            diff,
          });
          iterations.push({
            attempt,
            baselineScore: bestReport.score,
            candidateScore: res.report.score,
            scoreDelta: diff.scoreDelta,
            candidateVerdict: res.report.verdict,
            diffGateVerdict: diff.gateVerdict,
            action: step.action,
            rolledBack: false,
            reason: step.reason,
            newFindingsCount: diff.newFindings.length,
            resolvedFindingsCount: diff.resolvedFindings.length,
            durationMs: Date.now() - iterStart,
          });
          bestReport = res.report;
          await ledger.record('REPAIR_CONVERGED', { attempt, score: res.report.score });
          break;
        }
      }

      // Evaluate candidate state in sandbox
      const candidateReport = await judgeProject({
        eprj3Path: sandbox.eprj3Path,
        outDir: path.join(attemptDir, 'judge'),
        task: opts.task,
        runId: `${runId}-attempt-${attempt}`,
        driver: opts.driverPort,
        cliVersionOverride: opts.cliVersionOverride,
      });
      const candidateNetlist = await loadOptionalNetlist(candidateReport.artifacts.netlistPath);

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

      let rolledBack = false;
      if (step.action === 'ROLLBACK_AND_RETRY') {
        rolledBack = true;
        await copyDirClean(checkpointDir, sandbox.sandboxDir);
        await ledger.record('REGRESSION_ROLLBACK', {
          attempt,
          baselineScore: bestReport.score,
          candidateScore: candidateReport.score,
          reason: step.reason,
        });
      } else if (step.action === 'ACCEPT_AND_CONTINUE') {
        bestReport = candidateReport;
        bestNetlist = candidateNetlist;
        await copyDirClean(sandbox.sandboxDir, checkpointDir);
        await ledger.record('CHECKPOINT_PROMOTED', {
          attempt,
          score: bestReport.score,
          verdict: bestReport.verdict,
        });
      } else if (step.action === 'ACCEPT_AND_STOP') {
        bestReport = candidateReport;
        bestNetlist = candidateNetlist;
        await copyDirClean(sandbox.sandboxDir, checkpointDir);
        await ledger.record('REPAIR_CONVERGED', {
          attempt,
          score: bestReport.score,
          verdict: bestReport.verdict,
        });
      } else if (step.action === 'ABORT_INFRA_ERROR') {
        bestReport = candidateReport;
        await ledger.record('RUN_ERROR', { attempt, reason: step.reason });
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
        newFindingsCount: diff.newFindings.length,
        resolvedFindingsCount: diff.resolvedFindings.length,
        durationMs: Date.now() - iterStart,
      });

      feedbackPrompt = step.feedbackPrompt;
      if (step.action === 'ACCEPT_AND_STOP' || step.action === 'ABORT_INFRA_ERROR') {
        break;
      }
    }

    const convergence = computeRepairConvergenceMetrics(initialScore, iterations);
    await ledger.record('RUN_COMPLETE', {
      verdict: bestReport.verdict,
      score: bestReport.score,
      converged: convergence.converged,
      rollbackCount: convergence.rollbackCount,
    });
    const ledgerCheck = await verifyEventLedger(ledgerPath);
    const tax = classifyFailure(bestReport);
    const l4 = bestReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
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
      verdict: bestReport.verdict,
      score: bestReport.score,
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
      schematicPngRelPath: bestReport.artifacts.schematicPngPath
        ? path.relative(outDir, bestReport.artifacts.schematicPngPath)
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
      finalReport: bestReport,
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
