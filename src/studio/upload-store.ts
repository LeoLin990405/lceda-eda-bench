import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { renderGerberStackupSvgs } from '../core/tracespace-render.js';

export interface UploadedProjectRecord {
  id: string;
  kind: 'eprj3' | 'gerber';
  name: string;
  originalFilename: string;
  sha256: string;
  uploadedAt: string;
  eprj3Path?: string;
  relPath?: string;
  hasPcb?: boolean;
  topSvgUrl?: string;
  bottomSvgUrl?: string;
  layerCount?: number;
}

export interface UploadedBoardPhotoRecord {
  id: string;
  boardLabel: string;
  side: 'top' | 'bottom' | 'detail';
  filename: string;
  mediaType: string;
  bytes: number;
  sha256: string;
  absPath: string;
  url: string;
  uploadedAt: string;
}

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 80 * 1024 * 1024;
const MAX_ZIP_FILES = 600;
const MAX_PHOTO_BYTES = 50 * 1024 * 1024;

const PHOTO_EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function sanitizeSegment(raw: string): string {
  const base = path.basename(raw).replace(/[^A-Za-z0-9._\u4e00-\u9fff-]+/g, '_');
  return base.slice(0, 80) || 'upload';
}

function isSafeInside(candidate: string, root: string): boolean {
  const abs = path.resolve(candidate);
  const r = path.resolve(root);
  return abs === r || abs.startsWith(`${r}${path.sep}`);
}

export function getStudioUploadsRoot(runsDir: string): string {
  return path.join(path.resolve(runsDir), 'studio-uploads');
}

function toRunsUrl(runsDir: string, absFile: string): string {
  return `/runs/${path.relative(path.resolve(runsDir), path.resolve(absFile)).split(path.sep).join('/')}`;
}

/**
 * Safely unpacks a user-uploaded `.zip` containing either an `.eprj3` project
 * or a Gerber manufacturing archive (with strict Zip-Slip & size protection).
 */
export async function saveUploadedProjectZip(
  runsDir: string,
  zipBytes: Uint8Array,
  originalFilename: string,
): Promise<UploadedProjectRecord> {
  if (zipBytes.byteLength === 0 || zipBytes.byteLength > MAX_ZIP_BYTES) {
    throw new Error(`ZIP 文件大小超出限制（最大 ${Math.round(MAX_ZIP_BYTES / 1024 / 1024)} MB）。`);
  }
  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  const id = `proj-${randomUUID().slice(0, 8)}`;
  const projectsRoot = path.join(getStudioUploadsRoot(runsDir), 'projects', id);
  await mkdir(projectsRoot, { recursive: true });

  const entries = unzipSync(zipBytes);
  const names = Object.keys(entries);
  if (names.length === 0) {
    throw new Error('压缩包为空。');
  }
  if (names.length > MAX_ZIP_FILES) {
    throw new Error(`压缩包文件数过多（超过 ${MAX_ZIP_FILES} 个）。`);
  }

  let totalBytes = 0;
  let foundEprj3: string | undefined;
  let hasPcb = false;
  const gerberCandidateMap = new Map<string, Uint8Array>();

  for (const rawName of names) {
    if (rawName.endsWith('/') || rawName.startsWith('__MACOSX/')) continue;
    const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.split('/').includes('..')) {
      throw new Error(`检测到不安全的压缩包路径：${rawName}`);
    }
    const data = entries[rawName]!;
    totalBytes += data.byteLength;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new Error(`解压后总体积超过 ${Math.round(MAX_EXTRACTED_BYTES / 1024 / 1024)} MB 限制。`);
    }

    const dest = path.resolve(projectsRoot, normalized);
    if (!isSafeInside(dest, projectsRoot)) {
      throw new Error(`检测到 Zip-Slip 路径穿越：${rawName}`);
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, data);

    const lower = normalized.toLowerCase();
    if (lower.endsWith('.eprj3') && !foundEprj3) {
      foundEprj3 = dest;
    }
    if (lower.includes('/pcb/') || lower.endsWith('.epcb2')) {
      hasPcb = true;
    }
    if (/\.(gtl|gbl|gts|gbs|gto|gbo|gko|gm1|g1|g2|g3|g4|drl|xln|gbr|txt)$/i.test(lower)) {
      gerberCandidateMap.set(path.basename(normalized), data);
    }
  }

  const uploadedAt = new Date().toISOString();
  if (foundEprj3) {
    const rec: UploadedProjectRecord = {
      id,
      kind: 'eprj3',
      name: path.basename(foundEprj3, '.eprj3'),
      originalFilename: sanitizeSegment(originalFilename),
      sha256,
      uploadedAt,
      eprj3Path: foundEprj3,
      relPath: `uploads/${path.basename(foundEprj3)}`,
      hasPcb,
    };
    await writeFile(path.join(projectsRoot, 'upload-meta.json'), `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
    return rec;
  }

  if (gerberCandidateMap.size > 0) {
    const stackup = renderGerberStackupSvgs(Buffer.from(zipBytes));
    let topSvgUrl: string | undefined;
    let bottomSvgUrl: string | undefined;
    if (stackup?.topSvg) {
      const topPath = path.join(projectsRoot, 'gerber-top.svg');
      await writeFile(topPath, stackup.topSvg, 'utf8');
      topSvgUrl = toRunsUrl(runsDir, topPath);
    }
    if (stackup?.bottomSvg) {
      const botPath = path.join(projectsRoot, 'gerber-bottom.svg');
      await writeFile(botPath, stackup.bottomSvg, 'utf8');
      bottomSvgUrl = toRunsUrl(runsDir, botPath);
    }
    const rec: UploadedProjectRecord = {
      id,
      kind: 'gerber',
      name: path.basename(sanitizeSegment(originalFilename), '.zip'),
      originalFilename: sanitizeSegment(originalFilename),
      sha256,
      uploadedAt,
      topSvgUrl,
      bottomSvgUrl,
      layerCount: stackup?.layerCount ?? gerberCandidateMap.size,
    };
    await writeFile(path.join(projectsRoot, 'upload-meta.json'), `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
    return rec;
  }

  throw new Error('压缩包中未检测到 .eprj3 工程或 Gerber 制造文件。请打包整个 .eprj3 工程文件夹后再上传。');
}

