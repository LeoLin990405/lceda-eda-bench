import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectCli, LcedaCliDriver } from './cli-driver.js';
import {
  discoverEprj3Files,
  parseBomCsv,
  parseJlcNetlist,
  resolvePinMatches,
  type ParsedNetlist,
} from './eprj3-parser.js';
import { EventLedger } from './sandbox.js';
import type {
  JudgeReport,
  LayerResult,
  TaskAssertions,
  TaskSpec,
  Verdict,
} from './types.js';

/**
 * 4-state aggregation rule (never coerce ERROR or INCONCLUSIVE to PASS/FAIL):
 * Precedence: ERROR > FAIL > INCONCLUSIVE > PASS
 */
export function aggregateVerdict(layers: LayerResult[]): Verdict {
  if (layers.some((l) => l.verdict === 'ERROR')) return 'ERROR';
  if (layers.some((l) => l.verdict === 'FAIL')) return 'FAIL';
  if (layers.some((l) => l.verdict === 'INCONCLUSIVE')) return 'INCONCLUSIVE';
  return 'PASS';
}

export function computeDeterministicScore(layers: LayerResult[]): number {
  const weights: Record<LayerResult['layer'], number> = {
    L1_FORMAT: 20,
    L2_CONSISTENCY_LAYOUT: 15,
    L3_DRC: 25,
    L4_TOPOLOGY_BOM: 30,
    L5_EVIDENCE: 10,
  };
  let total = 0;
  for (const layer of layers) {
    const w = weights[layer.layer] ?? 0;
    if (layer.verdict === 'PASS') total += w;
    else if (layer.verdict === 'INCONCLUSIVE') total += Math.round(w * 0.5);
  }
  return total;
}

/**
 * Pure deterministic L4 evaluator: checks component presence, net connectivity,
 * power/signal no-short invariants, and BOM value/LCSC constraints.
 */
