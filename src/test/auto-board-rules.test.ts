import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeIpc2221ClearanceMm,
  evaluateAutoBoardRules,
  type AutoBoardFinding,
} from '../core/auto-board-rules.js';
import type { ParsedComponent, ParsedNetlist, ParsedPin } from '../core/netlist-parser.js';
import type { CopperSegmentMm, WorldComponentBodyMm, WorldPadMm } from '../core/pcb-geometry-deep.js';
import {
  parseEpcb2Geometry,
  type ParsedPcbGeometry,
  type PcbComponentPlacement,
  type PcbNetRoutingStats,
} from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary } from '../core/pcb-stackup.js';
import type { LayerResult } from '../core/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface CompSeed {
  designator: string;
  value?: string;
  comment?: string;
  deviceName?: string;
  manufacturerPart?: string;
  supplierPart?: string;
  footprintName?: string;
  description?: string;
  pins: Array<{ number: string; name?: string; net: string }>;
}

function buildNetlist(seeds: CompSeed[]): ParsedNetlist {
  const componentsByDesignator = new Map<string, ParsedComponent>();
  const nets = new Map<string, Array<{ designator: string; pinNumber: string; pinName: string }>>();
  for (const s of seeds) {
    const pins: ParsedPin[] = s.pins.map((p) => ({
      number: p.number,
      name: p.name ?? p.number,
      net: p.net,
    }));
    componentsByDesignator.set(s.designator, {
      uniqueId: `uid-${s.designator}`,
      designator: s.designator,
      value: s.value ?? '',
      comment: s.comment ?? '',
      deviceName: s.deviceName ?? '',
      manufacturerPart: s.manufacturerPart ?? '',
      supplierPart: s.supplierPart ?? '',
      footprintName: s.footprintName ?? '',
      jlcPartClass: '',
      description: s.description ?? '',
      voltageRatingRaw: '',
      pins,
    });
    for (const p of pins) {
      if (!p.net) continue;
      const list = nets.get(p.net) ?? [];
      list.push({ designator: s.designator, pinNumber: p.number, pinName: p.name });
      nets.set(p.net, list);
    }
  }
  return { version: '2.0.0', projectId: 'synthetic', componentsByDesignator, nets };
}

function buildPcb(opts?: {
  placements?: Array<{ designator: string; xMm: number; yMm: number; layerId?: number }>;
  bodies?: WorldComponentBodyMm[];
  segments?: CopperSegmentMm[];
  worldPads?: WorldPadMm[];
  tracksByNet?: Record<string, PcbNetRoutingStats>;
}): ParsedPcbGeometry {
  const components: PcbComponentPlacement[] = (opts?.placements ?? []).map((p, i) => ({
    id: `c-${i}`,
    designator: p.designator,
    xMm: p.xMm,
    yMm: p.yMm,
    layerId: p.layerId ?? 1,
    angle: 0,
  }));
  const componentsByDesignator: Record<string, PcbComponentPlacement> = {};
  for (const c of components) componentsByDesignator[c.designator] = c;
  const tracksByNet = opts?.tracksByNet ?? {};
  const totalTrackSegments = Object.values(tracksByNet).reduce((s, t) => s + t.segmentCount, 0);
  const totalVias = Object.values(tracksByNet).reduce((s, t) => s + t.viaCount, 0);
  return {
    components,
    componentsByDesignator,
    tracksByNet,
    totalTrackSegments,
    totalVias,
    globalMinTrackWidthMm: null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 100, heightMm: 100 },
    deep: {
      segments: opts?.segments ?? [],
      arcs: [],
      pours: [],
      worldPads: opts?.worldPads ?? [],
      componentBodies: opts?.bodies ?? [],
      silkLabels: [],
    },
  };
}

test('auto-board-rules returns SKIPPED (never fake PASS) when pcb or netlist is missing', () => {
  const nl = buildNetlist([]);
  const pcb = buildPcb();

  const bothMissing = evaluateAutoBoardRules({});
  assert.equal(bothMissing.status, 'SKIPPED');
  assert.equal(bothMissing.passed, true);
  assert.equal(bothMissing.rulesChecked, 0);
  assert.deepEqual(bothMissing.findings, []);
  assert.match(bothMissing.summary, /skipped/i);

  const pcbMissing = evaluateAutoBoardRules({ netlist: nl, pcb: null });
  assert.equal(pcbMissing.status, 'SKIPPED');
  assert.equal(pcbMissing.passed, true);
  assert.equal(pcbMissing.rulesChecked, 0);

  const nlMissing = evaluateAutoBoardRules({ netlist: null, pcb });
  assert.equal(nlMissing.status, 'SKIPPED');
  assert.equal(nlMissing.passed, true);
  assert.equal(nlMissing.rulesChecked, 0);
});

