import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateL4TopologyBom } from '../core/l4-assertions.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { isBenignUpstreamEpcb2Error } from '../core/pcb-evaluator.js';
import type {
  EdaDriverPort,
  JudgeReport,
  LayerResult,
  PcbAssertions,
  SpiceEnginePort,
  TaskSpec,
  Verdict,
} from '../core/types.js';
import { aggregateVerdict, computeDeterministicScore } from '../core/verdict.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { EventLedger } from '../ledger/hash-ledger.js';
import { buildHeadlessProbeJs, type HeadlessProbeResult } from './headless-probe.js';
import {
  archiveProbeArtifacts,
  evaluateL2Layout,
  evaluateL3Drc,
  mergePcbSyncAndFabIntoL4,
} from './layer-evaluators.js';
import { renderJudgeReportMarkdown } from './report-markdown.js';
import { runL4SimAndDerating } from './sim-runner.js';

export interface JudgeOptions {
  eprj3Path: string;
  outDir: string;
  task?: TaskSpec;
  runId?: string;
  /** Enable full-chain PCB DRC, sync, and Gerber/Pick&Place checks even without a TaskSpec */
  includePcb?: boolean;
  /** Optional injected port for deterministic NDD testing (SPEC-03 / INV-NDD-1) */
  driver?: EdaDriverPort;
  /** Optional injected SPICE engine port (defaults to auto-detected NGspice with pure-TS fallback) */
  spiceDriver?: SpiceEnginePort;
  cliVersionOverride?: string;
}

