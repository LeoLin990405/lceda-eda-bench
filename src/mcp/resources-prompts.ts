import path from 'node:path';
import { REFERENCE_BOARD_CONTRACTS } from '../core/bom-reconcile.js';
import { buildDualMcpClosedLoopPrompt, buildDualMcpConfigs } from '../core/dual-mcp.js';
import { buildEcosystemIntegrationKit } from '../studio/routes-ecosystem.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import type { McpServerDeps } from './tools.js';

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceReadResult {
  contents: Array<{
    uri: string;
    mimeType: string;
    text: string;
  }>;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: McpPromptArgument[];
}

export interface McpPromptGetResult {
  description: string;
  messages: Array<{
    role: 'user' | 'assistant';
    content: {
      type: 'text';
      text: string;
    };
  }>;
}

export const MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: 'eda-bench://tasks',
    name: 'EDA-Bench Benchmark Task Catalog',
    description:
      'Full JSON catalog of all EDA-Bench benchmark tasks, categories, difficulties, and real JLCEDA Pro (.eprj3) fixture boards.',
    mimeType: 'application/json',
  },
  {
    uri: 'eda-bench://contracts',
    name: 'Real-Board Reference Contracts',
    description:
      'Built-in Reference Board Contracts (Raspberry Pi Pico 2 W, 小宝 NAS RK3566, RK3568, etc.) with expected BOMs and laser markings for Sim-to-Real DSLR AOI reconciliation.',
    mimeType: 'application/json',
  },
  {
    uri: 'eda-bench://ecosystem',
    name: 'EDA-Bench Ecosystem Integration Kit',
    description:
      'Machine-specific MCP config JSON, GitHub Action YAML, CLI commands, companion SKILL.md path, and full MCP capability manifest.',
    mimeType: 'application/json',
  },
  {
    uri: 'eda-bench://dual-mcp',
    name: 'Dual-MCP Synergy Kit (lceda-pro + eda-bench)',
    description:
      'Ready-to-paste Dual-MCP client configurations (Claude Code / Cursor / Antigravity JSON + Codex TOML) pairing official JLCEDA Pro MCP (Builder) with EDA-Bench MCP (Deterministic Judge & Guardrail).',
    mimeType: 'application/json',
  },
];

