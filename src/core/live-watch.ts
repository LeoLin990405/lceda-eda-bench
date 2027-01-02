import type { SessionInfo, Verdict } from './types.js';

export type Eprj3FileChangeKind =
  | 'schematic'
  | 'pcb'
  | 'panel'
  | 'config'
  | 'manifest'
  | 'ignore';

export interface IncrementalWatchPlan {
  shouldRun: boolean;
  relevantFiles: Array<{ relPath: string; kind: Exclude<Eprj3FileChangeKind, 'ignore'> }>;
  fastValidateRelPaths: string[];
  includePcb: boolean;
  reasonSummary: string;
}

export interface WatchableGuiSession {
  sessionId: string;
  origin: string;
  headless: boolean;
  status: string;
  projectPath: string | null;
  projectName: string | null;
  title: string | null;
  isEprj3: boolean;
}

export interface JlcSessionSummary {
  activeUserGuiSessions: WatchableGuiSession[];
  activeCliSessions: WatchableGuiSession[];
  closedHistoricalCount: number;
  watchableProjects: Array<{
    sessionId: string;
    projectPath: string;
    projectName: string;
    title: string | null;
  }>;
}

export interface WatchCycleSnapshot {
  cycleNumber: number;
  timestamp: string;
  verdict: Verdict;
  score: number;
  failingLayers: string[];
  activeDecisionRules?: number;
  decisionBlocked: boolean;
  decisionViolations: string[];
  fastL1Errors: number;
  changedFiles: string[];
}

export interface WatchCycleDelta {
  cycleNumber: number;
  scoreDelta: number;
  verdictChanged: boolean;
  newlyBrokenLayers: string[];
  newlyFixedLayers: string[];
  newDecisionViolations: string[];
  severity: 'improved' | 'regressed' | 'steady_pass' | 'steady_fail';
  headline: string;
}

const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', 'runs', 'dist', '.eda-bench', '__MACOSX']);

/**
 * Classifies a workspace-relative file path changed inside a `.eprj3` folder.
 * Pure string logic, zero I/O (INV-SDD-1).
 */
export function classifyChangedEprj3File(relPath: string): Eprj3FileChangeKind {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized) return 'ignore';
  const parts = normalized.split('/');
  if (parts.some((seg) => IGNORED_SEGMENTS.has(seg) || seg.startsWith('.'))) {
    return 'ignore';
  }
  const base = parts[parts.length - 1] ?? '';
  if (!base || base.startsWith('~') || /\.(tmp|bak|swp|swx|lock|log)$/i.test(base)) {
    return 'ignore';
  }
  const lower = base.toLowerCase();
  if (lower.endsWith('.esch2')) return 'schematic';
  if (lower.endsWith('.epcb2')) return 'pcb';
  if (lower.endsWith('.epan2')) return 'panel';
  if (lower.endsWith('.ecfg')) return 'config';
  if (lower.endsWith('.eprj3')) return 'manifest';
  return 'ignore';
}

/**
 * Plans the minimal-latency incremental verification steps for a debounced save burst
 * inside a JLCEDA Pro `.eprj3` project folder.
 */
export function planIncrementalWatchActions(
  changedRelPaths: string[],
  opts?: { alwaysIncludePcb?: boolean; projectHasPcb?: boolean },
): IncrementalWatchPlan {
  const seen = new Set<string>();
  const relevantFiles: Array<{ relPath: string; kind: Exclude<Eprj3FileChangeKind, 'ignore'> }> = [];
  const fastValidateRelPaths: string[] = [];

  for (const raw of changedRelPaths) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const kind = classifyChangedEprj3File(norm);
    if (kind === 'ignore') continue;
    relevantFiles.push({ relPath: norm, kind });
    if (kind === 'schematic' || kind === 'pcb' || kind === 'panel') {
      fastValidateRelPaths.push(norm);
    }
  }

  if (relevantFiles.length === 0) {
    return {
      shouldRun: false,
      relevantFiles: [],
      fastValidateRelPaths: [],
      includePcb: Boolean(opts?.alwaysIncludePcb),
      reasonSummary: 'No .eprj3 engineering source files changed.',
    };
  }

  const touchedPcb = relevantFiles.some((f) => f.kind === 'pcb' || f.kind === 'panel');
  const includePcb = Boolean(opts?.alwaysIncludePcb || (touchedPcb && opts?.projectHasPcb !== false));
  const summaryNames = relevantFiles
    .slice(0, 4)
    .map((f) => f.relPath.split('/').pop() ?? f.relPath)
    .join(', ');
  const suffix = relevantFiles.length > 4 ? ` (+${relevantFiles.length - 4})` : '';

  return {
    shouldRun: true,
    relevantFiles,
    fastValidateRelPaths,
    includePcb,
    reasonSummary: `Detected save on ${summaryNames}${suffix} (${includePcb ? 'SCH+PCB' : 'SCH'} watch cycle)`,
  };
}

