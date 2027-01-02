import { access, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import type http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { getRequestListener, serve } from '@hono/node-server';
import { Hono } from 'hono';
import { z } from 'zod';
import type { DecisionRule, DecisionTargetType, HardwareDecisionRecord } from '../core/decision-guard.js';
import {
  buildCompanionEextArchive,
  buildCompanionExtensionManifest,
} from '../core/jlc-extension.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { detectCli } from '../drivers/lceda-cli.js';
import { detectNgspice } from '../drivers/ngspice-driver.js';
import {
  parseCrossOsCalibrationJson,
  parseEddScorecardMarkdown,
  type CrossOsCalibrationRecord,
  type ParsedEddScorecard,
} from '../eval/scorecard-parser.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { appendDecision, loadDecisionLedger, supersedeDecision } from '../ledger/decision-store.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import type { VisionInspectResponse } from '../providers/vision-inspector.js';
import { verifyProjectBomWithLcsc } from '../runners/bom-verifier.js';
import { checkProjectAgainstDecisions } from '../runners/decision-runner.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import { auditProject } from '../runners/project-auditor.js';
import type { NativeAgentExecFn, NativeAgentProbeFn } from '../runners/native-agent-runner.js';
import type { startEprj3Watch } from '../runners/watch-runner.js';
import { findTask, TASK_REGISTRY } from '../tasks/registry.js';
import { StudioJobBus } from './job-bus.js';
import { buildEcosystemIntegrationKit } from './routes-ecosystem.js';
import { registerUploadAndVisionRoutes } from './routes-vision.js';
import { registerWatchRoutes, type StudioWatchController } from './routes-watch.js';
import { registerWorkspaceRoutes } from './routes-workspaces.js';
import { renderStudioHtml } from './studio-ui.js';
import { STUDIO_APP_JS } from './ui-app.js';
import { STUDIO_CSS } from './ui-styles.js';
import { VISION_CANVAS_JS } from './ui-vision-canvas.js';
import { getStudioUploadsRoot, listUploadedProjects } from './upload-store.js';
import { loadWorkspace, resolveStudioWaveformSelection, syncAndListWorkspaces } from './workspace-store.js';

const require = createRequire(import.meta.url);
let cachedChartJsPath: string | null = null;
function resolveChartJsBundlePath(repoRoot: string): string | null {
  if (cachedChartJsPath !== null) return cachedChartJsPath || null;
  try {
    const pkgJson = require.resolve('chart.js/package.json');
    cachedChartJsPath = path.join(path.dirname(pkgJson), 'dist', 'chart.umd.min.js');
    return cachedChartJsPath;
  } catch {
    cachedChartJsPath = path.join(repoRoot, 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js');
    return cachedChartJsPath;
  }
}

export interface StudioServerOptions {
  repoRoot: string;
  workspaceDir?: string;
  runsDir?: string;
  decisionsStorePath?: string;
  host?: string;
  port?: number;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
  vlmInspector?: (req: unknown) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
  nativeAgentProbeFn?: NativeAgentProbeFn;
  nativeAgentExecFn?: NativeAgentExecFn;
  auditProjectFn?: typeof auditProject;
  startWatchFn?: typeof startEprj3Watch;
}

export interface StudioServerHandle {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

interface DiscoveredProject {
  name: string;
  eprj3Path: string;
  relPath: string;
  hasPcb: boolean;
}

interface RecentRunItem {
  name: string;
  relUrl: string;
  kind: 'audit' | 'diff';
  mtimeIso: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.cir': 'text/plain; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.zip': 'application/zip',
};

const AddDecisionBodySchema = z.object({
  id: z.string().trim().min(1).optional(),
  targetType: z.enum(['component', 'net', 'pcb_region', 'board_constraint']).optional(),
  targetId: z.string().trim().optional(),
  target: z.string().trim().optional(),
  ruleKind: z.string().trim().optional(),
  key: z.enum(['Value', 'Supplier Part', 'Manufacturer Part', 'Footprint']).optional(),
  pattern: z.string().optional(),
  rationale: z.string().trim().min(1),
  sourceQuote: z.string().trim().min(1),
});

const SupersedeDecisionBodySchema = z.object({
  id: z.string().trim().min(1),
  rationale: z.string().trim().optional(),
  sourceQuote: z.string().trim().optional(),
});

const AuditBodySchema = z.object({
  projectPath: z.string().trim().min(1),
  includePcb: z.boolean().optional(),
  verifyLcsc: z.boolean().optional(),
});

const DiffBodySchema = z.object({
  basePath: z.string().trim().min(1),
  headPath: z.string().trim().min(1),
  includePcb: z.boolean().optional(),
  immutableDesignators: z.array(z.string().trim().min(1)).optional(),
});

const VerifyBomBodySchema = z.object({
  projectPath: z.string().trim().min(1),
  offline: z.boolean().optional(),
});

const OracleBodySchema = z.object({ taskId: z.string().trim().min(1) });
const DecisionCheckBodySchema = z.object({ projectPath: z.string().trim().min(1) });

function isPathWithin(candidate: string, allowedRoots: string[]): boolean {
  const abs = path.resolve(candidate);
  return allowedRoots.some((root) => {
    const r = path.resolve(root);
    return abs === r || abs.startsWith(`${r}${path.sep}`);
  });
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function discoverProjects(roots: string[], repoRoot: string): Promise<DiscoveredProject[]> {
  const seen = new Set<string>();
  const out: DiscoveredProject[] = [];
  const scan = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const eprj3 = entries.find((e) => e.isFile() && e.name.endsWith('.eprj3'));
    if (eprj3) {
      const full = path.join(dir, eprj3.name);
      if (!seen.has(full)) {
        seen.add(full);
        out.push({
          name: path.basename(eprj3.name, '.eprj3'),
          eprj3Path: full,
          relPath: path.relative(repoRoot, full) || full,
          hasPcb: entries.some((e) => e.isDirectory() && e.name === 'pcb'),
        });
      }
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'runs') continue;
      await scan(path.join(dir, e.name), depth + 1);
    }
  };
  for (const r of roots) await scan(r, 0);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

async function discoverRecentRuns(runsDir: string): Promise<RecentRunItem[]> {
  const items: RecentRunItem[] = [];
  const scan = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && (e.name === 'audit-certificate.html' || e.name === 'diff-report.html')) {
        const st = await stat(full).catch(() => null);
        const rel = path.relative(runsDir, full).split(path.sep).join('/');
        items.push({
          name: path.relative(runsDir, path.dirname(full)) || e.name,
          relUrl: `/runs/${rel}`,
          kind: e.name === 'diff-report.html' ? 'diff' : 'audit',
          mtimeIso: st ? st.mtime.toISOString() : new Date(0).toISOString(),
        });
      } else if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'studio-uploads') {
        await scan(full, depth + 1);
      }
    }
  };
  await scan(runsDir, 0);
  items.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  return items.slice(0, 25);
}

