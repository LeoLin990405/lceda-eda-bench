import { access, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateTaskAgnosticHealth, type AuditHealthSummary } from '../core/audit-health.js';
import { evaluateAutoBoardRules, type AutoBoardAuditResult } from '../core/auto-board-rules.js';
import { evaluateBomDeratingAndCost } from '../core/bom-derating.js';
import { optimizeBomForJlcpcb, type BomOptimizationReport } from '../core/bom-optimizer.js';
import { decodePickAndPlaceText, parsePickAndPlaceBuffer, type PickAndPlaceAnalysis } from '../core/dfm-parser.js';
import {
  evaluateFabSignOffGate,
  type DeratingProfile,
  type FabSignOffGateResult,
} from '../core/fab-verify.js';
import {
  buildDeterministicFixPlan,
  type DeterministicFixPlan,
  type FixPlanFindingInput,
} from '../core/fix-planner.js';
import { parseGerberArchive, type GerberArchiveAnalysis } from '../core/gerber-parser.js';
import {
  extractGerberScene,
  mapFindingsToBoardMarkers,
  type BoardViolationMarker,
  type GerberScene,
} from '../core/gerber-primitives.js';
import { evaluateLcscPartTruth, normalizeLcscCode, type LcscTruthResult } from '../core/lcsc-truth.js';
import { evaluateMechanicalFit, type MechanicalFitResult, type PhysicalGateStatus } from '../core/mechanical-fit.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary, type PcbStackupSummary } from '../core/pcb-stackup.js';
import {
  evaluatePostRoutePowerDrop,
  evaluateReturnPathContinuity,
  type PostLayoutPowerDropResult,
  type ReturnPathCheckSpec,
  type ReturnPathEvaluationResult,
} from '../core/post-layout-parasitics.js';
import type { ClosureFailureDimension } from '../eval/closure-metrics.js';
import type { PowerTreeNode } from '../core/power-tree.js';
import {
  evaluateSignOffAgainstFabGate,
  resolveUnifiedReleaseOutcome,
  type SignOffEvaluationResult,
} from '../core/signoff-ack.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import { renderGerberStackupSvgs, type TracespaceStackupResult } from '../core/tracespace-render.js';
import { readZipEntries } from '../core/zip-reader.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { DualSourceLcscCatalogClient } from '../drivers/jlc-native-lib.js';
import { parseBomCsv, parseJlcNetlist, type BomRow, type ParsedNetlist } from '../core/netlist-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { EdaDriverPort, FailureMode, JudgeReport, LcscCatalogPort, Verdict } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import {
  runAutoPowerTreeAndAnalogAudit,
  type AnalogRcSimResult,
} from '../judge/powertree-sim.js';
import { buildAutoAuditEnhancements } from '../judge/sim-runner.js';
import { verifyEventLedger, type LedgerVerification } from '../ledger/hash-ledger.js';
import {
  computeBoardFingerprintFromDir,
  loadSignOffLedger,
  verifySignOffLedger,
} from '../ledger/signoff-store.js';
import { renderAuditCertificateHtml } from '../report/audit-certificate.js';

export interface AuditRcSimSummary extends AnalogRcSimResult {
  id: string;
  kind: 'low_pass' | 'high_pass';
  resistorDesignator: string;
  capacitorDesignator: string;
}

export interface AuditPowerTreeSummary {
  nodes: PowerTreeNode[];
  asciiTree: string;
  rcSimResults: AuditRcSimSummary[];
  discoveredStagesCount: number;
  engine: 'ngspice' | 'ngspice-error' | 'analytical';
  ngspiceVersion: string;
  passed: boolean;
  warnings: string[];
}

export type AuditFabGateStatus = 'PASS' | 'NEEDS_SIGN_OFF' | 'FAIL' | 'NOT_RUN';

export interface AuditFabSignOffSummary {
  profile: DeratingProfile;
  passed: boolean;
  gateStatus?: Exclude<AuditFabGateStatus, 'NOT_RUN'>;
  jlcFreeProtoEligible: boolean;
  slotHoleCount: number;
  dnpDesignators: string[];
  dnpLeakedInPnp: string[];
  nonOrthogonalCount: number;
  polarizedDriftCount: number;
  nonOrthogonalRotations: FabSignOffGateResult['nonOrthogonalRotations'];
  polarizedRotationDrifts: FabSignOffGateResult['polarizedRotationDrifts'];
  findings: FabSignOffGateResult['findings'];
  humanSignOffItems: FabSignOffGateResult['humanSignOffItems'];
  checklist: FabSignOffGateResult['checklist'];
  summary: string;
}

export interface AuditProjectOptions {
  /** Path to any .eprj3 file OR a project directory containing a single .eprj3 file */
  projectPath: string;
  outDir: string;
  runId?: string;
  /** Enable full-chain PCB DRC, sync, and Gerber/Pick&Place checks */
  includePcb?: boolean;
  /** Enable live/cached LCSC catalog truth verification during audit (v0.13.0) */
  verifyLcsc?: boolean;
  /** Optional reliability derating profile for Fab Sign-Off Gate */
  profile?: DeratingProfile;
  /** Optional path to SHA-256 hash-chained human sign-off ledger (.eda-bench/signoffs.jsonl) */
  signOffStorePath?: string;
  /** Optional explicit ground/signal return-path continuity checks for physical PCB audit */
  returnPathChecks?: ReturnPathCheckSpec[];
  /** Optional injected port for deterministic NDD testing (SPEC-03 / INV-NDD-1) */
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
}

export interface AuditSummaryRecord {
  schemaVersion: 'eda-bench.audit-summary/v1';
  runId: string;
  timestamp: string;
  projectName: string;
  sourceProjectPath: string;
  cliVersion: string;
  verdict: Verdict;
  fiveLayerVerdict?: Verdict;
  fabGateStatus?: AuditFabGateStatus;
  physicalGateStatus?: PhysicalGateStatus;
  physicalBlockingReasons?: string[];
  failureDimensions?: ClosureFailureDimension[];
  score: number;
  failureMode: FailureMode;
  totalDurationMs: number;
  componentCount: number;
  netCount: number;
  danglingNetCount: number;
  missingLcscCount: number;
  drcErrors: number;
  overlaps: number;
  ledgerVerified: boolean;
  ledgerEventCount: number;
  ledgerRootHash: string;
  certificateHtmlPath: string;
  reportJsonPath: string;
  reproCommand: string;
  powerTree?: AuditPowerTreeSummary | null;
  fabSignOff?: AuditFabSignOffSummary | null;
  boardFingerprint?: string;
  signOffEvaluation?: SignOffEvaluationResult;
  autoBoardAudit?: AutoBoardAuditResult;
  bomOptimization?: BomOptimizationReport;
  mechanicalFit?: MechanicalFitResult;
  postLayoutParasitics?: PostLayoutPowerDropResult;
  returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
  returnPathAudit?: ReturnPathEvaluationResult;
  artifactWriteErrors?: string[];
  autoSimEngine?: string;
  autoSimInfraError?: boolean;
  waveformAvailable?: boolean;
  autoSimCleanupWarning?: string;
  fixPlan?: DeterministicFixPlan;
}

