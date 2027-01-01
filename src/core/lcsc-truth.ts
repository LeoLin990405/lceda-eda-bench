import { z } from 'zod';
import type { ParsedNetlist } from './netlist-parser.js';
import type { LcscCatalogPart, LcscTruthSpec } from './sim-types.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

const JlcSearchItemSchema = z.object({
  lcsc: z.union([z.number(), z.string()]),
  mfr: z.string().optional().default(''),
  package: z.string().optional().default(''),
  description: z.string().optional().default(''),
  stock: z.number().optional().default(0),
  price: z.union([z.string(), z.number()]).optional(),
  price_checked_at: z.string().optional(),
  category: z.string().optional().default(''),
  subcategory: z.string().optional().default(''),
  is_basic: z.boolean().optional().default(false),
  is_preferred: z.boolean().optional().default(false),
});

const JlcSearchResponseSchema = z.object({
  components: z.array(JlcSearchItemSchema),
});

export type LcscStockStatus = 'unknown' | 'in_stock' | 'out_of_stock';

export type LcscCatalogPartWithStockStatus = LcscCatalogPart & {
  stockStatus: LcscStockStatus;
};

/**
 * Pure 3-state stock classifier (BUG-AUD-35): never conflates unknown native stock
 * with verified in-stock or out-of-stock warehouse counts.
 */
export function deriveLcscStockStatus(
  part: Pick<LcscCatalogPart, 'stock' | 'stockUnknown'> & { stockStatus?: LcscStockStatus },
): LcscStockStatus {
  if (part.stockUnknown === true || !Number.isFinite(part.stock) || part.stock < 0) {
    return 'unknown';
  }
  return part.stock > 0 ? 'in_stock' : 'out_of_stock';
}

export interface LcscPartVerificationRow {
  designator: string;
  lcscCode: string;
  footprint: string;
  status: 'VERIFIED' | 'NOT_FOUND' | 'OUT_OF_STOCK' | 'PACKAGE_MISMATCH' | 'UNCHECKED';
  catalogMfr?: string;
  catalogPackage?: string;
  stock?: number;
  unitPriceUsd?: number | null;
  isBasic?: boolean;
  ratedVoltageV?: number | null;
  ratedPowerMw?: number | null;
  stockUnknown?: boolean;
  stockStatus?: LcscStockStatus;
  deviceUuid?: string;
  symbolUuid?: string;
  footprintUuid?: string;
  model3DUuid?: string;
  model3DName?: string;
  datasheetUrl?: string;
  source?: LcscCatalogPart['source'];
  note?: string;
}

export interface LcscTruthResult {
  passed: boolean;
  summary: string;
  rows: LcscPartVerificationRow[];
  verifiedCount: number;
  notFoundCount: number;
  outOfStockCount: number;
  packageMismatchCount: number;
  uncheckedCount: number;
  catalogBasicUniqueParts: number;
  catalogExtendedUniqueParts: number;
  estimatedUnitBomUsd: number;
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function parseFirstTierPriceUsd(raw: string | number | undefined): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return round4(raw);
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const first = raw.split(',')[0]?.trim() ?? '';
  const colonIdx = first.indexOf(':');
  const valStr = colonIdx >= 0 ? first.slice(colonIdx + 1) : first;
  const num = Number.parseFloat(valStr);
  return Number.isFinite(num) && num >= 0 ? round4(num) : null;
}

function extractVoltageV(desc: string): number | null {
  const m = desc.match(/(?:^|[\s/,_-])(\d+(?:\.\d+)?)\s*(kV|V)(?=$|[\s/,_-])/i);
  if (!m?.[1]) return null;
  const v = Number.parseFloat(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  return m[2]?.toLowerCase() === 'kv' ? v * 1000 : v;
}

function extractPowerMw(desc: string): number | null {
  const frac = desc.match(/(\d+)\s*\/\s*(\d+)\s*W\b/i);
  if (frac?.[1] && frac[2]) {
    const n = Number.parseFloat(frac[1]);
    const d = Number.parseFloat(frac[2]);
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0) return Math.round((n / d) * 1000 * 100) / 100;
  }
  const m = desc.match(/(?:^|[\s/,_-])(\d+(?:\.\d+)?)\s*(mW|W)(?=$|[\s/,_-])/i);
  if (!m?.[1]) return null;
  const p = Number.parseFloat(m[1]);
  if (!Number.isFinite(p) || p <= 0) return null;
  return m[2]?.toLowerCase() === 'w' ? p * 1000 : p;
}

