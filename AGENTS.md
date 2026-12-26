# AGENTS.md — AI-Driven Development Guide for `lceda-eda-bench`

Read this file first before modifying any code in this repository.

## 1. Architecture & Layer Rules (Enforced by `src/test/sdd-architecture.test.ts`)

```text
src/core/      -> PURE deterministic domain (ZERO node:fs, node:child_process, drivers/, providers/)
src/eval/      -> PURE EDD metrics & scorecard (ZERO I/O; INV-EDD-1..4)
src/ledger/    -> SHA-256 hash-linked EventLedger (tamper-evident audit log)
src/drivers/   -> Nondeterministic EDA CLI edge (implements EdaDriverPort)
src/providers/ -> Nondeterministic LLM HTTP edge (implements LlmProviderPort)
src/judge/     -> 5-layer judge orchestrator (accepts injected EdaDriverPort for NDD testing)
src/runners/   -> Reference Harness (raw/managed ablation) + BYO-Agent runner
src/tasks/     -> Modular board specs (src/tasks/boards/*.ts) + registry
src/report/    -> Run collector + Claude.app Editorial HTML/MD leaderboard
src/cli/       -> Thin argument parser & command dispatcher
```

- **Specs are source of truth**: Always check `docs/specs/SPEC-01..04.md` before changing exports, verdict semantics, or layer boundaries.
- **No monolithic files**: Keep core/eval/ledger/driver/judge modules under 420 LOC (`INV-AIDD-2`).
- **Audited production dependencies**: Prefer mature, battle-tested MIT/Apache-2.0/ISC libraries declared in `sdd-architecture.test.ts`'s `AUDITED_RUNTIME_DEPS` allowlist (`fflate`, `csv-parse`, `iconv-lite`, `zod`, `commander`, `hono`, `@hono/node-server`, `@modelcontextprotocol/sdk`, Vercel `ai` + `@ai-sdk/*`, `@tracespace/core`, `@tracespace/parser`, `@tracespace/identify-layers`, `rbush`, `polygon-clipping`) over hand-rolled parsers/servers, while keeping `src/core/` and `src/eval/` 100% pure zero-I/O (`INV-SDD-1`).

## 2. Verified JLCEDA Pro (`v4.1.128`) `.eprj3` Ground Truth

1. `open --path <file.eprj3> --headless true` mounts the project asynchronously (~1–3s). Always poll `eda.dmt_Project.getCurrentProjectInfo()` before calling `getAllSchematicsInfo()`.
2. Always await BOTH `SCH_SourceDocument.waitForPersistReady` (disk) and `SCH_Document.waitForAllDocsConsistent` (canvas/DRC/netlist) after Source API writes.
3. `.esch2` embedded `DEVICE` templates are cached by UUID by the client. To mutate component BOM parameters on disk, mutate instance-level `ATTR` records under the component's `parentId` (`src/drivers/esch2-mutator.ts`), never the template record.
4. Every Power NetFlag connection in `.esch2` carries 3 net-name tokens (`WIRE` `NET`, NetFlag `Global Net Name`, NetFlag `Name`). Disconnect all 3 when injecting open-rail faults.
5. Every CLI-created headless session MUST be closed in `finally` with `session close --session <id> --destroy` (fallback `session abort`).

## 3. Mandatory Verification Commands

```bash
# Fast offline gate: SDD boundaries + EDD invariants + NDD negative contracts + AIDD checks (<1s)
npm test

# Live JLCEDA Pro CLI & bridge probe
npm run doctor

# Live end-to-end Oracle verification across all 3 real boards & 12 tasks
npm run verify-oracle

# Live EDD Calibration Scorecard (FPR=0%, FNR=0%, P50/P95, calibrationReady=true)
npm run edd-eval

# Generate Claude.app Editorial HTML & Markdown leaderboard
npm run report
```

## 4. Recipes for Extending Safely

- **Add a new `.eprj3` board**: place clean verified `.eprj3` under `fixtures/<board-name>/`, add `src/tasks/boards/<board-name>.ts`, register in `src/tasks/registry.ts`, then prove `npm run verify-oracle` passes 100%.
- **Add a new LLM vendor**: add one entry in `VENDOR_PRESETS` (`src/providers/presets.ts`).
