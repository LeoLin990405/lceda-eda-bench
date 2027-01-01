import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ContextMode, EdaDriverPort, ProviderProtocol, TrialSummaryRecord } from '../core/types.js';
import {
  compareAgentRuns,
  renderAgentComparisonMarkdown,
  renderEvaluationBadgeSvg,
  type AgentRunComparison,
} from '../eval/run-comparator.js';
import { resolveSuiteProfile } from '../eval/suite-profiles.js';
import { collectTrialSummaries } from '../report/collector.js';
import { resolveTaskRegistry } from '../tasks/external-loader.js';
import { runByoAgent } from './byo-agent.js';
import { runReferenceHarness } from './reference-harness.js';

export interface EvalSuiteOptions {
  suiteId: string;
  outDir: string;
  repoRoot: string;
  tasksDir?: string;
  vendor?: string;
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  protocol?: ProviderProtocol;
  byoCmd?: string;
  byoName?: string;
  contextMode?: ContextMode;
  resume?: boolean;
  timeoutSec?: number;
  timeoutMs?: number;
  injectFault?: boolean;
  driver?: EdaDriverPort;
}

export interface EvalSuiteResult {
  suiteId: string;
  suiteTitle: string;
  outDir: string;
  tasksTotal: number;
  decisiveCount: number;
  passCount: number;
  failCount: number;
  inconclusiveCount: number;
  errorCount: number;
  resumedCount: number;
  decisivePassRatePct: number;
  endToEndPassRatePct: number;
  allLedgersVerified: boolean;
  scorecardPath: string;
  badgePath: string;
  summaryPath: string;
  records: TrialSummaryRecord[];
}

