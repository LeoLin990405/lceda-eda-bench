import { evaluateBomDeratingAndCost } from './bom-derating.js';
import type { DfmFinding, PickAndPlaceAnalysis } from './dfm-parser.js';
import type { GerberArchiveAnalysis } from './gerber-parser.js';
import type { BomRow, ParsedComponent, ParsedNetlist } from './netlist-parser.js';

export type DeratingProfile = 'desktop' | 'strict' | 'automotive';
export type FabGateStatus = 'PASS' | 'NEEDS_SIGN_OFF' | 'FAIL';

export interface DeratingProfileConfig {
  profile: DeratingProfile; label: string; capVoltageMultiplier: number;
  resistorPowerLimitRatio: number; resistorPowerLimitPct: number;
  maxJunctionTempC: number; requireMlccDcBiasSignOff: boolean;
}

export const DERATING_PROFILES: Record<DeratingProfile, DeratingProfileConfig> = {
  desktop: { profile: 'desktop', label: 'Desktop / Commercial', capVoltageMultiplier: 1.5, resistorPowerLimitRatio: 0.5, resistorPowerLimitPct: 50, maxJunctionTempC: 105, requireMlccDcBiasSignOff: false },
  strict: { profile: 'strict', label: 'Industrial / Strict', capVoltageMultiplier: 2.0, resistorPowerLimitRatio: 0.4, resistorPowerLimitPct: 40, maxJunctionTempC: 85, requireMlccDcBiasSignOff: true },
  automotive: { profile: 'automotive', label: 'Automotive / High-Rel', capVoltageMultiplier: 2.5, resistorPowerLimitRatio: 0.3, resistorPowerLimitPct: 30, maxJunctionTempC: 75, requireMlccDcBiasSignOff: true },
};

export interface FabChecklistItem { item: string; status: 'PASS' | 'WARN' | 'FAIL' | 'SIGN_OFF'; detail: string; }
export interface HumanSignOffItem { id: string; category: string; designators: string[]; reason: string; requiredAction: string; }
export interface NonOrthogonalRotationItem { designator: string; footprint: string; rotationDeg: number; }
export interface PolarizedRotationDriftGroup {
  groupKey: string; footprint: string; value: string;
  orientations: Array<{ designator: string; rotationDeg: number }>;
}

export interface FabSignOffGateInput {
  netlist?: ParsedNetlist | null; bom?: BomRow[] | null; pickAndPlace?: PickAndPlaceAnalysis | null;
  gerber?: GerberArchiveAnalysis | null; rawExcellonText?: string | null; profile?: DeratingProfile;
  requireBom?: boolean;
}

export interface FabSignOffGateResult {
  passed: boolean; gateStatus: FabGateStatus; profile: DeratingProfile; profileConfig: DeratingProfileConfig;
  jlcFreeProtoEligible: boolean; inferredCopperLayers: number | null; slotHoleCount: number;
  dnpDesignators: string[]; dnpLeakedInPnp: string[];
  nonOrthogonalRotations: NonOrthogonalRotationItem[]; polarizedRotationDrifts: PolarizedRotationDriftGroup[];
  checklist: FabChecklistItem[]; humanSignOffItems: HumanSignOffItem[];
  findings: DfmFinding[]; summary: string;
}

export interface BomPnpCoverageResult {
  ok: boolean; mountableBomDesignators: string[]; mountablePnpDesignators: string[];
  uncoveredPnpDesignators: string[]; duplicateBomDesignators: string[]; duplicatePnpDesignators: string[];
  invalidBomDesignators: string[]; invalidPnpDesignators: string[]; blankBomRowCount: number; errors: string[];
}

export interface ModelPhysicsPrediction { metric: string; designator?: string; claimedValue: number; unit: string; }
export interface PhysicsGroundTruth { metric: string; designator?: string; actualValue: number; unit: string; }
export interface PhysicsTruthComparisonRow {
  metric: string; designator?: string; unit: string; claimedValue: number; actualValue: number;
  absoluteError: number; relativeErrorPct: number; tolerancePct: number;
  hallucinated: boolean; status: 'ACCURATE' | 'HALLUCINATED'; note?: string;
}
export interface ModelVsPhysicsLedger {
  tolerancePct: number; totalPredictions: number; totalCompared: number; unmatchedPredictions: number;
  accurateCount: number; hallucinatedCount: number; accuracyPct: number; passed: boolean;
  rows: PhysicsTruthComparisonRow[];
}

