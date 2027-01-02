---
name: eda-bench-verify
description: Integrate EDA-Bench's deterministic 5-layer 4-state hardware judge (L1 Format, L2 Layout, L3 SCH/PCB DRC, L4 Netlist/BOM/DFM/SPICE/LCSC, L5 SHA-256 Ledger), PrimePCB-aligned Physical Closure (Anti-Tamper Geometry Guard, 2.5D/3D Mechanical Fit & Connector Keepout, Post-Layout Copper R/L Parasitics & Full-Copper Return-Path Continuity, Closure Metrics), Auto Power Tree & Analog RC NGspice Verification, Zero-Failure Fab Sign-Off Gate (--profile desktop|strict|automotive) with SHA-256 Hash-Bound Human Sign-Off Ledger & Verified JLCPCB PCBA Release Packager, Zero-Config Auto-Board EMC/PI Audit, JLCPCB Batch BOM Cost & Basic-Swap Optimizer, Physics-Grounded Deterministic Fix Planner, Verifier-Guided Skill A/B Benchmark & Evolver (Trace2Skill), Dual-MCP Synergy with official lceda-pro --mcp (27 tools total), Native JLCEDA Pro Desktop Live Watch & Bidirectional Canvas Cross-Probe (locate), Official .eext Companion Extension, Native eda.lib_Device Official Library Dual-Source Verification, Full .eprj3/.epan2/.ecfg Family & PCB_ManufactureData Export Pack Gate, memfw Pre-Write Decision Gate, Hardware PR Diff Gate, A/B Agent Run Comparator, KiCad bridge, and Sim-to-Real DSLR Optical BOM Reconciliation into Claude Code, Cursor, Codex, Antigravity, or OpenClaw workflows via MCP (24 tools + 4 resources + 6 prompts) or CLI.
---

# EDA-Bench Hardware Verification & Decision-Guard Skill (`#嘉立创EDA AI生态热身赛`)

Use this skill whenever an AI Agent creates, modifies, reviews, imports, or optically inspects a **JLCEDA Pro / EasyEDA Pro (`.eprj3`)** hardware project and needs **engine-grounded, deterministic verification** instead of guessing whether a schematic, PCB, BOM, or physical board is valid.

## Quick Setup (Claude Code · Cursor · Codex · Antigravity · OpenClaw)

Mount EDA-Bench as a native stdio MCP server (`@modelcontextprotocol/sdk`, supports both NDJSON and Content-Length framing):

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

Or run the CLI directly from the repository root (`node dist/cli.js <command>`). Always verify environment health first with `eda_doctor` (or `node dist/cli.js doctor`).

---

## Agent Decision Tree (Pick the Exact Entrypoint)

