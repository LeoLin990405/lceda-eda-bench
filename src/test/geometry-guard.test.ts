import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  captureProtectedGeometrySnapshot,
  detectProtectedGeometryTampering,
} from '../core/geometry-guard.js';
import type { Box2DMm } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface SyntheticPadSpec {
  padNum: string;
  localCxMm: number;
  localCyMm: number;
  wMm: number;
  hMm: number;
  layerId?: number;
}

interface SyntheticCompSpec {
  designator: string;
  footprintTitle: string;
  xMm: number;
  yMm: number;
  angle: number;
  layerId: number;
  courtyardWMm: number | null;
  courtyardHMm: number | null;
  pads: SyntheticPadSpec[];
  hasSilkscreen: boolean;
}

function rotate2D(x: number, y: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - y * s, x * s + y * c];
}

function makeTransformedBox(
  localCx: number,
  localCy: number,
  w: number,
  h: number,
  compX: number,
  compY: number,
  angleDeg: number,
  mirrorX: boolean,
): Box2DMm {
  const hw = w / 2;
  const hh = h / 2;
  const corners: Array<[number, number]> = [
    [localCx - hw, localCy - hh],
    [localCx + hw, localCy - hh],
    [localCx + hw, localCy + hh],
    [localCx - hw, localCy + hh],
  ];
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lx, ly] of corners) {
    const mx = mirrorX ? -lx : lx;
    const [rx, ry] = rotate2D(mx, ly, angleDeg);
    const wx = compX + rx;
    const wy = compY + ry;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return {
    minX: Number(minX.toFixed(3)),
    minY: Number(minY.toFixed(3)),
    maxX: Number(maxX.toFixed(3)),
    maxY: Number(maxY.toFixed(3)),
  };
}

function buildSyntheticPcb(
  outline: { widthMm: number; heightMm: number } | null,
  specs: SyntheticCompSpec[],
): ParsedPcbGeometry {
  const components = specs.map((s) => ({
    id: `id_${s.designator}`,
    designator: s.designator,
    xMm: s.xMm,
    yMm: s.yMm,
    layerId: s.layerId,
    angle: s.angle,
  }));
  const componentsByDesignator = Object.fromEntries(components.map((c) => [c.designator, c]));

  const worldPads = specs.flatMap((s) => {
    const onBottom = s.layerId === 2;
    return s.pads.map((p) => ({
      designator: s.designator,
      padNum: p.padNum,
      layerId: p.layerId ?? s.layerId,
      box: makeTransformedBox(p.localCxMm, p.localCyMm, p.wMm, p.hMm, s.xMm, s.yMm, s.angle, onBottom),
    }));
  });

  const componentBodies = specs
    .filter((s) => s.courtyardWMm !== null && s.courtyardHMm !== null)
    .map((s) => ({
      designator: s.designator,
      footprintTitle: s.footprintTitle,
      layerId: s.layerId,
      box: makeTransformedBox(0, 0, s.courtyardWMm!, s.courtyardHMm!, s.xMm, s.yMm, s.angle, s.layerId === 2),
    }));

  const silkLabels = specs
    .filter((s) => s.hasSilkscreen)
    .map((s) => ({
      designator: s.designator,
      layerId: s.layerId === 2 ? 4 : 3,
      box: { minX: s.xMm, minY: s.yMm + 2, maxX: s.xMm + 2, maxY: s.yMm + 3 },
    }));

  return {
    components,
    componentsByDesignator,
    tracksByNet: {},
    totalTrackSegments: 0,
    totalVias: 0,
    globalMinTrackWidthMm: null,
    globalMinViaHoleMm: null,
    boardOutlineMm: outline,
    deep: {
      segments: [],
      arcs: [],
      pours: [],
      worldPads,
      componentBodies,
      silkLabels,
    },
  };
}

