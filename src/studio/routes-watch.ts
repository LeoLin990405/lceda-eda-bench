import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { WatchCycleDelta } from '../core/live-watch.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import {
  discoverActiveJlcGuiProjects,
  startEprj3Watch,
  type ProjectWatchHandle,
  type WatchEvent,
} from '../runners/watch-runner.js';
import { locateInLiveEditor } from '../runners/editor-locator.js';
import {
  clearWorkspaceWaveformMirror,
  computeWorkspaceScorecard,
  extractBoardTruthBomFromArtifacts,
  extractOptionalAuditExtras,
  loadWorkspace,
  mergeCleanupWarnings,
  resolveStudioWaveformSelection,
  saveWorkspace,
  type BoardWorkspaceRecord,
} from './workspace-store.js';

export interface WatchRouteDeps {
  runsDir: string;
  decisionsStorePath: string;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
  startWatchFn?: typeof startEprj3Watch;
  listWorkspacesFn: () => Promise<Array<{ workspace: BoardWorkspaceRecord; scorecard: ReturnType<typeof computeWorkspaceScorecard> }>>;
}

export interface StudioWatchController {
  stop(): Promise<void>;
}

interface WatchBroadcastEvent {
  type: string;
  ts: string;
  workspaceId: string;
  payload: Record<string, unknown>;
}

const StartWatchBodySchema = z.object({
  includePcb: z.boolean().optional(),
  verifyLcsc: z.boolean().optional(),
  debounceMs: z.number().int().min(100).max(10_000).optional(),
  runInitialCheck: z.boolean().optional(),
  asyncInitialCheck: z.boolean().optional(),
});

const AttachGuiBodySchema = z.object({
  sessionId: z.string().trim().min(1),
  startWatch: z.boolean().optional(),
  includePcb: z.boolean().optional(),
  verifyLcsc: z.boolean().optional(),
  asyncInitialCheck: z.boolean().optional(),
});

