import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildActivePowerChainDeck } from '../core/active-spice.js';
import { solveNetEffectiveDcResistanceOhm } from '../core/pcb-copper-graph.js';
import type { CopperSegmentMm, PcbCopperPour, WorldPadMm } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry, type PcbNetRoutingStats, type PcbViaMm } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary } from '../core/pcb-stackup.js';
import {
  computeCopperSegmentParasitics,
  evaluatePostRoutePowerDrop,
  evaluateReturnPathContinuity,
  extractNetTraceParasitics,
  injectParasiticsIntoActivePowerDeck,
  traceGroundReturnPath,
} from '../core/post-layout-parasitics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeSyntheticPcb(opts: {
  segments?: CopperSegmentMm[];
  pours?: PcbCopperPour[];
  worldPads?: WorldPadMm[];
  viasByNet?: Record<string, number>;
  vias?: PcbViaMm[];
}): ParsedPcbGeometry {
  const segments = opts.segments ?? [];
  const pours = opts.pours ?? [];
  const worldPads = opts.worldPads ?? [];
  const viasByNet = opts.viasByNet ?? {};
  const tracksByNet: Record<string, PcbNetRoutingStats> = {};
  for (const s of segments) {
    const len = Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm);
    const cur = tracksByNet[s.netName] ?? {
      netName: s.netName,
      segmentCount: 0,
      minWidthMm: Infinity,
      maxWidthMm: 0,
      totalLengthMm: 0,
      layersUsed: [],
      viaCount: viasByNet[s.netName] ?? 0,
      minViaHoleMm: null,
    };
    cur.segmentCount += 1;
    cur.minWidthMm = Math.min(cur.minWidthMm, s.widthMm);
    cur.maxWidthMm = Math.max(cur.maxWidthMm, s.widthMm);
    cur.totalLengthMm = Number((cur.totalLengthMm + len).toFixed(3));
    if (!cur.layersUsed.includes(s.layerId)) cur.layersUsed.push(s.layerId);
    tracksByNet[s.netName] = cur;
  }
  for (const [net, vc] of Object.entries(viasByNet)) {
    if (!tracksByNet[net]) {
      tracksByNet[net] = {
        netName: net,
        segmentCount: 0,
        minWidthMm: 0,
        maxWidthMm: 0,
        totalLengthMm: 0,
        layersUsed: [1, 2],
        viaCount: vc,
        minViaHoleMm: 0.3,
      };
    }
  }
  return {
    components: [],
    componentsByDesignator: {},
    tracksByNet,
    totalTrackSegments: segments.length,
    totalVias: Object.values(viasByNet).reduce((a, b) => a + b, 0),
    globalMinTrackWidthMm: segments.length > 0 ? Math.min(...segments.map((s) => s.widthMm)) : null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 50, heightMm: 40 },
    ...(opts.vias ? { vias: opts.vias } : {}),
    deep: {
      segments,
      arcs: [],
      pours,
      worldPads,
      componentBodies: [],
      silkLabels: [],
    },
  };
}

function makePad(designator: string, padNum: string, layerId: number, cx: number, cy: number, half = 0.4): WorldPadMm {
  return {
    designator,
    padNum,
    layerId,
    box: { minX: cx - half, minY: cy - half, maxX: cx + half, maxY: cy + half },
  };
}

