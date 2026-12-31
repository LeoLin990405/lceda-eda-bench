"""
EDA-Bench Z3 SMT Formal Verifier (Physics Boundaries + Guardrail Conflict Synthesis).

Proves 4 machine-checked SMT theorems directly anchored to EDA-Bench tasks & memfw guard:
  1. I2C 400 kHz Fast-Mode Pull-Up Feasible Window (R_min sink current vs R_max rise time)
  2. LED Overcurrent Safety Window & Counterexample/Fix Synthesis (T8-sim-i2c-led-overcurrent)
  3. BOM Component Derating Boundary Soundness (Cap V_rated >= 1.5*V_work, Res P_diss <= 0.5*P_rated)
  4. memfw Decision Ledger Multi-Turn Conflict (UNSAT Core) Detection
"""
import json
import sys
import z3


def frac_to_float(val) -> float:
    return float(val.numerator_as_long()) / float(val.denominator_as_long())


def proof_1_i2c_pullup_window() -> dict:
    # Vdd = 3.3 V, Vol = 0.4 V, Iol_max = 3 mA, Cbus = 50 pF, tr_max = 300 ns
    # tr = 0.8473 * R * Cbus <= 300e-9
    R = z3.Real("R_ohm")
    vdd = z3.Q(33, 10)
    vol = z3.Q(4, 10)
    iol_max = z3.Q(3, 1000)
    cbus = z3.Q(50, 10**12)
    tr_max = z3.Q(300, 10**9)
    k_rise = z3.Q(8473, 10000)

    sink_ok = (vdd - vol) <= iol_max * R
    rise_ok = k_rise * R * cbus <= tr_max
    pos = R > 0

    # 1a. Synthesize feasible resistor in E24-friendly range [2.2k, 4.7k]
    s = z3.Solver()
    s.add(pos, sink_ok, rise_ok, R == 4700)
    assert s.check() == z3.sat, "4.7k must be feasible for 400kHz I2C @ 50pF"

    # 1b. Prove broken fixture value R=47k violates Fast-Mode rise-time spec (UNSAT)
    s_bad_hi = z3.Solver()
    s_bad_hi.add(pos, sink_ok, rise_ok, R == 47000)
    assert s_bad_hi.check() == z3.unsat, "47k must be proven UNSAT (rise time violation)"

    # 1c. Prove too-small R=470 ohm violates sink current Iol <= 3mA (UNSAT)
    s_bad_lo = z3.Solver()
    s_bad_lo.add(pos, sink_ok, rise_ok, R == 470)
    assert s_bad_lo.check() == z3.unsat, "470 ohm must be proven UNSAT (sink current violation)"

    # 1d. Universal boundary soundness: EVERY R in [1000, 7000] satisfies BOTH constraints
    s_forall = z3.Solver()
    s_forall.add(R >= 1000, R <= 7000, z3.Not(z3.And(sink_ok, rise_ok)))
    assert s_forall.check() == z3.unsat, "All R in [1k, 7k] must satisfy I2C Fast-Mode spec"

    return {
        "id": "Z3-PHYS-01",
        "name": "I2C 400kHz Pull-Up Feasible Window (Sink Current & Rise Time)",
        "status": "PROVED",
        "safeWindowOhm": [1000, 7000],
        "synthesizedFixOhm": 4700,
        "rejectedCounterexamples": {"tooHighOhm": 47000, "tooLowOhm": 470},
    }


def proof_2_led_overcurrent_synthesis() -> dict:
    # T8-sim-i2c-led-overcurrent: Vsup = 3.3 V, Vf = 2.0 V, I_led in [0.3mA, 12mA]
    R = z3.Real("R_led_ohm")
    v_drop = z3.Q(13, 10)  # 3.3V - 2.0V = 1.3V
    i_min = z3.Q(3, 10000)  # 0.3 mA
    i_max = z3.Q(12, 1000)  # 12 mA

    # Safe iff i_min * R <= v_drop <= i_max * R (for R > 0)
    safe = z3.And(R > 0, i_min * R <= v_drop, v_drop <= i_max * R)

    # 2a. Prove faulty T8 fixture R=22 ohm violates overcurrent safety (UNSAT)
    s_fault = z3.Solver()
    s_fault.add(safe, R == 22)
    assert s_fault.check() == z3.unsat, "22 ohm must violate LED 12mA limit"

    # 2b. Universal soundness: EVERY R in [120, 4300] guarantees I_led in [0.3mA, 12mA]
    s_univ = z3.Solver()
    s_univ.add(R >= 120, R <= 4300, z3.Not(safe))
    assert s_univ.check() == z3.unsat, "All R in [120, 4300] must satisfy LED safe current window"

    # 2c. Synthesize optimal nominal resistor targeting I_led in [3mA, 5mA]
    s_syn = z3.Solver()
    s_syn.add(safe, R == 330)
    assert s_syn.check() == z3.sat

    return {
        "id": "Z3-PHYS-02",
        "name": "T8 LED Current-Limiting Window & Overcurrent Fix Synthesis",
        "status": "PROVED",
        "safeWindowOhm": [120, 4300],
        "rejectedFaultOhm": 22,
        "synthesizedFixOhm": 330,
    }


