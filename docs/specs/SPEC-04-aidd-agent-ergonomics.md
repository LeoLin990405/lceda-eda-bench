# SPEC-04: AI-Driven Development (AIDD) Ergonomics & Guardrails

> **Status**: Active · **Scope**: Repository layout, `AGENTS.md`, CLI stdout contracts, modular file discipline
> **Method**: AI-Driven Development (AIDD) — design the codebase so any autonomous coding agent (Claude Code, Codex, Antigravity, Cursor, DeepSeek Harness) can safely navigate, extend, and verify it without breaking architectural invariants or bloating context.

---

## 1. AIDD Invariants (`INV-AIDD`)

- **INV-AIDD-1 (Machine-Readable CLI Contract — Success & Error Parity)**:
  - **ALL** data-returning CLI subcommands (`doctor`, `list-tasks`, `list-vendors`, `judge`, `audit`, `diff-judge`, `decision`, `verify-oracle`, `verify-ledger`, `edd-eval`, `run-model`, `run-byo`, `eval-suite`, `compare-runs`, `repair-loop`, `report`, `signoff`, `export-pcba-pack`, `verify-pcba-pack`, `optimize-bom`, `suggest-fixes`, `check-geometry`, `check-fit`, `closure-metrics`, `verify-bom`, `verify-board`, `search-lib`, `export-mfg`, `import-kicad`, `check-pins`, `fuzz-task`, `eval-skill`, `dual-mcp`, `locate`, `quickstart`) MUST emit clean UTF-8 JSON to `stdout` on **BOTH** normal/failing data outcomes (`exit 0` / `exit 1`) **AND** invalid/missing-argument or infrastructure errors (`exit 2`), with **zero ANSI escape sequences** and zero interactive prompts.
  - Exit codes strictly follow the frozen **Wave 0 Release Gate & Exit-Code Truth Table** (`SPEC-02` Section 3):
    - `0`: `PASS` / `READY` / OK (including non-blocking advisory `WARN` such as `heuristic_estimate` unsolved IR drop)
    - `1`: Confirmed hard `FAIL` (`BLOCKED_FAIL`) / calibration failed / `NEEDS_SIGN_OFF` pending (fab sign-off or unconfirmed fallback-box mechanical warning)
    - `2`: `ERROR` (`BLOCKED_ERROR`) / `INCONCLUSIVE` (`BLOCKED_INCONCLUSIVE`) / tampered or unreadable ledger/closure summary / invalid or missing CLI arguments (still emitting clean UTF-8 JSON error payload to `stdout`, zero ANSI)
- **INV-AIDD-2 (Bounded Modular Cognitive Load & Audited Dependencies)**:
  - No single domain module under `src/core/`, `src/eval/`, `src/ledger/`, `src/drivers/`, or `src/judge/` may exceed **420 LOC** (enforced mechanically by `src/test/sdd-architecture.test.ts` to prevent god-file drift).
  - Runtime dependencies MUST be mature, permissively licensed, audited packages declared in `sdd-architecture.test.ts` (prefer battle-tested libraries such as `fflate`, `csv-parse`, `iconv-lite`, `zod`, `commander`, `hono`, `@modelcontextprotocol/sdk`, and Vercel `ai` SDK over fragile hand-rolled parsers/servers) while strictly preserving pure zero-I/O domain boundaries (`INV-SDD-1`).
  - Repository root MUST ship `AGENTS.md` documenting exact layer rules, JLCEDA Pro `.eprj3` gotchas, and verification commands.
- **INV-AIDD-3 (Sub-2s Fast Gate & Full Offline Verification Suite)**:
  - `npm run test:fast` (run after `npm run build`, timed in CI by `node scripts/run-fast-gate.mjs --max-ms 2000`) MUST execute the pure-core, EDD metrics, architecture (`INV-SDD-1..3`, `INV-AIDD-2`), NDD negative isolation, and formal-hardening unit test suite in **under 2.0 seconds** with zero network access and zero desktop EDA dependency.
  - `npm test` MUST execute the full offline unit + CLI/MCP/Studio integration test suite (including subprocess CLI & collector determinism tests) with zero network access and zero desktop EDA dependency.
