import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  computeGerberDiffSummary,
  extractGerberScene,
  mapFindingsToBoardMarkers,
  parseGerberLayerPrimitives,
} from '../core/gerber-primitives.js';
import type { JudgeReport } from '../core/types.js';
import {
  renderGerberDiffViewerWidget,
  renderGerberViewerWidget,
  renderStandaloneGerberViewerHtml,
} from '../report/gerber-viewer.js';
import { buildStoredZip } from './test-helpers.js';

function assertAllInlineScriptsCompile(html: string, label: string): number {
  let count = 0;
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    const code = m[1] ?? '';
    count++;
    assert.doesNotThrow(() => new vm.Script(code), `${label} script #${count} failed syntax compilation`);
  }
  assert.ok(count > 0, `${label} expected at least one inline <script>`);
  return count;
}

function makeTestGerberZip(c2XMil = 1100, c2YMil = 1100, includeBottomPour = true): Buffer {
  const gko = [
    '%FSLAX35Y35*%',
    '%MOMM*%',
    '%ADD10C,0.20000*%',
    'G54D10*',
    'G01X0Y0D02*',
    'G01X5000000Y0D01*',
    'G01X5000000Y3000000D01*',
    'G01X0Y3000000D01*',
    'G01X0Y0D01*',
    'M02*',
  ].join('\n');

  const gtl = [
    '%FSLAX35Y35*%',
    '%MOMM*%',
    '%ADD10C,0.5588*%',
    '%ADD11R,1.2X1.6*%',
    '%ADD12RoundRect,0.1016X-0.5X0.5X0.5X0.5*%',
    'G54D10*',
    'G01X500000Y500000D02*',
    'G01X2500000Y500000D01*',
    'G02X3000000Y1000000I0J500000D01*',
    'G54D11*',
    'G01X1000000Y1000000D03*',
    'G54D12*',
    'G01X2000000Y1500000D03*',
    'M02*',
  ].join('\n');

  const gbl = [
    '%FSLAX35Y35*%',
    '%MOMM*%',
    '%ADD10C,0.254*%',
    ...(includeBottomPour
      ? [
          'G36*',
          'G01X100000Y100000D02*',
          'G01X4900000Y100000D01*',
          'G01X4900000Y2900000D01*',
          'G01X100000Y2900000D01*',
          'G01X100000Y100000D01*',
          'G37*',
        ]
      : []),
    'M02*',
  ].join('\n');

  const drl = [
    'M48',
    'METRIC,LZ,0000.00000',
    'T01C0.30500',
    '%',
    'T01',
    'X10.000Y10.000',
    'X25.000Y15.000',
    'M30',
  ].join('\n');

  const fpt = JSON.stringify({
    lengthUnit: 'mil',
    components: {
      rows: [
        [1, 'U1', 'T', 1000, 1000, 0],
        [2, 'C2', 'T', c2XMil, c2YMil, 0],
      ],
    },
  });

  return buildStoredZip({
    'Gerber_BoardOutlineLayer.GKO': gko,
    'Gerber_TopLayer.GTL': gtl,
    'Gerber_BottomLayer.GBL': gbl,
    'Drill_PTH_Through.DRL': drl,
    'FlyingProbeTesting.json': fpt,
  });
}

test('v0.6.0 pure RS-274X Gerber primitive extractor, violation coordinate mapper, and physical diff summary', () => {
  const baseZip = makeTestGerberZip(1100, 1100, true);
  const headZip = makeTestGerberZip(1900, 300, false);

  const baseScene = extractGerberScene(baseZip);
  assert.equal(baseScene.bounds.widthMm, 50);
  assert.equal(baseScene.bounds.heightMm, 30);
  assert.ok((baseScene.layers.GTL?.segments.length ?? 0) >= 10, 'Expected line + subdivided G02 arc segments');
  assert.equal(baseScene.layers.GTL?.flashes.length, 2, 'Expected R + RoundRect flashes');
  assert.equal(baseScene.layers.GBL?.polygons.length, 1, 'Expected G36..G37 copper pour polygon');
  assert.equal(baseScene.drills.length, 2);
  assert.equal(baseScene.components.length, 2);

  // Check violation coordinate mapping hits C2 exact coordinates
  const mockReport: JudgeReport = {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'r1',
    timestamp: new Date().toISOString(),
    taskId: null,
    projectPath: '/tmp/a.eprj3',
    cliVersion: '4.1.128',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 100,
    layers: [
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'FAIL',
        summary: 'C2 too far',
        durationMs: 1,
        metrics: {},
        findings: [
          {
            severity: 'error',
            code: 'PCB_PI_DECOUPLING_TOO_FAR',
            message: 'Capacitor C2 moved away from U1',
            location: 'C2',
          },
        ],
      },
    ],
    artifacts: {},
  };
  const markers = mapFindingsToBoardMarkers(mockReport, baseScene);
  assert.equal(markers.length, 1);
  assert.equal(markers[0]!.designator, 'C2');
  assert.ok(Math.abs(markers[0]!.xMm - 1100 * 0.0254) < 0.02);

  // Check physical diff catches moved C2 + deleted GBL copper pour
  const headScene = extractGerberScene(headZip);
  const diff = computeGerberDiffSummary(baseScene, headScene);
  assert.equal(diff.movedComponents.length, 1);
  assert.equal(diff.movedComponents[0]!.designator, 'C2');
  assert.ok(diff.movedComponents[0]!.deltaMm > 25);
  const gblDelta = diff.layerDeltas.find((l) => l.layer === 'GBL');
  assert.equal(gblDelta?.basePolygons, 1);
  assert.equal(gblDelta?.headPolygons, 0);

  // Direct layer parse sanity check
  const gtlOnly = parseGerberLayerPrimitives('%FSLAX35Y35*%\n%MOMM*%\n%ADD10C,0.2*%\nG54D10*\nG01X0Y0D02*\nG01X1000000Y0D01*\nM02*', 'GTL', 't.gtl');
  assert.equal(gtlOnly.segments.length, 1);
});

test('v0.6.0 Gerber Viewer & Diff Overlay inline scripts pass node:vm syntax compilation and escape XSS', () => {
  const baseScene = extractGerberScene(makeTestGerberZip(1100, 1100, true));
  const headScene = extractGerberScene(makeTestGerberZip(1900, 300, false));
  const diff = computeGerberDiffSummary(baseScene, headScene);

  const standalone = renderStandaloneGerberViewerHtml('Board <script>alert(1)</script>', baseScene, [
    {
      id: 'm-1',
      layer: 'L4_TOPOLOGY_BOM',
      severity: 'error',
      code: 'PCB_DFM_SILKSCREEN_ON_PAD',
      message: 'U1 silkscreen </script><img src=x>',
      designator: 'U1',
      xMm: 25.4,
      yMm: 25.4,
    },
  ]);
  assertAllInlineScriptsCompile(standalone, 'renderStandaloneGerberViewerHtml');
  assert.ok(!standalone.includes('<script>alert(1)</script>'));
  assert.ok(standalone.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

  const viewerWidget = renderGerberViewerWidget({ widgetId: 'w1', scene: baseScene });
  assertAllInlineScriptsCompile(viewerWidget, 'renderGerberViewerWidget');

  const diffWidget = renderGerberDiffViewerWidget({
    widgetId: 'd1',
    baseLabel: 'v1</script>',
    headLabel: 'v2',
    baseScene,
    headScene,
    diffSummary: diff,
  });
  assertAllInlineScriptsCompile(diffWidget, 'renderGerberDiffViewerWidget');
});
