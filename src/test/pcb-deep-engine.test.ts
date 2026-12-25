import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeArcLengthMm,
  computeIpc2221Ampacity,
  computeIpc2221MinWidthMm,
  computePourAreaMm2,
  detectBodyCollisions,
  detectSilkscreenOnPads,
} from '../core/pcb-geometry-deep.js';
import {
  evaluatePcbLayoutQuality,
  parseEpcb2Geometry,
} from '../core/pcb-layout-quality.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('v0.4.0 pure IPC-2221B ampacity, ARC length, and POUR shoelace area math', () => {
  // 20mil (0.508mm) 1oz external @ dT=10C carries ~1.47A; 6mil (0.152mm) carries ~0.61A
  const wide = computeIpc2221Ampacity(0.508, { copperOz: 1, tempRiseC: 10, internal: false });
  const narrow = computeIpc2221Ampacity(0.1524, { copperOz: 1, tempRiseC: 10, internal: false });
  assert.ok(wide.maxCurrentA > 1.4 && wide.maxCurrentA < 1.55, `Expected ~1.47A, got ${wide.maxCurrentA}`);
  assert.ok(narrow.maxCurrentA > 0.55 && narrow.maxCurrentA < 0.68, `Expected ~0.61A, got ${narrow.maxCurrentA}`);

  // Round-trip inverse IPC-2221B
  const reqW = computeIpc2221MinWidthMm(1.0, { copperOz: 1, tempRiseC: 10, internal: false });
  const back = computeIpc2221Ampacity(reqW, { copperOz: 1, tempRiseC: 10, internal: false });
  assert.ok(Math.abs(back.maxCurrentA - 1.0) < 0.02, `Expected inverse roundtrip ~1.0A, got ${back.maxCurrentA}`);

  // Quarter-circle arc of radius 100mil (2.54mm): chord = 100*sqrt(2) mil, arc length = pi/2 * 2.54 = 3.990mm
  const arcLen = computeArcLengthMm(0, 0, 100, 100, 90);
  assert.ok(Math.abs(arcLen - 3.99) < 0.02, `Expected ~3.99mm quarter arc, got ${arcLen}`);

  // 1000mil x 500mil rectangle pour = 25.4mm x 12.7mm = 322.58 mm^2
  const area = computePourAreaMm2([[0, 0, 'L', 1000, 0, 1000, 500, 0, 500, 0, 0]]);
  assert.ok(Math.abs(area - 322.58) < 0.1, `Expected ~322.58 mm^2, got ${area}`);
});

