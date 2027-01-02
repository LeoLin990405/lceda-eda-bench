import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  boxEdgeDistanceMm,
  detectConnectorMatingZones,
  evaluateMechanicalFit,
  inferComponentHeightMm,
  type ConnectorEnvelopeRule,
  type EnclosureHeightZone,
} from '../core/mechanical-fit.js';
import type { Box2DMm, WorldComponentBodyMm } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry, type PcbComponentPlacement } from '../core/pcb-layout-quality.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeSyntheticPcb(
  bodies: WorldComponentBodyMm[],
  extraPlacements: PcbComponentPlacement[] = [],
): ParsedPcbGeometry {
  const components: PcbComponentPlacement[] = [
    ...bodies.map((b, i) => ({
      id: `cmp_${i}`,
      designator: b.designator,
      xMm: Number(((b.box.minX + b.box.maxX) / 2).toFixed(3)),
      yMm: Number(((b.box.minY + b.box.maxY) / 2).toFixed(3)),
      layerId: b.layerId,
      angle: 0,
    })),
    ...extraPlacements,
  ];
  const componentsByDesignator: Record<string, PcbComponentPlacement> = {};
  for (const c of components) componentsByDesignator[c.designator] = c;
  return {
    components,
    componentsByDesignator,
    tracksByNet: {},
    totalTrackSegments: 0,
    totalVias: 0,
    globalMinTrackWidthMm: null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 60, heightMm: 40 },
    deep: {
      segments: [],
      arcs: [],
      pours: [],
      worldPads: [],
      componentBodies: bodies,
      silkLabels: [],
    },
  };
}

test('evaluateMechanicalFit returns honest SKIPPED when pcb is missing', () => {
  const res = evaluateMechanicalFit({ pcb: null, profile: 'strict' });
  assert.equal(res.status, 'SKIPPED');
  assert.equal(res.passed, true);
  assert.equal(res.profile, 'strict');
  assert.equal(res.componentsAnalyzed, 0);
  assert.equal(res.connectorsChecked, 0);
  assert.equal(res.heightViolations, 0);
  assert.equal(res.interferenceCount, 0);
  assert.deepEqual(res.items, []);
  assert.deepEqual(res.findings, []);
});

