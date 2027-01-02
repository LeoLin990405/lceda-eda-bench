# EDA-Bench MCP Server Reference (24 Tools · 4 Resources · 6 Prompts)

EDA-Bench ships an official `@modelcontextprotocol/sdk` stdio server (`node dist/cli.js mcp`) supporting both **NDJSON** (standard MCP) and **Content-Length** (LSP-style) JSON-RPC 2.0 framing.

## Client Configuration Snippets

### Claude Code / Cursor / Antigravity / OpenClaw (`mcpServers`)
```json
{
  "mcpServers": {
    "eda-bench": {
      "command": "node",
      "args": ["/abs/path/to/lceda-eda-bench/dist/cli.js", "mcp"]
    }
  }
}
```

### Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.eda-bench]
command = "node"
args = ["/abs/path/to/lceda-eda-bench/dist/cli.js", "mcp"]
```

### Server Capabilities Advertised on `initialize`
```json
{
  "tools": { "listChanged": false },
  "resources": {},
  "prompts": {}
}
```

---

## Tools Reference (24 Tools)

### 1. `eda_doctor`
Detects local `lceda-pro` / `easyeda-pro`, CLI version, bridge mode (`HALF_OFFLINE` / `ONLINE`), and leaked headless CLI sessions.
- **Arguments**: `{}` (none)
- **Key Output Fields**: `ok`, `edition`, `executable`, `version`, `mode`, `activeHeadlessSessions`, `warnings`.

### 2. `eda_list_tasks`
Lists EDA-Bench benchmark tasks across real `.eprj3` boards (`T1`–`T10`).
- **Arguments**:
  - `category?: string` — e.g. `T1_FAULT_REPAIR`, `T6_PCB_LAYOUT_FAB`, `T8_PHYSICS_SIM`, `T10_4LAYER_SI_LCSC`
  - `difficulty?: "easy" | "medium" | "hard"`
- **Key Output Fields**: `count`, `tasks[]` (`id`, `category`, `difficulty`, `fixture`, `turns`, `hasPcbGate`, `hasFaultInjector`, `title`).

### 3. `eda_audit_project`
Task-agnostic L1–L5 audit in an isolated sandbox (never mutates source files).
- **Arguments**:
  - `projectPath: string` (**required**) — `.eprj3` file or directory containing one `.eprj3`
  - `includePcb?: boolean` — enable `.epcb2` checks, PCB DRC, ratlines, footprint sync, Gerber/Pick&Place DFM
  - `profile?: "desktop" | "strict" | "automotive"` — optional reliability derating profile for Fab Sign-Off Gate (default: `"desktop"`)
  - `signOffStorePath?: string` — optional SHA-256 hash-chained `.eda-bench/signoffs.jsonl` ledger path
  - `outDir?: string` — directory for `report.json`, `events.jsonl`, `artifacts/`, `audit-certificate.html`
- **Key Output Fields**: `summary` (`verdict`, `score`, `boardFingerprint`, `signOffEvaluation`, `autoBoardAudit`, `bomOptimization`, `fixPlan`, `ledgerVerified`, `certificateHtmlPath`), `layers[]`, `health`, `powerTree`, `fabSignOff`, `mechanicalFit`, `postLayoutParasitics`, `artifacts`.

### 4. `eda_judge_task`
Judges a `.eprj3` against a specific benchmark task spec (`PASS | FAIL | INCONCLUSIVE | ERROR`).
- **Arguments**:
  - `projectPath: string` (**required**)
  - `taskId: string` (**required**) — ID from `eda_list_tasks` or `eda-bench://tasks`
  - `includePcb?: boolean`
  - `outDir?: string`
- **Key Output Fields**: `verdict`, `score`, `failureMode`, `secondaryFailures`, `ledgerVerified`, `ledgerHeadHash`, `layers[]`.

### 5. `eda_verify_ledger`
Verifies the tamper-evident SHA-256 hash chain (`GENESIS -> headHash`) of an `events.jsonl` ledger.
- **Arguments**:
  - `ledgerPath: string` (**required**)