export interface AuditProjectResult {
  summary: AuditSummaryRecord;
  report: JudgeReport;
  health: AuditHealthSummary | null;
  ledger: LedgerVerification;
  powerTree?: AuditPowerTreeSummary | null;
  fabSignOff?: AuditFabSignOffSummary | null;
  boardFingerprint?: string;
  signOffEvaluation?: SignOffEvaluationResult | null;
  autoBoardAudit?: AutoBoardAuditResult | null;
  bomOptimization?: BomOptimizationReport | null;
  mechanicalFit?: MechanicalFitResult | null;
  postLayoutParasitics?: PostLayoutPowerDropResult | null;
  returnPathStatus?: 'PASS' | 'FAIL' | 'ERROR' | 'SKIPPED' | 'skipped_no_return_spec';
  returnPathAudit?: ReturnPathEvaluationResult | null;
  physicalGateStatus?: PhysicalGateStatus;
  physicalBlockingReasons?: string[];
  artifactWriteErrors?: string[];
  waveformAvailable?: boolean;
  autoSimCleanupWarning?: string;
  pcbGeometry?: ParsedPcbGeometry | null;
  fixPlan?: DeterministicFixPlan | null;
}

/**
 * Computes unified evidence-gated physical closure status from mechanical fit,
 * post-layout parasitics (`solved_network` only blocks; `heuristic_estimate` stays advisory),
 * explicit return-path continuity audits, and fail-closed compute/persistence errors.
 */
export function derivePhysicalGate(input: {
  mechanicalFit?: MechanicalFitResult | null;
  postLayoutParasitics?: PostLayoutPowerDropResult | null;
  returnPathAudit?: ReturnPathEvaluationResult | null;
  returnPathStatus?: AuditSummaryRecord['returnPathStatus'];
  physicalGateStatus?: PhysicalGateStatus;
  physicalBlockingReasons?: string[];
  artifactWriteErrors?: string[];
  physicalComputeErrors?: string[];
}): {
  physicalGateStatus: PhysicalGateStatus;
  physicalBlockingReasons: string[];
  physicalFailureDimensions: Array<'fits' | 'works'>;
} {
  const reasons: string[] = [];
  const pushReason = (r: string): void => {
    const trimmed = r.trim();
    if (trimmed && !reasons.includes(trimmed)) reasons.push(trimmed);
  };
  const dims = new Set<'fits' | 'works'>();
  let anyEvaluated = false;
  let hasError =
    input.physicalGateStatus === 'ERROR' ||
    input.returnPathStatus === 'ERROR' ||
    Boolean(input.artifactWriteErrors?.length) ||
    Boolean(input.physicalComputeErrors?.length);
  let hasFail = false;
  let hasNeedsSignOff = false;
  let hasWarn = false;

  for (const err of input.physicalComputeErrors ?? []) {
    anyEvaluated = true;
    pushReason(`PHYSICAL_COMPUTE_ERROR: ${err}`);
  }
  for (const err of input.artifactWriteErrors ?? []) {
    anyEvaluated = true;
    pushReason(`PHYSICAL_ARTIFACT_WRITE_ERROR: ${err}`);
  }
  if (input.returnPathStatus === 'ERROR') {
    anyEvaluated = true;
    if (!input.physicalComputeErrors?.some((e) => e.includes('returnPath'))) {
      pushReason('Return-path continuity ERROR (returnPathStatus=ERROR).');
    }
  }

  const mf = input.mechanicalFit;
  if (mf && mf.status !== 'SKIPPED') {
    anyEvaluated = true;
    const mfError = mf.physicalGateStatus === 'ERROR';
    const mfConfirmedFail =
      mf.physicalGateStatus === 'FAIL' ||
      (mf.confirmedErrorCount ?? 0) > 0 ||
      (mf.status === 'FAIL' && mf.physicalGateStatus === undefined && (mf.unconfirmedFallbackCount ?? 0) === 0);
    const mfFallbackSignOff =
      !mfError && !mfConfirmedFail && (mf.physicalGateStatus === 'NEEDS_SIGN_OFF' || (mf.unconfirmedFallbackCount ?? 0) > 0);
    if (mfError) {
      hasError = true;
      pushReason(`Mechanical fit ERROR: ${mf.summary}`);
    } else if (mfConfirmedFail) {
      hasFail = true;
      dims.add('fits');
      const detail =
        mf.findings.filter((f) => f.severity === 'error').slice(0, 3).map((f) => `${f.code}: ${f.message}`).join('; ') ||
        mf.summary;
      pushReason(`Mechanical fit FAIL: ${detail}`);
    } else if (mfFallbackSignOff) {
      hasNeedsSignOff = true;
      dims.add('fits');
      const detail =
        mf.findings.filter((f) => f.severity === 'error').slice(0, 3).map((f) => `${f.code}: ${f.message}`).join('; ') ||
        mf.summary;
      pushReason(`Mechanical fit NEEDS_SIGN_OFF (unconfirmed 2x2mm fallback box): ${detail}`);
    } else if (mf.physicalGateStatus === 'WARN' || mf.status === 'WARN') {
      hasWarn = true;
    }
  }

  const pi = input.postLayoutParasitics;
  if (pi && pi.status !== 'SKIPPED') {
    anyEvaluated = true;
    const piConfirmedOpen =
      pi.findings.some((f) => f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT') ||
      pi.powerDropChecks.some((c) => c.openCircuitConfirmed === true);
    const piConfirmedFail =
      piConfirmedOpen ||
      (pi.status === 'FAIL' &&
        (pi.evidenceLevel === 'solved_network' ||
          pi.powerDropChecks.some((c) => c.status === 'FAIL' && c.evidenceLevel === 'solved_network')));
    if (piConfirmedFail) {
      hasFail = true;
      dims.add('works');
      const detail =
        pi.findings.filter((f) => f.severity === 'error').slice(0, 3).map((f) => `${f.code}: ${f.message}`).join('; ') ||
        pi.summary;
      pushReason(
        piConfirmedOpen
          ? `Post-layout PI FAIL (confirmed open circuit): ${detail}`
          : `Post-layout PI FAIL (solved_network): ${detail}`,
      );
    } else if (pi.status === 'WARN' || pi.status === 'FAIL') {
      hasWarn = true;
    }
  }

  const rp = input.returnPathAudit;
  if (rp && rp.status !== 'SKIPPED') {
    anyEvaluated = true;
    if (rp.status === 'FAIL') {
      hasFail = true;
      dims.add('works');
      const detail =
        rp.findings.filter((f) => f.severity === 'error').slice(0, 3).map((f) => `${f.code}: ${f.message}`).join('; ') ||
        rp.summary;
      pushReason(`Return-path continuity FAIL: ${detail}`);
    }
  }
  if (input.returnPathStatus === 'FAIL' && rp?.status !== 'FAIL') {
    anyEvaluated = true;
    hasFail = true;
    dims.add('works');
    pushReason('Return-path continuity FAIL (returnPathStatus=FAIL; detail artifact unavailable).');
  }

  if (input.physicalGateStatus === 'ERROR') {
    anyEvaluated = true;
    hasError = true;
  } else if (input.physicalGateStatus === 'FAIL') {
    anyEvaluated = true;
    hasFail = true;
  } else if (input.physicalGateStatus === 'NEEDS_SIGN_OFF') {
    anyEvaluated = true;
    hasNeedsSignOff = true;
  } else if (input.physicalGateStatus === 'WARN') {
    anyEvaluated = true;
    hasWarn = true;
  } else if (input.physicalGateStatus === 'PASS') {
    anyEvaluated = true;
  }
  for (const r of input.physicalBlockingReasons ?? []) {
    pushReason(r);
  }

  const physicalGateStatus: PhysicalGateStatus = hasError
    ? 'ERROR'
    : hasFail
      ? 'FAIL'
      : hasNeedsSignOff
        ? 'NEEDS_SIGN_OFF'
        : hasWarn
          ? 'WARN'
          : anyEvaluated
            ? 'PASS'
            : 'SKIPPED';
  return { physicalGateStatus, physicalBlockingReasons: reasons, physicalFailureDimensions: [...dims] };
}

async function resolveEprj3Target(inputPath: string): Promise<{ projectDir: string; eprj3Filename: string; eprj3Path: string }> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isDirectory()) {
    const entries = await readdir(abs);
    const matches = entries.filter((f) => f.toLowerCase().endsWith('.eprj3'));
    if (matches.length !== 1) {
      throw new Error(
        `Expected exactly 1 .eprj3 file in directory ${abs}, found ${matches.length}. Pass the explicit .eprj3 file path.`,
      );
    }
    return { projectDir: abs, eprj3Filename: matches[0]!, eprj3Path: path.join(abs, matches[0]!) };
  }
  if (!abs.toLowerCase().endsWith('.eprj3')) {
    throw new Error(`Expected a .eprj3 project file or directory, got: ${abs}`);
  }
  return { projectDir: path.dirname(abs), eprj3Filename: path.basename(abs), eprj3Path: abs };
}