export async function judgeProject(options: JudgeOptions): Promise<JudgeReport> {
  const runStart = Date.now();
  const runId = options.runId ?? `judge-${Date.now()}`;
  const outDir = path.resolve(options.outDir);
  await mkdir(outDir, { recursive: true });
  const ledger = new EventLedger(runId, path.join(outDir, 'events.jsonl'));
  await ledger.record('RUN_START', {
    eprj3Path: options.eprj3Path,
    taskId: options.task?.id ?? null,
  });

  let driver: EdaDriverPort;
  let cliVersion: string;

  if (options.driver) {
    driver = options.driver;
    cliVersion = options.cliVersionOverride ?? 'injected-mock';
  } else {
    const detection = await detectCli();
    if (!detection.ok) {
      const errLayer: LayerResult = {
        layer: 'L1_FORMAT',
        verdict: 'ERROR',
        summary: 'JLCEDA Pro / EasyEDA Pro CLI executable not found.',
        durationMs: Date.now() - runStart,
        metrics: {},
        findings: [
          { severity: 'error', code: 'CLI_NOT_FOUND', message: detection.warnings.join('; ') },
        ],
      };
      await ledger.record('RUN_ERROR', { reason: 'CLI_NOT_FOUND' });
      return {
        schemaVersion: 'eda-bench.judge-report/v1',
        runId,
        timestamp: new Date().toISOString(),
        taskId: options.task?.id ?? null,
        projectPath: path.resolve(options.eprj3Path),
        cliVersion: 'unavailable',
        verdict: 'ERROR',
        score: 0,
        totalDurationMs: Date.now() - runStart,
        layers: [errLayer],
        artifacts: {},
      };
    }
    driver = new LcedaCliDriver(detection.executable);
    cliVersion = detection.version;
  }

  const layers: LayerResult[] = [];
  const artifacts: JudgeReport['artifacts'] = {};

  // --- L1: Format Validation (.esch2 source records) ---
  const l1Start = Date.now();
  let files;
  try {
    files = await discoverEprj3Files(options.eprj3Path);
  } catch (err) {
    layers.push({
      layer: 'L1_FORMAT',
      verdict: 'FAIL',
      summary: `Failed to parse .eprj3 manifest: ${String(err)}`,
      durationMs: Date.now() - l1Start,
      metrics: { esch2Count: 0, formatErrors: 1 },
      findings: [
        {
          severity: 'error',
          code: 'EPRJ3_MANIFEST_INVALID',
          message: String(err),
          location: options.eprj3Path,
        },
      ],
    });
    return await finalizeReport(runId, options, cliVersion, runStart, layers, artifacts, outDir, ledger);
  }

  const l1Findings: LayerResult['findings'] = [];
  let totalFormatErrors = 0;
  let totalFormatWarnings = 0;
  let l1InfraError = false;

  const pcbSpec: PcbAssertions | undefined =
    options.task?.assertions.pcb ??
    (options.includePcb
      ? {
          requireEpcb2FormatClean: true,
          maxPcbDrcErrors: 0,
          maxRatlines: 0,
          requireSchPcbSync: true,
          requireGerber: true,
          requirePickAndPlace: true,
        }
      : undefined);

  if (files.esch2Files.length === 0) {
    totalFormatErrors++;
    l1Findings.push({
      severity: 'error',
      code: 'NO_SCHEMATIC_FILES',
      message: 'No .esch2 files found under sch/ in project directory.',
      location: files.projectDir,
    });
  } else {
    for (const esch2 of files.esch2Files) {
      const val = await driver.formatValidate(esch2);
      if (!val.ok || !val.value) {
        l1InfraError = true;
        l1Findings.push({
          severity: 'error',
          code: val.error?.code ?? 'FORMAT_VALIDATE_CLI_ERROR',
          message: val.error?.message ?? 'format validate failed to return payload',
          location: esch2,
        });
        continue;
      }
      totalFormatErrors += val.value.summary?.error ?? 0;
      totalFormatWarnings += val.value.summary?.warning ?? 0;
      for (const prob of val.value.problems ?? []) {
        if (prob.severity === 'error') {
          l1Findings.push({
            severity: 'error',
            code: prob.code,
            message: `${prob.message}${prob.hint ? ` (${prob.hint})` : ''}`,
            location: `${path.basename(esch2)}${prob.fileLine ? `:L${prob.fileLine}` : ''}`,
          });
        }
      }
    }
  }

  if (pcbSpec && pcbSpec.requireEpcb2FormatClean !== false) {
    for (const epcb2 of files.epcb2Files) {
      const val = await driver.formatValidate(epcb2);
      if (!val.ok || !val.value) {
        l1InfraError = true;
        l1Findings.push({
          severity: 'error',
          code: val.error?.code ?? 'FORMAT_VALIDATE_CLI_ERROR',
          message: val.error?.message ?? 'format validate failed on .epcb2',
          location: epcb2,
        });
        continue;
      }
      for (const prob of val.value.problems ?? []) {
        if (prob.severity === 'error' && !isBenignUpstreamEpcb2Error(prob)) {
          totalFormatErrors++;
          l1Findings.push({
            severity: 'error',
            code: prob.code,
            message: `${prob.message}${prob.hint ? ` (${prob.hint})` : ''}`,
            location: `${path.basename(epcb2)}${prob.fileLine ? `:L${prob.fileLine}` : ''}`,
          });
        }
      }
    }
  }

  const l1Verdict: Verdict = l1InfraError ? 'ERROR' : totalFormatErrors > 0 ? 'FAIL' : 'PASS';
  const epcb2Validated = pcbSpec && pcbSpec.requireEpcb2FormatClean !== false ? files.epcb2Files.length : 0;
  const srcLabel = epcb2Validated > 0 ? '.esch2/.epcb2' : '.esch2';
  layers.push({
    layer: 'L1_FORMAT',
    verdict: l1Verdict,
    summary:
      l1Verdict === 'PASS'
        ? `Validated ${files.esch2Files.length} .esch2${epcb2Validated > 0 ? ` + ${epcb2Validated} .epcb2` : ''} file(s) with 0 ERROR (${totalFormatWarnings} benign warning).`
        : l1Verdict === 'ERROR'
          ? 'format validate CLI invocation failed.'
          : `format validate detected ${totalFormatErrors} ERROR(s) in ${srcLabel} source.`,
    durationMs: Date.now() - l1Start,
    metrics: {
      esch2Count: files.esch2Files.length,
      epcb2Count: epcb2Validated,
      formatErrors: totalFormatErrors,
      formatWarnings: totalFormatWarnings,
    },
    findings: l1Findings,
  });
  await ledger.record('LAYER_COMPLETE', { layer: 'L1_FORMAT', verdict: l1Verdict });

  // Short-circuit safely on L1 corruption (SPEC-03 / INV-NDD-2)
  if (l1Verdict !== 'PASS') {
    for (const skipped of ['L2_CONSISTENCY_LAYOUT', 'L3_DRC', 'L4_TOPOLOGY_BOM'] as const) {
      layers.push({
        layer: skipped,
        verdict: 'INCONCLUSIVE',
        summary: `Skipped because L1_FORMAT returned ${l1Verdict}.`,
        durationMs: 0,
        metrics: {},
        findings: [],
      });
    }
    return await finalizeReport(runId, options, cliVersion, runStart, layers, artifacts, outDir, ledger);
  }

  // --- L2 + L3 + Export inside ONE headless session with watchdog + 1 transient timeout retry ---
  const sessionStart = Date.now();
  let probe: HeadlessProbeResult | null = null;
  let sessionInfraErr: string | null = null;
  const maxSessionAttempts = 2;

  for (let attempt = 1; attempt <= maxSessionAttempts; attempt++) {
    sessionInfraErr = null;
    try {
      await driver.withHeadlessSession(
        files.eprj3Path,
        async (sessionId) => {
          const inv = await driver.invokeCode<HeadlessProbeResult>(
            sessionId,
            buildHeadlessProbeJs(Boolean(pcbSpec)),
            undefined,
            90_000,
          );
          if (!inv.ok || !inv.value) {
            throw new Error(
              `${inv.error?.code ?? 'INVOKE_FAILED'}: ${inv.error?.message ?? 'empty invoke result'}`,
            );
          }
          probe = inv.value;
        },
        {
          onOpen: async (sid) => {
            await ledger.record('SESSION_OPENED', { sessionId: sid, attempt });
          },
          onClose: async (sid, ok) => {
            await ledger.record('SESSION_CLOSED', { sessionId: sid, ok, attempt });
          },
        },
      );
      break;
    } catch (err) {
      sessionInfraErr = String(err);
      const isTransientTimeout =
        sessionInfraErr.includes('REQUEST_TIMEOUT') || sessionInfraErr.includes('PROJECT_LOAD_TIMEOUT');
      if (isTransientTimeout && attempt < maxSessionAttempts) {
        await ledger.record('SESSION_RETRY', { attempt, reason: sessionInfraErr.slice(0, 240) });
        continue;
      }
      break;
    }
  }

  if (sessionInfraErr || !probe) {
    layers.push({
      layer: 'L2_CONSISTENCY_LAYOUT',
      verdict: 'ERROR',
      summary: `Headless EDA session failed: ${sessionInfraErr ?? 'unknown error'}`,
      durationMs: Date.now() - sessionStart,
      metrics: {},
      findings: [{ severity: 'error', code: 'SESSION_ERROR', message: sessionInfraErr ?? 'no probe data' }],
    });
    return await finalizeReport(runId, options, cliVersion, runStart, layers, artifacts, outDir, ledger);
  }

  const p: HeadlessProbeResult = probe;

  // --- L2: Persistence, Canvas Consistency & Zero Overlaps ---
  const l2 = evaluateL2Layout(p, options.task, Date.now() - sessionStart);
  layers.push(l2);
  await ledger.record('LAYER_COMPLETE', { layer: 'L2_CONSISTENCY_LAYOUT', verdict: l2.verdict });

  // --- L3: Electrical DRC Gate (+ PCB DRC & Ratlines when enabled) ---
  const l3 = evaluateL3Drc(p, options.task, pcbSpec);
  layers.push(l3);
  await ledger.record('LAYER_COMPLETE', { layer: 'L3_DRC', verdict: l3.verdict });

  const artDir = path.join(outDir, 'artifacts');
  await archiveProbeArtifacts(p, artDir, artifacts);

  // --- L4: Topology + BOM + Immutable-Zone (+ PCB Sync & Fab when enabled) ---
  if (!p.netlistText || p.exportErrors?.netlist) {
    layers.push({
      layer: 'L4_TOPOLOGY_BOM',
      verdict: 'ERROR',
      summary: `Netlist export failed: ${p.exportErrors?.netlist ?? 'empty netlist'}`,
      durationMs: 0,
      metrics: {},
      findings: [
        {
          severity: 'error',
          code: 'NETLIST_EXPORT_FAILED',
          message: p.exportErrors?.netlist ?? 'No netlist text returned',
        },
      ],
    });
  } else {
    try {
      const parsedNetlist = parseJlcNetlist(p.netlistText);
      const baseL4 = evaluateL4TopologyBom(parsedNetlist, options.task?.assertions, p.bomCsvText ?? undefined);
      const epcb2Text = pcbSpec && files.epcb2Files[0] ? await readFile(files.epcb2Files[0], 'utf8').catch(() => undefined) : undefined;
      let l4 = pcbSpec
        ? mergePcbSyncAndFabIntoL4(baseL4, p, [...parsedNetlist.componentsByDesignator.keys()], pcbSpec, epcb2Text)
        : baseL4;
      const preSimVerdict = l4.verdict;
      const a = options.task?.assertions;
      if (a?.physicsSim || a?.bomDerating || a?.lcscTruth || a?.pinContract || a?.crossSheetPorts) {
        const sheets = a.crossSheetPorts
          ? await Promise.all(
              files.esch2Files.map(async (f) => ({ name: path.basename(f), text: await readFile(f, 'utf8').catch(() => '') })),
            )
          : undefined;
        const rawPcb = epcb2Text ? { epcb2Text, liveStackup: p.pcb?.stackup ?? null } : undefined;
        l4 = await runL4SimAndDerating(l4, parsedNetlist, a, artDir, artifacts, options.spiceDriver, sheets, undefined, undefined, rawPcb);
        if (preSimVerdict === 'ERROR' && l4.verdict !== 'ERROR') l4 = { ...l4, verdict: 'ERROR' };
      }
      layers.push(l4);
      await ledger.record('LAYER_COMPLETE', { layer: 'L4_TOPOLOGY_BOM', verdict: l4.verdict });
    } catch (err) {
      layers.push({
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'ERROR',
        summary: `Failed to parse exported netlist JSON: ${String(err)}`,
        durationMs: 0,
        metrics: {},
        findings: [{ severity: 'error', code: 'NETLIST_PARSE_ERROR', message: String(err) }],
      });
    }
  }

  return await finalizeReport(runId, options, cliVersion, runStart, layers, artifacts, outDir, ledger);
}

