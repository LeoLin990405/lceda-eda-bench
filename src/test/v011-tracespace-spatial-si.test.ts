import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { evaluateDeepPcbRules } from '../core/pcb-deep-rules.js';
import { parseEpcb2DeepGeometry } from '../core/pcb-geometry-deep.js';
import { parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import {
  computeDiffPairImpedanceOhm,
  computeMicrostripImpedanceOhm,
  detectAcuteAngleTraps,
  detectBodyCollisionsIndexed,
  detectRefPlaneSplitCrossings,
} from '../core/pcb-spatial-si.js';
import { renderGerberStackupSvgs } from '../core/tracespace-render.js';
import { renderGerberStackupWidget } from '../report/gerber-viewer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('v0.11.0 IPC-2141 / Hammerstad-Jensen microstrip & stripline differential impedance math', () => {
  // JLCPCB JLC04161H-7628 4-layer outer microstrip: H=0.21mm, Er=4.6, T=0.035mm
  const nominal = computeDiffPairImpedanceOhm({
    widthMm: 0.203,
    spacingMm: 0.15,
    dielectricHeightMm: 0.21,
    er: 4.6,
    copperThicknessMm: 0.035,
    mode: 'microstrip',
  });
  assert.ok(nominal.z0Ohm > 55 && nominal.z0Ohm < 75, `Unexpected Z0=${nominal.z0Ohm}`);
  assert.ok(nominal.zDiffOhm > 80 && nominal.zDiffOhm < 105, `Expected ~90Ω USB diff impedance, got ${nominal.zDiffOhm}`);

  const widened = computeDiffPairImpedanceOhm({
    widthMm: 0.406,
    spacingMm: 0.15,
    dielectricHeightMm: 0.21,
    er: 4.6,
    copperThicknessMm: 0.035,
    mode: 'microstrip',
  });
  assert.ok(widened.zDiffOhm < 72, `Widened 16mil USB trace should drop Z_diff < 72Ω, got ${widened.zDiffOhm}`);

  const single = computeMicrostripImpedanceOhm(0.35, 0.21, 4.6, 0.035);
  assert.ok(single.z0Ohm > 40 && single.z0Ohm < 60, `Expected ~50Ω single-ended, got ${single.z0Ohm}`);

  const strip = computeDiffPairImpedanceOhm({
    widthMm: 0.15,
    spacingMm: 0.15,
    dielectricHeightMm: 0.21,
    er: 4.6,
    copperThicknessMm: 0.035,
    mode: 'stripline',
  });
  assert.equal(strip.mode, 'stripline');
  assert.ok(strip.zDiffOhm > 70 && strip.zDiffOhm < 120, `Unexpected stripline Z_diff=${strip.zDiffOhm}`);
});

