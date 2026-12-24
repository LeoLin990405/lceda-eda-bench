---
name: eda-bench-verify
description: Integrate EDA-Bench's 5-layer 4-state deterministic judge (L1 Format, L2 Layout, L3 SCH/PCB DRC, L4 Netlist/BOM/DFM/L4-SIM Physics, L5 SHA-256 Ledger), Hardware PR Diff Gate, and memfw-style Pre-Write Decision Gate into any JLCEDA Pro (.eprj3) AI Agent workflow via CLI or zero-dependency stdio MCP.
---

# EDA-Bench Verification & Decision-Guard Skill (`#嘉立创EDA AI生态热身赛`)

Use this skill whenever an AI Agent creates, edits, routes, or reviews a **JLCEDA Pro / EasyEDA Pro (`.eprj3`)** hardware project and needs **deterministic, engine-grounded verification** instead of guessing whether the schematic or PCB is valid.

## Quick Setup (Zero Runtime Dependencies)

### Option A: Mount as Native MCP Server (8 Tools)
Add to your Claude Code, Cursor, Codex, or Antigravity MCP configuration:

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

Available MCP tools:
1. `eda_doctor` — detect local `lceda-pro`/`easyeda-pro`, bridge mode, and active session leaks
2. `eda_list_tasks` — list 21 benchmark tasks across `T1`–`T8` (Schematic, PCB, DFM, Physics Sim)
3. `eda_audit_project` — task-agnostic L1–L5 audit + RS-274X Gerber/Excellon/Pick&Place DFM + HTML certificate (never mutates source)
4. `eda_judge_task` — judge against a specific benchmark task spec (`PASS | FAIL | INCONCLUSIVE | ERROR`)
5. `eda_diff_judge` — Hardware PR Regression Gate comparing `base` (v1) vs `head` (v2) with `--immutable` guardrails
6. `eda_check_decisions` — `memfw`-style SHA-256 decision ledger & instant Pre-Write Intercept Gate
7. `eda_verify_ledger` — verify SHA-256 tamper-evident `events.jsonl` chain
8. `eda_edd_scorecard` — compute EDD judge calibration confusion matrix (`FPR`/`FNR`/`calibrationReady`)

### Option B: Direct CLI Workflow (Any Coding Agent / Shell)

1. **Before editing a board**, check protected design decisions:
   ```bash
   node dist/cli.js decision list --store .eda-bench/decisions.jsonl
   ```
2. **After editing `.esch2` or `.epcb2`**, run isolated full-chain audit (never modifies your working copy):
   ```bash
   node dist/cli.js audit <path/to/project.eprj3> --include-pcb --out runs/audit-check
   ```
3. **Before opening a hardware PR**, run semantic regression diff against baseline:
   ```bash
   node dist/cli.js diff-judge --base <v1-dir> --head <v2-dir> --include-pcb --immutable U1,J1 --out runs/pr-diff
   ```
4. **Verify audit evidence integrity**:
   ```bash
   node dist/cli.js verify-ledger runs/audit-check/events.jsonl
   ```

## Hard Rules for Agents Using This Skill
- Never interpret `ERROR` (missing CLI, bridge timeout, rate limit) as `FAIL` — fix infrastructure or report `ERROR` cleanly.
- Never bypass a `BLOCKED_BY_DECISION_GATE` error; quote the `decisionId` and `sourceQuote` back to the user or choose a compliant value.
- Always confirm `activeHeadlessSessions === 0` after headless verification runs.
