import { access, copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  formatExpectedBomForVisionPrompt,
  reconcileBomWithVision,
  type BoardTruthComponent,
} from '../core/bom-reconcile.js';
import { evaluateDecisionsAgainstNetlist } from '../core/decision-guard.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { appendDecision, loadDecisionLedger } from '../ledger/decision-store.js';
import type { VisionImageInput, VisionInspectRequest, VisionInspectResponse } from '../providers/vision-inspector.js';
import { runBoardPhotoInspection, runMultiTileBoardInspection } from '../runners/board-photo-runner.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import {
  detectNativeAgents,
  runNativeAgentInSandbox,
  type NativeAgentExecFn,
  type NativeAgentProbeFn,
} from '../runners/native-agent-runner.js';
import { auditProject } from '../runners/project-auditor.js';
import { getNativeAgentAdapter } from '../core/native-agents.js';
import type { StudioJobBus } from './job-bus.js';
import { findUploadedBoardPhoto, saveUploadedBoardPhoto } from './upload-store.js';
import {
  computeWorkspaceScorecard,
  extractBoardTruthBomFromArtifacts,
  extractOptionalAuditExtras,
  getWorkspacesRevision,
  loadWorkspace,
  saveWorkspace,
  syncVerifyBoardToStudioWorkspace,
  updateWorkspaceAtomic,
  type BoardWorkspaceRecord,
} from './workspace-store.js';

export interface WorkspaceRouteDeps {
  repoRoot: string;
  runsDir: string;
  decisionsStorePath: string;
  jobBus: StudioJobBus;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
  vlmInspector?: (req: VisionInspectRequest) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
  nativeAgentProbeFn?: NativeAgentProbeFn;
  nativeAgentExecFn?: NativeAgentExecFn;
  listWorkspacesFn: () => Promise<Array<{ workspace: BoardWorkspaceRecord; scorecard: ReturnType<typeof computeWorkspaceScorecard> }>>;
}

const CreateWorkspaceBodySchema = z.object({
  name: z.string().trim().min(1),
  subtitle: z.string().trim().optional(),
  tips: z.string().trim().optional(),
  expectedBom: z
    .array(
      z.object({
        designator: z.string().trim().min(1),
        value: z.string().trim().min(1),
        footprint: z.string().trim().default('-'),
        lcscCode: z.string().trim().optional(),
        expectedMarkings: z.array(z.string().trim()).optional(),
      }),
    )
    .default([]),
});

const VerifyDesignBodySchema = z.object({
  includePcb: z.boolean().optional(),
  verifyLcsc: z.boolean().optional(),
  runDecisionCheck: z.boolean().optional(),
});

const ReconcilePhotoBodySchema = z.object({
  photoId: z.string().trim().min(1),
  vendorId: z.string().trim().min(1),
  modelOverride: z.string().trim().optional(),
  regionLabel: z.string().trim().optional(),
  lookupLcsc: z.boolean().optional(),
  roiDataUrl: z.string().optional(),
  referenceDataUrl: z.string().optional(),
});

const ReconcileTilesBodySchema = z.object({
  photoId: z.string().trim().min(1),
  vendorId: z.string().trim().min(1),
  modelOverride: z.string().trim().optional(),
  lookupLcsc: z.boolean().optional(),
  tiles: z
    .array(
      z.object({
        tileId: z.string().trim().min(1),
        normBox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
        dataUrl: z.string().min(1),
      }),
    )
    .min(1)
    .max(16),
});

const LockComponentBodySchema = z.object({
  designator: z.string().trim().min(1),
  expectedValue: z.string().trim().optional(),
  rationale: z.string().trim().min(1),
});

const WorkspaceDiffBodySchema = z.object({
  compareAgainstPath: z.string().trim().min(1),
  includePcb: z.boolean().optional(),
  immutableDesignators: z.array(z.string().trim().min(1)).optional(),
});

const RunNativeAgentBodySchema = z.object({
  agentId: z.string().trim().min(1),
  skillPath: z.string().trim().max(260).optional(),
  goal: z.string().trim().max(2000).optional(),
  includePcb: z.boolean().optional(),
  verifyLcsc: z.boolean().optional(),
  timeoutMs: z.number().int().min(5000).max(600000).optional(),
});

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function decodeImageDataUrl(dataUrl: string, maxBytes = 12 * 1024 * 1024): { bytes: Buffer; mediaType: string } {
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) throw new Error('无效的图像 Data URL，仅支持 PNG/JPEG/WEBP。');
  const bytes = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error('图像切片为空或超出 12MB 限制。');
  }
  return { bytes, mediaType: m[1]! };
}

