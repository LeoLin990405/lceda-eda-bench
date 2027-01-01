import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateTaskAgnosticHealth } from '../core/audit-health.js';
import { computeUnifiedBoardScorecard } from '../core/bom-reconcile.js';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import { normalizeConvertedEpcb2, normalizeConvertedEsch2 } from '../core/kicad-bridge.js';
import { parseBomCsv, parseJlcNetlist } from '../core/netlist-parser.js';
import { parseRealWorldStressJson } from '../eval/real-world-parser.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('Real-World Hardening (BUG-RW-01): Pick&Place & BOM TSV parsers survive JLCEDA Pro unescaped inch quotes ("0.05" HEADER")', () => {
  const realWildPnp = [
    '"Designator"\t"Footprint"\t"Mid X"\t"Mid Y"\t"Layer"\t"Rotation"\t"Comment"',
    '"J4"\t"PinHeader_1x06_P1.27mm"\t"74mm"\t"-30.5mm"\t"B"\t"90"\t"0.05" HEADER"',
    '"U6"\t"ST_LSM6DSV"\t"74mm"\t"-44.25mm"\t"B"\t"270"\t"LSM6DSV16XTR"',
  ].join('\n');

  const pnp = parsePickAndPlaceBuffer(Buffer.from(realWildPnp, 'utf8'));
  assert.equal(pnp.rows.length, 2);
  assert.equal(pnp.rows[0]?.designator, 'J4');
  assert.equal(pnp.rows[0]?.midXMm, 74);
  assert.equal(pnp.rows[0]?.midYMm, -30.5);
  assert.equal(pnp.rows[1]?.designator, 'U6');

  const realWildBom = [
    '"Quantity"\t"Designator"\t"Value"\t"Footprint"\t"Supplier Part"',
    '"1"\t"J4"\t"0.05" HEADER"\t"PinHeader_1x06"\t"C123456"',
  ].join('\n');
  const bom = parseBomCsv(realWildBom);
  assert.equal(bom.length, 1);
  assert.deepEqual(bom[0]?.designators, ['J4']);
  assert.equal(bom[0]?.value, '0.05" HEADER');
});

test('Real-World Hardening (BUG-RW-02 & BUG-RW-03): v2 KiCad normalizer repairs layerBrightness, ARC arcType, PCB DIMENSION stubs, dangling WIRE groups, and degenerate RECTs', () => {
  const badEpcb2 = [
    '{"type":"DOCHEAD","ticket":0,"id":"DOCHEAD"}||{"docType":"PCB","version":"2.0"}|',
    '{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{"originX":0,"originY":0,"layerBrightness":0.5}|',
    '{"type":"ARC","ticket":2,"id":"4a6fffc8d2fcb801"}||{"layerId":1,"startX":10,"startY":10,"endX":20,"endY":20,"angle":-90,"width":6}|',
    '{"type":"DIMENSION","ticket":3,"id":"6f32d1137404666e"}||{"layerId":13,"dimensionType":"LENGTH-CONSTRAINT","unit":"","controlDot":[1,2,3,4]}',
  ].join('\n');

  const pcbRes = normalizeConvertedEpcb2(badEpcb2);
  assert.equal(pcbRes.footprintCanvasPatched, 1);
  assert.equal(pcbRes.arcRecordsPatched, 1);
  assert.equal(pcbRes.dimensionStubsRemoved, 1);
  assert.ok(pcbRes.normalizedText.includes('"layerBrightness":"NORMAL"'));
  assert.ok(pcbRes.normalizedText.includes('"arcType":"DOT"'));
  assert.ok(!pcbRes.normalizedText.includes('"type":"DIMENSION"'));

  const badEsch2 = [
    '{"type":"DOCHEAD","ticket":0,"id":"DOCHEAD"}||{"docType":"SCH_PAGE","version":"2.0"}|',
    '{"type":"RECT","ticket":1,"id":"badrect"}||{"dotX1":10,"dotY1":20,"dotX2":10,"dotY2":20}|',
    '{"type":"LINE","ticket":2,"id":"ln1"}||{"startX":0,"startY":0,"endX":50,"endY":0,"lineGroup":"0c07010ec0a1ea66"}|',
    '{"type":"LINE","ticket":3,"id":"ln2"}||{"startX":50,"startY":0,"endX":50,"endY":50,"lineGroup":"0c07010ec0a1ea66"}',
  ].join('\n');

  const schRes = normalizeConvertedEsch2(badEsch2);
  assert.equal(schRes.missingWireGroupsSynthesized, 1);
  assert.equal(schRes.degenerateRectsRemoved, 1);
  assert.ok(schRes.normalizedText.includes('{"type":"WIRE","ticket":0,"id":"0c07010ec0a1ea66"}'));
  assert.ok(!schRes.normalizedText.includes('badrect'));
});

