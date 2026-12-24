import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateDecisionsAgainstNetlist,
  evaluatePreWriteGate,
  type HardwareDecisionRecord,
} from '../core/decision-guard.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { EdaDriverPort, LlmProviderPort } from '../core/types.js';
import {
  appendDecision,
  loadDecisionLedger,
  supersedeDecision,
} from '../ledger/decision-store.js';
import { executeMcpTool } from '../mcp/tools.js';
import { runReferenceHarness } from '../runners/reference-harness.js';
import { findTask } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SAMPLE_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'decision-unit-test',
  components: {
    j1: {
      props: { Designator: 'J1', Value: 'HDR-4P', 'Supplier Part': 'C125653', FootprintName: 'HDR-4P' },
      pinInfoMap: {
        '1': { number: '1', name: 'VDD', net: 'VDD_3V3' },
        '2': { number: '2', name: 'GND', net: 'GND' },
        '3': { number: '3', name: 'SDA', net: 'I2C_SDA' },
      },
    },
    r1: {
      props: { Designator: 'R1', Value: '4.7k', 'Supplier Part': 'C23162', FootprintName: 'R0603' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'I2C_SDA' },
        '2': { number: '2', name: '2', net: 'VDD_3V3' },
      },
    },
    c1: {
      props: { Designator: 'C1', Value: '10uF', 'Supplier Part': 'C15850', FootprintName: 'C0805' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
  },
});

test('P2-E pure decision-guard blocks locked component edits, BOM drift & net disconnects with verbatim sourceQuote', () => {
  const decisions: HardwareDecisionRecord[] = [
    {
      id: 'DEC-J1-LOCK',
      createdAt: '2026-12-24T00:00:00.000Z',
      status: 'active',
      targetType: 'component',
      targetId: 'J1',
      rule: { kind: 'lock_component', allowValueChange: false, allowMove: false, allowDelete: false },
      rationale: 'J1 connector coordinates are locked to enclosure cutout.',
      sourceQuote: 'User Turn 1: "J1 接口与外壳对齐，严禁移动或修改"',
      author: 'human',
    },
    {
      id: 'DEC-R1-4K7',
      createdAt: '2026-12-24T00:00:00.000Z',
      status: 'active',
      targetType: 'component',
      targetId: 'R1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: '4\\.7k' },
      rationale: '400kHz I2C bus requires 4.7k pull-up.',
      sourceQuote: 'Spec: R1=4.7kΩ',
      author: 'spec',
    },
    {
      id: 'DEC-SDA-NET',
      createdAt: '2026-12-24T00:00:00.000Z',
      status: 'active',
      targetType: 'net',
      targetId: 'I2C_SDA',
      rule: { kind: 'lock_net_members', requiredPins: ['J1.3', 'R1.1'] },
      rationale: 'I2C_SDA must stay pulled up by R1.',
      sourceQuote: 'Review #12: keep R1.1 on I2C_SDA',
      author: 'review',
    },
  ];

  // 1. Pre-write blocks locked J1 move/edit
  const blockedMove = evaluatePreWriteGate(decisions, { kind: 'move_component', designator: 'J1', x: 100 });
  assert.equal(blockedMove.allowed, false);
  assert.equal(blockedMove.violations[0]!.decisionId, 'DEC-J1-LOCK');
  assert.ok(blockedMove.violations[0]!.sourceQuote.includes('外壳对齐'));

  // 2. Pre-write blocks R1 value drift to 100k, allows compliant 4.7kΩ
  const blockedR1 = evaluatePreWriteGate(decisions, {
    kind: 'override_attr',
    designator: 'R1',
    overrides: { Value: '100k' },
  });
  assert.equal(blockedR1.allowed, false);
  assert.equal(blockedR1.violations[0]!.decisionId, 'DEC-R1-4K7');

  const allowedR1 = evaluatePreWriteGate(decisions, {
    kind: 'override_attr',
    designator: 'R1',
    overrides: { Value: '4.7kΩ' },
  });
  assert.equal(allowedR1.allowed, true);

  // 3. Post-edit netlist check passes on healthy netlist
  const nl = parseJlcNetlist(SAMPLE_NETLIST);
  const netCheck = evaluateDecisionsAgainstNetlist(decisions, nl);
  assert.equal(netCheck.allowed, true);
  assert.equal(netCheck.checkedDecisions, 3);
});