test('computeIpc2221ClearanceMm matches exact IPC-2221B Table 6-1 piecewise table and >500V formulas', () => {
  const cases: Array<[number, number, number, number]> = [
    // [V, external_uncoated, external_coated, internal]
    [0, 0.1, 0.05, 0.05],
    [15, 0.1, 0.05, 0.05],
    [16, 0.1, 0.05, 0.05],
    [30, 0.1, 0.05, 0.05],
    [30.1, 0.6, 0.13, 0.1],
    [31, 0.6, 0.13, 0.1],
    [50, 0.6, 0.13, 0.1],
    [51, 0.6, 0.13, 0.1],
    [100, 0.6, 0.13, 0.1],
    [101, 1.25, 0.4, 0.2],
    [150, 1.25, 0.4, 0.2],
    [151, 1.25, 0.4, 0.2],
    [170, 1.25, 0.4, 0.2],
    [171, 1.25, 0.4, 0.2],
    [250, 1.25, 0.4, 0.2],
    [251, 1.25, 0.4, 0.2],
    [300, 1.25, 0.4, 0.2],
    [301, 2.5, 0.8, 0.25],
    [500, 2.5, 0.8, 0.25],
    [501, 2.505, 0.80305, 0.2525],
    [600, 3.0, 1.105, 0.5],
    [1000, 5.0, 2.325, 1.5],
  ];
  for (const [v, uncoat, coat, intr] of cases) {
    assert.equal(computeIpc2221ClearanceMm(v, 'external_uncoated'), uncoat, `uncoated @ ${v}V`);
    assert.equal(computeIpc2221ClearanceMm(v, 'external_coated'), coat, `coated @ ${v}V`);
    assert.equal(computeIpc2221ClearanceMm(v, 'internal'), intr, `internal @ ${v}V`);
  }
  assert.equal(computeIpc2221ClearanceMm(-48, 'external_uncoated'), 0.6);
  assert.equal(computeIpc2221ClearanceMm(Number.NaN, 'external_coated'), 0);
  assert.equal(computeIpc2221ClearanceMm(Number.POSITIVE_INFINITY, 'internal'), 0);
});

