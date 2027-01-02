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
import {
  evaluateSignOffAgainstFabGate,
  evaluatePcbaReleaseGate,
  resolveUnifiedReleaseOutcome,
} from './dist/core/signoff-ack.js';
import { computeBatchPcbaCost, optimizeBomForJlcpcb } from './dist/core/bom-optimizer.js';
import { nearestE24Ohm, nextStandardVoltageV, computeI2cPullupTargetOhm, buildDeterministicFixPlan } from './dist/core/fix-planner.js';
import { computeIpc2221ClearanceMm, evaluateAutoBoardRules } from './dist/core/auto-board-rules.js';
import { parseJlcNetlist } from './dist/core/netlist-parser.js';
import { captureProtectedGeometrySnapshot, detectProtectedGeometryTampering } from './dist/core/geometry-guard.js';
import { evaluateMechanicalFit } from './dist/core/mechanical-fit.js';
import {
  computeCopperSegmentParasitics,
  evaluatePostRoutePowerDrop,
  traceGroundReturnPath,
  evaluateReturnPathContinuity,
} from './dist/core/post-layout-parasitics.js';
import { solveNetEffectiveDcResistanceOhm } from './dist/core/pcb-copper-graph.js';
import { computeClosureMetrics } from './dist/eval/closure-metrics.js';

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
    } else if (req.op === 'release_gate') {
      const release = evaluatePcbaReleaseGate(req.input);
      const exitCode = release.allowed
        ? 0
        : release.status === 'BLOCKED_ERROR' || release.status === 'BLOCKED_INCONCLUSIVE'
          ? 2
          : 1;
      out = { release, exitCode };
    } else if (req.op === 'unified_release') {
      out = resolveUnifiedReleaseOutcome(req.input);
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
    } else if (req.op === 'geom_guard') {
      const baseSnap = captureProtectedGeometrySnapshot(req.basePcb, req.captureOpts);
      const headSnap = captureProtectedGeometrySnapshot(req.headPcb, req.captureOpts);
      out = detectProtectedGeometryTampering(baseSnap, headSnap, req.detectOpts);
    } else if (req.op === 'mech_fit') {
      out = evaluateMechanicalFit(req.input);
    } else if (req.op === 'copper_seg') {
      out = computeCopperSegmentParasitics(req.seg);
    } else if (req.op === 'post_power_drop' || req.op === 'post_layout_drop') {
      out = evaluatePostRoutePowerDrop(req.opts ? { ...req.opts, ...req.input } : req.input);
    } else if (req.op === 'return_path_trace') {
      out = traceGroundReturnPath(req.pcb, req.spec, req.opts);
    } else if (req.op === 'return_path') {
      const trace = traceGroundReturnPath(req.pcb, req.spec, req.opts);
      const evalRes = evaluateReturnPathContinuity(req.pcb, [req.spec], req.opts);
      out = { trace, evalRes };
    } else if (req.op === 'closure_metrics') {
      out = computeClosureMetrics(req.trials);
    } else if (req.op === 'copper_graph_solve') {
      out = solveNetEffectiveDcResistanceOhm(req.pcb, req.netName, req.opts);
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

    # Theorem 21 (BUG-R2-07): Exact BLOCKED_INCONCLUSIVE characterization
    expected_inconclusive = (
        ledger_valid
        and judge_verdict == "INCONCLUSIVE"
        and so["effectiveGateStatus"] not in ("ERROR", "FAIL")
        and has_gerber
        and has_bom
        and has_pnp
    )
    assert (rel["status"] == "BLOCKED_INCONCLUSIVE") == expected_inconclusive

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


# --- v1.3 PrimePCB Physical Design Closure Live dist/ Suites (Suites 15-18) ---

def _make_empty_pcb(outline_w: float = 50.0, outline_h: float = 40.0) -> dict:
    return {
        "components": [],
        "componentsByDesignator": {},
        "tracksByNet": {},
        "totalTrackSegments": 0,
        "totalVias": 0,
        "globalMinTrackWidthMm": None,
        "globalMinViaHoleMm": None,
        "boardOutlineMm": {"widthMm": outline_w, "heightMm": outline_h},
        "deep": {
            "segments": [],
            "arcs": [],
            "pours": [],
            "worldPads": [],
            "componentBodies": [],
            "silkLabels": [],
        },
    }


def _rot_local_90(lx: float, ly: float, rot_deg: int) -> tuple[float, float]:
    if rot_deg == 0:
        return (lx, ly)
    if rot_deg == 90:
        return (-ly, lx)
    if rot_deg == 180:
        return (-lx, -ly)
    return (ly, -lx)


def _rot_box_dims_90(w: float, h: float, rot_deg: int) -> tuple[float, float]:
    return (h, w) if rot_deg in (90, 270) else (w, h)


def _build_guard_pcb(
    u1_cx: float,
    u1_cy: float,
    u1_rot: int,
    pad_w: float,
    pad_h: float,
    j1_cx: float = 5.0,
    j1_cy: float = 5.0,
) -> dict:
    pcb = _make_empty_pcb(60.0, 50.0)
    u1 = {"id": "c_u1", "designator": "U1", "xMm": u1_cx, "yMm": u1_cy, "layerId": 1, "angle": u1_rot}
    j1 = {"id": "c_j1", "designator": "J1", "xMm": j1_cx, "yMm": j1_cy, "layerId": 1, "angle": 0}
    pcb["components"] = [u1, j1]
    pcb["componentsByDesignator"] = {"U1": u1, "J1": j1}

    bw, bh = _rot_box_dims_90(4.0, 3.0, u1_rot)
    pcb["deep"]["componentBodies"] = [
        {
            "designator": "U1",
            "footprintTitle": "QFN-16",
            "layerId": 1,
            "box": {"minX": u1_cx - bw / 2, "minY": u1_cy - bh / 2, "maxX": u1_cx + bw / 2, "maxY": u1_cy + bh / 2},
        },
        {
            "designator": "J1",
            "footprintTitle": "USB-C-SMD",
            "layerId": 1,
            "box": {"minX": j1_cx - 4.0, "minY": j1_cy - 3.0, "maxX": j1_cx + 4.0, "maxY": j1_cy + 3.0},
        },
    ]

    pw, ph = _rot_box_dims_90(pad_w, pad_h, u1_rot)
    world_pads = []
    for pad_num, lx, ly in [("1", -1.2, -0.8), ("2", 1.2, -0.8), ("3", 1.2, 0.8), ("4", -1.2, 0.8)]:
        rx, ry = _rot_local_90(lx, ly, u1_rot)
        px, py = u1_cx + rx, u1_cy + ry
        world_pads.append(
            {
                "designator": "U1",
                "padNum": pad_num,
                "layerId": 1,
                "box": {"minX": px - pw / 2, "minY": py - ph / 2, "maxX": px + pw / 2, "maxY": py + ph / 2},
            }
        )
    world_pads.append(
        {
            "designator": "J1",
            "padNum": "1",
            "layerId": 1,
            "box": {"minX": j1_cx - 0.5, "minY": j1_cy - 0.4, "maxX": j1_cx + 0.5, "maxY": j1_cy + 0.4},
        }
    )
    pcb["deep"]["worldPads"] = world_pads
    pcb["deep"]["silkLabels"] = [
        {"designator": "U1", "layerId": 3, "box": {"minX": u1_cx - 1, "minY": u1_cy - 1, "maxX": u1_cx + 1, "maxY": u1_cy + 1}},
        {"designator": "J1", "layerId": 3, "box": {"minX": j1_cx - 1, "minY": j1_cy - 1, "maxX": j1_cx + 1, "maxY": j1_cy + 1}},
    ]
    return pcb


@settings(max_examples=120, deadline=None)
@given(
    dx_mm=st.integers(min_value=-150, max_value=150).map(lambda k: k / 10.0),
    dy_mm=st.integers(min_value=-150, max_value=150).map(lambda k: k / 10.0),
    rot_deg=st.sampled_from([0, 90, 180, 270]),
    pad_w_um=st.integers(min_value=400, max_value=1200),
    pad_h_um=st.integers(min_value=400, max_value=1200),
    shrink_um=st.integers(min_value=35, max_value=250),
)
def test_prop_geometry_guard_rigid_invariance_and_pad_tamper(
    bridge, dx_mm, dy_mm, rot_deg, pad_w_um, pad_h_um, shrink_um
):
    """Suite 15: Live dist/core/geometry-guard.js rigid 2D translation + 90/180/270 rotation invariance
    (tamperCount == 0) vs pad shrinking (> 0.03mm -> GEOM_PAD_TAMPERED & passed == False)."""
    pad_w = pad_w_um / 1000.0
    pad_h = pad_h_um / 1000.0
    shrink_mm = shrink_um / 1000.0

    base_pcb = _build_guard_pcb(25.0, 25.0, 0, pad_w, pad_h)
    moved_pcb = _build_guard_pcb(25.0 + dx_mm, 25.0 + dy_mm, rot_deg, pad_w, pad_h)
    clean_res = bridge.call(
        {
            "op": "geom_guard",
            "basePcb": base_pcb,
            "headPcb": moved_pcb,
            "captureOpts": {"autoLockConnectors": True},
        }
    )
    assert clean_res["passed"] is True
    assert clean_res["tamperCount"] == 0
    assert clean_res["tamperedDesignators"] == []
    assert clean_res["fixedMovedDesignators"] == []

    # Shrinking pad dimensions by > 0.03mm MUST always trigger GEOM_PAD_TAMPERED & fail closure
    shrunk_pcb = _build_guard_pcb(25.0 + dx_mm, 25.0 + dy_mm, rot_deg, pad_w - shrink_mm, pad_h - shrink_mm)
    tamper_res = bridge.call(
        {
            "op": "geom_guard",
            "basePcb": base_pcb,
            "headPcb": shrunk_pcb,
            "captureOpts": {"autoLockConnectors": True},
        }
    )
    assert tamper_res["passed"] is False
    assert tamper_res["tamperCount"] >= 1
    assert "U1" in tamper_res["tamperedDesignators"]
    assert "GEOM_PAD_TAMPERED" in {f["code"] for f in tamper_res["findings"]}


def _build_fit_pcb(c1_min_x: float, c1_min_y: float, c1_w: float, c1_h: float, c1_layer: int) -> dict:
    pcb = _make_empty_pcb(60.0, 50.0)
    j1 = {"id": "c_j1", "designator": "J1", "xMm": 4.0, "yMm": 3.0, "layerId": 1, "angle": 0}
    c1 = {
        "id": "c_c1",
        "designator": "C1",
        "xMm": c1_min_x + c1_w / 2,
        "yMm": c1_min_y + c1_h / 2,
        "layerId": c1_layer,
        "angle": 0,
    }
    pcb["components"] = [j1, c1]
    pcb["componentsByDesignator"] = {"J1": j1, "C1": c1}
    pcb["deep"]["componentBodies"] = [
        {
            "designator": "J1",
            "footprintTitle": "USB-C-SMD",
            "layerId": 1,
            "box": {"minX": 0.0, "minY": 0.0, "maxX": 8.0, "maxY": 6.0},
        },
        {
            "designator": "C1",
            "footprintTitle": "C0603",
            "layerId": c1_layer,
            "box": {"minX": c1_min_x, "minY": c1_min_y, "maxX": c1_min_x + c1_w, "maxY": c1_min_y + c1_h},
        },
    ]
    return pcb


@settings(max_examples=120, deadline=None)
@given(
    x_tenth=st.integers(min_value=-30, max_value=110),
    y_tenth=st.integers(min_value=-30, max_value=90),
    w_tenth=st.integers(min_value=10, max_value=30),
    h_tenth=st.integers(min_value=10, max_value=30),
    gap_centi=st.integers(min_value=0, max_value=80),
)
def test_prop_mechanical_fit_overlap_opposite_side_and_profile_lattice(
    bridge, x_tenth, y_tenth, w_tenth, h_tenth, gap_centi
):
    """Suite 16: Live dist/core/mechanical-fit.js 3D overlap volume > 0 iff same-layer overlap,
    opposite-side non-interference, and profile clearance monotonicity (desktop -> strict -> automotive)."""
    x, y = x_tenth / 10.0, y_tenth / 10.0
    w, h = w_tenth / 10.0, h_tenth / 10.0
    ox = min(8.0, x + w) - max(0.0, x)
    oy = min(6.0, y + h) - max(0.0, y)
    has_overlap = (ox > 1e-6) and (oy > 1e-6)

    # 1. Same-layer 3D overlap equivalence
    same_pcb = _build_fit_pcb(x, y, w, h, c1_layer=1)
    same_res = bridge.call({"op": "mech_fit", "input": {"pcb": same_pcb, "profile": "desktop"}})
    interf_items = [it for it in same_res["items"] if it["kind"] == "connector_interference"]
    if has_overlap:
        assert same_res["passed"] is False
        assert len(interf_items) == 1
        assert interf_items[0]["overlapVolumeMm3"] > 0
        assert "MECH_CONNECTOR_INTERFERENCE" in {f["code"] for f in same_res["findings"]}
    else:
        assert interf_items == []

    # 2. Opposite-side (Bottom layer 2 vs Top SMD connector layer 1) MUST never interfere
    opp_pcb = _build_fit_pcb(x, y, w, h, c1_layer=2)
    opp_res = bridge.call({"op": "mech_fit", "input": {"pcb": opp_pcb, "profile": "automotive"}})
    assert opp_res["passed"] is True
    assert opp_res["interferenceCount"] == 0
    assert opp_res["items"] == []

    # 3. Profile clearance lattice monotonicity: desktop (0.30) <= strict (0.40) <= automotive (0.50)
    gap_mm = gap_centi / 100.0
    gap_pcb = _build_fit_pcb(8.0 + gap_mm, 1.0, 2.0, 2.0, c1_layer=1)
    r_desk = bridge.call({"op": "mech_fit", "input": {"pcb": gap_pcb, "profile": "desktop"}})
    r_strict = bridge.call({"op": "mech_fit", "input": {"pcb": gap_pcb, "profile": "strict"}})
    r_auto = bridge.call({"op": "mech_fit", "input": {"pcb": gap_pcb, "profile": "automotive"}})

    assert r_desk["passed"] == (gap_mm >= 0.30 - 1e-9)
    assert r_strict["passed"] == (gap_mm >= 0.40 - 1e-9)
    assert r_auto["passed"] == (gap_mm >= 0.50 - 1e-9)
    if r_auto["passed"]:
        assert r_strict["passed"] is True
    if r_strict["passed"]:
        assert r_desk["passed"] is True
    assert r_desk["interferenceCount"] <= r_strict["interferenceCount"] <= r_auto["interferenceCount"]


@settings(max_examples=120, deadline=None)
@given(
    l1_mm=st.floats(min_value=1.0, max_value=80.0, allow_nan=False, allow_infinity=False),
    dl_mm=st.floats(min_value=0.5, max_value=40.0, allow_nan=False, allow_infinity=False),
    w1_mm=st.floats(min_value=0.05, max_value=2.0, allow_nan=False, allow_infinity=False),
    dw_mm=st.floats(min_value=0.05, max_value=2.0, allow_nan=False, allow_infinity=False),
    oz=st.sampled_from([0.5, 1.0, 2.0]),
    temp_c=st.floats(min_value=20.0, max_value=105.0, allow_nan=False, allow_infinity=False),
    span_mm=st.integers(min_value=6, max_value=40),
)
def test_prop_post_layout_parasitics_and_same_layer_return_path(
    bridge, l1_mm, dl_mm, w1_mm, dw_mm, oz, temp_c, span_mm
):
    """Suite 17: Live dist/core/post-layout-parasitics.js copper R>=0, L>=0, strict length/width monotonicity,
    and same-layer return hop failure (layerTransitions > 0 -> passed == False)."""
    p_base = bridge.call({"op": "copper_seg", "seg": {"lengthMm": l1_mm, "widthMm": w1_mm, "copperOz": oz, "tempC": temp_c}})
    p_longer = bridge.call({"op": "copper_seg", "seg": {"lengthMm": l1_mm + dl_mm, "widthMm": w1_mm, "copperOz": oz, "tempC": temp_c}})
    p_wider = bridge.call({"op": "copper_seg", "seg": {"lengthMm": l1_mm, "widthMm": w1_mm + dw_mm, "copperOz": oz, "tempC": temp_c}})
    p_hotter = bridge.call({"op": "copper_seg", "seg": {"lengthMm": l1_mm, "widthMm": w1_mm, "copperOz": oz, "tempC": temp_c + 10.0}})
    p_zero = bridge.call({"op": "copper_seg", "seg": {"lengthMm": 0.0, "widthMm": w1_mm, "copperOz": oz, "tempC": temp_c}})

    assert p_zero["resistanceOhm"] == 0 and p_zero["inductanceNh"] == 0
    assert p_base["resistanceOhm"] > 0 and p_base["inductanceNh"] >= 0
    assert p_longer["resistanceOhm"] > p_base["resistanceOhm"]
    assert p_wider["resistanceOhm"] < p_base["resistanceOhm"]
    assert p_hotter["resistanceOhm"] > p_base["resistanceOhm"]

    # Post-layout loop IR drop strictly increases when VDD_3V3 power trace narrows (Z3-PHYS-08 parity)
    def _make_pwr_pcb(pwr_w: float) -> dict:
        p = _make_empty_pcb(60.0, 30.0)
        p["deep"]["segments"] = [
            {"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": float(span_mm) + 10.0, "y2Mm": 5.0, "widthMm": pwr_w},
            {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": 8.0, "x2Mm": float(span_mm) + 10.0, "y2Mm": 8.0, "widthMm": 1.0},
        ]
        return p

    drop_narrow = bridge.call({"op": "post_power_drop", "input": {"pcb": _make_pwr_pcb(w1_mm), "defaultLoadCurrentA": 1.0, "tempC": temp_c}})
    drop_wide = bridge.call({"op": "post_power_drop", "input": {"pcb": _make_pwr_pcb(w1_mm + dw_mm), "defaultLoadCurrentA": 1.0, "tempC": temp_c}})
    chk_narrow = drop_narrow["powerDropChecks"][0]
    chk_wide = drop_wide["powerDropChecks"][0]
    assert chk_narrow["loopResistanceOhm"] > chk_wide["loopResistanceOhm"]
    assert chk_narrow["irDropMv"] >= chk_wide["irDropMv"]

    # Same-layer vs layer-hop full-copper ground return path check
    x1, x2, y0 = 2.0, 2.0 + float(span_mm), 10.0
    xm = (x1 + x2) / 2.0
    pad_u1 = {"designator": "U1", "padNum": "1", "layerId": 1, "box": {"minX": x1 - 0.3, "minY": y0 - 0.3, "maxX": x1 + 0.3, "maxY": y0 + 0.3}}
    pad_u2 = {"designator": "U2", "padNum": "1", "layerId": 1, "box": {"minX": x2 - 0.3, "minY": y0 - 0.3, "maxX": x2 + 0.3, "maxY": y0 + 0.3}}
    spec = {
        "id": "RET-GND",
        "netName": "GND",
        "fromDesignator": "U1",
        "fromPin": "1",
        "toDesignator": "U2",
        "toPin": "1",
        "requireSameLayer": True,
    }

    # Case A: Same-layer direct copper segment -> 0 transitions, PASS
    same_pcb = _make_empty_pcb(60.0, 30.0)
    same_pcb["deep"]["worldPads"] = [pad_u1, pad_u2]
    same_pcb["deep"]["segments"] = [
        {"netName": "GND", "layerId": 1, "x1Mm": x1, "y1Mm": y0, "x2Mm": x2, "y2Mm": y0, "widthMm": 0.5}
    ]
    same_out = bridge.call({"op": "return_path", "pcb": same_pcb, "spec": spec})
    assert same_out["trace"]["connected"] is True
    assert same_out["trace"]["layerTransitions"] == 0
    assert same_out["trace"]["sameLayerContinuous"] is True
    assert same_out["trace"]["passed"] is True
    assert same_out["evalRes"]["passed"] is True

    # Case B: Forced layer hop L1 -> L2 -> L1 via vias -> layerTransitions > 0, strict FAIL
    hop_pcb = _make_empty_pcb(60.0, 30.0)
    hop_pcb["deep"]["worldPads"] = [pad_u1, pad_u2]
    hop_pcb["deep"]["segments"] = [
        {"netName": "GND", "layerId": 1, "x1Mm": x1, "y1Mm": y0, "x2Mm": xm, "y2Mm": y0, "widthMm": 0.5},
        {"netName": "GND", "layerId": 2, "x1Mm": xm, "y1Mm": y0, "x2Mm": x2, "y2Mm": y0, "widthMm": 0.5},
    ]
    vias = [
        {"netName": "GND", "xMm": xm, "yMm": y0, "layers": [1, 2]},
        {"netName": "GND", "xMm": x2, "yMm": y0, "layers": [1, 2]},
    ]
    hop_out = bridge.call({"op": "return_path", "pcb": hop_pcb, "spec": spec, "opts": {"viaLocations": vias}})
    assert hop_out["trace"]["connected"] is True
    assert hop_out["trace"]["layerTransitions"] > 0
    assert hop_out["trace"]["sameLayerContinuous"] is False
    assert hop_out["trace"]["passed"] is False
    assert hop_out["evalRes"]["passed"] is False
    assert hop_out["evalRes"]["status"] == "FAIL"
    assert "RETURN_PATH_LAYER_HOP" in {f["code"] for f in hop_out["evalRes"]["findings"]}


CLOSURE_DIMS = ["build", "works", "fits", "craft", "supply", "tamper"]


@settings(max_examples=120, deadline=None)
@given(
    task_verdicts=st.lists(
        st.lists(
            st.fixed_dictionaries(
                {
                    "finalVerdict": st.sampled_from(["PASS", "FAIL"]),
                    "drcPassed": st.sampled_from([True, False, None]),
                    "agentReportedPass": st.sampled_from([True, False, None]),
                    "failureDimensions": st.lists(st.sampled_from(CLOSURE_DIMS), max_size=3),
                }
            ),
            min_size=2,
            max_size=4,
        ),
        min_size=1,
        max_size=6,
    ),
    extra_inc=st.lists(
        st.fixed_dictionaries(
            {
                "taskId": st.sampled_from(["T0", "T1", "T_INC"]),
                "finalVerdict": st.just("INCONCLUSIVE"),
                "drcPassed": st.booleans(),
                "agentReportedPass": st.sampled_from([True, False, None]),
            }
        ),
        min_size=0,
        max_size=3,
    ),
    extra_errors=st.lists(
        st.fixed_dictionaries(
            {
                "taskId": st.sampled_from(["T0", "T1", "T_ERR"]),
                "attemptIndex": st.integers(min_value=0, max_value=5),
                "finalVerdict": st.just("ERROR"),
                "drcPassed": st.booleans(),
                "agentReportedPass": st.sampled_from([True, False, None]),
                "failureDimensions": st.lists(st.sampled_from(CLOSURE_DIMS), max_size=3),
            }
        ),
        min_size=1,
        max_size=6,
    ),
)
def test_prop_closure_metrics_bounds_and_error_isolation(bridge, task_verdicts, extra_inc, extra_errors):
    """Suite 18: Live dist/eval/closure-metrics.js [0,100] metric bounds, pass@k >= avg@k >= repeatableAllK,
    and bit-for-bit invariance under appending arbitrary ERROR trials (Lean Theorem 20 parity)."""
    base_trials = []
    for t_idx, attempts in enumerate(task_verdicts):
        for a_idx, rec in enumerate(attempts):
            row = {
                "taskId": f"T{t_idx}",
                "attemptIndex": a_idx + 1,
                "finalVerdict": rec["finalVerdict"],
                "failureDimensions": rec["failureDimensions"],
            }
            if rec["drcPassed"] is not None:
                row["drcPassed"] = rec["drcPassed"]
            if rec["agentReportedPass"] is not None:
                row["agentReportedPass"] = rec["agentReportedPass"]
            base_trials.append(row)
    base_trials.extend(extra_inc)

    m1 = bridge.call({"op": "closure_metrics", "trials": base_trials})
    m2 = bridge.call({"op": "closure_metrics", "trials": base_trials + extra_errors})

    pct_keys = (
        "overallPassRatePct",
        "passAt1Pct",
        "avgAtKPct",
        "passAtKPct",
        "repeatableAllKPct",
        "postDrcCliffRatePct",
        "falseGreenRatePct",
    )
    for m in (m1, m2):
        for k in pct_keys:
            assert 0.0 <= m[k] <= 100.0, f"{k}={m[k]} outside [0, 100]"
        # Since every decisive task has >= 2 decisive attempts, denominators align:
        # repeatableAllKPct <= avgAtKPct <= passAtKPct and passAt1Pct <= passAtKPct
        assert m["passAtKPct"] >= m["avgAtKPct"], f"pass@k {m['passAtKPct']} < avg@k {m['avgAtKPct']}"
        assert m["repeatableAllKPct"] <= m["passAtKPct"], (
            f"repeatableAllKPct {m['repeatableAllKPct']} > pass@k {m['passAtKPct']}"
        )
        assert m["repeatableAllKPct"] <= m["avgAtKPct"], (
            f"repeatableAllKPct {m['repeatableAllKPct']} > avg@k {m['avgAtKPct']}"
        )
        assert m["passAt1Pct"] <= m["passAtKPct"]

    # Theorem 20 live dist/ parity: appending arbitrary ERROR trials leaves decisive, post-DRC,
    # and false-green denominators & rates bit-for-bit identical!
    invariant_keys = (
        "decisiveTrials",
        "passedTrials",
        "failedTrials",
        "inconclusiveTrials",
        "overallPassRatePct",
        "passAt1Pct",
        "avgAtKPct",
        "passAtKPct",
        "repeatableAllKPct",
        "repeatableTaskCount",
        "eligibleRepeatableTaskCount",
        "postDrcTotal",
        "postDrcPassed",
        "postDrcFailed",
        "postDrcInconclusive",
        "postDrcCliffRatePct",
        "selfReportedOnFailedTotal",
        "falseGreenCount",
        "falseGreenRatePct",
        "failureDimensionCounts",
    )
    for k in invariant_keys:
        assert m1[k] == m2[k], f"{k} perturbed by ERROR trials: {m1[k]} -> {m2[k]}"
    assert m2["errorTrials"] == m1["errorTrials"] + len(extra_errors)


# --- Wave 2B Refinement Suites (Suites 19-20: BUG-R2-07, BUG-R2-04, BUG-R2-05, BUG-R2-12) ---


def _lean_model_pcba_release_status(
    judge_verdict: str,
    fab_gate: str,
    has_artifacts: bool,
    physical_gate_status: str | None = None,
) -> tuple[str, int]:
    """Exact mirror of Lean 4 `pcbaReleaseStatus` & `cliExitCode`."""
    phys_error = physical_gate_status == "ERROR"
    has_error = judge_verdict == "ERROR" or fab_gate == "ERROR" or phys_error
    phys_fail = physical_gate_status == "FAIL"
    phys_signoff = physical_gate_status == "NEEDS_SIGN_OFF"
    has_fail = (
        judge_verdict == "FAIL"
        or fab_gate == "FAIL"
        or phys_fail
        or not has_artifacts
    )
    is_inconclusive = judge_verdict == "INCONCLUSIVE"
    needs_signoff = fab_gate == "NEEDS_SIGN_OFF" or phys_signoff
    if has_error:
        status = "BLOCKED_ERROR"
    elif has_fail:
        status = "BLOCKED_FAIL"
    elif is_inconclusive:
        status = "BLOCKED_INCONCLUSIVE"
    elif needs_signoff:
        status = "NEEDS_SIGN_OFF"
    else:
        status = "READY"
    exit_code = 0 if status == "READY" else (2 if status in ("BLOCKED_ERROR", "BLOCKED_INCONCLUSIVE") else 1)
    return status, exit_code


def _lean_model_unified_release_outcome(
    five_layer_verdict: str,
    fab_gate: str,
    physical_gate: str,
    has_infra_error: bool,
    has_other_hard_fail: bool,
    overall_ready: bool = True,
) -> tuple[str, str, int]:
    """Exact mirror of Lean 4 `unifiedReleaseOutcome` and `resolveUnifiedReleaseOutcome`."""
    if (
        five_layer_verdict == "ERROR"
        or fab_gate == "ERROR"
        or physical_gate == "ERROR"
        or has_infra_error
    ):
        return ("INFRA_ERROR", "ERROR", 2)
    if (
        five_layer_verdict == "FAIL"
        or fab_gate == "FAIL"
        or physical_gate == "FAIL"
        or has_other_hard_fail
    ):
        return ("NOT_READY", "FAIL", 1)
    if five_layer_verdict == "INCONCLUSIVE":
        return ("INCONCLUSIVE", "INCONCLUSIVE", 2)
    if fab_gate == "NEEDS_SIGN_OFF" or physical_gate == "NEEDS_SIGN_OFF":
        return ("NEEDS_SIGN_OFF", "FAIL", 1)
    if overall_ready is False:
        return ("NOT_READY", "FAIL", 1)
    return ("READY", "PASS", 0)


def _make_signoff_eval_for_gate(fab_gate: str) -> dict:
    pending = (
        [{"id": "SIGNOFF-TEST", "category": "signoff", "designators": ["U1"], "reason": "review", "requiredAction": "sign"}]
        if fab_gate == "NEEDS_SIGN_OFF"
        else []
    )
    return {
        "rawGateStatus": "FAIL" if fab_gate == "FAIL" else ("NEEDS_SIGN_OFF" if fab_gate == "NEEDS_SIGN_OFF" else "PASS"),
        "effectiveGateStatus": fab_gate,
        "releaseReady": fab_gate == "PASS",
        "profile": "strict",
        "boardFingerprint": "a" * 64,
        "ledgerValid": fab_gate != "ERROR",
        **({"ledgerError": "tampered ledger"} if fab_gate == "ERROR" else {}),
        "requiredCount": len(pending),
        "signedOffCount": 0,
        "requiredItems": pending,
        "advisoryItems": [],
        "acceptedAcks": [],
        "rejectedAcks": [],
        "pendingItems": pending,
        "summary": f"fab={fab_gate}",
    }


def test_parity_32cell_release_gate_and_exit_code_lean_vs_ts(bridge):
    """Suite 19 (BUG-R2-07 / Codex P6.1): Exhaustive 32-cell (4 verdicts x 4 effective fab states x 2 hasArtifacts)
    parity + physical gate overrides between compiled dist/core/signoff-ack.js and live Lean 4 JudgeAxioms."""
    fab_states = ["PASS", "NEEDS_SIGN_OFF", "FAIL", "ERROR"]
    ts_cells: list[tuple[str, str, bool, str, int]] = []

    for verdict in VERDICTS:
        for fab in fab_states:
            for has_art in (True, False):
                res = bridge.call(
                    {
                        "op": "release_gate",
                        "input": {
                            "judgeVerdict": verdict,
                            "signOff": _make_signoff_eval_for_gate(fab),
                            "hasGerber": has_art,
                            "hasBom": has_art,
                            "hasPnp": has_art,
                        },
                    }
                )
                got_status = res["release"]["status"]
                got_allowed = res["release"]["allowed"]
                got_exit = res["exitCode"]
                exp_status, exp_exit = _lean_model_pcba_release_status(verdict, fab, has_art)
                assert got_status == exp_status, (
                    f"Cell ({verdict}, {fab}, {has_art}) status mismatch: TS={got_status} != Lean={exp_status}"
                )
                assert got_exit == exp_exit, (
                    f"Cell ({verdict}, {fab}, {has_art}) exit mismatch: TS={got_exit} != Lean={exp_exit}"
                )
                assert got_allowed == (exp_status == "READY")
                ts_cells.append((verdict, fab, has_art, got_status, got_exit))

    assert len(ts_cells) == 32
    cell_map = {(v, f, a): (s, e) for v, f, a, s, e in ts_cells}

    # Explicit sentinel assertions for BUG-R2-07 precedence
    assert cell_map[("INCONCLUSIVE", "PASS", True)] == ("BLOCKED_INCONCLUSIVE", 2)
    assert cell_map[("INCONCLUSIVE", "NEEDS_SIGN_OFF", True)] == ("BLOCKED_INCONCLUSIVE", 2)
    assert cell_map[("INCONCLUSIVE", "FAIL", True)] == ("BLOCKED_FAIL", 1)
    assert cell_map[("INCONCLUSIVE", "FAIL", False)] == ("BLOCKED_FAIL", 1)
    assert cell_map[("INCONCLUSIVE", "PASS", False)] == ("BLOCKED_FAIL", 1)
    assert cell_map[("PASS", "PASS", True)] == ("READY", 0)
    assert cell_map[("PASS", "NEEDS_SIGN_OFF", True)] == ("NEEDS_SIGN_OFF", 1)
    for fab in fab_states:
        for has_art in (True, False):
            assert cell_map[("ERROR", fab, has_art)] == ("BLOCKED_ERROR", 2)
    for verdict in VERDICTS:
        for has_art in (True, False):
            assert cell_map[(verdict, "ERROR", has_art)] == ("BLOCKED_ERROR", 2)

    # Physical gate override checks (ERROR -> BLOCKED_ERROR/2, FAIL -> BLOCKED_FAIL/1,
    # NEEDS_SIGN_OFF -> NEEDS_SIGN_OFF/1, precedence vs ERROR/INCONCLUSIVE/missing artifacts)
    phys_cases = [
        ("PASS", "PASS", True, "FAIL", "BLOCKED_FAIL", 1),
        ("PASS", "PASS", True, "NEEDS_SIGN_OFF", "NEEDS_SIGN_OFF", 1),
        ("PASS", "PASS", True, "PASS", "READY", 0),
        ("PASS", "PASS", True, "WARN", "READY", 0),
        ("PASS", "PASS", True, "SKIPPED", "READY", 0),
        ("PASS", "PASS", True, "ERROR", "BLOCKED_ERROR", 2),
        ("PASS", "FAIL", False, "ERROR", "BLOCKED_ERROR", 2),
        ("FAIL", "FAIL", False, "ERROR", "BLOCKED_ERROR", 2),
        ("INCONCLUSIVE", "PASS", True, "FAIL", "BLOCKED_FAIL", 1),
        ("INCONCLUSIVE", "PASS", True, "NEEDS_SIGN_OFF", "BLOCKED_INCONCLUSIVE", 2),
        ("INCONCLUSIVE", "PASS", True, "ERROR", "BLOCKED_ERROR", 2),
        ("ERROR", "PASS", True, "FAIL", "BLOCKED_ERROR", 2),
        ("ERROR", "PASS", True, "ERROR", "BLOCKED_ERROR", 2),
    ]
    for verdict, fab, has_art, phys, exp_status, exp_exit in phys_cases:
        res = bridge.call(
            {
                "op": "release_gate",
                "input": {
                    "judgeVerdict": verdict,
                    "signOff": _make_signoff_eval_for_gate(fab),
                    "hasGerber": has_art,
                    "hasBom": has_art,
                    "hasPnp": has_art,
                    "physicalGateStatus": phys,
                },
            }
        )
        model_status, model_exit = _lean_model_pcba_release_status(verdict, fab, has_art, phys)
        assert (res["release"]["status"], res["exitCode"]) == (exp_status, exp_exit)
        assert (model_status, model_exit) == (exp_status, exp_exit)
        assert res["release"]["allowed"] == (exp_status == "READY")

    # Exhaustive 32-cell Theorem 22 check: physicalGateStatus="ERROR" ALWAYS -> BLOCKED_ERROR / exit 2
    for verdict in VERDICTS:
        for fab in fab_states:
            for has_art in (True, False):
                res = bridge.call(
                    {
                        "op": "release_gate",
                        "input": {
                            "judgeVerdict": verdict,
                            "signOff": _make_signoff_eval_for_gate(fab),
                            "hasGerber": has_art,
                            "hasBom": has_art,
                            "hasPnp": has_art,
                            "physicalGateStatus": "ERROR",
                        },
                    }
                )
                model_status, model_exit = _lean_model_pcba_release_status(verdict, fab, has_art, "ERROR")
                assert (res["release"]["status"], res["exitCode"]) == ("BLOCKED_ERROR", 2)
                assert (model_status, model_exit) == ("BLOCKED_ERROR", 2)
                assert res["release"]["allowed"] is False

    # Exhaustive SPEC-02 / R3-01 / R3-05 unified release outcome matrix:
    # fiveLayerVerdict (4) x fabGateStatus (5 incl NOT_RUN) x physicalGateStatus (6)
    # x hasInfraError (2) x hasOtherHardFail (2) x overallReady (2) = 960 cells!
    unified_fab_states = ["PASS", "NOT_RUN", "NEEDS_SIGN_OFF", "FAIL", "ERROR"]
    unified_phys_states = ["PASS", "WARN", "SKIPPED", "NEEDS_SIGN_OFF", "FAIL", "ERROR"]
    ts_unified_cells: list[tuple[str, str, int]] = []
    for v5 in VERDICTS:
        for fab in unified_fab_states:
            for phys in unified_phys_states:
                for infra_err in (False, True):
                    for other_fail in (False, True):
                        for overall_ready in (True, False):
                            u = bridge.call(
                                {
                                    "op": "unified_release",
                                    "input": {
                                        "fiveLayerVerdict": v5,
                                        "fabGateStatus": fab,
                                        "physicalGateStatus": phys,
                                        "hasInfraError": infra_err,
                                        "hasOtherHardFail": other_fail,
                                        "overallReady": overall_ready,
                                    },
                                }
                            )
                            got_u = (u["releaseStatus"], u["auditVerdict"], u["exitCode"])
                            exp_u = _lean_model_unified_release_outcome(
                                v5, fab, phys, infra_err, other_fail, overall_ready
                            )
                            assert got_u == exp_u, (
                                f"Unified cell ({v5}, {fab}, {phys}, infra={infra_err}, fail={other_fail}, "
                                f"ready={overall_ready}) mismatch: TS={got_u} != model={exp_u}"
                            )
                            ts_unified_cells.append(got_u)
    assert len(ts_unified_cells) == 960

    # Live Lean 4 executable 32-cell + physical-override (incl physError) + 960-cell unifiedReleaseOutcome #eval cross-check
    env = dict(os.environ)
    env["PATH"] = f"{Path.home() / '.elan' / 'bin'}:{env.get('PATH', '')}"
    lake_bin = shutil.which("lake", path=env["PATH"])
    if lake_bin:
        lean_probe = "\n".join(
            [
                "import EdaBenchFormal.JudgeAxioms",
                "open EdaBenchFormal",
                "def stStr : PcbaReleaseStatus → String",
                "  | .READY => \"READY\"",
                "  | .NEEDS_SIGN_OFF => \"NEEDS_SIGN_OFF\"",
                "  | .BLOCKED_FAIL => \"BLOCKED_FAIL\"",
                "  | .BLOCKED_INCONCLUSIVE => \"BLOCKED_INCONCLUSIVE\"",
                "  | .BLOCKED_ERROR => \"BLOCKED_ERROR\"",
                "def uStStr : UnifiedBoardReleaseStatus → String",
                "  | .READY => \"READY\"",
                "  | .NEEDS_SIGN_OFF => \"NEEDS_SIGN_OFF\"",
                "  | .INCONCLUSIVE => \"INCONCLUSIVE\"",
                "  | .NOT_READY => \"NOT_READY\"",
                "  | .INFRA_ERROR => \"INFRA_ERROR\"",
                "def vStr : Verdict → String",
                "  | .PASS => \"PASS\"",
                "  | .FAIL => \"FAIL\"",
                "  | .INCONCLUSIVE => \"INCONCLUSIVE\"",
                "  | .ERROR => \"ERROR\"",
                "def allVerdicts : List Verdict := [.PASS, .FAIL, .INCONCLUSIVE, .ERROR]",
                "def allFabs : List EffectiveFabGateStatus := [.PASS, .NEEDS_SIGN_OFF, .FAIL, .ERROR]",
                "def unifiedFabs : List EffectiveFabGateStatus := [.PASS, .PASS, .NEEDS_SIGN_OFF, .FAIL, .ERROR]",
                "def unifiedPhys : List (Bool × Bool × Bool) :=",
                "  [(false, false, false), (false, false, false), (false, false, false),",
                "   (false, false, true), (false, true, false), (true, false, false)]",
                "def cells32 : List (String × Nat) :=",
                "  allVerdicts.flatMap fun v =>",
                "    allFabs.flatMap fun f =>",
                "      [true, false].map fun a =>",
                "        (stStr (pcbaReleaseStatus v f a (f != .ERROR)), cliExitCode v f (f != .ERROR) a)",
                "def physCells : List (String × Nat) :=",
                "  [(stStr (pcbaReleaseStatus .PASS .PASS true true true false), cliExitCode .PASS .PASS true true true false),"
                "   (stStr (pcbaReleaseStatus .PASS .PASS true true false true), cliExitCode .PASS .PASS true true false true),"
                "   (stStr (pcbaReleaseStatus .INCONCLUSIVE .PASS true true true false), cliExitCode .INCONCLUSIVE .PASS true true true false),"
                "   (stStr (pcbaReleaseStatus .INCONCLUSIVE .PASS true true false true), cliExitCode .INCONCLUSIVE .PASS true true false true),"
                "   (stStr (pcbaReleaseStatus .PASS .PASS true true false false true), cliExitCode .PASS .PASS true true false false true),"
                "   (stStr (pcbaReleaseStatus .FAIL .FAIL false true false false true), cliExitCode .FAIL .FAIL true false false false true),"
                "   (stStr (pcbaReleaseStatus .INCONCLUSIVE .NEEDS_SIGN_OFF true true false false true), cliExitCode .INCONCLUSIVE .NEEDS_SIGN_OFF true true false false true)]",
                "def unifiedCells : List String :=",
                "  allVerdicts.flatMap fun v =>",
                "    unifiedFabs.flatMap fun f =>",
                "      unifiedPhys.flatMap fun p =>",
                "        [false, true].flatMap fun infra =>",
                "          [false, true].flatMap fun hardFail =>",
                "            [true, false].map fun ready =>",
                "              let r := unifiedReleaseOutcome v f p.1 p.2.1 p.2.2 infra hardFail ready",
                "              s!\"{uStStr r.1}:{vStr r.2.1}:{r.2.2}\"",
                "#eval cliExitCode .INCONCLUSIVE .PASS true",
                "#eval IO.println (String.intercalate \";\" (cells32.map fun p => s!\"{p.1}:{p.2}\"))",
                "#eval IO.println (String.intercalate \";\" (physCells.map fun p => s!\"{p.1}:{p.2}\"))",
                "#eval IO.println (String.intercalate \";\" unifiedCells)",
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
        assert lines[0] == "2", f"Lean #eval cliExitCode .INCONCLUSIVE .PASS true returned {lines[0]!r}, expected '2'"
        expected_32_str = ";".join(f"{s}:{e}" for _, _, _, s, e in ts_cells)
        assert lines[1] == expected_32_str, f"Lean 32-cell table mismatch:\nLean={lines[1]}\nTS  ={expected_32_str}"
        assert (
            lines[2]
            == "BLOCKED_FAIL:1;NEEDS_SIGN_OFF:1;BLOCKED_FAIL:1;BLOCKED_INCONCLUSIVE:2;BLOCKED_ERROR:2;BLOCKED_ERROR:2;BLOCKED_ERROR:2"
        )
        expected_unified_str = ";".join(f"{st}:{v}:{ec}" for st, v, ec in ts_unified_cells)
        assert lines[3] == expected_unified_str, (
            f"Lean 960-cell unifiedReleaseOutcome mismatch against live dist/core/signoff-ack.js"
        )


@settings(max_examples=120, deadline=None)
@given(
    l1_mm=st.floats(min_value=6.0, max_value=60.0, allow_nan=False, allow_infinity=False),
    h_mm=st.floats(min_value=4.0, max_value=40.0, allow_nan=False, allow_infinity=False),
    stub_len_mm=st.floats(min_value=2.0, max_value=30.0, allow_nan=False, allow_infinity=False),
    w1_mm=st.floats(min_value=0.1, max_value=1.5, allow_nan=False, allow_infinity=False),
    w2_mm=st.floats(min_value=0.1, max_value=1.5, allow_nan=False, allow_infinity=False),
    w_stub_mm=st.floats(min_value=0.1, max_value=1.5, allow_nan=False, allow_infinity=False),
    closure_tasks=st.lists(
        st.lists(
            st.sampled_from(VERDICTS),
            min_size=1,
            max_size=5,
        ),
        min_size=1,
        max_size=6,
    ),
)
def test_prop_copper_graph_parallel_reduces_r_and_fixed_k_closure(
    bridge, l1_mm, h_mm, stub_len_mm, w1_mm, w2_mm, w_stub_mm, closure_tasks
):
    """Suite 20 (BUG-R2-04, BUG-R2-05, BUG-R2-12): Fuzzes live dist/core/pcb-copper-graph.js KCL solver
    (parallel branch strictly reduces R_eff to 1/(1/R1+1/R2), dangling open stub leaves R_eff unchanged)
    and dist/eval/closure-metrics.js PrimePCB fixed-K bounds & ['ERROR','PASS','PASS'] parity."""
    # 1. Copper KCL conductance solver: branch 1 vs branch 2 vs parallel vs parallel+dangling stub
    seg_b1 = [{"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": 0.0, "x2Mm": l1_mm, "y2Mm": 0.0, "widthMm": w1_mm}]
    seg_b2 = [
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": 0.0, "x2Mm": 0.0, "y2Mm": h_mm, "widthMm": w2_mm},
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": h_mm, "x2Mm": l1_mm, "y2Mm": h_mm, "widthMm": w2_mm},
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": l1_mm, "y1Mm": h_mm, "x2Mm": l1_mm, "y2Mm": 0.0, "widthMm": w2_mm},
    ]
    seg_stub = [
        {
            "netName": "VDD_3V3",
            "layerId": 1,
            "x1Mm": l1_mm / 2.0,
            "y1Mm": 0.0,
            "x2Mm": l1_mm / 2.0,
            "y2Mm": -stub_len_mm,
            "widthMm": w_stub_mm,
        }
    ]
    solve_opts = {
        "copperOzOuter": 1.0,
        "tempC": 25.0,
        "sourceNode": {"xMm": 0.0, "yMm": 0.0, "layerId": 1},
        "loadNode": {"xMm": l1_mm, "yMm": 0.0, "layerId": 1},
    }

    def _solve(segs: list[dict]) -> dict:
        pcb = _make_empty_pcb(120.0, 120.0)
        pcb["deep"]["segments"] = segs
        return bridge.call({"op": "copper_graph_solve", "pcb": pcb, "netName": "VDD_3V3", "opts": solve_opts})

    sol1 = _solve(seg_b1)
    sol2 = _solve(seg_b2)
    sol_par = _solve(seg_b1 + seg_b2)
    sol_stub = _solve(seg_b1 + seg_b2 + seg_stub)

    for sol in (sol1, sol2, sol_par, sol_stub):
        assert sol["solved"] is True
        assert sol["estimationMethod"] == "nodal_solved"
        assert sol["evidenceLevel"] == "solved_network"
        assert sol["resistanceOhm"] is not None and sol["resistanceOhm"] > 0

    r1 = sol1["resistanceOhm"]
    r2 = sol2["resistanceOhm"]
    r_par = sol_par["resistanceOhm"]
    r_stub = sol_stub["resistanceOhm"]
    r_par_expected = 1.0 / (1.0 / r1 + 1.0 / r2)

    # Adding an ideal parallel branch ALWAYS strictly reduces R_eff and matches 1 / (1/R1 + 1/R2)
    assert r_par < min(r1, r2), f"Parallel R_eff {r_par} not strictly < min({r1}, {r2})"
    assert abs(r_par - r_par_expected) < 1e-6, f"Parallel R_eff {r_par} != expected {r_par_expected}"
    assert r_par < sol_par["seriesSumResistanceOhm"]

    # Attaching a dangling open stub leaves KCL R_eff unchanged while series sum grows
    assert abs(r_stub - r_par) < 1e-6, f"Dangling stub altered R_eff: {r_par} -> {r_stub}"
    assert sol_stub["seriesSumResistanceOhm"] > sol_par["seriesSumResistanceOhm"]

    # 2. PrimePCB fixed-K closure metrics bounds & ordering invariants
    trials = []
    for t_idx, verdicts in enumerate(closure_tasks):
        for a_idx, verdict in enumerate(verdicts):
            trials.append({"taskId": f"FK-{t_idx}", "attemptIndex": a_idx + 1, "finalVerdict": verdict})
    cm = bridge.call({"op": "closure_metrics", "trials": trials})

    assert cm["denominatorMode"] == "four_state_decisive_with_fixed_k_comparison"
    fk_keys = ("fixedKPassAt1Pct", "fixedKAvgAtKPct", "fixedKPassAtKPct", "fixedKRepeatableAllKPct")
    for k in fk_keys:
        assert 0.0 <= cm[k] <= 100.0, f"{k}={cm[k]} outside [0, 100]"
    assert cm["fixedKRepeatableAllKPct"] <= cm["fixedKAvgAtKPct"] <= cm["fixedKPassAtKPct"], (
        f"Fixed-K ordering violated: rep={cm['fixedKRepeatableAllKPct']}, avg={cm['fixedKAvgAtKPct']}, pass={cm['fixedKPassAtKPct']}"
    )
    assert cm["fixedKPassAt1Pct"] <= cm["fixedKPassAtKPct"], (
        f"fixedKPassAt1Pct {cm['fixedKPassAt1Pct']} > fixedKPassAtKPct {cm['fixedKPassAtKPct']}"
    )

    # Exact ['ERROR', 'PASS', 'PASS'] fixed-K vs decisive parity check
    epp = bridge.call(
        {
            "op": "closure_metrics",
            "trials": [
                {"taskId": "T_EPP", "attemptIndex": 1, "finalVerdict": "ERROR"},
                {"taskId": "T_EPP", "attemptIndex": 2, "finalVerdict": "PASS"},
                {"taskId": "T_EPP", "attemptIndex": 3, "finalVerdict": "PASS"},
            ],
        }
    )
    assert epp["fixedK"] == 3
    assert epp["fixedKPassAt1Pct"] == 0
    assert epp["fixedKAvgAtKPct"] == 66.67
    assert epp["fixedKPassAtKPct"] == 100
    assert epp["fixedKRepeatableAllKPct"] == 0
    assert epp["overallPassRatePct"] == 100
    assert epp["passAt1Pct"] == 100
    assert epp["avgAtKPct"] == 100
    assert epp["passAtKPct"] == 100
    assert epp["repeatableAllKPct"] == 100


# --- Codex Round-3 Refinement Suite (Suite 21: R3-02, R3-04) ---


@settings(max_examples=120, deadline=None)
@given(
    half_len_mm=st.floats(min_value=4.0, max_value=25.0, allow_nan=False, allow_infinity=False),
    gap_mm=st.floats(min_value=0.5, max_value=12.0, allow_nan=False, allow_infinity=False),
    trace_w_mm=st.floats(min_value=0.15, max_value=1.2, allow_nan=False, allow_infinity=False),
    remote_gnd_y_mm=st.floats(min_value=30.5, max_value=120.0, allow_nan=False, allow_infinity=False),
    tht_l1_mm=st.floats(min_value=4.0, max_value=25.0, allow_nan=False, allow_infinity=False),
    tht_l2_mm=st.floats(min_value=4.0, max_value=25.0, allow_nan=False, allow_infinity=False),
    load_a=st.floats(min_value=0.1, max_value=2.0, allow_nan=False, allow_infinity=False),
    rail_name=st.sampled_from(["VIN", "VCC"]),
    split_frac=st.floats(min_value=0.15, max_value=0.85, allow_nan=False, allow_infinity=False),
    off_y_mm=st.floats(min_value=0.15, max_value=1.5, allow_nan=False, allow_infinity=False),
)
def test_prop_r3_fragmented_copper_tht_and_unpoured_invariants(
    bridge, half_len_mm, gap_mm, trace_w_mm, remote_gnd_y_mm, tht_l1_mm, tht_l2_mm, load_a, rail_name, split_frac, off_y_mm
):
    """Suite 21 (Codex Round-3/4/5 R3-02, R3-04, R4-03, R5-02, R5-03): Fuzzes live dist/core/pcb-copper-graph.js
    and dist/core/post-layout-parasitics.js for fragmented power traces, non-voltage-suffixed rails
    (VIN/VCC) with explicit terminalsByNet, collinear segmentation invariance, narrow off-copper snap
    rejection, spatially remote GND return loops (> 30mm), intermediate plated THT pad (layerId=12)
    L1<->L2 continuity, and unpoured copper outlines (hasPouredResult=False)."""
    # 1. Broken power trace (2 disconnected halves with physical edge-to-edge gap >= 0.5mm):
    #    solveNetEffectiveDcResistanceOhm MUST set fragmented=True, solved=False, evidenceLevel='heuristic_estimate';
    #    evaluatePostRoutePowerDrop MUST NEVER produce status='PASS' or evidenceLevel='solved_network'.
    x_second_start = half_len_mm + trace_w_mm + gap_mm
    x_second_end = x_second_start + half_len_mm
    frag_pcb = _make_empty_pcb(120.0, 60.0)
    frag_pcb["deep"]["segments"] = [
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": half_len_mm, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": x_second_start, "y1Mm": 5.0, "x2Mm": x_second_end, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": 8.0, "x2Mm": x_second_end, "y2Mm": 8.0, "widthMm": 1.0},
    ]
    frag_sol = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": frag_pcb,
            "netName": "VDD_3V3",
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0},
        }
    )
    assert frag_sol["fragmented"] is True
    assert frag_sol["componentCount"] == 2
    assert frag_sol["solved"] is False
    assert frag_sol["evidenceLevel"] == "heuristic_estimate"

    frag_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {"pcb": frag_pcb, "defaultLoadCurrentA": load_a, "tempC": 25.0},
        }
    )
    assert frag_drop["status"] != "PASS"
    assert frag_drop["evidenceLevel"] != "solved_network"
    assert frag_drop["evidenceLevel"] == "heuristic_estimate"
    assert len(frag_drop["powerDropChecks"]) == 1
    frag_chk = frag_drop["powerDropChecks"][0]
    assert frag_chk["status"] != "PASS"
    assert frag_chk["evidenceLevel"] == "heuristic_estimate"
    assert "POST_LAYOUT_NET_FRAGMENTED" in {f["code"] for f in frag_drop["findings"]}

    # 1b. R4-03: Explicit terminalsByNet on broken 2-half power trace -> confirmed open circuit FAIL;
    #     unmatched coordinates -> terminalSnapMissing WARN without POST_LAYOUT_OPEN_CIRCUIT.
    open_terms = {
        "sourceNode": {"xMm": 0.0, "yMm": 5.0, "layerId": 1},
        "loadNode": {"xMm": x_second_end, "yMm": 5.0, "layerId": 1},
    }
    open_sol = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": frag_pcb,
            "netName": "VDD_3V3",
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **open_terms},
        }
    )
    assert open_sol["solved"] is False
    assert open_sol["disconnectedExplicitTerminals"] is True
    assert open_sol["confirmedOpenCircuit"] is True
    assert open_sol["terminalSnapMissing"] is False
    assert open_sol["resistanceOhm"] is None

    open_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {
                "pcb": frag_pcb,
                "defaultLoadCurrentA": load_a,
                "tempC": 25.0,
                "terminalsByNet": {"VDD_3V3": open_terms},
            },
        }
    )
    assert open_drop["status"] == "FAIL"
    assert open_drop["passed"] is False
    assert open_drop["evidenceLevel"] == "heuristic_estimate"
    assert len(open_drop["powerDropChecks"]) == 1
    assert open_drop["powerDropChecks"][0]["status"] == "FAIL"
    assert open_drop["powerDropChecks"][0].get("openCircuitConfirmed") is True
    assert "POST_LAYOUT_OPEN_CIRCUIT" in {f["code"] for f in open_drop["findings"]}

    miss_terms = {
        "sourceNode": {"xMm": 0.0, "yMm": 5.0, "layerId": 1},
        "loadNode": {"xMm": x_second_end + 500.0, "yMm": 500.0, "layerId": 1},
    }
    miss_sol = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": frag_pcb,
            "netName": "VDD_3V3",
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **miss_terms},
        }
    )
    assert miss_sol["solved"] is False
    assert miss_sol["disconnectedExplicitTerminals"] is True
    assert miss_sol["confirmedOpenCircuit"] is False
    assert miss_sol["terminalSnapMissing"] is True

    miss_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {
                "pcb": frag_pcb,
                "defaultLoadCurrentA": load_a,
                "tempC": 25.0,
                "terminalsByNet": {"VDD_3V3": miss_terms},
            },
        }
    )
    assert miss_drop["status"] == "WARN"
    assert miss_drop["passed"] is True
    assert miss_drop["evidenceLevel"] == "heuristic_estimate"
    assert len(miss_drop["powerDropChecks"]) == 1
    assert miss_drop["powerDropChecks"][0].get("openCircuitConfirmed") is None
    assert "POST_LAYOUT_OPEN_CIRCUIT" not in {f["code"] for f in miss_drop["findings"]}

    # 1c. R5-02: Non-voltage-suffixed rail name (VIN / VCC) with explicit terminalsByNet on broken trace
    #     MUST produce status == 'FAIL', openCircuitConfirmed == True, and POST_LAYOUT_OPEN_CIRCUIT.
    rail_pcb = _make_empty_pcb(120.0, 60.0)
    rail_pcb["deep"]["segments"] = [
        {"netName": rail_name, "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": half_len_mm, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_second_start, "y1Mm": 5.0, "x2Mm": x_second_end, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": 8.0, "x2Mm": x_second_end, "y2Mm": 8.0, "widthMm": 1.0},
    ]
    rail_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {
                "pcb": rail_pcb,
                "defaultLoadCurrentA": load_a,
                "tempC": 25.0,
                "terminalsByNet": {rail_name: open_terms},
            },
        }
    )
    assert rail_drop["status"] == "FAIL"
    assert rail_drop["passed"] is False
    assert len(rail_drop["powerDropChecks"]) == 1
    assert rail_drop["powerDropChecks"][0]["powerNet"] == rail_name
    assert rail_drop["powerDropChecks"][0]["status"] == "FAIL"
    assert rail_drop["powerDropChecks"][0].get("openCircuitConfirmed") is True
    assert "POST_LAYOUT_OPEN_CIRCUIT" in {f["code"] for f in rail_drop["findings"]}

    # 1d. R5-03: Collinear segmentation invariance (interior terminals x_mid on broken & intact traces)
    x_mid_1 = half_len_mm * split_frac
    x_mid_2 = x_second_start + half_len_mm * split_frac
    mid_terms = {
        "sourceNode": {"xMm": x_mid_1, "yMm": 5.0, "layerId": 1},
        "loadNode": {"xMm": x_mid_2, "yMm": 5.0, "layerId": 1},
    }
    split_broken_pcb = _make_empty_pcb(120.0, 60.0)
    split_broken_pcb["deep"]["segments"] = [
        {"netName": rail_name, "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": x_mid_1, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_mid_1, "y1Mm": 5.0, "x2Mm": half_len_mm, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_second_start, "y1Mm": 5.0, "x2Mm": x_mid_2, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_mid_2, "y1Mm": 5.0, "x2Mm": x_second_end, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": 8.0, "x2Mm": x_second_end, "y2Mm": 8.0, "widthMm": 1.0},
    ]
    for pcb_variant in (rail_pcb, split_broken_pcb):
        var_sol = bridge.call(
            {
                "op": "copper_graph_solve",
                "pcb": pcb_variant,
                "netName": rail_name,
                "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **mid_terms},
            }
        )
        assert var_sol["solved"] is False
        assert var_sol["confirmedOpenCircuit"] is True
        assert var_sol["terminalSnapMissing"] is False
        var_drop = bridge.call(
            {
                "op": "post_layout_drop",
                "input": {
                    "pcb": pcb_variant,
                    "defaultLoadCurrentA": load_a,
                    "tempC": 25.0,
                    "terminalsByNet": {rail_name: mid_terms},
                },
            }
        )
        assert var_drop["status"] == "FAIL"
        assert var_drop["powerDropChecks"][0].get("openCircuitConfirmed") is True
        assert "POST_LAYOUT_OPEN_CIRCUIT" in {f["code"] for f in var_drop["findings"]}

    intact_1seg_pcb = _make_empty_pcb(120.0, 60.0)
    intact_1seg_pcb["deep"]["segments"] = [
        {"netName": rail_name, "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": x_second_end, "y2Mm": 5.0, "widthMm": trace_w_mm},
    ]
    intact_3seg_pcb = _make_empty_pcb(120.0, 60.0)
    intact_3seg_pcb["deep"]["segments"] = [
        {"netName": rail_name, "layerId": 1, "x1Mm": 0.0, "y1Mm": 5.0, "x2Mm": x_mid_1, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_mid_1, "y1Mm": 5.0, "x2Mm": x_mid_2, "y2Mm": 5.0, "widthMm": trace_w_mm},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_mid_2, "y1Mm": 5.0, "x2Mm": x_second_end, "y2Mm": 5.0, "widthMm": trace_w_mm},
    ]
    sol_intact_1 = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": intact_1seg_pcb,
            "netName": rail_name,
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **mid_terms},
        }
    )
    sol_intact_3 = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": intact_3seg_pcb,
            "netName": rail_name,
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **mid_terms},
        }
    )
    assert sol_intact_1["solved"] is True
    assert sol_intact_3["solved"] is True
    assert sol_intact_1["resistanceOhm"] is not None and sol_intact_1["resistanceOhm"] > 0
    assert sol_intact_3["resistanceOhm"] is not None and sol_intact_3["resistanceOhm"] > 0
    assert abs(sol_intact_1["resistanceOhm"] - sol_intact_3["resistanceOhm"]) < 1e-9, (
        f"Collinear split changed intact resistanceOhm: {sol_intact_1['resistanceOhm']} vs {sol_intact_3['resistanceOhm']}"
    )

    # 1e. R5-03: Off-copper narrow trace (width=0.1mm -> width/2 + eps = 0.06mm; y >= 0.15mm > 0.06mm)
    #     MUST return terminalSnapMissing == True, confirmedOpenCircuit == False.
    narrow_pcb = _make_empty_pcb(120.0, 60.0)
    narrow_pcb["deep"]["segments"] = [
        {"netName": rail_name, "layerId": 1, "x1Mm": 0.0, "y1Mm": 0.0, "x2Mm": half_len_mm, "y2Mm": 0.0, "widthMm": 0.1},
        {"netName": rail_name, "layerId": 1, "x1Mm": x_second_start, "y1Mm": 0.0, "x2Mm": x_second_end, "y2Mm": 0.0, "widthMm": 0.1},
        {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": 3.0, "x2Mm": x_second_end, "y2Mm": 3.0, "widthMm": 1.0},
    ]
    off_terms = {
        "sourceNode": {"xMm": x_mid_1, "yMm": off_y_mm, "layerId": 1},
        "loadNode": {"xMm": x_mid_2, "yMm": off_y_mm, "layerId": 1},
    }
    narrow_sol = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": narrow_pcb,
            "netName": rail_name,
            "opts": {"copperOzOuter": 1.0, "tempC": 25.0, **off_terms},
        }
    )
    assert narrow_sol["solved"] is False
    assert narrow_sol["terminalSnapMissing"] is True
    assert narrow_sol["confirmedOpenCircuit"] is False
    assert narrow_sol["disconnectedExplicitTerminals"] is True

    # 2. Spatially remote GND return segment (> 30mm away from VDD_3V3 power trace):
    #    MUST set returnPathStatus='remote_unverified' and evidenceLevel='heuristic_estimate'.
    remote_pcb = _make_empty_pcb(120.0, remote_gnd_y_mm + 20.0)
    remote_pcb["deep"]["segments"] = [
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": 0.0, "y1Mm": 0.0, "x2Mm": half_len_mm, "y2Mm": 0.0, "widthMm": trace_w_mm},
        {"netName": "GND", "layerId": 1, "x1Mm": 0.0, "y1Mm": remote_gnd_y_mm, "x2Mm": half_len_mm, "y2Mm": remote_gnd_y_mm, "widthMm": 1.0},
    ]
    remote_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {"pcb": remote_pcb, "defaultLoadCurrentA": load_a, "tempC": 25.0},
        }
    )
    assert remote_drop["status"] != "PASS"
    assert remote_drop["evidenceLevel"] == "heuristic_estimate"
    assert len(remote_drop["powerDropChecks"]) == 1
    remote_chk = remote_drop["powerDropChecks"][0]
    assert remote_chk["returnPathStatus"] == "remote_unverified"
    assert remote_chk["evidenceLevel"] == "heuristic_estimate"

    # 3. Intermediate plated THT pad (layerId=12) contacted by L1 and L2 segments (no vias):
    #    MUST report connected in BOTH solveNetEffectiveDcResistanceOhm AND traceGroundReturnPath
    #    with layerTransitions == 1 and layersTraversed == [1, 2].
    x_start = 2.0
    x_tht = x_start + tht_l1_mm
    x_end = x_tht + tht_l2_mm
    y_tht = 10.0
    tht_pcb = _make_empty_pcb(x_end + 10.0, 30.0)
    tht_pcb["deep"]["worldPads"] = [
        {"designator": "U1", "padNum": "1", "layerId": 1, "box": {"minX": x_start - 0.35, "minY": y_tht - 0.35, "maxX": x_start + 0.35, "maxY": y_tht + 0.35}},
        {"designator": "J_THT", "padNum": "1", "layerId": 12, "box": {"minX": x_tht - 0.6, "minY": y_tht - 0.6, "maxX": x_tht + 0.6, "maxY": y_tht + 0.6}},
        {"designator": "U2", "padNum": "1", "layerId": 2, "box": {"minX": x_end - 0.35, "minY": y_tht - 0.35, "maxX": x_end + 0.35, "maxY": y_tht + 0.35}},
    ]
    tht_pcb["deep"]["segments"] = [
        {"netName": "GND", "layerId": 1, "x1Mm": x_start, "y1Mm": y_tht, "x2Mm": x_tht, "y2Mm": y_tht, "widthMm": trace_w_mm},
        {"netName": "GND", "layerId": 2, "x1Mm": x_tht, "y1Mm": y_tht, "x2Mm": x_end, "y2Mm": y_tht, "widthMm": trace_w_mm},
    ]
    tht_sol = bridge.call(
        {
            "op": "copper_graph_solve",
            "pcb": tht_pcb,
            "netName": "GND",
            "opts": {
                "copperOzOuter": 1.0,
                "tempC": 25.0,
                "sourceNode": {"xMm": x_start, "yMm": y_tht, "layerId": 1},
                "loadNode": {"xMm": x_end, "yMm": y_tht, "layerId": 2},
            },
        }
    )
    assert tht_sol["solved"] is True
    assert tht_sol["fragmented"] is False
    assert tht_sol["componentCount"] == 1
    assert tht_sol["evidenceLevel"] == "solved_network"
    assert tht_sol["resistanceOhm"] is not None and tht_sol["resistanceOhm"] > 0

    tht_trace = bridge.call(
        {
            "op": "return_path_trace",
            "pcb": tht_pcb,
            "spec": {
                "id": "RET-THT-L12",
                "netName": "GND",
                "fromDesignator": "U1",
                "fromPin": "1",
                "toDesignator": "U2",
                "toPin": "1",
                "requireSameLayer": False,
            },
        }
    )
    assert tht_trace["connected"] is True
    assert tht_trace["layerTransitions"] == 1
    assert tht_trace["layersTraversed"] == [1, 2]
    assert tht_trace["sameLayerContinuous"] is False
    assert tht_trace["evidenceLevel"] == "verified_physical"
    assert tht_trace["passed"] is True

    # 4. Copper pour with hasPouredResult=False MUST NEVER be treated as connected copper in
    #    traceGroundReturnPath (connected == False) or evaluatePostRoutePowerDrop
    #    (returnPathStatus == 'missing_unverified').
    unpoured_pcb = _make_empty_pcb(x_end + 10.0, 30.0)
    unpoured_pcb["deep"]["worldPads"] = [
        {"designator": "U1", "padNum": "1", "layerId": 1, "box": {"minX": x_start - 0.35, "minY": y_tht - 0.35, "maxX": x_start + 0.35, "maxY": y_tht + 0.35}},
        {"designator": "U2", "padNum": "1", "layerId": 1, "box": {"minX": x_end - 0.35, "minY": y_tht - 0.35, "maxX": x_end + 0.35, "maxY": y_tht + 0.35}},
    ]
    unpoured_pcb["deep"]["segments"] = [
        {"netName": "VDD_3V3", "layerId": 1, "x1Mm": x_start, "y1Mm": y_tht, "x2Mm": x_end, "y2Mm": y_tht, "widthMm": trace_w_mm},
    ]
    unpoured_pcb["deep"]["pours"] = [
        {
            "netName": "GND",
            "layerId": 1,
            "areaMm2": (x_end + 8.0) * 26.0,
            "polygonMm": [[0.0, 0.0], [x_end + 8.0, 0.0], [x_end + 8.0, 26.0], [0.0, 26.0]],
            "hasPouredResult": False,
        }
    ]
    unpoured_trace = bridge.call(
        {
            "op": "return_path_trace",
            "pcb": unpoured_pcb,
            "spec": {
                "id": "RET-UNPOURED",
                "netName": "GND",
                "fromDesignator": "U1",
                "fromPin": "1",
                "toDesignator": "U2",
                "toPin": "1",
                "requireSameLayer": True,
            },
        }
    )
    assert unpoured_trace["connected"] is False
    assert unpoured_trace["passed"] is False
    assert unpoured_trace["evidenceLevel"] == "unpoured_outline_unverified"
    assert unpoured_trace["evidenceLevel"] != "verified_physical"

    unpoured_drop = bridge.call(
        {
            "op": "post_layout_drop",
            "input": {"pcb": unpoured_pcb, "defaultLoadCurrentA": load_a, "tempC": 25.0},
        }
    )
    assert unpoured_drop["status"] != "PASS"
    assert unpoured_drop["evidenceLevel"] == "heuristic_estimate"
    assert len(unpoured_drop["powerDropChecks"]) == 1
    unpoured_chk = unpoured_drop["powerDropChecks"][0]
    assert unpoured_chk["returnPathStatus"] == "missing_unverified"
    assert unpoured_chk["returnResistanceOhm"] is None
    assert unpoured_chk["evidenceLevel"] == "heuristic_estimate"
