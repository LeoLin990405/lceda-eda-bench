--------------------------- MODULE ConductorRepair ---------------------------
EXTENDS Integers, FiniteSets

CONSTANTS MaxAttempts

VARIABLES
  phase,                \* "IDLE" | "SESSION_OPEN" | "CONVERGED" | "EXHAUSTED" | "ABORTED_INFRA"
  attempt,              \* 0..MaxAttempts
  activeCliSessions,    \* 0..1 (isolated headless lceda-pro session count)
  initialBaselineScore, \* baseline Judge score before Conductor loop
  checkpointScore,      \* currently committed checkpoint Judge score
  checkpointVerdict,    \* currently committed checkpoint verdict
  resumedVerdicts       \* subset of verdicts persisted in eval-suite --resume cache

vars == <<phase, attempt, activeCliSessions, initialBaselineScore,
          checkpointScore, checkpointVerdict, resumedVerdicts>>

Verdicts == {"PASS", "FAIL", "INCONCLUSIVE", "ERROR"}
Scores == {20, 45, 70, 100}
TerminalPhases == {"CONVERGED", "EXHAUSTED", "ABORTED_INFRA"}

TypeOK ==
  /\ phase \in {"IDLE", "SESSION_OPEN"} \cup TerminalPhases
  /\ attempt \in 0..MaxAttempts
  /\ activeCliSessions \in 0..1
  /\ initialBaselineScore = 45
  /\ checkpointScore \in Scores
  /\ checkpointVerdict \in Verdicts
  /\ resumedVerdicts \subseteq Verdicts

Init ==
  /\ phase = "IDLE"
  /\ attempt = 0
  /\ activeCliSessions = 0
  /\ initialBaselineScore = 45
  /\ checkpointScore = 45
  /\ checkpointVerdict = "FAIL"
  /\ resumedVerdicts = {}

OpenSession ==
  /\ phase = "IDLE"
  /\ attempt < MaxAttempts
  /\ activeCliSessions = 0
  /\ phase' = "SESSION_OPEN"
  /\ attempt' = attempt + 1
  /\ activeCliSessions' = 1
  /\ UNCHANGED <<initialBaselineScore, checkpointScore, checkpointVerdict, resumedVerdicts>>

EvaluateAndClose(candVerdict, candScore, hasDrift) ==
  /\ phase = "SESSION_OPEN"
  /\ activeCliSessions = 1
  /\ activeCliSessions' = 0
  /\ UNCHANGED <<attempt, initialBaselineScore>>
  /\ IF candVerdict = "ERROR" THEN
       /\ phase' = "ABORTED_INFRA"
       /\ UNCHANGED <<checkpointScore, checkpointVerdict, resumedVerdicts>>
     ELSE IF candVerdict = "INCONCLUSIVE" THEN
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ UNCHANGED <<checkpointScore, checkpointVerdict, resumedVerdicts>>
     ELSE IF candVerdict = "PASS" /\ ~hasDrift /\ candScore >= checkpointScore THEN
       /\ phase' = "CONVERGED"
       /\ checkpointScore' = candScore
       /\ checkpointVerdict' = "PASS"
       /\ resumedVerdicts' = resumedVerdicts \cup {"PASS"}
     ELSE IF hasDrift \/ candScore < checkpointScore THEN
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ UNCHANGED <<checkpointScore, checkpointVerdict>>
       /\ resumedVerdicts' = resumedVerdicts \cup {"FAIL"}
     ELSE
       /\ phase' = IF attempt >= MaxAttempts THEN "EXHAUSTED" ELSE "IDLE"
       /\ checkpointScore' = candScore
       /\ checkpointVerdict' = "FAIL"
       /\ resumedVerdicts' = resumedVerdicts \cup {"FAIL"}

TerminateStutter ==
  /\ phase \in TerminalPhases
  /\ UNCHANGED vars

Next ==
  \/ OpenSession
  \/ \E v \in Verdicts, s \in Scores, d \in BOOLEAN : EvaluateAndClose(v, s, d)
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
=============================================================================
