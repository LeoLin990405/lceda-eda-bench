export interface DualMcpToolSummary {
  name: string;
  description: string;
}

export interface DualMcpServerSnapshot {
  serverKey: 'lceda-pro' | 'eda-bench';
  ok: boolean;
  protocolVersion: string;
  serverName: string;
  serverVersion: string;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  tools: DualMcpToolSummary[];
  durationMs: number;
  error?: string;
}

export interface DualMcpSynergyAnalysis {
  ready: boolean;
  builderAvailable: boolean;
  judgeAvailable: boolean;
  totalCombinedTools: number;
  nameCollisions: string[];
  capabilitySplit: {
    builderTools: string[];
    judgeTools: string[];
  };
  closedLoopCoverage: {
    designEdit: boolean;
    preWriteGuard: boolean;
    deterministicJudge: boolean;
    nativeLibraryAndMfg: boolean;
    realBoardAoi: boolean;
  };
  summary: string;
}

export interface DualMcpConfigBundle {
  mcpServersJson: string;
  codexToml: string;
  lcedaCommand: string;
  edaBenchEntryPath: string;
  closedLoopSteps: string[];
}

/**
 * Generates ready-to-paste Dual-MCP client configurations mounting BOTH:
 *  - `lceda-pro` (official JLCEDA Pro MCP server: Builder / Hand)
 *  - `eda-bench` (EDA-Bench MCP server: Deterministic 5-Layer Judge / Guardrail / AOI)
 * Pure function, zero I/O (INV-SDD-1).
 */
export function buildDualMcpConfigs(opts: {
  edaBenchEntryPath: string;
  lcedaCommand?: string;
}): DualMcpConfigBundle {
  const lcedaCommand = opts.lcedaCommand?.trim() || 'lceda-pro';
  const entry = opts.edaBenchEntryPath;

  const mcpServersJson = JSON.stringify(
    {
      mcpServers: {
        'lceda-pro': {
          command: lcedaCommand,
          args: ['--mcp', 'stdio'],
        },
        'eda-bench': {
          command: 'node',
          args: [entry, 'mcp'],
        },
      },
    },
    null,
    2,
  );

  const codexToml = [
    '[mcp_servers.lceda-pro]',
    `command = ${JSON.stringify(lcedaCommand)}`,
    'args = ["--mcp", "stdio"]',
    '',
    '[mcp_servers.eda-bench]',
    'command = "node"',
    `args = [${JSON.stringify(entry)}, "mcp"]`,
  ].join('\n');

  const closedLoopSteps = [
    '1. [eda-bench] Call `eda_doctor` + `eda_list_gui_sessions` to discover active boards and confirm 0 leaked sessions.',
    '2. [eda-bench] Call `eda_search_jlc_library` to select official JLCEDA Basic Parts with verified 3D models & datasheets.',
    '3. [eda-bench] Call `eda_check_decisions` (`proposedMutation`) BEFORE editing to enforce memfw SHA-256 hardware locks.',
    '4. [lceda-pro] Call `LCEDA-Pro.help` -> `LCEDA-Pro.discover` -> `LCEDA-Pro.call` to perform schematic/PCB edits in JLCEDA Pro.',
    '5. [eda-bench] Call `eda_verify_board` + `eda_diff_judge` to run L1-L5 deterministic judge, LCSC truth & regression gate.',
    '6. [eda-bench] Call `eda_export_manufacture_pack` to verify .eprj3/.ecfg/.epan2 family and emit Gerber/PnP/ODB++/3D STEP/PDF.',
  ];

  return {
    mcpServersJson,
    codexToml,
    lcedaCommand,
    edaBenchEntryPath: entry,
    closedLoopSteps,
  };
}

/**
 * Analyzes capability separation, namespace collision safety, and 5-stage closed-loop
 * readiness between official `lceda-pro --mcp` (Builder) and `eda-bench mcp` (Judge).
 */
