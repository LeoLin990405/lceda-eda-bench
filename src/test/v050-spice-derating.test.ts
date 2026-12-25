import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBomDeratingAndCost, parseComponentRatings } from '../core/bom-derating.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import {
  buildRcSpiceDeck,
  measureAcCutoffHz,
  measureRiseTimeNs,
  parseNgspicePrintTable,
  renderWaveformSvg,
  simulateAcBodeFallback,
  simulateTransientFallback,
} from '../core/waveform-sim.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { buildAutoAuditEnhancements } from '../judge/sim-runner.js';

function makeSampleNetlist(c1Val = '10uF', r3Val = '1kΩ', extraExtended = false): string {
  return JSON.stringify({
    version: '2.0.0',
    projectId: 'v050-test',
    components: {
      c1: {
        props: {
          Designator: 'C1',
          Value: c1Val,
          FootprintName: 'C0805',
          'Supplier Part': 'C15850',
          'JLCPCB Part Class': 'Basic Part',
          Description: '容值:10uF;精度:±10%;额定电压:25V;温度系数:X5R;',
        },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'VIN_5V' },
          '2': { number: '2', name: '2', net: 'GND' },
        },
      },
      r3: {
        props: {
          Designator: 'R3',
          Value: r3Val,
          FootprintName: 'R0603',
          'Supplier Part': extraExtended ? 'C999999' : 'C21190',
          'JLCPCB Part Class': extraExtended ? 'Extended Part' : 'Basic Part',
          Description: '电阻类型:厚膜电阻;阻值:1kΩ;功率:100mW;工作电压:75V;',
        },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'VDD_3V3' },
          '2': { number: '2', name: '2', net: 'LED_A' },
        },
      },
      j1: {
        props: {
          Designator: 'J1',
          Name: 'TYPE-C-16P',
          FootprintName: 'USB-C_SMD-TYPE-C-31-M-12_1',
          'Supplier Part': 'C165948',
          'JLCPCB Part Class': 'Extended Part',
          Description: '安装方式:卧贴;',
        },
        pinInfoMap: { '1': { number: '1', name: 'VBUS', net: 'VIN_5V' } },
      },
      j2: {
        props: {
          Designator: 'J2',
          Name: 'HDR-TH-4P',
          FootprintName: 'HDR-TH_4P-P2.54-V-M',
          'Supplier Part': 'C124378',
          'JLCPCB Part Class': 'Extended Part',
          Description: '安装方式:直插;',
        },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' } },
      },
    },
  });
}

test('v0.5.0 pure BOM electrical derating & JLCPCB Basic/Extended SMT feeder cost audit', () => {
  const cleanNl = parseJlcNetlist(makeSampleNetlist('10uF', '1kΩ', false));
  const c1Info = parseComponentRatings(cleanNl.componentsByDesignator.get('C1')!);
  assert.equal(c1Info.ratedVoltageV, 25);
  assert.equal(c1Info.dielectric, 'X5R');
  assert.equal(c1Info.jlcPartClass, 'Basic');
  assert.equal(c1Info.mountType, 'SMD');

  const okRes = evaluateBomDeratingAndCost(cleanNl, {
    railVoltages: { VIN_5V: 5.0, VDD_3V3: 3.3 },
    resistorPowerMw: { R3: 12 },
    maxExtendedSmtParts: 1,
  });
  assert.equal(okRes.passed, true);
  assert.equal(okRes.smtCost.basicSmtUniqueParts, 2);
  assert.equal(okRes.smtCost.extendedSmtUniqueParts, 1); // J1 only; J2 is TH
  assert.equal(okRes.smtCost.throughHoleUniqueParts, 1);
  assert.equal(okRes.smtCost.estimatedExtendedFeederFeeUsd, 3);

  // Fault 1: C1 downgraded to 6.3V on 5V rail (1.26x < 1.5x)
  // Fault 2: R3 dissipates 78mW > 50% of 100mW rating
  // Fault 3: Extra Extended SMD part pushes Extended SMD count to 2 > budget 1
  const badNl = parseJlcNetlist(makeSampleNetlist('10uF 6.3V', '8.2Ω', true));
  const badRes = evaluateBomDeratingAndCost(badNl, {
    railVoltages: { VIN_5V: 5.0, VDD_3V3: 3.3 },
    resistorPowerMw: { R3: 78 },
    maxExtendedSmtParts: 1,
  });
  assert.equal(badRes.passed, false);
  const codes = new Set(badRes.findings.map((f) => f.code));
  assert.ok(codes.has('BOM_CAP_VOLTAGE_DERATING'));
  assert.ok(codes.has('BOM_RES_POWER_DERATING'));
  assert.ok(codes.has('BOM_EXTENDED_SMT_LIMIT'));

  const tax = classifyFailure({
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'test',
    timestamp: new Date().toISOString(),
    taskId: null,
    projectPath: '/tmp/a.eprj3',
    cliVersion: 'test',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 1,
    layers: [
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'FAIL',
        summary: 'derating fail',
        durationMs: 1,
        metrics: {},
        findings: badRes.findings,
      },
    ],
    artifacts: {},
  });
  assert.equal(tax.primary, 'BOM_DERATING_COST');
});

