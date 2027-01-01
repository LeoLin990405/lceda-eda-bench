import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildDeterministicFixPlan,
  computeI2cPullupTargetOhm,
  nearestE24Ohm,
  nextStandardSmdPackage,
  nextStandardVoltageV,
  type FixPlannerInput,
} from '../core/fix-planner.js';
import { computeIpc2221MinWidthMm } from '../core/pcb-geometry-deep.js';
import type { LayerResult } from '../core/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('nearestE24Ohm covers exact E24 decade series, modes, boundaries, and rejects invalid inputs', () => {
  // Exact values across decades 1e0..1e7 without IEEE-754 float drift
  assert.equal(nearestE24Ohm(1.0, 'nearest'), 1);
  assert.equal(nearestE24Ohm(4.7, 'nearest'), 4.7);
  assert.equal(nearestE24Ohm(110, 'nearest'), 110);
  assert.equal(nearestE24Ohm(110_000, 'nearest'), 110_000);
  assert.equal(nearestE24Ohm(2200, 'floor'), 2200);
  assert.equal(nearestE24Ohm(2200, 'ceil'), 2200);
  assert.equal(nearestE24Ohm(91_000_000, 'ceil'), 91_000_000);

  // Interpolation modes between 2200 and 2400, and 4700 and 5100
  assert.equal(nearestE24Ohm(2300, 'nearest'), 2200);
  assert.equal(nearestE24Ohm(2350, 'nearest'), 2400);
  assert.equal(nearestE24Ohm(2350, 'floor'), 2200);
  assert.equal(nearestE24Ohm(2201, 'ceil'), 2400);
  assert.equal(nearestE24Ohm(4800, 'nearest'), 4700);
  assert.equal(nearestE24Ohm(4800, 'floor'), 4700);
  assert.equal(nearestE24Ohm(4800, 'ceil'), 5100);

  // Out-of-range directional queries preserve mathematical floor/ceil invariants
  assert.equal(nearestE24Ohm(0.5, 'floor'), null);
  assert.equal(nearestE24Ohm(0.5, 'ceil'), 1);
  assert.equal(nearestE24Ohm(0.5, 'nearest'), 1);
  assert.equal(nearestE24Ohm(1e8, 'ceil'), null);
  assert.equal(nearestE24Ohm(1e8, 'floor'), 91_000_000);
  assert.equal(nearestE24Ohm(1e8, 'nearest'), 91_000_000);

  // Invalid <=0 / non-finite
  for (const bad of [0, -1, -4700, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(nearestE24Ohm(bad, 'nearest'), null);
    assert.equal(nearestE24Ohm(bad, 'floor'), null);
    assert.equal(nearestE24Ohm(bad, 'ceil'), null);
  }
});

test('nextStandardVoltageV returns smallest standard voltage tier >= required or null', () => {
  assert.equal(nextStandardVoltageV(5.0), 6.3);
  assert.equal(nextStandardVoltageV(6.3), 6.3);
  assert.equal(nextStandardVoltageV(7.5), 10);
  assert.equal(nextStandardVoltageV(10), 10);
  assert.equal(nextStandardVoltageV(12.5), 16);
  assert.equal(nextStandardVoltageV(18), 25);
  assert.equal(nextStandardVoltageV(30), 35);
  assert.equal(nextStandardVoltageV(63.1), 100);
  assert.equal(nextStandardVoltageV(1000), 1000);
  assert.equal(nextStandardVoltageV(1000.1), null);
  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(nextStandardVoltageV(bad), null);
  }
});