function basenameSafe(p: string | null | undefined): string | null {
  if (!p) return null;
  const clean = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const seg = clean.split('/').pop() ?? '';
  return seg ? seg.replace(/\.eprj3$/i, '') : null;
}

/**
 * Separates live JLCEDA Pro user GUI sessions (`origin === 'user'` or `headless === false`)
 * from CLI/headless sessions without ever mutating or closing user sessions.
 */
export function summarizeJlcSessions(sessions: SessionInfo[]): JlcSessionSummary {
  const activeUserGuiSessions: WatchableGuiSession[] = [];
  const activeCliSessions: WatchableGuiSession[] = [];
  const watchableProjects: JlcSessionSummary['watchableProjects'] = [];
  const seenPaths = new Set<string>();
  let closedHistoricalCount = 0;

  for (const s of sessions) {
    if (s.status === 'closed') {
      closedHistoricalCount++;
      continue;
    }
    const rawPath = typeof s.path === 'string' && s.path.trim() ? s.path.trim() : null;
    const isEprj3 = Boolean(rawPath && /\.eprj3$/i.test(rawPath));
    const isHeadless = s.headless === true || (s.headless === undefined && s.origin === 'cli');
    const isInternalSandbox = Boolean(rawPath && rawPath.includes('_eda_bench_sandbox'));
    const entry: WatchableGuiSession = {
      sessionId: s.sessionId,
      origin: s.origin ?? (isHeadless ? 'cli' : 'user'),
      headless: isHeadless,
      status: s.status ?? 'open',
      projectPath: rawPath,
      projectName: basenameSafe(rawPath),
      title: s.title ?? null,
      isEprj3,
    };

    if (entry.headless || isInternalSandbox) {
      activeCliSessions.push(entry);
    } else {
      activeUserGuiSessions.push(entry);
      if (rawPath && isEprj3 && !seenPaths.has(rawPath)) {
        seenPaths.add(rawPath);
        watchableProjects.push({
          sessionId: entry.sessionId,
          projectPath: rawPath,
          projectName: entry.projectName ?? 'Untitled',
          title: entry.title,
        });
      }
    }
  }

  return {
    activeUserGuiSessions,
    activeCliSessions,
    closedHistoricalCount,
    watchableProjects,
  };
}

/**
 * Computes human-readable save-to-save delta between consecutive live watch cycles.
 */
