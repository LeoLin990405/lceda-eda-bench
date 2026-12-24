import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeHardwareDiff } from '../core/hardware-diff.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { executeMcpTool } from '../mcp/tools.js';
import { runDiffJudge } from '../runners/diff-judge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const BASE_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'diff-base',
  components: {
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-3.3', 'Supplier Part': 'C6186', FootprintName: 'SOT-223' },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
      },
    },
    r1: {
      props: { Designator: 'R1', Value: '4.7k', 'Supplier Part': 'C23162', FootprintName: 'R0603' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'I2C_SDA' },
      },
    },
  },
});

const HEAD_MUTATED_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'diff-head',
  components: {
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-5.0', 'Supplier Part': 'C6187', FootprintName: 'SOT-223' },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
      },
    },
    r1: {
      props: { Designator: 'R1', Value: '10k', 'Supplier Part': 'C25804', FootprintName: 'R0603' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'I2C_SDA_BROKEN' },
      },
    },
  },
});

function makeReport(overrides: Partial<JudgeReport> & { l3Verdict?: 'PASS' | 'FAIL' | 'ERROR'; ratlines?: number; drcFindings?: JudgeReport['layers'][number]['findings'] }): JudgeReport {
  const verdict = overrides.verdict ?? 'PASS';
  const l3Verdict = overrides.l3Verdict ?? (verdict === 'PASS' ? 'PASS' : verdict === 'FAIL' ? 'FAIL' : 'ERROR');
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: overrides.runId ?? 'r',
    timestamp: '2026-12-24T00:00:00.000Z',
    taskId: null,
    projectPath: '/tmp/p.eprj3',
    cliVersion: '4.1.128',
    verdict,
    score: overrides.score ?? (verdict === 'PASS' ? 100 : 60),
    totalDurationMs: 1000,
    layers: [
      { layer: 'L1_FORMAT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      { layer: 'L2_CONSISTENCY_LAYOUT', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
      {
        layer: 'L3_DRC',
        verdict: l3Verdict,
        summary: l3Verdict === 'PASS' ? 'ok' : 'drc failed',
        durationMs: 10,
        metrics: { pcbDrcErrorCount: l3Verdict === 'FAIL' ? 1 : 0, pcbRatlineCount: overrides.ratlines ?? 0 },
        findings: overrides.drcFindings ?? [],
      },
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'PASS',
        summary: 'ok',
        durationMs: 10,
        metrics: { pcbMissingFootprints: 0, pcbGerberBytes: 20000, pcbPickAndPlaceBytes: 8000 },
        findings: [],
      },
      { layer: 'L5_EVIDENCE', verdict: 'PASS', summary: 'ok', durationMs: 10, metrics: {}, findings: [] },
    ],
    artifacts: {},
  };
}

