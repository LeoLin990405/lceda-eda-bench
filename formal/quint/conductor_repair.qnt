// EDA-Bench Conductor Auto-Rollback Repair Loop + Headless CLI Session Pool
// + eval-suite --resume Cache Discipline (Quint Specification)
module conductor_repair {
  type Phase = str   // "IDLE" | "SESSION_OPEN" | "CONVERGED" | "EXHAUSTED" | "ABORTED_INFRA"
  type Verdict = str // "PASS" | "FAIL" | "INCONCLUSIVE" | "ERROR"

  pure val MAX_ATTEMPTS = 3

  var phase: Phase
  var attempt: int
  var activeCliSessions: int
  var initialBaselineScore: int
  var checkpointScore: int
  var checkpointVerdict: Verdict
  var resumedVerdicts: Set[Verdict]

  action init = all {
    phase' = "IDLE",
    attempt' = 0,
    activeCliSessions' = 0,
    initialBaselineScore' = 45,
    checkpointScore' = 45,
    checkpointVerdict' = "FAIL",
    resumedVerdicts' = Set(),
  }

  // Open an isolated headless JLCEDA CLI session for the next repair attempt
  action openSession = all {
    phase == "IDLE",
    attempt < MAX_ATTEMPTS,
    activeCliSessions == 0,
    phase' = "SESSION_OPEN",
    attempt' = attempt + 1,
    activeCliSessions' = 1,
    initialBaselineScore' = initialBaselineScore,
    checkpointScore' = checkpointScore,
    checkpointVerdict' = checkpointVerdict,
    resumedVerdicts' = resumedVerdicts,
  }

  // Evaluate candidate patch inside session, apply Conductor decision, ALWAYS close session
  action evaluateAndClose(candVerdict: Verdict, candScore: int, hasDrift: bool): bool = all {
    phase == "SESSION_OPEN",
    activeCliSessions == 1,
    activeCliSessions' = 0,
    attempt' = attempt,
    initialBaselineScore' = initialBaselineScore,
    if (candVerdict == "ERROR") all {
      // INV-EDD-1: Abort cleanly, never coerce ERROR to FAIL, never cache ERROR in --resume
      phase' = "ABORTED_INFRA",
      checkpointScore' = checkpointScore,
      checkpointVerdict' = checkpointVerdict,
      resumedVerdicts' = resumedVerdicts,
    } else {
      if (candVerdict == "INCONCLUSIVE") all {
        // BUG-FV-04: Never promote INCONCLUSIVE into clean checkpoint, never cache in --resume
        phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
        checkpointScore' = checkpointScore,
        checkpointVerdict' = checkpointVerdict,
        resumedVerdicts' = resumedVerdicts,
      } else {
        if (candVerdict == "PASS" and not(hasDrift) and candScore >= checkpointScore) all {
          // Full convergence + monotone score + cache PASS for --resume
          phase' = "CONVERGED",
          checkpointScore' = candScore,
          checkpointVerdict' = "PASS",
          resumedVerdicts' = resumedVerdicts.union(Set("PASS")),
        } else {
          if (hasDrift or candScore < checkpointScore) all {
            // Atomic rollback on regression or immutable guardrail drift
            phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
            checkpointScore' = checkpointScore,
            checkpointVerdict' = checkpointVerdict,
            resumedVerdicts' = resumedVerdicts.union(Set("FAIL")),
          } else all {
            // Monotone improvement while still FAIL -> advance checkpoint
            phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
            checkpointScore' = candScore,
            checkpointVerdict' = "FAIL",
            resumedVerdicts' = resumedVerdicts.union(Set("FAIL")),
          }
        }
      }
    }
  }

  action step = any {
    openSession,
    all {
      phase == "SESSION_OPEN",
      nondet v = oneOf(Set("PASS", "FAIL", "INCONCLUSIVE", "ERROR"))
      nondet s = oneOf(Set(20, 45, 70, 100))
      nondet d = oneOf(Set(true, false))
      evaluateAndClose(v, s, d),
    },
    // Stutter in terminal states
    all {
      phase == "CONVERGED" or phase == "EXHAUSTED" or phase == "ABORTED_INFRA",
      phase' = phase,
      attempt' = attempt,
      activeCliSessions' = activeCliSessions,
      initialBaselineScore' = initialBaselineScore,
      checkpointScore' = checkpointScore,
      checkpointVerdict' = checkpointVerdict,
      resumedVerdicts' = resumedVerdicts,
    }
  }

  // Safety Invariant 1: Committed checkpoint NEVER holds INCONCLUSIVE or ERROR
  val noCorruptCheckpointVerdict =
    checkpointVerdict != "INCONCLUSIVE" and checkpointVerdict != "ERROR"

  // Safety Invariant 2: Atomic rollback guarantees checkpoint score never regresses below initial baseline
  val monotoneCheckpointScore =
    checkpointScore >= initialBaselineScore

  // Safety Invariant 3: Terminal states ALWAYS have 0 leaked headless CLI sessions
  val zeroLeakedSessionsAtTerminal =
    (phase == "CONVERGED" or phase == "EXHAUSTED" or phase == "ABORTED_INFRA")
      implies activeCliSessions == 0

  // Safety Invariant 4: Bounded CLI session pool (at most 1 concurrent session per worker)
  val boundedCliPool =
    activeCliSessions >= 0 and activeCliSessions <= 1

  // Safety Invariant 5: eval-suite --resume cache NEVER stores ERROR or INCONCLUSIVE
  val noErrorResumePoison =
    not(resumedVerdicts.contains("ERROR")) and not(resumedVerdicts.contains("INCONCLUSIVE"))

  // Safety Invariant 6: Bounded attempts
  val boundedAttempts =
    attempt >= 0 and attempt <= MAX_ATTEMPTS

  val allSafetyInvariants =
    noCorruptCheckpointVerdict and
    monotoneCheckpointScore and
    zeroLeakedSessionsAtTerminal and
    boundedCliPool and
    noErrorResumePoison and
    boundedAttempts
}