test('Rule 1: IC decoupling proximity detects missing decap, value ranges, profile escalation, and IC courtyard offset', () => {
  // Missing decap: 10uF bulk cap & DNP cap must NOT satisfy [1nF, 4.7uF] decoupling requirement
  const nlMissing = buildNetlist([
    { designator: 'U1', value: 'STM32F405', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'C1', value: '16V 10uF X5R', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'C2', value: 'DNP', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    // Passive resistor array & ESD IC must NOT trigger false positive AUTO_DECAP_MISSING
    { designator: 'U2', value: '4x10k Resistor Array', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'U3', value: 'USBLC6-2SC6', pins: [{ number: '1', net: 'VBUS' }, { number: '2', net: 'GND' }] },
  ]);
  const pcbMissing = buildPcb({
    placements: [{ designator: 'U1', xMm: 20, yMm: 30 }, { designator: 'C1', xMm: 22, yMm: 30 }],
  });
  const resMissing = evaluateAutoBoardRules({ netlist: nlMissing, pcb: pcbMissing });
  assert.equal(resMissing.status, 'WARN');
  assert.equal(resMissing.passed, true);
  const fMiss = resMissing.findings.filter((f) => f.code === 'AUTO_DECAP_MISSING');
  assert.equal(fMiss.length, 1);
  assert.equal(fMiss[0]!.designator, 'U1');
  assert.equal(fMiss[0]!.xMm, 20);
  assert.equal(fMiss[0]!.yMm, 30);

  // Compile-time check: AutoBoardFinding is directly assignable to LayerResult['findings'][number]
  const asLayerFinding: LayerResult['findings'][number] = fMiss[0]!;
  assert.equal(asLayerFinding.severity, 'warn');

  // Unparseable cap value fallback (empty value + bare "0603" comment) bridges rail + GND => PASS
  const nlFallback = buildNetlist([
    { designator: 'U1', value: 'MCU', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'DGND' }] },
    { designator: 'C1', value: '', comment: '0603', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'DGND' }] },
  ]);
  const resFallback = evaluateAutoBoardRules({
    netlist: nlFallback,
    pcb: buildPcb({ placements: [{ designator: 'U1', xMm: 10, yMm: 10 }, { designator: 'C1', xMm: 14, yMm: 10 }] }),
  });
  assert.equal(resFallback.status, 'PASS');

  // Distance + profile strictness escalation (C1 at 11mm from U1, 100NF uppercase + voltage)
  const nlDist = buildNetlist([
    { designator: 'U1', value: 'MCU', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'C1', value: '16V 100NF X7R', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
  ]);
  const pcbDist = buildPcb({
    placements: [{ designator: 'U1', xMm: 10, yMm: 10 }, { designator: 'C1', xMm: 21, yMm: 10 }],
  });
  assert.equal(evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbDist, profile: 'desktop' }).status, 'PASS');
  const strict11 = evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbDist, profile: 'strict' });
  assert.equal(strict11.status, 'WARN');
  assert.equal(strict11.findings[0]!.code, 'AUTO_DECAP_DISTANCE');
  assert.equal(strict11.findings[0]!.measuredMm, 11);
  assert.equal(strict11.findings[0]!.limitMm, 8);
  const auto11 = evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbDist, profile: 'automotive' });
  assert.equal(auto11.status, 'FAIL'); // 11 > 1.5 * 6 = 9mm => error
  assert.equal(auto11.passed, false);
  assert.equal(auto11.findings[0]!.severity, 'error');

  // Large BGA courtyard (20x20mm -> +10mm half-dim offset) prevents false positives
  const pcbBga = buildPcb({
    placements: [{ designator: 'U1', xMm: 50, yMm: 50 }, { designator: 'C1', xMm: 68, yMm: 50 }], // 18mm
    bodies: [{ designator: 'U1', footprintTitle: 'BGA256', layerId: 1, box: { minX: 40, minY: 40, maxX: 60, maxY: 60 } }],
  });
  assert.equal(evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbBga, profile: 'desktop' }).status, 'PASS'); // limit = 12+10 = 22mm
  assert.equal(evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbBga, profile: 'strict' }).status, 'PASS'); // limit = 8+10 = 18mm
  const autoBga = evaluateAutoBoardRules({ netlist: nlDist, pcb: pcbBga, profile: 'automotive' }); // limit = 6+10 = 16mm
  assert.equal(autoBga.status, 'WARN');
  assert.equal(autoBga.findings[0]!.limitMm, 16);
  assert.equal(autoBga.findings[0]!.measuredMm, 18);
});

