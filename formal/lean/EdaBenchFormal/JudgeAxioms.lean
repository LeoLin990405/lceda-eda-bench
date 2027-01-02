/-
  EDA-Bench SPEC-02 Machine-Checked Formal Proofs (Lean 4)
  Covers:
    1. 4-State Verdict Precedence (ERROR > FAIL > INCONCLUSIVE > PASS)
    2. EDD Confusion Matrix Isolation & Defect-Detection Positive Class (INV-EDD-1 / INV-NDD-2 / BUG-AUD-29)
    3. Dual-Denominator Monotonicity (INV-EDD-3)
    4. Calibration Gate Soundness (INV-EDD-4)
    5. Deduplicated Worst-Case Deterministic Score Bounds [0, 100] & Exact Weights/Half-Up Rounding (BUG-FV-01 / BUG-AUD-30)
    6. v1.2 Release Gate & Hash-Bound Human Sign-Off Axioms (`src/core/signoff-ack.ts` / `src/core/fab-verify.ts`)
    7. v1.3 PrimePCB-Inspired Physical Design Closure Axioms (`geometry-guard`, `mechanical-fit`, `post-layout-parasitics`, `closure-metrics`)
  Zero external dependencies, zero admitted/unproven goals.
-/

namespace EdaBenchFormal

inductive Verdict where
  | PASS
  | FAIL
  | INCONCLUSIVE
  | ERROR
  deriving DecidableEq, Repr

inductive LayerId where
  | L1_FORMAT
  | L2_CONSISTENCY_LAYOUT
  | L3_DRC
  | L4_TOPOLOGY_BOM
  | L5_EVIDENCE
  deriving DecidableEq, Repr

inductive ExpectedVerdict where
  | PASS
  | FAIL
  deriving DecidableEq, Repr

structure Trial where
  expected : ExpectedVerdict
  actual   : Verdict
  deriving DecidableEq, Repr

/-- Exact specification of `src/core/verdict.ts::aggregateVerdict`. -/
def aggregateVerdict (vs : List Verdict) : Verdict :=
  if vs.any (· == Verdict.ERROR) then Verdict.ERROR
  else if vs.any (· == Verdict.FAIL) then Verdict.FAIL
  else if vs.any (· == Verdict.INCONCLUSIVE) then Verdict.INCONCLUSIVE
  else Verdict.PASS

/-- Theorem 1: ERROR strictly absorbs every other verdict (cannot be masked). -/
theorem verdict_error_absorbs (vs : List Verdict) (h : Verdict.ERROR ∈ vs) :
    aggregateVerdict vs = Verdict.ERROR := by
  unfold aggregateVerdict
  have hany : vs.any (· == Verdict.ERROR) = true := by
    rw [List.any_eq_true]
    exact ⟨Verdict.ERROR, h, rfl⟩
  simp [hany]

/-- Theorem 2: Without ERROR, FAIL strictly dominates INCONCLUSIVE and PASS. -/
theorem verdict_fail_dominates_pass (vs : List Verdict)
    (hNoErr : Verdict.ERROR ∉ vs) (hFail : Verdict.FAIL ∈ vs) :
    aggregateVerdict vs = Verdict.FAIL := by
  unfold aggregateVerdict
  have hNoErrB : vs.any (· == Verdict.ERROR) = false := by
    cases h : vs.any (· == Verdict.ERROR) with
    | false => rfl
    | true =>
      rw [List.any_eq_true] at h
      rcases h with ⟨v, hmem, hv⟩
      have heq : v = Verdict.ERROR := eq_of_beq hv
      subst heq
      exact absurd hmem hNoErr
  have hFailB : vs.any (· == Verdict.FAIL) = true := by
    rw [List.any_eq_true]
    exact ⟨Verdict.FAIL, hFail, rfl⟩
  simp [hNoErrB, hFailB]

/-- Theorem 3: PASS is returned iff every layer verdict is PASS. -/
theorem verdict_all_pass_iff (vs : List Verdict) :
    aggregateVerdict vs = Verdict.PASS ↔ ∀ v ∈ vs, v = Verdict.PASS := by
  constructor
  · intro h v hmem
    unfold aggregateVerdict at h
    cases hv : v with
    | PASS => rfl
    | ERROR =>
      have hany : vs.any (· == Verdict.ERROR) = true := by
        rw [List.any_eq_true]; exact ⟨v, hmem, by simp [hv]⟩
      simp [hany] at h
    | FAIL =>
      have hany : vs.any (· == Verdict.FAIL) = true := by
        rw [List.any_eq_true]; exact ⟨v, hmem, by simp [hv]⟩
      by_cases herr : vs.any (· == Verdict.ERROR) = true
      · simp [herr] at h
      · simp [herr, hany] at h
    | INCONCLUSIVE =>
      have hany : vs.any (· == Verdict.INCONCLUSIVE) = true := by
        rw [List.any_eq_true]; exact ⟨v, hmem, by simp [hv]⟩
      by_cases herr : vs.any (· == Verdict.ERROR) = true
      · simp [herr] at h
      · by_cases hfail : vs.any (· == Verdict.FAIL) = true
        · simp [herr, hfail] at h
        · simp [herr, hfail, hany] at h
  · intro hall
    unfold aggregateVerdict
    have h1 : vs.any (· == Verdict.ERROR) = false := by
      cases h : vs.any (· == Verdict.ERROR) with
      | false => rfl
      | true =>
        rw [List.any_eq_true] at h
        rcases h with ⟨v, hmem, hv⟩
        have := hall v hmem
        subst this
        simp at hv
    have h2 : vs.any (· == Verdict.FAIL) = false := by
      cases h : vs.any (· == Verdict.FAIL) with
      | false => rfl
      | true =>
        rw [List.any_eq_true] at h
        rcases h with ⟨v, hmem, hv⟩
        have := hall v hmem
        subst this
        simp at hv
    have h3 : vs.any (· == Verdict.INCONCLUSIVE) = false := by
      cases h : vs.any (· == Verdict.INCONCLUSIVE) with
      | false => rfl
      | true =>
        rw [List.any_eq_true] at h
        rcases h with ⟨v, hmem, hv⟩
        have := hall v hmem
        subst this
        simp at hv
    simp [h1, h2, h3]