test('nextStandardSmdPackage returns smallest chip resistor tier >= requiredPowerMw with defensive copy', () => {
  assert.deepEqual(nextStandardSmdPackage(40), { package: '0201', ratedPowerMw: 50 });
  assert.deepEqual(nextStandardSmdPackage(62.5), { package: '0402', ratedPowerMw: 62.5 });
  assert.deepEqual(nextStandardSmdPackage(80), { package: '0603', ratedPowerMw: 100 });
  assert.deepEqual(nextStandardSmdPackage(110), { package: '0805', ratedPowerMw: 125 });
  assert.deepEqual(nextStandardSmdPackage(130), { package: '1206', ratedPowerMw: 250 });
  assert.deepEqual(nextStandardSmdPackage(400), { package: '1210', ratedPowerMw: 500 });
  assert.deepEqual(nextStandardSmdPackage(700), { package: '2010', ratedPowerMw: 750 });
  assert.deepEqual(nextStandardSmdPackage(1000), { package: '2512', ratedPowerMw: 1000 });
  assert.equal(nextStandardSmdPackage(1000.1), null);
  assert.equal(nextStandardSmdPackage(0), null);
  assert.equal(nextStandardSmdPackage(-50), null);
  assert.equal(nextStandardSmdPackage(Number.NaN), null);

  // Mutating returned object does not poison table
  const copy = nextStandardSmdPackage(110)!;
  copy.package = 'HACKED';
  assert.equal(nextStandardSmdPackage(110)?.package, '0805');
});

test('computeI2cPullupTargetOhm enforces exact UM10204 window for feasible, tight, and infeasible cases', () => {
  // Standard 400kHz Fast-Mode: 300ns, 100pF, 3.3V, 3mA
  const std = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 100 });
  assert.equal(std.minOhm, 966.67);
  assert.equal(std.maxOhm, 3540.66);
  assert.equal(std.recommendedE24Ohm, 2200);
  assert.ok(std.recommendedE24Ohm! >= std.minOhm && std.recommendedE24Ohm! <= std.maxOhm);
  assert.ok(0.8473 * std.recommendedE24Ohm! * 100e-12 * 1e9 <= 300);
  assert.match(std.formula, /2\.2kΩ/);

  // Medium capacitance: 300ns, 200pF -> R_max=1770.33, 0.75*R_max=1327.75 -> floor E24 = 1300
  const med = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 200 });
  assert.equal(med.recommendedE24Ohm, 1300);
  assert.ok(med.recommendedE24Ohm! >= med.minOhm && med.recommendedE24Ohm! <= med.maxOhm);

  // Tight feasible window where 0.75*R_max < R_min, must clamp UP into [R_min, R_max]
  const tight = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 320 });
  assert.equal(tight.minOhm, 966.67);
  assert.equal(tight.maxOhm, 1106.46);
  assert.equal(tight.recommendedE24Ohm, 1000);

  // Strictly infeasible: R_min (966.67) > R_max (885.16)
  const infeas = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 400 });
  assert.equal(infeas.recommendedE24Ohm, null);
  assert.match(infeas.formula, /INFEASIBLE/i);

  // Narrow infeasible E24 gap: [1016.67, 1072.93] falls strictly between E24 1000 and 1100
  const gap = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 330, vddV: 3.45, maxSinkCurrentMa: 3 });
  assert.equal(gap.recommendedE24Ohm, null);
  assert.match(gap.formula, /INFEASIBLE/i);

  // Invalid inputs never crash
  const bad = computeI2cPullupTargetOhm({ maxRiseTimeNs: 300, busCapacitancePf: 100, vddV: 0.3 });
  assert.equal(bad.recommendedE24Ohm, null);
  assert.ok(Number.isNaN(bad.minOhm));
});

