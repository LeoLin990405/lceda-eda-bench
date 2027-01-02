# EDA-Bench Engineering Workflows (CLI & MCP Playbooks)

This reference provides step-by-step commands, flags, exit codes, and verification checklists for all six core EDA-Bench hardware engineering workflows.

## Exit Code Contract (All CLI Commands)

| Exit Code | Meaning | Agent Action |
|---|---|---|
| `0` | `PASS` / `READY` / `IMPROVED` / `PASS_UNCHANGED` | Proceed to next engineering step or report success with SHA-256 ledger proof. |
| `1` | Deterministic `FAIL` / `ACTION_REQUIRED` / `REGRESSION` / Decision Gate blocked | Read failing layers, findings, or `agentFixPrompt`, apply root-cause fix, and re-run. |
| `2` | `ERROR` / `INCONCLUSIVE` (missing CLI, bridge crash, rate limit, bad args) | **Do not** misclassify as a hardware bug. Run `doctor`, fix infra/env, and retry. |

---

## Workflow A: 5-Layer Hardware Audit & Unified `verify-board`

### When to use
- You just created or modified a JLCEDA Pro `.eprj3` project (`.esch2` schematic and/or `.epcb2` PCB).
- You want Design Audit (L1–L5) + live JLCPCB/LCSC BOM stock/price truth + `memfw` decision enforcement + optional DSLR photo reconciliation in a single artifact bundle.

### One-Call Unified Verification (`verify-board`)
- **MCP**: Call `eda_verify_board` with `{ "projectPath": "<path.eprj3|dir>", "includePcb": true, "verifyLcsc": true, "decisionsStorePath": ".eda-bench/decisions.jsonl" }`.
- **CLI**:
  ```bash
  node dist/cli.js verify-board \
    --project fixtures/board-4layer-usb-sensor-hub \
    --include-pcb \
    --verify-lcsc \
    --store .eda-bench/decisions.jsonl \
    --out runs/verify-board
  ```
- **Outputs**:
  - `runs/verify-board/unified-scorecard.json` — `overallGate` (`READY | ACTION_REQUIRED | IN_PROGRESS`), stage breakdown, and `blockingIssues`.
  - `runs/verify-board/agent-fix-prompt.md` — concise, actionable remediation brief for the next repair turn.
  - `runs/verify-board/design-audit/audit-certificate.html` — self-contained single-file HTML certificate with `@tracespace` PCB render and waveforms.
  - `runs/verify-board/design-audit/events.jsonl` — tamper-evident SHA-256 hash chain.

### Standalone 5-Layer Audit (`audit`)
When you only need L1–L5 audit without unified scorecard packaging:
```bash
node dist/cli.js audit <path/to/project.eprj3|dir> --include-pcb --verify-lcsc --out runs/audit-check
node dist/cli.js verify-ledger runs/audit-check/events.jsonl
```

### The 5 Verification Layers
1. **L1 Format (`L1_FORMAT`)**: Official `lceda-pro` `.esch2`/`.epcb2` format validation & serialization persistence check.
2. **L2 Layout (`L2_LAYOUT`)**: Schematic symbol overlap/consistency, PCB body collisions, courtyard/silkscreen-on-pad checks.
3. **L3 DRC (`L3_DRC`)**: Schematic DRC + PCB DRC, unrouted ratlines, IPC-2221 trace ampacity, 4-layer reference-plane split crossings, acute-angle traps.
4. **L4 Topology, BOM, DFM & Physics (`L4_TOPOLOGY_BOM`)**: Netlist connectivity, Schematic↔PCB footprint sync, RS-274X Gerber/Excellon/Pick&Place DFM manufacturability, NGspice DC/transient/AC/active-power simulation, capacitor/resistor derating, and live LCSC truth.
5. **L5 Provenance Ledger (`L5_LEDGER`)**: `GENESIS -> headHash` SHA-256 event hash chain + zero leaked headless CLI sessions (`activeHeadlessSessions === 0`).

