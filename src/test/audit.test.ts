import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateTaskAgnosticHealth } from '../core/audit-health.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { EdaDriverPort } from '../core/types.js';
import { auditProject } from '../runners/project-auditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SAMPLE_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'audit-unit-test',
  components: {
    u1: {
      props: {
        Designator: 'U1',
        Value: 'AMS1117-3.3',
        'Manufacturer Part': 'AMS1117-3.3',
        'Supplier Part': 'C6186',
        FootprintName: 'SOT-223',
      },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: '+3V3' },
        '3': { number: '3', name: 'VIN', net: 'VBUS_5V' },
      },
    },
    r1: {
      props: {
        Designator: 'R1',
        Value: '',
        'Manufacturer Part': '0603-R',
        'Supplier Part': '',
        FootprintName: 'R0603',
      },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: '+3V3' },
        '2': { number: '2', name: '2', net: 'FLOATING_NET' },
      },
    },
    c1: {
      props: {
        Designator: 'C1',
        Value: '10uF',
        'Manufacturer Part': 'CL10A106KP8NNNC',
        'Supplier Part': 'C19702',
        FootprintName: 'C0603',
      },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'GND' },
        '2': { number: '2', name: '2', net: '' },
      },
    },
  },
});

test('F1 pure audit-health detects power rails, dangling single-pin nets, missing LCSC & passive values', () => {
  const nl = parseJlcNetlist(SAMPLE_NETLIST);
  const h = evaluateTaskAgnosticHealth(nl);
  assert.equal(h.componentCount, 3);
  assert.equal(h.netCount, 4);
  assert.deepEqual(h.powerNets, ['+3V3', 'GND', 'VBUS_5V']);
  assert.equal(h.danglingNets.length, 2); // FLOATING_NET and VBUS_5V each have 1 pin
  assert.ok(h.danglingNets.some((d) => d.net === 'FLOATING_NET' && d.connectedPin.startsWith('R1.2')));
  assert.equal(h.unconnectedPinCount, 1); // C1 pin 2
  assert.deepEqual(h.missingLcscDesignators, ['R1']);
  assert.deepEqual(h.missingPassiveValueDesignators, ['R1']);
});

test('F1 auditProject isolates sandbox, generates portable HTML certificate + verified SHA-256 ledger, and cleans up', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f1-audit-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const sandboxRoot = path.join(tmp, 'sandboxes');
  process.env.EDA_BENCH_SANDBOX_ROOT = sandboxRoot;

  let seenSandboxPath = '';
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 1, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      return {
        ok: true,
        value: {
          projectUuid: 'mock-uuid',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 3, overlaps: [] },
          drcViolations: [],
          netlistText: SAMPLE_NETLIST,
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,U1,AMS1117-3.3,C6186\n',
          pngBase64: Buffer.from('fake-png-bytes').toString('base64'),
          exportErrors: {},
        } as never,
      };
    },
    async withHeadlessSession(projectPath, fn, hooks) {
      seenSandboxPath = projectPath ?? '';
      await hooks?.onOpen?.('mock-audit-sid');
      try {
        return await fn('mock-audit-sid');
      } finally {
        await hooks?.onClose?.('mock-audit-sid', true);
      }
    },
  };

  try {
    // Pass directory path directly (tests directory auto-discovery of single .eprj3)
    const fixtureDir = path.join(REPO_ROOT, 'fixtures', 'board-ldo-3v3-power');
    const outDir = path.join(tmp, 'out');
    const res = await auditProject({
      projectPath: fixtureDir,
      outDir,
      runId: 'audit-unit-1',
      driver: mockDriver,
      cliVersionOverride: '4.1.128-mock',
    });

    assert.equal(res.summary.verdict, 'PASS');
    assert.equal(res.summary.score, 100);
    assert.equal(res.summary.componentCount, 3);
    assert.equal(res.summary.danglingNetCount, 2);
    assert.equal(res.summary.missingLcscCount, 1);
    assert.equal(res.summary.ledgerVerified, true);
    assert.ok(res.summary.ledgerRootHash.length === 64);

    // Must have operated on sandbox copy, NEVER directly on fixtureDir
    assert.ok(seenSandboxPath.startsWith(sandboxRoot), 'Audit must run inside isolated sandbox');
    assert.ok(!seenSandboxPath.startsWith(fixtureDir), 'Audit must never touch source fixture directory');

    // Sandbox directory must be cleaned up after audit
    let sandboxStillExists = true;
    try {
      await access(path.dirname(seenSandboxPath));
    } catch {
      sandboxStillExists = false;
    }
    assert.equal(sandboxStillExists, false, 'Sandbox must be removed in finally');

    // Self-contained HTML certificate must exist with embedded base64 PNG & SHA-256 root hash
    const html = await readFile(res.summary.certificateHtmlPath, 'utf8');
    assert.ok(html.includes('EDA-Bench Deterministic Audit Certificate'));
    assert.ok(html.includes('data:image/png;base64,'));
    assert.ok(html.includes(res.summary.ledgerRootHash));
    assert.ok(html.includes('FLOATING_NET'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