test('computeCopperSegmentParasitics: exact R & Rosa L formulas (1oz vs 0.5oz, 25C vs 85C, short wide stub, monotonic)', () => {
  // Exact 1oz @ 25C reference: L=10mm, W=0.5mm
  const p1oz25 = computeCopperSegmentParasitics({ lengthMm: 10, widthMm: 0.5, copperOz: 1, tempC: 25 });
  const rho25 = 1.68e-8 * (1 + 0.00393 * (25 - 20));
  const expectedR1oz25 = (rho25 * 10e-3) / (0.5e-3 * 35e-6);
  const expectedL1oz = 0.2 * 10 * (Math.log((2 * 10) / (0.5 + 0.035)) + 0.5);
  assert.ok(Math.abs(p1oz25.resistanceOhm - expectedR1oz25) < 1e-12, `R mismatch: ${p1oz25.resistanceOhm} vs ${expectedR1oz25}`);
  assert.ok(Math.abs(p1oz25.inductanceNh - expectedL1oz) < 1e-12, `L mismatch: ${p1oz25.inductanceNh} vs ${expectedL1oz}`);

  // 0.5oz has exactly 2x DC resistance of 1oz, and slightly higher self-inductance (smaller W+t)
  const pHalfOz25 = computeCopperSegmentParasitics({ lengthMm: 10, widthMm: 0.5, copperOz: 0.5, tempC: 25 });
  assert.ok(Math.abs(pHalfOz25.resistanceOhm / p1oz25.resistanceOhm - 2) < 1e-12);
  assert.ok(pHalfOz25.inductanceNh > p1oz25.inductanceNh);

  // 85C vs 25C temperature coefficient check
  const p1oz85 = computeCopperSegmentParasitics({ lengthMm: 10, widthMm: 0.5, copperOz: 1, tempC: 85 });
  const expectedTempRatio = (1 + 0.00393 * (85 - 20)) / (1 + 0.00393 * (25 - 20));
  assert.ok(Math.abs(p1oz85.resistanceOhm / p1oz25.resistanceOhm - expectedTempRatio) < 1e-12);
  assert.equal(p1oz85.inductanceNh, p1oz25.inductanceNh);

  // Short wide stub must never go negative in Rosa inductance
  const stub = computeCopperSegmentParasitics({ lengthMm: 0.2, widthMm: 2.5, copperOz: 1, tempC: 25 });
  assert.ok(stub.resistanceOhm > 0);
  assert.equal(stub.inductanceNh, 0);

  // Degenerate zero/negative length
  assert.deepEqual(computeCopperSegmentParasitics({ lengthMm: 0, widthMm: 0.5 }), { resistanceOhm: 0, inductanceNh: 0 });
  assert.deepEqual(computeCopperSegmentParasitics({ lengthMm: -5, widthMm: 0.5 }), { resistanceOhm: 0, inductanceNh: 0 });

  // Monotonic in length
  const lengths = [0.2, 1, 5, 10, 25, 60];
  let prevR = -1;
  let prevL = -1;
  for (const len of lengths) {
    const cur = computeCopperSegmentParasitics({ lengthMm: len, widthMm: 0.4, copperOz: 1, tempC: 25 });
    assert.ok(cur.resistanceOhm > prevR, `Expected R monotonic at ${len}mm`);
    assert.ok(cur.inductanceNh >= prevL, `Expected L non-decreasing at ${len}mm`);
    prevR = cur.resistanceOhm;
    prevL = cur.inductanceNh;
  }
});

test('extractNetTraceParasitics: outer vs inner copper layers and via impedance accumulation', () => {
  const pcb = makeSyntheticPcb({
    segments: [
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.5 },
      { netName: 'VDD_INNER', layerId: 15, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.5 },
    ],
    viasByNet: { VDD_3V3: 4, VDD_INNER: 0 },
  });
  const res = extractNetTraceParasitics(pcb, { tempC: 25 });
  const outer = res.VDD_3V3!;
  const inner = res.VDD_INNER!;
  assert.equal(outer.copperThicknessUm, 35);
  assert.equal(inner.copperThicknessUm, 17.5);
  assert.equal(outer.viaCount, 4);

  const outerSeg = computeCopperSegmentParasitics({ lengthMm: 10, widthMm: 0.5, copperOz: 1, tempC: 25 });
  assert.ok(Math.abs(outer.seriesResistanceOhm - (outerSeg.resistanceOhm + 4 * 0.0005)) < 1e-5);
  assert.ok(Math.abs(outer.seriesInductanceNh - (outerSeg.inductanceNh + 4 * 0.8)) < 1e-2);
  assert.ok(inner.seriesResistanceOhm > outer.seriesResistanceOhm, '0.5oz inner trace should have higher R than 1oz outer');
});