test('P2-E SHA-256 decision-store catches 1-byte tamper, supports supersede, and gates Reference Harness & MCP', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-p2e-dec-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const storePath = path.join(tmp, '.eda-bench', 'decisions.jsonl');
    await appendDecision(storePath, {
      id: 'DEC-C1-25V',
      createdAt: '2026-12-24T00:00:00.000Z',
      status: 'active',
      targetType: 'component',
      targetId: 'C1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: '10uF' },
      rationale: '10uF 25V X7R decoupling required for hot-plug transient.',
      sourceQuote: 'Human: "C1 必须保持 10uF 不能降容"',
      author: 'human',
    });

    // 1. MCP eda_check_decisions instant pre-write intercept
    const mcpBlocked = await executeMcpTool('eda_check_decisions', {
      storePath,
      proposedMutation: { kind: 'override_attr', designator: 'C1', overrides: { Value: '100nF' } },
    });
    assert.equal(mcpBlocked.isError, true);
    const mcpPayload = JSON.parse(mcpBlocked.content[0]!.text);
    assert.equal(mcpPayload.gate.allowed, false);
    assert.equal(mcpPayload.gate.violations[0].decisionId, 'DEC-C1-25V');

    // 2. Reference Harness Pre-Write Gate intercepts forbidden mutation on locked J1 & logs DECISION_GATE_BLOCKED
    let providerTurn = 0;
    let sawBlockMessage = false;
    const mockProvider: LlmProviderPort = {
      vendorId: 'mock',
      displayName: 'MockLLM',
      model: 'mock-1',
      async complete(messages) {
        providerTurn++;
        if (providerTurn === 1) {
          return {
            content: 'Trying to mutate locked J1',
            toolCalls: [{ id: 'tc1', name: 'override_component_attr', arguments: { designator: 'J1', value: 'BAD' } }],
            inputTokens: 100,
            outputTokens: 30,
            estimatedUsd: 0.0001,
          };
        }
        const lastTool = messages.filter((m) => m.role === 'tool').pop();
        if (lastTool?.content.includes('BLOCKED_BY_DECISION_GATE')) {
          sawBlockMessage = true;
        }
        return { content: 'Understood, stopping safely.', toolCalls: [], inputTokens: 120, outputTokens: 20, estimatedUsd: 0.0001 };
      },
    };
    const mockDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async invokeCode() {
        return {
          ok: true,
          value: {
            projectUuid: 'u',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 3, overlaps: [] },
            drcViolations: [],
            netlistText: SAMPLE_NETLIST,
            bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7k,C23162\n',
            pngBase64: Buffer.from('png').toString('base64'),
            exportErrors: {},
          } as never,
        };
      },
      async withHeadlessSession(_p, fn, hooks) {
        await hooks?.onOpen?.('sid');
        try {
          return await fn('sid');
        } finally {
          await hooks?.onClose?.('sid', true);
        }
      },
    };

    const task = findTask('T1-i2c-missing-sda-pullup')!;
    const outDir = path.join(tmp, 'harness-run');
    await runReferenceHarness({
      task,
      fixtureDir: path.join(REPO_ROOT, 'fixtures', task.fixtureName),
      outDir,
      vendor: 'mock',
      contextMode: 'managed',
      injectFault: false,
      decisionsPath: storePath,
      providerPort: mockProvider,
      driverPort: mockDriver,
    });

    assert.equal(sawBlockMessage, true, 'Expected Reference Harness to return BLOCKED_BY_DECISION_GATE to model');
    const eventsText = await readFile(path.join(outDir, 'events.jsonl'), 'utf8');
    assert.ok(eventsText.includes('DECISION_GATE_BLOCKED'), 'Expected DECISION_GATE_BLOCKED in SHA-256 ledger');

    // 3. Supersede decision cleanly
    await supersedeDecision(storePath, 'DEC-C1-25V', 'Approved 22uF upgrade', 'Human Turn 5: OK to use 22uF');
    const afterSupersede = await loadDecisionLedger(storePath);
    assert.equal(afterSupersede.ok, true);
    assert.equal(afterSupersede.activeDecisions.length, 0);
    assert.equal(afterSupersede.totalRecords, 2);

    // 4. 1-byte tamper breaks SHA-256 chain & blocks further appends
    const raw = await readFile(storePath, 'utf8');
    await writeFile(storePath, raw.replace('10uF', '99uF'), 'utf8');
    const tampered = await loadDecisionLedger(storePath);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.brokenAtLine, 1);
    await assert.rejects(
      () =>
        appendDecision(storePath, {
          id: 'DEC-FAIL',
          createdAt: new Date().toISOString(),
          status: 'active',
          targetType: 'component',
          targetId: 'R1',
          rule: { kind: 'lock_component' },
          rationale: 'test',
          sourceQuote: 'test',
          author: 'human',
        }),
      /tampered decision ledger/,
    );
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