test('inferComponentHeightMm maps JEDEC/JLCPCB mechanical envelopes and falls back to 1.5mm default', () => {
  const cases: Array<[{ designator: string; footprintTitle?: string; value?: string; description?: string }, number, 'catalog' | 'default']> = [
    [{ designator: 'R1', footprintTitle: 'R0201' }, 0.3, 'catalog'],
    [{ designator: 'R2', footprintTitle: 'R0402' }, 0.4, 'catalog'],
    [{ designator: 'C1', footprintTitle: 'C0603' }, 0.55, 'catalog'],
    [{ designator: 'C2', footprintTitle: 'C0805' }, 0.85, 'catalog'],
    [{ designator: 'R3', footprintTitle: 'R1206' }, 1.1, 'catalog'],
    [{ designator: 'C3', footprintTitle: 'C1210' }, 1.5, 'catalog'],
    [{ designator: 'D1', footprintTitle: 'SOD-323' }, 1.1, 'catalog'],
    [{ designator: 'D2', footprintTitle: 'SOD-123' }, 1.35, 'catalog'],
    [{ designator: 'D3', footprintTitle: 'SMA_L4.3-W2.6-LS5.2-RD' }, 2.4, 'catalog'],
    [{ designator: 'D4', footprintTitle: 'SMB_DO-214AA' }, 2.6, 'catalog'],
    [{ designator: 'Q1', footprintTitle: 'SOT-23-3' }, 1.15, 'catalog'],
    [{ designator: 'U1', footprintTitle: 'SOT-223-3_L6.5-W3.4' }, 1.8, 'catalog'],
    [{ designator: 'U2', footprintTitle: 'SOIC-8' }, 1.75, 'catalog'],
    [{ designator: 'U3', footprintTitle: 'TSSOP-16' }, 1.2, 'catalog'],
    [{ designator: 'U4', footprintTitle: 'SSOP-20' }, 1.2, 'catalog'],
    [{ designator: 'U5', footprintTitle: 'QFN-32' }, 0.9, 'catalog'],
    [{ designator: 'U6', footprintTitle: 'DFN-8' }, 0.9, 'catalog'],
    [{ designator: 'U7', footprintTitle: 'LQFP-48' }, 1.6, 'catalog'],
    [{ designator: 'J1', footprintTitle: 'USB-C_SMD-TYPE-C-31-M-12_1' }, 3.35, 'catalog'],
    [{ designator: 'J2', footprintTitle: 'Micro-USB_B' }, 2.9, 'catalog'],
    [{ designator: 'J3', footprintTitle: 'USB-A_Receptacle' }, 7.0, 'catalog'],
    [{ designator: 'J4', footprintTitle: 'CONN-SMD_4P-P1.00_SM04B-SRSS-TB-LF-SN' }, 3.0, 'catalog'],
    [{ designator: 'J5', footprintTitle: 'JST-SH_SH1.0_4P' }, 3.0, 'catalog'],
    [{ designator: 'J6', footprintTitle: 'JST-PH_PH2.0_2P' }, 4.5, 'catalog'],
    [{ designator: 'J7', footprintTitle: 'JST-XH_XH2.54_3P' }, 5.8, 'catalog'],
    [{ designator: 'J8', footprintTitle: 'HDR-TH_4P-P2.54-V-M' }, 8.5, 'catalog'],
    [{ designator: 'C10', footprintTitle: 'CAP-TH_Electrolytic_D6.3' }, 6.5, 'catalog'],
    [{ designator: 'SW1', footprintTitle: 'SW-SMD_Tactile_6x6' }, 4.3, 'catalog'],
    [{ designator: 'Q2', footprintTitle: 'TO-252-2_DPAK' }, 2.4, 'catalog'],
    [{ designator: 'Q3', footprintTitle: 'TO-220-3' }, 9.5, 'catalog'],
    [{ designator: 'L1', footprintTitle: 'IND-SMD_L4.0-W4.0', value: '10uH' }, 3.0, 'catalog'],
    [{ designator: 'Y1', footprintTitle: 'OSC-SMD_3225', value: '16MHz' }, 1.0, 'catalog'],
    [{ designator: 'U99', footprintTitle: 'CUSTOM_UNKNOWN_PKG' }, 1.5, 'default'],
  ];

  for (const [comp, expectedHeight, expectedSource] of cases) {
    const got = inferComponentHeightMm(comp);
    assert.equal(got.heightMm, expectedHeight, `Height mismatch for ${comp.designator} (${comp.footprintTitle})`);
    assert.equal(got.source, expectedSource, `Source mismatch for ${comp.designator} (${comp.footprintTitle})`);
  }
});