export const MCP_PROMPTS: McpPromptDefinition[] = [
  {
    name: 'audit-and-fix',
    description:
      'Guided closed-loop hardware audit and repair workflow: run eda_verify_board, enforce memfw decision locks via eda_check_decisions, fix blocking issues without regressions, and re-verify.',
    arguments: [
      {
        name: 'projectPath',
        description: 'Path to the .eprj3 file or project directory to audit and repair.',
        required: true,
      },
      {
        name: 'includePcb',
        description: 'Optional "true" or "false" to include PCB DRC, ratlines, Gerber/Pick&Place DFM, and 4-layer SI checks.',
        required: false,
      },
    ],
  },
  {
    name: 'pr-hardware-review',
    description:
      'Structured Hardware PR diff review workflow: compare base (v1) vs head (v2) via eda_diff_judge, verify immutable designators, inspect BOM/netlist/PCB deltas, and produce a merge gate verdict.',
    arguments: [
      {
        name: 'basePath',
        description: 'Path to the baseline (v1) .eprj3 file or project directory.',
        required: true,
      },
      {
        name: 'headPath',
        description: 'Path to the candidate (v2) .eprj3 file or project directory.',
        required: true,
      },
      {
        name: 'immutableDesignators',
        description: 'Optional comma-separated protected designators (e.g. "U1,J1,R1") that must not be removed or modified.',
        required: false,
      },
    ],
  },
  {
    name: 'real-board-aoi',
    description:
      'Sim-to-Real DSLR optical BOM reconciliation and live LCSC supply-chain verification workflow against a .eprj3 project or Reference Board Contract.',
    arguments: [
      {
        name: 'photoPath',
        description: 'Absolute path to the high-resolution real-board photograph (.jpg/.png/.webp).',
        required: true,
      },
      {
        name: 'contractId',
        description: 'Optional built-in Reference Board Contract ID (e.g. pico-2w, xiaobao-rk3566, rk3568).',
        required: false,
      },
      {
        name: 'projectPath',
        description: 'Optional .eprj3 project path to extract ground-truth BOM from instead of a Reference Board Contract.',
        required: false,
      },
    ],
  },
  {
    name: 'dual-mcp-build-and-verify',
    description:
      'Guided Dual-MCP hardware workflow pairing official lceda-pro MCP (LCEDA-Pro.call builder) with EDA-Bench MCP (eda_search_jlc_library, eda_check_decisions, eda_verify_board, eda_export_manufacture_pack).',
    arguments: [
      {
        name: 'projectPath',
        description: 'Path to the .eprj3 file or project directory to edit and verify.',
        required: true,
      },
      {
        name: 'goal',
        description: 'Hardware design or repair goal (e.g. "Add 4.7k I2C pull-up on SDA and export 4-layer ODB++/3D STEP").',
        required: true,
      },
    ],
  },
  {
    name: 'drop-and-run',
    description:
      'Zero-config universal drop-in workflow: hand the AI any .eprj3 project, Gerber .zip, KiCad folder, or real-board DSLR photo and let the AI auto-route MCP verification, LCSC truth, memfw guardrails, canvas locate, and fix loop.',
    arguments: [
      {
        name: 'inputPath',
        description: 'Path to a .eprj3 project, project directory, Gerber .zip, KiCad folder, or real-board photo (.jpg/.png/.webp).',
        required: true,
      },
      {
        name: 'goal',
        description: 'Optional one-line user intent (e.g. "verify before JLCPCB SMT order" or "reconcile against xiaobao-rk3566").',
        required: false,
      },
    ],
  },
  {
    name: 'locate-and-fix-in-editor',
    description:
      'Desktop-linked cross-probe & guarded repair workflow: discover the live JLCEDA Pro GUI window, highlight blocking designators/nets on canvas via eda_locate_in_editor, enforce memfw locks, fix, and re-verify.',
    arguments: [
      {
        name: 'projectPath',
        description: 'Path to the .eprj3 file or project directory currently open in JLCEDA Pro.',
        required: true,
      },
      {
        name: 'target',
        description: 'Optional designator, net name, or finding code to focus on first (e.g. "U1" or "I2C_SDA").',
        required: false,
      },
    ],
  },
];

