import type { FailureMode, JudgeReport } from './types.js';

export interface TaxonomyResult {
  primary: FailureMode;
  secondary: FailureMode[];
}

/**
 * Pure deterministic hardware failure taxonomy classifier.
 */
export function classifyFailure(report: JudgeReport): TaxonomyResult {
  if (report.verdict === 'PASS') return { primary: 'NONE', secondary: [] };
  if (report.verdict === 'ERROR') return { primary: 'INFRA_ERROR', secondary: [] };

  const modes: FailureMode[] = [];
  const add = (m: FailureMode): void => {
    if (!modes.includes(m)) modes.push(m);
  };

  for (const layer of report.layers) {
    if (layer.verdict === 'ERROR') {
      add('INFRA_ERROR');
      continue;
    }
    if (layer.verdict !== 'FAIL') continue;

    if (layer.layer === 'L1_FORMAT') add('FORMAT_CORRUPTION');
    else if (layer.layer === 'L2_CONSISTENCY_LAYOUT') add('LAYOUT_OVERLAP');
    else if (layer.layer === 'L3_DRC') {
      const hasPcbDrc = layer.findings.some(
        (f) => f.code.startsWith('PCB_DRC') || f.code === 'PCB_UNROUTED_RATLINES' || f.code === 'PCB_DOCUMENT_MISSING',
      );
      const hasSchDrc = layer.findings.some((f) => f.code.startsWith('DRC_'));
      if (hasPcbDrc) add('PCB_DRC');
      if (hasSchDrc || !hasPcbDrc) add('ELECTRICAL_DRC');
    } else if (layer.layer === 'L4_TOPOLOGY_BOM') {
      for (const f of layer.findings) {
        if (f.code.startsWith('SIM_')) add('PHYSICS_SIM_VIOLATION');
        else if (
          f.code === 'BOM_CAP_VOLTAGE_DERATING' ||
          f.code === 'BOM_RES_POWER_DERATING' ||
          f.code === 'BOM_EXTENDED_SMT_LIMIT' ||
          f.code.startsWith('LCSC_')
        ) {
          add('BOM_DERATING_COST');
        } else if (f.code.startsWith('PIN_CONTRACT_') || f.code.startsWith('HIERARCHY_')) {
          add('PIN_CONTRACT_DRIFT');
        } else if (f.code.startsWith('PCB_PI_') || f.code.startsWith('PCB_SI_') || f.code.startsWith('PCB_LAYOUT_')) add('PCB_PI_SI_VIOLATION');
        else if (f.code.startsWith('DFM_') || f.code.startsWith('PCB_DFM_')) add('DFM_MANUFACTURABILITY');
        else if (f.code.startsWith('PCB_SYNC_') || f.code.startsWith('PCB_FAB_')) add('PCB_SYNC_MISMATCH');
        else if (f.code === 'SHORT_CIRCUIT') add('POWER_SHORT');
        else if (f.code === 'BOM_VALUE_MISMATCH' || f.code === 'BOM_SUPPLIER_MISMATCH') {
          add('CONSTRAINT_DRIFT');
        } else if (f.code === 'MISSING_COMPONENT' || f.code === 'BOM_COMPONENT_MISSING') {
          add('MISSING_COMPONENT');
        } else if (
          f.code === 'NET_DISCONNECTED' ||
          f.code === 'PIN_UNCONNECTED' ||
          f.code === 'PIN_NOT_FOUND' ||
          f.code === 'NET_NAME_MISMATCH'
        ) {
          add('TOPOLOGY_DISCONNECT');
        }
      }
      if (modes.length === 0) add('TOPOLOGY_DISCONNECT');
    }
  }

  if (modes.length === 0) {
    return {
      primary: report.verdict === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'ELECTRICAL_DRC',
      secondary: [],
    };
  }
  return { primary: modes[0]!, secondary: modes.slice(1) };
}