test('evaluatePostRoutePowerDrop: SKIPPED, PASS, WARN (IR drop), FAIL (IR drop), and WARN (loop inductance)', () => {
  // 1. SKIPPED without PCB
  const skipped = evaluatePostRoutePowerDrop({ pcb: null });
  assert.equal(skipped.status, 'SKIPPED');
  assert.equal(skipped.passed, true);
  assert.deepEqual(skipped.powerDropChecks, []);

  // 2. Clean wide short trace -> PASS
  const cleanPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 12, y2Mm: 0, widthMm: 1.2 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 2, x2Mm: 12, y2Mm: 2, widthMm: 1.5 },
    ],
  });
  const passRes = evaluatePostRoutePowerDrop({ pcb: cleanPcb, defaultLoadCurrentA: 0.5 });
  assert.equal(passRes.status, 'PASS');
  assert.equal(passRes.passed, true);
  assert.equal(passRes.powerDropChecks.length, 1);
  assert.equal(passRes.powerDropChecks[0]!.powerNet, 'VDD_3V3');
  assert.equal(passRes.powerDropChecks[0]!.returnNet, 'GND');
  assert.equal(passRes.powerDropChecks[0]!.railVoltageV, 3.3);
  assert.ok(passRes.powerDropChecks[0]!.irDropMv < 20);
  assert.equal(passRes.findings.length, 0);

  // 3. Medium-thin long trace -> WARN (50mV < irDropMv <= 150mV, irDropPct <= 3% on 5V rail)
  // 50mm x 0.25mm @ 1oz => R_pwr ~ 0.098 Ohm, + GND 30mm x 0.3mm ~ 0.049 Ohm => R_loop ~ 0.147 Ohm
  // @ 0.5A => IR drop ~ 73.4mV (1.47% of 5V) -> WARN!
  const warnPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 50, y2Mm: 0, widthMm: 0.25 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 5, x2Mm: 30, y2Mm: 5, widthMm: 0.3 },
    ],
  });
  const warnRes = evaluatePostRoutePowerDrop({ pcb: warnPcb, defaultLoadCurrentA: 0.5 });
  assert.equal(warnRes.status, 'WARN');
  assert.equal(warnRes.passed, true);
  assert.equal(warnRes.powerDropChecks[0]!.status, 'WARN');
  assert.ok(warnRes.findings.some((f) => f.code === 'POST_LAYOUT_IR_DROP' && f.severity === 'warn'));

  // 4. Very thin long trace -> FAIL (irDropMv > 150mV and > 3% on 3.3V rail)
  // 60mm x 0.15mm => R_pwr ~ 0.196 Ohm, + GND 60mm x 0.15mm => R_loop ~ 0.392 Ohm
  // @ 0.5A => IR drop ~ 196mV (~5.94% of 3.3V) -> FAIL!
  const failPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 60, y2Mm: 0, widthMm: 0.15 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 5, x2Mm: 60, y2Mm: 5, widthMm: 0.15 },
    ],
  });
  const failRes = evaluatePostRoutePowerDrop({ pcb: failPcb, defaultLoadCurrentA: 0.5 });
  assert.equal(failRes.status, 'FAIL');
  assert.equal(failRes.passed, false);
  assert.equal(failRes.powerDropChecks[0]!.status, 'FAIL');
  assert.ok(failRes.findings.some((f) => f.code === 'POST_LAYOUT_IR_DROP' && f.severity === 'error'));

  // 5. High loop inductance (> 80nH) on a wide long rail with low IR drop -> POST_LAYOUT_LOOP_INDUCTANCE WARN
  // 50mm x 1.0mm => L ~ 51nH each => loop L ~ 102nH > 80nH, while R_loop ~ 0.049 Ohm => @0.2A IR=9.8mV (low IR!)
  const highLPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VIN_12V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 50, y2Mm: 0, widthMm: 1.0 },
      { netName: 'PGND', layerId: 1, x1Mm: 0, y1Mm: 10, x2Mm: 50, y2Mm: 10, widthMm: 1.0 },
    ],
  });
  const highLRes = evaluatePostRoutePowerDrop({ pcb: highLPcb, defaultLoadCurrentA: 0.2 });
  assert.equal(highLRes.status, 'WARN');
  assert.equal(highLRes.passed, true);
  assert.equal(highLRes.powerDropChecks[0]!.returnNet, 'PGND');
  assert.ok(highLRes.powerDropChecks[0]!.loopInductanceNh > 80);
  assert.ok(highLRes.findings.some((f) => f.code === 'POST_LAYOUT_LOOP_INDUCTANCE' && f.severity === 'warn'));
  assert.ok(!highLRes.findings.some((f) => f.code === 'POST_LAYOUT_IR_DROP'));
});

test('injectParasiticsIntoActivePowerDeck: injects R_pcb_trace + optional L_pcb_trace cleanly into NGspice deck', () => {
  const baseDeck = buildActivePowerChainDeck({
    title: 'Post-layout active power deck',
    vinVolts: 5.0,
    vinRippleVpp: 0.1,
    hasSchottky: true,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapF: 10e-6,
    loadCurrentMa: 250,
    loadStepMa: 150,
  });

  // With R and L
  const withRL = injectParasiticsIntoActivePowerDeck(baseDeck, 0.285, 24.5);
  assert.match(withRL, /^V_in vin 0 DC 5 /m);
  assert.match(withRL, /^R_pcb_trace vin vin_pcb_mid 0\.285$/m);
  assert.match(withRL, /^L_pcb_trace vin_pcb_mid vin_pcb 24\.5n$/m);
  assert.match(withRL, /^D_prot vin_pcb v_post_d D_SS34$/m);
  assert.match(withRL, /^print time v\(vin\) v\(v_post_d\) v\(vout\) i\(v_sense\)$/m);
  assert.match(withRL, /^\.end$/m);

  // With R only (bypass topology, no Schottky)
  const bypassDeck = buildActivePowerChainDeck({
    title: 'Bypass LDO deck',
    vinVolts: 5.0,
    vinRippleVpp: 0.05,
    hasSchottky: false,
    voutTargetVolts: 3.3,
    dropoutVolts: 0.3,
    outputCapF: 22e-6,
    loadCurrentMa: 300,
    loadStepMa: 100,
  });
  const withROnly = injectParasiticsIntoActivePowerDeck(bypassDeck, 0.12);
  assert.match(withROnly, /^R_pcb_trace vin vin_pcb 0\.12$/m);
  assert.doesNotMatch(withROnly, /L_pcb_trace/);
  assert.match(withROnly, /^R_bypass vin_pcb v_post_d 0\.001$/m);
});

