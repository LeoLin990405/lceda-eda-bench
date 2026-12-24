import { evaluatePcbDrc, evaluatePcbSyncAndFab } from '../core/pcb-evaluator.js';
import type { LayerResult, PcbAssertions, TaskSpec, Verdict } from '../core/types.js';
import type { HeadlessProbeResult } from './headless-probe.js';

export function evaluateL2Layout(
  probe: HeadlessProbeResult,
  task: TaskSpec | undefined,
  durationMs: number,
): LayerResult {
  const overlapCount = Array.isArray(probe.overlaps?.overlaps) ? probe.overlaps.overlaps.length : 0;
  const maxOverlaps = task?.assertions.maxComponentOverlaps ?? 0;
  const findings: LayerResult['findings'] = [];

  if (!probe.persisted?.ok) {
    findings.push({
      severity: 'error',
      code: 'PERSIST_NOT_READY',
      message: `waitForPersistReady failed: ${JSON.stringify(probe.persisted)}`,
    });
  }
  if (probe.consistent?.timeout) {
    findings.push({
      severity: 'error',
      code: 'CANVAS_CONSISTENCY_TIMEOUT',
      message: 'waitForAllDocsConsistent timed out.',
    });
  }
  if (overlapCount > maxOverlaps) {
    findings.push({
      severity: 'error',
      code: 'COMPONENT_OVERLAP',
      message: `Detected ${overlapCount} overlapping component pair(s) (max allowed: ${maxOverlaps}).`,
    });
  }

  const verdict: Verdict =
    !probe.persisted?.ok || probe.consistent?.timeout
      ? 'ERROR'
      : overlapCount > maxOverlaps
        ? 'FAIL'
        : 'PASS';

  return {
    layer: 'L2_CONSISTENCY_LAYOUT',
    verdict,
    summary:
      verdict === 'PASS'
        ? `Persist & canvas consistent; ${probe.overlaps?.checkedCount ?? 0} components checked, 0 overlaps.`
        : `L2 failed (${overlapCount} overlaps, persistOk=${Boolean(probe.persisted?.ok)}).`,
    durationMs,
    metrics: {
      checkedComponents: probe.overlaps?.checkedCount ?? 0,
      overlapCount,
      persistOk: Boolean(probe.persisted?.ok),
      consistentOk: Boolean(probe.consistent?.ok),
    },
    findings,
  };
}

