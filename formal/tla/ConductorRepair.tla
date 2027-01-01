--------------------------- MODULE ConductorRepair ---------------------------
EXTENDS Integers, FiniteSets

(*
  EDA-Bench Conductor Auto-Rollback Repair Loop + Headless CLI Session Pool
  + eval-suite --resume Cache Discipline (TLA+ Specification, BUG-AUD-31 refined)

  Abstraction mapping to production TypeScript (`src/core/repair-loop.ts` &
  `src/core/hardware-diff.ts`):
    - Scores == {20, 45, 70, 100} partitions the continuous integer score space
      [0..100] into canonical equivalence classes:
        20  : score regression below initial baseline (45)
        45  : initial failing baseline score
        70  : higher score while still FAIL (crucial for BUG-AUD-31: FAIL 45 -> FAIL 70
              with a new error replacing an old error yields diffGateVerdict = "REGRESSION")
        100 : full clean PASS score
    - DiffGates == {"IMPROVED", "NEUTRAL", "REGRESSION", "ERROR"} models
      `HardwareDiffReport.gateVerdict`, where "NEUTRAL" maps to TypeScript
      "PASS_UNCHANGED".
*)

CONSTANTS MaxAttempts

VARIABLES
  phase,                \* "IDLE" | "SESSION_OPEN" | "CONVERGED" | "EXHAUSTED" | "ABORTED_INFRA"
  attempt,              \* 0..MaxAttempts
  activeCliSessions,    \* 0..1 (isolated headless lceda-pro session count)
  initialBaselineScore, \* baseline Judge score before Conductor loop
  checkpointScore,      \* currently committed checkpoint Judge score
  checkpointVerdict,    \* currently committed checkpoint verdict
  prevCheckpointScore,  \* committed checkpoint score immediately before latest evaluation
  prevCheckpointVerdict,\* committed checkpoint verdict immediately before latest evaluation
  lastDiffGate,         \* "NONE" | "IMPROVED" | "NEUTRAL" | "REGRESSION" | "ERROR"
  lastPromoted,         \* BOOLEAN: TRUE iff latest evaluation promoted the candidate checkpoint
  resumedVerdicts       \* subset of verdicts persisted in eval-suite --resume cache

vars == <<phase, attempt, activeCliSessions, initialBaselineScore,
          checkpointScore, checkpointVerdict, prevCheckpointScore,
          prevCheckpointVerdict, lastDiffGate, lastPromoted, resumedVerdicts>>

Verdicts == {"PASS", "FAIL", "INCONCLUSIVE", "ERROR"}
DiffGates == {"IMPROVED", "NEUTRAL", "REGRESSION", "ERROR"}
PromotableDiffGates == {"IMPROVED", "NEUTRAL"}
Scores == {20, 45, 70, 100}
TerminalPhases == {"CONVERGED", "EXHAUSTED", "ABORTED_INFRA"}

TypeOK ==
  /\ phase \in {"IDLE", "SESSION_OPEN"} \cup TerminalPhases
  /\ attempt \in 0..MaxAttempts
  /\ activeCliSessions \in 0..1
  /\ initialBaselineScore = 45
  /\ checkpointScore \in Scores
  /\ checkpointVerdict \in Verdicts
  /\ prevCheckpointScore \in Scores
  /\ prevCheckpointVerdict \in Verdicts
  /\ lastDiffGate \in DiffGates \cup {"NONE"}
  /\ lastPromoted \in BOOLEAN
  /\ resumedVerdicts \subseteq Verdicts

Init ==
  /\ phase = "IDLE"
  /\ attempt = 0
  /\ activeCliSessions = 0
  /\ initialBaselineScore = 45
  /\ checkpointScore = 45
  /\ checkpointVerdict = "FAIL"
  /\ prevCheckpointScore = 45
  /\ prevCheckpointVerdict = "FAIL"
  /\ lastDiffGate = "NONE"
  /\ lastPromoted = FALSE
  /\ resumedVerdicts = {}

OpenSession ==
  /\ phase = "IDLE"
  /\ attempt < MaxAttempts
  /\ activeCliSessions = 0
  /\ phase' = "SESSION_OPEN"
  /\ attempt' = attempt + 1
  /\ activeCliSessions' = 1
  /\ prevCheckpointScore' = checkpointScore
  /\ prevCheckpointVerdict' = checkpointVerdict
  /\ lastDiffGate' = "NONE"
  /\ lastPromoted' = FALSE
  /\ UNCHANGED <<initialBaselineScore, checkpointScore, checkpointVerdict, resumedVerdicts>>

