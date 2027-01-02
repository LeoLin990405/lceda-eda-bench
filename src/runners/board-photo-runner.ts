import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  mergeMultiTileVisionAnalyses,
  normalizeSilkscreenQuery,
  type BoardVisionAnalysis,
  type BoardVisionMode,
} from '../core/board-vision.js';
import {
  computeUnifiedBoardScorecard,
  formatExpectedBomForVisionPrompt,
  reconcileBomWithVision,
  REFERENCE_BOARD_CONTRACTS,
  type BoardTruthComponent,
  type BomReconciliationReport,
  type UnifiedBoardScorecard,
} from '../core/bom-reconcile.js';
import type { AutoBoardAuditResult } from '../core/auto-board-rules.js';
import type { BomOptimizationReport } from '../core/bom-optimizer.js';
import { evaluateDecisionsAgainstNetlist } from '../core/decision-guard.js';
import type { DeratingProfile } from '../core/fab-verify.js';
import type { DeterministicFixPlan } from '../core/fix-planner.js';
import type { MechanicalFitResult, PhysicalGateStatus } from '../core/mechanical-fit.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type {
  PostLayoutPowerDropResult,
  ReturnPathCheckSpec,
  ReturnPathEvaluationResult,
} from '../core/post-layout-parasitics.js';
import {
  resolveUnifiedReleaseOutcome,
  type SignOffEvaluationResult,
  type UnifiedBoardReleaseStatus,
} from '../core/signoff-ack.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { EdaDriverPort, LcscCatalogPort } from '../core/types.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';
import { loadDecisionLedger } from '../ledger/decision-store.js';
import { EventLedger } from '../ledger/hash-ledger.js';
import {
  inspectBoardImagesWithVlm,
  type VisionImageInput,
  type VisionInspectResponse,
} from '../providers/vision-inspector.js';
import {
  auditProject,
  type AuditFabGateStatus,
  type AuditFabSignOffSummary,
  type AuditPowerTreeSummary,
} from './project-auditor.js';

export interface SilkscreenLcscMatch {
  silkscreenMarking: string;
  searchQuery: string;
  matches: LcscCatalogPart[];
}

export interface BoardPhotoInspectionResult {
  runId: string;
  mode: BoardVisionMode;
  vendorId: string;
  model: string;
  durationMs: number;
  ok: boolean;
  parseWarning?: string;
  analysis: BoardVisionAnalysis;
  lcscMatches: SilkscreenLcscMatch[];
  inputTokens: number;
  outputTokens: number;
  reportJsonPath: string;
  ledgerPath: string;
}

export interface RunBoardPhotoOptions {
  runId: string;
  outDir: string;
  mode: BoardVisionMode;
  vendorId: string;
  modelOverride?: string;
  images: VisionImageInput[];
  boardLabel?: string;
  regionLabel?: string;
  expectedBomSummary?: string;
  lookupLcsc?: boolean;
  vlmInspector?: (req: Parameters<typeof inspectBoardImagesWithVlm>[0]) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
}

/**
 * End-to-end real-board optical inspection runner:
 * 1. Sends DSLR photo (or lossless ROI crop + optional CAD reference) to VLM via Vercel AI SDK v7;
 * 2. Cross-queries every readable IC silkscreen against live JLCPCB/LCSC stock & pricing;
 * 3. Writes SHA-256 tamper-evident EventLedger + vision-report.json.
 */