| User / Task Intent | Preferred MCP Call / Prompt | Direct CLI Equivalent | Reference |
|---|---|---|---|
| **(0) Zero-config drop-in ("just hand the AI a board or photo")** | Prompt `drop-and-run` (`inputPath`, `goal?`) → auto-routes `eda_verify_board` / `eda_reconcile_photo` / `eda_locate_in_editor` | `node dist/cli.js verify-board --project <path> --include-pcb --verify-lcsc` | [workflows.md](references/workflows.md) |
| **(a) Full-stack board audit & fix loop** (L1–L5 + Power Tree/RC SPICE + Fab Sign-Off + LCSC + Decision Locks) | Prompt `audit-and-fix` → Tool `eda_verify_board` (or `eda_audit_project` with `profile?: desktop\|strict\|automotive`) | `node dist/cli.js verify-board --project <path.eprj3\|dir> --include-pcb --verify-lcsc --profile strict --out runs/verify-board` | [workflows.md](references/workflows.md) |
| **(b) Protect locked components/nets BEFORE editing** (`memfw` pre-write guard) | Tool `eda_check_decisions` (`proposedMutation` before edit; `projectPath` after edit) | `node dist/cli.js decision list\|add\|check --store .eda-bench/decisions.jsonl` | [workflows.md](references/workflows.md) |
| **(c) Hardware PR diff & regression gate** (base v1 vs head v2 + immutable parts) | Prompt `pr-hardware-review` → Tool `eda_diff_judge` | `node dist/cli.js diff-judge --base <v1> --head <v2> --include-pcb --immutable U1,J1 --out runs/pr-diff` | [workflows.md](references/workflows.md) |
| **(d) Dual-source JLCEDA native library & LCSC BOM truth** (official `eda.lib_Device` UUID/3D/Datasheet + live stock/price) | Tools `eda_verify_bom`, `eda_search_jlc_library` | `node dist/cli.js verify-bom --project <path> \| search-lib "<query>"` | [workflows.md](references/workflows.md) |
| **(e) Upstream KiCad project import** (`.kicad_sch` / `.kicad_pcb` → JLCEDA `.eprj3` + normalize + audit) | CLI bridge first, then `eda_verify_board` | `node dist/cli.js import-kicad --kicad <kicad-dir> --out runs/kicad-import --audit` | [workflows.md](references/workflows.md) |
| **(f) Real-board DSLR photo optical BOM reconciliation** (Sim-to-Real AOI + LCSC lookup) | Prompt `real-board-aoi` → Resource `eda-bench://contracts` → Tool `eda_reconcile_photo` or `eda_verify_board` | `node dist/cli.js inspect-photo --photo <dslr.jpg> --contract xiaobao-rk3566 --vendor ollama --out runs/inspect-photo` | [real-board-aoi.md](references/real-board-aoi.md) |
| **(g) Live JLCEDA Pro Desktop Companion** (detect active GUI windows, watch `Cmd+S` saves) | Tool `eda_list_gui_sessions` → then `eda_verify_board` on the active `.eprj3` | `node dist/cli.js watch --include-pcb --out runs/live-watch` | [mcp-tools.md](references/mcp-tools.md) |
| **(h) Full `.eprj3/.epan2/.ecfg` & Verified PCBA Release Pack Export** (Gerber/DNP-stripped BOM & PnP/Manifest SHA-256 + Sign-Off Gate) | Tools `eda_export_manufacture_pack`, `eda_export_pcba_pack` | `node dist/cli.js signoff ack ... && node dist/cli.js export-pcba-pack --project <path> --out release.zip` | [mcp-tools.md](references/mcp-tools.md) |
| **(i) JLCPCB Batch BOM Optimization & Deterministic Physics Fix Planning** (5/20/100 cost, Basic swaps, E24/IPC-2221B/derating fix plans) | Tools `eda_optimize_bom`, `eda_suggest_fixes` | `node dist/cli.js optimize-bom --project <path> \| suggest-fixes --report <report.json>` | [mcp-tools.md](references/mcp-tools.md) |
| **(j) Benchmark task judging / EDD judge calibration / ledger audit** | Resource `eda-bench://tasks` → Tools `eda_list_tasks`, `eda_judge_task`, `eda_edd_scorecard`, `eda_verify_ledger` | `node dist/cli.js judge \| edd-eval \| verify-ledger` | [mcp-tools.md](references/mcp-tools.md) |
| **(k) Bidirectional canvas cross-probe / `.eext` extension / A/B run & skill benchmark** | Tools `eda_locate_in_editor`, `eda_manage_extension`, `eda_compare_agent_runs`, `eda_eval_skill` | `node dist/cli.js locate \| extension build \| eval-suite \| compare-runs \| eval-skill` | [mcp-tools.md](references/mcp-tools.md) |
| **(l) PrimePCB-aligned physical closure, anti-tamper, 2.5D/3D fit & closure telemetry** | Tools `eda_check_geometry_tamper`, `eda_check_mechanical_fit`, `eda_closure_metrics` | `node dist/cli.js check-geometry \| check-fit \| closure-metrics` | [mcp-tools.md](references/mcp-tools.md) |

---

## MCP Full Capability Triad (24 Tools · 4 Resources · 6 Prompts)

