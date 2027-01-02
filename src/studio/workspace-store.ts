import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AutoBoardAuditResult } from '../core/auto-board-rules.js';
import type { BomOptimizationReport } from '../core/bom-optimizer.js';
import {
  computeUnifiedBoardScorecard,
  REFERENCE_BOARD_CONTRACTS,
  type BoardTruthComponent,
  type BomReconciliationReport,
  type UnifiedBoardScorecard,
} from '../core/bom-reconcile.js';
import type { BoardVisionAnalysis } from '../core/board-vision.js';
import type { DeterministicFixPlan } from '../core/fix-planner.js';
import type { MechanicalFitResult, PhysicalGateStatus } from '../core/mechanical-fit.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import type { PostLayoutPowerDropResult, ReturnPathEvaluationResult } from '../core/post-layout-parasitics.js';
import type { SignOffEvaluationResult } from '../core/signoff-ack.js';
import type { SilkscreenLcscMatch } from '../runners/board-photo-runner.js';
import { derivePhysicalGate } from '../runners/project-auditor.js';

export interface WorkspacePhotoRef {
  photoId: string;
  filename: string;
  side: 'top' | 'bottom' | 'detail';
  url: string;
  bytes: number;
  uploadedAt: string;
}

export interface NativeAgentRunRecord {
  runId: string;
  agentId: string;
  agentName: string;
  skillPath?: string;
  skillLabel?: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd?: number;
  modifiedFiles: string[];
  fixedBundleUrl?: string;
  beforeScore?: number;
  afterScore?: number;
  verdict?: string;
  stdoutTail: string;
  stderrTail?: string;
  ranAt: string;
}

export interface WorkspacePowerTreeNodeSummary {
  designator: string;
  partName: string;
  topology: string;
  inputRail: string;
  outputRail: string;
  effectiveOutputVoltageV?: number | null;
  estimatedTjC?: number | null;
  thermalWarning?: boolean;
}

export interface WorkspaceRcSimSummary {
  id?: string;
  kind?: string;
  resistorDesignator?: string;
  capacitorDesignator?: string;
  calculatedCutoffHz: number;
  simulatedCutoffHz: number;
  engine: string;
  errorPct: number;
  passed: boolean;
}

export interface WorkspacePowerTreeSummary {
  asciiTree: string;
  nodes: WorkspacePowerTreeNodeSummary[];
  rcSimResults: WorkspaceRcSimSummary[];
  engine?: string;
  warnings?: string[];
}

export interface WorkspaceFabSignOffSummary {
  profile: string;
  passed: boolean;
  gateStatus?: string;
  summary?: string;
  jlcFreeProtoEligible: boolean;
  slotHoleCount?: number;
  dnpDesignators?: string[];
  dnpLeakedInPnp?: string[];
  nonOrthogonalCount?: number;
  polarizedDriftCount?: number;
  findings: Array<{ severity: string; code: string; message: string; location?: string }>;
  humanSignOffItems: Array<{ id: string; category: string; designators: string[]; reason: string; requiredAction: string }>;
  checklist: Array<{ item: string; status: string; detail: string }>;
}