/**
 * Normalizes an LCSC part code into canonical `C<digits>` form (or null if invalid).
 */
export function normalizeLcscCode(raw: string): string | null {
  const m = raw.trim().toUpperCase().match(/\bC(\d{3,10})\b/);
  return m?.[1] ? `C${m[1]}` : null;
}

/**
 * Pure Zod-validated parser for `jlcsearch.tscircuit.com/components/list.json` payloads (INV-SDD-1).
 */
export function parseJlcSearchPayload(
  raw: unknown,
  source: LcscCatalogPart['source'] = 'live-api',
): LcscCatalogPartWithStockStatus[] {
  const parsed = JlcSearchResponseSchema.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.components.map((item) => {
    const codeNum = String(item.lcsc).replace(/^C/i, '');
    const stockStatus = deriveLcscStockStatus({ stock: item.stock, stockUnknown: false });
    const stockUnknown = stockStatus === 'unknown';
    return {
      lcscCode: `C${codeNum}`,
      mfr: item.mfr,
      packageName: item.package,
      description: item.description,
      stock: stockUnknown ? -1 : item.stock,
      stockUnknown,
      stockStatus,
      unitPriceUsd: parseFirstTierPriceUsd(item.price),
      isBasic: item.is_basic,
      isPreferred: item.is_preferred,
      category: item.category,
      subcategory: item.subcategory,
      inStock: stockStatus === 'in_stock',
      ratedVoltageV: extractVoltageV(item.description),
      ratedPowerMw: extractPowerMw(item.description),
      checkedAt: item.price_checked_at,
      source,
    };
  });
}

/**
 * Normalizes JLCEDA footprint names and LCSC package strings into canonical JEDEC/IPC families
 * so footprint-vs-catalog mismatches are detected without false positives.
 */
export function normalizePackageFamily(raw: string): string | null {
  const u = raw.trim().toUpperCase();
  if (!u) return null;
  const smdChip = u.match(/(?:^|[^0-9A-Z])(0201|0402|0603|0805|1206|1210|1812|2010|2512)(?:$|[^0-9A-Z])/);
  if (smdChip?.[1]) return smdChip[1];
  const prefixedChip = u.match(/(?:^|[_-])(?:R|C|L|LED|D|FB|RES|CAP)[-_]?(0201|0402|0603|0805|1206|1210|2010|2512)(?:$|[_-])/);
  if (prefixedChip?.[1]) return prefixedChip[1];
  if (/SOT[-_]?223/i.test(u)) return 'SOT-223';
  if (/SOT[-_]?23[-_]?6/i.test(u)) return 'SOT-23-6';
  if (/SOT[-_]?23[-_]?5/i.test(u)) return 'SOT-23-5';
  if (/SOT[-_]?23(?![-_]?[56])/i.test(u)) return 'SOT-23-3';
  if (/SOD[-_]?123/i.test(u)) return 'SOD-123';
  if (/SOD[-_]?323/i.test(u)) return 'SOD-323';
  if (/\bSMA\b|DO[-_]?214AC/i.test(u)) return 'SMA';
  if (/\bSMB\b|DO[-_]?214AA/i.test(u)) return 'SMB';
  if (/\bSMC\b|DO[-_]?214AB/i.test(u)) return 'SMC';
  const soic = u.match(/(?:SOIC|SOP)[-_]?(\d+)/i);
  if (soic?.[1]) return `SOIC-${soic[1]}`;
  const tssop = u.match(/TSSOP[-_]?(\d+)/i);
  if (tssop?.[1]) return `TSSOP-${tssop[1]}`;
  const qfn = u.match(/QFN[-_]?(\d+)/i);
  if (qfn?.[1]) return `QFN-${qfn[1]}`;
  const lqfp = u.match(/LQFP[-_]?(\d+)/i);
  if (lqfp?.[1]) return `LQFP-${lqfp[1]}`;
  if (/TO[-_]?252|DPAK/i.test(u)) return 'TO-252';
  if (/TO[-_]?263|D2PAK/i.test(u)) return 'TO-263';
  return null;
}

export function arePackagesCompatible(
  schematicFootprint: string,
  catalogPackage: string,
): { compatible: boolean; schFamily: string | null; catFamily: string | null } {
  const schFamily = normalizePackageFamily(schematicFootprint);
  const catFamily = normalizePackageFamily(catalogPackage);
  if (!schFamily || !catFamily) {
    return { compatible: true, schFamily, catFamily };
  }
  return { compatible: schFamily === catFamily, schFamily, catFamily };
}