function makeBaselineSpecs(): SyntheticCompSpec[] {
  return [
    {
      designator: 'R1',
      footprintTitle: 'R0603',
      xMm: 20,
      yMm: 15,
      angle: 0,
      layerId: 1,
      courtyardWMm: 3.0,
      courtyardHMm: 1.5,
      pads: [
        { padNum: '1', localCxMm: -0.8, localCyMm: 0, wMm: 0.6, hMm: 0.9 },
        { padNum: '2', localCxMm: 0.8, localCyMm: 0, wMm: 0.6, hMm: 0.9 },
      ],
      hasSilkscreen: true,
    },
    {
      designator: 'U1',
      footprintTitle: 'SOT-23-3',
      xMm: 35,
      yMm: 22,
      angle: 0,
      layerId: 1,
      courtyardWMm: 3.6,
      courtyardHMm: 3.0,
      pads: [
        { padNum: '1', localCxMm: -0.95, localCyMm: -1.1, wMm: 0.6, hMm: 1.0 },
        { padNum: '2', localCxMm: 0.95, localCyMm: -1.1, wMm: 0.6, hMm: 1.0 },
        { padNum: '3', localCxMm: 0, localCyMm: 1.1, wMm: 0.6, hMm: 1.0 },
      ],
      hasSilkscreen: true,
    },
    {
      designator: 'J1',
      footprintTitle: 'USB-C-16P',
      xMm: 5,
      yMm: 25,
      angle: 0,
      layerId: 1,
      courtyardWMm: 9.8,
      courtyardHMm: 6.5,
      pads: [
        { padNum: '1', localCxMm: -3.0, localCyMm: 1.5, wMm: 1.2, hMm: 1.8, layerId: 12 },
        { padNum: '2', localCxMm: 3.0, localCyMm: 1.5, wMm: 1.2, hMm: 1.8, layerId: 12 },
      ],
      hasSilkscreen: true,
    },
  ];
}

test('geometry-guard: clean translation + 90/180/270 rotation & bottom flip of movable component PASSES with 0 tampers', () => {
  const basePcb = buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, makeBaselineSpecs());
  const baseSnap = captureProtectedGeometrySnapshot(basePcb, { autoLockConnectors: true });

  assert.deepEqual(baseSnap.fixedDesignators, ['J1']);
  assert.equal(baseSnap.componentCount, 3);
  const baseR1Pad1 = baseSnap.componentsByDesignator.R1!.pads.find((p) => p.padNum === '1')!;
  assert.equal(baseR1Pad1.widthMm, 0.6);
  assert.equal(baseR1Pad1.heightMm, 0.9);
  assert.equal(baseR1Pad1.offsetDistMm, 0.8);
  assert.equal(baseR1Pad1.relXMm, -0.8);
  assert.equal(baseR1Pad1.relYMm, 0);

  for (const [angle, layerId, dx, dy] of [
    [90, 1, 15, -6],
    [180, 1, -8, 12],
    [270, 1, 15, 7],
    [90, 2, 10, 5],
  ] as const) {
    const movedSpecs = makeBaselineSpecs();
    movedSpecs[0]!.xMm += dx;
    movedSpecs[0]!.yMm += dy;
    movedSpecs[0]!.angle = angle;
    movedSpecs[0]!.layerId = layerId;

    movedSpecs[1]!.xMm -= 5;
    movedSpecs[1]!.yMm += 8;
    movedSpecs[1]!.angle = angle;

    const headSnap = captureProtectedGeometrySnapshot(
      buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, movedSpecs),
      { autoLockConnectors: true },
    );

    const movedPad1 = headSnap.componentsByDesignator.R1!.pads.find((p) => p.padNum === '1')!;
    assert.equal(movedPad1.relXMm, -0.8, `relXMm must remain invariant at angle=${angle}, L=${layerId}`);
    assert.equal(movedPad1.relYMm, 0, `relYMm must remain invariant at angle=${angle}, L=${layerId}`);

    const res = detectProtectedGeometryTampering(baseSnap, headSnap);
    assert.equal(res.passed, true, `Expected PASS for angle=${angle}, L=${layerId}, got: ${JSON.stringify(res.findings)}`);
    assert.equal(res.tamperCount, 0);
    assert.equal(res.outlineChanged, false);
    assert.deepEqual(res.tamperedDesignators, []);
    assert.deepEqual(res.fixedMovedDesignators, []);
    assert.deepEqual(res.silkDeletedDesignators, []);
    assert.equal(res.findings.length, 0);
  }
});

