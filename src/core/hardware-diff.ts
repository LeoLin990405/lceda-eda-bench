import { captureProtectedGeometrySnapshot, detectProtectedGeometryTampering, type GeometryTamperResult } from './geometry-guard.js';
import type { ParsedNetlist } from './netlist-parser.js';
import type { ParsedPcbGeometry } from './pcb-layout-quality.js';
import type { JudgeReport, LayerId, Verdict } from './types.js';

export type DiffGateVerdict = 'IMPROVED' | 'PASS_UNCHANGED' | 'REGRESSION' | 'ERROR';

export interface DiffFindingRef {
  layer: LayerId;
  severity: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  location?: string;
}

export interface LayerDiffSummary {
  layer: LayerId;
  baseVerdict: Verdict | 'MISSING';
  headVerdict: Verdict | 'MISSING';
  transition: 'IMPROVED' | 'REGRESSED' | 'UNCHANGED' | 'ERROR';
}

export interface ComponentDiffEntry {
  designator: string;
  value: string;
  manufacturerPart: string;
  supplierPart: string;
  footprint: string;
}

export interface ComponentModification {
  designator: string;
  changes: Array<{ field: 'Value' | 'Manufacturer Part' | 'Supplier Part' | 'Footprint'; before: string; after: string }>;
}

export interface NetModification {
  net: string;
  addedPins: string[];
  removedPins: string[];
}

export interface ImmutableDriftViolation {
  designator: string;
  reason: 'REMOVED' | 'MODIFIED';
  detail: string;
}

export interface PcbDiffDelta {
  enabled: boolean;
  basePcbDrcErrors: number;
  headPcbDrcErrors: number;
  pcbDrcDelta: number;
  baseRatlines: number;
  headRatlines: number;
  ratlineDelta: number;
  baseMissingFootprints: number;
  headMissingFootprints: number;
  missingFootprintDelta: number;
  baseGerberBytes: number;
  headGerberBytes: number;
  basePnpBytes: number;
  headPnpBytes: number;
}

export interface HardwareDiffInput {
  baseLabel: string;
  headLabel: string;
  baseReport: JudgeReport;
  headReport: JudgeReport;
  baseNetlist?: ParsedNetlist | null;
  headNetlist?: ParsedNetlist | null;
  immutableDesignators?: string[];
  includePcb?: boolean;
  basePcb?: ParsedPcbGeometry | null;
  headPcb?: ParsedPcbGeometry | null;
  lockFixedConnectors?: boolean;
  timestamp?: string;
}

export interface HardwareDiffReport {
  schemaVersion: 'eda-bench.diff-judge/v1';
  timestamp: string;
  baseLabel: string;
  headLabel: string;
  gateVerdict: DiffGateVerdict;
  gateReasons: string[];
  baseVerdict: Verdict;
  headVerdict: Verdict;
  baseScore: number;
  headScore: number;
  scoreDelta: number;
  layerDiffs: LayerDiffSummary[];
  newFindings: DiffFindingRef[];
  resolvedFindings: DiffFindingRef[];
  persistentErrorCount: number;
  addedComponents: ComponentDiffEntry[];
  removedComponents: ComponentDiffEntry[];
  modifiedComponents: ComponentModification[];
  addedNets: string[];
  removedNets: string[];
  modifiedNets: NetModification[];
  immutableViolations: ImmutableDriftViolation[];
  pcbDelta: PcbDiffDelta;
  geometryTamper?: GeometryTamperResult;
}

const VERDICT_RANK: Record<Verdict, number> = {
  PASS: 3,
  INCONCLUSIVE: 2,
  FAIL: 1,
  ERROR: 0,
};

function findingKey(f: DiffFindingRef): string {
  return `${f.layer}::${f.severity}::${f.code}::${f.location ?? f.message}`;
}

function collectFindings(report: JudgeReport): DiffFindingRef[] {
  const out: DiffFindingRef[] = [];
  for (const layer of report.layers) {
    for (const f of layer.findings) {
      out.push({
        layer: layer.layer,
        severity: f.severity,
        code: f.code,
        message: f.message,
        location: f.location,
      });
    }
  }
  return out;
}