test('PrimePCB Fig. 6 replication: full-copper 3D tracing catches hidden shorter bottom-pour layer hop (19.3mm vs 21.1mm top)', () => {
  // U1.1 is SMD on Top (L1) at (0, 0), J1.2 is THT (L12) at (19.3, 0).
  // Top-layer-only route detours (0,0)->(0,0.9)->(19.3,0.9)->(19.3,0) = exact 21.1mm.
  // Bottom copper pour (L2) spans [-2,-2]..[22,5], giving a direct 19.3mm path via the via at U1.1!
  const fig6Pcb = makeSyntheticPcb({
    worldPads: [
      makePad('U1', '1', 1, 0, 0),
      makePad('J1', '2', 12, 19.3, 0),
    ],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 0, y2Mm: 0.9, widthMm: 0.3 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0.9, x2Mm: 19.3, y2Mm: 0.9, widthMm: 0.3 },
      { netName: 'GND', layerId: 1, x1Mm: 19.3, y1Mm: 0.9, x2Mm: 19.3, y2Mm: 0, widthMm: 0.3 },
    ],
    pours: [
      {
        id: 'pour-bot-gnd',
        name: 'GND_BOT',
        netName: 'GND',
        layerId: 2,
        areaMm2: 168,
        hasPouredResult: true,
        polygonMm: [[-2, -2], [22, -2], [22, 5], [-2, 5]],
      },
    ],
    viasByNet: { GND: 1 },
  });

  const spec = {
    id: 'primepcb-fig6',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '2',
    requireSameLayer: true,
  };

  // With the via at U1.1: true shortest path is 19.3mm through Bottom pour with 1 layer transition!
  const fig6Trace = traceGroundReturnPath(fig6Pcb, spec, {
    viaLocations: [{ netName: 'GND', xMm: 0, yMm: 0, layers: [1, 2] }],
  });
  assert.equal(fig6Trace.connected, true);
  assert.equal(fig6Trace.shortestPathMm, 19.3);
  assert.equal(fig6Trace.layerTransitions, 1);
  assert.deepEqual(fig6Trace.layersTraversed, [1, 2]);
  assert.equal(fig6Trace.sameLayerContinuous, false);
  assert.equal(fig6Trace.passed, false);

  const fig6Eval = evaluateReturnPathContinuity(fig6Pcb, [spec], {
    viaLocations: [{ netName: 'GND', xMm: 0, yMm: 0, layers: [1, 2] }],
  });
  assert.equal(fig6Eval.status, 'FAIL');
  assert.equal(fig6Eval.passed, false);
  assert.ok(fig6Eval.findings.some((f) => f.code === 'RETURN_PATH_LAYER_HOP' && f.severity === 'error'));

  // Control: WITHOUT the via at U1.1, current CANNOT jump through FR4 dielectric, so it follows Top 21.1mm with 0 transitions
  const noViaTrace = traceGroundReturnPath(fig6Pcb, spec);
  assert.equal(noViaTrace.connected, true);
  assert.equal(noViaTrace.shortestPathMm, 21.1);
  assert.equal(noViaTrace.layerTransitions, 0);
  assert.deepEqual(noViaTrace.layersTraversed, [1]);
  assert.equal(noViaTrace.sameLayerContinuous, true);
  assert.equal(noViaTrace.passed, true);
});