### 24 Deterministic Tools
1. `eda_doctor` — detect local `lceda-pro` / `easyeda-pro`, CLI version, bridge mode (`HALF_OFFLINE`/`ONLINE`), and leaked headless sessions.
2. `eda_list_tasks` — list benchmark tasks across `T1`–`T10` (filter by `category` or `difficulty`).
3. `eda_audit_project` — isolated L1–L5 audit + RS-274X Gerber/Excellon/Pick&Place DFM + HTML certificate (never mutates source files).
4. `eda_judge_task` — evaluate a `.eprj3` against a specific benchmark task spec (`PASS | FAIL | INCONCLUSIVE | ERROR`).
5. `eda_verify_ledger` — verify the SHA-256 hash chain (`GENESIS -> headHash`) of any `events.jsonl` audit ledger.
6. `eda_edd_scorecard` — compute EDD judge calibration confusion matrix (`TP/FP/TN/FN`, `FPR/FNR`, `calibrationReady`).
7. `eda_diff_judge` — Hardware PR Regression Gate comparing `base` (v1) vs `head` (v2) with `immutableDesignators` guardrails.
8. `eda_check_decisions` — `memfw`-style SHA-256 decision ledger verification, instant Pre-Write Intercept Gate, and full-project decision audit.
9. `eda_verify_bom` — verify every LCSC C-Code against live JLCPCB/LCSC catalog truth (stock, price, package match, Basic alternatives).
10. `eda_reconcile_photo` — Sim-to-Real DSLR photo optical BOM reconciliation against `.eprj3` or a built-in Reference Board Contract.
11. `eda_verify_board` — **one-call unified pipeline**: Design Audit (L1–L5) + Live LCSC Truth + `memfw` Decision Guard + optional DSLR Photo Reconciliation → `scorecard` + copy-ready `agentFixPrompt`.
12. `eda_list_gui_sessions` — **native JLCEDA Pro desktop discovery**: read-only list of live user GUI windows (`origin: "user"` or visible CLI windows) and their watchable `.eprj3` paths (never closes or mutates user windows).
13. `eda_search_jlc_library` — **native official library search**: queries `eda.lib_Device.batchSearchDevices` / `search` fused with live LCSC stock & pricing, returning official `deviceUuid`, `symbolUuid`, `footprintUuid`, `model3DUuid`, `isBasic`, and `datasheetUrl`.
14. `eda_export_manufacture_pack` — **full `.eprj3` family & `PCB_ManufactureData` pack gate**: cross-checks `.eprj3`/`.ecfg`/`.epan2` panelization DFM and exports Gerber, Pick&Place, BOM, Netlist, ODB++, 3D STEP, PDF, Interactive BOM, and PCB Info.
15. `eda_manage_extension` — **official JLCEDA Pro `.eext` Companion Extension lifecycle**: build, install (`lceda-pro extension install`), or uninstall the native in-editor IFrame + `headerMenus` + `sys_Message` + `sys_PanelControl` companion extension.
16. `eda_compare_agent_runs` — **A/B agent & model regression comparator**: compares two run directories or vendor/model selectors side-by-side (`IMPROVED` / `REGRESSED` per task, ΔPassRate, ΔScore, ΔTokens, CI gate, and PR Markdown report).
17. `eda_locate_in_editor` — **bidirectional JLCEDA Pro canvas cross-probe**: selects & highlights components/pins/nets (`doCrossProbeSelect` + `pcb_Net.highlightNet`), draws color-coded canvas indicator rings (`dmt_EditorControl.generateIndicatorMarkers`), zooms viewport, and pops native toasts without mutating or closing user tabs.
18. `eda_eval_skill` — **Skill A/B Benchmark & Verifier-Guided Skill Evolver (`Trace2Skill`)**: benchmarks `baseline` (no skill) vs `SKILL.md` in two isolated sandboxes with 4-state verdict isolation (`INV-NDD-2`), or synthesizes concrete deduplicated `SKILL.md` patch rules directly from structured L1–L5 failure codes.
19. `eda_export_pcba_pack` — **Verified JLCPCB PCBA Release Pack Exporter**: enforces judge `PASS`, hash-bound human sign-off ledger (`.eda-bench/signoffs.jsonl`), and DNP stripping to produce a deterministic signed-off ZIP (`gerber.zip`, DNP-stripped `jlcpcb-bom.csv` & `jlcpcb-pnp.csv`, `signoff-receipt.json`, `pcba-manifest.json` with SHA-256 digests).
20. `eda_optimize_bom` — **JLCPCB Batch PCBA Cost & Basic-Library Optimizer**: computes `[5, 20, 100]` batch assembly amortization, duplicate passive consolidations, safety-gated JLCPCB Basic drop-in substitutions (never downgrades voltage/power/dielectric/package), and supply-chain risk scoring.
21. `eda_suggest_fixes` — **Deterministic Physics-Grounded Hardware Fix Planner**: turns L1–L5 Judge, Fab Sign-Off, Auto-Board EMC/PI, and BOM Optimizer findings into exact numerical repair plans (IPC-2221B width, E24 I2C pull-ups, standard capacitor voltage & SMD resistor power tiers) with plain Chinese steps and structured Agent patch intents.
22. `eda_check_geometry_tamper` — **Anti-Tampering Protected Geometry Guard**: compares baseline vs candidate `.epcb2` snapshots (rotation-invariant pads, courtyards, board outline, fixed connectors, silkscreen) to catch silent footprint/outline tampering ("False-Green Illusion").
23. `eda_check_mechanical_fit` — **2.5D/3D Mechanical Assembly & Connector Keepout Auditor**: verifies PCB component Z-heights against enclosure ceilings/rib zones, connector plug mating-envelope interference/clearance, and board-edge overhang (`desktop | strict | automotive`).
24. `eda_closure_metrics` — **PrimePCB-Aligned Physical Closure Metrics & Leaderboard**: aggregates `pass@1`, `avg@K`, `pass@K`, repeatable `all@K`, Post-DRC Cliff rate, False-Green self-report rate, and 6 failure dimensions (`build|works|fits|craft|supply|tamper`) across trial JSON reports under `runsDir` with strict 4-state `ERROR`/`INCONCLUSIVE` denominator isolation.