test('PrimePCB Fig. 5 replication: Layout A fails J1-C4 clearance (0.275mm) & J2-D1A interference (0.104 mm³); Layout B passes', () => {
  const j1Box: Box2DMm = { minX: 0, minY: 10, maxX: 10, maxY: 18 };
  const j2Box: Box2DMm = { minX: 20, minY: 10, maxX: 30, maxY: 18 };

  const rules: ConnectorEnvelopeRule[] = [
    { designator: 'J1', matingBox: j1Box, plugHeightMm: 5.0, layerId: 1 },
    { designator: 'J2', matingBox: j2Box, plugHeightMm: 5.0, layerId: 1 },
  ];

  // Layout A: C4 at 0.275mm from J1 (< 0.300mm desktop limit); D1A (SOD-123, 1.35mm) overlapping J2 by 0.200x0.385mm -> 0.104 mm³
  const pcbA = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'JST-PH_4P', layerId: 1, box: j1Box },
    { designator: 'J2', footprintTitle: 'JST-PH_4P', layerId: 1, box: j2Box },
    { designator: 'C4', footprintTitle: 'C0603', layerId: 1, box: { minX: 10.275, minY: 12, maxX: 11.875, maxY: 12.8 } },
    { designator: 'D1A', footprintTitle: 'SOD-123', layerId: 1, box: { minX: 29.8, minY: 12.0, maxX: 32.5, maxY: 12.385 } },
  ]);

  assert.equal(Number(boxEdgeDistanceMm(j1Box, pcbA.deep.componentBodies[2]!.box).toFixed(3)), 0.275);
  assert.equal(boxEdgeDistanceMm(j2Box, pcbA.deep.componentBodies[3]!.box), 0);

  const resA = evaluateMechanicalFit({ pcb: pcbA, connectorRules: rules, profile: 'desktop' });
  assert.equal(resA.status, 'FAIL');
  assert.equal(resA.passed, false);
  assert.equal(resA.connectorsChecked, 2);
  assert.equal(resA.interferenceCount, 2);

  const clearanceItem = resA.items.find((i) => i.kind === 'connector_clearance');
  assert.ok(clearanceItem, 'Expected MECH_CONNECTOR_CLEARANCE item for J1 -> C4');
  assert.equal(clearanceItem.designator, 'J1');
  assert.equal(clearanceItem.neighborDesignator, 'C4');
  assert.equal(clearanceItem.measuredMm, 0.275);
  assert.equal(clearanceItem.limitMm, 0.3);
  assert.ok(resA.findings.some((f) => f.code === 'MECH_CONNECTOR_CLEARANCE' && f.message.includes('0.275 mm < 0.300 mm')));

  const interItem = resA.items.find((i) => i.kind === 'connector_interference');
  assert.ok(interItem, 'Expected MECH_CONNECTOR_INTERFERENCE item for J2 <-> D1A');
  assert.equal(interItem.designator, 'J2');
  assert.equal(interItem.neighborDesignator, 'D1A');
  assert.equal(interItem.measuredMm, 0);
  assert.equal(interItem.overlapVolumeMm3, 0.104);
  assert.ok(resA.findings.some((f) => f.code === 'MECH_CONNECTOR_INTERFERENCE' && f.message.includes('0.104 mm³')));

  // Layout B: C4 shifted to 0.375mm from J1; D1A shifted to 4.530mm from J2 -> PASS!
  const pcbB = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'JST-PH_4P', layerId: 1, box: j1Box },
    { designator: 'J2', footprintTitle: 'JST-PH_4P', layerId: 1, box: j2Box },
    { designator: 'C4', footprintTitle: 'C0603', layerId: 1, box: { minX: 10.375, minY: 12, maxX: 11.975, maxY: 12.8 } },
    { designator: 'D1A', footprintTitle: 'SOD-123', layerId: 1, box: { minX: 34.53, minY: 12.0, maxX: 37.23, maxY: 13.6 } },
  ]);
  assert.equal(Number(boxEdgeDistanceMm(j1Box, pcbB.deep.componentBodies[2]!.box).toFixed(3)), 0.375);
  assert.equal(Number(boxEdgeDistanceMm(j2Box, pcbB.deep.componentBodies[3]!.box).toFixed(3)), 4.53);

  const resB = evaluateMechanicalFit({ pcb: pcbB, connectorRules: rules, profile: 'desktop' });
  assert.equal(resB.status, 'PASS');
  assert.equal(resB.passed, true);
  assert.equal(resB.interferenceCount, 0);
  assert.equal(resB.findings.length, 0);
});

