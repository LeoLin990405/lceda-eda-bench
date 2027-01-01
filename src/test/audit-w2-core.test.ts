import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { buildCompanionEextArchive } from '../core/jlc-extension.js';
import { evaluateL4TopologyBom } from '../core/l4-assertions.js';
import { parseEngineeringValue } from '../core/mna-solver.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { parseEpcb2StackupSummary, type RawLiveStackup } from '../core/pcb-stackup.js';
import { exportSpiceNetlist } from '../core/spice-sim.js';
import type { JudgeReport, TaskAssertions } from '../core/types.js';

function mkComp(
  designator: string,
  value: string,
  pins: Array<[string, string, string]>,
  extra: Record<string, string> = {},
) {
  return {
    props: { Designator: designator, Value: value, ...extra },
    pinInfoMap: Object.fromEntries(pins.map(([number, name, net]) => [number, { number, name, net }])),
  };
}

function mkNetlist(components: Record<string, unknown>) {
  return parseJlcNetlist(JSON.stringify({ version: '2.0.0', projectId: 'audit-w2-core', components }));
}

function mkEpcb2WithCopperIds(layerIds: number[]): string {
  return [
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    ...layerIds.map(
      (id) => `${JSON.stringify({ type: 'LAYER', id: JSON.stringify(['LAYER', id]) })}||{"use":true}|`,
    ),
  ].join('\n');
}

function mkMinimalReport(overrides: Partial<JudgeReport> = {}): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'w2-run',
    timestamp: '2026-06-01T12:00:00.000Z',
    taskId: null,
    projectPath: '/tmp/sample.eprj3',
    cliVersion: '4.1.128',
    verdict: 'PASS',
    score: 100,
    totalDurationMs: 10,
    layers: [
      { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'ok', durationMs: 0, metrics: {}, findings: [] },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'ok', durationMs: 0, metrics: {}, findings: [] },
      { layer: 'L3_DRC', verdict: 'PASS', summary: 'ok', durationMs: 0, metrics: {}, findings: [] },
      { layer: 'L4_TOPOLOGY_BOM', verdict: 'PASS', summary: 'ok', durationMs: 0, metrics: {}, findings: [] },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'ok', durationMs: 0, metrics: {}, findings: [] },
    ],
    artifacts: {},
    ...overrides,
  };
}

test('BUG-AUD-24: single BOM constraint with value + supplier mismatch counts at most 1 failure while emitting both diagnostics', () => {
  const nl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'VIN'], ['2', '2', 'GND']], { 'Supplier Part': 'C99999' }),
    r2: mkComp('R2', '10k', [['1', '1', 'VIN'], ['2', '2', 'GND']], { 'Supplier Part': 'C25804' }),
  });

  // Exact audit repro: 1 BOM constraint failing BOTH value AND supplierPart
  const singleBothBad: TaskAssertions = {
    requiredDesignators: [],
    connections: [],
    noShorts: [],
    bomConstraints: [
      {
        id: 'r1-both',
        designator: 'R1',
        description: 'R1 value + LCSC part',
        expectedPattern: '^2k$',
        supplierPartPattern: '^C1$',
      },
    ],
  };
  const res1 = evaluateL4TopologyBom(nl, singleBothBad);
  assert.equal(res1.verdict, 'FAIL');
  assert.equal(res1.metrics.assertionsChecked, 1);
  assert.equal(res1.metrics.assertionsFailed, 1);
  const retention1 =
    (((res1.metrics.assertionsChecked as number) - (res1.metrics.assertionsFailed as number)) /
      (res1.metrics.assertionsChecked as number)) *
    100;
  assert.equal(retention1, 0, 'Retention must never be negative (-100%)');
  const codes1 = res1.findings.map((f) => f.code);
  assert.ok(codes1.includes('BOM_VALUE_MISMATCH'));
  assert.ok(codes1.includes('BOM_SUPPLIER_MISMATCH'));

  // 1 row with only 1 error (value OK, supplier mismatch)
  const singleOneBad: TaskAssertions = {
    requiredDesignators: [],
    connections: [],
    noShorts: [],
    bomConstraints: [
      {
        id: 'r1-sup',
        designator: 'R1',
        description: 'R1 supplier only',
        expectedPattern: '^1k$',
        supplierPartPattern: '^C1$',
      },
    ],
  };
  const res2 = evaluateL4TopologyBom(nl, singleOneBad);
  assert.equal(res2.metrics.assertionsChecked, 1);
  assert.equal(res2.metrics.assertionsFailed, 1);
  assert.deepEqual(res2.findings.map((f) => f.code), ['BOM_SUPPLIER_MISMATCH']);

  // 2 rows: 1 fails both value+supplier, 1 passes -> failed=1, checked=2, retention=50%
  const twoRowsOneBad: TaskAssertions = {
    requiredDesignators: [],
    connections: [],
    noShorts: [],
    bomConstraints: [
      {
        id: 'r1-both',
        designator: 'R1',
        description: 'R1 bad',
        expectedPattern: '^2k$',
        supplierPartPattern: '^C1$',
      },
      {
        id: 'r2-ok',
        designator: 'R2',
        description: 'R2 ok',
        expectedPattern: '^10k$',
        supplierPartPattern: '^C25804$',
      },
    ],
  };
  const res3 = evaluateL4TopologyBom(nl, twoRowsOneBad);
  assert.equal(res3.metrics.assertionsChecked, 2);
  assert.equal(res3.metrics.assertionsFailed, 1);
  assert.ok((res3.metrics.assertionsFailed as number) <= (res3.metrics.assertionsChecked as number));

  // 0 assertions -> checked=0, failed=0, PASS
  const zeroRes = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [],
    bomConstraints: [],
  });
  assert.equal(zeroRes.verdict, 'PASS');
  assert.equal(zeroRes.metrics.assertionsChecked, 0);
  assert.equal(zeroRes.metrics.assertionsFailed, 0);
});