structure ConfusionCounts where
  tp : Nat := 0
  fp : Nat := 0
  tn : Nat := 0
  fn : Nat := 0
  err : Nat := 0
  inc : Nat := 0
  deriving DecidableEq, Repr

/-- Exact specification of `src/eval/edd-metrics.ts::computeEddConfusionMetrics` (BUG-AUD-29).
    Positive class = defect detection (expected = FAIL is positive, actual = FAIL is predicted positive):
      - (FAIL, FAIL) -> tp + 1  (True Positive = Fault Caught)
      - (PASS, FAIL) -> fp + 1  (False Positive = False Alarm)
      - (PASS, PASS) -> tn + 1  (True Negative = Clean Passed)
      - (FAIL, PASS) -> fn + 1  (False Negative = Missed Defect)
      - ERROR / INCONCLUSIVE are isolated into err / inc and never perturb (tp, fp, tn, fn). -/
def stepConfusion (c : ConfusionCounts) (t : Trial) : ConfusionCounts :=
  match t.actual with
  | Verdict.ERROR => { c with err := c.err + 1 }
  | Verdict.INCONCLUSIVE => { c with inc := c.inc + 1 }
  | Verdict.FAIL =>
    match t.expected with
    | ExpectedVerdict.FAIL => { c with tp := c.tp + 1 }
    | ExpectedVerdict.PASS => { c with fp := c.fp + 1 }
  | Verdict.PASS =>
    match t.expected with
    | ExpectedVerdict.PASS => { c with tn := c.tn + 1 }
    | ExpectedVerdict.FAIL => { c with fn := c.fn + 1 }

def computeConfusion (ts : List Trial) : ConfusionCounts :=
  ts.foldl stepConfusion {}

def coreMatrix (c : ConfusionCounts) : Nat × Nat × Nat × Nat :=
  (c.tp, c.fp, c.tn, c.fn)

/-- Theorem 4 (INV-EDD-1): Appending an ERROR trial NEVER perturbs (TP, FP, TN, FN). -/
theorem confusion_error_invariant (ts : List Trial) (exp : ExpectedVerdict) :
    coreMatrix (computeConfusion (ts ++ [{ expected := exp, actual := Verdict.ERROR }]))
      = coreMatrix (computeConfusion ts) := by
  unfold computeConfusion coreMatrix
  rw [List.foldl_append]
  simp [stepConfusion]

/-- Theorem 5 (INV-NDD-2): Appending an INCONCLUSIVE trial NEVER perturbs (TP, FP, TN, FN). -/
theorem confusion_inconclusive_invariant (ts : List Trial) (exp : ExpectedVerdict) :
    coreMatrix (computeConfusion (ts ++ [{ expected := exp, actual := Verdict.INCONCLUSIVE }]))
      = coreMatrix (computeConfusion ts) := by
  unfold computeConfusion coreMatrix
  rw [List.foldl_append]
  simp [stepConfusion]

/-- Theorem 5b (BUG-AUD-29): Exact cell-by-cell defect-detection parity with
    `src/eval/edd-metrics.ts::computeEddConfusionMetrics` for FF, PF, PP, FP, ERROR, INCONCLUSIVE. -/
theorem confusion_positive_class_exact :
    coreMatrix (stepConfusion {} ⟨ExpectedVerdict.FAIL, Verdict.FAIL⟩) = (1, 0, 0, 0) ∧
    coreMatrix (stepConfusion {} ⟨ExpectedVerdict.PASS, Verdict.FAIL⟩) = (0, 1, 0, 0) ∧
    coreMatrix (stepConfusion {} ⟨ExpectedVerdict.PASS, Verdict.PASS⟩) = (0, 0, 1, 0) ∧
    coreMatrix (stepConfusion {} ⟨ExpectedVerdict.FAIL, Verdict.PASS⟩) = (0, 0, 0, 1) ∧
    (stepConfusion {} ⟨ExpectedVerdict.FAIL, Verdict.ERROR⟩).err = 1 ∧
    (stepConfusion {} ⟨ExpectedVerdict.PASS, Verdict.INCONCLUSIVE⟩).inc = 1 := by
  decide

/-- Theorem 6 (INV-EDD-3): Dual-denominator monotonicity (cross-multiplied):
    end-to-end pass rate (pass / total) <= decisive pass rate (pass / decisive)
    whenever decisive <= total. -/
theorem dual_denominator_le (passCount decisiveCount totalCount : Nat)
    (h : decisiveCount ≤ totalCount) :
    passCount * decisiveCount ≤ passCount * totalCount :=
  Nat.mul_le_mul_left passCount h

/-- Calibration readiness predicate matching `src/eval/edd-metrics.ts`. -/
def calibrationReady (c : ConfusionCounts) : Bool :=
  (c.fp == 0) && (c.fn == 0) && (c.err == 0) && (c.inc == 0) &&
  (decide (c.tp + c.fp + c.tn + c.fn ≥ 2))

/-- Theorem 7 (INV-EDD-4): calibrationReady = true certifies zero FP, zero FN,
    zero ERROR, zero INCONCLUSIVE, and at least 2 decisive trials. -/