export function analyzeDualMcpSynergy(
  builder: DualMcpServerSnapshot,
  judge: DualMcpServerSnapshot,
): DualMcpSynergyAnalysis {
  const builderNames = builder.tools.map((t) => t.name);
  const judgeNames = judge.tools.map((t) => t.name);
  const builderSet = new Set(builderNames);
  const nameCollisions = judgeNames.filter((n) => builderSet.has(n));
  const judgeSet = new Set(judgeNames);

  const closedLoopCoverage = {
    designEdit: builder.ok && builderNames.length > 0,
    preWriteGuard: judge.ok && judgeSet.has('eda_check_decisions'),
    deterministicJudge:
      judge.ok &&
      judgeSet.has('eda_verify_board') &&
      judgeSet.has('eda_audit_project') &&
      judgeSet.has('eda_diff_judge'),
    nativeLibraryAndMfg:
      judge.ok &&
      judgeSet.has('eda_search_jlc_library') &&
      judgeSet.has('eda_export_manufacture_pack') &&
      judgeSet.has('eda_verify_bom'),
    realBoardAoi: judge.ok && judgeSet.has('eda_reconcile_photo'),
  };

  const ready =
    builder.ok &&
    judge.ok &&
    nameCollisions.length === 0 &&
    closedLoopCoverage.designEdit &&
    closedLoopCoverage.preWriteGuard &&
    closedLoopCoverage.deterministicJudge &&
    closedLoopCoverage.nativeLibraryAndMfg;

  const summary = ready
    ? `Dual-MCP Synergy READY (${builder.serverName} ${builder.serverVersion}: ${builder.toolCount} builder tools + ${judge.serverName} ${judge.serverVersion}: ${judge.toolCount} judge tools, 0 namespace collisions).`
    : `Dual-MCP Synergy DEGRADED (builder=${builder.ok ? 'OK' : 'DOWN'}, judge=${judge.ok ? 'OK' : 'DOWN'}, collisions=${nameCollisions.length}).`;

  return {
    ready,
    builderAvailable: builder.ok,
    judgeAvailable: judge.ok,
    totalCombinedTools: builder.toolCount + judge.toolCount,
    nameCollisions,
    capabilitySplit: {
      builderTools: builderNames,
      judgeTools: judgeNames,
    },
    closedLoopCoverage,
    summary,
  };
}

/**
 * Generates the guided Dual-MCP Build-Lock-Verify-Export prompt for AI Coding Agents.
 */
export function buildDualMcpClosedLoopPrompt(projectPath: string, goal: string): string {
  return [
    `Execute a **Dual-MCP Hardware Engineering Loop** on JLCEDA Pro project \`${projectPath}\`.`,
    `Engineering Goal: ${goal}`,
    '',
    'You have TWO complementary MCP servers mounted:',
    '- **Builder (`lceda-pro`)**: `LCEDA-Pro.help`, `LCEDA-Pro.discover`, `LCEDA-Pro.call` for mutating schematics/PCBs.',
    '- **Deterministic Judge & Guardrail (`eda-bench`)**: 15 verification, library, decision-lock, diff, AOI, extension & export tools.',
    '',
    'Mandatory Dual-MCP Execution Protocol:',
    '1. **Baseline & Discovery**: Call `eda_doctor` and `eda_verify_board` (`includePcb: true`, `verifyLcsc: true`) to establish baseline scorecard & BOM.',
    '2. **Part Selection (if adding/replacing parts)**: Call `eda_search_jlc_library` first to pick official JLCEDA Basic Parts with verified footprints & 3D models.',
    '3. **Pre-Write Guardrail**: Before ANY mutation via `LCEDA-Pro.call`, call `eda_check_decisions` with `proposedMutation`. Never bypass `BLOCKED_BY_DECISION_GATE`.',
    '4. **Targeted Build/Edit**: Use `LCEDA-Pro.help` -> `LCEDA-Pro.discover` -> `LCEDA-Pro.call` (or minimal `.esch2`/`.epcb2` edits) to execute the goal.',
    '5. **Post-Edit Judge & Regression Gate**: Re-run `eda_verify_board` (and `eda_diff_judge` if a baseline copy exists) until `overallGate === "READY"`.',
    '6. **Manufacture Delivery**: Call `eda_export_manufacture_pack` to verify `.eprj3/.ecfg/.epan2` integrity and emit Gerber/PnP/BOM/ODB++/3D STEP/PDF.',
    '7. **Zero-Leak Attestation**: Call `eda_doctor` and `eda_verify_ledger` to confirm `activeHeadlessSessions === 0` and valid SHA-256 chain.',
  ].join('\n');
}