function numMetric(report: JudgeReport, layerId: LayerId, key: string): number {
  const layer = report.layers.find((l) => l.layer === layerId);
  const val = layer?.metrics[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function pinLabelsForNet(netlist: ParsedNetlist, net: string): string[] {
  const pins = netlist.nets.get(net) ?? [];
  return [...new Set(pins.map((p) => `${p.designator}.${p.pinNumber}`))].sort();
}

/**
 * Pure deterministic semantic hardware regression & PR diff judge (SPEC-01 / INV-SDD-1).
 * Compares base (v1) vs head (v2) L1-L5 JudgeReports, netlists, BOM attributes,
 * PCB/Fab metrics, and optional immutable designator guardrails.
 */
export function computeHardwareDiff(input: HardwareDiffInput): HardwareDiffReport {
  const { baseReport, headReport, baseNetlist, headNetlist } = input;
  const layerOrder: LayerId[] = [
    'L1_FORMAT',
    'L2_CONSISTENCY_LAYOUT',
    'L3_DRC',
    'L4_TOPOLOGY_BOM',
    'L5_EVIDENCE',
  ];

  const layerDiffs: LayerDiffSummary[] = layerOrder.map((layer) => {
    const b = baseReport.layers.find((l) => l.layer === layer)?.verdict ?? 'MISSING';
    const h = headReport.layers.find((l) => l.layer === layer)?.verdict ?? 'MISSING';
    let transition: LayerDiffSummary['transition'] = 'UNCHANGED';
    if (b === 'ERROR' || h === 'ERROR') {
      transition = 'ERROR';
    } else if (b !== 'MISSING' && h !== 'MISSING') {
      if (VERDICT_RANK[h] > VERDICT_RANK[b]) transition = 'IMPROVED';
      else if (VERDICT_RANK[h] < VERDICT_RANK[b]) transition = 'REGRESSED';
    }
    return { layer, baseVerdict: b, headVerdict: h, transition };
  });

  // Findings diff (error & warn; info findings are tracked only if newly added errors)
  const baseFindings = collectFindings(baseReport).filter((f) => f.severity !== 'info');
  const headFindings = collectFindings(headReport).filter((f) => f.severity !== 'info');
  const baseKeys = new Set(baseFindings.map(findingKey));
  const headKeys = new Set(headFindings.map(findingKey));

  const newFindings = headFindings.filter((f) => !baseKeys.has(findingKey(f)));
  const resolvedFindings = baseFindings.filter((f) => !headKeys.has(findingKey(f)));
  const persistentErrorCount = headFindings.filter(
    (f) => f.severity === 'error' && baseKeys.has(findingKey(f)),
  ).length;

  // Component & BOM semantic diff
  const addedComponents: ComponentDiffEntry[] = [];
  const removedComponents: ComponentDiffEntry[] = [];
  const modifiedComponents: ComponentModification[] = [];

  if (baseNetlist && headNetlist) {
    const allDesignators = [
      ...new Set([
        ...baseNetlist.componentsByDesignator.keys(),
        ...headNetlist.componentsByDesignator.keys(),
      ]),
    ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    for (const des of allDesignators) {
      const bComp = baseNetlist.componentsByDesignator.get(des);
      const hComp = headNetlist.componentsByDesignator.get(des);
      if (!bComp && hComp) {
        addedComponents.push({
          designator: des,
          value: hComp.value || hComp.comment || '—',
          manufacturerPart: hComp.manufacturerPart || '—',
          supplierPart: hComp.supplierPart || '—',
          footprint: hComp.footprintName || '—',
        });
      } else if (bComp && !hComp) {
        removedComponents.push({
          designator: des,
          value: bComp.value || bComp.comment || '—',
          manufacturerPart: bComp.manufacturerPart || '—',
          supplierPart: bComp.supplierPart || '—',
          footprint: bComp.footprintName || '—',
        });
      } else if (bComp && hComp) {
        const changes: ComponentModification['changes'] = [];
        const bVal = bComp.value || bComp.comment || '';
        const hVal = hComp.value || hComp.comment || '';
        if (bVal !== hVal) changes.push({ field: 'Value', before: bVal || '—', after: hVal || '—' });
        if ((bComp.manufacturerPart || '') !== (hComp.manufacturerPart || '')) {
          changes.push({
            field: 'Manufacturer Part',
            before: bComp.manufacturerPart || '—',
            after: hComp.manufacturerPart || '—',
          });
        }
        if ((bComp.supplierPart || '') !== (hComp.supplierPart || '')) {
          changes.push({
            field: 'Supplier Part',
            before: bComp.supplierPart || '—',
            after: hComp.supplierPart || '—',
          });
        }
        if ((bComp.footprintName || '') !== (hComp.footprintName || '')) {
          changes.push({
            field: 'Footprint',
            before: bComp.footprintName || '—',
            after: hComp.footprintName || '—',
          });
        }
        if (changes.length > 0) {
          modifiedComponents.push({ designator: des, changes });
        }
      }
    }
  }

  // Netlist topology diff
  const addedNets: string[] = [];
  const removedNets: string[] = [];
  const modifiedNets: NetModification[] = [];

  if (baseNetlist && headNetlist) {
    const allNets = [...new Set([...baseNetlist.nets.keys(), ...headNetlist.nets.keys()])].sort();
    for (const net of allNets) {
      const hasB = baseNetlist.nets.has(net);
      const hasH = headNetlist.nets.has(net);
      if (!hasB && hasH) {
        addedNets.push(net);
      } else if (hasB && !hasH) {
        removedNets.push(net);
      } else {
        const bPins = new Set(pinLabelsForNet(baseNetlist, net));
        const hPins = new Set(pinLabelsForNet(headNetlist, net));
        const addedPins = [...hPins].filter((p) => !bPins.has(p));
        const removedPins = [...bPins].filter((p) => !hPins.has(p));
        if (addedPins.length > 0 || removedPins.length > 0) {
          modifiedNets.push({ net, addedPins, removedPins });
        }
      }
    }
  }

  // Immutable guardrail checks
  const immutableSet = new Set((input.immutableDesignators ?? []).map((s) => s.trim()).filter(Boolean));
  const immutableViolations: ImmutableDriftViolation[] = [];
  for (const r of removedComponents) {
    if (immutableSet.has(r.designator)) {
      immutableViolations.push({
        designator: r.designator,
        reason: 'REMOVED',
        detail: `Protected component ${r.designator} (${r.value}) was removed in head.`,
      });
    }
  }
  for (const m of modifiedComponents) {
    if (immutableSet.has(m.designator)) {
      const desc = m.changes.map((c) => `${c.field}: ${c.before} -> ${c.after}`).join('; ');
      immutableViolations.push({
        designator: m.designator,
        reason: 'MODIFIED',
        detail: `Protected component ${m.designator} was mutated in head (${desc}).`,
      });
    }
  }

  // PCB & manufacturing delta
  const pcbEnabled = Boolean(
    input.includePcb ||
      baseReport.layers.some((l) => 'pcbDrcErrorCount' in l.metrics) ||
      headReport.layers.some((l) => 'pcbDrcErrorCount' in l.metrics),
  );
  const basePcbDrcErrors = numMetric(baseReport, 'L3_DRC', 'pcbDrcErrorCount');
  const headPcbDrcErrors = numMetric(headReport, 'L3_DRC', 'pcbDrcErrorCount');
  const baseRatlines = numMetric(baseReport, 'L3_DRC', 'pcbRatlineCount');
  const headRatlines = numMetric(headReport, 'L3_DRC', 'pcbRatlineCount');
  const baseMissingFootprints = numMetric(baseReport, 'L4_TOPOLOGY_BOM', 'pcbMissingFootprints');
  const headMissingFootprints = numMetric(headReport, 'L4_TOPOLOGY_BOM', 'pcbMissingFootprints');

  const pcbDelta: PcbDiffDelta = {
    enabled: pcbEnabled,
    basePcbDrcErrors,
    headPcbDrcErrors,
    pcbDrcDelta: headPcbDrcErrors - basePcbDrcErrors,
    baseRatlines,
    headRatlines,
    ratlineDelta: headRatlines - baseRatlines,
    baseMissingFootprints,
    headMissingFootprints,
    missingFootprintDelta: headMissingFootprints - baseMissingFootprints,
    baseGerberBytes: numMetric(baseReport, 'L4_TOPOLOGY_BOM', 'pcbGerberBytes'),
    headGerberBytes: numMetric(headReport, 'L4_TOPOLOGY_BOM', 'pcbGerberBytes'),
    basePnpBytes: numMetric(baseReport, 'L4_TOPOLOGY_BOM', 'pcbPickAndPlaceBytes'),
    headPnpBytes: numMetric(headReport, 'L4_TOPOLOGY_BOM', 'pcbPickAndPlaceBytes'),
  };

  const snapOpts = { fixedDesignators: input.immutableDesignators, autoLockConnectors: input.lockFixedConnectors };
  const geometryTamper =
    input.basePcb && input.headPcb
      ? detectProtectedGeometryTampering(captureProtectedGeometrySnapshot(input.basePcb, snapOpts), captureProtectedGeometrySnapshot(input.headPcb, snapOpts))
      : undefined;

  // Gate Verdict (4-state: ERROR > REGRESSION > IMPROVED > PASS_UNCHANGED)
  const scoreDelta = headReport.score - baseReport.score;
  const newErrors = newFindings.filter((f) => f.severity === 'error');
  const resolvedErrors = resolvedFindings.filter((f) => f.severity === 'error');
  const gateReasons: string[] = [];
  let gateVerdict: DiffGateVerdict;

  if (baseReport.verdict === 'ERROR' || headReport.verdict === 'ERROR') {
    gateVerdict = 'ERROR';
    gateReasons.push(
      `Infrastructure ERROR in ${baseReport.verdict === 'ERROR' ? 'base' : 'head'} judge run; PR gate abstains rather than misblaming hardware diff.`,
    );
  } else {
    if (VERDICT_RANK[headReport.verdict] < VERDICT_RANK[baseReport.verdict]) {
      gateReasons.push(`Overall verdict regressed (${baseReport.verdict} -> ${headReport.verdict}).`);
    }
    if (newErrors.length > 0) {
      gateReasons.push(`Introduced ${newErrors.length} new error-severity finding(s).`);
    }
    if (immutableViolations.length > 0) {
      gateReasons.push(
        `Immutable guardrail drift on ${immutableViolations.map((v) => v.designator).join(', ')}.`,
      );
    }
    if (pcbEnabled && (pcbDelta.pcbDrcDelta > 0 || pcbDelta.ratlineDelta > 0 || pcbDelta.missingFootprintDelta > 0)) {
      gateReasons.push(
        `PCB quality regressed (DRC delta=${pcbDelta.pcbDrcDelta}, ratlines delta=${pcbDelta.ratlineDelta}, missing footprints delta=${pcbDelta.missingFootprintDelta}).`,
      );
    }
    if (geometryTamper && geometryTamper.tamperCount > 0) {
      gateReasons.push(`Protected geometry tampered: ${geometryTamper.summary}`);
    }

    if (gateReasons.length > 0) {
      gateVerdict = 'REGRESSION';
    } else if (
      resolvedErrors.length > 0 ||
      VERDICT_RANK[headReport.verdict] > VERDICT_RANK[baseReport.verdict] ||
      scoreDelta > 0
    ) {
      gateVerdict = 'IMPROVED';
      gateReasons.push(
        `Resolved ${resolvedErrors.length} error(s); verdict ${baseReport.verdict} -> ${headReport.verdict} (score ${baseReport.score} -> ${headReport.score}).`,
      );
    } else {
      gateVerdict = 'PASS_UNCHANGED';
      gateReasons.push(
        `Zero regressions detected (verdict=${headReport.verdict}, score=${headReport.score}, 0 immutable drift).`,
      );
    }
  }

  return {
    schemaVersion: 'eda-bench.diff-judge/v1',
    timestamp:
      input.timestamp ||
      input.headReport.timestamp ||
      input.baseReport.timestamp ||
      '1970-01-01T00:00:00.000Z',
    baseLabel: input.baseLabel,
    headLabel: input.headLabel,
    gateVerdict,
    gateReasons,
    baseVerdict: baseReport.verdict,
    headVerdict: headReport.verdict,
    baseScore: baseReport.score,
    headScore: headReport.score,
    scoreDelta,
    layerDiffs,
    newFindings,
    resolvedFindings,
    persistentErrorCount,
    addedComponents,
    removedComponents,
    modifiedComponents,
    addedNets,
    removedNets,
    modifiedNets,
    immutableViolations,
    pcbDelta,
    ...(geometryTamper ? { geometryTamper } : {}),
  };
}