export function extractOptionalAuditExtras(source: unknown): {
  powerTree?: WorkspacePowerTreeSummary;
  fabSignOff?: WorkspaceFabSignOffSummary;
  boardFingerprint?: string;
  signOffEvaluation?: SignOffEvaluationResult;
  autoBoardAudit?: AutoBoardAuditResult;
  bomOptimization?: BomOptimizationReport;
  mechanicalFit?: MechanicalFitResult;
  postLayoutParasitics?: PostLayoutPowerDropResult;
  returnPathAudit?: ReturnPathEvaluationResult;
  returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
  physicalGateStatus?: PhysicalGateStatus;
  physicalBlockingReasons?: string[];
  artifactWriteErrors?: string[];
  waveformAvailable?: boolean;
  autoSimEngine?: string;
  autoSimInfraError?: boolean;
  autoSimCleanupWarning?: string;
  fixPlan?: DeterministicFixPlan;
} {
  if (!source || typeof source !== 'object') return {};
  const rec = source as Record<string, unknown>;
  let powerTree: WorkspacePowerTreeSummary | undefined;
  const ptRaw = rec.powerTree;
  if (ptRaw && typeof ptRaw === 'object') {
    const pt = ptRaw as Record<string, unknown>;
    const inner = pt.powerTree && typeof pt.powerTree === 'object' ? (pt.powerTree as Record<string, unknown>) : pt;
    const rawNodes = Array.isArray(pt.nodes) ? pt.nodes : Array.isArray(inner.nodes) ? inner.nodes : [];
    const rawSims = Array.isArray(pt.rcSimResults)
      ? pt.rcSimResults
      : Array.isArray(pt.rcSimulations)
        ? pt.rcSimulations
        : [];
    const asciiTree =
      typeof pt.asciiTree === 'string'
        ? pt.asciiTree
        : typeof pt.powerTreeAscii === 'string'
          ? pt.powerTreeAscii
          : '';
    if (asciiTree || rawNodes.length > 0 || rawSims.length > 0) {
      powerTree = {
        asciiTree,
        nodes: rawNodes.map((n) => {
          const r = (n && typeof n === 'object' ? n : {}) as Record<string, unknown>;
          return {
            designator: String(r.designator ?? '-'),
            partName: String(r.partName ?? '-'),
            topology: String(r.topology ?? 'unknown'),
            inputRail: String(r.inputRail ?? '-'),
            outputRail: String(r.outputRail ?? '-'),
            effectiveOutputVoltageV: typeof r.effectiveOutputVoltageV === 'number' ? r.effectiveOutputVoltageV : null,
            estimatedTjC: typeof r.estimatedTjC === 'number' ? r.estimatedTjC : null,
            thermalWarning: Boolean(r.thermalWarning),
          };
        }),
        rcSimResults: rawSims.map((s) => {
          const r = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
          const st = r.stage && typeof r.stage === 'object' ? (r.stage as Record<string, unknown>) : r;
          return {
            id: typeof st.id === 'string' ? st.id : undefined,
            kind: typeof st.kind === 'string' ? st.kind : undefined,
            resistorDesignator: typeof st.resistorDesignator === 'string' ? st.resistorDesignator : undefined,
            capacitorDesignator: typeof st.capacitorDesignator === 'string' ? st.capacitorDesignator : undefined,
            calculatedCutoffHz: Number(r.calculatedCutoffHz ?? 0),
            simulatedCutoffHz: Number(r.simulatedCutoffHz ?? 0),
            engine: String(r.engine ?? 'analytical'),
            errorPct: Number(r.errorPct ?? 0),
            passed: Boolean(r.passed),
          };
        }),
        engine: typeof pt.engine === 'string' ? pt.engine : undefined,
        warnings: Array.isArray(pt.warnings) ? pt.warnings.map(String) : undefined,
      };
    }
  }

  let fabSignOff: WorkspaceFabSignOffSummary | undefined;
  const fabRaw = rec.fabSignOff;
  if (fabRaw && typeof fabRaw === 'object') {
    const f = fabRaw as Record<string, unknown>;
    fabSignOff = {
      profile: String(f.profile ?? 'desktop'),
      passed: Boolean(f.passed),
      gateStatus: typeof f.gateStatus === 'string' ? f.gateStatus : undefined,
      summary: typeof f.summary === 'string' ? f.summary : undefined,
      jlcFreeProtoEligible: Boolean(f.jlcFreeProtoEligible),
      slotHoleCount: typeof f.slotHoleCount === 'number' ? f.slotHoleCount : undefined,
      dnpDesignators: Array.isArray(f.dnpDesignators) ? f.dnpDesignators.map(String) : undefined,
      dnpLeakedInPnp: Array.isArray(f.dnpLeakedInPnp) ? f.dnpLeakedInPnp.map(String) : undefined,
      nonOrthogonalCount: Array.isArray(f.nonOrthogonalRotations)
        ? f.nonOrthogonalRotations.length
        : typeof f.nonOrthogonalCount === 'number'
          ? f.nonOrthogonalCount
          : undefined,
      polarizedDriftCount: Array.isArray(f.polarizedRotationDrifts)
        ? f.polarizedRotationDrifts.length
        : typeof f.polarizedDriftCount === 'number'
          ? f.polarizedDriftCount
          : undefined,
      findings: Array.isArray(f.findings)
        ? f.findings.map((x) => {
            const it = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
            return {
              severity: String(it.severity ?? 'warn'),
              code: String(it.code ?? 'FAB'),
              message: String(it.message ?? ''),
              location: typeof it.location === 'string' ? it.location : undefined,
            };
          })
        : [],
      humanSignOffItems: Array.isArray(f.humanSignOffItems)
        ? f.humanSignOffItems.map((x) => {
            const it = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
            return {
              id: String(it.id ?? ''),
              category: String(it.category ?? ''),
              designators: Array.isArray(it.designators) ? it.designators.map(String) : [],
              reason: String(it.reason ?? ''),
              requiredAction: String(it.requiredAction ?? ''),
            };
          })
        : [],
      checklist: Array.isArray(f.checklist)
        ? f.checklist.map((x) => {
            const it = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
            return {
              item: String(it.item ?? ''),
              status: String(it.status ?? 'PASS'),
              detail: String(it.detail ?? ''),
            };
          })
        : [],
    };
  }
  const boardFingerprint =
    typeof rec.boardFingerprint === 'string' && rec.boardFingerprint.trim().length > 0
      ? rec.boardFingerprint.trim()
      : undefined;
  const signOffEvaluation =
    rec.signOffEvaluation &&
    typeof rec.signOffEvaluation === 'object' &&
    typeof (rec.signOffEvaluation as Record<string, unknown>).effectiveGateStatus === 'string'
      ? (rec.signOffEvaluation as SignOffEvaluationResult)
      : undefined;
  const autoBoardAudit =
    rec.autoBoardAudit &&
    typeof rec.autoBoardAudit === 'object' &&
    typeof (rec.autoBoardAudit as Record<string, unknown>).status === 'string'
      ? (rec.autoBoardAudit as AutoBoardAuditResult)
      : undefined;
  const bomOptimization =
    rec.bomOptimization &&
    typeof rec.bomOptimization === 'object' &&
    Array.isArray((rec.bomOptimization as Record<string, unknown>).basicSubstitutions)
      ? (rec.bomOptimization as BomOptimizationReport)
      : undefined;
  const mechanicalFit =
    rec.mechanicalFit &&
    typeof rec.mechanicalFit === 'object' &&
    typeof (rec.mechanicalFit as Record<string, unknown>).status === 'string' &&
    Array.isArray((rec.mechanicalFit as Record<string, unknown>).items)
      ? (rec.mechanicalFit as MechanicalFitResult)
      : undefined;
  const postLayoutParasitics =
    rec.postLayoutParasitics &&
    typeof rec.postLayoutParasitics === 'object' &&
    typeof (rec.postLayoutParasitics as Record<string, unknown>).status === 'string' &&
    Array.isArray((rec.postLayoutParasitics as Record<string, unknown>).powerDropChecks)
      ? (rec.postLayoutParasitics as PostLayoutPowerDropResult)
      : undefined;
  const returnPathAudit =
    rec.returnPathAudit &&
    typeof rec.returnPathAudit === 'object' &&
    typeof (rec.returnPathAudit as Record<string, unknown>).status === 'string' &&
    Array.isArray((rec.returnPathAudit as Record<string, unknown>).traces)
      ? (rec.returnPathAudit as ReturnPathEvaluationResult)
      : undefined;
  const rawPhysGate = rec.physicalGateStatus;
  const physicalGateStatus: PhysicalGateStatus | undefined =
    rawPhysGate === 'PASS' ||
    rawPhysGate === 'WARN' ||
    rawPhysGate === 'NEEDS_SIGN_OFF' ||
    rawPhysGate === 'FAIL' ||
    rawPhysGate === 'ERROR' ||
    rawPhysGate === 'SKIPPED'
      ? rawPhysGate
      : undefined;
  const physicalBlockingReasons =
    Array.isArray(rec.physicalBlockingReasons) && rec.physicalBlockingReasons.length > 0
      ? rec.physicalBlockingReasons.map(String)
      : undefined;
  const rawRpStatus = rec.returnPathStatus;
  const returnPathStatus: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec' | undefined =
    rawRpStatus === 'PASS' ||
    rawRpStatus === 'FAIL' ||
    rawRpStatus === 'ERROR' ||
    rawRpStatus === 'SKIPPED' ||
    rawRpStatus === 'skipped_no_return_spec'
      ? rawRpStatus
      : undefined;
  const artifactWriteErrors =
    Array.isArray(rec.artifactWriteErrors) && rec.artifactWriteErrors.length > 0
      ? rec.artifactWriteErrors.map(String)
      : undefined;
  const waveformAvailable = typeof rec.waveformAvailable === 'boolean' ? rec.waveformAvailable : undefined;
  const autoSimEngine =
    typeof rec.autoSimEngine === 'string' && rec.autoSimEngine.trim().length > 0
      ? rec.autoSimEngine.trim()
      : undefined;
  const autoSimInfraError = typeof rec.autoSimInfraError === 'boolean' ? rec.autoSimInfraError : undefined;
  const autoSimCleanupWarning =
    typeof rec.autoSimCleanupWarning === 'string' && rec.autoSimCleanupWarning.trim().length > 0
      ? rec.autoSimCleanupWarning.trim()
      : undefined;
  const fixPlan =
    rec.fixPlan &&
    typeof rec.fixPlan === 'object' &&
    Array.isArray((rec.fixPlan as Record<string, unknown>).actions)
      ? (rec.fixPlan as DeterministicFixPlan)
      : undefined;
  return {
    ...(powerTree !== undefined ? { powerTree } : {}),
    ...(fabSignOff !== undefined ? { fabSignOff } : {}),
    ...(boardFingerprint !== undefined ? { boardFingerprint } : {}),
    ...(signOffEvaluation !== undefined ? { signOffEvaluation } : {}),
    ...(autoBoardAudit !== undefined ? { autoBoardAudit } : {}),
    ...(bomOptimization !== undefined ? { bomOptimization } : {}),
    ...(mechanicalFit !== undefined ? { mechanicalFit } : {}),
    ...(postLayoutParasitics !== undefined ? { postLayoutParasitics } : {}),
    ...(returnPathAudit !== undefined ? { returnPathAudit } : {}),
    ...(returnPathStatus !== undefined ? { returnPathStatus } : {}),
    ...(physicalGateStatus !== undefined ? { physicalGateStatus } : {}),
    ...(physicalBlockingReasons !== undefined ? { physicalBlockingReasons } : {}),
    ...(artifactWriteErrors !== undefined ? { artifactWriteErrors } : {}),
    ...(waveformAvailable !== undefined ? { waveformAvailable } : {}),
    ...(autoSimEngine !== undefined ? { autoSimEngine } : {}),
    ...(autoSimInfraError !== undefined ? { autoSimInfraError } : {}),
    ...(autoSimCleanupWarning !== undefined ? { autoSimCleanupWarning } : {}),
    ...(fixPlan !== undefined ? { fixPlan } : {}),
  };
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
  /** Optional explicit sign-off ledger override; defaults to `<runsDir>/studio-workspaces/<id>/.eda-bench/signoffs.jsonl` */
  signOffStorePath?: string;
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
    fiveLayerVerdict?: string;
    score: number;
    componentCount: number;
    netCount: number;
    ledgerVerified: boolean;
    failingLayers: string[];
    layers: Array<{
      layer: string;
      verdict: string;
      summary: string;
      findings?: Array<{ severity: string; code: string; message: string; location?: string }>;
    }>;
    lcscSummary?: unknown;
    powerTree?: WorkspacePowerTreeSummary;
    fabSignOff?: WorkspaceFabSignOffSummary;
    boardFingerprint?: string;
    signOffEvaluation?: SignOffEvaluationResult;
    autoBoardAudit?: AutoBoardAuditResult;
    bomOptimization?: BomOptimizationReport;
    mechanicalFit?: MechanicalFitResult;
    postLayoutParasitics?: PostLayoutPowerDropResult;
    returnPathAudit?: ReturnPathEvaluationResult;
    returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
    physicalGateStatus?: PhysicalGateStatus;
    physicalBlockingReasons?: string[];
    artifactWriteErrors?: string[];
    waveformAvailable?: boolean;
    autoSimEngine?: string;
    autoSimInfraError?: boolean;
    autoSimCleanupWarning?: string;
    fixPlan?: DeterministicFixPlan;
    artifactDirRel?: string;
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
    ok?: boolean;
    parseWarning?: string;
    analysis: BoardVisionAnalysis;
    lcscMatches: SilkscreenLcscMatch[];
    reconciliation: BomReconciliationReport;
    ranAt: string;
  };
  latestNativeAgentRun?: NativeAgentRunRecord;
  nativeAgentHistory?: NativeAgentRunRecord[];
}

