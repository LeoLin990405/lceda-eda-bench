import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  buildCrossProbeInvokeScript,
  extractCrossProbeTargetsFromReport,
  type CrossProbeTarget,
} from '../core/editor-crossprobe.js';
import type { WatchableGuiSession } from '../core/live-watch.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { createSandboxCopy, discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { discoverActiveJlcGuiProjects } from './watch-runner.js';

export interface CrossProbeExecutionResult {
  ok: boolean;
  mode: 'locate' | 'clear';
  tabId: string | null;
  crossProbedSch: boolean;
  crossProbedPcb: boolean;
  highlightedNets: string[];
  markersPlaced: number;
  markersCleared: boolean;
  zoomed: boolean;
  toastShown: boolean;
  warnings: string[];
}

export interface LocateInEditorOptions {
  target?: CrossProbeTarget;
  /** Optional path to an EDA-Bench report.json to auto-extract findings & coordinates. */
  fromReportPath?: string;
  /** Explicit live GUI session ID to target (never closed by EDA-Bench). */
  sessionId?: string;
  /** Optional project path to match an open GUI session or probe headlessly when allowHeadlessProbe=true. */
  projectPath?: string;
  /** Allow opening a temporary isolated headless session when no GUI window is open (for scripted tests). */
  allowHeadlessProbe?: boolean;
  /** Optional injected driver/detect functions for deterministic unit testing. */
  driver?: EdaDriverPort;
  detectCliFn?: typeof detectCli;
}

export interface LocateInEditorResult {
  ok: boolean;
  error?: string;
  attachedMode: 'gui-session' | 'headless-sandbox' | 'none';
  sessionId: string | null;
  projectPath: string | null;
  target: CrossProbeTarget;
  execution: CrossProbeExecutionResult | null;
  warnings: string[];
}

interface NormalizedProjectPath {
  canonical: string;
  dir: string;
  eprj3Base: string | null;
  isWindowsStyle: boolean;
}