test('Rule 2: USB / external connector ESD missing warning and distance escalation', () => {
  // USB connector with D+/D- and NO ESD => AUTO_ESD_MISSING
  const nlNoEsd = buildNetlist([
    { designator: 'J1', value: 'USB-C', pins: [{ number: '1', net: 'VBUS' }, { number: '2', net: 'USB_DP' }, { number: '3', net: 'USB_DM' }, { number: '4', net: 'GND' }] },
  ]);
  const resNoEsd = evaluateAutoBoardRules({
    netlist: nlNoEsd,
    pcb: buildPcb({ placements: [{ designator: 'J1', xMm: 5, yMm: 20 }] }),
  });
  assert.equal(resNoEsd.status, 'WARN');
  assert.equal(resNoEsd.findings[0]!.code, 'AUTO_ESD_MISSING');

  // USB connector with USBLC6 ESD at 12mm vs 24mm
  const nlWithEsd = buildNetlist([
    { designator: 'USB1', value: 'TYPE-C', pins: [{ number: '1', net: 'D+' }, { number: '2', net: 'D-' }, { number: '3', net: 'GND' }] },
    { designator: 'D1', value: 'USBLC6-2SC6', pins: [{ number: '1', net: 'D+' }, { number: '2', net: 'D-' }, { number: '3', net: 'GND' }] },
  ]);
  const pcb12 = buildPcb({ placements: [{ designator: 'USB1', xMm: 0, yMm: 0 }, { designator: 'D1', xMm: 12, yMm: 0 }] });
  assert.equal(evaluateAutoBoardRules({ netlist: nlWithEsd, pcb: pcb12, profile: 'desktop' }).status, 'PASS');
  assert.equal(evaluateAutoBoardRules({ netlist: nlWithEsd, pcb: pcb12, profile: 'strict' }).status, 'WARN');
  assert.equal(evaluateAutoBoardRules({ netlist: nlWithEsd, pcb: pcb12, profile: 'automotive' }).status, 'WARN');

  const pcb24 = buildPcb({ placements: [{ designator: 'USB1', xMm: 0, yMm: 0 }, { designator: 'D1', xMm: 24, yMm: 0 }] });
  const desk24 = evaluateAutoBoardRules({ netlist: nlWithEsd, pcb: pcb24, profile: 'desktop' });
  assert.equal(desk24.status, 'FAIL'); // 24 > 1.5 * 15 = 22.5
  assert.equal(desk24.findings[0]!.code, 'AUTO_ESD_DISTANCE');
  assert.equal(desk24.findings[0]!.severity, 'error');

  // CAN connector with TVS1 designator (value "5V") -> checks distance without requiring USB missing warning
  const nlCan = buildNetlist([
    { designator: 'CN1', value: 'CAN_HDR', pins: [{ number: '1', net: 'CANH' }, { number: '2', net: 'CANL' }] },
    { designator: 'TVS1', value: '5V', pins: [{ number: '1', net: 'CANH' }, { number: '2', net: 'CANL' }] },
  ]);
  const canRes = evaluateAutoBoardRules({
    netlist: nlCan,
    pcb: buildPcb({ placements: [{ designator: 'CN1', xMm: 0, yMm: 0 }, { designator: 'TVS1', xMm: 18, yMm: 0 }] }),
    profile: 'desktop',
  });
  assert.equal(canRes.status, 'WARN');
  assert.equal(canRes.findings.length, 1);
  assert.equal(canRes.findings[0]!.code, 'AUTO_ESD_DISTANCE');

  // Split per-line ESD catches far D2 on USB_DM; two-stage ESD on same line picks nearest primary D1
  const nlSplit = buildNetlist([
    { designator: 'J1', value: 'USB', pins: [{ number: '1', net: 'USB_DP' }, { number: '2', net: 'USB_DM' }] },
    { designator: 'D1', value: 'PESD5V0', pins: [{ number: '1', net: 'USB_DP' }, { number: '2', net: 'GND' }] },
    { designator: 'D2', value: 'PESD5V0', pins: [{ number: '1', net: 'USB_DM' }, { number: '2', net: 'GND' }] },
  ]);
  const splitRes = evaluateAutoBoardRules({
    netlist: nlSplit,
    pcb: buildPcb({ placements: [{ designator: 'J1', xMm: 0, yMm: 0 }, { designator: 'D1', xMm: 4, yMm: 0 }, { designator: 'D2', xMm: 20, yMm: 0 }] }),
    profile: 'desktop',
  });
  assert.equal(splitRes.status, 'WARN');
  assert.equal(splitRes.findings[0]!.designator, 'D2');
  assert.equal(splitRes.findings[0]!.measuredMm, 20);

  const nlTwoStage = buildNetlist([
    { designator: 'J1', value: 'USB', pins: [{ number: '1', net: 'USB_DP' }, { number: '2', net: 'USB_DM' }] },
    { designator: 'D1', value: 'USBLC6-2SC6', pins: [{ number: '1', net: 'USB_DP' }, { number: '2', net: 'USB_DM' }] },
    { designator: 'D2', value: 'USBLC6-2SC6', pins: [{ number: '1', net: 'USB_DP' }, { number: '2', net: 'USB_DM' }] },
  ]);
  assert.equal(
    evaluateAutoBoardRules({
      netlist: nlTwoStage,
      pcb: buildPcb({ placements: [{ designator: 'J1', xMm: 0, yMm: 0 }, { designator: 'D1', xMm: 4, yMm: 0 }, { designator: 'D2', xMm: 30, yMm: 0 }] }),
    }).status,
    'PASS',
  );
});