test('v0.4.0 deep .epcb2 engine catches IPC-2221 ampacity, missing POUR, diff-pair skew, body collision & silk-on-pad', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb', 'pcb', 'PCB1.epcb2');
  const baseRaw = await readFile(epcb2Path, 'utf8');

  // Nominal board has 0 body collisions and 0 silkscreen-on-pad overlaps
  const baseGeom = parseEpcb2Geometry(baseRaw);
  assert.equal(baseGeom.deep.componentBodies.length, 9);
  assert.equal(detectBodyCollisions(baseGeom.deep).length, 0);
  assert.equal(detectSilkscreenOnPads(baseGeom.deep).length, 0);

  // Append synthetic GND POUR + POURED + matched USB_DP/USB_DM diff pair + ARC to verify passing rules
  const augmented = [
    baseRaw,
    '{"type":"POUR","ticket":900,"id":"pour_gnd_1"}||{"groupId":0,"layerId":2,"locked":false,"zIndex":-1,"netName":"GND","width":10,"name":"GND_BOT","order":1,"path":[[0,0,"L",1500,0,1500,1000,0,1000,0,0]],"pourType":{"type":"SOLID","fineness":5},"keepIsland":false}|',
    '{"type":"POURED","ticket":901,"id":"[\\"POURED\\",\\"pour_gnd_1\\"]"}||{"groupId":0,"layerId":2,"locked":false,"zIndex":-1}|',
    '{"type":"LINE","ticket":902,"id":"dp1"}||{"groupId":0,"netName":"USB_DP","layerId":1,"startX":0,"startY":0,"endX":400,"endY":0,"width":8,"locked":false,"zIndex":-1}|',
    '{"type":"ARC","ticket":903,"id":"dp2"}||{"groupId":0,"netName":"USB_DP","layerId":1,"startX":400,"startY":0,"endX":500,"endY":100,"angle":90,"width":8,"arcType":"DOT","locked":false,"zIndex":-1}|',
    '{"type":"LINE","ticket":904,"id":"dm1"}||{"groupId":0,"netName":"USB_DM","layerId":1,"startX":0,"startY":20,"endX":400,"endY":20,"width":8,"locked":false,"zIndex":-1}|',
    '{"type":"ARC","ticket":905,"id":"dm2"}||{"groupId":0,"netName":"USB_DM","layerId":1,"startX":400,"startY":20,"endX":500,"endY":120,"angle":90,"width":8,"arcType":"DOT","locked":false,"zIndex":-1}|',
  ].join('\n');

  const fullSpec = {
    minCurrentAmpRules: [
      { id: 'amp-vdd', description: 'VDD_3V3 >= 1.2A @ 10C', netPattern: '^VDD_3V3$', requiredCurrentA: 1.2, maxTempRiseC: 10, copperOz: 1 },
    ],
    requiredPourRules: [
      { id: 'gnd-pour', description: 'Bottom GND copper pour >= 800mm^2', netPattern: '^GND$', layerId: 2, minAreaMm2: 800, requirePouredResult: true },
    ],
    diffPairRules: [
      { id: 'usb-dp', description: 'USB_DP/DM skew <= 1.0mm & width 0.18..0.25mm', netPos: 'USB_DP', netNeg: 'USB_DM', maxSkewMm: 1.0, minWidthMm: 0.18, maxWidthMm: 0.25, maxViaDelta: 0 },
    ],
    forbidBodyCollisions: true,
    forbidSilkscreenOnPad: true,
  };

  const passRes = evaluatePcbLayoutQuality(parseEpcb2Geometry(augmented), fullSpec);
  assert.equal(passRes.passed, true, `Expected full deep spec PASS, got: ${JSON.stringify(passRes.findings)}`);
  assert.equal(passRes.metrics.pcbArcSegments, 2);
  assert.equal(passRes.metrics.pcbPourCount, 1);

  // Fault injection 1: shrink VDD_3V3 to 6mil -> ampacity drops to 0.61A < 1.2A
  const lowAmpRaw = augmented.replace(
    /(\{"type":"LINE"[^\n]*"netName":"VDD_3V3"[^\n]*"width":)[+-]?[\d.]+/,
    (_m, p: string) => `${p}6`,
  );
  const ampFail = evaluatePcbLayoutQuality(parseEpcb2Geometry(lowAmpRaw), fullSpec);
  assert.equal(ampFail.passed, false);
  assert.ok(ampFail.findings.some((f) => f.code === 'PCB_PI_AMPACITY_EXCEEDED'));

  // Fault injection 2: remove POURED record -> un-poured plane fails requirePouredResult
  const noPourRaw = augmented.split('\n').filter((l) => !l.includes('"type":"POURED"')).join('\n');
  const pourFail = evaluatePcbLayoutQuality(parseEpcb2Geometry(noPourRaw), fullSpec);
  assert.equal(pourFail.passed, false);
  assert.ok(pourFail.findings.some((f) => f.code === 'PCB_PI_POUR_MISSING'));

  // Fault injection 3: elongate USB_DP by +200mil (+5.08mm) -> diff pair skew fails
  const skewRaw = augmented.replace('"endX":400,"endY":0', '"endX":600,"endY":0');
  const skewFail = evaluatePcbLayoutQuality(parseEpcb2Geometry(skewRaw), fullSpec);
  assert.equal(skewFail.passed, false);
  assert.ok(skewFail.findings.some((f) => f.code === 'PCB_SI_DIFFPAIR_SKEW'));

  // Fault injection 4: move C2 onto C1 exact coordinates -> body collision detected
  const c1 = baseGeom.componentsByDesignator.C1!;
  const c1xMil = Math.round(c1.xMm / 0.0254);
  const c1yMil = Math.round(c1.yMm / 0.0254);
  const collidedRaw = augmented.replace(
    /(\{"type":"COMPONENT"[^\n]*"id":"03c6ad421e879361"[^\n]*"x":)[+-]?[\d.]+(,"y":)[+-]?[\d.]+/,
    (_m, p1: string, p2: string) => `${p1}${c1xMil}${p2}${c1yMil}`,
  );
  const colFail = evaluatePcbLayoutQuality(parseEpcb2Geometry(collidedRaw), fullSpec);
  assert.equal(colFail.passed, false);
  assert.ok(colFail.findings.some((f) => f.code === 'PCB_LAYOUT_BODY_COLLISION'));

  // Fault injection 5: move C1 Designator silkscreen right onto C1's pad -> silk-on-pad detected
  const c1Pad = baseGeom.deep.worldPads.find((p) => p.designator === 'C1')!;
  const padXMil = Math.round(((c1Pad.box.minX + c1Pad.box.maxX) / 2) / 0.0254);
  const padYMil = Math.round(((c1Pad.box.minY + c1Pad.box.maxY) / 2) / 0.0254);
  const silkRaw = augmented.replace(
    /(\{"type":"ATTR"[^\n]*"key":"Designator"[^\n]*"value":"C1"[^\n]*)("x":)[+-]?[\d.]+(,"y":)[+-]?[\d.]+/,
    `$1$2${padXMil}$3${padYMil}`,
  ).replace(
    /("id":"da872763b3707939e20"[^\n]*"x":)[+-]?[\d.]+(,"y":)[+-]?[\d.]+/,
    (_m, p1: string, p2: string) => `${p1}${padXMil}${p2}${padYMil}`,
  );
  const silkFail = evaluatePcbLayoutQuality(parseEpcb2Geometry(silkRaw), fullSpec);
  assert.equal(silkFail.passed, false);
  assert.ok(silkFail.findings.some((f) => f.code === 'PCB_DFM_SILKSCREEN_ON_PAD'));
});