- **Key Output Fields**: `ok`, `eventCount`, `headHash`, `error?`.

### 6. `eda_edd_scorecard`
Computes the EDD judge calibration confusion matrix from an oracle runs directory.
- **Arguments**:
  - `runsDir: string` (**required**)
- **Key Output Fields**: `tp`, `fp`, `tn`, `fn`, `fpr`, `fnr`, `precision`, `recall`, `calibrationReady`.

### 7. `eda_diff_judge`
Hardware PR Regression Gate comparing `basePath` (v1) vs `headPath` (v2) in isolated sandboxes.
- **Arguments**:
  - `basePath: string` (**required**)
  - `headPath: string` (**required**)
  - `includePcb?: boolean`
  - `immutableDesignators?: string[]` — e.g. `["U1", "J1"]`
  - `outDir?: string`
- **Key Output Fields**: `diff` (`gateVerdict`, `scoreDelta`, `newFindings`, `resolvedFindings`, `immutableViolations`, `addedComponents`, `removedComponents`, `modifiedComponents`, `pcbDelta`), `baseLedgerVerified`, `headLedgerVerified`, `diffJsonPath`, `diffMdPath`, `diffHtmlPath`.

### 8. `eda_check_decisions`
`memfw`-style SHA-256 decision ledger verification, instant Pre-Write Intercept Gate, and full-project audit.
- **Arguments**:
  - `storePath: string` (**required**) — path to `decisions.jsonl`
  - `proposedMutation?: object` — instant pre-write check, e.g. `{ "kind": "override_attr", "designator": "C1", "overrides": { "Value": "1uF" } }`
  - `projectPath?: string` — audit full `.eprj3` netlist against all active decisions
  - `outDir?: string`
- **Key Output Fields**: `mode` (`"pre-write-gate" | "project-audit" | "list"`), `ledger`, `gate` (`allowed`, `violations[]`). Sets `isError: true` when `gate.allowed === false`.

### 9. `eda_verify_bom`
Checks every LCSC C-Code in a `.eprj3` project against real JLCPCB/LCSC catalog truth.
- **Arguments**:
  - `projectPath: string` (**required**)
  - `offline?: boolean` — local 24h cache only
  - `outDir?: string`
- **Key Output Fields**: `truth` (`passed`, `verifiedCount`, `outOfStockCount`, `notFoundCount`, `packageMismatchCount`, `estimatedUnitBomUsd`, `rows[]`), `basicAlternatives[]`.

### 10. `eda_reconcile_photo`
Sim-to-Real DSLR optical BOM reconciliation against `.eprj3` or a built-in Reference Board Contract.
- **Arguments**:
  - `photoPath: string` (**required**) — absolute path to `.jpg`/`.png`/`.webp`
  - `projectPath?: string` — extract ground-truth BOM from `.eprj3`
  - `contractId?: string` — built-in Reference Board Contract (`pico-2w`, `xiaobao-rk3566`, `rk3568`, etc.)
  - `vendorId?: string` — VLM vendor ID (default: `"ollama"`)
  - `modelOverride?: string` — e.g. `"gemma4:26b"`, `"gemini-2.5-flash"`
  - `outDir?: string`
- **Key Output Fields**: `boardName`, `expectedBom`, `reconciliation` (`matchedCount`, `mismatchCount`, `unverifiedCount`, `extraObservedCount`, `coveragePct`, `items[]`), `scorecard`.

