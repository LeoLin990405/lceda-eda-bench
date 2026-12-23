import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectCli, LcedaCliDriver } from './cli-driver.js';
import { discoverEprj3Files, parseJlcNetlist } from './eprj3-parser.js';
import { judgeProject } from './judge.js';
import {
  callProvider,
  ProviderInfraError,
  resolveProviderConfig,
  type ChatMessage,
  type ProviderProtocol,
  type ToolDef,
} from './providers.js';
import { createSandboxCopy, EventLedger, verifyEventLedger } from './sandbox.js';
import { classifyFailure, type TrialSummaryRecord } from './taxonomy.js';
import type { ContextMode, JudgeReport, TaskSpec } from './types.js';

const HARNESS_TOOLS: ToolDef[] = [
  {
    name: 'format_validate',
    description: 'Run official lceda-pro format validate on the schematic .esch2 file to detect syntax/schema errors with exact line numbers.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_schematic',
    description: 'Open the sandbox .eprj3 headlessly via lceda-pro, run SCH_Drc, and return component BOM properties + pin-to-net connections.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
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
    description: 'Update instance-level ATTR key(s) (e.g. Value, Manufacturer Part, Supplier Part) on a component by Designator in P1.esch2.',
    parameters: {
      type: 'object',
      properties: {
        designator: { type: 'string', description: 'Component designator such as R3, U2, D1' },
        attrs: {
          type: 'object',
          description: 'Key-value map of ATTR overrides, e.g. {"Value": "2.4kΩ", "Manufacturer Part": "AS03FTE2401"}',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['designator', 'attrs'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_esch2_lines',
    description: 'Read a bounded line range (max 40 lines) from P1.esch2 around a reported error line.',
    parameters: {
      type: 'object',
      properties: {
        startLine: { type: 'integer', description: '1-based start line' },
        endLine: { type: 'integer', description: '1-based end line (inclusive)' },
      },
      required: ['startLine', 'endLine'],
      additionalProperties: false,
    },
  },
];

/**
 * Builds the pinned Hardware Constraint Ledger injected in `managed` context mode
 * (memfw + Conductor FreeHand context decoupling).
 */
function buildConstraintLedgerBlock(task: TaskSpec): string {
  const lines = [
    '[CONSTRAINT_LEDGER · PINNED ACROSS TURNS]',
    `Task: ${task.id} (${task.category})`,
    `Immutable Designators: ${(task.assertions.immutableDesignators ?? []).join(', ') || 'none'}`,
    'Key Electrical & BOM Invariants:',
    ...task.assertions.bomConstraints.map((b) => `- [${b.id}] ${b.designator}: ${b.description}`),
    ...task.assertions.noShorts.map((s) => `- [${s.id}] NO-SHORT: ${s.description}`),
    'Rule: Always verify with format_validate and inspect_schematic before finishing. Never edit cached DEVICE template rows; edit instance ATTR records or net labels.',
  ];
  return lines.join('\n');
}

function summarizeToolResultForManagedMode(toolName: string, rawJson: string): string {
  if (rawJson.length <= 1800) return rawJson;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (toolName === 'inspect_schematic' && parsed.ok) {
      const comps = (parsed.components as Array<Record<string, unknown>> | undefined) ?? [];
      const drc = (parsed.drc as Array<Record<string, unknown>> | undefined) ?? [];
      const compact = {
        ok: true,
        componentCount: comps.length,
        drcCount: drc.length,
        drcTop: drc.slice(0, 8),
        components: comps.map((c) => ({
          des: c.designator,
          val: c.value,
          mpn: c.manufacturerPart,
          lcsc: c.supplierPart,
          nets: c.nets,
        })),
      };
      return JSON.stringify(compact).slice(0, 3200);
    }
  } catch {
    // fall through to bounded slice
  }
  return `${rawJson.slice(0, 1600)}\n...[managed-context truncated ${rawJson.length - 1600} chars]`;
}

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
}

export interface HarnessRunResult {
  summary: TrialSummaryRecord;
  report: JudgeReport;
}

export async function runReferenceHarness(opts: HarnessRunOptions): Promise<HarnessRunResult> {
  const startMs = Date.now();
  const runId = `${opts.vendor}-${opts.task.id}-${opts.contextMode}-${Date.now()}`;
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const ledger = new EventLedger(runId, path.join(outDir, 'events.jsonl'));
  const cfg = resolveProviderConfig({
    vendor: opts.vendor,
    model: opts.model,
    baseUrl: opts.baseUrl,
    apiKeyEnv: opts.apiKeyEnv,
    protocol: opts.protocol,
  });

  const detection = await detectCli();
  if (!detection.ok) {
    throw new Error(`CLI_NOT_FOUND: ${detection.warnings.join('; ')}`);
  }
  const driver = new LcedaCliDriver(detection.executable);

  const sandbox = await createSandboxCopy(opts.fixtureDir, opts.task.eprj3Filename, runId);
  await ledger.record('SANDBOX_CREATED', {
    sandboxDir: sandbox.sandboxDir,
    taskId: opts.task.id,
    contextMode: opts.contextMode,
    vendor: cfg.vendorId,
    model: cfg.model,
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

    const systemPrompt =
      opts.contextMode === 'managed'
        ? `You are a hardware EDA repair & verification engineer operating on a JLCEDA Pro (.eprj3) schematic via tools.\n${buildConstraintLedgerBlock(opts.task)}`
        : 'You are a hardware EDA engineer operating on a JLCEDA Pro (.eprj3) schematic via tools. Inspect, diagnose, fix the requested issue cleanly, and confirm with format_validate and inspect_schematic before finishing.';

    const userPrompts = [opts.task.prompt, ...(opts.task.followUpTurns ?? [])];
    const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
    const maxSteps = opts.maxSteps ?? 10;

    async function executeTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
      toolCallsCount++;
      try {
        if (name === 'format_validate') {
          const v = await driver.formatValidate(p1Path);
          return { ok: Boolean(v.ok), output: JSON.stringify(v.value ?? v.error) };
        }
        if (name === 'read_esch2_lines') {
          const all = (await readFile(p1Path, 'utf8')).split('\n');
          const s = Math.max(1, Number(args.startLine ?? 1));
          const e = Math.min(all.length, Math.max(s, Number(args.endLine ?? s + 20)));
          const slice = all.slice(s - 1, Math.min(e, s + 39)).map((l, idx) => `${s + idx}: ${l}`);
          return { ok: true, output: JSON.stringify({ totalLines: all.length, lines: slice }) };
        }
        if (name === 'replace_esch2_text') {
          const find = String(args.find ?? '');
          const rep = String(args.replace ?? '');
          const allFlag = Boolean(args.all);
          if (!find) return { ok: false, output: JSON.stringify({ ok: false, error: 'empty find string' }) };
          const cur = await readFile(p1Path, 'utf8');
          const next = allFlag ? cur.replaceAll(find, rep) : cur.replace(find, rep);
          if (next === cur) {
            failedToolCalls++;
            return { ok: false, output: JSON.stringify({ ok: false, error: 'pattern not found in P1.esch2' }) };
          }
          await writeFile(p1Path, next, 'utf8');
          return { ok: true, output: JSON.stringify({ ok: true, replaced: true }) };
        }
        if (name === 'override_component_attr') {
          const des = String(args.designator ?? '');
          const attrs = (args.attrs ?? {}) as Record<string, string>;
          const lines = (await readFile(p1Path, 'utf8')).split('\n');
          let parentId: string | null = null;
          for (const line of lines) {
            if (line.includes('"key":"Designator"') && line.includes(`"value":"${des}"`)) {
              const m = line.match(/"parentId":"([^"]+)"/);
              if (m?.[1]) {
                parentId = m[1];
                break;
              }
            }
          }
          if (!parentId) {
            failedToolCalls++;
            return { ok: false, output: JSON.stringify({ ok: false, error: `designator ${des} not found` }) };
          }
          let touched = 0;
          const updated = lines.map((line) => {
            if (!line.includes(`"parentId":"${parentId}"`) || !line.startsWith('{"type":"ATTR"')) {
              return line;
            }
            const parts = line.split('||');
            if (parts.length < 2) return line;
            const rawPayload = parts[1]!;
            const trail = rawPayload.endsWith('|');
            const obj = JSON.parse(trail ? rawPayload.slice(0, -1) : rawPayload) as {
              key?: string;
              value?: string | null;
            };
            if (obj.key && Object.prototype.hasOwnProperty.call(attrs, obj.key)) {
              obj.value = String(attrs[obj.key]);
              touched++;
              return `${parts[0]}||${JSON.stringify(obj)}${trail ? '|' : ''}`;
            }
            return line;
          });
          if (touched === 0) {
            failedToolCalls++;
            return { ok: false, output: JSON.stringify({ ok: false, error: `no matching ATTR keys on ${des}` }) };
          }
          await writeFile(p1Path, updated.join('\n'), 'utf8');
          return { ok: true, output: JSON.stringify({ ok: true, designator: des, updatedKeys: touched }) };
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
            const inv = await driver.invokeCode<{
              drc: unknown[];
              netlistText: string | null;
            }>(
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
          return {
            ok: true,
            output: JSON.stringify({
              ok: true,
              drc: probeRes.drc,
              components,
            }),
          };
        }
        failedToolCalls++;
        return { ok: false, output: JSON.stringify({ ok: false, error: `Unknown tool: ${name}` }) };
      } catch (err) {
        failedToolCalls++;
        return { ok: false, output: JSON.stringify({ ok: false, error: String(err) }) };
      }
    }

    let stepBudget = maxSteps;
    for (let tIdx = 0; tIdx < userPrompts.length && stepBudget > 0; tIdx++) {
      const turnPrompt =
        opts.contextMode === 'managed' && tIdx > 0
          ? `${userPrompts[tIdx]!}\n\n${buildConstraintLedgerBlock(opts.task)}`
          : userPrompts[tIdx]!;
      messages.push({ role: 'user', content: turnPrompt });

      while (stepBudget > 0) {
        stepBudget--;
        turns++;
        let resp;
        try {
          resp = await callProvider(cfg, messages, HARNESS_TOOLS);
        } catch (err) {
          if (err instanceof ProviderInfraError) {
            infraError = `${err.code}: ${err.message}`;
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

        messages.push({
          role: 'assistant',
          content: resp.content,
          toolCalls: resp.toolCalls,
        });

        if (resp.toolCalls.length === 0) break;

        for (const tc of resp.toolCalls) {
          const res = await executeTool(tc.name, tc.arguments);
          const fedContent =
            opts.contextMode === 'managed'
              ? summarizeToolResultForManagedMode(tc.name, res.output)
              : res.output;
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: fedContent,
          });
          trajectory.push({
            turn: turns,
            toolResult: { name: tc.name, ok: res.ok, rawBytes: res.output.length, fedBytes: fedContent.length },
          });
        }

        // Managed context window compaction: keep system + latest 6 messages when long
        if (opts.contextMode === 'managed' && messages.length > 10) {
          const sys = messages[0]!;
          const recent = messages.slice(-6);
          messages.length = 0;
          messages.push(
            sys,
            {
              role: 'user',
              content: `[CONTEXT_COMPACTED: earlier turns summarized; rely on fresh tool outputs and pinned constraint ledger]\n${buildConstraintLedgerBlock(opts.task)}`,
            },
            ...recent,
          );
        }
      }
      if (infraError) break;
    }

    await writeFile(
      path.join(outDir, 'trajectory.json'),
      `${JSON.stringify({ runId, vendor: cfg.vendorId, model: cfg.model, contextMode: opts.contextMode, trajectory }, null, 2)}\n`,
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
        cliVersion: detection.version,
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
      vendor: cfg.displayName,
      model: cfg.model,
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
      reproCommand: `node dist/cli.js run-model --vendor ${cfg.vendorId} --model ${cfg.model} --task ${opts.task.id} --context-mode ${opts.contextMode}`,
      schematicPngRelPath: report.artifacts.schematicPngPath
        ? path.relative(outDir, report.artifacts.schematicPngPath)
        : undefined,
    };

    await writeFile(
      path.join(outDir, 'trial-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    );
    return { summary, report };
  } finally {
    await sandbox.cleanup();
    await ledger.record('SANDBOX_CLEANED', { sandboxDir: sandbox.sandboxDir });
  }
}