test('Rule 3: Crystal proximity, load-capacitor symmetry (>5% error), and connector/MCU false-positive exclusions', () => {
  const nlXtalOk = buildNetlist([
    { designator: 'U1', value: 'MCU', description: '48MHz Cortex-M', pins: [{ number: '1', net: 'XTAL_IN' }, { number: '2', net: 'XTAL_OUT' }] },
    { designator: 'Y1', value: '16MHz', pins: [{ number: '1', net: 'XTAL_IN' }, { number: '2', net: 'GND' }, { number: '3', net: 'XTAL_OUT' }] },
    { designator: 'C1', value: '20pF', pins: [{ number: '1', net: 'XTAL_IN' }, { number: '2', net: 'GND' }] },
    { designator: 'C2', value: '21pF', pins: [{ number: '1', net: 'XTAL_OUT' }, { number: '2', net: 'GND' }] }, // exact 5% -> PASS
    // Non-crystals that must be excluded
    { designator: 'X1', value: 'HEADER 1x4', pins: [{ number: '1', net: 'SIG1' }] },
    { designator: 'TP1', value: '16MHz_CLK', pins: [{ number: '1', net: 'XTAL_IN' }] },
  ]);
  const pcbClose = buildPcb({
    placements: [{ designator: 'U1', xMm: 20, yMm: 20 }, { designator: 'Y1', xMm: 26, yMm: 20 }, { designator: 'X1', xMm: 90, yMm: 90 }],
  });
  assert.equal(evaluateAutoBoardRules({ netlist: nlXtalOk, pcb: pcbClose, profile: 'automotive' }).status, 'PASS');

  // Crystal too far (18mm): desktop WARN, strict FAIL
  const pcbFar = buildPcb({
    placements: [{ designator: 'U1', xMm: 20, yMm: 20 }, { designator: 'Y1', xMm: 38, yMm: 20 }],
  });
  const deskFar = evaluateAutoBoardRules({ netlist: nlXtalOk, pcb: pcbFar, profile: 'desktop' });
  assert.equal(deskFar.status, 'WARN');
  assert.equal(deskFar.findings[0]!.code, 'AUTO_XTAL_DISTANCE');
  assert.equal(evaluateAutoBoardRules({ netlist: nlXtalOk, pcb: pcbFar, profile: 'strict' }).status, 'FAIL');

  // Load-cap mismatch (18pF vs 22pF = 22.2% > 5%) => FAIL (error)
  const nlMismatch = buildNetlist([
    { designator: 'U1', value: 'MCU', pins: [{ number: '1', net: 'OSC_IN' }, { number: '2', net: 'OSC_OUT' }] },
    { designator: 'Y1', value: '8MHz XTAL', pins: [{ number: '1', net: 'OSC_IN' }, { number: '2', net: 'OSC_OUT' }] },
    { designator: 'C1', value: '18pF', pins: [{ number: '1', net: 'OSC_IN' }, { number: '2', net: 'GND' }] },
    { designator: 'C2', value: '22pF', pins: [{ number: '1', net: 'OSC_OUT' }, { number: '2', net: 'GND' }] },
  ]);
  const resMis = evaluateAutoBoardRules({ netlist: nlMismatch, pcb: pcbClose });
  assert.equal(resMis.status, 'FAIL');
  assert.equal(resMis.passed, false);
  assert.equal(resMis.findings[0]!.code, 'AUTO_XTAL_LOAD_MISMATCH');
  assert.equal(resMis.findings[0]!.severity, 'error');
});