const LocateBodySchema = z.object({
  components: z.array(z.string().trim().min(1)).optional(),
  pins: z.array(z.string().trim().min(1)).optional(),
  nets: z.array(z.string().trim().min(1)).optional(),
  markers: z
    .array(
      z.object({
        xMm: z.number().optional(),
        yMm: z.number().optional(),
        radiusMm: z.number().optional(),
        xRaw: z.number().optional(),
        yRaw: z.number().optional(),
        radiusRaw: z.number().optional(),
      }),
    )
    .optional(),
  clearMarkers: z.boolean().optional(),
  severity: z.enum(['error', 'warn', 'info', 'success']).optional(),
  docKind: z.enum(['auto', 'sch', 'pcb']).optional(),
  message: z.string().optional(),
  sessionId: z.string().trim().optional(),
  projectPath: z.string().trim().optional(),
  fromReportPath: z.string().trim().optional(),
  allowHeadlessProbe: z.boolean().optional(),
});

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function isPathWithinDir(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Registers native JLCEDA Pro desktop companion routes:
 *  - `GET /api/jlc-sessions`: live user GUI windows (`origin: "user"`) + active watch state
 *  - `POST /api/jlc-sessions/attach`: securely attach an open JLCEDA Pro desktop board into a Workspace
 *  - `POST /api/workspaces/:id/watch/start` & `POST /api/watch/stop`
 *  - `GET /api/watch/events`: live SSE stream firing on every `Cmd+S` save in JLCEDA Pro
 */
export function registerWatchRoutes(app: Hono, deps: WatchRouteDeps): StudioWatchController {
  let activeHandle: ProjectWatchHandle | null = null;
  let activeWorkspaceId: string | null = null;
  let activeCycles = 0;
  let activeLatestDelta: WatchCycleDelta | null = null;
  let watchGeneration = 0;
  let pendingPersist: Promise<void> = Promise.resolve();
  const recentEvents: WatchBroadcastEvent[] = [];
  const listeners = new Set<(ev: WatchBroadcastEvent) => void>();

  const toRunUrl = (absFile: string): string =>
    `/runs/${path.relative(deps.runsDir, absFile).split(path.sep).join('/')}`;

  const broadcast = (type: string, workspaceId: string, payload: Record<string, unknown>): void => {
    const ev: WatchBroadcastEvent = { type, ts: new Date().toISOString(), workspaceId, payload };
    recentEvents.push(ev);
    if (recentEvents.length > 40) recentEvents.shift();
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        listeners.delete(fn);
      }
    }
  };

  const stopActive = async (): Promise<void> => {
    watchGeneration++;
    if (activeHandle) {
      const prevWsId = activeWorkspaceId ?? '';
      const h = activeHandle;
      activeHandle = null;
      activeWorkspaceId = null;
      await h.stop();
      await pendingPersist.catch(() => {});
      broadcast('watch_stopped', prevWsId, { cyclesCompleted: activeCycles });
      return;
    }
    await pendingPersist.catch(() => {});
  };

  const startWatchForWorkspace = async (
    ws: BoardWorkspaceRecord,
    opts: {
      includePcb?: boolean;
      verifyLcsc?: boolean;
      debounceMs?: number;
      runInitialCheck?: boolean;
      asyncInitialCheck?: boolean;
    },
  ): Promise<void> => {
    if (!ws.eprj3Path) {
      throw new Error('该工作区未绑定 .eprj3 工程，无法启动实时文件监控。');
    }
    await stopActive();
    const myGen = ++watchGeneration;
    activeWorkspaceId = ws.id;
    activeCycles = 0;
    activeLatestDelta = null;

    const outDir = path.join(deps.runsDir, `studio-watch-${ws.id}`);
    const runSyncInitial = opts.asyncInitialCheck ? false : opts.runInitialCheck !== false;
    const watchReq: Parameters<typeof startEprj3Watch>[0] = {
      projectPath: ws.eprj3Path,
      outDir,
      includePcb: opts.includePcb ?? Boolean(ws.hasPcb),
      verifyLcsc: opts.verifyLcsc === true,
      decisionsStorePath: deps.decisionsStorePath,
      debounceMs: opts.debounceMs ?? 600,
      runInitialCheck: runSyncInitial,
      driver: deps.driver,
      catalogClient: deps.catalogClient,
      cliVersionOverride: deps.cliVersionOverride,
      onEvent: (ev: WatchEvent) => {
        if (ev.type === 'ready') {
          broadcast('watch_ready', ws.id, {
            projectDir: ev.projectDir,
            eprj3Path: ev.eprj3Path,
            watchedDirsCount: ev.watchedDirs.length,
          });
        } else if (ev.type === 'change_detected') {
          broadcast('watch_change', ws.id, {
            changedFiles: ev.changedFiles,
            reasonSummary: ev.reasonSummary,
          });
        } else if (ev.type === 'fast_l1') {
          broadcast('watch_fast_l1', ws.id, {
            results: ev.results,
            totalErrors: ev.totalErrors,
          });
        } else if (ev.type === 'cycle_done') {
          activeCycles = ev.result.snapshot.cycleNumber;
          activeLatestDelta = ev.result.delta;
          pendingPersist = pendingPersist.then(async () => {
            if (myGen !== watchGeneration) return;
            try {
              const fresh = (await loadWorkspace(deps.runsDir, ws.id)) ?? ws;
              const auditOutDir = path.dirname(ev.result.audit.summary.reportJsonPath);
              const artDir = path.join(auditOutDir, 'artifacts');
              const extractedBom = await extractBoardTruthBomFromArtifacts(artDir);
              const topSvg = (await fileExists(path.join(artDir, 'pcb-top.svg')))
                ? toRunUrl(path.join(artDir, 'pcb-top.svg'))
                : fresh.truth.topSvgUrl;
              const botSvg = (await fileExists(path.join(artDir, 'pcb-bottom.svg')))
                ? toRunUrl(path.join(artDir, 'pcb-bottom.svg'))
                : fresh.truth.bottomSvgUrl;
              const auditSummary = ev.result.audit.summary;
              const auditExtras = {
                ...extractOptionalAuditExtras(ev.result.audit),
                ...extractOptionalAuditExtras(auditSummary),
              };
              const effectiveWaveformAvailable = auditSummary.waveformAvailable ?? auditExtras.waveformAvailable;
              const effectiveAutoSimInfraError = auditSummary.autoSimInfraError ?? auditExtras.autoSimInfraError;
              const defaultWavePath = path.join(artDir, 'waveform.svg');
              const hintedWavePath = ev.result.audit.report.artifacts.waveformSvgPath;
              let currentWavePath: string | undefined;
              if (hintedWavePath && isPathWithinDir(auditOutDir, hintedWavePath) && (await fileExists(hintedWavePath))) {
                currentWavePath = path.resolve(hintedWavePath);
              } else if (await fileExists(defaultWavePath)) {
                currentWavePath = defaultWavePath;
              }
              const waveSelection = resolveStudioWaveformSelection({
                waveformAvailable: effectiveWaveformAvailable,
                autoSimInfraError: effectiveAutoSimInfraError,
                currentFileExists: Boolean(currentWavePath),
                currentFileUrl: currentWavePath ? toRunUrl(currentWavePath) : undefined,
                priorUrl: fresh.truth.waveformSvgUrl,
                keepPriorOnLegacyMiss: true,
              });
              const waveSvg = waveSelection.url;
              const mirrorCleanupWarning = waveSelection.shouldClearMirror
                ? await clearWorkspaceWaveformMirror(deps.runsDir, fresh.id)
                : undefined;
              const mergedCleanupWarning = mergeCleanupWarnings(
                auditSummary.autoSimCleanupWarning ?? auditExtras.autoSimCleanupWarning,
                mirrorCleanupWarning,
              );
              const certUrl = toRunUrl(auditSummary.certificateHtmlPath);
              const lcscRaw = (await fileExists(path.join(artDir, 'lcsc-truth.json')))
                ? (JSON.parse(await readFile(path.join(artDir, 'lcsc-truth.json'), 'utf8').catch(() => 'null')) as Record<string, unknown> | null)
                : null;
              const now = new Date().toISOString();
              fresh.truth = {
                bom: extractedBom.length > 0 ? extractedBom : fresh.truth.bom,
                topSvgUrl: topSvg,
                bottomSvgUrl: botSvg,
                waveformSvgUrl: waveSvg,
                certificateUrl: certUrl,
                extractedAt: now,
              };
              fresh.latestAudit = {
                verdict: auditSummary.verdict,
                score: auditSummary.score,
                componentCount: auditSummary.componentCount,
                netCount: auditSummary.netCount,
                ledgerVerified: auditSummary.ledgerVerified,
                failingLayers: ev.result.snapshot.failingLayers,
                layers: ev.result.audit.report.layers.map((l) => ({
                  layer: l.layer,
                  verdict: l.verdict,
                  summary: l.summary,
                  findings: l.findings.slice(0, 30).map((f) => ({
                    severity: f.severity,
                    code: f.code,
                    message: f.message,
                    location: f.location,
                  })),
                })),
                lcscSummary: lcscRaw,
                waveformAvailable: effectiveWaveformAvailable,
                autoSimEngine: auditSummary.autoSimEngine ?? auditExtras.autoSimEngine,
                autoSimInfraError: effectiveAutoSimInfraError,
                autoSimCleanupWarning: mergedCleanupWarning,
                certificateUrl: certUrl,
                ranAt: now,
              };
              if (lcscRaw) {
                const rowsArr = Array.isArray(lcscRaw.rows) ? lcscRaw.rows : [];
                const verifiedCount = Number(lcscRaw.verifiedCount ?? 0);
                fresh.latestLcsc = {
                  verifiedCount,
                  totalWithLcsc: Number(lcscRaw.totalWithLcsc ?? 0) || rowsArr.length || verifiedCount,
                  outOfStockCount: Number(lcscRaw.outOfStockCount ?? 0),
                  notFoundCount: Number(lcscRaw.notFoundCount ?? 0),
                  packageMismatchCount: Number(lcscRaw.packageMismatchCount ?? 0),
                  estimatedBoardBomUsd: Number(lcscRaw.estimatedUnitBomUsd ?? lcscRaw.estimatedBoardBomUsd ?? 0),
                  rawTruth: lcscRaw,
                  ranAt: now,
                };
              }
              fresh.latestDecisionCheck = {
                blocked: ev.result.snapshot.decisionBlocked,
                activeRules: ev.result.snapshot.activeDecisionRules ?? fresh.latestDecisionCheck?.activeRules ?? 0,
                violationMessages: ev.result.snapshot.decisionViolations,
                ranAt: now,
              };
              if (myGen !== watchGeneration) return;
              await saveWorkspace(deps.runsDir, fresh);
              broadcast('watch_cycle', fresh.id, {
                snapshot: ev.result.snapshot,
                delta: ev.result.delta,
                certificateUrl: certUrl,
                scorecard: computeWorkspaceScorecard(fresh),
              });
            } catch (err) {
              broadcast('watch_error', ws.id, { message: String(err) });
            }
          });
        } else if (ev.type === 'error') {
          broadcast('watch_error', ws.id, { message: ev.message });
        }
      },
    };
    activeHandle = deps.startWatchFn
      ? await deps.startWatchFn(watchReq)
      : await startEprj3Watch({ ...watchReq });
    if (runSyncInitial) {
      await pendingPersist.catch(() => {});
    }
    if (opts.asyncInitialCheck && opts.runInitialCheck !== false && activeHandle) {
      const handleRef = activeHandle;
      void handleRef.triggerCheck([]).catch((err) => {
        broadcast('watch_error', ws.id, { message: err instanceof Error ? err.message : String(err) });
      });
    }
  };

  app.get('/api/jlc-sessions', async (c) => {
    const gui = await discoverActiveJlcGuiProjects({ driver: deps.driver });
    return c.json(
      {
        ...gui,
        activeWatch: activeHandle
          ? {
              running: true,
              workspaceId: activeWorkspaceId,
              projectPath: activeHandle.eprj3Path,
              watchedDirsCount: activeHandle.watchedDirs.length,
              cyclesCompleted: activeCycles,
              latestDelta: activeLatestDelta,
            }
          : null,
      },
      200,
      { 'cache-control': 'no-store' },
    );
  });

  app.post('/api/jlc-sessions/attach', async (c) => {
    const parsed = AttachGuiBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'sessionId is required.' }, 400);
    const gui = await discoverActiveJlcGuiProjects({ driver: deps.driver });
    const target = gui.summary.watchableProjects.find((p) => p.sessionId === parsed.data.sessionId);
    if (!target) {
      return c.json({ ok: false, error: `未找到活跃的 JLCEDA GUI 工程会话：${parsed.data.sessionId}` }, 404);
    }
    const existingList = await deps.listWorkspacesFn();
    let ws = existingList.find((x) => x.workspace.eprj3Path && path.resolve(x.workspace.eprj3Path) === path.resolve(target.projectPath))?.workspace;
    if (!ws) {
      const now = new Date().toISOString();
      const id = `ws-gui-${target.sessionId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}`;
      const discovered = await discoverEprj3Files(target.projectPath).catch(() => null);
      const hasPcb = Boolean(discovered && discovered.epcb2Files.length > 0);
      ws = {
        id,
        name: `[桌面实时] ${target.projectName}`,
        subtitle: `JLCEDA Pro GUI 活跃工程 · ${target.projectPath}`,
        kind: 'eprj3',
        eprj3Path: target.projectPath,
        relPath: target.projectPath,
        hasPcb,
        createdAt: now,
        updatedAt: now,
        truth: { bom: [] },
        photos: [],
      };
      await saveWorkspace(deps.runsDir, ws);
    }
    if (parsed.data.startWatch !== false) {
      await startWatchForWorkspace(ws, {
        includePcb: parsed.data.includePcb,
        verifyLcsc: parsed.data.verifyLcsc,
        asyncInitialCheck: parsed.data.asyncInitialCheck,
      });
    }
    return c.json({ ok: true, workspace: ws, scorecard: computeWorkspaceScorecard(ws) }, 200);
  });

  app.post('/api/workspaces/:id/watch/start', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = StartWatchBodySchema.safeParse(await c.req.json().catch(() => ({})));
    try {
      await startWatchForWorkspace(ws, parsed.success ? parsed.data : {});
      return c.json(
        {
          ok: true,
          workspaceId: ws.id,
          projectPath: ws.eprj3Path,
          watchedDirsCount: activeHandle?.watchedDirs.length ?? 0,
        },
        200,
      );
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/watch/stop', async (c) => {
    await stopActive();
    return c.json({ ok: true, stopped: true }, 200);
  });

  app.post('/api/locate', async (c) => {
    const parsed = LocateBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid locate payload.' }, 400);
    }
    const d = parsed.data;
    const res = await locateInLiveEditor({
      target: {
        components: d.components,
        pins: d.pins,
        nets: d.nets,
        markers: d.markers,
        clearMarkers: d.clearMarkers,
        severity: d.severity,
        docKind: d.docKind,
        message: d.message,
        zoom: true,
      },
      fromReportPath: d.fromReportPath,
      sessionId: d.sessionId,
      projectPath: d.projectPath,
      allowHeadlessProbe: d.allowHeadlessProbe,
      driver: deps.driver,
    });
    if (res.ok) {
      broadcast('canvas_located', activeWorkspaceId ?? '', {
        mode: res.execution?.mode ?? 'locate',
        sessionId: res.sessionId,
        components: res.target.components ?? [],
        nets: res.target.nets ?? [],
        markersPlaced: res.execution?.markersPlaced ?? 0,
      });
    }
    return c.json(res, res.ok ? 200 : 400);
  });

  app.get('/api/watch/events', (c) =>
    streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'watch_status',
        data: JSON.stringify({
          running: Boolean(activeHandle),
          workspaceId: activeWorkspaceId,
          cyclesCompleted: activeCycles,
          latestDelta: activeLatestDelta,
        }),
      });
      await new Promise<void>((resolve) => {
        let chain = Promise.resolve();
        const fn = (ev: WatchBroadcastEvent): void => {
          chain = chain
            .then(() => stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) }))
            .catch(() => {
              listeners.delete(fn);
              resolve();
            });
        };
        listeners.add(fn);
        stream.onAbort(() => {
          listeners.delete(fn);
          resolve();
        });
      });
    }),
  );

  return { stop: stopActive };
}