---

## Workflow B: `memfw` Decision Lock & Pre-Write Intercept Gate

### Why it exists
During multi-turn repairs, AI agents frequently "fix B by breaking A" (e.g. changing a locked 4.7kΩ I2C pull-up or deleting a USB-C CC1 resistor). The `memfw`-inspired SHA-256 decision ledger blocks prohibited edits **before** files are mutated.

### CLI Commands
```bash
# 1. Inspect active locked decisions & verify chain integrity
node dist/cli.js decision list --store .eda-bench/decisions.jsonl

# 2. Lock a component against deletion, move, or value edits
node dist/cli.js decision add \
  --store .eda-bench/decisions.jsonl \
  --target U1 \
  --rule-kind lock_component \
  --rationale "Primary MCU pinout frozen after EVT signoff" \
  --quote "Hardware lead: Do not alter U1 package or part number"

# 3. Require an attribute regex pattern (e.g., 4.7k pull-up)
node dist/cli.js decision add \
  --store .eda-bench/decisions.jsonl \
  --target R1 \
  --rule-kind require_attr_pattern \
  --key Value \
  --pattern "4\\.7k" \
  --rationale "400kHz I2C rise-time spec" \
  --quote "Spec §3.2: R1/R2 must remain 4.7kΩ"

# 4. Audit a full .eprj3 project against all active decisions
node dist/cli.js decision check \
  --store .eda-bench/decisions.jsonl \
  --project <path/to/project.eprj3|dir> \
  --out runs/decision-check
```

### MCP Pre-Write Intercept (Instant, Zero-I/O Check)
Before editing a component, call `eda_check_decisions`:
```json
{
  "storePath": ".eda-bench/decisions.jsonl",
  "proposedMutation": {
    "kind": "override_attr",
    "designator": "R1",
    "overrides": { "Value": "100k" }
  }
}
```
If `gate.allowed === false`, **abort the edit** and report `decisionId`, `rationale`, and `sourceQuote` to the user.

---

## Workflow C: Hardware PR Regression Gate (`diff-judge`)

### When to use
Before merging a schematic/PCB revision, compare baseline `v1` against candidate `v2` in isolated sandboxes.

### CLI & MCP
- **MCP**: Use Prompt `pr-hardware-review` or call `eda_diff_judge` with `{ "basePath": "<v1>", "headPath": "<v2>", "includePcb": true, "immutableDesignators": ["U1", "J1"] }`.
- **CLI**:
  ```bash
  node dist/cli.js diff-judge \
    --base <v1.eprj3|dir> \
    --head <v2.eprj3|dir> \
    --include-pcb \
    --immutable U1,J1 \
    --out runs/pr-diff
  ```
- **Gate Verdicts**:
  - `IMPROVED` / `PASS_UNCHANGED` (exit `0`) — safe to merge; review BOM/netlist deltas in `diff-report.md` and visual Gerber overlay in `diff-report.html`.
  - `REGRESSION` (exit `1`) — new L1–L5 findings introduced, score dropped, or an `--immutable` designator was modified/removed.
  - `ERROR` (exit `2`) — CLI/sandbox infrastructure failure.

### GitHub Actions Integration (`action.yml`)
```yaml
- uses: LeoLin990405/lceda-eda-bench@main
  with:
    mode: diff-judge
    base-project: ./hardware/MyBoard.eprj3
    head-project: ./hardware/MyBoard.eprj3
    include-pcb: "true"
    immutable-designators: "U1,J1"
```

---

## Workflow D: Live JLCPCB / LCSC BOM Truth (`verify-bom`)

### When to use
Whenever parts are added or substituted, eliminate hallucinated LCSC `Cxxxxx` codes, out-of-stock parts, footprint mismatches, and unnecessary Extended-part SMT feeder fees ($3/reel).

