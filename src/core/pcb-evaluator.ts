import type { LayerResult, PcbAssertions, PcbProbeSnapshot, Verdict } from './types.js';

type Finding = LayerResult['findings'][number];

/**
 * Known upstream JLCEDA Pro v4.1.128 / v4.1.148 editor-UI boilerplate schema errors emitted on
 * freshly saved valid `.epcb2` files (object-panel visibility `PRIMITIVE` viewMode/transparency/
 * color/display, `LAYER.inactiveColor`, and `PREFERENCE.preferenceConfig`).
 * All real copper/via/pad/component/footprint/JSON/syntax corruption errors remain hard FAILs.
 */
const BENIGN_EPCB2_BOILERPLATE_IDS = new Set([
  'PREFERENCE',
  '["PRIMITIVE","DRC",0]',
  '["PRIMITIVE","PROHIBITEDREGION",0]',
  '["PRIMITIVE","PARTITION",0]',
]);

const BENIGN_PRIMITIVE_PANEL_FIELDS = new Set(['transparency', 'viewMode', 'color', 'display']);

export function isBenignUpstreamEpcb2Error(prob: {
  severity?: string;
  code?: string;
  type?: string;
  id?: string;
  field?: string;
}): boolean {
  if (prob.severity !== 'error') return false;
  if (
    (prob.code === 'SCHEMA_REQUIRED' || prob.code === 'SCHEMA_TYPE') &&
    prob.id &&
    BENIGN_EPCB2_BOILERPLATE_IDS.has(prob.id)
  ) {
    return true;
  }
  if (
    prob.type === 'PRIMITIVE' &&
    (prob.code === 'SCHEMA_TYPE' || prob.code === 'SCHEMA_REQUIRED') &&
    prob.field &&
    BENIGN_PRIMITIVE_PANEL_FIELDS.has(prob.field)
  ) {
    return true;
  }
  if (prob.type === 'LAYER' && prob.code === 'SCHEMA_PATTERN' && prob.field === 'inactiveColor') {
    return true;
  }
  return false;
}

export interface PcbDrcEvalResult {
  findings: Finding[];
  pcbDrcErrorCount: number;
  ratlineCount: number;
  passed: boolean;
  infraError: boolean;
  verdict: Verdict;
}

/**
 * Pure deterministic PCB DRC & unrouted ratline evaluator (SPEC-01 / INV-SDD-1).
 */
