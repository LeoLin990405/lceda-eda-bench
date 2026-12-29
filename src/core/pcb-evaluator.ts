import type { LayerResult, PcbAssertions, PcbProbeSnapshot } from './types.js';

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

  let totalDrcCount = 0;
  for (const cat of pcb.drcCategories) {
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

  if (pcb.ratlineCount > maxRatlines) {
    findings.push({
      severity: 'error',
      code: 'PCB_UNROUTED_RATLINES',
      message: `Detected ${pcb.ratlineCount} unrouted ratline(s) on ${pcb.pcbName} (max allowed: ${maxRatlines}).`,
      location: pcb.pcbName,
    });
  }

  const passed = totalDrcCount <= maxDrc && pcb.ratlineCount <= maxRatlines;
  return { findings, pcbDrcErrorCount: totalDrcCount, ratlineCount: pcb.ratlineCount, passed };
}

export interface PcbSyncFabEvalResult {
  findings: Finding[];
  missingOnPcb: string[];
  extraOnPcb: string[];
  gerberOk: boolean;
  pickAndPlaceOk: boolean;
  passed: boolean;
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
  const schSet = new Set(schematicDesignators);
  const pcbSet = new Set(pcb.componentDesignators);

  const missingOnPcb = [...schSet].filter((d) => !pcbSet.has(d)).sort();
  const extraOnPcb = [...pcbSet].filter((d) => !schSet.has(d)).sort();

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

  const gerberOk = pcb.gerberBytes > 0;
  if (spec.requireGerber && !gerberOk) {
    findings.push({
      severity: 'error',
      code: 'PCB_FAB_GERBER_MISSING',
      message: `Gerber manufacturing export failed or empty: ${pcb.exportErrors.gerber ?? '0 bytes'}`,
      location: pcb.pcbName,
    });
  }

  const pickAndPlaceOk = pcb.pickAndPlaceBytes > 0;
  if (spec.requirePickAndPlace && !pickAndPlaceOk) {
    findings.push({
      severity: 'error',
      code: 'PCB_FAB_PNP_MISSING',
      message: `SMT Pick&Place export failed or empty: ${pcb.exportErrors.pickAndPlace ?? '0 bytes'}`,
      location: pcb.pcbName,
    });
  }

  const syncOk =
    spec.requireSchPcbSync === false || (missingOnPcb.length === 0 && extraOnPcb.length === 0);
  const fabOk = (!spec.requireGerber || gerberOk) && (!spec.requirePickAndPlace || pickAndPlaceOk);
  return {
    findings,
    missingOnPcb,
    extraOnPcb,
    gerberOk,
    pickAndPlaceOk,
    passed: syncOk && fabOk,
  };
}