test('buildDeterministicFixPlan covers all 14+ hardware failure families with exact physics and Chinese steps', () => {
  const input: FixPlannerInput = {
    profile: 'strict',
    dnpLeakedInPnp: ['R9', 'C12'],
    findings: [
      // 1. DNP leak (duplicates dnpLeakedInPnp intentionally to verify merge/dedup)
      { severity: 'error', code: 'FAB_DNP_IN_PNP', location: 'R9, C12', message: 'DNP/NC component(s) erroneously present in Pick&Place: R9, C12.' },
      // 2. IPC-2221B ampacity (computed directly from current/tempRise/copperOz)
      { severity: 'error', code: 'PCB_PI_AMPACITY_EXCEEDED', net: 'VBUS_5V', measuredMm: 0.2, message: '[PI-1] VBUS power: net "VBUS_5V" min width 0.2mm carries max 0.5A (< required 2A @ dT=10C, 1oz).' },
      // 3. Cap voltage derating (strict = 2.0x => 12V * 2 = 24V => 25V)
      { severity: 'error', code: 'LCSC_CAP_VOLTAGE_DERATING', designator: 'C1', message: 'Capacitor C1 rated 16V across 12V rail violates derating floor.' },
      // 4. Res power derating (strict = 40% => 55mW / 0.4 = 137.5mW => 1206 250mW)
      { severity: 'error', code: 'RES_POWER_DERATING', designator: 'R3', message: 'Resistor R3 dissipates 55mW vs rated 100mW (55% > max 40% derating ceiling).' },
      // 5. I2C rise time
      { severity: 'error', code: 'L4_I2C_RISETIME', designator: 'R4', net: 'I2C_SDA', message: '[I2C-1] SDA: t_r=847.3ns (R=10000Ω, C=100pF) violates max 300ns.' },
      // 6. Acute angle trap with embedded coords
      { severity: 'warning', code: 'PCB_ACUTE_ANGLE_TRAP', net: 'SPI_CLK', message: 'Acute copper junction (32 deg < 45 deg) on net "SPI_CLK" L1 at (12.5, 8.4)mm.' },
      // 7. Ref plane split
      { severity: 'error', code: 'PCB_REF_PLANE_SPLIT', net: 'USB_DP', message: 'net "USB_DP" crosses GND L2 split by 4.2mm at (30.1, 14.2)mm.' },
      // 8. Diff pair skew & impedance
      { severity: 'warning', code: 'PCB_DIFF_PAIR_SKEW', net: 'USB_DP/USB_DM', message: '|USB_DP - USB_DM| = 2.4mm > max 0.5mm.' },
      { severity: 'warning', code: 'PCB_DIFF_IMPEDANCE', net: 'ETH_TXP/ETH_TXN', message: 'Z_diff=72Ω outside 100Ω ±10%.' },
      // 9. Auto decap missing + distance
      { severity: 'warning', code: 'AUTO_DECAP_MISSING', designator: 'U2', net: 'VDD_3V3', message: 'U2 missing decoupling capacitor on VDD_3V3.' },
      { severity: 'warning', code: 'AUTO_DECAP_DISTANCE', designator: 'U1', net: 'VDD_3V3', measuredMm: 14.5, limitMm: 8, xMm: 20, yMm: 15, message: 'U1 nearest decap 14.5mm > 8mm.' },
      // 10. Auto ESD missing + distance
      { severity: 'warning', code: 'AUTO_ESD_MISSING', designator: 'J1', net: 'USB_DP', message: 'USB connector J1 lacks ESD TVS.' },
      { severity: 'warning', code: 'AUTO_ESD_DISTANCE', designator: 'J2', measuredMm: 16.2, limitMm: 10, message: 'TVS too far from J2.' },
      // 11. Auto XTAL distance + load mismatch
      { severity: 'warning', code: 'AUTO_XTAL_DISTANCE', designator: 'Y1', measuredMm: 14.0, limitMm: 10, message: 'Y1 14mm from U1.' },
      { severity: 'error', code: 'AUTO_XTAL_LOAD_MISMATCH', designator: 'Y2', message: 'Y2 load caps 18pF vs 33pF mismatch > 5%.' },
      // 12. Auto HV clearance
      { severity: 'error', code: 'AUTO_HV_CLEARANCE', net: 'HV_48V', measuredMm: 0.25, limitMm: 0.6, message: 'HV_48V clearance 0.25mm < 0.6mm.' },
      // 13. Auto power neck + single via
      { severity: 'warning', code: 'AUTO_POWER_TRACK_NECK', net: 'VDD_3V3', measuredMm: 0.15, limitMm: 0.25, message: 'VDD_3V3 narrow neck 0.15mm.' },
      { severity: 'warning', code: 'AUTO_POWER_SINGLE_VIA', net: 'VCC_5V', message: 'VCC_5V layer transition uses single via.' },
      // 14. Pin contract + LCSC + BOM_OPT + HUMAN_SIGN_OFF + benign info (must be skipped)
      { severity: 'error', code: 'L4_PIN_CONTRACT_MISMATCH', location: 'J101.3', message: 'Pin J101.3 wired to I2C_SCL, expected I2C_SDA.' },
      { severity: 'error', code: 'LCSC_OUT_OF_STOCK', designator: 'U5', message: 'Component U5 (C999999) out of stock.' },
      { severity: 'warning', code: 'BOM_OPT_STOCK_RISK', designator: 'U6', message: 'Extended part U6 has unknown stock.' },
      { severity: 'info', code: 'BOM_OPT_MIXED_TH_SMT', location: 'J3', message: 'Single TH header adds hand-solder setup.' },
      { severity: 'warn', code: 'HUMAN_SIGN_OFF', location: 'U1', message: 'Verify exposed thermal pad paste windowing.' },
      { severity: 'info', code: 'FAB_FREE_PROTO_ELIGIBLE', location: 'Gerber', message: 'JLCPCB free-prototype eligible.' },
    ],
    humanSignOffItems: [
      { id: 'SIGNOFF-PIN1-ORIENTATION', designators: ['U1', 'D1'], reason: 'Verify pin-1 mark.', requiredAction: 'Check JLCPCB 3D SMT preview.' },
    ],
    bomSubstitutions: [
      { designators: ['R10', 'R11'], fromLcsc: 'C88888', toLcsc: 'C25804', footprint: '0603', estimatedSavingsUsd: 3.0 },
    ],
    consolidations: [
      { designators: ['C2', 'C3'], targetLcsc: 'C14663', value: '100nF', uniquePartsSaved: 1, estimatedSavingsUsd: 3.0 },
    ],
  };

  const plan = buildDeterministicFixPlan(input);
  assert.equal(plan.profile, 'strict');
  // 23 non-info findings (DNP merged -> 1, FAB_FREE_PROTO_ELIGIBLE skipped) + 1 signoff + 1 sub + 1 consolidation = 26
  assert.equal(plan.totalActions, 26);
  assert.equal(plan.totalActions, plan.blockerCount + plan.highCount + plan.optimizeCount);
  assert.equal(plan.actions.filter((a) => a.sourceCode === 'FAB_DNP_IN_PNP').length, 1);
  assert.equal(plan.actions.some((a) => a.sourceCode === 'FAB_FREE_PROTO_ELIGIBLE'), false);

  const byCode = (code: string) => plan.actions.find((a) => a.sourceCode === code);

  // Verify exact physics computations & recommendations
  const dnp = byCode('FAB_DNP_IN_PNP')!;
  assert.equal(dnp.priority, 'P0_BLOCKER');
  assert.equal(dnp.targetRef, 'C12, R9');
  assert.equal(dnp.agentPatchIntent.autoApplicable, true);

  const amp = byCode('PCB_PI_AMPACITY_EXCEEDED')!;
  const expectedWidth = computeIpc2221MinWidthMm(2, { copperOz: 1, tempRiseC: 10, internal: false });
  assert.equal(amp.priority, 'P0_BLOCKER');
  assert.ok(amp.recommendedValue?.includes(`${expectedWidth}mm`));
  assert.match(amp.formula ?? '', /IPC-2221B/);

  const cap = byCode('LCSC_CAP_VOLTAGE_DERATING')!;
  assert.equal(cap.priority, 'P0_BLOCKER');
  assert.equal(cap.recommendedValue, '25V X7R (<= 50% derating)');
  assert.match(cap.formula ?? '', /12V × 2/);

  const res = byCode('RES_POWER_DERATING')!;
  assert.equal(res.priority, 'P0_BLOCKER');
  assert.equal(res.recommendedValue, '1206 (250mW)');
  assert.match(res.formula ?? '', /55mW \/ 0\.4 \(strict 40%\) = 137\.5mW/);

  const i2c = byCode('L4_I2C_RISETIME')!;
  assert.equal(i2c.priority, 'P0_BLOCKER');
  assert.equal(i2c.recommendedValue, '2.2kΩ E24');
  assert.equal(i2c.agentPatchIntent.argsHint.recommendedOhm, 2200);
  assert.equal(i2c.agentPatchIntent.autoApplicable, true);

  const acute = byCode('PCB_ACUTE_ANGLE_TRAP')!;
  assert.equal(acute.priority, 'P1_HIGH');
  assert.deepEqual(acute.locateTarget, { net: 'SPI_CLK', xMm: 12.5, yMm: 8.4 });

  const split = byCode('PCB_REF_PLANE_SPLIT')!;
  assert.equal(split.priority, 'P0_BLOCKER');
  assert.deepEqual(split.locateTarget, { net: 'USB_DP', xMm: 30.1, yMm: 14.2 });

  const hv = byCode('AUTO_HV_CLEARANCE')!;
  assert.equal(hv.priority, 'P0_BLOCKER');
  assert.match(hv.formula ?? '', /0\.35mm/);

  const xtalMis = byCode('AUTO_XTAL_LOAD_MISMATCH')!;
  assert.equal(xtalMis.targetKind, 'schematic_component');
  assert.match(xtalMis.recommendedValue ?? '', /C0G/);

  const pin = byCode('L4_PIN_CONTRACT_MISMATCH')!;
  assert.equal(pin.priority, 'P0_BLOCKER');
  assert.equal(pin.targetKind, 'firmware_contract');
  assert.equal(pin.locateTarget?.designator, 'J101');

  const sub = byCode('BOM_OPT_BASIC_SUBSTITUTION')!;
  assert.equal(sub.priority, 'P2_OPTIMIZE');
  assert.equal(sub.agentPatchIntent.autoApplicable, true);

  // Every action must have sequential FIX-NNN IDs, Chinese title/steps, and valid agentPatchIntent
  for (let i = 0; i < plan.actions.length; i++) {
    const a = plan.actions[i]!;
    assert.equal(a.id, `FIX-${String(i + 1).padStart(3, '0')}`);
    assert.ok(/[\u4e00-\u9fff]/.test(a.titleZh), `Expected Chinese title for ${a.sourceCode}`);
    assert.ok(a.stepsZh.length >= 1);
    assert.ok(typeof a.agentPatchIntent.tool === 'string' && a.agentPatchIntent.tool.length > 0);
  }
});