test('PrimePCB Fig. 7 enclosure rib ceiling (1.8mm): 0603 passes, SMA/electrolytic/USB-C fail with MECH_HEIGHT_EXCEEDED', () => {
  const ribZone: EnclosureHeightZone = {
    id: 'RIB_TOP_1',
    description: 'Top enclosure structural stiffening rib',
    box: { minX: 0, minY: 0, maxX: 40, maxY: 20 },
    maxHeightMm: 1.8,
    layerId: 1,
  };
  const pcb = makeSyntheticPcb([
    { designator: 'R1', footprintTitle: 'R0603', layerId: 1, box: { minX: 2, minY: 2, maxX: 3.6, maxY: 2.8 } },
    { designator: 'U1', footprintTitle: 'SOT-223', layerId: 1, box: { minX: 2, minY: 12, maxX: 8.5, maxY: 15.5 } },
    { designator: 'D1', footprintTitle: 'SMA_L4.3-W2.6', layerId: 1, box: { minX: 10, minY: 4, maxX: 15, maxY: 6.6 } },
    { designator: 'C10', footprintTitle: 'CAP-TH_Electrolytic', layerId: 1, box: { minX: 18, minY: 4, maxX: 24, maxY: 10 } },
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: { minX: 28, minY: 4, maxX: 37, maxY: 11 } },
    // Tall component OUTSIDE the rib zone should not fail the rib zone
    { designator: 'Q3', footprintTitle: 'TO-220', layerId: 1, box: { minX: 48, minY: 4, maxX: 55, maxY: 10 } },
  ]);

  const res = evaluateMechanicalFit({ pcb, heightZones: [ribZone] });
  assert.equal(res.status, 'FAIL');
  assert.equal(res.passed, false);
  assert.equal(res.heightViolations, 3);

  const heightDes = res.items.filter((i) => i.kind === 'height').map((i) => i.designator);
  assert.deepEqual(heightDes, ['C10', 'D1', 'J1']);
  assert.equal(res.findings.filter((f) => f.code === 'MECH_HEIGHT_EXCEEDED').length, 3);

  // Global enclosureCeilingMm catches Q3 (TO-220, 9.5mm) and C10 (6.5mm) when set to 5.0mm
  const globalRes = evaluateMechanicalFit({ pcb, enclosureCeilingMm: 5.0 });
  assert.equal(globalRes.status, 'FAIL');
  assert.deepEqual(
    globalRes.items.filter((i) => i.kind === 'height').map((i) => i.designator),
    ['C10', 'Q3'],
  );
});

test('Opposite-side components produce no false interference, while THT (layerId=12) is checked on both sides', () => {
  const jTopBox: Box2DMm = { minX: 5, minY: 5, maxX: 15, maxY: 12 };
  const jBotBox: Box2DMm = { minX: 30, minY: 5, maxX: 40, maxY: 12 };

  // Opposite-side SMD C1 directly underneath top J1 -> must PASS with 0 interferences
  const pcbOppositeOnly = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: jTopBox },
    { designator: 'C1', footprintTitle: 'C0805', layerId: 2, box: { minX: 8, minY: 7, maxX: 11, maxY: 9 } },
  ]);
  const oppRes = evaluateMechanicalFit({ pcb: pcbOppositeOnly });
  assert.equal(oppRes.status, 'PASS');
  assert.equal(oppRes.interferenceCount, 0);

  // THT component (layerId=12) overlapping top connector J1 AND another THT overlapping bottom connector J2 -> both FAIL
  const pcbWithTht = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: jTopBox },
    { designator: 'J2', footprintTitle: 'JST-SH_SH1.0', layerId: 2, box: jBotBox },
    { designator: 'C1', footprintTitle: 'C0805', layerId: 2, box: { minX: 8, minY: 7, maxX: 11, maxY: 9 } },
    { designator: 'C_THT_1', footprintTitle: 'CAP-TH_Electrolytic', layerId: 12, box: { minX: 14, minY: 7, maxX: 18, maxY: 11 } },
    { designator: 'C_THT_2', footprintTitle: 'CAP-TH_Electrolytic', layerId: 12, box: { minX: 39, minY: 7, maxX: 43, maxY: 11 } },
  ]);
  const thtRes = evaluateMechanicalFit({ pcb: pcbWithTht });
  assert.equal(thtRes.status, 'FAIL');
  assert.equal(thtRes.interferenceCount, 2);
  const pairs = thtRes.items.map((i) => `${i.designator}->${i.neighborDesignator}@L${i.layerId}`);
  assert.deepEqual(pairs, ['J1->C_THT_1@L1', 'J2->C_THT_2@L2']);
});

