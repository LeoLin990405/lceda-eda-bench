import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseBomCsv, parseJlcNetlist, resolvePinMatches } from '../eprj3-parser.js';
import { aggregateVerdict, computeDeterministicScore, evaluateL4TopologyBom } from '../judge.js';
import { renderHtmlLeaderboard, renderMarkdownLeaderboard } from '../report-html.js';
import { EventLedger, verifyEventLedger } from '../sandbox.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import { buildVendorLeaderboard, classifyFailure, type TrialSummaryRecord } from '../taxonomy.js';
import type { JudgeReport, LayerResult, TaskAssertions } from '../types.js';

const SAMPLE_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'test-proj',
  components: {
    gge1: {
      props: {
        Designator: 'J1',
        'Manufacturer Part': 'TYPE-C-31-M-12',
        'Supplier Part': 'C165948',
        Value: '',
      },
      pinInfoMap: {
        A4B9: { number: 'A4B9', name: 'VBUS', net: 'VBUS_5V' },
        A5: { number: 'A5', name: 'CC1', net: 'USB_CC1' },
        A1B12: { number: 'A1B12', name: 'GND', net: 'GND' },
      },
    },
    gge2: {
      props: {
        Designator: 'R1',
        'Manufacturer Part': '0603WAF5101T5E',
        'Supplier Part': 'C23186',
        Value: '5.1kΩ',
      },
      pinInfoMap: {
        '2': { number: '2', name: '2', net: 'USB_CC1' },
        '1': { number: '1', name: '1', net: 'GND' },
      },
    },
  },
});

const SAMPLE_ASSERTIONS: TaskAssertions = {
  requiredDesignators: ['J1', 'R1'],
  connections: [
    {
      id: 'cc1',
      description: 'J1.CC1 connects to R1.2',
      mustConnect: [
        { designator: 'J1', pin: 'CC1' },
        { designator: 'R1', pin: '2' },
      ],
    },
  ],
  noShorts: [
    {
      id: 'vbus-gnd',
      description: 'VBUS not shorted to GND',
      pinA: { designator: 'J1', pin: 'VBUS' },
      pinB: { designator: 'J1', pin: 'GND' },
    },
  ],
  bomConstraints: [
    {
      id: 'r1-val',
      designator: 'R1',
      description: 'R1 must be 5.1k',
      expectedPattern: '5\\.1k',
      supplierPartPattern: '^C\\d+$',
    },
  ],
};

test('4-state verdict aggregation never coerces ERROR or INCONCLUSIVE to PASS/FAIL', () => {
  const mk = (layer: LayerResult['layer'], verdict: LayerResult['verdict']): LayerResult => ({
    layer,
    verdict,
    summary: '',
    durationMs: 1,
    metrics: {},
    findings: [],
  });

  assert.equal(aggregateVerdict([mk('L1_FORMAT', 'PASS'), mk('L3_DRC', 'PASS')]), 'PASS');
  assert.equal(aggregateVerdict([mk('L1_FORMAT', 'PASS'), mk('L3_DRC', 'INCONCLUSIVE')]), 'INCONCLUSIVE');
  assert.equal(aggregateVerdict([mk('L1_FORMAT', 'FAIL'), mk('L3_DRC', 'INCONCLUSIVE')]), 'FAIL');
  assert.equal(aggregateVerdict([mk('L1_FORMAT', 'FAIL'), mk('L2_CONSISTENCY_LAYOUT', 'ERROR')]), 'ERROR');
  assert.equal(
    computeDeterministicScore([
      mk('L1_FORMAT', 'PASS'),
      mk('L2_CONSISTENCY_LAYOUT', 'PASS'),
      mk('L3_DRC', 'PASS'),
      mk('L4_TOPOLOGY_BOM', 'PASS'),
      mk('L5_EVIDENCE', 'PASS'),
    ]),
    100,
  );
});

test('parseJlcNetlist and L4 topology/BOM assertions pass on clean netlist', () => {
  const nl = parseJlcNetlist(SAMPLE_NETLIST);
  assert.equal(nl.componentsByDesignator.size, 2);
  assert.equal(resolvePinMatches(nl, 'J1', 'CC1')[0]?.net, 'USB_CC1');

  const res = evaluateL4TopologyBom(nl, SAMPLE_ASSERTIONS);
  assert.equal(res.verdict, 'PASS');
  assert.equal(res.metrics.assertionsFailed, 0);
});

test('L4 deterministically detects broken net, power short, and BOM value drift', () => {
  const brokenNetlist = parseJlcNetlist(
    SAMPLE_NETLIST.replace('"USB_CC1"', '"BROKEN_NET"')
      .replace('"VBUS_5V"', '"GND"')
      .replace('5.1kΩ', '10kΩ'),
  );
  const res = evaluateL4TopologyBom(brokenNetlist, SAMPLE_ASSERTIONS);
  assert.equal(res.verdict, 'FAIL');
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has('NET_DISCONNECTED'));
  assert.ok(codes.has('SHORT_CIRCUIT'));
  assert.ok(codes.has('BOM_VALUE_MISMATCH'));
});

