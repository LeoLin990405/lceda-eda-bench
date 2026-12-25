import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import {
  evaluateCrossSheetPorts,
  evaluatePinContract,
  extractCrossSheetTopology,
  parseFirmwarePinHeader,
  parsePinContractJson,
} from '../core/pin-contract.js';
import { classifyFailure } from '../core/taxonomy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makePinNetlist(swapI2c = false): string {
  return JSON.stringify({
    version: '2.0.0',
    projectId: 'v080-pin-test',
    components: {
      j2: {
        props: { Designator: 'J2' },
        pinInfoMap: {
          '3': { number: '3', name: '3', net: 'USB_DP' },
          '4': { number: '4', name: '4', net: 'USB_DM' },
        },
      },
      j101: {
        props: { Designator: 'J101' },
        pinInfoMap: {
          '1': { number: '1', name: '1', net: 'VDD_3V3' },
          '2': { number: '2', name: '2', net: 'GND' },
          '3': { number: '3', name: '3', net: swapI2c ? 'I2C_SCL' : 'I2C_SDA' },
          '4': { number: '4', name: '4', net: swapI2c ? 'I2C_SDA' : 'I2C_SCL' },
        },
      },
    },
  });
}

test('v0.8.0 pure firmware pins.h / JSON contract parser & verifier catches SDA/SCL swaps, missing pins & conflicts', async () => {
  const headerText = await readFile(
    path.join(REPO_ROOT, 'fixtures', 'board-usb-power-sensor-pcb', 'firmware', 'pins.h'),
    'utf8',
  );
  const bindings = parseFirmwarePinHeader(headerText);
  assert.equal(bindings.length, 6);

  const cleanNl = parseJlcNetlist(makePinNetlist(false));
  const okRes = evaluatePinContract(cleanNl, { enabled: true, forbidSharedPinConflicts: true, bindings });
  assert.equal(okRes.passed, true);
  assert.equal(okRes.checkedCount, 6);
  assert.equal(okRes.failedCount, 0);

  // Swap SDA/SCL in schematic -> must catch 2 PIN_CONTRACT_NET_MISMATCH errors
  const swappedNl = parseJlcNetlist(makePinNetlist(true));
  const badRes = evaluatePinContract(swappedNl, { enabled: true, forbidSharedPinConflicts: true, bindings });
  assert.equal(badRes.passed, false);
  assert.equal(badRes.failedCount, 2);
  assert.ok(badRes.findings.every((f) => f.code === 'PIN_CONTRACT_NET_MISMATCH'));

  // JSON contract with duplicate physical pin conflict + missing pin
  const conflictSpec = parsePinContractJson(
    JSON.stringify({
      bindings: [
        { macro: 'PIN_A', designator: 'J2', pin: '3', expectedNet: 'USB_DP' },
        { macro: 'PIN_B', designator: 'J2', pin: '3', expectedNet: 'USB_DM' },
        { macro: 'PIN_GHOST', designator: 'U99', pin: '1', expectedNet: 'SPI_CS' },
      ],
    }),
  );
  const conflictRes = evaluatePinContract(cleanNl, conflictSpec);
  assert.equal(conflictRes.passed, false);
  const codes = new Set(conflictRes.findings.map((f) => f.code));
  assert.ok(codes.has('PIN_CONTRACT_CONFLICT'));
  assert.ok(codes.has('PIN_CONTRACT_PIN_MISSING'));

  // Failure taxonomy maps PIN_CONTRACT_* to PIN_CONTRACT_DRIFT
  const tax = classifyFailure({
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'pin-tax',
    timestamp: new Date().toISOString(),
    taskId: null,
    projectPath: '/tmp/a.eprj3',
    cliVersion: '4.1.128',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 1,
    layers: [
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'FAIL',
        summary: 'pin swap',
        durationMs: 1,
        metrics: {},
        findings: badRes.findings,
      },
    ],
    artifacts: {},
  });
  assert.equal(tax.primary, 'PIN_CONTRACT_DRIFT');
});

test('v0.8.0 pure cross-sheet hierarchical port verifier parses real P1/P2 .esch2 and catches breaks & duplicate designators', async () => {
  const dir = path.join(REPO_ROOT, 'fixtures', 'board-multisheet-sensor-node', 'sch', 'Schematic1');
  const p1 = await readFile(path.join(dir, 'P1.esch2'), 'utf8');
  const p2 = await readFile(path.join(dir, 'P2.esch2'), 'utf8');

  const cleanTopo = extractCrossSheetTopology([
    { name: 'P1.esch2', text: p1 },
    { name: 'P2.esch2', text: p2 },
  ]);
  const cleanEval = evaluateCrossSheetPorts(cleanTopo, {
    enabled: true,
    minSheets: 2,
    requiredCrossSheetNets: ['VDD_3V3', 'GND'],
    forbidDuplicateDesignators: true,
  });
  assert.equal(cleanEval.passed, true);
  assert.ok(cleanEval.sharedNets.includes('VDD_3V3'));
  assert.ok(cleanEval.sharedNets.includes('GND'));
  assert.equal(cleanEval.duplicateDesignators.length, 0);

  // Break VDD_3V3 on P2 -> HIERARCHY_CROSS_SHEET_BREAK
  const brokenP2 = p2.replaceAll('"VDD_3V3"', '"VDD_3V3_ORPHAN"');
  const brokenEval = evaluateCrossSheetPorts(
    extractCrossSheetTopology([
      { name: 'P1.esch2', text: p1 },
      { name: 'P2.esch2', text: brokenP2 },
    ]),
    { enabled: true, minSheets: 2, requiredCrossSheetNets: ['VDD_3V3', 'GND'] },
  );
  assert.equal(brokenEval.passed, false);
  assert.ok(brokenEval.findings.some((f) => f.code === 'HIERARCHY_CROSS_SHEET_BREAK'));

  // Duplicate designator across P1 and P2 (passing P1 twice) -> HIERARCHY_DUPLICATE_DESIGNATOR
  const dupEval = evaluateCrossSheetPorts(
    extractCrossSheetTopology([
      { name: 'P1.esch2', text: p1 },
      { name: 'P1_dup.esch2', text: p1 },
    ]),
    { enabled: true, forbidDuplicateDesignators: true },
  );
  assert.equal(dupEval.passed, false);
  assert.ok(dupEval.findings.some((f) => f.code === 'HIERARCHY_DUPLICATE_DESIGNATOR'));
});
