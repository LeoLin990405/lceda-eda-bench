import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluatePcbLayoutQuality,
  parseEpcb2Geometry,
} from '../core/pcb-layout-quality.js';
import { classifyFailure } from '../core/taxonomy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('P2-D parseEpcb2Geometry extracts real copper track widths, vias, outline & placements from PCB1.epcb2', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb', 'pcb', 'PCB1.epcb2');
  const raw = await readFile(epcb2Path, 'utf8');
  const geom = parseEpcb2Geometry(raw);

  assert.equal(geom.components.length, 9);
  assert.equal(geom.totalTrackSegments, 93);
  assert.equal(geom.totalVias, 8);
  assert.ok(geom.boardOutlineMm && Math.abs(geom.boardOutlineMm.widthMm - 49.2) < 0.05);
  assert.ok(geom.boardOutlineMm && Math.abs(geom.boardOutlineMm.heightMm - 32.74) < 0.05);

  const vdd = geom.tracksByNet.VDD_3V3;
  assert.ok(vdd);
  assert.equal(vdd.segmentCount, 26);
  assert.equal(vdd.minWidthMm, 0.508);

  const c1 = geom.componentsByDesignator.C1;
  const j1 = geom.componentsByDesignator.J1;
  assert.ok(c1 && j1);
  const distC1J1 = Math.hypot(c1.xMm - j1.xMm, c1.yMm - j1.yMm);
  assert.ok(distC1J1 > 7.5 && distC1J1 < 8.0, `Expected C1-J1 ~7.74mm, got ${distC1J1}`);
});

test('P2-D evaluatePcbLayoutQuality passes nominal PCB and catches power neckdown, far decoupling cap, skew & via budget', async () => {
  const epcb2Path = path.join(REPO_ROOT, 'fixtures', 'board-i2c-routed-pcb', 'pcb', 'PCB1.epcb2');
  const raw = await readFile(epcb2Path, 'utf8');
  const geom = parseEpcb2Geometry(raw);

  const strictSpec = {
    minTrackWidthRules: [
      { id: 'pw', description: 'VDD_3V3 >= 0.40mm', netPattern: '^VDD_3V3$', minWidthMm: 0.4 },
    ],
    maxComponentDistanceRules: [
      { id: 'dec', description: 'C1 near J1', designatorA: 'C1', designatorB: 'J1', maxDistanceMm: 10 },
    ],
    maxLengthSkewRules: [
      { id: 'skew', description: 'I2C skew <= 25mm', netA: 'I2C_SDA', netB: 'I2C_SCL', maxSkewMm: 25 },
    ],
    maxViasPerNetRules: [
      { id: 'vias', description: 'I2C vias <= 4', netPattern: '^I2C_', maxVias: 4 },
    ],
  };

  const clean = evaluatePcbLayoutQuality(geom, strictSpec);
  assert.equal(clean.passed, true);
  assert.equal(clean.rulesChecked, 4);
  assert.equal(clean.rulesFailed, 0);

  // Advisory audit mode passes cleanly on nominal board
  const advisory = evaluatePcbLayoutQuality(geom);
  assert.equal(advisory.passed, true);
  assert.equal(advisory.metrics.pcbPowerMinTrackMm, 0.508);

  // Fault 1: shrink a VDD_3V3 segment to 6mil (0.152mm)
  const neckdownRaw = raw.replace(
    /(\{"type":"LINE"[^\n]*"netName":"VDD_3V3"[^\n]*"width":)[+-]?[\d.]+/,
    (_m, prefix: string) => `${prefix}6`,
  );
  const neckRes = evaluatePcbLayoutQuality(parseEpcb2Geometry(neckdownRaw), strictSpec);
  assert.equal(neckRes.passed, false);
  assert.ok(neckRes.findings.some((f) => f.code === 'PCB_PI_TRACE_TOO_NARROW'));

  // Fault 2: swap C1 and C2 placements so C1 sits 15.22mm away from J1
  const swappedRaw = raw
    .split(/\r?\n/)
    .map((l) => {
      if (l.startsWith('{"type":"ATTR"') && l.includes('"key":"Designator"')) {
        if (l.includes('"value":"C1"')) return l.replace('"value":"C1"', '"value":"C2"');
        if (l.includes('"value":"C2"')) return l.replace('"value":"C2"', '"value":"C1"');
      }
      return l;
    })
    .join('\n');
  const swapRes = evaluatePcbLayoutQuality(parseEpcb2Geometry(swappedRaw), strictSpec);
  assert.equal(swapRes.passed, false);
  assert.ok(swapRes.findings.some((f) => f.code === 'PCB_PI_DECOUPLING_TOO_FAR'));

  // Fault 3: tighter skew & via budget catch real routing stats
  const tightSi = evaluatePcbLayoutQuality(geom, {
    maxLengthSkewRules: [
      { id: 'tight-skew', description: 'skew <= 5mm', netA: 'I2C_SDA', netB: 'I2C_SCL', maxSkewMm: 5 },
    ],
    maxViasPerNetRules: [
      { id: 'tight-via', description: 'vias <= 1', netPattern: '^I2C_SCL$', maxVias: 1 },
    ],
  });
  assert.equal(tightSi.passed, false);
  assert.ok(tightSi.findings.some((f) => f.code === 'PCB_SI_LENGTH_SKEW'));
  assert.ok(tightSi.findings.some((f) => f.code === 'PCB_SI_EXCESS_VIAS'));

  const tax = classifyFailure({
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'pi-tax',
    timestamp: new Date().toISOString(),
    taskId: 'T6-pcb-power-trace-neckdown',
    projectPath: '/tmp/p.eprj3',
    cliVersion: '4.1.128',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 100,
    layers: [{ layer: 'L4_TOPOLOGY_BOM', verdict: 'FAIL', summary: 'pi', durationMs: 1, metrics: {}, findings: neckRes.findings }],
    artifacts: {},
  });
  assert.equal(tax.primary, 'PCB_PI_SI_VIOLATION');
});