test('Rule 4: IPC-2221B high-voltage clearance checks segments, pads, THT multi-layer, internal layers, and false-positive guards', () => {
  // Parallel Top-layer tracks: HV_48V vs GND, width=0.40mm, centerline gap=0.60mm => exact edge-to-edge 0.20mm
  const nl48 = buildNetlist([
    { designator: 'J1', value: 'HDR', pins: [{ number: '1', net: 'HV_48V' }, { number: '2', net: 'GND' }, { number: '3', net: 'DAC_L' }] },
  ]);
  const pcb48 = buildPcb({
    segments: [
      { netName: 'HV_48V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 20, y2Mm: 0, widthMm: 0.4 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0.6, x2Mm: 20, y2Mm: 0.6, widthMm: 0.4 },
      // Far away DAC_L + GND at 0.05mm edge gap must NOT false-positive as AC_L!
      { netName: 'DAC_L', layerId: 1, x1Mm: 0, y1Mm: 20, x2Mm: 10, y2Mm: 20, widthMm: 0.2 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 20.25, x2Mm: 10, y2Mm: 20.25, widthMm: 0.2 },
    ],
  });
  // desktop external_coated @ 48V = 0.13mm -> 0.20mm PASS
  assert.equal(evaluateAutoBoardRules({ netlist: nl48, pcb: pcb48, profile: 'desktop' }).status, 'PASS');
  // strict external_uncoated @ 48V = 0.60mm -> 0.20mm FAIL (only HV_48V <-> GND, zero DAC_L false positive)
  const strict48 = evaluateAutoBoardRules({ netlist: nl48, pcb: pcb48, profile: 'strict' });
  assert.equal(strict48.status, 'FAIL');
  assert.equal(strict48.findings.length, 1);
  assert.equal(strict48.findings[0]!.code, 'AUTO_HV_CLEARANCE');
  assert.equal(strict48.findings[0]!.measuredMm, 0.2);
  assert.equal(strict48.findings[0]!.limitMm, 0.6);

  // Diagonal crossing X segments => exact 0mm clearance at crossing point (5, 5)
  const pcbCross = buildPcb({
    segments: [
      { netName: 'HV_48V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 10, widthMm: 0.2 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 10, x2Mm: 10, y2Mm: 0, widthMm: 0.2 },
    ],
  });
  const resCross = evaluateAutoBoardRules({ netlist: nl48, pcb: pcbCross, profile: 'desktop' });
  assert.equal(resCross.status, 'FAIL');
  assert.equal(resCross.findings[0]!.measuredMm, 0);
  assert.equal(resCross.findings[0]!.xMm, 5);
  assert.equal(resCross.findings[0]!.yMm, 5);

  // Pad-to-pad AC_L vs AC_N deduplication (reported once, not twice)
  const nlAcPads = buildNetlist([
    { designator: 'J1', value: 'AC_TERM', pins: [{ number: '1', net: 'AC_L' }, { number: '2', net: 'AC_N' }] },
  ]);
  const pcbAcPads = buildPcb({
    worldPads: [
      { designator: 'J1', padNum: '1', layerId: 1, box: { minX: 0, minY: 0, maxX: 1, maxY: 1 } },
      { designator: 'J1', padNum: '2', layerId: 1, box: { minX: 1.5, minY: 0, maxX: 2.5, maxY: 1 } }, // 0.5mm gap < 0.8mm coated
    ],
  });
  const resAcPads = evaluateAutoBoardRules({ netlist: nlAcPads, pcb: pcbAcPads, profile: 'desktop' });
  assert.equal(resAcPads.status, 'FAIL');
  assert.equal(resAcPads.findings.length, 1);
  assert.equal(resAcPads.findings[0]!.measuredMm, 0.5);
  assert.equal(resAcPads.findings[0]!.limitMm, 0.8);

  // Opposite outer layers (Top vs Bottom) must NOT false-positive
  const pcbDiffLayer = buildPcb({
    segments: [
      { netName: 'HV_400V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.4 },
      { netName: 'GND', layerId: 2, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.4 },
    ],
  });
  assert.equal(evaluateAutoBoardRules({ netlist: nl48, pcb: pcbDiffLayer, profile: 'strict' }).status, 'PASS');

  // Through-hole pad (layerId=12) on AC_L vs Bottom-layer GND track at 0.40mm edge clearance (< 0.80mm coated @ 325Vpk)
  const nlMains = buildNetlist([
    { designator: 'J1', value: 'AC_TERM', pins: [{ number: '1', net: 'AC_L' }, { number: '2', net: 'AC_N' }] },
  ]);
  const pcbMains = buildPcb({
    worldPads: [
      { designator: 'J1', padNum: '1', layerId: 12, box: { minX: 0, minY: 0, maxX: 2, maxY: 2 } },
      { designator: 'J1', padNum: '2', layerId: 12, box: { minX: 6, minY: 0, maxX: 8, maxY: 2 } },
    ],
    segments: [
      { netName: 'GND', layerId: 2, x1Mm: 0, y1Mm: 2.5, x2Mm: 10, y2Mm: 2.5, widthMm: 0.2 }, // edge at y=2.4 -> 0.4mm from J1.1
    ],
  });
  const resMains = evaluateAutoBoardRules({ netlist: nlMains, pcb: pcbMains, profile: 'desktop' });
  assert.equal(resMains.status, 'FAIL');
  const hvHit = resMains.findings.find((f) => f.code === 'AUTO_HV_CLEARANCE');
  assert.ok(hvHit);
  assert.equal(hvHit.measuredMm, 0.4);
  assert.equal(hvHit.limitMm, 0.8);

  // Internal layer (layerId=15) HV_400V vs GND: internal limit = 0.25mm
  const pcbInternal = buildPcb({
    segments: [
      { netName: 'HV_400V', layerId: 15, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.2 },
      { netName: 'GND', layerId: 15, x1Mm: 0, y1Mm: 0.4, x2Mm: 10, y2Mm: 0.4, widthMm: 0.2 }, // edge-to-edge = 0.20mm
    ],
  });
  const resInt = evaluateAutoBoardRules({ netlist: nl48, pcb: pcbInternal, profile: 'strict' });
  assert.equal(resInt.status, 'FAIL');
  assert.equal(resInt.findings[0]!.limitMm, 0.25);
  assert.equal(resInt.findings[0]!.measuredMm, 0.2);
});

test('Rule 5: Power-rail narrow-neck (warn vs <0.15mm error) and single-via multi-layer stitching checks', () => {
  const nl = buildNetlist([]);
  const makeTrack = (netName: string, minWidthMm: number, layersUsed: number[], viaCount: number): PcbNetRoutingStats => ({
    netName, segmentCount: 4, minWidthMm, maxWidthMm: minWidthMm, totalLengthMm: 20, layersUsed, viaCount, minViaHoleMm: viaCount > 0 ? 0.3 : null,
  });

  // 0.22mm power rail: desktop PASS, strict WARN, automotive WARN; signal net ignored
  const pcb22 = buildPcb({
    tracksByNet: {
      VDD_3V3: makeTrack('VDD_3V3', 0.22, [1, 2], 2),
      I2C_SDA: makeTrack('I2C_SDA', 0.10, [1, 2], 1),
    },
  });
  assert.equal(evaluateAutoBoardRules({ netlist: nl, pcb: pcb22, profile: 'desktop' }).status, 'PASS');
  assert.equal(evaluateAutoBoardRules({ netlist: nl, pcb: pcb22, profile: 'strict' }).status, 'WARN');
  assert.equal(evaluateAutoBoardRules({ netlist: nl, pcb: pcb22, profile: 'automotive' }).status, 'WARN');

  // < 0.15mm power rail => error + single-via multi-layer GND => warn
  const pcbBad = buildPcb({
    tracksByNet: {
      VIN_5V: makeTrack('VIN_5V', 0.12, [1], 0),
      GND: makeTrack('GND', 0.35, [1, 2], 1),
    },
    segments: [{ netName: 'VIN_5V', layerId: 1, x1Mm: 10, y1Mm: 12, x2Mm: 20, y2Mm: 12, widthMm: 0.12 }],
  });
  const resBad = evaluateAutoBoardRules({ netlist: nl, pcb: pcbBad, profile: 'desktop' });
  assert.equal(resBad.status, 'FAIL');
  const neck = resBad.findings.find((f) => f.code === 'AUTO_POWER_TRACK_NECK');
  const via = resBad.findings.find((f) => f.code === 'AUTO_POWER_SINGLE_VIA');
  assert.ok(neck && neck.severity === 'error' && neck.xMm === 15 && neck.yMm === 12);
  assert.ok(via && via.severity === 'warn' && via.net === 'GND');

  // BUG-R2-15: NaN / Infinity / -1 / 0 minWidthMm and NaN viaCount MUST emit error (NEVER silent PASS)
  for (const badWidth of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]) {
    const pcbInvalidW = buildPcb({
      tracksByNet: { VDD_3V3: makeTrack('VDD_3V3', badWidth, [1], 0) },
    });
    const resInvalidW = evaluateAutoBoardRules({ netlist: nl, pcb: pcbInvalidW, profile: 'desktop' });
    assert.equal(resInvalidW.status, 'FAIL', `Expected FAIL for minWidthMm=${String(badWidth)}`);
    assert.equal(resInvalidW.passed, false);
    const badFinding = resInvalidW.findings.find((f) => f.code === 'AUTO_POWER_TRACK_NECK');
    assert.ok(badFinding && badFinding.severity === 'error', `Expected AUTO_POWER_TRACK_NECK error for ${String(badWidth)}`);
    assert.equal(badFinding.measuredMm, undefined, 'Non-finite measuredMm must not be emitted as NaN/Infinity');
  }
  const pcbInvalidVia = buildPcb({
    tracksByNet: { GND: makeTrack('GND', 0.4, [1, 2], Number.NaN) },
  });
  const resInvalidVia = evaluateAutoBoardRules({ netlist: nl, pcb: pcbInvalidVia, profile: 'desktop' });
  assert.equal(resInvalidVia.status, 'FAIL');
  assert.ok(resInvalidVia.findings.some((f) => f.code === 'AUTO_POWER_SINGLE_VIA' && f.severity === 'error'));
});

test('Real fixture integration: parseEpcb2Geometry + evaluateAutoBoardRules runs cleanly on Board #7 4-layer USB hub', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const epcb2Text = await readFile(epcb2Path, 'utf8');
  const pcb = parseEpcb2Geometry(epcb2Text);
  const stackup = parseEpcb2StackupSummary(epcb2Text);

  // Representative netlist matching real Board #7 designators & nets
  const netlist = buildNetlist([
    { designator: 'J1', value: 'TYPE-C-31-M-12', pins: [{ number: 'A4', net: 'VBUS_RAW' }, { number: 'A6', net: 'USB_DP' }, { number: 'A7', net: 'USB_DM' }, { number: 'A1', net: 'GND' }] },
    { designator: 'D1', value: 'SS34', pins: [{ number: '1', net: 'VBUS_RAW' }, { number: '2', net: 'VIN_5V' }] },
    { designator: 'U1', value: 'AMS1117-3.3', pins: [{ number: '1', net: 'GND' }, { number: '2', net: 'VDD_3V3' }, { number: '3', net: 'VIN_5V' }] },
    { designator: 'C1', value: '10uF', pins: [{ number: '1', net: 'VIN_5V' }, { number: '2', net: 'GND' }] },
    { designator: 'C2', value: '10uF', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'C3', value: '100nF', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
    { designator: 'C102', value: '100nF', pins: [{ number: '1', net: 'VDD_3V3' }, { number: '2', net: 'GND' }] },
  ]);

  const desk = evaluateAutoBoardRules({ netlist, pcb, stackup, profile: 'desktop' });
  const auto = evaluateAutoBoardRules({ netlist, pcb, stackup, profile: 'automotive' });
  assert.equal(desk.ruleMetrics.length, 5);
  assert.ok(desk.rulesChecked >= 5);
  assert.match(desk.summary, /4L/);
  // Real Board #7 has USB_DP/USB_DM on J1 with no ESD diode -> AUTO_ESD_MISSING detected
  assert.ok(desk.findings.some((f) => f.code === 'AUTO_ESD_MISSING' && f.designator === 'J1'));
  // Real Board #7 GND tracks are 0.254mm -> PASS in desktop, WARN in automotive (< 0.30mm)
  assert.equal(desk.findings.some((f) => f.code === 'AUTO_POWER_TRACK_NECK'), false);
  assert.ok(auto.findings.some((f) => f.code === 'AUTO_POWER_TRACK_NECK' && f.net === 'GND'));
  // Deterministic replay
  assert.deepEqual(desk, evaluateAutoBoardRules({ netlist, pcb, stackup, profile: 'desktop' }));
});

test('INV-SDD-1 & LOC discipline: src/core/auto-board-rules.ts has zero I/O imports and <= 380 LOC', async () => {
  const src = await readFile(path.join(REPO_ROOT, 'src', 'core', 'auto-board-rules.ts'), 'utf8');
  const loc = src.split('\n').length;
  assert.ok(loc <= 380, `Expected <= 380 LOC, got ${loc}`);
  assert.doesNotMatch(src, /from\s+['"]node:(fs|fs\/promises|child_process|os|http|https)['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\.?\/(drivers|providers|runners|judge|cli|ledger)\//);
});
