import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { aggregateVerdict, computeDeterministicScore } from '../core/verdict.js';
import { evaluatePreWriteGate, type HardwareDecisionRecord } from '../core/decision-guard.js';
import { decideRepairLoopStep } from '../core/repair-loop.js';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { parseFormalCertificateJson } from '../eval/scorecard-parser.js';
import { renderCalibrationPortalHtml, renderTaskCatalogHtml } from '../report/portal-pages.js';
import { renderHtmlLeaderboard } from '../report/html-editorial.js';
import { renderStudioHtml } from '../studio/studio-ui.js';
import { WORKBENCH_CLIENT_JS } from '../report/workbench-script.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import type { JudgeReport, LayerResult } from '../core/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function layer(id: LayerResult['layer'], verdict: LayerResult['verdict']): LayerResult {
  return { layer: id, verdict, summary: 't', durationMs: 1, metrics: {}, findings: [] };
}

test('Day10 Formal Hardening (BUG-FV-01): duplicate LayerId entries never overflow computeDeterministicScore above 100', () => {
  const dupLayers: LayerResult[] = [
    layer('L1_FORMAT', 'PASS'),
    layer('L1_FORMAT', 'PASS'),
    layer('L1_FORMAT', 'PASS'),
    layer('L1_FORMAT', 'PASS'),
    layer('L3_DRC', 'PASS'),
  ];
  assert.equal(aggregateVerdict(dupLayers), 'PASS');
  const score = computeDeterministicScore(dupLayers);
  assert.equal(score, 45, 'L1(20) + L3(25) deduplicated = 45, not 105');
  assert.ok(score >= 0 && score <= 100);

  // Worst-case precedence per layer: FAIL overrides PASS on duplicate L4
  const mixed = [layer('L4_TOPOLOGY_BOM', 'PASS'), layer('L4_TOPOLOGY_BOM', 'FAIL')];
  assert.equal(computeDeterministicScore(mixed), 0);
});

test('Day10 Formal Hardening (BUG-FV-02 & BUG-FV-03): decision-guard blocks lowercase/whitespace designator, lowercase attr keys & spaced-JSON replace_token', () => {
  const decisions: HardwareDecisionRecord[] = [
    {
      id: 'DEC-U1',
      createdAt: '2026-12-31T00:00:00Z',
      status: 'active',
      targetType: 'component',
      targetId: 'U1',
      rule: { kind: 'lock_component', allowValueChange: false, allowMove: false, allowDelete: false },
      rationale: 'LDO locked',
      sourceQuote: 'Keep U1 untouched',
      author: 'human',
    },
    {
      id: 'DEC-R1',
      createdAt: '2026-12-31T00:00:00Z',
      status: 'active',
      targetType: 'component',
      targetId: 'R1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: '4\\.7k' },
      rationale: 'I2C 400kHz pullup',
      sourceQuote: 'R1 must stay 4.7k',
      author: 'human',
    },
    {
      id: 'DEC-NET',
      createdAt: '2026-12-31T00:00:00Z',
      status: 'active',
      targetType: 'net',
      targetId: 'I2C_SDA',
      rule: { kind: 'forbid_token_edit', forbiddenTokens: ['I2C_SDA'] },
      rationale: 'Protect bus label',
      sourceQuote: 'Never rename I2C_SDA',
      author: 'human',
    },
  ];

  assert.equal(
    evaluatePreWriteGate(decisions, { kind: 'override_attr', designator: ' u1 ', overrides: { Value: 'BAD' } }).allowed,
    false,
  );
  assert.equal(
    evaluatePreWriteGate(decisions, { kind: 'override_attr', designator: 'r1', overrides: { value: '100k' } }).allowed,
    false,
  );
  assert.equal(
    evaluatePreWriteGate(decisions, { kind: 'delete_component', designator: 'u1' }).allowed,
    false,
  );
  assert.equal(
    evaluatePreWriteGate(decisions, {
      kind: 'replace_token',
      find: '"value": "U1"',
      replaceWith: '"value": "U99"',
    }).allowed,
    false,
  );
  assert.equal(
    evaluatePreWriteGate(decisions, {
      kind: 'replace_token',
      find: 'i2c_sda',
      replaceWith: 'i2c_broken',
    }).allowed,
    false,
  );
});