export function evaluatePcbDrc(
  pcb: PcbProbeSnapshot,
  spec: PcbAssertions,
): PcbDrcEvalResult {
  const findings: Finding[] = [];
  const maxDrc = spec.maxPcbDrcErrors ?? 0;
  const maxRatlines = spec.maxRatlines ?? 0;
  const drcError = pcb.exportErrors?.drc;
  const ratlinesError = pcb.exportErrors?.ratlines;
  let infraError = false;

  let totalDrcCount = 0;
  if (drcError) {
    infraError = true;
    findings.push({
      severity: 'error',
      code: 'INFRA_PROBE_PCB_DRC_FAILED',
      message: `PCB DRC bridge probe failed on ${pcb.pcbName}: ${drcError}`,
      location: pcb.pcbName,
    });
  } else {
    for (const cat of pcb.drcCategories ?? []) {
      totalDrcCount += cat.count;
      if (cat.count > 0) {
        findings.push({
          severity: 'error',
          code: `PCB_DRC_${cat.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
          message: `PCB DRC "${cat.name}" reported ${cat.count} violation(s)${cat.samples.length > 0 ? `: ${cat.samples.slice(0, 3).join('; ')}` : ''}`,
          location: pcb.pcbName,
        });
      }
    }
    if (!pcb.drcPassed && totalDrcCount === 0) {
      totalDrcCount = 1;
      findings.push({
        severity: 'error',
        code: 'PCB_DRC_FAILED',
        message: 'eda.pcb_Drc.check(true, false, false) returned false.',
        location: pcb.pcbName,
      });
    }
  }

  if (ratlinesError) {
    infraError = true;
    findings.push({
      severity: 'error',
      code: 'INFRA_PROBE_PCB_RATLINES_FAILED',
      message: `PCB ratline bridge probe failed on ${pcb.pcbName}: ${ratlinesError}`,
      location: pcb.pcbName,
    });
  } else if (pcb.ratlineCount > maxRatlines) {
    findings.push({
      severity: 'error',
      code: 'PCB_UNROUTED_RATLINES',
      message: `Detected ${pcb.ratlineCount} unrouted ratline(s) on ${pcb.pcbName} (max allowed: ${maxRatlines}).`,
      location: pcb.pcbName,
    });
  }

  const designFailed =
    (!drcError && totalDrcCount > maxDrc) || (!ratlinesError && pcb.ratlineCount > maxRatlines);
  const verdict: Verdict = infraError ? 'ERROR' : designFailed ? 'FAIL' : 'PASS';
  return {
    findings,
    pcbDrcErrorCount: totalDrcCount,
    ratlineCount: pcb.ratlineCount,
    passed: verdict === 'PASS',
    infraError,
    verdict,
  };
}

export interface PcbSyncFabEvalResult {
  findings: Finding[];
  missingOnPcb: string[];
  extraOnPcb: string[];
  gerberOk: boolean;
  pickAndPlaceOk: boolean;
  passed: boolean;
  infraError: boolean;
  verdict: Verdict;
}

/**
 * Pure deterministic Schematic↔PCB component sync & JLCPCB manufacturing export evaluator.
 */
export function evaluatePcbSyncAndFab(
  pcb: PcbProbeSnapshot,
  schematicDesignators: string[],
  spec: PcbAssertions,
): PcbSyncFabEvalResult {
  const findings: Finding[] = [];
  const componentsError = pcb.exportErrors?.components;
  const gerberError = pcb.exportErrors?.gerber;
  const pnpError = pcb.exportErrors?.pickAndPlace;
  let infraError = false;

  let missingOnPcb: string[] = [];
  let extraOnPcb: string[] = [];

  if (componentsError) {
    infraError = true;
    findings.push({
      severity: 'error',
      code: 'INFRA_PROBE_PCB_COMPONENTS_FAILED',
      message: `PCB component bridge probe failed on ${pcb.pcbName}: ${componentsError}`,
      location: pcb.pcbName,
    });
  } else {
    const schSet = new Set(schematicDesignators);
    const pcbSet = new Set(pcb.componentDesignators ?? []);
    missingOnPcb = [...schSet].filter((d) => !pcbSet.has(d)).sort();
    extraOnPcb = [...pcbSet].filter((d) => !schSet.has(d)).sort();

    if (spec.requireSchPcbSync !== false) {
      if (missingOnPcb.length > 0) {
        findings.push({
          severity: 'error',
          code: 'PCB_SYNC_MISSING_FOOTPRINT',
          message: `Schematic designator(s) missing on ${pcb.pcbName}: ${missingOnPcb.join(', ')}`,
          location: pcb.pcbName,
        });
      }
      if (extraOnPcb.length > 0) {
        findings.push({
          severity: 'error',
          code: 'PCB_SYNC_ORPHAN_FOOTPRINT',
          message: `Orphaned footprint(s) on ${pcb.pcbName} absent from schematic: ${extraOnPcb.join(', ')}`,
          location: pcb.pcbName,
        });
      }
    }
  }

  const gerberOk = !gerberError && pcb.gerberBytes > 0;
  if (spec.requireGerber) {
    if (gerberError) {
      infraError = true;
      findings.push({
        severity: 'error',
        code: 'INFRA_PROBE_PCB_GERBER_FAILED',
        message: `Gerber export bridge call failed on ${pcb.pcbName}: ${gerberError}`,
        location: pcb.pcbName,
      });
    } else if (!gerberOk) {
      findings.push({
        severity: 'error',
        code: 'PCB_FAB_GERBER_MISSING',
        message: 'Gerber manufacturing export returned empty payload (0 bytes).',
        location: pcb.pcbName,
      });
    }
  }

  const pickAndPlaceOk = !pnpError && pcb.pickAndPlaceBytes > 0;
  if (spec.requirePickAndPlace) {
    if (pnpError) {
      infraError = true;
      findings.push({
        severity: 'error',
        code: 'INFRA_PROBE_PCB_PNP_FAILED',
        message: `SMT Pick&Place export bridge call failed on ${pcb.pcbName}: ${pnpError}`,
        location: pcb.pcbName,
      });
    } else if (!pickAndPlaceOk) {
      findings.push({
        severity: 'error',
        code: 'PCB_FAB_PNP_MISSING',
        message: 'SMT Pick&Place export returned empty payload (0 bytes).',
        location: pcb.pcbName,
      });
    }
  }

  const syncOk =
    Boolean(componentsError) ||
    spec.requireSchPcbSync === false ||
    (missingOnPcb.length === 0 && extraOnPcb.length === 0);
  const fabOk =
    (!spec.requireGerber || gerberOk || Boolean(gerberError)) &&
    (!spec.requirePickAndPlace || pickAndPlaceOk || Boolean(pnpError));
  const designFailed = !syncOk || !fabOk;
  const verdict: Verdict = infraError ? 'ERROR' : designFailed ? 'FAIL' : 'PASS';
  return {
    findings,
    missingOnPcb,
    extraOnPcb,
    gerberOk,
    pickAndPlaceOk,
    passed: verdict === 'PASS',
    infraError,
    verdict,
  };
}