### 11. `eda_verify_board` (Recommended Primary Entrypoint)
Runs **Design Audit (L1–L5) + Live LCSC Truth + `memfw` Decision Guard + optional DSLR Photo Reconciliation** in **ONE MCP tool call**.
- **Arguments** (provide `projectPath` or `contractId`):
  - `projectPath?: string` — `.eprj3` file or directory
  - `contractId?: string` — built-in Reference Board Contract ID
  - `includePcb?: boolean` — include PCB DRC, ratlines, footprint sync, Gerber/PnP DFM, and 4-layer SI
  - `verifyLcsc?: boolean` — default `true`; query live JLCPCB/LCSC truth
  - `profile?: "desktop" | "strict" | "automotive"` — optional reliability derating profile for Fab Sign-Off Gate (default `"desktop"`)
  - `signOffStorePath?: string` — optional `signoffs.jsonl` hash-bound human sign-off ledger path
  - `decisionsStorePath?: string` — optional `decisions.jsonl` ledger path
  - `photoPath?: string` — optional real-board DSLR photo for optical BOM reconciliation
  - `vendorId?: string` — VLM vendor ID when `photoPath` is set (default `"ollama"`)
  - `modelOverride?: string` — optional VLM model override
  - `outDir?: string` — output directory for `unified-scorecard.json` and `agent-fix-prompt.md`
- **Key Output Fields**: `boardName`, `scorecard` (`overallGate`, `completedStages`, `totalStages`, `blockingIssues`, `stages[]`, `agentFixPrompt`), `agentFixPrompt` (top-level copy), `expectedBom`, `reconciliation?`, `scorecardPath`, `fixPromptPath`. Sets `isError: true` when `scorecard.overallGate === "ACTION_REQUIRED"`.

### 12. `eda_list_gui_sessions`
Native read-only discovery of active JLCEDA Pro Desktop GUI windows (`origin: "user"` / `headless: false`) and their watchable `.eprj3` project paths. Never closes or mutates any user window.
- **Arguments**: `{}` (none)
- **Key Output Fields**: `ok`, `cliDetected`, `cliVersion`, `executable`, `activeUserGuiSessions[]`, `activeCliSessions[]`, `closedHistoricalCount`, `watchableProjects[]` (`sessionId`, `projectPath`, `projectName`, `title`), `warnings[]`.

### 13. `eda_search_jlc_library`
Searches JLCEDA Pro's native official System Library (`eda.lib_Device.search`) fused with live JLCPCB/LCSC stock and pricing.
- **Arguments**:
  - `query: string` (**required**) — keyword or part number (e.g. `"4.7k 0603"`, `"AMS1117-3.3"`, `"RK809-5"`)
  - `limit?: number` — `1..20` (default `6`)
  - `nativeOnly?: boolean` — query only native `eda.lib_Device` without mirror HTTP enrichment
- **Key Output Fields**: `query`, `count`, `nativeCount`, `items[]` (`lcscCode`, `mfr`, `manufacturerPart`, `packageName`, `isBasic`, `stock`, `stockUnknown`, `inStock`, `stockStatus` (`"in_stock" | "out_of_stock" | "unknown"`), `unitPriceUsd`, `deviceUuid`, `symbolUuid`, `footprintUuid`, `model3DUuid`, `model3DName`, `datasheetUrl`, `source`).

### 14. `eda_export_manufacture_pack`
Audits the full `.eprj3` format family (`.eprj3` manifest, `.ecfg` rules/board UUID bindings, `.epan2` panelization V-Cut/Stamp Holes/Fiducials) and exports a complete native JLCEDA Pro `PCB_ManufactureData` deliverable pack inside an isolated sandbox.
- **Arguments**:
  - `projectPath: string` (**required**) — `.eprj3` file or project directory
  - `outDir?: string` — output directory for exported Gerber, PnP, BOM, Netlist, ODB++, 3D STEP, PDF, Interactive BOM, PCB Info, and report
  - `strictExtended?: boolean` — treat missing extended formats (ODB++/3D STEP/PDF) as gate warnings/errors
- **Key Output Fields**: `projectName`, `familyAudit` (`passed`, `manifest`, `panels[]`, `configs[]`, `findings[]`), `gate` (`passed`, `readyCount`, `totalCount`, `items[]`), `extraExports[]`, `reportJsonPath`, `reportMdPath`.

