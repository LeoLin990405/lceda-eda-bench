import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { optimizeBomForJlcpcb } from '../core/bom-optimizer.js';
import type { DecisionRule, DecisionTargetType } from '../core/decision-guard.js';
import { decodePickAndPlaceText } from '../core/dfm-parser.js';
import type { DeratingProfile } from '../core/fab-verify.js';
import {
  buildDeterministicFixPlan,
  type FixBomConsolidationInput,
  type FixBomSubstitutionInput,
  type FixHumanSignOffInput,
  type FixPlanFindingInput,
} from '../core/fix-planner.js';
import type { FuzzFaultFamily } from '../core/fuzz-generator.js';
import {
  captureProtectedGeometrySnapshot,
  detectProtectedGeometryTampering,
} from '../core/geometry-guard.js';
import { extractGerberScene } from '../core/gerber-primitives.js';
import { evaluateMechanicalFit } from '../core/mechanical-fit.js';
import { renderGerberStackupSvgs } from '../core/tracespace-render.js';
import { parseBomCsv, parseJlcNetlist, type BomRow, type ParsedNetlist } from '../core/netlist-parser.js';
import { parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import {
  evaluatePinContract,
  parseFirmwarePinHeader,
  parsePinContractJson,
} from '../core/pin-contract.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { ContextMode, ProviderProtocol, TaskSpec, TrialSummaryRecord, Verdict } from '../core/types.js';
import { createSandboxCopy, discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { DualSourceLcscCatalogClient } from '../drivers/jlc-native-lib.js';
import { detectCli, evaluateSessionListEnvelope, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { detectNgspice } from '../drivers/ngspice-driver.js';
import {
  buildVendorClosureLeaderboard,
  computeClosureMetrics,
  renderClosureMetricsMarkdown,
  type ClosureFailureDimension,
  type ClosureTrialRecord,
} from '../eval/closure-metrics.js';
import { computeEddConfusionMetrics } from '../eval/edd-metrics.js';
import { renderEddScorecardMarkdown } from '../eval/scorecard.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { appendDecision, loadDecisionLedger } from '../ledger/decision-store.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import {
  appendSignOffAck,
  computeBoardFingerprintFromDir,
  loadSignOffLedger,
  verifySignOffLedger,
} from '../ledger/signoff-store.js';
import { createMcpStdioServer } from '../mcp/stdio-server.js';
import { VENDOR_PRESETS } from '../providers/presets.js';
import { collectOracleLabeledTrials } from '../report/collector.js';
import { generateReports } from '../report/html-editorial.js';
import { renderStandaloneGerberViewerHtml } from '../report/gerber-viewer.js';
import { buildPortalSite } from '../report/portal-builder.js';
import { verifyProjectBomWithLcsc } from '../runners/bom-verifier.js';
import {
  buildCompanionEextPackage,
  installCompanionEextIntoJlc,
  uninstallCompanionEextFromJlc,
} from '../runners/extension-packager.js';
import { exportManufacturePack } from '../runners/manufacture-exporter.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { verifyDualMcpLive } from '../runners/dual-mcp-verifier.js';
import { buildDualMcpConfigs } from '../core/dual-mcp.js';
import { discoverActiveJlcGuiProjects, startEprj3Watch } from '../runners/watch-runner.js';
import { runByoAgent } from '../runners/byo-agent.js';
import { checkProjectAgainstDecisions } from '../runners/decision-runner.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import { importKicadProject } from '../runners/kicad-importer.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject, type AuditSummaryRecord } from '../runners/project-auditor.js';
import { runQuickstartTour } from '../runners/quickstart.js';
import { runReferenceHarness } from '../runners/reference-harness.js';
import { runGuardedRepairLoop } from '../runners/repair-orchestrator.js';
import { runSkillAbBenchmark } from '../runners/skill-benchmark.js';
import { compareRunsFromDisk, runEvaluationSuite } from '../runners/suite-runner.js';
import { locateInLiveEditor } from '../runners/editor-locator.js';
import type { CrossProbeDocKind, CrossProbeSeverity } from '../core/editor-crossprobe.js';
import { listSuiteProfiles } from '../eval/suite-profiles.js';
import { startStudioServer } from '../studio/server.js';
import { syncVerifyBoardToStudioWorkspace } from '../studio/workspace-store.js';
import { buildFuzzedTaskForBoard, resolveTaskRegistry } from '../tasks/external-loader.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import type { ParsedCliArgs } from './args.js';

export function printHelp(): void {
  console.log(`EDA-Bench CLI v1.0.0-rc1 (#嘉立创EDA AI生态热身赛 · SDD/EDD/NDD/AIDD)

Usage:
  eda-bench quickstart [--out <dir>]
  eda-bench doctor
  eda-bench list-tasks [--tasks-dir <dir>]
  eda-bench list-vendors
  eda-bench judge --project <path/to/Project.eprj3> [--task <task-id>] [--tasks-dir <dir>] [--include-pcb] [--out <dir>]
  eda-bench audit [--project] <path/to/any.eprj3|project-dir> [--include-pcb] [--profile desktop|strict|automotive] [--signoff-store <signoffs.jsonl>] [--out <dir>]
  eda-bench diff-judge --base <v1.eprj3|dir> --head <v2.eprj3|dir> [--include-pcb] [--immutable U1,J1] [--out <dir>]
  eda-bench decision add|list|check --store <decisions.jsonl> [--project <path.eprj3|dir>] [...]
  eda-bench signoff ack|list|verify --project <dir|eprj3> [--store <signoffs.jsonl>] [--item <id> --by <name> --rationale <text> --profile desktop|strict|automotive]
  eda-bench export-pcba-pack --project <dir|eprj3> --out <release.zip> [--profile desktop|strict|automotive] [--signoff-store <path>] [--gerber <zip>] [--bom <csv>] [--pnp <csv>] [--certificate <html>]
  eda-bench verify-pcba-pack <release.zip>
  eda-bench optimize-bom [--project <dir|eprj3>] [--bom <csv>] [--netlist <enet>] [--qty 5,20,100] [--out <file.json>]
  eda-bench suggest-fixes --report <report.json|audit-summary.json> [--profile desktop|strict|automotive] [--out <file.json>]
  eda-bench check-geometry --base <dir|eprj3> --head <dir|eprj3> [--fixed J1,USB1] [--auto-lock-connectors]
  eda-bench check-fit --project <dir|eprj3> [--ceiling-mm N] [--min-clearance-mm N] [--profile desktop|strict|automotive]
  eda-bench closure-metrics --runs-dir <dir> [--out <report.md>]
  eda-bench check-pins --project <path.eprj3|dir> --contract <pins.h|pin-contract.json> [--out <dir>]
  eda-bench fuzz-task --seed <N> [--board <fixture>] [--family auto|value|format|pcb] [--verify] [--out <dir>]
  eda-bench verify-oracle [--task <task-id>] [--tasks-dir <dir>] [--out <dir>]
  eda-bench verify-ledger <path/to/events.jsonl>
  eda-bench edd-eval --runs-dir <oracle-runs-dir> [--out <scorecard.md>]
  eda-bench run-model --vendor <id> --task <task-id> [--tasks-dir <dir>] [--model <name>] [--context-mode raw|managed] [--base-url <url>] [--api-key-env <ENV>] [--no-fault] [--out <dir>]
  eda-bench repair-loop --vendor <id> --task <task-id> [--max-attempts 3] [--decisions <decisions.jsonl>] [--tasks-dir <dir>] [--model <name>] [--out <dir>]
  eda-bench run-byo --agent-name <name> --task <task-id> --cmd "<command>" [--tasks-dir <dir>] [--model <label>] [--no-fault] [--out <dir>]
  eda-bench eval-suite --suite smoke-3|core-6|hard-4|industrial-4L|full-10 (--vendor <id> | --byo-cmd "<cmd>") [--resume] [--out <dir>]
  eda-bench compare-runs --baseline <dir|vendor> --candidate <dir|vendor> [--runs-dir <dir>] [--fail-on-regression] [--out <report.md>]
  eda-bench report --runs-dir <dir> [--out-dir <dir>]
  eda-bench render-gerber --gerber <gerber.zip> [--pnp <pnp.csv>] [--out <viewer.html>]
  eda-bench import-kicad --kicad <kicad-dir> --out <out-dir> [--converter <convert-kicad.js>] [--project-name <name>] [--audit]
  eda-bench verify-bom --project <path.eprj3|dir> [--offline] [--cache <lcsc-cache.json>] [--out <dir>]
  eda-bench verify-board --project <path.eprj3|dir> [--include-pcb] [--verify-lcsc] [--profile desktop|strict|automotive] [--store <decisions.jsonl>] [--signoff-store <signoffs.jsonl>] [--photo <dslr.jpg>] [--vendor ollama|google] [--model <name>] [--out <dir>]
  eda-bench eval-skill --project <dir|eprj3> --skill <SKILL.md> [--agent codex|claude|cursor|opencode|gemini] [--task <task-id>] [--include-pcb] [--verify-lcsc] [--out <dir>]
  eda-bench inspect-photo --photo <dslr.jpg|png> [--project <path.eprj3|dir> | --contract pico-2w|xiaobao-rk3566|rk3568] [--vendor ollama|google] [--model <name>] [--out <dir>]
  eda-bench watch [--project <path.eprj3|dir>] [--include-pcb] [--verify-lcsc] [--store <decisions.jsonl>] [--debounce-ms 600] [--once] [--out <dir>]
  eda-bench search-lib <query> [--limit 6] [--native-only]
  eda-bench export-mfg --project <path.eprj3|dir> [--strict-extended] [--out <dir>]
  eda-bench dual-mcp [--verify] [--out <dir>]
  eda-bench extension build|install|uninstall [--studio-url http://127.0.0.1:4173] [--out <dir>] [--no-verify-invoke]
  eda-bench locate [--designator R3,U1] [--net VDD_3V3] [--pin U1_1] [--x-mm 25.4 --y-mm 18.2] [--from-report <report.json>] [--clear-markers] [--session <id>] [--project <path>] [--headless-probe]
  eda-bench studio [--port 4546] [--workspace <dir>] [--runs-dir <dir>] [--decisions <decisions.jsonl>]
  eda-bench build-portal [--reports-dir <dir>] [--out-dir <dir>]
  eda-bench mcp

Exit codes:
  0  PASS / command succeeded
  1  FAIL (deterministic defect, oracle mismatch, or failed EDD calibration)
  2  ERROR / INCONCLUSIVE (infrastructure or CLI error)
`);
}

function parseDeratingProfile(raw: unknown): DeratingProfile | undefined | null {
  if (raw === undefined || raw === false) return undefined;
  const s = String(raw).trim().toLowerCase();
  if (s === 'desktop' || s === 'strict' || s === 'automotive') return s;
  return null;
}

function parseQtyList(raw: unknown): number[] | undefined | null {
  if (raw === undefined || raw === false) return undefined;
  const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number.parseInt(p, 10);
    if (!Number.isFinite(n) || n < 1) return null;
    nums.push(n);
  }
  return nums;
}

function parseFlexibleBomText(rawBuf: Buffer): BomRow[] {
  const { text } = decodePickAndPlaceText(rawBuf);
  const nl = text.indexOf('\n');
  const head = nl >= 0 ? text.slice(0, nl) : text;
  const norm = !/supplier part/i.test(head) && /lcsc part\s*#/i.test(head)
    ? `${head.replace(/lcsc part\s*#/i, 'Supplier Part')}${nl >= 0 ? text.slice(nl) : ''}`
    : text;
  return parseBomCsv(norm);
}

function extractFixInputFromReportJson(
  raw: Record<string, unknown>,
  profileOverride?: DeratingProfile,
): Parameters<typeof buildDeterministicFixPlan>[0] {
  const findings: FixPlanFindingInput[] = [];
  const seen = new Set<string>();
  const push = (item: FixPlanFindingInput): void => {
    const k = `${item.code}|${item.location ?? item.designator ?? item.net ?? ''}|${item.message}`;
    if (!item.code || seen.has(k)) return;
    seen.add(k);
    findings.push(item);
  };
  const pushList = (arr: unknown, defaultLayer?: string): void => {
    if (!Array.isArray(arr)) return;
    for (const x of arr) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
      const o = x as Record<string, unknown>;
      const sev = o.severity === 'error' || o.severity === 'warn' || o.severity === 'warning' || o.severity === 'info' ? o.severity : 'warn';
      if (typeof o.code !== 'string' || typeof o.message !== 'string') continue;
      push({
        layer: typeof o.layer === 'string' ? o.layer : defaultLayer,
        severity: sev,
        code: o.code,
        message: o.message,
        location: typeof o.location === 'string' ? o.location : undefined,
        designator: typeof o.designator === 'string' ? o.designator : undefined,
        net: typeof o.net === 'string' ? o.net : undefined,
        measuredMm: typeof o.measuredMm === 'number' ? o.measuredMm : undefined,
        limitMm: typeof o.limitMm === 'number' ? o.limitMm : undefined,
        xMm: typeof o.xMm === 'number' ? o.xMm : undefined,
        yMm: typeof o.yMm === 'number' ? o.yMm : undefined,
      });
    }
  };

  pushList(raw.findings);
  const layersSrc = Array.isArray(raw.layers)
    ? raw.layers
    : raw.designAuditDetail && typeof raw.designAuditDetail === 'object' && Array.isArray((raw.designAuditDetail as Record<string, unknown>).layers)
      ? ((raw.designAuditDetail as Record<string, unknown>).layers as unknown[])
      : [];
  for (const l of layersSrc) {
    if (l && typeof l === 'object') {
      const lo = l as Record<string, unknown>;
      pushList(lo.findings, typeof lo.layer === 'string' ? lo.layer : undefined);
    }
  }

  const fab = raw.fabSignOff && typeof raw.fabSignOff === 'object' ? (raw.fabSignOff as Record<string, unknown>) : null;
  if (fab) pushList(fab.findings, 'FAB_SIGN_OFF');
  const autoB = raw.autoBoardAudit && typeof raw.autoBoardAudit === 'object' ? (raw.autoBoardAudit as Record<string, unknown>) : null;
  if (autoB) pushList(autoB.findings, 'AUTO_BOARD_AUDIT');
  const bomOpt = raw.bomOptimization && typeof raw.bomOptimization === 'object' ? (raw.bomOptimization as Record<string, unknown>) : null;
  if (bomOpt && Array.isArray(bomOpt.findings)) {
    pushList(
      bomOpt.findings.filter((f) => {
        const code = (f as Record<string, unknown>)?.code;
        return code !== 'BOM_OPT_BASIC_DROPIN' && code !== 'BOM_OPT_CONSOLIDATE';
      }),
      'BOM_OPTIMIZER',
    );
  }
  const mechFit = raw.mechanicalFit && typeof raw.mechanicalFit === 'object' ? (raw.mechanicalFit as Record<string, unknown>) : null;
  if (mechFit) pushList(mechFit.findings, 'MECHANICAL_FIT');
  const postPi = raw.postLayoutParasitics && typeof raw.postLayoutParasitics === 'object' ? (raw.postLayoutParasitics as Record<string, unknown>) : null;
  if (postPi) pushList(postPi.findings, 'POST_LAYOUT_PI');
  const geomTamper = raw.geometryTamper && typeof raw.geometryTamper === 'object' ? (raw.geometryTamper as Record<string, unknown>) : null;
  if (geomTamper) pushList(geomTamper.findings, 'GEOMETRY_GUARD');

  const dnpLeakedInPnp = Array.isArray(raw.dnpLeakedInPnp)
    ? (raw.dnpLeakedInPnp as string[])
    : fab && Array.isArray(fab.dnpLeakedInPnp)
      ? (fab.dnpLeakedInPnp as string[])
      : undefined;

  const signOffEv = raw.signOffEvaluation && typeof raw.signOffEvaluation === 'object'
    ? (raw.signOffEvaluation as Record<string, unknown>)
    : null;
  const humanSignOffItems = Array.isArray(raw.humanSignOffItems)
    ? (raw.humanSignOffItems as FixHumanSignOffInput[])
    : signOffEv && Array.isArray(signOffEv.pendingItems)
      ? (signOffEv.pendingItems as FixHumanSignOffInput[])
      : fab && Array.isArray(fab.humanSignOffItems)
        ? (fab.humanSignOffItems as FixHumanSignOffInput[])
        : undefined;

  const bomSubstitutions: FixBomSubstitutionInput[] | undefined =
    bomOpt && Array.isArray(bomOpt.basicSubstitutions)
      ? (bomOpt.basicSubstitutions as Array<Record<string, unknown>>).map((s) => ({
          designators: Array.isArray(s.designators) ? (s.designators as string[]) : [],
          fromLcsc: typeof s.fromLcscCode === 'string' ? s.fromLcscCode : undefined,
          toLcsc: String((s.candidate as Record<string, unknown> | undefined)?.lcsc ?? ''),
          footprint: typeof s.packageFamily === 'string' ? s.packageFamily : undefined,
          value: typeof (s.candidate as Record<string, unknown> | undefined)?.valueLabel === 'string'
            ? String((s.candidate as Record<string, unknown>).valueLabel)
            : undefined,
          estimatedSavingsUsd: typeof s.estimatedFeederFeeSavingsUsd === 'number' ? s.estimatedFeederFeeSavingsUsd : undefined,
          reason: typeof s.rationale === 'string' ? s.rationale : undefined,
        }))
      : Array.isArray(raw.bomSubstitutions)
        ? (raw.bomSubstitutions as FixBomSubstitutionInput[])
        : undefined;

  const consolidations: FixBomConsolidationInput[] | undefined =
    bomOpt && Array.isArray(bomOpt.consolidations)
      ? (bomOpt.consolidations as Array<Record<string, unknown>>).map((c) => ({
          designators: [
            ...(Array.isArray(c.keepDesignators) ? (c.keepDesignators as string[]) : []),
            ...(Array.isArray(c.absorbedDesignators) ? (c.absorbedDesignators as string[]) : []),
          ],
          targetLcsc: typeof c.keepLcscCode === 'string' ? c.keepLcscCode : undefined,
          value: typeof c.valueLabel === 'string' ? c.valueLabel : undefined,
          footprint: typeof c.packageFamily === 'string' ? c.packageFamily : undefined,
          uniquePartsSaved: typeof c.eliminatedUniqueParts === 'number' ? c.eliminatedUniqueParts : undefined,
          estimatedSavingsUsd: typeof c.estimatedFeederFeeSavingsUsd === 'number' ? c.estimatedFeederFeeSavingsUsd : undefined,
          reason: typeof c.rationale === 'string' ? c.rationale : undefined,
        }))
      : Array.isArray(raw.consolidations)
        ? (raw.consolidations as FixBomConsolidationInput[])
        : undefined;

  const inferredProfile = parseDeratingProfile(fab?.profile ?? raw.profile) || undefined;
  return {
    findings,
    profile: profileOverride ?? inferredProfile ?? 'desktop',
    dnpLeakedInPnp,
    humanSignOffItems,
    bomSubstitutions,
    consolidations,
  };
}