test('BUG-AUD-25: noShorts verifies both components and pins exist before comparing net intersections', () => {
  const nl = mkNetlist({
    r1: mkComp('R1', '1k', [
      ['1', '1', 'NET_A'],
      ['2', '2', 'NET_B'],
    ]),
    u1: mkComp('U1', 'IC', [
      ['1', 'VCC', 'NET_A'],
      ['2', 'GND', 'GND'],
      ['3', 'NC', ''],
    ]),
  });

  // Exact audit repro: typo pin R1.99 must FAIL with NO_SHORT_INVALID_PIN
  const missingPin = evaluateL4TopologyBom(nl, {
    requiredDesignators: ['R1'],
    connections: [],
    noShorts: [
      {
        id: 'typo-pin',
        description: 'R1.1 must not short to R1.99',
        pinA: { designator: 'R1', pin: '1' },
        pinB: { designator: 'R1', pin: '99' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(missingPin.verdict, 'FAIL');
  assert.equal(missingPin.metrics.assertionsChecked, 2);
  assert.equal(missingPin.metrics.assertionsFailed, 1);
  assert.ok(
    missingPin.findings.some(
      (f) => f.severity === 'error' && f.code === 'NO_SHORT_INVALID_PIN' && f.location === 'R1.99',
    ),
  );

  // Missing component U99 must FAIL with NO_SHORT_INVALID_PIN
  const missingComp = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [
      {
        id: 'missing-comp',
        description: 'Missing component ref',
        pinA: { designator: 'U99', pin: '1' },
        pinB: { designator: 'R1', pin: '1' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(missingComp.verdict, 'FAIL');
  assert.equal(missingComp.metrics.assertionsChecked, 1);
  assert.equal(missingComp.metrics.assertionsFailed, 1);
  assert.ok(missingComp.findings.some((f) => f.code === 'NO_SHORT_INVALID_PIN' && f.location === 'U99.1'));

  // Both pins invalid -> still counts at most 1 failure for the assertion, emits both findings
  const bothInvalid = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [
      {
        id: 'both-bad',
        description: 'Both refs invalid',
        pinA: { designator: 'U99', pin: '1' },
        pinB: { designator: 'R1', pin: '99' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(bothInvalid.verdict, 'FAIL');
  assert.equal(bothInvalid.metrics.assertionsChecked, 1);
  assert.equal(bothInvalid.metrics.assertionsFailed, 1);
  assert.equal(bothInvalid.findings.filter((f) => f.code === 'NO_SHORT_INVALID_PIN').length, 2);

  // Legitimate existing NC pin (U1.3 exists with net='') vs U1.1 -> PASS (proven non-shorted)
  const validNc = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [
      {
        id: 'nc-pin',
        description: 'VCC vs existing NC pin',
        pinA: { designator: 'U1', pin: 'VCC' },
        pinB: { designator: 'U1', pin: 'NC' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(validNc.verdict, 'PASS');
  assert.equal(validNc.metrics.assertionsFailed, 0);

  // Real short (R1.1 and U1.VCC both on NET_A) -> SHORT_CIRCUIT
  const shorted = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [
      {
        id: 'real-short',
        description: 'R1.1 vs U1.VCC',
        pinA: { designator: 'R1', pin: '1' },
        pinB: { designator: 'U1', pin: 'VCC' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(shorted.verdict, 'FAIL');
  assert.ok(shorted.findings.some((f) => f.code === 'SHORT_CIRCUIT'));

  // Distinct nets -> PASS
  const clean = evaluateL4TopologyBom(nl, {
    requiredDesignators: [],
    connections: [],
    noShorts: [
      {
        id: 'distinct-nets',
        description: 'R1.1 vs R1.2',
        pinA: { designator: 'R1', pin: '1' },
        pinB: { designator: 'R1', pin: '2' },
      },
    ],
    bomConstraints: [],
  });
  assert.equal(clean.verdict, 'PASS');
  assert.equal(clean.metrics.assertionsFailed, 0);
});

test('BUG-AUD-26: exportSpiceNetlist maps distinct nets deterministically without collisions (+ / -, underscores, case, ground)', () => {
  // 1. Differential pair DATA+ / DATA- must NEVER collapse to the same node
  const diffNl = mkNetlist({
    r1: mkComp('R1', '1k', [
      ['1', '1', 'DATA+'],
      ['2', '2', 'DATA-'],
    ]),
  });
  const diffCir = exportSpiceNetlist(diffNl, {});
  const r1Line = diffCir.split('\n').find((l) => l.startsWith('R1 '));
  assert.ok(r1Line, 'Expected R1 line in SPICE export');
  const [, r1n1, r1n2] = r1Line.split(/\s+/);
  assert.equal(r1n1, 'DATA_P');
  assert.equal(r1n2, 'DATA_N');
  assert.notEqual(r1n1!.toLowerCase(), r1n2!.toLowerCase());

  // 2. Collisions across +, -, existing underscores, punctuation, case sensitivity, and literal '0' vs groundNet
  const complexNl = mkNetlist({
    r1: mkComp('R1', '1k', [['1', '1', 'DATA+'], ['2', '2', 'DATA_P']]),
    r2: mkComp('R2', '1k', [['1', '1', 'NET/1'], ['2', '2', 'NET.1']]),
    r3: mkComp('R3', '1k', [['1', '1', 'SIG'], ['2', '2', 'sig']]),
    r4: mkComp('R4', '1k', [['1', '1', 'GND'], ['2', '2', '0']]),
    r5: mkComp('R5', '1k', [['1', '1', 'DATA+'], ['2', '2', 'GND']]),
  });
  const cir = exportSpiceNetlist(complexNl, {
    groundNet: 'GND',
    supplies: [{ net: 'DATA+', voltageV: 3.3 }],
  });
  const lines = cir.split('\n');
  const parseR = (des: string): [string, string] => {
    const line = lines.find((l) => l.startsWith(`${des} `));
    assert.ok(line, `Missing ${des} line`);
    const parts = line.split(/\s+/);
    return [parts[1]!, parts[2]!];
  };

  const [r1a, r1b] = parseR('R1');
  const [r2a, r2b] = parseR('R2');
  const [r3a, r3b] = parseR('R3');
  const [r4a, r4b] = parseR('R4');
  const [r5a, r5b] = parseR('R5');

  // Every resistor connects two distinct schematic nets -> two distinct SPICE nodes (even case-insensitively)
  for (const [label, a, b] of [
    ['R1 DATA+ vs DATA_P', r1a, r1b],
    ['R2 NET/1 vs NET.1', r2a, r2b],
    ['R3 SIG vs sig', r3a, r3b],
    ['R4 GND vs 0', r4a, r4b],
    ['R5 DATA+ vs GND', r5a, r5b],
  ] as const) {
    assert.notEqual(a.toLowerCase(), b.toLowerCase(), `${label} collided: ${a} vs ${b}`);
  }

  // Ground net preserved as '0'; non-ground net '0' disambiguated away from '0'
  assert.equal(r4a, '0');
  assert.notEqual(r4b, '0');
  assert.equal(r5b, '0');

  // Same schematic net ('DATA+') resolves to identical SPICE node across R1, R5, and supply
  assert.equal(r1a, r5a);
  assert.ok(lines.includes(`V_${r1a} ${r1a} 0 DC 3.3`));

  // All 8 distinct schematic nets map to 8 distinct case-insensitive SPICE nodes
  const allDistinctNodes = new Set([r1a, r1b, r2a, r2b, r3a, r3b, r4a, r4b].map((n) => n.toLowerCase()));
  assert.equal(allDistinctNodes.size, 8);

  // Deterministic across different component insertion orders
  const reversedNl = mkNetlist({
    r5: mkComp('R5', '1k', [['1', '1', 'DATA+'], ['2', '2', 'GND']]),
    r4: mkComp('R4', '1k', [['1', '1', 'GND'], ['2', '2', '0']]),
    r3: mkComp('R3', '1k', [['1', '1', 'SIG'], ['2', '2', 'sig']]),
    r2: mkComp('R2', '1k', [['1', '1', 'NET/1'], ['2', '2', 'NET.1']]),
    r1: mkComp('R1', '1k', [['1', '1', 'DATA+'], ['2', '2', 'DATA_P']]),
  });
  assert.equal(
    exportSpiceNetlist(reversedNl, { groundNet: 'GND', supplies: [{ net: 'DATA+', voltageV: 3.3 }] }),
    cir,
  );
});

test('BUG-AUD-27: parseEngineeringValue accepts plural/full unit suffixes and rejects malformed multi-decimal numbers', () => {
  // Valid unit suffixes & shorthands
  assert.equal(parseEngineeringValue('10ohms'), 10);
  assert.equal(parseEngineeringValue('10 ohms'), 10);
  assert.equal(parseEngineeringValue('10ohm'), 10);
  assert.equal(parseEngineeringValue('4.7kohm'), 4700);
  assert.equal(parseEngineeringValue('4.7kohms'), 4700);
  assert.equal(parseEngineeringValue('4.7kΩ'), 4700);
  assert.equal(parseEngineeringValue('4.7kΩ'), 4700);
  assert.equal(parseEngineeringValue('4k7'), 4700);
  assert.equal(parseEngineeringValue('4k7Ω'), 4700);
  assert.equal(parseEngineeringValue('510R'), 510);
  assert.equal(parseEngineeringValue('4R7'), 4.7);
  assert.ok(Math.abs((parseEngineeringValue('10µF') ?? 0) - 1e-5) < 1e-18);
  assert.ok(Math.abs((parseEngineeringValue('10μF') ?? 0) - 1e-5) < 1e-18);
  assert.ok(Math.abs((parseEngineeringValue('22pF') ?? 0) - 2.2e-11) < 1e-22);
  assert.ok(Math.abs((parseEngineeringValue('100nF') ?? 0) - 1e-7) < 1e-19);
  assert.ok(Math.abs((parseEngineeringValue('10uH') ?? 0) - 1e-5) < 1e-18);
  assert.equal(parseEngineeringValue('10mΩ'), 0.01);
  assert.equal(parseEngineeringValue('10MΩ'), 1e7);

  // Malformed numbers, repeated suffixes, empty/non-finite inputs MUST return null
  for (const bad of [
    '1.2.3k',
    '1..2k',
    '1.2.3',
    '..5k',
    '10.k',
    '.',
    '10kΩΩ',
    '10ohmF',
    '10ohms2',
    '1 2k',
    '',
    '   ',
    'DNP',
    'NaN',
    'Infinity',
    `${'9'.repeat(320)}G`,
  ]) {
    assert.equal(parseEngineeringValue(bad), null, `Expected null for malformed value "${bad}"`);
  }
});

test('BUG-AUD-28: parseEpcb2StackupSummary only applies 2L/4L defaults for exact 2/4 counts and emits unmeasured multilayer for 6/8/odd counts', () => {
  // 2-layer default
  const s2 = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2]));
  assert.equal(s2.copperLayerCount, 2);
  assert.equal(s2.source, 'epcb2-2layer-jlc-default');
  assert.equal(s2.layers.filter((l) => l.kind === 'copper').length, 2);
  assert.equal(s2.dielectricKnown, true);
  assert.equal(s2.dielectricThicknessMm, 1.51);

  // 4-layer default
  const s4 = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2, 15, 16]));
  assert.equal(s4.copperLayerCount, 4);
  assert.equal(s4.source, 'epcb2-4layer-jlc-default');
  assert.equal(s4.layers.filter((l) => l.kind === 'copper').length, 4);
  assert.equal(s4.dielectricKnown, true);
  assert.equal(s4.dielectricThicknessMm, 0.21);

  // 6-layer without measured stackup (exact audit repro: 1, 2, 15, 16, 17, 18)
  const s6 = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2, 15, 16, 17, 18]));
  assert.equal(s6.copperLayerCount, 6);
  assert.deepEqual(s6.copperLayerIds, [1, 15, 16, 17, 18, 2]);
  assert.equal(s6.source, 'epcb2-unmeasured-multilayer');
  assert.equal(s6.layers.filter((l) => l.kind === 'copper').length, 6);
  assert.equal(s6.layers.filter((l) => l.kind === 'dielectric').length, 0);
  assert.equal(s6.dielectricKnown, false);
  assert.equal(s6.dielectricThicknessMm, null);
  assert.equal(s6.dielectricEr, null);
  assert.equal(s6.outerDielectricHeightMm, 0);
  assert.equal(s6.outerDielectricEr, 0);

  // 8-layer without measured stackup
  const s8 = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2, 15, 16, 17, 18, 19, 20]));
  assert.equal(s8.copperLayerCount, 8);
  assert.equal(s8.source, 'epcb2-unmeasured-multilayer');
  assert.equal(s8.layers.filter((l) => l.kind === 'copper').length, 8);
  assert.equal(s8.dielectricThicknessMm, null);

  // Odd 3-layer without measured stackup -> unmeasured multilayer, never 2L or 4L default
  const s3 = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 15, 2]));
  assert.equal(s3.copperLayerCount, 3);
  assert.equal(s3.source, 'epcb2-unmeasured-multilayer');
  assert.equal(s3.layers.filter((l) => l.kind === 'copper').length, 3);
  assert.equal(s3.dielectricThicknessMm, null);

  // 6-layer with partial/stale 4-layer live stackup must still refuse 4L fabrication
  const partialLive: RawLiveStackup = {
    unit: 'mm',
    totalThickness: 1.6,
    layers: [
      { layerId: 1, layerName: 'Top', layerType: 'TOP', kind: 'copper', thickness: 0.035, zIndex: 1 },
      { layerId: 361, layerName: 'Prepreg', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.21, permittivity: 4.6, zIndex: 2 },
      { layerId: 15, layerName: 'Inner1', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 3 },
      { layerId: 362, layerName: 'Core', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 1.065, permittivity: 4.5, zIndex: 4 },
      { layerId: 16, layerName: 'Inner2', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 5 },
      { layerId: 363, layerName: 'Prepreg2', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.21, permittivity: 4.6, zIndex: 6 },
      { layerId: 2, layerName: 'Bottom', layerType: 'BOTTOM', kind: 'copper', thickness: 0.035, zIndex: 7 },
    ],
  };
  const s6Partial = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2, 15, 16, 17, 18]), partialLive);
  assert.equal(s6Partial.source, 'epcb2-unmeasured-multilayer');
  assert.equal(s6Partial.layers.filter((l) => l.kind === 'copper').length, 6);
  assert.equal(s6Partial.dielectricThicknessMm, null);

  // 6-layer with COMPLETE measured 6-layer live stackup (6 copper + 5 substrates) IS trusted
  const full6Live: RawLiveStackup = {
    unit: 'mm',
    totalThickness: 1.6,
    layers: [
      { layerId: 1, layerName: 'Top', layerType: 'TOP', kind: 'copper', thickness: 0.035, zIndex: 1 },
      { layerId: 361, layerName: 'PP1', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.1, permittivity: 4.2, zIndex: 2 },
      { layerId: 15, layerName: 'In1', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 3 },
      { layerId: 362, layerName: 'C1', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.35, permittivity: 4.5, zIndex: 4 },
      { layerId: 16, layerName: 'In2', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 5 },
      { layerId: 363, layerName: 'PP2', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.5, permittivity: 4.2, zIndex: 6 },
      { layerId: 17, layerName: 'In3', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 7 },
      { layerId: 364, layerName: 'C2', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.35, permittivity: 4.5, zIndex: 8 },
      { layerId: 18, layerName: 'In4', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 9 },
      { layerId: 365, layerName: 'PP3', layerType: 'SUBSTRATE', kind: 'dielectric', thickness: 0.1, permittivity: 4.2, zIndex: 10 },
      { layerId: 2, layerName: 'Bottom', layerType: 'BOTTOM', kind: 'copper', thickness: 0.035, zIndex: 11 },
    ],
  };
  const s6Measured = parseEpcb2StackupSummary(mkEpcb2WithCopperIds([1, 2, 15, 16, 17, 18]), full6Live);
  assert.equal(s6Measured.source, 'lceda-live-stackup');
  assert.equal(s6Measured.copperLayerCount, 6);
  assert.equal(s6Measured.layers.filter((l) => l.kind === 'copper').length, 6);
  assert.equal(s6Measured.dielectricKnown, true);
  assert.equal(s6Measured.dielectricThicknessMm, 0.1);
  assert.equal(s6Measured.outerDielectricHeightMm, 0.1);
});

