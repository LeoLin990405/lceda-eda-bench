import { watch, type FSWatcher } from 'node:fs';
import { access, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { evaluateDecisionsAgainstNetlist } from '../core/decision-guard.js';
import {
  computeWatchDelta,
  planIncrementalWatchActions,
  summarizeJlcSessions,
  type JlcSessionSummary,
  type WatchCycleDelta,
  type WatchCycleSnapshot,
} from '../core/live-watch.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { isBenignUpstreamEpcb2Error } from '../core/pcb-evaluator.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { loadDecisionLedger } from '../ledger/decision-store.js';
import { auditProject, type AuditProjectResult } from './project-auditor.js';

export interface WatchFastL1Result {
  file: string;
  ok: boolean;
  errorCount: number;
  firstError?: string;
  durationMs: number;
}

export interface WatchCycleResult {
  snapshot: WatchCycleSnapshot;
  delta: WatchCycleDelta;
  fastL1: WatchFastL1Result[];
  audit: AuditProjectResult;
}

export type WatchEvent =
  | { type: 'ready'; projectDir: string; eprj3Path: string; hasPcb: boolean; watchedDirs: string[] }
  | { type: 'change_detected'; changedFiles: string[]; reasonSummary: string }
  | { type: 'fast_l1'; results: WatchFastL1Result[]; totalErrors: number }
  | { type: 'cycle_done'; result: WatchCycleResult }
  | { type: 'error'; message: string }
  | { type: 'stopped'; cyclesCompleted: number };

export interface StartProjectWatchOptions {
  projectPath: string;
  outDir: string;
  includePcb?: boolean;
  verifyLcsc?: boolean;
  decisionsStorePath?: string;
  debounceMs?: number;
  runInitialCheck?: boolean;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
  onEvent?: (ev: WatchEvent) => void;
}

export interface ProjectWatchHandle {
  projectDir: string;
  eprj3Path: string;
  watchedDirs: string[];
  getLatest(): WatchCycleResult | null;
  triggerCheck(changedRelPaths?: string[]): Promise<WatchCycleResult>;
  stop(): Promise<void>;
}

/**
 * Discovers live JLCEDA Pro desktop GUI windows (`origin: "user"`) without touching or
 * closing any user window, so EDA-Bench can attach directly to the board the engineer is editing.
 */
export async function discoverActiveJlcGuiProjects(opts?: {
  driver?: EdaDriverPort;
  detectCliFn?: typeof detectCli;
}): Promise<{
  cliOk: boolean;
  cliVersion: string;
  summary: JlcSessionSummary;
  error?: string;
}> {
  if (opts?.driver) {
    const res = await opts.driver.listSessions();
    if (!res.ok || !Array.isArray(res.value)) {
      return {
        cliOk: true,
        cliVersion: 'injected-driver',
        summary: summarizeJlcSessions([]),
        error: res.error?.message,
      };
    }
    return {
      cliOk: true,
      cliVersion: 'injected-driver',
      summary: summarizeJlcSessions(res.value),
    };
  }

  const detect = opts?.detectCliFn ?? detectCli;
  const info = await detect();
  if (!info.ok) {
    return {
      cliOk: false,
      cliVersion: '',
      summary: summarizeJlcSessions([]),
      error: info.warnings.join('; ') || 'JLCEDA Pro CLI not detected',
    };
  }
  const driver = new LcedaCliDriver(info.executable);
  const sess = await driver.listSessions();
  if (!sess.ok || !Array.isArray(sess.value)) {
    return {
      cliOk: true,
      cliVersion: info.version,
      summary: summarizeJlcSessions([]),
      error: sess.error?.message ?? 'Failed to list JLCEDA sessions',
    };
  }
  return {
    cliOk: true,
    cliVersion: info.version,
    summary: summarizeJlcSessions(sess.value),
  };
}

async function resolveProjectDirAndFile(projectPath: string): Promise<{
  projectDir: string;
  eprj3Path: string;
  hasPcb: boolean;
}> {
  const abs = path.resolve(projectPath);
  let eprj3Path = abs;
  if (!abs.toLowerCase().endsWith('.eprj3')) {
    const entries = await readdir(abs);
    const matches = entries.filter((f) => f.toLowerCase().endsWith('.eprj3'));
    if (matches.length !== 1) {
      throw new Error(`Expected exactly 1 .eprj3 file in ${abs}, found ${matches.length}.`);
    }
    eprj3Path = path.join(abs, matches[0]!);
  }
  const discovered = await discoverEprj3Files(eprj3Path);
  const canonicalProjectDir = await realpath(discovered.projectDir).catch(() => discovered.projectDir);
  const canonicalEprj3Path = path.join(canonicalProjectDir, path.basename(discovered.eprj3Path));
  return {
    projectDir: canonicalProjectDir,
    eprj3Path: canonicalEprj3Path,
    hasPcb: discovered.epcb2Files.length > 0,
  };
}

async function collectWatchableSubdirs(projectDir: string): Promise<string[]> {
  const dirs = [projectDir];
  const walk = async (cur: string, depth: number): Promise<void> => {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'runs') continue;
      const full = path.join(cur, e.name);
      dirs.push(full);
      await walk(full, depth + 1);
    }
  };
  await walk(projectDir, 0);
  return dirs;
}

