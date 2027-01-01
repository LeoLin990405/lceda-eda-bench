/-
  EDA-Bench SPEC-02 Machine-Checked Formal Proofs (Lean 4)
  Covers:
    1. 4-State Verdict Precedence (ERROR > FAIL > INCONCLUSIVE > PASS)
    2. EDD Confusion Matrix Isolation & Defect-Detection Positive Class (INV-EDD-1 / INV-NDD-2 / BUG-AUD-29)
    3. Dual-Denominator Monotonicity (INV-EDD-3)
    4. Calibration Gate Soundness (INV-EDD-4)
    5. Deduplicated Worst-Case Deterministic Score Bounds [0, 100] & Exact Weights/Half-Up Rounding (BUG-FV-01 / BUG-AUD-30)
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

end EdaBenchFormal
