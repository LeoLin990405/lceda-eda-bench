import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateDfmManufacturability,
  parsePickAndPlaceBuffer,
} from '../core/dfm-parser.js';
import { parseExcellonDrill, parseGerberArchive, parseGerberOutlineMm } from '../core/gerber-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { JudgeReport } from '../core/types.js';
import { buildStoredZip } from './test-helpers.js';

const SAMPLE_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X-368300Y-3154680D02*
G01X-368300Y119380D01*
G01X4551680Y119380D01*
G01X4551680Y-3154680D01*
G01X-368300Y-3154680D01*
M02*`;

const SAMPLE_DRL = `M48
METRIC,LZ,0000.00000
T01C0.30505
T02C1.10002
%
T01
X14.3723Y-23.35118
X22.33137Y-22.63769
T02
X1.397Y-14.42165
M30`;

test('P2-A pure Gerber RS-274X + Excellon drill + ZIP reader parses board geometry and drill floors', () => {
  const outline = parseGerberOutlineMm(SAMPLE_GKO);
  assert.ok(outline);
  assert.equal(outline.widthMm, 49.2);
  assert.equal(outline.heightMm, 32.74);

  const drill = parseExcellonDrill(SAMPLE_DRL);
  assert.equal(drill.tools.length, 2);
  assert.equal(drill.holes.length, 3);
  assert.equal(drill.tools[0]!.diameterMm, 0.305);

  const goodZip = buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': SAMPLE_GKO,
    'Drill_PTH_Through.DRL': SAMPLE_DRL,
  });

  const parsed = parseGerberArchive(goodZip);
  assert.equal(parsed.missingRequiredLayers.length, 0);
  assert.equal(parsed.totalHoles, 3);
  assert.equal(parsed.minDrillMm, 0.305);
  assert.equal(parsed.outOfBoundsHoles, 0);
});

test('P2-A UTF-16LE BOM TSV Pick&Place parser + JLCPCB DFM gate catches missing outline, tiny drills & out-of-bounds parts', () => {
  const utf16TsvText = [
    'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\tComment',
    'C1\tC0805\t12.50mm\t-14.20mm\tT\t0\t10uF',
    'R1\tR0603\t25.10mm\t-10.00mm\tT\t90\t4.7k',
  ].join('\r\n');
  const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16TsvText, 'utf16le')]);

  const pnp = parsePickAndPlaceBuffer(utf16Buf);
  assert.equal(pnp.encoding, 'utf16le');
  assert.equal(pnp.delimiter, '\t');
  assert.equal(pnp.rows.length, 2);
  assert.equal(pnp.rows[0]!.designator, 'C1');
  assert.equal(pnp.rows[0]!.midXMm, 12.5);
  assert.equal(pnp.rows[0]!.midYMm, -14.2);

  const goodZip = buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': SAMPLE_GKO,
    'Drill_PTH_Through.DRL': SAMPLE_DRL,
  });

  // 1. Golden pass
  const okDfm = evaluateDfmManufacturability(goodZip, utf16Buf);
  assert.equal(okDfm.passed, true);
  assert.equal(okDfm.qualifiesJlcPromo100x100, true);
  assert.equal(okDfm.outOfBoundsDesignators.length, 0);

  // 2. Out-of-bounds Pick&Place component caught deterministically
  const badPnp = Buffer.from(
    'Designator,Mid X,Mid Y,Layer,Rotation\nC1,139.7mm,-14.2mm,T,0\n',
    'utf8',
  );
  const oobDfm = evaluateDfmManufacturability(goodZip, badPnp);
  assert.equal(oobDfm.passed, false);
  assert.deepEqual(oobDfm.outOfBoundsDesignators, ['C1']);
  assert.ok(oobDfm.findings.some((f) => f.code === 'DFM_PNP_OUT_OF_BOUNDS'));

  // 3. Missing outline geometry + sub-0.15mm drill caught
  const badZip = buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': 'G04 empty outline*M02*',
    'Drill_PTH_Through.DRL': 'M48\nMETRIC\nT01C0.10\n%\nT01\nX10.0Y-10.0\nM30',
  });
  const badDfm = evaluateDfmManufacturability(badZip, utf16Buf);
  assert.equal(badDfm.passed, false);
  assert.ok(badDfm.findings.some((f) => f.code === 'DFM_OUTLINE_INVALID'));
  assert.ok(badDfm.findings.some((f) => f.code === 'DFM_DRILL_TOO_SMALL'));

  // 4. Failure taxonomy maps DFM_* to DFM_MANUFACTURABILITY
  const mockReport = {
    verdict: 'FAIL',
    layers: [{ layer: 'L4_TOPOLOGY_BOM', verdict: 'FAIL', findings: badDfm.findings }],
  } as unknown as JudgeReport;
  assert.equal(classifyFailure(mockReport).primary, 'DFM_MANUFACTURABILITY');
});