const DNP_PRIMARY_RE = /(?:^|[\s,;/()[\]_-])(?:DNP|D\.N\.P\.?|NC|N\/C|NM|N\.M\.?)(?:$|[\s,;/()[\]_-])|do\s*not\s*(?:populate|place|mount|fit)|not\s*populated|不贴|空贴|不焊|空焊/i;
const DNP_DESC_RE = /^\s*NC\s*$|(?:^|[\s,;/()[\]_-])(?:DNP|D\.N\.P\.?|NM|N\.M\.?)(?:$|[\s,;/()[\]_-])|do\s*not\s*(?:populate|place|mount|fit)|not\s*populated|不贴|空贴|不焊|空焊/i;
const RECT_SMT_PKG_RE = /(?:^|[^0-9])(0201|0402|0603|0805|1206|1210|2010|2512)(?:[^0-9]|$)|(?:SOIC|SOP|SSOP|TSSOP|MSOP|QFP|LQFP|TQFP|QFN|DFN|WQFN|SOT|SOD)/i;
const POLARIZED_CAP_RE = /(?:tantal|electrolytic|elec|al-?cap|cp_|case[-_]?[abcde]\b|radial|polar|钽|电解|有极性|smd-?cap)/i;
const THERMAL_PAD_RE = /(?:QFN|DFN|WQFN|EPAD|POWERPAD|THERMAL|SOT-?223|TO-?252|TO-?263|DPAK|HSOP|ESOP|[-_]EP\b)/i;
const MECH_DES_RE = /^(?:J|P|CN|CON|USB|SW|KEY|BTN|H|MH)\d+/i;
const MECH_TEXT_RE = /(?:USB|TYPE-?C|HEADER|CONN|JACK|RJ45|HDMI|SWITCH|BUTTON|TACT|MOUNT|SCREW|SHIELD|JST|QWIIC|SH1\.0)/i;
const MLCC_CHIP_RE = /(?:^|[^0-9])(0201|0402|0603|0805|1206|1210)(?:[^0-9]|$)|X5R|X7R|X6S|Y5V|Z5U|MLCC/i;
const G85_SLOT_RE = /(?:^|[^A-Z])G85(?=$|[^0-9])/i;
const VALID_DES_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SI_SCALE: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, μ: 1e-6, m: 1e-3, '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };

const round2 = (n: number): number => Math.round(n * 100) / 100;
const normDes = (d: string): string => d.trim().toUpperCase();
const cmpAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const normAngle = (deg: number): number => (((Math.round(deg * 100) / 100) % 360) + 360) % 360;
const isNonOrthogonal = (deg: number): boolean => { const r = normAngle(deg) % 90; return Math.min(r, 90 - r) > 0.5; };
const isPolarizedPart = (des: string, fp: string, val: string, desc: string): boolean =>
  /^(?:D|LED|U|CP)\d+/i.test(des) || (/^C\d+/i.test(des) && POLARIZED_CAP_RE.test(`${fp} ${val} ${desc}`));

function collectDnpDesignators(netlist?: ParsedNetlist | null, bom?: BomRow[] | null): Set<string> {
  const dnp = new Set<string>();
  for (const c of netlist?.componentsByDesignator.values() ?? []) {
    if ([c.value, c.comment, c.manufacturerPart, c.supplierPart].some((s) => DNP_PRIMARY_RE.test(s)) ||
      DNP_DESC_RE.test(c.deviceName) || DNP_DESC_RE.test(c.description)) dnp.add(normDes(c.designator));
  }
  for (const row of bom ?? []) {
    if ([row.value, row.comment, row.manufacturerPart, row.supplierPart, row.footprint].some((s) => DNP_PRIMARY_RE.test(s))) {
      for (const d of row.designators) if (d.trim()) dnp.add(normDes(d));
    }
  }
  return dnp;
}

function inferCopperLayers(gerber?: GerberArchiveAnalysis | null): number | null {
  if (!gerber) return null;
  const outer = (gerber.layersPresent.topCopper ? 1 : 0) + (gerber.layersPresent.bottomCopper ? 1 : 0);
  return outer === 0 ? null : outer + gerber.fileNames.filter((f) => /\.(?:G\d+|GL\d+|GP\d+)$/i.test(f)).length;
}

function countG85Slots(rawExcellonText?: string | null): number {
  if (!rawExcellonText) return 0;
  return rawExcellonText.split(/\r?\n/).filter((l) => { const t = l.trim(); return t && !t.startsWith(';') && G85_SLOT_RE.test(t); }).length;
}

