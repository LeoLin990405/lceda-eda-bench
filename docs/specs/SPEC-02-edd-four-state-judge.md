# SPEC-02: Four-State Eval-Driven Development (EDD) Judge & Scorecard

> **Status**: Active · **Scope**: `src/core/verdict.ts`, `src/core/signoff-ack.ts`, `src/eval/edd-metrics.ts`, `src/eval/closure-metrics.ts`, `src/eval/scorecard.ts`
> **Method**: Eval-Driven Development (EDD) — every judge layer, release gate, and benchmark leaderboard is calibrated against strict confusion-matrix, exit-code, and denominator invariants before publishing scores.

---

## 1. Four-State Verdict Semantics

Every evaluation layer and overall judge report MUST emit one of exactly four verdicts:

| Verdict | Meaning | Enters Binary Confusion Matrix? | CLI Exit Code |
|---|---|---|---|
| `PASS` | All required deterministic checks succeeded | Yes (Negative defect / Clean pass) | `0` |
| `FAIL` | Confirmed design, format, layout, DRC, topology, physical, or BOM defect | Yes (Positive defect detected) | `1` |
| `INCONCLUSIVE` | Partial observability or upstream L1 short-circuit | **No** (tracked in `abstentionRate`) | `2` |
| `ERROR` | Infrastructure failure (missing CLI, bridge crash, HTTP 429/5xx, timeout, corrupt ledger) | **No** (tracked in `infraErrorRate`) | `2` |

---

## 2. EDD Invariants (`INV-EDD`)

- **INV-EDD-1 (No Conflation)**: `ERROR` and `INCONCLUSIVE` MUST NEVER be coerced into `FAIL` or `PASS` inside precision, recall, FPR, or FNR calculations.
- **INV-EDD-2 (Defect-Detection Confusion Matrix)**: When calibrating the judge against labeled Oracle trials (`expectedVerdict: 'PASS' | 'FAIL'`):
  - **TP** (`truePositive`): `expected === 'FAIL'` and `actual === 'FAIL'` (real defect caught)
  - **FN** (`falseNegative`): `expected === 'FAIL'` and `actual === 'PASS'` (real defect missed)
  - **TN** (`trueNegative`): `expected === 'PASS'` and `actual === 'PASS'` (clean board passed)
  - **FP** (`falsePositive`): `expected === 'PASS'` and `actual === 'FAIL'` (false alarm on clean board)
  - `FPR = FP / (FP + TN)` (0 when `FP + TN === 0`)
  - `FNR = FN / (FN + TP)` (0 when `FN + TP === 0`)
- **INV-EDD-3 (Dual Denominator Discipline for Model Leaderboards)**:
  To prevent flaky/rate-limited APIs from gaming scores while still preserving pure model capability signal, every leaderboard row MUST report BOTH:
  - `decisivePassRate = passCount / decisiveCount` (`decisiveCount = passCount + failCount`) — pure capability when the run executes cleanly
  - `endToEndPassRate = passCount / trialsTotal` — real-world operational reliability including `ERROR` and `INCONCLUSIVE`
  - `infraErrorRate = errorCount / trialsTotal` and `abstentionRate = inconclusiveCount / trialsTotal`
- **INV-EDD-4 (Calibration Readiness Gate)**: An EDA-Bench task suite release is `calibrationReady = true` iff over its Oracle suite (`golden` + `fault-injected`): `FPR === 0`, `FNR === 0`, `infraErrorRate === 0`, `abstentionRate === 0`, and `decisiveCount >= 2`.

---

## 3. Frozen Release Gate & Exit-Code Truth Table (`Wave 0` / `BUG-R2-07` / `R3-05`)

The pure resolver `resolveUnifiedReleaseOutcome` (in `src/core/signoff-ack.ts`) together with `evaluatePcbaReleaseGate` unifies the 5-state release precedence across **`auditProject`**, **`verifyBoardUnified` (`verify-board` / `inspect-photo`)**, **`exportVerifiedPcbaPack`**, **`collectClosureFromRunsDir`**, and CLI exit-code mapping (`src/cli/commands.ts`), strictly frozen in descending order:

> **Precedence**: `ERROR` (`BLOCKED_ERROR` / `INFRA_ERROR`, exit `2`) `>` **Confirmed Hard `FAIL`** (`BLOCKED_FAIL` / `NOT_READY`, exit `1`) `>` **`INCONCLUSIVE`** (`BLOCKED_INCONCLUSIVE` / `INCONCLUSIVE`, exit `2`) `>` **`NEEDS_SIGN_OFF`** (`NEEDS_SIGN_OFF`, exit `1`) `>` **All Clear** (`READY`, exit `0`).