EvaluateAndClose(candVerdict, candScore, hasDrift, diffGateVerdict) ==
  /\ phase = "SESSION_OPEN"
  /\ activeCliSessions = 1
  /\ activeCliSessions' = 0
  /\ prevCheckpointScore' = checkpointScore
  /\ prevCheckpointVerdict' = checkpointVerdict
  /\ lastDiffGate' = diffGateVerdict
  /\ UNCHANGED <<attempt, initialBaselineScore>>
  /\ IF candVerdict = "ERROR" \/ diffGateVerdict = "ERROR" THEN
       \* INV-EDD-1: Abort cleanly, never coerce ERROR to FAIL, never promote or cache ERROR
       /\ phase' = "ABORTED_INFRA"
       /\ lastPromoted' = FALSE
       /\ UNCHANGED <<checkpointScore, checkpointVerdict, resumedVerdicts>>
     ELSE IF candVerdict = "INCONCLUSIVE" THEN
       \* BUG-FV-04: Never promote INCONCLUSIVE into clean checkpoint, never cache in --resume
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ lastPromoted' = FALSE
       /\ UNCHANGED <<checkpointScore, checkpointVerdict, resumedVerdicts>>
     ELSE IF diffGateVerdict = "REGRESSION" \/ hasDrift \/ candScore < checkpointScore THEN
       \* BUG-AUD-31: Independent diffGateVerdict REGRESSION (e.g. FAIL 45 -> FAIL 70 with
       \* new error replacing old error, even when ~hasDrift and candScore > checkpointScore)
       \* MUST trigger atomic rollback and preserve checkpointScore & checkpointVerdict unchanged.
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ lastPromoted' = FALSE
       /\ UNCHANGED <<checkpointScore, checkpointVerdict>>
       /\ resumedVerdicts' = resumedVerdicts \cup {"FAIL"}
     ELSE IF candVerdict = "PASS" /\ ~hasDrift /\ diffGateVerdict \in PromotableDiffGates /\ candScore >= checkpointScore THEN
       \* Full convergence requires explicit promotable diff gate (IMPROVED or NEUTRAL)
       /\ phase' = "CONVERGED"
       /\ checkpointScore' = candScore
       /\ checkpointVerdict' = "PASS"
       /\ lastPromoted' = TRUE
       /\ resumedVerdicts' = resumedVerdicts \cup {"PASS"}
     ELSE IF diffGateVerdict \in PromotableDiffGates /\ (diffGateVerdict = "IMPROVED" \/ candScore > checkpointScore) THEN
       \* Monotone improvement while still FAIL -> advance checkpoint
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ checkpointScore' = candScore
       /\ checkpointVerdict' = "FAIL"
       /\ lastPromoted' = TRUE
       /\ resumedVerdicts' = resumedVerdicts \cup {"FAIL"}
     ELSE
       \* Stagnant FAIL attempt (diffGateVerdict = "NEUTRAL" /\ candScore = checkpointScore) -> rollback & retry
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ lastPromoted' = FALSE
       /\ UNCHANGED <<checkpointScore, checkpointVerdict>>
       /\ resumedVerdicts' = resumedVerdicts \cup {"FAIL"}

TerminateStutter ==
  /\ phase \in TerminalPhases
  /\ UNCHANGED vars

Next ==
  \/ OpenSession
  \/ \E v \in Verdicts, s \in Scores, d \in BOOLEAN, g \in DiffGates :
       EvaluateAndClose(v, s, d, g)
  \/ TerminateStutter

Spec == Init /\ [][Next]_vars

\* --- Safety Invariants Exhaustively Checked by TLC ---
NoCorruptCommit ==
  checkpointVerdict \notin {"INCONCLUSIVE", "ERROR"}

AtomicRollbackMonotone ==
  checkpointScore >= initialBaselineScore

ZeroLeakedSessionsAtTerminal ==
  (phase \in TerminalPhases) => (activeCliSessions = 0)

NoErrorResumePoison ==
  ("ERROR" \notin resumedVerdicts) /\ ("INCONCLUSIVE" \notin resumedVerdicts)

BoundedTermination ==
  attempt <= MaxAttempts

\* BUG-AUD-31: A REGRESSION or ERROR diff gate NEVER promotes a candidate checkpoint,
\* even when candScore > checkpointScore and ~hasDrift; checkpointScore & checkpointVerdict
\* remain identical to the pre-evaluation checkpoint, and CONVERGED requires a promotable gate.
NoRegressionPromotion ==
  /\ (lastDiffGate \in {"REGRESSION", "ERROR"}) =>
       /\ ~lastPromoted
       /\ checkpointScore = prevCheckpointScore
       /\ checkpointVerdict = prevCheckpointVerdict
  /\ lastPromoted => (lastDiffGate \in PromotableDiffGates)
  /\ (phase = "CONVERGED") =>
       /\ lastPromoted
       /\ lastDiffGate \in PromotableDiffGates
=============================================================================