### 15. `eda_manage_extension`
Builds, installs, or uninstalls the official JLCEDA Pro native Companion Extension (`.eext`) with in-editor `sys_IFrame` panel, `home`/`sch`/`pcb` `headerMenus`, `sys_Message` toasts, `sys_PanelControl`, and CORS bridge to local EDA-Bench Studio.
- **Arguments**:
  - `action: "build" | "install" | "uninstall"` (**required**)
  - `studioUrl?: string` — local EDA-Bench Studio base URL (default `http://127.0.0.1:4173`)
  - `outDir?: string` — output directory for `.eext` archive and `extension-build-report.json`
  - `verifyInvoke?: boolean` — live-invoke `getCompanionStatus` after `install` (default `true`)
- **Key Output Fields**: `ok`, `uuid`, `eextPath`, `sha256`, `exportedFunctions[]`, `registeredInSession`, `statusFlagsApplied`, `liveInvokeResult`, `sessionClosed`.

### 16. `eda_compare_agent_runs`
Compares two EDA-Bench run directories or two vendor/model selectors inside a runs directory side-by-side (`IMPROVED` / `REGRESSED` per task, ΔDecisivePassRate, ΔAvgScore, ΔP50Latency, ΔTokens, CI regression gate, and Markdown PR report).
- **Arguments**:
  - `baseline: string` (**required**) — baseline run directory path OR vendor/model selector substring (e.g. `"mistral:7b"`, `"Anthropic"`)
  - `candidate: string` (**required**) — candidate run directory path OR vendor/model selector substring (e.g. `"mistral-nemo:12b"`, `"OpenAI"`)
  - `runsDir?: string` — shared runs directory when comparing selectors (default `"runs/m3a"`)
  - `contextMode?: "raw" | "managed"` — optional filter for context mode
  - `outPath?: string` — optional Markdown output file path
- **Key Output Fields**: `comparison` (`ciGate`, deltas, per-task rows), `markdownReport`, `outPath?`. Sets `isError: true` when `comparison.ciGate === "REGRESSION"`.

### 17. `eda_locate_in_editor`
Bidirectional JLCEDA Pro canvas cross-probe: selects & highlights components, pins, or nets (`doCrossProbeSelect` + `pcb_Net.highlightNet`), draws color-coded canvas indicator rings (`dmt_EditorControl.generateIndicatorMarkers`), zooms viewport, and pops a native toast without mutating or closing user tabs.
- **Arguments**:
  - `components?: string[]` — component designators to cross-probe and select (e.g. `["R3", "U1"]`)
  - `pins?: string[]` — pin identifiers in `Designator_Pin` format (e.g. `["U1_1", "U1_2"]`)
  - `nets?: string[]` — net names to cross-probe and highlight (e.g. `["VDD_3V3", "I2C_SDA"]`)
  - `markers?: Array<{ xMm?, yMm?, radiusMm?, xRaw?, yRaw?, radiusRaw? }>` — optional canvas indicator ring coordinates
  - `fromReportPath?: string` — optional path to an EDA-Bench `report.json` to auto-extract findings & pin markers
  - `clearMarkers?: boolean` — when `true`, removes all canvas indicator markers, selections, and net highlights
  - `severity?: "error" | "warn" | "info" | "success"` — marker & toast severity color
  - `docKind?: "auto" | "sch" | "pcb"` — preferred target canvas (default `"auto"`)
  - `message?: string` — custom native JLCEDA Pro toast message
  - `sessionId?: string` — optional explicit GUI session ID
  - `projectPath?: string` — optional project path to match open GUI window (or run isolated probe when `allowHeadlessProbe: true`)
  - `allowHeadlessProbe?: boolean` — allow isolated temporary headless sandbox probe if no GUI session is open
- **Key Output Fields**: `ok`, `sessionId`, `projectPath`, `appliedTargets`, `markerCount`, `warnings[]`. Sets `isError: true` when `ok === false`.