function toPublicProjectPath(absPath: string, cwd = process.cwd()): string {
  const resolved = path.resolve(absPath);
  const rel = path.relative(path.resolve(cwd), resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return `<project-dir>/${path.basename(resolved)}`;
}

function toPublicOutDir(absOutDir: string, runId: string, cwd = process.cwd()): string {
  const resolved = path.resolve(absOutDir);
  const rel = path.relative(path.resolve(cwd), resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  const cleanRunId = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleanRunId.startsWith('audit-') ? `runs/${cleanRunId}` : `runs/audit-${cleanRunId}`;
}

const VALID_BOM_DES_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function hasUnbalancedCsvQuotes(text: string): boolean {
  const s = text.replace(/^\uFEFF/, '');
  const first = s.split(/\r?\n/, 1)[0] ?? '';
  if (first.includes('\t')) {
    return s.split(/\r?\n/).some((l) =>
      l.split('\t').some((c) => {
        const t = c.trim();
        return t.startsWith('"') && (t.length < 2 || !t.endsWith('"'));
      }),
    );
  }
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '"') continue;
    if (inQuotes && s[i + 1] === '"') { i++; continue; }
    inQuotes = !inQuotes;
  }
  return inQuotes;
}

function parseFlexibleBomBuffer(buf: Buffer): BomRow[] | null {
  const { text } = decodePickAndPlaceText(buf);
  if (hasUnbalancedCsvQuotes(text)) return null;
  const nl = text.indexOf('\n');
  const head = nl >= 0 ? text.slice(0, nl) : text;
  const norm =
    !/supplier part/i.test(head) && /lcsc part\s*#/i.test(head)
      ? `${head.replace(/lcsc part\s*#/i, 'Supplier Part')}${nl >= 0 ? text.slice(nl) : ''}`
      : text;
  const rows = parseBomCsv(norm).filter((r) => r.designators.some((d) => d.trim().length > 0));
  if (rows.length === 0) return null;
  if (rows.some((r) => r.designators.some((d) => !VALID_BOM_DES_RE.test(d.trim())))) return null;
  return rows;
}

