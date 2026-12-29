import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateL4TopologyBom } from '../core/l4-assertions.js';
import { parseBomCsv, parseJlcNetlist, resolvePinMatches } from '../core/netlist-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { JudgeReport, LayerResult, TaskAssertions } from '../core/types.js';
import { aggregateVerdict, computeDeterministicScore } from '../core/verdict.js';
import { buildVendorLeaderboard } from '../eval/edd-metrics.js';
import { renderHtmlLeaderboard, renderMarkdownLeaderboard } from '../report/html-editorial.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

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

test('4-state verdict aggregation and weighted deterministic score', () => {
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

test('pure JLC netlist parser, BOM CSV parser, and L4 topology/no-short/BOM checks', () => {
  const nl = parseJlcNetlist(SAMPLE_NETLIST);
  assert.equal(resolvePinMatches(nl, 'J1', 'CC1')[0]?.net, 'USB_CC1');
  assert.equal(evaluateL4TopologyBom(nl, SAMPLE_ASSERTIONS).verdict, 'PASS');

  const broken = parseJlcNetlist(
    SAMPLE_NETLIST.replace('"USB_CC1"', '"BROKEN_NET"')
      .replace('"VBUS_5V"', '"GND"')
      .replace('5.1kΩ', '10kΩ'),
  );
  const res = evaluateL4TopologyBom(broken, SAMPLE_ASSERTIONS);
  assert.equal(res.verdict, 'FAIL');
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has('NET_DISCONNECTED'));
  assert.ok(codes.has('SHORT_CIRCUIT'));
  assert.ok(codes.has('BOM_VALUE_MISMATCH'));

  const tsv = 'No.\tQuantity\tComment\tDesignator\tFootprint\tValue\tManufacturer Part\tManufacturer\tSupplier Part\tSupplier\n1\t2\t5.1kΩ\tR1,R2\tR0603\t5.1kΩ\t0603WAF5101T5E\tUNI-ROYAL\tC23186\tLCSC\n';
  assert.equal(parseBomCsv(tsv)[0]?.supplierPart, 'C23186');
});

test('failure taxonomy, 60-task 7-board 10-category registry, and Claude.app Editorial HTML renderer', () => {
  assert.equal(TASK_REGISTRY.length, 60);
  assert.equal(new Set(TASK_REGISTRY.map((t) => t.fixtureName)).size, 7);
  assert.equal(new Set(TASK_REGISTRY.map((t) => t.category)).size, 10);

  const shortReport: JudgeReport = {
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
  assert.equal(classifyFailure(shortReport).primary, 'POWER_SHORT');

  const rows = buildVendorLeaderboard([]);
  assert.ok(renderMarkdownLeaderboard(rows, []).includes('#嘉立创EDA AI生态热身赛'));
  const html = renderHtmlLeaderboard(rows, []);
  assert.ok(html.includes('#F2F4F1') && html.includes('#0B5E42') && html.includes('#B85D19'));
});