test('traceGroundReturnPath & evaluateReturnPathContinuity: same-layer solid pour PASS, broken path DISCONNECTED, inferred via, maxLengthMm', () => {
  // 1. Same-layer solid pour -> 0 transitions PASS
  const solidPourPcb = makeSyntheticPcb({
    worldPads: [makePad('U2', '1', 1, 2, 2), makePad('J2', '1', 1, 14, 7)],
    pours: [
      {
        id: 'top-gnd',
        name: 'GND_TOP',
        netName: 'GND',
        layerId: 1,
        areaMm2: 400,
        hasPouredResult: true,
        polygonMm: [[0, 0], [20, 0], [20, 20], [0, 20]],
      },
    ],
  });
  const solidSpec = { id: 'solid-top', netName: 'GND', fromDesignator: 'U2', fromPin: '1', toDesignator: 'J2', toPin: '1' };
  const solidEval = evaluateReturnPathContinuity(solidPourPcb, [solidSpec]);
  assert.equal(solidEval.status, 'PASS');
  assert.equal(solidEval.passed, true);
  assert.equal(solidEval.traces[0]!.connected, true);
  assert.equal(solidEval.traces[0]!.shortestPathMm, 13); // 5-12-13 triangle
  assert.equal(solidEval.traces[0]!.layerTransitions, 0);
  assert.equal(solidEval.traces[0]!.sameLayerContinuous, true);

  // maxLengthMm violation -> RETURN_PATH_TOO_LONG
  const tooLongEval = evaluateReturnPathContinuity(solidPourPcb, [{ ...solidSpec, maxLengthMm: 10 }]);
  assert.equal(tooLongEval.status, 'FAIL');
  assert.equal(tooLongEval.passed, false);
  assert.ok(tooLongEval.findings.some((f) => f.code === 'RETURN_PATH_TOO_LONG' && f.severity === 'error'));

  // 2. Broken return path -> RETURN_PATH_DISCONNECTED FAIL
  const brokenPcb = makeSyntheticPcb({
    worldPads: [makePad('U3', '1', 1, 0, 0), makePad('J3', '1', 1, 15, 0)],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 6, y2Mm: 0, widthMm: 0.3 },
      { netName: 'GND', layerId: 1, x1Mm: 9, y1Mm: 0, x2Mm: 15, y2Mm: 0, widthMm: 0.3 },
    ],
  });
  const brokenEval = evaluateReturnPathContinuity(brokenPcb, [
    { id: 'broken-gnd', netName: 'GND', fromDesignator: 'U3', fromPin: '1', toDesignator: 'J3', toPin: '1' },
  ]);
  assert.equal(brokenEval.status, 'FAIL');
  assert.equal(brokenEval.passed, false);
  assert.equal(brokenEval.traces[0]!.connected, false);
  assert.ok(brokenEval.findings.some((f) => f.code === 'RETURN_PATH_DISCONNECTED' && f.severity === 'error'));

  // 3. BUG-R2-04 strict physical cross-layer connectivity: NO fabricated vias by default!
  const crossLayerNoViaPcb = makeSyntheticPcb({
    worldPads: [makePad('U4', '1', 1, 0, 0), makePad('J4', '1', 2, 10, 0)],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 5, y2Mm: 0, widthMm: 0.3 },
      { netName: 'GND', layerId: 2, x1Mm: 5, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.3 },
    ],
  });
  const crossSpec = { id: 'cross-layer-gnd', netName: 'GND', fromDesignator: 'U4', fromPin: '1', toDesignator: 'J4', toPin: '1' };
  const noViaEval = evaluateReturnPathContinuity(crossLayerNoViaPcb, [crossSpec]);
  assert.equal(noViaEval.status, 'FAIL');
  assert.equal(noViaEval.passed, false);
  assert.equal(noViaEval.traces[0]!.connected, false);
  assert.ok(noViaEval.findings.some((f) => f.code === 'RETURN_PATH_DISCONNECTED' && f.severity === 'error'));

  // With a real parsed pcb.vias entry at (5,0) -> CONNECTED across L1->L2 with verified_physical evidence
  const crossLayerWithRealViaPcb = makeSyntheticPcb({
    worldPads: [makePad('U4', '1', 1, 0, 0), makePad('J4', '1', 2, 10, 0)],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 5, y2Mm: 0, widthMm: 0.3 },
      { netName: 'GND', layerId: 2, x1Mm: 5, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.3 },
    ],
    vias: [{ netName: 'GND', xMm: 5, yMm: 0, holeMm: 0.3, outerMm: 0.6 }],
  });
  const viaTrace = traceGroundReturnPath(crossLayerWithRealViaPcb, crossSpec);
  assert.equal(viaTrace.connected, true);
  assert.equal(viaTrace.shortestPathMm, 10);
  assert.equal(viaTrace.layerTransitions, 1);
  assert.deepEqual(viaTrace.layersTraversed, [1, 2]);
  assert.equal(viaTrace.sameLayerContinuous, false);
  assert.equal(viaTrace.evidenceLevel, 'verified_physical');

  // Explicit opt-in allowInferredVias: true tags inferred_unverified (NEVER default)
  const optInTrace = traceGroundReturnPath(crossLayerNoViaPcb, crossSpec, { allowInferredVias: true });
  assert.equal(optInTrace.connected, true);
  assert.equal(optInTrace.layerTransitions, 1);
  assert.equal(optInTrace.evidenceLevel, 'inferred_unverified');

  // 4. BUG-R2-04 Codex exact 0.22mm air-gap repro: two 0.10mm traces separated by 0.22mm center-to-center (0.12mm air gap) MUST NOT bridge!
  const airGapPcb = makeSyntheticPcb({
    worldPads: [makePad('U5', '1', 1, 0, 0, 0.2), makePad('J5', '1', 1, 10, 0, 0.2)],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 5, y2Mm: 0, widthMm: 0.1 },
      { netName: 'GND', layerId: 1, x1Mm: 5.22, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.1 },
    ],
  });
  const airGapEval = evaluateReturnPathContinuity(airGapPcb, [
    { id: 'air-gap-022', netName: 'GND', fromDesignator: 'U5', fromPin: '1', toDesignator: 'J5', toPin: '1' },
  ]);
  assert.equal(airGapEval.status, 'FAIL');
  assert.equal(airGapEval.passed, false);
  assert.equal(airGapEval.traces[0]!.connected, false);
  assert.ok(airGapEval.findings.some((f) => f.code === 'RETURN_PATH_DISCONNECTED' && f.severity === 'error'));

  // Parallel 0.10mm traces offset by 0.22mm in Y (0.12mm air gap) also MUST NOT bridge
  const parallelGapPcb = makeSyntheticPcb({
    worldPads: [makePad('U6', '1', 1, 0, 0, 0.08), makePad('J6', '1', 1, 10, 0.22, 0.08)],
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.1 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 0.22, x2Mm: 10, y2Mm: 0.22, widthMm: 0.1 },
    ],
  });
  const parGapEval = evaluateReturnPathContinuity(parallelGapPcb, [
    { id: 'par-gap-022', netName: 'GND', fromDesignator: 'U6', fromPin: '1', toDesignator: 'J6', toPin: '1' },
  ]);
  assert.equal(parGapEval.status, 'FAIL');
  assert.equal(parGapEval.traces[0]!.connected, false);
  assert.ok(parGapEval.findings.some((f) => f.code === 'RETURN_PATH_DISCONNECTED'));

  // 5. Null PCB -> SKIPPED
  const skipped = evaluateReturnPathContinuity(null, [solidSpec]);
  assert.equal(skipped.status, 'SKIPPED');
  assert.equal(skipped.passed, true);
});

