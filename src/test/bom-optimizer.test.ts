import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeBatchPcbaCost,
  JLC_BASIC_DROPIN_CATALOG,
  optimizeBomForJlcpcb,
} from '../core/bom-optimizer.js';
import { normalizeLcscCode, normalizePackageFamily } from '../core/lcsc-truth.js';
import { parseJlcNetlist, type BomRow, type ParsedNetlist } from '../core/netlist-parser.js';
import type { LcscCatalogPart } from '../core/sim-types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const round2 = (n: number): number => Math.round(n * 100) / 100;

function makeNetlist(
  components: Record<
    string,
    {
      Designator: string;
      Value?: string;
      Name?: string;
      DeviceName?: string;
      FootprintName?: string;
      'Manufacturer Part'?: string;
      'Supplier Part'?: string;
      'JLCPCB Part Class'?: string;
      Description?: string;
      Voltage?: string;
    }
  >,
): ParsedNetlist {
  const raw: Record<string, { props: Record<string, string>; pinInfoMap: Record<string, { number: string; name: string; net: string }> }> = {};
  for (const [uid, props] of Object.entries(components)) {
    const cleanProps: Record<string, string> = {};
    for (const [k, v] of Object.entries(props)) {
      if (v !== undefined) cleanProps[k] = v;
    }
    raw[uid] = {
      props: cleanProps,
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    };
  }
  return parseJlcNetlist(JSON.stringify({ version: '2.0.0', projectId: 'bom-opt-test', components: raw }));
}

function makeCatalogPart(overrides: Partial<LcscCatalogPart> & { lcscCode: string }): LcscCatalogPart {
  return {
    mfr: 'TEST-MPN',
    packageName: '0603',
    description: 'Test component',
    stock: 100000,
    unitPriceUsd: 0.01,
    isBasic: false,
    isPreferred: false,
    category: 'Passives',
    subcategory: 'General',
    inStock: true,
    ratedVoltageV: null,
    ratedPowerMw: null,
    source: 'embedded-snapshot',
    ...overrides,
  };
}

