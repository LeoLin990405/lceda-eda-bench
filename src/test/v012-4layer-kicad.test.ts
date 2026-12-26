import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { normalizeConvertedEpcb2 } from '../core/kicad-bridge.js';
import { evaluateDeepPcbRules } from '../core/pcb-deep-rules.js';
import { parseEpcb2DeepGeometry } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary } from '../core/pcb-stackup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('v0.12.0 parses real 4-layer Board #7 Inner1/Inner2 rectangle pours, stackup, and auto-stackup impedance', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'pcb', 'PCB1.epcb2');
  const txt = await readFile(epcb2Path, 'utf8');

  const stackup = parseEpcb2StackupSummary(txt);
  assert.equal(stackup.copperLayerCount, 4);
  assert.deepEqual(stackup.copperLayerIds, [1, 15, 16, 2]);
  assert.equal(stackup.outerDielectricHeightMm, 0.21);
  assert.equal(stackup.outerDielectricEr, 4.6);
  assert.equal(stackup.source, 'epcb2-4layer-jlc-default');

  // Unconfigured JLCEDA live stackup (4 copper + Top/Bot solder masks + only 1 inherited 59.45mil core) must fall back to 4L JLC stackup
  const stubLive = parseEpcb2StackupSummary(txt, {
    unit: 'mil',
    totalThickness: 66.7,
    layers: [
      { layerId: 5, layerName: 'Top Solder Mask', layerType: 'TOP_SOLDER_MASK', kind: 'dielectric', thickness: 0.394, permittivity: 3.3, zIndex: 3 },
      { layerId: 1, layerName: 'Top', layerType: 'TOP', kind: 'copper', thickness: 1.378, zIndex: 1000 },
      { layerId: 361, layerName: 'Core', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4', thickness: 59.449, permittivity: 4.5, zIndex: 1001 },
      { layerId: 15, layerName: 'Inner1', layerType: 'INNER', kind: 'copper', thickness: 0.689, zIndex: 2000 },
      { layerId: 16, layerName: 'Inner2', layerType: 'INNER', kind: 'copper', thickness: 0.689, zIndex: 3000 },
      { layerId: 2, layerName: 'Bottom', layerType: 'BOTTOM', kind: 'copper', thickness: 1.378, zIndex: 9000 },
      { layerId: 6, layerName: 'Bot Solder Mask', layerType: 'BOT_SOLDER_MASK', kind: 'dielectric', thickness: 0.394, permittivity: 3.3, zIndex: 10000 },
    ],
  });
  assert.equal(stubLive.source, 'epcb2-4layer-jlc-default');
  assert.equal(stubLive.outerDielectricHeightMm, 0.21);

  // Full configured 4-layer live stackup (4 copper + 3 dielectrics) must be trusted directly
  const fullLive = parseEpcb2StackupSummary(txt, {
    unit: 'mm',
    totalThickness: 1.6,
    layers: [
      { layerId: 1, layerName: 'Top', layerType: 'TOP', kind: 'copper', thickness: 0.035, zIndex: 1 },
      { layerId: 361, layerName: 'Prepreg1', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-3313', thickness: 0.1, permittivity: 4.05, zIndex: 2 },
      { layerId: 15, layerName: 'Inner1', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 3 },
      { layerId: 362, layerName: 'Core', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4', thickness: 1.26, permittivity: 4.5, zIndex: 4 },
      { layerId: 16, layerName: 'Inner2', layerType: 'INNER', kind: 'copper', thickness: 0.0175, zIndex: 5 },
      { layerId: 363, layerName: 'Prepreg2', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-3313', thickness: 0.1, permittivity: 4.05, zIndex: 6 },
      { layerId: 2, layerName: 'Bottom', layerType: 'BOTTOM', kind: 'copper', thickness: 0.035, zIndex: 7 },
    ],
  });
  assert.equal(fullLive.source, 'lceda-live-stackup');
  assert.equal(fullLive.outerDielectricHeightMm, 0.1);
  assert.equal(fullLive.outerDielectricEr, 4.05);

  const geom = parseEpcb2Geometry(txt);
  const deep = parseEpcb2DeepGeometry(txt);
  const inner1Gnd = deep.pours.find((p) => p.layerId === 15 && p.netName === 'GND');
  const inner2Vdd = deep.pours.find((p) => p.layerId === 16 && p.netName === 'VDD_3V3');
  assert.ok(inner1Gnd && inner1Gnd.areaMm2 > 2500, `Expected Inner1 GND pour > 2500mm^2, got ${inner1Gnd?.areaMm2}`);
  assert.ok(inner2Vdd && inner2Vdd.areaMm2 > 2500, `Expected Inner2 VDD_3V3 pour > 2500mm^2, got ${inner2Vdd?.areaMm2}`);
  assert.equal(inner1Gnd.hasPouredResult, true);
  assert.equal(inner2Vdd.hasPouredResult, true);

  // Auto-stackup IPC-2141 rule passes on clean Board #7 without manual dielectricHeightMm
  const cleanEval = evaluateDeepPcbRules(
    geom.tracksByNet,
    deep,
    {
      refPlaneSplitRules: [
        {
          id: '4l-ref',
          description: 'USB over Inner1 GND',
          netPattern: '^USB_D[PM]$',
          signalLayerId: 1,
          refNet: 'GND',
          refLayerId: 15,
          maxUnreferencedMm: 1.0,
          requirePouredResult: true,
        },
      ],
      impedanceRules: [
        {
          id: '4l-imp',
          description: 'Auto-stackup 90ohm USB',
          netPos: 'USB_DP',
          netNeg: 'USB_DM',
          targetDiffOhm: 90,
          tolerancePct: 15,
          spacingMm: 0.15,
          mode: 'microstrip',
          useBoardStackup: true,
        },
      ],
    },
    stackup,
  );
  assert.equal(cleanEval.rulesFailed, 0, `Unexpected failures: ${JSON.stringify(cleanEval.findings)}`);
});

test('v0.12.0 pure kicad-to-easyeda-eprj3 normalizer repairs FOOTPRINT CANVAS, illegal PART, RULE_SELECTOR, and PREFERENCE', () => {
  const rawConverted = [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"FOOTPRINT","uuid":"fp1"}|',
    '{"type":"CANVAS","ticket":2,"id":"CANVAS"}||{"originX":0,"originY":0}|',
    '{"type":"PART","ticket":3,"id":"p1"}||{"x":0,"y":0}|',
    '{"type":"DOCHEAD","ticket":4}||{"docType":"PCB","uuid":"pcb1"}|',
    '{"type":"RULE_SELECTOR","ticket":5,"id":"[\\"RULE_SELECTOR\\",[\\"NET\\",\\"\\"]]"}||{}|',
    '{"type":"PREFERENCE","ticket":6,"id":"PREFERENCE"}||{"snap":true}|',
    '{"type":"LINE","ticket":7,"id":"l1"}||{"netName":"GND","layerId":1,"width":10}',
  ].join('\n');

  const res = normalizeConvertedEpcb2(rawConverted);
  assert.equal(res.footprintCanvasPatched, 1);
  assert.equal(res.illegalFootprintPartsRemoved, 1);
  assert.equal(res.ruleRecordsPatched, 2);
  assert.equal(res.totalPatches, 4);
  assert.ok(!res.normalizedText.includes('"type":"PART"'));
  assert.ok(!res.normalizedText.includes('"type":"RULE_SELECTOR"'));
  assert.ok(res.normalizedText.includes('"gridXSize":5'));
  assert.ok(res.normalizedText.includes('"preferenceConfig":""'));
  assert.ok(!res.normalizedText.endsWith('|'), 'Final line must not carry trailing pipe');
});