export async function runBoardPhotoInspection(opts: RunBoardPhotoOptions): Promise<BoardPhotoInspectionResult> {
  await mkdir(opts.outDir, { recursive: true });
  const ledgerPath = path.join(opts.outDir, 'events.jsonl');
  const ledger = new EventLedger(opts.runId, ledgerPath);
  await ledger.record('RUN_START', {
    stage: 'VISION_START',
    mode: opts.mode,
    vendorId: opts.vendorId,
    boardLabel: opts.boardLabel ?? '',
    regionLabel: opts.regionLabel ?? 'full-board',
    imageCount: opts.images.length,
  });

  const inspector = opts.vlmInspector ?? inspectBoardImagesWithVlm;
  const reportJsonPath = path.join(opts.outDir, 'vision-report.json');
  let vlmRes: VisionInspectResponse;
  try {
    vlmRes = await inspector({
      vendorId: opts.vendorId,
      modelOverride: opts.modelOverride,
      mode: opts.mode,
      images: opts.images,
      boardLabel: opts.boardLabel,
      regionLabel: opts.regionLabel,
      expectedBomSummary: opts.expectedBomSummary,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errPayload: BoardPhotoInspectionResult = {
      runId: opts.runId,
      mode: opts.mode,
      vendorId: opts.vendorId,
      model: opts.modelOverride ?? '',
      durationMs: 0,
      ok: false,
      parseWarning: errMsg,
      analysis: {
        boardIdentityGuess: '',
        estimatedComplexity: '',
        detectedComponents: [],
        suspectedDefects: [],
        powerAndInterfaces: [],
        overallNotes: `VLM provider error: ${errMsg}`,
      },
      lcscMatches: [],
      inputTokens: 0,
      outputTokens: 0,
      reportJsonPath,
      ledgerPath,
    };
    await writeFile(reportJsonPath, `${JSON.stringify(errPayload, null, 2)}\n`, 'utf8').catch(() => {});
    await ledger
      .record('RUN_ERROR', {
        stage: 'VISION_VLM_ERROR',
        vendorId: opts.vendorId,
        model: opts.modelOverride ?? '',
        error: errMsg,
        reportJsonPath,
      })
      .catch(() => {});
    throw err;
  }

  await ledger.record('LAYER_COMPLETE', {
    stage: 'VISION_VLM_DONE',
    ok: vlmRes.ok,
    parseWarning: vlmRes.parseWarning ?? null,
    vendorId: vlmRes.vendorId,
    model: vlmRes.model,
    durationMs: vlmRes.durationMs,
    componentsDetected: vlmRes.analysis.detectedComponents.length,
    defectsSuspected: vlmRes.analysis.suspectedDefects.length,
  });

  const lcscMatches: SilkscreenLcscMatch[] = [];
  if (opts.lookupLcsc !== false && vlmRes.analysis.detectedComponents.length > 0) {
    const client = new LcscCatalogClient();
    const searchFn = opts.lcscSearchFn ?? ((q: string) => client.searchByKeyword(q, 3));
    const seenQueries = new Set<string>();
    for (const comp of vlmRes.analysis.detectedComponents.slice(0, 12)) {
      const q = normalizeSilkscreenQuery(comp.silkscreenMarking);
      if (!q || q.length < 4 || seenQueries.has(q.toUpperCase())) continue;
      seenQueries.add(q.toUpperCase());
      const matches = await searchFn(q).catch(() => []);
      lcscMatches.push({
        silkscreenMarking: comp.silkscreenMarking,
        searchQuery: q,
        matches,
      });
    }
    await ledger.record('LAYER_COMPLETE', {
      stage: 'VISION_LCSC_MATCHED',
      queriesCount: lcscMatches.length,
      matchedCount: lcscMatches.filter((m) => m.matches.length > 0).length,
    });
  }

  const payload: BoardPhotoInspectionResult = {
    runId: opts.runId,
    mode: opts.mode,
    vendorId: vlmRes.vendorId,
    model: vlmRes.model,
    durationMs: vlmRes.durationMs,
    ok: vlmRes.ok,
    parseWarning: vlmRes.parseWarning,
    analysis: vlmRes.analysis,
    lcscMatches,
    inputTokens: vlmRes.inputTokens,
    outputTokens: vlmRes.outputTokens,
    reportJsonPath,
    ledgerPath,
  };
  await writeFile(reportJsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await ledger.record('RUN_COMPLETE', {
    reportJsonPath,
    ok: vlmRes.ok,
    parseWarning: vlmRes.parseWarning ?? null,
  });
  return payload;
}

export interface MultiTileInput {
  tileId: string;
  normBox: [number, number, number, number];
  bytes: Buffer;
  mediaType: string;
}

export interface MultiTileInspectionOptions {
  runId: string;
  outDir: string;
  vendorId: string;
  modelOverride?: string;
  boardLabel: string;
  expectedBom: BoardTruthComponent[];
  tiles: MultiTileInput[];
  lookupLcsc?: boolean;
  onTileProgress?: (idx: number, total: number, tileId: string) => void;
  vlmInspector?: (req: Parameters<typeof inspectBoardImagesWithVlm>[0]) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
}

/**
 * Multi-tile overlapping DSLR board scanner: inspects each 1:1 high-res tile with VLM,
 * deduplicates overlapping border detections via `mergeMultiTileVisionAnalyses()`,
 * queries live LCSC stock/pricing, and reconciles every IC against the board's real BOM.
 */
export async function runMultiTileBoardInspection(opts: MultiTileInspectionOptions): Promise<{
  visionResult: BoardPhotoInspectionResult;
  reconciliation: BomReconciliationReport;
}> {
  await mkdir(opts.outDir, { recursive: true });
  const ledgerPath = path.join(opts.outDir, 'events.jsonl');
  const ledger = new EventLedger(opts.runId, ledgerPath);
  await ledger.record('RUN_START', {
    stage: 'MULTI_TILE_VISION_START',
    boardLabel: opts.boardLabel,
    vendorId: opts.vendorId,
    tileCount: opts.tiles.length,
    expectedBomCount: opts.expectedBom.length,
  });

  const inspector = opts.vlmInspector ?? inspectBoardImagesWithVlm;
  const expectedBomSummary = formatExpectedBomForVisionPrompt(opts.expectedBom);
  const tileAnalyses: Array<{ tileId: string; tileNormBox: [number, number, number, number]; analysis: BoardVisionAnalysis }> = [];
  const reportJsonPath = path.join(opts.outDir, 'vision-multi-tile-report.json');
  let totalDurationMs = 0;
  let totalIn = 0;
  let totalOut = 0;
  let resolvedModel = opts.modelOverride ?? '';
  let resolvedVendor = opts.vendorId;
  let allTilesOk = true;
  const tileWarnings: string[] = [];

  for (let i = 0; i < opts.tiles.length; i++) {
    const t = opts.tiles[i]!;
    opts.onTileProgress?.(i + 1, opts.tiles.length, t.tileId);
    let res: VisionInspectResponse;
    try {
      res = await inspector({
        vendorId: opts.vendorId,
        modelOverride: opts.modelOverride,
        mode: 'inventory_silkscreen',
        images: [{ bytes: t.bytes, mediaType: t.mediaType, label: `${opts.boardLabel} 高清分块 ${t.tileId}` }],
        boardLabel: opts.boardLabel,
        regionLabel: `Tile ${t.tileId} (${i + 1}/${opts.tiles.length})`,
        expectedBomSummary: expectedBomSummary || undefined,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const errMerged = mergeMultiTileVisionAnalyses(tileAnalyses);
      const errReconcile = reconcileBomWithVision(opts.expectedBom, errMerged, []);
      const errVision: BoardPhotoInspectionResult = {
        runId: opts.runId,
        mode: 'inventory_silkscreen',
        vendorId: resolvedVendor,
        model: resolvedModel,
        durationMs: totalDurationMs,
        ok: false,
        parseWarning: `[${t.tileId}] ${errMsg}`,
        analysis: errMerged,
        lcscMatches: [],
        inputTokens: totalIn,
        outputTokens: totalOut,
        reportJsonPath,
        ledgerPath,
      };
      await writeFile(reportJsonPath, `${JSON.stringify({ visionResult: errVision, reconciliation: errReconcile }, null, 2)}\n`, 'utf8').catch(() => {});
      await ledger
        .record('RUN_ERROR', {
          stage: `TILE_${t.tileId}`,
          error: errMsg,
          reportJsonPath,
        })
        .catch(() => {});
      throw err;
    }
    totalDurationMs += res.durationMs;
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;
    resolvedModel = res.model;
    resolvedVendor = res.vendorId;
    const tileWarn = res.parseWarning?.trim() || (!res.ok ? 'Tile vision parse failed' : undefined);
    if (!res.ok || tileWarn) {
      allTilesOk = false;
      tileWarnings.push(`[${t.tileId}] ${tileWarn ?? 'Tile vision parse failed'}`);
    }
    tileAnalyses.push({ tileId: t.tileId, tileNormBox: t.normBox, analysis: res.analysis });
    await ledger.record('LAYER_COMPLETE', {
      stage: `TILE_${t.tileId}`,
      ok: res.ok && !tileWarn,
      parseWarning: tileWarn ?? null,
      detected: res.analysis.detectedComponents.length,
      defects: res.analysis.suspectedDefects.length,
    });
  }

  const mergedAnalysis = mergeMultiTileVisionAnalyses(tileAnalyses);
  const lcscMatches: SilkscreenLcscMatch[] = [];
  if (opts.lookupLcsc !== false && mergedAnalysis.detectedComponents.length > 0) {
    const client = new LcscCatalogClient();
    const searchFn = opts.lcscSearchFn ?? ((q: string) => client.searchByKeyword(q, 3));
    const seen = new Set<string>();
    for (const comp of mergedAnalysis.detectedComponents.slice(0, 18)) {
      const q = normalizeSilkscreenQuery(comp.silkscreenMarking);
      if (!q || q.length < 4 || seen.has(q.toUpperCase())) continue;
      seen.add(q.toUpperCase());
      const matches = await searchFn(q).catch(() => []);
      lcscMatches.push({ silkscreenMarking: comp.silkscreenMarking, searchQuery: q, matches });
    }
  }

  const reconciliation = reconcileBomWithVision(opts.expectedBom, mergedAnalysis, lcscMatches);
  const aggregatedWarning = tileWarnings.length > 0 ? tileWarnings.join('; ') : undefined;
  const visionResult: BoardPhotoInspectionResult = {
    runId: opts.runId,
    mode: 'inventory_silkscreen',
    vendorId: resolvedVendor,
    model: resolvedModel,
    durationMs: totalDurationMs,
    ok: allTilesOk,
    ...(aggregatedWarning ? { parseWarning: aggregatedWarning } : {}),
    analysis: mergedAnalysis,
    lcscMatches,
    inputTokens: totalIn,
    outputTokens: totalOut,
    reportJsonPath,
    ledgerPath,
  };
  await writeFile(reportJsonPath, `${JSON.stringify({ visionResult, reconciliation }, null, 2)}\n`, 'utf8');
  await ledger.record('RUN_COMPLETE', {
    reportJsonPath,
    ok: allTilesOk,
    parseWarning: aggregatedWarning ?? null,
    matched: reconciliation.matchedCount,
    totalExpected: reconciliation.totalExpected,
  });
  return { visionResult, reconciliation };
}

export function resolveReferenceContractById(idOrSlug: string): (typeof REFERENCE_BOARD_CONTRACTS)[number] | undefined {
  const clean = idOrSlug.trim().toLowerCase();
  return REFERENCE_BOARD_CONTRACTS.find(
    (c) =>
      c.id.toLowerCase() === clean ||
      c.id.toLowerCase().replace(/^ws-ref-/, '') === clean ||
      c.name.toLowerCase().includes(clean),
  );
}

export interface VerifyBoardUnifiedResult {
  boardName: string;
  expectedBom: BoardTruthComponent[];
  reconciliation?: BomReconciliationReport;
  scorecard: UnifiedBoardScorecard;
  scorecardPath: string;
  fixPromptPath: string;
  powerTree?: AuditPowerTreeSummary;
  fabSignOff?: AuditFabSignOffSummary;
  boardFingerprint?: string;
  signOffEvaluation?: SignOffEvaluationResult;
  autoBoardAudit?: AutoBoardAuditResult;
  bomOptimization?: BomOptimizationReport;
  mechanicalFit?: MechanicalFitResult;
  postLayoutParasitics?: PostLayoutPowerDropResult;
  returnPathAudit?: ReturnPathEvaluationResult;
  physicalGateStatus?: PhysicalGateStatus;
  physicalBlockingReasons?: string[];
  artifactWriteErrors?: string[];
  fixPlan?: DeterministicFixPlan;
  releaseStatus?: UnifiedBoardReleaseStatus;
  designAuditDetail?: {
    resolvedProjectPath: string;
    verdict: string;
    fiveLayerVerdict?: string;
    fabGateStatus?: AuditFabGateStatus;
    physicalGateStatus?: PhysicalGateStatus;
    physicalBlockingReasons?: string[];
    artifactWriteErrors?: string[];
    returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
    autoSimEngine?: string;
    autoSimInfraError?: boolean;
    waveformAvailable?: boolean;
    autoSimCleanupWarning?: string;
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
    decisionCheck?: { blocked: boolean; activeRules: number; violationMessages: string[] };
    powerTree?: AuditPowerTreeSummary;
    fabSignOff?: AuditFabSignOffSummary;
    boardFingerprint?: string;
    signOffEvaluation?: SignOffEvaluationResult;
    autoBoardAudit?: AutoBoardAuditResult;
    bomOptimization?: BomOptimizationReport;
    mechanicalFit?: MechanicalFitResult;
    postLayoutParasitics?: PostLayoutPowerDropResult;
    returnPathAudit?: ReturnPathEvaluationResult;
    fixPlan?: DeterministicFixPlan;
  };
}

/**
 * Unified CLI/MCP single-command board verification pipeline (`eda-bench verify-board`):
 * Design Audit (L1-L5) + Live LCSC Truth + memfw Decision Guard + optional DSLR Photo Reconciliation
 * -> writes `unified-scorecard.json` and `agent-fix-prompt.md`.
 */
export async function verifyBoardUnified(opts: {
  projectPath?: string;
  contractId?: string;
  photoPath?: string;
  vendorId?: string;
  modelOverride?: string;
  includePcb?: boolean;
  verifyLcsc?: boolean;
  profile?: DeratingProfile;
  decisionsStorePath?: string;
  signOffStorePath?: string;
  returnPathChecks?: ReturnPathCheckSpec[];
  outDir: string;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  vlmInspector?: (req: Parameters<typeof inspectBoardImagesWithVlm>[0]) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
}): Promise<VerifyBoardUnifiedResult> {
  const fileExists = async (p: string): Promise<boolean> => {
    try {
      await access(p);
      return true;
    } catch {
      return false;
    }
  };
  await mkdir(opts.outDir, { recursive: true });
  let boardName = 'Custom Board';
  let kind: 'eprj3' | 'real_board_contract' = 'real_board_contract';
  let expectedBom: BoardTruthComponent[] = [];
  let designAuditSummary: Parameters<typeof computeUnifiedBoardScorecard>[0]['designAudit'];
  let lcscSummary: Parameters<typeof computeUnifiedBoardScorecard>[0]['lcscTruth'];
  let decisionSummary: Parameters<typeof computeUnifiedBoardScorecard>[0]['decisionCheck'];
  let powerTree: AuditPowerTreeSummary | undefined;
  let fabSignOff: AuditFabSignOffSummary | undefined;
  let fabGateStatus: AuditFabGateStatus | undefined;
  let boardFingerprint: string | undefined;
  let signOffEvaluation: SignOffEvaluationResult | undefined;
  let autoBoardAudit: AutoBoardAuditResult | undefined;
  let bomOptimization: BomOptimizationReport | undefined;
  let mechanicalFit: MechanicalFitResult | undefined;
  let postLayoutParasitics: PostLayoutPowerDropResult | undefined;
  let returnPathAudit: ReturnPathEvaluationResult | undefined;
  let physicalGateStatus: PhysicalGateStatus | undefined;
  let physicalBlockingReasons: string[] | undefined;
  let artifactWriteErrors: string[] | undefined;
  let fixPlan: DeterministicFixPlan | undefined;
  let designAuditDetail: VerifyBoardUnifiedResult['designAuditDetail'];

  if (opts.projectPath) {
    kind = 'eprj3';
    boardName = path.basename(opts.projectPath).replace(/\.eprj3$/i, '');
    const auditRes = await auditProject({
      projectPath: opts.projectPath,
      outDir: path.join(opts.outDir, 'design-audit'),
      includePcb: opts.includePcb,
      verifyLcsc: opts.verifyLcsc,
      profile: opts.profile,
      signOffStorePath: opts.signOffStorePath,
      returnPathChecks: opts.returnPathChecks,
      driver: opts.driver,
      catalogClient: opts.catalogClient,
    });
    powerTree = auditRes.powerTree ?? undefined;
    fabSignOff = auditRes.fabSignOff ?? undefined;
    fabGateStatus = auditRes.summary.fabGateStatus;
    boardFingerprint = auditRes.summary.boardFingerprint;
    signOffEvaluation = auditRes.summary.signOffEvaluation;
    autoBoardAudit = auditRes.summary.autoBoardAudit;
    bomOptimization = auditRes.summary.bomOptimization;
    mechanicalFit = auditRes.mechanicalFit ?? undefined;
    postLayoutParasitics = auditRes.postLayoutParasitics ?? undefined;
    returnPathAudit = auditRes.returnPathAudit ?? undefined;
    physicalGateStatus = auditRes.summary.physicalGateStatus;
    physicalBlockingReasons = auditRes.summary.physicalBlockingReasons;
    artifactWriteErrors = auditRes.summary.artifactWriteErrors;
    fixPlan = auditRes.summary.fixPlan;
    designAuditSummary = {
      verdict: auditRes.summary.verdict,
      score: auditRes.summary.score,
      componentCount: auditRes.summary.componentCount,
      netCount: auditRes.summary.netCount,
      ledgerVerified: auditRes.summary.ledgerVerified,
      failingLayers: auditRes.report.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer),
    };
    const artDir = path.join(opts.outDir, 'design-audit', 'artifacts');
    const netText = await readFile(path.join(artDir, 'netlist.enet'), 'utf8').catch(() => '');
    if (netText) {
      const parsedNet = parseJlcNetlist(netText);
      expectedBom = [...parsedNet.componentsByDesignator.values()].map((c) => ({
        designator: c.designator,
        value: c.value || c.deviceName || c.manufacturerPart || '-',
        footprint: c.footprintName || '-',
        lcscCode: c.supplierPart || undefined,
        expectedMarkings: [c.manufacturerPart, c.deviceName, c.value].filter((x): x is string => Boolean(x && x.length >= 2)),
      }));
      if (opts.decisionsStorePath) {
        const snap = await loadDecisionLedger(opts.decisionsStorePath);
        const gate = evaluateDecisionsAgainstNetlist(snap.activeDecisions, parsedNet);
        decisionSummary = {
          blocked: !gate.allowed,
          activeRules: snap.activeDecisions.length,
          violationMessages: gate.violations.map((v) => `${v.decisionId} (${v.targetId}): ${v.message}`),
        };
      }
    }
    const lcscRaw = JSON.parse(await readFile(path.join(artDir, 'lcsc-truth.json'), 'utf8').catch(() => 'null')) as Record<string, unknown> | null;
    if (lcscRaw) {
      const rows = Array.isArray(lcscRaw.rows) ? lcscRaw.rows : [];
      lcscSummary = {
        verifiedCount: Number(lcscRaw.verifiedCount ?? 0),
        totalWithLcsc: rows.length || Number(lcscRaw.verifiedCount ?? 0),
        outOfStockCount: Number(lcscRaw.outOfStockCount ?? 0),
        notFoundCount: Number(lcscRaw.notFoundCount ?? 0),
        packageMismatchCount: Number(lcscRaw.packageMismatchCount ?? 0),
        estimatedBoardBomUsd: Number(lcscRaw.estimatedUnitBomUsd ?? 0),
      };
    }
    const topCandidate = path.join(artDir, 'pcb-top.svg');
    const botCandidate = path.join(artDir, 'pcb-bottom.svg');
    const waveCandidate = auditRes.report.artifacts.waveformSvgPath ?? path.join(artDir, 'waveform.svg');
    const hasFreshWaveform = Boolean(auditRes.summary.waveformAvailable || auditRes.report.artifacts.waveformSvgPath);
    designAuditDetail = {
      resolvedProjectPath: path.resolve(opts.projectPath),
      verdict: auditRes.summary.verdict,
      fiveLayerVerdict: auditRes.summary.fiveLayerVerdict,
      fabGateStatus: auditRes.summary.fabGateStatus,
      physicalGateStatus,
      ...(physicalBlockingReasons?.length ? { physicalBlockingReasons } : {}),
      ...(artifactWriteErrors?.length ? { artifactWriteErrors } : {}),
      ...(auditRes.summary.returnPathStatus ? { returnPathStatus: auditRes.summary.returnPathStatus } : {}),
      ...(auditRes.summary.autoSimEngine ? { autoSimEngine: auditRes.summary.autoSimEngine } : {}),
      ...(auditRes.summary.autoSimInfraError !== undefined ? { autoSimInfraError: auditRes.summary.autoSimInfraError } : {}),
      ...(auditRes.summary.waveformAvailable !== undefined ? { waveformAvailable: auditRes.summary.waveformAvailable } : {}),
      ...(auditRes.summary.autoSimCleanupWarning ? { autoSimCleanupWarning: auditRes.summary.autoSimCleanupWarning } : {}),
      score: auditRes.summary.score,
      componentCount: auditRes.summary.componentCount,
      netCount: auditRes.summary.netCount,
      ledgerVerified: auditRes.summary.ledgerVerified,
      failingLayers: designAuditSummary.failingLayers,
      layers: auditRes.report.layers.map((l) => ({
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
      certificateHtmlPath: (await fileExists(auditRes.summary.certificateHtmlPath))
        ? auditRes.summary.certificateHtmlPath
        : undefined,
      topSvgPath: (await fileExists(topCandidate)) ? topCandidate : undefined,
      bottomSvgPath: (await fileExists(botCandidate)) ? botCandidate : undefined,
      waveformSvgPath: hasFreshWaveform && (await fileExists(waveCandidate)) ? waveCandidate : undefined,
      lcscRaw,
      decisionCheck: decisionSummary,
      powerTree,
      fabSignOff,
      boardFingerprint,
      signOffEvaluation,
      autoBoardAudit,
      bomOptimization,
      mechanicalFit,
      postLayoutParasitics,
      returnPathAudit,
      fixPlan,
    };
  } else if (opts.contractId) {
    const contract = resolveReferenceContractById(opts.contractId);
    if (!contract) throw new Error(`Unknown reference board contract: ${opts.contractId}`);
    boardName = contract.name;
    expectedBom = [...contract.expectedBom];
  }

  let reconciliation: BomReconciliationReport | undefined;
  let visionError: string | undefined;
  if (opts.photoPath) {
    const photoBytes = await readFile(opts.photoPath);
    const ext = path.extname(opts.photoPath).toLowerCase();
    const mediaType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const vis = await runBoardPhotoInspection({
      runId: `verify-photo-${Date.now()}`,
      outDir: path.join(opts.outDir, 'real-board-aoi'),
      mode: 'inventory_silkscreen',
      vendorId: opts.vendorId ?? 'ollama',
      modelOverride: opts.modelOverride,
      images: [{ bytes: photoBytes, mediaType, label: `${boardName} 实板高清图` }],
      boardLabel: boardName,
      expectedBomSummary: formatExpectedBomForVisionPrompt(expectedBom) || undefined,
      lookupLcsc: opts.verifyLcsc !== false,
      vlmInspector: opts.vlmInspector,
      lcscSearchFn: opts.lcscSearchFn,
    });
    if (!vis.ok) {
      visionError = vis.parseWarning || 'Vision model response failed to parse';
    }
    reconciliation = reconcileBomWithVision(expectedBom, vis.analysis, vis.lcscMatches);
  }

  const effectiveFabGate = signOffEvaluation?.effectiveGateStatus ?? fabSignOff?.gateStatus ?? fabGateStatus;
  const effectiveFabPassed = signOffEvaluation ? signOffEvaluation.effectiveGateStatus === 'PASS' : fabSignOff?.passed;
  const scorecard = computeUnifiedBoardScorecard({
    workspaceId: opts.contractId ?? `cli-${boardName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    boardName,
    kind,
    designAudit: designAuditSummary,
    lcscTruth: lcscSummary,
    decisionCheck: decisionSummary,
    fabSignOff: fabSignOff
      ? {
          passed: Boolean(effectiveFabPassed),
          profile: fabSignOff.profile,
          dnpLeakedInPnp: fabSignOff.dnpLeakedInPnp,
          summary: signOffEvaluation?.summary ?? fabSignOff.summary,
          gateStatus: effectiveFabGate,
        }
      : undefined,
    visionError,
    realBoardReconcile: reconciliation,
  });

  const physicalError = physicalGateStatus === 'ERROR';
  const physicalBlocked = physicalGateStatus === 'FAIL' || physicalGateStatus === 'NEEDS_SIGN_OFF';
  if (physicalError) {
    const detail = physicalBlockingReasons?.join('; ') || 'physicalGateStatus=ERROR';
    scorecard.blockingIssues.unshift(`[物理闭环异常] ERROR: ${detail}`);
    scorecard.overallGate = 'INFRA_ERROR';
    scorecard.compositeScore = null;
    if (scorecard.stages[0]?.stage === 'design_audit') {
      scorecard.stages[0].status = 'ERROR';
    }
  } else if (physicalBlocked && scorecard.overallGate !== 'INFRA_ERROR') {
    const detail = physicalBlockingReasons?.join('; ') || `physicalGateStatus=${physicalGateStatus}`;
    scorecard.blockingIssues.push(`[物理闭环阻断] ${physicalGateStatus}: ${detail}`);
    if (scorecard.overallGate === 'READY' || scorecard.overallGate === 'IN_PROGRESS') {
      scorecard.overallGate = 'ACTION_REQUIRED';
    }
    if (scorecard.compositeScore !== null) {
      scorecard.compositeScore = Math.min(scorecard.compositeScore, physicalGateStatus === 'FAIL' ? 65 : 85);
    }
    if (scorecard.stages[0]?.stage === 'design_audit' && scorecard.stages[0].status === 'PASS') {
      scorecard.stages[0].status = physicalGateStatus === 'FAIL' ? 'FAIL' : 'WARN';
    }
  }

  const fiveLayerVerdict = designAuditDetail?.fiveLayerVerdict ?? designAuditDetail?.verdict;
  const otherHardFail =
    (designAuditDetail?.failingLayers.length ?? 0) > 0 ||
    Boolean(decisionSummary?.blocked) ||
    Boolean(lcscSummary && lcscSummary.notFoundCount + lcscSummary.outOfStockCount + lcscSummary.packageMismatchCount > 0) ||
    Boolean(reconciliation && (reconciliation.mismatchCount > 0 || reconciliation.suspectedDefectsCount > 0));
  const { releaseStatus } = resolveUnifiedReleaseOutcome({
    fiveLayerVerdict,
    fabGateStatus: effectiveFabGate,
    physicalGateStatus,
    hasInfraError:
      scorecard.overallGate === 'INFRA_ERROR' ||
      designAuditDetail?.verdict === 'ERROR' ||
      Boolean(artifactWriteErrors?.length),
    hasOtherHardFail: otherHardFail,
    overallReady: scorecard.overallGate === 'READY',
  });

  const scorecardPath = path.join(opts.outDir, 'unified-scorecard.json');
  const fixPromptPath = path.join(opts.outDir, 'agent-fix-prompt.md');
  await writeFile(
    scorecardPath,
    `${JSON.stringify({ boardName, expectedBom, reconciliation, scorecard, releaseStatus, powerTree, fabSignOff, boardFingerprint, signOffEvaluation, autoBoardAudit, bomOptimization, mechanicalFit, postLayoutParasitics, returnPathAudit, physicalGateStatus, physicalBlockingReasons, ...(artifactWriteErrors?.length ? { artifactWriteErrors } : {}), fixPlan }, null, 2)}\n`,
    'utf8',
  );
  await writeFile(fixPromptPath, `${scorecard.agentFixPrompt}\n`, 'utf8');

  return {
    boardName,
    expectedBom,
    reconciliation,
    scorecard,
    scorecardPath,
    fixPromptPath,
    powerTree,
    fabSignOff,
    boardFingerprint,
    signOffEvaluation,
    autoBoardAudit,
    bomOptimization,
    mechanicalFit,
    postLayoutParasitics,
    returnPathAudit,
    physicalGateStatus,
    physicalBlockingReasons,
    ...(artifactWriteErrors?.length ? { artifactWriteErrors } : {}),
    fixPlan,
    releaseStatus,
    designAuditDetail,
  };
}