async function finalizeReport(
  runId: string,
  options: JudgeOptions,
  cliVersion: string,
  runStart: number,
  layers: LayerResult[],
  artifacts: JudgeReport['artifacts'],
  outDir: string,
  ledger: EventLedger,
): Promise<JudgeReport> {
  const hasPng = Boolean(artifacts.schematicPngPath);
  const hasNetlist = Boolean(artifacts.netlistPath);
  const l1Passed = layers.find((l) => l.layer === 'L1_FORMAT')?.verdict === 'PASS';
  const hasInfraErr = layers.some((l) => l.verdict === 'ERROR');
  const l5Verdict: Verdict =
    !l1Passed || hasInfraErr ? 'PASS' : hasNetlist && hasPng ? 'PASS' : 'INCONCLUSIVE';

  layers.push({
    layer: 'L5_EVIDENCE',
    verdict: l5Verdict,
    summary:
      l5Verdict === 'PASS'
        ? `Evidence artifacts archived (netlist=${hasNetlist}, bom=${Boolean(artifacts.bomPath)}, png=${hasPng}).`
        : `Partial evidence archived (netlist=${hasNetlist}, png=${hasPng}).`,
    durationMs: 0,
    metrics: { hasNetlist, hasBom: Boolean(artifacts.bomPath), hasPng },
    findings: [],
  });

  const verdict = aggregateVerdict(layers);
  const score = verdict === 'ERROR' ? 0 : computeDeterministicScore(layers);
  const report: JudgeReport = {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId,
    timestamp: new Date().toISOString(),
    taskId: options.task?.id ?? null,
    projectPath: path.resolve(options.eprj3Path),
    cliVersion,
    verdict,
    score,
    totalDurationMs: Date.now() - runStart,
    layers,
    artifacts,
  };

  artifacts.reportJsonPath = path.join(outDir, 'report.json');
  artifacts.reportMdPath = path.join(outDir, 'report.md');
  await writeFile(artifacts.reportJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(artifacts.reportMdPath, renderJudgeReportMarkdown(report), 'utf8');
  await ledger.record('RUN_COMPLETE', { verdict, score, totalDurationMs: report.totalDurationMs });
  return report;
}
