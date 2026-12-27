import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  computeUnifiedBoardScorecard,
  REFERENCE_BOARD_CONTRACTS,
  type BoardTruthComponent,
  type BomReconciliationReport,
  type UnifiedBoardScorecard,
} from '../core/bom-reconcile.js';
import type { BoardVisionAnalysis } from '../core/board-vision.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import type { SilkscreenLcscMatch } from '../runners/board-photo-runner.js';

export interface WorkspacePhotoRef {
  photoId: string;
  filename: string;
  side: 'top' | 'bottom' | 'detail';
  url: string;
  bytes: number;
  uploadedAt: string;
}

export interface BoardWorkspaceRecord {
  id: string;
  name: string;
  subtitle: string;
  kind: 'eprj3' | 'gerber' | 'real_board_contract';
  eprj3Path?: string;
  relPath?: string;
  hasPcb?: boolean;
  tips?: string;
  createdAt: string;
  updatedAt: string;

  /** Extracted canonical Board Truth (shared across Audit, LCSC, Decision Lock, Diff, and Vision AOI) */
  truth: {
    bom: BoardTruthComponent[];
    topSvgUrl?: string;
    bottomSvgUrl?: string;
    waveformSvgUrl?: string;
    certificateUrl?: string;
    extractedAt?: string;
  };

  /** Latest verification results bound to this exact board */
  latestAudit?: {
    verdict: string;
    score: number;
    componentCount: number;
    netCount: number;
    ledgerVerified: boolean;
    failingLayers: string[];
    layers: Array<{ layer: string; verdict: string; summary: string }>;
    lcscSummary?: unknown;
    certificateUrl: string;
    ranAt: string;
  };
  latestLcsc?: {
    verifiedCount: number;
    totalWithLcsc: number;
    outOfStockCount: number;
    notFoundCount: number;
    packageMismatchCount: number;
    estimatedBoardBomUsd: number;
    rawTruth: unknown;
    ranAt: string;
  };
  latestDecisionCheck?: {
    blocked: boolean;
    activeRules: number;
    violationMessages: string[];
    ranAt: string;
  };
  latestDiff?: {
    gateVerdict: string;
    scoreDelta: number;
    summary: string;
    diffHtmlUrl: string;
    ranAt: string;
  };

  /** Real-board DSLR photos attached to this Workspace + BOM-reconciled AOI report */
  photos: WorkspacePhotoRef[];
  latestVisionReconcile?: {
    photoId: string;
    vendorId: string;
    model: string;
    durationMs: number;
    regionLabel: string;
    analysis: BoardVisionAnalysis;
    lcscMatches: SilkscreenLcscMatch[];
    reconciliation: BomReconciliationReport;
    ranAt: string;
  };
}

export interface WorkspaceWithScorecard {
  workspace: BoardWorkspaceRecord;
  scorecard: UnifiedBoardScorecard;
}

function workspacesDir(runsDir: string): string {
  return path.join(path.resolve(runsDir), 'studio-workspaces');
}

function slugId(prefix: string, raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return `${prefix}-${clean || randomUUID().slice(0, 8)}`;
}