test('Profile escalation (desktop 0.30 -> strict 0.40 -> automotive 0.50) and board-edge overhang rules', () => {
  const j1Box: Box2DMm = { minX: 0, minY: 10, maxX: 10, maxY: 18 };
  const pcbGap = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: j1Box },
    // C1 at 0.350mm from J1: passes desktop (0.30), fails strict (0.40) and automotive (0.50)
    { designator: 'C1', footprintTitle: 'C0603', layerId: 1, box: { minX: 10.35, minY: 12, maxX: 12, maxY: 13 } },
    // C2 at 0.450mm from J1: passes desktop (0.30) and strict (0.40), fails automotive (0.50)
    { designator: 'C2', footprintTitle: 'C0603', layerId: 1, box: { minX: 10.45, minY: 15, maxX: 12, maxY: 16 } },
  ]);

  const rDesktop = evaluateMechanicalFit({ pcb: pcbGap, profile: 'desktop' });
  assert.equal(rDesktop.status, 'PASS');
  assert.equal(rDesktop.interferenceCount, 0);

  const rStrict = evaluateMechanicalFit({ pcb: pcbGap, profile: 'strict' });
  assert.equal(rStrict.status, 'FAIL');
  assert.equal(rStrict.interferenceCount, 1);
  assert.equal(rStrict.items[0]?.neighborDesignator, 'C1');
  assert.equal(rStrict.items[0]?.limitMm, 0.4);

  const rAuto = evaluateMechanicalFit({ pcb: pcbGap, profile: 'automotive' });
  assert.equal(rAuto.status, 'FAIL');
  assert.equal(rAuto.interferenceCount, 2);
  assert.deepEqual(rAuto.items.map((i) => i.neighborDesignator), ['C1', 'C2']);
  assert.equal(rAuto.items[0]?.limitMm, 0.5);

  // Explicit minPlugClearanceMm override lowers strict threshold to 0.30mm -> PASS
  const rOverride = evaluateMechanicalFit({ pcb: pcbGap, profile: 'strict', minPlugClearanceMm: 0.3 });
  assert.equal(rOverride.status, 'PASS');

  // Board-edge overhang: non-connector R9 protrudes 0.40mm (>0.15mm -> WARN), while J1 & MH1 are exempt and R10 (0.10mm) passes
  const outline: Box2DMm = { minX: 0, minY: 0, maxX: 50, maxY: 30 };
  const pcbOverhang = makeSyntheticPcb([
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: { minX: -1.2, minY: 10, maxX: 7, maxY: 18 } },
    { designator: 'MH1', footprintTitle: 'MountingHole_M3', layerId: 12, box: { minX: -0.5, minY: 1, maxX: 3.5, maxY: 5 } },
    { designator: 'R9', footprintTitle: 'R0603', layerId: 1, box: { minX: 48.8, minY: 12, maxX: 50.4, maxY: 13 } },
    { designator: 'R10', footprintTitle: 'R0603', layerId: 1, box: { minX: 48.5, minY: 20, maxX: 50.1, maxY: 21 } },
  ]);
  const rOver = evaluateMechanicalFit({ pcb: pcbOverhang, boardOutlineBox: outline });
  assert.equal(rOver.status, 'WARN');
  assert.equal(rOver.passed, true);
  assert.equal(rOver.items.length, 1);
  assert.equal(rOver.items[0]?.kind, 'board_edge_overhang');
  assert.equal(rOver.items[0]?.designator, 'R9');
  assert.equal(rOver.items[0]?.measuredMm, 0.4);
  assert.equal(rOver.items[0]?.limitMm, 0.15);
  assert.equal(rOver.findings[0]?.severity, 'warn');
  assert.equal(rOver.findings[0]?.code, 'MECH_BOARD_EDGE_OVERHANG');
});

