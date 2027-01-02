import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { optimizeBomForJlcpcb } from '../core/bom-optimizer.js';
import {
  evaluatePreWriteGate,
  type ProposedHardwareMutation,
} from '../core/decision-guard.js';
import { decodePickAndPlaceText } from '../core/dfm-parser.js';
import type { DeratingProfile } from '../core/fab-verify.js';
import {
  buildDeterministicFixPlan,
  type FixBomConsolidationInput,
  type FixBomSubstitutionInput,
  type FixHumanSignOffInput,
  type FixPlanFindingInput,
} from '../core/fix-planner.js';
import {
  captureProtectedGeometrySnapshot,
  detectProtectedGeometryTampering,
} from '../core/geometry-guard.js';
import { deriveLcscStockStatus } from '../core/lcsc-truth.js';
import { evaluateMechanicalFit } from '../core/mechanical-fit.js';
import { parseBomCsv, parseJlcNetlist, type BomRow, type ParsedNetlist } from '../core/netlist-parser.js';
import { parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import {
  synthesizeSkillPatchSuggestions,
  type SkillFailureEvidence,
} from '../core/skill-eval.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { EdaDriverPort, LcscCatalogPort, Verdict } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { DualSourceLcscCatalogClient } from '../drivers/jlc-native-lib.js';
import {
  buildVendorClosureLeaderboard,
  computeClosureMetrics,
  renderClosureMetricsMarkdown,
  type ClosureFailureDimension,
  type ClosureTrialRecord,
} from '../eval/closure-metrics.js';
import { computeEddConfusionMetrics } from '../eval/edd-metrics.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { loadDecisionLedger } from '../ledger/decision-store.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { collectOracleLabeledTrials } from '../report/collector.js';
import type { LcscCatalogPart } from '../core/sim-types.js';
import type { VisionInspectRequest, VisionInspectResponse } from '../providers/vision-inspector.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { verifyProjectBomWithLcsc } from '../runners/bom-verifier.js';
import {
  buildCompanionEextPackage,
  installCompanionEextIntoJlc,
  uninstallCompanionEextFromJlc,
  type ExtensionCliExecFn,
} from '../runners/extension-packager.js';
import { exportManufacturePack } from '../runners/manufacture-exporter.js';
import { compareRunsFromDisk } from '../runners/suite-runner.js';
import { locateInLiveEditor } from '../runners/editor-locator.js';
import type { CanvasMarkerInput, CrossProbeDocKind, CrossProbeSeverity } from '../core/editor-crossprobe.js';
import { checkProjectAgainstDecisions } from '../runners/decision-runner.js';
import { discoverActiveJlcGuiProjects } from '../runners/watch-runner.js';
import { runDiffJudge } from '../runners/diff-judge.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject, type AuditSummaryRecord } from '../runners/project-auditor.js';
import {
  runSkillAbBenchmark,
  type SkillCustomExecutor,
  type SkillCustomJudge,
} from '../runners/skill-benchmark.js';
import { syncVerifyBoardToStudioWorkspace } from '../studio/workspace-store.js';
import { findTask, TASK_REGISTRY } from '../tasks/registry.js';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpServerDeps {
  repoRoot?: string;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
  cliVersionOverride?: string;
  detectCliFn?: typeof detectCli;
  vlmInspector?: (req: VisionInspectRequest) => Promise<VisionInspectResponse>;
  lcscSearchFn?: (query: string) => Promise<LcscCatalogPart[]>;
  extensionExecCli?: ExtensionCliExecFn;
  skillCustomExecutor?: SkillCustomExecutor;
  skillCustomJudge?: SkillCustomJudge;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'eda_doctor',
    description:
      'Detect local JLCEDA Pro / EasyEDA Pro CLI (lceda-pro / easyeda-pro), version, bridge mode (HALF_OFFLINE/ONLINE), and leaked headless CLI sessions.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'eda_list_tasks',
    description:
      'List EDA-Bench hardware benchmark tasks across real .eprj3 boards (T1 fault repair, T2 ECO, T3 format, T4 recovery, T5 multi-turn constraints, T6 PCB layout & Gerber/PnP, T7-T10 DFM/Physics/Multi-Sheet/4-Layer SI/Active SPICE & LCSC supply chain).',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description:
            'Optional category filter (e.g. T1_FAULT_REPAIR, T2_SCOPED_ECO, T3_FORMAT_COMPLIANCE, T4_ADVERSARIAL_RECOVERY, T5_MULTITURN_CONSTRAINTS, T6_PCB_LAYOUT_FAB, T7_DFM_MANUFACTURABILITY, T8_PHYSICS_SIM, T9_MULTISHEET_PIN_CONTRACT, T10_4LAYER_SI_LCSC).',
        },
        difficulty: {
          type: 'string',
          description: 'Optional difficulty filter: easy | medium | hard',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_audit_project',
    description:
      'Run the task-agnostic 5-layer 4-state hardware auditor on any local .eprj3 file or project directory without mutating source files. Produces L1-L5 verdict, structural/BOM health, optional PCB DRC + Gerber/Pick&Place check, SHA-256 ledger, and single-file HTML certificate.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Absolute or relative path to a .eprj3 file or directory containing one .eprj3 file.',
        },
        includePcb: {
          type: 'boolean',
          description: 'When true, also runs .epcb2 format check, PCB DRC, unrouted ratlines, Schematic<->PCB footprint sync, and Gerber/Pick&Place export gate.',
        },
        profile: {
          type: 'string',
          enum: ['desktop', 'strict', 'automotive'],
          description: 'Optional reliability derating profile for Fab Sign-Off Gate (default: desktop).',
        },
        signOffStorePath: {
          type: 'string',
          description: 'Optional path to SHA-256 hash-chained human sign-off ledger (.eda-bench/signoffs.jsonl).',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for report.json, events.jsonl, artifacts/, and audit-certificate.html.',
        },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_judge_task',
    description:
      'Evaluate a .eprj3 project against a specific EDA-Bench benchmark task specification using the 5-layer 4-state deterministic judge (PASS | FAIL | INCONCLUSIVE | ERROR).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Path to the .eprj3 project file to judge.',
        },
        taskId: {
          type: 'string',
          description: 'Benchmark task ID from eda_list_tasks (e.g., T1-i2c-missing-sda-pullup or T6-pcb-unrouted-track-break).',
        },
        includePcb: {
          type: 'boolean',
          description: 'Optional override to force PCB checks even on schematic-only tasks.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for report.json, report.md, events.jsonl, and artifacts/.',
        },
      },
      required: ['projectPath', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_verify_ledger',
    description:
      'Verify the tamper-evident SHA-256 hash chain of an EDA-Bench events.jsonl audit ledger (GENESIS -> headHash).',
    inputSchema: {
      type: 'object',
      properties: {
        ledgerPath: {
          type: 'string',
          description: 'Path to the events.jsonl file to verify.',
        },
      },
      required: ['ledgerPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_edd_scorecard',
    description:
      'Compute the EDD judge calibration confusion matrix (TP/FP/TN/FN, FPR/FNR, Precision/Recall, calibrationReady) from an oracle runs directory.',
    inputSchema: {
      type: 'object',
      properties: {
        runsDir: {
          type: 'string',
          description: 'Directory containing oracle golden/fault trial-summary.json outputs.',
        },
      },
      required: ['runsDir'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_diff_judge',
    description:
      'Compare base (v1) and head (v2) .eprj3 projects as a Hardware PR Regression Gate. Audits both versions in isolated sandboxes, diffs L1-L5 findings, BOM, netlist pin topology, optional PCB/Fab metrics, and immutable designator guardrails, and writes JSON/MD/HTML review reports.',
    inputSchema: {
      type: 'object',
      properties: {
        basePath: {
          type: 'string',
          description: 'Path to baseline (v1) .eprj3 file or project directory.',
        },
        headPath: {
          type: 'string',
          description: 'Path to candidate (v2) .eprj3 file or project directory.',
        },
        includePcb: {
          type: 'boolean',
          description: 'When true, includes PCB DRC, ratlines, footprint sync, and Gerber/Pick&Place delta checks.',
        },
        immutableDesignators: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of protected designators (e.g. ["U1", "J1"]) that must not be removed or modified in head.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for diff-report.{json,md,html} and base/head audit artifacts.',
        },
      },
      required: ['basePath', 'headPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_check_decisions',
    description:
      'memfw-inspired Hardware Design Decision Ledger & Pre-Write Intercept Gate. Verifies SHA-256 chain integrity of decisions.jsonl, checks a proposedMutation BEFORE writing (instant), and/or audits a full .eprj3 project against all active decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        storePath: {
          type: 'string',
          description: 'Path to SHA-256 hash-chained decisions.jsonl ledger.',
        },
        proposedMutation: {
          type: 'object',
          description: 'Optional pre-write mutation to check before editing (e.g. { kind: "override_attr", designator: "C1", overrides: { Value: "1uF" } }).',
        },
        projectPath: {
          type: 'string',
          description: 'Optional .eprj3 file or directory to audit against all active decisions.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory when projectPath is provided.',
        },
      },
      required: ['storePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_verify_bom',
    description:
      'Verify every LCSC C-Code in a JLCEDA Pro (.eprj3) project against real JLCPCB/LCSC catalog truth (stock, unit price, package compatibility, Basic vs Extended fee & Basic cost-saving alternatives).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Path to .eprj3 file or project directory.',
        },
        offline: {
          type: 'boolean',
          description: 'When true, uses local 24h disk cache only without live HTTP calls.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for BOM verification report.',
        },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_reconcile_photo',
    description:
      'Sim-to-Real Optical BOM Reconciliation: compares a high-res real-board photograph against a .eprj3 project BOM or built-in Reference Board Contract (pico-2w, xiaobao-rk3566, rk3568), returning MATCHED/MISMATCH/UNVERIFIED/EXTRA items, live LCSC matches, and a Unified Engineering Scorecard + AI Fix Brief.',
    inputSchema: {
      type: 'object',
      properties: {
        photoPath: {
          type: 'string',
          description: 'Absolute path to real-board photograph (.jpg/.png/.webp).',
        },
        projectPath: {
          type: 'string',
          description: 'Optional .eprj3 project path to extract ground-truth BOM from.',
        },
        contractId: {
          type: 'string',
          description: 'Optional built-in Reference Board Contract ID (pico-2w, xiaobao-rk3566, rk3568).',
        },
        vendorId: {
          type: 'string',
          description: 'Multimodal model vendor ID (default: ollama).',
        },
        modelOverride: {
          type: 'string',
          description: 'Optional vision model override (e.g. gemma4:26b, gemini-2.5-flash).',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for unified-scorecard.json and agent-fix-prompt.md.',
        },
      },
      required: ['photoPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_verify_board',
    description:
      'Unified one-call hardware verification pipeline: runs Design Audit (L1-L5) + Live LCSC BOM Truth + memfw Decision Guard + optional DSLR Photo Optical BOM Reconciliation in ONE call, returning UnifiedBoardScorecard (READY | ACTION_REQUIRED | IN_PROGRESS), blockingIssues, and a copy-ready agentFixPrompt.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Optional path to a .eprj3 file or project directory (provide projectPath or contractId).',
        },
        contractId: {
          type: 'string',
          description: 'Optional built-in Reference Board Contract ID (e.g. pico-2w, xiaobao-rk3566, rk3568) when verifying a real board without .eprj3.',
        },
        includePcb: {
          type: 'boolean',
          description: 'When true, also runs PCB DRC, unrouted ratlines, Schematic<->PCB sync, Gerber/Pick&Place DFM, and 4-layer SI checks.',
        },
        verifyLcsc: {
          type: 'boolean',
          description: 'When true (default), verifies BOM LCSC C-Codes against real JLCPCB/LCSC catalog stock, pricing, and package compatibility.',
        },
        profile: {
          type: 'string',
          enum: ['desktop', 'strict', 'automotive'],
          description: 'Optional reliability derating profile for Fab Sign-Off Gate (default: desktop).',
        },
        decisionsStorePath: {
          type: 'string',
          description: 'Optional path to SHA-256 hash-chained memfw decisions.jsonl ledger to enforce locked design decisions.',
        },
        signOffStorePath: {
          type: 'string',
          description: 'Optional path to SHA-256 hash-chained human sign-off ledger (.eda-bench/signoffs.jsonl).',
        },
        photoPath: {
          type: 'string',
          description: 'Optional absolute path to a real-board DSLR photograph (.jpg/.png/.webp) for Sim-to-Real optical BOM reconciliation.',
        },
        vendorId: {
          type: 'string',
          description: 'Optional multimodal vision vendor ID when photoPath is provided (default: ollama).',
        },
        modelOverride: {
          type: 'string',
          description: 'Optional vision model override (e.g. gemma4:26b, gemini-2.5-flash).',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for unified-scorecard.json, agent-fix-prompt.md, and stage artifacts.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_list_gui_sessions',
    description:
      'Discover live JLCEDA Pro desktop GUI windows (origin="user" or visible CLI windows) currently open on this machine, returning their active .eprj3 paths without ever closing or mutating user sessions.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'eda_search_jlc_library',
    description:
      'Search official JLCEDA Pro native System Library (eda.lib_Device.batchSearchDevices / search) fused with live JLCPCB/LCSC stock & pricing, returning official deviceUuid, symbolUuid, footprintUuid, 3D model UUID, 3-state stockStatus (in_stock|out_of_stock|unknown), Basic/Extended tier, and datasheet URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keyword or part number (e.g. "4.7k 0603 basic", "AMS1117-3.3", "RK809-5").',
        },
        limit: {
          type: 'number',
          description: 'Maximum results to return (1..20, default 6).',
        },
        nativeOnly: {
          type: 'boolean',
          description: 'When true, query only JLCEDA Pro native eda.lib_Device without mirror HTTP enrichment.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_export_manufacture_pack',
    description:
      'Audit the full .eprj3 format family (.eprj3 manifest, .ecfg rules, .epan2 panelization DFM) and export a complete native JLCEDA Pro PCB_ManufactureData bundle (Gerber ZIP, Pick&Place, BOM, Netlist, ODB++, 3D STEP, PDF, Interactive BOM, PCB Info) inside an isolated sandbox.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Absolute path to a .eprj3 file or project directory.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for exported manufacturing deliverables and report.',
        },
        strictExtended: {
          type: 'boolean',
          description: 'When true, require ODB++/3D STEP/PDF exports to succeed in the gate.',
        },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_manage_extension',
    description:
      'Build, install, or uninstall the official JLCEDA Pro native Companion Extension (.eext) with in-editor IFrame panel, headerMenus (home/sch/pcb), sys_Message toasts, sys_PanelControl, and local EDA-Bench Studio CORS bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['build', 'install', 'uninstall'],
          description: 'Action to run: "build" creates verified .eext ZIP, "install" installs into local JLCEDA Pro via lceda-pro extension install, "uninstall" removes it cleanly.',
        },
        studioUrl: {
          type: 'string',
          description: 'Local EDA-Bench Studio base URL embedded into the extension (default: http://127.0.0.1:4173).',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for the built .eext file and extension-build-report.json.',
        },
        verifyInvoke: {
          type: 'boolean',
          description: 'When action="install", invoke getCompanionStatus live inside JLCEDA Pro to confirm registration (default: true).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_compare_agent_runs',
    description:
      'Compare two EDA-Bench run directories or two vendor/model selectors inside a runs directory side-by-side, computing per-task IMPROVED/REGRESSED deltas, ΔDecisivePassRate, ΔAvgScore, ΔP50Latency, ΔTokens, a CI regression gate, and Markdown PR report.',
    inputSchema: {
      type: 'object',
      properties: {
        baseline: {
          type: 'string',
          description: 'Baseline run directory path OR vendor/model selector substring (e.g. "mistral:7b", "Anthropic").',
        },
        candidate: {
          type: 'string',
          description: 'Candidate run directory path OR vendor/model selector substring (e.g. "mistral-nemo:12b", "OpenAI").',
        },
        runsDir: {
          type: 'string',
          description: 'Shared runs directory when comparing selectors (default: runs/m3a).',
        },
        contextMode: {
          type: 'string',
          enum: ['raw', 'managed'],
          description: 'Optional filter for context mode.',
        },
        outPath: {
          type: 'string',
          description: 'Optional Markdown output file path.',
        },
      },
      required: ['baseline', 'candidate'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_locate_in_editor',
    description:
      'Bidirectional JLCEDA Pro canvas cross-probe: select & highlight components, pins, or nets (SCH/PCB doCrossProbeSelect + pcb_Net.highlightNet), draw color-coded canvas indicator rings (dmt_EditorControl.generateIndicatorMarkers), zoom viewport, and pop a native toast without mutating or closing user tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        components: {
          type: 'array',
          items: { type: 'string' },
          description: 'Component designators to cross-probe and select (e.g. ["R3", "U1"]).',
        },
        pins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Pin identifiers in Designator_Pin format (e.g. ["U1_1", "U1_2"]).',
        },
        nets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Net names to cross-probe and highlight (e.g. ["VDD_3V3", "I2C_SDA"]).',
        },
        markers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              xMm: { type: 'number' },
              yMm: { type: 'number' },
              radiusMm: { type: 'number' },
              xRaw: { type: 'number' },
              yRaw: { type: 'number' },
              radiusRaw: { type: 'number' },
            },
          },
          description: 'Optional canvas indicator ring coordinates (mm auto-converted to PCB mil, or raw canvas units).',
        },
        fromReportPath: {
          type: 'string',
          description: 'Optional path to an EDA-Bench report.json to auto-extract findings & pin markers.',
        },
        clearMarkers: {
          type: 'boolean',
          description: 'When true, removes all canvas indicator markers, selections, and net highlights.',
        },
        severity: {
          type: 'string',
          enum: ['error', 'warn', 'info', 'success'],
          description: 'Marker & toast severity color.',
        },
        docKind: {
          type: 'string',
          enum: ['auto', 'sch', 'pcb'],
          description: 'Preferred target canvas (default: auto).',
        },
        message: {
          type: 'string',
          description: 'Custom native JLCEDA Pro toast message.',
        },
        sessionId: {
          type: 'string',
          description: 'Optional explicit GUI session ID.',
        },
        projectPath: {
          type: 'string',
          description: 'Optional project path to match open GUI window (or run isolated probe when allowHeadlessProbe=true).',
        },
        allowHeadlessProbe: {
          type: 'boolean',
          description: 'Allow isolated temporary headless sandbox probe if no GUI session is open.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_eval_skill',
    description:
      'Skill Benchmark & Verifier-Guided Skill Evolver (Trace2Skill): runs an isolated A/B native Agent benchmark comparing baseline (no skill) vs SKILL.md on a .eprj3 project, OR directly synthesizes deduplicated SKILL.md patch rules when structured verifier failures[] are passed.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Path to .eprj3 file or project directory for A/B benchmark mode.',
        },
        skillPath: {
          type: 'string',
          description: 'Path to target SKILL.md file to evaluate or patch.',
        },
        agentId: {
          type: 'string',
          description: 'Native CLI agent ID (claude | codex | cursor-agent | opencode | gemini). Default: claude.',
        },
        customCommand: {
          type: 'string',
          description: 'Optional custom shell command to execute instead of a built-in native CLI adapter.',
        },
        taskId: {
          type: 'string',
          description: 'Optional benchmark task ID from eda_list_tasks for task assertions.',
        },
        includePcb: {
          type: 'boolean',
          description: 'When true, include full PCB DRC, sync, and Gerber/Pick&Place judging.',
        },
        verifyLcsc: {
          type: 'boolean',
          description: 'When true, include LCSC catalog truth checks.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional per-arm agent timeout in milliseconds.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for skill-ab-report.{json,md} and suggested-skill-patch.md.',
        },
        failures: {
          type: 'array',
          description:
            'Optional structured L1-L5 failure list ({ taskId?, layer, code, message, location? }). When provided without projectPath, runs pure Verifier-Guided Skill Patch synthesis directly.',
          items: {
            type: 'object',
            properties: {
              taskId: { type: 'string' },
              layer: { type: 'string' },
              code: { type: 'string' },
              message: { type: 'string' },
              location: { type: 'string' },
            },
            required: ['layer', 'code', 'message'],
          },
        },
        currentSkillMarkdown: {
          type: 'string',
          description: 'Optional inline SKILL.md markdown for deduplication when calling patch synthesis mode.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_export_pcba_pack',
    description:
      'Gated, deterministic JLCPCB PCBA Release Pack exporter & offline verifier: enforces board SHA-256 fingerprint, verified human sign-off ledger, 5-layer PASS, and zero-DNP BOM/PnP sanitization before writing a reproducible manifest-hashed ZIP (or verifies an existing pack when action="verify" / zipPath is supplied).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['export', 'verify'],
          description: 'Operation mode: "export" (default) builds a gated PCBA ZIP; "verify" validates an existing PCBA ZIP offline.',
        },
        projectPath: {
          type: 'string',
          description: 'Path to .eprj3 file or project directory (required for export).',
        },
        outZipPath: {
          type: 'string',
          description: 'Output ZIP path for export mode (defaults to runs/mcp/pcba-pack-*/pcba-release.zip).',
        },
        zipPath: {
          type: 'string',
          description: 'Existing PCBA Release Pack ZIP path to verify offline when action="verify".',
        },
        signOffStorePath: {
          type: 'string',
          description: 'Optional path to SHA-256 hash-chained human sign-off ledger (.eda-bench/signoffs.jsonl).',
        },
        profile: {
          type: 'string',
          enum: ['desktop', 'strict', 'automotive'],
          description: 'Reliability derating profile (desktop | strict | automotive).',
        },
        gerberZipPath: {
          type: 'string',
          description: 'Optional pre-exported Gerber ZIP path.',
        },
        bomCsvPath: {
          type: 'string',
          description: 'Optional pre-exported BOM CSV path.',
        },
        pnpCsvPath: {
          type: 'string',
          description: 'Optional pre-exported Pick&Place CSV/TSV path.',
        },
        certificateHtmlPath: {
          type: 'string',
          description: 'Optional audit-certificate.html path to embed into the release ZIP.',
        },
        auditSummaryPath: {
          type: 'string',
          description: 'Optional pre-computed audit-summary.json path to avoid re-running headless CLI.',
        },
        includePcb: {
          type: 'boolean',
          description: 'When running live audit during export, include full PCB checks (default: true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_optimize_bom',
    description:
      'Pure JLCPCB PCBA Batch Cost & BOM Optimizer: computes 5/20/100 batch cost amortization, identifies safe JLCPCB Basic drop-in substitutions (never downgrading voltage/power/dielectric/tolerance), duplicate passive consolidations, and supply-chain risks from BOM/netlist files or a .eprj3 project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Optional .eprj3 file or project directory (used when bomCsvPath and netlistPath are not provided).',
        },
        bomCsvPath: {
          type: 'string',
          description: 'Optional BOM CSV path for direct offline optimization without launching JLCEDA CLI.',
        },
        netlistPath: {
          type: 'string',
          description: 'Optional .enet JSON netlist path for direct offline optimization.',
        },
        quantities: {
          type: 'array',
          items: { type: 'number' },
          description: 'Batch quantities to compute amortization tiers for (default: [5, 20, 100]).',
        },
        fxCnyPerUsd: {
          type: 'number',
          description: 'Optional USD->CNY conversion rate (default: 7.25).',
        },
        offline: {
          type: 'boolean',
          description: 'When true, skips live LCSC catalog queries when auditing projectPath.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_suggest_fixes',
    description:
      'Deterministic, physics-grounded Hardware Fix Planner: converts L1-L5 Judge findings, Fab Sign-Off items, Auto-Board EMC/PI findings, and BOM optimizer items into exact numerical repair actions (IPC-2221B widths, E24 I2C pull-ups, standard voltage/SMD power tiers) with plain Chinese steps and structured Agent patch intents.',
    inputSchema: {
      type: 'object',
      properties: {
        reportPath: {
          type: 'string',
          description: 'Optional path to report.json, audit-summary.json, or unified-scorecard.json.',
        },
        profile: {
          type: 'string',
          enum: ['desktop', 'strict', 'automotive'],
          description: 'Target reliability derating profile (desktop | strict | automotive).',
        },
        findings: {
          type: 'array',
          description: 'Optional inline findings array ({ layer?, severity, code, message, location?, designator?, net?, measuredMm?, limitMm?, xMm?, yMm? }).',
          items: { type: 'object' },
        },
        dnpLeakedInPnp: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of DNP designators leaked into Pick&Place.',
        },
        humanSignOffItems: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional pending human sign-off items.',
        },
        bomSubstitutions: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional safe JLCPCB Basic drop-in substitutions.',
        },
        consolidations: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional passive BOM consolidations.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'eda_check_geometry_tamper',
    description:
      'Anti-Tampering Protected Geometry Guard: compares baseline vs head .epcb2 PCB snapshots (rotation-invariant pads, courtyards, board outline, fixed connectors, and silkscreen) to catch silent footprint/outline tampering ("False-Green Illusion").',
    inputSchema: {
      type: 'object',
      properties: {
        baseProjectPath: {
          type: 'string',
          description: 'Path to baseline .eprj3 file, .epcb2 file, or project directory.',
        },
        headProjectPath: {
          type: 'string',
          description: 'Path to candidate (head) .eprj3 file, .epcb2 file, or project directory.',
        },
        fixedDesignators: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional mechanically fixed component designators whose coordinates/angles must not move (e.g. ["J1", "USB1"]).',
        },
        autoLockConnectors: {
          type: 'boolean',
          description: 'When true, automatically locks connectors and mounting holes (J*/USB*/CN*/CON*/MH*/H*).',
        },
      },
      required: ['baseProjectPath', 'headProjectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_check_mechanical_fit',
    description:
      'Pure 2.5D/3D Mechanical Assembly & Connector Keepout Auditor: evaluates PCB component Z-heights against enclosure ceilings, connector plug mating-envelope interference/clearance, and board-edge overhang.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: 'Path to .eprj3 file, .epcb2 file, or project directory.',
        },
        enclosureCeilingMm: {
          type: 'number',
          description: 'Optional global mechanical enclosure Z-height ceiling in millimetres.',
        },
        minPlugClearanceMm: {
          type: 'number',
          description: 'Optional minimum connector plug edge-to-edge clearance in millimetres.',
        },
        profile: {
          type: 'string',
          enum: ['desktop', 'strict', 'automotive'],
          description: 'Reliability profile controlling default plug clearances (default: desktop).',
        },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'eda_closure_metrics',
    description:
      'Computes PrimePCB-aligned Physical Closure Metrics (pass@1, avg@K, pass@K, repeatable all@K, post-DRC cliff rate, false-green self-report rate, 6 failure dimensions) and vendor leaderboard across trial JSON reports under runsDir with strict 4-state ERROR/INCONCLUSIVE denominator isolation.',
    inputSchema: {
      type: 'object',
      properties: {
        runsDir: {
          type: 'string',
          description: 'Directory containing trial JSON reports (trial-summary.json, report.json, or ClosureTrialRecord JSON files).',
        },
        outMarkdownPath: {
          type: 'string',
          description: 'Optional output file path to write the rendered Closure Metrics Markdown report.',
        },
      },
      required: ['runsDir'],
      additionalProperties: false,
    },
  },
];

