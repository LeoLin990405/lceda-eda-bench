import type { TrialSummaryRecord } from '../core/types.js';

export interface SuiteProfile {
  id: string;
  title: string;
  description: string;
  taskIds: string[];
}

export const SUITE_PROFILES: Record<string, SuiteProfile> = {
  'smoke-3': {
    id: 'smoke-3',
    title: '3-Board Fast Entry Suite (T1 + T2 + T4)',
    description: 'Fast 3-board sanity check covering I2C connectivity repair, LDO controlled ECO, and 555 L1 format recovery.',
    taskIds: [
      'T1-i2c-missing-sda-pullup',
      'T2-ldo-power-led-resistor',
      'T4-555-corrupt-esch2',
    ],
  },
  'core-6': {
    id: 'core-6',
    title: '6-Category Core Engineering Suite (T1/T2/T4/T5/T6/T8)',
    description: 'Balanced 6-task suite spanning schematic, controlled ECO, L1 recovery, multi-turn drift, PCB PI neckdown, and SPICE LED simulation.',
    taskIds: [
      'T1-i2c-missing-sda-pullup',
      'T2-555-prog-resistor',
      'T4-555-corrupt-esch2',
      'T5-555-multiturn-cmos-drift',
      'T6-pcb-power-trace-neckdown',
      'T8-sim-i2c-led-overcurrent',
    ],
  },
  'hard-4': {
    id: 'hard-4',
    title: 'Phase-2 Physical & System Gauntlet (T6–T9)',
    description: 'High-difficulty multi-domain gauntlet covering PCB power-trace PI, RS-274X board outline DFM, SPICE LED overcurrent, and multi-sheet power continuity.',
    taskIds: [
      'T6-pcb-power-trace-neckdown',
      'T7-dfm-missing-board-outline',
      'T8-sim-i2c-led-overcurrent',
      'T9-multisheet-cross-page-power-break',
    ],
  },
  'industrial-4L': {
    id: 'industrial-4L',
    title: '4-Layer JLC04161H-7628 Industrial Suite',
    description: 'Native 4-layer board gauntlet testing silkscreen-on-pad DFM, active LDO ESR ripple, Inner1 GND plane split, stackup IPC-2141 impedance, and LCSC out-of-stock truth.',
    taskIds: [
      'T7-dfm-4L-silkscreen-on-pad',
      'T8-sim-4L-active-ldo-esr-ripple',
      'T10-4L-inner1-gnd-plane-split',
      'T10-4L-stackup-auto-impedance-drift',
      'T10-4L-lcsc-out-of-stock-part',
    ],
  },
  'full-10': {
    id: 'full-10',
    title: 'Full T1–T10 Representative Suite (All 7 Boards)',
    description: 'One canonical benchmark task per failure/engineering category T1 through T10 across all 7 real .eprj3 boards.',
    taskIds: [
      'T1-i2c-missing-sda-pullup',
      'T2-555-prog-resistor',
      'T3-ldo-esch2-wire-schema',
      'T4-555-corrupt-esch2',
      'T5-555-multiturn-cmos-drift',
      'T6-pcb-power-trace-neckdown',
      'T7-dfm-missing-board-outline',
      'T8-sim-i2c-led-overcurrent',
      'T9-multisheet-cross-page-power-break',
      'T10-4L-inner1-gnd-plane-split',
    ],
  },
};

export function listSuiteProfiles(): SuiteProfile[] {
  return Object.values(SUITE_PROFILES);
}

export function resolveSuiteProfile(id: string): SuiteProfile | undefined {
  return SUITE_PROFILES[id.trim()];
}

export interface HeatmapCell {
  passCount: number;
  decisiveCount: number;
  errorCount: number;
  totalCount: number;
  passRatePct: number | null;
}

export interface VendorHeatmapRow {
  vendor: string;
  models: string[];
  totalPass: number;
  totalDecisive: number;
  totalErrors: number;
  overallPassRatePct: number;
  cells: Record<string, HeatmapCell>;
}

export interface VendorCategoryHeatmap {
  categories: string[];
  rows: VendorHeatmapRow[];
}

export function extractCategoryCode(taskId: string, taskCategory?: string): string {
  const fromId = /^(T10|T[1-9])\b/i.exec(taskId.trim());
  if (fromId) return fromId[1]!.toUpperCase();
  const fromCat = /^(T10|T[1-9])_/i.exec((taskCategory ?? '').trim());
  if (fromCat) return fromCat[1]!.toUpperCase();
  return 'OTHER';
}

const CANONICAL_CATS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10'];

export function buildVendorCategoryHeatmap(records: TrialSummaryRecord[]): VendorCategoryHeatmap {
  const catSet = new Set<string>();
  const vendorMap = new Map<
    string,
    { models: Set<string>; cells: Map<string, { pass: number; decisive: number; err: number; total: number }> }
  >();

  for (const r of records) {
    if (r.contextMode === 'raw') continue; // Compare managed / standard agent runs fairly
    const cat = extractCategoryCode(r.taskId, r.taskCategory);
    catSet.add(cat);
    let entry = vendorMap.get(r.vendor);
    if (!entry) {
      entry = { models: new Set<string>(), cells: new Map() };
      vendorMap.set(r.vendor, entry);
    }
    entry.models.add(r.model);
    let cell = entry.cells.get(cat);
    if (!cell) {
      cell = { pass: 0, decisive: 0, err: 0, total: 0 };
      entry.cells.set(cat, cell);
    }
    cell.total += 1;
    if (r.verdict === 'PASS') {
      cell.pass += 1;
      cell.decisive += 1;
    } else if (r.verdict === 'FAIL') {
      cell.decisive += 1;
    } else if (r.verdict === 'ERROR') {
      cell.err += 1;
    }
  }

  const categories = CANONICAL_CATS.filter((c) => catSet.has(c));
  if (catSet.has('OTHER')) categories.push('OTHER');

  const rows: VendorHeatmapRow[] = [];
  for (const [vendor, data] of vendorMap.entries()) {
    let totalPass = 0;
    let totalDecisive = 0;
    let totalErrors = 0;
    const cells: Record<string, HeatmapCell> = {};
    for (const cat of categories) {
      const c = data.cells.get(cat);
      if (!c) {
        cells[cat] = { passCount: 0, decisiveCount: 0, errorCount: 0, totalCount: 0, passRatePct: null };
      } else {
        totalPass += c.pass;
        totalDecisive += c.decisive;
        totalErrors += c.err;
        cells[cat] = {
          passCount: c.pass,
          decisiveCount: c.decisive,
          errorCount: c.err,
          totalCount: c.total,
          passRatePct: c.decisive > 0 ? Number(((c.pass / c.decisive) * 100).toFixed(1)) : null,
        };
      }
    }
    const overallPassRatePct =
      totalDecisive > 0 ? Number(((totalPass / totalDecisive) * 100).toFixed(1)) : 0;
    rows.push({
      vendor,
      models: [...data.models],
      totalPass,
      totalDecisive,
      totalErrors,
      overallPassRatePct,
      cells,
    });
  }

  rows.sort(
    (a, b) =>
      b.totalPass - a.totalPass ||
      b.overallPassRatePct - a.overallPassRatePct ||
      b.totalDecisive - a.totalDecisive ||
      a.vendor.localeCompare(b.vendor),
  );

  return { categories, rows };
}