async function loadStudioAnalytics(repoRoot: string): Promise<{
  crossOs: CrossOsCalibrationRecord[];
  calibrationSuites: ParsedEddScorecard[];
}> {
  const reportsDir = path.join(repoRoot, 'reports');
  const crossOs: CrossOsCalibrationRecord[] = [];
  const calibrationSuites: ParsedEddScorecard[] = [];
  try {
    const crossDir = path.join(reportsDir, 'cross-os');
    for (const f of (await readdir(crossDir)).filter((n) => n.endsWith('.json')).sort()) {
      const raw = await readFile(path.join(crossDir, f), 'utf8').catch(() => '');
      const rec = raw ? parseCrossOsCalibrationJson(raw) : null;
      if (rec) crossOs.push(rec);
    }
  } catch { /* optional */ }
  try {
    for (const f of (await readdir(reportsDir)).filter((n) => n.endsWith('edd-scorecard.md')).sort()) {
      const raw = await readFile(path.join(reportsDir, f), 'utf8').catch(() => '');
      const sc = raw ? parseEddScorecardMarkdown(f, raw) : null;
      if (sc) calibrationSuites.push(sc);
    }
  } catch { /* optional */ }
  return { crossOs, calibrationSuites };
}

/**
 * Builds the modular `Hono` + `Zod` HTTP & SSE application for `eda-bench studio`.
 */