export interface WorkspaceWithScorecard {
  workspace: BoardWorkspaceRecord;
  scorecard: UnifiedBoardScorecard;
}

export function resolveStudioWaveformSelection(opts: {
  waveformAvailable?: boolean;
  autoSimInfraError?: boolean;
  currentFileExists: boolean;
  currentFileUrl?: string;
  priorUrl?: string;
  keepPriorOnLegacyMiss: boolean;
}): { url: string | undefined; shouldClearMirror: boolean } {
  // 1. Explicit false ALWAYS wins (even if a stale path hint or disk file exists!)
  if (opts.waveformAvailable === false || (opts.autoSimInfraError === true && opts.waveformAvailable !== true)) {
    return { url: undefined, shouldClearMirror: true };
  }
  // 2. Explicit true OR legacy undefined (no infra error) with present current-run file -> use current-run file!
  if (opts.currentFileExists && opts.currentFileUrl) {
    return { url: opts.currentFileUrl, shouldClearMirror: false };
  }
  // 3. No current file available: preserve priorUrl only for legacy callers (waveformAvailable === undefined) when requested
  const keepPrior = opts.keepPriorOnLegacyMiss && opts.waveformAvailable === undefined;
  return { url: keepPrior ? opts.priorUrl : undefined, shouldClearMirror: false };
}