test('BUG-R2-05 KCL nodal conductance solver: parallel twin paths halve resistance, dangling stub unchanged, missing GND unverified, heuristic cap', () => {
  // Codex exact P2 repro: 100mm x 0.5mm @ 1oz, 25C = 97.8864 mOhm + GND 10mm x 1mm = 4.89432 mOhm
  const makeBranch = (yOffset: number): CopperSegmentMm[] => [
    { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 0, y2Mm: yOffset, widthMm: 0.5 },
    { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: yOffset, x2Mm: 90, y2Mm: yOffset, widthMm: 0.5 },
    { netName: 'VBUS_5V', layerId: 1, x1Mm: 90, y1Mm: yOffset, x2Mm: 90, y2Mm: 0, widthMm: 0.5 },
  ];
  const gndSeg: CopperSegmentMm = { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 20, x2Mm: 10, y2Mm: 20, widthMm: 1.0 };

  // 1. Single branch @ 1A -> R_pwr = 97.8864 mOhm, loop IR drop = 102.781 mV (WARN on 5V rail)
  const singlePcb = makeSyntheticPcb({ segments: [...makeBranch(5), gndSeg] });
  const singleRes = evaluatePostRoutePowerDrop({ pcb: singlePcb, defaultLoadCurrentA: 1.0, tempC: 25 });
  assert.equal(singleRes.status, 'WARN');
  assert.equal(singleRes.evidenceLevel, 'solved_network');
  const singleCheck = singleRes.powerDropChecks[0]!;
  assert.equal(singleCheck.estimationMethod, 'nodal_solved');
  assert.equal(singleCheck.evidenceLevel, 'solved_network');
  assert.equal(singleCheck.returnPathStatus, 'nodal_solved');
  assert.ok(Math.abs((singleCheck.powerResistanceOhm ?? 0) - 0.097886) < 1e-5);
  assert.ok(Math.abs((singleCheck.returnResistanceOhm ?? 0) - 0.004894) < 1e-5);
  assert.ok(Math.abs(singleCheck.irDropMv - 102.781) <= 0.002, `Expected ~102.781mV, got ${singleCheck.irDropMv}`);

  // 2. Parallel twin paths path(5) + path(-5) -> R_pwr = 48.9432 mOhm (EXACTLY half!), loop = 53.838 mV < single
  const parallelPcb = makeSyntheticPcb({ segments: [...makeBranch(5), ...makeBranch(-5), gndSeg] });
  const parallelRes = evaluatePostRoutePowerDrop({ pcb: parallelPcb, defaultLoadCurrentA: 1.0, tempC: 25 });
  assert.equal(parallelRes.status, 'WARN');
  assert.equal(parallelRes.evidenceLevel, 'solved_network');
  const parCheck = parallelRes.powerDropChecks[0]!;
  assert.equal(parCheck.estimationMethod, 'nodal_solved');
  assert.ok(Math.abs((parCheck.powerResistanceOhm ?? 0) - 0.048943) < 1e-5);
  assert.ok(Math.abs(parCheck.irDropMv - 53.838) <= 0.002, `Expected ~53.838mV, got ${parCheck.irDropMv}`);
  assert.ok(parCheck.irDropMv < singleCheck.irDropMv * 0.6, 'Parallel twin paths must strictly lower IR drop vs single branch');

  // 3. Adding a dangling open stub leaves effective resistance 100% unchanged!
  const stubSeg: CopperSegmentMm = { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: -25, y2Mm: 0, widthMm: 0.5 };
  const stubPcb = makeSyntheticPcb({ segments: [...makeBranch(5), ...makeBranch(-5), stubSeg, gndSeg] });
  const stubEval = evaluatePostRoutePowerDrop({ pcb: stubPcb, defaultLoadCurrentA: 1.0, tempC: 25 });
  assert.equal(stubEval.powerDropChecks[0]!.irDropMv, parCheck.irDropMv);
  const solNoStub = solveNetEffectiveDcResistanceOhm(parallelPcb, 'VBUS_5V', { sourceNode: { xMm: 0, yMm: 0 }, loadNode: { xMm: 90, yMm: 0 } });
  const solWithStub = solveNetEffectiveDcResistanceOhm(stubPcb, 'VBUS_5V', { sourceNode: { xMm: 0, yMm: 0 }, loadNode: { xMm: 90, yMm: 0 } });
  assert.equal(solNoStub.solved, true);
  assert.equal(solWithStub.solved, true);
  assert.ok(Math.abs(solNoStub.resistanceOhm! - solWithStub.resistanceOhm!) < 1e-12);
  assert.ok(solWithStub.seriesSumResistanceOhm > solWithStub.resistanceOhm! * 4);

  // 4. Non-series-parallel asymmetric Wheatstone bridge solved exactly by Gaussian elimination
  // R1(src->a)=10mm/1mm=10sq, R2(src->b)=20mm/1mm=20sq, R3(a->load)=20sq, R4(b->load)=10sq, R5(a->b)=10sq => R_eff = 14sq
  const bridgePcb = makeSyntheticPcb({
    segments: [
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 1.0 },
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 0, y2Mm: 20, widthMm: 1.0 },
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 10, y1Mm: 0, x2Mm: 10, y2Mm: 20, widthMm: 1.0 },
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 20, x2Mm: 10, y2Mm: 20, widthMm: 1.0 },
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 10, y1Mm: 0, x2Mm: 0, y2Mm: 20, widthMm: Math.hypot(10, 20) / 10 },
    ],
  });
  const bridgeSol = solveNetEffectiveDcResistanceOhm(bridgePcb, 'VDD_3V3', { sourceNode: { xMm: 0, yMm: 0 }, loadNode: { xMm: 10, yMm: 20 } });
  const rSheet = computeCopperSegmentParasitics({ lengthMm: 1, widthMm: 1, copperOz: 1, tempC: 25 }).resistanceOhm;
  assert.equal(bridgeSol.solved, true);
  assert.ok(Math.abs(bridgeSol.resistanceOhm! - 14 * rSheet) < 1e-10, `Expected 14*R_sheet=${14 * rSheet}, got ${bridgeSol.resistanceOhm}`);

  // 5. Missing GND return net -> returnResistanceOhm: null, returnPathStatus: 'missing_unverified', evidenceLevel: 'heuristic_estimate'
  const noGndPcb = makeSyntheticPcb({ segments: makeBranch(5) });
  const noGndRes = evaluatePostRoutePowerDrop({ pcb: noGndPcb, defaultLoadCurrentA: 2.0, tempC: 25 });
  assert.equal(noGndRes.evidenceLevel, 'heuristic_estimate');
  assert.equal(noGndRes.status, 'WARN', 'Missing GND heuristic estimate must cap at WARN, never hard FAIL');
  assert.equal(noGndRes.passed, true);
  assert.equal(noGndRes.powerDropChecks[0]!.returnResistanceOhm, null);
  assert.equal(noGndRes.powerDropChecks[0]!.returnPathStatus, 'missing_unverified');
  assert.equal(noGndRes.powerDropChecks[0]!.evidenceLevel, 'heuristic_estimate');

  // 6. Task-agnostic audit without explicit load current -> heuristic_estimate, capped at WARN even on thin long trace
  const thinPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VDD_3V3', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 60, y2Mm: 0, widthMm: 0.15 },
      { netName: 'GND', layerId: 1, x1Mm: 0, y1Mm: 5, x2Mm: 60, y2Mm: 5, widthMm: 0.15 },
    ],
  });
  const genericAudit = evaluatePostRoutePowerDrop({ pcb: thinPcb });
  assert.equal(genericAudit.evidenceLevel, 'heuristic_estimate');
  assert.equal(genericAudit.status, 'WARN');
  assert.equal(genericAudit.passed, true);
});

