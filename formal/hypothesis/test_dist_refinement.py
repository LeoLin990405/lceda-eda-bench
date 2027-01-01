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
import { evaluateSignOffAgainstFabGate, evaluatePcbaReleaseGate } from './dist/core/signoff-ack.js';
import { computeBatchPcbaCost, optimizeBomForJlcpcb } from './dist/core/bom-optimizer.js';
import { nearestE24Ohm, nextStandardVoltageV, computeI2cPullupTargetOhm, buildDeterministicFixPlan } from './dist/core/fix-planner.js';
import { computeIpc2221ClearanceMm, evaluateAutoBoardRules } from './dist/core/auto-board-rules.js';
import { parseJlcNetlist } from './dist/core/netlist-parser.js';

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
    } else if (req.op === 'signoff_gate') {
      const signOff = evaluateSignOffAgainstFabGate(req.fabGate, req.acks, req.opts);
      const release = evaluatePcbaReleaseGate({
        judgeVerdict: req.judgeVerdict,
        signOff,
        hasGerber: req.hasGerber,
        hasBom: req.hasBom,
        hasPnp: req.hasPnp,
      });
      out = { signOff, release };
    } else if (req.op === 'bom_cost') {
      out = computeBatchPcbaCost(req.input);
    } else if (req.op === 'bom_opt') {
      const netlist = req.netlistJson ? parseJlcNetlist(req.netlistJson) : null;
      out = optimizeBomForJlcpcb({ netlist, catalogParts: req.catalogParts });
    } else if (req.op === 'fix_math') {
      out = {
        e24Nearest: nearestE24Ohm(req.targetOhm, 'nearest'),
        e24Floor: nearestE24Ohm(req.targetOhm, 'floor'),
        e24Ceil: nearestE24Ohm(req.targetOhm, 'ceil'),
        e24Neg: nearestE24Ohm(-Math.abs(req.targetOhm), 'nearest'),
        v1: nextStandardVoltageV(req.v1),
        v2: nextStandardVoltageV(req.v2),
        i2c: computeI2cPullupTargetOhm(req.i2cOpts),
      };
    } else if (req.op === 'fix_plan') {
      out = buildDeterministicFixPlan(req.input);
    } else if (req.op === 'ipc_clearance') {
      out = {
        v1Int: computeIpc2221ClearanceMm(req.v1, 'internal'),
        v1Coat: computeIpc2221ClearanceMm(req.v1, 'external_coated'),
        v1Uncoat: computeIpc2221ClearanceMm(req.v1, 'external_uncoated'),
        v2Int: computeIpc2221ClearanceMm(req.v2, 'internal'),
        v2Coat: computeIpc2221ClearanceMm(req.v2, 'external_coated'),
        v2Uncoat: computeIpc2221ClearanceMm(req.v2, 'external_uncoated'),
        negCoat: computeIpc2221ClearanceMm(-req.v1, 'external_coated'),
      };
    } else if (req.op === 'auto_board_skip') {
      out = evaluateAutoBoardRules(req.input);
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


# --- v1.2 Live Compiled dist/ Refinement Suites (Suites 11-14) ---

PROFILES = ["desktop", "strict", "automotive"]
PROFILE_RANK = {"desktop": 1, "strict": 2, "automotive": 3}
SIGNOFF_IDS = ["SIGNOFF-THERMAL-PAD", "SIGNOFF-PIN1-ORIENTATION", "SIGNOFF-ROUTED-SLOTS"]
BOARD_FPS = [
    "a" * 64,
    "b" * 64,
    "c" * 64,
]


@settings(max_examples=140, deadline=None)
@given(
    raw_gate=st.sampled_from(["PASS", "NEEDS_SIGN_OFF", "FAIL"]),
    has_dnp_leak=st.booleans(),
    req_profile=st.sampled_from(PROFILES),
    req_items=st.lists(st.sampled_from(SIGNOFF_IDS), min_size=0, max_size=3, unique=True),
    board_fp=st.sampled_from(BOARD_FPS),
    ledger_valid=st.booleans(),
    judge_verdict=st.sampled_from(VERDICTS),
    has_gerber=st.booleans(),
    has_bom=st.booleans(),
    has_pnp=st.booleans(),
    acks=st.lists(
        st.fixed_dictionaries(
            {
                "id": st.sampled_from(["ack-1", "ack-2", "ack-3", "ack-4"]),
                "itemId": st.sampled_from(SIGNOFF_IDS),
                "boardFingerprint": st.sampled_from(BOARD_FPS),
                "profile": st.sampled_from(PROFILES),
                "signedBy": st.sampled_from(["Alice", ""]),
                "rationale": st.sampled_from(["Reviewed 3D SMT & stencil", ""]),
                "signedAt": st.just("2027-01-01T00:00:00Z"),
                "revoked": st.booleans(),
            }
        ),
        min_size=0,
        max_size=6,
    ),
)
def test_prop_signoff_release_gate_lean_refinement(
    bridge,
    raw_gate,
    has_dnp_leak,
    req_profile,
    req_items,
    board_fp,
    ledger_valid,
    judge_verdict,
    has_gerber,
    has_bom,
    has_pnp,
    acks,
):
    """Suite 11: Live refinement parity between dist/core/signoff-ack.js and Lean 4 Theorems 12-16."""
    fab_gate = {
        "passed": raw_gate == "PASS" and not has_dnp_leak,
        "gateStatus": raw_gate,
        "profile": req_profile,
        "profileConfig": {
            "profile": req_profile,
            "label": req_profile,
            "capVoltageMultiplier": 1.5,
            "resistorPowerLimitRatio": 0.5,
            "resistorPowerLimitPct": 50,
            "maxJunctionTempC": 105,
            "requireMlccDcBiasSignOff": req_profile != "desktop",
        },
        "jlcFreeProtoEligible": True,
        "inferredCopperLayers": 2,
        "slotHoleCount": 0,
        "dnpDesignators": ["R99"] if has_dnp_leak else [],
        "dnpLeakedInPnp": ["R99"] if has_dnp_leak else [],
        "nonOrthogonalRotations": [],
        "polarizedRotationDrifts": [],
        "checklist": [],
        "humanSignOffItems": [
            {"id": sid, "category": "signoff", "designators": ["U1"], "reason": "check", "requiredAction": "verify"}
            for sid in req_items
        ],
        "findings": [],
        "summary": "fuzz",
    }
    res = bridge.call(
        {
            "op": "signoff_gate",
            "fabGate": fab_gate,
            "acks": acks,
            "opts": {"boardFingerprint": board_fp, "ledgerValid": ledger_valid},
            "judgeVerdict": judge_verdict,
            "hasGerber": has_gerber,
            "hasBom": has_bom,
            "hasPnp": has_pnp,
        }
    )
    so = res["signOff"]
    rel = res["release"]

    # Reference model matching Lean 4 activeAcceptedItems + evaluateEffectiveFabGate
    active: set[str] = set()
    for a in acks:
        if a["revoked"]:
            if a["itemId"] and (not a["boardFingerprint"] or a["boardFingerprint"] == board_fp):
                active.discard(a["itemId"])
        elif (
            a["itemId"]
            and a["signedBy"].strip()
            and a["rationale"].strip()
            and a["boardFingerprint"] == board_fp
            and PROFILE_RANK[a["profile"]] >= PROFILE_RANK[req_profile]
        ):
            active.add(a["itemId"])

    # Theorem 14: No accepted ack may have mismatched boardFingerprint or weaker profile
    for acc in so["acceptedAcks"]:
        assert acc["boardFingerprint"] == board_fp
        assert PROFILE_RANK[acc["profile"]] >= PROFILE_RANK[req_profile]
        assert not acc.get("revoked", False)

    # Theorem 12 & 15: Hard fab FAIL or DNP leak NEVER yields READY
    if raw_gate == "FAIL" or has_dnp_leak:
        assert rel["status"] != "READY"
        assert rel["allowed"] is False
        if ledger_valid:
            assert so["effectiveGateStatus"] == "FAIL"

    # Theorem 16: Invalid ledger or ERROR judge verdict ALWAYS produces BLOCKED_ERROR
    if not ledger_valid or judge_verdict == "ERROR":
        assert rel["status"] == "BLOCKED_ERROR"
        assert rel["allowed"] is False
        if not ledger_valid:
            assert so["effectiveGateStatus"] == "ERROR"

    # Theorem 13: NEEDS_SIGN_OFF with any unsigned item blocks READY
    if ledger_valid and raw_gate == "NEEDS_SIGN_OFF" and not has_dnp_leak:
        all_signed = len(req_items) > 0 and all(sid in active for sid in req_items)
        expected_eff = "PASS" if all_signed else "NEEDS_SIGN_OFF"
        assert so["effectiveGateStatus"] == expected_eff
        if not all_signed:
            assert rel["allowed"] is False
            assert rel["status"] != "READY"

    # Exact READY characterization
    expected_ready = (
        ledger_valid
        and judge_verdict == "PASS"
        and so["effectiveGateStatus"] == "PASS"
        and has_gerber
        and has_bom
        and has_pnp
    )
    assert (rel["status"] == "READY") == expected_ready
    assert rel["allowed"] == expected_ready


@settings(max_examples=120, deadline=None)
@given(
    unit_cost=st.floats(min_value=0.0, max_value=25.0, allow_nan=False, allow_infinity=False),
    ext_parts=st.integers(min_value=0, max_value=15),
    th_parts=st.integers(min_value=0, max_value=8),
    q1=st.integers(min_value=1, max_value=20),
    dq1=st.integers(min_value=5, max_value=40),
    dq2=st.integers(min_value=20, max_value=200),
    hv_cap_v=st.sampled_from([63, 100, 200, 250]),
    prec_tol=st.sampled_from(["0.1%", "0.5%"]),
    ext_price=st.floats(min_value=0.0005, max_value=0.5, allow_nan=False, allow_infinity=False),
)
def test_prop_bom_optimizer_cost_conservation_and_safety(
    bridge, unit_cost, ext_parts, th_parts, q1, dq1, dq2, hv_cap_v, prec_tol, ext_price
):
    """Suite 12: Live dist/core/bom-optimizer.js conservation, amortization, and safety rejections."""
    qs = [q1, q1 + dq1, q1 + dq1 + dq2]
    cost = bridge.call(
        {
            "op": "bom_cost",
            "input": {
                "bomUnitCostUsd": round(unit_cost, 4),
                "extendedUniqueParts": ext_parts,
                "throughHoleUniqueParts": th_parts,
                "quantities": qs,
            },
        }
    )
    tiers = cost["tiers"]
    assert [t["quantity"] for t in tiers] == qs
    for t in tiers:
        assert t["extendedFeederFeeUsd"] == round(ext_parts * 3, 2)
        expected_th = round(3.5 + th_parts * 1.5, 2) if th_parts > 0 else 0
        assert t["thSetupFeeUsd"] == expected_th
        assert t["totalAssemblyDeltaUsd"] == round(t["partsTotalUsd"] + t["extendedFeederFeeUsd"] + t["thSetupFeeUsd"], 2)
    if tiers[0]["setupFeesTotalUsd"] > 0:
        assert tiers[0]["perBoardUsd"] > tiers[1]["perBoardUsd"] > tiers[2]["perBoardUsd"]

    # Adversarial BOM safety check against compiled optimizeBomForJlcpcb
    netlist_obj = {
        "version": "2.0.0",
        "projectId": "hyp-bom",
        "components": {
            "c_unk": {
                "props": {"Designator": "C1", "Value": "100nF", "FootprintName": "C0603", "Supplier Part": "C980001", "JLCPCB Part Class": "Extended Part"},
                "pinInfoMap": {"1": {"number": "1", "name": "1", "net": "VDD"}, "2": {"number": "2", "name": "2", "net": "GND"}},
            },
            "c_hv": {
                "props": {"Designator": "C2", "Value": f"100nF {hv_cap_v}V", "FootprintName": "C0603", "Supplier Part": "C980002", "JLCPCB Part Class": "Extended Part"},
                "pinInfoMap": {"1": {"number": "1", "name": "1", "net": "HV"}, "2": {"number": "2", "name": "2", "net": "GND"}},
            },
            "r_prec": {
                "props": {"Designator": "R1", "Value": f"10kΩ {prec_tol}", "FootprintName": "R0603", "Supplier Part": "C980003", "JLCPCB Part Class": "Extended Part"},
                "pinInfoMap": {"1": {"number": "1", "name": "1", "net": "VDD"}, "2": {"number": "2", "name": "2", "net": "GND"}},
            },
            "r_1206": {
                "props": {"Designator": "R2", "Value": "10kΩ", "FootprintName": "R1206", "Supplier Part": "C980004", "JLCPCB Part Class": "Extended Part"},
                "pinInfoMap": {"1": {"number": "1", "name": "1", "net": "VDD"}, "2": {"number": "2", "name": "2", "net": "GND"}},
            },
            "r_ok": {
                "props": {"Designator": "R3", "Value": "10kΩ", "FootprintName": "R0603", "Supplier Part": "C980005", "JLCPCB Part Class": "Extended Part"},
                "pinInfoMap": {"1": {"number": "1", "name": "1", "net": "VDD"}, "2": {"number": "2", "name": "2", "net": "GND"}},
            },
        },
    }
    catalog_parts = {
        "C980005": {
            "lcscCode": "C980005", "mfr": "EXT-10K", "packageName": "0603", "description": "10k 1% 100mW",
            "stock": 50000, "unitPriceUsd": round(ext_price, 4), "isBasic": False, "isPreferred": False,
            "category": "Resistors", "subcategory": "Chip", "inStock": True, "ratedVoltageV": 75, "ratedPowerMw": 100,
            "source": "embedded-snapshot",
        }
    }
    opt = bridge.call({"op": "bom_opt", "netlistJson": json.dumps(netlist_obj), "catalogParts": catalog_parts})
    sub_from_keys = {s["fromPartKey"] for s in opt["basicSubstitutions"]}
    # Safety invariants: unsafe parts MUST NEVER be substituted!
    assert "C980001" not in sub_from_keys  # unknown cap voltage
    assert "C980002" not in sub_from_keys  # >50V cap
    assert "C980003" not in sub_from_keys  # 0.1%/0.5% precision resistor
    assert "C980004" not in sub_from_keys  # cross-package 1206
    assert "C980005" in sub_from_keys      # safe 0603 10k 1% -> C25804
    assert opt["maxEstimatedSavingsUsd"] >= 0
    assert opt["extendedUniqueAfter"] <= opt["extendedUniqueBefore"]


@settings(max_examples=120, deadline=None)
@given(
    target_ohm=st.floats(min_value=1.0, max_value=9.1e7, allow_nan=False, allow_infinity=False),
    v_a=st.floats(min_value=0.1, max_value=1000.0, allow_nan=False, allow_infinity=False),
    v_b=st.floats(min_value=0.1, max_value=1000.0, allow_nan=False, allow_infinity=False),
    tr_ns=st.floats(min_value=50.0, max_value=1200.0, allow_nan=False, allow_infinity=False),
    cbus_pf=st.floats(min_value=10.0, max_value=400.0, allow_nan=False, allow_infinity=False),
    profile=st.sampled_from(PROFILES),
)
def test_prop_fix_planner_e24_i2c_and_determinism(bridge, target_ohm, v_a, v_b, tr_ns, cbus_pf, profile):
    """Suite 13: Live dist/core/fix-planner.js E24 bounds, voltage monotonicity, I2C window, & order determinism."""
    v1, v2 = (v_a, v_b) if v_a <= v_b else (v_b, v_a)
    m = bridge.call(
        {
            "op": "fix_math",
            "targetOhm": target_ohm,
            "v1": v1,
            "v2": v2,
            "i2cOpts": {"maxRiseTimeNs": tr_ns, "busCapacitancePf": cbus_pf, "vddV": 3.3, "maxSinkCurrentMa": 3.0},
        }
    )
    assert m["e24Neg"] is None
    assert m["e24Floor"] is not None and m["e24Ceil"] is not None and m["e24Nearest"] is not None
    assert m["e24Floor"] <= target_ohm * (1 + 1e-9)
    assert m["e24Ceil"] >= target_ohm * (1 - 1e-9)
    assert m["e24Floor"] <= m["e24Nearest"] <= m["e24Ceil"]

    assert m["v1"] is not None and m["v2"] is not None
    assert m["v1"] >= v1 - 1e-9
    assert m["v2"] >= v2 - 1e-9
    assert m["v1"] <= m["v2"]

    i2c = m["i2c"]
    if i2c["recommendedE24Ohm"] is not None:
        assert i2c["minOhm"] <= i2c["maxOhm"] + 1e-6
        assert i2c["minOhm"] - 1e-2 <= i2c["recommendedE24Ohm"] <= i2c["maxOhm"] + 1e-2
    elif i2c["minOhm"] > i2c["maxOhm"]:
        assert i2c["recommendedE24Ohm"] is None

    # Determinism under reversed finding order + priority sort invariant (P0 <= P1 <= P2)
    findings = [
        {"severity": "warn", "code": "AUTO_DECAP_DISTANCE", "designator": "U1", "net": "VDD_3V3", "measuredMm": 18.0, "message": "decap far"},
        {"severity": "error", "code": "CAP_VOLTAGE_DERATING", "designator": "C1", "message": "Capacitor C1 across 5V rail"},
        {"severity": "info", "code": "BOM_OPT_MIXED_TH_SMT", "location": "J1", "message": "mixed TH"},
        {"severity": "error", "code": "FAB_DNP_IN_PNP", "location": "R99", "message": "DNP leaked: R99"},
    ]
    p_fwd = bridge.call({"op": "fix_plan", "input": {"profile": profile, "findings": findings}})
    p_rev = bridge.call({"op": "fix_plan", "input": {"profile": profile, "findings": list(reversed(findings))}})
    assert p_fwd == p_rev
    prio_rank = {"P0_BLOCKER": 0, "P1_HIGH": 1, "P2_OPTIMIZE": 2}
    ranks = [prio_rank[a["priority"]] for a in p_fwd["actions"]]
    assert ranks == sorted(ranks)


@settings(max_examples=120, deadline=None)
@given(
    v_a=st.floats(min_value=0.0, max_value=2000.0, allow_nan=False, allow_infinity=False),
    v_b=st.floats(min_value=0.0, max_value=2000.0, allow_nan=False, allow_infinity=False),
    profile=st.sampled_from(PROFILES),
)
def test_prop_auto_board_rules_ipc2221_and_skipped_safety(bridge, v_a, v_b, profile):
    """Suite 14: Live dist/core/auto-board-rules.js IPC-2221B monotonicity/layer ordering & SKIPPED safety."""
    v1, v2 = (v_a, v_b) if v_a <= v_b else (v_b, v_a)
    c = bridge.call({"op": "ipc_clearance", "v1": v1, "v2": v2})
    # Monotonicity in voltage for all 3 layer kinds
    assert c["v1Int"] <= c["v2Int"]
    assert c["v1Coat"] <= c["v2Coat"]
    assert c["v1Uncoat"] <= c["v2Uncoat"]
    # Layer ordering: internal <= external_coated <= external_uncoated
    assert c["v1Int"] <= c["v1Coat"] <= c["v1Uncoat"]
    assert c["v2Int"] <= c["v2Coat"] <= c["v2Uncoat"]
    # Sign symmetry
    assert c["negCoat"] == c["v1Coat"]

    # Honest SKIPPED safety whenever PCB or netlist is missing
    skip_res = bridge.call({"op": "auto_board_skip", "input": {"profile": profile, "pcb": None, "netlist": None}})
    assert skip_res["status"] == "SKIPPED"
    assert skip_res["passed"] is True
    assert skip_res["rulesChecked"] == 0
    assert skip_res["findings"] == []