export function readMcpResource(uri: string, deps: McpServerDeps = {}): McpResourceReadResult {
  const cleanUri = uri.trim();
  const repoRoot = path.resolve(deps.repoRoot ?? process.cwd());

  switch (cleanUri) {
    case 'eda-bench://tasks': {
      const catCounts = new Map<string, number>();
      const boardCounts = new Map<string, number>();
      for (const t of TASK_REGISTRY) {
        catCounts.set(t.category, (catCounts.get(t.category) ?? 0) + 1);
        boardCounts.set(t.fixtureName, (boardCounts.get(t.fixtureName) ?? 0) + 1);
      }
      const payload = {
        uri: cleanUri,
        totalTasks: TASK_REGISTRY.length,
        categoryCount: catCounts.size,
        boardCount: boardCounts.size,
        categories: [...catCounts.entries()]
          .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
          .map(([category, count]) => ({ category, count })),
        boards: [...boardCounts.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([fixtureName, taskCount]) => ({ fixtureName, taskCount })),
        tasks: TASK_REGISTRY.map((t) => ({
          id: t.id,
          title: t.title,
          category: t.category,
          difficulty: t.difficulty,
          fixtureName: t.fixtureName,
          eprj3Filename: t.eprj3Filename,
          turns: 1 + (t.followUpTurns?.length ?? 0),
          hasPcbGate: Boolean(t.assertions.pcb),
          hasPhysicsSim: Boolean(t.assertions.physicsSim),
          hasBomDerating: Boolean(t.assertions.bomDerating),
          hasLcscTruth: Boolean(t.assertions.lcscTruth),
          hasFaultInjector: Boolean(t.faultInjection),
        })),
      };
      return {
        contents: [
          {
            uri: cleanUri,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }

    case 'eda-bench://contracts': {
      const payload = {
        uri: cleanUri,
        count: REFERENCE_BOARD_CONTRACTS.length,
        contracts: REFERENCE_BOARD_CONTRACTS,
      };
      return {
        contents: [
          {
            uri: cleanUri,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }

    case 'eda-bench://ecosystem': {
      const kit = buildEcosystemIntegrationKit(repoRoot);
      return {
        contents: [
          {
            uri: cleanUri,
            mimeType: 'application/json',
            text: JSON.stringify(kit, null, 2),
          },
        ],
      };
    }

    case 'eda-bench://dual-mcp': {
      const bundle = buildDualMcpConfigs({
        edaBenchEntryPath: path.join(repoRoot, 'dist', 'cli.js'),
      });
      return {
        contents: [
          {
            uri: cleanUri,
            mimeType: 'application/json',
            text: JSON.stringify({ uri: cleanUri, ...bundle }, null, 2),
          },
        ],
      };
    }

    default:
      throw new Error(`UNKNOWN_RESOURCE:${cleanUri}`);
  }
}

export function getMcpPrompt(
  name: string,
  args: Record<string, string | undefined> = {},
): McpPromptGetResult {
  const cleanName = name.trim();

  switch (cleanName) {
    case 'audit-and-fix': {
      const projectPath = (args.projectPath ?? '').trim();
      if (!projectPath) {
        throw new Error('INVALID_PROMPT_ARGS:audit-and-fix requires argument "projectPath"');
      }
      const includePcb = args.includePcb === 'true';
      return {
        description:
          'Closed-loop hardware audit and guarded repair workflow using eda_verify_board and eda_check_decisions.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Run a deterministic EDA-Bench closed-loop audit-and-fix workflow on JLCEDA Pro project: \`${projectPath}\`.`,
                '',
                'Follow these exact steps:',
                `1. Call \`eda_doctor\` first to confirm local JLCEDA Pro CLI availability and verify \`activeHeadlessSessions === 0\`.`,
                `2. Call \`eda_verify_board\` with \`{ "projectPath": "${projectPath}", "includePcb": ${includePcb}, "verifyLcsc": true }\` (pass \`decisionsStorePath\` if \`.eda-bench/decisions.jsonl\` exists).`,
                '3. Inspect `scorecard.overallGate`, `scorecard.blockingIssues`, `mechanicalFit`, `postLayoutParasitics`, `fixPlan`, and `agentFixPrompt`. Call `eda_suggest_fixes`, `eda_check_mechanical_fit`, and `eda_optimize_bom` for exact numerical targets and safe JLCPCB Basic swaps. Never treat `ERROR` (infra/CLI issue) as a design `FAIL`.',
                '4. Before modifying any component value, footprint, or net, call `eda_check_decisions` with `proposedMutation` against `.eda-bench/decisions.jsonl`. Never bypass `BLOCKED_BY_DECISION_GATE` — quote `decisionId` and `sourceQuote` to the user instead.',
                '5. Apply the minimal root-cause fix to `.esch2` / `.epcb2` without mutating unrelated or locked components.',
                `6. Re-run \`eda_verify_board\` (with \`signOffStorePath\` if human sign-offs exist) and \`eda_verify_ledger\` until \`scorecard.overallGate === "READY"\`, then package the verified release with \`eda_export_pcba_pack\`.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'pr-hardware-review': {
      const basePath = (args.basePath ?? '').trim();
      const headPath = (args.headPath ?? '').trim();
      if (!basePath || !headPath) {
        throw new Error('INVALID_PROMPT_ARGS:pr-hardware-review requires arguments "basePath" and "headPath"');
      }
      const immutableList = (args.immutableDesignators ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const immutableJson = immutableList.length > 0 ? JSON.stringify(immutableList) : '[]';
      return {
        description:
          'Structured Hardware PR diff review workflow using eda_diff_judge and SHA-256 ledger verification.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Perform a structured Hardware PR Regression Review comparing baseline \`${basePath}\` (v1) against candidate \`${headPath}\` (v2).`,
                '',
                'Follow these exact steps:',
                `1. Call \`eda_diff_judge\` with \`{ "basePath": "${basePath}", "headPath": "${headPath}", "includePcb": true${immutableList.length > 0 ? `, "immutableDesignators": ${immutableJson}` : ''} }\`.`,
                '2. Review `diff.gateVerdict` (`IMPROVED` | `PASS_UNCHANGED` | `REGRESSION` | `ERROR`), `diff.scoreDelta`, `diff.newFindings`, `diff.resolvedFindings`, `diff.immutableViolations`, and `diff.geometryTamper` (or run `eda_check_geometry_tamper` to verify zero silent pad/courtyard/outline tampering).',
                '3. Inspect semantic deltas: added/removed/modified BOM components, netlist pin topology changes, and PCB DRC / ratline / Gerber / Pick&Place deltas.',
                '4. If BOM parts changed, call `eda_verify_bom` on `headPath` to ensure no hallucinated, out-of-stock, or package-mismatched LCSC C-Codes were introduced.',
                '5. Confirm `baseLedgerVerified === true` and `headLedgerVerified === true`, then deliver a clear MERGE / REQUEST_CHANGES / BLOCK_INFRA review summary citing exact designators, nets, and report artifact paths.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'real-board-aoi': {
      const photoPath = (args.photoPath ?? '').trim();
      if (!photoPath) {
        throw new Error('INVALID_PROMPT_ARGS:real-board-aoi requires argument "photoPath"');
      }
      const contractId = (args.contractId ?? '').trim();
      const projectPath = (args.projectPath ?? '').trim();
      const targetArgs: string[] = [`"photoPath": "${photoPath}"`];
      if (projectPath) targetArgs.push(`"projectPath": "${projectPath}"`);
      if (contractId) targetArgs.push(`"contractId": "${contractId}"`);
      return {
        description:
          'Sim-to-Real DSLR optical BOM reconciliation and live LCSC verification workflow.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Execute a Sim-to-Real DSLR Optical BOM Reconciliation & LCSC Verification on board photograph: \`${photoPath}\`.`,
                '',
                'Follow these exact steps:',
                '1. If neither `projectPath` nor `contractId` was supplied, read resource `eda-bench://contracts` first to pick the closest Reference Board Contract (`pico-2w`, `xiaobao-rk3566`, `rk3568`, etc.).',
                `2. Call \`eda_verify_board\` (or \`eda_reconcile_photo\`) with \`{ ${targetArgs.join(', ')}, "verifyLcsc": true }\`.`,
                '3. Triage every item in `reconciliation.items` by status:',
                '   - `MISMATCH`: highest priority — verify physical IC laser marking vs expected BOM value/part number (possible wrong component / counterfeit / BOM drift).',
                '   - `UNVERIFIED`: check if obscured, unpopulated (DNP), on the back side, or needing a 1:1 DSLR ROI crop.',
                '   - `EXTRA`: physical component seen on board but missing from BOM; determine whether to back-annotate into `.eprj3`.',
                '   - `MATCHED`: confirmed against live LCSC catalog stock and pricing.',
                '4. Summarize `scorecard.overallGate`, coverage percentage (`reconciliation.coveragePct`), suspected solder/assembly defects, LCSC procurement risks, and the actionable `agentFixPrompt`.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'dual-mcp-build-and-verify': {
      const projectPath = (args.projectPath ?? '').trim();
      const goal = (args.goal ?? '').trim();
      if (!projectPath || !goal) {
        throw new Error('INVALID_PROMPT_ARGS:dual-mcp-build-and-verify requires arguments "projectPath" and "goal"');
      }
      return {
        description:
          'Guided Dual-MCP Build-Lock-Verify-Export workflow coordinating lceda-pro MCP and eda-bench MCP.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: buildDualMcpClosedLoopPrompt(projectPath, goal),
            },
          },
        ],
      };
    }

    case 'drop-and-run': {
      const inputPath = (args.inputPath ?? '').trim();
      if (!inputPath) {
        throw new Error('INVALID_PROMPT_ARGS:drop-and-run requires argument "inputPath"');
      }
      const goal = (args.goal ?? '').trim();
      const isPhoto = /\.(jpg|jpeg|png|webp)$/i.test(inputPath);
      return {
        description:
          'Zero-config drop-in AI workflow: auto-detect hardware input type, run deterministic EDA-Bench MCP pipeline, enforce memfw locks, and present a minimal verdict.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Take full autonomous ownership of this hardware input: \`${inputPath}\`${goal ? ` (Goal: ${goal})` : ''}.`,
                'The human expects zero manual UI clicks or parameter forms — run the full deterministic EDA-Bench MCP pipeline end-to-end and report only the crisp final verdict, top blockers (if any), and visual artifact paths.',
                '',
                'Execution protocol:',
                '1. Preflight: Call `eda_doctor` to verify JLCEDA Pro CLI health and confirm `activeHeadlessSessions === 0`.',
                isPhoto
                  ? `2. Optical BOM Reconciliation: Read \`eda-bench://contracts\` if no project is paired, then call \`eda_verify_board\` / \`eda_reconcile_photo\` with \`{ "photoPath": "${inputPath}", "verifyLcsc": true }\`. Mark unreadable fine-pitch markings honestly as \`UNVERIFIED\`.`
                  : `2. Full-Stack Board Verification: Call \`eda_verify_board\` with \`{ "projectPath": "${inputPath}", "includePcb": true, "verifyLcsc": true }\` (attach \`decisionsStorePath\` if \`.eda-bench/decisions.jsonl\` exists). If this is a KiCad folder (\`.kicad_sch\`/\`.kicad_pcb\`), normalize first via \`import-kicad --audit\`.`,
                '3. Pre-Write Guardrail: Before mutating any `.esch2`/`.epcb2`, call `eda_check_decisions` with `proposedMutation`. Never bypass `BLOCKED_BY_DECISION_GATE` — quote `decisionId` and `sourceQuote` verbatim.',
                '4. Live Canvas Feedback: Call `eda_list_gui_sessions`; if this board is open in JLCEDA Pro desktop, highlight top blocking designators/nets via `eda_locate_in_editor` without closing user tabs.',
                '5. Close the Loop: If blockers exist and the user asked to fix/ship, apply minimal root-cause fixes, re-run `eda_verify_board` until `overallGate === "READY"`, verify `eda_verify_ledger` (`ok: true`), and return a concise 5-line executive summary.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'locate-and-fix-in-editor': {
      const projectPath = (args.projectPath ?? '').trim();
      if (!projectPath) {
        throw new Error('INVALID_PROMPT_ARGS:locate-and-fix-in-editor requires argument "projectPath"');
      }
      const target = (args.target ?? '').trim();
      return {
        description:
          'Live JLCEDA Pro Desktop cross-probe highlight + memfw guarded repair workflow.',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Inspect and fix JLCEDA Pro project \`${projectPath}\` with live desktop canvas highlighting${target ? ` (initial focus: \`${target}\`)` : ''}.`,
                '',
                'Follow these exact steps:',
                '1. Call `eda_list_gui_sessions` to discover the live user JLCEDA Pro GUI window (never close or kill the user session).',
                `2. Call \`eda_verify_board\` with \`{ "projectPath": "${projectPath}", "includePcb": true, "verifyLcsc": true }\` to capture all L1–L5, LCSC, and decision-guard blockers.`,
                target
                  ? `3. Call \`eda_locate_in_editor\` focusing on \`${target}\` plus the highest-severity blocking designators/nets so the user sees exact red/amber canvas markers.`
                  : '3. Call `eda_locate_in_editor` on the highest-severity blocking designators/nets so the user sees exact red/amber canvas markers.',
                '4. Call `eda_check_decisions` before every edit; apply minimal edits (via `LCEDA-Pro.call` or targeted file patch) without violating locked components or nets.',
                '5. Re-run `eda_verify_board` and confirm `eda_verify_ledger` returns `ok: true` and `scorecard.overallGate === "READY"`.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    default:
      throw new Error(`UNKNOWN_PROMPT:${cleanName}`);
  }
}