test('INV-SDD-1 & Catalog Integrity: bom-optimizer.ts is pure, <= 380 LOC, and has valid curated Basic entries', async () => {
  const srcPath = path.join(REPO_ROOT, 'src', 'core', 'bom-optimizer.ts');
  const src = await readFile(srcPath, 'utf8');
  const loc = src.split('\n').length;
  assert.ok(loc <= 380, `src/core/bom-optimizer.ts LOC=${loc} exceeds 380 limit`);
  assert.doesNotMatch(src, /from\s+['"]node:(fs|fs\/promises|child_process|os|http|https)['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\.?\/(drivers|providers|runners|judge|cli|ledger)\//);

  assert.ok(JLC_BASIC_DROPIN_CATALOG.length >= 40, 'Expected rich curated Basic drop-in catalog');
  const seenLcsc = new Set<string>();
  for (const part of JLC_BASIC_DROPIN_CATALOG) {
    assert.equal(normalizeLcscCode(part.lcsc), part.lcsc, `Invalid LCSC code: ${part.lcsc}`);
    assert.ok(!seenLcsc.has(part.lcsc), `Duplicate LCSC code in catalog: ${part.lcsc}`);
    seenLcsc.add(part.lcsc);
    assert.equal(
      normalizePackageFamily(part.packageLabel),
      part.packageFamily,
      `Package family mismatch for ${part.lcsc}: ${part.packageLabel} vs ${part.packageFamily}`,
    );
    assert.ok(part.unitPriceUsd > 0, `Invalid unitPriceUsd for ${part.lcsc}`);
    if (part.kind === 'resistor') {
      assert.ok(part.ratedPowerMw !== undefined && part.ratedPowerMw > 0);
      assert.ok(part.tolerancePct !== undefined && part.tolerancePct > 0);
      assert.ok(part.nominalValueSi !== undefined && part.nominalValueSi >= 0);
    } else if (part.kind === 'capacitor') {
      assert.ok(part.ratedVoltageV !== undefined && part.ratedVoltageV > 0);
      assert.ok(part.dielectric && part.dielectric.length > 0);
      assert.ok(part.nominalValueSi !== undefined && part.nominalValueSi > 0);
    } else {
      assert.ok(part.familyAliases && part.familyAliases.length > 0);
    }
  }
});

test('computeBatchPcbaCost: conservation invariant & monotonic per-board amortization across [5, 20, 100]', () => {
  const res = computeBatchPcbaCost({
    bomUnitCostUsd: 2.345,
    extendedUniqueParts: 4,
    throughHoleUniqueParts: 2,
    throughHolePinPlacements: 12,
  });

  assert.equal(res.fxCnyPerUsd, 7.25);
  assert.equal(res.throughHolePinPlacements, 12);
  assert.deepEqual(
    res.tiers.map((t) => t.quantity),
    [5, 20, 100],
  );

  // Extended fee = 4 * $3 = $12; TH setup = 3.5 + 2 * 1.5 = $6.5; total setup = $18.5
  for (const tier of res.tiers) {
    assert.equal(tier.extendedFeederFeeUsd, 12);
    assert.equal(tier.thSetupFeeUsd, 6.5);
    assert.equal(tier.setupFeesTotalUsd, 18.5);
    assert.equal(
      tier.totalAssemblyDeltaUsd,
      round2(tier.partsTotalUsd + tier.extendedFeederFeeUsd + tier.thSetupFeeUsd),
      `Conservation failed at qty=${tier.quantity}`,
    );
    assert.equal(tier.totalAssemblyDeltaCny, round2(tier.totalAssemblyDeltaUsd * 7.25));
  }

  // Strict monotonic per-board amortization when setupFeesTotalUsd > 0
  assert.ok(res.tiers[0]!.perBoardUsd > res.tiers[1]!.perBoardUsd);
  assert.ok(res.tiers[1]!.perBoardUsd > res.tiers[2]!.perBoardUsd);
  assert.ok(res.tiers[0]!.perBoardCny > res.tiers[1]!.perBoardCny);
  assert.ok(res.tiers[1]!.perBoardCny > res.tiers[2]!.perBoardCny);

  // Zero through-hole parts -> thSetupFeeUsd MUST be 0 (not $3.50!)
  const smtOnly = computeBatchPcbaCost({
    bomUnitCostUsd: 0.5,
    extendedUniqueParts: 1,
    throughHoleUniqueParts: 0,
    quantities: [100, 5, 20, 5, -3, 0],
    fxCnyPerUsd: 7.1,
  });
  assert.deepEqual(
    smtOnly.tiers.map((t) => t.quantity),
    [5, 20, 100],
  );
  assert.equal(smtOnly.tiers[0]!.thSetupFeeUsd, 0);
  assert.equal(smtOnly.tiers[0]!.extendedFeederFeeUsd, 3);
  assert.equal(smtOnly.tiers[0]!.totalAssemblyDeltaUsd, 5.5);
  assert.ok(smtOnly.tiers[0]!.perBoardUsd > smtOnly.tiers[1]!.perBoardUsd);
  assert.ok(smtOnly.tiers[1]!.perBoardUsd > smtOnly.tiers[2]!.perBoardUsd);
});

test('optimizeBomForJlcpcb: duplicate passive consolidation saves unique reels & feeder fees without double-counting', () => {
  // Case 1: Two distinct non-Basic 13.7k 0603 Extended resistors (no Basic drop-in exists -> pure consolidation)
  const nlPureCons = makeNetlist({
    r1: { Designator: 'R1', Value: '13.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C900101', 'JLCPCB Part Class': 'Extended Part' },
    r2: { Designator: 'R2', Value: '13.7k', FootprintName: '0603', 'Supplier Part': 'C900102', 'JLCPCB Part Class': 'Extended Part' },
    c1: { Designator: 'C1', Value: '0.1uF', FootprintName: 'C0603', 'Supplier Part': 'C14663', 'JLCPCB Part Class': 'Basic Part', Description: '100nF 50V X7R 0603' },
    c2: { Designator: 'C2', Value: '100nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C900202', 'JLCPCB Part Class': 'Extended Part', Description: '100nF 50V X7R 0603' },
  });
  const catalog: Record<string, LcscCatalogPart | null> = {
    C900101: makeCatalogPart({ lcscCode: 'C900101', packageName: '0603', unitPriceUsd: 0.005, isBasic: false }),
    C900102: makeCatalogPart({ lcscCode: 'C900102', packageName: '0603', unitPriceUsd: 0.008, isBasic: false }),
    C14663: makeCatalogPart({ lcscCode: 'C14663', packageName: '0603', unitPriceUsd: 0.0042, isBasic: true, ratedVoltageV: 50, description: '100nF 50V X7R 0603' }),
    C900202: makeCatalogPart({ lcscCode: 'C900202', packageName: '0603', unitPriceUsd: 0.012, isBasic: false, ratedVoltageV: 50, description: '100nF 50V X7R 0603' }),
  };

  const res = optimizeBomForJlcpcb({ netlist: nlPureCons, catalogParts: catalog });
  assert.equal(res.consolidations.length, 2);
  const resCons = res.consolidations.find((c) => c.kind === 'resistor')!;
  assert.equal(resCons.eliminatedUniqueParts, 1);
  assert.equal(resCons.eliminatedExtendedParts, 1);
  assert.equal(resCons.estimatedFeederFeeSavingsUsd, 3);
  assert.equal(resCons.keepPartKey, 'C900101'); // cheaper one kept

  const capCons = res.consolidations.find((c) => c.kind === 'capacitor')!;
  assert.equal(capCons.keepPartKey, 'C14663'); // prefers Basic part!
  assert.deepEqual(capCons.absorbedPartKeys, ['C900202']);
  assert.equal(capCons.estimatedFeederFeeSavingsUsd, 3);

  // Conservation: 3 Extended parts before (C900101, C900102, C900202) -> 1 Extended part after (C900101 only)
  // No double-counting of C900202 (which is BOTH consolidated into C14663 AND Basic-substituted to C14663)!
  assert.equal(res.extendedUniqueBefore, 3);
  assert.equal(res.extendedUniqueAfter, 1);
  assert.equal(res.uniquePartsBefore, 4);
  assert.equal(res.uniquePartsAfter, 2);
  assert.equal(res.beforeBatchCosts.tiers[0]!.extendedFeederFeeUsd, 9);
  assert.equal(res.afterBatchCosts.tiers[0]!.extendedFeederFeeUsd, 3);
  assert.ok(res.maxEstimatedSavingsUsd >= 6 && res.maxEstimatedSavingsUsd < 9);

  // Case 2: Two Extended 10k 0603 resistors -> BOTH eligible for Basic C25804 AND Consolidation -> total feeder fee savings MUST be $6 (NEVER $9!)
  const nlOverlap = makeNetlist({
    r1: { Designator: 'R1', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C910001', 'JLCPCB Part Class': 'Extended Part' },
    r2: { Designator: 'R2', Value: '10k', FootprintName: 'R0603', 'Supplier Part': 'C910002', 'JLCPCB Part Class': 'Extended Part' },
  });
  const resOverlap = optimizeBomForJlcpcb({ netlist: nlOverlap });
  assert.equal(resOverlap.beforeBatchCosts.tiers[0]!.extendedFeederFeeUsd, 6);
  assert.equal(resOverlap.afterBatchCosts.tiers[0]!.extendedFeederFeeUsd, 0);
  assert.equal(resOverlap.maxEstimatedSavingsUsd, 6);
  assert.equal(resOverlap.uniquePartsBefore, 2);
  assert.equal(resOverlap.uniquePartsAfter, 1);
});

test('optimizeBomForJlcpcb: recommends safe JLCPCB Basic drop-ins for passives & exact semiconductors', () => {
  const nl = makeNetlist({
    r1: { Designator: 'R1', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C920001', 'JLCPCB Part Class': 'Extended Part', Description: '10kΩ ±1% 100mW 0603' },
    r2: { Designator: 'R2', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C920001', 'JLCPCB Part Class': 'Extended Part', Description: '10kΩ ±1% 100mW 0603' },
    r3: { Designator: 'R3', Value: '4.7k', FootprintName: 'R0402', 'Supplier Part': 'C920002', 'JLCPCB Part Class': 'Extended Part' },
    r4: { Designator: 'R4', Value: '0Ω', FootprintName: 'R0603', 'Supplier Part': 'C920003', 'JLCPCB Part Class': 'Extended Part' },
    c1: { Designator: 'C1', Value: '100nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C920004', 'JLCPCB Part Class': 'Extended Part', Description: '100nF 50V X7R 0603' },
    c2: { Designator: 'C2', Value: '10uF 25V', FootprintName: 'C0805', 'Supplier Part': 'C920005', 'JLCPCB Part Class': 'Extended Part', Description: '10uF 25V X5R 0805' },
    u1: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223', 'Supplier Part': 'C920006', 'JLCPCB Part Class': 'Extended Part' },
    d1: { Designator: 'D1', Value: 'SS34', FootprintName: 'SMA(DO-214AC)', 'Supplier Part': 'C920007', 'JLCPCB Part Class': 'Extended Part' },
    d2: { Designator: 'D2', Value: '1N4148WS', FootprintName: 'SOD-323', 'Supplier Part': 'C920008', 'JLCPCB Part Class': 'Extended Part' },
    q1: { Designator: 'Q1', Value: '2N7002', FootprintName: 'SOT-23', 'Supplier Part': 'C920009', 'JLCPCB Part Class': 'Extended Part' },
    u2: { Designator: 'U2', Value: 'USBLC6-2SC6', FootprintName: 'SOT-23-6', 'Supplier Part': 'C920010', 'JLCPCB Part Class': 'Extended Part' },
  });

  const res = optimizeBomForJlcpcb({ netlist: nl });
  assert.equal(res.basicSubstitutions.length, 10);
  const byFrom = new Map(res.basicSubstitutions.map((s) => [s.fromPartKey, s]));

  // R1 & R2 share C920001 -> single substitution saving $3 ONCE
  assert.equal(byFrom.get('C920001')!.candidate.lcsc, 'C25804');
  assert.deepEqual(byFrom.get('C920001')!.designators, ['R1', 'R2']);
  assert.equal(byFrom.get('C920001')!.estimatedFeederFeeSavingsUsd, 3);

  assert.equal(byFrom.get('C920002')!.candidate.lcsc, 'C25900'); // 0402 4.7k
  assert.equal(byFrom.get('C920003')!.candidate.lcsc, 'C21189'); // 0603 0Ω
  assert.equal(byFrom.get('C920004')!.candidate.lcsc, 'C14663'); // 0603 100nF 50V X7R
  assert.equal(byFrom.get('C920005')!.candidate.lcsc, 'C15850'); // 0805 10uF 25V X5R
  assert.equal(byFrom.get('C920006')!.candidate.lcsc, 'C6186');  // AMS1117-3.3 SOT-223
  assert.equal(byFrom.get('C920007')!.candidate.lcsc, 'C8678');  // SS34 SMA
  assert.equal(byFrom.get('C920008')!.candidate.lcsc, 'C2128');  // 1N4148WS SOD-323
  assert.equal(byFrom.get('C920009')!.candidate.lcsc, 'C8545');  // 2N7002 SOT-23
  assert.equal(byFrom.get('C920010')!.candidate.lcsc, 'C7519');  // USBLC6-2SC6 SOT-23-6

  // 10 unique Extended parts eliminated -> exactly $30 saved
  assert.equal(res.extendedUniqueBefore, 10);
  assert.equal(res.extendedUniqueAfter, 0);
  assert.equal(res.maxEstimatedSavingsUsd, 30);
});

test('Adversarial Safety Invariants: rejects unsafe capacitor voltage, precision resistors, cross-package, already-Basic, and DNP', () => {
  const nl = makeNetlist({
    // 1. Unknown capacitor voltage -> MUST NOT recommend automatic drop-in
    c_unk: { Designator: 'C1', Value: '100nF', FootprintName: 'C0603', 'Supplier Part': 'C930001', 'JLCPCB Part Class': 'Extended Part', Description: '100nF X7R 0603' },
    // 2. 100V capacitor -> MUST NOT downgrade to 50V Basic C14663
    c_100v: { Designator: 'C2', Value: '100nF 100V', FootprintName: 'C0603', 'Supplier Part': 'C930002', 'JLCPCB Part Class': 'Extended Part', Description: '100nF 100V X7R 0603' },
    // 3. C0G precision cap -> MUST NOT downgrade to X7R Basic C14663
    c_c0g: { Designator: 'C3', Value: '100nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C930003', 'JLCPCB Part Class': 'Extended Part', Description: '100nF 50V C0G 0603' },
    // 4. 0.1% precision resistor -> MUST NOT downgrade to 1% Basic
    r_01: { Designator: 'R1', Value: '10kΩ 0.1%', FootprintName: 'R0603', 'Supplier Part': 'C930004', 'JLCPCB Part Class': 'Extended Part', Description: 'Thin Film 10k ±0.1% 100mW 0603' },
    // 5. 0.5% precision resistor -> MUST NOT downgrade to 1% Basic
    r_05: { Designator: 'R2', Value: '4.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C930005', 'JLCPCB Part Class': 'Extended Part', Description: '阻值:4.7kΩ;精度:±0.5%;功率:100mW;' },
    // 6. High-power 250mW 0603 resistor -> MUST NOT downgrade to 100mW Basic
    r_hp: { Designator: 'R3', Value: '10kΩ 1/4W', FootprintName: 'R0603', 'Supplier Part': 'C930006', 'JLCPCB Part Class': 'Extended Part', Description: '10kΩ ±1% 250mW Pulse 0603' },
    // 7. Cross-package: 0805 5.1kΩ (only 0603 C23186 exists in catalog) -> MUST NOT cross-package swap to 0603
    r_0805: { Designator: 'R4', Value: '5.1kΩ', FootprintName: 'R0805', 'Supplier Part': 'C930007', 'JLCPCB Part Class': 'Extended Part' },
    // 8. Cross-package: 1206 10kΩ -> MUST NOT swap to 0805/0603
    r_1206: { Designator: 'R5', Value: '10kΩ', FootprintName: 'R1206', 'Supplier Part': 'C930008', 'JLCPCB Part Class': 'Extended Part' },
    // 9. Already Basic -> MUST NOT recommend replacing
    r_basic: { Designator: 'R6', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C25804', 'JLCPCB Part Class': 'Basic Part' },
    // 10. Self-replacement guard even if mislabeled Extended
    r_self: { Designator: 'R7', Value: '1kΩ', FootprintName: 'R0603', 'Supplier Part': 'C21190', 'JLCPCB Part Class': 'Extended Part' },
    // 11. Wrong regulator voltage variant (AMS1117-5.0 != AMS1117-3.3) & wrong package (TO-252 != SOT-223)
    u_5v: { Designator: 'U1', Value: 'AMS1117-5.0', FootprintName: 'SOT-223', 'Supplier Part': 'C930009', 'JLCPCB Part Class': 'Extended Part' },
    u_pkg: { Designator: 'U2', Value: 'AMS1117-3.3', FootprintName: 'TO-252', 'Supplier Part': 'C930010', 'JLCPCB Part Class': 'Extended Part' },
    // 12. Dual MOSFET variant 2N7002DW != 2N7002
    q_dw: { Designator: 'Q1', Value: '2N7002DW', FootprintName: 'SOT-23', 'Supplier Part': 'C930011', 'JLCPCB Part Class': 'Extended Part' },
    // 13. Polarized electrolytic cap -> MUST NOT swap to MLCC
    c_elec: { Designator: 'C4', Value: '10uF 25V', FootprintName: 'C0805', 'Supplier Part': 'C930012', 'JLCPCB Part Class': 'Extended Part', Description: '10uF 25V Tantalum Polarized' },
    // 14. DNP parts (English & Chinese) -> MUST be excluded from active count, cost, substitutions, and risks
    r_dnp1: { Designator: 'R98', Value: '10kΩ DNP', FootprintName: 'R0603', 'Supplier Part': 'C939998', 'JLCPCB Part Class': 'Extended Part' },
    r_dnp2: { Designator: 'R99', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': '', 'JLCPCB Part Class': 'Extended Part', Description: '调试空贴 不贴' },
  });

  const catalog: Record<string, LcscCatalogPart | null> = {
    C939998: makeCatalogPart({ lcscCode: 'C939998', unitPriceUsd: 9.99, stock: 0, inStock: false, isBasic: false }),
  };
  const res = optimizeBomForJlcpcb({ netlist: nl, catalogParts: catalog });

  // ZERO unsafe Basic substitutions should be recommended!
  assert.equal(res.basicSubstitutions.length, 0, `Unexpected unsafe substitutions: ${JSON.stringify(res.basicSubstitutions)}`);
  assert.equal(res.maxEstimatedSavingsUsd, 0);

  // Verify explicit rejection reasons for auditability
  const rejByPart = new Map(res.rejectedSubstitutions.map((r) => [r.partKey, r]));
  assert.equal(rejByPart.get('C930001')?.reasonCode, 'UNKNOWN_CAP_VOLTAGE');
  assert.equal(rejByPart.get('C930001')?.needsVoltageVerification, true);
  assert.equal(rejByPart.get('C930002')?.reasonCode, 'VOLTAGE_DOWNGRADE');
  assert.equal(rejByPart.get('C930003')?.reasonCode, 'DIELECTRIC_DOWNGRADE');
  assert.equal(rejByPart.get('C930004')?.reasonCode, 'TOLERANCE_DOWNGRADE');
  assert.equal(rejByPart.get('C930005')?.reasonCode, 'TOLERANCE_DOWNGRADE');
  assert.equal(rejByPart.get('C930006')?.reasonCode, 'POWER_DOWNGRADE');

  // Verify DNP completely excluded from active count, BOM unit cost ($9.99 NOT counted!), and risks (OOS/missing LCSC on DNP NOT flagged!)
  assert.equal(res.dnpExcludedCount, 2);
  assert.deepEqual(res.dnpDesignators, ['R98', 'R99']);
  assert.equal(res.activeComponentCount, 14);
  assert.equal(res.beforeBatchCosts.bomUnitCostUsd, 0);
  assert.ok(!res.supplyRisks.some((r) => r.designators.includes('R98') || r.designators.includes('R99')));

  // Verify 0805 10k DOES match 0805 Basic C17414 (and NEVER 0603 C25804)
  const nl0805 = makeNetlist({
    r_ok: { Designator: 'R10', Value: '10kΩ', FootprintName: 'R0805', 'Supplier Part': 'C930099', 'JLCPCB Part Class': 'Extended Part' },
  });
  const res0805 = optimizeBomForJlcpcb({ netlist: nl0805 });
  assert.equal(res0805.basicSubstitutions.length, 1);
  assert.equal(res0805.basicSubstitutions[0]!.candidate.packageFamily, '0805');
  assert.equal(res0805.basicSubstitutions[0]!.candidate.lcsc, 'C17414');

  // Consolidation safety: 50V Basic + 100V Extended must neither downgrade 100V->50V nor absorb Basic into Extended;
  // 50V Extended + 100V Extended must keep the 100V part (never downgrade to 50V).
  const nlConsSafety = makeNetlist({
    c1: { Designator: 'C1', Value: '100nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C14663', 'JLCPCB Part Class': 'Basic Part' },
    c2: { Designator: 'C2', Value: '100nF 100V', FootprintName: 'C0603', 'Supplier Part': 'C931001', 'JLCPCB Part Class': 'Extended Part' },
    c3: { Designator: 'C3', Value: '47nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C931002', 'JLCPCB Part Class': 'Extended Part' },
    c4: { Designator: 'C4', Value: '47nF 100V', FootprintName: 'C0603', 'Supplier Part': 'C931003', 'JLCPCB Part Class': 'Extended Part' },
  });
  const resConsSafety = optimizeBomForJlcpcb({ netlist: nlConsSafety });
  assert.equal(resConsSafety.consolidations.length, 1);
  assert.equal(resConsSafety.consolidations[0]!.keepPartKey, 'C931003');
  assert.deepEqual(resConsSafety.consolidations[0]!.absorbedPartKeys, ['C931002']);
});

test('Supply-Chain Risk Ledger: LOW vs MEDIUM vs HIGH, missing LCSC, OOS, unknown stock, high-cost Extended, mixed TH+SMT', () => {
  // 1. Clean Basic in-stock SMD board -> LOW risk
  const cleanNl = makeNetlist({
    r1: { Designator: 'R1', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C25804', 'JLCPCB Part Class': 'Basic Part' },
    c1: { Designator: 'C1', Value: '100nF 50V', FootprintName: 'C0603', 'Supplier Part': 'C14663', 'JLCPCB Part Class': 'Basic Part' },
  });
  const cleanRes = optimizeBomForJlcpcb({
    netlist: cleanNl,
    catalogParts: {
      C25804: makeCatalogPart({ lcscCode: 'C25804', isBasic: true, stock: 5000000, unitPriceUsd: 0.0014 }),
      C14663: makeCatalogPart({ lcscCode: 'C14663', isBasic: true, stock: 5000000, unitPriceUsd: 0.0042, ratedVoltageV: 50 }),
    },
  });
  assert.equal(cleanRes.riskLevel, 'LOW');
  assert.equal(cleanRes.supplyRisks.length, 0);

  // 2. Unknown-stock Extended part + high-cost Extended part + mixed TH -> MEDIUM risk
  const medNl = makeNetlist({
    r1: { Designator: 'R1', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': 'C25804', 'JLCPCB Part Class': 'Basic Part' },
    u1: { Designator: 'U1', Value: 'STM32G431CBU6', FootprintName: 'QFN-48', 'Supplier Part': 'C529315', 'JLCPCB Part Class': 'Extended Part' },
    j1: { Designator: 'J1', Value: 'HDR-4P', FootprintName: 'HDR-TH_4P-P2.54', 'Supplier Part': 'C124378', 'JLCPCB Part Class': 'Extended Part', Description: '直插' },
  });
  const medRes = optimizeBomForJlcpcb({
    netlist: medNl,
    catalogParts: {
      C25804: makeCatalogPart({ lcscCode: 'C25804', isBasic: true, stock: 5000000, unitPriceUsd: 0.0014 }),
      C529315: makeCatalogPart({ lcscCode: 'C529315', packageName: 'QFN-48', isBasic: false, stock: -1, stockUnknown: true, inStock: false, unitPriceUsd: 3.2 }),
      C124378: makeCatalogPart({ lcscCode: 'C124378', packageName: 'TH', isBasic: false, stock: 50000, unitPriceUsd: 0.05 }),
    },
  });
  assert.equal(medRes.riskLevel, 'MEDIUM');
  const medCodes = new Set(medRes.supplyRisks.map((r) => r.code));
  assert.ok(medCodes.has('BOM_OPT_STOCK_RISK'));
  assert.ok(medCodes.has('BOM_OPT_HIGH_COST_EXTENDED'));
  assert.ok(medCodes.has('BOM_OPT_MIXED_TH_SMT'));

  // 3. Missing LCSC + Out-of-Stock -> HIGH risk with LayerResult-compatible findings
  const highNl = makeNetlist({
    r1: { Designator: 'R1', Value: '10kΩ', FootprintName: 'R0603', 'Supplier Part': '' },
    u1: { Designator: 'U1', Value: 'CUSTOM_IC', FootprintName: 'SOIC-8', 'Supplier Part': 'C88888888', 'JLCPCB Part Class': 'Extended Part' },
  });
  const highRes = optimizeBomForJlcpcb({
    netlist: highNl,
    catalogParts: {
      C88888888: makeCatalogPart({ lcscCode: 'C88888888', packageName: 'SOIC-8', stock: 0, inStock: false, isBasic: false, unitPriceUsd: 0.5 }),
    },
  });
  assert.equal(highRes.riskLevel, 'HIGH');
  assert.ok(highRes.supplyRisks.some((r) => r.code === 'BOM_OPT_MISSING_LCSC' && r.designators.includes('R1')));
  assert.ok(highRes.supplyRisks.some((r) => r.code === 'BOM_OPT_STOCK_RISK' && r.severity === 'high' && r.lcscCode === 'C88888888'));
  assert.ok(highRes.findings.some((f) => f.code === 'BOM_OPT_STOCK_RISK' && f.severity === 'error'));
  assert.ok(highRes.findings.some((f) => f.code === 'BOM_OPT_MISSING_LCSC' && f.severity === 'warn'));
});

test('BOM-only input, empty input, and non-negative savings clamp under high-volume pricier Basic swap', () => {
  // Empty input
  const empty = optimizeBomForJlcpcb({});
  assert.equal(empty.activeComponentCount, 0);
  assert.equal(empty.maxEstimatedSavingsUsd, 0);
  assert.equal(empty.riskLevel, 'LOW');

  // BOM-only input (CSV BomRow[]) with DNP row + cheaper Extended AMS1117 at huge qty=10000
  const bom: BomRow[] = [
    { designators: ['U1'], quantity: 1, comment: 'AMS1117-3.3', value: 'AMS1117-3.3', footprint: 'SOT-223', manufacturerPart: 'AMS1117-3.3', supplierPart: 'C940001' },
    { designators: ['R99'], quantity: 1, comment: 'DNP', value: '10k', footprint: '0603', manufacturerPart: '', supplierPart: 'C940002' },
  ];
  const res = optimizeBomForJlcpcb({
    bom,
    quantities: [10000],
    catalogParts: {
      C940001: makeCatalogPart({ lcscCode: 'C940001', packageName: 'SOT-223', isBasic: false, unitPriceUsd: 0.05, stock: 50000 }),
      C940002: makeCatalogPart({ lcscCode: 'C940002', packageName: '0603', isBasic: false, unitPriceUsd: 1.0, stock: 0, inStock: false }),
    },
  });
  assert.equal(res.dnpExcludedCount, 1);
  assert.equal(res.activeComponentCount, 1);
  assert.equal(res.basicSubstitutions.length, 1);
  // At qty=10000, $0.201 Basic costs more than $0.05 Extended + $3 fee, so savings MUST be clamped >= 0 (NEVER negative!)
  assert.equal(res.maxEstimatedSavingsUsd, 0);
  assert.ok(res.maxEstimatedSavingsCny >= 0);
});