### 18. `eda_eval_skill`
Skill Benchmark & Verifier-Guided Skill Evolver (`Trace2Skill`): runs an isolated A/B native Agent benchmark comparing baseline (no skill) vs `SKILL.md` on a `.eprj3` project, OR directly synthesizes deduplicated `SKILL.md` patch rules when structured verifier `failures[]` are passed.
- **Arguments**:
  - `projectPath?: string` — path to `.eprj3` file or project directory for A/B benchmark mode
  - `skillPath?: string` — path to target `SKILL.md` file to evaluate or patch
  - `agentId?: string` — native CLI agent ID (`claude | codex | cursor-agent | opencode | gemini`, default `"claude"`)
  - `customCommand?: string` — optional custom shell command instead of a built-in native CLI adapter
  - `taskId?: string` — optional benchmark task ID from `eda_list_tasks` for task assertions
  - `includePcb?: boolean` — include full PCB DRC, sync, and Gerber/Pick&Place judging
  - `verifyLcsc?: boolean` — include LCSC catalog truth checks
  - `timeoutMs?: number` — optional per-arm agent timeout in milliseconds
  - `outDir?: string` — optional output directory for `skill-ab-report.{json,md}` and `suggested-skill-patch.md`
  - `failures?: Array<{ taskId?, layer, code, message, location? }>` — structured L1–L5 failure list for direct patch synthesis mode
  - `currentSkillMarkdown?: string` — optional inline `SKILL.md` markdown for deduplication in patch synthesis mode
- **Key Output Fields**: `mode` (`"ab-benchmark" | "synthesize-patch"`), `report` (`baseline`, `withSkill`, `comparison`, `suggestions`), `reportJsonPath`, `reportMdPath`, `suggestedPatchPath`. Sets `isError: true` when `comparison.verdict` is `"SKILL_REGRESSED"` or `"INFRA_ERROR"`.

### 19. `eda_export_pcba_pack`
Gated Verified JLCPCB PCBA Release Pack exporter: verifies board SHA-256 fingerprint, human sign-off ledger (`.eda-bench/signoffs.jsonl`), judge `PASS` status, and DNP isolation before packaging a deterministic verified `.zip` (`gerber.zip`, DNP-stripped `jlcpcb-bom.csv` & `jlcpcb-pnp.csv`, `signoff-receipt.json`, `pcba-manifest.json`).
- **Arguments**:
  - `projectPath: string` (**required**) — `.eprj3` file or project directory
  - `outZipPath: string` (**required**) — output `.zip` path
  - `profile?: "desktop" | "strict" | "automotive"` — reliability derating profile (default `"desktop"`)
  - `signOffStorePath?: string` — optional path to `signoffs.jsonl` ledger
  - `gerberZipPath?: string`, `bomCsvPath?: string`, `pnpCsvPath?: string`, `certificateHtmlPath?: string` — optional pre-exported manufacturing artifacts
- **Key Output Fields**: `allowed`, `status` (`"READY" | "NEEDS_SIGN_OFF" | "BLOCKED_FAIL" | "BLOCKED_ERROR"`), `exitCode`, `boardFingerprint`, `outZipPath?`, `blockingReasons[]`, `manifest?`. Sets `isError: true` when blocked.

### 20. `eda_optimize_bom`
Runs the JLCPCB batch PCBA cost & Basic-library optimizer (`[5, 20, 100]` batch amortization, duplicate passive consolidations, safety-gated Basic drop-in substitutions, and supply-chain risk scoring).
- **Arguments**:
  - `projectPath?: string` — `.eprj3` file or project directory
  - `bomCsvPath?: string` — optional standalone BOM CSV path
  - `netlistPath?: string` — optional standalone `.enet` netlist path
  - `quantities?: number[]` — optional batch sizes (default `[5, 20, 100]`)
- **Key Output Fields**: `dnpExcludedCount`, `beforeBatchCosts`, `afterBatchCosts`, `maxEstimatedSavingsUsd`, `basicSubstitutions[]`, `consolidations[]`, `supplyRisks[]`, `riskLevel`, `findings[]`, `summary`.

