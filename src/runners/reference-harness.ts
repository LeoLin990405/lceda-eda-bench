import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildConstraintLedgerBlock,
  compactManagedMessages,
  summarizeToolResultForManagedMode,
} from '../core/context-policy.js';
import {
  buildDecisionsFromTaskSpec,
  evaluatePreWriteGate,
  formatDecisionsForPrompt,
} from '../core/decision-guard.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { classifyFailure } from '../core/taxonomy.js';
import type {
  ChatMessage,
  ContextMode,
  EdaDriverPort,
  JudgeReport,
  LlmProviderPort,
  ProviderProtocol,
  TaskSpec,
  ToolDef,
  TrialSummaryRecord,
} from '../core/types.js';
import { createSandboxCopy, discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { overrideComponentAttrInEsch2Detailed, replaceTokenInEsch2 } from '../drivers/esch2-mutator.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { loadDecisionLedger } from '../ledger/decision-store.js';
import { EventLedger, verifyEventLedger } from '../ledger/hash-ledger.js';
import { HttpLlmProvider, ProviderInfraError } from '../providers/http-client.js';
import { resolveProviderConfig } from '../providers/presets.js';

const HARNESS_TOOLS: ToolDef[] = [
  {
    name: 'format_validate',
    description: 'Run official lceda-pro format validate on the schematic .esch2 file to detect syntax/schema errors with exact line numbers.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'inspect_schematic',
    description: 'Open the sandbox .eprj3 headlessly via lceda-pro, run SCH_Drc, and return component BOM properties + pin-to-net connections.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'replace_esch2_text',
    description: 'Surgically replace an exact substring in P1.esch2 (e.g., fix a broken net label or remove a corrupted line).',
    parameters: {
      type: 'object',
      properties: {
        find: { type: 'string', description: 'Exact string in P1.esch2 to replace' },
        replace: { type: 'string', description: 'Replacement string (empty string deletes)' },
        all: { type: 'boolean', description: 'Replace all occurrences instead of first only' },
      },
      required: ['find', 'replace'],
      additionalProperties: false,
    },
  },
  {
    name: 'override_component_attr',
    description:
      'Update instance-level ATTR key(s) on a component by Designator in P1.esch2. Prefer flat fields (value, manufacturerPart, supplierPart) to avoid quoting errors.',
    parameters: {
      type: 'object',
      properties: {
        designator: { type: 'string', description: 'Component designator such as R3, U2, D1' },
        value: { type: 'string', description: 'New Value attribute (e.g. "1kΩ", "4.7kΩ", "TLC555QDRG4")' },
        manufacturerPart: { type: 'string', description: 'New Manufacturer Part attribute (e.g. "TLC555QDRG4", "SS34")' },
        supplierPart: { type: 'string', description: 'New Supplier Part / LCSC code (e.g. "C7707", "C8678")' },
        attrs: {
          type: 'object',
          description: 'Optional extra key-value ATTR overrides',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['designator'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_esch2_lines',
    description:
      'Read a bounded line range (max 40 lines) from P1.esch2, or search for lines containing `pattern` (case-insensitive).',
    parameters: {
      type: 'object',
      properties: {
        startLine: { type: 'integer', description: '1-based start line (ignored when pattern is provided)' },
        endLine: { type: 'integer', description: '1-based end line inclusive (ignored when pattern is provided)' },
        pattern: { type: 'string', description: 'Optional substring to search across all lines (returns up to 30 matches)' },
      },
      additionalProperties: false,
    },
  },
];

export interface HarnessRunOptions {
  task: TaskSpec;
  fixtureDir: string;
  outDir: string;
  vendor: string;
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  protocol?: ProviderProtocol;
  contextMode: ContextMode;
  injectFault: boolean;
  maxSteps?: number;
  /** Optional external .eda-bench/decisions.jsonl path for memfw-style Pre-Write Gate */
  decisionsPath?: string;
  /** Enforce Pre-Write Decision Gate (defaults to true in managed mode) */
  enableDecisionGate?: boolean;
  /** Optional injected ports for deterministic NDD testing (SPEC-03 / INV-NDD-1) */
  providerPort?: LlmProviderPort;
  driverPort?: EdaDriverPort;
  cliVersionOverride?: string;
  /** Optional directory to export the mutated candidate sandbox before cleanup (used by repair-orchestrator) */
  exportSandboxDir?: string;
}

export interface HarnessRunResult {
  summary: TrialSummaryRecord;
  report: JudgeReport;
}

export async function runReferenceHarness(opts: HarnessRunOptions): Promise<HarnessRunResult> {
  const startMs = Date.now();
  const provider: LlmProviderPort =
    opts.providerPort ??
    new HttpLlmProvider(
      resolveProviderConfig({
        vendor: opts.vendor,
        model: opts.model,
        baseUrl: opts.baseUrl,
        apiKeyEnv: opts.apiKeyEnv,
        protocol: opts.protocol,
      }),
    );

  const runId = `${provider.vendorId}-${opts.task.id}-${opts.contextMode}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });
  const ledger = new EventLedger(runId, path.join(outDir, 'events.jsonl'));

  let driver: EdaDriverPort;
  let cliVersion: string;
  if (opts.driverPort) {
    driver = opts.driverPort;
    cliVersion = opts.cliVersionOverride ?? 'injected-mock';
  } else {
    const detection = await detectCli();
    if (!detection.ok) throw new Error(`CLI_NOT_FOUND: ${detection.warnings.join('; ')}`);
    driver = new LcedaCliDriver(detection.executable);
    cliVersion = opts.cliVersionOverride ?? detection.version;
  }

  const sandbox = await createSandboxCopy(opts.fixtureDir, opts.task.eprj3Filename, runId);
  await ledger.record('SANDBOX_CREATED', {
    sandboxDir: sandbox.sandboxDir,
    taskId: opts.task.id,
    contextMode: opts.contextMode,
    vendor: provider.vendorId,
    model: provider.model,
  });

  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedUsd = 0;
  let turns = 0;
  let toolCallsCount = 0;
  let failedToolCalls = 0;
  let infraError: string | null = null;
  const trajectory: Array<Record<string, unknown>> = [];

  try {
    if (opts.injectFault && opts.task.faultInjection) {
      await opts.task.faultInjection.apply(sandbox.sandboxDir);
    }

    const files = await discoverEprj3Files(sandbox.eprj3Path);
    const firstEsch2 = files.esch2Files[0];
    if (!firstEsch2) throw new Error('No .esch2 file found in sandbox');
    const p1Path: string = firstEsch2;

    const gateEnabled = opts.enableDecisionGate ?? opts.contextMode === 'managed';
    const specDecisions = buildDecisionsFromTaskSpec(opts.task);
    const externalLedger = opts.decisionsPath ? await loadDecisionLedger(opts.decisionsPath) : null;
    const activeDecisions = gateEnabled
      ? [...specDecisions, ...(externalLedger?.ok ? externalLedger.activeDecisions : [])]
      : [];
    const decisionBlock = formatDecisionsForPrompt(activeDecisions);

    const systemPrompt =
      opts.contextMode === 'managed'
        ? `You are a hardware EDA repair & verification engineer operating on a JLCEDA Pro (.eprj3) schematic via tools.\n${buildConstraintLedgerBlock(opts.task)}${decisionBlock ? `\n${decisionBlock}` : ''}`
        : 'You are a hardware EDA engineer operating on a JLCEDA Pro (.eprj3) schematic via tools. Inspect, diagnose, fix the requested issue cleanly, and confirm with format_validate and inspect_schematic before finishing.';

    const userPrompts = [opts.task.prompt, ...(opts.task.followUpTurns ?? [])];
    let messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
    let stepBudget = opts.maxSteps ?? 10;

    async function executeTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
      toolCallsCount++;
      try {
        if (name === 'format_validate') {
          const v = await driver.formatValidate(p1Path);
          return { ok: Boolean(v.ok), output: JSON.stringify(v.value ?? v.error) };
        }
        if (name === 'read_esch2_lines') {
          const all = (await readFile(p1Path, 'utf8')).split(/\r?\n/);
          const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : '';
          if (pattern) {
            const needle = pattern.toLowerCase();
            const matches: string[] = [];
            for (let i = 0; i < all.length && matches.length < 30; i++) {
              const line = all[i]!;
              if (line.toLowerCase().includes(needle)) {
                matches.push(`${i + 1}: ${line.slice(0, 480)}`);
              }
            }
            return {
              ok: true,
              output: JSON.stringify({ totalLines: all.length, matchedCount: matches.length, lines: matches }),
            };
          }
          const s = Math.max(1, Number(args.startLine ?? 1));
          const e = Math.min(all.length, Math.max(s, Number(args.endLine ?? s + 20)));
          const slice = all.slice(s - 1, Math.min(e, s + 39)).map((l, idx) => `${s + idx}: ${l.slice(0, 480)}`);
          return { ok: true, output: JSON.stringify({ totalLines: all.length, lines: slice }) };
        }
        if (name === 'replace_esch2_text') {
          const find = String(args.find ?? '');
          const replaceWith = String(args.replace ?? '');
          if (activeDecisions.length > 0) {
            const gate = evaluatePreWriteGate(activeDecisions, {
              kind: 'replace_token',
              find,
              replaceWith,
              targetFile: path.basename(p1Path),
            });
            if (!gate.allowed) {
              failedToolCalls++;
              await ledger.record('DECISION_GATE_BLOCKED', {
                tool: name,
                violations: gate.violations.map((v) => ({ id: v.decisionId, message: v.message })),
              });
              return {
                ok: false,
                output: JSON.stringify({
                  ok: false,
                  error: 'BLOCKED_BY_DECISION_GATE',
                  violations: gate.violations,
                }),
              };
            }
          }
          await replaceTokenInEsch2(p1Path, find, replaceWith, Boolean(args.all));
          return { ok: true, output: JSON.stringify({ ok: true, replaced: true }) };
        }
        if (name === 'override_component_attr') {
          const designator = String(args.designator ?? '');
          const rawAttrs = (args.attrs && typeof args.attrs === 'object' ? args.attrs : {}) as Record<string, unknown>;
          const mergedAttrs: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawAttrs)) {
            if (v === undefined || v === null) continue;
            const low = k.trim().toLowerCase();
            if (low === 'value') mergedAttrs['Value'] = String(v);
            else if (low === 'supplierpart' || low === 'supplier_part' || low === 'supplier part') {
              mergedAttrs['Supplier Part'] = String(v);
            } else if (low === 'manufacturerpart' || low === 'manufacturer_part' || low === 'manufacturer part') {
              mergedAttrs['Manufacturer Part'] = String(v);
            } else {
              mergedAttrs[k] = String(v);
            }
          }
          if (typeof args.value === 'string' && args.value.length > 0) mergedAttrs['Value'] = args.value;
          if (typeof args.manufacturerPart === 'string' && args.manufacturerPart.length > 0) {
            mergedAttrs['Manufacturer Part'] = args.manufacturerPart;
          }
          if (typeof args.supplierPart === 'string' && args.supplierPart.length > 0) {
            mergedAttrs['Supplier Part'] = args.supplierPart;
          }
          if (activeDecisions.length > 0) {
            const gate = evaluatePreWriteGate(activeDecisions, {
              kind: 'override_attr',
              designator,
              overrides: mergedAttrs,
            });
            if (!gate.allowed) {
              failedToolCalls++;
              await ledger.record('DECISION_GATE_BLOCKED', {
                tool: name,
                designator,
                violations: gate.violations.map((v) => ({ id: v.decisionId, message: v.message })),
              });
              return {
                ok: false,
                output: JSON.stringify({
                  ok: false,
                  error: 'BLOCKED_BY_DECISION_GATE',
                  violations: gate.violations,
                }),
              };
            }
          }
          const attrRes = await overrideComponentAttrInEsch2Detailed(p1Path, designator, mergedAttrs, {
            strict: true,
          });
          if (!attrRes.ok) {
            failedToolCalls++;
            return {
              ok: false,
              output: JSON.stringify({
                ok: false,
                error:
                  attrRes.missingKeys.length > 0
                    ? 'MISSING_COMPONENT_ATTR_KEYS'
                    : 'NO_COMPONENT_ATTR_KEYS_REQUESTED',
                designator,
                updatedKeys: attrRes.updatedCount,
                updatedCount: attrRes.updatedCount,
                matchedKeys: attrRes.matchedKeys,
                missingKeys: attrRes.missingKeys,
              }),
            };
          }
          return {
            ok: true,
            output: JSON.stringify({
              ok: true,
              updatedKeys: attrRes.updatedCount,
              updatedCount: attrRes.updatedCount,
              matchedKeys: attrRes.matchedKeys,
              missingKeys: attrRes.missingKeys,
            }),
          };
        }
        if (name === 'inspect_schematic') {
          const val = await driver.formatValidate(p1Path);
          if (!val.ok || (val.value?.summary?.error ?? 0) > 0) {
            failedToolCalls++;
            return {
              ok: false,
              output: JSON.stringify({
                ok: false,
                error: 'FORMAT_ERROR_BEFORE_OPEN',
                problems: val.value?.problems?.filter((x) => x.severity === 'error') ?? [],
              }),
            };
          }
          const probeRes = await driver.withHeadlessSession(sandbox.eprj3Path, async (sid) => {
            const inv = await driver.invokeCode<{ drc: unknown[]; netlistText: string | null }>(
              sid,
              `
              let cur = null;
              for (let i = 0; i < 20; i++) {
                cur = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
                if (cur && cur.uuid) break;
                await new Promise(r => eda.sys_Timer.setTimeoutTimer('w-' + Math.random(), 500, r));
              }
              await eda.dmt_Project.waitForReady(cur.uuid, 60000);
              const sch = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
              const tab = await eda.dmt_EditorControl.openDocument(sch.page[0].uuid);
              if (tab) await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000);
              await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
              const drc = await eda.sch_Drc.check(true, false, true);
              const nl = await eda.sch_ManufactureData.getNetlistFile('inspect', 'JLCEDA');
              const netlistText = nl ? await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.readAsText(nl); }) : null;
              return { drc, netlistText };
              `,
              undefined,
              60_000,
            );
            if (!inv.ok || !inv.value) throw new Error(inv.error?.message ?? 'inspect failed');
            return inv.value;
          });
          const parsed = probeRes.netlistText ? parseJlcNetlist(probeRes.netlistText) : null;
          const components = parsed
            ? [...parsed.componentsByDesignator.values()].map((c) => ({
                designator: c.designator,
                value: c.value,
                manufacturerPart: c.manufacturerPart,
                supplierPart: c.supplierPart,
                nets: Object.fromEntries(c.pins.map((p) => [`${p.number}:${p.name}`, p.net])),
              }))
            : [];
          return { ok: true, output: JSON.stringify({ ok: true, drc: probeRes.drc, components }) };
        }
        failedToolCalls++;
        return { ok: false, output: JSON.stringify({ ok: false, error: `Unknown tool: ${name}` }) };
      } catch (err) {
        failedToolCalls++;
        return { ok: false, output: JSON.stringify({ ok: false, error: String(err) }) };
      }
    }

    for (let tIdx = 0; tIdx < userPrompts.length && stepBudget > 0; tIdx++) {
      const turnPrompt =
        opts.contextMode === 'managed' && tIdx > 0
          ? `${userPrompts[tIdx]!}\n\n${buildConstraintLedgerBlock(opts.task)}`
          : userPrompts[tIdx]!;
      messages.push({ role: 'user', content: turnPrompt });
      let nudgedZeroTools = false;

      while (stepBudget > 0) {
        stepBudget--;
        turns++;
        let resp;
        try {
          resp = await provider.complete(messages, HARNESS_TOOLS);
        } catch (err) {
          if (err instanceof ProviderInfraError) {
            infraError = `${err.code}: ${err.message}`;
            break;
          }
          if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
            infraError = `${err.name.toUpperCase()}: ${err.message}`;
            break;
          }
          throw err;
        }
        inputTokens += resp.inputTokens;
        outputTokens += resp.outputTokens;
        estimatedUsd += resp.estimatedUsd;
        trajectory.push({
          turn: turns,
          assistantContent: resp.content.slice(0, 600),
          toolCalls: resp.toolCalls.map((tc) => ({ name: tc.name, args: tc.arguments })),
          tokens: { in: resp.inputTokens, out: resp.outputTokens },
        });
        messages.push({ role: 'assistant', content: resp.content, toolCalls: resp.toolCalls });

        if (resp.toolCalls.length === 0) {
          if (opts.contextMode === 'managed' && toolCallsCount === 0 && !nudgedZeroTools && stepBudget > 0) {
            nudgedZeroTools = true;
            messages.push({
              role: 'user',
              content:
                'No tool call was executed yet. Invoke one of the declared functions directly via tool_calls (or emit a ```json {"name":"<tool_name>","arguments":{...}} ``` block) to inspect and apply the requested schematic edit before finishing.',
            });
            continue;
          }
          break;
        }

        for (const tc of resp.toolCalls) {
          const res = await executeTool(tc.name, tc.arguments);
          const fedContent =
            opts.contextMode === 'managed'
              ? summarizeToolResultForManagedMode(tc.name, res.output)
              : res.output;
          messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: fedContent });
          trajectory.push({
            turn: turns,
            toolResult: { name: tc.name, ok: res.ok, rawBytes: res.output.length, fedBytes: fedContent.length },
          });
        }

        if (opts.contextMode === 'managed') {
          messages = compactManagedMessages(messages, opts.task);
        }
      }
      if (infraError) break;
    }

    await writeFile(
      path.join(outDir, 'trajectory.json'),
      `${JSON.stringify({ runId, vendor: provider.vendorId, model: provider.model, contextMode: opts.contextMode, trajectory }, null, 2)}\n`,
      'utf8',
    );

    let report: JudgeReport;
    if (infraError) {
      await ledger.record('RUN_ERROR', { infraError });
      report = {
        schemaVersion: 'eda-bench.judge-report/v1',
        runId,
        timestamp: new Date().toISOString(),
        taskId: opts.task.id,
        projectPath: sandbox.eprj3Path,
        cliVersion,
        verdict: 'ERROR',
        score: 0,
        totalDurationMs: Date.now() - startMs,
        layers: [
          {
            layer: 'L1_FORMAT',
            verdict: 'ERROR',
            summary: `Provider infrastructure error: ${infraError}`,
            durationMs: Date.now() - startMs,
            metrics: {},
            findings: [{ severity: 'error', code: 'PROVIDER_INFRA_ERROR', message: infraError }],
          },
        ],
        artifacts: {},
      };
    } else {
      report = await judgeProject({
        eprj3Path: sandbox.eprj3Path,
        outDir: path.join(outDir, 'judge'),
        task: opts.task,
        runId: `${runId}-judge`,
        driver: opts.driverPort,
        cliVersionOverride: cliVersion,
      });
    }

    await ledger.record('RUN_COMPLETE', {
      verdict: report.verdict,
      score: report.score,
      inputTokens,
      outputTokens,
      estimatedUsd,
    });

    const ledgerCheck = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
    const tax = classifyFailure(report);
    const l4 = report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    const l4Checked = Number(l4?.metrics.assertionsChecked ?? 0);
    const l4Failed = Number(l4?.metrics.assertionsFailed ?? 0);
    const constraintRetentionPct =
      l4Checked > 0 ? Number((((l4Checked - l4Failed) / l4Checked) * 100).toFixed(1)) : null;

    const summary: TrialSummaryRecord = {
      runId,
      timestamp: new Date().toISOString(),
      vendor: provider.displayName,
      model: provider.model,
      agentKind: 'reference-harness',
      contextMode: opts.contextMode,
      taskId: opts.task.id,
      taskCategory: opts.task.category,
      verdict: report.verdict,
      score: report.score,
      failureMode: tax.primary,
      totalDurationMs: Date.now() - startMs,
      inputTokens,
      outputTokens,
      estimatedUsd: Number(estimatedUsd.toFixed(6)),
      turns,
      toolCalls: toolCallsCount,
      failedToolCalls,
      constraintRetentionPct,
      ledgerVerified: ledgerCheck.ok,
      reproCommand: `node dist/cli.js run-model --vendor ${provider.vendorId} --model ${provider.model} --task ${opts.task.id} --context-mode ${opts.contextMode}`,
      schematicPngRelPath: report.artifacts.schematicPngPath
        ? path.relative(outDir, report.artifacts.schematicPngPath)
        : undefined,
    };

    if (!infraError && report.verdict !== 'ERROR' && opts.exportSandboxDir) {
      await rm(opts.exportSandboxDir, { recursive: true, force: true });
      await mkdir(path.dirname(opts.exportSandboxDir), { recursive: true });
      await cp(sandbox.sandboxDir, opts.exportSandboxDir, { recursive: true });
    }

    await writeFile(path.join(outDir, 'trial-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    return { summary, report };
  } finally {
    await sandbox.cleanup();
    await ledger.record('SANDBOX_CLEANED', { sandboxDir: sandbox.sandboxDir });
  }
}
