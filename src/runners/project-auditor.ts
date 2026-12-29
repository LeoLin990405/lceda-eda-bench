import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateTaskAgnosticHealth, type AuditHealthSummary } from '../core/audit-health.js';
import {
  extractGerberScene,
  mapFindingsToBoardMarkers,
  type BoardViolationMarker,
  type GerberScene,
} from '../core/gerber-primitives.js';
import { evaluateLcscPartTruth, normalizeLcscCode, type LcscTruthResult } from '../core/lcsc-truth.js';
import { parseEpcb2StackupSummary, type PcbStackupSummary } from '../core/pcb-stackup.js';
import { renderGerberStackupSvgs, type TracespaceStackupResult } from '../core/tracespace-render.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { DualSourceLcscCatalogClient } from '../drivers/jlc-native-lib.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { EdaDriverPort, FailureMode, JudgeReport, LcscCatalogPort, Verdict } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { buildAutoAuditEnhancements } from '../judge/sim-runner.js';
import { verifyEventLedger, type LedgerVerification } from '../ledger/hash-ledger.js';
import { renderAuditCertificateHtml } from '../report/audit-certificate.js';

export interface AuditProjectOptions {
  /** Path to any .eprj3 file OR a project directory containing a single .eprj3 file */
  projectPath: string;
  outDir: string;
  runId?: string;
  /** Enable full-chain PCB DRC, sync, and Gerber/Pick&Place checks */
  includePcb?: boolean;
  /** Enable live/cached LCSC catalog truth verification during audit (v0.13.0) */
  verifyLcsc?: boolean;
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
}

export interface AuditProjectResult {
  summary: AuditSummaryRecord;
  report: JudgeReport;
  health: AuditHealthSummary | null;
  ledger: LedgerVerification;
}

async function resolveEprj3Target(inputPath: string): Promise<{ projectDir: string; eprj3Filename: string; eprj3Path: string }> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isDirectory()) {
    const entries = await readdir(abs);
    const matches = entries.filter((f) => f.endsWith('.eprj3'));
    if (matches.length !== 1) {
      throw new Error(
        `Expected exactly 1 .eprj3 file in directory ${abs}, found ${matches.length}. Pass the explicit .eprj3 file path.`,
      );
    }
    return { projectDir: abs, eprj3Filename: matches[0]!, eprj3Path: path.join(abs, matches[0]!) };
  }
  if (!abs.endsWith('.eprj3')) {
    throw new Error(`Expected a .eprj3 project file or directory, got: ${abs}`);
  }
  return { projectDir: path.dirname(abs), eprj3Filename: path.basename(abs), eprj3Path: abs };
}

/**
 * One-command task-agnostic hardware project auditor (`eda-bench audit`).
 * Safely copies any .eprj3 project into an isolated JLCEDA Pro sandbox (never mutating the source),
 * runs the 5-layer 4-state judge, computes structural/BOM health, verifies SHA-256 ledger,
 * and emits a portable single-file HTML Audit Certificate.
 */