export function evaluateL4TopologyBom(
  netlist: ParsedNetlist,
  assertions: TaskAssertions | undefined,
  bomText?: string,
): LayerResult {
  const t0 = Date.now();
  const findings: LayerResult['findings'] = [];
  const bomRows = bomText ? parseBomCsv(bomText) : [];

  if (!assertions) {
    return {
      layer: 'L4_TOPOLOGY_BOM',
      verdict: 'PASS',
      summary: `Parsed ${netlist.componentsByDesignator.size} components and ${netlist.nets.size} nets (no task assertions provided).`,
      durationMs: Date.now() - t0,
      metrics: {
        componentCount: netlist.componentsByDesignator.size,
        netCount: netlist.nets.size,
        bomRowCount: bomRows.length,
        assertionsChecked: 0,
        assertionsFailed: 0,
      },
      findings,
    };
  }

  let checked = 0;
  let failed = 0;

  // 1. Required & immutable designators
  const requiredSet = new Set([
    ...assertions.requiredDesignators,
    ...(assertions.immutableDesignators ?? []),
  ]);
  for (const des of requiredSet) {
    checked++;
    if (!netlist.componentsByDesignator.has(des)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'MISSING_COMPONENT',
        message: `Required component ${des} is missing from schematic netlist.`,
        location: des,
      });
    }
  }

  // 2. Electrical connection assertions (all listed pins must share one non-empty net)
  for (const conn of assertions.connections) {
    checked++;
    const resolvedNets = new Set<string>();
    let pinProblem = false;

    for (const ref of conn.mustConnect) {
      const matches = resolvePinMatches(netlist, ref.designator, ref.pin);
      if (matches.length === 0) {
        pinProblem = true;
        findings.push({
          severity: 'error',
          code: 'PIN_NOT_FOUND',
          message: `[${conn.id}] Pin ${ref.designator}.${ref.pin} not found in netlist.`,
          location: `${ref.designator}.${ref.pin}`,
        });
        continue;
      }
      for (const m of matches) {
        if (!m.net) {
          pinProblem = true;
          findings.push({
            severity: 'error',
            code: 'PIN_UNCONNECTED',
            message: `[${conn.id}] Pin ${ref.designator}.${m.number}(${m.name}) has no net connected.`,
            location: `${ref.designator}.${m.number}`,
          });
        } else {
          resolvedNets.add(m.net);
        }
      }
    }

    if (pinProblem) {
      failed++;
      continue;
    }

    if (resolvedNets.size !== 1) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'NET_DISCONNECTED',
        message: `[${conn.id}] ${conn.description}: expected all pins on 1 shared net, found [${[...resolvedNets].join(', ')}].`,
        location: conn.id,
      });
      continue;
    }

    const [netName] = [...resolvedNets];
    if (conn.netNamePattern && netName && !new RegExp(conn.netNamePattern, 'i').test(netName)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'NET_NAME_MISMATCH',
        message: `[${conn.id}] Expected net matching /${conn.netNamePattern}/i, got "${netName}".`,
        location: conn.id,
      });
    }
  }

  // 3. No-short invariants (pinA and pinB must NEVER share the same net)
  for (const ns of assertions.noShorts) {
    checked++;
    const aMatches = resolvePinMatches(netlist, ns.pinA.designator, ns.pinA.pin);
    const bMatches = resolvePinMatches(netlist, ns.pinB.designator, ns.pinB.pin);
    const aNets = new Set(aMatches.map((p) => p.net).filter(Boolean));
    const bNets = new Set(bMatches.map((p) => p.net).filter(Boolean));
    const overlap = [...aNets].filter((n) => bNets.has(n));
    if (overlap.length > 0) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'SHORT_CIRCUIT',
        message: `[${ns.id}] ${ns.description}: ${ns.pinA.designator}.${ns.pinA.pin} shorted to ${ns.pinB.designator}.${ns.pinB.pin} via net "${overlap[0]}".`,
        location: ns.id,
      });
    }
  }

  // 4. BOM / parameter value & LCSC supplier constraints
  for (const bc of assertions.bomConstraints) {
    checked++;
    const comp = netlist.componentsByDesignator.get(bc.designator);
    if (!comp) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'BOM_COMPONENT_MISSING',
        message: `[${bc.id}] Component ${bc.designator} missing for BOM constraint (${bc.description}).`,
        location: bc.designator,
      });
      continue;
    }
    const primary = [comp.value, comp.manufacturerPart, comp.comment].filter(Boolean).join(' | ');
    const haystack = primary || [comp.deviceName, comp.supplierPart].filter(Boolean).join(' | ');

    if (!new RegExp(bc.expectedPattern, 'i').test(haystack)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'BOM_VALUE_MISMATCH',
        message: `[${bc.id}] ${bc.description}: expected /${bc.expectedPattern}/i on ${bc.designator}, got "${haystack}".`,
        location: bc.designator,
      });
    }
    if (bc.supplierPartPattern && !new RegExp(bc.supplierPartPattern, 'i').test(comp.supplierPart)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'BOM_SUPPLIER_MISMATCH',
        message: `[${bc.id}] Expected LCSC Supplier Part matching /${bc.supplierPartPattern}/i on ${bc.designator}, got "${comp.supplierPart}".`,
        location: bc.designator,
      });
    }
  }

  return {
    layer: 'L4_TOPOLOGY_BOM',
    verdict: failed === 0 ? 'PASS' : 'FAIL',
    summary:
      failed === 0
        ? `All ${checked} topology/no-short/BOM assertions passed (${netlist.componentsByDesignator.size} components, ${netlist.nets.size} nets).`
        : `${failed}/${checked} topology/BOM assertions failed.`,
    durationMs: Date.now() - t0,
    metrics: {
      componentCount: netlist.componentsByDesignator.size,
      netCount: netlist.nets.size,
      bomRowCount: bomRows.length,
      assertionsChecked: checked,
      assertionsFailed: failed,
    },
    findings,
  };
}

