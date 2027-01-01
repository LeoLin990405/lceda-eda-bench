import { evaluateBomDeratingAndCost, parseComponentRatings, type ComponentRatingInfo } from './bom-derating.js';
import { deriveLcscStockStatus, normalizeLcscCode, normalizePackageFamily, type LcscStockStatus } from './lcsc-truth.js';
import { parseEngineeringValue } from './mna-solver.js';
import type { BomRow, ParsedComponent, ParsedNetlist } from './netlist-parser.js';
import type { LcscCatalogPart } from './sim-types.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];
export type BasicDropInKind = 'resistor' | 'capacitor' | 'semiconductor';
export type SupplyRiskSeverity = 'low' | 'medium' | 'high';
export type SupplyRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export interface JlcBasicDropInPart {
  lcsc: string; kind: BasicDropInKind; packageFamily: string; packageLabel: string; mfr: string;
  nominalValueSi?: number; valueLabel: string; ratedPowerMw?: number; tolerancePct?: number;
  ratedVoltageV?: number; dielectric?: string; familyAliases?: readonly string[]; unitPriceUsd: number;
}
export interface BatchPcbaCostInput { bomUnitCostUsd: number; extendedUniqueParts: number; throughHoleUniqueParts: number; throughHolePinPlacements?: number; quantities?: number[]; fxCnyPerUsd?: number; }
export interface BatchPcbaTierCost {
  quantity: number; partsTotalUsd: number; extendedFeederFeeUsd: number; thSetupFeeUsd: number;
  setupFeesTotalUsd: number; totalAssemblyDeltaUsd: number; perBoardUsd: number;
  setupFeesTotalCny: number; totalAssemblyDeltaCny: number; perBoardCny: number;
}
export interface BatchPcbaCostBreakdown { bomUnitCostUsd: number; extendedUniqueParts: number; throughHoleUniqueParts: number; throughHolePinPlacements: number; fxCnyPerUsd: number; tiers: BatchPcbaTierCost[]; }
export interface PartConsolidationOpportunity {
  kind: 'resistor' | 'capacitor'; packageFamily: string; valueLabel: string; keepPartKey: string;
  keepLcscCode: string | null; keepDesignators: string[]; absorbedPartKeys: string[]; absorbedDesignators: string[];
  eliminatedUniqueParts: number; eliminatedExtendedParts: number; estimatedFeederFeeSavingsUsd: number; rationale: string;
}
export interface BasicDropInSubstitution {
  fromPartKey: string; fromLcscCode: string | null; designators: string[]; kind: BasicDropInKind;
  packageFamily: string; originalSummary: string; candidate: JlcBasicDropInPart;
  estimatedFeederFeeSavingsUsd: number; estimatedUnitCostDeltaUsd: number | null; rationale: string;
}
export interface RejectedSubstitution {
  partKey: string; designators: string[]; needsVoltageVerification: boolean; message: string;
  reasonCode: 'UNKNOWN_CAP_VOLTAGE' | 'VOLTAGE_DOWNGRADE' | 'POWER_DOWNGRADE' | 'TOLERANCE_DOWNGRADE' | 'DIELECTRIC_DOWNGRADE';
}
export interface SupplyChainRiskItem { code: 'BOM_OPT_MISSING_LCSC' | 'BOM_OPT_STOCK_RISK' | 'BOM_OPT_HIGH_COST_EXTENDED' | 'BOM_OPT_MIXED_TH_SMT'; severity: SupplyRiskSeverity; designators: string[]; lcscCode?: string; message: string; }
export interface BomOptimizerInput { netlist?: ParsedNetlist | null; bom?: BomRow[] | null; catalogParts?: Record<string, LcscCatalogPart | null>; quantities?: number[]; fxCnyPerUsd?: number; }
export interface BomOptimizationReport {
  activeComponentCount: number; dnpExcludedCount: number; dnpDesignators: string[];
  uniquePartsBefore: number; uniquePartsAfter: number; extendedUniqueBefore: number; extendedUniqueAfter: number;
  throughHoleUniqueParts: number; consolidations: PartConsolidationOpportunity[];
  basicSubstitutions: BasicDropInSubstitution[]; rejectedSubstitutions: RejectedSubstitution[];
  beforeBatchCosts: BatchPcbaCostBreakdown; afterBatchCosts: BatchPcbaCostBreakdown;
  maxEstimatedSavingsUsd: number; maxEstimatedSavingsCny: number;
  supplyRisks: SupplyChainRiskItem[]; riskLevel: SupplyRiskLevel; findings: Finding[]; summary: string;
}

const mkRes = (pkg: string, mw: number, usd: number, rows: Array<[string, number, string, string]>): JlcBasicDropInPart[] =>
  rows.map(([lcsc, si, val, mfr]) => ({ lcsc, kind: 'resistor', packageFamily: pkg, packageLabel: pkg, mfr, nominalValueSi: si, valueLabel: val, ratedPowerMw: mw, tolerancePct: 1, unitPriceUsd: usd }));
const mkCaps = (rows: Array<[string, string, number, string, string, number, string, number, number]>): JlcBasicDropInPart[] =>
  rows.map(([lcsc, pkg, si, val, mfr, v, diel, tol, usd]) => ({ lcsc, kind: 'capacitor', packageFamily: pkg, packageLabel: pkg, mfr, nominalValueSi: si, valueLabel: val, ratedVoltageV: v, dielectric: diel, tolerancePct: tol, unitPriceUsd: usd }));