test('Day10 Formal Hardening (BUG-FV-04): Conductor repair loop never promotes INCONCLUSIVE candidate into checkpoint', () => {
  const baseRep: JudgeReport = {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'b',
    taskId: 'T1',
    timestamp: '2026-12-31T00:00:00Z',
    projectPath: '/tmp/b.eprj3',
    cliVersion: '4.1.148',
    verdict: 'FAIL',
    score: 45,
    totalDurationMs: 100,
    layers: [],
    artifacts: { reportJsonPath: '', reportMdPath: '' },
  };
  const candRep: JudgeReport = { ...baseRep, verdict: 'INCONCLUSIVE', score: 50 };
  const diff = computeHardwareDiff({
    baseLabel: 'baseline',
    headLabel: 'candidate',
    baseReport: baseRep,
    headReport: candRep,
  });
  const step = decideRepairLoopStep({
    attempt: 1,
    maxAttempts: 3,
    baselineReport: baseRep,
    candidateReport: candRep,
    diff,
  });
  assert.equal(step.action, 'ROLLBACK_AND_RETRY');
});

test('Day10 Formal Verification Certificate: Zod parser validates real JSON, Lean 4 has 0 sorry, and Portal v4 renders certificate card', async () => {
  const certRaw = await readFile(
    path.join(REPO_ROOT, 'reports', 'formal-verification-certificate.json'),
    'utf8',
  );
  const cert = parseFormalCertificateJson(certRaw);
  assert.ok(cert, 'reports/formal-verification-certificate.json must parse cleanly');
  assert.equal(cert.allPassed, true);
  assert.equal(cert.summary.enginesPassed, 5);
  assert.equal(cert.summary.leanSorryCount, 0);
  assert.ok(cert.summary.leanTheoremsProved >= 8);
  assert.ok(cert.summary.tlcStatesGenerated >= 100);
  assert.equal(cert.bugsCaughtAndFixed.length, 4);

  const leanSrc = await readFile(
    path.join(REPO_ROOT, 'formal', 'lean', 'EdaBenchFormal', 'JudgeAxioms.lean'),
    'utf8',
  );
  assert.doesNotMatch(leanSrc, /\bsorry\b/, 'Lean 4 proof file must contain zero sorry');

  const html = renderCalibrationPortalHtml([], [], [], [], cert);
  assert.match(html, /id="formalVerificationCert"/);
  assert.match(html, /MACHINE-CHECKED · 0 SORRY/);
  assert.match(html, /formal-pipeline/);
  assert.match(html, /BUG-FV-01/);
  assert.match(html, /BUG-FV-04/);

  const tasksHtml = renderTaskCatalogHtml(TASK_REGISTRY);
  assert.match(tasksHtml, /cov-table/);
  assert.match(tasksHtml, /hero-bench/);

  // Verify separated Bilingual CN + EN Cloud Portal + Official JLCEDA SVG logos + Local Studio CN/EN
  const enLb = renderHtmlLeaderboard([], [], undefined, 'en');
  assert.match(enLb, /lang="en"/);
  assert.match(enLb, /Cloud Portal/);
  assert.match(enLb, /data:image\/svg\+xml;base64,/);
  const enCal = renderCalibrationPortalHtml([], [], [], [], cert, 'en');
  assert.match(enCal, /href="\.\.\/formal-verification-certificate\.json"/);
  const studioHtml = renderStudioHtml();
  assert.match(studioHtml, /studio-lang-switch/);
  assert.match(studioHtml, /jlc-cn-dark/);
  assert.match(studioHtml, /jlc-en-dark/);

  // Portal v5/v7 interactive Pareto + Heatmap + Failure Taxonomy client script compiles cleanly
  assert.doesNotThrow(() => new vm.Script(WORKBENCH_CLIENT_JS));
});