interface HeadlessProbeResult {
  projectUuid: string;
  persisted: { ok: boolean; value?: unknown; error?: unknown };
  consistent: { ok?: boolean; timeout?: boolean };
  overlaps: {
    checkedCount?: number;
    overlaps?: unknown[];
    uncheckedComponents?: unknown[];
  };
  drcViolations: Array<{
    type?: string;
    rule?: string;
    message?: string;
    primitives?: Array<{ primitiveId?: string; name?: string }>;
  }>;
  netlistText: string | null;
  bomCsvText: string | null;
  pngBase64: string | null;
  exportErrors: Record<string, string>;
}

const HEADLESS_PROBE_JS = `
let curProj = null;
for (let i = 0; i < 24; i++) {
  curProj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
  if (curProj && curProj.uuid) break;
  await new Promise(r => eda.sys_Timer.setTimeoutTimer('wait-proj-' + Math.random(), 500, r));
}
if (!curProj || !curProj.uuid) {
  throw new Error('PROJECT_LOAD_TIMEOUT: getCurrentProjectInfo returned null after open --path');
}
await eda.dmt_Project.waitForReady(curProj.uuid, 60000);
const schList = await eda.dmt_Schematic.getAllSchematicsInfo();
if (!schList || schList.length === 0 || !schList[0].page || schList[0].page.length === 0) {
  throw new Error('SCHEMATIC_MISSING: no schematic page found in project');
}
const page = schList[0].page[0];
const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
if (tabId) {
  await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
}

const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId: curProj.uuid, timeoutMs: 60000 });
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const overlaps = await eda.sch_Document.checkComponentOverlaps();
const drcViolations = await eda.sch_Drc.check(true, false, true);

async function blobToText(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('FileReader text error'));
    reader.readAsText(blob);
  });
}
async function blobToBase64(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('FileReader b64 error'));
    reader.readAsDataURL(blob);
  });
}

const exportErrors = {};
let netlistText = null;
let bomCsvText = null;
let pngBase64 = null;

try {
  const nl = await eda.sch_ManufactureData.getNetlistFile('eda_bench_netlist', 'JLCEDA');
  if (nl) netlistText = await blobToText(nl);
} catch (e) { exportErrors.netlist = String(e); }

try {
  const bom = await eda.sch_ManufactureData.getBomFile('eda_bench_bom', 'csv');
  if (bom) bomCsvText = await blobToText(bom);
} catch (e) { exportErrors.bom = String(e); }

try {
  const png = await eda.sch_ManufactureData.getPngFile('eda_bench_schematic', { width: 2000 });
  if (png) pngBase64 = await blobToBase64(png);
} catch (e) { exportErrors.png = String(e); }

return {
  projectUuid: curProj.uuid,
  persisted,
  consistent,
  overlaps,
  drcViolations: Array.isArray(drcViolations) ? drcViolations : [],
  netlistText,
  bomCsvText,
  pngBase64,
  exportErrors,
};
`;