export function computeWorkspaceScorecard(ws: BoardWorkspaceRecord): UnifiedBoardScorecard {
  return computeUnifiedBoardScorecard({
    workspaceId: ws.id,
    boardName: ws.name,
    kind: ws.kind,
    designAudit: ws.latestAudit
      ? {
          verdict: ws.latestAudit.verdict,
          score: ws.latestAudit.score,
          componentCount: ws.latestAudit.componentCount,
          netCount: ws.latestAudit.netCount,
          ledgerVerified: ws.latestAudit.ledgerVerified,
          failingLayers: ws.latestAudit.failingLayers,
        }
      : undefined,
    lcscTruth: ws.latestLcsc
      ? {
          verifiedCount: ws.latestLcsc.verifiedCount,
          totalWithLcsc: ws.latestLcsc.totalWithLcsc,
          outOfStockCount: ws.latestLcsc.outOfStockCount,
          notFoundCount: ws.latestLcsc.notFoundCount,
          packageMismatchCount: ws.latestLcsc.packageMismatchCount,
          estimatedBoardBomUsd: ws.latestLcsc.estimatedBoardBomUsd,
        }
      : undefined,
    decisionCheck: ws.latestDecisionCheck
      ? {
          blocked: ws.latestDecisionCheck.blocked,
          activeRules: ws.latestDecisionCheck.activeRules,
          violationMessages: ws.latestDecisionCheck.violationMessages,
        }
      : undefined,
    prDiff: ws.latestDiff
      ? {
          gateVerdict: ws.latestDiff.gateVerdict,
          scoreDelta: ws.latestDiff.scoreDelta,
          summary: ws.latestDiff.summary,
        }
      : undefined,
    realBoardReconcile: ws.latestVisionReconcile?.reconciliation,
  });
}

export async function saveWorkspace(runsDir: string, ws: BoardWorkspaceRecord): Promise<BoardWorkspaceRecord> {
  const dir = workspacesDir(runsDir);
  await mkdir(dir, { recursive: true });
  ws.updatedAt = new Date().toISOString();
  await writeFile(path.join(dir, `${ws.id}.json`), `${JSON.stringify(ws, null, 2)}\n`, 'utf8');
  return ws;
}

export async function loadWorkspace(runsDir: string, id: string): Promise<BoardWorkspaceRecord | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
  try {
    const raw = await readFile(path.join(workspacesDir(runsDir), `${id}.json`), 'utf8');
    return JSON.parse(raw) as BoardWorkspaceRecord;
  } catch {
    return null;
  }
}

/**
 * Ensures every discovered `.eprj3` project, uploaded project, and built-in real-hardware
 * Reference Contract (Pico 2 W, 小宝 NAS RK3566, RK3568) has a unified persistent Workspace.
 */