### 21. `eda_suggest_fixes`
Runs the deterministic physics-grounded Hardware Fix Planner (`buildDeterministicFixPlan`), converting L1–L5 Judge, Fab Sign-Off, Auto-Board EMC/PI, Mechanical Fit, Post-Layout PI, Geometry Guard, and BOM Optimizer findings into exact numerical fixes (IPC-2221B copper width, E24 I2C pull-ups, standard capacitor voltage & SMD resistor power tiers) with plain Chinese steps and structured Agent patch intents.
- **Arguments**:
  - `reportPath?: string` — path to `report.json` or `audit-summary.json`
  - `findings?: Array<{ severity, code, message, location?, designator?, net?, measuredMm?, limitMm?, xMm?, yMm? }>` — optional inline findings array
  - `profile?: "desktop" | "strict" | "automotive"` — derating profile (default `"desktop"`)
- **Key Output Fields**: `profile`, `totalActions`, `countsByPriority`, `autoApplicableCount`, `summaryZh`, `actions[]` (`id`, `priority`, `sourceCode`, `targetKind`, `targetRef`, `titleZh`, `stepsZh[]`, `formula?`, `recommendedValue?`, `locateTarget?`, `agentPatchIntent`).

### 22. `eda_check_geometry_tamper`
Anti-Tampering Protected Geometry Guard: compares baseline vs head `.epcb2` PCB snapshots (rotation-invariant pads, courtyards, board outline, fixed connectors, and silkscreen) to catch silent footprint/outline tampering ("False-Green Illusion").
- **Arguments**:
  - `baseProjectPath: string` (**required**) — baseline `.eprj3`, `.epcb2`, or project directory
  - `headProjectPath: string` (**required**) — candidate (head) `.eprj3`, `.epcb2`, or project directory
  - `fixedDesignators?: string[]` — mechanically fixed component designators whose coordinates/angles must not move (e.g. `["J1", "USB1"]`)
  - `autoLockConnectors?: boolean` — automatically lock connectors and mounting holes (`J*`/`USB*`/`CN*`/`CON*`/`MH*`/`H*`)
- **Key Output Fields**: `basePcbPath`, `headPcbPath`, `passed`, `tamperCount`, `outlineChanged`, `tamperedDesignators[]`, `fixedMovedDesignators[]`, `silkDeletedDesignators[]`, `findings[]`, `summary`. Sets `isError: true` when `passed === false`.

### 23. `eda_check_mechanical_fit`
Pure 2.5D/3D Mechanical Assembly & Connector Keepout Auditor: evaluates PCB component Z-heights against enclosure ceilings, connector plug mating-envelope interference/clearance, and board-edge overhang.
- **Arguments**:
  - `projectPath: string` (**required**) — `.eprj3`, `.epcb2`, or project directory
  - `enclosureCeilingMm?: number` — optional global mechanical enclosure Z-height ceiling in millimetres
  - `minPlugClearanceMm?: number` — optional minimum connector plug edge-to-edge clearance in millimetres
  - `profile?: "desktop" | "strict" | "automotive"` — reliability profile controlling default plug clearances (default `"desktop"`)
- **Key Output Fields**: `projectPath`, `pcbPath`, `netlistPath`, `status` (`"PASS" | "WARN" | "FAIL" | "SKIPPED"`), `passed`, `profile`, `componentsAnalyzed`, `connectorsChecked`, `heightViolations`, `interferenceCount`, `items[]`, `findings[]`, `summary`. Sets `isError: true` when `status === "FAIL"`.

### 24. `eda_closure_metrics`
Computes PrimePCB-aligned Physical Closure Metrics (`pass@1`, `avg@K`, `pass@K`, repeatable `all@K`, Post-DRC Cliff rate, False-Green self-report rate, 6 failure dimensions) and vendor leaderboard across trial JSON reports under `runsDir` with strict 4-state `ERROR`/`INCONCLUSIVE` denominator isolation.
- **Arguments**:
  - `runsDir: string` (**required**) — directory containing trial JSON reports (`trial-summary.json`, `report.json`, or `ClosureTrialRecord` JSON files)
  - `outMarkdownPath?: string` — optional output file path to write the rendered Closure Metrics Markdown report