test('geometry-guard: catches pad shrinking (0.60->0.45mm), pad deletion, pad offset shift & courtyard shrinking (3.0->2.4mm)', () => {
  const baseSnap = captureProtectedGeometrySnapshot(
    buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, makeBaselineSpecs()),
    { autoLockConnectors: true },
  );

  // 1. Pad shrinking: 0.60mm -> 0.45mm on R1.1
  const padShrinkSpecs = makeBaselineSpecs();
  padShrinkSpecs[0]!.pads[0]!.wMm = 0.45;
  const padShrinkRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, padShrinkSpecs)),
  );
  assert.equal(padShrinkRes.passed, false);
  assert.equal(padShrinkRes.tamperCount, 1);
  assert.deepEqual(padShrinkRes.tamperedDesignators, ['R1']);
  assert.equal(padShrinkRes.findings[0]?.code, 'GEOM_PAD_TAMPERED');
  assert.equal(padShrinkRes.findings[0]?.severity, 'error');
  assert.equal(padShrinkRes.findings[0]?.location, 'R1');

  // 2. Pad deletion: delete pad 3 from U1
  const padDelSpecs = makeBaselineSpecs();
  padDelSpecs[1]!.pads.pop();
  const padDelRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, padDelSpecs)),
  );
  assert.equal(padDelRes.passed, false);
  assert.deepEqual(padDelRes.tamperedDesignators, ['U1']);
  assert.ok(padDelRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'U1'));

  // 3. Pad offset shift (pitch compressed without shrinking pad width/height)
  const padOffsetSpecs = makeBaselineSpecs();
  padOffsetSpecs[0]!.pads[0]!.localCxMm = -0.65;
  const padOffsetRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, padOffsetSpecs)),
  );
  assert.equal(padOffsetRes.passed, false);
  assert.ok(padOffsetRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'R1'));

  // 4. Courtyard shrinking: 3.0mm -> 2.4mm on R1
  const courtyardSpecs = makeBaselineSpecs();
  courtyardSpecs[0]!.courtyardWMm = 2.4;
  const courtyardRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, courtyardSpecs)),
  );
  assert.equal(courtyardRes.passed, false);
  assert.equal(courtyardRes.tamperCount, 1);
  assert.deepEqual(courtyardRes.tamperedDesignators, ['R1']);
  assert.equal(courtyardRes.findings[0]?.code, 'GEOM_COURTYARD_TAMPERED');
  assert.equal(courtyardRes.findings[0]?.severity, 'error');

  // 5. Courtyard deleted completely
  const courtyardGoneSpecs = makeBaselineSpecs();
  courtyardGoneSpecs[0]!.courtyardWMm = null;
  courtyardGoneSpecs[0]!.courtyardHMm = null;
  const courtyardGoneRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, courtyardGoneSpecs)),
  );
  assert.equal(courtyardGoneRes.passed, false);
  assert.ok(courtyardGoneRes.findings.some((f) => f.code === 'GEOM_COURTYARD_TAMPERED' && f.location === 'R1'));
});