function sanitizeCleanupErrorMessage(raw: string, knownRoots: string[] = []): string {
  let clean = raw;
  const roots = [
    ...new Set(
      knownRoots.filter(Boolean).flatMap((r) => {
        const resolved = path.resolve(r);
        const posix = resolved.replaceAll('\\', '/');
        return [r, resolved, posix];
      }),
    ),
  ].sort((a, b) => b.length - a.length);
  for (const root of roots) {
    if (root.length >= 2) clean = clean.split(root).join('<redacted-path>');
  }
  clean = clean.replace(/['"](?:\/|[A-Za-z]:[\\/]|\\\\)[^'"]+['"]/g, "'<redacted-path>'");
  clean = clean.replace(/[A-Za-z]:[\\/][^\s'",;()[\]{}]+/g, '<redacted-path>');
  clean = clean.replace(/\\\\[^\s'",;()[\]{}]+/g, '<redacted-path>');
  clean = clean.replace(/(?<![A-Za-z0-9._+-])(?:\/[A-Za-z0-9._+@~-]+){2,}/g, '<redacted-path>');
  return clean.trim();
}

export async function clearWorkspaceWaveformMirror(
  runsDir: string,
  wsId: string,
): Promise<string | undefined> {
  const relName = `studio-workspaces/artifacts/${wsId}/waveform.svg`;
  const targetPath = path.join(runsDir, 'studio-workspaces', 'artifacts', wsId, 'waveform.svg');
  try {
    await rm(targetPath, { force: true });
    return undefined;
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err && typeof (err as NodeJS.ErrnoException).code === 'string'
        ? (err as NodeJS.ErrnoException).code!.trim()
        : '';
    if (code === 'ENOENT') return undefined;
    let reason = err instanceof Error ? err.message : String(err);
    if (code && reason.startsWith(`${code}:`)) reason = reason.slice(code.length + 1).trim();
    reason = reason.replace(/,\s*[a-z_]+\s+['"][^'"]+['"]\s*$/i, '').trim();
    const resolvedRuns = path.resolve(runsDir);
    const knownRoots = [runsDir, resolvedRuns, path.dirname(resolvedRuns), process.cwd()];
    const cleanReason = sanitizeCleanupErrorMessage(reason, knownRoots) || 'cleanup failed';
    return code ? `${relName}: ${code} (${cleanReason})` : `${relName}: ${cleanReason}`;
  }
}

export function mergeCleanupWarnings(upstream?: string, mirror?: string): string | undefined {
  const parts: string[] = [];
  for (const raw of [upstream, mirror]) {
    if (!raw) continue;
    for (const seg of raw.split(';')) {
      const trimmed = seg.trim();
      if (trimmed && !parts.includes(trimmed)) {
        parts.push(trimmed);
      }
    }
  }
  return parts.length > 0 ? parts.join('; ') : undefined;
}

function workspacesDir(runsDir: string): string {
  return path.join(path.resolve(runsDir), 'studio-workspaces');
}

function slugId(prefix: string, raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return `${prefix}-${clean || randomUUID().slice(0, 8)}`;
}

export function getWorkspaceSignOffStorePath(
  runsDir: string,
  ws: Pick<BoardWorkspaceRecord, 'id' | 'signOffStorePath'>,
): string {
  if (ws.signOffStorePath && ws.signOffStorePath.trim()) {
    return path.resolve(ws.signOffStorePath);
  }
  return path.join(workspacesDir(runsDir), ws.id, '.eda-bench', 'signoffs.jsonl');
}

export function computeWorkspaceScorecard(ws: BoardWorkspaceRecord): UnifiedBoardScorecard {
  const fab = ws.latestAudit?.fabSignOff;
  const so = ws.latestAudit?.signOffEvaluation;
  const effSignOff = so?.effectiveGateStatus;
  const rawFabHardFail =
    Boolean(fab?.dnpLeakedInPnp?.length) ||
    fab?.gateStatus === 'FAIL' ||
    Boolean(fab?.findings?.some((f) => f.severity === 'error'));
  const signOffCleared = effSignOff === 'PASS' && !rawFabHardFail;
  const signOffError = effSignOff === 'ERROR' || (so !== undefined && !so.ledgerValid);
  const visionFailed = ws.latestVisionReconcile?.ok === false;
  const phys = ws.latestAudit
    ? derivePhysicalGate({
        mechanicalFit: ws.latestAudit.mechanicalFit,
        postLayoutParasitics: ws.latestAudit.postLayoutParasitics,
        returnPathAudit: ws.latestAudit.returnPathAudit,
        returnPathStatus: ws.latestAudit.returnPathStatus,
        physicalGateStatus: ws.latestAudit.physicalGateStatus,
        physicalBlockingReasons: ws.latestAudit.physicalBlockingReasons,
        artifactWriteErrors: ws.latestAudit.artifactWriteErrors,
      })
    : null;
  const physicalError = phys?.physicalGateStatus === 'ERROR';
  const physicalBlocked = Boolean(
    phys && (phys.physicalGateStatus === 'FAIL' || phys.physicalGateStatus === 'NEEDS_SIGN_OFF'),
  );

  const effectiveDesignVerdict = ws.latestAudit
    ? signOffError || physicalError
      ? 'ERROR'
      : signOffCleared && !physicalBlocked && ws.latestAudit.verdict === 'FAIL' && ws.latestAudit.failingLayers.length === 0
        ? (ws.latestAudit.fiveLayerVerdict ?? 'PASS')
        : ws.latestAudit.verdict
    : undefined;

  const effectiveFab = fab
    ? {
        passed: signOffCleared ? true : effSignOff ? false : fab.passed,
        profile: so?.profile ?? fab.profile,
        dnpLeakedInPnp: fab.dnpLeakedInPnp,
        summary: so?.summary ?? fab.summary,
        gateStatus: signOffCleared ? 'PASS' : (effSignOff ?? fab.gateStatus),
      }
    : so && effSignOff && effSignOff !== 'PASS'
      ? {
          passed: false,
          profile: so.profile,
          summary: so.summary,
          gateStatus: effSignOff,
        }
      : undefined;

  const scorecard = computeUnifiedBoardScorecard({
    workspaceId: ws.id,
    boardName: ws.name,
    kind: ws.kind,
    designAudit: ws.latestAudit
      ? {
          verdict: effectiveDesignVerdict ?? ws.latestAudit.verdict,
          score: ws.latestAudit.score,
          componentCount: ws.latestAudit.componentCount,
          netCount: ws.latestAudit.netCount,
          ledgerVerified: ws.latestAudit.ledgerVerified && !signOffError,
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
    fabSignOff: effectiveFab,
    visionError: visionFailed
      ? ws.latestVisionReconcile?.parseWarning || 'Vision model response failed to parse'
      : undefined,
    realBoardReconcile: ws.latestVisionReconcile?.reconciliation,
  });

  if (signOffError && scorecard.overallGate !== 'INFRA_ERROR') {
    scorecard.overallGate = 'INFRA_ERROR';
    scorecard.compositeScore = null;
    scorecard.blockingIssues.unshift(
      `[签核账本异常] ${so?.ledgerError ?? so?.summary ?? 'Sign-off ledger verification failed.'}`,
    );
  }
  if (physicalError && phys) {
    const detail = phys.physicalBlockingReasons.join('; ') || 'physicalGateStatus=ERROR';
    scorecard.blockingIssues.unshift(`[物理闭环异常] ERROR: ${detail}`);
    scorecard.overallGate = 'INFRA_ERROR';
    scorecard.compositeScore = null;
    if (scorecard.stages[0]?.stage === 'design_audit') {
      scorecard.stages[0].status = 'ERROR';
    }
  } else if (physicalBlocked && phys && scorecard.overallGate !== 'INFRA_ERROR') {
    const detail = phys.physicalBlockingReasons.join('; ') || `physicalGateStatus=${phys.physicalGateStatus}`;
    scorecard.blockingIssues.push(`[物理闭环阻断] ${phys.physicalGateStatus}: ${detail}`);
    if (scorecard.overallGate === 'READY' || scorecard.overallGate === 'IN_PROGRESS') {
      scorecard.overallGate = 'ACTION_REQUIRED';
    }
    if (scorecard.compositeScore !== null) {
      scorecard.compositeScore = Math.min(scorecard.compositeScore, phys.physicalGateStatus === 'FAIL' ? 65 : 85);
    }
    if (scorecard.stages[0]?.stage === 'design_audit' && scorecard.stages[0].status === 'PASS') {
      scorecard.stages[0].status = phys.physicalGateStatus === 'FAIL' ? 'FAIL' : 'WARN';
    }
  }
  return scorecard;
}

const workspaceWriteQueues = new Map<string, Promise<unknown>>();

function workspaceQueueKey(runsDir: string, wsId: string): string {
  return `${path.resolve(runsDir)}::${wsId}`;
}

async function withWorkspaceLock<T>(runsDir: string, wsId: string, fn: () => Promise<T>): Promise<T> {
  const key = workspaceQueueKey(runsDir, wsId);
  const prev = workspaceWriteQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(
    () => gate,
    () => gate,
  );
  workspaceWriteQueues.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (workspaceWriteQueues.get(key) === tail) {
      workspaceWriteQueues.delete(key);
    }
  }
}

async function writeWorkspaceFileAtomic(dir: string, ws: BoardWorkspaceRecord): Promise<void> {
  await mkdir(dir, { recursive: true });
  const finalPath = path.join(dir, `${ws.id}.json`);
  const tmpPath = path.join(dir, `.${ws.id}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, `${JSON.stringify(ws, null, 2)}\n`, 'utf8');
    await rename(tmpPath, finalPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function saveWorkspace(runsDir: string, ws: BoardWorkspaceRecord): Promise<BoardWorkspaceRecord> {
  return withWorkspaceLock(runsDir, ws.id, async () => {
    ws.updatedAt = new Date().toISOString();
    await writeWorkspaceFileAtomic(workspacesDir(runsDir), ws);
    return ws;
  });
}

/**
 * Serialized in-process per-workspace read-modify-write + atomic temp-file rename (BUG-AUD-21).
 * Re-reads the latest workspace state under lock before invoking `mutator` so concurrent
 * requests (e.g. simultaneous photo uploads or audit + photo upload) never clobber each other.
 */
export async function updateWorkspaceAtomic(
  runsDir: string,
  wsId: string,
  mutator: (ws: BoardWorkspaceRecord) => void | BoardWorkspaceRecord | Promise<void | BoardWorkspaceRecord>,
): Promise<BoardWorkspaceRecord | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(wsId)) return null;
  return withWorkspaceLock(runsDir, wsId, async () => {
    const current = await loadWorkspace(runsDir, wsId);
    if (!current) return null;
    const maybeNext = await mutator(current);
    const next = maybeNext ?? current;
    next.updatedAt = new Date().toISOString();
    await writeWorkspaceFileAtomic(workspacesDir(runsDir), next);
    return next;
  });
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
      const updated = await updateWorkspaceAtomic(runsDir, existing.id, (fresh) => {
        fresh.eprj3Path = p.eprj3Path;
        fresh.relPath = p.relPath;
      });
      if (updated) existingMap.set(updated.id, updated);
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

/**
 * Lightweight revision stamp across `runs/studio-workspaces/*.json` so open Studio v4.0
 * browsers silently auto-refresh whenever an external AI Agent runs MCP/CLI verification.
 */
export async function getWorkspacesRevision(runsDir: string): Promise<{
  revision: string;
  count: number;
  latestUpdatedAt: string | null;
}> {
  const dir = workspacesDir(runsDir);
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    let maxMs = 0;
    for (const f of files) {
      const st = await stat(path.join(dir, f)).catch(() => null);
      if (st && st.mtimeMs > maxMs) maxMs = st.mtimeMs;
    }
    return {
      revision: `${files.length}:${Math.round(maxMs)}`,
      count: files.length,
      latestUpdatedAt: maxMs > 0 ? new Date(maxMs).toISOString() : null,
    };
  } catch {
    return { revision: '0:0', count: 0, latestUpdatedAt: null };
  }
}

/**
 * Persists an MCP/CLI `verifyBoardUnified` result into the matching Studio workspace record
 * and mirrors SVG/HTML artifacts under `runs/studio-workspaces/artifacts/<wsId>/` so the
 * Studio v4.0 Kanban updates live without manual clicks or reloads.
 */
export async function syncVerifyBoardToStudioWorkspace(
  runsDir: string,
  input: {
    boardName: string;
    projectPath?: string;
    contractId?: string;
    expectedBom: BoardTruthComponent[];
    designAuditDetail?: {
      resolvedProjectPath: string;
      verdict: string;
      score: number;
      componentCount: number;
      netCount: number;
      ledgerVerified: boolean;
      failingLayers: string[];
      layers: Array<{
      layer: string;
      verdict: string;
      summary: string;
      findings?: Array<{ severity: string; code: string; message: string; location?: string }>;
    }>;
      certificateHtmlPath?: string;
      topSvgPath?: string;
      bottomSvgPath?: string;
      waveformSvgPath?: string;
      lcscRaw?: Record<string, unknown> | null;
      powerTree?: WorkspacePowerTreeSummary;
      fabSignOff?: WorkspaceFabSignOffSummary;
      fiveLayerVerdict?: string;
      boardFingerprint?: string;
      signOffEvaluation?: SignOffEvaluationResult;
      autoBoardAudit?: AutoBoardAuditResult;
      bomOptimization?: BomOptimizationReport;
      mechanicalFit?: MechanicalFitResult;
      postLayoutParasitics?: PostLayoutPowerDropResult;
      returnPathAudit?: ReturnPathEvaluationResult;
      returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
      physicalGateStatus?: PhysicalGateStatus;
      physicalBlockingReasons?: string[];
      artifactWriteErrors?: string[];
      waveformAvailable?: boolean;
      autoSimEngine?: string;
      autoSimInfraError?: boolean;
      autoSimCleanupWarning?: string;
      fixPlan?: DeterministicFixPlan;
      decisionCheck?: { blocked: boolean; activeRules: number; violationMessages: string[] };
    };
  },
): Promise<{ synced: boolean; workspaceId: string }> {
  const dir = workspacesDir(runsDir);
  await mkdir(dir, { recursive: true });

  const existing: BoardWorkspaceRecord[] = [];
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json'));
  for (const f of files) {
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, f), 'utf8')) as BoardWorkspaceRecord;
      if (parsed?.id) existing.push(parsed);
    } catch {
      // ignore corrupted workspace file
    }
  }

  const toProjectDir = (p: string): string =>
    p.toLowerCase().endsWith('.eprj3') ? path.dirname(p) : p;
  const preferredRaw = input.designAuditDetail?.resolvedProjectPath || input.projectPath;
  const resolvedTarget = preferredRaw ? path.resolve(preferredRaw) : undefined;
  const targetDir = resolvedTarget ? toProjectDir(resolvedTarget) : undefined;
  const cleanContract = input.contractId?.trim().toLowerCase();
  let ws = existing.find((w) => {
    if (cleanContract && (w.id.toLowerCase() === cleanContract || w.id.toLowerCase().replace(/^ws-ref-/, '') === cleanContract)) {
      return true;
    }
    if (resolvedTarget && targetDir && w.eprj3Path) {
      const wsPath = path.resolve(w.eprj3Path);
      if (wsPath === resolvedTarget || toProjectDir(wsPath) === targetDir) {
        return true;
      }
    }
    return false;
  });

  if (!ws) {
    const candidateId = slugId('ws-board', input.boardName);
    ws = existing.find((w) => w.id === candidateId);
  }

  const now = new Date().toISOString();
  let isNewWorkspace = false;
  if (!ws) {
    isNewWorkspace = true;
    const id = slugId('ws-board', input.boardName);
    ws = {
      id,
      name: input.boardName,
      subtitle: resolvedTarget ? `AI MCP 自动同步 · ${path.basename(resolvedTarget)}` : 'AI MCP 自动同步板卡',
      kind: resolvedTarget ? 'eprj3' : 'real_board_contract',
      eprj3Path: resolvedTarget,
      hasPcb: Boolean(input.designAuditDetail?.topSvgPath || input.designAuditDetail?.bottomSvgPath),
      createdAt: now,
      updatedAt: now,
      truth: { bom: input.expectedBom },
      photos: [],
    };
  }

  const targetWsId = ws.id;
  const mirrorArtifact = async (srcPath: string | undefined, destName: string): Promise<string | undefined> => {
    if (!srcPath) return undefined;
    const artRoot = path.join(dir, 'artifacts', targetWsId);
    await mkdir(artRoot, { recursive: true });
    const dest = path.join(artRoot, destName);
    await copyFile(srcPath, dest);
    return `/runs/studio-workspaces/artifacts/${targetWsId}/${destName}`;
  };

  const detail = input.designAuditDetail;
  const detailExtras = detail ? extractOptionalAuditExtras(detail) : {};
  const effectiveWaveformAvailable = detail
    ? (detail.waveformAvailable ?? detailExtras.waveformAvailable)
    : undefined;
  const effectiveAutoSimInfraError = detail
    ? (detail.autoSimInfraError ?? detailExtras.autoSimInfraError)
    : undefined;
  const upstreamCleanupWarning = detail
    ? (detail.autoSimCleanupWarning ?? detailExtras.autoSimCleanupWarning)
    : undefined;

  const mirroredTopUrl = detail ? await mirrorArtifact(detail.topSvgPath, 'pcb-top.svg') : undefined;
  const mirroredBotUrl = detail ? await mirrorArtifact(detail.bottomSvgPath, 'pcb-bottom.svg') : undefined;
  const disallowWaveMirror = Boolean(
    detail &&
      (effectiveWaveformAvailable === false ||
        (effectiveAutoSimInfraError === true && effectiveWaveformAvailable !== true)),
  );
  const mirroredWaveUrl =
    detail && !disallowWaveMirror
      ? await mirrorArtifact(detail.waveformSvgPath, 'waveform.svg')
      : undefined;
  const mirroredCertUrl = detail ? await mirrorArtifact(detail.certificateHtmlPath, 'audit-certificate.html') : undefined;
  const initialWaveSelection = detail
    ? resolveStudioWaveformSelection({
        waveformAvailable: effectiveWaveformAvailable,
        autoSimInfraError: effectiveAutoSimInfraError,
        currentFileExists: Boolean(mirroredWaveUrl),
        currentFileUrl: mirroredWaveUrl,
        keepPriorOnLegacyMiss: true,
      })
    : { url: undefined, shouldClearMirror: false };
  const mirrorCleanupWarning = initialWaveSelection.shouldClearMirror
    ? await clearWorkspaceWaveformMirror(runsDir, targetWsId)
    : undefined;
  const mergedCleanupWarning = mergeCleanupWarnings(upstreamCleanupWarning, mirrorCleanupWarning);

  const applySyncMutation = (target: BoardWorkspaceRecord): void => {
    if (
      resolvedTarget &&
      resolvedTarget.toLowerCase().endsWith('.eprj3') &&
      (!target.eprj3Path || !target.eprj3Path.toLowerCase().endsWith('.eprj3'))
    ) {
      target.eprj3Path = resolvedTarget;
    }
    if (detail) {
      const topUrl = mirroredTopUrl ?? target.truth.topSvgUrl;
      const botUrl = mirroredBotUrl ?? target.truth.bottomSvgUrl;
      const waveSelectionForTarget = resolveStudioWaveformSelection({
        waveformAvailable: effectiveWaveformAvailable,
        autoSimInfraError: effectiveAutoSimInfraError,
        currentFileExists: Boolean(mirroredWaveUrl),
        currentFileUrl: mirroredWaveUrl,
        priorUrl: target.truth.waveformSvgUrl,
        keepPriorOnLegacyMiss: true,
      });
      const waveUrl = waveSelectionForTarget.url;
      const certUrl = mirroredCertUrl ?? target.truth.certificateUrl ?? '';

      target.truth = {
        bom: input.expectedBom.length > 0 ? input.expectedBom : target.truth.bom,
        topSvgUrl: topUrl,
        bottomSvgUrl: botUrl,
        waveformSvgUrl: waveUrl,
        certificateUrl: certUrl || undefined,
        extractedAt: now,
      };
      const extras = detailExtras;
      target.latestAudit = {
        verdict: detail.verdict,
        fiveLayerVerdict: detail.fiveLayerVerdict,
        score: detail.score,
        componentCount: detail.componentCount,
        netCount: detail.netCount,
        ledgerVerified: detail.ledgerVerified,
        failingLayers: detail.failingLayers,
        layers: detail.layers,
        lcscSummary: detail.lcscRaw ?? undefined,
        powerTree: detail.powerTree ?? extras.powerTree,
        fabSignOff: detail.fabSignOff ?? extras.fabSignOff,
        boardFingerprint: detail.boardFingerprint ?? extras.boardFingerprint,
        signOffEvaluation: detail.signOffEvaluation ?? extras.signOffEvaluation,
        autoBoardAudit: detail.autoBoardAudit ?? extras.autoBoardAudit,
        bomOptimization: detail.bomOptimization ?? extras.bomOptimization,
        mechanicalFit: detail.mechanicalFit ?? extras.mechanicalFit,
        postLayoutParasitics: detail.postLayoutParasitics ?? extras.postLayoutParasitics,
        returnPathAudit: detail.returnPathAudit ?? extras.returnPathAudit,
        returnPathStatus: detail.returnPathStatus ?? extras.returnPathStatus,
        physicalGateStatus: detail.physicalGateStatus ?? extras.physicalGateStatus,
        physicalBlockingReasons: detail.physicalBlockingReasons ?? extras.physicalBlockingReasons,
        artifactWriteErrors: detail.artifactWriteErrors ?? extras.artifactWriteErrors,
        waveformAvailable: effectiveWaveformAvailable,
        autoSimEngine: detail.autoSimEngine ?? extras.autoSimEngine,
        autoSimInfraError: effectiveAutoSimInfraError,
        autoSimCleanupWarning: mergedCleanupWarning,
        fixPlan: detail.fixPlan ?? extras.fixPlan,
        certificateUrl: certUrl,
        ranAt: now,
      };
      if (detail.lcscRaw) {
        const rowsArr = Array.isArray(detail.lcscRaw.rows) ? detail.lcscRaw.rows : [];
        const verifiedCount = Number(detail.lcscRaw.verifiedCount ?? 0);
        const outOfStockCount = Number(detail.lcscRaw.outOfStockCount ?? 0);
        const notFoundCount = Number(detail.lcscRaw.notFoundCount ?? 0);
        const packageMismatchCount = Number(detail.lcscRaw.packageMismatchCount ?? 0);
        const uncheckedCount = Number(detail.lcscRaw.uncheckedCount ?? 0);
        target.latestLcsc = {
          verifiedCount,
          totalWithLcsc:
            Number(detail.lcscRaw.totalWithLcsc ?? 0) ||
            rowsArr.length ||
            verifiedCount + outOfStockCount + notFoundCount + packageMismatchCount + uncheckedCount,
          outOfStockCount,
          notFoundCount,
          packageMismatchCount,
          estimatedBoardBomUsd: Number(detail.lcscRaw.estimatedUnitBomUsd ?? detail.lcscRaw.estimatedBoardBomUsd ?? 0),
          rawTruth: detail.lcscRaw,
          ranAt: now,
        };
      }
      if (detail.decisionCheck) {
        target.latestDecisionCheck = {
          ...detail.decisionCheck,
          ranAt: now,
        };
      }
    } else if (input.expectedBom.length > 0 && target.truth.bom.length === 0) {
      target.truth.bom = input.expectedBom;
      target.truth.extractedAt = now;
    }
  };

  if (isNewWorkspace) {
    applySyncMutation(ws);
    await saveWorkspace(runsDir, ws);
  } else {
    const updated = await updateWorkspaceAtomic(runsDir, targetWsId, applySyncMutation);
    if (!updated) {
      applySyncMutation(ws);
      await saveWorkspace(runsDir, ws);
    }
  }
  return { synced: true, workspaceId: targetWsId };
}