function normalizeComparablePath(raw: string): NormalizedProjectPath {
  const trimmed = raw.trim();
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(trimmed);
  const isWinUnc = /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(trimmed);
  const isWindowsStyle = isWinDrive || isWinUnc || (trimmed.includes('\\') && !trimmed.startsWith('/'));

  let canonical: string;
  if (isWinDrive || isWinUnc) {
    const winNorm = path.win32.normalize(trimmed.replace(/\//g, '\\'));
    canonical = winNorm.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (/^[a-z]:$/.test(canonical)) canonical = `${canonical}/`;
  } else if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    const posixNorm = path.posix.normalize(trimmed.replace(/\\/g, '/'));
    canonical = posixNorm.length > 1 ? posixNorm.replace(/\/+$/, '') : posixNorm;
  } else {
    const resolved = path.resolve(trimmed.replace(/\\/g, path.sep));
    canonical = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
    if (process.platform === 'win32') canonical = canonical.toLowerCase();
  }

  if (!isWinDrive && !isWinUnc && /^\/private\/(var|tmp)(\/|$)/.test(canonical)) {
    canonical = canonical.slice('/private'.length);
  }

  const lastSlash = canonical.lastIndexOf('/');
  let dir = lastSlash > 0 ? canonical.slice(0, lastSlash) : lastSlash === 0 ? '/' : '';
  if (/^[a-z]:$/.test(dir)) dir = `${dir}/`;
  const base = lastSlash >= 0 ? canonical.slice(lastSlash + 1) : canonical;
  const eprj3Base = base.toLowerCase().endsWith('.eprj3') ? base.toLowerCase() : null;

  return { canonical, dir, eprj3Base, isWindowsStyle };
}

function matchGuiSessionForProject(
  sessions: WatchableGuiSession[],
  requestedProjectPath: string,
): { match: WatchableGuiSession | null; ambiguous: WatchableGuiSession[] } {
  const req = normalizeComparablePath(requestedProjectPath);
  const candidates = sessions
    .filter((s) => Boolean(s.projectPath))
    .map((session) => ({ session, norm: normalizeComparablePath(session.projectPath!) }));

  // Tier 1: Exact normalized path match
  const exact = candidates.filter(({ norm }) => {
    if (norm.canonical === req.canonical) return true;
    if ((norm.isWindowsStyle || req.isWindowsStyle) && norm.canonical.toLowerCase() === req.canonical.toLowerCase()) {
      return true;
    }
    return false;
  });
  if (exact.length >= 1) return { match: exact[0]!.session, ambiguous: [] };

  // Tier 2: Containing directory match
  const dirMatches = candidates.filter(({ norm }) => {
    if (norm.dir && norm.dir === req.canonical) return true;
    if (req.dir && req.dir === norm.canonical) return true;
    if (norm.isWindowsStyle || req.isWindowsStyle) {
      const reqLow = req.canonical.toLowerCase();
      const normLow = norm.canonical.toLowerCase();
      if (norm.dir && norm.dir.toLowerCase() === reqLow) return true;
      if (req.dir && req.dir.toLowerCase() === normLow) return true;
    }
    return false;
  });
  if (dirMatches.length === 1) return { match: dirMatches[0]!.session, ambiguous: [] };
  if (dirMatches.length > 1) return { match: null, ambiguous: dirMatches.map((m) => m.session) };

  // Tier 3: Unique .eprj3 basename match
  if (req.eprj3Base) {
    const baseMatches = candidates.filter(({ norm }) => norm.eprj3Base === req.eprj3Base);
    if (baseMatches.length === 1) return { match: baseMatches[0]!.session, ambiguous: [] };
    if (baseMatches.length > 1) return { match: null, ambiguous: baseMatches.map((m) => m.session) };
  }

  return { match: null, ambiguous: [] };
}

export async function locateInLiveEditor(opts: LocateInEditorOptions): Promise<LocateInEditorResult> {
  const warnings: string[] = [];
  let target: CrossProbeTarget = opts.target ?? {};

  if (opts.fromReportPath) {
    const raw = await readFile(path.resolve(opts.fromReportPath), 'utf8');
    const report = JSON.parse(raw) as JudgeReport;
    const extracted = extractCrossProbeTargetsFromReport(report);
    target = {
      ...extracted.target,
      ...opts.target,
      components:
        opts.target?.components && opts.target.components.length > 0
          ? opts.target.components
          : extracted.target.components,
      nets:
        opts.target?.nets && opts.target.nets.length > 0
          ? opts.target.nets
          : extracted.target.nets,
      markers:
        opts.target?.markers && opts.target.markers.length > 0
          ? opts.target.markers
          : extracted.target.markers,
    };
  }

  const detectFn = opts.detectCliFn ?? detectCli;
  let driver = opts.driver;
  if (!driver) {
    const det = await detectFn();
    if (!det.ok) {
      return {
        ok: false,
        attachedMode: 'none',
        sessionId: null,
        projectPath: opts.projectPath ?? null,
        target,
        execution: null,
        warnings: [`JLCEDA Pro CLI 不可用: ${det.warnings.join('; ')}`],
      };
    }
    driver = new LcedaCliDriver(det.executable);
  }

  const script = buildCrossProbeInvokeScript(target);

  // 1. Prefer live GUI session (explicit or auto-discovered) — never close user GUI windows!
  let targetSessionId = opts.sessionId?.trim() || '';
  const requestedProjectPath = opts.projectPath?.trim() || '';
  let resolvedProjectPath: string | null = requestedProjectPath || null;

  if (!targetSessionId) {
    const gui = await discoverActiveJlcGuiProjects({ driver, detectCliFn: detectFn });
    const sessions = gui.summary.activeUserGuiSessions;
    if (gui.error) {
      warnings.push(gui.error);
    }

    if (requestedProjectPath) {
      const { match, ambiguous } = matchGuiSessionForProject(sessions, requestedProjectPath);
      if (match) {
        targetSessionId = match.sessionId;
        resolvedProjectPath = match.projectPath ?? requestedProjectPath;
      } else if (ambiguous.length > 0) {
        const openList = ambiguous.map((s) => s.projectPath ?? s.projectName ?? s.sessionId).join(', ');
        const errorMsg = `TARGET_PROJECT_AMBIGUOUS: Multiple open JLCEDA GUI sessions match "${requestedProjectPath}" (${openList}). Pass an exact projectPath or explicit sessionId.`;
        return {
          ok: false,
          error: errorMsg,
          attachedMode: 'none',
          sessionId: null,
          projectPath: requestedProjectPath,
          target,
          execution: null,
          warnings: [...warnings, errorMsg],
        };
      } else if (!opts.allowHeadlessProbe) {
        const openList = sessions.map((s) => s.projectPath ?? s.projectName ?? s.sessionId);
        const detail =
          openList.length > 0
            ? `Open GUI sessions: ${openList.join(', ')}`
            : 'No live JLCEDA GUI sessions are currently open';
        const errorMsg = `TARGET_PROJECT_NOT_OPEN: Requested project "${requestedProjectPath}" is not open in any live JLCEDA GUI session. ${detail}.`;
        return {
          ok: false,
          error: errorMsg,
          attachedMode: 'none',
          sessionId: null,
          projectPath: requestedProjectPath,
          target,
          execution: null,
          warnings: [...warnings, errorMsg],
        };
      }
    } else if (sessions.length > 0) {
      const chosen = sessions[0]!;
      if (sessions.length > 1) {
        const openList = sessions.map((s) => s.projectPath ?? s.projectName ?? s.sessionId).join(', ');
        warnings.push(
          `Multiple open JLCEDA GUI sessions detected (${openList}); auto-selected "${chosen.projectPath ?? chosen.sessionId}". Pass projectPath or sessionId to target a specific project.`,
        );
      }
      targetSessionId = chosen.sessionId;
      resolvedProjectPath = chosen.projectPath ?? null;
    }
  }

  if (targetSessionId) {
    const inv = await driver.invokeCode<CrossProbeExecutionResult>(targetSessionId, script, undefined, 30_000);
    if (!inv.ok || !inv.value) {
      warnings.push(`Cross-probe invoke failed: ${inv.error?.message ?? 'unknown error'}`);
      return {
        ok: false,
        attachedMode: 'gui-session',
        sessionId: targetSessionId,
        projectPath: resolvedProjectPath,
        target,
        execution: null,
        warnings,
      };
    }
    return {
      ok: inv.value.ok,
      attachedMode: 'gui-session',
      sessionId: targetSessionId,
      projectPath: resolvedProjectPath,
      target,
      execution: inv.value,
      warnings: [...warnings, ...(inv.value.warnings ?? [])],
    };
  }

  // 2. Fallback: optional isolated headless sandbox probe (strictly opens & closes its own temp session)
  if (opts.allowHeadlessProbe && requestedProjectPath) {
    let resolvedEprj3 = path.resolve(requestedProjectPath);
    if ((await stat(resolvedEprj3)).isDirectory()) {
      const entries = await readdir(resolvedEprj3);
      const found = entries.find((f) => f.endsWith('.eprj3'));
      if (!found) throw new Error(`No .eprj3 file found in directory: ${resolvedEprj3}`);
      resolvedEprj3 = path.join(resolvedEprj3, found);
    }
    const discovered = await discoverEprj3Files(resolvedEprj3);
    const sb = await createSandboxCopy(
      discovered.projectDir,
      path.basename(discovered.eprj3Path),
      `locate-probe-${Date.now()}`,
    );
    let tempSid = '';
    try {
      const execResult = await driver.withHeadlessSession(sb.eprj3Path, async (sid) => {
        tempSid = sid;
        const inv = await driver!.invokeCode<CrossProbeExecutionResult>(sid, script, undefined, 30_000);
        if (!inv.ok || !inv.value) {
          throw new Error(inv.error?.message ?? 'Cross-probe invoke failed in headless probe');
        }
        return inv.value;
      });
      return {
        ok: execResult.ok,
        attachedMode: 'headless-sandbox',
        sessionId: tempSid || null,
        projectPath: discovered.eprj3Path,
        target,
        execution: execResult,
        warnings: [...warnings, ...(execResult.warnings ?? [])],
      };
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
      return {
        ok: false,
        attachedMode: 'headless-sandbox',
        sessionId: tempSid || null,
        projectPath: discovered.eprj3Path,
        target,
        execution: null,
        warnings,
      };
    } finally {
      await sb.cleanup();
    }
  }

  return {
    ok: false,
    attachedMode: 'none',
    sessionId: null,
    projectPath: resolvedProjectPath,
    target,
    execution: null,
    warnings: [
      '未检测到正在运行的嘉立创 EDA 桌面 GUI 会话。请先在嘉立创 EDA 专业版中打开工程，或传入 --project <path> --headless-probe 进行无头探针测试。',
    ],
  };
}
