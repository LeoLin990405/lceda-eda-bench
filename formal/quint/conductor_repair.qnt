// EDA-Bench Conductor Auto-Rollback Repair Loop + Headless CLI Session Pool
// + eval-suite --resume Cache Discipline (Quint Specification, BUG-AUD-31 refined)
//
// Abstraction mapping to production TypeScript (`src/core/repair-loop.ts` &
// `src/core/hardware-diff.ts`):
//   - Score set {20, 45, 70, 100} partitions production scores [0..100] into:
//       20  : score regression below initial baseline (45)
//       45  : initial failing baseline score
//       70  : score increase while still FAIL (models BUG-AUD-31: FAIL 45 -> FAIL 70
//             with a new error replacing an old error => diffGateVerdict == "REGRESSION")
//       100 : full clean PASS score
//   - DiffGate = "IMPROVED" | "NEUTRAL" | "REGRESSION" | "ERROR" maps directly to
//     `HardwareDiffReport.gateVerdict`, with "NEUTRAL" representing "PASS_UNCHANGED".
module conductor_repair {
  type Phase = str    // "IDLE" | "SESSION_OPEN" | "CONVERGED" | "EXHAUSTED" | "ABORTED_INFRA"
  type Verdict = str  // "PASS" | "FAIL" | "INCONCLUSIVE" | "ERROR"
  type DiffGate = str // "IMPROVED" | "NEUTRAL" | "REGRESSION" | "ERROR"

  pure val MAX_ATTEMPTS = 3
  pure val PROMOTABLE_GATES = Set("IMPROVED", "NEUTRAL")

  var phase: Phase
  var attempt: int
  var activeCliSessions: int
  var initialBaselineScore: int
  var checkpointScore: int
  var checkpointVerdict: Verdict
  var prevCheckpointScore: int
  var prevCheckpointVerdict: Verdict
  var lastDiffGate: str
  var lastPromoted: bool
  var resumedVerdicts: Set[Verdict]

  action init = all {
    phase' = "IDLE",
    attempt' = 0,
    activeCliSessions' = 0,
    initialBaselineScore' = 45,
    checkpointScore' = 45,
    checkpointVerdict' = "FAIL",
    prevCheckpointScore' = 45,
    prevCheckpointVerdict' = "FAIL",
    lastDiffGate' = "NONE",
    lastPromoted' = false,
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
    prevCheckpointScore' = checkpointScore,
    prevCheckpointVerdict' = checkpointVerdict,
    lastDiffGate' = "NONE",
    lastPromoted' = false,
    resumedVerdicts' = resumedVerdicts,
  }

  // Evaluate candidate patch inside session, apply Conductor decision with explicit
  // independent diffGateVerdict, and ALWAYS close session.
  action evaluateAndClose(
    candVerdict: Verdict,
    candScore: int,
    hasDrift: bool,
    diffGateVerdict: DiffGate
  ): bool = all {
    phase == "SESSION_OPEN",
    activeCliSessions == 1,
    activeCliSessions' = 0,
    attempt' = attempt,
    initialBaselineScore' = initialBaselineScore,
    prevCheckpointScore' = checkpointScore,
    prevCheckpointVerdict' = checkpointVerdict,
    lastDiffGate' = diffGateVerdict,
    if (candVerdict == "ERROR" or diffGateVerdict == "ERROR") all {
      // INV-EDD-1: Abort cleanly, never coerce ERROR to FAIL, never promote or cache ERROR
      phase' = "ABORTED_INFRA",
      checkpointScore' = checkpointScore,
      checkpointVerdict' = checkpointVerdict,
      lastPromoted' = false,
      resumedVerdicts' = resumedVerdicts,
    } else {
      if (candVerdict == "INCONCLUSIVE") all {
        // BUG-FV-04: Never promote INCONCLUSIVE into clean checkpoint, never cache in --resume
        phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
        checkpointScore' = checkpointScore,
        checkpointVerdict' = checkpointVerdict,
        lastPromoted' = false,
        resumedVerdicts' = resumedVerdicts,
      } else {
        if (diffGateVerdict == "REGRESSION" or hasDrift or candScore < checkpointScore) all {
          // BUG-AUD-31: Independent REGRESSION diff gate (even when candScore > checkpointScore
          // and not(hasDrift)) MUST trigger atomic rollback and preserve checkpoint unchanged.
          phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
          checkpointScore' = checkpointScore,
          checkpointVerdict' = checkpointVerdict,
          lastPromoted' = false,
          resumedVerdicts' = resumedVerdicts.union(Set("FAIL")),
        } else {
          if (candVerdict == "PASS" and not(hasDrift) and PROMOTABLE_GATES.contains(diffGateVerdict) and candScore >= checkpointScore) all {
            // Full convergence requires explicit promotable diff gate (IMPROVED or NEUTRAL)
            phase' = "CONVERGED",
            checkpointScore' = candScore,
            checkpointVerdict' = "PASS",
            lastPromoted' = true,
            resumedVerdicts' = resumedVerdicts.union(Set("PASS")),
          } else {
            if (PROMOTABLE_GATES.contains(diffGateVerdict) and (diffGateVerdict == "IMPROVED" or candScore > checkpointScore)) all {
              // Monotone improvement while still FAIL -> advance checkpoint
              phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
              checkpointScore' = candScore,
              checkpointVerdict' = "FAIL",
              lastPromoted' = true,
              resumedVerdicts' = resumedVerdicts.union(Set("FAIL")),
            } else all {
              // Stagnant FAIL attempt (NEUTRAL & same score) -> rollback & retry
              phase' = if (attempt >= MAX_ATTEMPTS) "EXHAUSTED" else "IDLE",
              checkpointScore' = checkpointScore,
              checkpointVerdict' = checkpointVerdict,
              lastPromoted' = false,
              resumedVerdicts' = resumedVerdicts.union(Set("FAIL")),
            }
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
      nondet g = oneOf(Set("IMPROVED", "NEUTRAL", "REGRESSION", "ERROR"))
      evaluateAndClose(v, s, d, g),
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
      prevCheckpointScore' = prevCheckpointScore,
      prevCheckpointVerdict' = prevCheckpointVerdict,
      lastDiffGate' = lastDiffGate,
      lastPromoted' = lastPromoted,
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

  // Safety Invariant 7 (BUG-AUD-31): Independent diffGateVerdict REGRESSION or ERROR
  // NEVER promotes a candidate checkpoint (even when candScore > checkpointScore and no drift),
  // preserves checkpointScore & checkpointVerdict unchanged, and CONVERGED requires a promotable gate.
  val NoRegressionPromotion =
    ((lastDiffGate == "REGRESSION" or lastDiffGate == "ERROR") implies (
      not(lastPromoted) and
      checkpointScore == prevCheckpointScore and
      checkpointVerdict == prevCheckpointVerdict
    )) and
    (lastPromoted implies PROMOTABLE_GATES.contains(lastDiffGate)) and
    (phase == "CONVERGED" implies (lastPromoted and PROMOTABLE_GATES.contains(lastDiffGate)))

  val allSafetyInvariants =
    noCorruptCheckpointVerdict and
    monotoneCheckpointScore and
    zeroLeakedSessionsAtTerminal and
    boundedCliPool and
    noErrorResumePoison and
    boundedAttempts and
    NoRegressionPromotion
}