test('v0.5.0 pure NGspice table parser, analytical fallback, live ngspice (when installed), and SVG waveform renderer', async () => {
  // 1. Pure analytical fallback matches I2C RC physics (R=4.7k, C=50pF -> t_r ~199ns, f_c ~677kHz)
  const tranFallback = simulateTransientFallback(4700, 50e-12, 3.3);
  const trFallback = measureRiseTimeNs(tranFallback, 3.3 * 0.3, 3.3 * 0.7);
  assert.ok(trFallback !== null && trFallback > 190 && trFallback < 210, `Expected ~199ns, got ${trFallback}`);

  const acFallback = simulateAcBodeFallback(4700, 50e-12);
  const fcFallback = measureAcCutoffHz(acFallback);
  assert.ok(fcFallback !== null && fcFallback > 640_000 && fcFallback < 710_000, `Expected ~677kHz, got ${fcFallback}`);

  // 2. Pure NGspice stdout parser handles exact ngspice-47 output format
  const mockNgspiceOut = `
Transient Analysis Fri Dec 25 2026
---------------------------------
Index   time            v(out)
---------------------------------
0\t0.000000e+00\t0.000000e+00
1\t8.400000e-08\t9.900000e-01
2\t2.830000e-07\t2.310000e+00
3\t1.000000e-06\t3.250000e+00
AC Analysis Fri Dec 25 2026
---------------------------------
Index   frequency       vm(out)         vdb(out)
---------------------------------
0\t1.000000e+05\t9.892741e-01\t-9.36673e-02
1\t6.309573e+05\t7.316733e-01\t-2.71366e+00
2\t7.943282e+05\t6.488023e-01\t-3.75775e+00
`;
  const parsed = parseNgspicePrintTable(mockNgspiceOut);
  assert.equal(parsed.transient.length, 4);
  assert.equal(parsed.ac.length, 3);
  assert.equal(measureRiseTimeNs(parsed.transient, 0.99, 2.31), 199);
  const parsedFc = measureAcCutoffHz(parsed.ac);
  assert.ok(parsedFc !== null && parsedFc > 650_000 && parsedFc < 710_000);

  // 3. Inline SVG renderer escapes XSS and emits both panels
  const svg = renderWaveformSvg(
    [
      {
        id: 't1',
        title: 'Transient <script>alert(1)</script>',
        kind: 'transient',
        xLabel: 'Time',
        yLabel: 'Voltage',
        xUnit: 's',
        yUnit: 'V',
        points: tranFallback.map((p) => ({ x: p.timeS, y: p.vOut })),
        passed: true,
      },
    ],
    'ngspice-47',
  );
  assert.ok(svg.startsWith('<svg '));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes('engine: ngspice-47'));

  // 4. Live ngspice integration (runs real ngspice if installed, gracefully tests unavailable fallback otherwise)
  const det = await detectNgspice();
  const driver = new NgspiceCliDriver(det);
  if (det.available) {
    const deck = buildRcSpiceDeck({
      title: 'Live NGspice Test',
      resistanceOhm: 4700,
      capacitanceF: 50e-12,
      vddVolts: 3.3,
      runTran: true,
      runAc: true,
    });
    const run = await driver.runDeck(deck);
    assert.equal(run.ok, true, `Live ngspice failed: ${run.stderr}`);
    const liveTables = parseNgspicePrintTable(run.stdout);
    assert.ok(liveTables.transient.length >= 20);
    assert.ok(liveTables.ac.length >= 20);
    const liveTr = measureRiseTimeNs(liveTables.transient, 3.3 * 0.3, 3.3 * 0.7);
    const liveFc = measureAcCutoffHz(liveTables.ac);
    assert.ok(liveTr !== null && liveTr > 185 && liveTr < 215, `Live ngspice t_r=${liveTr}`);
    assert.ok(liveFc !== null && liveFc > 640_000 && liveFc < 710_000, `Live ngspice f_c=${liveFc}`);
  } else {
    const auto = await buildAutoAuditEnhancements(parseJlcNetlist(makeSampleNetlist()), driver);
    assert.equal(auto.simEngine, 'pure-ts-fallback');
    assert.ok(auto.waveformSvg.includes('<svg '));
  }
});