test('v0.11.0 polygon-clipping ref-plane split crossing & rbush acute acid-trap on real Board 6 PCB1.epcb2', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-usb-power-sensor-pcb', 'pcb', 'PCB1.epcb2');
  const epcb2Text = await readFile(epcb2Path, 'utf8');
  const geom = parseEpcb2Geometry(epcb2Text);
  const deep = parseEpcb2DeepGeometry(epcb2Text);

  assert.ok(deep.segments.length >= 200, `Expected >=200 parsed copper segments, got ${deep.segments.length}`);
  assert.ok(deep.pours[0] && deep.pours[0].polygonMm.length >= 4, 'Expected extracted POUR polygon coordinates');

  // Golden board: USB_DP/USB_DM sit completely over Bottom GND pour -> 0 split crossings
  const goldenHits = detectRefPlaneSplitCrossings(deep.segments, deep.pours, {
    netPattern: '^USB_D[PM]$',
    signalLayerId: 1,
    refNet: 'GND',
    refLayerId: 2,
    maxUnreferencedMm: 1.0,
    requirePouredResult: true,
  });
  assert.equal(goldenHits.length, 0, `Expected 0 split crossings on golden Board 6, got ${JSON.stringify(goldenHits)}`);

  // Retract GND pour left edge to X=650mil -> pour still >2000mm^2, but USB_DP/USB_DM cross unreferenced void!
  const splitEpcb2 = epcb2Text.replace(
    '[[25,25,"L",25,1707,2575,1707,2575,25,25,25]]',
    '[[650,25,"L",650,1707,2575,1707,2575,25,650,25]]',
  );
  const splitDeep = parseEpcb2DeepGeometry(splitEpcb2);
  const splitEval = evaluateDeepPcbRules(geom.tracksByNet, splitDeep, {
    requiredPourRules: [
      { id: 'pour', description: 'GND pour >= 1500mm2', netPattern: '^GND$', layerId: 2, minAreaMm2: 1500, requirePouredResult: true },
    ],
    refPlaneSplitRules: [
      { id: 'split', description: 'USB over GND', netPattern: '^USB_D[PM]$', signalLayerId: 1, refNet: 'GND', refLayerId: 2, maxUnreferencedMm: 1.0, requirePouredResult: true },
    ],
  });
  assert.ok(
    !splitEval.findings.some((f) => f.code === 'PCB_PI_POUR_MISSING'),
    'Retracted pour still > 2000mm^2 so generic pour area rule passes',
  );
  assert.ok(
    splitEval.findings.some((f) => f.code === 'PCB_SI_REF_PLANE_SPLIT_CROSSING'),
    'polygon-clipping split detector must catch USB crossing reference plane void',
  );

  // Acute-angle acid trap check (30 deg acute vs 90 deg right angle)
  const traps = detectAcuteAngleTraps(
    [
      { netName: 'CLK', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 10, y2Mm: 0, widthMm: 0.2 },
      { netName: 'CLK', layerId: 1, x1Mm: 10, y1Mm: 0, x2Mm: 2, y2Mm: 3, widthMm: 0.2 }, // ~20.5 deg acute!
      { netName: 'OK', layerId: 1, x1Mm: 20, y1Mm: 0, x2Mm: 30, y2Mm: 0, widthMm: 0.2 },
      { netName: 'OK', layerId: 1, x1Mm: 30, y1Mm: 0, x2Mm: 30, y2Mm: 10, widthMm: 0.2 }, // 90 deg OK
    ],
    45,
  );
  assert.equal(traps.length, 1);
  assert.equal(traps[0]?.netName, 'CLK');
  assert.ok((traps[0]?.angleDeg ?? 90) < 30);

  // R-tree O(N log N) courtyard collision benchmark on 200 synthetic parts
  const syntheticBodies = Array.from({ length: 200 }, (_, i) => ({
    designator: `U${i}`,
    footprintTitle: 'QFN-16',
    layerId: 1,
    box: { minX: (i % 20) * 5, minY: Math.floor(i / 20) * 5, maxX: (i % 20) * 5 + 3, maxY: Math.floor(i / 20) * 5 + 3 },
  }));
  // Inject 1 collision
  syntheticBodies.push({
    designator: 'U_COLLIDE',
    footprintTitle: 'QFN-16',
    layerId: 1,
    box: { minX: 1, minY: 1, maxX: 4, maxY: 4 },
  });
  const colHits = detectBodyCollisionsIndexed(syntheticBodies, 0.05);
  assert.equal(colHits.length, 1);
  assert.equal(colHits[0]?.designatorB, 'U_COLLIDE');
});

test('v0.11.0 @tracespace/core renders photorealistic Top & Bottom PCB stackup SVGs from RS-274X + Excellon ZIP', () => {
  const zipped = zipSync({
    'Gerber_TopLayer.GTL': new TextEncoder().encode(
      '%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.500*%\nD10*\nX500000Y500000D02*\nX2500000Y1500000D01*\nM02*\n',
    ),
    'Gerber_BottomLayer.GBL': new TextEncoder().encode(
      '%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.500*%\nD10*\nX500000Y1500000D02*\nX2500000Y500000D01*\nM02*\n',
    ),
    'Gerber_TopSolderMaskLayer.GTS': new TextEncoder().encode(
      '%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,1.000*%\nD10*\nX500000Y500000D03*\nM02*\n',
    ),
    'Gerber_BoardOutlineLayer.GKO': new TextEncoder().encode(
      '%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.100*%\nD10*\nG01X0Y0D02*\nX3000000Y0D01*\nX3000000Y2000000D01*\nX0Y2000000D01*\nX0Y0D01*\nM02*\n',
    ),
    'Drill_PTH_Through.DRL': new TextEncoder().encode('M48\nMETRIC,TZ\nT01C0.800\n%\nT01\nX005000Y005000\nM30\n'),
  });

  const stackup = renderGerberStackupSvgs(Buffer.from(zipped));
  assert.ok(stackup, 'Expected non-null Tracespace stackup result');
  assert.equal(stackup.layerCount, 5);
  assert.ok(stackup.topSvg.startsWith('<svg'), 'Top stackup must be valid SVG');
  assert.ok(stackup.bottomSvg.startsWith('<svg'), 'Bottom stackup must be valid SVG');
  assert.ok(stackup.topSvg.includes('#004200'), 'Expected Tracespace solder-mask layer fill');

  const html = renderGerberStackupWidget(stackup);
  assert.ok(html.includes('Top PCB Stackup (@tracespace/core'));
  assert.ok(html.includes('Bottom PCB Stackup'));
});