export async function syncAndListWorkspaces(
  runsDir: string,
  discoveredProjects: Array<{ name: string; eprj3Path: string; relPath: string; hasPcb: boolean }>,
  uploadedProjects: Array<{
    id: string;
    kind: 'eprj3' | 'gerber';
    name: string;
    eprj3Path?: string;
    relPath?: string;
    hasPcb?: boolean;
    topSvgUrl?: string;
    bottomSvgUrl?: string;
  }>,
): Promise<WorkspaceWithScorecard[]> {
  const dir = workspacesDir(runsDir);
  await mkdir(dir, { recursive: true });

  const existingMap = new Map<string, BoardWorkspaceRecord>();
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    for (const f of files) {
      try {
        const parsed = JSON.parse(await readFile(path.join(dir, f), 'utf8')) as BoardWorkspaceRecord;
        if (parsed?.id) existingMap.set(parsed.id, parsed);
      } catch {
        // skip corrupted file
      }
    }
  } catch {
    // ignore
  }

  const now = new Date().toISOString();

  // 1. Seed Reference Board Contracts (Pico 2 W, 小宝 NAS RK3566, RK3568)
  for (const contract of REFERENCE_BOARD_CONTRACTS) {
    if (!existingMap.has(contract.id)) {
      const ws: BoardWorkspaceRecord = {
        id: contract.id,
        name: contract.name,
        subtitle: contract.subtitle,
        kind: 'real_board_contract',
        tips: contract.tips,
        createdAt: now,
        updatedAt: now,
        truth: { bom: contract.expectedBom },
        photos: [],
      };
      await saveWorkspace(runsDir, ws);
      existingMap.set(ws.id, ws);
    }
  }

  // 2. Seed Uploaded .eprj3 / Gerber Projects
  for (const up of uploadedProjects) {
    const id = `ws-up-${up.id}`;
    if (!existingMap.has(id)) {
      const ws: BoardWorkspaceRecord = {
        id,
        name: `[已上传] ${up.name}`,
        subtitle: up.kind === 'eprj3' ? `用户上传 .eprj3 工程${up.hasPcb ? '（含 PCB）' : ''}` : '用户上传 Gerber 制造包',
        kind: up.kind,
        eprj3Path: up.eprj3Path,
        relPath: up.relPath,
        hasPcb: up.hasPcb,
        createdAt: now,
        updatedAt: now,
        truth: {
          bom: [],
          topSvgUrl: up.topSvgUrl,
          bottomSvgUrl: up.bottomSvgUrl,
        },
        photos: [],
      };
      await saveWorkspace(runsDir, ws);
      existingMap.set(ws.id, ws);
    }
  }

  // 3. Seed Discovered Local / Built-in .eprj3 Boards
  for (const p of discoveredProjects) {
    const id = slugId('ws-board', p.name);
    const existing = existingMap.get(id);
    if (!existing) {
      const ws: BoardWorkspaceRecord = {
        id,
        name: p.name,
        subtitle: `${p.hasPcb ? '原理图 + PCB 全链路工程' : '原理图工程'} · ${p.relPath}`,
        kind: 'eprj3',
        eprj3Path: p.eprj3Path,
        relPath: p.relPath,
        hasPcb: p.hasPcb,
        createdAt: now,
        updatedAt: now,
        truth: { bom: [] },
        photos: [],
      };
      await saveWorkspace(runsDir, ws);
      existingMap.set(ws.id, ws);
    } else if (existing.eprj3Path !== p.eprj3Path) {
      existing.eprj3Path = p.eprj3Path;
      existing.relPath = p.relPath;
      await saveWorkspace(runsDir, existing);
    }
  }

  const all = [...existingMap.values()];
  // Sort: uploaded first, then real board contracts, then 4-layer/industrial boards, then rest
  const rank = (w: BoardWorkspaceRecord): number => {
    if (w.id.startsWith('ws-up-')) return 0;
    if (w.kind === 'real_board_contract') return 1;
    if (w.name.toLowerCase().includes('4layer')) return 2;
    return 3;
  };
  all.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return all.map((workspace) => ({ workspace, scorecard: computeWorkspaceScorecard(workspace) }));
}

/**
 * Extracts structured `BoardTruthComponent[]` from archived audit artifacts (`netlist.enet` / `bom.csv`)
 * so the exact board BOM automatically feeds Decision Locks and Real-Board Photo Reconciliation.
 */
export async function extractBoardTruthBomFromArtifacts(artDir: string): Promise<BoardTruthComponent[]> {
  try {
    const netText = await readFile(path.join(artDir, 'netlist.enet'), 'utf8');
    const net = parseJlcNetlist(netText);
    const comps = [...net.componentsByDesignator.values()];
    if (comps.length > 0) {
      return comps
        .sort((a, b) => a.designator.localeCompare(b.designator, undefined, { numeric: true }))
        .map((c) => ({
          designator: c.designator,
          value: c.value || c.deviceName || c.manufacturerPart || '-',
          footprint: c.footprintName || '-',
          lcscCode: c.supplierPart || undefined,
          expectedMarkings: [c.manufacturerPart, c.deviceName, c.value].filter(
            (x): x is string => Boolean(x && x.trim().length >= 2),
          ),
          required: true,
        }));
    }
  } catch {
    // fallback to BOM CSV
  }
  try {
    const bomText = await readFile(path.join(artDir, 'bom.csv'), 'utf8');
    const rows = parseBomCsv(bomText);
    const out: BoardTruthComponent[] = [];
    for (const r of rows) {
      for (const des of r.designators) {
        out.push({
          designator: des,
          value: r.value || r.manufacturerPart || r.comment || '-',
          footprint: r.footprint || '-',
          lcscCode: r.supplierPart || undefined,
          expectedMarkings: [r.manufacturerPart, r.value].filter((x): x is string => Boolean(x && x.trim().length >= 2)),
          required: true,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}