- **Key Output Fields**: `runsDir`, `filesScanned`, `trialCount`, `metrics` (`totalTrials`, `decisiveTrials`, `overallPassRatePct`, `passAt1Pct`, `avgAtKPct`, `passAtKPct`, `repeatableAllKPct`, `postDrcCliffRatePct`, `falseGreenRatePct`, `failureDimensionCounts`), `leaderboard[]`, `outMarkdownPath?`.

---

## Resources Reference (4 Resources)

| URI | MIME Type | Contents |
|---|---|---|
| `eda-bench://tasks` | `application/json` | `totalTasks`, `categoryCount`, `boardCount`, `categories[]`, `boards[]`, and full `tasks[]` metadata. |
| `eda-bench://contracts` | `application/json` | `count` and full `contracts[]` array (Reference Board Contracts with `expectedBom` and `expectedMarkings`). |
| `eda-bench://ecosystem` | `application/json` | Machine-specific `EcosystemIntegrationKit` (paths, `mcpConfigJson`, `dualMcpConfigJson`, `mcpCapabilities`, `githubActionYaml`, CLI commands, `skillInstallCommand`, `personas[]`). |
| `eda-bench://dual-mcp` | `application/json` | Ready-to-paste Dual-MCP client configs (`mcpServersJson` + `codexToml`) and 6-step closed-loop protocol pairing official `lceda-pro --mcp stdio` with `eda-bench mcp`. |

---

## Prompts Reference (6 Prompts)

| Prompt Name | Arguments | Purpose |
|---|---|---|
| `audit-and-fix` | `projectPath` (required), `includePcb?` | Closed-loop repair: `eda_doctor` → `eda_verify_board` → `eda_check_decisions` → minimal fix → re-verify + `eda_verify_ledger`. |
| `pr-hardware-review` | `basePath` (required), `headPath` (required), `immutableDesignators?` | Hardware PR merge review: `eda_diff_judge` → BOM/netlist/PCB delta review → `eda_verify_bom` → ledger verification. |
| `real-board-aoi` | `photoPath` (required), `contractId?`, `projectPath?` | Sim-to-Real DSLR inspection: `eda-bench://contracts` → `eda_verify_board`/`eda_reconcile_photo` → `MISMATCH`/`UNVERIFIED`/`EXTRA` triage. |
| `dual-mcp-build-and-verify` | `projectPath` (required), `goal` (required) | Dual-MCP build-and-judge loop: `eda_search_jlc_library` → `eda_check_decisions` → `LCEDA-Pro.call` → `eda_verify_board` → `eda_export_manufacture_pack`. |
| `drop-and-run` | `inputPath` (required), `goal?` | Zero-config universal drop-in entrypoint: auto-detect `.eprj3`, Gerber `.zip`, KiCad folder, or DSLR photo and auto-route verification, `memfw` locks, canvas highlight, and concise verdict reporting. |
| `locate-and-fix-in-editor` | `projectPath` (required), `target?` | Live JLCEDA Pro Desktop cross-probe highlight + `memfw` guarded repair (`eda_list_gui_sessions` → `eda_verify_board` → `eda_locate_in_editor` → `eda_check_decisions` → minimal fix → re-verify). |

---

## Error Codes
- `-32700` Parse Error — invalid JSON line
- `-32601` Method Not Found — unknown JSON-RPC method
- `-32602` Invalid Params — unknown tool, unknown resource URI, unknown prompt, or missing required prompt arguments
- Tool-level domain failures (e.g. `BLOCKED_BY_DECISION_GATE`, `ACTION_REQUIRED`, failed BOM truth) return structured JSON with `isError: true` so the agent can parse the exact remediation details instead of crashing.
