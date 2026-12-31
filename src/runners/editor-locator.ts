import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  buildCrossProbeInvokeScript,
  extractCrossProbeTargetsFromReport,
  type CrossProbeTarget,
} from '../core/editor-crossprobe.js';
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
  attachedMode: 'gui-session' | 'headless-sandbox' | 'none';
  sessionId: string | null;
  projectPath: string | null;
  target: CrossProbeTarget;
  execution: CrossProbeExecutionResult | null;
  warnings: string[];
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
  let resolvedProjectPath: string | null = opts.projectPath ? path.resolve(opts.projectPath) : null;

  if (!targetSessionId) {
    const gui = await discoverActiveJlcGuiProjects({ driver, detectCliFn: detectFn });
    const sessions = gui.summary.activeUserGuiSessions;
    const match = resolvedProjectPath
      ? sessions.find(
          (s) =>
            s.projectPath &&
            (path.resolve(s.projectPath) === resolvedProjectPath ||
              path.resolve(path.dirname(s.projectPath)) === resolvedProjectPath),
        )
      : undefined;
    const chosen = match ?? sessions[0];
    if (chosen) {
      targetSessionId = chosen.sessionId;
      resolvedProjectPath = chosen.projectPath ?? resolvedProjectPath;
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
  if (opts.allowHeadlessProbe && opts.projectPath) {
    let resolvedEprj3 = path.resolve(opts.projectPath);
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
