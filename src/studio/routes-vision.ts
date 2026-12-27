import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import { computeHomography3x3, planHighResTileGrid } from '../core/board-vision.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import { listVisionVendors, type VisionImageInput, type VisionInspectRequest, type VisionInspectResponse } from '../providers/vision-inspector.js';
import { runBoardPhotoInspection } from '../runners/board-photo-runner.js';
import type { StudioJobBus } from './job-bus.js';
import {
  findUploadedBoardPhoto,
  listUploadedBoardPhotos,
  saveUploadedBoardPhoto,
  saveUploadedProjectZip,
} from './upload-store.js';

export interface VisionRouteDeps {
  runsDir: string;
  jobBus: StudioJobBus;
  vlmInspector?: (req: VisionInspectRequest) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
}

const REAL_BOARD_PROFILES = [
  {
    id: 'pico-2w',
    name: 'Raspberry Pi Pico 2 W',
    subtitle: 'RP2350 + CYW43439 无线模块 · 高密度 0402 双面参考板',
    recommendedMode: 'inventory_silkscreen',
    tips: '建议俯拍正面全图后，框选 RP2350 主控与无线屏蔽罩附近 1:1 切片精读丝印，验证立创可替代料。',
  },
  {
    id: 'xiaobao-nas-rk3566',
    name: '小宝 NAS RK3566',
    subtitle: 'RK3566 + PMIC + 千兆网口 + 存储接口 · 中高密度 ARM NAS 主板',
    recommendedMode: 'inventory_silkscreen',
    tips: '适合按供电区（PMIC/电感）、主控内存区（RK3566/DDR4/eMMC）、网口/SATA 接口区分 3 个 ROI 切片巡检。',
  },
  {
    id: 'rk3568-board',
    name: 'RK3568 开发板',
    subtitle: 'RK3568 多层 BGA + RK809 PMIC + 高速外设 · 工业高密度压测样板',
    recommendedMode: 'inventory_silkscreen',
    tips: '单反 24MP–60MP 原图请务必用 ROI 框选局部切片（避免整图压缩糊字），适合横向对比多家多模态模型读丝印精度。',
  },
] as const;

const PlanTilesBodySchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  targetTilePx: z.number().int().min(256).max(4096).optional(),
  overlapRatio: z.number().min(0.05).max(0.4).optional(),
  maxTiles: z.number().int().min(1).max(36).optional(),
});

const HomographyBodySchema = z.object({
  src: z.array(z.object({ x: z.number(), y: z.number() })).length(4),
  dst: z.array(z.object({ x: z.number(), y: z.number() })).length(4),
});

const VisionInspectBodySchema = z.object({
  photoId: z.string().trim().min(1),
  mode: z.enum(['inventory_silkscreen', 'design_vs_pcba']).default('inventory_silkscreen'),
  vendorId: z.string().trim().min(1),
  modelOverride: z.string().trim().optional(),
  boardLabel: z.string().trim().optional(),
  regionLabel: z.string().trim().optional(),
  expectedBomSummary: z.string().trim().optional(),
  lookupLcsc: z.boolean().optional(),
  roiDataUrl: z.string().optional(),
  referenceDataUrl: z.string().optional(),
});

function decodeImageDataUrl(dataUrl: string, maxBytes = 12 * 1024 * 1024): { bytes: Buffer; mediaType: string } {
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) {
    throw new Error('无效的图像 Data URL，仅支持 PNG/JPEG/WEBP。');
  }
  const bytes = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error('切片图像为空或超出 12MB 限制。');
  }
  return { bytes, mediaType: m[1]! };
}