test('F4 pure computeHardwareDiff detects REGRESSION, IMPROVED, PASS_UNCHANGED, immutable drift, and ERROR isolation', () => {
  const basePass = makeReport({ verdict: 'PASS', score: 100, ratlines: 0 });
  const headFail = makeReport({
    verdict: 'FAIL',
    score: 65,
    ratlines: 2,
    drcFindings: [{ severity: 'error', code: 'PCB_RATLINES_UNROUTED', message: '2 unrouted ratline(s)', location: 'PCB1' }],
  });

  // 1. Regression + BOM/Netlist semantic diff + Immutable Guardrail Drift
  const reg = computeHardwareDiff({
    baseLabel: 'v1',
    headLabel: 'v2',
    baseReport: basePass,
    headReport: headFail,
    baseNetlist: parseJlcNetlist(BASE_NETLIST),
    headNetlist: parseJlcNetlist(HEAD_MUTATED_NETLIST),
    immutableDesignators: ['U1'],
    includePcb: true,
  });
  assert.equal(reg.gateVerdict, 'REGRESSION');
  assert.equal(reg.scoreDelta, -35);
  assert.equal(reg.newFindings.length, 1);
  assert.equal(reg.resolvedFindings.length, 0);
  assert.equal(reg.modifiedComponents.length, 2);
  assert.equal(reg.immutableViolations.length, 1);
  assert.equal(reg.immutableViolations[0]!.designator, 'U1');
  assert.deepEqual(reg.addedNets, ['I2C_SDA_BROKEN']);
  assert.deepEqual(reg.removedNets, ['I2C_SDA']);
  assert.equal(reg.pcbDelta.ratlineDelta, 2);

  // 2. Improved (base FAIL -> head PASS)
  const imp = computeHardwareDiff({
    baseLabel: 'broken',
    headLabel: 'fixed',
    baseReport: headFail,
    headReport: basePass,
    includePcb: true,
  });
  assert.equal(imp.gateVerdict, 'IMPROVED');
  assert.equal(imp.scoreDelta, 35);
  assert.equal(imp.newFindings.length, 0);
  assert.equal(imp.resolvedFindings.length, 1);
  assert.equal(imp.pcbDelta.ratlineDelta, -2);

  // 3. Pass Unchanged
  const same = computeHardwareDiff({
    baseLabel: 'v1',
    headLabel: 'v1-copy',
    baseReport: basePass,
    headReport: basePass,
  });
  assert.equal(same.gateVerdict, 'PASS_UNCHANGED');
  assert.equal(same.scoreDelta, 0);

  // 4. Infra ERROR never misclassified as PR REGRESSION (INV-EDD-1 / INV-NDD-2)
  const infraErr = computeHardwareDiff({
    baseLabel: 'v1',
    headLabel: 'v2-crash',
    baseReport: basePass,
    headReport: makeReport({ verdict: 'ERROR', score: 0, l3Verdict: 'ERROR' }),
  });
  assert.equal(infraErr.gateVerdict, 'ERROR');
});

test('F4 runDiffJudge + MCP eda_diff_judge isolate sandboxes and emit JSON/MD/HTML + dual verified ledgers', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f4-diff-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  let invokeCall = 0;
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      invokeCall++;
      const isBase = invokeCall % 2 === 1;
      return {
        ok: true,
        value: {
          projectUuid: isBase ? 'base-uuid' : 'head-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 2, overlaps: [] },
          drcViolations: isBase ? [] : [{ type: 'error', rule: 'NET_OPEN', message: 'Simulated head regression' }],
          netlistText: isBase ? BASE_NETLIST : HEAD_MUTATED_NETLIST,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,U1,AMS1117-3.3,C6186\n',
          pngBase64: Buffer.from(isBase ? 'base-png' : 'head-png').toString('base64'),
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      await hooks?.onOpen?.('diff-sid');
      try {
        return await fn('diff-sid');
      } finally {
        await hooks?.onClose?.('diff-sid', true);
      }
    },
  };

  try {
    const outDir = path.join(tmp, 'diff-out');
    const fixture = path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus');
    const res = await runDiffJudge({
      baseProjectPath: fixture,
      headProjectPath: fixture,
      outDir,
      immutableDesignators: ['U1'],
      driver: mockDriver,
      cliVersionOverride: '4.1.128-mock',
    });

    assert.equal(res.diff.gateVerdict, 'REGRESSION');
    assert.equal(res.base.ledger.ok, true);
    assert.equal(res.head.ledger.ok, true);
    assert.equal(res.diff.immutableViolations.length, 1);
    await access(res.diffJsonPath);
    await access(res.diffMdPath);
    await access(res.diffHtmlPath);
    const html = await readFile(res.diffHtmlPath, 'utf8');
    assert.ok(html.includes('REGRESSION'));
    assert.ok(html.includes('Immutable Guardrail Drift'));

    // Also verify MCP eda_diff_judge tool
    const mcpRes = await executeMcpTool(
      'eda_diff_judge',
      {
        basePath: fixture,
        headPath: fixture,
        immutableDesignators: ['U1'],
        outDir: path.join(tmp, 'mcp-diff-out'),
      },
      { driver: mockDriver, cliVersionOverride: '4.1.128-mock' },
    );
    const parsed = JSON.parse(mcpRes.content[0]!.text);
    assert.equal(parsed.diff.gateVerdict, 'REGRESSION');
    assert.equal(parsed.baseLedgerVerified, true);
    assert.equal(parsed.headLedgerVerified, true);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