export function createStudioApp(
  opts: StudioServerOptions,
  watchControllerRef?: { current: StudioWatchController | null },
): Hono {
  const repoRoot = path.resolve(opts.repoRoot);
  const workspaceDir = path.resolve(opts.workspaceDir ?? repoRoot);
  const runsDir = path.resolve(opts.runsDir ?? path.join(repoRoot, 'runs'));
  const uploadsRoot = getStudioUploadsRoot(runsDir);
  const decisionsStorePath = path.resolve(
    opts.decisionsStorePath ?? path.join(workspaceDir, '.eda-bench', 'decisions.jsonl'),
  );
  const allowedProjectRoots = [...new Set([repoRoot, workspaceDir, path.join(repoRoot, 'fixtures'), uploadsRoot])];
  const jobBus = new StudioJobBus();

  const toRunUrl = (absFile: string): string =>
    `/runs/${path.relative(runsDir, absFile).split(path.sep).join('/')}`;

  const app = new Hono();

  // Safe local CORS so JLCEDA Pro native `.eext` extension (`eda.sys_ClientUrl.request` & `sys_IFrame`)
  // can communicate directly with local EDA-Bench Studio across origins.
  app.use('/api/*', async (c, next) => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    c.header('Access-Control-Allow-Headers', 'Content-Type, Accept');
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    await next();
  });

  // Official JLCEDA Pro `.eext` Companion Extension manifest & one-click `.eext` download
  app.get('/api/extension/manifest', (c) => {
    const reqUrl = new URL(c.req.url);
    const studioUrl = `${reqUrl.protocol}//${reqUrl.host}`;
    return c.json(buildCompanionExtensionManifest({ studioUrl }), 200, { 'cache-control': 'no-store' });
  });
  app.get('/api/extension/download', (c) => {
    const reqUrl = new URL(c.req.url);
    const studioUrl = `${reqUrl.protocol}//${reqUrl.host}`;
    const archive = buildCompanionEextArchive({ studioUrl });
    const filename = `${archive.manifest.name}_v${archive.manifest.version}.eext`;
    return new Response(Buffer.from(archive.zipBytes), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${filename}"`,
        'cache-control': 'no-store',
      },
    });
  });

  // Modular frontend assets (100% local, zero CDN)
  app.get('/', (c) => c.html(renderStudioHtml(), 200, { 'cache-control': 'no-store' }));
  app.get('/assets/studio.css', (c) =>
    new Response(STUDIO_CSS, { status: 200, headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' } }),
  );
  app.get('/assets/vision-canvas.js', (c) =>
    new Response(VISION_CANVAS_JS, { status: 200, headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' } }),
  );
  app.get('/assets/studio-app.js', (c) =>
    new Response(STUDIO_APP_JS, { status: 200, headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' } }),
  );
  app.get('/assets/chart.umd.min.js', async (c) => {
    const bundlePath = resolveChartJsBundlePath(repoRoot);
    if (!bundlePath) return c.text('// chart.js unavailable', 404);
    try {
      const buf = await readFile(bundlePath);
      return new Response(buf, {
        status: 200,
        headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' },
      });
    } catch {
      return c.text('// chart.js read failed', 500);
    }
  });

  app.get('/api/ecosystem', (c) =>
    c.json(buildEcosystemIntegrationKit(repoRoot), 200, { 'cache-control': 'no-store' }),
  );

  app.get('/api/overview', async (c) => {
    const [cli, ngspice, projects, uploadedProjects, recentRuns, decisions, analytics] = await Promise.all([
      opts.driver
        ? Promise.resolve({
            ok: true,
            edition: 'mainland' as const,
            command: 'lceda-pro' as const,
            executable: opts.driver.executable,
            version: opts.cliVersionOverride ?? 'injected-mock',
            onPath: true,
            mode: 'HALF_OFFLINE' as const,
            warnings: [],
          })
        : detectCli(),
      detectNgspice(),
      discoverProjects([path.join(repoRoot, 'fixtures'), workspaceDir], repoRoot),
      listUploadedProjects(runsDir),
      discoverRecentRuns(runsDir),
      loadDecisionLedger(decisionsStorePath),
      loadStudioAnalytics(repoRoot),
    ]);

    const catMap = new Map<string, number>();
    for (const t of TASK_REGISTRY) catMap.set(t.category, (catMap.get(t.category) ?? 0) + 1);
    const categoryStats = [...catMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([category, count]) => ({ category, count }));

    return c.json(
      {
        version: '1.0.0-rc1',
        repoRoot,
        workspaceDir,
        runsDir,
        cli,
        ngspice,
        projects,
        uploadedProjects,
        recentRuns,
        decisions,
        categoryStats,
        crossOs: analytics.crossOs,
        calibrationSuites: analytics.calibrationSuites,
        tasks: TASK_REGISTRY.map((t) => ({
          id: t.id,
          title: t.title,
          category: t.category,
          difficulty: t.difficulty,
          fixtureName: t.fixtureName,
          hasFaultInjection: Boolean(t.faultInjection),
          hasPcb: Boolean(t.assertions.pcb),
          hasPhysicsSim: Boolean(t.assertions.physicsSim),
          hasBomDerating: Boolean(t.assertions.bomDerating),
          hasLcscTruth: Boolean(t.assertions.lcscTruth),
        })),
      },
      200,
      { 'cache-control': 'no-store' },
    );
  });

  // Upload sandbox + DSLR real-board optical inspection routes
  registerUploadAndVisionRoutes(app, {
    runsDir,
    jobBus,
    vlmInspector: opts.vlmInspector as never,
    lcscSearchFn: opts.lcscSearchFn,
  });

  const listWorkspacesFn = async () => {
    const [discovered, uploaded] = await Promise.all([
      discoverProjects([path.join(repoRoot, 'fixtures'), workspaceDir], repoRoot),
      listUploadedProjects(runsDir),
    ]);
    return syncAndListWorkspaces(runsDir, discovered, uploaded);
  };

  // Unified Board Workspace verification scaffold routes
  registerWorkspaceRoutes(app, {
    repoRoot,
    runsDir,
    decisionsStorePath,
    jobBus,
    driver: opts.driver,
    catalogClient: opts.catalogClient,
    cliVersionOverride: opts.cliVersionOverride,
    vlmInspector: opts.vlmInspector as never,
    lcscSearchFn: opts.lcscSearchFn,
    nativeAgentProbeFn: opts.nativeAgentProbeFn,
    nativeAgentExecFn: opts.nativeAgentExecFn,
    auditProjectFn: opts.auditProjectFn,
    listWorkspacesFn,
  });

  // Native JLCEDA Pro desktop GUI session sync & live Cmd+S file watch routes
  const watchCtrl = registerWatchRoutes(app, {
    runsDir,
    decisionsStorePath,
    driver: opts.driver,
    catalogClient: opts.catalogClient,
    cliVersionOverride: opts.cliVersionOverride,
    startWatchFn: opts.startWatchFn,
    listWorkspacesFn,
  });
  if (watchControllerRef) watchControllerRef.current = watchCtrl;

  app.get('/api/decisions', async (c) =>
    c.json(await loadDecisionLedger(decisionsStorePath), 200, { 'cache-control': 'no-store' }),
  );

  app.post('/api/decisions', async (c) => {
    const parsed = AddDecisionBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    const b = parsed.data;
    const targetId = (b.targetId || b.target || '').trim();
    if (!targetId) return c.json({ ok: false, error: 'targetId, rationale, and sourceQuote are required.' }, 400);
    const targetType: DecisionTargetType = b.targetType ?? 'component';
    let rule: DecisionRule;
    if (b.ruleKind === 'require_attr_pattern') {
      rule = { kind: 'require_attr_pattern', key: b.key ?? 'Value', pattern: b.pattern ?? '.+' };
    } else if (b.ruleKind === 'forbid_token_edit') {
      rule = {
        kind: 'forbid_token_edit',
        forbiddenTokens: (b.pattern ?? targetId).split(',').map((s) => s.trim()).filter(Boolean),
      };
    } else {
      rule = { kind: 'lock_component' };
    }
    const record: HardwareDecisionRecord = {
      id: b.id ?? `DEC-${Date.now()}`,
      createdAt: new Date().toISOString(),
      author: 'human',
      status: 'active',
      targetType,
      targetId,
      rule,
      rationale: b.rationale,
      sourceQuote: b.sourceQuote,
    };
    const entry = await appendDecision(decisionsStorePath, record);
    return c.json({ ok: true, entry, snapshot: await loadDecisionLedger(decisionsStorePath) }, 201);
  });

  app.post('/api/decisions/supersede', async (c) => {
    const parsed = SupersedeDecisionBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'id is required.' }, 400);
    const entry = await supersedeDecision(
      decisionsStorePath,
      parsed.data.id,
      parsed.data.rationale ?? 'Superseded in Studio',
      parsed.data.sourceQuote ?? 'User superseded rule in EDA-Bench Studio',
    );
    return c.json({ ok: true, entry, snapshot: await loadDecisionLedger(decisionsStorePath) }, 200);
  });

  app.post('/api/audit', async (c) => {
    const parsed = AuditBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !isPathWithin(parsed.data.projectPath, allowedProjectRoots)) {
      return c.json({ ok: false, error: 'Project path is missing or outside allowed workspace roots.' }, 403);
    }
    const { projectPath, includePcb = false, verifyLcsc = false } = parsed.data;
    const job = jobBus.create('audit', 'audit');
    void (async () => {
      try {
        const outDir = path.join(runsDir, `studio-${job.id}`);
        await mkdir(outDir, { recursive: true });
        jobBus.emit(job, 'stage', {
          step: 'SANDBOX',
          message: `创建隔离沙箱：${path.basename(projectPath)} (PCB=${includePcb}, LCSC=${verifyLcsc})`,
        });
        const resAudit = await auditProject({
          projectPath,
          outDir,
          runId: job.id,
          includePcb,
          verifyLcsc,
          driver: opts.driver,
          catalogClient: opts.catalogClient,
          cliVersionOverride: opts.cliVersionOverride,
        });
        for (const l of resAudit.report.layers) {
          jobBus.emit(job, 'stage', { step: l.layer, verdict: l.verdict, message: l.summary });
        }
        const artDir = path.join(outDir, 'artifacts');
        const artifactUrls: Record<string, string> = {};
        for (const [key, fname] of [
          ['pcbTopSvg', 'pcb-top.svg'],
          ['pcbBottomSvg', 'pcb-bottom.svg'],
          ['waveformSvg', 'waveform.svg'],
          ['lcscTruthJson', 'lcsc-truth.json'],
          ['stackupJson', 'stackup.json'],
          ['schematicPng', 'schematic.png'],
        ] as const) {
          const full = path.join(artDir, fname);
          if (fname === 'waveform.svg') {
            const waveSel = resolveStudioWaveformSelection({
              waveformAvailable: resAudit.summary.waveformAvailable,
              autoSimInfraError: resAudit.summary.autoSimInfraError,
              currentFileExists: await fileExists(full),
              currentFileUrl: toRunUrl(full),
              keepPriorOnLegacyMiss: false,
            });
            if (waveSel.url) artifactUrls[key] = waveSel.url;
          } else if (await fileExists(full)) {
            artifactUrls[key] = toRunUrl(full);
          }
        }
        const lcscSummary = artifactUrls.lcscTruthJson
          ? JSON.parse(await readFile(path.join(artDir, 'lcsc-truth.json'), 'utf8').catch(() => 'null'))
          : null;
        jobBus.emit(job, 'done', {
          summary: resAudit.summary,
          certificateUrl: toRunUrl(resAudit.summary.certificateHtmlPath),
          layers: resAudit.report.layers,
          artifactUrls,
          lcscSummary,
        });
      } catch (err) {
        jobBus.emit(job, 'error', { message: String(err) });
      }
    })();
    return c.json({ ok: true, jobId: job.id }, 202);
  });

  app.post('/api/diff-judge', async (c) => {
    const parsed = DiffBodySchema.safeParse(await c.req.json().catch(() => null));
    if (
      !parsed.success ||
      !isPathWithin(parsed.data.basePath, allowedProjectRoots) ||
      !isPathWithin(parsed.data.headPath, allowedProjectRoots)
    ) {
      return c.json({ ok: false, error: 'Base or head project path is missing or outside allowed workspace roots.' }, 403);
    }
    const { basePath, headPath, includePcb = false, immutableDesignators = [] } = parsed.data;
    const job = jobBus.create('diff-judge', 'diff');
    void (async () => {
      try {
        const outDir = path.join(runsDir, `studio-${job.id}`);
        await mkdir(outDir, { recursive: true });
        jobBus.emit(job, 'stage', { step: 'DIFF_START', message: `正在对比 ${path.basename(basePath)} -> ${path.basename(headPath)}...` });
        const diffRes = await runDiffJudge({
          baseProjectPath: basePath,
          headProjectPath: headPath,
          outDir,
          includePcb,
          immutableDesignators,
          driver: opts.driver,
          cliVersionOverride: opts.cliVersionOverride,
        });
        jobBus.emit(job, 'stage', { step: 'DIFF_VERDICT', verdict: diffRes.diff.gateVerdict, message: `PR 裁决: ${diffRes.diff.gateVerdict}` });
        jobBus.emit(job, 'done', {
          diff: diffRes.diff,
          diffHtmlUrl: toRunUrl(diffRes.diffHtmlPath),
          diffMdUrl: toRunUrl(diffRes.diffMdPath),
        });
      } catch (err) {
        jobBus.emit(job, 'error', { message: String(err) });
      }
    })();
    return c.json({ ok: true, jobId: job.id }, 202);
  });

  app.post('/api/verify-bom', async (c) => {
    const parsed = VerifyBomBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !isPathWithin(parsed.data.projectPath, allowedProjectRoots)) {
      return c.json({ ok: false, error: 'Project path is missing or outside allowed workspace roots.' }, 403);
    }
    const { projectPath, offline = false } = parsed.data;
    const job = jobBus.create('verify-bom', 'bom');
    void (async () => {
      try {
        jobBus.emit(job, 'stage', { step: 'LCSC_VERIFY', message: `正在核验 ${path.basename(projectPath)} 立创商城目录真值...` });
        const res = await verifyProjectBomWithLcsc({
          projectPath,
          offline,
          outDir: path.join(runsDir, `studio-${job.id}`),
          driver: opts.driver,
          catalogClient: opts.catalogClient,
        });
        jobBus.emit(job, 'done', {
          projectName: res.projectName,
          onlineQueried: res.onlineQueried,
          warnings: res.warnings,
          truth: res.truth,
          basicAlternatives: res.basicAlternatives,
        });
      } catch (err) {
        jobBus.emit(job, 'error', { message: String(err) });
      }
    })();
    return c.json({ ok: true, jobId: job.id }, 202);
  });

  app.post('/api/verify-oracle', async (c) => {
    const parsed = OracleBodySchema.safeParse(await c.req.json().catch(() => null));
    const task = parsed.success ? findTask(parsed.data.taskId) : undefined;
    if (!task) return c.json({ ok: false, error: `Unknown taskId: ${parsed.success ? parsed.data.taskId : ''}` }, 404);
    const job = jobBus.create('oracle', 'oracle');
    void (async () => {
      try {
        const outBase = path.join(runsDir, `studio-${job.id}`, task.id);
        const fixtureDir = path.join(repoRoot, 'fixtures', task.fixtureName);
        jobBus.emit(job, 'stage', { step: 'GOLDEN', message: `验证黄金解: ${task.id}` });
        const gSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${job.id}-golden`);
        let goldenReport;
        try {
          goldenReport = await judgeProject({
            eprj3Path: gSb.eprj3Path,
            outDir: path.join(outBase, 'golden'),
            task,
            runId: `${task.id}-golden`,
            driver: opts.driver,
            cliVersionOverride: opts.cliVersionOverride,
          });
        } finally {
          await gSb.cleanup();
        }
        const gLedger = await verifyEventLedger(path.join(outBase, 'golden', 'events.jsonl'));
        let faultedVerdict = 'SKIPPED';
        let faultOk = true;
        let faultLedgerOk = true;
        let actualFaultLayers: string[] = [];
        if (task.faultInjection) {
          jobBus.emit(job, 'stage', { step: 'FAULT_INJECT', message: `注入故障: ${task.faultInjection.description}` });
          const fSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${job.id}-fault`);
          try {
            await task.faultInjection.apply(fSb.sandboxDir);
            const faultReport = await judgeProject({
              eprj3Path: fSb.eprj3Path,
              outDir: path.join(outBase, 'fault'),
              task,
              runId: `${task.id}-fault`,
              driver: opts.driver,
              cliVersionOverride: opts.cliVersionOverride,
            });
            faultedVerdict = faultReport.verdict;
            actualFaultLayers = faultReport.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer);
            faultOk = faultReport.verdict === 'FAIL' && actualFaultLayers.includes(task.faultInjection.expectedFailingLayer);
            faultLedgerOk = (await verifyEventLedger(path.join(outBase, 'fault', 'events.jsonl'))).ok;
          } finally {
            await fSb.cleanup();
          }
        }
        jobBus.emit(job, 'done', {
          taskId: task.id,
          goldenVerdict: goldenReport.verdict,
          goldenScore: goldenReport.score,
          faultedVerdict,
          expectedFaultLayer: task.faultInjection?.expectedFailingLayer ?? 'NONE',
          actualFaultLayers,
          ledgerVerified: gLedger.ok && faultLedgerOk,
          oracleOk: goldenReport.verdict === 'PASS' && faultOk && gLedger.ok && faultLedgerOk,
        });
      } catch (err) {
        jobBus.emit(job, 'error', { message: String(err) });
      }
    })();
    return c.json({ ok: true, jobId: job.id }, 202);
  });

  app.post('/api/decision-check', async (c) => {
    const parsed = DecisionCheckBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !isPathWithin(parsed.data.projectPath, allowedProjectRoots)) {
      return c.json({ ok: false, error: 'Project path is missing or outside allowed workspace roots.' }, 403);
    }
    const job = jobBus.create('decision-check', 'decchk');
    void (async () => {
      try {
        jobBus.emit(job, 'stage', { step: 'DECISION_CHECK', message: `核验 ${path.basename(parsed.data.projectPath)} 决策约束...` });
        const resChk = await checkProjectAgainstDecisions({
          projectPath: parsed.data.projectPath,
          storePath: decisionsStorePath,
          outDir: path.join(runsDir, `studio-${job.id}`),
          driver: opts.driver,
          cliVersionOverride: opts.cliVersionOverride,
        });
        jobBus.emit(job, 'done', resChk as unknown as Record<string, unknown>);
      } catch (err) {
        jobBus.emit(job, 'error', { message: String(err) });
      }
    })();
    return c.json({ ok: true, jobId: job.id }, 202);
  });

  app.get('/api/events/:jobId', (c) => jobBus.stream(c, c.req.param('jobId')));

  app.get('/runs/*', async (c) => {
    const rawPathname = decodeURIComponent(new URL(c.req.url).pathname);
    const rel = rawPathname.startsWith('/runs/') ? rawPathname.slice('/runs/'.length) : '';
    const full = path.resolve(runsDir, rel);
    if (!rel || !isPathWithin(full, [runsDir])) {
      return c.json({ ok: false, error: 'Forbidden path traversal.' }, 403);
    }
    const normRel = path.relative(path.resolve(runsDir), full).split(path.sep).join('/');
    const mirrorWaveMatch = /^studio-workspaces\/artifacts\/([^/]+)\/waveform\.svg$/i.exec(normRel);
    if (mirrorWaveMatch) {
      const wsId = mirrorWaveMatch[1]!;
      const ws = await loadWorkspace(runsDir, wsId);
      if (
        ws &&
        (ws.truth?.waveformSvgUrl !== `/runs/${normRel}` ||
          ws.latestAudit?.waveformAvailable === false ||
          (ws.latestAudit?.autoSimInfraError === true && ws.latestAudit?.waveformAvailable !== true))
      ) {
        return c.json({ ok: false, error: 'Waveform artifact revoked for current audit run.' }, 404);
      }
    } else if (/^(.+)\/artifacts\/waveform\.svg$/i.test(normRel)) {
      const summaryPath = path.resolve(path.dirname(full), '..', 'audit-summary.json');
      if (isPathWithin(summaryPath, [runsDir])) {
        const rawSummary = await readFile(summaryPath, 'utf8').catch(() => null);
        if (rawSummary) {
          try {
            const parsedSummary = JSON.parse(rawSummary) as {
              waveformAvailable?: boolean;
              autoSimInfraError?: boolean;
            };
            if (
              parsedSummary.waveformAvailable === false ||
              (parsedSummary.autoSimInfraError === true && parsedSummary.waveformAvailable !== true)
            ) {
              return c.json({ ok: false, error: 'Waveform artifact revoked for current audit run.' }, 404);
            }
          } catch {
            // ignore unreadable/non-JSON summary
          }
        }
      }
    }
    try {
      const buf = await readFile(full);
      const ext = path.extname(full).toLowerCase();
      return new Response(buf, {
        status: 200,
        headers: { 'content-type': MIME_BY_EXT[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' },
      });
    } catch {
      return c.json({ ok: false, error: 'Artifact not found.' }, 404);
    }
  });

  app.notFound((c) => c.json({ ok: false, error: `Not found: ${c.req.method} ${c.req.path}` }, 404));
  app.onError((err, c) => c.json({ ok: false, error: String(err) }, 500));

  return app;
}

export function createStudioHandler(opts: StudioServerOptions): http.RequestListener {
  return getRequestListener(createStudioApp(opts).fetch);
}

export async function startStudioServer(opts: StudioServerOptions): Promise<StudioServerHandle> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4546;
  const watchRef: { current: StudioWatchController | null } = { current: null };
  const app = createStudioApp(opts, watchRef);

  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const srv = serve({ fetch: app.fetch, hostname: host, port }, () => resolve(srv));
    srv.once('error', reject);
  });

  const addr = server.address() as AddressInfo | null;
  const actualPort = addr ? addr.port : port;
  return {
    url: `http://${host}:${actualPort}`,
    host,
    port: actualPort,
    close: async () => {
      await watchRef.current?.stop();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