test('buildDeterministicFixPlan responds accurately to desktop vs strict vs automotive profiles', () => {
  const capFinding = { severity: 'error' as const, code: 'CAP_VOLTAGE_DERATING', designator: 'C7', message: 'C7 rated 16V across V12/GND (12V).' };
  const resFinding = { severity: 'error' as const, code: 'RES_POWER_DERATING', designator: 'R7', message: 'R7 dissipates 55mW vs rated 100mW.' };

  const desk = buildDeterministicFixPlan({ profile: 'desktop', findings: [capFinding, resFinding] });
  const strict = buildDeterministicFixPlan({ profile: 'strict', findings: [capFinding, resFinding] });
  const auto = buildDeterministicFixPlan({ profile: 'automotive', findings: [capFinding, resFinding] });

  // 12V * 1.5 = 18V -> 25V; 12V * 2.0 = 24V -> 25V; 12V * 2.5 = 30V -> 35V
  assert.equal(desk.actions[0]!.recommendedValue, '25V X7R (<= 67% derating)');
  assert.equal(strict.actions[0]!.recommendedValue, '25V X7R (<= 50% derating)');
  assert.equal(auto.actions[0]!.recommendedValue, '35V X7R (<= 40% derating)');

  // 55mW / 0.5 = 110mW -> 0805; 55mW / 0.4 = 137.5mW -> 1206; 55mW / 0.3 = 183.33mW -> 1206
  assert.equal(desk.actions[1]!.recommendedValue, '0805 (125mW)');
  assert.equal(strict.actions[1]!.recommendedValue, '1206 (250mW)');
  assert.equal(auto.actions[1]!.recommendedValue, '1206 (250mW)');
});