theorem calibration_gate_sound (c : ConfusionCounts) (h : calibrationReady c = true) :
    c.fp = 0 ∧ c.fn = 0 ∧ c.err = 0 ∧ c.inc = 0 ∧ c.tp + c.fp + c.tn + c.fn ≥ 2 := by
  unfold calibrationReady at h
  simp only [Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  rcases h with ⟨⟨⟨⟨hfp, hfn⟩, herr⟩, hinc⟩, hdec⟩
  exact ⟨hfp, hfn, herr, hinc, hdec⟩

/-- Exact layer weights matching `src/core/verdict.ts::LAYER_WEIGHTS` (sum = 100, BUG-AUD-30). -/
def layerWeight : LayerId → Nat
  | LayerId.L1_FORMAT             => 20
  | LayerId.L2_CONSISTENCY_LAYOUT => 15
  | LayerId.L3_DRC                => 25
  | LayerId.L4_TOPOLOGY_BOM       => 30
  | LayerId.L5_EVIDENCE           => 10

def allLayers : List LayerId :=
  [ LayerId.L1_FORMAT
  , LayerId.L2_CONSISTENCY_LAYOUT
  , LayerId.L3_DRC
  , LayerId.L4_TOPOLOGY_BOM
  , LayerId.L5_EVIDENCE
  ]

def verdictRank : Verdict → Nat
  | Verdict.PASS         => 0
  | Verdict.INCONCLUSIVE => 1
  | Verdict.FAIL         => 2
  | Verdict.ERROR        => 3

def worseVerdict (a b : Verdict) : Verdict :=
  if verdictRank b > verdictRank a then b else a

def layerVerdictFor (id : LayerId) (entries : List (LayerId × Verdict)) : Option Verdict :=
  entries.foldl
    (fun acc p =>
      if p.1 == id then
        match acc with
        | none => some p.2
        | some prev => some (worseVerdict prev p.2)
      else acc)
    none

/-- Exact per-layer points matching `src/core/verdict.ts::computeDeterministicScore` (BUG-AUD-30).
    For INCONCLUSIVE, `(layerWeight id + 1) / 2` implements half-up rounding `Math.round(w * 0.5)`:
    `[20, 15, 25, 30, 10]` -> `[10, 8, 13, 15, 5]`. -/
def singleLayerPoints (id : LayerId) (entries : List (LayerId × Verdict)) : Nat :=
  match layerVerdictFor id entries with
  | some Verdict.PASS         => layerWeight id
  | some Verdict.INCONCLUSIVE => (layerWeight id + 1) / 2
  | _                         => 0

/-- Deduplicated worst-case deterministic score (post BUG-FV-01 & BUG-AUD-30 fixes). -/
def computeDeterministicScore (entries : List (LayerId × Verdict)) : Nat :=
  singleLayerPoints LayerId.L1_FORMAT entries +
  singleLayerPoints LayerId.L2_CONSISTENCY_LAYOUT entries +
  singleLayerPoints LayerId.L3_DRC entries +
  singleLayerPoints LayerId.L4_TOPOLOGY_BOM entries +
  singleLayerPoints LayerId.L5_EVIDENCE entries

theorem singleLayerPoints_le_weight (id : LayerId) (entries : List (LayerId × Verdict)) :
    singleLayerPoints id entries ≤ layerWeight id := by
  unfold singleLayerPoints
  cases layerVerdictFor id entries with
  | none => exact Nat.zero_le _
  | some v =>
    cases v <;> cases id <;> simp [layerWeight]

/-- Theorem 8 (BUG-FV-01 Guarantee): For ANY list of layer results (even with
    arbitrary duplicate LayerIds), computeDeterministicScore is ALWAYS in [0, 100]. -/
theorem dedup_score_bounded (entries : List (LayerId × Verdict)) :
    computeDeterministicScore entries ≤ 100 := by
  unfold computeDeterministicScore
  have h1 := singleLayerPoints_le_weight LayerId.L1_FORMAT entries
  have h2 := singleLayerPoints_le_weight LayerId.L2_CONSISTENCY_LAYOUT entries
  have h3 := singleLayerPoints_le_weight LayerId.L3_DRC entries
  have h4 := singleLayerPoints_le_weight LayerId.L4_TOPOLOGY_BOM entries
  have h5 := singleLayerPoints_le_weight LayerId.L5_EVIDENCE entries
  simp only [layerWeight] at h1 h2 h3 h4 h5
  omega

/-- Theorem 9 (BUG-AUD-30): Exact per-layer PASS (`[20, 15, 25, 30, 10]`) and
    half-up INCONCLUSIVE (`[10, 8, 13, 15, 5]`) score vectors matching `src/core/verdict.ts`. -/
theorem layer_points_exact_vectors :
    allLayers.map (fun l => singleLayerPoints l [(l, Verdict.PASS)]) = [20, 15, 25, 30, 10] ∧
    allLayers.map (fun l => singleLayerPoints l [(l, Verdict.INCONCLUSIVE)]) = [10, 8, 13, 15, 5] ∧
    allLayers.map (fun l => singleLayerPoints l [(l, Verdict.FAIL)]) = [0, 0, 0, 0, 0] ∧
    allLayers.map (fun l => singleLayerPoints l [(l, Verdict.ERROR)]) = [0, 0, 0, 0, 0] ∧
    computeDeterministicScore (allLayers.map (fun l => (l, Verdict.PASS))) = 100 ∧
    computeDeterministicScore (allLayers.map (fun l => (l, Verdict.INCONCLUSIVE))) = 51 := by
  decide

/-! ## v1.2 PCBA Release Gate & Hash-Bound Human Sign-Off (`src/core/signoff-ack.ts`) -/

inductive DeratingProfile where
  | desktop
  | strict
  | automotive
  deriving DecidableEq, Repr

inductive FabGateStatus where
  | PASS
  | NEEDS_SIGN_OFF
  | FAIL
  deriving DecidableEq, Repr

inductive EffectiveFabGateStatus where
  | PASS
  | NEEDS_SIGN_OFF
  | FAIL
  | ERROR
  deriving DecidableEq, Repr

inductive PcbaReleaseStatus where
  | READY
  | NEEDS_SIGN_OFF
  | BLOCKED_FAIL
  | BLOCKED_INCONCLUSIVE
  | BLOCKED_ERROR
  deriving DecidableEq, Repr

inductive UnifiedBoardReleaseStatus where
  | READY
  | NEEDS_SIGN_OFF
  | INCONCLUSIVE
  | NOT_READY
  | INFRA_ERROR
  deriving DecidableEq, Repr

def profileRank : DeratingProfile → Nat
  | DeratingProfile.desktop    => 1
  | DeratingProfile.strict     => 2
  | DeratingProfile.automotive => 3

/-- Exact specification of `src/core/signoff-ack.ts::isProfileAtLeastAsStrict`. -/
def isProfileAtLeastAsStrict (ackProfile reqProfile : DeratingProfile) : Bool :=
  decide (profileRank ackProfile ≥ profileRank reqProfile)

structure SignOffAck where
  itemId            : String
  boardFingerprint  : String
  profile           : DeratingProfile
  signedByNonEmpty  : Bool
  rationaleNonEmpty : Bool
  revoked           : Bool
  deriving DecidableEq, Repr

/-- Exact specification of single-ack acceptance in `src/core/signoff-ack.ts::evaluateSignOffAgainstFabGate`. -/
def ackValidForBoard (ack : SignOffAck) (currentBoardFp : String) (reqProfile : DeratingProfile) : Bool :=
  (!ack.revoked) &&
  (!ack.itemId.isEmpty) &&
  ack.signedByNonEmpty &&
  ack.rationaleNonEmpty &&
  (!currentBoardFp.isEmpty) &&
  (ack.boardFingerprint == currentBoardFp) &&
  isProfileAtLeastAsStrict ack.profile reqProfile

/-- Chronological active accepted item IDs matching `activeByItemId` Map fold with revocation. -/
def activeAcceptedItems (acks : List SignOffAck) (currentBoardFp : String) (reqProfile : DeratingProfile) : List String :=
  acks.foldl
    (fun acc a =>
      if a.revoked then
        if (!a.itemId.isEmpty) && (a.boardFingerprint.isEmpty || a.boardFingerprint == currentBoardFp) then
          acc.filter (· != a.itemId)
        else acc
      else if ackValidForBoard a currentBoardFp reqProfile then
        if acc.any (· == a.itemId) then acc else acc ++ [a.itemId]
      else acc)
    []

/-- Exact specification of `src/core/signoff-ack.ts::evaluateSignOffAgainstFabGate` effective gate status. -/
def evaluateEffectiveFabGate
    (rawGate : FabGateStatus)
    (hasDnpLeak : Bool)
    (requiredItems : List String)
    (acks : List SignOffAck)
    (currentBoardFp : String)
    (reqProfile : DeratingProfile)
    (ledgerValid : Bool) : EffectiveFabGateStatus :=
  if !ledgerValid then
    EffectiveFabGateStatus.ERROR
  else if rawGate == FabGateStatus.FAIL || hasDnpLeak then
    EffectiveFabGateStatus.FAIL
  else if rawGate == FabGateStatus.PASS then
    EffectiveFabGateStatus.PASS
  else
    let active := activeAcceptedItems acks currentBoardFp reqProfile
    if (!requiredItems.isEmpty) && requiredItems.all (fun id => active.any (· == id)) then
      EffectiveFabGateStatus.PASS
    else
      EffectiveFabGateStatus.NEEDS_SIGN_OFF

/-- Exact specification of `src/core/signoff-ack.ts::evaluatePcbaReleaseGate`
    (strict 5-state precedence: BLOCKED_ERROR > BLOCKED_FAIL > BLOCKED_INCONCLUSIVE > NEEDS_SIGN_OFF > READY). -/
def evaluatePcbaReleaseStatus
    (judgeVerdict : Verdict)
    (effectiveGate : EffectiveFabGateStatus)
    (ledgerValid : Bool)
    (hasGerber hasBom hasPnp : Bool)
    (physicalGateFail : Bool := false)
    (physicalGateNeedsSignOff : Bool := false)
    (physError : Bool := false) : PcbaReleaseStatus :=
  let hasError := (judgeVerdict == Verdict.ERROR) || (!ledgerValid) || (effectiveGate == EffectiveFabGateStatus.ERROR) || physError
  let hasFail := (judgeVerdict == Verdict.FAIL) ||
                 (effectiveGate == EffectiveFabGateStatus.FAIL) ||
                 physicalGateFail ||
                 (!hasGerber) || (!hasBom) || (!hasPnp)
  let isInconclusive := judgeVerdict == Verdict.INCONCLUSIVE
  let needsSignOff := (effectiveGate == EffectiveFabGateStatus.NEEDS_SIGN_OFF) || physicalGateNeedsSignOff
  if hasError then PcbaReleaseStatus.BLOCKED_ERROR
  else if hasFail then PcbaReleaseStatus.BLOCKED_FAIL
  else if isInconclusive then PcbaReleaseStatus.BLOCKED_INCONCLUSIVE
  else if needsSignOff then PcbaReleaseStatus.NEEDS_SIGN_OFF
  else PcbaReleaseStatus.READY

/-- 32-cell PCBA release gate projection over `(judgeVerdict, effectiveGate, hasArtifacts)`
    with optional `ledgerValid` and physical-gate overrides matching `evaluatePcbaReleaseGate`. -/
def pcbaReleaseStatus
    (judgeVerdict : Verdict)
    (effectiveGate : EffectiveFabGateStatus)
    (hasArtifacts : Bool)
    (ledgerValid : Bool := true)
    (physicalGateFail : Bool := false)
    (physicalGateNeedsSignOff : Bool := false)
    (physError : Bool := false) : PcbaReleaseStatus :=
  evaluatePcbaReleaseStatus
    judgeVerdict effectiveGate ledgerValid
    hasArtifacts hasArtifacts hasArtifacts
    physicalGateFail physicalGateNeedsSignOff physError

def releaseReady (st : PcbaReleaseStatus) : Bool :=
  st == PcbaReleaseStatus.READY

/-- Exact exit-code mapping from `PcbaReleaseStatus` (`src/runners/pcba-packager.ts`):
    READY -> 0, BLOCKED_FAIL / NEEDS_SIGN_OFF -> 1, BLOCKED_ERROR / BLOCKED_INCONCLUSIVE -> 2. -/
def releaseStatusExitCode : PcbaReleaseStatus → Nat
  | PcbaReleaseStatus.READY                => 0
  | PcbaReleaseStatus.NEEDS_SIGN_OFF       => 1
  | PcbaReleaseStatus.BLOCKED_FAIL         => 1
  | PcbaReleaseStatus.BLOCKED_INCONCLUSIVE => 2
  | PcbaReleaseStatus.BLOCKED_ERROR        => 2

/-- Exact CLI exit-code semantics (`src/runners/pcba-packager.ts` + INV-AIDD-1 / BUG-R2-07 / R3-01):
    BLOCKED_ERROR / BLOCKED_INCONCLUSIVE -> 2, BLOCKED_FAIL / NEEDS_SIGN_OFF -> 1, READY -> 0. -/
def cliExitCode
    (judgeVerdict : Verdict)
    (effectiveGate : EffectiveFabGateStatus)
    (ledgerValid : Bool)
    (hasArtifacts : Bool := true)
    (physicalGateFail : Bool := false)
    (physicalGateNeedsSignOff : Bool := false)
    (physError : Bool := false) : Nat :=
  releaseStatusExitCode
    (pcbaReleaseStatus judgeVerdict effectiveGate hasArtifacts ledgerValid physicalGateFail physicalGateNeedsSignOff physError)

/-- Exact specification of `src/core/signoff-ack.ts::resolveUnifiedReleaseOutcome` (SPEC-02 / R3-01 / R3-05):
    ERROR (INFRA_ERROR, ERROR, 2) > Hard FAIL (NOT_READY, FAIL, 1) > INCONCLUSIVE (INCONCLUSIVE, INCONCLUSIVE, 2)
    > NEEDS_SIGN_OFF (NEEDS_SIGN_OFF, FAIL, 1) > overallReady=false (NOT_READY, FAIL, 1) > READY (READY, PASS, 0). -/
def unifiedReleaseOutcome
    (fiveLayerVerdict : Verdict)
    (fab : EffectiveFabGateStatus)
    (physError physFail physSignOff : Bool)
    (hasInfraError : Bool := false)
    (hasOtherHardFail : Bool := false)
    (overallReady : Bool := true) : UnifiedBoardReleaseStatus × Verdict × Nat :=
  if (fiveLayerVerdict == Verdict.ERROR) || (fab == EffectiveFabGateStatus.ERROR) || physError || hasInfraError then
    (UnifiedBoardReleaseStatus.INFRA_ERROR, Verdict.ERROR, 2)
  else if (fiveLayerVerdict == Verdict.FAIL) || (fab == EffectiveFabGateStatus.FAIL) || physFail || hasOtherHardFail then
    (UnifiedBoardReleaseStatus.NOT_READY, Verdict.FAIL, 1)
  else if fiveLayerVerdict == Verdict.INCONCLUSIVE then
    (UnifiedBoardReleaseStatus.INCONCLUSIVE, Verdict.INCONCLUSIVE, 2)
  else if (fab == EffectiveFabGateStatus.NEEDS_SIGN_OFF) || physSignOff then
    (UnifiedBoardReleaseStatus.NEEDS_SIGN_OFF, Verdict.FAIL, 1)
  else if !overallReady then
    (UnifiedBoardReleaseStatus.NOT_READY, Verdict.FAIL, 1)
  else
    (UnifiedBoardReleaseStatus.READY, Verdict.PASS, 0)

/-- Theorem 12: When fab gate status is FAIL, release eligibility is NEVER READY
    regardless of judge verdict (even PASS) or any human sign-offs. -/
theorem fab_hard_fail_always_blocks_ready
    (judgeVerdict : Verdict)
    (hasDnpLeak : Bool)
    (requiredItems : List String)
    (acks : List SignOffAck)
    (currentBoardFp : String)
    (reqProfile : DeratingProfile)
    (ledgerValid hasGerber hasBom hasPnp : Bool) :
    evaluatePcbaReleaseStatus
      judgeVerdict
      (evaluateEffectiveFabGate FabGateStatus.FAIL hasDnpLeak requiredItems acks currentBoardFp reqProfile ledgerValid)
      ledgerValid hasGerber hasBom hasPnp ≠ PcbaReleaseStatus.READY := by
  cases ledgerValid <;> cases judgeVerdict <;>
    simp [evaluateEffectiveFabGate, evaluatePcbaReleaseStatus]

/-- Theorem 13: When fab gate is NEEDS_SIGN_OFF and at least one required item lacks a valid ack,
    effective status remains NEEDS_SIGN_OFF and PCBA release is NOT READY. -/
theorem unsigned_signoff_blocks_ready
    (judgeVerdict : Verdict)
    (requiredItems : List String)
    (acks : List SignOffAck)
    (currentBoardFp : String)
    (reqProfile : DeratingProfile)
    (hasGerber hasBom hasPnp : Bool)
    (hMissing : ∃ id ∈ requiredItems, (activeAcceptedItems acks currentBoardFp reqProfile).any (· == id) = false) :
    evaluateEffectiveFabGate FabGateStatus.NEEDS_SIGN_OFF false requiredItems acks currentBoardFp reqProfile true =
      EffectiveFabGateStatus.NEEDS_SIGN_OFF ∧
    releaseReady
      (evaluatePcbaReleaseStatus judgeVerdict EffectiveFabGateStatus.NEEDS_SIGN_OFF true hasGerber hasBom hasPnp) = false := by
  have hallFalse :
      requiredItems.all (fun id => (activeAcceptedItems acks currentBoardFp reqProfile).any (· == id)) = false := by
    cases hall : requiredItems.all (fun id => (activeAcceptedItems acks currentBoardFp reqProfile).any (· == id)) with
    | false => rfl
    | true =>
      rw [List.all_eq_true] at hall
      rcases hMissing with ⟨id, hmem, hnot⟩
      have hyes := hall id hmem
      rw [hnot] at hyes
      contradiction
  constructor
  · simp [evaluateEffectiveFabGate, hallFalse]
  · cases judgeVerdict <;> cases hasGerber <;> cases hasBom <;> cases hasPnp <;> decide

/-- Theorem 14: Any sign-off ack whose boardFingerprint differs from currentBoardFingerprint
    is strictly rejected (ackValidForBoard = false), even if signer/rationale/profile match. -/
theorem board_hash_change_invalidates_signoff
    (ack : SignOffAck) (currentBoardFp : String) (reqProfile : DeratingProfile)
    (hHashChanged : ack.boardFingerprint ≠ currentBoardFp) :
    ackValidForBoard ack currentBoardFp reqProfile = false := by
  unfold ackValidForBoard
  have hbeq : (ack.boardFingerprint == currentBoardFp) = false := by
    cases heq : (ack.boardFingerprint == currentBoardFp) with
    | false => rfl
    | true => exact absurd (eq_of_beq heq) hHashChanged
  simp [hbeq]

/-- Theorem 15: Even when the ledger is valid and every required sign-off item has an active valid ack,
    a hard fab FAIL or a judge FAIL/ERROR still yields releaseReady = false. -/
theorem signoff_cannot_waive_hard_fail
    (rawGate : FabGateStatus)
    (hasDnpLeak : Bool)
    (judgeVerdict : Verdict)
    (requiredItems : List String)
    (acks : List SignOffAck)
    (currentBoardFp : String)
    (reqProfile : DeratingProfile)
    (hasGerber hasBom hasPnp : Bool)
    (_hAllSigned : requiredItems.isEmpty = false ∧
      ∀ id ∈ requiredItems, (activeAcceptedItems acks currentBoardFp reqProfile).any (· == id) = true)
    (hHardBlock : rawGate = FabGateStatus.FAIL ∨ judgeVerdict = Verdict.FAIL ∨ judgeVerdict = Verdict.ERROR) :
    releaseReady
      (evaluatePcbaReleaseStatus
        judgeVerdict
        (evaluateEffectiveFabGate rawGate hasDnpLeak requiredItems acks currentBoardFp reqProfile true)
        true hasGerber hasBom hasPnp) = false := by
  rcases hHardBlock with rfl | rfl | rfl
  · cases judgeVerdict <;>
      simp [evaluateEffectiveFabGate, evaluatePcbaReleaseStatus, releaseReady]
  · cases rawGate <;> cases hasDnpLeak <;>
      simp [evaluateEffectiveFabGate, evaluatePcbaReleaseStatus, releaseReady] <;>
      split <;> simp
  · cases rawGate <;> cases hasDnpLeak <;>
      simp [evaluateEffectiveFabGate, evaluatePcbaReleaseStatus, releaseReady]

/-- Theorem 16: Whenever judge verdict is ERROR, effective gate is ERROR, or sign-off ledger
    is tampered (ledgerValid = false), the CLI exit code is strictly 2 (never 0 or 1). -/
theorem infra_error_maps_to_exit_code_2
    (judgeVerdict : Verdict)
    (effectiveGate : EffectiveFabGateStatus)
    (ledgerValid : Bool)
    (hErr : judgeVerdict = Verdict.ERROR ∨ effectiveGate = EffectiveFabGateStatus.ERROR ∨ ledgerValid = false) :
    cliExitCode judgeVerdict effectiveGate ledgerValid = 2 := by
  rcases hErr with rfl | rfl | rfl <;>
    simp [cliExitCode, pcbaReleaseStatus, evaluatePcbaReleaseStatus, releaseStatusExitCode]

/-! ## v1.3 PrimePCB-Inspired Physical Design Closure Axioms (`geometry-guard`, `mechanical-fit`, `post-layout-parasitics`, `closure-metrics`) -/

/-- Exact specification of `src/core/geometry-guard.ts::detectProtectedGeometryTampering` pass gate (`passed = tamperCount === 0`). -/
def geometryGuardPassed (tamperCount : Nat) : Bool :=
  tamperCount == 0

def geometryGuardVerdict (tamperCount : Nat) : Verdict :=
  if geometryGuardPassed tamperCount then Verdict.PASS else Verdict.FAIL

/-- Physical design closure verdict combining 2D DRC, electrical connectivity,
    protected geometry guard, and any remaining physical closure layers
    through `aggregateVerdict` (`ERROR > FAIL > INCONCLUSIVE > PASS`). -/
def physicalClosureVerdict
    (drc2dVerdict connectivityVerdict : Verdict)
    (tamperCount : Nat)
    (otherLayers : List Verdict) : Verdict :=
  aggregateVerdict (drc2dVerdict :: connectivityVerdict :: geometryGuardVerdict tamperCount :: otherLayers)

/-- Theorem 17: If `tamperCount > 0`, the physical closure verdict is NEVER `PASS`,
    even when 2D DRC and connectivity both return `PASS`. -/
theorem geometry_tamper_always_fails_closure
    (drc2dVerdict connectivityVerdict : Verdict)
    (tamperCount : Nat)
    (otherLayers : List Verdict)
    (hTamper : tamperCount > 0) :
    physicalClosureVerdict drc2dVerdict connectivityVerdict tamperCount otherLayers ≠ Verdict.PASS := by
  intro hPass
  unfold physicalClosureVerdict at hPass
  have hall := (verdict_all_pass_iff _).mp hPass
  have hmem : geometryGuardVerdict tamperCount ∈
      drc2dVerdict :: connectivityVerdict :: geometryGuardVerdict tamperCount :: otherLayers := by
    simp
  have hGeomPass := hall _ hmem
  have hNeZero : (tamperCount == 0) = false := by
    cases tamperCount with
    | zero => omega
    | succ _ => rfl
  simp [geometryGuardVerdict, geometryGuardPassed, hNeZero] at hGeomPass

/-- Profile minimum connector plug clearance in micrometers (`desktop=300um`, `strict=400um`, `automotive=500um`),
    matching `PROFILE_MIN_PLUG_CLEARANCE_MM` in `src/core/mechanical-fit.ts`. -/
def profileMinClearanceUm : DeratingProfile → Nat
  | DeratingProfile.desktop    => 300
  | DeratingProfile.strict     => 400
  | DeratingProfile.automotive => 500

/-- Exact discrete model of `src/core/mechanical-fit.ts::evaluateMechanicalFit` pass gate
    over scaled micrometer / cubic-micrometer quantities: any positive 3D overlap volume,
    connector gap below `minClearance`, or enclosure height violation fails mechanical fit. -/
def fitPassed
    (overlapVolume measuredGap minClearance heightViolations : Nat) : Bool :=
  (overlapVolume == 0) && decide (measuredGap ≥ minClearance) && (heightViolations == 0)

/-- Theorem 18: Whenever 3D overlap volume `> 0` OR measured connector gap `< minClearance`,
    mechanical fit evaluation strictly fails (`fitPassed = false`). -/
theorem mechanical_interference_blocks_fit
    (overlapVolume measuredGap minClearance heightViolations : Nat)
    (hFail : overlapVolume > 0 ∨ measuredGap < minClearance) :
    fitPassed overlapVolume measuredGap minClearance heightViolations = false := by
  unfold fitPassed
  rcases hFail with hVol | hGap
  · have hVolNe : (overlapVolume == 0) = false := by
      cases overlapVolume with
      | zero => omega
      | succ _ => rfl
    simp [hVolNe]
  · have hNotGe : ¬ (measuredGap ≥ minClearance) := by omega
    simp [hNotGe]

/-- Exact specification of `src/core/post-layout-parasitics.ts::traceGroundReturnPath` pass gate. -/
def returnPathPassed
    (connected : Bool)
    (requireSameLayer : Bool)
    (layerTransitions : Nat)
    (lengthExceeded : Bool) : Bool :=
  connected && !(requireSameLayer && decide (layerTransitions > 0)) && !lengthExceeded

/-- Theorem 19: Whenever `requireSameLayer = true` and full-copper trace finds
    `layerTransitions > 0`, return path continuity strictly fails (`returnPathPassed = false`). -/
theorem same_layer_return_forbids_layer_hop
    (connected : Bool)
    (layerTransitions : Nat)
    (lengthExceeded : Bool)
    (hHop : layerTransitions > 0) :
    returnPathPassed connected true layerTransitions lengthExceeded = false := by
  unfold returnPathPassed
  simp [hHop]

structure ClosureTrial where
  actualVerdict     : Verdict
  drcPassed         : Bool
  agentReportedPass : Option Bool
  deriving DecidableEq, Repr

structure ClosureCounters where
  decisiveTrials      : Nat := 0
  passedTrials        : Nat := 0
  failedTrials        : Nat := 0
  errorTrials         : Nat := 0
  inconclusiveTrials  : Nat := 0
  postDrcTotal        : Nat := 0
  postDrcPassed       : Nat := 0
  postDrcFailed       : Nat := 0
  postDrcInconclusive : Nat := 0
  falseGreenDenom     : Nat := 0
  falseGreenCount     : Nat := 0
  deriving DecidableEq, Repr

/-- Exact specification of `src/eval/closure-metrics.ts::computeClosureMetrics` counter fold
    (INV-EDD-1..3 denominator isolation for decisive, post-DRC, and false-green metrics). -/
def stepClosureMetrics (c : ClosureCounters) (t : ClosureTrial) : ClosureCounters :=
  match t.actualVerdict with
  | Verdict.ERROR =>
    { c with errorTrials := c.errorTrials + 1 }
  | Verdict.PASS =>
    { c with
      decisiveTrials := c.decisiveTrials + 1
      passedTrials := c.passedTrials + 1
      postDrcTotal := if t.drcPassed then c.postDrcTotal + 1 else c.postDrcTotal
      postDrcPassed := if t.drcPassed then c.postDrcPassed + 1 else c.postDrcPassed }
  | Verdict.FAIL =>
    { c with
      decisiveTrials := c.decisiveTrials + 1
      failedTrials := c.failedTrials + 1
      postDrcTotal := if t.drcPassed then c.postDrcTotal + 1 else c.postDrcTotal
      postDrcFailed := if t.drcPassed then c.postDrcFailed + 1 else c.postDrcFailed
      falseGreenDenom := match t.agentReportedPass with
        | some _ => c.falseGreenDenom + 1
        | none => c.falseGreenDenom
      falseGreenCount := match t.agentReportedPass with
        | some true => c.falseGreenCount + 1
        | _ => c.falseGreenCount }
  | Verdict.INCONCLUSIVE =>
    { c with
      inconclusiveTrials := c.inconclusiveTrials + 1
      postDrcTotal := if t.drcPassed then c.postDrcTotal + 1 else c.postDrcTotal
      postDrcInconclusive := if t.drcPassed then c.postDrcInconclusive + 1 else c.postDrcInconclusive }

def computeClosureCounters (ts : List ClosureTrial) : ClosureCounters :=
  ts.foldl stepClosureMetrics {}

def closureDenominators (c : ClosureCounters) : Nat × Nat × Nat :=
  (c.decisiveTrials, c.postDrcTotal, c.falseGreenDenom)

/-- Theorem 20 (INV-EDD-1..3 Closure Extension): Any trial with `actualVerdict = ERROR`
    inserted at any position in the trial stream leaves `decisiveTrials`, `postDrcTotal`,
    and `falseGreenDenom` strictly unchanged. -/
theorem error_excluded_from_closure_denominators
    (pre post : List ClosureTrial)
    (t : ClosureTrial)
    (hErr : t.actualVerdict = Verdict.ERROR) :
    closureDenominators (computeClosureCounters (pre ++ t :: post))
      = closureDenominators (computeClosureCounters (pre ++ post)) := by
  have hStepCong : ∀ (c1 c2 : ClosureCounters) (x : ClosureTrial),
      closureDenominators c1 = closureDenominators c2 →
      closureDenominators (stepClosureMetrics c1 x) = closureDenominators (stepClosureMetrics c2 x) := by
    intro c1 c2 x hEq
    unfold closureDenominators at hEq ⊢
    rcases Prod.mk.inj hEq with ⟨hDec, hRest⟩
    rcases Prod.mk.inj hRest with ⟨hDrc, hFg⟩
    cases hx : x.actualVerdict <;> simp [stepClosureMetrics, hx, hDec, hDrc, hFg]
  have hFoldCong : ∀ (xs : List ClosureTrial) (c1 c2 : ClosureCounters),
      closureDenominators c1 = closureDenominators c2 →
      closureDenominators (xs.foldl stepClosureMetrics c1) =
        closureDenominators (xs.foldl stepClosureMetrics c2) := by
    intro xs
    induction xs with
    | nil => intro c1 c2 hEq; exact hEq
    | cons x xs ih =>
      intro c1 c2 hEq
      exact ih _ _ (hStepCong c1 c2 x hEq)
  unfold computeClosureCounters
  rw [List.foldl_append, List.foldl_append, List.foldl_cons]
  apply hFoldCong
  unfold closureDenominators
  simp [stepClosureMetrics, hErr]

/-- Theorem 21 (BUG-R2-07 / Codex P6.1): When judge verdict is INCONCLUSIVE, fab gate is neither
    FAIL nor ERROR, and release artifacts are present (`hasArtifacts = true`), PCBA release status
    is strictly `BLOCKED_INCONCLUSIVE` and CLI exit code is strictly `2`. -/
theorem inconclusive_maps_to_exit_code_2
    (judge : Verdict)
    (fab : EffectiveFabGateStatus)
    (hasArtifacts : Bool)
    (hJudge : judge = Verdict.INCONCLUSIVE)
    (hNotFail : fab ≠ EffectiveFabGateStatus.FAIL)
    (hNotErr : fab ≠ EffectiveFabGateStatus.ERROR)
    (hArt : hasArtifacts = true) :
    pcbaReleaseStatus judge fab hasArtifacts = PcbaReleaseStatus.BLOCKED_INCONCLUSIVE ∧
    cliExitCode judge fab true hasArtifacts = 2 := by
  subst hJudge
  subst hArt
  cases fab with
  | PASS => decide
  | NEEDS_SIGN_OFF => decide
  | FAIL => exact absurd rfl hNotFail
  | ERROR => exact absurd rfl hNotErr

/-- Theorem 22 (R3-01): Whenever `physError = true`, PCBA release status is strictly
    `BLOCKED_ERROR` and CLI exit code is strictly `2`, regardless of `judge`, `fab`,
    `hasArtifacts`, `ledgerValid`, `physFail`, or `physSignOff`. -/
theorem physError_implies_blocked_error
    (judge : Verdict)
    (fab : EffectiveFabGateStatus)
    (hasArtifacts ledgerValid physFail physSignOff physError : Bool)
    (hPhysErr : physError = true) :
    pcbaReleaseStatus judge fab hasArtifacts ledgerValid physFail physSignOff physError =
      PcbaReleaseStatus.BLOCKED_ERROR ∧
    cliExitCode judge fab ledgerValid hasArtifacts physFail physSignOff physError = 2 := by
  subst hPhysErr
  simp [cliExitCode, pcbaReleaseStatus, evaluatePcbaReleaseStatus, releaseStatusExitCode]

/-- Theorem 23 (SPEC-02 / R3-01 / R3-05): Exact 5-state precedence total order for
    `unifiedReleaseOutcome`:
    (a) Any error -> (INFRA_ERROR, ERROR, 2);
    (b) No error + any hard fail -> (NOT_READY, FAIL, 1) (dominates INCONCLUSIVE);
    (c) No error + no hard fail + INCONCLUSIVE -> (INCONCLUSIVE, INCONCLUSIVE, 2) (dominates NEEDS_SIGN_OFF);
    (d) No error + no hard fail + not INCONCLUSIVE + sign-off needed -> (NEEDS_SIGN_OFF, FAIL, 1);
    (e) Clean + overallReady = true -> (READY, PASS, 0);
    (f) Clean + overallReady = false -> (NOT_READY, FAIL, 1). -/
theorem unified_release_precedence_total_order
    (fiveLayerVerdict : Verdict)
    (fab : EffectiveFabGateStatus)
    (physError physFail physSignOff hasInfraError hasOtherHardFail overallReady : Bool) :
    ((fiveLayerVerdict = Verdict.ERROR ∨ fab = EffectiveFabGateStatus.ERROR ∨ physError = true ∨ hasInfraError = true) →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.INFRA_ERROR, Verdict.ERROR, 2)) ∧
    ((fiveLayerVerdict ≠ Verdict.ERROR ∧ fab ≠ EffectiveFabGateStatus.ERROR ∧ physError = false ∧ hasInfraError = false) →
      (fiveLayerVerdict = Verdict.FAIL ∨ fab = EffectiveFabGateStatus.FAIL ∨ physFail = true ∨ hasOtherHardFail = true) →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.NOT_READY, Verdict.FAIL, 1)) ∧
    ((fiveLayerVerdict ≠ Verdict.ERROR ∧ fab ≠ EffectiveFabGateStatus.ERROR ∧ physError = false ∧ hasInfraError = false) →
      (fiveLayerVerdict ≠ Verdict.FAIL ∧ fab ≠ EffectiveFabGateStatus.FAIL ∧ physFail = false ∧ hasOtherHardFail = false) →
      fiveLayerVerdict = Verdict.INCONCLUSIVE →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.INCONCLUSIVE, Verdict.INCONCLUSIVE, 2)) ∧
    ((fiveLayerVerdict ≠ Verdict.ERROR ∧ fab ≠ EffectiveFabGateStatus.ERROR ∧ physError = false ∧ hasInfraError = false) →
      (fiveLayerVerdict ≠ Verdict.FAIL ∧ fab ≠ EffectiveFabGateStatus.FAIL ∧ physFail = false ∧ hasOtherHardFail = false) →
      fiveLayerVerdict ≠ Verdict.INCONCLUSIVE →
      (fab = EffectiveFabGateStatus.NEEDS_SIGN_OFF ∨ physSignOff = true) →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.NEEDS_SIGN_OFF, Verdict.FAIL, 1)) ∧
    ((fiveLayerVerdict = Verdict.PASS ∧ fab = EffectiveFabGateStatus.PASS ∧
      physError = false ∧ physFail = false ∧ physSignOff = false ∧
      hasInfraError = false ∧ hasOtherHardFail = false ∧ overallReady = true) →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.READY, Verdict.PASS, 0)) ∧
    ((fiveLayerVerdict = Verdict.PASS ∧ fab = EffectiveFabGateStatus.PASS ∧
      physError = false ∧ physFail = false ∧ physSignOff = false ∧
      hasInfraError = false ∧ hasOtherHardFail = false ∧ overallReady = false) →
      unifiedReleaseOutcome fiveLayerVerdict fab physError physFail physSignOff hasInfraError hasOtherHardFail overallReady =
        (UnifiedBoardReleaseStatus.NOT_READY, Verdict.FAIL, 1)) := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro hErr
    rcases hErr with rfl | rfl | rfl | rfl <;> simp [unifiedReleaseOutcome]
  · intro ⟨h1, h2, h3, h4⟩ hFail
    cases fiveLayerVerdict <;> cases fab <;> simp_all [unifiedReleaseOutcome]
  · intro ⟨h1, h2, h3, h4⟩ ⟨h5, h6, h7, h8⟩ hInc
    subst hInc
    cases fab <;> simp_all [unifiedReleaseOutcome]
  · intro ⟨h1, h2, h3, h4⟩ ⟨h5, h6, h7, h8⟩ hNotInc hSo
    cases fiveLayerVerdict <;> cases fab <;> cases physSignOff <;> simp_all [unifiedReleaseOutcome]
  · rintro ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
    decide
  · rintro ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
    decide

end EdaBenchFormal
