"""
Adversarial Property-Based Refinement & Bug Hunter for EDA-Bench dist/ modules.
Spawns a persistent Node.js worker importing real compiled dist/ exports and fires
Hypothesis-generated edge cases + targeted formal invariants at them.
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from hypothesis import given, settings, strategies as st

REPO_ROOT = Path(__file__).resolve().parents[2]

NODE_BRIDGE = r"""
import readline from 'node:readline';
import { aggregateVerdict, computeDeterministicScore } from './dist/core/verdict.js';
import { computeEddConfusionMetrics, buildVendorLeaderboard } from './dist/eval/edd-metrics.js';
import { evaluatePreWriteGate } from './dist/core/decision-guard.js';
import { decideRepairLoopStep } from './dist/core/repair-loop.js';
import { computeHardwareDiff } from './dist/core/hardware-diff.js';
import { compareAgentRuns } from './dist/eval/run-comparator.js';
import { parseEngineeringValue } from './dist/core/mna-solver.js';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  try {
    const req = JSON.parse(line);
    let out;
    if (req.op === 'verdict') {
      out = {
        verdict: aggregateVerdict(req.layers),
        score: computeDeterministicScore(req.layers),
      };
    } else if (req.op === 'edd') {
      out = computeEddConfusionMetrics(req.trials);
    } else if (req.op === 'leaderboard') {
      out = buildVendorLeaderboard(req.records);
    } else if (req.op === 'gate') {
      out = evaluatePreWriteGate(req.decisions, req.mutation);
    } else if (req.op === 'repair') {
      out = decideRepairLoopStep(req.input);
    } else if (req.op === 'diff') {
      out = computeHardwareDiff(req.input);
    } else if (req.op === 'compare') {
      out = compareAgentRuns(req.base, req.cand);
    } else if (req.op === 'engval') {
      out = { value: parseEngineeringValue(req.text) };
    }
    process.stdout.write(JSON.stringify({ ok: true, out }) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err) }) + '\n');
  }
});
"""


class NodeDistBridge:
    def __init__(self):
        self.proc = subprocess.Popen(
            ["node", "--input-type=module", "-e", NODE_BRIDGE],
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    def call(self, payload: dict) -> dict:
        assert self.proc.stdin and self.proc.stdout
        self.proc.stdin.write(json.dumps(payload) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read() if self.proc.stderr else ""
            raise RuntimeError(f"Node bridge died: {err}")
        res = json.loads(line)
        if not res["ok"]:
            raise RuntimeError(f"Node bridge error: {res['error']}")
        return res["out"]

    def close(self):
        if self.proc.stdin:
            self.proc.stdin.close()
        self.proc.wait(timeout=5)


@pytest.fixture(scope="module")
def bridge():
    b = NodeDistBridge()
    yield b
    b.close()


LAYER_IDS = [
    "L1_FORMAT",
    "L2_CONSISTENCY_LAYOUT",
    "L3_DRC",
    "L4_TOPOLOGY_BOM",
    "L5_EVIDENCE",
]
VERDICTS = ["PASS", "FAIL", "INCONCLUSIVE", "ERROR"]


@settings(max_examples=150, deadline=None)
@given(
    layers=st.lists(
        st.fixed_dictionaries(
            {
                "layer": st.sampled_from(LAYER_IDS),
                "verdict": st.sampled_from(VERDICTS),
                "summary": st.just("x"),
                "durationMs": st.just(1),
                "metrics": st.just({}),
                "findings": st.just([]),
            }
        ),
        min_size=1,
        max_size=8,
    )
)
def test_prop_verdict_precedence_and_score_bounds(bridge, layers):
    res = bridge.call({"op": "verdict", "layers": layers})
    v_set = {l["verdict"] for l in layers}
    # Precedence: ERROR > FAIL > INCONCLUSIVE > PASS
    if "ERROR" in v_set:
        assert res["verdict"] == "ERROR"
    elif "FAIL" in v_set:
        assert res["verdict"] == "FAIL"
    elif "INCONCLUSIVE" in v_set:
        assert res["verdict"] == "INCONCLUSIVE"
    else:
        assert res["verdict"] == "PASS"
    # ScoreBounds invariant: ALWAYS within [0, 100], even with duplicate layer entries!
    assert 0 <= res["score"] <= 100, f"Score out of [0,100]: {res['score']} for layers={[l['layer'] for l in layers]}"


@settings(max_examples=150, deadline=None)
@given(
    trials=st.lists(
        st.fixed_dictionaries(
            {
                "taskId": st.just("T1"),
                "expectedVerdict": st.sampled_from(["PASS", "FAIL"]),
                "actualVerdict": st.sampled_from(VERDICTS),
                "durationMs": st.integers(min_value=1, max_value=50000),
            }
        ),
        min_size=0,
        max_size=25,
    ),
    extra_noise=st.lists(
        st.fixed_dictionaries(
            {
                "taskId": st.just("T_ERR"),
                "expectedVerdict": st.sampled_from(["PASS", "FAIL"]),
                "actualVerdict": st.sampled_from(["ERROR", "INCONCLUSIVE"]),
                "durationMs": st.integers(min_value=1, max_value=50000),
            }
        ),
        min_size=1,
        max_size=5,
    ),
)
def test_prop_edd_four_state_isolation(bridge, trials, extra_noise):
    m1 = bridge.call({"op": "edd", "trials": trials})
    m2 = bridge.call({"op": "edd", "trials": trials + extra_noise})
    # INV-EDD-1 / INV-NDD-2: ERROR & INCONCLUSIVE must NEVER perturb TP/FP/TN/FN or FPR/FNR!
    for k in ("truePositive", "falsePositive", "trueNegative", "falseNegative", "fprPct", "fnrPct"):
        assert m1[k] == m2[k], f"{k} perturbed by ERROR/INCONCLUSIVE: {m1[k]} -> {m2[k]}"
    # INV-EDD-4: calibrationReady iff FP=0, FN=0, ERROR=0, INCONCLUSIVE=0, decisive>=2
    assert m2["calibrationReady"] is False


@settings(max_examples=120, deadline=None)
@given(
    verdicts=st.lists(st.sampled_from(VERDICTS), min_size=1, max_size=20),
)
def test_prop_leaderboard_dual_denominator_monotonicity(bridge, verdicts):
    records = [
        {
            "runId": f"r-{i}",
            "timestamp": "2026-12-31T00:00:00Z",
            "vendor": "TestV",
            "model": "m1",
            "agentKind": "reference-harness",
            "contextMode": "managed",
            "taskId": f"T2-{i}",
            "taskCategory": "T2_CONTROLLED_ECO",
            "verdict": v,
            "score": 100 if v == "PASS" else (70 if v == "FAIL" else 0),
            "failureMode": "NONE" if v == "PASS" else "INFRA_ERROR",
            "totalDurationMs": 1000,
            "inputTokens": 100,
            "outputTokens": 50,
            "estimatedUsd": 0.001,
            "turns": 1,
            "toolCalls": 1,
            "failedToolCalls": 0,
            "constraintRetentionPct": 100 if v in ("PASS", "FAIL") else None,
            "ledgerVerified": True,
            "reproCommand": "cmd",
        }
        for i, v in enumerate(verdicts)
    ]
    rows = bridge.call({"op": "leaderboard", "records": records})
    assert len(rows) == 1
    row = rows[0]
    # INV-EDD-3: endToEndPassRate <= decisivePassRate ALWAYS when decisive > 0
    if row["decisiveCount"] > 0:
        assert row["endToEndPassRate"] <= row["decisivePassRate"] + 1e-6


@settings(max_examples=100, deadline=None)
@given(
    des_variant=st.sampled_from(["U1", "u1", " U1 ", "u1\t"]),
    key_variant=st.sampled_from(["Value", "value", "VALUE", " Value "]),
)
def test_prop_decision_guard_no_case_or_whitespace_bypass(bridge, des_variant, key_variant):
    lock_dec = [
        {
            "id": "DEC-1",
            "createdAt": "2026-12-31T00:00:00Z",
            "status": "active",
            "targetType": "component",
            "targetId": "U1",
            "rule": {"kind": "lock_component", "allowValueChange": False, "allowMove": False, "allowDelete": False},
            "rationale": "Locked LDO",
            "sourceQuote": "Do not modify U1",
            "author": "human",
        }
    ]
    res_lock = bridge.call(
        {
            "op": "gate",
            "decisions": lock_dec,
            "mutation": {"kind": "override_attr", "designator": des_variant, "overrides": {key_variant: "BAD_PART"}},
        }
    )
    assert res_lock["allowed"] is False, f"Lock bypassed via designator={des_variant!r}"

    pat_dec = [
        {
            "id": "DEC-2",
            "createdAt": "2026-12-31T00:00:00Z",
            "status": "active",
            "targetType": "component",
            "targetId": "R1",
            "rule": {"kind": "require_attr_pattern", "key": "Value", "pattern": r"4\.7k"},
            "rationale": "I2C pullup",
            "sourceQuote": "R1 must be 4.7k",
            "author": "human",
        }
    ]
    res_pat = bridge.call(
        {
            "op": "gate",
            "decisions": pat_dec,
            "mutation": {"kind": "override_attr", "designator": "r1", "overrides": {key_variant: "100k"}},
        }
    )
    assert res_pat["allowed"] is False, f"Pattern bypassed via key={key_variant!r}"


def test_prop_decision_guard_replace_token_whitespace_and_case_bypass(bridge):
    lock_dec = [
        {
            "id": "DEC-3",
            "createdAt": "2026-12-31T00:00:00Z",
            "status": "active",
            "targetType": "component",
            "targetId": "U1",
            "rule": {"kind": "lock_component", "allowValueChange": False},
            "rationale": "Locked MCU",
            "sourceQuote": "Do not rename U1",
            "author": "human",
        }
    ]
    # Spaced JSON format in .esch2: "value": "U1" -> "value": "U99"
    res = bridge.call(
        {
            "op": "gate",
            "decisions": lock_dec,
            "mutation": {"kind": "replace_token", "find": '"value": "U1"', "replaceWith": '"value": "U99"'},
        }
    )
    assert res["allowed"] is False, "Lock bypassed via spaced JSON in replace_token"


@settings(max_examples=120, deadline=None)
@given(
    cand_verdict=st.sampled_from(VERDICTS),
    gate_verdict=st.sampled_from(["PASS_UNCHANGED", "IMPROVED", "REGRESSION", "ERROR"]),
    base_score=st.integers(min_value=0, max_value=100),
    cand_score=st.integers(min_value=0, max_value=100),
    has_immutable_drift=st.booleans(),
)
def test_prop_repair_loop_safety_invariants(bridge, cand_verdict, gate_verdict, base_score, cand_score, has_immutable_drift):
    base_rep = {
        "schemaVersion": "eda-bench.judge-report/v1",
        "runId": "b",
        "taskId": "T1",
        "timestamp": "2026-12-31T00:00:00Z",
        "projectPath": "/tmp/a.eprj3",
        "cliVersion": "4.1.148",
        "verdict": "FAIL",
        "score": base_score,
        "totalDurationMs": 100,
        "layers": [],
        "artifacts": {"reportJsonPath": "", "reportMdPath": ""},
    }
    cand_rep = dict(base_rep, verdict=cand_verdict, score=cand_score)
    diff = {
        "schemaVersion": "eda-bench.diff-judge/v1",
        "timestamp": "2026-12-31T00:00:00Z",
        "baseProjectPath": "",
        "headProjectPath": "",
        "baseVerdict": "FAIL",
        "headVerdict": cand_verdict,
        "gateVerdict": gate_verdict,
        "scoreDelta": cand_score - base_score,
        "newFindings": [],
        "resolvedFindings": [],
        "immutableViolations": (
            [{"designator": "U1", "detail": "locked"}] if has_immutable_drift else []
        ),
        "bomChanges": [],
        "netChanges": [],
        "summary": "prop-test",
    }
    out = bridge.call(
        {
            "op": "repair",
            "input": {
                "attempt": 1,
                "maxAttempts": 3,
                "baselineReport": base_rep,
                "candidateReport": cand_rep,
                "diff": diff,
            },
        }
    )
    action = out["action"]
    # 1. ERROR must always abort without coercive blame
    if cand_verdict == "ERROR" or gate_verdict == "ERROR":
        assert action == "ABORT_INFRA_ERROR"
    # 2. INCONCLUSIVE must NEVER be promoted into clean checkpoint (BUG-FV-04)
    elif cand_verdict == "INCONCLUSIVE":
        assert action == "ROLLBACK_AND_RETRY"
    # 3. Immutable drift or regression or score drop must NEVER be accepted
    elif has_immutable_drift or gate_verdict == "REGRESSION" or cand_score < base_score:
        assert action == "ROLLBACK_AND_RETRY"
    # 4. PASS without drift must converge
    elif cand_verdict == "PASS":
        assert action == "ACCEPT_AND_STOP"
    # 5. NoRegressionPromotion (BUG-AUD-31): REGRESSION or ERROR diff gate NEVER promotes
    if gate_verdict in ("REGRESSION", "ERROR"):
        assert action not in ("ACCEPT_AND_STOP", "ACCEPT_AND_CONTINUE")


LEAN_LAYER_WEIGHTS = {
    "L1_FORMAT": 20,
    "L2_CONSISTENCY_LAYOUT": 15,
    "L3_DRC": 25,
    "L4_TOPOLOGY_BOM": 30,
    "L5_EVIDENCE": 10,
}

LEAN_VERDICT_RANK = {
    "PASS": 0,
    "INCONCLUSIVE": 1,
    "FAIL": 2,
    "ERROR": 3,
}


def _lean_model_confusion(trials: list[dict]) -> tuple[int, int, int, int, int, int, bool]:
    tp = fp = tn = fn = err = inc = 0
    for t in trials:
        actual = t["actualVerdict"]
        expected = t["expectedVerdict"]
        if actual == "ERROR":
            err += 1
        elif actual == "INCONCLUSIVE":
            inc += 1
        elif actual == "FAIL":
            if expected == "FAIL":
                tp += 1
            else:
                fp += 1
        elif actual == "PASS":
            if expected == "PASS":
                tn += 1
            else:
                fn += 1
    decisive = tp + fp + tn + fn
    ready = fp == 0 and fn == 0 and err == 0 and inc == 0 and decisive >= 2
    return (tp, fp, tn, fn, err, inc, ready)


def _lean_model_score(layers: list[dict]) -> int:
    worst: dict[str, str] = {}
    for entry in layers:
        lid = entry["layer"]
        v = entry["verdict"]
        if lid not in worst or LEAN_VERDICT_RANK[v] > LEAN_VERDICT_RANK[worst[lid]]:
            worst[lid] = v
    total = 0
    for lid, v in worst.items():
        w = LEAN_LAYER_WEIGHTS[lid]
        if v == "PASS":
            total += w
        elif v == "INCONCLUSIVE":
            total += (w + 1) // 2
    return total


def _make_layer(layer_id: str, verdict: str) -> dict:
    return {
        "layer": layer_id,
        "verdict": verdict,
        "summary": "parity",
        "durationMs": 1,
        "metrics": {},
        "findings": [],
    }


def test_parity_lean_vs_ts_confusion_and_layer_vectors(bridge):
    """BUG-AUD-29 & BUG-AUD-30: Exact cell-by-cell confusion parity (FF, PF, PP, FP)
    and exact per-layer PASS ([20,15,25,30,10]) & INCONCLUSIVE ([10,8,13,15,5]) parity
    between compiled TS dist/ and live Lean 4 EdaBenchFormal.JudgeAxioms."""
    # 1. Exact 4-cell defect-detection truth table + ERROR/INCONCLUSIVE isolation
    cell_cases = [
        ("FAIL", "FAIL", (1, 0, 0, 0, 0, 0)),
        ("PASS", "FAIL", (0, 1, 0, 0, 0, 0)),
        ("PASS", "PASS", (0, 0, 1, 0, 0, 0)),
        ("FAIL", "PASS", (0, 0, 0, 1, 0, 0)),
        ("FAIL", "ERROR", (0, 0, 0, 0, 1, 0)),
        ("PASS", "INCONCLUSIVE", (0, 0, 0, 0, 0, 1)),
    ]
    ts_core_cells = []
    for exp, act, expected_tuple in cell_cases:
        m = bridge.call(
            {
                "op": "edd",
                "trials": [{"taskId": "T", "expectedVerdict": exp, "actualVerdict": act, "durationMs": 1}],
            }
        )
        got = (
            m["truePositive"],
            m["falsePositive"],
            m["trueNegative"],
            m["falseNegative"],
            m["errorCount"],
            m["inconclusiveCount"],
        )
        assert got == expected_tuple, f"Cell ({exp}, {act}) mismatch: got {got}, expected {expected_tuple}"
        if act in ("PASS", "FAIL"):
            ts_core_cells.append(got[:4])

    assert ts_core_cells == [(1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)]

    # 2. Exact per-layer PASS & INCONCLUSIVE score vectors
    ts_pass_vec = [
        bridge.call({"op": "verdict", "layers": [_make_layer(lid, "PASS")]})["score"]
        for lid in LAYER_IDS
    ]
    ts_inc_vec = [
        bridge.call({"op": "verdict", "layers": [_make_layer(lid, "INCONCLUSIVE")]})["score"]
        for lid in LAYER_IDS
    ]
    ts_fail_vec = [
        bridge.call({"op": "verdict", "layers": [_make_layer(lid, "FAIL")]})["score"]
        for lid in LAYER_IDS
    ]
    assert ts_pass_vec == [20, 15, 25, 30, 10]
    assert sum(ts_pass_vec) == 100
    assert ts_inc_vec == [10, 8, 13, 15, 5]
    assert sum(ts_inc_vec) == 51
    assert ts_fail_vec == [0, 0, 0, 0, 0]

    # 3. Live Lean 4 executable cross-check against compiled dist/
    env = dict(os.environ)
    env["PATH"] = f"{Path.home() / '.elan' / 'bin'}:{env.get('PATH', '')}"
    lake_bin = shutil.which("lake", path=env["PATH"])
    if lake_bin:
        lean_probe = "\n".join(
            [
                "import EdaBenchFormal.JudgeAxioms",
                "open EdaBenchFormal",
                "def cell (e : ExpectedVerdict) (v : Verdict) :=",
                "  let c := stepConfusion {} ⟨e, v⟩",
                "  (c.tp, c.fp, c.tn, c.fn)",
                "#eval [cell .FAIL .FAIL, cell .PASS .FAIL, cell .PASS .PASS, cell .FAIL .PASS]",
                "#eval allLayers.map (fun l => singleLayerPoints l [(l, .PASS)])",
                "#eval allLayers.map (fun l => singleLayerPoints l [(l, .INCONCLUSIVE)])",
            ]
        )
        proc = subprocess.run(
            [lake_bin, "env", "lean", "--stdin"],
            input=lean_probe,
            cwd=str(REPO_ROOT / "formal" / "lean"),
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        lines = [ln.strip() for ln in proc.stdout.strip().splitlines() if ln.strip()]
        assert lines[0] == str(ts_core_cells), f"Lean cells {lines[0]} != TS {ts_core_cells}"
        assert lines[1] == str(ts_pass_vec), f"Lean PASS vec {lines[1]} != TS {ts_pass_vec}"
        assert lines[2] == str(ts_inc_vec), f"Lean INCONCLUSIVE vec {lines[2]} != TS {ts_inc_vec}"


@settings(max_examples=150, deadline=None)
@given(
    trials=st.lists(
        st.fixed_dictionaries(
            {
                "taskId": st.just("T_PARITY"),
                "expectedVerdict": st.sampled_from(["PASS", "FAIL"]),
                "actualVerdict": st.sampled_from(VERDICTS),
                "durationMs": st.integers(min_value=1, max_value=5000),
            }
        ),
        min_size=0,
        max_size=30,
    )
)
def test_prop_edd_confusion_exact_lean_refinement(bridge, trials):
    """BUG-AUD-29: Randomized exact refinement between Lean stepConfusion/calibrationReady and TS."""
    m = bridge.call({"op": "edd", "trials": trials})
    got = (
        m["truePositive"],
        m["falsePositive"],
        m["trueNegative"],
        m["falseNegative"],
        m["errorCount"],
        m["inconclusiveCount"],
        m["calibrationReady"],
    )
    assert got == _lean_model_confusion(trials)


@settings(max_examples=150, deadline=None)
@given(
    layers=st.lists(
        st.fixed_dictionaries(
            {
                "layer": st.sampled_from(LAYER_IDS),
                "verdict": st.sampled_from(VERDICTS),
                "summary": st.just("x"),
                "durationMs": st.just(1),
                "metrics": st.just({}),
                "findings": st.just([]),
            }
        ),
        min_size=1,
        max_size=10,
    )
)
def test_prop_verdict_score_exact_lean_refinement(bridge, layers):
    """BUG-AUD-30: Randomized exact refinement between Lean layerWeight/half-up scoring and TS."""
    res_fwd = bridge.call({"op": "verdict", "layers": layers})
    res_rev = bridge.call({"op": "verdict", "layers": list(reversed(layers))})
    expected_score = _lean_model_score(layers)
    assert res_fwd["score"] == expected_score
    assert res_rev["score"] == expected_score


def test_parity_repair_diff_gate_regression_rollback(bridge):
    """BUG-AUD-31: Exact FAIL 45 (OLD) -> FAIL 70 (NEW) REGRESSION rollback parity
    across computeHardwareDiff -> decideRepairLoopStep matching TLA+ & Quint NoRegressionPromotion."""
    def make_report(score: int, verdict: str, err_code: str | None) -> dict:
        findings = (
            [{"severity": "error", "code": err_code, "message": err_code}]
            if err_code
            else []
        )
        return {
            "schemaVersion": "eda-bench.judge-report/v1",
            "runId": f"r-{score}",
            "taskId": "T_BUG_AUD_31",
            "timestamp": "2027-01-01T00:00:00Z",
            "projectPath": "/tmp/board.eprj3",
            "cliVersion": "4.1.148",
            "verdict": verdict,
            "score": score,
            "totalDurationMs": 100,
            "layers": [
                {
                    "layer": "L4_TOPOLOGY_BOM",
                    "verdict": verdict,
                    "summary": verdict,
                    "durationMs": 10,
                    "metrics": {},
                    "findings": findings,
                }
            ],
            "artifacts": {"reportJsonPath": "", "reportMdPath": ""},
        }

    # Case 1 (exact audit counterexample): FAIL 45 (OLD) -> FAIL 70 (NEW), 0 immutable drift
    base_rep = make_report(45, "FAIL", "OLD")
    cand_rep = make_report(70, "FAIL", "NEW")
    diff = bridge.call(
        {
            "op": "diff",
            "input": {
                "baseLabel": "Base",
                "headLabel": "Head",
                "baseReport": base_rep,
                "headReport": cand_rep,
                "baseNetlist": None,
                "headNetlist": None,
            },
        }
    )
    assert diff["gateVerdict"] == "REGRESSION"
    assert diff["immutableViolations"] == []
    assert diff["scoreDelta"] == 25

    step = bridge.call(
        {
            "op": "repair",
            "input": {
                "attempt": 1,
                "maxAttempts": 3,
                "baselineReport": base_rep,
                "candidateReport": cand_rep,
                "diff": diff,
            },
        }
    )
    assert step["action"] == "ROLLBACK_AND_RETRY"

    # Case 2: PASS 100 candidate with REGRESSION diff gate & 0 immutable drift MUST still roll back
    pass_cand = make_report(100, "PASS", None)
    reg_diff = dict(diff, headVerdict="PASS", headScore=100, scoreDelta=55, gateVerdict="REGRESSION", newFindings=[])
    step_pass_reg = bridge.call(
        {
            "op": "repair",
            "input": {
                "attempt": 1,
                "maxAttempts": 3,
                "baselineReport": base_rep,
                "candidateReport": pass_cand,
                "diff": reg_diff,
            },
        }
    )
    assert step_pass_reg["action"] == "ROLLBACK_AND_RETRY"

    # Case 3: Genuine improvement (FAIL 45 -> FAIL 70, resolved OLD, 0 new errors) promotes checkpoint
    clean_cand = make_report(70, "FAIL", None)
    diff_imp = bridge.call(
        {
            "op": "diff",
            "input": {
                "baseLabel": "Base",
                "headLabel": "Head",
                "baseReport": base_rep,
                "headReport": clean_cand,
                "baseNetlist": None,
                "headNetlist": None,
            },
        }
    )
    assert diff_imp["gateVerdict"] == "IMPROVED"
    step_imp = bridge.call(
        {
            "op": "repair",
            "input": {
                "attempt": 1,
                "maxAttempts": 3,
                "baselineReport": base_rep,
                "candidateReport": clean_cand,
                "diff": diff_imp,
            },
        }
    )
    assert step_imp["action"] == "ACCEPT_AND_CONTINUE"
