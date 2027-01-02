import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Verdict } from '../core/types.js';
import {
  buildVendorClosureLeaderboard,
  computeClosureMetrics,
  type ClosureFailureDimension,
  type ClosureMetricsSummary,
  type ClosureTrialRecord,
  type VendorClosureLeaderboardEntry,
} from '../eval/closure-metrics.js';

export interface UnreadableClosureFile {
  path: string;
  error: string;
}

export interface ClosureCollectionResult {
  filesScanned: number;
  expectedFiles: number;
  loadedCount: number;
  droppedCount: number;
  complete: boolean;
  unreadableFiles: UnreadableClosureFile[];
  warnings: string[];
  trials: ClosureTrialRecord[];
  metrics: ClosureMetricsSummary;
  leaderboard: VendorClosureLeaderboardEntry[];
}

const VALID_CLOSURE_VERDICTS = new Set<Verdict>(['PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR']);
const VALID_CLOSURE_DIMS = new Set<ClosureFailureDimension>(['build', 'works', 'fits', 'craft', 'supply', 'tamper']);
const NON_TRIAL_JSON_NAMES = new Set([
  'closure-metrics.json', 'derating.json', 'lcsc-truth.json', 'power-tree.json', 'fab-signoff.json',
  'auto-board-audit.json', 'bom-optimization.json', 'fix-plan.json', 'mechanical-fit.json',
  'post-layout-parasitics.json', 'return-path.json', 'stackup.json', 'diff-report.json', 'package.json',
]);

const isPlainObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const asciiCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function deriveReportFallbackTaskId(obj: Record<string, unknown>, relPath: string): string {
  if (typeof obj.projectName === 'string' && obj.projectName.trim()) return obj.projectName.trim();
  if (typeof obj.runId === 'string' && obj.runId.trim()) return obj.runId.trim();
  if (typeof obj.projectPath === 'string' && obj.projectPath.trim()) {
    return path.basename(obj.projectPath.trim()).replace(/\.eprj3$/i, '') || relPath;
  }
  return relPath;
}