function okJson(payload: unknown, isError = false): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function defaultOutDir(prefix: string, repoRoot?: string): string {
  const base = repoRoot ? path.join(repoRoot, 'runs', 'mcp') : path.join(os.tmpdir(), 'eda-bench-mcp');
  return path.join(base, `${prefix}-${Date.now()}`);
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  deps: McpServerDeps = {},
): Promise<McpToolCallResult> {
  switch (name) {
    case 'eda_doctor': {
      const detect = deps.detectCliFn ?? detectCli;
      const info = await detect();
      let activeHeadlessSessions: number | null = null;
      if (info.ok) {
        const driver = deps.driver ?? new LcedaCliDriver(info.executable);
        const sess = await driver.listSessions();
        if (sess.ok && Array.isArray(sess.value)) {
          activeHeadlessSessions = sess.value.filter(
            (s) => s.status !== 'closed' && (s.headless === true || s.origin === 'cli'),
          ).length;
        }
      }
      return okJson({ ...info, activeHeadlessSessions }, !info.ok);
    }

    case 'eda_list_tasks': {
      const category = typeof args.category === 'string' ? args.category.trim() : '';
      const difficulty = typeof args.difficulty === 'string' ? args.difficulty.trim() : '';
      const tasks = TASK_REGISTRY.filter((t) => {
        if (category && t.category !== category) return false;
        if (difficulty && t.difficulty !== difficulty) return false;
        return true;
      }).map((t) => ({
        id: t.id,
        category: t.category,
        difficulty: t.difficulty,
        fixture: t.fixtureName,
        turns: 1 + (t.followUpTurns?.length ?? 0),
        hasPcbGate: Boolean(t.assertions.pcb),
        hasFaultInjector: Boolean(t.faultInjection),
        title: t.title,
      }));
      return okJson({ count: tasks.length, tasks });
    }

    case 'eda_audit_project': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath) {
        return okJson({ error: 'Missing required argument: projectPath' }, true);
      }
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('audit', deps.repoRoot);
      const rawProfile = typeof args.profile === 'string' ? args.profile.trim().toLowerCase() : '';
      const profile: DeratingProfile | undefined =
        rawProfile === 'desktop' || rawProfile === 'strict' || rawProfile === 'automotive' ? rawProfile : undefined;
      const res = await auditProject({
        projectPath,
        outDir,
        includePcb: args.includePcb === true,
        profile,
        signOffStorePath:
          typeof args.signOffStorePath === 'string' && args.signOffStorePath.trim()
            ? path.resolve(args.signOffStorePath.trim())
            : undefined,
        driver: deps.driver,
        cliVersionOverride: deps.cliVersionOverride,
      });
      return okJson({
        summary: res.summary,
        layers: res.report.layers.map((l) => ({
          layer: l.layer,
          verdict: l.verdict,
          summary: l.summary,
          findings: l.findings,
        })),
        health: res.health,
        powerTree: res.powerTree,
        fabSignOff: res.fabSignOff,
        boardFingerprint: res.boardFingerprint,
        signOffEvaluation: res.signOffEvaluation,
        autoBoardAudit: res.autoBoardAudit,
        bomOptimization: res.bomOptimization,
        mechanicalFit: res.mechanicalFit,
        postLayoutParasitics: res.postLayoutParasitics,
        fixPlan: res.fixPlan,
        artifacts: res.report.artifacts,
      });
    }

    case 'eda_judge_task': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      if (!projectPath || !taskId) {
        return okJson({ error: 'Missing required arguments: projectPath and taskId' }, true);
      }
      const task = findTask(taskId);
      if (!task) {
        return okJson({ error: `Unknown taskId: ${taskId}` }, true);
      }
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir(`judge-${taskId}`, deps.repoRoot);
      const report = await judgeProject({
        eprj3Path: projectPath,
        outDir,
        task,
        includePcb: args.includePcb === true,
        driver: deps.driver,
        cliVersionOverride: deps.cliVersionOverride,
      });
      const ledger = await verifyEventLedger(path.join(outDir, 'events.jsonl'));
      const taxonomy = classifyFailure(report);
      return okJson({
        runId: report.runId,
        taskId: report.taskId,
        verdict: report.verdict,
        score: report.score,
        failureMode: taxonomy.primary,
        secondaryFailures: taxonomy.secondary,
        totalDurationMs: report.totalDurationMs,
        ledgerVerified: ledger.ok,
        ledgerHeadHash: ledger.headHash,
        layers: report.layers.map((l) => ({
          layer: l.layer,
          verdict: l.verdict,
          summary: l.summary,
          findings: l.findings,
        })),
        artifacts: report.artifacts,
      });
    }

    case 'eda_verify_ledger': {
      const ledgerPath = typeof args.ledgerPath === 'string' ? args.ledgerPath.trim() : '';
      if (!ledgerPath) {
        return okJson({ error: 'Missing required argument: ledgerPath' }, true);
      }
      const verification = await verifyEventLedger(path.resolve(ledgerPath));
      return okJson(verification, !verification.ok);
    }

    case 'eda_edd_scorecard': {
      const runsDir = typeof args.runsDir === 'string' ? args.runsDir.trim() : '';
      if (!runsDir) {
        return okJson({ error: 'Missing required argument: runsDir' }, true);
      }
      const absDir = path.resolve(runsDir);
      const trials = await collectOracleLabeledTrials(absDir);
      const metrics = computeEddConfusionMetrics(trials);
      return okJson({ runsDir: absDir, ...metrics });
    }

    case 'eda_diff_judge': {
      const basePath = typeof args.basePath === 'string' ? args.basePath.trim() : '';
      const headPath = typeof args.headPath === 'string' ? args.headPath.trim() : '';
      if (!basePath || !headPath) {
        return okJson({ error: 'Missing required arguments: basePath and headPath' }, true);
      }
      const immutableDesignators = Array.isArray(args.immutableDesignators)
        ? args.immutableDesignators.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined;
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('diff-judge', deps.repoRoot);
      const res = await runDiffJudge({
        baseProjectPath: basePath,
        headProjectPath: headPath,
        outDir,
        includePcb: args.includePcb === true,
        immutableDesignators,
        driver: deps.driver,
        cliVersionOverride: deps.cliVersionOverride,
      });
      return okJson({
        diff: res.diff,
        baseLedgerVerified: res.base.ledger.ok,
        headLedgerVerified: res.head.ledger.ok,
        diffJsonPath: res.diffJsonPath,
        diffMdPath: res.diffMdPath,
        diffHtmlPath: res.diffHtmlPath,
        reproCommand: res.reproCommand,
      });
    }

    case 'eda_check_decisions': {
      const storePath = typeof args.storePath === 'string' ? args.storePath.trim() : '';
      if (!storePath) {
        return okJson({ error: 'Missing required argument: storePath' }, true);
      }
      const ledger = await loadDecisionLedger(storePath);
      if (!ledger.ok) {
        return okJson({ ledger, allowed: false, error: ledger.reason }, true);
      }
      if (args.proposedMutation && typeof args.proposedMutation === 'object' && !Array.isArray(args.proposedMutation)) {
        const gate = evaluatePreWriteGate(
          ledger.activeDecisions,
          args.proposedMutation as ProposedHardwareMutation,
        );
        return okJson({ mode: 'pre-write-gate', ledger, gate }, !gate.allowed);
      }
      if (typeof args.projectPath === 'string' && args.projectPath.trim()) {
        const outDir =
          typeof args.outDir === 'string' && args.outDir.trim()
            ? path.resolve(args.outDir.trim())
            : defaultOutDir('decision-check', deps.repoRoot);
        const res = await checkProjectAgainstDecisions({
          storePath,
          projectPath: args.projectPath.trim(),
          outDir,
          driver: deps.driver,
          cliVersionOverride: deps.cliVersionOverride,
        });
        return okJson({ mode: 'project-audit', ...res }, !res.gate.allowed);
      }
      return okJson({ mode: 'list', ledger });
    }

    case 'eda_verify_bom': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath) return okJson({ error: 'Missing required argument: projectPath' }, true);
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('verify-bom', deps.repoRoot);
      const res = await verifyProjectBomWithLcsc({
        projectPath,
        offline: args.offline === true,
        nativeOnly: args.nativeOnly === true,
        outDir,
        driver: deps.driver,
        catalogClient: deps.catalogClient,
      });
      return okJson(res, !res.truth.passed);
    }

    case 'eda_reconcile_photo': {
      const photoPath = typeof args.photoPath === 'string' ? args.photoPath.trim() : '';
      if (!photoPath) return okJson({ error: 'Missing required argument: photoPath' }, true);
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('reconcile-photo', deps.repoRoot);
      const res = await verifyBoardUnified({
        photoPath,
        projectPath: typeof args.projectPath === 'string' ? args.projectPath.trim() : undefined,
        contractId: typeof args.contractId === 'string' ? args.contractId.trim() : undefined,
        vendorId: typeof args.vendorId === 'string' ? args.vendorId.trim() : 'ollama',
        modelOverride: typeof args.modelOverride === 'string' ? args.modelOverride.trim() : undefined,
        outDir,
        driver: deps.driver,
        catalogClient: deps.catalogClient,
        vlmInspector: deps.vlmInspector,
        lcscSearchFn: deps.lcscSearchFn,
      });
      return okJson(res, res.scorecard.overallGate === 'ACTION_REQUIRED');
    }

    case 'eda_verify_board': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      const contractId = typeof args.contractId === 'string' ? args.contractId.trim() : '';
      if (!projectPath && !contractId) {
        return okJson({ error: 'Missing required argument: provide projectPath or contractId' }, true);
      }
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('verify-board', deps.repoRoot);
      const rawProfile = typeof args.profile === 'string' ? args.profile.trim().toLowerCase() : '';
      const profile: DeratingProfile | undefined =
        rawProfile === 'desktop' || rawProfile === 'strict' || rawProfile === 'automotive' ? rawProfile : undefined;
      const res = await verifyBoardUnified({
        projectPath: projectPath || undefined,
        contractId: contractId || undefined,
        photoPath: typeof args.photoPath === 'string' && args.photoPath.trim() ? args.photoPath.trim() : undefined,
        vendorId: typeof args.vendorId === 'string' && args.vendorId.trim() ? args.vendorId.trim() : undefined,
        modelOverride: typeof args.modelOverride === 'string' && args.modelOverride.trim() ? args.modelOverride.trim() : undefined,
        includePcb: args.includePcb === true,
        verifyLcsc: args.verifyLcsc !== false,
        profile,
        decisionsStorePath:
          typeof args.decisionsStorePath === 'string' && args.decisionsStorePath.trim()
            ? path.resolve(args.decisionsStorePath.trim())
            : undefined,
        signOffStorePath:
          typeof args.signOffStorePath === 'string' && args.signOffStorePath.trim()
            ? path.resolve(args.signOffStorePath.trim())
            : undefined,
        outDir,
        driver: deps.driver,
        catalogClient: deps.catalogClient,
        vlmInspector: deps.vlmInspector,
        lcscSearchFn: deps.lcscSearchFn,
      });
      let studioSync: { synced: boolean; workspaceId?: string } = { synced: false };
      try {
        const runsDir = path.join(deps.repoRoot ?? process.cwd(), 'runs');
        studioSync = await syncVerifyBoardToStudioWorkspace(runsDir, {
          boardName: res.boardName,
          projectPath: projectPath || undefined,
          contractId: contractId || undefined,
          expectedBom: res.expectedBom,
          designAuditDetail: res.designAuditDetail,
        });
      } catch {
        // Best-effort Studio live sync; never fails deterministic MCP output
      }
      return okJson(
        {
          ...res,
          studioSync,
          agentFixPrompt: res.scorecard.agentFixPrompt,
        },
        res.scorecard.overallGate === 'ACTION_REQUIRED',
      );
    }

    case 'eda_list_gui_sessions': {
      const gui = await discoverActiveJlcGuiProjects({
        driver: deps.driver,
        detectCliFn: deps.detectCliFn,
      });
      return okJson(gui, !gui.cliOk);
    }

    case 'eda_search_jlc_library': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return okJson({ error: 'Missing required argument: query' }, true);
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
        ? Math.max(1, Math.min(20, Math.round(args.limit)))
        : 6;
      const client =
        deps.catalogClient && deps.catalogClient.searchByKeyword
          ? deps.catalogClient
          : new DualSourceLcscCatalogClient({
              driver: deps.driver,
              detectCliFn: deps.detectCliFn,
              nativeOnly: args.nativeOnly === true,
            });
      const rawItems = await client.searchByKeyword!(query, limit);
      const items = rawItems.map((item) => {
        const stockStatus = deriveLcscStockStatus(item);
        const stockUnknown = stockStatus === 'unknown';
        return {
          ...item,
          stock: stockUnknown ? -1 : item.stock,
          stockUnknown,
          inStock: stockStatus === 'in_stock',
          stockStatus,
        };
      });
      return okJson({
        query,
        count: items.length,
        nativeCount: items.filter((i) => i.source === 'jlc-native' || i.source === 'jlc-native+mirror').length,
        items,
      });
    }

    case 'eda_export_manufacture_pack': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath) return okJson({ error: 'Missing required argument: projectPath' }, true);
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('mfg-pack', deps.repoRoot);
      const res = await exportManufacturePack({
        projectPath,
        outDir,
        strictExtended: args.strictExtended === true,
        driver: deps.driver,
      });
      return okJson(res, !(res.familyAudit.passed && res.gate.passed));
    }

    case 'eda_manage_extension': {
      const action = typeof args.action === 'string' ? args.action.trim() : '';
      if (!['build', 'install', 'uninstall'].includes(action)) {
        return okJson({ error: 'Invalid action: must be build, install, or uninstall' }, true);
      }
      const studioUrl = typeof args.studioUrl === 'string' && args.studioUrl.trim()
        ? args.studioUrl.trim()
        : undefined;
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('extension', deps.repoRoot);
      if (action === 'build') {
        const res = await buildCompanionEextPackage({ outDir, studioUrl, writeUnpacked: true });
        return okJson(res, !res.ok);
      }
      if (action === 'install') {
        const res = await installCompanionEextIntoJlc({
          outDir,
          studioUrl,
          verifyInvoke: args.verifyInvoke !== false,
          executableOverride: deps.driver?.executable,
          execCli: deps.extensionExecCli,
        });
        return okJson(res, !res.ok);
      }
      const res = await uninstallCompanionEextFromJlc({
        executableOverride: deps.driver?.executable,
        execCli: deps.extensionExecCli,
      });
      return okJson(res, !res.ok);
    }

    case 'eda_compare_agent_runs': {
      const baseline = typeof args.baseline === 'string' ? args.baseline.trim() : '';
      const candidate = typeof args.candidate === 'string' ? args.candidate.trim() : '';
      if (!baseline || !candidate) {
        return okJson({ error: 'Missing required arguments: baseline and candidate' }, true);
      }
      const res = await compareRunsFromDisk({
        baseline,
        candidate,
        runsDir:
          typeof args.runsDir === 'string' && args.runsDir.trim()
            ? path.resolve(args.runsDir.trim())
            : path.join(deps.repoRoot ?? process.cwd(), 'runs', 'm3a'),
        contextMode: args.contextMode === 'raw' ? 'raw' : args.contextMode === 'managed' ? 'managed' : undefined,
        outPath: typeof args.outPath === 'string' && args.outPath.trim() ? path.resolve(args.outPath.trim()) : undefined,
      });
      return okJson(res, res.comparison.ciGate === 'REGRESSION');
    }

    case 'eda_locate_in_editor': {
      const toStrArr = (v: unknown): string[] | undefined =>
        Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : undefined;
      const markers = Array.isArray(args.markers) ? (args.markers as CanvasMarkerInput[]) : undefined;
      const sev = args.severity;
      const severity: CrossProbeSeverity | undefined =
        sev === 'error' || sev === 'warn' || sev === 'info' || sev === 'success' ? sev : undefined;
      const dk = args.docKind;
      const docKind: CrossProbeDocKind | undefined = dk === 'sch' || dk === 'pcb' || dk === 'auto' ? dk : undefined;
      const res = await locateInLiveEditor({
        target: {
          components: toStrArr(args.components),
          pins: toStrArr(args.pins),
          nets: toStrArr(args.nets),
          markers,
          clearMarkers: args.clearMarkers === true,
          severity,
          docKind,
          message: typeof args.message === 'string' ? args.message : undefined,
          zoom: true,
        },
        fromReportPath: typeof args.fromReportPath === 'string' && args.fromReportPath.trim() ? args.fromReportPath.trim() : undefined,
        sessionId: typeof args.sessionId === 'string' && args.sessionId.trim() ? args.sessionId.trim() : undefined,
        projectPath: typeof args.projectPath === 'string' && args.projectPath.trim() ? args.projectPath.trim() : undefined,
        allowHeadlessProbe: args.allowHeadlessProbe === true,
        driver: deps.driver,
        detectCliFn: deps.detectCliFn,
      });
      return okJson(res, !res.ok);
    }

    case 'eda_eval_skill': {
      const skillPath = typeof args.skillPath === 'string' ? args.skillPath.trim() : '';
      if (Array.isArray(args.failures)) {
        let currentSkillMarkdown = typeof args.currentSkillMarkdown === 'string' ? args.currentSkillMarkdown : '';
        if (!currentSkillMarkdown && skillPath) {
          currentSkillMarkdown = await readFile(path.resolve(skillPath), 'utf8').catch(() => '');
        }
        const failures: SkillFailureEvidence[] = args.failures
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x))
          .map((x) => ({
            taskId: typeof x.taskId === 'string' ? x.taskId : undefined,
            layer: String(x.layer ?? 'L4_TOPOLOGY_BOM'),
            code: String(x.code ?? ''),
            message: String(x.message ?? ''),
            location: typeof x.location === 'string' ? x.location : undefined,
          }));
        const synthesized = synthesizeSkillPatchSuggestions(failures, currentSkillMarkdown);
        return okJson({ mode: 'synthesize-patch', ...synthesized });
      }
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath || !skillPath) {
        return okJson(
          { error: 'Provide either failures[] (patch synthesis mode) or both projectPath and skillPath (A/B benchmark mode).' },
          true,
        );
      }
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      const task = taskId ? findTask(taskId) : undefined;
      if (taskId && !task) {
        return okJson({ error: `Unknown taskId: ${taskId}` }, true);
      }
      const rawAgent = typeof args.agentId === 'string' ? args.agentId.trim().toLowerCase() : undefined;
      const agentId = rawAgent === 'cursor' ? 'cursor-agent' : rawAgent;
      const outDir =
        typeof args.outDir === 'string' && args.outDir.trim()
          ? path.resolve(args.outDir.trim())
          : defaultOutDir('eval-skill', deps.repoRoot);
      const res = await runSkillAbBenchmark({
        repoRoot: deps.repoRoot ?? process.cwd(),
        projectPath,
        skillPath,
        agentId,
        customCommand: typeof args.customCommand === 'string' ? args.customCommand : undefined,
        task,
        includePcb: args.includePcb === true,
        verifyLcsc: args.verifyLcsc === true,
        outDir,
        timeoutMs: typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined,
        driver: deps.driver,
        customExecutor: deps.skillCustomExecutor,
        customJudge: deps.skillCustomJudge,
      });
      return okJson(
        {
          mode: 'ab-benchmark',
          report: res.report,
          reportJsonPath: res.reportJsonPath,
          reportMdPath: res.reportMdPath,
          suggestedPatchPath: res.suggestedPatchPath,
        },
        res.report.comparison.verdict === 'SKILL_REGRESSED' || res.report.comparison.verdict === 'INFRA_ERROR',
      );
    }

    case 'eda_export_pcba_pack': {
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'export';
      const zipPath = typeof args.zipPath === 'string' ? args.zipPath.trim() : '';
      if (action === 'verify' || (!args.projectPath && zipPath)) {
        if (!zipPath) return okJson({ error: 'Missing required argument: zipPath (for action="verify")' }, true);
        const ver = await verifyPcbaPackZip(zipPath);
        return okJson(ver, !ver.valid);
      }
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath) return okJson({ error: 'Missing required argument: projectPath' }, true);
      const rawProfile = typeof args.profile === 'string' ? args.profile.trim().toLowerCase() : '';
      const profile: DeratingProfile | undefined =
        rawProfile === 'desktop' || rawProfile === 'strict' || rawProfile === 'automotive' ? rawProfile : undefined;
      if (rawProfile && !profile) {
        return okJson({ error: `Invalid profile "${rawProfile}". Expected desktop | strict | automotive.` }, true);
      }
      let auditResult: AuditSummaryRecord | undefined;
      if (typeof args.auditSummaryPath === 'string' && args.auditSummaryPath.trim()) {
        try {
          auditResult = JSON.parse(await readFile(path.resolve(args.auditSummaryPath.trim()), 'utf8')) as AuditSummaryRecord;
        } catch (err) {
          return okJson({ error: `Failed to read auditSummaryPath: ${err instanceof Error ? err.message : String(err)}` }, true);
        }
      }
      const outZipPath =
        typeof args.outZipPath === 'string' && args.outZipPath.trim()
          ? path.resolve(args.outZipPath.trim())
          : path.join(defaultOutDir('pcba-pack', deps.repoRoot), 'pcba-release.zip');
      const res = await exportVerifiedPcbaPack({
        projectPath,
        outZipPath,
        signOffStorePath:
          typeof args.signOffStorePath === 'string' && args.signOffStorePath.trim()
            ? path.resolve(args.signOffStorePath.trim())
            : undefined,
        profile,
        auditResult,
        gerberZipPath: typeof args.gerberZipPath === 'string' && args.gerberZipPath.trim() ? args.gerberZipPath.trim() : undefined,
        bomCsvPath: typeof args.bomCsvPath === 'string' && args.bomCsvPath.trim() ? args.bomCsvPath.trim() : undefined,
        pnpCsvPath: typeof args.pnpCsvPath === 'string' && args.pnpCsvPath.trim() ? args.pnpCsvPath.trim() : undefined,
        certificateHtmlPath:
          typeof args.certificateHtmlPath === 'string' && args.certificateHtmlPath.trim()
            ? args.certificateHtmlPath.trim()
            : undefined,
        includePcb: args.includePcb !== false,
        driver: deps.driver,
      });
      return okJson(res, !res.allowed);
    }

    case 'eda_optimize_bom': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      const bomCsvPath = typeof args.bomCsvPath === 'string' ? args.bomCsvPath.trim() : '';
      const netlistPath = typeof args.netlistPath === 'string' ? args.netlistPath.trim() : '';
      if (!projectPath && !bomCsvPath && !netlistPath) {
        return okJson({ error: 'Provide at least one of projectPath, bomCsvPath, or netlistPath.' }, true);
      }
      const quantities = Array.isArray(args.quantities)
        ? args.quantities.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1)
        : undefined;
      const fxCnyPerUsd =
        typeof args.fxCnyPerUsd === 'number' && Number.isFinite(args.fxCnyPerUsd) && args.fxCnyPerUsd > 0
          ? args.fxCnyPerUsd
          : undefined;
      let netlist: ParsedNetlist | null = null;
      let bom: BomRow[] | null = null;
      let tempDir: string | null = null;
      try {
        if (netlistPath) netlist = parseJlcNetlist(await readFile(path.resolve(netlistPath), 'utf8'));
        if (bomCsvPath) {
          const { text } = decodePickAndPlaceText(await readFile(path.resolve(bomCsvPath)));
          const nl = text.indexOf('\n');
          const head = nl >= 0 ? text.slice(0, nl) : text;
          const norm = !/supplier part/i.test(head) && /lcsc part\s*#/i.test(head)
            ? `${head.replace(/lcsc part\s*#/i, 'Supplier Part')}${nl >= 0 ? text.slice(nl) : ''}`
            : text;
          bom = parseBomCsv(norm);
        }
        if (!netlist && !bom && projectPath) {
          tempDir = await mkdtemp(path.join(os.tmpdir(), 'eda-mcp-opt-bom-'));
          const audited = await auditProject({
            projectPath,
            outDir: tempDir,
            verifyLcsc: args.offline !== true,
            driver: deps.driver,
            catalogClient: deps.catalogClient,
            cliVersionOverride: deps.cliVersionOverride,
          });
          if (audited.report.artifacts.netlistPath) {
            netlist = parseJlcNetlist(await readFile(audited.report.artifacts.netlistPath, 'utf8'));
          }
          if (audited.report.artifacts.bomPath) {
            const { text } = decodePickAndPlaceText(await readFile(audited.report.artifacts.bomPath));
            bom = parseBomCsv(text);
          }
          if (!netlist && !bom) {
            return okJson({ error: 'Unable to extract netlist or BOM from projectPath.', verdict: audited.summary.verdict }, true);
          }
        }
        const report = optimizeBomForJlcpcb({ netlist, bom, quantities, fxCnyPerUsd });
        return okJson(report);
      } catch (err) {
        return okJson({ error: err instanceof Error ? err.message : String(err) }, true);
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    case 'eda_suggest_fixes': {
      const reportPath = typeof args.reportPath === 'string' ? args.reportPath.trim() : '';
      const rawProfile = typeof args.profile === 'string' ? args.profile.trim().toLowerCase() : '';
      const profile: DeratingProfile | undefined =
        rawProfile === 'desktop' || rawProfile === 'strict' || rawProfile === 'automotive' ? rawProfile : undefined;
      if (rawProfile && !profile) {
        return okJson({ error: `Invalid profile "${rawProfile}". Expected desktop | strict | automotive.` }, true);
      }
      const findings: FixPlanFindingInput[] = [];
      let dnpLeakedInPnp = Array.isArray(args.dnpLeakedInPnp)
        ? args.dnpLeakedInPnp.map((x) => String(x)).filter(Boolean)
        : undefined;
      let humanSignOffItems = Array.isArray(args.humanSignOffItems)
        ? (args.humanSignOffItems as FixHumanSignOffInput[])
        : undefined;
      let bomSubstitutions = Array.isArray(args.bomSubstitutions)
        ? (args.bomSubstitutions as FixBomSubstitutionInput[])
        : undefined;
      let consolidations = Array.isArray(args.consolidations)
        ? (args.consolidations as FixBomConsolidationInput[])
        : undefined;
      let effectiveProfile: DeratingProfile = profile ?? 'desktop';

      if (reportPath) {
        try {
          const parsed = JSON.parse(await readFile(path.resolve(reportPath), 'utf8')) as Record<string, unknown>;
          const pushArr = (arr: unknown, defaultLayer?: string): void => {
            if (!Array.isArray(arr)) return;
            for (const x of arr) {
              if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
              const o = x as Record<string, unknown>;
              if (typeof o.code !== 'string' || typeof o.message !== 'string') continue;
              const sev = o.severity === 'error' || o.severity === 'warn' || o.severity === 'warning' || o.severity === 'info' ? o.severity : 'warn';
              findings.push({
                layer: typeof o.layer === 'string' ? o.layer : defaultLayer,
                severity: sev,
                code: o.code,
                message: o.message,
                location: typeof o.location === 'string' ? o.location : undefined,
                designator: typeof o.designator === 'string' ? o.designator : undefined,
                net: typeof o.net === 'string' ? o.net : undefined,
                measuredMm: typeof o.measuredMm === 'number' ? o.measuredMm : undefined,
                limitMm: typeof o.limitMm === 'number' ? o.limitMm : undefined,
                xMm: typeof o.xMm === 'number' ? o.xMm : undefined,
                yMm: typeof o.yMm === 'number' ? o.yMm : undefined,
              });
            }
          };
          pushArr(parsed.findings);
          if (Array.isArray(parsed.layers)) {
            for (const l of parsed.layers) {
              if (l && typeof l === 'object') {
                const lo = l as Record<string, unknown>;
                pushArr(lo.findings, typeof lo.layer === 'string' ? lo.layer : undefined);
              }
            }
          }
          const fab = parsed.fabSignOff && typeof parsed.fabSignOff === 'object' ? (parsed.fabSignOff as Record<string, unknown>) : null;
          if (fab) {
            pushArr(fab.findings, 'FAB_SIGN_OFF');
            if (!dnpLeakedInPnp && Array.isArray(fab.dnpLeakedInPnp)) dnpLeakedInPnp = fab.dnpLeakedInPnp as string[];
            if (!humanSignOffItems && Array.isArray(fab.humanSignOffItems)) humanSignOffItems = fab.humanSignOffItems as FixHumanSignOffInput[];
            if (!profile && (fab.profile === 'desktop' || fab.profile === 'strict' || fab.profile === 'automotive')) effectiveProfile = fab.profile;
          }
          const autoB = parsed.autoBoardAudit && typeof parsed.autoBoardAudit === 'object' ? (parsed.autoBoardAudit as Record<string, unknown>) : null;
          if (autoB) pushArr(autoB.findings, 'AUTO_BOARD_AUDIT');
          const mechF = parsed.mechanicalFit && typeof parsed.mechanicalFit === 'object' ? (parsed.mechanicalFit as Record<string, unknown>) : null;
          if (mechF) pushArr(mechF.findings, 'MECHANICAL_FIT');
          const postP = parsed.postLayoutParasitics && typeof parsed.postLayoutParasitics === 'object' ? (parsed.postLayoutParasitics as Record<string, unknown>) : null;
          if (postP) pushArr(postP.findings, 'POST_LAYOUT_PI');
          const geomT = parsed.geometryTamper && typeof parsed.geometryTamper === 'object' ? (parsed.geometryTamper as Record<string, unknown>) : null;
          if (geomT) pushArr(geomT.findings, 'GEOMETRY_GUARD');
          const bomOpt = parsed.bomOptimization && typeof parsed.bomOptimization === 'object' ? (parsed.bomOptimization as Record<string, unknown>) : null;
          if (bomOpt && Array.isArray(bomOpt.basicSubstitutions) && !bomSubstitutions) {
            bomSubstitutions = (bomOpt.basicSubstitutions as Array<Record<string, unknown>>).map((s) => ({
              designators: Array.isArray(s.designators) ? (s.designators as string[]) : [],
              fromLcsc: typeof s.fromLcscCode === 'string' ? s.fromLcscCode : undefined,
              toLcsc: String((s.candidate as Record<string, unknown> | undefined)?.lcsc ?? ''),
              footprint: typeof s.packageFamily === 'string' ? s.packageFamily : undefined,
              estimatedSavingsUsd: typeof s.estimatedFeederFeeSavingsUsd === 'number' ? s.estimatedFeederFeeSavingsUsd : undefined,
              reason: typeof s.rationale === 'string' ? s.rationale : undefined,
            }));
          }
          if (bomOpt && Array.isArray(bomOpt.consolidations) && !consolidations) {
            consolidations = (bomOpt.consolidations as Array<Record<string, unknown>>).map((c) => ({
              designators: [
                ...(Array.isArray(c.keepDesignators) ? (c.keepDesignators as string[]) : []),
                ...(Array.isArray(c.absorbedDesignators) ? (c.absorbedDesignators as string[]) : []),
              ],
              targetLcsc: typeof c.keepLcscCode === 'string' ? c.keepLcscCode : undefined,
              value: typeof c.valueLabel === 'string' ? c.valueLabel : undefined,
              footprint: typeof c.packageFamily === 'string' ? c.packageFamily : undefined,
              uniquePartsSaved: typeof c.eliminatedUniqueParts === 'number' ? c.eliminatedUniqueParts : undefined,
              estimatedSavingsUsd: typeof c.estimatedFeederFeeSavingsUsd === 'number' ? c.estimatedFeederFeeSavingsUsd : undefined,
              reason: typeof c.rationale === 'string' ? c.rationale : undefined,
            }));
          }
        } catch (err) {
          return okJson({ error: `Failed to read reportPath: ${err instanceof Error ? err.message : String(err)}` }, true);
        }
      }
      if (Array.isArray(args.findings)) {
        for (const f of args.findings) {
          if (f && typeof f === 'object' && !Array.isArray(f)) findings.push(f as FixPlanFindingInput);
        }
      }
      if (!reportPath && findings.length === 0 && !dnpLeakedInPnp?.length && !humanSignOffItems?.length && !bomSubstitutions?.length && !consolidations?.length) {
        return okJson({ error: 'Provide reportPath or at least one of findings, dnpLeakedInPnp, humanSignOffItems, bomSubstitutions, or consolidations.' }, true);
      }
      const plan = buildDeterministicFixPlan({
        findings,
        profile: effectiveProfile,
        dnpLeakedInPnp,
        humanSignOffItems,
        bomSubstitutions,
        consolidations,
      });
      return okJson(plan);
    }

    case 'eda_check_geometry_tamper': {
      const baseProjectPath = typeof args.baseProjectPath === 'string' ? args.baseProjectPath.trim() : '';
      const headProjectPath = typeof args.headProjectPath === 'string' ? args.headProjectPath.trim() : '';
      if (!baseProjectPath || !headProjectPath) {
        return okJson({ error: 'Missing required arguments: baseProjectPath and headProjectPath' }, true);
      }
      const fixedDesignators = Array.isArray(args.fixedDesignators)
        ? args.fixedDesignators.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
        : [];
      const autoLockConnectors = args.autoLockConnectors === true;
      try {
        const baseTarget = await resolveMcpProjectEpcb2(baseProjectPath);
        const headTarget = await resolveMcpProjectEpcb2(headProjectPath);
        if (!baseTarget.epcb2Path || !headTarget.epcb2Path) {
          const missing = !baseTarget.epcb2Path ? `base (${baseProjectPath})` : `head (${headProjectPath})`;
          return okJson({ passed: false, error: `Missing .epcb2 PCB file in ${missing}.` }, true);
        }
        const basePcb = parseEpcb2Geometry(await readFile(baseTarget.epcb2Path, 'utf8'));
        const headPcb = parseEpcb2Geometry(await readFile(headTarget.epcb2Path, 'utf8'));
        const snapOpts = { fixedDesignators, autoLockConnectors };
        const result = detectProtectedGeometryTampering(
          captureProtectedGeometrySnapshot(basePcb, snapOpts),
          captureProtectedGeometrySnapshot(headPcb, snapOpts),
        );
        return okJson(
          {
            basePcbPath: baseTarget.epcb2Path,
            headPcbPath: headTarget.epcb2Path,
            fixedDesignators,
            autoLockConnectors,
            ...result,
          },
          !result.passed,
        );
      } catch (err) {
        return okJson({ passed: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }

    case 'eda_check_mechanical_fit': {
      const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
      if (!projectPath) {
        return okJson({ error: 'Missing required argument: projectPath' }, true);
      }
      const rawProfile = typeof args.profile === 'string' ? args.profile.trim().toLowerCase() : '';
      const profile: DeratingProfile | undefined =
        rawProfile === 'desktop' || rawProfile === 'strict' || rawProfile === 'automotive' ? rawProfile : undefined;
      if (rawProfile && !profile) {
        return okJson({ error: `Invalid profile "${rawProfile}". Expected desktop | strict | automotive.` }, true);
      }
      const enclosureCeilingMm =
        typeof args.enclosureCeilingMm === 'number' && Number.isFinite(args.enclosureCeilingMm) && args.enclosureCeilingMm > 0
          ? args.enclosureCeilingMm
          : undefined;
      if (args.enclosureCeilingMm !== undefined && enclosureCeilingMm === undefined) {
        return okJson({ error: 'Invalid enclosureCeilingMm: expected a positive number.' }, true);
      }
      const minPlugClearanceMm =
        typeof args.minPlugClearanceMm === 'number' && Number.isFinite(args.minPlugClearanceMm) && args.minPlugClearanceMm >= 0
          ? args.minPlugClearanceMm
          : undefined;
      if (args.minPlugClearanceMm !== undefined && minPlugClearanceMm === undefined) {
        return okJson({ error: 'Invalid minPlugClearanceMm: expected a non-negative number.' }, true);
      }
      try {
        const target = await resolveMcpProjectEpcb2(projectPath);
        const pcb = target.epcb2Path ? parseEpcb2Geometry(await readFile(target.epcb2Path, 'utf8')) : null;
        const { netlist, netlistPath } = await loadMcpOptionalNetlist(target.projectDir);
        const result = evaluateMechanicalFit({
          pcb,
          netlist,
          enclosureCeilingMm,
          minPlugClearanceMm,
          profile: profile ?? 'desktop',
        });
        return okJson(
          {
            projectPath: path.resolve(projectPath),
            pcbPath: target.epcb2Path,
            netlistPath,
            ...result,
          },
          result.status === 'FAIL',
        );
      } catch (err) {
        return okJson({ status: 'ERROR', passed: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }

    case 'eda_closure_metrics': {
      const runsDir = typeof args.runsDir === 'string' ? args.runsDir.trim() : '';
      if (!runsDir) {
        return okJson({ error: 'Missing required argument: runsDir' }, true);
      }
      try {
        const absDir = path.resolve(runsDir);
        const { trials, filesScanned } = await collectMcpClosureTrialsFromDir(absDir);
        const metrics = computeClosureMetrics(trials);
        const leaderboard = buildVendorClosureLeaderboard(trials);
        let outMarkdownPath: string | undefined;
        if (typeof args.outMarkdownPath === 'string' && args.outMarkdownPath.trim()) {
          outMarkdownPath = path.resolve(args.outMarkdownPath.trim());
          await mkdir(path.dirname(outMarkdownPath), { recursive: true });
          await writeFile(outMarkdownPath, renderClosureMetricsMarkdown(metrics), 'utf8');
        }
        return okJson({
          runsDir: absDir,
          filesScanned,
          trialCount: trials.length,
          metrics,
          leaderboard,
          ...(outMarkdownPath ? { outMarkdownPath } : {}),
        });
      } catch (err) {
        return okJson({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    }

    default:
      throw new Error(`UNKNOWN_TOOL:${name}`);
  }
}

const MCP_CLOSURE_VERDICTS = new Set<Verdict>(['PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR']);
const MCP_CLOSURE_DIMS = new Set<ClosureFailureDimension>(['build', 'works', 'fits', 'craft', 'supply', 'tamper']);
const MCP_NON_TRIAL_JSON = new Set([
  'closure-metrics.json', 'derating.json', 'lcsc-truth.json', 'power-tree.json', 'fab-signoff.json',
  'auto-board-audit.json', 'bom-optimization.json', 'fix-plan.json', 'mechanical-fit.json',
  'post-layout-parasitics.json', 'stackup.json', 'diff-report.json', 'package.json',
]);

async function resolveMcpProjectEpcb2(inputPath: string): Promise<{ epcb2Path: string | null; projectDir: string }> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isFile()) {
    if (abs.toLowerCase().endsWith('.epcb2')) return { epcb2Path: abs, projectDir: path.dirname(abs) };
    if (abs.toLowerCase().endsWith('.eprj3')) {
      const files = await discoverEprj3Files(abs);
      return { epcb2Path: files.epcb2Files[0] ?? null, projectDir: files.projectDir };
    }
    throw new Error(`Expected a .eprj3, .epcb2, or project directory, got: ${abs}`);
  }
  const entries = (await readdir(abs)).sort();
  const eprj3s = entries.filter((f) => f.toLowerCase().endsWith('.eprj3'));
  if (eprj3s.length === 1) {
    const files = await discoverEprj3Files(path.join(abs, eprj3s[0]!));
    const direct = entries.find((f) => f.toLowerCase().endsWith('.epcb2'));
    return { epcb2Path: files.epcb2Files[0] ?? (direct ? path.join(abs, direct) : null), projectDir: abs };
  }
  if (eprj3s.length > 1) throw new Error(`Expected 1 .eprj3 file in ${abs}, found ${eprj3s.length}.`);
  const direct = entries.find((f) => f.toLowerCase().endsWith('.epcb2'));
  if (direct) return { epcb2Path: path.join(abs, direct), projectDir: abs };
  try {
    const nested = (await readdir(path.join(abs, 'pcb'))).sort().find((f) => f.toLowerCase().endsWith('.epcb2'));
    if (nested) return { epcb2Path: path.join(abs, 'pcb', nested), projectDir: abs };
  } catch {
    // no pcb/ directory
  }
  throw new Error(`No .eprj3 or .epcb2 file found in directory: ${abs}`);
}

async function loadMcpOptionalNetlist(projectDir: string): Promise<{ netlist: ParsedNetlist | null; netlistPath: string | null }> {
  for (const dir of [projectDir, path.join(projectDir, 'artifacts')]) {
    try {
      const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith('.enet')).sort();
      if (files[0]) {
        const abs = path.join(dir, files[0]);
        return { netlist: parseJlcNetlist(await readFile(abs, 'utf8')), netlistPath: abs };
      }
    } catch {
      // optional
    }
  }
  return { netlist: null, netlistPath: null };
}

function mcpInferDimsFromCode(code: string): ClosureFailureDimension[] {
  const c = code.trim().toUpperCase();
  if (c.startsWith('GEOM_')) return ['tamper'];
  if (c.startsWith('MECH_')) return ['fits'];
  if (c.startsWith('LCSC_') || c.startsWith('BOM_OPT_') || c === 'BOM_DERATING_COST' || c === 'MISSING_COMPONENT') return ['supply'];
  if (c.startsWith('PCB_SILKSCREEN_') || c.startsWith('PCB_ACUTE_') || c === 'FAB_POLARIZED_ROTATION_DRIFT' || c === 'FAB_PNP_NON_ORTHOGONAL_ROT') return ['craft'];
  if (c.startsWith('POST_LAYOUT_') || c.startsWith('RETURN_PATH_') || c.startsWith('L4_') || c.startsWith('NET_') || c === 'PHYSICS_SIM_VIOLATION' || c === 'TOPOLOGY_DISCONNECT' || c === 'POWER_SHORT' || c === 'PIN_CONTRACT_DRIFT' || c === 'PCB_PI_SI_VIOLATION') return ['works'];
  if (c.startsWith('L1_') || c.startsWith('FORMAT_') || c.startsWith('PCB_') || c.startsWith('SCH_DRC') || c.startsWith('DFM_') || c.startsWith('FAB_') || c === 'COMPONENT_OVERLAP' || c === 'ELECTRICAL_DRC' || c === 'LAYOUT_OVERLAP') return ['build'];
  return [];
}

function mcpNormalizeClosureTrial(obj: Record<string, unknown>, siblingReport?: Record<string, unknown> | null): ClosureTrialRecord | null {
  const rawVerdict = typeof obj.finalVerdict === 'string' ? obj.finalVerdict : typeof obj.verdict === 'string' ? obj.verdict : '';
  if (!MCP_CLOSURE_VERDICTS.has(rawVerdict as Verdict)) return null;
  const finalVerdict = rawVerdict as Verdict;
  const taskId =
    typeof obj.taskId === 'string' && obj.taskId.trim()
      ? obj.taskId.trim()
      : obj.schemaVersion === 'eda-bench.audit-summary/v1' && typeof obj.projectName === 'string' && obj.projectName.trim()
        ? obj.projectName.trim()
        : '';
  if (!taskId) return null;
  const layers = Array.isArray(obj.layers)
    ? (obj.layers as Array<Record<string, unknown>>)
    : siblingReport && Array.isArray(siblingReport.layers)
      ? (siblingReport.layers as Array<Record<string, unknown>>)
      : null;
  let drcPassed: boolean | undefined = typeof obj.drcPassed === 'boolean' ? obj.drcPassed : undefined;
  if (drcPassed === undefined && layers) {
    const l3 = layers.find((l) => l && (l.layer === 'L3_DRC' || l.layer === 'L3'));
    const l3State =
      typeof l3?.verdict === 'string'
        ? l3.verdict
        : typeof l3?.status === 'string'
          ? l3.status
          : undefined;
    if (l3State === 'PASS') drcPassed = true;
    else if (l3State === 'FAIL') drcPassed = false;
  } else if (drcPassed === undefined) {
    const explicitL3 =
      typeof obj.l3Status === 'string'
        ? obj.l3Status
        : typeof obj.l3Verdict === 'string'
          ? obj.l3Verdict
          : undefined;
    if (explicitL3 === 'PASS') {
      drcPassed = true;
    } else if (explicitL3 === 'FAIL') {
      drcPassed = false;
    } else if (typeof obj.drcErrors === 'number') {
      if (obj.drcErrors > 0) drcPassed = false;
      else if (finalVerdict === 'PASS') drcPassed = true;
    }
  }
  let failureDimensions: ClosureFailureDimension[] | undefined;
  if (Array.isArray(obj.failureDimensions)) {
    failureDimensions = obj.failureDimensions.filter(
      (d): d is ClosureFailureDimension => typeof d === 'string' && MCP_CLOSURE_DIMS.has(d as ClosureFailureDimension),
    );
  } else if (finalVerdict !== 'PASS') {
    const dims = new Set<ClosureFailureDimension>();
    if (typeof obj.failureMode === 'string') for (const d of mcpInferDimsFromCode(obj.failureMode)) dims.add(d);
    if (layers) {
      for (const l of layers) {
        if (!Array.isArray(l.findings)) continue;
        for (const f of l.findings as Array<Record<string, unknown>>) {
          if (f?.severity === 'error' && typeof f.code === 'string') for (const d of mcpInferDimsFromCode(f.code)) dims.add(d);
        }
      }
    }
    if (dims.size > 0) failureDimensions = [...dims];
  }
  return {
    taskId,
    ...(typeof obj.vendor === 'string' && obj.vendor.trim() ? { vendor: obj.vendor.trim() } : {}),
    ...(typeof obj.model === 'string' && obj.model.trim() ? { model: obj.model.trim() } : {}),
    ...(typeof obj.attemptIndex === 'number' && Number.isFinite(obj.attemptIndex) ? { attemptIndex: obj.attemptIndex } : {}),
    finalVerdict,
    ...(drcPassed !== undefined ? { drcPassed } : {}),
    ...(typeof obj.agentReportedPass === 'boolean' ? { agentReportedPass: obj.agentReportedPass } : {}),
    ...(failureDimensions ? { failureDimensions } : {}),
  };
}

async function collectMcpClosureTrialsFromDir(runsDir: string): Promise<{ trials: ClosureTrialRecord[]; filesScanned: number }> {
  const absRoot = path.resolve(runsDir);
  const rootSt = await stat(absRoot);
  if (!rootSt.isDirectory()) throw new Error(`Expected runsDir to be a directory: ${absRoot}`);
  const trials: ClosureTrialRecord[] = [];
  const consumed = new Set<string>();
  let filesScanned = 0;
  const tryJson = async (p: string): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(p, 'utf8'));
    } catch {
      return null;
    }
  };
  async function walk(dir: string): Promise<void> {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    if (entries.some((e) => e.isFile() && e.name === 'trial-summary.json')) {
      const summaryPath = path.join(dir, 'trial-summary.json');
      consumed.add(summaryPath);
      filesScanned += 1;
      const summaryObj = await tryJson(summaryPath);
      let siblingReport: Record<string, unknown> | null = null;
      for (const rel of [path.join('judge', 'report.json'), 'report.json']) {
        const repPath = path.join(dir, rel);
        const repObj = await tryJson(repPath);
        if (repObj && typeof repObj === 'object' && !Array.isArray(repObj)) {
          consumed.add(repPath);
          siblingReport = repObj as Record<string, unknown>;
          break;
        }
      }
      if (summaryObj && typeof summaryObj === 'object' && !Array.isArray(summaryObj)) {
        const rec = mcpNormalizeClosureTrial(summaryObj as Record<string, unknown>, siblingReport);
        if (rec) trials.push(rec);
      }
    }
    if (entries.some((e) => e.isFile() && e.name === 'audit-summary.json')) {
      const auditPath = path.join(dir, 'audit-summary.json');
      if (!consumed.has(auditPath)) {
        consumed.add(auditPath);
        filesScanned += 1;
        const auditObj = await tryJson(auditPath);
        let siblingReport: Record<string, unknown> | null = null;
        for (const rel of ['report.json', path.join('judge', 'report.json')]) {
          const repPath = path.join(dir, rel);
          if (consumed.has(repPath)) continue;
          const repObj = await tryJson(repPath);
          if (repObj && typeof repObj === 'object' && !Array.isArray(repObj)) {
            consumed.add(repPath);
            siblingReport = repObj as Record<string, unknown>;
            break;
          }
        }
        if (auditObj && typeof auditObj === 'object' && !Array.isArray(auditObj)) {
          const rec = mcpNormalizeClosureTrial(auditObj as Record<string, unknown>, siblingReport);
          if (rec) trials.push(rec);
        }
      }
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.json') && !consumed.has(full) && !MCP_NON_TRIAL_JSON.has(ent.name)) {
        consumed.add(full);
        filesScanned += 1;
        const parsed = await tryJson(full);
        const items = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).trials)
            ? ((parsed as Record<string, unknown>).trials as unknown[])
            : parsed && typeof parsed === 'object'
              ? [parsed]
              : [];
        for (const item of items) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const rec = mcpNormalizeClosureTrial(item as Record<string, unknown>);
            if (rec) trials.push(rec);
          }
        }
      }
    }
  }
  await walk(absRoot);
  return { trials, filesScanned };
}