/**
 * Starts a cross-OS live companion watcher on a JLCEDA Pro `.eprj3` project folder.
 * On every `Cmd+S` save (from JLCEDA Pro GUI or an external AI Agent), runs:
 *   1. Sub-second L1 `format validate` on touched `.esch2`/`.epcb2`/`.epan2` files;
 *   2. Isolated sandbox 5-layer audit (never mutating or closing user GUI sessions);
 *   3. `memfw` decision guard verification + save-to-save delta alert.
 */
export async function startEprj3Watch(opts: StartProjectWatchOptions): Promise<ProjectWatchHandle> {
  const { projectDir, eprj3Path, hasPcb } = await resolveProjectDirAndFile(opts.projectPath);
  await mkdir(opts.outDir, { recursive: true });

  const debounceMs = Math.max(100, opts.debounceMs ?? 600);
  const emit = (ev: WatchEvent): void => {
    try {
      opts.onEvent?.(ev);
    } catch {
      // Never crash watcher on listener error
    }
  };

  let driver: EdaDriverPort | undefined = opts.driver;
  let driverResolved = Boolean(driver);
  const ensureDriver = async (): Promise<EdaDriverPort | undefined> => {
    if (driverResolved) return driver;
    driverResolved = true;
    const det = await detectCli();
    if (det.ok) driver = new LcedaCliDriver(det.executable);
    return driver;
  };

  let cycleNumber = 0;
  let latestCycleNumber = 0;
  let stopped = false;
  let running = false;
  let latest: WatchCycleResult | null = null;
  let previousSnapshot: WatchCycleSnapshot | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  const pendingFiles = new Set<string>();
  const watchers: FSWatcher[] = [];
  let pollTimer: NodeJS.Timeout | null = null;
  const knownStats = new Map<string, string>();
  let baselineCaptured = false;

  interface QueuedCheck {
    changedRelPaths: string[];
    includePcbOverride?: boolean;
    resolve: (result: WatchCycleResult) => void;
    reject: (err: unknown) => void;
  }
  const checkQueue: QueuedCheck[] = [];

  const fileSig = (st: { mtimeMs: number; size: number }): string => `${st.mtimeMs}:${st.size}`;

  const snapshotKnownFiles = async (): Promise<string[]> => {
    const changed: string[] = [];
    const disc = await discoverEprj3Files(eprj3Path).catch(() => null);
    if (!disc) return changed;
    const allFiles = [disc.eprj3Path, ...disc.esch2Files, ...disc.epcb2Files, ...disc.epan2Files, ...disc.ecfgFiles];
    for (const abs of allFiles) {
      const st = await stat(abs).catch(() => null);
      if (!st) continue;
      const rel = path.relative(projectDir, abs).split(path.sep).join('/');
      const sig = fileSig(st);
      const prev = knownStats.get(rel);
      if (prev === undefined) {
        knownStats.set(rel, sig);
        if (baselineCaptured) changed.push(rel);
      } else if (sig !== prev) {
        knownStats.set(rel, sig);
        changed.push(rel);
      }
    }
    baselineCaptured = true;
    return changed;
  };

  const runCycle = async (changedRelPaths: string[], includePcbOverride?: boolean): Promise<WatchCycleResult> => {
    const thisCycle = ++cycleNumber;
    const plan =
      changedRelPaths.length > 0
        ? planIncrementalWatchActions(changedRelPaths, {
            alwaysIncludePcb: opts.includePcb,
            projectHasPcb: hasPcb,
          })
        : {
            shouldRun: true,
            relevantFiles: [],
            fastValidateRelPaths: [],
            includePcb: Boolean(opts.includePcb),
            reasonSummary: 'Initial baseline watch verification',
          };

    const activeDriver = await ensureDriver();
    const fastL1: WatchFastL1Result[] = [];
    if (activeDriver && plan.fastValidateRelPaths.length > 0) {
      for (const rel of plan.fastValidateRelPaths.slice(0, 6)) {
        if (stopped) break;
        const absFile = path.join(projectDir, rel);
        const exists = await access(absFile).then(() => true).catch(() => false);
        if (!exists) continue;
        const t0 = Date.now();
        const res = await activeDriver.formatValidate(absFile, 15_000);
        if (stopped) break;
        const isEpcb2 = rel.toLowerCase().endsWith('.epcb2');
        const realProblems =
          res.ok && res.value
            ? (res.value.problems ?? []).filter(
                (p) => p.severity === 'error' && !(isEpcb2 && isBenignUpstreamEpcb2Error(p)),
              )
            : [];
        const errCount = res.ok && res.value ? realProblems.length : 1;
        const firstProblem = realProblems[0];
        fastL1.push({
          file: rel,
          ok: res.ok && errCount === 0,
          errorCount: errCount,
          firstError: firstProblem ? `L${firstProblem.fileLine ?? '?'}: ${firstProblem.message}` : res.error?.message,
          durationMs: Date.now() - t0,
        });
      }
      if (!stopped) {
        emit({
          type: 'fast_l1',
          results: fastL1,
          totalErrors: fastL1.reduce((acc, r) => acc + r.errorCount, 0),
        });
      }
    }

    const cycleOutDir = path.join(opts.outDir, `cycle-${String(thisCycle).padStart(3, '0')}`);
    const audit = await auditProject({
      projectPath: eprj3Path,
      outDir: cycleOutDir,
      runId: `watch-${thisCycle}`,
      includePcb: includePcbOverride ?? plan.includePcb,
      verifyLcsc: opts.verifyLcsc === true,
      driver: opts.driver,
      catalogClient: opts.catalogClient,
      cliVersionOverride: opts.cliVersionOverride,
    });

    let activeDecisionRules = 0;
    let decisionBlocked = false;
    let decisionViolations: string[] = [];
    if (opts.decisionsStorePath) {
      const snap = await loadDecisionLedger(opts.decisionsStorePath);
      if (snap.ok) activeDecisionRules = snap.activeDecisions.length;
      const netText = await readFile(path.join(cycleOutDir, 'artifacts', 'netlist.enet'), 'utf8').catch(() => '');
      if (snap.ok && netText) {
        const gate = evaluateDecisionsAgainstNetlist(snap.activeDecisions, parseJlcNetlist(netText));
        decisionBlocked = !gate.allowed;
        decisionViolations = gate.violations.map((v) => `${v.decisionId} (${v.targetId}): ${v.message}`);
      }
    }

    const snapshot: WatchCycleSnapshot = {
      cycleNumber: thisCycle,
      timestamp: new Date().toISOString(),
      verdict: audit.summary.verdict,
      score: audit.summary.score,
      failingLayers: audit.report.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer),
      activeDecisionRules,
      decisionBlocked,
      decisionViolations,
      fastL1Errors: fastL1.reduce((acc, r) => acc + r.errorCount, 0),
      changedFiles: changedRelPaths,
    };
    const delta = computeWatchDelta(previousSnapshot, snapshot);
    const result: WatchCycleResult = { snapshot, delta, fastL1, audit };
    if (!stopped && snapshot.cycleNumber > latestCycleNumber) {
      latestCycleNumber = snapshot.cycleNumber;
      previousSnapshot = snapshot;
      latest = result;
      emit({ type: 'cycle_done', result });
    }
    return result;
  };

  const pumpQueue = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (!stopped) {
        const next = checkQueue.shift();
        if (next) {
          try {
            const result = await runCycle(next.changedRelPaths, next.includePcbOverride);
            next.resolve(result);
          } catch (err) {
            next.reject(err);
          }
          continue;
        }

        if (pendingFiles.size > 0 && !debounceTimer) {
          const batch = [...pendingFiles];
          pendingFiles.clear();
          const plan = planIncrementalWatchActions(batch, {
            alwaysIncludePcb: opts.includePcb,
            projectHasPcb: hasPcb,
          });
          if (!plan.shouldRun) continue;
          if (stopped) break;
          emit({
            type: 'change_detected',
            changedFiles: plan.relevantFiles.map((f) => f.relPath),
            reasonSummary: plan.reasonSummary,
          });
          if (stopped) break;
          try {
            await runCycle(
              plan.relevantFiles.map((f) => f.relPath),
              plan.includePcb,
            );
          } catch (err) {
            if (!stopped) {
              emit({ type: 'error', message: err instanceof Error ? err.message : String(err) });
            }
          }
          continue;
        }

        break;
      }
    } finally {
      running = false;
      if (stopped) {
        while (checkQueue.length > 0) {
          checkQueue.shift()!.reject(new Error('Watch stopped before queued check started'));
        }
      } else if (checkQueue.length > 0) {
        void pumpQueue();
      } else if (pendingFiles.size > 0 && !debounceTimer) {
        scheduleDrain();
      }
    }
  };

  const enqueueCheck = (changedRelPaths: string[], includePcbOverride?: boolean): Promise<WatchCycleResult> => {
    if (stopped) {
      return Promise.reject(new Error('Watch has been stopped'));
    }
    return new Promise<WatchCycleResult>((resolve, reject) => {
      checkQueue.push({
        changedRelPaths,
        includePcbOverride,
        resolve,
        reject,
      });
      void pumpQueue();
    });
  };

  const scheduleDrain = (): void => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void pumpQueue();
    }, debounceMs);
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    pendingFiles.clear();
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore close errors
      }
    }
    watchers.length = 0;
    while (checkQueue.length > 0) {
      checkQueue.shift()!.reject(new Error('Watch stopped before queued check started'));
    }
    emit({ type: 'stopped', cyclesCompleted: latestCycleNumber });
  };

  await snapshotKnownFiles();

  const watchedDirs = await collectWatchableSubdirs(projectDir);
  const useRecursiveNative = process.platform === 'darwin' || process.platform === 'win32';
  const watchTargets = useRecursiveNative ? [projectDir] : watchedDirs;
  for (const dir of watchTargets) {
    try {
      const w = watch(
        dir,
        { persistent: false, recursive: useRecursiveNative },
        (_eventType, filename) => {
          if (stopped || !filename) return;
          const abs = path.join(dir, String(filename));
          const rel = path.relative(projectDir, abs).split(path.sep).join('/');
          void stat(abs)
            .then((st) => {
              if (stopped || st.isDirectory()) return;
              const sig = fileSig(st);
              const prev = knownStats.get(rel);
              if (prev === sig) return; // Ignore stale macOS FSEvents historical echoes
              knownStats.set(rel, sig);
              pendingFiles.add(rel);
              scheduleDrain();
            })
            .catch(() => {
              if (stopped) return;
              if (knownStats.delete(rel)) {
                pendingFiles.add(rel);
                scheduleDrain();
              }
            });
        },
      );
      w.on('error', (err) => {
        if (!stopped) emit({ type: 'error', message: String(err) });
      });
      watchers.push(w);
    } catch (err) {
      emit({ type: 'error', message: `Failed to watch ${dir}: ${String(err)}` });
    }
  }

  const pollIntervalMs = Math.min(2000, Math.max(250, debounceMs * 2));
  pollTimer = setInterval(() => {
    if (stopped) return;
    void snapshotKnownFiles().then((changed) => {
      if (stopped || changed.length === 0) return;
      for (const rel of changed) pendingFiles.add(rel);
      scheduleDrain();
    });
  }, pollIntervalMs);
  pollTimer.unref?.();

  emit({ type: 'ready', projectDir, eprj3Path, hasPcb, watchedDirs });

  if (opts.runInitialCheck !== false) {
    try {
      await enqueueCheck([], opts.includePcb);
    } catch (err) {
      await stop();
      throw err;
    }
  }

  return {
    projectDir,
    eprj3Path,
    watchedDirs,
    getLatest: () => latest,
    triggerCheck: (changedRelPaths = []) => enqueueCheck(changedRelPaths, opts.includePcb),
    stop,
  };
}