test('BUG-AUD-32: pure core functions are deterministic across wall-clock shifts (computeHardwareDiff, evaluateL4TopologyBom, buildCompanionEextArchive)', () => {
  const realNow = Date.now;
  try {
    // 1. computeHardwareDiff: deterministic timestamp resolution + zero wall-clock drift
    const baseRep = mkMinimalReport({ timestamp: '2026-03-01T00:00:00.000Z' });
    const headRep = mkMinimalReport({ timestamp: '2026-03-02T00:00:00.000Z' });
    const noTsBase = mkMinimalReport({ timestamp: '' });
    const noTsHead = mkMinimalReport({ timestamp: '' });

    Date.now = () => 1_700_000_000_000;
    const d1 = computeHardwareDiff({ baseLabel: 'b', headLabel: 'h', baseReport: baseRep, headReport: headRep });
    const dFallback1 = computeHardwareDiff({ baseLabel: 'b', headLabel: 'h', baseReport: noTsBase, headReport: noTsHead });
    const dExplicit = computeHardwareDiff({
      baseLabel: 'b',
      headLabel: 'h',
      baseReport: baseRep,
      headReport: headRep,
      timestamp: '2026-09-09T09:09:09.000Z',
    });

    Date.now = () => 1_800_000_005_000;
    const d2 = computeHardwareDiff({ baseLabel: 'b', headLabel: 'h', baseReport: baseRep, headReport: headRep });
    const dFallback2 = computeHardwareDiff({ baseLabel: 'b', headLabel: 'h', baseReport: noTsBase, headReport: noTsHead });

    assert.equal(d1.timestamp, '2026-03-02T00:00:00.000Z');
    assert.deepEqual(d1, d2);
    assert.equal(dFallback1.timestamp, '1970-01-01T00:00:00.000Z');
    assert.deepEqual(dFallback1, dFallback2);
    assert.equal(dExplicit.timestamp, '2026-09-09T09:09:09.000Z');

    // Falls back to baseReport.timestamp if headReport.timestamp is empty
    const dBaseFallback = computeHardwareDiff({
      baseLabel: 'b',
      headLabel: 'h',
      baseReport: baseRep,
      headReport: noTsHead,
    });
    assert.equal(dBaseFallback.timestamp, '2026-03-01T00:00:00.000Z');

    // 2. evaluateL4TopologyBom: no Date.now() dependency, deterministic durationMs (0 by default or caller-supplied)
    const nl = mkNetlist({ r1: mkComp('R1', '1k', [['1', '1', 'A'], ['2', '2', 'GND']]) });
    let nowCalls = 0;
    Date.now = () => {
      nowCalls++;
      return 1_700_000_000_000 + nowCalls * 500;
    };
    const l4a = evaluateL4TopologyBom(nl, { requiredDesignators: ['R1'], connections: [], noShorts: [], bomConstraints: [] });
    const l4b = evaluateL4TopologyBom(nl, undefined);
    const l4c = evaluateL4TopologyBom(nl, undefined, undefined, 42);
    assert.equal(nowCalls, 0, 'Pure evaluateL4TopologyBom must not read Date.now()');
    assert.equal(l4a.durationMs, 0);
    assert.equal(l4b.durationMs, 0);
    assert.equal(l4c.durationMs, 42);

    // 3. buildCompanionEextArchive: byte-for-byte identical ZIP across different wall-clock times + sorted entries
    Date.now = () => 1_700_000_000_000;
    const z1 = buildCompanionEextArchive({ studioUrl: 'http://127.0.0.1:4546' });
    Date.now = () => 1_850_000_123_456;
    const z2 = buildCompanionEextArchive({ studioUrl: 'http://127.0.0.1:4546' });

    assert.equal(Buffer.from(z1.zipBytes).equals(Buffer.from(z2.zipBytes)), true);
    assert.deepEqual(Object.keys(z1.files), z1.fileList);
    assert.deepEqual(Object.keys(unzipSync(z1.zipBytes)), z1.fileList);
  } finally {
    Date.now = realNow;
  }
});