export function computeWatchDelta(
  prev: WatchCycleSnapshot | null,
  next: WatchCycleSnapshot,
): WatchCycleDelta {
  if (!prev) {
    const ok = next.verdict === 'PASS' && !next.decisionBlocked;
    const lockSuffix = next.decisionBlocked ? ` · 决策锁拦截 ${next.decisionViolations.length} 项` : '';
    const headline = ok
      ? `基线就绪：${next.verdict} (${next.score}/100) · 决策锁安全`
      : next.verdict === 'ERROR'
        ? `基线环境/桥接异常：ERROR (${next.score}/100)${lockSuffix}`
        : next.verdict === 'INCONCLUSIVE'
          ? `基线校验未决：INCONCLUSIVE (${next.score}/100)${lockSuffix}`
          : `基线预警：${next.verdict} (${next.score}/100)${lockSuffix}`;
    return {
      cycleNumber: next.cycleNumber,
      scoreDelta: 0,
      verdictChanged: false,
      newlyBrokenLayers: ok ? [] : [...next.failingLayers],
      newlyFixedLayers: [],
      newDecisionViolations: [...next.decisionViolations],
      severity: ok ? 'steady_pass' : 'steady_fail',
      headline,
    };
  }

  const prevFail = new Set(prev.failingLayers);
  const nextFail = new Set(next.failingLayers);
  const newlyBrokenLayers = next.failingLayers.filter((l) => !prevFail.has(l));
  const newlyFixedLayers = prev.failingLayers.filter((l) => !nextFail.has(l));
  const prevViol = new Set(prev.decisionViolations);
  const newDecisionViolations = next.decisionViolations.filter((v) => !prevViol.has(v));
  const scoreDelta = next.score - prev.score;
  const verdictChanged = prev.verdict !== next.verdict;
  const newlyDecisionBlocked = next.decisionBlocked && !prev.decisionBlocked;

  let severity: WatchCycleDelta['severity'];
  let headline: string;
  if (next.verdict === 'ERROR') {
    const isRegressed =
      prev.verdict === 'PASS' || newlyBrokenLayers.length > 0 || newDecisionViolations.length > 0 || newlyDecisionBlocked || scoreDelta < 0;
    severity = isRegressed ? 'regressed' : 'steady_fail';
    const extras: string[] = [];
    if (next.failingLayers.length > 0) extras.push(`受影响层 ${next.failingLayers.join(',')}`);
    if (next.decisionBlocked) extras.push(`决策锁拦截 ${next.decisionViolations.length} 项`);
    headline = isRegressed
      ? `环境/桥接异常：ERROR · ${prev.verdict}(${prev.score}) -> ERROR(${next.score})${extras.length ? ` · ${extras.join(' / ')}` : ''}`
      : `环境/桥接异常：ERROR (${next.score}/100)${extras.length ? ` · ${extras.join(' / ')}` : ' · 非设计缺陷，请检查 CLI/桥接环境'}`;
  } else if (next.verdict === 'INCONCLUSIVE') {
    const isRegressed =
      prev.verdict === 'PASS' || newlyBrokenLayers.length > 0 || newDecisionViolations.length > 0 || newlyDecisionBlocked || scoreDelta < 0;
    severity = isRegressed ? 'regressed' : 'steady_fail';
    const extras: string[] = [];
    if (next.failingLayers.length > 0) extras.push(`受影响层 ${next.failingLayers.join(',')}`);
    if (next.decisionBlocked) extras.push(`决策锁拦截 ${next.decisionViolations.length} 项`);
    headline = isRegressed
      ? `校验未决：INCONCLUSIVE · ${prev.verdict}(${prev.score}) -> INCONCLUSIVE(${next.score})${extras.length ? ` · ${extras.join(' / ')}` : ''}`
      : `校验未决：INCONCLUSIVE (${next.score}/100)${extras.length ? ` · ${extras.join(' / ')}` : ' · 证据不完整，需人工复核或重跑'}`;
  } else if (
    newlyBrokenLayers.length > 0 ||
    newDecisionViolations.length > 0 ||
    newlyDecisionBlocked ||
    scoreDelta < 0 ||
    (prev.verdict === 'PASS' && next.verdict !== 'PASS')
  ) {
    severity = 'regressed';
    const reasons: string[] = [];
    if (newlyBrokenLayers.length > 0) reasons.push(`新增失败层 ${newlyBrokenLayers.join(',')}`);
    if (next.decisionBlocked && newDecisionViolations.length > 0) {
      reasons.push(`触发决策锁 ${newDecisionViolations.length} 项`);
    } else if (newlyDecisionBlocked) {
      reasons.push('触发决策锁');
    }
    headline = `保存触发退化：${prev.verdict}(${prev.score}) -> ${next.verdict}(${next.score})${reasons.length ? ` · ${reasons.join(' / ')}` : ''}`;
  } else if (
    newlyFixedLayers.length > 0 ||
    scoreDelta > 0 ||
    (prev.verdict !== 'PASS' && next.verdict === 'PASS') ||
    (prev.decisionBlocked && !next.decisionBlocked)
  ) {
    severity = 'improved';
    headline = `保存修复改善：${prev.verdict}(${prev.score}) -> ${next.verdict}(${next.score}) (+${scoreDelta})`;
  } else if (next.verdict === 'PASS' && !next.decisionBlocked) {
    severity = 'steady_pass';
    headline = `保存复验通过：PASS (${next.score}/100) · 零退化`;
  } else {
    severity = 'steady_fail';
    const detail =
      next.failingLayers.length > 0
        ? `失败层 ${next.failingLayers.join(',')}${next.decisionBlocked ? ` · 决策锁拦截 ${next.decisionViolations.length} 项` : ''}`
        : next.decisionBlocked
          ? `决策锁拦截${next.decisionViolations.length > 0 ? ` ${next.decisionViolations.length} 项` : ''}`
          : '待排查';
    headline = `仍有待修缺陷：${next.verdict} (${next.score}/100) · ${detail}`;
  }

  return {
    cycleNumber: next.cycleNumber,
    scoreDelta,
    verdictChanged,
    newlyBrokenLayers,
    newlyFixedLayers,
    newDecisionViolations,
    severity,
    headline,
  };
}