- **MCP**: Call `eda_verify_bom` with `{ "projectPath": "<path.eprj3|dir>", "offline": false }`.
- **CLI**:
  ```bash
  node dist/cli.js verify-bom \
    --project fixtures/board-4layer-usb-sensor-hub \
    --out runs/verify-bom
  ```
- Add `--offline` to query only the local 24-hour disk cache in air-gapped CI environments.
- Review `basicAlternatives` in the JSON output to swap Extended parts for JLCPCB Basic equivalents where electrically compatible.

---

## Workflow E: Upstream KiCad Project Bridge (`import-kicad`)

### When to use
Migrating an open-source KiCad schematic/PCB (`.kicad_sch`, `.kicad_pcb`, `.kicad_pro`) into JLCEDA Pro `.eprj3` format and immediately running deterministic EDA-Bench normalization + L1–L5 auditing.

```bash
node dist/cli.js import-kicad \
  --kicad <path/to/kicad-project-dir> \
  --out runs/kicad-import \
  --project-name MyImportedBoard \
  --audit
```
1. Converts KiCad sources via the configured converter script (`--converter <path>` if using a custom bridge).
2. Normalizes `.epcb2` layer/pad/copper primitives via `normalizeConvertedEpcb2()`.
3. When `--audit` is set (or by calling `eda_verify_board` on the resulting `.eprj3` afterward), runs full L1–L5 verification and highlights any footprint/netlist translation gaps.

---

## Workflow F: Hash-Bound Sign-Off, PCBA Release Pack, BOM Optimization, Fix Planner & Auxiliary Commands

- **Hash-Bound Human Sign-Off Ledger & Verified JLCPCB PCBA Pack**:
  ```bash
  node dist/cli.js signoff list --project <board.eprj3|dir>
  node dist/cli.js signoff ack --project <board.eprj3|dir> --item SIGNOFF-PIN1-ORIENTATION --by "Engineer" --rationale "Verified pin-1 dots on 3D SMT preview" --profile strict
  node dist/cli.js signoff verify --store <dir>/.eda-bench/signoffs.jsonl --project <board.eprj3|dir>
  node dist/cli.js export-pcba-pack --project <board.eprj3|dir> --out runs/release.zip --profile strict
  node dist/cli.js verify-pcba-pack runs/release.zip
  ```
- **JLCPCB Batch BOM Cost Optimizer & Physics-Grounded Fix Planner**:
  ```bash
  node dist/cli.js optimize-bom --project <board.eprj3|dir> --qty 5,20,100
  node dist/cli.js suggest-fixes --report runs/audit-check/audit-summary.json --profile strict
  ```
- **PrimePCB-Aligned Physical Closure, Anti-Tamper Geometry Guard & Mechanical Fit**:
  ```bash
  node dist/cli.js check-geometry --base <v1.eprj3|dir> --head <v2.eprj3|dir> --fixed J1,USB1 --auto-lock-connectors
  node dist/cli.js check-fit --project <board.eprj3|dir> --ceiling-mm 8.0 --profile strict
  node dist/cli.js closure-metrics --runs-dir runs/m3a --out reports/closure-metrics.md
  ```
- **Firmware `pins.h` ↔ Schematic Netlist Pin Check**:
  ```bash
  node dist/cli.js check-pins --project <board.eprj3|dir> --contract <pins.h|pin-contract.json> --out runs/check-pins
  ```
- **Standalone Gerber Viewer (`@tracespace` Top/Bottom + Primitives)**:
  ```bash
  node dist/cli.js render-gerber --gerber <gerber.zip> --pnp <pnp.csv> --out runs/gerber-viewer.html
  ```
- **Interactive Local Workbench (Studio)**:
  ```bash
  node dist/cli.js studio --port 4546
  ```
- **Oracle & Anti-Gaming Fuzz Verification**:
  ```bash
  node dist/cli.js verify-oracle --task <task-id> --out runs/oracle
  node dist/cli.js fuzz-task --seed 20270212 --board board-i2c-routed-pcb --verify
  ```