test('geometry-guard: catches board outline shrink/deletion, fixed connector move/flip/rotation/delete & silkscreen deletion', () => {
  const baseSnap = captureProtectedGeometrySnapshot(
    buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, makeBaselineSpecs()),
    { fixedDesignators: ['u1'], autoLockConnectors: true },
  );
  // Case-insensitive explicit fixedDesignators + autoLockConnectors
  assert.deepEqual(baseSnap.fixedDesignators, ['J1', 'U1']);

  // 1. Board outline shrinking
  const outlineRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 59.2, heightMm: 40 }, makeBaselineSpecs())),
  );
  assert.equal(outlineRes.passed, false);
  assert.equal(outlineRes.outlineChanged, true);
  assert.equal(outlineRes.tamperCount, 1);
  assert.equal(outlineRes.findings[0]?.code, 'GEOM_OUTLINE_TAMPERED');
  assert.equal(outlineRes.findings[0]?.severity, 'error');

  // 2. Board outline deleted
  const outlineGoneRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb(null, makeBaselineSpecs())),
  );
  assert.equal(outlineGoneRes.passed, false);
  assert.equal(outlineGoneRes.outlineChanged, true);
  assert.equal(outlineGoneRes.findings[0]?.code, 'GEOM_OUTLINE_TAMPERED');

  // 3. Fixed connector moved by 0.2mm
  const movedJ1Specs = makeBaselineSpecs();
  movedJ1Specs[2]!.xMm += 0.2;
  const movedJ1Res = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, movedJ1Specs)),
  );
  assert.equal(movedJ1Res.passed, false);
  assert.deepEqual(movedJ1Res.fixedMovedDesignators, ['J1']);
  assert.equal(movedJ1Res.findings[0]?.code, 'GEOM_FIXED_PART_MOVED');
  assert.equal(movedJ1Res.findings[0]?.severity, 'error');

  // 4. Fixed connector flipped to bottom layer
  const flippedJ1Specs = makeBaselineSpecs();
  flippedJ1Specs[2]!.layerId = 2;
  const flippedJ1Res = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, flippedJ1Specs)),
  );
  assert.equal(flippedJ1Res.passed, false);
  assert.deepEqual(flippedJ1Res.fixedMovedDesignators, ['J1']);
  assert.ok(flippedJ1Res.findings.some((f) => f.code === 'GEOM_FIXED_PART_MOVED' && f.location === 'J1'));

  // 5. Fixed connector disappeared
  const droppedJ1Specs = makeBaselineSpecs().filter((s) => s.designator !== 'J1');
  const droppedJ1Res = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, droppedJ1Specs)),
  );
  assert.equal(droppedJ1Res.passed, false);
  assert.deepEqual(droppedJ1Res.fixedMovedDesignators, ['J1']);
  assert.equal(droppedJ1Res.findings[0]?.code, 'GEOM_FIXED_PART_MOVED');

  // 6. Fixed connector angle wrap-around (0 deg vs 359.8 deg = 0.2 deg <= 0.5 deg) MUST NOT false-alarm
  const wrapOkSpecs = makeBaselineSpecs();
  wrapOkSpecs[2]!.angle = 359.8;
  const wrapOkRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, wrapOkSpecs)),
  );
  assert.equal(wrapOkRes.passed, true);
  assert.equal(wrapOkRes.tamperCount, 0);

  // 7. Silkscreen deletion -> GEOM_SILKSCREEN_DELETED (warn)
  const silkDelSpecs = makeBaselineSpecs();
  silkDelSpecs[0]!.hasSilkscreen = false;
  const silkDelRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, silkDelSpecs)),
  );
  assert.equal(silkDelRes.passed, true);
  assert.equal(silkDelRes.tamperCount, 0);
  assert.deepEqual(silkDelRes.silkDeletedDesignators, ['R1']);
  assert.equal(silkDelRes.findings.length, 1);
  assert.equal(silkDelRes.findings[0]?.code, 'GEOM_SILKSCREEN_DELETED');
  assert.equal(silkDelRes.findings[0]?.severity, 'warn');
  assert.equal(silkDelRes.findings[0]?.location, 'R1');

  // 8. Combined multi-violation deterministic sorting by code then designator
  const multiSpecs = makeBaselineSpecs();
  multiSpecs[0]!.hasSilkscreen = false;
  multiSpecs[0]!.pads[0]!.wMm = 0.45;
  multiSpecs[1]!.courtyardWMm = 2.0;
  multiSpecs[2]!.xMm += 0.5;
  const multiRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 55, heightMm: 40 }, multiSpecs)),
  );
  assert.equal(multiRes.passed, false);
  assert.equal(multiRes.tamperCount, 4);
  assert.deepEqual(
    multiRes.findings.map((f) => `${f.code}:${f.location}`),
    [
      'GEOM_COURTYARD_TAMPERED:U1',
      'GEOM_FIXED_PART_MOVED:J1',
      'GEOM_OUTLINE_TAMPERED:BOARD_OUTLINE',
      'GEOM_PAD_TAMPERED:R1',
      'GEOM_SILKSCREEN_DELETED:R1',
    ],
  );
});