function sanitizeErrorMessage(msg: string, knownRoots: string[] = []): string {
  let clean = String(msg ?? '');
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
  clean = clean.replace(/[A-Za-z]:[\\/][^\s'",;()[\]{}]+/g, '<redacted-path>');
  clean = clean.replace(/\\\\[^\s'",;()[\]{}]+/g, '<redacted-path>');
  clean = clean.replace(/(?<![A-Za-z0-9._+-])(?:\/[A-Za-z0-9._+@~-]+){2,}/g, '<redacted-path>');
  return clean.trim();
}

function formatSanitizedWriteError(relName: string, err: unknown, knownRoots: string[] = []): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as NodeJS.ErrnoException).code === 'string'
      ? (err as NodeJS.ErrnoException).code!.trim()
      : '';
  let reason = err instanceof Error ? err.message : String(err);
  if (code && reason.startsWith(`${code}:`)) reason = reason.slice(code.length + 1).trim();
  reason = reason.replace(/,\s*[a-z_]+\s+['"][^'"]+['"]\s*$/i, '').trim();
  const cleanReason = sanitizeErrorMessage(reason, knownRoots) || 'write failed';
  return code ? `${relName}: ${code} (${cleanReason})` : `${relName}: ${cleanReason}`;
}

/**
 * One-command task-agnostic hardware project auditor (`eda-bench audit`).
 * Safely copies any .eprj3 project into an isolated JLCEDA Pro sandbox (never mutating the source),
 * runs the 5-layer 4-state judge, computes structural/BOM health, verifies SHA-256 ledger,
 * and emits a portable single-file HTML Audit Certificate.
 */
export async function auditProject(opts: AuditProjectOptions): Promise<AuditProjectResult> {
  const target = await resolveEprj3Target(opts.projectPath);
  const projectName = target.eprj3Filename.replace(/\.eprj3$/i, '');
  const safeName = projectName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const runId = opts.runId ?? `audit-${safeName}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  let boardFingerprint: string | undefined;
  try {
    boardFingerprint = (await computeBoardFingerprintFromDir(target.eprj3Path)).fingerprint;
  } catch {
    boardFingerprint = undefined;
  }

  const sandbox = await createSandboxCopy(target.projectDir, target.eprj3Filename, runId);
  let report: JudgeReport;
  let sandboxEpcbText: string | null = null;
  try {
    report = await judgeProject({
      eprj3Path: sandbox.eprj3Path,
      outDir,
      runId,
      includePcb: opts.includePcb,
      driver: opts.driver,
      cliVersionOverride: opts.cliVersionOverride,
    });
    // Capture PCB source from the exact same immutable sandbox snapshot BEFORE cleanup (BUG-AUD-20)
    try {
      const sandboxFiles = await discoverEprj3Files(sandbox.eprj3Path);
      if (sandboxFiles.epcb2Files[0]) {
        sandboxEpcbText = await readFile(sandboxFiles.epcb2Files[0], 'utf8');
      }
    } catch {
      sandboxEpcbText = null;
    }
  } finally {
    await sandbox.cleanup();
  }

  const ledgerPath = path.join(outDir, 'events.jsonl');
  const ledger = await verifyEventLedger(ledgerPath);

  let pcbGeometry: ParsedPcbGeometry | null = null;
  let pcbStackup: PcbStackupSummary | null = null;
  let simStackup: PcbStackupSummary | null = null;
  if (sandboxEpcbText !== null) {
    try {
      pcbGeometry = parseEpcb2Geometry(sandboxEpcbText);
    } catch {
      pcbGeometry = null;
    }
    try {
      let liveStackup = null;
      if (opts.includePcb) {
        try {
          const rawStackup = await readFile(path.join(outDir, 'artifacts', 'stackup.json'), 'utf8');
          liveStackup = JSON.parse(rawStackup);
        } catch {
          liveStackup = null;
        }
      }
      simStackup = parseEpcb2StackupSummary(sandboxEpcbText, liveStackup);
      if (opts.includePcb) pcbStackup = simStackup;
    } catch {
      pcbStackup = null;
      simStackup = null;
    }
  }

  let health: AuditHealthSummary | null = null;
  let parsedNetlist: ParsedNetlist | null = null;
  let parsedBom: BomRow[] | null = null;
  let autoEnhancements: Awaited<ReturnType<typeof buildAutoAuditEnhancements>> | null = null;
  let lcscTruth: LcscTruthResult | null = null;
  let lcscCatalogParts: Record<string, LcscCatalogPart | null> | undefined;
  let powerTree: AuditPowerTreeSummary | null = null;
  const knownErrorRoots = [outDir, target.projectDir, process.cwd()];
  const waveformSvgPath = path.join(outDir, 'artifacts', 'waveform.svg');
  let currentWaveformSvgWritten = Boolean(report.artifacts.waveformSvgPath);
  let autoSimCleanupWarning: string | undefined;

  if (report.artifacts.netlistPath) {
    try {
      const nlText = await readFile(report.artifacts.netlistPath, 'utf8');
      parsedNetlist = parseJlcNetlist(nlText);
    } catch {
      parsedNetlist = null;
    }
  }
  if (report.artifacts.bomPath) {
    try {
      const bomBuf = await readFile(report.artifacts.bomPath);
      parsedBom = parseFlexibleBomBuffer(bomBuf);
    } catch {
      parsedBom = null;
    }
  }

  if (parsedNetlist) {
    try {
      health = evaluateTaskAgnosticHealth(parsedNetlist, parsedBom ?? undefined);
    } catch {
      health = null;
    }

    try {
      autoEnhancements = await buildAutoAuditEnhancements(parsedNetlist, undefined, pcbGeometry, simStackup);
    } catch {
      autoEnhancements = {
        derating: evaluateBomDeratingAndCost(parsedNetlist),
        waveformSvg: '',
        simEngine: 'ngspice-error',
        infraError: true,
        parasiticInjected: false,
        injectedLoopResistanceOhm: null,
        injectedLoopInductanceNh: null,
      };
    }

    if (autoEnhancements?.waveformSvg) {
      try {
        await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
        await writeFile(waveformSvgPath, autoEnhancements.waveformSvg, 'utf8');
        currentWaveformSvgWritten = true;
      } catch (err) {
        // non-fatal advisory artifact write; preserve autoEnhancements without exposing stale SVG
        if (!report.artifacts.waveformSvgPath) {
          autoSimCleanupWarning = formatSanitizedWriteError('artifacts/waveform.svg', err, knownErrorRoots);
        }
      }
    } else if (!report.artifacts.waveformSvgPath) {
      try {
        await rm(waveformSvgPath, { force: true });
      } catch (err) {
        autoSimCleanupWarning = formatSanitizedWriteError('artifacts/waveform.svg', err, knownErrorRoots);
      }
    }

    if (autoEnhancements?.derating) {
      try {
        await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
        await writeFile(
          path.join(outDir, 'artifacts', 'derating.json'),
          `${JSON.stringify(autoEnhancements.derating, null, 2)}\n`,
          'utf8',
        );
      } catch {
        // non-fatal advisory artifact write; preserve autoEnhancements & health
      }
    }

    try {
      const ptRes = await runAutoPowerTreeAndAnalogAudit(parsedNetlist);
      powerTree = {
        nodes: ptRes.powerTree.nodes,
        asciiTree: ptRes.powerTreeAscii,
        rcSimResults: ptRes.rcSimulations.map((r) => ({
          ...r,
          id: r.stage.id,
          kind: r.stage.kind,
          resistorDesignator: r.stage.resistorDesignator,
          capacitorDesignator: r.stage.capacitorDesignator,
        })),
        discoveredStagesCount: ptRes.discoveredStagesCount,
        engine: ptRes.engine,
        ngspiceVersion: ptRes.ngspiceVersion,
        passed: ptRes.passed,
        warnings: ptRes.warnings,
      };
    } catch {
      powerTree = null;
    }
    if (powerTree) {
      try {
        await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
        await writeFile(
          path.join(outDir, 'artifacts', 'power-tree.json'),
          `${JSON.stringify(powerTree, null, 2)}\n`,
          'utf8',
        );
      } catch {
        // non-fatal advisory artifact write; preserve powerTree
      }
    }

    if (opts.verifyLcsc || opts.catalogClient) {
      try {
        const codes = [...parsedNetlist.componentsByDesignator.values()]
          .map((c) => normalizeLcscCode(c.supplierPart))
          .filter((c): c is string => Boolean(c));
        const client =
          opts.catalogClient ??
          new DualSourceLcscCatalogClient({
            driver: opts.driver,
          });
        const lookup = await client.lookupParts(codes);
        lcscCatalogParts = lookup.parts;
        lcscTruth = evaluateLcscPartTruth(parsedNetlist, lookup.parts);
      } catch {
        lcscTruth = null;
      }
      if (lcscTruth) {
        try {
          await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
          await writeFile(
            path.join(outDir, 'artifacts', 'lcsc-truth.json'),
            `${JSON.stringify(lcscTruth, null, 2)}\n`,
            'utf8',
          );
        } catch {
          // non-fatal advisory artifact write; preserve lcscTruth
        }
      }
    }
  } else if (!report.artifacts.waveformSvgPath) {
    try {
      await rm(waveformSvgPath, { force: true });
    } catch (err) {
      autoSimCleanupWarning = formatSanitizedWriteError('artifacts/waveform.svg', err, knownErrorRoots);
    }
  }

  let schematicPngBase64: string | undefined;
  if (report.artifacts.schematicPngPath) {
    try {
      schematicPngBase64 = (await readFile(report.artifacts.schematicPngPath)).toString('base64');
    } catch {
      schematicPngBase64 = undefined;
    }
  }

  let gerberScene: GerberScene | null = null;
  let gerberStackup: TracespaceStackupResult | null = null;
  let boardMarkers: BoardViolationMarker[] = [];
  let parsedGerber: GerberArchiveAnalysis | null = null;
  let parsedPnp: PickAndPlaceAnalysis | null = null;
  let rawExcellonText: string | null = null;
  if (report.artifacts.gerberPath) {
    try {
      const zipBuf = await readFile(report.artifacts.gerberPath);
      const pnpBuf = report.artifacts.pickAndPlacePath
        ? await readFile(report.artifacts.pickAndPlacePath).catch(() => null)
        : null;
      try {
        parsedGerber = parseGerberArchive(zipBuf);
        const drlChunks: string[] = [];
        for (const [entryName, entry] of readZipEntries(zipBuf).entries()) {
          if (/\.(?:drl|xln|txt)$/i.test(entryName) && /drill|pth|npth|m48|g85/i.test(`${entryName}\n${entry.data.subarray(0, 256).toString('utf8')}`)) {
            drlChunks.push(entry.data.toString('utf8'));
          }
        }
        rawExcellonText = drlChunks.length > 0 ? drlChunks.join('\n') : null;
      } catch {
        parsedGerber = null;
      }
      if (pnpBuf && pnpBuf.length > 0 && !(pnpBuf[0] === 0x50 && pnpBuf[1] === 0x4b)) {
        try {
          parsedPnp = parsePickAndPlaceBuffer(pnpBuf);
        } catch {
          parsedPnp = null;
        }
      }
      gerberScene = extractGerberScene(zipBuf, pnpBuf);
      boardMarkers = mapFindingsToBoardMarkers(report, gerberScene);
      try {
        gerberStackup = renderGerberStackupSvgs(zipBuf);
        if (gerberStackup) {
          await writeFile(path.join(outDir, 'artifacts', 'pcb-top.svg'), gerberStackup.topSvg, 'utf8');
          await writeFile(path.join(outDir, 'artifacts', 'pcb-bottom.svg'), gerberStackup.bottomSvg, 'utf8');
        }
      } catch {
        gerberStackup = null;
      }
    } catch {
      gerberScene = null;
    }
  } else if (report.artifacts.pickAndPlacePath) {
    const pnpBuf = await readFile(report.artifacts.pickAndPlacePath).catch(() => null);
    if (pnpBuf && pnpBuf.length > 0 && !(pnpBuf[0] === 0x50 && pnpBuf[1] === 0x4b)) {
      try {
        parsedPnp = parsePickAndPlaceBuffer(pnpBuf);
      } catch {
        parsedPnp = null;
      }
    }
  }

  let fabSignOff: AuditFabSignOffSummary | null = null;
  let fabResRaw: FabSignOffGateResult | null = null;
  let signOffEvaluation: SignOffEvaluationResult | null = null;
  let signOffLedgerTampered = false;
  const activeProfile: DeratingProfile = opts.profile ?? 'desktop';
  const defaultSignOffPath = path.join(target.projectDir, '.eda-bench', 'signoffs.jsonl');
  const hasDefaultSignOffFile = await access(defaultSignOffPath).then(() => true, () => false);
  const resolvedSignOffStorePath = opts.signOffStorePath
    ? path.resolve(opts.signOffStorePath)
    : hasDefaultSignOffFile
      ? defaultSignOffPath
      : null;

  if (parsedNetlist || parsedGerber || parsedPnp) {
    try {
      const fabRes = evaluateFabSignOffGate({
        netlist: parsedNetlist,
        bom: parsedBom,
        pickAndPlace: parsedPnp,
        gerber: parsedGerber,
        rawExcellonText,
        profile: activeProfile,
        requireBom: Boolean(opts.includePcb),
      });
      fabResRaw = fabRes;
      const fabHasHardErr =
        fabRes.dnpLeakedInPnp.length > 0 || fabRes.findings.some((f) => f.severity === 'error');
      let derivedFabStatus: Exclude<AuditFabGateStatus, 'NOT_RUN'> =
        fabRes.gateStatus ?? (fabRes.passed ? 'PASS' : fabHasHardErr ? 'FAIL' : 'NEEDS_SIGN_OFF');
      let effectiveFabPassed = fabRes.passed;
      let effectiveSummary = fabRes.summary;

      if (resolvedSignOffStorePath) {
        const [ledgerVer, ledgerSnap] = await Promise.all([
          verifySignOffLedger(resolvedSignOffStorePath),
          loadSignOffLedger(resolvedSignOffStorePath),
        ]);
        const ledgerValid = ledgerVer.valid && ledgerSnap.valid;
        signOffEvaluation = evaluateSignOffAgainstFabGate(fabRes, ledgerValid ? ledgerSnap.acks : [], {
          boardFingerprint: boardFingerprint ?? '',
          ledgerValid,
          ledgerError: ledgerVer.error ?? ledgerSnap.error,
        });
        if (signOffEvaluation.effectiveGateStatus === 'ERROR') {
          signOffLedgerTampered = true;
          effectiveFabPassed = false;
          effectiveSummary = signOffEvaluation.summary;
        } else if (signOffEvaluation.effectiveGateStatus === 'PASS') {
          derivedFabStatus = 'PASS';
          effectiveFabPassed = true;
          effectiveSummary = signOffEvaluation.summary;
        } else if (signOffEvaluation.effectiveGateStatus === 'FAIL') {
          derivedFabStatus = 'FAIL';
          effectiveFabPassed = false;
        } else {
          derivedFabStatus = 'NEEDS_SIGN_OFF';
          effectiveFabPassed = false;
          effectiveSummary = signOffEvaluation.summary;
        }
      }

      fabSignOff = {
        profile: fabRes.profile,
        passed: effectiveFabPassed,
        gateStatus: derivedFabStatus,
        jlcFreeProtoEligible: fabRes.jlcFreeProtoEligible,
        slotHoleCount: fabRes.slotHoleCount,
        dnpDesignators: fabRes.dnpDesignators,
        dnpLeakedInPnp: fabRes.dnpLeakedInPnp,
        nonOrthogonalCount: fabRes.nonOrthogonalRotations.length,
        polarizedDriftCount: fabRes.polarizedRotationDrifts.length,
        nonOrthogonalRotations: fabRes.nonOrthogonalRotations,
        polarizedRotationDrifts: fabRes.polarizedRotationDrifts,
        findings: fabRes.findings,
        humanSignOffItems: fabRes.humanSignOffItems,
        checklist: fabRes.checklist,
        summary: effectiveSummary,
      };
      try {
        await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
        await writeFile(
          path.join(outDir, 'artifacts', 'fab-signoff.json'),
          `${JSON.stringify(fabSignOff, null, 2)}\n`,
          'utf8',
        );
      } catch {
        // non-fatal advisory artifact write; keep fabSignOff intact
      }
    } catch {
      fabSignOff = null;
    }
  } else if (resolvedSignOffStorePath) {
    const ledgerVer = await verifySignOffLedger(resolvedSignOffStorePath);
    if (!ledgerVer.valid) signOffLedgerTampered = true;
  }

  const artifactWriteErrors: string[] = [];
  const physicalComputeErrors: string[] = [];
  const persistArtifactJson = async (relName: string, payload: unknown): Promise<void> => {
    try {
      await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
      await writeFile(path.join(outDir, relName), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    } catch (err) {
      artifactWriteErrors.push(formatSanitizedWriteError(relName, err, knownErrorRoots));
    }
  };

  let autoBoardAudit: AutoBoardAuditResult | null = null;
  if (pcbGeometry && parsedNetlist) {
    try {
      autoBoardAudit = evaluateAutoBoardRules({
        netlist: parsedNetlist,
        pcb: pcbGeometry,
        stackup: pcbStackup,
        profile: activeProfile,
      });
    } catch {
      autoBoardAudit = null;
    }
    if (autoBoardAudit) {
      await persistArtifactJson('artifacts/auto-board-audit.json', autoBoardAudit);
    }
  }

  let mechanicalFit: MechanicalFitResult | null = null;
  let postLayoutParasitics: PostLayoutPowerDropResult | null = null;
  let returnPathAudit: ReturnPathEvaluationResult | null = null;
  let returnPathStatus: AuditSummaryRecord['returnPathStatus'];
  if (pcbGeometry) {
    try {
      mechanicalFit = evaluateMechanicalFit({
        pcb: pcbGeometry,
        netlist: parsedNetlist,
        profile: activeProfile,
      });
    } catch (err) {
      mechanicalFit = null;
      physicalComputeErrors.push(
        `mechanicalFit: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err), knownErrorRoots)}`,
      );
    }
    if (mechanicalFit) {
      await persistArtifactJson('artifacts/mechanical-fit.json', mechanicalFit);
    }

    try {
      postLayoutParasitics = evaluatePostRoutePowerDrop({
        pcb: pcbGeometry,
        stackup: pcbStackup,
      });
    } catch (err) {
      postLayoutParasitics = null;
      physicalComputeErrors.push(
        `postLayoutParasitics: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err), knownErrorRoots)}`,
      );
    }
    if (postLayoutParasitics) {
      await persistArtifactJson('artifacts/post-layout-parasitics.json', postLayoutParasitics);
    }

    if (opts.returnPathChecks && opts.returnPathChecks.length > 0) {
      try {
        returnPathAudit = evaluateReturnPathContinuity(pcbGeometry, opts.returnPathChecks, {
          viaLocations: pcbGeometry.vias,
        });
        returnPathStatus = returnPathAudit.status;
      } catch (err) {
        returnPathAudit = null;
        returnPathStatus = 'ERROR';
        physicalComputeErrors.push(
          `returnPathAudit: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err), knownErrorRoots)}`,
        );
      }
      if (returnPathAudit) {
        await persistArtifactJson('artifacts/return-path.json', returnPathAudit);
      }
    } else {
      const GND_RE = /^(?:GND|PGND|DGND|AGND)$/i;
      const hasGndReturnPads =
        pcbGeometry.deep.worldPads.length > 0 &&
        (Object.keys(pcbGeometry.tracksByNet).some((n) => GND_RE.test(n)) ||
          pcbGeometry.deep.pours.some((p) => GND_RE.test(p.netName)) ||
          [...(parsedNetlist?.componentsByDesignator.values() ?? [])].some((c) => c.pins.some((p) => GND_RE.test(p.net))));
      if (hasGndReturnPads) {
        returnPathStatus = 'skipped_no_return_spec';
      }
    }
  }

  let bomOptimization: BomOptimizationReport | null = null;
  if (parsedNetlist || parsedBom) {
    try {
      bomOptimization = optimizeBomForJlcpcb({
        netlist: parsedNetlist,
        bom: parsedBom,
        catalogParts: lcscCatalogParts,
      });
    } catch {
      bomOptimization = null;
    }
    if (bomOptimization) {
      await persistArtifactJson('artifacts/bom-optimization.json', bomOptimization);
    }
  }

  const fixFindings: FixPlanFindingInput[] = [];
  const seenFindingKey = new Set<string>();
  const pushFixFinding = (item: FixPlanFindingInput): void => {
    const key = `${item.code}|${item.location ?? item.designator ?? item.net ?? ''}|${item.message}`;
    if (seenFindingKey.has(key)) return;
    seenFindingKey.add(key);
    fixFindings.push(item);
  };
  for (const layer of report.layers) {
    for (const f of layer.findings) {
      pushFixFinding({ layer: layer.layer, severity: f.severity, code: f.code, message: f.message, location: f.location });
    }
  }
  for (const f of fabResRaw?.findings ?? []) {
    pushFixFinding({ layer: 'FAB_SIGN_OFF', severity: f.severity, code: f.code, message: f.message, location: f.location });
  }
  for (const f of autoBoardAudit?.findings ?? []) {
    pushFixFinding({
      layer: 'AUTO_BOARD_AUDIT',
      severity: f.severity,
      code: f.code,
      message: f.message,
      location: f.location,
      designator: f.designator,
      net: f.net,
      measuredMm: f.measuredMm,
      limitMm: f.limitMm,
      xMm: f.xMm,
      yMm: f.yMm,
    });
  }
  for (const f of bomOptimization?.findings ?? []) {
    if (f.code === 'BOM_OPT_BASIC_DROPIN' || f.code === 'BOM_OPT_CONSOLIDATE') continue;
    pushFixFinding({ layer: 'BOM_OPTIMIZER', severity: f.severity, code: f.code, message: f.message, location: f.location });
  }
  for (let i = 0; i < (mechanicalFit?.findings.length ?? 0); i++) {
    const f = mechanicalFit!.findings[i]!;
    const item = mechanicalFit!.items[i];
    pushFixFinding({
      layer: 'MECHANICAL_FIT',
      severity: f.severity,
      code: f.code,
      message: f.message,
      location: f.location,
      designator: item?.designator,
      measuredMm: item?.measuredMm,
      limitMm: item?.limitMm,
    });
  }
  for (const f of postLayoutParasitics?.findings ?? []) {
    pushFixFinding({
      layer: 'POST_LAYOUT_PI',
      severity: f.severity,
      code: f.code,
      message: f.message,
      location: f.location,
      net: f.location,
    });
  }
  for (const f of returnPathAudit?.findings ?? []) {
    pushFixFinding({
      layer: 'RETURN_PATH',
      severity: f.severity,
      code: f.code,
      message: f.message,
      location: f.location,
    });
  }
  const fixPlan: DeterministicFixPlan = buildDeterministicFixPlan({
    findings: fixFindings,
    profile: activeProfile,
    dnpLeakedInPnp: fabResRaw?.dnpLeakedInPnp,
    humanSignOffItems: signOffEvaluation ? signOffEvaluation.pendingItems : fabResRaw?.humanSignOffItems,
    bomSubstitutions: bomOptimization?.basicSubstitutions.map((s) => ({
      designators: s.designators,
      fromLcsc: s.fromLcscCode ?? undefined,
      toLcsc: s.candidate.lcsc,
      footprint: s.packageFamily,
      value: s.candidate.valueLabel,
      estimatedSavingsUsd: s.estimatedFeederFeeSavingsUsd,
      reason: s.rationale,
    })),
    consolidations: bomOptimization?.consolidations.map((c) => ({
      designators: [...c.keepDesignators, ...c.absorbedDesignators],
      targetLcsc: c.keepLcscCode ?? undefined,
      value: c.valueLabel,
      footprint: c.packageFamily,
      uniquePartsSaved: c.eliminatedUniqueParts,
      estimatedSavingsUsd: c.estimatedFeederFeeSavingsUsd,
      reason: c.rationale,
    })),
  });
  try {
    await mkdir(path.join(outDir, 'artifacts'), { recursive: true });
    await writeFile(
      path.join(outDir, 'artifacts', 'fix-plan.json'),
      `${JSON.stringify(fixPlan, null, 2)}\n`,
      'utf8',
    );
  } catch {
    // non-fatal advisory artifact
  }

  // Merge mandatory Fab Sign-Off Gate, Sign-Off Ledger & Evidence-Gated Physical Closure via canonical 5-state precedence (SPEC-02 / R3-01 / R3-05)
  const fabGateStatus: AuditFabGateStatus = fabSignOff ? (fabSignOff.gateStatus ?? (fabSignOff.passed ? 'PASS' : 'FAIL')) : 'NOT_RUN';
  const effectiveFabGateStatus = signOffLedgerTampered ? 'ERROR' : fabGateStatus;
  const { physicalGateStatus, physicalBlockingReasons, physicalFailureDimensions } = derivePhysicalGate({
    mechanicalFit,
    postLayoutParasitics,
    returnPathAudit,
    returnPathStatus,
    artifactWriteErrors,
    physicalComputeErrors,
  });
  const physicalBlocked = physicalGateStatus === 'FAIL' || physicalGateStatus === 'NEEDS_SIGN_OFF';
  const releaseOutcome = resolveUnifiedReleaseOutcome({
    fiveLayerVerdict: report.verdict,
    fabGateStatus: effectiveFabGateStatus,
    physicalGateStatus,
    hasInfraError: signOffLedgerTampered || artifactWriteErrors.length > 0 || physicalComputeErrors.length > 0,
    hasOtherHardFail: Boolean(fabSignOff && !fabSignOff.passed && fabGateStatus !== 'NEEDS_SIGN_OFF'),
  });
  const mergedVerdict: Verdict = releaseOutcome.auditVerdict;
  let mergedScore = report.score;
  if (mergedVerdict === 'FAIL') {
    if (fabSignOff && !fabSignOff.passed) {
      mergedScore = Math.min(mergedScore, fabGateStatus === 'FAIL' ? 65 : 85);
    }
    if (physicalBlocked) {
      mergedScore = Math.min(mergedScore, physicalGateStatus === 'FAIL' ? 65 : 85);
    }
  }

  // Sanitize shareable paths & repro command to never expose host absolute paths (BUG-AUD-23)
  const publicSourceProjectPath = toPublicProjectPath(target.eprj3Path);
  const publicOutDir = toPublicOutDir(outDir, runId);
  const profileFlag = opts.profile && opts.profile !== 'desktop' ? ` --profile ${opts.profile}` : '';
  const reproCommand = `node dist/cli.js audit --project "${publicSourceProjectPath}"${opts.includePcb ? ' --include-pcb' : ''}${profileFlag} --out "${publicOutDir}"`;
  const certificateHtmlPath = path.join(outDir, 'audit-certificate.html');
  const certHtml = renderAuditCertificateHtml({
    projectName,
    sourceProjectPath: publicSourceProjectPath,
    report,
    finalVerdict: mergedVerdict,
    finalScore: mergedScore,
    fabGateStatus: effectiveFabGateStatus,
    health,
    ledger,
    schematicPngBase64,
    derating: autoEnhancements?.derating ?? null,
    lcscTruth,
    waveformSvg: autoEnhancements?.waveformSvg,
    simEngine: autoEnhancements?.simEngine,
    autoSimInfraError: autoEnhancements?.infraError,
    artifactWriteErrors: artifactWriteErrors.length > 0 ? artifactWriteErrors : undefined,
    powerTree,
    fabSignOff,
    boardFingerprint: boardFingerprint ?? null,
    signOffEvaluation,
    autoBoardAudit,
    bomOptimization,
    mechanicalFit,
    postLayoutParasitics,
    fixPlan,
    gerberScene,
    gerberStackup,
    pcbStackup,
    boardMarkers,
    reproCommand,
  });
  await writeFile(certificateHtmlPath, certHtml, 'utf8');

  const l2 = report.layers.find((l) => l.layer === 'L2_CONSISTENCY_LAYOUT');
  const l3 = report.layers.find((l) => l.layer === 'L3_DRC');
  const tax = classifyFailure(report);
  const failureMode: FailureMode =
    mergedVerdict === 'ERROR'
      ? 'INFRA_ERROR'
      : mergedVerdict === 'INCONCLUSIVE'
        ? tax.primary
        : (tax.primary === 'NONE' || tax.primary === 'INCONCLUSIVE') && fabSignOff && !fabSignOff.passed
          ? 'DFM_MANUFACTURABILITY'
          : (tax.primary === 'NONE' || tax.primary === 'INCONCLUSIVE') && physicalBlocked
            ? physicalFailureDimensions.includes('fits')
              ? 'DFM_MANUFACTURABILITY'
              : 'PCB_PI_SI_VIOLATION'
            : tax.primary;
  const failureDimensions: ClosureFailureDimension[] | undefined =
    mergedVerdict !== 'PASS' && physicalFailureDimensions.length > 0
      ? [
          ...physicalFailureDimensions,
          ...((report.verdict === 'FAIL' || (fabSignOff && !fabSignOff.passed)) ? (['build'] as const) : []),
        ]
      : undefined;
  const localReportJsonPath = report.artifacts.reportJsonPath ?? path.join(outDir, 'report.json');

  const summary: AuditSummaryRecord = {
    schemaVersion: 'eda-bench.audit-summary/v1',
    runId,
    timestamp: report.timestamp,
    projectName,
    sourceProjectPath: publicSourceProjectPath,
    cliVersion: report.cliVersion,
    verdict: mergedVerdict,
    fiveLayerVerdict: report.verdict,
    fabGateStatus,
    physicalGateStatus,
    ...(physicalBlockingReasons.length > 0 ? { physicalBlockingReasons } : {}),
    ...(failureDimensions ? { failureDimensions } : {}),
    score: mergedScore,
    failureMode,
    totalDurationMs: report.totalDurationMs,
    componentCount: health?.componentCount ?? 0,
    netCount: health?.netCount ?? 0,
    danglingNetCount: health?.danglingNets.length ?? 0,
    missingLcscCount: health?.missingLcscDesignators.length ?? 0,
    drcErrors: Number(l3?.metrics.drcFatalOrError ?? 0),
    overlaps: Number(l2?.metrics.overlapCount ?? 0),
    ledgerVerified: ledger.ok,
    ledgerEventCount: ledger.eventCount,
    ledgerRootHash: ledger.headHash,
    certificateHtmlPath,
    reportJsonPath: localReportJsonPath,
    reproCommand,
    powerTree,
    fabSignOff,
    ...(boardFingerprint ? { boardFingerprint } : {}),
    ...(signOffEvaluation ? { signOffEvaluation } : {}),
    ...(autoBoardAudit ? { autoBoardAudit } : {}),
    ...(bomOptimization ? { bomOptimization } : {}),
    ...(mechanicalFit ? { mechanicalFit } : {}),
    ...(postLayoutParasitics ? { postLayoutParasitics } : {}),
    ...(returnPathStatus ? { returnPathStatus } : {}),
    ...(returnPathAudit ? { returnPathAudit } : {}),
    ...(artifactWriteErrors.length > 0 ? { artifactWriteErrors } : {}),
    ...(autoEnhancements
      ? { autoSimEngine: autoEnhancements.simEngine, autoSimInfraError: Boolean(autoEnhancements.infraError) }
      : {}),
    waveformAvailable: currentWaveformSvgWritten,
    ...(autoSimCleanupWarning ? { autoSimCleanupWarning } : {}),
    fixPlan,
  };

  // Shareable audit-summary.json uses clean relative artifact paths (no host absolute paths)
  const shareableSummary: AuditSummaryRecord = {
    ...summary,
    certificateHtmlPath: path.relative(outDir, certificateHtmlPath).split(path.sep).join('/'),
    reportJsonPath: path.relative(outDir, localReportJsonPath).split(path.sep).join('/'),
  };
  await writeFile(path.join(outDir, 'audit-summary.json'), `${JSON.stringify(shareableSummary, null, 2)}\n`, 'utf8');
  return {
    summary,
    report,
    health,
    ledger,
    powerTree,
    fabSignOff,
    boardFingerprint,
    signOffEvaluation,
    autoBoardAudit,
    bomOptimization,
    mechanicalFit,
    postLayoutParasitics,
    returnPathStatus,
    returnPathAudit,
    physicalGateStatus,
    physicalBlockingReasons,
    ...(artifactWriteErrors.length > 0 ? { artifactWriteErrors } : {}),
    waveformAvailable: currentWaveformSvgWritten,
    ...(autoSimCleanupWarning ? { autoSimCleanupWarning } : {}),
    pcbGeometry,
    fixPlan,
  };
}
