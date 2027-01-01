import { z } from 'zod';
import {
  deriveLcscStockStatus,
  normalizeLcscCode,
  type LcscCatalogPartWithStockStatus,
  type LcscPartVerificationRow,
  type LcscStockStatus,
} from './lcsc-truth.js';
import type { LcscCatalogPart } from './sim-types.js';

const RefAssetSchema = z
  .object({
    name: z.string().optional(),
    uuid: z.string().optional(),
    libraryUuid: z.string().optional(),
  })
  .optional();

const JlcNativeDeviceRawSchema = z
  .object({
    uuid: z.string().optional(),
    libraryUuid: z.string().optional(),
    name: z.string().optional(),
    symbolName: z.string().optional(),
    symbolUuid: z.string().optional(),
    symbol: RefAssetSchema,
    footprintName: z.string().optional(),
    footprintUuid: z.string().optional(),
    footprint: RefAssetSchema,
    model3DName: z.string().optional(),
    model3DUuid: z.string().optional(),
    model3D: RefAssetSchema,
    description: z.string().optional(),
    displayTitle: z.string().optional(),
    title: z.string().optional(),
    manufacturer: z.string().optional(),
    manufacturerId: z.string().optional(),
    supplier: z.string().optional(),
    supplierId: z.string().optional(),
    classification: z.union([z.array(z.string()), z.record(z.string(), z.unknown())]).optional(),
    otherProperty: z.record(z.string(), z.unknown()).optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export interface NativeLibraryCoverageSummary {
  totalWithLcsc: number;
  nativeVerifiedCount: number;
  dualSourceCount: number;
  nativeOnlyCount: number;
  mirrorOnlyCount: number;
  withOfficialSymbolCount: number;
  withOfficialFootprintCount: number;
  with3dModelCount: number;
  withDatasheetCount: number;
  model3dCoveragePct: number;
}

function readPropStr(props: Record<string, unknown> | undefined, keys: string[]): string {
  if (!props) return '';
  for (const k of keys) {
    const v = props[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

function extractNativeVoltageV(text: string): number | null {
  const m = text.match(/(?:^|[\s/,_;:：-])(\d+(?:\.\d+)?)\s*(kV|V)(?=$|[\s/,_;:：-])/i);
  if (!m?.[1]) return null;
  const v = Number.parseFloat(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  return m[2]?.toLowerCase() === 'kv' ? v * 1000 : v;
}

function extractNativePowerMw(text: string): number | null {
  const frac = text.match(/(\d+)\s*\/\s*(\d+)\s*W\b/i);
  if (frac?.[1] && frac[2]) {
    const n = Number.parseFloat(frac[1]);
    const d = Number.parseFloat(frac[2]);
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0) return Math.round((n / d) * 1000 * 100) / 100;
  }
  const m = text.match(/(?:^|[\s/,_;:：-])(\d+(?:\.\d+)?)\s*(mW|W)(?=$|[\s/,_;:：-])/i);
  if (!m?.[1]) return null;
  const p = Number.parseFloat(m[1]);
  if (!Number.isFinite(p) || p <= 0) return null;
  return m[2]?.toLowerCase() === 'w' ? p * 1000 : p;
}

function parseVerifiedNativeStock(
  rawObj: Record<string, unknown>,
  props: Record<string, unknown> | undefined,
): number | null {
  const candidates: unknown[] = [rawObj.stock, props?.stock, props?.Stock, props?.['LCSC Stock']];
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.floor(val);
    }
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
      const n = Number.parseInt(val.trim(), 10);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}

function normalizePartStockFields(part: LcscCatalogPart): LcscCatalogPartWithStockStatus {
  const stockStatus = deriveLcscStockStatus(part);
  const stockUnknown = stockStatus === 'unknown';
  return {
    ...part,
    stock: stockUnknown ? -1 : part.stock,
    stockUnknown,
    inStock: stockStatus === 'in_stock',
    stockStatus,
  };
}

/**
 * Pure Zod-validated parser for native JLCEDA Pro `eda.lib_Device.getByLcscIds(...)`
 * and `eda.lib_Device.search(...)` responses (INV-SDD-1, zero I/O).
 */
export function parseJlcNativeDeviceItems(raw: unknown): LcscCatalogPartWithStockStatus[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: LcscCatalogPartWithStockStatus[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    const parsed = JlcNativeDeviceRawSchema.safeParse(item);
    if (!parsed.success) continue;
    const d = parsed.data;
    const props = d.otherProperty ?? d.attributes;

    const rawCode = readPropStr(props, ['Supplier Part', 'LCSC Part', 'lcscId']) || d.supplierId || '';
    const lcscCode = normalizeLcscCode(rawCode);
    if (!lcscCode || seen.has(lcscCode)) continue;
    seen.add(lcscCode);

    const mfr = readPropStr(props, ['Manufacturer']) || d.manufacturer || '';
    const manufacturerPart =
      readPropStr(props, ['Manufacturer Part']) || d.manufacturerId || d.displayTitle || d.name || '';
    const packageName =
      readPropStr(props, ['Supplier Footprint', 'Package', 'Footprint Title']) ||
      d.footprintName ||
      d.footprint?.name ||
      '';
    const jlcClass = readPropStr(props, ['JLCPCB Part Class', 'jlcLibraryCategory']).toLowerCase();
    const isBasic =
      jlcClass.includes('basic') || jlcClass.includes('standard') || jlcClass.includes('基础');
    const isPreferred = jlcClass.includes('preferred') || jlcClass.includes('优选');
    const description = d.description || readPropStr(props, ['Description', 'LCSC Part Name']) || '';
    const datasheetRaw = readPropStr(props, ['Datasheet', 'datasheet']);
    const datasheetUrl = /^https?:\/\//i.test(datasheetRaw) ? datasheetRaw : undefined;

    const voltageText = `${readPropStr(props, ['Voltage Rated', 'Voltage-Supply(Max)', 'Overload Voltage (Max)', 'Voltage - Supply'])} ${description}`;
    const powerText = `${readPropStr(props, ['Power(Watts)', 'Power'])} ${description}`;

    const symbolUuid = d.symbolUuid || d.symbol?.uuid || readPropStr(props, ['Symbol']) || undefined;
    const footprintUuid = d.footprintUuid || d.footprint?.uuid || readPropStr(props, ['Footprint']) || undefined;
    const model3DUuid = d.model3DUuid || d.model3D?.uuid || readPropStr(props, ['3D Model']) || undefined;
    const model3DName = d.model3DName || d.model3D?.name || readPropStr(props, ['3D Model Title']) || undefined;

    const categories = Array.isArray(d.classification) ? d.classification : [];
    const verifiedStock = parseVerifiedNativeStock(d as Record<string, unknown>, props);
    const stockUnknown = verifiedStock === null;
    const stock = stockUnknown ? -1 : verifiedStock;
    const stockStatus: LcscStockStatus = stockUnknown
      ? 'unknown'
      : stock > 0
        ? 'in_stock'
        : 'out_of_stock';

    out.push({
      lcscCode,
      mfr,
      manufacturerPart: manufacturerPart || undefined,
      packageName,
      description,
      stock,
      stockUnknown,
      stockStatus,
      unitPriceUsd: null,
      isBasic,
      isPreferred,
      category: categories[0] ?? readPropStr(props, ['Type']),
      subcategory: categories[1] ?? '',
      inStock: stockStatus === 'in_stock',
      ratedVoltageV: extractNativeVoltageV(voltageText),
      ratedPowerMw: extractNativePowerMw(powerText),
      deviceUuid: d.uuid || undefined,
      libraryUuid: d.libraryUuid || undefined,
      symbolUuid,
      footprintUuid,
      model3DUuid,
      model3DName,
      datasheetUrl,
      source: 'jlc-native',
    });
  }

  return out;
}

/**
 * Pure deterministic dual-source fusion:
 * Combines first-party JLCEDA Pro `eda.lib_Device` truth (official UUIDs, 3D model,
 * datasheet, official JLCPCB Part Class & package) with live `jlcsearch` stock & pricing.
 */
export function mergeNativeAndMirrorCatalogPart(
  nativePart: LcscCatalogPart | null | undefined,
  mirrorPart: LcscCatalogPart | null | undefined,
): LcscCatalogPartWithStockStatus | null {
  if (!nativePart && !mirrorPart) return null;
  if (!nativePart) return mirrorPart ? normalizePartStockFields(mirrorPart) : null;
  if (!mirrorPart) return normalizePartStockFields(nativePart);

  const mirrorStatus = deriveLcscStockStatus(mirrorPart);
  const nativeStatus = deriveLcscStockStatus(nativePart);
  const useNativeStock = mirrorStatus === 'unknown' && nativeStatus !== 'unknown';
  const stockStatus = useNativeStock ? nativeStatus : mirrorStatus;
  const stockUnknown = stockStatus === 'unknown';
  const stock = stockUnknown ? -1 : useNativeStock ? nativePart.stock : mirrorPart.stock;

  return {
    lcscCode: nativePart.lcscCode || mirrorPart.lcscCode,
    mfr: nativePart.mfr || mirrorPart.mfr,
    manufacturerPart: nativePart.manufacturerPart || mirrorPart.manufacturerPart,
    packageName: nativePart.packageName || mirrorPart.packageName,
    description: nativePart.description || mirrorPart.description,
    stock,
    stockUnknown,
    stockStatus,
    unitPriceUsd: mirrorPart.unitPriceUsd,
    isBasic: nativePart.isBasic || mirrorPart.isBasic,
    isPreferred: nativePart.isPreferred || mirrorPart.isPreferred,
    category: mirrorPart.category || nativePart.category,
    subcategory: mirrorPart.subcategory || nativePart.subcategory,
    inStock: stockStatus === 'in_stock',
    ratedVoltageV: nativePart.ratedVoltageV ?? mirrorPart.ratedVoltageV,
    ratedPowerMw: nativePart.ratedPowerMw ?? mirrorPart.ratedPowerMw,
    checkedAt: mirrorPart.checkedAt,
    deviceUuid: nativePart.deviceUuid,
    libraryUuid: nativePart.libraryUuid,
    symbolUuid: nativePart.symbolUuid,
    footprintUuid: nativePart.footprintUuid,
    model3DUuid: nativePart.model3DUuid,
    model3DName: nativePart.model3DName,
    datasheetUrl: nativePart.datasheetUrl,
    source: 'jlc-native+mirror',
  };
}

/**
 * Summarizes native JLCEDA Pro System Library coverage, 3D model availability, and official datasheet links.
 */
export function summarizeNativeLibraryCoverage(
  rows: LcscPartVerificationRow[],
): NativeLibraryCoverageSummary {
  const withLcsc = rows.filter((r) => Boolean(normalizeLcscCode(r.lcscCode)));
  let dualSourceCount = 0;
  let nativeOnlyCount = 0;
  let mirrorOnlyCount = 0;
  let withOfficialSymbolCount = 0;
  let withOfficialFootprintCount = 0;
  let with3dModelCount = 0;
  let withDatasheetCount = 0;

  for (const r of withLcsc) {
    if (r.source === 'jlc-native+mirror') dualSourceCount++;
    else if (r.source === 'jlc-native') nativeOnlyCount++;
    else if (r.source === 'live-api' || r.source === 'disk-cache' || r.source === 'embedded-snapshot') mirrorOnlyCount++;

    if (r.symbolUuid) withOfficialSymbolCount++;
    if (r.footprintUuid) withOfficialFootprintCount++;
    if (r.model3DUuid || r.model3DName) with3dModelCount++;
    if (r.datasheetUrl) withDatasheetCount++;
  }

  const totalWithLcsc = withLcsc.length;
  const nativeVerifiedCount = dualSourceCount + nativeOnlyCount;
  const model3dCoveragePct =
    totalWithLcsc > 0 ? Math.round((with3dModelCount / totalWithLcsc) * 1000) / 10 : 0;

  return {
    totalWithLcsc,
    nativeVerifiedCount,
    dualSourceCount,
    nativeOnlyCount,
    mirrorOnlyCount,
    withOfficialSymbolCount,
    withOfficialFootprintCount,
    with3dModelCount,
    withDatasheetCount,
    model3dCoveragePct,
  };
}
