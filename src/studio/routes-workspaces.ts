import { access, copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import { evaluateAutoBoardRules, type AutoBoardAuditResult } from '../core/auto-board-rules.js';
import { optimizeBomForJlcpcb, type BomOptimizationReport } from '../core/bom-optimizer.js';
import {
  formatExpectedBomForVisionPrompt,
  reconcileBomWithVision,
  type BoardTruthComponent,
} from '../core/bom-reconcile.js';
import { evaluateDecisionsAgainstNetlist } from '../core/decision-guard.js';
import {
  DERATING_PROFILES,
  type DeratingProfile,
  type FabGateStatus,
  type FabSignOffGateResult,
} from '../core/fab-verify.js';
import {
  buildDeterministicFixPlan,
  type DeterministicFixPlan,
  type FixPlanFindingInput,
} from '../core/fix-planner.js';
import { evaluateMechanicalFit, type MechanicalFitResult, type PhysicalGateStatus } from '../core/mechanical-fit.js';
import { parseBomCsv, parseJlcNetlist, type BomRow, type ParsedNetlist } from '../core/netlist-parser.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary, type PcbStackupSummary } from '../core/pcb-stackup.js';
import { evaluatePostRoutePowerDrop, type PostLayoutPowerDropResult } from '../core/post-layout-parasitics.js';
import {
  evaluatePcbaReleaseGate,
  evaluateSignOffAgainstFabGate,
  isProfileAtLeastAsStrict,
  type SignOffEvaluationResult,
} from '../core/signoff-ack.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { EdaDriverPort, LcscCatalogPort, Verdict } from '../core/types.js';
import { appendDecision, loadDecisionLedger } from '../ledger/decision-store.js';
import {
  appendSignOffAck,
  computeBoardFingerprintFromDir,
  loadSignOffLedger,
  verifySignOffLedger,
} from '../ledger/signoff-store.js';
import type { VisionImageInput, VisionInspectRequest, VisionInspectResponse } from '../providers/vision-inspector.js';
import { runBoardPhotoInspection, runMultiTileBoardInspection } from '../runners/board-photo-runner.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import {
  detectNativeAgents,
  runNativeAgentInSandbox,
  type NativeAgentExecFn,
  type NativeAgentProbeFn,
} from '../runners/native-agent-runner.js';
import { exportVerifiedPcbaPack } from '../runners/pcba-packager.js';
import { auditProject, derivePhysicalGate, type AuditSummaryRecord } from '../runners/project-auditor.js';
import { getNativeAgentAdapter } from '../core/native-agents.js';
import type { StudioJobBus } from './job-bus.js';
import { findUploadedBoardPhoto, saveUploadedBoardPhoto } from './upload-store.js';
import {
  clearWorkspaceWaveformMirror,
  computeWorkspaceScorecard,
  extractBoardTruthBomFromArtifacts,
  extractOptionalAuditExtras,
  getWorkspaceSignOffStorePath,
  getWorkspacesRevision,
  loadWorkspace,
  mergeCleanupWarnings,
  resolveStudioWaveformSelection,
  saveWorkspace,
  syncVerifyBoardToStudioWorkspace,
  updateWorkspaceAtomic,
  type BoardWorkspaceRecord,
  type WorkspaceFabSignOffSummary,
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
  auditProjectFn?: typeof auditProject;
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
  profile: z.enum(['desktop', 'strict', 'automotive']).optional(),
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

const SignOffAckBodySchema = z.object({
  itemId: z.string().trim().min(1, 'itemId is required'),
  signedBy: z.string().trim().min(1, 'signedBy is required'),
  rationale: z.string().trim().min(1, 'rationale is required'),
  profile: z.enum(['desktop', 'strict', 'automotive']).optional(),
});

const ExportPcbaPackBodySchema = z.object({
  profile: z.enum(['desktop', 'strict', 'automotive']).optional(),
});

const VALID_PROFILES = new Set<DeratingProfile>(['desktop', 'strict', 'automotive']);
function normProfile(raw?: string | null): DeratingProfile {
  return raw && VALID_PROFILES.has(raw as DeratingProfile) ? (raw as DeratingProfile) : 'desktop';
}

function isPathWithinDir(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function normVerdict(raw?: string | null): Verdict {
  const u = String(raw ?? '').toUpperCase();
  if (u === 'PASS' || u === 'FAIL' || u === 'INCONCLUSIVE' || u === 'ERROR') return u;
  return 'INCONCLUSIVE';
}

function workspaceFabToGateResult(
  fab?: WorkspaceFabSignOffSummary | null,
  rawGateOverride?: FabGateStatus,
): FabSignOffGateResult {
  const profile = normProfile(fab?.profile);
  if (!fab) {
    return {
      passed: true, gateStatus: 'PASS', profile, profileConfig: DERATING_PROFILES[profile],
      jlcFreeProtoEligible: false, inferredCopperLayers: null, slotHoleCount: 0,
      dnpDesignators: [], dnpLeakedInPnp: [], nonOrthogonalRotations: [], polarizedRotationDrifts: [],
      checklist: [], humanSignOffItems: [], findings: [], summary: 'Fab Sign-Off Gate not run.',
    };
  }
  const hasHardError =
    (fab.dnpLeakedInPnp?.length ?? 0) > 0 || fab.findings.some((f) => f.severity === 'error');
  const hasSignOffAnomaly =
    (fab.slotHoleCount ?? 0) > 0 ||
    (fab.nonOrthogonalCount ?? 0) > 0 ||
    (fab.polarizedDriftCount ?? 0) > 0 ||
    fab.checklist.some((c) => c.status === 'SIGN_OFF');
  let rawGate: FabGateStatus = hasHardError
    ? 'FAIL'
    : rawGateOverride === 'FAIL' || rawGateOverride === 'NEEDS_SIGN_OFF' || rawGateOverride === 'PASS'
      ? rawGateOverride
      : fab.gateStatus === 'PASS' || fab.gateStatus === 'NEEDS_SIGN_OFF' || fab.gateStatus === 'FAIL'
        ? fab.gateStatus
        : fab.passed
          ? 'PASS'
          : 'NEEDS_SIGN_OFF';
  if (rawGate === 'PASS' && hasSignOffAnomaly) {
    rawGate = 'NEEDS_SIGN_OFF';
  }
  return {
    passed: rawGate === 'PASS',
    gateStatus: rawGate,
    profile,
    profileConfig: DERATING_PROFILES[profile],
    jlcFreeProtoEligible: Boolean(fab.jlcFreeProtoEligible),
    inferredCopperLayers: null,
    slotHoleCount: fab.slotHoleCount ?? 0,
    dnpDesignators: [...(fab.dnpDesignators ?? [])],
    dnpLeakedInPnp: [...(fab.dnpLeakedInPnp ?? [])],
    nonOrthogonalRotations: [],
    polarizedRotationDrifts: [],
    checklist: fab.checklist.map((c) => ({
      item: c.item,
      status: c.status === 'PASS' || c.status === 'WARN' || c.status === 'FAIL' || c.status === 'SIGN_OFF' ? c.status : 'WARN',
      detail: c.detail,
    })),
    humanSignOffItems: fab.humanSignOffItems.map((h) => ({ ...h, designators: [...h.designators] })),
    findings: fab.findings.map((f) => ({
      severity: f.severity === 'error' || f.severity === 'warn' || f.severity === 'info' ? f.severity : 'warn',
      code: f.code,
      message: f.message,
      ...(f.location ? { location: f.location } : {}),
    })),
    summary: fab.summary ?? `Fab Sign-Off Gate ${rawGate} (${profile}).`,
  };
}

async function resolveWorkspacePhysicalGate(
  ws: BoardWorkspaceRecord,
  profileOverride?: DeratingProfile,
): Promise<{
  physicalGateStatus: PhysicalGateStatus;
  physicalBlockingReasons: string[];
  mechanicalFit?: MechanicalFitResult;
  postLayoutParasitics?: PostLayoutPowerDropResult;
}> {
  const la = ws.latestAudit;
  const effProfile = profileOverride ?? normProfile(la?.fabSignOff?.profile);
  const needsLiveEval =
    Boolean(ws.eprj3Path) &&
    (!la?.mechanicalFit ||
      (profileOverride !== undefined && !isProfileAtLeastAsStrict(la.mechanicalFit.profile, profileOverride)));

  let mechanicalFit = la?.mechanicalFit;
  let postLayoutParasitics = la?.postLayoutParasitics;
  if (needsLiveEval) {
    const epcb2Text = await loadFirstEpcb2InProject(ws.eprj3Path);
    if (epcb2Text) {
      try {
        const pcb = parseEpcb2Geometry(epcb2Text);
        const stackup = parseEpcb2StackupSummary(epcb2Text);
        mechanicalFit = evaluateMechanicalFit({ pcb, profile: effProfile });
        postLayoutParasitics = postLayoutParasitics ?? evaluatePostRoutePowerDrop({ pcb, stackup });
      } catch {
        // fallback to cached audit fields
      }
    }
  }
  const phys = derivePhysicalGate({
    mechanicalFit,
    postLayoutParasitics,
    returnPathAudit: la?.returnPathAudit,
    returnPathStatus: la?.returnPathStatus,
    physicalGateStatus: la?.physicalGateStatus,
    physicalBlockingReasons: la?.physicalBlockingReasons,
    artifactWriteErrors: la?.artifactWriteErrors,
  });
  return {
    physicalGateStatus: phys.physicalGateStatus,
    physicalBlockingReasons: phys.physicalBlockingReasons,
    mechanicalFit,
    postLayoutParasitics,
  };
}

function buildAuditSummaryFromWorkspace(
  ws: BoardWorkspaceRecord,
  certPath?: string,
  physOverride?: {
    physicalGateStatus: PhysicalGateStatus;
    physicalBlockingReasons: string[];
    mechanicalFit?: MechanicalFitResult;
    postLayoutParasitics?: PostLayoutPowerDropResult;
  },
): AuditSummaryRecord | undefined {
  const la = ws.latestAudit;
  if (!la) return undefined;
  const fabGate = la.fabSignOff ? workspaceFabToGateResult(la.fabSignOff, la.signOffEvaluation?.rawGateStatus) : null;
  const physStatus = physOverride?.physicalGateStatus ?? la.physicalGateStatus;
  const physReasons = physOverride?.physicalBlockingReasons ?? la.physicalBlockingReasons;
  const physError = physStatus === 'ERROR';
  const physBlocked = physStatus === 'FAIL' || physStatus === 'NEEDS_SIGN_OFF';
  const fiveLayerVerdict = normVerdict(
    la.fiveLayerVerdict ??
      (la.verdict === 'FAIL' && la.failingLayers.length === 0 && ((fabGate && !fabGate.passed) || physBlocked)
        ? 'PASS'
        : la.verdict),
  );
  const mechFit = physOverride?.mechanicalFit ?? la.mechanicalFit;
  const postPi = physOverride?.postLayoutParasitics ?? la.postLayoutParasitics;
  return {
    schemaVersion: 'eda-bench.audit-summary/v1',
    runId: `ws-${ws.id}`,
    timestamp: la.ranAt,
    projectName: ws.name,
    sourceProjectPath: ws.relPath ?? ws.name,
    cliVersion: 'studio',
    verdict: physError ? 'ERROR' : normVerdict(la.verdict),
    fiveLayerVerdict,
    fabGateStatus: fabGate ? fabGate.gateStatus : 'NOT_RUN',
    ...(physStatus ? { physicalGateStatus: physStatus } : {}),
    ...(physReasons?.length ? { physicalBlockingReasons: physReasons } : {}),
    ...(la.returnPathStatus ? { returnPathStatus: la.returnPathStatus } : {}),
    ...(la.artifactWriteErrors?.length ? { artifactWriteErrors: la.artifactWriteErrors } : {}),
    ...(la.waveformAvailable !== undefined ? { waveformAvailable: la.waveformAvailable } : {}),
    ...(la.autoSimEngine ? { autoSimEngine: la.autoSimEngine } : {}),
    ...(la.autoSimInfraError !== undefined ? { autoSimInfraError: la.autoSimInfraError } : {}),
    ...(la.autoSimCleanupWarning ? { autoSimCleanupWarning: la.autoSimCleanupWarning } : {}),
    score: la.score,
    failureMode: 'NONE',
    totalDurationMs: 0,
    componentCount: la.componentCount,
    netCount: la.netCount,
    danglingNetCount: 0,
    missingLcscCount: 0,
    drcErrors: 0,
    overlaps: 0,
    ledgerVerified: la.ledgerVerified,
    ledgerEventCount: 0,
    ledgerRootHash: 'GENESIS',
    certificateHtmlPath: certPath ?? '',
    reportJsonPath: '',
    reproCommand: '',
    ...(la.boardFingerprint ? { boardFingerprint: la.boardFingerprint } : {}),
    ...(la.signOffEvaluation ? { signOffEvaluation: la.signOffEvaluation } : {}),
    ...(mechFit ? { mechanicalFit: mechFit } : {}),
    ...(postPi ? { postLayoutParasitics: postPi } : {}),
    ...(la.returnPathAudit ? { returnPathAudit: la.returnPathAudit } : {}),
    fabSignOff: fabGate
      ? {
          profile: fabGate.profile,
          passed: fabGate.passed,
          gateStatus: fabGate.gateStatus,
          jlcFreeProtoEligible: fabGate.jlcFreeProtoEligible,
          slotHoleCount: fabGate.slotHoleCount,
          dnpDesignators: fabGate.dnpDesignators,
          dnpLeakedInPnp: fabGate.dnpLeakedInPnp,
          nonOrthogonalCount: la.fabSignOff?.nonOrthogonalCount ?? 0,
          polarizedDriftCount: la.fabSignOff?.polarizedDriftCount ?? 0,
          nonOrthogonalRotations: fabGate.nonOrthogonalRotations,
          polarizedRotationDrifts: fabGate.polarizedRotationDrifts,
          findings: fabGate.findings,
          humanSignOffItems: fabGate.humanSignOffItems,
          checklist: fabGate.checklist,
          summary: fabGate.summary,
        }
      : null,
  };
}

async function resolveWorkspaceArtifactPaths(runsDir: string, ws: BoardWorkspaceRecord): Promise<{
  artDir?: string; gerberZipPath?: string; bomCsvPath?: string; pnpCsvPath?: string;
  netlistPath?: string; certificateHtmlPath?: string;
}> {
  const candidateDirs: string[] = [];
  if (ws.latestAudit?.artifactDirRel) {
    const abs = path.resolve(runsDir, ws.latestAudit.artifactDirRel);
    if (abs.startsWith(path.resolve(runsDir) + path.sep)) candidateDirs.push(abs);
  }
  const certUrl = ws.latestAudit?.certificateUrl || ws.truth.certificateUrl || '';
  if (certUrl.startsWith('/runs/')) {
    const certAbs = path.resolve(runsDir, certUrl.slice('/runs/'.length));
    if (certAbs.startsWith(path.resolve(runsDir) + path.sep)) {
      candidateDirs.push(path.join(path.dirname(certAbs), 'artifacts'));
      candidateDirs.push(path.dirname(certAbs));
    }
  }
  candidateDirs.push(path.join(path.resolve(runsDir), 'studio-workspaces', 'artifacts', ws.id));

  const pickFirst = async (names: string[]): Promise<string | undefined> => {
    for (const dir of candidateDirs) {
      for (const name of names) {
        const full = path.join(dir, name);
        if (await fileExists(full)) return full;
      }
    }
    return undefined;
  };
  return {
    artDir: candidateDirs[0],
    gerberZipPath: await pickFirst(['gerber.zip']),
    bomCsvPath: await pickFirst(['bom.csv', 'jlcpcb-bom.csv']),
    pnpCsvPath: await pickFirst(['pick-and-place.csv', 'pnp.csv', 'jlcpcb-pnp.csv']),
    netlistPath: await pickFirst(['netlist.enet']),
    certificateHtmlPath: await pickFirst(['audit-certificate.html']),
  };
}

async function loadFirstEpcb2InProject(eprj3Path?: string): Promise<string | null> {
  if (!eprj3Path) return null;
  const projectDir = eprj3Path.toLowerCase().endsWith('.eprj3') ? path.dirname(eprj3Path) : eprj3Path;
  for (const dir of [path.join(projectDir, 'pcb'), projectDir]) {
    try {
      const entries = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith('.epcb2')).sort();
      if (entries.length > 0) return await readFile(path.join(dir, entries[0]!), 'utf8');
    } catch {
      // try next dir
    }
  }
  return null;
}

function parseStudioBomCsvText(text: string): BomRow[] {
  const clean = text.replace(/^\uFEFF/, '');
  const nl = clean.indexOf('\n');
  const head = nl >= 0 ? clean.slice(0, nl) : clean;
  const norm = !/supplier part/i.test(head) && /lcsc part\s*#/i.test(head)
    ? `${head.replace(/lcsc part\s*#/i, 'Supplier Part')}${nl >= 0 ? clean.slice(nl) : ''}`
    : clean;
  return parseBomCsv(norm);
}

async function computeWorkspaceIntelligence(runsDir: string, ws: BoardWorkspaceRecord): Promise<{
  autoBoardAudit: AutoBoardAuditResult;
  bomOptimization: BomOptimizationReport | null;
  mechanicalFit: MechanicalFitResult;
  postLayoutParasitics: PostLayoutPowerDropResult;
  fixPlan: DeterministicFixPlan;
}> {
  const la = ws.latestAudit;
  const profile = normProfile(la?.fabSignOff?.profile);
  const arts = await resolveWorkspaceArtifactPaths(runsDir, ws);

  let netlist: ParsedNetlist | null = null;
  if (arts.netlistPath) {
    try { netlist = parseJlcNetlist(await readFile(arts.netlistPath, 'utf8')); } catch { netlist = null; }
  }
  let bom: BomRow[] | null = null;
  if (arts.bomCsvPath) {
    try { bom = parseStudioBomCsvText(await readFile(arts.bomCsvPath, 'utf8')); } catch { bom = null; }
  } else if (ws.truth.bom.length > 0 && !netlist) {
    bom = ws.truth.bom.map((b) => ({
      designators: [b.designator], quantity: 1, comment: b.value, value: b.value,
      footprint: b.footprint, manufacturerPart: b.value, supplierPart: b.lcscCode ?? '',
    }));
  }
  let pcb: ParsedPcbGeometry | null = null;
  let stackup: PcbStackupSummary | null = null;
  if (!la?.autoBoardAudit || !la?.mechanicalFit || !la?.postLayoutParasitics) {
    const epcb2Text = await loadFirstEpcb2InProject(ws.eprj3Path);
    if (epcb2Text) {
      try { pcb = parseEpcb2Geometry(epcb2Text); stackup = parseEpcb2StackupSummary(epcb2Text); } catch { pcb = null; }
    }
  }

  const autoBoardAudit = la?.autoBoardAudit ?? evaluateAutoBoardRules({ netlist, pcb, stackup, profile });
  const bomOptimization = la?.bomOptimization ?? (netlist || bom ? optimizeBomForJlcpcb({ netlist, bom }) : null);
  const mechanicalFit = la?.mechanicalFit ?? evaluateMechanicalFit({ pcb, netlist, profile });
  const postLayoutParasitics = la?.postLayoutParasitics ?? evaluatePostRoutePowerDrop({ pcb, stackup });
  let fixPlan = la?.fixPlan;
  if (!fixPlan) {
    const findings: FixPlanFindingInput[] = [];
    for (const l of la?.layers ?? []) {
      for (const f of l.findings ?? []) {
        findings.push({
          layer: l.layer,
          severity: f.severity === 'error' || f.severity === 'warn' || f.severity === 'warning' || f.severity === 'info' ? f.severity : 'warn',
          code: f.code, message: f.message, ...(f.location ? { location: f.location } : {}),
        });
      }
    }
    for (const f of la?.fabSignOff?.findings ?? []) {
      findings.push({
        severity: f.severity === 'error' || f.severity === 'warn' || f.severity === 'warning' || f.severity === 'info' ? f.severity : 'warn',
        code: f.code, message: f.message, ...(f.location ? { location: f.location } : {}),
      });
    }
    for (const f of autoBoardAudit.findings) {
      findings.push({
        severity: f.severity, code: f.code, message: f.message,
        ...(f.location ? { location: f.location } : {}), ...(f.designator ? { designator: f.designator } : {}),
        ...(f.net ? { net: f.net } : {}), ...(f.measuredMm !== undefined ? { measuredMm: f.measuredMm } : {}),
        ...(f.limitMm !== undefined ? { limitMm: f.limitMm } : {}), ...(f.xMm !== undefined ? { xMm: f.xMm } : {}),
        ...(f.yMm !== undefined ? { yMm: f.yMm } : {}),
      });
    }
    for (let i = 0; i < mechanicalFit.findings.length; i++) {
      const f = mechanicalFit.findings[i]!;
      const item = mechanicalFit.items[i];
      findings.push({
        layer: 'MECHANICAL_FIT',
        severity: f.severity,
        code: f.code,
        message: f.message,
        ...(f.location ? { location: f.location } : {}),
        ...(item?.designator ? { designator: item.designator } : {}),
        ...(item?.measuredMm !== undefined ? { measuredMm: item.measuredMm } : {}),
        ...(item?.limitMm !== undefined ? { limitMm: item.limitMm } : {}),
      });
    }
    for (const f of postLayoutParasitics.findings) {
      findings.push({
        layer: 'POST_LAYOUT_PI',
        severity: f.severity,
        code: f.code,
        message: f.message,
        ...(f.location ? { location: f.location, net: f.location } : {}),
      });
    }
    fixPlan = buildDeterministicFixPlan({
      findings,
      profile,
      dnpLeakedInPnp: la?.fabSignOff?.dnpLeakedInPnp,
      humanSignOffItems: la?.fabSignOff?.humanSignOffItems,
      bomSubstitutions: bomOptimization?.basicSubstitutions.map((s) => ({
        designators: s.designators, fromLcsc: s.fromLcscCode ?? undefined, toLcsc: s.candidate.lcsc,
        footprint: s.packageFamily, value: s.candidate.valueLabel, estimatedSavingsUsd: s.estimatedFeederFeeSavingsUsd, reason: s.rationale,
      })),
      consolidations: bomOptimization?.consolidations.map((c) => ({
        designators: [...c.keepDesignators, ...c.absorbedDesignators], targetLcsc: c.keepLcscCode ?? undefined,
        value: c.valueLabel, footprint: c.packageFamily, uniquePartsSaved: c.eliminatedUniqueParts,
        estimatedSavingsUsd: c.estimatedFeederFeeSavingsUsd, reason: c.rationale,
      })),
    });
  }
  return { autoBoardAudit, bomOptimization, mechanicalFit, postLayoutParasitics, fixPlan };
}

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
    const profile = parsed.success ? parsed.data.profile : undefined;

    const job = deps.jobBus.create('audit', 'ws-design');
    void (async () => {
      try {
        const outDir = path.join(deps.runsDir, `studio-${job.id}`);
        await mkdir(outDir, { recursive: true });
        deps.jobBus.emit(job, 'stage', {
          step: 'TRUTH_EXTRACT',
          message: `[${ws.name}] 创建隔离沙箱，执行五层验证并抽取全板真值 (PCB=${includePcb}, LCSC=${verifyLcsc})...`,
        });

        const auditReq = {
          projectPath: ws.eprj3Path!,
          outDir,
          runId: job.id,
          includePcb,
          verifyLcsc,
          profile,
          signOffStorePath: getWorkspaceSignOffStorePath(deps.runsDir, ws),
          driver: deps.driver,
          catalogClient: deps.catalogClient,
          cliVersionOverride: deps.cliVersionOverride,
        };
        const resAudit = deps.auditProjectFn
          ? await deps.auditProjectFn(auditReq)
          : await auditProject({ ...auditReq });
        for (const l of resAudit.report.layers) {
          deps.jobBus.emit(job, 'stage', { step: l.layer, verdict: l.verdict, message: l.summary });
        }

        const artDir = path.join(outDir, 'artifacts');
        const extractedBom = await extractBoardTruthBomFromArtifacts(artDir);
        const topSvg = (await fileExists(path.join(artDir, 'pcb-top.svg'))) ? toRunUrl(path.join(artDir, 'pcb-top.svg')) : ws.truth.topSvgUrl;
        const botSvg = (await fileExists(path.join(artDir, 'pcb-bottom.svg'))) ? toRunUrl(path.join(artDir, 'pcb-bottom.svg')) : ws.truth.bottomSvgUrl;
        const auditExtras = {
          ...extractOptionalAuditExtras(resAudit),
          ...extractOptionalAuditExtras(resAudit.summary),
        };
        const effectiveWaveformAvailable = resAudit.summary.waveformAvailable ?? auditExtras.waveformAvailable;
        const effectiveAutoSimInfraError = resAudit.summary.autoSimInfraError ?? auditExtras.autoSimInfraError;
        const defaultWavePath = path.join(artDir, 'waveform.svg');
        const hintedWavePath = resAudit.report.artifacts.waveformSvgPath;
        let currentWavePath: string | undefined;
        if (hintedWavePath && isPathWithinDir(outDir, hintedWavePath) && (await fileExists(hintedWavePath))) {
          currentWavePath = path.resolve(hintedWavePath);
        } else if (await fileExists(defaultWavePath)) {
          currentWavePath = defaultWavePath;
        }
        const waveSelection = resolveStudioWaveformSelection({
          waveformAvailable: effectiveWaveformAvailable,
          autoSimInfraError: effectiveAutoSimInfraError,
          currentFileExists: Boolean(currentWavePath),
          currentFileUrl: currentWavePath ? toRunUrl(currentWavePath) : undefined,
          priorUrl: ws.truth.waveformSvgUrl,
          keepPriorOnLegacyMiss: false,
        });
        const waveSvg = waveSelection.url;
        const mirrorCleanupWarning = waveSelection.shouldClearMirror
          ? await clearWorkspaceWaveformMirror(deps.runsDir, ws.id)
          : undefined;
        const mergedCleanupWarning = mergeCleanupWarnings(
          resAudit.summary.autoSimCleanupWarning ?? auditExtras.autoSimCleanupWarning,
          mirrorCleanupWarning,
        );
        const certUrl = toRunUrl(resAudit.summary.certificateHtmlPath);

        const lcscRaw = (await fileExists(path.join(artDir, 'lcsc-truth.json')))
          ? (JSON.parse(await readFile(path.join(artDir, 'lcsc-truth.json'), 'utf8').catch(() => 'null')) as Record<string, unknown> | null)
          : null;

        const now = new Date().toISOString();
        let boardFingerprint = auditExtras.boardFingerprint;
        if (!boardFingerprint && ws.eprj3Path) {
          try { boardFingerprint = (await computeBoardFingerprintFromDir(ws.eprj3Path)).fingerprint; } catch { boardFingerprint = undefined; }
        }
        let signOffEvaluation = auditExtras.signOffEvaluation;
        if (!signOffEvaluation && auditExtras.fabSignOff && boardFingerprint) {
          const storePath = getWorkspaceSignOffStorePath(deps.runsDir, ws);
          const ledger = await loadSignOffLedger(storePath);
          signOffEvaluation = evaluateSignOffAgainstFabGate(workspaceFabToGateResult(auditExtras.fabSignOff), ledger.acks, {
            boardFingerprint, ledgerValid: ledger.valid, ledgerError: ledger.error,
          });
        }
        const latestAuditPayload: NonNullable<BoardWorkspaceRecord['latestAudit']> = {
          verdict: resAudit.summary.verdict,
          fiveLayerVerdict: resAudit.summary.fiveLayerVerdict,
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
          boardFingerprint,
          signOffEvaluation,
          autoBoardAudit: auditExtras.autoBoardAudit,
          bomOptimization: auditExtras.bomOptimization,
          mechanicalFit: auditExtras.mechanicalFit,
          postLayoutParasitics: auditExtras.postLayoutParasitics,
          returnPathAudit: auditExtras.returnPathAudit,
          returnPathStatus: auditExtras.returnPathStatus,
          physicalGateStatus: auditExtras.physicalGateStatus,
          physicalBlockingReasons: auditExtras.physicalBlockingReasons,
          artifactWriteErrors: auditExtras.artifactWriteErrors,
          waveformAvailable: effectiveWaveformAvailable,
          autoSimEngine: resAudit.summary.autoSimEngine ?? auditExtras.autoSimEngine,
          autoSimInfraError: effectiveAutoSimInfraError,
          autoSimCleanupWarning: mergedCleanupWarning,
          fixPlan: auditExtras.fixPlan,
          artifactDirRel: path.relative(deps.runsDir, artDir).split(path.sep).join('/'),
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

  // v1.2: Live Sign-Off Ledger Status, Board Fingerprint & PCBA Release Eligibility
  app.get('/api/workspaces/:id/signoff', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const storePath = getWorkspaceSignOffStorePath(deps.runsDir, ws);
    let boardFingerprint = ws.latestAudit?.boardFingerprint ?? '';
    let boardFileCount = 0;
    if (ws.eprj3Path) {
      try {
        const fpRes = await computeBoardFingerprintFromDir(ws.eprj3Path);
        boardFingerprint = fpRes.fingerprint;
        boardFileCount = fpRes.fileCount;
      } catch {
        // fallback to cached fingerprint
      }
    }
    const [ledger, ledgerVer, arts, phys] = await Promise.all([
      loadSignOffLedger(storePath),
      verifySignOffLedger(storePath),
      resolveWorkspaceArtifactPaths(deps.runsDir, ws),
      resolveWorkspacePhysicalGate(ws),
    ]);
    const fabGate = workspaceFabToGateResult(
      ws.latestAudit?.fabSignOff,
      ws.latestAudit?.signOffEvaluation?.rawGateStatus,
    );
    const signOffEvaluation = evaluateSignOffAgainstFabGate(fabGate, ledger.acks, {
      boardFingerprint,
      ledgerValid: ledger.valid,
      ledgerError: ledger.error,
    });
    const physBlocked = phys.physicalGateStatus === 'FAIL' || phys.physicalGateStatus === 'NEEDS_SIGN_OFF';
    const judgeVerdict: Verdict = ws.latestAudit
      ? normVerdict(
          ws.latestAudit.fiveLayerVerdict ??
            (ws.latestAudit.verdict === 'FAIL' && ws.latestAudit.failingLayers.length === 0 && (!fabGate.passed || physBlocked)
              ? 'PASS'
              : ws.latestAudit.verdict),
        )
      : 'INCONCLUSIVE';
    const baseEligibility = evaluatePcbaReleaseGate({
      judgeVerdict,
      signOff: signOffEvaluation,
      hasGerber: Boolean(arts.gerberZipPath),
      hasBom: Boolean(arts.bomCsvPath),
      hasPnp: Boolean(arts.pnpCsvPath),
      physicalGateStatus: phys.physicalGateStatus,
      physicalBlockingReasons: phys.physicalBlockingReasons,
    });
    const auditStale = Boolean(
      ws.latestAudit?.boardFingerprint && boardFingerprint && ws.latestAudit.boardFingerprint !== boardFingerprint,
    );
    const pcbaReleaseEligibility = auditStale
      ? {
          allowed: false,
          status:
            baseEligibility.status === 'BLOCKED_ERROR'
              ? 'BLOCKED_ERROR'
              : baseEligibility.status === 'BLOCKED_INCONCLUSIVE'
                ? 'BLOCKED_INCONCLUSIVE'
                : baseEligibility.status === 'NEEDS_SIGN_OFF'
                  ? 'NEEDS_SIGN_OFF'
                  : 'BLOCKED_FAIL',
          blockingReasons: [
            ...baseEligibility.blockingReasons,
            `Board files changed since last audit (${ws.latestAudit?.boardFingerprint?.slice(0, 12)} -> ${boardFingerprint.slice(0, 12)}); re-run design verification before release.`,
          ],
        }
      : baseEligibility;
    const wsView: BoardWorkspaceRecord = ws.latestAudit
      ? {
          ...ws,
          latestAudit: {
            ...ws.latestAudit,
            boardFingerprint,
            signOffEvaluation,
            physicalGateStatus: phys.physicalGateStatus,
            physicalBlockingReasons: phys.physicalBlockingReasons,
            ...(phys.mechanicalFit ? { mechanicalFit: phys.mechanicalFit } : {}),
            ...(phys.postLayoutParasitics ? { postLayoutParasitics: phys.postLayoutParasitics } : {}),
          },
        }
      : ws;
    return c.json(
      {
        ok: true,
        workspaceId: ws.id,
        boardFingerprint,
        boardFileCount,
        physicalGateStatus: phys.physicalGateStatus,
        physicalBlockingReasons: phys.physicalBlockingReasons,
        ledgerVerification: {
          valid: ledgerVer.valid,
          entryCount: ledgerVer.entryCount,
          headHash: ledgerVer.headHash,
          ...(ledgerVer.brokenAtLine !== undefined ? { brokenAtLine: ledgerVer.brokenAtLine } : {}),
          ...(ledgerVer.error ? { error: ledgerVer.error } : {}),
        },
        signOffEvaluation,
        pcbaReleaseEligibility,
        scorecard: computeWorkspaceScorecard(wsView),
      },
      200,
      { 'cache-control': 'no-store' },
    );
  });

  // v1.2: Append Hash-Bound Human Sign-Off Ack (rejects blank 400, hard FAIL 409, tampered ledger 500)
  app.post('/api/workspaces/:id/signoff', async (c) => {
    await deps.listWorkspacesFn();
    const wsId = c.req.param('id');
    const ws = await loadWorkspace(deps.runsDir, wsId);
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const parsed = SignOffAckBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }

    const fabGate = workspaceFabToGateResult(
      ws.latestAudit?.fabSignOff,
      ws.latestAudit?.signOffEvaluation?.rawGateStatus,
    );
    if (fabGate.gateStatus === 'FAIL' || fabGate.dnpLeakedInPnp.length > 0) {
      return c.json(
        {
          ok: false,
          code: 'SIGNOFF_HARD_FAIL_BLOCKED',
          error: '制板门禁存在硬阻断错误（FAIL），禁止通过人工签核豁免，请先修复问题后复测。',
        },
        409,
      );
    }

    let boardFingerprint = ws.latestAudit?.boardFingerprint ?? '';
    let boardFileCount = 0;
    if (ws.eprj3Path) {
      try {
        const fpRes = await computeBoardFingerprintFromDir(ws.eprj3Path);
        boardFingerprint = fpRes.fingerprint;
        boardFileCount = fpRes.fileCount;
      } catch (err) {
        return c.json({ ok: false, error: `计算板卡指纹失败：${err instanceof Error ? err.message : String(err)}` }, 400);
      }
    }
    if (!boardFingerprint) {
      return c.json({ ok: false, error: '无法获取当前板卡 SHA-256 指纹，请先关联或验证 .eprj3 工程。' }, 400);
    }

    const storePath = getWorkspaceSignOffStorePath(deps.runsDir, ws);
    const preCheck = await verifySignOffLedger(storePath);
    if (!preCheck.valid) {
      return c.json(
        {
          ok: false,
          code: 'SIGNOFF_TAMPERED',
          error: `签核账本完整性校验失败（已遭篡改或损坏）：${preCheck.error ?? 'invalid chain'}`,
          ledgerVerification: {
            valid: preCheck.valid,
            entryCount: preCheck.entryCount,
            headHash: preCheck.headHash,
            brokenAtLine: preCheck.brokenAtLine,
            error: preCheck.error,
          },
        },
        500,
      );
    }

    const ackProfile: DeratingProfile = parsed.data.profile ?? fabGate.profile;
    const entry = await appendSignOffAck(storePath, {
      itemId: parsed.data.itemId,
      boardFingerprint,
      profile: ackProfile,
      signedBy: parsed.data.signedBy,
      rationale: parsed.data.rationale,
    });
    const [ledger, ledgerVer, arts, phys] = await Promise.all([
      loadSignOffLedger(storePath),
      verifySignOffLedger(storePath),
      resolveWorkspaceArtifactPaths(deps.runsDir, ws),
      resolveWorkspacePhysicalGate(ws, ackProfile),
    ]);
    const signOffEvaluation: SignOffEvaluationResult = evaluateSignOffAgainstFabGate(fabGate, ledger.acks, {
      boardFingerprint,
      ledgerValid: ledger.valid,
      ledgerError: ledger.error,
    });
    const updated =
      (await updateWorkspaceAtomic(deps.runsDir, wsId, (fresh) => {
        if (fresh.latestAudit) {
          if (!fresh.latestAudit.boardFingerprint) fresh.latestAudit.boardFingerprint = boardFingerprint;
          fresh.latestAudit.signOffEvaluation = signOffEvaluation;
          fresh.latestAudit.physicalGateStatus = phys.physicalGateStatus;
          fresh.latestAudit.physicalBlockingReasons = phys.physicalBlockingReasons;
          if (phys.mechanicalFit) fresh.latestAudit.mechanicalFit = phys.mechanicalFit;
          if (phys.postLayoutParasitics) fresh.latestAudit.postLayoutParasitics = phys.postLayoutParasitics;
        }
      })) ?? ws;
    const physBlocked = phys.physicalGateStatus === 'FAIL' || phys.physicalGateStatus === 'NEEDS_SIGN_OFF';
    const judgeVerdict: Verdict = updated.latestAudit
      ? normVerdict(
          updated.latestAudit.fiveLayerVerdict ??
            (updated.latestAudit.verdict === 'FAIL' && updated.latestAudit.failingLayers.length === 0 && (!fabGate.passed || physBlocked)
              ? 'PASS'
              : updated.latestAudit.verdict),
        )
      : 'INCONCLUSIVE';
    const baseEligibility = evaluatePcbaReleaseGate({
      judgeVerdict,
      signOff: signOffEvaluation,
      hasGerber: Boolean(arts.gerberZipPath),
      hasBom: Boolean(arts.bomCsvPath),
      hasPnp: Boolean(arts.pnpCsvPath),
      physicalGateStatus: phys.physicalGateStatus,
      physicalBlockingReasons: phys.physicalBlockingReasons,
    });
    const auditFp = updated.latestAudit?.boardFingerprint;
    const auditStale = Boolean(auditFp && boardFingerprint && auditFp !== boardFingerprint);
    const pcbaReleaseEligibility = auditStale
      ? {
          allowed: false,
          status:
            baseEligibility.status === 'BLOCKED_ERROR'
              ? 'BLOCKED_ERROR'
              : baseEligibility.status === 'BLOCKED_INCONCLUSIVE'
                ? 'BLOCKED_INCONCLUSIVE'
                : baseEligibility.status === 'NEEDS_SIGN_OFF'
                  ? 'NEEDS_SIGN_OFF'
                  : 'BLOCKED_FAIL',
          blockingReasons: [
            ...baseEligibility.blockingReasons,
            `Board files changed since last audit (${auditFp?.slice(0, 12)} -> ${boardFingerprint.slice(0, 12)}); re-run design verification before release.`,
          ],
        }
      : baseEligibility;
    return c.json(
      {
        ok: true,
        entry,
        boardFingerprint,
        boardFileCount,
        physicalGateStatus: phys.physicalGateStatus,
        physicalBlockingReasons: phys.physicalBlockingReasons,
        ledgerVerification: {
          valid: ledgerVer.valid,
          entryCount: ledgerVer.entryCount,
          headHash: ledgerVer.headHash,
        },
        signOffEvaluation,
        pcbaReleaseEligibility,
        workspace: updated,
        scorecard: computeWorkspaceScorecard(updated),
      },
      201,
      { 'cache-control': 'no-store' },
    );
  });

  // v1.2: Export Cryptographically Verified PCBA Release Pack (.zip)
  app.post('/api/workspaces/:id/export-pcba-pack', async (c) => {
    await deps.listWorkspacesFn();
    const wsId = c.req.param('id');
    const ws = await loadWorkspace(deps.runsDir, wsId);
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    if (!ws.eprj3Path) {
      return c.json(
        {
          ok: false,
          status: 'BLOCKED_FAIL',
          code: 'PCBA_PACK_BLOCKED',
          error: '该工作区无 .eprj3 工程源码，无法导出已验签 PCBA 投板包。',
          blockingReasons: ['Missing .eprj3 project source'],
        },
        409,
      );
    }
    const parsedBody = ExportPcbaPackBodySchema.safeParse(await c.req.json().catch(() => ({})));
    const reqProfile = parsedBody.success ? parsedBody.data.profile : undefined;
    const arts = await resolveWorkspaceArtifactPaths(deps.runsDir, ws);
    const storePath = getWorkspaceSignOffStorePath(deps.runsDir, ws);
    const safeSlug = ws.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || ws.id;
    const outZipPath = path.join(deps.runsDir, 'studio-workspaces', 'artifacts', ws.id, `${safeSlug}-pcba-release.zip`);

    try {
      const phys = await resolveWorkspacePhysicalGate(ws, reqProfile);
      const packRes = await exportVerifiedPcbaPack({
        projectPath: ws.eprj3Path,
        outZipPath,
        signOffStorePath: storePath,
        profile: reqProfile,
        auditResult: buildAuditSummaryFromWorkspace(ws, arts.certificateHtmlPath, phys),
        gerberZipPath: arts.gerberZipPath,
        bomCsvPath: arts.bomCsvPath,
        pnpCsvPath: arts.pnpCsvPath,
        certificateHtmlPath: arts.certificateHtmlPath,
        includePcb: Boolean(ws.hasPcb),
        driver: deps.driver,
      });

      await updateWorkspaceAtomic(deps.runsDir, wsId, (fresh) => {
        if (fresh.latestAudit) {
          if (!fresh.latestAudit.boardFingerprint) fresh.latestAudit.boardFingerprint = packRes.boardFingerprint;
          fresh.latestAudit.signOffEvaluation = packRes.signOff;
          fresh.latestAudit.physicalGateStatus = phys.physicalGateStatus;
          fresh.latestAudit.physicalBlockingReasons = phys.physicalBlockingReasons;
          if (phys.mechanicalFit) fresh.latestAudit.mechanicalFit = phys.mechanicalFit;
          if (phys.postLayoutParasitics) fresh.latestAudit.postLayoutParasitics = phys.postLayoutParasitics;
        }
      });

      if (!packRes.allowed || !packRes.outZipPath) {
        const httpStatus = packRes.status === 'BLOCKED_ERROR' ? 500 : 409;
        const zhReason =
          packRes.status === 'BLOCKED_ERROR'
            ? '签核账本损坏或环境异常（ERROR），已阻断 PCBA 投板包导出。'
            : packRes.status === 'BLOCKED_INCONCLUSIVE'
              ? '验证证据不完整（INCONCLUSIVE），已阻断 PCBA 投板包导出。'
              : packRes.status === 'NEEDS_SIGN_OFF'
                ? '仍有待人工签核或物理净空待确认项（或改板后旧签核已失效），请完成确认后再导出。'
                : '存在硬阻断项（含物理装配/电气闭环失败）或缺失制造文件（Gerber/BOM/PnP），已阻断 PCBA 投板包导出。';
        return c.json(
          {
            ok: false,
            status: packRes.status,
            code: 'PCBA_PACK_BLOCKED',
            error: zhReason,
            boardFingerprint: packRes.boardFingerprint,
            physicalGateStatus: phys.physicalGateStatus,
            blockingReasons: packRes.blockingReasons,
            signOff: packRes.signOff,
            releaseGate: packRes.releaseGate,
          },
          httpStatus,
          { 'cache-control': 'no-store' },
        );
      }

      const zipBuf = await readFile(packRes.outZipPath);
      return new Response(zipBuf, {
        status: 200,
        headers: {
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${safeSlug}-pcba-release.zip"`,
          'x-board-fingerprint': packRes.boardFingerprint,
          'x-pcba-pack-sha256': packRes.zipSha256 ?? '',
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      return c.json(
        { ok: false, status: 'BLOCKED_ERROR', code: 'PCBA_PACK_BLOCKED', error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  // v1.2: Deterministic Board Intelligence (Auto-Board EMC/PI + BOM Optimizer + Physics Fix Planner)
  app.get('/api/workspaces/:id/intelligence', async (c) => {
    await deps.listWorkspacesFn();
    const ws = await loadWorkspace(deps.runsDir, c.req.param('id'));
    if (!ws) return c.json({ ok: false, error: 'Workspace not found.' }, 404);
    const intel = await computeWorkspaceIntelligence(deps.runsDir, ws);
    return c.json(
      { ok: true, workspaceId: ws.id, ...intel },
      200,
      { 'cache-control': 'no-store' },
    );
  });
}