export async function dispatchCommand(parsed: ParsedCliArgs, repoRoot: string): Promise<number> {
  const { cmd, positional, flags } = parsed;
  switch (cmd) {
    case 'quickstart': {
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `quickstart-${Date.now()}`);
      const res = await runQuickstartTour({ repoRoot, outDir });
      console.log(JSON.stringify(res, null, 2));
      return res.decisionGateBlockedDemo && (!res.cliDetected || res.liveAuditVerdict === 'PASS') ? 0 : 1;
    }
    case 'doctor': {
      const [info, ngspice] = await Promise.all([detectCli(), detectNgspice()]);
      console.log(JSON.stringify({ ...info, ngspice }, null, 2));
      return info.ok ? 0 : 2;
    }
    case 'list-tasks': {
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = await resolveTaskRegistry(tasksDir);
      const rows = allTasks.map((t) => ({
        id: t.id,
        category: t.category,
        difficulty: t.difficulty,
        fixture: t.fixtureName,
        turns: 1 + (t.followUpTurns?.length ?? 0),
        hasFaultInjector: Boolean(t.faultInjection),
        title: t.title,
      }));
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    case 'list-vendors': {
      const rows = Object.values(VENDOR_PRESETS).map((v) => ({
        id: v.id,
        displayName: v.displayName,
        protocol: v.protocol,
        defaultModel: v.defaultModel,
        apiKeyEnv: v.apiKeyEnv,
        keyConfigured: Boolean(process.env[v.apiKeyEnv]) || v.id === 'ollama',
      }));
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    case 'judge': {
      const project = typeof flags.project === 'string' ? flags.project : '';
      if (!project) {
        console.error('Missing required flag: --project <path/to/Project.eprj3>');
        return 2;
      }
      const taskId = typeof flags.task === 'string' ? flags.task : undefined;
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = taskId ? await resolveTaskRegistry(tasksDir) : TASK_REGISTRY;
      const task = taskId ? allTasks.find((t) => t.id === taskId) : undefined;
      if (taskId && !task) {
        console.error(`Unknown task id: ${taskId}`);
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `judge-${Date.now()}`);

      const report = await judgeProject({
        eprj3Path: project,
        outDir,
        task,
        includePcb: flags['include-pcb'] === true,
      });
      const tax = classifyFailure(report);
      console.log(
        JSON.stringify(
          {
            runId: report.runId,
            verdict: report.verdict,
            score: report.score,
            failureMode: tax.primary,
            totalDurationMs: report.totalDurationMs,
            layers: report.layers.map((l) => ({ layer: l.layer, verdict: l.verdict, summary: l.summary })),
            artifacts: report.artifacts,
          },
          null,
          2,
        ),
      );
      if (report.verdict === 'PASS') return 0;
      if (report.verdict === 'FAIL') return 1;
      return 2;
    }
    case 'audit': {
      const project =
        typeof flags.project === 'string' && flags.project
          ? flags.project
          : (positional[0] ?? '');
      if (!project) {
        console.error('Usage: eda-bench audit [--project] <path/to/any.eprj3|project-dir> [--out <dir>]');
        return 2;
      }
      const profile = parseDeratingProfile(flags.profile);
      if (profile === null) {
        console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `audit-${Date.now()}`);
      const res = await auditProject({
        projectPath: project,
        outDir,
        includePcb: flags['include-pcb'] === true,
        verifyLcsc: flags['verify-lcsc'] === true,
        profile,
        signOffStorePath:
          typeof flags['signoff-store'] === 'string' && flags['signoff-store'].trim()
            ? path.resolve(flags['signoff-store'])
            : undefined,
      });
      console.log(JSON.stringify(res.summary, null, 2));
      if (res.summary.verdict === 'PASS') return 0;
      if (res.summary.verdict === 'FAIL') return 1;
      return 2;
    }
    case 'diff-judge': {
      const base = typeof flags.base === 'string' ? flags.base : '';
      const head = typeof flags.head === 'string' ? flags.head : '';
      if (!base || !head) {
        console.error(
          'Usage: eda-bench diff-judge --base <v1.eprj3|dir> --head <v2.eprj3|dir> [--include-pcb] [--immutable U1,J1] [--out <dir>]',
        );
        return 2;
      }
      const immutableDesignators =
        typeof flags.immutable === 'string' && flags.immutable.trim()
          ? flags.immutable.split(',').map((s) => s.trim()).filter(Boolean)
          : undefined;
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `diff-judge-${Date.now()}`);
      const res = await runDiffJudge({
        baseProjectPath: base,
        headProjectPath: head,
        outDir,
        includePcb: flags['include-pcb'] === true,
        immutableDesignators,
      });
      console.log(
        JSON.stringify(
          {
            gateVerdict: res.diff.gateVerdict,
            gateReasons: res.diff.gateReasons,
            baseVerdict: res.diff.baseVerdict,
            headVerdict: res.diff.headVerdict,
            baseScore: res.diff.baseScore,
            headScore: res.diff.headScore,
            scoreDelta: res.diff.scoreDelta,
            newFindingsCount: res.diff.newFindings.length,
            resolvedFindingsCount: res.diff.resolvedFindings.length,
            immutableViolationsCount: res.diff.immutableViolations.length,
            componentDiff: {
              added: res.diff.addedComponents.length,
              removed: res.diff.removedComponents.length,
              modified: res.diff.modifiedComponents.length,
            },
            netDiff: {
              added: res.diff.addedNets.length,
              removed: res.diff.removedNets.length,
              modified: res.diff.modifiedNets.length,
            },
            pcbDelta: res.diff.pcbDelta,
            baseLedgerVerified: res.base.ledger.ok,
            headLedgerVerified: res.head.ledger.ok,
            diffJsonPath: res.diffJsonPath,
            diffMdPath: res.diffMdPath,
            diffHtmlPath: res.diffHtmlPath,
          },
          null,
          2,
        ),
      );
      if (res.diff.gateVerdict === 'IMPROVED' || res.diff.gateVerdict === 'PASS_UNCHANGED') return 0;
      if (res.diff.gateVerdict === 'REGRESSION') return 1;
      return 2;
    }
    case 'decision': {
      const sub = positional[0] ?? 'list';
      const storePath =
        typeof flags.store === 'string' && flags.store.trim()
          ? path.resolve(flags.store)
          : path.join(repoRoot, '.eda-bench', 'decisions.jsonl');

      if (sub === 'list') {
        const snap = await loadDecisionLedger(storePath);
        console.log(JSON.stringify(snap, null, 2));
        return snap.ok ? 0 : 1;
      }
      if (sub === 'add') {
        const id = typeof flags.id === 'string' && flags.id.trim() ? flags.id.trim() : `DEC-${Date.now()}`;
        const targetType = (typeof flags['target-type'] === 'string' ? flags['target-type'] : 'component') as DecisionTargetType;
        const targetId = typeof flags.target === 'string' ? flags.target.trim() : '';
        const ruleKind = typeof flags['rule-kind'] === 'string' ? flags['rule-kind'].trim() : 'lock_component';
        const rationale = typeof flags.rationale === 'string' ? flags.rationale.trim() : '';
        const sourceQuote = typeof flags.quote === 'string' ? flags.quote.trim() : '';
        if (!targetId || !rationale || !sourceQuote) {
          console.error('Usage: eda-bench decision add --store <path> --target <C1> --rationale "..." --quote "..." [--rule-kind lock_component|require_attr_pattern|lock_net_members] [--key Value --pattern "4\\\\.7k"] [--pins J1.3,R1.1]');
          return 2;
        }
        let rule: DecisionRule;
        if (ruleKind === 'require_attr_pattern') {
          const key = (typeof flags.key === 'string' ? flags.key : 'Value') as 'Value' | 'Supplier Part' | 'Manufacturer Part' | 'Footprint';
          const pattern = typeof flags.pattern === 'string' ? flags.pattern : '';
          if (!pattern) {
            console.error('Missing --pattern for require_attr_pattern');
            return 2;
          }
          rule = { kind: 'require_attr_pattern', key, pattern };
        } else if (ruleKind === 'lock_net_members') {
          const pins = typeof flags.pins === 'string' ? flags.pins.split(',').map((s) => s.trim()).filter(Boolean) : [];
          rule = { kind: 'lock_net_members', requiredPins: pins };
        } else {
          rule = { kind: 'lock_component', allowValueChange: false, allowMove: false, allowDelete: false };
        }
        const entry = await appendDecision(storePath, {
          id,
          createdAt: new Date().toISOString(),
          status: 'active',
          targetType,
          targetId,
          rule,
          rationale,
          sourceQuote,
          author: 'human',
        });
        console.log(JSON.stringify(entry, null, 2));
        return 0;
      }
      if (sub === 'check') {
        const project = typeof flags.project === 'string' ? flags.project : (positional[1] ?? '');
        if (!project) {
          console.error('Usage: eda-bench decision check --store <decisions.jsonl> --project <path.eprj3|dir> [--out <dir>]');
          return 2;
        }
        const outDir =
          typeof flags.out === 'string'
            ? path.resolve(flags.out)
            : path.join(repoRoot, 'runs', `decision-check-${Date.now()}`);
        const res = await checkProjectAgainstDecisions({
          storePath,
          projectPath: project,
          outDir,
          includePcb: flags['include-pcb'] === true,
        });
        console.log(JSON.stringify(res, null, 2));
        return res.gate.allowed ? 0 : 1;
      }
      console.error(`Unknown decision subcommand: ${sub}. Expected add | list | check.`);
      return 2;
    }
    case 'signoff': {
      const sub = (positional[0] ?? 'list').toLowerCase();
      const projectPath = typeof flags.project === 'string' && flags.project.trim() ? flags.project.trim() : undefined;
      const explicitStore =
        typeof flags.store === 'string' && flags.store.trim()
          ? path.resolve(flags.store)
          : typeof flags['signoff-store'] === 'string' && flags['signoff-store'].trim()
            ? path.resolve(flags['signoff-store'])
            : undefined;

      if (sub === 'ack') {
        const itemId = typeof flags.item === 'string' ? flags.item.trim() : '';
        const signedBy = typeof flags.by === 'string' ? flags.by.trim() : '';
        const rationale = typeof flags.rationale === 'string' ? flags.rationale.trim() : '';
        const parsedProfile = parseDeratingProfile(flags.profile);
        if (parsedProfile === null) {
          console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
          return 2;
        }
        if (!projectPath || !itemId || !signedBy || !rationale) {
          console.error(
            'Usage: eda-bench signoff ack --project <dir|eprj3> --item <id> --by <name> --rationale <text> [--profile desktop|strict|automotive] [--store <path>]',
          );
          return 2;
        }
        const profile: DeratingProfile = parsedProfile ?? 'desktop';
        let boardFp;
        try {
          boardFp = await computeBoardFingerprintFromDir(projectPath);
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          return 2;
        }
        const storePath = explicitStore ?? path.join(boardFp.projectDir, '.eda-bench', 'signoffs.jsonl');
        try {
          const entry = await appendSignOffAck(storePath, {
            itemId,
            boardFingerprint: boardFp.fingerprint,
            profile,
            signedBy,
            rationale,
          });
          console.log(
            JSON.stringify(
              {
                ok: true,
                storePath,
                boardFingerprint: boardFp.fingerprint,
                boardFileCount: boardFp.fileCount,
                entry,
              },
              null,
              2,
            ),
          );
          return 0;
        } catch (err) {
          console.log(
            JSON.stringify({ ok: false, storePath, error: err instanceof Error ? err.message : String(err) }, null, 2),
          );
          return 2;
        }
      }

      if (sub === 'list') {
        let boardFp: Awaited<ReturnType<typeof computeBoardFingerprintFromDir>> | undefined;
        if (projectPath) {
          try {
            boardFp = await computeBoardFingerprintFromDir(projectPath);
          } catch (err) {
            console.error(err instanceof Error ? err.message : String(err));
            return 2;
          }
        }
        const storePath =
          explicitStore ??
          (boardFp ? path.join(boardFp.projectDir, '.eda-bench', 'signoffs.jsonl') : path.join(repoRoot, '.eda-bench', 'signoffs.jsonl'));
        const snap = await loadSignOffLedger(storePath);
        console.log(
          JSON.stringify(
            {
              valid: snap.valid,
              storePath: snap.storePath,
              totalEntries: snap.totalEntries,
              headHash: snap.headHash,
              ...(boardFp ? { boardFingerprint: boardFp.fingerprint, boardFileCount: boardFp.fileCount } : {}),
              entries: snap.entries,
              acks: snap.acks.map((a) => ({
                ...a,
                ...(boardFp ? { matchesCurrentBoard: a.boardFingerprint === boardFp.fingerprint } : {}),
              })),
              ...(snap.brokenAtLine !== undefined ? { brokenAtLine: snap.brokenAtLine } : {}),
              ...(snap.error ? { error: snap.error } : {}),
            },
            null,
            2,
          ),
        );
        return snap.valid ? 0 : 2;
      }

      if (sub === 'verify') {
        if (!explicitStore && !projectPath) {
          console.error('Usage: eda-bench signoff verify --store <path> [--project <dir|eprj3>]');
          return 2;
        }
        let boardFp: Awaited<ReturnType<typeof computeBoardFingerprintFromDir>> | undefined;
        if (projectPath) {
          try {
            boardFp = await computeBoardFingerprintFromDir(projectPath);
          } catch (err) {
            console.error(err instanceof Error ? err.message : String(err));
            return 2;
          }
        }
        const storePath = explicitStore ?? path.join(boardFp!.projectDir, '.eda-bench', 'signoffs.jsonl');
        const ver = await verifySignOffLedger(storePath);
        let matchingBoardAckCount: number | undefined;
        let staleBoardAckCount: number | undefined;
        if (ver.valid && boardFp) {
          const snap = await loadSignOffLedger(storePath);
          matchingBoardAckCount = snap.acks.filter((a) => a.boardFingerprint === boardFp.fingerprint && a.revoked !== true).length;
          staleBoardAckCount = snap.acks.filter((a) => a.boardFingerprint !== boardFp.fingerprint && a.revoked !== true).length;
        }
        console.log(
          JSON.stringify(
            {
              ...ver,
              ...(boardFp ? { boardFingerprint: boardFp.fingerprint, matchingBoardAckCount, staleBoardAckCount } : {}),
            },
            null,
            2,
          ),
        );
        return ver.valid ? 0 : 2;
      }

      console.error(`Unknown signoff subcommand: ${sub}. Expected ack | list | verify.`);
      return 2;
    }
    case 'export-pcba-pack': {
      const project = typeof flags.project === 'string' && flags.project.trim() ? flags.project.trim() : (positional[0] ?? '');
      const outZip = typeof flags.out === 'string' && flags.out.trim() ? flags.out.trim() : '';
      if (!project || !outZip) {
        console.error(
          'Usage: eda-bench export-pcba-pack --project <dir|eprj3> --out <release.zip> [--profile desktop|strict|automotive] [--signoff-store <path>] [--gerber <zip>] [--bom <csv>] [--pnp <csv>] [--certificate <html>]',
        );
        return 2;
      }
      const profile = parseDeratingProfile(flags.profile);
      if (profile === null) {
        console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
        return 2;
      }
      let auditResult: AuditSummaryRecord | undefined;
      if (typeof flags.report === 'string' && flags.report.trim()) {
        try {
          auditResult = JSON.parse(await readFile(path.resolve(flags.report), 'utf8')) as AuditSummaryRecord;
        } catch (err) {
          console.error(`Failed to read --report JSON: ${err instanceof Error ? err.message : String(err)}`);
          return 2;
        }
      }
      const signOffStorePath =
        typeof flags['signoff-store'] === 'string' && flags['signoff-store'].trim()
          ? path.resolve(flags['signoff-store'])
          : typeof flags.store === 'string' && flags.store.trim()
            ? path.resolve(flags.store)
            : undefined;
      try {
        const res = await exportVerifiedPcbaPack({
          projectPath: project,
          outZipPath: outZip,
          signOffStorePath,
          profile,
          auditResult,
          gerberZipPath: typeof flags.gerber === 'string' && flags.gerber.trim() ? flags.gerber.trim() : undefined,
          bomCsvPath: typeof flags.bom === 'string' && flags.bom.trim() ? flags.bom.trim() : undefined,
          pnpCsvPath: typeof flags.pnp === 'string' && flags.pnp.trim() ? flags.pnp.trim() : undefined,
          certificateHtmlPath: typeof flags.certificate === 'string' && flags.certificate.trim() ? flags.certificate.trim() : undefined,
          includePcb: flags['include-pcb'] !== false,
        });
        console.log(JSON.stringify(res, null, 2));
        return res.exitCode;
      } catch (err) {
        console.log(JSON.stringify({ allowed: false, status: 'BLOCKED_ERROR', exitCode: 2, error: err instanceof Error ? err.message : String(err) }, null, 2));
        return 2;
      }
    }
    case 'verify-pcba-pack': {
      const zipPath = typeof flags.zip === 'string' && flags.zip.trim() ? flags.zip.trim() : (positional[0] ?? '');
      if (!zipPath) {
        console.error('Usage: eda-bench verify-pcba-pack <release.zip>');
        return 2;
      }
      const res = await verifyPcbaPackZip(zipPath);
      console.log(JSON.stringify(res, null, 2));
      return res.valid ? 0 : 1;
    }
    case 'optimize-bom': {
      const project = typeof flags.project === 'string' && flags.project.trim() ? flags.project.trim() : undefined;
      const bomPath = typeof flags.bom === 'string' && flags.bom.trim() ? path.resolve(flags.bom) : undefined;
      const netlistPath = typeof flags.netlist === 'string' && flags.netlist.trim() ? path.resolve(flags.netlist) : undefined;
      const quantities = parseQtyList(flags.qty);
      if (quantities === null) {
        console.error(`Invalid --qty "${String(flags.qty)}". Expected comma-separated positive integers (e.g. 5,20,100).`);
        return 2;
      }
      if (!project && !bomPath && !netlistPath) {
        console.error('Usage: eda-bench optimize-bom [--project <dir|eprj3>] [--bom <csv>] [--netlist <enet>] [--qty 5,20,100]');
        return 2;
      }
      let netlist: ParsedNetlist | null = null;
      let bom: BomRow[] | null = null;
      let tempDir: string | null = null;
      try {
        if (netlistPath) netlist = parseJlcNetlist(await readFile(netlistPath, 'utf8'));
        if (bomPath) bom = parseFlexibleBomText(await readFile(bomPath));
        if (!netlist && !bom && project) {
          tempDir = await mkdtemp(path.join(os.tmpdir(), 'eda-opt-bom-'));
          const audited = await auditProject({ projectPath: project, outDir: tempDir, verifyLcsc: flags.offline !== true });
          if (audited.report.artifacts.netlistPath) {
            netlist = parseJlcNetlist(await readFile(audited.report.artifacts.netlistPath, 'utf8'));
          }
          if (audited.report.artifacts.bomPath) {
            bom = parseFlexibleBomText(await readFile(audited.report.artifacts.bomPath));
          }
          if (!netlist && !bom) {
            console.log(JSON.stringify({ ok: false, verdict: audited.summary.verdict, error: 'Unable to extract netlist or BOM from project.' }, null, 2));
            return 2;
          }
        }
        const report = optimizeBomForJlcpcb({ netlist, bom, quantities });
        if (typeof flags.out === 'string' && flags.out.trim()) {
          const outPath = path.resolve(flags.out);
          await mkdir(path.dirname(outPath), { recursive: true });
          await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        console.log(JSON.stringify(report, null, 2));
        return 0;
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        return 2;
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    case 'suggest-fixes': {
      const reportPath = typeof flags.report === 'string' && flags.report.trim() ? flags.report.trim() : (positional[0] ?? '');
      if (!reportPath) {
        console.error('Usage: eda-bench suggest-fixes --report <report.json|audit-summary.json> [--profile desktop|strict|automotive]');
        return 2;
      }
      const profile = parseDeratingProfile(flags.profile);
      if (profile === null) {
        console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
        return 2;
      }
      let parsedReport: unknown;
      try {
        parsedReport = JSON.parse(await readFile(path.resolve(reportPath), 'utf8'));
      } catch (err) {
        console.error(`Failed to read/parse --report JSON: ${err instanceof Error ? err.message : String(err)}`);
        return 2;
      }
      if (!parsedReport || typeof parsedReport !== 'object' || Array.isArray(parsedReport)) {
        console.error('Invalid report JSON: expected an object.');
        return 2;
      }
      const plan = buildDeterministicFixPlan(extractFixInputFromReportJson(parsedReport as Record<string, unknown>, profile));
      if (typeof flags.out === 'string' && flags.out.trim()) {
        const outPath = path.resolve(flags.out);
        await mkdir(path.dirname(outPath), { recursive: true });
        await writeFile(outPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      }
      console.log(JSON.stringify(plan, null, 2));
      return 0;
    }
    case 'fuzz-task': {
      const rawSeed = typeof flags.seed === 'string' ? Number.parseInt(flags.seed, 10) : NaN;
      const seed = Number.isFinite(rawSeed) ? rawSeed : 20270212;
      const board =
        typeof flags.board === 'string' && flags.board.trim()
          ? flags.board.trim()
          : 'board-i2c-routed-pcb';
      const family = (typeof flags.family === 'string' ? flags.family : 'auto') as FuzzFaultFamily;
      const { jsonItem, task } = await buildFuzzedTaskForBoard({ repoRoot, board, seed, family });

      let savedTaskPath: string | null = null;
      if (typeof flags.out === 'string' && flags.out.trim()) {
        const outDir = path.resolve(flags.out);
        await mkdir(outDir, { recursive: true });
        savedTaskPath = path.join(outDir, `${jsonItem.id}.json`);
        await writeFile(savedTaskPath, `${JSON.stringify(jsonItem, null, 2)}\n`, 'utf8');
      }

      if (flags.verify === true) {
        return await runVerifyOracle(flags, repoRoot, [task]);
      }

      console.log(JSON.stringify({ seed, board, savedTaskPath, task: jsonItem }, null, 2));
      return 0;
    }
    case 'verify-oracle': {
      return await runVerifyOracle(flags, repoRoot);
    }
    case 'verify-ledger': {
      const filePath = positional[0];
      if (!filePath) {
        console.error('Usage: eda-bench verify-ledger <path/to/events.jsonl>');
        return 2;
      }
      const res = await verifyEventLedger(path.resolve(filePath));
      console.log(JSON.stringify(res, null, 2));
      return res.ok ? 0 : 1;
    }
    case 'edd-eval': {
      const runsDir =
        typeof flags['runs-dir'] === 'string'
          ? path.resolve(flags['runs-dir'])
          : path.join(repoRoot, 'runs');
      const trials = await collectOracleLabeledTrials(runsDir);
      const metrics = computeEddConfusionMetrics(trials);
      const md = renderEddScorecardMarkdown(path.basename(runsDir), metrics);
      if (typeof flags.out === 'string') {
        const outPath = path.resolve(flags.out);
        await mkdir(path.dirname(outPath), { recursive: true });
        await writeFile(outPath, md, 'utf8');
      }
      console.log(JSON.stringify({ runsDir, ...metrics }, null, 2));
      return metrics.calibrationReady ? 0 : 1;
    }
    case 'run-model': {
      const vendor = typeof flags.vendor === 'string' ? flags.vendor : '';
      const taskId = typeof flags.task === 'string' ? flags.task : '';
      if (!vendor || !taskId) {
        console.error('Missing required flags: --vendor <id> --task <task-id>');
        return 2;
      }
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = await resolveTaskRegistry(tasksDir);
      const task = allTasks.find((t) => t.id === taskId);
      if (!task) {
        console.error(`Unknown task id: ${taskId}`);
        return 2;
      }
      const contextMode: ContextMode = flags['context-mode'] === 'raw' ? 'raw' : 'managed';
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `${vendor}-${taskId}-${contextMode}-${Date.now()}`);

      const res = await runReferenceHarness({
        task,
        fixtureDir: path.join(repoRoot, 'fixtures', task.fixtureName),
        outDir,
        vendor,
        model: typeof flags.model === 'string' ? flags.model : undefined,
        baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined,
        apiKeyEnv: typeof flags['api-key-env'] === 'string' ? flags['api-key-env'] : undefined,
        protocol: typeof flags.protocol === 'string' ? (flags.protocol as ProviderProtocol) : undefined,
        contextMode,
        injectFault: flags['no-fault'] !== true,
      });
      console.log(JSON.stringify(res.summary, null, 2));
      if (res.summary.verdict === 'PASS') return 0;
      if (res.summary.verdict === 'FAIL') return 1;
      return 2;
    }
    case 'repair-loop': {
      const vendor = typeof flags.vendor === 'string' ? flags.vendor : '';
      const taskId = typeof flags.task === 'string' ? flags.task : '';
      if (!vendor || !taskId) {
        console.error('Missing required flags: --vendor <id> --task <task-id>');
        return 2;
      }
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = await resolveTaskRegistry(tasksDir);
      const task = allTasks.find((t) => t.id === taskId);
      if (!task) {
        console.error(`Unknown task id: ${taskId}`);
        return 2;
      }
      const maxAttempts =
        typeof flags['max-attempts'] === 'string' ? Number.parseInt(flags['max-attempts'], 10) || 3 : 3;
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `repair-${vendor}-${taskId}-${Date.now()}`);
      const res = await runGuardedRepairLoop({
        task,
        fixtureDir: path.join(repoRoot, 'fixtures', task.fixtureName),
        outDir,
        vendor,
        model: typeof flags.model === 'string' ? flags.model : undefined,
        baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined,
        apiKeyEnv: typeof flags['api-key-env'] === 'string' ? flags['api-key-env'] : undefined,
        protocol: typeof flags.protocol === 'string' ? (flags.protocol as ProviderProtocol) : undefined,
        injectFault: flags['no-fault'] !== true,
        maxAttempts,
        decisionsPath: typeof flags.decisions === 'string' ? path.resolve(flags.decisions) : undefined,
      });
      console.log(
        JSON.stringify(
          {
            summary: res.summary,
            convergence: res.convergence,
            trajectoryPath: res.trajectoryPath,
          },
          null,
          2,
        ),
      );
      if (res.summary.verdict === 'PASS') return 0;
      if (res.summary.verdict === 'FAIL') return 1;
      return 2;
    }
    case 'run-byo': {
      const agentName = typeof flags['agent-name'] === 'string' ? flags['agent-name'] : '';
      const taskId = typeof flags.task === 'string' ? flags.task : '';
      const command = typeof flags.cmd === 'string' ? flags.cmd : '';
      if (!agentName || !taskId || !command) {
        console.error('Missing required flags: --agent-name <name> --task <task-id> --cmd "<command>"');
        return 2;
      }
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = await resolveTaskRegistry(tasksDir);
      const task = allTasks.find((t) => t.id === taskId);
      if (!task) {
        console.error(`Unknown task id: ${taskId}`);
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `byo-${agentName.replace(/[^a-zA-Z0-9_-]/g, '_')}-${taskId}-${Date.now()}`);

      const res = await runByoAgent({
        agentName,
        modelLabel: typeof flags.model === 'string' ? flags.model : 'external-cli',
        command,
        task,
        fixtureDir: path.join(repoRoot, 'fixtures', task.fixtureName),
        outDir,
        contextMode: flags['context-mode'] === 'raw' ? 'raw' : 'managed',
        injectFault: flags['no-fault'] !== true,
      });
      console.log(JSON.stringify(res.summary, null, 2));
      if (res.summary.verdict === 'PASS') return 0;
      if (res.summary.verdict === 'FAIL') return 1;
      return 2;
    }
    case 'report': {
      const runsDir =
        typeof flags['runs-dir'] === 'string' ? path.resolve(flags['runs-dir']) : path.join(repoRoot, 'runs');
      const outDir =
        typeof flags['out-dir'] === 'string' ? path.resolve(flags['out-dir']) : path.join(repoRoot, 'reports');
      const res = await generateReports(runsDir, outDir);
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }
    case 'build-portal': {
      const reportsDir =
        typeof flags['reports-dir'] === 'string'
          ? path.resolve(flags['reports-dir'])
          : path.join(repoRoot, 'reports');
      const outDir =
        typeof flags['out-dir'] === 'string' ? path.resolve(flags['out-dir']) : reportsDir;
      const res = await buildPortalSite({ reportsDir, outDir });
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }
    case 'render-gerber': {
      const gerberPath = typeof flags.gerber === 'string' ? flags.gerber : positional[0];
      if (!gerberPath) {
        console.error('Missing --gerber <path/to/gerber.zip>');
        return 2;
      }
      const absZip = path.resolve(gerberPath);
      const pnpPath = typeof flags.pnp === 'string' ? path.resolve(flags.pnp) : null;
      const outHtml =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(path.dirname(absZip), 'gerber-viewer.html');
      const zipBuf = await readFile(absZip);
      const pnpBuf = pnpPath ? await readFile(pnpPath).catch(() => null) : null;
      const scene = extractGerberScene(zipBuf, pnpBuf);
      const stackup = (() => {
        try {
          return renderGerberStackupSvgs(zipBuf);
        } catch {
          return null;
        }
      })();
      const title = typeof flags.title === 'string' ? flags.title : path.basename(absZip);
      await mkdir(path.dirname(outHtml), { recursive: true });
      await writeFile(outHtml, renderStandaloneGerberViewerHtml(title, scene, [], stackup), 'utf8');
      console.log(
        JSON.stringify(
          {
            ok: true,
            outHtmlPath: outHtml,
            boardSizeMm: `${scene.bounds.widthMm}x${scene.bounds.heightMm}`,
            layers: Object.keys(scene.layers),
            drills: scene.drills.length,
            components: scene.components.length,
            stackupRendered: Boolean(stackup),
            stackupLayers: stackup?.layerCount ?? 0,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    case 'import-kicad': {
      const kicadDir = typeof flags.kicad === 'string' ? flags.kicad : positional[0];
      if (!kicadDir) {
        console.error('Missing --kicad <path/to/kicad-project-dir>');
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `kicad-import-${Date.now()}`);
      const res = await importKicadProject({
        kicadDir,
        outDir,
        projectName: typeof flags['project-name'] === 'string' ? flags['project-name'] : undefined,
        converterScriptPath: typeof flags.converter === 'string' ? flags.converter : undefined,
        runAudit: Boolean(flags.audit),
      });
      console.log(JSON.stringify(res, null, 2));
      return res.ok ? 0 : 1;
    }
    case 'check-pins': {
      const projectPath = typeof flags.project === 'string' ? flags.project : positional[0];
      const contractPath = typeof flags.contract === 'string' ? flags.contract : positional[1];
      if (!projectPath || !contractPath) {
        console.error('Usage: eda-bench check-pins --project <board.eprj3|dir> --contract <pins.h|pin-contract.json> [--out <dir>]');
        return 2;
      }
      const absContract = path.resolve(contractPath);
      const rawContract = await readFile(absContract, 'utf8');
      const spec = absContract.toLowerCase().endsWith('.json')
        ? parsePinContractJson(rawContract)
        : { enabled: true, forbidSharedPinConflicts: true, bindings: parseFirmwarePinHeader(rawContract) };
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `check-pins-${Date.now()}`);
      const audited = await auditProject({ projectPath, outDir });
      if (!audited.report.artifacts.netlistPath) {
        console.error('Failed to export netlist from project.');
        return 2;
      }
      const nl = parseJlcNetlist(await readFile(audited.report.artifacts.netlistPath, 'utf8'));
      const pinResult = evaluatePinContract(nl, spec);
      console.log(
        JSON.stringify(
          {
            projectPath: audited.summary.sourceProjectPath,
            contractPath: absContract,
            verdict: pinResult.passed ? 'PASS' : 'FAIL',
            checkedCount: pinResult.checkedCount,
            failedCount: pinResult.failedCount,
            summary: pinResult.summary,
            findings: pinResult.findings,
            ledgerVerified: audited.ledger.ok,
          },
          null,
          2,
        ),
      );
      return pinResult.passed ? 0 : 1;
    }
    case 'studio': {
      const port = typeof flags.port === 'string' ? Number.parseInt(flags.port, 10) : 4546;
      const workspaceDir = typeof flags.workspace === 'string' ? path.resolve(flags.workspace) : repoRoot;
      const runsDir = typeof flags['runs-dir'] === 'string' ? path.resolve(flags['runs-dir']) : path.join(repoRoot, 'runs');
      const decisionsStorePath =
        typeof flags.decisions === 'string'
          ? path.resolve(flags.decisions)
          : path.join(workspaceDir, '.eda-bench', 'decisions.jsonl');
      const handle = await startStudioServer({
        repoRoot,
        workspaceDir,
        runsDir,
        decisionsStorePath,
        port: Number.isFinite(port) ? port : 4546,
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            url: handle.url,
            host: handle.host,
            port: handle.port,
            workspaceDir,
            runsDir,
            decisionsStorePath,
            note: 'EDA-Bench Studio running on loopback 127.0.0.1. Press Ctrl+C to stop.',
          },
          null,
          2,
        ),
      );
      await new Promise<void>((resolve) => {
        const stop = (): void => {
          void handle.close().finally(() => resolve());
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return 0;
    }
    case 'verify-bom': {
      const project =
        typeof flags.project === 'string' && flags.project
          ? flags.project
          : (positional[0] ?? '');
      if (!project) {
        console.error('Usage: eda-bench verify-bom --project <path.eprj3|dir> [--offline] [--native-only] [--no-native-lib] [--cache <path>] [--out <dir>]');
        return 2;
      }
      const res = await verifyProjectBomWithLcsc({
        projectPath: project,
        offline: flags.offline === true,
        nativeOnly: flags['native-only'] === true,
        useNativeLib: flags['no-native-lib'] !== true,
        cachePath: typeof flags.cache === 'string' ? path.resolve(flags.cache) : undefined,
        outDir: typeof flags.out === 'string' ? path.resolve(flags.out) : undefined,
      });
      console.log(JSON.stringify(res, null, 2));
      return res.truth.passed ? 0 : 1;
    }
    case 'search-lib': {
      const query = positional.join(' ').trim();
      if (!query) {
        console.error('Usage: eda-bench search-lib <query> [--limit 8] [--native-only]');
        return 2;
      }
      const limit = typeof flags.limit === 'string' ? Math.max(1, Math.min(20, Number.parseInt(flags.limit, 10) || 8)) : 8;
      const client = new DualSourceLcscCatalogClient({ nativeOnly: flags['native-only'] === true });
      const items = await client.searchByKeyword(query, limit);
      console.log(
        JSON.stringify(
          {
            query,
            count: items.length,
            nativeCount: items.filter((i) => i.source === 'jlc-native' || i.source === 'jlc-native+mirror').length,
            items,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    case 'export-mfg': {
      const project =
        typeof flags.project === 'string' && flags.project
          ? flags.project
          : (positional[0] ?? '');
      if (!project) {
        console.error('Usage: eda-bench export-mfg --project <path.eprj3|dir> [--strict-extended] [--out <dir>]');
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `mfg-pack-${Date.now()}`);
      const res = await exportManufacturePack({
        projectPath: project,
        outDir,
        strictExtended: flags['strict-extended'] === true,
      });
      console.log(JSON.stringify(res, null, 2));
      return res.familyAudit.passed && res.gate.passed ? 0 : 1;
    }
    case 'verify-board': {
      const project = typeof flags.project === 'string' ? flags.project : positional[0];
      const contractId = typeof flags.contract === 'string' ? flags.contract : undefined;
      if (!project && !contractId) {
        console.error('Usage: eda-bench verify-board --project <path.eprj3|dir> [--include-pcb] [--verify-lcsc] [--store <decisions.jsonl>] [--photo <dslr.jpg>] [--out <dir>]');
        return 2;
      }
      const profile = parseDeratingProfile(flags.profile);
      if (profile === null) {
        console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `verify-board-${Date.now()}`);
      const res = await verifyBoardUnified({
        projectPath: project ? path.resolve(project) : undefined,
        contractId,
        photoPath: typeof flags.photo === 'string' ? path.resolve(flags.photo) : undefined,
        vendorId: typeof flags.vendor === 'string' ? flags.vendor : undefined,
        modelOverride: typeof flags.model === 'string' ? flags.model : undefined,
        includePcb: flags['include-pcb'] === true,
        verifyLcsc: flags['verify-lcsc'] !== false,
        profile,
        decisionsStorePath: typeof flags.store === 'string' ? path.resolve(flags.store) : undefined,
        signOffStorePath:
          typeof flags['signoff-store'] === 'string' && flags['signoff-store'].trim()
            ? path.resolve(flags['signoff-store'])
            : undefined,
        outDir,
      });
      try {
        await syncVerifyBoardToStudioWorkspace(path.join(repoRoot, 'runs'), {
          boardName: res.boardName,
          projectPath: project ? path.resolve(project) : undefined,
          contractId,
          expectedBom: res.expectedBom,
          designAuditDetail: res.designAuditDetail,
        });
      } catch {
        // Best-effort Studio live sync
      }
      console.log(JSON.stringify(res, null, 2));
      if (res.scorecard.overallGate === 'INFRA_ERROR') return 2;
      if (res.scorecard.overallGate === 'ACTION_REQUIRED') return 1;
      return 0;
    }
    case 'inspect-photo': {
      const photoPath = typeof flags.photo === 'string' ? flags.photo : positional[0];
      if (!photoPath) {
        console.error('Usage: eda-bench inspect-photo --photo <dslr.jpg|png> [--project <path.eprj3|dir> | --contract pico-2w|xiaobao-rk3566|rk3568] [--vendor ollama|google] [--model <name>] [--out <dir>]');
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `inspect-photo-${Date.now()}`);
      const res = await verifyBoardUnified({
        projectPath: typeof flags.project === 'string' ? path.resolve(flags.project) : undefined,
        contractId: typeof flags.contract === 'string' ? flags.contract : undefined,
        photoPath: path.resolve(photoPath),
        vendorId: typeof flags.vendor === 'string' ? flags.vendor : 'ollama',
        modelOverride: typeof flags.model === 'string' ? flags.model : undefined,
        verifyLcsc: flags.offline !== true,
        outDir,
      });
      try {
        await syncVerifyBoardToStudioWorkspace(path.join(repoRoot, 'runs'), {
          boardName: res.boardName,
          projectPath: typeof flags.project === 'string' ? path.resolve(flags.project) : undefined,
          contractId: typeof flags.contract === 'string' ? flags.contract : undefined,
          expectedBom: res.expectedBom,
          designAuditDetail: res.designAuditDetail,
        });
      } catch {
        // Best-effort Studio live sync
      }
      console.log(JSON.stringify(res, null, 2));
      if (res.scorecard.overallGate === 'INFRA_ERROR') return 2;
      if (res.scorecard.overallGate === 'ACTION_REQUIRED') return 1;
      return 0;
    }
    case 'watch': {
      let projectPath = typeof flags.project === 'string' ? flags.project : positional[0];
      if (!projectPath) {
        const gui = await discoverActiveJlcGuiProjects();
        if (gui.summary.watchableProjects.length > 0) {
          projectPath = gui.summary.watchableProjects[0]!.projectPath;
          console.error(
            `[eda-bench watch] Auto-attached to open JLCEDA Pro GUI project: ${projectPath} (session ${gui.summary.watchableProjects[0]!.sessionId})`,
          );
        } else {
          console.error(
            'No open JLCEDA Pro GUI .eprj3 project detected. Open a .eprj3 project in JLCEDA Pro or pass --project <path.eprj3|dir>.',
          );
          return 2;
        }
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `watch-${Date.now()}`);
      const debounceMs = typeof flags['debounce-ms'] === 'string' ? Number(flags['debounce-ms']) || 600 : 600;
      const once = flags.once === true;
      const handle = await startEprj3Watch({
        projectPath: path.resolve(projectPath),
        outDir,
        includePcb: flags['include-pcb'] === true,
        verifyLcsc: flags['verify-lcsc'] === true,
        decisionsStorePath: typeof flags.store === 'string' ? path.resolve(flags.store) : undefined,
        debounceMs,
        runInitialCheck: true,
        onEvent: (ev) => {
          if (ev.type === 'cycle_done') {
            console.log(
              JSON.stringify({
                event: 'watch_cycle',
                cycle: ev.result.snapshot.cycleNumber,
                verdict: ev.result.snapshot.verdict,
                score: ev.result.snapshot.score,
                severity: ev.result.delta.severity,
                headline: ev.result.delta.headline,
                fastL1Errors: ev.result.snapshot.fastL1Errors,
                decisionBlocked: ev.result.snapshot.decisionBlocked,
                certificateHtmlPath: ev.result.audit.summary.certificateHtmlPath,
              }),
            );
          } else if (ev.type === 'fast_l1') {
            console.error(
              `[eda-bench watch][L1] checked ${ev.results.length} file(s), errors=${ev.totalErrors}`,
            );
          } else if (ev.type === 'change_detected') {
            console.error(`[eda-bench watch] ${ev.reasonSummary}`);
          } else if (ev.type === 'error') {
            console.error(`[eda-bench watch][ERROR] ${ev.message}`);
          }
        },
      });
      if (once) {
        const latest = handle.getLatest();
        await handle.stop();
        return latest && latest.snapshot.verdict === 'PASS' && !latest.snapshot.decisionBlocked ? 0 : 1;
      }
      console.error(`[eda-bench watch] Watching ${handle.projectDir} (${handle.watchedDirs.length} dirs). Press Ctrl+C to stop.`);
      await new Promise<void>((resolve) => {
        const done = (): void => {
          void handle.stop().finally(resolve);
        };
        process.once('SIGINT', done);
        process.once('SIGTERM', done);
      });
      return 0;
    }
    case 'dual-mcp': {
      if (flags.verify === true) {
        const res = await verifyDualMcpLive({
          repoRoot,
          outDir: typeof flags.out === 'string' ? path.resolve(flags.out) : undefined,
        });
        console.log(JSON.stringify(res, null, 2));
        return res.synergy.ready ? 0 : 1;
      }
      const det = await detectCli();
      const bundle = buildDualMcpConfigs({
        edaBenchEntryPath: path.join(repoRoot, 'dist', 'cli.js'),
        lcedaCommand: det.ok && det.executable ? det.executable : 'lceda-pro',
      });
      console.log(JSON.stringify({ cliDetected: det.ok, cliVersion: det.version, ...bundle }, null, 2));
      return 0;
    }
    case 'extension': {
      const sub = (positional[0] ?? 'build').toLowerCase();
      const studioUrl = typeof flags['studio-url'] === 'string' ? flags['studio-url'] : undefined;
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', 'extension');
      if (sub === 'build') {
        const res = await buildCompanionEextPackage({ outDir, studioUrl, writeUnpacked: true });
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      if (sub === 'install') {
        const res = await installCompanionEextIntoJlc({
          outDir,
          studioUrl,
          verifyInvoke: flags['no-verify-invoke'] !== true,
        });
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      if (sub === 'uninstall') {
        const res = await uninstallCompanionEextFromJlc();
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      console.error(`Unknown extension subcommand: ${sub} (expected build | install | uninstall)`);
      return 2;
    }
    case 'eval-suite': {
      const suiteId = typeof flags.suite === 'string' ? flags.suite : positional[0] ?? '';
      if (!suiteId || suiteId === 'list') {
        console.log(JSON.stringify({ suites: listSuiteProfiles() }, null, 2));
        return 0;
      }
      const vendor = typeof flags.vendor === 'string' ? flags.vendor : undefined;
      const byoCmd = typeof flags['byo-cmd'] === 'string' ? flags['byo-cmd'] : typeof flags.cmd === 'string' ? flags.cmd : undefined;
      if (!vendor && !byoCmd) {
        console.error('Missing required flag: --vendor <id> or --byo-cmd "<command>"');
        return 2;
      }
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `suite-${suiteId}-${Date.now()}`);
      const res = await runEvaluationSuite({
        suiteId,
        outDir,
        repoRoot,
        tasksDir: typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined,
        vendor,
        model: typeof flags.model === 'string' ? flags.model : undefined,
        baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined,
        apiKeyEnv: typeof flags['api-key-env'] === 'string' ? flags['api-key-env'] : undefined,
        protocol: typeof flags.protocol === 'string' ? (flags.protocol as ProviderProtocol) : undefined,
        byoCmd,
        byoName: typeof flags['byo-name'] === 'string' ? flags['byo-name'] : typeof flags['agent-name'] === 'string' ? flags['agent-name'] : undefined,
        contextMode: flags['context-mode'] === 'raw' ? 'raw' : 'managed',
        resume: flags.resume === true,
        timeoutSec: typeof flags['timeout-sec'] === 'string' ? Number(flags['timeout-sec']) : undefined,
      });
      console.log(JSON.stringify(res, null, 2));
      return res.errorCount > 0 ? 2 : res.failCount > 0 ? 1 : 0;
    }
    case 'compare-runs': {
      const baseline = typeof flags.baseline === 'string' ? flags.baseline : positional[0] ?? '';
      const candidate = typeof flags.candidate === 'string' ? flags.candidate : positional[1] ?? '';
      if (!baseline || !candidate) {
        console.error('Usage: eda-bench compare-runs --baseline <dir|vendor> --candidate <dir|vendor> [--runs-dir <dir>] [--fail-on-regression] [--out <file.md>]');
        return 2;
      }
      const res = await compareRunsFromDisk({
        baseline,
        candidate,
        runsDir: typeof flags['runs-dir'] === 'string' ? flags['runs-dir'] : path.join(repoRoot, 'runs', 'm3a'),
        contextMode: flags['context-mode'] === 'raw' ? 'raw' : flags['context-mode'] === 'managed' ? 'managed' : undefined,
        outPath: typeof flags.out === 'string' ? flags.out : undefined,
      });
      console.log(JSON.stringify({ comparison: res.comparison, outPath: res.outPath }, null, 2));
      if (flags['fail-on-regression'] === true && res.comparison.ciGate === 'REGRESSION') {
        return 1;
      }
      return 0;
    }
    case 'locate': {
      const splitCsv = (v: unknown): string[] =>
        typeof v === 'string'
          ? v
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const components = splitCsv(flags.designator ?? positional[0]);
      const nets = splitCsv(flags.net);
      const pins = splitCsv(flags.pin);
      const xMm = typeof flags['x-mm'] === 'string' ? Number(flags['x-mm']) : NaN;
      const yMm = typeof flags['y-mm'] === 'string' ? Number(flags['y-mm']) : NaN;
      const markers = Number.isFinite(xMm) && Number.isFinite(yMm) ? [{ xMm, yMm }] : [];
      const sevRaw = typeof flags.severity === 'string' ? flags.severity : undefined;
      const severity: CrossProbeSeverity | undefined =
        sevRaw === 'error' || sevRaw === 'warn' || sevRaw === 'info' || sevRaw === 'success' ? sevRaw : undefined;
      const docRaw = typeof flags['doc-kind'] === 'string' ? flags['doc-kind'] : undefined;
      const docKind: CrossProbeDocKind | undefined =
        docRaw === 'sch' || docRaw === 'pcb' || docRaw === 'auto' ? docRaw : undefined;

      const res = await locateInLiveEditor({
        target: {
          components: components.length > 0 ? components : undefined,
          nets: nets.length > 0 ? nets : undefined,
          pins: pins.length > 0 ? pins : undefined,
          markers: markers.length > 0 ? markers : undefined,
          severity,
          docKind,
          message: typeof flags.message === 'string' ? flags.message : undefined,
          clearMarkers: flags['clear-markers'] === true,
          zoom: flags['no-zoom'] !== true,
        },
        fromReportPath: typeof flags['from-report'] === 'string' ? flags['from-report'] : undefined,
        sessionId: typeof flags.session === 'string' ? flags.session : undefined,
        projectPath: typeof flags.project === 'string' ? flags.project : undefined,
        allowHeadlessProbe: flags['headless-probe'] === true,
      });
      console.log(JSON.stringify(res, null, 2));
      return res.ok ? 0 : 1;
    }
    case 'eval-skill': {
      const projectPath = typeof flags.project === 'string' ? flags.project : (positional[0] ?? '');
      const skillPath = typeof flags.skill === 'string' ? flags.skill : (positional[1] ?? '');
      if (!projectPath || !skillPath) {
        console.error(
          'Usage: eda-bench eval-skill --project <dir|eprj3> --skill <SKILL.md> [--agent codex|claude|cursor|opencode|gemini] [--task <task-id>] [--include-pcb] [--verify-lcsc] [--out <dir>]',
        );
        return 2;
      }
      const taskId = typeof flags.task === 'string' ? flags.task : undefined;
      const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
      const allTasks = taskId ? await resolveTaskRegistry(tasksDir) : TASK_REGISTRY;
      const task = taskId ? allTasks.find((t) => t.id === taskId) : undefined;
      if (taskId && !task) {
        console.error(`Unknown task id: ${taskId}`);
        return 2;
      }
      const rawAgent = typeof flags.agent === 'string' ? flags.agent.trim().toLowerCase() : undefined;
      const agentId = rawAgent === 'cursor' ? 'cursor-agent' : rawAgent;
      const outDir =
        typeof flags.out === 'string'
          ? path.resolve(flags.out)
          : path.join(repoRoot, 'runs', `eval-skill-${Date.now()}`);
      const timeoutMs =
        typeof flags['timeout-ms'] === 'string' && Number.isFinite(Number(flags['timeout-ms']))
          ? Number(flags['timeout-ms'])
          : undefined;
      const res = await runSkillAbBenchmark({
        repoRoot,
        projectPath,
        skillPath,
        agentId,
        customCommand: typeof flags['custom-cmd'] === 'string' ? flags['custom-cmd'] : undefined,
        task,
        includePcb: flags['include-pcb'] === true,
        verifyLcsc: flags['verify-lcsc'] === true,
        outDir,
        timeoutMs,
      });
      console.log(
        JSON.stringify(
          {
            verdict: res.report.comparison.verdict,
            scoreDelta: res.report.comparison.scoreDelta,
            durationDeltaMs: res.report.comparison.durationDeltaMs,
            layersFixed: res.report.comparison.layersFixed,
            layersRegressed: res.report.comparison.layersRegressed,
            findingsResolved: res.report.comparison.findingsResolved,
            findingsIntroduced: res.report.comparison.findingsIntroduced,
            suggestionsCount: res.report.suggestions.length,
            reportJsonPath: res.reportJsonPath,
            reportMdPath: res.reportMdPath,
            suggestedPatchPath: res.suggestedPatchPath,
          },
          null,
          2,
        ),
      );
      if (res.report.comparison.verdict === 'INFRA_ERROR') return 2;
      if (res.report.comparison.verdict === 'SKILL_REGRESSED') return 1;
      return 0;
    }
    case 'check-geometry': {
      const basePath = typeof flags.base === 'string' ? flags.base.trim() : '';
      const headPath = typeof flags.head === 'string' ? flags.head.trim() : '';
      if (!basePath || !headPath) {
        console.error(
          'Usage: eda-bench check-geometry --base <dir|eprj3> --head <dir|eprj3> [--fixed J1,USB1] [--auto-lock-connectors]',
        );
        return 2;
      }
      const fixedDesignators =
        typeof flags.fixed === 'string'
          ? flags.fixed.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const autoLockConnectors = flags['auto-lock-connectors'] === true;
      try {
        const baseTarget = await resolveProjectEpcb2(basePath);
        const headTarget = await resolveProjectEpcb2(headPath);
        if (!baseTarget.epcb2Path || !headTarget.epcb2Path) {
          const missing = !baseTarget.epcb2Path ? `base (${basePath})` : `head (${headPath})`;
          console.log(JSON.stringify({ passed: false, error: `Missing .epcb2 PCB file in ${missing}.` }, null, 2));
          return 2;
        }
        const basePcb = parseEpcb2Geometry(await readFile(baseTarget.epcb2Path, 'utf8'));
        const headPcb = parseEpcb2Geometry(await readFile(headTarget.epcb2Path, 'utf8'));
        const snapOpts = { fixedDesignators, autoLockConnectors };
        const result = detectProtectedGeometryTampering(
          captureProtectedGeometrySnapshot(basePcb, snapOpts),
          captureProtectedGeometrySnapshot(headPcb, snapOpts),
        );
        console.log(
          JSON.stringify(
            {
              basePcbPath: baseTarget.epcb2Path,
              headPcbPath: headTarget.epcb2Path,
              fixedDesignators,
              autoLockConnectors,
              ...result,
            },
            null,
            2,
          ),
        );
        return result.passed ? 0 : 1;
      } catch (err) {
        console.log(JSON.stringify({ passed: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
        return 2;
      }
    }
    case 'check-fit': {
      const projectPath = typeof flags.project === 'string' && flags.project.trim() ? flags.project.trim() : (positional[0] ?? '');
      if (!projectPath) {
        console.error(
          'Usage: eda-bench check-fit --project <dir|eprj3> [--ceiling-mm N] [--min-clearance-mm N] [--profile desktop|strict|automotive]',
        );
        return 2;
      }
      const profile = parseDeratingProfile(flags.profile);
      if (profile === null) {
        console.error(`Invalid --profile "${String(flags.profile)}". Expected desktop | strict | automotive.`);
        return 2;
      }
      let enclosureCeilingMm: number | undefined;
      if (typeof flags['ceiling-mm'] === 'string') {
        const n = Number(flags['ceiling-mm']);
        if (!Number.isFinite(n) || n <= 0) {
          console.error(`Invalid --ceiling-mm "${flags['ceiling-mm']}". Expected a positive number.`);
          return 2;
        }
        enclosureCeilingMm = n;
      }
      let minPlugClearanceMm: number | undefined;
      if (typeof flags['min-clearance-mm'] === 'string') {
        const n = Number(flags['min-clearance-mm']);
        if (!Number.isFinite(n) || n < 0) {
          console.error(`Invalid --min-clearance-mm "${flags['min-clearance-mm']}". Expected a non-negative number.`);
          return 2;
        }
        minPlugClearanceMm = n;
      }
      try {
        const target = await resolveProjectEpcb2(projectPath);
        const pcb = target.epcb2Path ? parseEpcb2Geometry(await readFile(target.epcb2Path, 'utf8')) : null;
        const explicitNetlist = typeof flags.netlist === 'string' && flags.netlist.trim() ? flags.netlist.trim() : undefined;
        const { netlist, netlistPath } = await loadOptionalProjectNetlist(target.projectDir, explicitNetlist);
        const result = evaluateMechanicalFit({
          pcb,
          netlist,
          enclosureCeilingMm,
          minPlugClearanceMm,
          profile: profile ?? 'desktop',
        });
        console.log(
          JSON.stringify(
            {
              projectPath: path.resolve(projectPath),
              pcbPath: target.epcb2Path,
              netlistPath,
              ...result,
            },
            null,
            2,
          ),
        );
        return result.status === 'FAIL' ? 1 : 0;
      } catch (err) {
        console.log(JSON.stringify({ status: 'ERROR', passed: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
        return 2;
      }
    }
    case 'closure-metrics': {
      const runsDir = typeof flags['runs-dir'] === 'string' && flags['runs-dir'].trim() ? flags['runs-dir'].trim() : (positional[0] ?? '');
      if (!runsDir) {
        console.error('Usage: eda-bench closure-metrics --runs-dir <dir> [--out <report.md>]');
        return 2;
      }
      try {
        const absRunsDir = path.resolve(runsDir);
        const { trials, filesScanned } = await collectClosureTrialsFromDir(absRunsDir);
        const metrics = computeClosureMetrics(trials);
        const leaderboard = buildVendorClosureLeaderboard(trials);
        const title = typeof flags.title === 'string' && flags.title.trim() ? flags.title.trim() : undefined;
        let outMarkdownPath: string | undefined;
        if (typeof flags.out === 'string' && flags.out.trim()) {
          outMarkdownPath = path.resolve(flags.out.trim());
          await mkdir(path.dirname(outMarkdownPath), { recursive: true });
          await writeFile(outMarkdownPath, renderClosureMetricsMarkdown(metrics, title), 'utf8');
        }
        console.log(
          JSON.stringify(
            {
              runsDir: absRunsDir,
              filesScanned,
              trialCount: trials.length,
              metrics,
              leaderboard,
              ...(outMarkdownPath ? { outMarkdownPath } : {}),
            },
            null,
            2,
          ),
        );
        return 0;
      } catch (err) {
        console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }, null, 2));
        return 2;
      }
    }
    case 'mcp': {
      const server = createMcpStdioServer({ deps: { repoRoot } });
      await server.start();
      return 0;
    }
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      return 0;
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      return 2;
  }
}

async function runVerifyOracle(
  flags: Record<string, string | boolean>,
  repoRoot: string,
  explicitTasks?: TaskSpec[],
): Promise<number> {
  const tasksDir = typeof flags['tasks-dir'] === 'string' ? flags['tasks-dir'] : undefined;
  const registry = explicitTasks ? explicitTasks : await resolveTaskRegistry(tasksDir);
  const taskId = typeof flags.task === 'string' ? flags.task : undefined;
  const tasks = explicitTasks
    ? explicitTasks
    : taskId
      ? registry.filter((t) => t.id === taskId)
      : registry;
  if (tasks.length === 0) {
    console.error(`Unknown task id: ${taskId}`);
    return 2;
  }

  const baseOut =
    typeof flags.out === 'string'
      ? path.resolve(flags.out)
      : path.join(repoRoot, 'runs', `oracle-${Date.now()}`);

  const detection = await detectCli();
  if (!detection.ok) {
    console.error('CLI detection failed:', detection.warnings.join('; '));
    return 2;
  }

  const results: Array<{
    taskId: string;
    goldenVerdict: string;
    faultedVerdict: string;
    expectedFaultLayer: string;
    actualFaultLayers: string[];
    ledgerVerified: boolean;
    oracleOk: boolean;
  }> = [];

  let allOk = true;
  for (const task of tasks) {
    const fixtureDir = path.join(repoRoot, 'fixtures', task.fixtureName);
    const goldenOut = path.join(baseOut, task.id, 'golden');
    const goldenSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-golden-${Date.now()}`);
    let goldenReport;
    try {
      goldenReport = await judgeProject({
        eprj3Path: goldenSb.eprj3Path,
        outDir: goldenOut,
        task,
        runId: `${task.id}-golden`,
      });
    } finally {
      await goldenSb.cleanup();
    }

    const goldenLedger = await verifyEventLedger(path.join(goldenOut, 'events.jsonl'));
    const gL4 = goldenReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const gChecked = Number(gL4?.metrics.assertionsChecked ?? 0);
    const gFailed = Number(gL4?.metrics.assertionsFailed ?? 0);
    const goldenSummary: TrialSummaryRecord = {
      runId: goldenReport.runId,
      timestamp: goldenReport.timestamp,
      vendor: 'Oracle (Golden Reference)',
      model: 'golden-fixture',
      agentKind: 'oracle',
      contextMode: 'managed',
      taskId: task.id,
      taskCategory: task.category,
      expectedVerdict: 'PASS',
      verdict: goldenReport.verdict,
      score: goldenReport.score,
      failureMode: classifyFailure(goldenReport).primary,
      totalDurationMs: goldenReport.totalDurationMs,
      inputTokens: 0,
      outputTokens: 0,
      estimatedUsd: 0,
      turns: 0,
      toolCalls: 0,
      failedToolCalls: 0,
      constraintRetentionPct: gChecked > 0 ? Number((((gChecked - gFailed) / gChecked) * 100).toFixed(1)) : 100,
      ledgerVerified: goldenLedger.ok,
      reproCommand: `node dist/cli.js verify-oracle --task ${task.id}`,
    };
    await writeFile(path.join(goldenOut, 'trial-summary.json'), `${JSON.stringify(goldenSummary, null, 2)}\n`, 'utf8');

    let faultedVerdict = 'SKIPPED';
    let actualFaultLayers: string[] = [];
    let faultOk = true;
    let faultLedgerOk = true;

    if (task.faultInjection) {
      const faultOut = path.join(baseOut, task.id, 'fault');
      const faultSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${task.id}-fault-${Date.now()}`);
      try {
        await task.faultInjection.apply(faultSb.sandboxDir);
        const faultReport = await judgeProject({
          eprj3Path: faultSb.eprj3Path,
          outDir: faultOut,
          task,
          runId: `${task.id}-fault`,
        });
        faultedVerdict = faultReport.verdict;
        actualFaultLayers = faultReport.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer);
        faultOk =
          faultReport.verdict === 'FAIL' &&
          actualFaultLayers.includes(task.faultInjection.expectedFailingLayer);
        faultLedgerOk = (await verifyEventLedger(path.join(faultOut, 'events.jsonl'))).ok;
      } finally {
        await faultSb.cleanup();
      }
    }

    const ledgerVerified = goldenLedger.ok && faultLedgerOk;
    const oracleOk = goldenReport.verdict === 'PASS' && faultOk && ledgerVerified;
    if (!oracleOk) allOk = false;
    results.push({
      taskId: task.id,
      goldenVerdict: goldenReport.verdict,
      faultedVerdict,
      expectedFaultLayer: task.faultInjection?.expectedFailingLayer ?? 'NONE',
      actualFaultLayers,
      ledgerVerified,
      oracleOk,
    });
  }

  const driver = new LcedaCliDriver(detection.executable);
  const sessList = await driver.listSessions();
  const sessionEval = evaluateSessionListEnvelope(sessList);
  const sessionListKnown = sessionEval.ok;
  const zeroLeaked = sessionListKnown && sessionEval.activeSessionsRemaining === 0;

  console.log(
    JSON.stringify(
      {
        oraclePassed: allOk && zeroLeaked,
        tasksVerified: results.length,
        sessionListStatus: sessionListKnown ? 'verified' : 'unknown',
        sessionListError: sessionEval.error ?? null,
        activeSessionsRemaining: sessionEval.activeSessionsRemaining,
        outDir: baseOut,
        results,
      },
      null,
      2,
    ),
  );
  if (!sessionListKnown) return 2;
  return allOk && zeroLeaked ? 0 : 1;
}

const VALID_CLOSURE_VERDICTS = new Set<Verdict>(['PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR']);
const VALID_CLOSURE_DIMS = new Set<ClosureFailureDimension>(['build', 'works', 'fits', 'craft', 'supply', 'tamper']);
const NON_TRIAL_JSON_NAMES = new Set([
  'closure-metrics.json', 'derating.json', 'lcsc-truth.json', 'power-tree.json', 'fab-signoff.json',
  'auto-board-audit.json', 'bom-optimization.json', 'fix-plan.json', 'mechanical-fit.json',
  'post-layout-parasitics.json', 'stackup.json', 'diff-report.json', 'package.json',
]);

async function resolveProjectEpcb2(inputPath: string): Promise<{ epcb2Path: string | null; projectDir: string; eprj3Path: string | null }> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isFile()) {
    if (abs.toLowerCase().endsWith('.epcb2')) return { epcb2Path: abs, projectDir: path.dirname(abs), eprj3Path: null };
    if (abs.toLowerCase().endsWith('.eprj3')) {
      const files = await discoverEprj3Files(abs);
      return { epcb2Path: files.epcb2Files[0] ?? null, projectDir: files.projectDir, eprj3Path: files.eprj3Path };
    }
    throw new Error(`Expected a .eprj3, .epcb2, or project directory, got: ${abs}`);
  }
  const entries = (await readdir(abs)).sort();
  const eprj3s = entries.filter((f) => f.toLowerCase().endsWith('.eprj3'));
  if (eprj3s.length === 1) {
    const eprj3Path = path.join(abs, eprj3s[0]!);
    const files = await discoverEprj3Files(eprj3Path);
    const direct = entries.find((f) => f.toLowerCase().endsWith('.epcb2'));
    return { epcb2Path: files.epcb2Files[0] ?? (direct ? path.join(abs, direct) : null), projectDir: abs, eprj3Path };
  }
  if (eprj3s.length > 1) {
    throw new Error(`Expected 1 .eprj3 file in ${abs}, found ${eprj3s.length}. Pass explicit file path.`);
  }
  const direct = entries.find((f) => f.toLowerCase().endsWith('.epcb2'));
  if (direct) return { epcb2Path: path.join(abs, direct), projectDir: abs, eprj3Path: null };
  try {
    const pcbEntries = (await readdir(path.join(abs, 'pcb'))).sort();
    const nested = pcbEntries.find((f) => f.toLowerCase().endsWith('.epcb2'));
    if (nested) return { epcb2Path: path.join(abs, 'pcb', nested), projectDir: abs, eprj3Path: null };
  } catch {
    // no pcb/ directory
  }
  throw new Error(`No .eprj3 or .epcb2 file found in directory: ${abs}`);
}

async function loadOptionalProjectNetlist(
  projectDir: string,
  explicitNetlistPath?: string,
): Promise<{ netlist: ParsedNetlist | null; netlistPath: string | null }> {
  if (explicitNetlistPath) {
    const abs = path.resolve(explicitNetlistPath);
    return { netlist: parseJlcNetlist(await readFile(abs, 'utf8')), netlistPath: abs };
  }
  for (const dir of [projectDir, path.join(projectDir, 'artifacts')]) {
    try {
      const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith('.enet')).sort();
      if (files[0]) {
        const abs = path.join(dir, files[0]);
        return { netlist: parseJlcNetlist(await readFile(abs, 'utf8')), netlistPath: abs };
      }
    } catch {
      // optional
    }
  }
  return { netlist: null, netlistPath: null };
}

function inferDimsFromCode(code: string): ClosureFailureDimension[] {
  const c = code.trim().toUpperCase();
  if (c.startsWith('GEOM_')) return ['tamper'];
  if (c.startsWith('MECH_')) return ['fits'];
  if (c.startsWith('LCSC_') || c.startsWith('BOM_OPT_') || c === 'BOM_DERATING_COST' || c === 'MISSING_COMPONENT') return ['supply'];
  if (c.startsWith('PCB_SILKSCREEN_') || c.startsWith('PCB_ACUTE_') || c === 'FAB_POLARIZED_ROTATION_DRIFT' || c === 'FAB_PNP_NON_ORTHOGONAL_ROT') return ['craft'];
  if (c.startsWith('POST_LAYOUT_') || c.startsWith('RETURN_PATH_') || c.startsWith('L4_') || c.startsWith('NET_') || c === 'PHYSICS_SIM_VIOLATION' || c === 'TOPOLOGY_DISCONNECT' || c === 'POWER_SHORT' || c === 'PIN_CONTRACT_DRIFT' || c === 'PCB_PI_SI_VIOLATION') return ['works'];
  if (c.startsWith('L1_') || c.startsWith('FORMAT_') || c.startsWith('PCB_') || c.startsWith('SCH_DRC') || c.startsWith('DFM_') || c.startsWith('FAB_') || c === 'COMPONENT_OVERLAP' || c === 'ELECTRICAL_DRC' || c === 'LAYOUT_OVERLAP') return ['build'];
  return [];
}

function normalizeClosureTrialObject(
  obj: Record<string, unknown>,
  siblingReport?: Record<string, unknown> | null,
): ClosureTrialRecord | null {
  const rawVerdict = typeof obj.finalVerdict === 'string' ? obj.finalVerdict : typeof obj.verdict === 'string' ? obj.verdict : '';
  if (!VALID_CLOSURE_VERDICTS.has(rawVerdict as Verdict)) return null;
  const finalVerdict = rawVerdict as Verdict;
  const taskId =
    typeof obj.taskId === 'string' && obj.taskId.trim()
      ? obj.taskId.trim()
      : obj.schemaVersion === 'eda-bench.audit-summary/v1' && typeof obj.projectName === 'string' && obj.projectName.trim()
        ? obj.projectName.trim()
        : '';
  if (!taskId) return null;

  const layers = Array.isArray(obj.layers)
    ? (obj.layers as Array<Record<string, unknown>>)
    : siblingReport && Array.isArray(siblingReport.layers)
      ? (siblingReport.layers as Array<Record<string, unknown>>)
      : null;

  let drcPassed: boolean | undefined = typeof obj.drcPassed === 'boolean' ? obj.drcPassed : undefined;
  if (drcPassed === undefined && layers) {
    const l3 = layers.find((l) => l && (l.layer === 'L3_DRC' || l.layer === 'L3'));
    const l3State =
      typeof l3?.verdict === 'string'
        ? l3.verdict
        : typeof l3?.status === 'string'
          ? l3.status
          : undefined;
    if (l3State === 'PASS') drcPassed = true;
    else if (l3State === 'FAIL') drcPassed = false;
  } else if (drcPassed === undefined) {
    const explicitL3 =
      typeof obj.l3Status === 'string'
        ? obj.l3Status
        : typeof obj.l3Verdict === 'string'
          ? obj.l3Verdict
          : undefined;
    if (explicitL3 === 'PASS') {
      drcPassed = true;
    } else if (explicitL3 === 'FAIL') {
      drcPassed = false;
    } else if (typeof obj.drcErrors === 'number') {
      if (obj.drcErrors > 0) drcPassed = false;
      else if (finalVerdict === 'PASS') drcPassed = true;
    }
  }

  let failureDimensions: ClosureFailureDimension[] | undefined;
  if (Array.isArray(obj.failureDimensions)) {
    failureDimensions = obj.failureDimensions.filter(
      (d): d is ClosureFailureDimension => typeof d === 'string' && VALID_CLOSURE_DIMS.has(d as ClosureFailureDimension),
    );
  } else if (finalVerdict !== 'PASS') {
    const dims = new Set<ClosureFailureDimension>();
    if (typeof obj.failureMode === 'string') {
      for (const d of inferDimsFromCode(obj.failureMode)) dims.add(d);
    }
    if (layers) {
      for (const l of layers) {
        if (!Array.isArray(l.findings)) continue;
        for (const f of l.findings as Array<Record<string, unknown>>) {
          if (f?.severity === 'error' && typeof f.code === 'string') {
            for (const d of inferDimsFromCode(f.code)) dims.add(d);
          }
        }
      }
    }
    if (dims.size > 0) failureDimensions = [...dims];
  }

  return {
    taskId,
    ...(typeof obj.vendor === 'string' && obj.vendor.trim() ? { vendor: obj.vendor.trim() } : {}),
    ...(typeof obj.model === 'string' && obj.model.trim() ? { model: obj.model.trim() } : {}),
    ...(typeof obj.attemptIndex === 'number' && Number.isFinite(obj.attemptIndex) ? { attemptIndex: obj.attemptIndex } : {}),
    finalVerdict,
    ...(drcPassed !== undefined ? { drcPassed } : {}),
    ...(typeof obj.agentReportedPass === 'boolean' ? { agentReportedPass: obj.agentReportedPass } : {}),
    ...(failureDimensions ? { failureDimensions } : {}),
  };
}

async function collectClosureTrialsFromDir(
  runsDir: string,
): Promise<{ trials: ClosureTrialRecord[]; filesScanned: number }> {
  const absRoot = path.resolve(runsDir);
  const rootSt = await stat(absRoot);
  if (!rootSt.isDirectory()) throw new Error(`Expected --runs-dir to be a directory: ${absRoot}`);

  const trials: ClosureTrialRecord[] = [];
  const consumed = new Set<string>();
  let filesScanned = 0;

  async function tryReadJson(filePath: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(filePath, 'utf8'));
    } catch {
      return null;
    }
  }

  async function walk(dir: string): Promise<void> {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    const hasTrialSummary = entries.some((e) => e.isFile() && e.name === 'trial-summary.json');
    if (hasTrialSummary) {
      const summaryPath = path.join(dir, 'trial-summary.json');
      consumed.add(summaryPath);
      filesScanned += 1;
      const summaryObj = await tryReadJson(summaryPath);
      let siblingReport: Record<string, unknown> | null = null;
      for (const rel of [path.join('judge', 'report.json'), 'report.json']) {
        const repPath = path.join(dir, rel);
        const repObj = await tryReadJson(repPath);
        if (repObj && typeof repObj === 'object' && !Array.isArray(repObj)) {
          consumed.add(repPath);
          siblingReport = repObj as Record<string, unknown>;
          break;
        }
      }
      if (summaryObj && typeof summaryObj === 'object' && !Array.isArray(summaryObj)) {
        const rec = normalizeClosureTrialObject(summaryObj as Record<string, unknown>, siblingReport);
        if (rec) trials.push(rec);
      }
    }

    const hasAuditSummary = entries.some((e) => e.isFile() && e.name === 'audit-summary.json');
    if (hasAuditSummary) {
      const auditPath = path.join(dir, 'audit-summary.json');
      if (!consumed.has(auditPath)) {
        consumed.add(auditPath);
        filesScanned += 1;
        const auditObj = await tryReadJson(auditPath);
        let siblingReport: Record<string, unknown> | null = null;
        for (const rel of ['report.json', path.join('judge', 'report.json')]) {
          const repPath = path.join(dir, rel);
          if (consumed.has(repPath)) continue;
          const repObj = await tryReadJson(repPath);
          if (repObj && typeof repObj === 'object' && !Array.isArray(repObj)) {
            consumed.add(repPath);
            siblingReport = repObj as Record<string, unknown>;
            break;
          }
        }
        if (auditObj && typeof auditObj === 'object' && !Array.isArray(auditObj)) {
          const rec = normalizeClosureTrialObject(auditObj as Record<string, unknown>, siblingReport);
          if (rec) trials.push(rec);
        }
      }
    }

    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.json') && !consumed.has(full) && !NON_TRIAL_JSON_NAMES.has(ent.name)) {
        consumed.add(full);
        filesScanned += 1;
        const parsed = await tryReadJson(full);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              const rec = normalizeClosureTrialObject(item as Record<string, unknown>);
              if (rec) trials.push(rec);
            }
          }
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj.trials)) {
            for (const item of obj.trials) {
              if (item && typeof item === 'object' && !Array.isArray(item)) {
                const rec = normalizeClosureTrialObject(item as Record<string, unknown>);
                if (rec) trials.push(rec);
              }
            }
          } else {
            const rec = normalizeClosureTrialObject(obj);
            if (rec) trials.push(rec);
          }
        }
      }
    }
  }

  await walk(absRoot);
  return { trials, filesScanned };
}