export function registerUploadAndVisionRoutes(app: Hono, deps: VisionRouteDeps): void {
  app.post('/api/uploads/project', async (c) => {
    try {
      const form = await c.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return c.json({ ok: false, error: '请通过 multipart 表单字段 file 上传 .zip 工程包。' }, 400);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const record = await saveUploadedProjectZip(deps.runsDir, bytes, file.name);
      return c.json({ ok: true, upload: record }, 201);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/uploads/board-photo', async (c) => {
    try {
      const form = await c.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return c.json({ ok: false, error: '请通过 multipart 表单字段 file 上传实板高清照片。' }, 400);
      }
      const boardLabel = typeof form.get('boardLabel') === 'string' ? String(form.get('boardLabel')) : '';
      const rawSide = typeof form.get('side') === 'string' ? String(form.get('side')) : 'top';
      const side = rawSide === 'bottom' || rawSide === 'detail' ? rawSide : 'top';
      const bytes = new Uint8Array(await file.arrayBuffer());
      const photo = await saveUploadedBoardPhoto(deps.runsDir, bytes, file.name, { boardLabel, side });
      return c.json({ ok: true, photo }, 201);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get('/api/uploads/board-photos', async (c) => {
    const photos = await listUploadedBoardPhotos(deps.runsDir);
    return c.json(
      {
        photos,
        profiles: REAL_BOARD_PROFILES,
        visionVendors: listVisionVendors(),
      },
      200,
      { 'cache-control': 'no-store' },
    );
  });

  app.post('/api/vision/plan-tiles', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = PlanTilesBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const tiles = planHighResTileGrid(parsed.data.width, parsed.data.height, parsed.data);
    return c.json({ ok: true, tileCount: tiles.length, tiles }, 200);
  });

  app.post('/api/vision/homography', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = HomographyBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: '需要恰好 4 组对应角点坐标。' }, 400);
    }
    const matrix = computeHomography3x3(parsed.data.src, parsed.data.dst);
    if (!matrix) {
      return c.json({ ok: false, error: '角点退化（存在共线点），无法求解透视矩阵。' }, 400);
    }
    return c.json({ ok: true, matrix }, 200);
  });

  app.post('/api/vision/inspect', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = VisionInspectBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const req = parsed.data;
    const photo = await findUploadedBoardPhoto(deps.runsDir, req.photoId);
    if (!photo) {
      return c.json({ ok: false, error: `未找到实板照片 ID：${req.photoId}` }, 404);
    }

    const job = deps.jobBus.create('vision-inspect', 'vision');
    void (async () => {
      try {
        deps.jobBus.emit(job, 'stage', {
          step: 'PREPARE_IMAGE',
          message: `正在准备实板图像（${photo.boardLabel} · ${req.regionLabel || '整板视角'}）...`,
        });
        const images: VisionImageInput[] = [];
        if (req.referenceDataUrl) {
          const refImg = decodeImageDataUrl(req.referenceDataUrl);
          images.push({ ...refImg, label: 'CAD/Gerber 设计参考图' });
        }
        if (req.roiDataUrl) {
          const roiImg = decodeImageDataUrl(req.roiDataUrl);
          images.push({ ...roiImg, label: `单反高清局部 1:1 切片 (${req.regionLabel || 'ROI'})` });
        } else {
          const fullBytes = await readFile(photo.absPath);
          images.push({
            bytes: fullBytes,
            mediaType: photo.mediaType,
            label: `单反实板原图 (${photo.filename})`,
          });
        }

        deps.jobBus.emit(job, 'stage', {
          step: 'VLM_INSPECT',
          message: `正在调用 ${req.vendorId}${req.modelOverride ? ` (${req.modelOverride})` : ''} 识别丝印与 AOI 异常，并联动立创商城查询...`,
        });

        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        const result = await runBoardPhotoInspection({
          runId: job.id,
          outDir,
          mode: req.mode,
          vendorId: req.vendorId,
          modelOverride: req.modelOverride,
          images,
          boardLabel: req.boardLabel || photo.boardLabel,
          regionLabel: req.regionLabel || (req.roiDataUrl ? 'ROI 局部高清切片' : '整板原图'),
          expectedBomSummary: req.expectedBomSummary,
          lookupLcsc: req.lookupLcsc !== false,
          vlmInspector: deps.vlmInspector,
          lcscSearchFn: deps.lcscSearchFn,
        });

        deps.jobBus.emit(job, 'done', {
          result,
          photo,
        });
      } catch (err) {
        deps.jobBus.emit(job, 'error', { message: err instanceof Error ? err.message : String(err) });
      }
    })();

    return c.json({ ok: true, jobId: job.id }, 202);
  });
}