test('Real 4-layer fixture (board-4layer-usb-sensor-hub/pcb/PCB1.epcb2): parasitic extraction & power drop', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const raw = await readFile(epcb2Path, 'utf8');
  const pcb = parseEpcb2Geometry(raw);
  const stackup = parseEpcb2StackupSummary(raw);

  const parasitics = extractNetTraceParasitics(pcb, { stackup, tempC: 25 });
  for (const net of ['VBUS_RAW', 'VIN_5V', 'VDD_3V3', 'GND']) {
    const p = parasitics[net];
    assert.ok(p, `Expected parasitic summary for real net "${net}"`);
    assert.ok(p.segmentCount > 0, `Expected routed segments on ${net}`);
    assert.ok(p.totalLengthMm > 0, `Expected positive length on ${net}`);
    assert.ok(p.seriesResistanceOhm > 0, `Expected positive resistance on ${net}`);
    assert.ok(p.seriesInductanceNh > 0, `Expected positive inductance on ${net}`);
    assert.equal(p.copperThicknessUm, 35);
  }
  assert.equal(parasitics.VDD_3V3!.viaCount, 4);
  assert.equal(parasitics.GND!.viaCount, 10);
  assert.ok(Array.isArray(pcb.vias) && pcb.vias.length === pcb.totalVias && pcb.vias.length > 0, 'Expected parsed real pcb.vias coordinates');

  const powerDrop = evaluatePostRoutePowerDrop({ pcb, stackup, defaultLoadCurrentA: 0.35, tempC: 25 });
  assert.notEqual(powerDrop.status, 'SKIPPED');
  assert.equal(powerDrop.evidenceLevel, 'solved_network');
  const checkedNets = powerDrop.powerDropChecks.map((c) => c.powerNet).sort();
  assert.deepEqual(checkedNets, ['VBUS_RAW', 'VDD_3V3', 'VIN_5V']);
  for (const check of powerDrop.powerDropChecks) {
    assert.equal(check.returnNet, 'GND');
    assert.ok(check.loopResistanceOhm > 0);
    assert.ok(check.loopInductanceNh > 0);
    assert.ok(check.irDropMv > 0);
    assert.ok(check.railVoltageV !== null && check.railVoltageV > 0);
    assert.ok(check.irDropPct !== null && check.irDropPct > 0);
  }
});