function inferRailV(net: string): number | null {
  const n = net.trim().toUpperCase();
  if (!n) return null;
  if (/^(A|D|P)?GND$/.test(n)) return 0;
  if (/VBUS|VIN_?5V|VCC_?5V|VDD_?5V|\b5V\b|_5V/.test(n)) return 5.0;
  if (/3V3|VDD_?3V3|VCC_?3V3|SYS_?3V3/.test(n)) return 3.3;
  if (/VBAT|BAT\+/.test(n)) return 4.2;
  if (/(?:^|[_+-])12V(?:$|[_+-])/.test(n)) return 12.0;
  if (/(?:^|[_+-])24V(?:$|[_+-])/.test(n)) return 24.0;
  return null;
}

/**
 * Pure LCSC / JLCPCB component truth verifier (INV-SDD-1):
 * Cross-checks every netlist component's LCSC C-code against real catalog data for existence,
 * stock availability, JEDEC/IPC footprint package match, real Basic/Extended tier, BOM unit cost,
 * and catalog-rated capacitor voltage derating.
 */
export function evaluateLcscPartTruth(
  netlist: ParsedNetlist,
  catalogMap: Record<string, LcscCatalogPart | null>,
  spec: LcscTruthSpec = {},
): LcscTruthResult {
  const minStock = spec.minStock ?? 1;
  const checkPkg = spec.checkPackageMatch !== false;
  const checkCapDerating = spec.checkCatalogVoltageDerating !== false;
  const forbidUnknown = spec.forbidUnknownParts !== false;

  const mergedCatalog: Record<string, LcscCatalogPart | null> = {
    ...(spec.catalogSnapshot ?? {}),
    ...catalogMap,
  };

  const rows: LcscPartVerificationRow[] = [];
  const findings: Finding[] = [];
  const basicParts = new Set<string>();
  const extendedParts = new Set<string>();

  let verifiedCount = 0;
  let notFoundCount = 0;
  let outOfStockCount = 0;
  let packageMismatchCount = 0;
  let uncheckedCount = 0;
  let estimatedUnitBomUsd = 0;

  const sortedComps = [...netlist.componentsByDesignator.values()].sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );

  for (const comp of sortedComps) {
    const code = normalizeLcscCode(comp.supplierPart);
    if (!code) {
      uncheckedCount += 1;
      rows.push({
        designator: comp.designator,
        lcscCode: comp.supplierPart || '—',
        footprint: comp.footprintName || '—',
        status: 'UNCHECKED',
        note: 'No valid LCSC C-code on component',
      });
      continue;
    }

    if (!(code in mergedCatalog)) {
      uncheckedCount += 1;
      rows.push({
        designator: comp.designator,
        lcscCode: code,
        footprint: comp.footprintName || '—',
        status: 'UNCHECKED',
        note: 'Catalog offline/cache miss (non-blocking)',
      });
      continue;
    }

    const part = mergedCatalog[code];
    if (part === null || part === undefined) {
      notFoundCount += 1;
      rows.push({
        designator: comp.designator,
        lcscCode: code,
        footprint: comp.footprintName || '—',
        status: 'NOT_FOUND',
        note: 'Part code not found in LCSC/JLCPCB catalog',
      });
      if (forbidUnknown) {
        findings.push({
          severity: 'error',
          code: 'LCSC_PART_NOT_FOUND',
          message: `Component ${comp.designator} references non-existent/hallucinated LCSC part ${code}.`,
          location: comp.designator,
        });
      }
      continue;
    }

    if (part.isBasic) basicParts.add(code);
    else extendedParts.add(code);
    if (part.unitPriceUsd !== null) estimatedUnitBomUsd += part.unitPriceUsd;

    let status: LcscPartVerificationRow['status'] = 'VERIFIED';
    const notes: string[] = [];
    const stockStatus = deriveLcscStockStatus(part);
    const isStockUnknown = stockStatus === 'unknown';

    if (isStockUnknown) {
      notes.push('JLCEDA原生官方库已验证(实时库存未查)');
    } else if ((minStock > 0 && !part.inStock) || part.stock < minStock) {
      status = 'OUT_OF_STOCK';
      outOfStockCount += 1;
      notes.push(`stock=${part.stock} < min ${minStock}`);
      findings.push({
        severity: 'error',
        code: 'LCSC_OUT_OF_STOCK',
        message: `Component ${comp.designator} (${code} ${part.mfr}) is out of stock on JLCPCB/LCSC (stock=${part.stock} < ${minStock}).`,
        location: comp.designator,
      });
    }

    if (checkPkg) {
      const pkg = arePackagesCompatible(comp.footprintName, part.packageName);
      if (!pkg.compatible) {
        status = 'PACKAGE_MISMATCH';
        packageMismatchCount += 1;
        notes.push(`footprint=${pkg.schFamily} vs catalog=${pkg.catFamily}`);
        findings.push({
          severity: 'error',
          code: 'LCSC_PACKAGE_MISMATCH',
          message: `Component ${comp.designator} (${code} ${part.mfr}) footprint "${comp.footprintName}" (${pkg.schFamily}) mismatches LCSC catalog package "${part.packageName}" (${pkg.catFamily}).`,
          location: comp.designator,
        });
      }
    }

    if (checkCapDerating && /^C\d+/i.test(comp.designator) && part.ratedVoltageV !== null && comp.pins.length >= 2) {
      const vA = inferRailV(comp.pins[0]!.net);
      const vB = inferRailV(comp.pins[1]!.net);
      if (vA !== null && vB !== null) {
        const applied = Math.abs(vA - vB);
        if (applied > 0.1 && part.ratedVoltageV / applied < 1.5) {
          findings.push({
            severity: 'error',
            code: 'LCSC_CATALOG_CAP_DERATING',
            message: `Capacitor ${comp.designator} (${code}) catalog voltage rating ${part.ratedVoltageV}V across ${applied}V rail violates 1.5x derating floor.`,
            location: comp.designator,
          });
        }
      }
    }

    if (status === 'VERIFIED') verifiedCount += 1;
    rows.push({
      designator: comp.designator,
      lcscCode: code,
      footprint: comp.footprintName || '—',
      status,
      catalogMfr: part.mfr,
      catalogPackage: part.packageName,
      stock: isStockUnknown ? undefined : part.stock,
      stockUnknown: isStockUnknown,
      stockStatus,
      unitPriceUsd: part.unitPriceUsd,
      isBasic: part.isBasic,
      ratedVoltageV: part.ratedVoltageV,
      ratedPowerMw: part.ratedPowerMw,
      deviceUuid: part.deviceUuid,
      symbolUuid: part.symbolUuid,
      footprintUuid: part.footprintUuid,
      model3DUuid: part.model3DUuid,
      model3DName: part.model3DName,
      datasheetUrl: part.datasheetUrl,
      source: part.source,
      note: notes.length > 0 ? notes.join('; ') : undefined,
    });
  }

  const passed = findings.every((f) => f.severity !== 'error');
  const unitUsd = round4(estimatedUnitBomUsd);
  const nativeVerifiedCount = rows.filter((r) => r.source === 'jlc-native' || r.source === 'jlc-native+mirror').length;
  const with3dCount = rows.filter((r) => Boolean(r.model3DUuid || r.model3DName)).length;
  const summary = passed
    ? `LCSC Catalog Truth OK (${verifiedCount} verified, ${nativeVerifiedCount} native-JLC, ${with3dCount} w/3D, ${uncheckedCount} unchecked, Basic=${basicParts.size}, Extended=${extendedParts.size}, est. BOM $${unitUsd}/board).`
    : `LCSC Catalog Truth FAILED (notFound=${notFoundCount}, outOfStock=${outOfStockCount}, pkgMismatch=${packageMismatchCount}).`;

  return {
    passed,
    summary,
    rows,
    verifiedCount,
    notFoundCount,
    outOfStockCount,
    packageMismatchCount,
    uncheckedCount,
    catalogBasicUniqueParts: basicParts.size,
    catalogExtendedUniqueParts: extendedParts.size,
    estimatedUnitBomUsd: unitUsd,
    metrics: {
      lcscTruthPassed: passed,
      lcscVerifiedCount: verifiedCount,
      lcscNativeVerifiedCount: nativeVerifiedCount,
      lcscWith3dModelCount: with3dCount,
      lcscNotFoundCount: notFoundCount,
      lcscOutOfStockCount: outOfStockCount,
      lcscPackageMismatchCount: packageMismatchCount,
      lcscEstimatedUnitBomUsd: unitUsd,
    },
    findings,
  };
}