const mkSemis = (rows: Array<[string, string, string, string, number, readonly string[], number]>): JlcBasicDropInPart[] =>
  rows.map(([lcsc, pf, pl, mfr, v, aliases, usd]) => ({ lcsc, kind: 'semiconductor', packageFamily: pf, packageLabel: pl, mfr, valueLabel: mfr, ratedVoltageV: v, familyAliases: aliases, unitPriceUsd: usd }));

/** Curated offline JLCPCB Basic-library drop-in reference table (verified LCSC C-codes). */
export const JLC_BASIC_DROPIN_CATALOG: readonly JlcBasicDropInPart[] = [
  ...mkRes('0402', 62.5, 0.0012, [['C17168', 0, '0Ω', '0402WGF0000TCE'], ['C25092', 22, '22Ω', '0402WGF220JTCE'], ['C25076', 100, '100Ω', '0402WGF1000TCE'], ['C25104', 330, '330Ω', '0402WGF3300TCE'], ['C11702', 1e3, '1kΩ', '0402WGF1001TCE'], ['C25879', 2.2e3, '2.2kΩ', '0402WGF2201TCE'], ['C25900', 4.7e3, '4.7kΩ', '0402WGF4701TCE'], ['C25744', 1e4, '10kΩ', '0402WGF1002TCE'], ['C25792', 4.7e4, '47kΩ', '0402WGF4702TCE'], ['C25741', 1e5, '100kΩ', '0402WGF1003TCE']]),
  ...mkRes('0603', 100, 0.0015, [['C21189', 0, '0Ω', '0603WAF0000T5E'], ['C23345', 22, '22Ω', '0603WAF220JT5E'], ['C22775', 100, '100Ω', '0603WAF1000T5E'], ['C23138', 330, '330Ω', '0603WAF3300T5E'], ['C21190', 1e3, '1kΩ', '0603WAF1001T5E'], ['C4190', 2.2e3, '2.2kΩ', '0603WAF2201T5E'], ['C23162', 4.7e3, '4.7kΩ', '0603WAF4701T5E'], ['C23186', 5.1e3, '5.1kΩ', '0603WAF5101T5E'], ['C25804', 1e4, '10kΩ', '0603WAF1002T5E'], ['C25819', 4.7e4, '47kΩ', '0603WAF4702T5E'], ['C25803', 1e5, '100kΩ', '0603WAF1003T5E']]),
  ...mkRes('0805', 125, 0.0022, [['C17477', 0, '0Ω', '0805W8F0000T5E'], ['C17408', 100, '100Ω', '0805W8F1000T5E'], ['C17630', 330, '330Ω', '0805W8F3300T5E'], ['C17513', 1e3, '1kΩ', '0805W8F1001T5E'], ['C17520', 2.2e3, '2.2kΩ', '0805W8F2201T5E'], ['C17673', 4.7e3, '4.7kΩ', '0805W8F4701T5E'], ['C17414', 1e4, '10kΩ', '0805W8F1002T5E'], ['C17713', 4.7e4, '47kΩ', '0805W8F4702T5E'], ['C149504', 1e5, '100kΩ', '0805W8F1003T5E']]),
  ...mkCaps([
    ['C1549', '0402', 18e-12, '18pF', '0402CG180J500NT', 50, 'C0G', 5, 0.002], ['C1555', '0402', 22e-12, '22pF', '0402CG220J500NT', 50, 'C0G', 5, 0.002],
    ['C1525', '0402', 100e-9, '100nF', 'CL05B104KO5NNNC', 16, 'X7R', 10, 0.0018], ['C307331', '0402', 100e-9, '100nF', 'CL05B104KB54PNC', 50, 'X7R', 10, 0.0028],
    ['C52923', '0402', 1e-6, '1uF', 'CL05A105KA5NQNC', 25, 'X5R', 10, 0.0038], ['C1647', '0603', 18e-12, '18pF', 'CL10C180JB8NNNC', 50, 'C0G', 5, 0.0035],
    ['C1653', '0603', 22e-12, '22pF', 'CL10C220JB8NNNC', 50, 'C0G', 5, 0.0035], ['C14663', '0603', 100e-9, '100nF', 'CC0603KRX7R9BB104', 50, 'X7R', 10, 0.0042],
    ['C15849', '0603', 1e-6, '1uF', 'CL10A105KB8NNNC', 50, 'X5R', 10, 0.0068], ['C96446', '0603', 10e-6, '10uF', 'CL10A106MA8NRNC', 25, 'X5R', 20, 0.0155],
    ['C1804', '0805', 22e-12, '22pF', 'CL21C220JBANNNC', 50, 'C0G', 5, 0.0048], ['C49678', '0805', 100e-9, '100nF', 'CC0805KRX7R9BB104', 50, 'X7R', 10, 0.0065],
    ['C28323', '0805', 1e-6, '1uF', 'CL21B105KBFNNNE', 50, 'X7R', 10, 0.0115], ['C15850', '0805', 10e-6, '10uF', 'CL21A106KAYNNNE', 25, 'X5R', 10, 0.0221],
  ]),
  ...mkSemis([
    ['C6186', 'SOT-223', 'SOT-223', 'AMS1117-3.3', 15, ['AMS1117-3.3', 'AMS1117-3V3'], 0.201],
    ['C8678', 'SMA', 'SMA', 'SS34', 40, ['SS34'], 0.0344], ['C2128', 'SOD-323', 'SOD-323', '1N4148WS', 75, ['1N4148WS'], 0.0085],
    ['C8545', 'SOT-23-3', 'SOT-23', '2N7002', 60, ['2N7002'], 0.0125], ['C7519', 'SOT-23-6', 'SOT-23-6', 'USBLC6-2SC6', 5.25, ['USBLC6-2SC6'], 0.078],
  ]),
];