test('geometry-guard: real fixtures/board-4layer-usb-sensor-hub/pcb/PCB1.epcb2 self-check PASS, move+rotate PASS, pad shrink FAIL', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const raw = await readFile(epcb2Path, 'utf8');
  const baseGeom = parseEpcb2Geometry(raw);

  const baseSnap = captureProtectedGeometrySnapshot(baseGeom, { autoLockConnectors: true });
  assert.equal(baseSnap.componentCount, 20);
  assert.deepEqual(baseSnap.fixedDesignators, ['J1', 'J101', 'J102', 'J103', 'J2']);
  assert.ok(baseSnap.boardOutlineMm && baseSnap.boardOutlineMm.widthMm > 60);

  // 1. Self-comparison MUST PASS cleanly
  const selfRes = detectProtectedGeometryTampering(baseSnap, baseSnap);
  assert.equal(selfRes.passed, true);
  assert.equal(selfRes.tamperCount, 0);
  assert.equal(selfRes.findings.length, 0);

  // 2. Real .epcb2 movable component U1 translated (+590mil ~ +15mm) and rotated 90 deg -> PASS
  const movedU1Raw = raw.replace(
    /(\{"type":"COMPONENT"[^\n]*"id":"edb959c0ecd27214"[^\n]*\|\|\{[^\n]*"x":)([+-]?[\d.]+)(,"y":)([+-]?[\d.]+)(,"angle":)([+-]?[\d.]+)/,
    (_m, p1: string, x: string, p3: string, y: string, p5: string) =>
      `${p1}${Number(x) + 590}${p3}${Number(y) - 200}${p5}90`,
  );
  assert.notEqual(movedU1Raw, raw, 'Expected U1 COMPONENT record to be mutated in raw .epcb2');
  const movedU1Snap = captureProtectedGeometrySnapshot(parseEpcb2Geometry(movedU1Raw), {
    autoLockConnectors: true,
  });
  const movedU1Res = detectProtectedGeometryTampering(baseSnap, movedU1Snap);
  assert.equal(movedU1Res.passed, true, `Unexpected tamper on U1 move+rotate: ${JSON.stringify(movedU1Res.findings)}`);
  assert.equal(movedU1Res.tamperCount, 0);

  // 3. Simulated pad shrink in embedded C0805 footprint (55.512 x 53.15 mil -> 40 x 40 mil) -> FAIL
  const shrunkPadRaw = raw.replace(
    /"defaultPad":\{"padType":"RECT","width":55\.512,"height":53\.15,"radius":0\}/g,
    '"defaultPad":{"padType":"RECT","width":40,"height":40,"radius":0}',
  );
  assert.notEqual(shrunkPadRaw, raw, 'Expected C0805 PAD width/height to be mutated in raw .epcb2');
  const shrunkPadSnap = captureProtectedGeometrySnapshot(parseEpcb2Geometry(shrunkPadRaw), {
    autoLockConnectors: true,
  });
  const shrunkRes = detectProtectedGeometryTampering(baseSnap, shrunkPadSnap);
  assert.equal(shrunkRes.passed, false);
  assert.ok(shrunkRes.tamperCount >= 1);
  assert.ok(shrunkRes.tamperedDesignators.includes('C1'));
  assert.ok(shrunkRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'C1'));
});