function parseUnit(raw: string): { scale: number; base: string } {
  const t = raw.trim().replace(/Ω$/u, 'ohm');
  if (!t || /^(?:mm|mil)$/i.test(t)) return { scale: 1, base: t.toLowerCase() };
  const m = t.match(/^([pnuµμmkKMG])?(V|A|Hz|s|W|ohm|F|H|%|°C|C|dB)$/i);
  return m ? { scale: SI_SCALE[m[1] ?? ''] ?? 1, base: m[2]!.toLowerCase() } : { scale: 1, base: t.toLowerCase() };
}

/** Pure mountable BOM-vs-PnP designator coverage & conflict validator (DNP/grouped-BOM/hand-solder aware). */
export function validateMountableBomPnpCoverage(
  bomRows: BomRow[], pnpRows: Array<{ designator: string }>, dnpDesignators?: Iterable<string>,
  pnpIntegrity?: { blankDesignatorLines?: number[]; invalidCoordDesignators?: string[]; invalidRotationDesignators?: string[]; duplicateDesignators?: string[]; malformedLines?: number[] },
): BomPnpCoverageResult {
  const dnpSet = new Set([...(dnpDesignators ?? [])].map((d) => normDes(d)).filter(Boolean));
  const seenBom = new Set<string>(), mountBom = new Set<string>(), dupBom = new Set<string>(), invalidBom = new Set<string>();
  const seenPnp = new Set<string>(), mountPnp: string[] = [], dupPnp = new Set<string>(), dupPnpKeys = new Set<string>(), invalidPnp = new Set<string>();
  const addDupPnp = (raw: string): void => { const t = raw.trim(), k = normDes(t); if (k && !dupPnpKeys.has(k)) { dupPnpKeys.add(k); dupPnp.add(t); } };
  let blankBomRowCount = 0;
  for (const row of bomRows) {
    const nonEmpty = row.designators.map((d) => d.trim()).filter(Boolean);
    if (nonEmpty.length === 0) { blankBomRowCount++; continue; }
    for (const t of nonEmpty) {
      if (!VALID_DES_RE.test(t)) { invalidBom.add(t); continue; }
      const k = normDes(t);
      if (seenBom.has(k)) dupBom.add(t); else { seenBom.add(k); if (!dnpSet.has(k)) mountBom.add(k); }
    }
  }
  for (const row of pnpRows) {
    const t = row.designator.trim();
    if (!t) { invalidPnp.add('<blank>'); continue; }
    if (!VALID_DES_RE.test(t)) { invalidPnp.add(t); continue; }
    const k = normDes(t);
    if (dnpSet.has(k)) continue;
    if (seenPnp.has(k)) addDupPnp(t); else { seenPnp.add(k); mountPnp.push(k); }
  }
  const blankPnpLines = [...new Set((pnpIntegrity?.blankDesignatorLines ?? []).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  const malformedPnpLines = [...new Set((pnpIntegrity?.malformedLines ?? []).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  const blankLineTokens = new Set<string>();
  for (const ln of blankPnpLines) { const tok = `line:${ln}`; blankLineTokens.add(tok); invalidPnp.add(tok); }
  const invalidCoordPnp = [...new Set((pnpIntegrity?.invalidCoordDesignators ?? []).map((d) => d.trim()).filter(Boolean))].sort(cmpAscii);
  const invalidRotPnp = [...new Set((pnpIntegrity?.invalidRotationDesignators ?? []).map((d) => d.trim()).filter(Boolean))].sort(cmpAscii);
  for (const d of pnpIntegrity?.duplicateDesignators ?? []) addDupPnp(d);
  const mountableBomDesignators = [...mountBom].sort(cmpAscii), mountablePnpDesignators = [...mountPnp].sort(cmpAscii);
  const uncoveredPnpDesignators = mountablePnpDesignators.filter((k) => !mountBom.has(k));
  const duplicateBomDesignators = [...dupBom].sort(cmpAscii), duplicatePnpDesignators = [...dupPnp].sort(cmpAscii);
  const invalidBomDesignators = [...invalidBom].sort(cmpAscii), invalidPnpDesignators = [...invalidPnp].sort(cmpAscii);
  const otherInvalidPnp = invalidPnpDesignators.filter((d) => !blankLineTokens.has(d));
  const errors: string[] = [];
  if (invalidBomDesignators.length) errors.push(`BOM contains malformed designator(s): ${invalidBomDesignators.join(', ')}.`);
  if (otherInvalidPnp.length) errors.push(`Pick&Place contains malformed/blank designator(s): ${otherInvalidPnp.join(', ')}.`);
  if (malformedPnpLines.length) errors.push(`Pick&Place contains malformed quote or shifted-column syntax error(s) (line(s): ${malformedPnpLines.join(', ')}).`);
  if (blankPnpLines.length) errors.push(`Pick&Place contains ${blankPnpLines.length} non-empty placement row(s) with blank designator (line(s): ${blankPnpLines.join(', ')}).`);
  if (invalidCoordPnp.length) errors.push(`Pick&Place contains non-numeric Mid X/Y coordinate(s) for: ${invalidCoordPnp.join(', ')}.`);
  if (invalidRotPnp.length) errors.push(`Pick&Place contains non-numeric rotation angle(s) for: ${invalidRotPnp.join(', ')}.`);
  if (uncoveredPnpDesignators.length) errors.push(`Mountable Pick&Place designator(s) missing from mountable BOM: ${uncoveredPnpDesignators.join(', ')}.`);
  if (duplicateBomDesignators.length) errors.push(`Duplicate/conflicting BOM designator(s): ${duplicateBomDesignators.join(', ')}.`);
  if (duplicatePnpDesignators.length) errors.push(`Duplicate Pick&Place designator(s): ${duplicatePnpDesignators.join(', ')}.`);
  return {
    ok: errors.length === 0, mountableBomDesignators, mountablePnpDesignators, uncoveredPnpDesignators,
    duplicateBomDesignators, duplicatePnpDesignators, invalidBomDesignators, invalidPnpDesignators, blankBomRowCount, errors,
  };
}

/** Pure Zero-Failure Fabrication & Explicit Human Sign-Off Gate (SPEC-01 / INV-SDD-1). */
export function evaluateFabSignOffGate(input: FabSignOffGateInput): FabSignOffGateResult {
  const profile: DeratingProfile = input.profile ?? 'desktop';
  const profileConfig = DERATING_PROFILES[profile];
  const findings: DfmFinding[] = [], checklist: FabChecklistItem[] = [], humanSignOffItems: HumanSignOffItem[] = [];
  const compMap = new Map<string, ParsedComponent>();
  for (const c of input.netlist?.componentsByDesignator.values() ?? []) compMap.set(normDes(c.designator), c);

  const dnpSet = collectDnpDesignators(input.netlist, input.bom);

  // 0. Required PCBA BOM Presence & Mountable Coverage Gate (FAB_BOM_MISSING / FAB_BOM_PNP_MISMATCH)
  if (input.requireBom === true) {
    const cov = validateMountableBomPnpCoverage(input.bom ?? [], input.pickAndPlace?.rows ?? [], dnpSet, input.pickAndPlace ?? undefined);
    const bomRawCount = (input.bom ?? []).reduce((n, r) => n + r.designators.filter((d) => d.trim()).length, 0);
    let bomErr: string | null = null;
    if (!input.bom || input.bom.length === 0 || bomRawCount === 0) bomErr = 'Required PCBA BOM CSV artifact is missing, empty, or has 0 valid component designators.';
    else if (cov.invalidBomDesignators.length > 0) bomErr = `Required PCBA BOM CSV contains malformed designator(s): ${cov.invalidBomDesignators.slice(0, 5).join(', ')}.`;
    else if (cov.mountablePnpDesignators.length > 0 && cov.mountableBomDesignators.length === 0) bomErr = `Post-DNP mountable BOM has 0 designators while Pick&Place contains ${cov.mountablePnpDesignators.length} mountable part(s).`;
    if (bomErr) {
      findings.push({ severity: 'error', code: 'FAB_BOM_MISSING', location: 'bom.csv', message: bomErr });
      checklist.push({ item: 'PCBA BOM Artifact Presence', status: 'FAIL', detail: bomErr });
    } else if (!cov.ok) {
      const loc = [...cov.uncoveredPnpDesignators, ...cov.duplicateBomDesignators, ...cov.duplicatePnpDesignators, ...cov.invalidPnpDesignators, ...(input.pickAndPlace?.invalidCoordDesignators ?? []), ...(input.pickAndPlace?.invalidRotationDesignators ?? [])].slice(0, 8).join(', ') || 'pick-and-place.csv';
      const msg = cov.errors.join(' ');
      findings.push({ severity: 'error', code: 'FAB_BOM_PNP_MISMATCH', location: loc, message: msg });
      checklist.push({ item: 'PCBA BOM Artifact Presence', status: 'FAIL', detail: msg });
    } else {
      checklist.push({ item: 'PCBA BOM Artifact Presence', status: 'PASS', detail: `${input.bom!.length} BOM row(s) (${cov.mountableBomDesignators.length} mountable designator(s)) parsed for PCBA release` });
    }
  } else if (input.pickAndPlace) {
    const p = input.pickAndPlace;
    if ((p.blankDesignatorLines?.length ?? 0) > 0 || (p.malformedLines?.length ?? 0) > 0 || p.invalidCoordDesignators.length > 0 || (p.invalidRotationDesignators?.length ?? 0) > 0 || p.duplicateDesignators.length > 0) {
      const pnpCov = validateMountableBomPnpCoverage([], [], undefined, p);
      const msg = pnpCov.errors.join(' ');
      findings.push({ severity: 'error', code: 'FAB_BOM_PNP_MISMATCH', location: 'pick-and-place.csv', message: msg });
      checklist.push({ item: 'Pick&Place Row Integrity', status: 'FAIL', detail: msg });
    }
  }

  // 1. DNP Isolation Gate (FAB_DNP_IN_PNP)
  const dnpDesignators = [...dnpSet].sort();
  const leaked = new Set<string>();
  for (const row of input.pickAndPlace?.rows ?? []) if (dnpSet.has(normDes(row.designator))) leaked.add(row.designator.trim());
  const dnpLeakedInPnp = [...leaked].sort();
  if (dnpLeakedInPnp.length > 0) {
    findings.push({ severity: 'error', code: 'FAB_DNP_IN_PNP', location: dnpLeakedInPnp.join(', '), message: `DNP/NC component(s) erroneously present in Pick&Place: ${dnpLeakedInPnp.join(', ')}.` });
    checklist.push({ item: 'DNP / Assembly Isolation', status: 'FAIL', detail: `${dnpLeakedInPnp.length} DNP part(s) leaked into PnP (${dnpLeakedInPnp.join(', ')})` });
  } else {
    checklist.push({ item: 'DNP / Assembly Isolation', status: input.pickAndPlace ? 'PASS' : 'WARN', detail: input.pickAndPlace ? `${dnpDesignators.length} DNP part(s) cleanly excluded from ${input.pickAndPlace.rows.length} PnP rows` : 'Pick&Place data not provided; DNP exclusion not verified' });
  }

  // 2. SMT Rotation & Polarity Audit (FAB_PNP_NON_ORTHOGONAL_ROT, FAB_POLARIZED_ROTATION_DRIFT)
  const nonOrthogonalRotations: NonOrthogonalRotationItem[] = [];
  const polGroups = new Map<string, { footprint: string; value: string; orientations: Array<{ designator: string; rotationDeg: number }> }>();
  for (const row of input.pickAndPlace?.rows ?? []) {
    const netComp = compMap.get(normDes(row.designator));
    const footprint = (row.footprint || netComp?.footprintName || '').trim();
    const value = (row.value || netComp?.value || netComp?.comment || '').trim();
    if (RECT_SMT_PKG_RE.test(footprint) && isNonOrthogonal(row.rotationDeg)) {
      nonOrthogonalRotations.push({ designator: row.designator, footprint, rotationDeg: row.rotationDeg });
      findings.push({
        severity: 'warn', code: 'FAB_PNP_NON_ORTHOGONAL_ROT', location: row.designator,
        message: `Rectangular SMT part ${row.designator} (${footprint}) has non-90° rotation ${row.rotationDeg}°.`,
      });
    }
    if (isPolarizedPart(row.designator, footprint, value, netComp?.description ?? '') && footprint) {
      const key = `${row.designator.replace(/\d+.*$/, '').toUpperCase()}|${footprint.toUpperCase()}|${value.toUpperCase()}`;
      const grp = polGroups.get(key) ?? { footprint, value, orientations: [] };
      grp.orientations.push({ designator: row.designator, rotationDeg: normAngle(row.rotationDeg) });
      polGroups.set(key, grp);
    }
  }
  const polarizedRotationDrifts: PolarizedRotationDriftGroup[] = [];
  for (const [groupKey, grp] of polGroups.entries()) {
    if (grp.orientations.length >= 2 && new Set(grp.orientations.map((o) => Math.round(o.rotationDeg) % 360)).size > 1) {
      polarizedRotationDrifts.push({ groupKey, ...grp });
      findings.push({
        severity: 'warn', code: 'FAB_POLARIZED_ROTATION_DRIFT', location: grp.orientations.map((o) => o.designator).join(', '),
        message: `Polarized parts (${grp.footprint} / ${grp.value || 'unlabeled'}) diverge in orientation: ${grp.orientations.map((o) => `${o.designator}@${o.rotationDeg}°`).join(', ')}.`,
      });
    }
  }
  checklist.push({
    item: 'SMT Rotation & Polarity Consistency',
    status: !input.pickAndPlace ? 'WARN' : nonOrthogonalRotations.length > 0 || polarizedRotationDrifts.length > 0 ? 'SIGN_OFF' : 'PASS',
    detail: !input.pickAndPlace ? 'Pick&Place data not provided' : `${nonOrthogonalRotations.length} non-orthogonal SMT angle(s), ${polarizedRotationDrifts.length} polarized drift group(s)`,
  });

  // 3. Excellon G85 Slot-Hole & JLCPCB Free-Proto Gate
  const slotHoleCount = Math.max(countG85Slots(input.rawExcellonText), input.gerber?.slots?.length ?? 0);
  if (slotHoleCount > 0) findings.push({ severity: 'warn', code: 'FAB_SLOT_HOLE_DETECTED', location: 'Drill_PTH_Through.DRL', message: `Detected ${slotHoleCount} Excellon G85 routed slot(s); verify plated (>=0.5mm) / NPTH (>=1.0mm) slot width in JLCPCB CAM preview.` });
  checklist.push({ item: 'Excellon G85 Routed Slots', status: slotHoleCount > 0 ? 'SIGN_OFF' : 'PASS', detail: slotHoleCount > 0 ? `${slotHoleCount} G85 routed slot(s) detected; verify CAM preview` : 'No G85 routed slots detected' });

  const inferredCopperLayers = inferCopperLayers(input.gerber);
  let jlcFreeProtoEligible = false;
  if (input.gerber?.outline) {
    const { widthMm, heightMm } = input.gerber.outline, minDrill = input.gerber.minDrillMm, reasons: string[] = [];
    if (input.gerber.missingRequiredLayers.length > 0) reasons.push(`missing layers: ${input.gerber.missingRequiredLayers.join(', ')}`);
    if (widthMm > 100 || heightMm > 100) reasons.push(`board ${widthMm}x${heightMm}mm > 100x100mm`);
    if (minDrill !== null && minDrill < 0.2) reasons.push(`minDrill ${minDrill}mm < 0.2mm`);
    if (inferredCopperLayers !== null && inferredCopperLayers > 4) reasons.push(`${inferredCopperLayers} copper layers > 4`);
    jlcFreeProtoEligible = reasons.length === 0;
    const layerNote = inferredCopperLayers !== null && inferredCopperLayers > 2 ? `${inferredCopperLayers}-layer coupon eligible (verify JLCPCB 4-layer coupon terms)` : `${inferredCopperLayers ?? 2}-layer standard free-proto eligible`;
    findings.push({
      severity: jlcFreeProtoEligible ? 'info' : 'warn', code: 'FAB_FREE_PROTO_ELIGIBLE', location: 'Gerber_BoardOutlineLayer.GKO',
      message: jlcFreeProtoEligible ? `JLCPCB free-prototype eligible (${widthMm}x${heightMm}mm, minDrill=${minDrill ?? 'N/A'}mm, ${layerNote}).` : `Not eligible for JLCPCB free prototype: ${reasons.join('; ')}.`,
    });
    checklist.push({ item: 'JLCPCB Free-Proto Gate (<=100x100mm, >=0.2mm drill)', status: jlcFreeProtoEligible ? 'PASS' : 'WARN', detail: jlcFreeProtoEligible ? `${widthMm}x${heightMm}mm · ${layerNote}` : reasons.join('; ') });
  } else checklist.push({ item: 'JLCPCB Free-Proto Gate (<=100x100mm, >=0.2mm drill)', status: 'WARN', detail: 'Gerber outline unavailable' });

  // 4. Derating Profile Enforcement
  if (input.netlist) {
    const der = evaluateBomDeratingAndCost(input.netlist, {
      capacitorVoltageDeratingFactor: profileConfig.capVoltageMultiplier,
      resistorPowerDeratingMaxRatio: profileConfig.resistorPowerLimitRatio,
    });
    const activeErrs = der.findings.filter((f) => f.severity === 'error' && (!f.location || !dnpSet.has(normDes(f.location))));
    findings.push(...activeErrs);
    checklist.push({
      item: `Derating Profile (${profile}: ${profileConfig.capVoltageMultiplier}x V / ${profileConfig.resistorPowerLimitPct}% P / <=${profileConfig.maxJunctionTempC}°C Tj)`,
      status: activeErrs.length === 0 ? 'PASS' : 'FAIL',
      detail: activeErrs.length === 0 ? `${der.capacitorChecks.length} cap(s) passed ${profile} derating` : `${activeErrs.length} violation(s) under ${profile}`,
    });
  }

  // 5. Explicit Human Sign-Off Ledger
  const thermalPadDes = new Set<string>(), mechDes = new Set<string>(), pin1Des = new Set<string>(), mlccDes = new Set<string>();
  const scanSignOff = (des: string, fp: string, val: string, desc: string): void => {
    const clean = des.trim();
    if (!clean || dnpSet.has(normDes(clean))) return;
    const blob = `${fp} ${val} ${desc}`;
    if (THERMAL_PAD_RE.test(blob)) thermalPadDes.add(clean);
    if (MECH_DES_RE.test(clean) || MECH_TEXT_RE.test(blob)) mechDes.add(clean);
    if (isPolarizedPart(clean, fp, val, desc) || /^(?:Q|Y)\d+/i.test(clean)) pin1Des.add(clean);
    if (/^C\d+/i.test(clean) && !POLARIZED_CAP_RE.test(blob) && !/\b(?:C0G|NP0)\b/i.test(blob) && (MLCC_CHIP_RE.test(blob) || !fp)) mlccDes.add(clean);
  };
  for (const c of compMap.values()) scanSignOff(c.designator, c.footprintName, c.value || c.comment, c.description);
  for (const r of input.pickAndPlace?.rows ?? []) scanSignOff(r.designator, r.footprint, r.value, '');

  if (thermalPadDes.size > 0) humanSignOffItems.push({ id: 'SIGNOFF-THERMAL-PAD', category: 'exposed-thermal-pad-stencil', designators: [...thermalPadDes].sort(), reason: 'Exposed thermal pads require window-pane paste apertures (50–70%) to prevent solder voiding and floating.', requiredAction: 'Review GTP/GBP paste stencil windowing and thermal via tenting/plugging before fab release.' });
  if (mechDes.size > 0) humanSignOffItems.push({ id: 'SIGNOFF-MECH-CLEARANCE', category: 'mechanical-enclosure-clearance', designators: [...mechDes].sort(), reason: 'Connectors, switches, and mounting hardware require 3D enclosure/cable clearance beyond 2D electrical DRC.', requiredAction: 'Verify connector overhang, mating access, and STEP 3D housing clearance against mechanical drawings.' });
  if (pin1Des.size > 0) humanSignOffItems.push({ id: 'SIGNOFF-PIN1-ORIENTATION', category: 'pin1-datasheet-orientation', designators: [...pin1Des].sort(), reason: polarizedRotationDrifts.length > 0 ? `Detected ${polarizedRotationDrifts.length} polarized drift group(s); tape-and-reel zero angle needs datasheet check.` : 'Silkscreen Pin-1 / cathode marks and reel zero-angle conventions must be verified against official datasheets.', requiredAction: 'Cross-check Pin-1 dot / cathode bar on JLCPCB 3D SMT preview against each component datasheet.' });
  if (profileConfig.requireMlccDcBiasSignOff && mlccDes.size > 0) humanSignOffItems.push({ id: 'SIGNOFF-MLCC-DC-BIAS', category: 'mlcc-dc-bias-derating', designators: [...mlccDes].sort(), reason: `Under ${profile} profile (${profileConfig.capVoltageMultiplier}x V / max Tj ${profileConfig.maxJunctionTempC}°C), Class-II MLCCs lose 30–70% capacitance under DC bias.`, requiredAction: 'Verify manufacturer DC-bias C(V) derating curves at operating rail voltage and worst-case temperature.' });
  if (nonOrthogonalRotations.length > 0) humanSignOffItems.push({ id: 'SIGNOFF-NON-ORTHOGONAL-ROT', category: 'non-orthogonal-smt-rotation', designators: nonOrthogonalRotations.map((r) => r.designator).sort(), reason: `${nonOrthogonalRotations.length} rectangular SMT part(s) have non-90° rotation(s) requiring pick-and-place verification.`, requiredAction: 'Confirm non-orthogonal SMT rotations on JLCPCB 3D SMT preview before releasing pick-and-place.' });
  if (slotHoleCount > 0) humanSignOffItems.push({ id: 'SIGNOFF-ROUTED-SLOTS', category: 'excellon-routed-slots', designators: [], reason: `${slotHoleCount} Excellon G85 routed slot(s) require fab CAM confirmation of plating and milling bit width.`, requiredAction: 'Inspect JLCPCB Gerber/Drill online preview to confirm plated vs NPTH slot geometry.' });
  checklist.push({ item: 'Explicit Human Sign-Off Ledger', status: humanSignOffItems.length > 0 ? 'SIGN_OFF' : 'PASS', detail: humanSignOffItems.length > 0 ? `${humanSignOffItems.length} item(s) deferred to human engineer sign-off` : 'No human sign-off items triggered' });

  const hasHardErrors = findings.some((f) => f.severity === 'error');
  const hasManufacturingAnomalies =
    slotHoleCount > 0 || nonOrthogonalRotations.length > 0 || polarizedRotationDrifts.length > 0;
  const gateStatus: FabGateStatus = hasHardErrors ? 'FAIL' : hasManufacturingAnomalies ? 'NEEDS_SIGN_OFF' : 'PASS';
  const passed = gateStatus === 'PASS';
  const summary = `Fab Sign-Off Gate ${gateStatus} (${profile}; errors=${findings.filter((f) => f.severity === 'error').length}, warns=${findings.filter((f) => f.severity === 'warn').length}, signOff=${humanSignOffItems.length}, freeProto=${jlcFreeProtoEligible}).`;
  return {
    passed, gateStatus, profile, profileConfig, jlcFreeProtoEligible, inferredCopperLayers, slotHoleCount,
    dnpDesignators, dnpLeakedInPnp, nonOrthogonalRotations, polarizedRotationDrifts,
    checklist, humanSignOffItems, findings, summary,
  };
}

/**
 * Pure Model Prediction vs NGspice/MNA Physics Ground-Truth Ledger (SPEC-01 / INV-SDD-1).
 * Compares quantitative model claims against simulator measurements and flags numerical hallucinations.
 */
export function compareModelPredictionsToPhysics(
  predictions: ModelPhysicsPrediction[],
  groundTruth: PhysicsGroundTruth[],
  tolerancePct = 15,
): ModelVsPhysicsLedger {
  const keyOf = (metric: string, designator?: string): string =>
    `${metric.trim().toLowerCase().replace(/[\s_-]+/g, '_')}::${(designator ?? '').trim().toUpperCase()}`;
  const truthMap = new Map<string, PhysicsGroundTruth>();
  for (const gt of groundTruth) truthMap.set(keyOf(gt.metric, gt.designator), gt);

  const rows: PhysicsTruthComparisonRow[] = [];
  let unmatchedPredictions = 0;
  for (const pred of predictions) {
    const gt = truthMap.get(keyOf(pred.metric, pred.designator));
    if (!gt) { unmatchedPredictions++; continue; }
    const pUnit = parseUnit(pred.unit);
    const gUnit = parseUnit(gt.unit);
    let claimed = pred.claimedValue;
    let note: string | undefined;
    if (pUnit.base === gUnit.base) claimed = pred.claimedValue * (pUnit.scale / gUnit.scale);
    else if (pred.unit.trim().toLowerCase() !== gt.unit.trim().toLowerCase()) {
      note = `Unit mismatch: claimed "${pred.unit}" vs ground truth "${gt.unit}"`;
    }
    const absoluteError = round2(Math.abs(claimed - gt.actualValue));
    const relativeErrorPct = note
      ? 999.9
      : Math.abs(gt.actualValue) < 1e-12
        ? (Math.abs(claimed) < 1e-12 ? 0 : 999.9)
        : round2((Math.abs(claimed - gt.actualValue) / Math.abs(gt.actualValue)) * 100);
    const hallucinated = Boolean(note) || relativeErrorPct > tolerancePct;
    rows.push({
      metric: gt.metric, designator: gt.designator ?? pred.designator, unit: gt.unit,
      claimedValue: round2(claimed), actualValue: round2(gt.actualValue),
      absoluteError, relativeErrorPct, tolerancePct, hallucinated,
      status: hallucinated ? 'HALLUCINATED' : 'ACCURATE', ...(note ? { note } : {}),
    });
  }
  const accurateCount = rows.filter((r) => !r.hallucinated).length;
  const hallucinatedCount = rows.length - accurateCount;
  return {
    tolerancePct, totalPredictions: predictions.length, totalCompared: rows.length, unmatchedPredictions,
    accurateCount, hallucinatedCount,
    accuracyPct: rows.length > 0 ? round2((accurateCount / rows.length) * 100) : 100,
    passed: hallucinatedCount === 0, rows,
  };
}