async function tryLoadResumableSummary(taskOutDir: string): Promise<TrialSummaryRecord | null> {
  try {
    const raw = await readFile(path.join(taskOutDir, 'trial-summary.json'), 'utf8');
    const parsed = JSON.parse(raw) as TrialSummaryRecord;
    if (parsed.ledgerVerified && parsed.verdict !== 'ERROR' && parsed.verdict !== 'INCONCLUSIVE') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function runEvaluationSuite(opts: EvalSuiteOptions): Promise<EvalSuiteResult> {
  const profile = resolveSuiteProfile(opts.suiteId);
  if (!profile) {
    throw new Error(`Unknown suite profile "${opts.suiteId}". Available: smoke-3, core-6, hard-4, industrial-4L, full-10`);
  }
  if (!opts.vendor && !opts.byoCmd) {
    throw new Error('eval-suite requires either --vendor <id> or --byo-cmd "<command>"');
  }

  const allTasks = await resolveTaskRegistry(opts.tasksDir);
  const taskMap = new Map(allTasks.map((t) => [t.id, t]));
  const contextMode: ContextMode = opts.contextMode === 'raw' ? 'raw' : 'managed';
  await mkdir(opts.outDir, { recursive: true });

  const records: TrialSummaryRecord[] = [];
  let resumedCount = 0;

  for (const taskId of profile.taskIds) {
    const task = taskMap.get(taskId);
    if (!task) {
      throw new Error(`Suite "${profile.id}" references missing task "${taskId}"`);
    }
    const taskOutDir = path.join(opts.outDir, taskId);
    if (opts.resume) {
      const cached = await tryLoadResumableSummary(taskOutDir);
      if (cached) {
        records.push(cached);
        resumedCount++;
        continue;
      }
    }

    const fixtureDir = path.join(opts.repoRoot, 'fixtures', task.fixtureName);
    const injectFault = opts.injectFault ?? true;
    if (opts.byoCmd) {
      const res = await runByoAgent({
        task,
        fixtureDir,
        agentName: opts.byoName ?? opts.vendor ?? 'byo-agent',
        modelLabel: opts.model ?? opts.byoName ?? 'custom',
        command: opts.byoCmd,
        contextMode,
        injectFault,
        outDir: taskOutDir,
        timeoutMs: opts.timeoutMs ?? (opts.timeoutSec ?? 240) * 1000,
        driver: opts.driver,
      });
      // INV-NDD-2 / INV-EDD-3: timed-out or unlaunched BYO agent runs MUST stay ERROR (never decisive FAIL)
      if ((res.timedOut || res.spawnError) && res.summary.verdict !== 'ERROR') {
        res.summary.verdict = 'ERROR';
        res.summary.score = 0;
      }
      records.push(res.summary);
    } else {
      const res = await runReferenceHarness({
        task,
        fixtureDir,
        vendor: opts.vendor!,
        model: opts.model,
        baseUrl: opts.baseUrl,
        apiKeyEnv: opts.apiKeyEnv,
        protocol: opts.protocol,
        contextMode,
        injectFault,
        outDir: taskOutDir,
        driverPort: opts.driver,
      });
      records.push(res.summary);
    }
  }

  const passCount = records.filter((r) => r.verdict === 'PASS').length;
  const failCount = records.filter((r) => r.verdict === 'FAIL').length;
  const inconclusiveCount = records.filter((r) => r.verdict === 'INCONCLUSIVE').length;
  const errorCount = records.filter((r) => r.verdict === 'ERROR').length;
  const decisiveCount = passCount + failCount;
  const decisivePassRatePct = decisiveCount > 0 ? Number(((passCount / decisiveCount) * 100).toFixed(1)) : 0;
  const endToEndPassRatePct =
    records.length > 0 ? Number(((passCount / records.length) * 100).toFixed(1)) : 0;
  const allLedgersVerified = records.every((r) => r.ledgerVerified);

  const badgeSvg = renderEvaluationBadgeSvg({
    suiteId: profile.id,
    passCount,
    totalCount: records.length,
    errorCount,
  });
  const badgePath = path.join(opts.outDir, 'badge.svg');
  await writeFile(badgePath, badgeSvg, 'utf8');

  const subject = opts.byoName ?? `${opts.vendor ?? 'agent'}${opts.model ? ` · ${opts.model}` : ''}`;
  const mdLines = [
    `# EDA-Bench 套题实测证书 · ${profile.id} (${subject})`,
    '',
    `> **#嘉立创EDA AI生态热身赛** · 自动生成于 \`${new Date().toISOString()}\``,
    `> 套题：\`${profile.id}\` — ${profile.title} · 模式：\`${contextMode}\` · SHA-256 账本全验签：${allLedgersVerified ? '✅ PASS' : '❌ CHECK'}`,
    '',
    `- **决断通过率 (Capability)**：**${decisivePassRatePct}%** (${passCount}/${decisiveCount})`,
    `- **端到端可用率 (Reliability)**：**${endToEndPassRatePct}%** (${passCount}/${records.length}) · ERROR: ${errorCount}`,
    '',
    '| 任务 ID | 四态裁决 | 五层得分 | 耗时 | SHA-256 账本 |',
    '|---|---|---:|---:|---|',
    ...records.map(
      (r) =>
        `| \`${r.taskId}\` | **${r.verdict}**${r.verdict === 'ERROR' && r.failureMode !== 'NONE' ? ` (${r.failureMode})` : ''} | ${r.score} | ${r.totalDurationMs} ms | ${r.ledgerVerified ? '✅ VERIFIED' : '❌'} |`,
    ),
    '',
  ];
  const scorecardPath = path.join(opts.outDir, 'suite-scorecard.md');
  await writeFile(scorecardPath, mdLines.join('\n'), 'utf8');

  const result: EvalSuiteResult = {
    suiteId: profile.id,
    suiteTitle: profile.title,
    outDir: opts.outDir,
    tasksTotal: records.length,
    decisiveCount,
    passCount,
    failCount,
    inconclusiveCount,
    errorCount,
    resumedCount,
    decisivePassRatePct,
    endToEndPassRatePct,
    allLedgersVerified,
    scorecardPath,
    badgePath,
    summaryPath: path.join(opts.outDir, 'suite-summary.json'),
    records,
  };
  await writeFile(result.summaryPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function filterBySelector(records: TrialSummaryRecord[], selector: string, contextMode?: ContextMode): TrialSummaryRecord[] {
  const needle = selector.trim().toLowerCase();
  return records.filter((r) => {
    if (contextMode && r.contextMode !== contextMode) return false;
    return (
      r.vendor.toLowerCase().includes(needle) ||
      r.model.toLowerCase().includes(needle) ||
      `${r.vendor} ${r.model}`.toLowerCase().includes(needle)
    );
  });
}

export interface CompareRunsOptions {
  baseline: string;
  candidate: string;
  runsDir?: string;
  contextMode?: ContextMode;
  outPath?: string;
}

export async function compareRunsFromDisk(opts: CompareRunsOptions): Promise<{
  comparison: AgentRunComparison;
  markdown: string;
  outPath?: string;
}> {
  const baseIsDir = await isDirectory(path.resolve(opts.baseline));
  const candIsDir = await isDirectory(path.resolve(opts.candidate));

  let baselineRecords: TrialSummaryRecord[];
  let candidateRecords: TrialSummaryRecord[];

  if (baseIsDir && candIsDir) {
    baselineRecords = await collectTrialSummaries(path.resolve(opts.baseline));
    candidateRecords = await collectTrialSummaries(path.resolve(opts.candidate));
    if (opts.contextMode) {
      baselineRecords = baselineRecords.filter((r) => r.contextMode === opts.contextMode);
      candidateRecords = candidateRecords.filter((r) => r.contextMode === opts.contextMode);
    }
  } else {
    const sharedDir = path.resolve(opts.runsDir ?? 'runs/m3a');
    const all = await collectTrialSummaries(sharedDir);
    baselineRecords = baseIsDir
      ? await collectTrialSummaries(path.resolve(opts.baseline))
      : filterBySelector(all, opts.baseline, opts.contextMode);
    candidateRecords = candIsDir
      ? await collectTrialSummaries(path.resolve(opts.candidate))
      : filterBySelector(all, opts.candidate, opts.contextMode);
  }

  const comparison = compareAgentRuns(baselineRecords, candidateRecords, {
    baselineLabel: opts.baseline,
    candidateLabel: opts.candidate,
  });
  const markdown = renderAgentComparisonMarkdown(comparison);

  let outPath: string | undefined;
  if (opts.outPath) {
    outPath = path.resolve(opts.outPath);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, markdown, 'utf8');
  }
  return { comparison, markdown, outPath };
}