export async function auditProject(opts: AuditProjectOptions): Promise<AuditProjectResult> {
  const target = await resolveEprj3Target(opts.projectPath);
  const projectName = path.basename(target.eprj3Filename, '.eprj3');
  const safeName = projectName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const runId = opts.runId ?? `audit-${safeName}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const sandbox = await createSandboxCopy(target.projectDir, target.eprj3Filename, runId);
  let report: JudgeReport;
  try {
    report = await judgeProject({
      eprj3Path: sandbox.eprj3Path,
      outDir,
      runId,
      includePcb: opts.includePcb,
      driver: opts.driver,
      cliVersionOverride: opts.cliVersionOverride,
    });
  } finally {
    await sandbox.cleanup();
  }

  const ledgerPath = path.join(outDir, 'events.jsonl');
  const ledger = await verifyEventLedger(ledgerPath);

  let health: AuditHealthSummary | null = null;
  let autoEnhancements: Awaited<ReturnType<typeof buildAutoAuditEnhancements>> | null = null;
  let lcscTruth: LcscTruthResult | null = null;
  if (report.artifacts.netlistPath) {
    try {
      const nlText = await readFile(report.artifacts.netlistPath, 'utf8');
      const bomText = report.artifacts.bomPath
        ? await readFile(report.artifacts.bomPath, 'utf8').catch(() => undefined)
        : undefined;
      const parsedNl = parseJlcNetlist(nlText);
      health = evaluateTaskAgnosticHealth(parsedNl, bomText ? parseBomCsv(bomText) : undefined);
      autoEnhancements = await buildAutoAuditEnhancements(parsedNl);
      if (autoEnhancements.waveformSvg) {
        await writeFile(path.join(outDir, 'artifacts', 'waveform.svg'), autoEnhancements.waveformSvg, 'utf8');
      }
      await writeFile(
        path.join(outDir, 'artifacts', 'derating.json'),
        `${JSON.stringify(autoEnhancements.derating, null, 2)}\n`,
        'utf8',
      );
      if (opts.verifyLcsc || opts.catalogClient) {
        const codes = [...parsedNl.componentsByDesignator.values()]
          .map((c) => normalizeLcscCode(c.supplierPart))
          .filter((c): c is string => Boolean(c));
        const client =
          opts.catalogClient ??
          new DualSourceLcscCatalogClient({
            driver: opts.driver,
          });
        const lookup = await client.lookupParts(codes);
        lcscTruth = evaluateLcscPartTruth(parsedNl, lookup.parts);
        await writeFile(
          path.join(outDir, 'artifacts', 'lcsc-truth.json'),
          `${JSON.stringify(lcscTruth, null, 2)}\n`,
          'utf8',
        );
      }
    } catch {
      health = null;
      autoEnhancements = null;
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
  let pcbStackup: PcbStackupSummary | null = null;
  let boardMarkers: BoardViolationMarker[] = [];
  if (opts.includePcb) {
    try {
      const files = await discoverEprj3Files(target.eprj3Path);
      if (files.epcb2Files[0]) {
        const epcbText = await readFile(files.epcb2Files[0], 'utf8');
        let liveStackup = null;
        try {
          const rawStackup = await readFile(path.join(outDir, 'artifacts', 'stackup.json'), 'utf8');
          liveStackup = JSON.parse(rawStackup);
        } catch {
          liveStackup = null;
        }
        pcbStackup = parseEpcb2StackupSummary(epcbText, liveStackup);
      }
    } catch {
      pcbStackup = null;
    }
  }
  if (report.artifacts.gerberPath) {
    try {
      const zipBuf = await readFile(report.artifacts.gerberPath);
      const pnpBuf = report.artifacts.pickAndPlacePath
        ? await readFile(report.artifacts.pickAndPlacePath).catch(() => null)
        : null;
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
  }

  const reproCommand = `node dist/cli.js audit --project "${target.eprj3Path}"${opts.includePcb ? ' --include-pcb' : ''} --out "${outDir}"`;
  const certificateHtmlPath = path.join(outDir, 'audit-certificate.html');
  const certHtml = renderAuditCertificateHtml({
    projectName,
    sourceProjectPath: target.eprj3Path,
    report,
    health,
    ledger,
    schematicPngBase64,
    derating: autoEnhancements?.derating ?? null,
    lcscTruth,
    waveformSvg: autoEnhancements?.waveformSvg,
    simEngine: autoEnhancements?.simEngine,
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

  const summary: AuditSummaryRecord = {
    schemaVersion: 'eda-bench.audit-summary/v1',
    runId,
    timestamp: report.timestamp,
    projectName,
    sourceProjectPath: target.eprj3Path,
    cliVersion: report.cliVersion,
    verdict: report.verdict,
    score: report.score,
    failureMode: tax.primary,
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
    reportJsonPath: report.artifacts.reportJsonPath ?? path.join(outDir, 'report.json'),
    reproCommand,
  };

  await writeFile(path.join(outDir, 'audit-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  return { summary, report, health, ledger };
}