const BASIC_LCSC_SET = new Set(JLC_BASIC_DROPIN_CATALOG.map((p) => p.lcsc));
const DNP_PRIMARY_RE = /(?:^|[\s,;/()[\]_-])(?:DNP|D\.N\.P\.?|NC|N\/C|NM|N\.M\.?)(?:$|[\s,;/()[\]_-])|do\s*not\s*(?:populate|place|mount|fit)|not\s*populated|不贴|空贴|不焊|空焊/i;
const DNP_DESC_RE = /^\s*NC\s*$|(?:^|[\s,;/()[\]_-])(?:DNP|D\.N\.P\.?|NM|N\.M\.?)(?:$|[\s,;/()[\]_-])|do\s*not\s*(?:populate|place|mount|fit)|not\s*populated|不贴|空贴|不焊|空焊/i;
const POLARIZED_CAP_RE = /(?:tantal|electrolytic|elec|al-?cap|cp_|case[-_]?[abcde]\b|radial|polar|钽|电解|有极性)/i;
const SMD_CHIP_CODE_RE = /^(?:0201|0402|0603|0805|1206|1210|1812|2010|2512)$/;
const CAP_UNIT_RE = /[pnuµμm]f?$|f$/i;
const RES_UNIT_RE = /(?:Ω|Ω|ohms?|^[0-9]+(?:\.[0-9]+)?[rRkKM]$|^\d+[rRkKM]\d+$)/i;
const DIEL_RANK: Record<string, number> = { C0G: 4, NP0: 4, X7R: 3, X6S: 2, X5R: 2, Y5V: 1, Z5U: 1 };

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;
const normDes = (d: string): string => d.trim().toUpperCase();
const posInt = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const posNum = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
const dielRank = (d: string | null | undefined): number => (d ? (DIEL_RANK[d.toUpperCase()] ?? 0) : 0);
const isDnpText = (fields: string[], descFields: string[] = []): boolean =>
  fields.some((s) => DNP_PRIMARY_RE.test(s)) || descFields.some((s) => DNP_DESC_RE.test(s));
const valuesMatchPct = (orig: number, cand: number, maxPct = 1): boolean =>
  Number.isFinite(orig) && Number.isFinite(cand) && orig >= 0 && cand >= 0 &&
  ((orig === 0 && cand === 0) || (orig > 0 && cand > 0 && Math.abs(cand - orig) / orig <= maxPct / 100 + 1e-12));
const matchesSemiFamily = (aliases: readonly string[] | undefined, text: string): boolean =>
  Boolean(aliases?.length && text.trim() && aliases.some((a) => new RegExp(`(?<![A-Z0-9.-])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9.-])`, 'i').test(text)));
const fmtPassive = (kind: 'resistor' | 'capacitor', si: number): string => kind === 'resistor'
  ? (si === 0 ? '0Ω' : si >= 1e6 ? `${r2(si / 1e6)}MΩ` : si >= 1e3 ? `${r2(si / 1e3)}kΩ` : `${r2(si)}Ω`)
  : (si >= 1e-6 ? `${r2(si * 1e6)}uF` : si >= 1e-9 ? `${r2(si * 1e9)}nF` : `${r2(si * 1e12)}pF`);

function parseTolerancePct(text: string): number | null {
  let minTol: number | null = null;
  for (const m of text.matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*%/g)) {
    const v = Number.parseFloat(m[1]!);
    if (Number.isFinite(v) && v > 0 && v <= 50) minTol = minTol === null ? v : Math.min(minTol, v);
  }
  return minTol;
}

function extractPassiveValueSi(kind: 'resistor' | 'capacitor', fields: string[], descText: string): number | null {
  const tryTok = (tok: string, needUnit: boolean): number | null => {
    const t = tok.trim();
    if (!t || SMD_CHIP_CODE_RE.test(t) || (kind === 'capacitor' && !CAP_UNIT_RE.test(t)) || (kind === 'resistor' && needUnit && !RES_UNIT_RE.test(t))) return null;
    const v = parseEngineeringValue(t);
    return v !== null && v >= 0 && (kind === 'resistor' || v > 0) ? v : null;
  };
  for (const raw of fields) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const direct = tryTok(trimmed, false);
    if (direct !== null) return direct;
    for (const [i, tok] of trimmed.split(/[\s,;/()±]+/).entries()) { const hit = tryTok(tok, i > 0); if (hit !== null) return hit; }
  }
  const tagged = descText.match(/(?:阻值|容值)\s*[:：=]\s*([^\s;,/]+)/);
  if (tagged?.[1]) { const hit = tryTok(tagged[1], false); if (hit !== null) return hit; }
  for (const tok of descText.split(/[\s,;/():：]+/)) { const hit = tryTok(tok, true); if (hit !== null) return hit; }
  return null;
}