test('buildDeterministicFixPlan is 100% deterministic, order-invariant, strictly priority-sorted, and timestamp-free', () => {
  const baseInput: FixPlannerInput = {
    profile: 'desktop',
    dnpLeakedInPnp: ['R20', 'C5'],
    findings: [
      { severity: 'info', code: 'BOM_OPT_MIXED_TH_SMT', location: 'J9', message: 'TH overhead' },
      { severity: 'warning', code: 'AUTO_ESD_DISTANCE', designator: 'J1', measuredMm: 19, limitMm: 15, message: 'ESD far' },
      { severity: 'error', code: 'AUTO_HV_CLEARANCE', net: 'AC_L', measuredMm: 0.4, limitMm: 1.25, message: 'HV too close' },
      { severity: 'error', code: 'SIM_I2C_RISETIME', designator: 'R2', message: 'C=100pF max 300ns' },
      { severity: 'warning', code: 'AUTO_POWER_SINGLE_VIA', net: 'VDD_3V3', message: 'single via' },
      { severity: 'error', code: 'L1_FORMAT', location: 'sheet1.esch2', message: 'Missing required field' },
    ],
    humanSignOffItems: [
      { id: 'SIGNOFF-THERMAL-PAD', designators: ['U2', 'U1'], reason: 'Check paste', requiredAction: 'Inspect GTP' },
    ],
    bomSubstitutions: [
      { designators: ['R2', 'R1'], toLcsc: 'C25804', estimatedSavingsUsd: 3 },
    ],
  };

  const shuffledInput: FixPlannerInput = {
    profile: 'desktop',
    dnpLeakedInPnp: ['C5', 'R20'],
    findings: [...baseInput.findings!].reverse(),
    humanSignOffItems: [
      { id: 'SIGNOFF-THERMAL-PAD', designators: ['U1', 'U2'], reason: 'Check paste', requiredAction: 'Inspect GTP' },
    ],
    bomSubstitutions: [
      { designators: ['R1', 'R2'], toLcsc: 'C25804', estimatedSavingsUsd: 3 },
    ],
  };

  const planA = buildDeterministicFixPlan(baseInput);
  const planB = buildDeterministicFixPlan(baseInput);
  const planShuffled = buildDeterministicFixPlan(shuffledInput);
  const jsonA = JSON.stringify(planA);
  const jsonB = JSON.stringify(planB);
  const jsonShuffled = JSON.stringify(planShuffled);

  assert.equal(jsonA, jsonB);
  assert.equal(jsonA, jsonShuffled);
  assert.doesNotMatch(jsonA, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'Output must never embed wall-clock timestamps');

  // Strict priority monotonic order: P0_BLOCKER <= P1_HIGH <= P2_OPTIMIZE
  const rank = { P0_BLOCKER: 0, P1_HIGH: 1, P2_OPTIMIZE: 2 } as const;
  for (let i = 1; i < planA.actions.length; i++) {
    const prev = planA.actions[i - 1]!;
    const cur = planA.actions[i]!;
    assert.ok(rank[prev.priority] <= rank[cur.priority], `Priority order violated: ${prev.priority} before ${cur.priority}`);
    if (prev.priority === cur.priority) {
      assert.ok(prev.sourceCode <= cur.sourceCode, `sourceCode order violated: ${prev.sourceCode} before ${cur.sourceCode}`);
    }
  }

  // Empty input produces clean 0-action plan
  const empty = buildDeterministicFixPlan({});
  assert.equal(empty.totalActions, 0);
  assert.deepEqual(empty.actions, []);
  assert.equal(empty.blockerCount, 0);
});