test('Real 4-layer USB sensor hub fixture (PCB1.epcb2): auto-detects 5 connectors, passes nominal fit, catches rib & ceiling', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const raw = await readFile(epcb2Path, 'utf8');
  const pcb = parseEpcb2Geometry(raw);

  const detected = detectConnectorMatingZones(pcb);
  assert.deepEqual(
    detected.map((r) => r.designator),
    ['J1', 'J2', 'J101', 'J102', 'J103'],
  );
  assert.equal(detected.find((r) => r.designator === 'J1')?.plugHeightMm, 4.5);
  assert.equal(detected.find((r) => r.designator === 'J2')?.plugHeightMm, 8.5);
  assert.equal(detected.find((r) => r.designator === 'J102')?.plugHeightMm, 4.5);

  const outlineBox: Box2DMm = {
    minX: 0,
    minY: 0,
    maxX: pcb.boardOutlineMm!.widthMm,
    maxY: pcb.boardOutlineMm!.heightMm,
  };
  const nominal = evaluateMechanicalFit({ pcb, boardOutlineBox: outlineBox, profile: 'automotive' });
  assert.equal(nominal.status, 'PASS');
  assert.equal(nominal.passed, true);
  assert.equal(nominal.componentsAnalyzed, 20);
  assert.equal(nominal.connectorsChecked, 5);
  assert.equal(nominal.heightViolations, 0);
  assert.equal(nominal.interferenceCount, 0);

  // Applying a 5.0mm enclosure ceiling catches the 8.5mm 2.54mm headers (J2, J101)
  const lowCeiling = evaluateMechanicalFit({ pcb, enclosureCeilingMm: 5.0 });
  assert.equal(lowCeiling.status, 'FAIL');
  assert.deepEqual(
    lowCeiling.items.filter((i) => i.kind === 'height').map((i) => i.designator),
    ['J2', 'J101'],
  );

  // Applying a 2.0mm rib across the USB-C & SMA diode area catches J1 (3.35mm) and D1 (2.4mm), passing R1/R2/C1
  const ribOnUsb = evaluateMechanicalFit({
    pcb,
    heightZones: [
      {
        id: 'USB_RIB',
        description: 'USB-side stiffening rib',
        box: { minX: 0, minY: 18, maxX: 23, maxY: 35 },
        maxHeightMm: 2.0,
        layerId: 1,
      },
    ],
  });
  assert.equal(ribOnUsb.status, 'FAIL');
  assert.deepEqual(
    ribOnUsb.items.filter((i) => i.kind === 'height').map((i) => i.designator),
    ['D1', 'J1'],
  );
});