/** Pure JLCPCB batch PCBA cost & setup-fee amortization model (INV-SDD-1). */
export function computeBatchPcbaCost(input: BatchPcbaCostInput): BatchPcbaCostBreakdown {
  const bomUnitCostUsd = posNum(input.bomUnitCostUsd), extendedUniqueParts = posInt(input.extendedUniqueParts);
  const throughHoleUniqueParts = posInt(input.throughHoleUniqueParts), throughHolePinPlacements = posInt(input.throughHolePinPlacements);
  const fxCnyPerUsd = posNum(input.fxCnyPerUsd) || 7.25;
  const rawQtys = (input.quantities ?? [5, 20, 100]).map(posInt).filter((q) => q >= 1);
  const quantities = [...new Set(rawQtys.length > 0 ? rawQtys : [5, 20, 100])].sort((a, b) => a - b);
  const extendedFeederFeeUsd = r2(extendedUniqueParts * 3);
  const thSetupFeeUsd = throughHoleUniqueParts > 0 ? r2(3.5 + throughHoleUniqueParts * 1.5) : 0;
  const setupFeesTotalUsd = r2(extendedFeederFeeUsd + thSetupFeeUsd), setupFeesTotalCny = r2(setupFeesTotalUsd * fxCnyPerUsd);
  const tiers: BatchPcbaTierCost[] = quantities.map((quantity) => {
    const partsTotalUsd = r2(bomUnitCostUsd * quantity), totalAssemblyDeltaUsd = r2(partsTotalUsd + extendedFeederFeeUsd + thSetupFeeUsd), perBoardUsd = r4(totalAssemblyDeltaUsd / quantity);
    return { quantity, partsTotalUsd, extendedFeederFeeUsd, thSetupFeeUsd, setupFeesTotalUsd, totalAssemblyDeltaUsd, perBoardUsd, setupFeesTotalCny, totalAssemblyDeltaCny: r2(totalAssemblyDeltaUsd * fxCnyPerUsd), perBoardCny: r4(perBoardUsd * fxCnyPerUsd) };
  });
  return { bomUnitCostUsd, extendedUniqueParts, throughHoleUniqueParts, throughHolePinPlacements, fxCnyPerUsd, tiers };
}

interface NormPart {
  designator: string; partKey: string; lcscCode: string | null; hasExplicitPartId: boolean;
  kind: BasicDropInKind | 'other'; mountType: 'SMD' | 'TH'; jlcPartClass: 'Basic' | 'Extended' | 'Unknown';
  packageFamily: string | null; footprint: string; nominalValueSi: number | null;
  ratedVoltageV: number | null; ratedPowerMw: number | null; tolerancePct: number | null;
  dielectric: string | null; unitPriceUsd: number | null; stockStatus: LcscStockStatus;
  catalogMissing: boolean; textBlob: string; summaryLabel: string;
}

function isConsolidationSafe(target: NormPart, reqs: readonly NormPart[], kind: 'resistor' | 'capacitor'): boolean {
  if (kind === 'capacitor' && !reqs.every((r) => r.ratedVoltageV !== null) && !reqs.every((r) => r.ratedVoltageV === null)) return false;
  return reqs.every((r) => kind === 'capacitor'
    ? (r.ratedVoltageV === null || (target.ratedVoltageV !== null && target.ratedVoltageV >= r.ratedVoltageV)) &&
      (!r.dielectric || dielRank(r.dielectric) < 3 || dielRank(target.dielectric) >= dielRank(r.dielectric))
    : (r.ratedPowerMw === null || (target.ratedPowerMw !== null && target.ratedPowerMw >= r.ratedPowerMw)) &&
      (r.tolerancePct === null || r.tolerancePct >= 1 || (target.tolerancePct !== null && target.tolerancePct <= r.tolerancePct)));
}

function checkBasicSafety(group: readonly NormPart[], cand: JlcBasicDropInPart): { code: RejectedSubstitution['reasonCode']; msg: string } | null {
  for (const g of group) {
    if (cand.kind === 'capacitor') {
      if (g.ratedVoltageV === null) return { code: 'UNKNOWN_CAP_VOLTAGE', msg: `${g.designator} (${g.partKey}) capacitor voltage rating unknown; verify before swapping to ${cand.lcsc} (${cand.ratedVoltageV}V).` };
      if (cand.ratedVoltageV === undefined || cand.ratedVoltageV < g.ratedVoltageV) return { code: 'VOLTAGE_DOWNGRADE', msg: `${g.designator} (${g.partKey}) rated ${g.ratedVoltageV}V cannot be downgraded to ${cand.lcsc} (${cand.ratedVoltageV ?? '?'}V).` };
      if (g.dielectric && dielRank(g.dielectric) >= 3 && dielRank(cand.dielectric) < dielRank(g.dielectric)) return { code: 'DIELECTRIC_DOWNGRADE', msg: `${g.designator} (${g.partKey}) ${g.dielectric} cannot be downgraded to ${cand.lcsc} (${cand.dielectric ?? '?'}).` };
    } else if (cand.kind === 'resistor') {
      if (g.ratedPowerMw === null || cand.ratedPowerMw === undefined || cand.ratedPowerMw < g.ratedPowerMw) return { code: 'POWER_DOWNGRADE', msg: `${g.designator} (${g.partKey}) rated ${g.ratedPowerMw ?? '?'}mW exceeds ${cand.lcsc} (${cand.ratedPowerMw ?? '?'}mW).` };
      if (g.tolerancePct !== null && g.tolerancePct < 1 && (cand.tolerancePct === undefined || cand.tolerancePct > g.tolerancePct)) return { code: 'TOLERANCE_DOWNGRADE', msg: `${g.designator} (${g.partKey}) ±${g.tolerancePct}% cannot be downgraded to ${cand.lcsc} (±${cand.tolerancePct ?? '?'}%).` };
    } else if (g.ratedVoltageV !== null && cand.ratedVoltageV !== undefined && cand.ratedVoltageV < g.ratedVoltageV) {
      return { code: 'VOLTAGE_DOWNGRADE', msg: `${g.designator} (${g.partKey}) rated ${g.ratedVoltageV}V exceeds ${cand.lcsc} (${cand.ratedVoltageV}V).` };
    }
  }
  return null;
}