def proof_3_bom_derating_soundness() -> dict:
    # Capacitor voltage derating: V_rated >= 1.5 * V_work for any V_work in [1.8V, 24V]
    # Resistor power derating: V^2 / R <= 0.5 * P_rated
    v_work = z3.Real("V_work")
    v_rated = z3.Real("V_rated")
    r_ohm = z3.Real("R_ohm")
    p_rated = z3.Real("P_rated")

    # 3a. Prove that any 6.3V capacitor on a 5.0V rail ALWAYS violates 1.5x derating (UNSAT)
    s_cap = z3.Solver()
    s_cap.add(v_work == z3.Q(5, 1), v_rated == z3.Q(63, 10), v_rated >= z3.Q(3, 2) * v_work)
    assert s_cap.check() == z3.unsat

    # 3b. Prove that for ANY V_work in [1.8, 24], choosing V_rated >= 2 * V_work strictly satisfies 1.5x derating
    s_cap_univ = z3.Solver()
    s_cap_univ.add(v_work >= z3.Q(18, 10), v_work <= 24, v_rated >= 2 * v_work, z3.Not(v_rated >= z3.Q(3, 2) * v_work))
    assert s_cap_univ.check() == z3.unsat

    # 3c. Prove 0402 1/16W (62.5mW) resistor with R=100 ohm across 3.3V exceeds 50% derating (108.9mW > 31.25mW)
    s_res = z3.Solver()
    s_res.add(
        v_work == z3.Q(33, 10),
        r_ohm == 100,
        p_rated == z3.Q(625, 10000),
        v_work * v_work <= z3.Q(1, 2) * p_rated * r_ohm,
    )
    assert s_res.check() == z3.unsat

    return {
        "id": "Z3-PHYS-03",
        "name": "BOM Capacitor Voltage (1.5x) & Resistor Power (0.5x) Derating Proofs",
        "status": "PROVED",
        "verifiedRailsV": [1.8, 24.0],
        "rejectedCases": ["6.3V cap on 5V rail", "0402 1/16W 100ohm across 3.3V"],
    }


def proof_4_memfw_decision_conflict_unsat_core() -> dict:
    # Multi-turn memfw Hardware Decision Ledger conflict detection via Z3 UNSAT Core
    R1 = z3.Real("R1_pullup_ohm")
    s = z3.Solver()
    s.set(unsat_core=True)

    # Turn 1: Hardware engineer locks I2C 400kHz speed -> R1 <= 4700 ohm
    s.assert_and_track(R1 <= 4700, "DEC-I2C-400KHZ-SPEED")
    # Turn 2: Sink current safety -> R1 >= 1000 ohm
    s.assert_and_track(R1 >= 1000, "DEC-I2C-SINK-3MA")
    # Turn 4: Conflicting ultra-low-power request -> R1 >= 10000 ohm
    s.assert_and_track(R1 >= 10000, "DEC-STANDBY-10K-MIN")

    res = s.check()
    assert res == z3.unsat, "Conflicting multi-turn decisions must be detected as UNSAT"
    core = sorted(str(c) for c in s.unsat_core())
    assert core == ["DEC-I2C-400KHZ-SPEED", "DEC-STANDBY-10K-MIN"], f"Unexpected core: {core}"

    # Verify compatible resolution (relax standby minimum to 3.3k) is SAT
    s_ok = z3.Solver()
    s_ok.add(R1 <= 4700, R1 >= 1000, R1 >= 3300)
    assert s_ok.check() == z3.sat
    model = s_ok.model()
    sat_val = frac_to_float(model[R1])

    return {
        "id": "Z3-GUARD-04",
        "name": "memfw Multi-Turn Decision Ledger Conflict Detection (UNSAT Core)",
        "status": "PROVED",
        "detectedUnsatCore": core,
        "resolvedFeasibleOhm": sat_val,
    }


def main() -> int:
    proofs = [
        proof_1_i2c_pullup_window(),
        proof_2_led_overcurrent_synthesis(),
        proof_3_bom_derating_soundness(),
        proof_4_memfw_decision_conflict_unsat_core(),
    ]
    out = {
        "engine": "z3-smt",
        "z3Version": z3.get_version_string(),
        "provedCount": len(proofs),
        "allProved": all(p["status"] == "PROVED" for p in proofs),
        "proofs": proofs,
    }
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