test('Fallback 2x2mm connector placement, layer-scoped height zones, explicit rule merge, and deterministic ordering', () => {
  // Connector J9 has placement only (no deep body) -> fallback 2x2mm box [9..11, 9..11]
  const pcb = makeSyntheticPcb(
    [
      { designator: 'C2', footprintTitle: 'C0603', layerId: 1, box: { minX: 11.2, minY: 9.5, maxX: 12.8, maxY: 10.3 } },
      { designator: 'C1', footprintTitle: 'CAP-TH_Electrolytic', layerId: 2, box: { minX: 20, minY: 20, maxX: 25, maxY: 25 } },
      { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: { minX: 30, minY: 5, maxX: 40, maxY: 12 } },
    ],
    [{ id: 'p_j9', designator: 'J9', xMm: 10, yMm: 10, layerId: 1, angle: 0 }],
  );

  const zones = detectConnectorMatingZones(pcb, null, { minClearanceMm: 0.45, plugHeightMm: 5.5 });
  const j9 = zones.find((z) => z.designator === 'J9');
  assert.ok(j9, 'Expected J9 auto-detected from fallback placement');
  assert.deepEqual(j9.matingBox, { minX: 9, minY: 9, maxX: 11, maxY: 11 });
  assert.equal(j9.plugHeightMm, 5.5);
  assert.equal(j9.minClearanceMm, 0.45);

  // Layer 1 height zone must NOT trigger on bottom-layer C1, whereas layerId=undefined MUST trigger on C1
  const topOnlyZone: EnclosureHeightZone = { id: 'Z_TOP', box: { minX: 18, minY: 18, maxX: 28, maxY: 28 }, maxHeightMm: 2.0, layerId: 1 };
  const bothSidesZone: EnclosureHeightZone = { id: 'Z_BOTH', box: { minX: 18, minY: 18, maxX: 28, maxY: 28 }, maxHeightMm: 2.0 };
  const resTopOnly = evaluateMechanicalFit({ pcb, heightZones: [topOnlyZone] });
  assert.equal(resTopOnly.heightViolations, 0);
  // C2 is 0.200mm from J9 fallback box (< 0.300mm desktop) -> MECH_CONNECTOR_CLEARANCE
  assert.equal(resTopOnly.interferenceCount, 1);
  assert.equal(resTopOnly.items[0]?.designator, 'J9');
  assert.equal(resTopOnly.items[0]?.neighborDesignator, 'C2');
  assert.equal(resTopOnly.items[0]?.measuredMm, 0.2);

  // Explicit rule for J9 overrides auto-detected J9 without duplicating it, while J1 remains auto-checked
  const resBothA = evaluateMechanicalFit({
    pcb,
    heightZones: [bothSidesZone, topOnlyZone],
    connectorRules: [{ designator: 'J9', matingBox: { minX: 9, minY: 9, maxX: 11, maxY: 11 }, minClearanceMm: 0.15, layerId: 1 }],
  });
  const resBothB = evaluateMechanicalFit({
    pcb: makeSyntheticPcb([...pcb.deep.componentBodies].reverse(), [{ id: 'p_j9', designator: 'J9', xMm: 10, yMm: 10, layerId: 1, angle: 0 }]),
    heightZones: [topOnlyZone, bothSidesZone],
    connectorRules: [{ designator: 'J9', matingBox: { minX: 9, minY: 9, maxX: 11, maxY: 11 }, minClearanceMm: 0.15, layerId: 1 }],
  });
  assert.equal(resBothA.connectorsChecked, 2);
  assert.equal(resBothA.interferenceCount, 0);
  assert.equal(resBothA.heightViolations, 1);
  assert.equal(resBothA.items[0]?.designator, 'C1');
  assert.equal(resBothA.items[0]?.zoneId, 'Z_BOTH');
  assert.equal(JSON.stringify(resBothA), JSON.stringify(resBothB), 'Output must be strictly deterministic');
});