const summarizeCost = (rows: Array<{ partKey: string; mountType: 'SMD' | 'TH'; jlcPartClass: string; unitPriceUsd: number | null }>) => {
  const uniq = new Set<string>(), ext = new Set<string>(), th = new Set<string>();
  let bomUnitCostUsd = 0;
  for (const r of rows) {
    uniq.add(r.partKey);
    if (r.mountType === 'TH') th.add(r.partKey); else if (r.jlcPartClass === 'Extended') ext.add(r.partKey);
    if (r.unitPriceUsd !== null) bomUnitCostUsd += r.unitPriceUsd;
  }
  return { uniq: uniq.size, ext: ext.size, th: th.size, bomUnitCostUsd: r4(bomUnitCostUsd) };
};

/** Pure JLCPCB BOM & PCBA Batch Cost Optimizer (INV-SDD-1). */
export function optimizeBomForJlcpcb(input: BomOptimizerInput): BomOptimizationReport {
  const catalogParts = input.catalogParts ?? {}, dnpSet = new Set<string>(), bomByDes = new Map<string, BomRow>();
  for (const c of input.netlist?.componentsByDesignator.values() ?? []) {
    if (isDnpText([c.value, c.comment, c.manufacturerPart, c.supplierPart], [c.deviceName, c.description])) dnpSet.add(normDes(c.designator));
  }
  for (const row of input.bom ?? []) {
    const isDnp = isDnpText([row.value, row.comment, row.manufacturerPart, row.supplierPart, row.footprint]);
    for (const d of row.designators) if (d.trim()) { if (isDnp) dnpSet.add(normDes(d)); else bomByDes.set(normDes(d), row); }
  }
  const rawActive: ParsedComponent[] = [], seenDes = new Set<string>(), ratingByDes = new Map<string, ComponentRatingInfo>();
  if (input.netlist) {
    const activeMap = new Map<string, ParsedComponent>();
    for (const c of input.netlist.componentsByDesignator.values()) {
      if (dnpSet.has(normDes(c.designator))) continue;
      const b = bomByDes.get(normDes(c.designator));
      const merged: ParsedComponent = { ...c, value: c.value || b?.value || '', comment: c.comment || b?.comment || '', footprintName: c.footprintName || b?.footprint || '', manufacturerPart: c.manufacturerPart || b?.manufacturerPart || '', supplierPart: c.supplierPart || b?.supplierPart || '' };
      activeMap.set(merged.designator, merged); seenDes.add(normDes(merged.designator)); rawActive.push(merged);
    }
    if (activeMap.size > 0) for (const r of evaluateBomDeratingAndCost({ ...input.netlist, componentsByDesignator: activeMap }).ratings) ratingByDes.set(normDes(r.designator), r);
  }
  for (const [idx, row] of (input.bom ?? []).entries()) {
    if (isDnpText([row.value, row.comment, row.manufacturerPart, row.supplierPart, row.footprint])) continue;
    const desList = row.designators.length > 0 ? row.designators : Array.from({ length: posInt(row.quantity) }, (_, k) => `BOM_${idx + 1}_${k + 1}`);
    for (const des of desList) {
      const clean = des.trim();
      if (!clean || dnpSet.has(normDes(clean)) || seenDes.has(normDes(clean))) continue;
      seenDes.add(normDes(clean));
      rawActive.push({ uniqueId: `bom-${clean}`, designator: clean, value: row.value, comment: row.comment, deviceName: row.comment, manufacturerPart: row.manufacturerPart, supplierPart: row.supplierPart, footprintName: row.footprint, jlcPartClass: '', description: row.manufacturerPart, voltageRatingRaw: '', pins: [] });
    }
  }
  rawActive.sort((a, b) => a.designator.localeCompare(b.designator, undefined, { numeric: true }));

  const items: NormPart[] = rawActive.map((comp) => {
    const rating = ratingByDes.get(normDes(comp.designator)) ?? parseComponentRatings(comp);
    const lcscCode = normalizeLcscCode(comp.supplierPart), hasCat = lcscCode !== null && lcscCode in catalogParts;
    const cat = hasCat ? catalogParts[lcscCode!] ?? null : undefined, catalogMissing = hasCat && cat === null;
    const jlcPartClass: NormPart['jlcPartClass'] = cat ? (cat.isBasic ? 'Basic' : 'Extended')
      : rating.jlcPartClass !== 'Unknown' ? rating.jlcPartClass : lcscCode && BASIC_LCSC_SET.has(lcscCode) ? 'Basic' : 'Unknown';
    const textBlob = [comp.value, comp.comment, comp.manufacturerPart, comp.deviceName, comp.description, cat?.description ?? ''].filter(Boolean).join(' ');
    const kind: NormPart['kind'] = /^R\d+/i.test(comp.designator) ? 'resistor'
      : /^C\d+/i.test(comp.designator) && !POLARIZED_CAP_RE.test(`${comp.footprintName} ${textBlob}`) ? 'capacitor'
        : !/^C\d+/i.test(comp.designator) ? 'semiconductor' : 'other';
    const packageFamily = normalizePackageFamily(comp.footprintName) ?? (cat ? normalizePackageFamily(cat.packageName) : null);
    const nominalValueSi = kind === 'resistor' || kind === 'capacitor' ? extractPassiveValueSi(kind, [comp.value, comp.comment], `${comp.description} ${cat?.description ?? ''}`) : null;
    const ratedVoltageV = rating.ratedVoltageV !== null && cat?.ratedVoltageV != null ? Math.max(rating.ratedVoltageV, cat.ratedVoltageV) : (rating.ratedVoltageV ?? cat?.ratedVoltageV ?? null);
    const ratedPowerMw = rating.ratedPowerMw !== null && cat?.ratedPowerMw != null ? Math.max(rating.ratedPowerMw, cat.ratedPowerMw) : (rating.ratedPowerMw ?? cat?.ratedPowerMw ?? null);
    const catDiel = cat?.description.match(/\b(C0G|NP0|X7R|X5R|X6S|Y5V|Z5U)\b/i)?.[1]?.toUpperCase() ?? null;
    const mpnClean = comp.manufacturerPart.trim().toUpperCase();
    return {
      designator: comp.designator, partKey: lcscCode ?? (mpnClean ? `MPN:${mpnClean}` : `NO_LCSC:${comp.designator}`),
      lcscCode, hasExplicitPartId: Boolean(lcscCode || mpnClean), kind, mountType: rating.mountType, jlcPartClass,
      packageFamily, footprint: comp.footprintName, nominalValueSi, ratedVoltageV, ratedPowerMw,
      tolerancePct: parseTolerancePct(textBlob), dielectric: dielRank(rating.dielectric) >= dielRank(catDiel) ? (rating.dielectric ?? catDiel) : catDiel,
      unitPriceUsd: cat?.unitPriceUsd ?? null, stockStatus: catalogMissing ? 'out_of_stock' : cat ? deriveLcscStockStatus(cat) : 'unknown',
      catalogMissing, textBlob, summaryLabel: [comp.value || comp.comment || comp.manufacturerPart || comp.designator, packageFamily ?? comp.footprintName].filter(Boolean).join(' '),
    };
  });

  // 1. Safe JLCPCB Basic Drop-In Substitutions
  const byPartKey = new Map<string, NormPart[]>();
  for (const it of items) { const arr = byPartKey.get(it.partKey) ?? []; arr.push(it); byPartKey.set(it.partKey, arr); }
  const basicSubstitutions: BasicDropInSubstitution[] = [], rejectedSubstitutions: RejectedSubstitution[] = [];
  for (const [partKey, group] of byPartKey.entries()) {
    const lead = group[0]!, pkg = lead.packageFamily;
    if (lead.mountType !== 'SMD' || lead.jlcPartClass !== 'Extended' || !pkg || lead.kind === 'other' || group.some((g) => g.packageFamily !== pkg || g.kind !== lead.kind || g.mountType !== 'SMD')) continue;
    const pool = JLC_BASIC_DROPIN_CATALOG.filter((cand) => cand.kind === lead.kind && cand.packageFamily === pkg && (!lead.lcscCode || cand.lcsc !== lead.lcscCode) &&
      (lead.kind === 'semiconductor' ? group.every((g) => matchesSemiFamily(cand.familyAliases, g.textBlob))
        : cand.nominalValueSi !== undefined && group.every((g) => g.nominalValueSi !== null && valuesMatchPct(g.nominalValueSi, cand.nominalValueSi!, 1))));
    if (pool.length === 0) continue;
    let firstReject: RejectedSubstitution | null = null;
    const safe: JlcBasicDropInPart[] = [];
    for (const cand of pool) {
      const err = checkBasicSafety(group, cand);
      if (!err) safe.push(cand);
      else if (!firstReject) firstReject = { partKey, designators: group.map((g) => g.designator), reasonCode: err.code, needsVoltageVerification: err.code === 'UNKNOWN_CAP_VOLTAGE', message: err.msg };
    }
    if (safe.length > 0) {
      safe.sort((a, b) => (dielRank(b.dielectric) - dielRank(a.dielectric)) || ((b.ratedVoltageV ?? 0) - (a.ratedVoltageV ?? 0)) || (a.unitPriceUsd - b.unitPriceUsd));
      const best = safe[0]!;
      basicSubstitutions.push({
        fromPartKey: partKey, fromLcscCode: lead.lcscCode, designators: group.map((g) => g.designator), kind: lead.kind, packageFamily: pkg, originalSummary: lead.summaryLabel,
        candidate: best, estimatedFeederFeeSavingsUsd: 3, estimatedUnitCostDeltaUsd: lead.unitPriceUsd !== null ? r4(best.unitPriceUsd - lead.unitPriceUsd) : null,
        rationale: `Same ${pkg} package & verified ratings -> swap Extended ${partKey} to JLCPCB Basic ${best.lcsc} (${best.mfr}) to save $3.00 feeder fee.`,
      });
    } else if (firstReject) rejectedSubstitutions.push(firstReject);
  }

  // 2. Duplicate Passive Part Consolidations
  const consolidations: PartConsolidationOpportunity[] = [];
  const clusters: Array<{ kind: 'resistor' | 'capacitor'; mountType: 'SMD' | 'TH'; pkg: string; val: number; members: NormPart[] }> = [];
  for (const it of items) {
    if (!it.hasExplicitPartId || (it.kind !== 'resistor' && it.kind !== 'capacitor') || !it.packageFamily || it.nominalValueSi === null) continue;
    const hit = clusters.find((c) => c.kind === it.kind && c.mountType === it.mountType && c.pkg === it.packageFamily && valuesMatchPct(c.val, it.nominalValueSi!, 1));
    if (hit) hit.members.push(it); else clusters.push({ kind: it.kind, mountType: it.mountType, pkg: it.packageFamily, val: it.nominalValueSi, members: [it] });
  }
  for (const cl of clusters) {
    const keys = [...new Set(cl.members.map((m) => m.partKey))];
    if (keys.length < 2) continue;
    const cands = keys.map((k) => ({ key: k, rows: cl.members.filter((m) => m.partKey === k) })).filter((e) => isConsolidationSafe(e.rows[0]!, cl.members, cl.kind));
    if (cands.length === 0) continue;
    cands.sort((a, b) => {
      const ra = a.rows[0]!, rb = b.rows[0]!;
      return ((rb.jlcPartClass === 'Basic' ? 1 : 0) - (ra.jlcPartClass === 'Basic' ? 1 : 0)) || ((rb.stockStatus === 'in_stock' ? 1 : 0) - (ra.stockStatus === 'in_stock' ? 1 : 0)) || ((rb.ratedVoltageV ?? 0) - (ra.ratedVoltageV ?? 0)) || ((ra.unitPriceUsd ?? 999) - (rb.unitPriceUsd ?? 999));
    });
    const keep = cands[0]!, absorbedKeys = keys.filter((k) => k !== keep.key);
    if (keep.rows[0]!.jlcPartClass !== 'Basic' && absorbedKeys.every((k) => cl.members.find((m) => m.partKey === k)?.jlcPartClass === 'Basic')) continue;
    const elimExt = absorbedKeys.filter((k) => cl.members.find((m) => m.partKey === k)?.jlcPartClass === 'Extended' && cl.mountType === 'SMD').length;
    const label = fmtPassive(cl.kind, cl.val);
    consolidations.push({
      kind: cl.kind, packageFamily: cl.pkg, valueLabel: label, keepPartKey: keep.key, keepLcscCode: keep.rows[0]!.lcscCode, keepDesignators: keep.rows.map((r) => r.designator),
      absorbedPartKeys: absorbedKeys, absorbedDesignators: cl.members.filter((m) => m.partKey !== keep.key).map((r) => r.designator),
      eliminatedUniqueParts: absorbedKeys.length, eliminatedExtendedParts: elimExt, estimatedFeederFeeSavingsUsd: r2(elimExt * 3),
      rationale: `Consolidate ${keys.length} distinct ${label} ${cl.pkg} lines onto ${keep.key} to eliminate ${absorbedKeys.length} reel(s)${elimExt > 0 ? ` and save $${r2(elimExt * 3)} in feeder fees` : ''}.`,
    });
  }

  // 3. Before vs After Batch Costs (state-simulated to prevent double-counting)
  const beforeState = summarizeCost(items), subByKey = new Map(basicSubstitutions.map((s) => [s.fromPartKey, s]));
  const consByAbs = new Map<string, { keepPartKey: string; keepClass: string; keepPrice: number | null }>();
  for (const c of consolidations) { const rep = byPartKey.get(c.keepPartKey)?.[0]; for (const abs of c.absorbedPartKeys) consByAbs.set(abs, { keepPartKey: c.keepPartKey, keepClass: rep?.jlcPartClass ?? 'Unknown', keepPrice: rep?.unitPriceUsd ?? null }); }
  const afterState = summarizeCost(items.map((it) => {
    const sub = subByKey.get(it.partKey);
    if (sub) return { partKey: sub.candidate.lcsc, mountType: it.mountType, jlcPartClass: 'Basic', unitPriceUsd: it.unitPriceUsd !== null ? sub.candidate.unitPriceUsd : null };
    const cons = consByAbs.get(it.partKey), keepSub = cons ? subByKey.get(cons.keepPartKey) : undefined;
    if (keepSub) return { partKey: keepSub.candidate.lcsc, mountType: it.mountType, jlcPartClass: 'Basic', unitPriceUsd: it.unitPriceUsd !== null ? keepSub.candidate.unitPriceUsd : null };
    if (cons) return { partKey: cons.keepPartKey, mountType: it.mountType, jlcPartClass: cons.keepClass, unitPriceUsd: it.unitPriceUsd !== null && cons.keepPrice !== null ? cons.keepPrice : it.unitPriceUsd };
    return { partKey: it.partKey, mountType: it.mountType, jlcPartClass: it.jlcPartClass, unitPriceUsd: it.unitPriceUsd };
  }));
  const beforeBatchCosts = computeBatchPcbaCost({ bomUnitCostUsd: beforeState.bomUnitCostUsd, extendedUniqueParts: beforeState.ext, throughHoleUniqueParts: beforeState.th, quantities: input.quantities, fxCnyPerUsd: input.fxCnyPerUsd });
  const afterBatchCosts = computeBatchPcbaCost({ bomUnitCostUsd: afterState.bomUnitCostUsd, extendedUniqueParts: afterState.ext, throughHoleUniqueParts: afterState.th, quantities: input.quantities, fxCnyPerUsd: input.fxCnyPerUsd });
  const maxEstimatedSavingsUsd = Math.max(0, ...beforeBatchCosts.tiers.map((b, i) => r2(b.totalAssemblyDeltaUsd - (afterBatchCosts.tiers[i]?.totalAssemblyDeltaUsd ?? b.totalAssemblyDeltaUsd))));
  const maxEstimatedSavingsCny = r2(maxEstimatedSavingsUsd * beforeBatchCosts.fxCnyPerUsd);

  // 4. Supply-Chain Risk Ledger & LayerResult-compatible findings
  const supplyRisks: SupplyChainRiskItem[] = [], findings: Finding[] = [];
  const pushRisk = (code: SupplyChainRiskItem['code'], severity: SupplyRiskSeverity, fSev: Finding['severity'], designators: string[], message: string, lcscCode?: string) => {
    supplyRisks.push({ code, severity, designators, ...(lcscCode ? { lcscCode } : {}), message });
    findings.push({ severity: fSev, code, message, location: designators.join(', ') });
  };
  const missingLcscDes = items.filter((i) => !i.lcscCode).map((i) => i.designator);
  if (missingLcscDes.length > 0) pushRisk('BOM_OPT_MISSING_LCSC', 'high', 'warn', missingLcscDes, `${missingLcscDes.length} active component(s) lack a valid LCSC C-code (${missingLcscDes.join(', ')}); JLCPCB SMT cannot auto-source them.`);
  for (const [partKey, grp] of byPartKey.entries()) {
    const rep = grp[0]!;
    if (!rep.lcscCode) continue;
    const desList = grp.map((g) => g.designator);
    if (rep.catalogMissing || rep.stockStatus === 'out_of_stock') pushRisk('BOM_OPT_STOCK_RISK', 'high', 'error', desList, `${rep.lcscCode} (${desList.join(', ')}) is ${rep.catalogMissing ? 'not found in LCSC catalog' : 'out of stock on JLCPCB/LCSC'}.`, rep.lcscCode);
    else if (rep.jlcPartClass === 'Extended' && rep.stockStatus === 'unknown') pushRisk('BOM_OPT_STOCK_RISK', 'medium', 'warn', desList, `Extended part ${rep.lcscCode} (${desList.join(', ')}) has unverified/unknown live stock; confirm availability before PCBA order.`, rep.lcscCode);
    if (rep.jlcPartClass === 'Extended' && rep.unitPriceUsd !== null && !subByKey.has(partKey) && (rep.unitPriceUsd >= 1.5 || rep.unitPriceUsd * grp.length >= 3.0)) pushRisk('BOM_OPT_HIGH_COST_EXTENDED', 'medium', 'warn', desList, `Single-source high-cost Extended part ${rep.lcscCode} (${desList.join(', ')}): $${r4(rep.unitPriceUsd)}/ea ($${r2(rep.unitPriceUsd * grp.length)}/board); qualify a second source.`, rep.lcscCode);
  }
  if (items.some((i) => i.mountType === 'SMD') && beforeState.th > 0) {
    const thDes = items.filter((i) => i.mountType === 'TH').map((i) => i.designator);
    pushRisk('BOM_OPT_MIXED_TH_SMT', beforeState.th >= 3 ? 'medium' : 'low', 'info', thDes, `Mixed SMT + Through-Hole assembly (${beforeState.th} unique TH part(s): ${thDes.join(', ')}) adds ~$${beforeBatchCosts.tiers[0]?.thSetupFeeUsd ?? 0} hand-solder setup overhead.`);
  }
  for (const sub of basicSubstitutions) findings.push({ severity: 'info', code: 'BOM_OPT_BASIC_DROPIN', message: sub.rationale, location: sub.designators.join(', ') });
  for (const cons of consolidations) findings.push({ severity: 'info', code: 'BOM_OPT_CONSOLIDATE', message: cons.rationale, location: cons.absorbedDesignators.join(', ') });

  const highCnt = supplyRisks.filter((r) => r.severity === 'high').length, medCnt = supplyRisks.filter((r) => r.severity === 'medium').length;
  const riskLevel: SupplyRiskLevel = highCnt > 0 || medCnt >= 3 ? 'HIGH' : medCnt > 0 ? 'MEDIUM' : 'LOW';
  const dnpDesignators = [...dnpSet].sort();
  return {
    activeComponentCount: items.length, dnpExcludedCount: dnpDesignators.length, dnpDesignators,
    uniquePartsBefore: beforeState.uniq, uniquePartsAfter: afterState.uniq, extendedUniqueBefore: beforeState.ext, extendedUniqueAfter: afterState.ext,
    throughHoleUniqueParts: beforeState.th, consolidations, basicSubstitutions, rejectedSubstitutions, beforeBatchCosts, afterBatchCosts,
    maxEstimatedSavingsUsd, maxEstimatedSavingsCny, supplyRisks, riskLevel, findings,
    summary: `BOM Optimizer: ${items.length} active part(s) (${dnpDesignators.length} DNP excluded), ${basicSubstitutions.length} safe Basic drop-in(s), ${consolidations.length} consolidation(s), up to $${maxEstimatedSavingsUsd} saved, supply risk ${riskLevel}.`,
  };
}