export async function listUploadedProjects(runsDir: string): Promise<UploadedProjectRecord[]> {
  const dir = path.join(getStudioUploadsRoot(runsDir), 'projects');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: UploadedProjectRecord[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const raw = await readFile(path.join(dir, e.name, 'upload-meta.json'), 'utf8');
      out.push(JSON.parse(raw) as UploadedProjectRecord);
    } catch {
      // ignore partial folder
    }
  }
  out.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  return out;
}

/**
 * Persists a high-resolution DSLR real-board photograph inside `runs/studio-uploads/photos/`.
 */
export async function saveUploadedBoardPhoto(
  runsDir: string,
  bytes: Uint8Array,
  filename: string,
  opts?: { boardLabel?: string; side?: 'top' | 'bottom' | 'detail' },
): Promise<UploadedBoardPhotoRecord> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) {
    throw new Error(`图片大小超出限制（最大 ${Math.round(MAX_PHOTO_BYTES / 1024 / 1024)} MB）。`);
  }
  const safeName = sanitizeSegment(filename);
  const ext = path.extname(safeName).toLowerCase() || '.jpg';
  const mediaType = PHOTO_EXT_TO_MIME[ext];
  if (!mediaType) {
    throw new Error(`不支持的图片格式 ${ext}，请上传 JPG / PNG / WEBP 高清实板照片。`);
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const id = `photo-${randomUUID().slice(0, 8)}`;
  const photoDir = path.join(getStudioUploadsRoot(runsDir), 'photos', id);
  await mkdir(photoDir, { recursive: true });
  const absPath = path.join(photoDir, safeName);
  await writeFile(absPath, bytes);

  const rec: UploadedBoardPhotoRecord = {
    id,
    boardLabel: (opts?.boardLabel ?? '').trim() || path.basename(safeName, ext),
    side: opts?.side ?? 'top',
    filename: safeName,
    mediaType,
    bytes: bytes.byteLength,
    sha256,
    absPath,
    url: toRunsUrl(runsDir, absPath),
    uploadedAt: new Date().toISOString(),
  };
  await writeFile(path.join(photoDir, 'photo-meta.json'), `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
  return rec;
}

export async function listUploadedBoardPhotos(runsDir: string): Promise<UploadedBoardPhotoRecord[]> {
  const dir = path.join(getStudioUploadsRoot(runsDir), 'photos');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: UploadedBoardPhotoRecord[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const raw = await readFile(path.join(dir, e.name, 'photo-meta.json'), 'utf8');
      out.push(JSON.parse(raw) as UploadedBoardPhotoRecord);
    } catch {
      // ignore partial folder
    }
  }
  out.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  return out;
}

export async function findUploadedBoardPhoto(
  runsDir: string,
  photoId: string,
): Promise<UploadedBoardPhotoRecord | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(photoId)) return null;
  const metaPath = path.join(getStudioUploadsRoot(runsDir), 'photos', photoId, 'photo-meta.json');
  try {
    const raw = await readFile(metaPath, 'utf8');
    return JSON.parse(raw) as UploadedBoardPhotoRecord;
  } catch {
    return null;
  }
}