> **Fail-Closed Artifact Persistence (`R3-01` / `PHYSICAL_ARTIFACT_WRITE_ERROR`)**: Any physical artifact persistence failure (`PHYSICAL_ARTIFACT_WRITE_ERROR`, e.g., `EISDIR`/`EACCES` writing `artifacts/mechanical-fit.json` or `artifacts/return-path.json`) or physical computation exception MUST preserve already-computed physical audit objects where available AND immediately elevate `physicalGateStatus` to `ERROR` (fail-closed -> `auditVerdict = 'ERROR'`, `releaseStatus = 'INFRA_ERROR'`, `BLOCKED_ERROR`, CLI exit `2`, zero PCBA ZIP emitted).

| Priority | Trigger Condition | Release Gate Status (`pack` / `verify-board`) | `allowed` | CLI Exit Code | Governance & Evidence Rule |
|---:|---|---|:---:|:---:|---|
| **1** | **`ERROR`**: `judgeVerdict === 'ERROR'`, invalid/tampered sign-off ledger (`ledgerValid === false`), `effectiveGateStatus === 'ERROR'`, `physicalGateStatus === 'ERROR'` (including `PHYSICAL_ARTIFACT_WRITE_ERROR` persistence failures or physical compute errors), or unreadable/corrupt closure/input artifact | `BLOCKED_ERROR` / `INFRA_ERROR` | `false` | **`2`** | Infrastructure or integrity failure — never coerced into design `FAIL` or `READY`; verified by Lean 4 Theorem 16 (`infra_error_maps_to_exit_code_2`), Theorem 22 (`physError_implies_blocked_error`), and Theorem 23 (`unified_release_precedence_total_order`) |
| **2** | **Confirmed Hard `FAIL`**: L1–L5 `judgeVerdict === 'FAIL'`, Fab Sign-Off hard `FAIL` (e.g., `FAB_DNP_IN_PNP`, derating violation), confirmed geometry-backed mechanical `FAIL`, topology-solved KCL IR drop `FAIL` (`evidenceLevel === 'solved_network'`), return-path continuity `FAIL` (`returnPathStatus === 'FAIL'` or `returnPathAudit.status === 'FAIL'`), `POST_LAYOUT_OPEN_CIRCUIT`, or missing required fab artifacts (`gerber.zip`, `bom.csv`, `pnp.csv`) | `BLOCKED_FAIL` / `NOT_READY` | `false` | **`1`** | Confirmed manufacturing/electrical/physical defect — **non-waivable** by human sign-off (`signoff_cannot_waive_hard_fail`) and dominates `INCONCLUSIVE` |
| **3** | **`INCONCLUSIVE`** (with no `ERROR` and no confirmed hard `FAIL`): `judgeVerdict === 'INCONCLUSIVE'` (e.g., upstream L1 short-circuit or partial L5 observability such as missing PNG) | `BLOCKED_INCONCLUSIVE` / `INCONCLUSIVE` | `false` | **`2`** | Dominates `NEEDS_SIGN_OFF`; cannot be promoted to `READY` and MUST NOT be conflated with confirmed design `FAIL` (exit `1`); machine-checked by Lean 4 Theorem 21 (`inconclusive_maps_to_exit_code_2`), Theorem 23 (`unified_release_precedence_total_order`), and Hypothesis Suite 19 (32-cell + `physError` + 960-cell unified 5-state Lean `#eval` exhaustive parity) |
| **4** | **`NEEDS_SIGN_OFF`** (zero `ERROR`, zero hard `FAIL`, zero `INCONCLUSIVE`): fab human sign-off items pending hash-bound acknowledgment OR unconfirmed fallback-box mechanical warning requiring manual verification | `NEEDS_SIGN_OFF` / `NEEDS_SIGN_OFF` | `false` | **`1`** | Blocks automated release until all required sign-off items are acknowledged with matching SHA-256 `boardFingerprint` and `profile >= requiredProfile` |
| **5** | **Heuristic Unsolved IR Estimate** (`evidenceLevel === 'heuristic_estimate'` / `series_upper_bound`, no confirmed hard defect): copper topology could not be nodally solved into an exact two-terminal KCL network (e.g., `POST_LAYOUT_NET_FRAGMENTED`, `remote_unverified`, `missing_unverified`) | Advisory `WARN` (does not falsely hard-block `READY`) | — *(non-blocking)* | **`0`** *(when no Priority 1–4 blocker exists)* | Labeled explicitly as `heuristic_estimate` in diagnostics so engineers inspect power-net geometry without triggering false hard-`FAIL` blocks or false `PASS` downgrades |
| **6** | **All Clear**: `judgeVerdict === 'PASS'`, `ledgerValid === true`, `effectiveGateStatus === 'PASS'`, all required fab artifacts present (`hasGerber && hasBom && hasPnp`), zero blocking findings | `READY` / `READY` | `true` | **`0`** | Eligible for deterministic verified PCBA pack export (`export-pcba-pack`) |