export function evaluateL3Drc(
  probe: HeadlessProbeResult,
  task: TaskSpec | undefined,
  pcbSpec?: PcbAssertions,
): LayerResult {
  const allowedWarns = new Set(
    (task?.assertions.allowedDrcWarnRules ?? ['ATTRMATCHCODE']).map((r) => r.toUpperCase()),
  );
  const findings: LayerResult['findings'] = [];
  let drcFatalOrError = 0;
  let drcDisallowedWarn = 0;
  let drcAllowedWarn = 0;

  for (const v of probe.drcViolations) {
    const type = (v.type ?? 'error').toLowerCase();
    const rule = (v.rule ?? 'UNKNOWN').toUpperCase();
    const targets = (v.primitives ?? []).map((x) => x.name || x.primitiveId).filter(Boolean).join(', ');
    if (type === 'fatalerror' || type === 'error') {
      drcFatalOrError++;
      findings.push({
        severity: 'error',
        code: `DRC_${rule}`,
        message: `${v.message ?? rule}${targets ? ` [${targets}]` : ''}`,
        location: targets || undefined,
      });
    } else if (allowedWarns.has(rule)) {
      drcAllowedWarn++;
      findings.push({
        severity: 'info',
        code: `DRC_ALLOWED_${rule}`,
        message: `Allowed benign warning ${rule}${targets ? ` [${targets}]` : ''}`,
      });
    } else {
      drcDisallowedWarn++;
      findings.push({
        severity: 'error',
        code: `DRC_WARN_${rule}`,
        message: `Disallowed DRC warning ${rule}${targets ? ` [${targets}]` : ''}`,
        location: targets || undefined,
      });
    }
  }

  let pcbFailed = false;
  let pcbDrcErrorCount = 0;
  let pcbRatlineCount = 0;
  if (pcbSpec) {
    if (!probe.pcb) {
      pcbFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_DOCUMENT_MISSING',
        message: 'PCB verification requested but no PCB document could be probed.',
      });
    } else {
      const pcbRes = evaluatePcbDrc(probe.pcb, pcbSpec);
      pcbDrcErrorCount = pcbRes.pcbDrcErrorCount;
      pcbRatlineCount = pcbRes.ratlineCount;
      findings.push(...pcbRes.findings);
      if (!pcbRes.passed) pcbFailed = true;
    }
  }

  const verdict: Verdict = drcFatalOrError > 0 || drcDisallowedWarn > 0 || pcbFailed ? 'FAIL' : 'PASS';
  return {
    layer: 'L3_DRC',
    verdict,
    summary:
      verdict === 'PASS'
        ? pcbSpec
          ? `0 SCH DRC errors, 0 PCB DRC errors, 0 unrouted ratlines (${drcAllowedWarn} allowed notice).`
          : `0 electrical DRC errors, 0 disallowed warnings (${drcAllowedWarn} allowed notice).`
        : pcbFailed
          ? `DRC failed: SCH=${drcFatalOrError}, PCB=${pcbDrcErrorCount} error(s), ratlines=${pcbRatlineCount}.`
          : `DRC failed: ${drcFatalOrError} error(s), ${drcDisallowedWarn} disallowed warning(s).`,
    durationMs: 0,
    metrics: {
      drcFatalOrError,
      drcDisallowedWarn,
      drcAllowedWarn,
      drcTotal: probe.drcViolations.length,
      ...(pcbSpec ? { pcbDrcErrorCount, pcbRatlineCount } : {}),
    },
    findings,
  };
}

export function mergePcbSyncAndFabIntoL4(
  l4: LayerResult,
  probe: HeadlessProbeResult,
  schematicDesignators: string[],
  pcbSpec: PcbAssertions,
): LayerResult {
  if (!probe.pcb) {
    return {
      ...l4,
      verdict: 'FAIL',
      summary: `${l4.summary} | PCB sync/fab failed: PCB document missing.`,
      findings: [
        ...l4.findings,
        { severity: 'error', code: 'PCB_SYNC_DOCUMENT_MISSING', message: 'No PCB document available for sync/fab check.' },
      ],
    };
  }
  const syncRes = evaluatePcbSyncAndFab(probe.pcb, schematicDesignators, pcbSpec);
  const verdict: Verdict = l4.verdict === 'PASS' && syncRes.passed ? 'PASS' : 'FAIL';
  return {
    ...l4,
    verdict,
    summary: syncRes.passed
      ? `${l4.summary} | PCB sync OK (${probe.pcb.componentDesignators.length} footprints, Gerber=${probe.pcb.gerberBytes}B, PnP=${probe.pcb.pickAndPlaceBytes}B).`
      : `${l4.summary} | PCB sync/fab failed (missing=${syncRes.missingOnPcb.length}, extra=${syncRes.extraOnPcb.length}, gerberOk=${syncRes.gerberOk}, pnpOk=${syncRes.pickAndPlaceOk}).`,
    metrics: {
      ...l4.metrics,
      pcbFootprintCount: probe.pcb.componentDesignators.length,
      pcbMissingFootprints: syncRes.missingOnPcb.length,
      pcbExtraFootprints: syncRes.extraOnPcb.length,
      pcbGerberBytes: probe.pcb.gerberBytes,
      pcbPickAndPlaceBytes: probe.pcb.pickAndPlaceBytes,
    },
    findings: [...l4.findings, ...syncRes.findings],
  };
}