### 4 Live JSON Resources
- `eda-bench://tasks` — full task catalog, category counts, and fixture boards.
- `eda-bench://contracts` — real-hardware Reference Board Contracts (Raspberry Pi Pico 2 W, 小宝 NAS RK3566, RK3568, etc.).
- `eda-bench://ecosystem` — machine-specific MCP JSON, GitHub Action YAML, CLI commands, and capability manifest.
- `eda-bench://dual-mcp` — ready-to-paste Dual-MCP configs pairing official `lceda-pro --mcp stdio` (Builder) with `eda-bench mcp` (Deterministic Judge).

### 6 Guided Engineering Prompts (Zero-Config AI Tool Encapsulation)
- `drop-and-run` (`inputPath`, `goal?`) — **universal zero-config entrypoint**: drop any `.eprj3`, Gerber `.zip`, KiCad folder, or DSLR photo and let the AI auto-route verification, `memfw` locks, canvas highlight, and concise verdict reporting.
- `locate-and-fix-in-editor` (`projectPath`, `target?`) — **desktop canvas cross-probe repair**: attach to live JLCEDA Pro GUI, highlight blocking parts/nets via `eda_locate_in_editor`, enforce decision locks, fix, and re-verify.
- `audit-and-fix` (`projectPath`, `includePcb?`) — end-to-end closed-loop audit, decision-locked repair, and re-verification.
- `pr-hardware-review` (`basePath`, `headPath`, `immutableDesignators?`) — structured hardware PR diff & BOM review.
- `real-board-aoi` (`photoPath`, `contractId?`, `projectPath?`) — DSLR optical BOM reconciliation & LCSC triage.
- `dual-mcp-build-and-verify` (`projectPath`, `goal`) — Dual-MCP closed loop combining `LCEDA-Pro.call` edits with `eda-bench` library selection, decision guardrails, verification, and manufacturing export.

---

## Standard Closed-Loop Editing Protocol

1. **Preflight**: Call `eda_doctor` and read `eda-bench://ecosystem` if unsure of paths.
2. **Baseline**: Run `eda_verify_board` on the target `.eprj3` (set `includePcb: true` whenever `.epcb2` exists) and inspect `scorecard.blockingIssues` + `agentFixPrompt`.
3. **Pre-Write Guard**: Before any mutation to `.esch2` or `.epcb2`, call `eda_check_decisions` with `proposedMutation` against `.eda-bench/decisions.jsonl`.
4. **Targeted Edit**: Apply minimal, root-cause edits only; never alter unrelated nets, footprints, or immutable designators.
5. **Re-Verify & Attest**: Re-run `eda_verify_board` (and `eda_diff_judge` if preparing a PR), then confirm `eda_verify_ledger` returns `ok: true` and `eda_doctor` reports `activeHeadlessSessions === 0`.

---

## Hard Rules (Non-Negotiable)

- **4-State Integrity**: Never interpret `ERROR` (missing CLI, bridge timeout, HTTP 429, network outage) or `INCONCLUSIVE` as a hardware `FAIL`. Fix infrastructure or report `ERROR` explicitly.
- **Decision Lock Supremacy**: Never bypass `BLOCKED_BY_DECISION_GATE`. Quote the blocking `decisionId` and `sourceQuote` back to the user, or pick a compliant value/routing change.
- **Zero Source Mutation During Audit**: All audit, judge, and diff tools execute in isolated temporary sandboxes; never edit files inside `fixtures/` directly during benchmark runs.
- **Zero Session Leaks**: Always confirm `activeHeadlessSessions === 0` after headless JLCEDA Pro runs.
- **Sim-to-Real Honesty**: Never guess tiny QFN/BGA markings from a blurry full-board shot; request a 1:1 DSLR ROI crop or multi-tile scan and keep unread parts marked `UNVERIFIED`.

## Deep References

- [references/workflows.md](references/workflows.md) — detailed CLI & MCP playbooks for all 6 workflows, KiCad import, `check-pins`, and GitHub Actions CI gate.
- [references/mcp-tools.md](references/mcp-tools.md) — complete schemas, return shapes, client config snippets, and JSON-RPC framing details for all 24 tools, 4 resources, and 6 prompts.
- [references/real-board-aoi.md](references/real-board-aoi.md) — DSLR optical BOM reconciliation protocol, Reference Board Contracts, ROI/tile strategy, and defect triage.