test('Real .epcb2-style THT header (COMPONENT.layerId=1 + worldPads.layerId=12) catches bottom-side interference, and pcb.boardOutlineBoxMm auto-triggers MECH_BOARD_EDGE_OVERHANG', async () => {
  // (a) Real .epcb2 THT header stores COMPONENT.layerId=1 while its worldPads have layerId=12
  const pcbThtHeader = makeSyntheticPcb([
    { designator: 'J_HDR', footprintTitle: 'HDR-TH_4P-P2.54-V-M', layerId: 1, box: { minX: 10, minY: 10, maxX: 20, maxY: 13 } },
    { designator: 'C_BOT', footprintTitle: 'C0603', layerId: 2, box: { minX: 12, minY: 10.5, maxX: 14, maxY: 12.0 } },
  ]);
  pcbThtHeader.deep.worldPads = [
    { designator: 'J_HDR', padNum: '1', layerId: 12, box: { minX: 11, minY: 11, maxX: 12.6, maxY: 12.6 } },
    { designator: 'J_HDR', padNum: '2', layerId: 12, box: { minX: 13.54, minY: 11, maxX: 15.14, maxY: 12.6 } },
    { designator: 'C_BOT', padNum: '1', layerId: 2, box: { minX: 12, minY: 10.5, maxX: 12.6, maxY: 12.0 } },
  ];

  const detectedTht = detectConnectorMatingZones(pcbThtHeader);
  assert.equal(detectedTht.find((r) => r.designator === 'J_HDR')?.layerId, 12);

  const thtInterRes = evaluateMechanicalFit({ pcb: pcbThtHeader });
  assert.equal(thtInterRes.status, 'FAIL');
  assert.equal(thtInterRes.passed, false);
  assert.equal(thtInterRes.interferenceCount, 1);
  assert.equal(thtInterRes.items[0]?.kind, 'connector_interference');
  assert.equal(thtInterRes.items[0]?.designator, 'J_HDR');
  assert.equal(thtInterRes.items[0]?.neighborDesignator, 'C_BOT');
  assert.equal(thtInterRes.items[0]?.layerId, 2);
  assert.ok(thtInterRes.findings.some((f) => f.code === 'MECH_CONNECTOR_INTERFERENCE' && f.location === 'J_HDR <-> C_BOT'));

  // (b) pcb.boardOutlineBoxMm triggers MECH_BOARD_EDGE_OVERHANG automatically without passing boardOutlineBox
  const pcbAutoOutline = makeSyntheticPcb([
    { designator: 'R_EDGE', footprintTitle: 'R0603', layerId: 1, box: { minX: 48.9, minY: 10, maxX: 50.5, maxY: 11 } },
    { designator: 'J1', footprintTitle: 'USB-C_SMD', layerId: 1, box: { minX: -1.0, minY: 15, maxX: 7.0, maxY: 22 } },
  ]);
  pcbAutoOutline.boardOutlineBoxMm = { minX: 0, minY: 0, maxX: 50, maxY: 30 };

  const autoOverhangRes = evaluateMechanicalFit({ pcb: pcbAutoOutline });
  assert.equal(autoOverhangRes.status, 'WARN');
  assert.equal(autoOverhangRes.passed, true);
  assert.equal(autoOverhangRes.items.length, 1);
  assert.equal(autoOverhangRes.items[0]?.kind, 'board_edge_overhang');
  assert.equal(autoOverhangRes.items[0]?.designator, 'R_EDGE');
  assert.equal(autoOverhangRes.items[0]?.measuredMm, 0.5);
  assert.equal(autoOverhangRes.findings[0]?.code, 'MECH_BOARD_EDGE_OVERHANG');

  // Verify real .epcb2 parser populates boardOutlineBoxMm and promotes THT header J2 to layerId=12
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const realPcb = parseEpcb2Geometry(await readFile(epcb2Path, 'utf8'));
  assert.ok(realPcb.boardOutlineBoxMm, 'Expected parseEpcb2Geometry to populate boardOutlineBoxMm');
  assert.equal(realPcb.boardOutlineBoxMm.minX, 0);
  assert.equal(realPcb.boardOutlineBoxMm.minY, 0);
  assert.equal(realPcb.boardOutlineBoxMm.maxX, realPcb.boardOutlineMm!.widthMm);
  assert.equal(realPcb.boardOutlineBoxMm.maxY, realPcb.boardOutlineMm!.heightMm);
  const realZones = detectConnectorMatingZones(realPcb);
  assert.equal(realZones.find((r) => r.designator === 'J2')?.layerId, 12);
});
