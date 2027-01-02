"""
EDA-Bench Z3 SMT Formal Verifier (Physics Boundaries + Guardrail Conflict Synthesis + PCBA Cost).

Proves 9 machine-checked SMT theorems directly anchored to EDA-Bench tasks, memfw guard, v1.2, & v1.3 physical closure engines:
  1. I2C 400 kHz Fast-Mode Pull-Up Feasible Window (R_min sink current vs R_max rise time)
  2. LED Overcurrent Safety Window & Counterexample/Fix Synthesis (T8-sim-i2c-led-overcurrent)
  3. BOM Component Derating Boundary Soundness (Cap V_rated >= 1.5*V_work, Res P_diss <= 0.5*P_rated)
  4. memfw Decision Ledger Multi-Turn Conflict (UNSAT Core) Detection
  5. Buck Converter Dissipation Pdiss = Pout*(1/eta - 1) Monotonicity & Junction Thermal Safety
  6. Derating Profile Lattice Monotonicity (desktop <= strict <= automotive)
  7. Batch PCBA Cost Conservation, Strict Per-Board Amortization & Non-Negative Basic-Swap Savings
  8. Copper Trace Resistance R = rho(T)*L/(W*t) Monotonicity & Post-Layout Loop IR Drop
  9. 3D Mechanical Overlap Volume Equivalence & Connector Clearance Lattice Monotonicity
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


def proof_5_buck_dissipation_and_thermal_safety() -> dict:
    # Pdiss = Pout * (1/eta - 1)  <=>  eta * Pdiss == Pout * (1 - eta) for eta in (0, 1], Pout >= 0
    pout, pout1, pout2 = z3.Reals("Pout Pout1 Pout2")
    eta, eta1, eta2 = z3.Reals("eta eta1 eta2")
    pdiss, pdiss1, pdiss2 = z3.Reals("Pdiss Pdiss1 Pdiss2")

    # 5a. Non-negativity: for ALL Pout >= 0 and eta in (0, 1], Pdiss >= 0
    s_nonneg = z3.Solver()
    s_nonneg.add(pout >= 0, eta > 0, eta <= 1, eta * pdiss == pout * (1 - eta), z3.Not(pdiss >= 0))
    assert s_nonneg.check() == z3.unsat, "Buck Pdiss must be non-negative"

    # 5b. Strict monotonicity in output power Pout (for eta in (0, 1))
    s_mono_p = z3.Solver()
    s_mono_p.add(
        pout1 >= 0, pout2 > pout1, eta > 0, eta < 1,
        eta * pdiss1 == pout1 * (1 - eta),
        eta * pdiss2 == pout2 * (1 - eta),
        z3.Not(pdiss2 > pdiss1),
    )
    assert s_mono_p.check() == z3.unsat, "Buck Pdiss must strictly increase with Pout"

    # 5c. Strict monotonicity in inverse efficiency (0 < eta1 < eta2 <= 1 => Pdiss(eta1) > Pdiss(eta2) for Pout > 0)
    s_mono_eta = z3.Solver()
    s_mono_eta.add(
        pout > 0, eta1 > 0, eta1 < eta2, eta2 <= 1,
        eta1 * pdiss1 == pout * (1 - eta1),
        eta2 * pdiss2 == pout * (1 - eta2),
        z3.Not(pdiss1 > pdiss2),
    )
    assert s_mono_eta.check() == z3.unsat, "Lower buck efficiency must strictly increase Pdiss"

    # 5d. Junction temp safety: TJ = Ta + Pdiss * Rth <= Tmax (3.3V @ 1.5A = 4.95W, Ta=40C, Rth=45C/W, Tmax=125C)
    ta = z3.Q(40, 1)
    rth = z3.Q(45, 1)
    tmax = z3.Q(125, 1)
    pout_nom = z3.Q(495, 100)

    # Safe witness at eta = 0.90 (TJ = 64.75C <= 125C)
    s_safe = z3.Solver()
    s_safe.add(eta == z3.Q(90, 100), eta * pdiss == pout_nom * (1 - eta), ta + pdiss * rth <= tmax)
    assert s_safe.check() == z3.sat

    # Counterexample rejection at eta = 0.65 (TJ = 159.9C > 125C -> UNSAT)
    s_overheat = z3.Solver()
    s_overheat.add(eta == z3.Q(65, 100), eta * pdiss == pout_nom * (1 - eta), ta + pdiss * rth <= tmax)
    assert s_overheat.check() == z3.unsat

    # Universal safety over eta in [0.85, 1.0], Pout in [0, 4.95W]
    s_univ_tj = z3.Solver()
    s_univ_tj.add(
        pout >= 0, pout <= pout_nom, eta >= z3.Q(85, 100), eta <= 1,
        eta * pdiss == pout * (1 - eta),
        z3.Not(ta + pdiss * rth <= tmax),
    )
    assert s_univ_tj.check() == z3.unsat

    return {
        "id": "Z3-PHYS-05",
        "name": "Buck Converter Dissipation Monotonicity & Junction Thermal Safety (TJ <= Tmax)",
        "status": "PROVED",
        "verifiedEfficiencyBand": [0.85, 1.0],
        "rejectedOverheatEfficiency": 0.65,
        "thermalCeilingC": 125.0,
    }


def proof_6_derating_profile_lattice_monotonicity() -> dict:
    # Matches DERATING_PROFILES in src/core/fab-verify.ts:
    #   desktop:    cap >= 1.5x V_work, res <= 50% P_rated, Tj <= 105C
    #   strict:     cap >= 2.0x V_work, res <= 40% P_rated, Tj <= 85C
    #   automotive: cap >= 2.5x V_work, res <= 30% P_rated, Tj <= 75C
    v_work, v_rated, p_diss, p_rated, tj = z3.Reals("V_work V_rated P_diss P_rated T_j")
    domain = z3.And(v_work > 0, v_rated > 0, p_diss >= 0, p_rated > 0)

    pass_desktop = z3.And(
        v_rated >= z3.Q(3, 2) * v_work,
        p_diss <= z3.Q(1, 2) * p_rated,
        tj <= 105,
    )
    pass_strict = z3.And(
        v_rated >= z3.Q(2, 1) * v_work,
        p_diss <= z3.Q(2, 5) * p_rated,
        tj <= 85,
    )
    pass_auto = z3.And(
        v_rated >= z3.Q(5, 2) * v_work,
        p_diss <= z3.Q(3, 10) * p_rated,
        tj <= 75,
    )

    # 6a. automotive => strict AND desktop (universally UNSAT negation)
    s_auto_impl = z3.Solver()
    s_auto_impl.add(domain, pass_auto, z3.Not(z3.And(pass_strict, pass_desktop)))
    assert s_auto_impl.check() == z3.unsat, "automotive must strictly imply strict and desktop"

    # 6b. strict => desktop (universally UNSAT negation)
    s_strict_impl = z3.Solver()
    s_strict_impl.add(domain, pass_strict, z3.Not(pass_desktop))
    assert s_strict_impl.check() == z3.unsat, "strict must strictly imply desktop"

    # 6c. Strict separation witness: passes desktop (2.0x cap, 45% res, 95C) yet FAILS strict
    s_sep = z3.Solver()
    s_sep.add(
        domain,
        v_work == 5, v_rated == 10, p_diss == 45, p_rated == 100, tj == 95,
        pass_desktop, z3.Not(pass_strict),
    )
    assert s_sep.check() == z3.sat, "Must witness desktop-pass / strict-fail separation"

    return {
        "id": "Z3-PHYS-06",
        "name": "Derating Profile Lattice Monotonicity (automotive => strict => desktop)",
        "status": "PROVED",
        "capMultipliers": {"desktop": 1.5, "strict": 2.0, "automotive": 2.5},
        "resPowerLimitsPct": {"desktop": 50, "strict": 40, "automotive": 30},
        "strictSeparationWitnessed": True,
    }


def proof_7_batch_pcba_cost_conservation_and_amortization() -> dict:
    # Matches computeBatchPcbaCost in src/core/bom-optimizer.ts:
    #   ext_fee = 3 * ext_parts; th_fee = If(th_parts > 0, 3.5 + 1.5 * th_parts, 0)
    #   total(q) = unit_cost * q + ext_fee + th_fee; per_board(q) = total(q) / q
    unit_cost, unit_after = z3.Reals("unit_cost unit_after")
    ext_parts, ext_after, th_parts = z3.Ints("ext_parts ext_after th_parts")
    q1, q2 = z3.Ints("q1 q2")

    ext_fee = z3.ToReal(ext_parts) * 3
    th_fee = z3.If(th_parts > 0, z3.Q(7, 2) + z3.ToReal(th_parts) * z3.Q(3, 2), z3.Q(0, 1))
    setup = ext_fee + th_fee
    total_q1 = unit_cost * z3.ToReal(q1) + setup
    total_q2 = unit_cost * z3.ToReal(q2) + setup

    # 7a. Conservation & non-negativity: setup >= 0 and th_parts == 0 => th_fee == 0
    s_cons = z3.Solver()
    s_cons.add(
        unit_cost >= 0, ext_parts >= 0, th_parts >= 0, q1 >= 1,
        z3.Not(z3.And(
            total_q1 == unit_cost * z3.ToReal(q1) + ext_fee + th_fee,
            setup >= 0,
            z3.Implies(th_parts == 0, th_fee == 0),
        )),
    )
    assert s_cons.check() == z3.unsat, "Batch PCBA cost conservation failed"

    # 7b. Strict monotonic amortization: q2 > q1 > 0 & setup > 0 => per_board(q2) < per_board(q1)
    # Cross-multiplied: total(q2) * q1 < total(q1) * q2
    s_amort = z3.Solver()
    s_amort.add(
        unit_cost >= 0, ext_parts >= 0, th_parts >= 0, setup > 0,
        q1 >= 1, q2 > q1,
        z3.Not(total_q2 * z3.ToReal(q1) < total_q1 * z3.ToReal(q2)),
    )
    assert s_amort.check() == z3.unsat, "Per-board amortization must strictly decrease with qty"

    # 7c. Non-negative Basic-swap savings: eliminating k >= 1 extended part(s) with unit_after <= unit_cost
    # guarantees savings >= 3 * k > 0 for every batch quantity q1 >= 1
    k = z3.Int("k_eliminated")
    ext_fee_after = z3.ToReal(ext_after) * 3
    total_after_q1 = unit_after * z3.ToReal(q1) + ext_fee_after + th_fee
    s_save = z3.Solver()
    s_save.add(
        unit_cost >= 0, unit_after >= 0, unit_after <= unit_cost,
        ext_parts >= 1, k >= 1, ext_after == ext_parts - k, ext_after >= 0,
        th_parts >= 0, q1 >= 1,
        z3.Not(total_q1 - total_after_q1 >= z3.ToReal(k) * 3),
    )
    assert s_save.check() == z3.unsat, "Basic-swap savings must be >= $3*k > 0"

    return {
        "id": "Z3-COST-07",
        "name": "Batch PCBA Cost Conservation, Monotonic Amortization & Basic-Swap Savings",
        "status": "PROVED",
        "extendedFeederFeeUsd": 3.0,
        "thSetupFormulaUsd": "3.5 + 1.5 * th_unique (0 when th=0)",
        "amortizationStrictlyDecreasing": True,
    }


def proof_8_copper_trace_resistance_and_ir_drop() -> dict:
    # Matches computeCopperSegmentParasitics & evaluatePostRoutePowerDrop in src/core/post-layout-parasitics.ts:
    #   rho(T) = 1.68e-8 * (1 + 0.00393 * (T - 20))
    #   (W * t) * R = rho(T) * L  for L > 0, W > 0, t > 0, T >= 20
    #   dV = I * (R_pwr + R_gnd)
    rho_20 = z3.Q(168, 10**10)
    alpha = z3.Q(393, 10**5)

    def rho_of(temp):
        return rho_20 * (1 + alpha * (temp - 20))

    L, L1, L2 = z3.Reals("L L1 L2")
    W, W1, W2 = z3.Reals("W W1 W2")
    t, t1, t2 = z3.Reals("t t1 t2")
    T, T1, T2 = z3.Reals("T T1 T2")
    R, R1, R2 = z3.Reals("R R1 R2")
    I, R_gnd = z3.Reals("I_load R_gnd")

    # 8a. Strict positivity: L > 0, W > 0, t > 0, T >= 20 => R > 0
    s_pos = z3.Solver()
    s_pos.add(L > 0, W > 0, t > 0, T >= 20, (W * t) * R == rho_of(T) * L, z3.Not(R > 0))
    assert s_pos.check() == z3.unsat, "Copper trace resistance must be strictly positive"

    # 8b. Strict monotonicity in length L (0 < L1 < L2 => R(L2) > R(L1))
    s_len = z3.Solver()
    s_len.add(
        L1 > 0, L2 > L1, W > 0, t > 0, T >= 20,
        (W * t) * R1 == rho_of(T) * L1,
        (W * t) * R2 == rho_of(T) * L2,
        z3.Not(R2 > R1),
    )
    assert s_len.check() == z3.unsat, "Copper resistance must strictly increase with length L"

    # 8c. Strict monotonicity in temperature T >= 20 (20 <= T1 < T2 => R(T2) > R(T1))
    s_temp = z3.Solver()
    s_temp.add(
        L > 0, W > 0, t > 0, T1 >= 20, T2 > T1,
        (W * t) * R1 == rho_of(T1) * L,
        (W * t) * R2 == rho_of(T2) * L,
        z3.Not(R2 > R1),
    )
    assert s_temp.check() == z3.unsat, "Copper resistance must strictly increase with temperature T"

    # 8d. Strict monotonicity in inverse width 1/W (0 < W1 < W2 => R(W1) > R(W2))
    s_width = z3.Solver()
    s_width.add(
        L > 0, W1 > 0, W2 > W1, t > 0, T >= 20,
        (W1 * t) * R1 == rho_of(T) * L,
        (W2 * t) * R2 == rho_of(T) * L,
        z3.Not(R1 > R2),
    )
    assert s_width.check() == z3.unsat, "Narrower trace width must strictly increase resistance"

    # 8e. Strict monotonicity in inverse thickness 1/t (0 < t1 < t2 => R(t1) > R(t2))
    s_thick = z3.Solver()
    s_thick.add(
        L > 0, W > 0, t1 > 0, t2 > t1, T >= 20,
        (W * t1) * R1 == rho_of(T) * L,
        (W * t2) * R2 == rho_of(T) * L,
        z3.Not(R1 > R2),
    )
    assert s_thick.check() == z3.unsat, "Thinner copper must strictly increase resistance"

    # 8f. Post-layout loop IR drop dV = I * (R_pwr + R_gnd) strictly increases when trace narrows
    dv_narrow = I * (R1 + R_gnd)
    dv_wide = I * (R2 + R_gnd)
    s_ir = z3.Solver()
    s_ir.add(
        I > 0, R_gnd >= 0, L > 0, W1 > 0, W2 > W1, t > 0, T >= 20,
        (W1 * t) * R1 == rho_of(T) * L,
        (W2 * t) * R2 == rho_of(T) * L,
        z3.Not(dv_narrow > dv_wide),
    )
    assert s_ir.check() == z3.unsat, "Post-layout loop IR drop must strictly increase when trace narrows"

    # 8g. Concrete engineering witness vs narrow-trace IR-drop violation (L=100mm, 1oz=35um, T=25C, I=1A, limit=150mV)
    l_100mm = z3.Q(100, 1000)
    t_1oz = z3.Q(35, 10**6)
    max_dv = z3.Q(150, 1000)
    s_wide_ok = z3.Solver()
    s_wide_ok.add(
        W == z3.Q(1, 1000),  # 1.0 mm trace -> ~48.9 mV <= 150 mV
        (W * t_1oz) * R == rho_of(25) * l_100mm,
        R <= max_dv,
    )
    assert s_wide_ok.check() == z3.sat, "1.0mm 1oz 100mm trace @ 1A must satisfy 150mV IR drop limit"

    s_narrow_bad = z3.Solver()
    s_narrow_bad.add(
        W == z3.Q(15, 10**5),  # 0.15 mm trace -> ~326.3 mV > 150 mV
        (W * t_1oz) * R == rho_of(25) * l_100mm,
        R <= max_dv,
    )
    assert s_narrow_bad.check() == z3.unsat, "0.15mm 1oz 100mm trace @ 1A must violate 150mV IR drop limit"

    return {
        "id": "Z3-PHYS-08",
        "name": "Copper Trace Resistance R=rho(T)*L/(W*t) Monotonicity & Post-Layout Loop IR Drop",
        "status": "PROVED",
        "rho20COhmM": 1.68e-8,
        "tempcoPerC": 0.00393,
        "verifiedMonotonicAxes": ["length_L", "temperature_T", "inv_width_1/W", "inv_thickness_1/t", "loop_ir_drop_dV"],
        "concreteWitness100mm1Oz1A": {"safeWidthMm": 1.0, "rejectedNarrowWidthMm": 0.15, "limitMv": 150.0},
    }


def proof_9_mechanical_fit_overlap_and_clearance_lattice() -> dict:
    # Matches src/core/mechanical-fit.ts:
    #   V = dx * dy * min(hA, hB) > 0  <=>  dx > 0 && dy > 0 && hA > 0 && hB > 0 (on non-negative extents)
    #   PROFILE_MIN_PLUG_CLEARANCE_MM: desktop 0.30 <= strict 0.40 <= automotive 0.50
    dx, dy, hA, hB = z3.Reals("dx dy hA hB")
    min_h = z3.If(hA <= hB, hA, hB)
    vol = dx * dy * min_h

    # 9a. Exact iff for 3D overlap volume V = dx * dy * min(hA, hB) > 0
    s_vol = z3.Solver()
    s_vol.add(
        dx >= 0, dy >= 0, hA >= 0, hB >= 0,
        z3.Not((vol > 0) == z3.And(dx > 0, dy > 0, hA > 0, hB > 0)),
    )
    assert s_vol.check() == z3.unsat, "3D overlap volume > 0 iff dx>0, dy>0, hA>0, hB>0 failed"

    # 9b. Box-coordinate overlap equivalence: positive 2D box overlap & positive heights <=> V_box > 0
    ax1, ax2, ay1, ay2 = z3.Reals("ax1 ax2 ay1 ay2")
    bx1, bx2, by1, by2 = z3.Reals("bx1 bx2 by1 by2")
    ox_raw = z3.If(ax2 <= bx2, ax2, bx2) - z3.If(ax1 >= bx1, ax1, bx1)
    oy_raw = z3.If(ay2 <= by2, ay2, by2) - z3.If(ay1 >= by1, ay1, by1)
    ox = z3.If(ox_raw > 0, ox_raw, z3.Q(0, 1))
    oy = z3.If(oy_raw > 0, oy_raw, z3.Q(0, 1))
    vol_box = ox * oy * min_h
    s_box = z3.Solver()
    s_box.add(
        ax1 < ax2, ay1 < ay2, bx1 < bx2, by1 < by2,
        hA > 0, hB > 0,
        z3.Not((vol_box > 0) == z3.And(ox_raw > 0, oy_raw > 0)),
    )
    assert s_box.check() == z3.unsat, "Box-coordinate 3D overlap volume equivalence failed"

    # 9c. Connector clearance lattice monotonicity: automotive (0.50) => strict (0.40) => desktop (0.30)
    gap, h_comp, h_ceil = z3.Reals("gap_mm h_comp_mm h_ceil_mm")
    c_desktop = z3.Q(30, 100)
    c_strict = z3.Q(40, 100)
    c_auto = z3.Q(50, 100)
    fit_domain = z3.And(dx >= 0, dy >= 0, hA >= 0, hB >= 0, gap >= 0, h_comp >= 0, h_ceil >= 0)

    fit_desktop = z3.And(vol == 0, gap >= c_desktop, h_comp <= h_ceil)
    fit_strict = z3.And(vol == 0, gap >= c_strict, h_comp <= h_ceil)
    fit_auto = z3.And(vol == 0, gap >= c_auto, h_comp <= h_ceil)

    s_auto_impl = z3.Solver()
    s_auto_impl.add(fit_domain, fit_auto, z3.Not(z3.And(fit_strict, fit_desktop)))
    assert s_auto_impl.check() == z3.unsat, "automotive fit must imply strict and desktop fit"

    s_strict_impl = z3.Solver()
    s_strict_impl.add(fit_domain, fit_strict, z3.Not(fit_desktop))
    assert s_strict_impl.check() == z3.unsat, "strict fit must imply desktop fit"

    # 9d. Strict separation witnesses: 0.35mm passes desktop/fails strict; 0.45mm passes strict/fails automotive
    s_sep1 = z3.Solver()
    s_sep1.add(
        fit_domain, dx == 0, dy == 0, hA == 1, hB == 1, h_comp == 1, h_ceil == 5,
        gap == z3.Q(35, 100), fit_desktop, z3.Not(fit_strict),
    )
    assert s_sep1.check() == z3.sat, "Must witness desktop-pass / strict-fail at 0.35mm gap"

    s_sep2 = z3.Solver()
    s_sep2.add(
        fit_domain, dx == 0, dy == 0, hA == 1, hB == 1, h_comp == 1, h_ceil == 5,
        gap == z3.Q(45, 100), fit_strict, z3.Not(fit_auto),
    )
    assert s_sep2.check() == z3.sat, "Must witness strict-pass / automotive-fail at 0.45mm gap"

    return {
        "id": "Z3-FIT-09",
        "name": "3D Overlap Volume Equivalence & Connector Clearance Lattice Monotonicity",
        "status": "PROVED",
        "connectorClearanceMm": {"desktop": 0.3, "strict": 0.4, "automotive": 0.5},
        "overlapVolumeIffProved": True,
        "strictSeparationWitnessedMm": [0.35, 0.45],
    }


def main() -> int:
    proofs = [
        proof_1_i2c_pullup_window(),
        proof_2_led_overcurrent_synthesis(),
        proof_3_bom_derating_soundness(),
        proof_4_memfw_decision_conflict_unsat_core(),
        proof_5_buck_dissipation_and_thermal_safety(),
        proof_6_derating_profile_lattice_monotonicity(),
        proof_7_batch_pcba_cost_conservation_and_amortization(),
        proof_8_copper_trace_resistance_and_ir_drop(),
        proof_9_mechanical_fit_overlap_and_clearance_lattice(),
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