function renderMarkdownReport(report: JudgeReport): string {
  const lines: string[] = [
    `# EDA-Bench 评测报告 · \`${report.runId}\``,
    '',
    `- **最终裁决（4-State）**：\`${report.verdict}\`（确定性得分：**${report.score}/100**）`,
    `- **任务 ID**：\`${report.taskId ?? 'ad-hoc'}\``,
    `- **工程路径**：\`${report.projectPath}\``,
    `- **客户端版本**：\`${report.cliVersion}\``,
    `- **总耗时**：${report.totalDurationMs} ms`,
    '',
    '## 五层确定性裁判明细',
    '',
    '| 层级 | 状态 | 耗时 (ms) | 摘要 |',
    '|---|---|---|---|',
  ];
  for (const l of report.layers) {
    lines.push(`| \`${l.layer}\` | **${l.verdict}** | ${l.durationMs} | ${l.summary.replace(/\|/g, '\\|')} |`);
  }
  const allFindings = report.layers.flatMap((l) =>
    l.findings.map((f) => ({ layer: l.layer, ...f })),
  );
  if (allFindings.length > 0) {
    lines.push('', '## 异常与告警详情', '');
    for (const f of allFindings) {
      lines.push(
        `- **[${f.layer} / ${f.severity.toUpperCase()} / \`${f.code}\`]** ${f.location ? `(\`${f.location}\`) ` : ''}${f.message}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export interface JudgeOptions {
  eprj3Path: string;
  outDir: string;
  task?: TaskSpec;
  runId?: string;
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

  const detection = await detectCli();
  if (!detection.ok) {
    const errLayer: LayerResult = {
      layer: 'L1_FORMAT',
      verdict: 'ERROR',
      summary: 'JLCEDA Pro / EasyEDA Pro CLI executable not found.',
      durationMs: Date.now() - runStart,
      metrics: {},
      findings: [
        {
          severity: 'error',
          code: 'CLI_NOT_FOUND',
          message: detection.warnings.join('; '),
        },
      ],
    };
    const report: JudgeReport = {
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
    await ledger.record('RUN_ERROR', { reason: 'CLI_NOT_FOUND' });
    return report;
  }

  const driver = new LcedaCliDriver(detection.executable);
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
    const report = await finalizeReport(runId, options, detection.version, runStart, layers, artifacts, outDir, ledger);
    return report;
  }

  const l1Findings: LayerResult['findings'] = [];
  let totalFormatErrors = 0;
  let totalFormatWarnings = 0;
  let l1InfraError = false;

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
      const errCount = val.value.summary?.error ?? 0;
      const warnCount = val.value.summary?.warning ?? 0;
      totalFormatErrors += errCount;
      totalFormatWarnings += warnCount;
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

  const l1Verdict: Verdict = l1InfraError
    ? 'ERROR'
    : totalFormatErrors > 0
      ? 'FAIL'
      : 'PASS';

  const l1Result: LayerResult = {
    layer: 'L1_FORMAT',
    verdict: l1Verdict,
    summary:
      l1Verdict === 'PASS'
        ? `Validated ${files.esch2Files.length} .esch2 file(s) with 0 ERROR (${totalFormatWarnings} benign warning).`
        : l1Verdict === 'ERROR'
          ? 'format validate CLI invocation failed.'
          : `format validate detected ${totalFormatErrors} ERROR(s) in .esch2 source.`,
    durationMs: Date.now() - l1Start,
    metrics: {
      esch2Count: files.esch2Files.length,
      formatErrors: totalFormatErrors,
      formatWarnings: totalFormatWarnings,
    },
    findings: l1Findings,
  };
  layers.push(l1Result);
  await ledger.record('LAYER_COMPLETE', { layer: 'L1_FORMAT', verdict: l1Verdict });

  // Short-circuit safely if source format is corrupted (avoid opening broken file in editor)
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
    return await finalizeReport(runId, options, detection.version, runStart, layers, artifacts, outDir, ledger);
  }

  // --- L2 + L3 + Export inside ONE headless session with guaranteed watchdog cleanup ---
  const sessionStart = Date.now();
  let probe: HeadlessProbeResult | null = null;
  let sessionInfraErr: string | null = null;

  try {
    await driver.withHeadlessSession(
      files.eprj3Path,
      async (sessionId) => {
        const inv = await driver.invokeCode<HeadlessProbeResult>(
          sessionId,
          HEADLESS_PROBE_JS,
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
          await ledger.record('SESSION_OPENED', { sessionId: sid });
        },
        onClose: async (sid, ok) => {
          await ledger.record('SESSION_CLOSED', { sessionId: sid, ok });
        },
      },
    );
  } catch (err) {
    sessionInfraErr = String(err);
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
    return await finalizeReport(runId, options, detection.version, runStart, layers, artifacts, outDir, ledger);
  }

  const p: HeadlessProbeResult = probe;

  // --- L2: Persistence, Canvas Consistency & Zero Component Overlaps ---
  const overlapCount = Array.isArray(p.overlaps?.overlaps) ? p.overlaps.overlaps.length : 0;
  const maxOverlaps = options.task?.assertions.maxComponentOverlaps ?? 0;
  const l2Findings: LayerResult['findings'] = [];
  if (!p.persisted?.ok) {
    l2Findings.push({
      severity: 'error',
      code: 'PERSIST_NOT_READY',
      message: `waitForPersistReady failed: ${JSON.stringify(p.persisted)}`,
    });
  }
  if (p.consistent?.timeout) {
    l2Findings.push({
      severity: 'error',
      code: 'CANVAS_CONSISTENCY_TIMEOUT',
      message: 'waitForAllDocsConsistent timed out.',
    });
  }
  if (overlapCount > maxOverlaps) {
    l2Findings.push({
      severity: 'error',
      code: 'COMPONENT_OVERLAP',
      message: `Detected ${overlapCount} overlapping component pair(s) (max allowed: ${maxOverlaps}).`,
    });
  }

  const l2Verdict: Verdict =
    !p.persisted?.ok || p.consistent?.timeout
      ? 'ERROR'
      : overlapCount > maxOverlaps
        ? 'FAIL'
        : 'PASS';

  layers.push({
    layer: 'L2_CONSISTENCY_LAYOUT',
    verdict: l2Verdict,
    summary:
      l2Verdict === 'PASS'
        ? `Persist & canvas consistent; ${p.overlaps?.checkedCount ?? 0} components checked, 0 overlaps.`
        : `L2 failed (${overlapCount} overlaps, persistOk=${Boolean(p.persisted?.ok)}).`,
    durationMs: Date.now() - sessionStart,
    metrics: {
      checkedComponents: p.overlaps?.checkedCount ?? 0,
      overlapCount,
      persistOk: Boolean(p.persisted?.ok),
      consistentOk: Boolean(p.consistent?.ok),
    },
    findings: l2Findings,
  });
  await ledger.record('LAYER_COMPLETE', { layer: 'L2_CONSISTENCY_LAYOUT', verdict: l2Verdict });

  // --- L3: Electrical DRC Gate ---
  const allowedWarns = new Set(
    (options.task?.assertions.allowedDrcWarnRules ?? ['ATTRMATCHCODE']).map((r) => r.toUpperCase()),
  );
  const l3Findings: LayerResult['findings'] = [];
  let drcFatalOrError = 0;
  let drcDisallowedWarn = 0;
  let drcAllowedWarn = 0;

  for (const v of p.drcViolations) {
    const type = (v.type ?? 'error').toLowerCase();
    const rule = (v.rule ?? 'UNKNOWN').toUpperCase();
    const targets = (v.primitives ?? []).map((x) => x.name || x.primitiveId).filter(Boolean).join(', ');
    if (type === 'fatalerror' || type === 'error') {
      drcFatalOrError++;
      l3Findings.push({
        severity: 'error',
        code: `DRC_${rule}`,
        message: `${v.message ?? rule}${targets ? ` [${targets}]` : ''}`,
        location: targets || undefined,
      });
    } else if (allowedWarns.has(rule)) {
      drcAllowedWarn++;
      l3Findings.push({
        severity: 'info',
        code: `DRC_ALLOWED_${rule}`,
        message: `Allowed benign warning ${rule}${targets ? ` [${targets}]` : ''}`,
      });
    } else {
      drcDisallowedWarn++;
      l3Findings.push({
        severity: 'error',
        code: `DRC_WARN_${rule}`,
        message: `Disallowed DRC warning ${rule}${targets ? ` [${targets}]` : ''}`,
        location: targets || undefined,
      });
    }
  }

  const l3Verdict: Verdict =
    drcFatalOrError > 0 || drcDisallowedWarn > 0 ? 'FAIL' : 'PASS';
  layers.push({
    layer: 'L3_DRC',
    verdict: l3Verdict,
    summary:
      l3Verdict === 'PASS'
        ? `0 electrical DRC errors, 0 disallowed warnings (${drcAllowedWarn} allowed notice).`
        : `DRC failed: ${drcFatalOrError} error(s), ${drcDisallowedWarn} disallowed warning(s).`,
    durationMs: 0,
    metrics: {
      drcFatalOrError,
      drcDisallowedWarn,
      drcAllowedWarn,
      drcTotal: p.drcViolations.length,
    },
    findings: l3Findings,
  });
  await ledger.record('LAYER_COMPLETE', { layer: 'L3_DRC', verdict: l3Verdict });

  // Save exported artifacts to outDir/artifacts
  const artDir = path.join(outDir, 'artifacts');
  await mkdir(artDir, { recursive: true });
  if (p.netlistText) {
    artifacts.netlistPath = path.join(artDir, 'netlist.enet');
    await writeFile(artifacts.netlistPath, p.netlistText, 'utf8');
  }
  if (p.bomCsvText) {
    artifacts.bomPath = path.join(artDir, 'bom.csv');
    await writeFile(artifacts.bomPath, p.bomCsvText, 'utf8');
  }
  if (p.pngBase64) {
    artifacts.schematicPngPath = path.join(artDir, 'schematic.png');
    await writeFile(artifacts.schematicPngPath, Buffer.from(p.pngBase64, 'base64'));
  }

  // --- L4: Netlist Topology + BOM + Immutable-Zone Assertions ---
  if (!p.netlistText) {
    layers.push({
      layer: 'L4_TOPOLOGY_BOM',
      verdict: 'ERROR',
      summary: `Netlist export failed: ${p.exportErrors.netlist ?? 'empty netlist'}`,
      durationMs: 0,
      metrics: {},
      findings: [
        {
          severity: 'error',
          code: 'NETLIST_EXPORT_FAILED',
          message: p.exportErrors.netlist ?? 'No netlist text returned',
        },
      ],
    });
  } else {
    const parsedNetlist = parseJlcNetlist(p.netlistText);
    const l4 = evaluateL4TopologyBom(parsedNetlist, options.task?.assertions, p.bomCsvText ?? undefined);
    layers.push(l4);
    await ledger.record('LAYER_COMPLETE', { layer: 'L4_TOPOLOGY_BOM', verdict: l4.verdict });
  }

  return await finalizeReport(runId, options, detection.version, runStart, layers, artifacts, outDir, ledger);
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
  // L5: Evidence completeness
  const hasPng = Boolean(artifacts.schematicPngPath);
  const hasNetlist = Boolean(artifacts.netlistPath);
  const l1Passed = layers.find((l) => l.layer === 'L1_FORMAT')?.verdict === 'PASS';
  const l5Verdict: Verdict = !l1Passed
    ? 'PASS'
    : hasNetlist && hasPng
      ? 'PASS'
      : 'INCONCLUSIVE';

  layers.push({
    layer: 'L5_EVIDENCE',
    verdict: l5Verdict,
    summary:
      l5Verdict === 'PASS'
        ? `Evidence artifacts archived (netlist=${hasNetlist}, bom=${Boolean(artifacts.bomPath)}, png=${hasPng}).`
        : `Partial evidence archived (netlist=${hasNetlist}, png=${hasPng}).`,
    durationMs: 0,
    metrics: {
      hasNetlist,
      hasBom: Boolean(artifacts.bomPath),
      hasPng,
    },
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
  await writeFile(artifacts.reportMdPath, renderMarkdownReport(report), 'utf8');
  await ledger.record('RUN_COMPLETE', { verdict, score, totalDurationMs: report.totalDurationMs });
  return report;
}