test('buildDeterministicFixPlan handles adversarial overflow, infeasible I2C, internal copper, and sign-off dedup', () => {
  const plan = buildDeterministicFixPlan({
    profile: 'automotive',
    findings: [
      { severity: 'error', code: 'PCB_PI_AMPACITY_EXCEEDED', net: 'PWR_INT', message: 'internal 2oz track requires 3A @ dT=10C' },
      { severity: 'error', code: 'CAP_VOLTAGE_DERATING', designator: 'C99', message: 'C99 across 500V rail rated 630V' },
      { severity: 'error', code: 'RES_POWER_DERATING', designator: 'R99', message: 'R99 dissipates 400mW vs rated 500mW' },
      { severity: 'error', code: 'SIM_I2C_RISETIME', designator: 'R_I2C', message: 'C=400pF max 300ns Vdd=3.3V I_ol=3mA' },
      { severity: 'warning', code: 'SIGNOFF-THERMAL-PAD', designator: 'U1', message: 'Thermal pad stencil check' },
    ],
    humanSignOffItems: [
      // Same (sourceCode, targetRef) as finding above -> must deduplicate cleanly
      { id: 'SIGNOFF-THERMAL-PAD', designators: ['U1'], reason: 'Dup check', requiredAction: 'Check GTP' },
    ],
  });

  const pwr = plan.actions.find((a) => a.targetRef === 'PWR_INT')!;
  const expIntMm = computeIpc2221MinWidthMm(3, { copperOz: 2, tempRiseC: 10, internal: true });
  assert.ok(pwr.recommendedValue?.includes(`${expIntMm}mm`));
  assert.match(pwr.formula ?? '', /internal k=0\.024, 2oz/);

  const cap = plan.actions.find((a) => a.targetRef === 'C99')!;
  assert.match(cap.recommendedValue ?? '', /> 1000V/);

  const res = plan.actions.find((a) => a.targetRef === 'R99')!;
  assert.match(res.recommendedValue ?? '', /> 1000mW/);
  assert.equal(res.agentPatchIntent.argsHint.recommendedPackage, 'POWER_RES');

  const i2c = plan.actions.find((a) => a.targetRef === 'R_I2C')!;
  assert.equal(i2c.agentPatchIntent.argsHint.recommendedOhm, null);
  assert.equal(i2c.agentPatchIntent.autoApplicable, false);
  assert.match(i2c.formula ?? '', /INFEASIBLE/);

  assert.equal(plan.actions.filter((a) => a.sourceCode === 'SIGNOFF-THERMAL-PAD').length, 1);
});