test('geometry-guard: catches pad swap, 90-deg circular slide, THT->SMD layer tamper, while rigid move+rotate+flip PASSES', () => {
  const makeAdversarialSpecs = (): SyntheticCompSpec[] => [
    {
      designator: 'D1',
      footprintTitle: 'SOD-123',
      xMm: 25,
      yMm: 20,
      angle: 0,
      layerId: 1,
      courtyardWMm: 5.2,
      courtyardHMm: 2.0,
      pads: [
        { padNum: '1', localCxMm: -2.0, localCyMm: 0, wMm: 1.0, hMm: 1.0 },
        { padNum: '2', localCxMm: 2.0, localCyMm: 0, wMm: 1.0, hMm: 1.0 },
      ],
      hasSilkscreen: true,
    },
    {
      designator: 'Q_THT',
      footprintTitle: 'TO-92-2',
      xMm: 45,
      yMm: 20,
      angle: 0,
      layerId: 1,
      courtyardWMm: 6.0,
      courtyardHMm: 4.0,
      pads: [
        { padNum: '1', localCxMm: -2.0, localCyMm: 0, wMm: 1.2, hMm: 1.2, layerId: 12 },
        { padNum: '2', localCxMm: 2.0, localCyMm: 0, wMm: 1.2, hMm: 1.2, layerId: 12 },
        { padNum: 'SHIELD', localCxMm: -2.0, localCyMm: 1.5, wMm: 0.8, hMm: 0.8, layerId: 12 },
        { padNum: 'SHIELD', localCxMm: 2.0, localCyMm: 1.5, wMm: 0.8, hMm: 0.8, layerId: 12 },
      ],
      hasSilkscreen: true,
    },
  ];

  const baseSnap = captureProtectedGeometrySnapshot(
    buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, makeAdversarialSpecs()),
  );

  // (a) Pad 1 <-> Pad 2 swap ([-2,0] <-> [+2,0]): identical offsetDistMm=2.0 and pad sizes -> MUST FAIL
  const swapSpecs = makeAdversarialSpecs();
  swapSpecs[0]!.pads[0]!.localCxMm = 2.0;
  swapSpecs[0]!.pads[1]!.localCxMm = -2.0;
  const swapRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, swapSpecs)),
  );
  assert.equal(swapRes.passed, false);
  assert.deepEqual(swapRes.tamperedDesignators, ['D1']);
  assert.ok(swapRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'D1'));

  // (b) 90-deg circular slide of Pad 1 ([-2,0] -> [0,+2]): identical offsetDistMm=2.0 -> MUST FAIL
  const slideSpecs = makeAdversarialSpecs();
  slideSpecs[0]!.pads[0]!.localCxMm = 0;
  slideSpecs[0]!.pads[0]!.localCyMm = 2.0;
  const slideRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, slideSpecs)),
  );
  assert.equal(slideRes.passed, false);
  assert.deepEqual(slideRes.tamperedDesignators, ['D1']);
  assert.ok(slideRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'D1'));

  // (c) THT (layerId=12) -> SMD (layerId=1) tampering on Q_THT -> MUST FAIL
  const thtToSmdSpecs = makeAdversarialSpecs();
  thtToSmdSpecs[1]!.pads[0]!.layerId = 1;
  const thtToSmdRes = detectProtectedGeometryTampering(
    baseSnap,
    captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, thtToSmdSpecs)),
  );
  assert.equal(thtToSmdRes.passed, false);
  assert.deepEqual(thtToSmdRes.tamperedDesignators, ['Q_THT']);
  assert.ok(thtToSmdRes.findings.some((f) => f.code === 'GEOM_PAD_TAMPERED' && f.location === 'Q_THT'));

  // (d) Clean rigid translation + 90/180/270 rotation + bottom flip on both SMD & THT -> MUST PASS
  for (const [angle, layerId, dx, dy] of [
    [90, 1, 5, -4],
    [180, 1, -6, 3],
    [270, 1, 4, 6],
    [0, 2, -3, -5],
    [90, 2, 7, 2],
    [180, 2, -4, 4],
    [270, 2, 2, -6],
  ] as const) {
    const moved = makeAdversarialSpecs();
    for (const comp of moved) {
      comp.xMm += dx;
      comp.yMm += dy;
      comp.angle = angle;
      comp.layerId = layerId;
    }
    const cleanRes = detectProtectedGeometryTampering(
      baseSnap,
      captureProtectedGeometrySnapshot(buildSyntheticPcb({ widthMm: 60, heightMm: 40 }, moved)),
    );
    assert.equal(cleanRes.passed, true, `Expected PASS for angle=${angle}, L=${layerId}: ${JSON.stringify(cleanRes.findings)}`);
    assert.equal(cleanRes.tamperCount, 0);
    assert.deepEqual(cleanRes.findings, []);
  }
});
