# SPEC-03: Negative & Nondeterminism-Driven Isolation (NDD)

> **Status**: Active · **Scope**: `src/core/types.ts` ports, `src/drivers/`, `src/providers/`, `src/runners/`, `src/test/ndd-negative.test.ts`
> **Method**: Negative / Nondeterminism-Driven Development (NDD) — explicitly isolate all nondeterministic I/O behind mockable ports and prove every failure path fails closed with exact error codes and zero state pollution.

---

## 1. NDD Invariants (`INV-NDD`)

- **INV-NDD-1 (Deterministic Core / Nondeterministic Edge Split)**:
  - Nondeterministic sources (desktop Electron/Chromium EDA timing, live LCSC network responses, stochastic LLM completions, HTTP rate limits, filesystem locks) are strictly confined to `src/drivers/`, `src/providers/`, and `src/runners/`.
  - `judgeProject()` and `runReferenceHarness()` accept optional injected `EdaDriverPort` and `LlmProviderPort` instances so the entire 5-layer judge and multi-turn ablation loop can be exercised deterministically in offline CI.
- **INV-NDD-2 (Fail-Closed Negative Contracts)**:
  Every external failure MUST be proven by automated negative tests in `src/test/ndd-negative.test.ts`:
  1. Missing or non-executable CLI → `verdict: 'ERROR'`, exit code `2`, zero crash.
  2. Headless session timeout / bridge disconnect → `verdict: 'ERROR'`, guaranteed `closeSession` watchdog invoked in `finally`.
  3. Corrupt `.esch2` JSON line → `L1_FORMAT: 'FAIL'` with exact line/code; `L2..L4` short-circuit to `'INCONCLUSIVE'` without invoking headless open.
  4. LLM HTTP 429 / 5xx / abort timeout → `ProviderInfraError` → `verdict: 'ERROR'` (isolated from `decisivePassRate`), `trajectory.json` and `events.jsonl` still flushed cleanly.
  5. Tampered `events.jsonl` (1-byte modification) → `verifyEventLedger()` returns `{ ok: false, brokenAtSeq }` with exact tampered sequence index.
  6. Re-running into an existing `--out` directory → `EventLedger` resets cleanly at `seq: 0` instead of corrupting the hash chain.
  7. Managed context compaction → long tool output (>1,800 chars) and long turn histories (>10 messages) are deterministically bounded while preserving `[CONSTRAINT_LEDGER]`.
- **INV-NDD-3 (Zero Fixture Mutation & Zero Session Leak)**:
  - Original `fixtures/**` directories are strictly read-only inputs; every trial executes on an isolated copy cleaned up in `finally`.
  - After `verify-oracle`, `activeSessionsRemaining` MUST equal `0`.
