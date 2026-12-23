import type { LayerResult, TaskSpec, Verdict } from '../core/types.js';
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

  const verdict: Verdict = drcFatalOrError > 0 || drcDisallowedWarn > 0 ? 'FAIL' : 'PASS';
  return {
    layer: 'L3_DRC',
    verdict,
    summary:
      verdict === 'PASS'
        ? `0 electrical DRC errors, 0 disallowed warnings (${drcAllowedWarn} allowed notice).`
        : `DRC failed: ${drcFatalOrError} error(s), ${drcDisallowedWarn} disallowed warning(s).`,
    durationMs: 0,
    metrics: {
      drcFatalOrError,
      drcDisallowedWarn,
      drcAllowedWarn,
      drcTotal: probe.drcViolations.length,
    },
    findings,
  };
}