test('Real-World Hardening: audit-health catches same-LCSC conflicts, slow I2C pull-ups & undecoupled IC rails; compositeScore penalizes ACTION_REQUIRED', async () => {
  const netJson = JSON.stringify({
    version: '2.0.0',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '100kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: { '1': { net: 'VCC_3V3' }, '2': { net: 'I2C_SDA' } },
      },
      r2: {
        props: { Designator: 'R2', Value: '4.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: { '1': { net: 'VCC_3V3' }, '2': { net: 'I2C_SCL' } },
      },
      u1: {
        props: { Designator: 'U1', Value: 'BME280', FootprintName: 'LGA-8', 'Supplier Part': 'C92489' },
        pinInfoMap: { '1': { net: 'VCC_3V3' }, '2': { net: 'I2C_SDA' }, '3': { net: 'I2C_SCL' }, '4': { net: 'GND' } },
      },
    },
  });

  const health = evaluateTaskAgnosticHealth(parseJlcNetlist(netJson));
  assert.equal(health.sameLcscConflicts.length, 1);
  assert.equal(health.sameLcscConflicts[0]?.lcscCode, 'C23162');
  assert.deepEqual(health.sameLcscConflicts[0]?.designators, ['R1', 'R2']);

  assert.equal(health.i2cPullupFindings.length, 2);
  const r1Pull = health.i2cPullupFindings.find((x) => x.designator === 'R1')!;
  const r2Pull = health.i2cPullupFindings.find((x) => x.designator === 'R2')!;
  assert.equal(r1Pull.fastModePass, false);
  assert.ok(r1Pull.estRiseTimeNs > 3000);
  assert.equal(r2Pull.fastModePass, true);
  assert.ok(r2Pull.estRiseTimeNs < 300);

  assert.deepEqual(health.undecoupledIcRails, ['VCC_3V3']);

  const badCard = computeUnifiedBoardScorecard({
    workspaceId: 'ws-test',
    boardName: 'TestBoard',
    kind: 'eprj3',
    designAudit: { verdict: 'PASS', score: 100, componentCount: 3, netCount: 4, ledgerVerified: true, failingLayers: [] },
    lcscTruth: { verifiedCount: 2, totalWithLcsc: 3, outOfStockCount: 0, notFoundCount: 1, packageMismatchCount: 0, estimatedBoardBomUsd: 0.5 },
  });
  assert.equal(badCard.overallGate, 'ACTION_REQUIRED');
  assert.equal(badCard.compositeScore, 85);

  const okCard = computeUnifiedBoardScorecard({
    workspaceId: 'ws-test',
    boardName: 'TestBoard',
    kind: 'eprj3',
    designAudit: { verdict: 'PASS', score: 100, componentCount: 3, netCount: 4, ledgerVerified: true, failingLayers: [] },
    lcscTruth: { verifiedCount: 3, totalWithLcsc: 3, outOfStockCount: 0, notFoundCount: 0, packageMismatchCount: 0, estimatedBoardBomUsd: 0.5 },
  });
  assert.equal(okCard.overallGate, 'READY');
  assert.equal(okCard.compositeScore, 100);

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const rawStress = await readFile(path.join(repoRoot, 'reports', 'real-world-stress.json'), 'utf8');
  const stress = parseRealWorldStressJson(rawStress);
  assert.ok(stress, 'real-world-stress.json should satisfy Zod schema');
  assert.equal(stress.summary.boardsTested, 5);
  assert.equal(stress.summary.totalRawUpstreamL1Errors, 1104);
  assert.equal(stress.summary.totalV1HardenedL1Errors, 0);
  assert.equal(stress.summary.infraErrorCountAfterFix, 0);
});