export function registerWorkspaceRoutes(app: Hono, deps: WorkspaceRouteDeps): void {
  const toRunUrl = (absFile: string): string =>
    `/runs/${path.relative(deps.runsDir, absFile).split(path.sep).join('/')}`;

  app.get('/api/workspaces', async (c) => {
    const items = await deps.listWorkspacesFn();
    return c.json({ workspaces: items }, 200, { 'cache-control': 'no-store' });
  });

  app.get('/api/workspaces/revision', async (c) => {
    const rev = await getWorkspacesRevision(deps.runsDir);
    return c.json(rev, 200, { 'cache-control': 'no-store' });
  });

  app.get('/api/native-agents', async (c) => {
    const agents = await detectNativeAgents(deps.nativeAgentProbeFn);
    return c.json({ agents }, 200, { 'cache-control': 'no-store' });
  });

  app.post('/api/workspaces/:id/run-native-agent', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = RunNativeAgentBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const adapter = getNativeAgentAdapter(parsed.data.agentId);
    if (!adapter) {
      return c.json({ ok: false, error: `Unknown native agent: ${parsed.data.agentId}` }, 400);
    }

    let skillPath: string | undefined;
    let skillLabel: string | undefined;
    let effectiveGoal = parsed.data.goal;
    if (parsed.data.skillPath) {
      const repoRootAbs = path.resolve(deps.repoRoot);
      const absSkill = path.resolve(repoRootAbs, parsed.data.skillPath);
      if (!absSkill.startsWith(repoRootAbs + path.sep)) {
        return c.json({ ok: false, error: 'Skill path must stay within repository root.' }, 400);
      }
      const skillContent = await readFile(absSkill, 'utf8').catch(() => null);
      if (!skillContent) {
        return c.json({ ok: false, error: `Skill file not found: ${parsed.data.skillPath}` }, 400);
      }
      skillPath = path.relative(repoRootAbs, absSkill).split(path.sep).join('/');
      skillLabel = path.basename(path.dirname(absSkill)) || path.basename(absSkill);
      const clippedSkill = skillContent.slice(0, 6000);
      effectiveGoal = [
        `[ATTACHED_SKILL: ${skillLabel} (${skillPath})]`,
        'Follow this verified hardware engineering skill strictly during execution:',
        clippedSkill,
        parsed.data.goal ? `\nUser Goal: ${parsed.data.goal}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    const job = deps.jobBus.create('native-agent', ws.id);
    const includePcb = parsed.data.includePcb ?? Boolean(ws.hasPcb);
    const verifyLcsc = parsed.data.verifyLcsc !== false;
    const beforeScore = ws.latestAudit?.score;

    void (async () => {
      try {
        const outDir = path.join(deps.runsDir, `studio-native-${ws.id}-${job.id}`);
        let firstPhotoAbs: string | undefined;
        if (ws.photos.length > 0) {
          const found = await findUploadedBoardPhoto(deps.runsDir, ws.photos[0]!.photoId);
          if (found) firstPhotoAbs = found.absPath;
        }
        const runRes = await runNativeAgentInSandbox({
          agentId: adapter.id,
          repoRoot: deps.repoRoot,
          boardName: ws.name,
          projectPath: ws.eprj3Path,
          contractId: !ws.eprj3Path ? ws.id : undefined,
          photoPath: !ws.eprj3Path ? firstPhotoAbs : undefined,
          goal: effectiveGoal,
          includePcb,
          verifyLcsc,
          decisionsStorePath: deps.decisionsStorePath,
          outDir,
          timeoutMs: parsed.data.timeoutMs,
          driver: deps.driver,
          catalogClient: deps.catalogClient,
          vlmInspector: deps.vlmInspector as never,
          lcscSearchFn: deps.lcscSearchFn,
          execAgentFn: deps.nativeAgentExecFn,
          onStage: (step, message) => deps.jobBus.emit(job, 'stage', { step, message }),
        });

        const verifyExtras = {
          ...extractOptionalAuditExtras(runRes.verifyResult),
          ...extractOptionalAuditExtras(runRes.verifyResult.designAuditDetail),
        };
        await syncVerifyBoardToStudioWorkspace(deps.runsDir, {
          boardName: ws.name,
          projectPath: ws.eprj3Path,
          contractId: !ws.eprj3Path ? ws.id : undefined,
          expectedBom: runRes.verifyResult.expectedBom,
          designAuditDetail: runRes.verifyResult.designAuditDetail
            ? { ...runRes.verifyResult.designAuditDetail, ...verifyExtras }
            : undefined,
        });

        let fixedBundleUrl: string | undefined;
        if (runRes.verifiedBundleZipPath) {
          const artRoot = path.join(deps.runsDir, 'studio-workspaces', 'artifacts', ws.id);
          await mkdir(artRoot, { recursive: true });
          const zipName = `verified-project-${job.id}.zip`;
          const destZip = path.join(artRoot, zipName);
          await copyFile(runRes.verifiedBundleZipPath, destZip);
          fixedBundleUrl = `/runs/studio-workspaces/artifacts/${ws.id}/${zipName}`;
        }
        const updated =
          (await updateWorkspaceAtomic(deps.runsDir, ws.id, (fresh) => {
            const runRecord = {
              runId: job.id,
              agentId: runRes.agentId,
              agentName: runRes.agentName,
              skillPath,
              skillLabel,
              exitCode: runRes.exitCode,
              timedOut: runRes.timedOut,
              durationMs: runRes.durationMs,
              inputTokens: runRes.inputTokens,
              outputTokens: runRes.outputTokens,
              estimatedUsd: runRes.estimatedUsd,
              modifiedFiles: runRes.modifiedFiles,
              fixedBundleUrl,
              beforeScore,
              afterScore: fresh.latestAudit?.score,
              verdict: fresh.latestAudit?.verdict,
              stdoutTail: runRes.stdoutTail,
              stderrTail: runRes.stderrTail || undefined,
              ranAt: new Date().toISOString(),
            };
            fresh.latestNativeAgentRun = runRecord;
            fresh.nativeAgentHistory = [runRecord, ...(fresh.nativeAgentHistory ?? [])].slice(0, 12);
          })) ?? ws;

        deps.jobBus.emit(job, 'done', {
          workspace: updated,
          scorecard: computeWorkspaceScorecard(updated),
          nativeRun: updated.latestNativeAgentRun,
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id, agentId: adapter.id, agentName: adapter.displayName }, 202);
  });

  app.post('/api/workspaces', async (c) => {
    const parsed = CreateWorkspaceBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const now = new Date().toISOString();
    const id = `ws-custom-${Date.now().toString(36)}`;
    const bom: BoardTruthComponent[] = parsed.data.expectedBom.map((item) => ({
      designator: item.designator,
      value: item.value,
      footprint: item.footprint,
      lcscCode: item.lcscCode,
      expectedMarkings: item.expectedMarkings?.length ? item.expectedMarkings : [item.value],
      required: true,
    }));
    const ws: BoardWorkspaceRecord = {
      id,
      name: parsed.data.name,
      subtitle: parsed.data.subtitle || '自定义硬件板 / 外设模块验证契约',
      kind: 'real_board_contract',
      tips: parsed.data.tips,
      createdAt: now,
      updatedAt: now,
      truth: { bom },
      photos: [],
    };
    await saveWorkspace(deps.runsDir, ws);
    return c.json({ ok: true, workspace: ws, scorecard: computeWorkspaceScorecard(ws) }, 201);
  });

  app.get('/api/workspaces/:id', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    return c.json({ workspace: ws, scorecard: computeWorkspaceScorecard(ws) }, 200, { 'cache-control': 'no-store' });
  });

  // Attach a DSLR real-board photo directly to THIS Board Workspace
  app.post('/api/workspaces/:id/photos', async (c) => {
    await deps.listWorkspacesFn();
    const wsId = c.req.param('id');
    const ws = await loadWorkspace(deps.runsDir, wsId);
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    try {
      const form = await c.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) return c.json({ ok: false, error: '请上传单反照片文件（file 字段）。' }, 400);
      const rawSide = typeof form.get('side') === 'string' ? String(form.get('side')) : 'top';
      const side = rawSide === 'bottom' || rawSide === 'detail' ? rawSide : 'top';
      const bytes = new Uint8Array(await file.arrayBuffer());
      const photo = await saveUploadedBoardPhoto(deps.runsDir, bytes, file.name, { boardLabel: ws.name, side });
      const updated = await updateWorkspaceAtomic(deps.runsDir, wsId, (fresh) => {
        fresh.photos.unshift({
          photoId: photo.id,
          filename: photo.filename,
          side: photo.side,
          url: photo.url,
          bytes: photo.bytes,
          uploadedAt: photo.uploadedAt,
        });
      });
      if (!updated) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
      return c.json({ ok: true, photo, workspace: updated, scorecard: computeWorkspaceScorecard(updated) }, 201);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // Stage 1: Unified Design Verification -> Extracts Board Truth (BOM + SVGs + LCSC + Decisions) into Workspace!
  app.post('/api/workspaces/:id/verify-design', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    if (!ws.eprj3Path) {
      return c.json({ ok: false, error: '该工作区为纯实板契约模式（无 .eprj3），请直接上传单反实板照片进行逐件核销。' }, 400);
    }
    const parsed = VerifyDesignBodySchema.safeParse(await c.req.json().catch(() => ({})));
    const includePcb = parsed.success ? (parsed.data.includePcb ?? Boolean(ws.hasPcb)) : Boolean(ws.hasPcb);
    const verifyLcsc = parsed.success ? (parsed.data.verifyLcsc ?? true) : true;
    const runDecisionCheck = parsed.success ? (parsed.data.runDecisionCheck ?? true) : true;

    const job = deps.jobBus.create('audit', 'ws-design');
    void (async () => {
      try {
        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        await mkdir(outDir, { recursive: true });
        deps.jobBus.emit(job, 'stage', {
          step: 'TRUTH_EXTRACT',
          message: `[${ws.name}] 创建隔离沙箱，执行五层验证并抽取全板真值 (PCB=${includePcb}, LCSC=${verifyLcsc})...`,
        });

        const resAudit = await auditProject({
          projectPath: ws.eprj3Path!,
          outDir,
          runId: job.id,
          includePcb,
          verifyLcsc,
          driver: deps.driver,
          catalogClient: deps.catalogClient,
          cliVersionOverride: deps.cliVersionOverride,
        });
        for (const l of resAudit.report.layers) {
          deps.jobBus.emit(job, 'stage', { step: l.layer, verdict: l.verdict, message: l.summary });
        }

        const artDir = path.join(outDir, 'artifacts');
        const extractedBom = await extractBoardTruthBomFromArtifacts(artDir);
        const topSvg = (await fileExists(path.join(artDir, 'pcb-top.svg'))) ? toRunUrl(path.join(artDir, 'pcb-top.svg')) : ws.truth.topSvgUrl;
        const botSvg = (await fileExists(path.join(artDir, 'pcb-bottom.svg'))) ? toRunUrl(path.join(artDir, 'pcb-bottom.svg')) : ws.truth.bottomSvgUrl;
        const waveSvg = (await fileExists(path.join(artDir, 'waveform.svg'))) ? toRunUrl(path.join(artDir, 'waveform.svg')) : undefined;
        const certUrl = toRunUrl(resAudit.summary.certificateHtmlPath);

        const lcscRaw = (await fileExists(path.join(artDir, 'lcsc-truth.json')))
          ? (JSON.parse(await readFile(path.join(artDir, 'lcsc-truth.json'), 'utf8').catch(() => 'null')) as Record<string, unknown> | null)
          : null;

        const now = new Date().toISOString();
        const auditExtras = {
          ...extractOptionalAuditExtras(resAudit),
          ...extractOptionalAuditExtras(resAudit.summary),
        };
        const latestAuditPayload: NonNullable<BoardWorkspaceRecord['latestAudit']> = {
          verdict: resAudit.summary.verdict,
          score: resAudit.summary.score,
          componentCount: resAudit.summary.componentCount,
          netCount: resAudit.summary.netCount,
          ledgerVerified: resAudit.summary.ledgerVerified,
          failingLayers: resAudit.report.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer),
          layers: resAudit.report.layers.map((l) => ({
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
          powerTree: auditExtras.powerTree,
          fabSignOff: auditExtras.fabSignOff,
          certificateUrl: certUrl,
          ranAt: now,
        };
        let latestLcscPayload: BoardWorkspaceRecord['latestLcsc'];
        if (lcscRaw) {
          const rowsArr = Array.isArray(lcscRaw.rows) ? lcscRaw.rows : [];
          const verifiedCount = Number(lcscRaw.verifiedCount ?? 0);
          const outOfStockCount = Number(lcscRaw.outOfStockCount ?? 0);
          const notFoundCount = Number(lcscRaw.notFoundCount ?? 0);
          const packageMismatchCount = Number(lcscRaw.packageMismatchCount ?? 0);
          const uncheckedCount = Number(lcscRaw.uncheckedCount ?? 0);
          latestLcscPayload = {
            verifiedCount,
            totalWithLcsc:
              Number(lcscRaw.totalWithLcsc ?? 0) ||
              rowsArr.length ||
              verifiedCount + outOfStockCount + notFoundCount + packageMismatchCount + uncheckedCount,
            outOfStockCount,
            notFoundCount,
            packageMismatchCount,
            estimatedBoardBomUsd: Number(lcscRaw.estimatedUnitBomUsd ?? lcscRaw.estimatedBoardBomUsd ?? 0),
            rawTruth: lcscRaw,
            ranAt: now,
          };
        }

        let latestDecisionCheckPayload: BoardWorkspaceRecord['latestDecisionCheck'];
        if (runDecisionCheck) {
          deps.jobBus.emit(job, 'stage', { step: 'DECISION_GUARD', message: '正在用同一份板级真值网表校验 memfw 决策防误改账本...' });
          const decSnap = await loadDecisionLedger(deps.decisionsStorePath);
          const netText = await readFile(path.join(artDir, 'netlist.enet'), 'utf8').catch(() => '');
          if (netText) {
            const gate = evaluateDecisionsAgainstNetlist(decSnap.activeDecisions, parseJlcNetlist(netText));
            latestDecisionCheckPayload = {
              blocked: !gate.allowed,
              activeRules: decSnap.activeDecisions.length,
              violationMessages: gate.violations.map((v) => `${v.decisionId} (${v.targetId}): ${v.message}`),
              ranAt: now,
            };
          } else {
            latestDecisionCheckPayload = {
              blocked: false,
              activeRules: decSnap.activeDecisions.length,
              violationMessages: [],
              ranAt: now,
            };
          }
        }

        const savedWs =
          (await updateWorkspaceAtomic(deps.runsDir, ws.id, (fresh) => {
            fresh.truth = {
              bom: extractedBom.length > 0 ? extractedBom : fresh.truth.bom,
              topSvgUrl: topSvg ?? fresh.truth.topSvgUrl,
              bottomSvgUrl: botSvg ?? fresh.truth.bottomSvgUrl,
              waveformSvgUrl: waveSvg,
              certificateUrl: certUrl,
              extractedAt: now,
            };
            fresh.latestAudit = latestAuditPayload;
            if (latestLcscPayload) fresh.latestLcsc = latestLcscPayload;
            if (latestDecisionCheckPayload) fresh.latestDecisionCheck = latestDecisionCheckPayload;
          })) ?? ws;
        deps.jobBus.emit(job, 'done', {
          workspace: savedWs,
          scorecard: computeWorkspaceScorecard(savedWs),
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id }, 202);
  });

  // Stage 2: Real-Board Photo Reconciliation — AUTOMATICALLY pulls THIS Workspace's extracted BOM + design reference!
  app.post('/api/workspaces/:id/reconcile-photo', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = ReconcilePhotoBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);

    const req = parsed.data;
    const photo = await findUploadedBoardPhoto(deps.runsDir, req.photoId);
    if (!photo) return c.json({ ok: false, error: `未找到实板照片：${req.photoId}` }, 404);

    const job = deps.jobBus.create('vision-inspect', 'ws-aoi');
    void (async () => {
      try {
        const expectedBom = ws.truth.bom;
        const expectedBomSummary = formatExpectedBomForVisionPrompt(expectedBom);
        deps.jobBus.emit(job, 'stage', {
          step: 'INJECT_TRUTH',
          message: `已自动注入本工作区真值：${expectedBom.length} 颗预期 BOM 器件，准备与实板照片比对...`,
        });

        const images: VisionImageInput[] = [];
        if (req.referenceDataUrl) {
          images.push({ ...decodeImageDataUrl(req.referenceDataUrl), label: `${ws.name} CAD/Gerber 参考图` });
        }
        if (req.roiDataUrl) {
          images.push({ ...decodeImageDataUrl(req.roiDataUrl), label: `${ws.name} 单反 1:1 高清切片 (${req.regionLabel || 'ROI'})` });
        } else {
          images.push({
            bytes: await readFile(photo.absPath),
            mediaType: photo.mediaType,
            label: `${ws.name} 单反实板原图 (${photo.filename})`,
          });
        }

        deps.jobBus.emit(job, 'stage', {
          step: 'VLM_RECONCILE',
          message: `调用 ${req.vendorId} 逐件识别丝印与焊接异常，并自动与 BOM 核销 + 联查立创商城...`,
        });

        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        const vlmRes = await runBoardPhotoInspection({
          runId: job.id,
          outDir,
          mode: req.referenceDataUrl ? 'design_vs_pcba' : 'inventory_silkscreen',
          vendorId: req.vendorId,
          modelOverride: req.modelOverride,
          images,
          boardLabel: ws.name,
          regionLabel: req.regionLabel || (req.roiDataUrl ? 'ROI 局部高清切片' : '整板原图'),
          expectedBomSummary: expectedBomSummary || undefined,
          lookupLcsc: req.lookupLcsc !== false,
          vlmInspector: deps.vlmInspector,
          lcscSearchFn: deps.lcscSearchFn,
        });

        const reconciliation = reconcileBomWithVision(expectedBom, vlmRes.analysis, vlmRes.lcscMatches);
        const savedWs =
          (await updateWorkspaceAtomic(deps.runsDir, ws.id, (fresh) => {
            fresh.latestVisionReconcile = {
              photoId: photo.id,
              vendorId: vlmRes.vendorId,
              model: vlmRes.model,
              durationMs: vlmRes.durationMs,
              regionLabel: req.regionLabel || (req.roiDataUrl ? 'ROI 切片' : '整板'),
              ok: vlmRes.ok,
              parseWarning: vlmRes.parseWarning,
              analysis: vlmRes.analysis,
              lcscMatches: vlmRes.lcscMatches,
              reconciliation,
              ranAt: new Date().toISOString(),
            };
          })) ?? ws;

        const scorecard = computeWorkspaceScorecard(savedWs);
        if (!vlmRes.ok) {
          const warnMsg = vlmRes.parseWarning || 'Vision model response failed to parse';
          deps.jobBus.emit(job, 'stage', { step: 'VISION_INCOMPLETE', message: warnMsg });
          deps.jobBus.emit(job, 'error', {
            message: warnMsg,
            workspace: savedWs,
            scorecard,
            visionResult: vlmRes,
            reconciliation,
          });
          return;
        }
        deps.jobBus.emit(job, 'stage', {
          step: 'RECONCILED',
          message: reconciliation.summary,
        });
        deps.jobBus.emit(job, 'done', {
          workspace: savedWs,
          scorecard,
          visionResult: vlmRes,
          reconciliation,
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id }, 202);
  });

  // Stage 2b: Multi-Tile Full-Board DSLR Auto-Scanner (deduplicates across overlapping 1:1 tiles!)
  app.post('/api/workspaces/:id/reconcile-tiles', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = ReconcileTilesBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);

    const req = parsed.data;
    const job = deps.jobBus.create('vision-inspect', 'ws-tiles');
    void (async () => {
      try {
        const tileInputs = req.tiles.map((t) => {
          const decoded = decodeImageDataUrl(t.dataUrl);
          return { tileId: t.tileId, normBox: t.normBox, bytes: decoded.bytes, mediaType: decoded.mediaType };
        });
        deps.jobBus.emit(job, 'stage', {
          step: 'TILES_START',
          message: `启动全板自动分块高清扫描（共 ${tileInputs.length} 块 1:1 切片，注入本板 ${ws.truth.bom.length} 颗 BOM）...`,
        });
        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        const { visionResult, reconciliation } = await runMultiTileBoardInspection({
          runId: job.id,
          outDir,
          vendorId: req.vendorId,
          modelOverride: req.modelOverride,
          boardLabel: ws.name,
          expectedBom: ws.truth.bom,
          tiles: tileInputs,
          lookupLcsc: req.lookupLcsc !== false,
          onTileProgress: (idx, total, tileId) => {
            deps.jobBus.emit(job, 'stage', {
              step: `TILE_${idx}_${total}`,
              message: `正在高精度扫描分块 ${idx}/${total} (${tileId})...`,
            });
          },
          vlmInspector: deps.vlmInspector,
          lcscSearchFn: deps.lcscSearchFn,
        });
        const savedWs =
          (await updateWorkspaceAtomic(deps.runsDir, ws.id, (fresh) => {
            fresh.latestVisionReconcile = {
              photoId: req.photoId,
              vendorId: visionResult.vendorId,
              model: visionResult.model,
              durationMs: visionResult.durationMs,
              regionLabel: `全板自动分块 (${tileInputs.length} 块 1:1 合并)`,
              ok: visionResult.ok,
              parseWarning: visionResult.parseWarning,
              analysis: visionResult.analysis,
              lcscMatches: visionResult.lcscMatches,
              reconciliation,
              ranAt: new Date().toISOString(),
            };
          })) ?? ws;
        const scorecard = computeWorkspaceScorecard(savedWs);
        if (!visionResult.ok) {
          const warnMsg = visionResult.parseWarning || 'Multi-tile vision inspection incomplete';
          deps.jobBus.emit(job, 'stage', { step: 'TILES_INCOMPLETE', message: warnMsg });
          deps.jobBus.emit(job, 'error', {
            message: warnMsg,
            workspace: savedWs,
            scorecard,
            visionResult,
            reconciliation,
          });
          return;
        }
        deps.jobBus.emit(job, 'stage', { step: 'MERGED', message: reconciliation.summary });
        deps.jobBus.emit(job, 'done', {
          workspace: savedWs,
          scorecard,
          visionResult,
          reconciliation,
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id }, 202);
  });

  // One-click component lock straight from THIS Workspace's BOM table into SHA-256 Decision Ledger
  app.post('/api/workspaces/:id/lock-component', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = LockComponentBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'designator and rationale are required.' }, 400);
    const { designator, expectedValue, rationale } = parsed.data;
    const entry = await appendDecision(deps.decisionsStorePath, {
      id: `DEC-${ws.id.slice(-6).toUpperCase()}-${designator}`,
      createdAt: new Date().toISOString(),
      author: 'human',
      status: 'active',
      targetType: 'component',
      targetId: designator,
      rule: expectedValue
        ? { kind: 'require_attr_pattern', key: 'Value', pattern: expectedValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
        : { kind: 'lock_component' },
      rationale,
      sourceQuote: `Human locked ${designator}${expectedValue ? `=${expectedValue}` : ''} in Workspace ${ws.name}`,
    });
    const snapshot = await loadDecisionLedger(deps.decisionsStorePath);
    return c.json({ ok: true, entry, snapshot, scorecard: computeWorkspaceScorecard(ws) }, 201);
  });

  // Stage 3: PR Diff bound to THIS Workspace
  app.post('/api/workspaces/:id/diff', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws || !ws.eprj3Path) return c.json({ ok: false, error: '该工作区无 .eprj3，无法执行改版 Diff。' }, 400);
    const parsed = WorkspaceDiffBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'compareAgainstPath is required.' }, 400);

    const job = deps.jobBus.create('diff-judge', 'ws-diff');
    void (async () => {
      try {
        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        await mkdir(outDir, { recursive: true });
        deps.jobBus.emit(job, 'stage', { step: 'DIFF_START', message: `对比基线 ${path.basename(parsed.data.compareAgainstPath)} -> 当前工作区 ${ws.name}...` });
        const diffRes = await runDiffJudge({
          baseProjectPath: parsed.data.compareAgainstPath,
          headProjectPath: ws.eprj3Path!,
          outDir,
          includePcb: parsed.data.includePcb ?? Boolean(ws.hasPcb),
          immutableDesignators: parsed.data.immutableDesignators ?? [],
          driver: deps.driver,
          cliVersionOverride: deps.cliVersionOverride,
        });
        const latestDiffPayload = {
          gateVerdict: diffRes.diff.gateVerdict,
          scoreDelta: diffRes.diff.scoreDelta,
          summary: `基线 ${diffRes.diff.baseScore} -> 当前 ${diffRes.diff.headScore}`,
          diffHtmlUrl: toRunUrl(diffRes.diffHtmlPath),
          ranAt: new Date().toISOString(),
        };
        const savedWs =
          (await updateWorkspaceAtomic(deps.runsDir, ws.id, (fresh) => {
            fresh.latestDiff = latestDiffPayload;
          })) ?? ws;
        deps.jobBus.emit(job, 'done', {
          workspace: savedWs,
          scorecard: computeWorkspaceScorecard(savedWs),
          diff: diffRes.diff,
          diffHtmlUrl: latestDiffPayload.diffHtmlUrl,
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id }, 202);
  });
}
