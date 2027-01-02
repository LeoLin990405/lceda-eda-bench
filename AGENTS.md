# AGENTS.md — AI-Driven Development Guide for `lceda-eda-bench`

Read this file first before modifying any code in this repository.

## 1. Architecture & Layer Rules (Enforced by `src/test/sdd-architecture.test.ts`)

```text
src/core/      -> PURE deterministic domain (ZERO node:fs, node:child_process, drivers/, providers/; includes v1.3 geometry-guard, mechanical-fit, pcb-copper-graph KCL solver, post-layout-parasitics)
src/eval/      -> PURE EDD & PrimePCB-aligned physical closure metrics (ZERO I/O; INV-EDD-1..4; side-by-side decisive + fixed-K closure-metrics)
src/ledger/    -> SHA-256 hash-linked EventLedger, memfw decision ledger & hash-bound human sign-off ledger
src/drivers/   -> Nondeterministic EDA / NGspice / LCSC edge (implements EdaDriverPort / SpiceEnginePort)
src/providers/ -> Nondeterministic LLM / VLM HTTP edge (implements LlmProviderPort; 26 vendor presets)
src/judge/     -> 5-layer judge orchestrator (accepts injected EdaDriverPort for NDD testing)
src/mcp/       -> @modelcontextprotocol/sdk stdio MCP server (24 Tools + 4 Resources + 6 Prompts; Dual-MCP 27 Tools)
src/runners/   -> Reference Harness (raw/managed ablation), fail-closed closure-collector, Skill A/B, Verified PCBA Packager, Studio & BYO-Agent runners
src/tasks/     -> Modular board specs (src/tasks/boards/*.ts) + 60-task registry across 7 boards
src/report/    -> Run collector + Precision Paper HTML/MD leaderboard, audit certificates & bilingual Cloud Portal v9
src/studio/    -> Local Studio v4.6 Hono/SSE Native Agent, Physical Closure, Sign-Off & Board Workbench server/UI
src/cli/       -> Thin argument parser & command dispatcher (clean UTF-8 JSON stdout on both success & exit-2 arg errors; Wave 0 exit-code truth table)
formal/        -> Isolated 5-engine formal verification (Lean 4 · 23 theorems 0 sorry / Z3 · 9 proofs / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 suites)
```

- **Specs are source of truth**: Always check `docs/specs/SPEC-01..04.md` before changing exports, verdict semantics, or layer boundaries.
- **No monolithic files**: Keep core/eval/ledger/driver/judge modules under 420 LOC (`INV-AIDD-2`).
- **Audited production dependencies**: Prefer mature, battle-tested MIT/Apache-2.0/ISC libraries declared in `sdd-architecture.test.ts`'s `AUDITED_RUNTIME_DEPS` allowlist (`fflate`, `csv-parse`, `iconv-lite`, `zod`, `commander`, `hono`, `@hono/node-server`, `@modelcontextprotocol/sdk`, Vercel `ai` + `@ai-sdk/*`, `@tracespace/core`, `@tracespace/parser`, `@tracespace/identify-layers`, `chart.js`, `rbush`, `polygon-clipping`) over hand-rolled parsers/servers, while keeping `src/core/` and `src/eval/` 100% pure zero-I/O (`INV-SDD-1`).

## 2. Verified JLCEDA Pro (`v4.1.148`) `.eprj3` Ground Truth

Verified uniformly across macOS (`arm64`), Ubuntu 26.04 (`x64`), and Windows 11 (`x64`) on `JLCEDA Pro v4.1.148.7025a4ca` (`60 tasks / 7 boards`, `3-OS 360/360`):

1. `open --path <file.eprj3> --headless true` mounts the project asynchronously (~1–3s). Always poll `eda.dmt_Project.getCurrentProjectInfo()` before calling `getAllSchematicsInfo()`.
2. Always await BOTH `SCH_SourceDocument.waitForPersistReady` (disk) and `SCH_Document.waitForAllDocsConsistent` (canvas/DRC/netlist) after Source API writes.
3. `.esch2` embedded `DEVICE` templates are cached by UUID by the client. To mutate component BOM parameters on disk, mutate instance-level `ATTR` records under the component's `parentId` (`src/drivers/esch2-mutator.ts`), never the template record.
4. Every Power NetFlag connection in `.esch2` carries 3 net-name tokens (`WIRE` `NET`, NetFlag `Global Net Name`, NetFlag `Name`). Disconnect all 3 when injecting open-rail faults.
5. Every CLI-created headless session MUST be closed in `finally` with `session close --session <id> --destroy` (fallback `session abort`), including when `onOpen` or `invokeCode` fails, and MUST NEVER touch user GUI sessions.

## 3. Mandatory Verification Commands

```bash
# Sub-2s fast offline gate (pure core, EDD, SDD bidirectional contract, NDD, formal hardening; CI-enforced <= 2000ms)
npm run typecheck && npm run build && node scripts/run-fast-gate.mjs --max-ms 2000

# Full offline unit + CLI/MCP/Studio integration suite (zero network, zero desktop EDA)
npm test

# Documentation metric sync & privacy hygiene check (all 11 current + historical-marker docs)
node scripts/sync-doc-metrics.mjs --check

# Live JLCEDA Pro CLI & bridge probe
npm run doctor

# Live end-to-end Oracle verification across all 7 real boards & 60 tasks
npm run verify-oracle

# Live EDD Calibration Scorecard (FPR=0%, FNR=0%, P50/P95, calibrationReady=true)
npm run edd-eval

# Generate Precision Paper HTML & Markdown leaderboard
npm run report
```

## 4. Recipes for Extending Safely

- **Add a new `.eprj3` board**: place clean verified `.eprj3` under `fixtures/<board-name>/`, add `src/tasks/boards/<board-name>.ts`, register in `src/tasks/registry.ts`, update `SPEC-01` if adding modules, then prove `npm run verify-oracle` passes 100%.
- **Add a new LLM vendor**: add one entry in `VENDOR_PRESETS` (`src/providers/presets.ts`).
