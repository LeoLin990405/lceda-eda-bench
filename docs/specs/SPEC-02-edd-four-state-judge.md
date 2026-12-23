# SPEC-02: Four-State Eval-Driven Development (EDD) Judge & Scorecard

> **Status**: Active · **Scope**: `src/core/verdict.ts`, `src/eval/edd-metrics.ts`, `src/eval/scorecard.ts`
> **Method**: Eval-Driven Development (EDD) — every judge layer and benchmark leaderboard is calibrated against strict confusion-matrix and denominator invariants before publishing scores.

---

## 1. Four-State Verdict Semantics

Every evaluation layer and overall judge report MUST emit one of exactly four verdicts:

| Verdict | Meaning | Enters Binary Confusion Matrix? | CLI Exit Code |
|---|---|---|---|
| `PASS` | All required deterministic checks succeeded | Yes (Negative defect / Clean pass) | `0` |
| `FAIL` | Confirmed design, format, layout, DRC, topology, or BOM defect | Yes (Positive defect detected) | `1` |
| `INCONCLUSIVE` | Partial observability or upstream L1 short-circuit | **No** (tracked in `abstentionRate`) | `2` |
| `ERROR` | Infrastructure failure (missing CLI, bridge crash, HTTP 429/5xx, timeout) | **No** (tracked in `infraErrorRate`) | `2` |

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
