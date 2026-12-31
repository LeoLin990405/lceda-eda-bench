"""
Adversarial Property-Based Refinement & Bug Hunter for EDA-Bench dist/ modules.
Spawns a persistent Node.js worker importing real compiled dist/ exports and fires
Hypothesis-generated edge cases + targeted formal invariants at them.
"""
import json
import os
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