function normalizeClosureTrialObject(
  obj: Record<string, unknown>,
  siblingReport?: Record<string, unknown> | null,
  fallbackTaskId?: string,
): ClosureTrialRecord | null {
  const rawVerdict = typeof obj.finalVerdict === 'string' ? obj.finalVerdict : typeof obj.verdict === 'string' ? obj.verdict : '';
  if (!VALID_CLOSURE_VERDICTS.has(rawVerdict as Verdict)) return null;
  const rawFinalVerdict = rawVerdict as Verdict;
  const taskId = typeof obj.taskId === 'string' && obj.taskId.trim()
    ? obj.taskId.trim()
    : obj.schemaVersion === 'eda-bench.audit-summary/v1' && typeof obj.projectName === 'string' && obj.projectName.trim()
      ? obj.projectName.trim()
      : (fallbackTaskId ?? '');
  if (!taskId) return null;

  const mechFit = isPlainObj(obj.mechanicalFit) ? obj.mechanicalFit : null;
  const postPi = isPlainObj(obj.postLayoutParasitics) ? obj.postLayoutParasitics : null;
  const returnPathAudit = isPlainObj(obj.returnPathAudit) ? obj.returnPathAudit : null;
  const fabSignOff = isPlainObj(obj.fabSignOff) ? obj.fabSignOff : null;
  const physGate = typeof obj.physicalGateStatus === 'string' ? obj.physicalGateStatus : undefined;
  const fabGate =
    typeof obj.fabGateStatus === 'string'
      ? obj.fabGateStatus
      : typeof fabSignOff?.gateStatus === 'string'
        ? fabSignOff.gateStatus
        : undefined;
  const fabHasHardErr = Boolean(
    fabSignOff &&
      ((Array.isArray(fabSignOff.dnpLeakedInPnp) && fabSignOff.dnpLeakedInPnp.length > 0) ||
        (Array.isArray(fabSignOff.findings) &&
          fabSignOff.findings.some((f) => isPlainObj(f) && f.severity === 'error'))),
  );
  const fabHardFail = fabGate === 'FAIL' || (fabSignOff !== null && fabSignOff.passed === false && fabHasHardErr);
  const fabErrored = fabGate === 'ERROR';
  const hasWriteErr = Array.isArray(obj.artifactWriteErrors) && obj.artifactWriteErrors.length > 0;
  const returnPathErrored = obj.returnPathStatus === 'ERROR' || returnPathAudit?.status === 'ERROR';

  const mechConfirmedFail = Boolean(
    mechFit &&
      (mechFit.physicalGateStatus === 'FAIL' ||
        (typeof mechFit.confirmedErrorCount === 'number' && mechFit.confirmedErrorCount > 0) ||
        (mechFit.status === 'FAIL' &&
          mechFit.physicalGateStatus !== 'NEEDS_SIGN_OFF' &&
          !(typeof mechFit.unconfirmedFallbackCount === 'number' &&
            mechFit.unconfirmedFallbackCount > 0 &&
            (typeof mechFit.confirmedErrorCount !== 'number' || mechFit.confirmedErrorCount === 0)))),
  );
  const mechFallbackFail = Boolean(
    mechFit &&
      !mechConfirmedFail &&
      (mechFit.physicalGateStatus === 'NEEDS_SIGN_OFF' ||
        (typeof mechFit.unconfirmedFallbackCount === 'number' && mechFit.unconfirmedFallbackCount > 0)),
  );
  const postPiChecks = postPi && Array.isArray(postPi.powerDropChecks) ? postPi.powerDropChecks : [];
  const postPiFindings = postPi && Array.isArray(postPi.findings) ? postPi.findings : [];
  const postPiConfirmedOpen = Boolean(
    postPi &&
      (postPiFindings.some((f) => isPlainObj(f) && f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT') ||
        postPiChecks.some((c) => isPlainObj(c) && c.openCircuitConfirmed === true)),
  );
  const postPiConfirmedFail = Boolean(
    postPiConfirmedOpen ||
      (postPi &&
        postPi.status === 'FAIL' &&
        (postPi.evidenceLevel === undefined ||
          postPi.evidenceLevel === 'solved_network' ||
          postPiChecks.some((c) => isPlainObj(c) && c.status === 'FAIL' && c.evidenceLevel === 'solved_network'))),
  );
  const returnPathFailed = returnPathAudit?.status === 'FAIL' || obj.returnPathStatus === 'FAIL';

  const finalVerdict: Verdict =
    rawFinalVerdict === 'ERROR' || hasWriteErr || physGate === 'ERROR' || returnPathErrored || fabErrored
      ? 'ERROR'
      : rawFinalVerdict === 'FAIL' || fabHardFail || mechConfirmedFail || postPiConfirmedFail || returnPathFailed || physGate === 'FAIL'
        ? 'FAIL'
        : rawFinalVerdict;

  const layers = Array.isArray(obj.layers)
    ? (obj.layers as Array<Record<string, unknown>>)
    : siblingReport && Array.isArray(siblingReport.layers)
      ? (siblingReport.layers as Array<Record<string, unknown>>)
      : null;

  let drcPassed: boolean | undefined = typeof obj.drcPassed === 'boolean' ? obj.drcPassed : undefined;
  if (drcPassed === undefined && layers) {
    const l3 = layers.find((l) => l && (l.layer === 'L3_DRC' || l.layer === 'L3'));
    const s = typeof l3?.verdict === 'string' ? l3.verdict : typeof l3?.status === 'string' ? l3.status : undefined;
    if (s === 'PASS') drcPassed = true;
    else if (s === 'FAIL') drcPassed = false;
  } else if (drcPassed === undefined) {
    const explicitL3 = typeof obj.l3Status === 'string' ? obj.l3Status : typeof obj.l3Verdict === 'string' ? obj.l3Verdict : undefined;
    if (explicitL3 === 'PASS') drcPassed = true;
    else if (explicitL3 === 'FAIL') drcPassed = false;
    else if (typeof obj.drcErrors === 'number') {
      if (obj.drcErrors > 0) drcPassed = false;
      else if (rawFinalVerdict === 'PASS' || obj.fiveLayerVerdict === 'PASS') drcPassed = true;
    }
  }

  const dims = new Set<ClosureFailureDimension>();
  const hasExplicitDims = Array.isArray(obj.failureDimensions);
  if (hasExplicitDims) {
    for (const d of obj.failureDimensions as unknown[]) {
      if (typeof d === 'string' && VALID_CLOSURE_DIMS.has(d as ClosureFailureDimension)) dims.add(d as ClosureFailureDimension);
    }
  }
  if (finalVerdict !== 'PASS') {
    if (fabHardFail) dims.add('build');
    if (mechConfirmedFail || mechFallbackFail) dims.add('fits');
    if (postPiConfirmedFail || returnPathFailed) dims.add('works');
    if (!hasExplicitDims) {
      if (typeof obj.failureMode === 'string') for (const d of inferDimsFromCode(obj.failureMode)) dims.add(d);
      const addFindings = (arr: unknown): void => {
        if (!Array.isArray(arr)) return;
        for (const f of arr) {
          if (isPlainObj(f) && f.severity === 'error' && typeof f.code === 'string') {
            for (const d of inferDimsFromCode(f.code)) dims.add(d);
          }
        }
      };
      if (layers) for (const l of layers) addFindings(l.findings);
      addFindings(mechFit?.findings);
      addFindings(postPi?.findings);
      addFindings(returnPathAudit?.findings);
      if (isPlainObj(obj.fabSignOff)) addFindings(obj.fabSignOff.findings);
      if (isPlainObj(obj.autoBoardAudit)) addFindings(obj.autoBoardAudit.findings);
      if (isPlainObj(obj.geometryTamper)) addFindings(obj.geometryTamper.findings);
    }
  }

  return {
    taskId,
    ...(typeof obj.vendor === 'string' && obj.vendor.trim() ? { vendor: obj.vendor.trim() } : {}),
    ...(typeof obj.model === 'string' && obj.model.trim() ? { model: obj.model.trim() } : {}),
    ...(typeof obj.attemptIndex === 'number' && Number.isFinite(obj.attemptIndex) ? { attemptIndex: obj.attemptIndex } : {}),
    finalVerdict,
    ...(drcPassed !== undefined ? { drcPassed } : {}),
    ...(typeof obj.agentReportedPass === 'boolean' ? { agentReportedPass: obj.agentReportedPass } : {}),
    ...(hasExplicitDims || dims.size > 0 ? { failureDimensions: [...dims] } : {}),
  };
}

async function readJsonStrict(filePath: string): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  try {
    return { ok: true, value: JSON.parse(await readFile(filePath, 'utf8')) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Shared fail-closed closure metrics collector for CLI (`closure-metrics`) and MCP
 * (`eda_closure_metrics`). Never silently drops corrupt or unreadable summary files.
 */
export async function collectClosureFromRunsDir(runsDir: string): Promise<ClosureCollectionResult> {
  const absRoot = path.resolve(runsDir);
  if (!(await stat(absRoot)).isDirectory()) throw new Error(`Expected runsDir to be a directory: ${absRoot}`);

  const trials: ClosureTrialRecord[] = [];
  const consumed = new Set<string>();
  const unreadableFiles: UnreadableClosureFile[] = [];
  const warnings: string[] = [];
  let filesScanned = 0;
  let expectedFiles = 0;
  let loadedCount = 0;
  let droppedCount = 0;

  const toRel = (p: string): string => path.relative(absRoot, p).replace(/\\/g, '/');
  const recordUnreadable = (filePath: string, error: string, appendErrorTrial: boolean): void => {
    const relPath = toRel(filePath);
    unreadableFiles.push({ path: relPath, error });
    droppedCount += 1;
    warnings.push(`Unreadable or corrupt closure summary "${relPath}": ${error}`);
    if (appendErrorTrial) trials.push({ taskId: relPath, finalVerdict: 'ERROR' });
  };

  async function consumeSiblingReport(dir: string, relCandidates: string[]): Promise<Record<string, unknown> | null> {
    for (const rel of relCandidates) {
      const repPath = path.join(dir, rel);
      if (consumed.has(repPath) || !(await isExistingFile(repPath))) continue;
      consumed.add(repPath);
      const repRes = await readJsonStrict(repPath);
      if (repRes.ok && isPlainObj(repRes.value)) return repRes.value;
      expectedFiles += 1;
      recordUnreadable(repPath, repRes.ok ? 'Expected JSON object in sibling report.json' : repRes.error, false);
      return null;
    }
    return null;
  }

  async function loadSummaryFile(summaryPath: string, kind: 'trial-summary.json' | 'audit-summary.json', dir: string): Promise<void> {
    consumed.add(summaryPath);
    filesScanned += 1;
    expectedFiles += 1;
    const siblingCandidates = kind === 'trial-summary.json'
      ? [path.join('judge', 'report.json'), 'report.json']
      : ['report.json', path.join('judge', 'report.json')];

    const summaryRes = await readJsonStrict(summaryPath);
    if (!summaryRes.ok) {
      for (const rel of siblingCandidates) {
        const repPath = path.join(dir, rel);
        if (await isExistingFile(repPath)) consumed.add(repPath);
      }
      recordUnreadable(summaryPath, summaryRes.error, true);
      return;
    }
    if (!isPlainObj(summaryRes.value)) {
      recordUnreadable(summaryPath, `Expected JSON object in ${kind}`, true);
      return;
    }
    const siblingReport = await consumeSiblingReport(dir, siblingCandidates);
    const rec = normalizeClosureTrialObject(summaryRes.value, siblingReport);
    if (!rec) {
      recordUnreadable(summaryPath, `Missing valid verdict or taskId in ${kind}`, true);
      return;
    }
    loadedCount += 1;
    trials.push(rec);
  }

  async function walk(dir: string): Promise<void> {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => asciiCmp(a.name, b.name));
    if (entries.some((e) => e.isFile() && e.name === 'trial-summary.json')) {
      await loadSummaryFile(path.join(dir, 'trial-summary.json'), 'trial-summary.json', dir);
    }
    if (entries.some((e) => e.isFile() && e.name === 'audit-summary.json')) {
      const auditPath = path.join(dir, 'audit-summary.json');
      if (!consumed.has(auditPath)) await loadSummaryFile(auditPath, 'audit-summary.json', dir);
    }

    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json') || consumed.has(full) || NON_TRIAL_JSON_NAMES.has(ent.name)) {
        continue;
      }
      consumed.add(full);
      filesScanned += 1;
      const lower = ent.name.toLowerCase();
      const isRecognized = lower === 'trials.json' || lower === 'report.json';
      const parsed = await readJsonStrict(full);
      if (!parsed.ok) {
        if (isRecognized || /(?:trial|summary|report)/i.test(lower)) {
          expectedFiles += 1;
          recordUnreadable(full, parsed.error, true);
        }
        continue;
      }
      if (lower === 'report.json') {
        expectedFiles += 1;
        const rec = isPlainObj(parsed.value)
          ? normalizeClosureTrialObject(parsed.value, null, deriveReportFallbackTaskId(parsed.value, toRel(full)))
          : null;
        if (!rec) recordUnreadable(full, 'Missing valid verdict or object in standalone report.json', true);
        else { loadedCount += 1; trials.push(rec); }
        continue;
      }
      const rawItems = Array.isArray(parsed.value)
        ? parsed.value
        : isPlainObj(parsed.value) && Array.isArray(parsed.value.trials)
          ? parsed.value.trials
          : isPlainObj(parsed.value)
            ? [parsed.value]
            : null;
      if (!rawItems) {
        if (isRecognized) { expectedFiles += 1; recordUnreadable(full, 'Recognized trials.json has invalid JSON structure', true); }
        continue;
      }
      const extracted = rawItems
        .map((item) => (isPlainObj(item) ? normalizeClosureTrialObject(item) : null))
        .filter((rec): rec is ClosureTrialRecord => rec !== null);
      if (lower === 'trials.json') {
        expectedFiles += 1;
        if (rawItems.length > 0 && extracted.length === 0) recordUnreadable(full, 'Recognized trials.json contains no valid trial records', true);
        else { loadedCount += 1; trials.push(...extracted); }
      } else if (extracted.length > 0) {
        expectedFiles += 1;
        loadedCount += 1;
        trials.push(...extracted);
      }
    }
  }

  await walk(absRoot);
  return {
    filesScanned,
    expectedFiles,
    loadedCount,
    droppedCount,
    complete: droppedCount === 0 && unreadableFiles.length === 0,
    unreadableFiles,
    warnings,
    trials,
    metrics: computeClosureMetrics(trials),
    leaderboard: buildVendorClosureLeaderboard(trials),
  };
}