test('injectParasiticsIntoActivePowerDeck: uppercase V_in VIN 0 deck routes downstream loads through R_pcb_trace', () => {
  const upperDeck = [
    '* Uppercase active power chain',
    'V_in VIN 0 DC 5 SIN(5 0.05 50k 0 0)',
    'D_prot VIN V_POST_D D_SS34',
    'R_sense VIN V_MON 10k',
    'C_in 0 VIN 10u',
    '.tran 4e-6 8e-4 uic',
    '.control',
    'run',
    'print time v(VIN) v(V_POST_D)',
    '.endc',
    '.end',
    '',
  ].join('\n');

  const withR = injectParasiticsIntoActivePowerDeck(upperDeck, 0.18);
  assert.match(withR, /^V_in VIN 0 DC 5 /m);
  assert.match(withR, /^R_pcb_trace VIN vin_pcb 0\.18$/m);
  assert.match(withR, /^D_prot vin_pcb V_POST_D D_SS34$/m);
  assert.match(withR, /^R_sense vin_pcb V_MON 10k$/m);
  assert.match(withR, /^C_in 0 vin_pcb 10u$/m);
  assert.match(withR, /^print time v\(VIN\) v\(V_POST_D\)$/m);
  assert.doesNotMatch(withR, /^(?:D_prot|R_sense|C_in)\b.*\bVIN\b/m);

  const withRL = injectParasiticsIntoActivePowerDeck(upperDeck, 0.25, 15.5);
  assert.match(withRL, /^R_pcb_trace VIN vin_pcb_mid 0\.25$/m);
  assert.match(withRL, /^L_pcb_trace vin_pcb_mid vin_pcb 15\.5n$/m);
  assert.match(withRL, /^D_prot vin_pcb V_POST_D D_SS34$/m);
});

test('traceGroundReturnPath: U-shaped slotted concave GND pour routes around FR4 cutout (>=18mm), never cuts 8mm across air', () => {
  const uPourPcb = makeSyntheticPcb({
    worldPads: [makePad('U1', '1', 1, 1, 9), makePad('J1', '1', 1, 9, 9)],
    pours: [
      {
        id: 'u-slotted-gnd',
        name: 'GND_U_SLOT',
        netName: 'GND',
        layerId: 1,
        areaMm2: 52,
        hasPouredResult: true,
        polygonMm: [[0, 0], [10, 0], [10, 10], [8, 10], [8, 2], [2, 2], [2, 10], [0, 10]],
      },
    ],
  });

  const spec = {
    id: 'u-slot-gnd',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    maxLengthMm: 10,
  };

  const trace = traceGroundReturnPath(uPourPcb, spec);
  assert.equal(trace.connected, true);
  assert.ok(
    trace.shortestPathMm !== null && trace.shortestPathMm >= 18 && trace.shortestPathMm <= 24,
    `Expected concave U-pour detour >=18mm around slot, got ${trace.shortestPathMm}mm`,
  );
  assert.equal(trace.layerTransitions, 0);
  assert.equal(trace.sameLayerContinuous, true);
  assert.equal(trace.passed, false);

  const evalRes = evaluateReturnPathContinuity(uPourPcb, [spec]);
  assert.equal(evalRes.status, 'FAIL');
  assert.equal(evalRes.passed, false);
  assert.ok(evalRes.findings.some((f) => f.code === 'RETURN_PATH_TOO_LONG' && f.severity === 'error'));

  // With relaxed maxLengthMm=25, the valid around-the-slot path passes
  const relaxedRes = evaluateReturnPathContinuity(uPourPcb, [{ ...spec, maxLengthMm: 25 }]);
  assert.equal(relaxedRes.status, 'PASS');
  assert.equal(relaxedRes.passed, true);
});