test('parseBomCsv parses tab-separated JLCEDA BOM export', () => {
  const tsv = 'No.\tQuantity\tComment\tDesignator\tFootprint\tValue\tManufacturer Part\tManufacturer\tSupplier Part\tSupplier\n1\t2\t5.1kΩ\tR1,R2\tR0603\t5.1kΩ\t0603WAF5101T5E\tUNI-ROYAL\tC23186\tLCSC\n';
  const rows = parseBomCsv(tsv);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.designators, ['R1', 'R2']);
  assert.equal(rows[0]?.supplierPart, 'C23186');
});

test('SHA-256 hash-linked EventLedger verifies intact chains and catches tampering', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-ledger-test-'));
  try {
    const file = path.join(tmp, 'events.jsonl');
    const ledger = new EventLedger('run-1', file);
    await ledger.record('RUN_START', { task: 'T1' });
    await ledger.record('LAYER_COMPLETE', { layer: 'L1_FORMAT', verdict: 'PASS' });
    await ledger.record('RUN_COMPLETE', { verdict: 'PASS', score: 100 });

    const okRes = await verifyEventLedger(file);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.eventCount, 3);

    // Tamper score from 100 -> 999 in the file
    const tampered = (await readFile(file, 'utf8')).replace('"score":100', '"score":999');
    await writeFile(file, tampered, 'utf8');

    const badRes = await verifyEventLedger(file);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.brokenAtSeq, 2);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('failure taxonomy, Jev Cost-to-Outcome leaderboard, and Editorial HTML renderer work end-to-end', () => {
  const mockReport: JudgeReport = {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'r1',
    timestamp: new Date().toISOString(),
    taskId: 'T1-555-broken-cc1',
    projectPath: '/tmp/a.eprj3',
    cliVersion: '4.1.128',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 1200,
    layers: [
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'FAIL',
        summary: 'short',
        durationMs: 10,
        metrics: {},
        findings: [{ severity: 'error', code: 'SHORT_CIRCUIT', message: 'VBUS shorted to GND' }],
      },
    ],
    artifacts: {},
  };
  assert.equal(classifyFailure(mockReport).primary, 'POWER_SHORT');

  const records: TrialSummaryRecord[] = [
    {
      runId: 'a1',
      timestamp: '2026-12-23T10:00:00Z',
      vendor: 'DeepSeek',
      model: 'deepseek-chat',
      agentKind: 'reference-harness',
      contextMode: 'managed',
      taskId: 'T1-555-broken-cc1',
      verdict: 'PASS',
      score: 100,
      failureMode: 'NONE',
      totalDurationMs: 4000,
      inputTokens: 2000,
      outputTokens: 500,
      estimatedUsd: 0.001,
      turns: 2,
      toolCalls: 3,
      failedToolCalls: 0,
      constraintRetentionPct: 100,
      ledgerVerified: true,
      reproCommand: 'node dist/cli.js run-model --vendor deepseek --task T1-555-broken-cc1 --context-mode managed',
    },
    {
      runId: 'a2',
      timestamp: '2026-12-23T10:01:00Z',
      vendor: 'DeepSeek',
      model: 'deepseek-chat',
      agentKind: 'reference-harness',
      contextMode: 'managed',
      taskId: 'T2-555-prog-resistor',
      verdict: 'ERROR',
      score: 0,
      failureMode: 'INFRA_ERROR',
      totalDurationMs: 2000,
      inputTokens: 0,
      outputTokens: 0,
      estimatedUsd: 0,
      turns: 1,
      toolCalls: 0,
      failedToolCalls: 0,
      constraintRetentionPct: null,
      ledgerVerified: true,
      reproCommand: 'node dist/cli.js run-model --vendor deepseek --task T2-555-prog-resistor --context-mode managed',
    },
  ];

  const rows = buildVendorLeaderboard(records);
  assert.equal(rows.length, 1);
  // ERROR trial must be excluded from trialsScored so pass rate is 1/1 = 100%
  assert.equal(rows[0]?.trialsScored, 1);
  assert.equal(rows[0]?.errorCount, 1);
  assert.equal(rows[0]?.verifiedPassRate, 100);
  assert.equal(rows[0]?.usdPerVerifiedPass, 0.001);

  const md = renderMarkdownLeaderboard(rows, records);
  assert.ok(md.includes('DeepSeek'));
  const html = renderHtmlLeaderboard(rows, records);
  assert.ok(html.includes('#FAF9F5'));
  assert.ok(html.includes('#D97757'));
  assert.ok(html.includes('#嘉立创EDA AI生态热身赛'));
});

test('12-task benchmark registry spans 3 real fixtures and all 5 categories', () => {
  assert.ok(TASK_REGISTRY.length >= 12);
  const fixtures = new Set(TASK_REGISTRY.map((t) => t.fixtureName));
  const cats = new Set(TASK_REGISTRY.map((t) => t.category));
  assert.equal(fixtures.size, 3);
  assert.equal(cats.size, 5);
});