test('FixPlanFindingInput accepts LayerResult warn severity and normalizes warn identically to warning', () => {
  const layerFindings: LayerResult['findings'] = [
    { severity: 'warn', code: 'AUTO_DECAP_DISTANCE', location: 'U1', message: 'U1 decap 14mm > 12mm' },
    { severity: 'warn', code: 'BOM_OPT_MIXED_TH_SMT', location: 'J1', message: 'TH header overhead' },
    { severity: 'warn', code: 'PCB_SILKSCREEN_ON_PAD', location: 'R5', message: 'Silk overlaps pad' },
  ];
  const fromWarn = buildDeterministicFixPlan({ findings: layerFindings });
  const fromWarning = buildDeterministicFixPlan({
    findings: layerFindings.map((f) => ({ ...f, severity: 'warning' as const })),
  });
  assert.deepEqual(fromWarn, fromWarning);
  assert.equal(fromWarn.totalActions, 3);
  assert.equal(fromWarn.actions.find((a) => a.sourceCode === 'AUTO_DECAP_DISTANCE')?.priority, 'P1_HIGH');
  assert.equal(fromWarn.actions.find((a) => a.sourceCode === 'PCB_SILKSCREEN_ON_PAD')?.priority, 'P1_HIGH');
  assert.equal(fromWarn.actions.find((a) => a.sourceCode === 'BOM_OPT_MIXED_TH_SMT')?.priority, 'P2_OPTIMIZE');
});

test('INV-SDD-1 & LOC compliance for src/core/fix-planner.ts', async () => {
  const src = await readFile(path.join(REPO_ROOT, 'src', 'core', 'fix-planner.ts'), 'utf8');
  const loc = src.split('\n').length;
  assert.ok(loc <= 380, `src/core/fix-planner.ts LOC=${loc} exceeds 380 limit`);
  assert.doesNotMatch(src, /from\s+['"]node:(fs|fs\/promises|child_process|os|http|https)['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\.?\/(drivers|providers|runners|judge|cli|ledger)\//);
  assert.doesNotMatch(src, /\bnew\s+Date\b|\bDate\.now\b/);
});
