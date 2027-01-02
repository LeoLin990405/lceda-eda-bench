import { DIAGNOSTIC_CODE_CATALOG } from './error-catalog.js';
import { DERATING_PROFILES, type DeratingProfile } from './fab-verify.js';
import { computeIpc2221MinWidthMm } from './pcb-geometry-deep.js';

export type FixPriority = 'P0_BLOCKER' | 'P1_HIGH' | 'P2_OPTIMIZE';
export type FixTargetKind = 'schematic_component' | 'pcb_track' | 'pcb_placement' | 'fab_pnp' | 'bom_part' | 'human_signoff' | 'firmware_contract' | 'project_format';
export interface FixPlanFindingInput { layer?: string; severity: 'error' | 'warn' | 'warning' | 'info'; code: string; message: string; location?: string; designator?: string; net?: string; measuredMm?: number; limitMm?: number; xMm?: number; yMm?: number; }
export interface FixLocateTarget { designator?: string; net?: string; xMm?: number; yMm?: number; }
export interface FixAgentPatchIntent { tool: string; argsHint: Record<string, unknown>; autoApplicable: boolean; }
export interface FixActionItem { id: string; priority: FixPriority; sourceCode: string; targetKind: FixTargetKind; targetRef: string; titleZh: string; stepsZh: string[]; formula?: string; recommendedValue?: string; locateTarget?: FixLocateTarget; agentPatchIntent: FixAgentPatchIntent; }
export interface FixHumanSignOffInput { id: string; category?: string; designators?: readonly string[]; reason: string; requiredAction: string; }
export interface FixBomSubstitutionInput { designators: readonly string[]; fromLcsc?: string; toLcsc: string; footprint?: string; value?: string; estimatedSavingsUsd?: number; reason?: string; }
export interface FixBomConsolidationInput { designators: readonly string[]; targetLcsc?: string; value?: string; footprint?: string; uniquePartsSaved?: number; estimatedSavingsUsd?: number; reason?: string; }
export interface FixPlannerInput { findings?: readonly FixPlanFindingInput[]; profile?: DeratingProfile; dnpLeakedInPnp?: readonly string[]; humanSignOffItems?: readonly FixHumanSignOffInput[]; bomSubstitutions?: readonly FixBomSubstitutionInput[]; consolidations?: readonly FixBomConsolidationInput[]; }
export interface DeterministicFixPlan { profile: DeratingProfile; totalActions: number; countsByPriority: Record<FixPriority, number>; blockerCount: number; highCount: number; optimizeCount: number; autoApplicableCount: number; summaryZh: string; actions: FixActionItem[]; }
export interface I2cPullupCalcResult { minOhm: number; maxOhm: number; recommendedE24Ohm: number | null; formula: string; }

const E24_TENTHS = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91] as const;
const E24_OHM_TABLE: readonly number[] = Array.from({ length: 8 }, (_, d) => E24_TENTHS.map((t) => (d === 0 ? t / 10 : t * 10 ** (d - 1)))).flat();
const STANDARD_VOLTAGES_V: readonly number[] = [6.3, 10, 16, 25, 35, 50, 63, 100, 160, 200, 250, 400, 630, 1000];
const SMD_POWER_TIERS: readonly { package: string; ratedPowerMw: number }[] = [
  { package: '0201', ratedPowerMw: 50 }, { package: '0402', ratedPowerMw: 62.5 }, { package: '0603', ratedPowerMw: 100 }, { package: '0805', ratedPowerMw: 125 },
  { package: '1206', ratedPowerMw: 250 }, { package: '1210', ratedPowerMw: 500 }, { package: '2010', ratedPowerMw: 750 }, { package: '2512', ratedPowerMw: 1000 },
];
const PRIORITY_RANK: Record<FixPriority, number> = { P0_BLOCKER: 0, P1_HIGH: 1, P2_OPTIMIZE: 2 };
const MIL_TO_MM = 0.0254;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const asciiCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const formatOhm = (ohm: number): string => (ohm >= 1e6 ? `${round2(ohm / 1e6)}MΩ` : ohm >= 1e3 ? `${round2(ohm / 1e3)}kΩ` : `${round2(ohm)}Ω`);
const normDesList = (list?: readonly string[]): string[] => [...new Set((list ?? []).map((d) => d.trim()).filter(Boolean))].sort(asciiCmp);
const parseListDesignators = (text: string): string[] => text.split(/[,;\s]+/).map((s) => s.trim().replace(/\.$/, '')).filter((s) => /^[A-Za-z]{1,8}\d+[A-Za-z0-9_-]*$/.test(s));
const profileLim = (p: DeratingProfile, d: number, s: number, a: number): number => (p === 'automotive' ? a : p === 'strict' ? s : d);

/** Exact IEC 60063 E24 decade lookup (`1.0Ω..91MΩ`). Returns `null` on invalid `<=0`/non-finite or out-of-range directional queries. */
export function nearestE24Ohm(targetOhm: number, mode: 'nearest' | 'floor' | 'ceil' = 'nearest'): number | null {
  if (!Number.isFinite(targetOhm) || targetOhm <= 0) return null;
  const [eps, minVal, maxVal] = [1e-12, E24_OHM_TABLE[0]!, E24_OHM_TABLE[E24_OHM_TABLE.length - 1]!];
  if (mode === 'floor') {
    if (targetOhm * (1 + eps) < minVal) return null;
    let best = minVal;
    for (const v of E24_OHM_TABLE) if (v <= targetOhm * (1 + eps)) best = v; else break;
    return best;
  }
  if (mode === 'ceil') return targetOhm * (1 - eps) > maxVal ? null : (E24_OHM_TABLE.find((v) => v >= targetOhm * (1 - eps)) ?? null);
  if (targetOhm <= minVal) return minVal;
  if (targetOhm >= maxVal) return maxVal;
  for (let i = 1; i < E24_OHM_TABLE.length; i++) {
    const hi = E24_OHM_TABLE[i]!;
    if (hi >= targetOhm) { const lo = E24_OHM_TABLE[i - 1]!; return Math.abs(targetOhm - lo) <= Math.abs(hi - targetOhm) ? lo : hi; }
  }
  return maxVal;
}

/** Smallest standard MLCC/electrolytic voltage tier `>= requiredVoltageV` (6.3V..1000V), or `null`. */
export function nextStandardVoltageV(requiredVoltageV: number): number | null {
  if (!Number.isFinite(requiredVoltageV) || requiredVoltageV <= 0) return null;
  return STANDARD_VOLTAGES_V.find((tier) => tier >= requiredVoltageV - 1e-12) ?? null;
}

/** Smallest standard SMD resistor package tier `>= requiredPowerMw` (0201..2512), or `null`. */
export function nextStandardSmdPackage(requiredPowerMw: number): { package: string; ratedPowerMw: number } | null {
  if (!Number.isFinite(requiredPowerMw) || requiredPowerMw <= 0) return null;
  const hit = SMD_POWER_TIERS.find((tier) => tier.ratedPowerMw >= requiredPowerMw - 1e-9);
  return hit ? { package: hit.package, ratedPowerMw: hit.ratedPowerMw } : null;
}

/** Exact I2C UM10204 pull-up resistance window (`R_min`, `R_max`) and clamped E24 recommendation. */
export function computeI2cPullupTargetOhm(opts: {
  maxRiseTimeNs: number; busCapacitancePf: number; vddV?: number; maxSinkCurrentMa?: number;
}): I2cPullupCalcResult {
  const [vddV, iOlMa, trNs, cPf] = [opts.vddV ?? 3.3, opts.maxSinkCurrentMa ?? 3, opts.maxRiseTimeNs, opts.busCapacitancePf];
  if (![vddV, iOlMa, trNs, cPf].every(Number.isFinite) || trNs <= 0 || cPf <= 0 || vddV <= 0.4 || iOlMa <= 0) {
    return { minOhm: Number.NaN, maxOhm: Number.NaN, recommendedE24Ohm: null, formula: 'INFEASIBLE: invalid I2C parameters (require t_r>0, C_bus>0, Vdd>0.4V, I_ol>0)' };
  }
  const rawMin = (vddV - 0.4) / (iOlMa * 1e-3);
  const rawMax = (trNs * 1e-9) / (0.8473 * cPf * 1e-12);
  const [minOhm, maxOhm] = [round2(rawMin), round2(rawMax)];
  const baseFormula = `R_min=(${vddV}V-0.4V)/${iOlMa}mA=${minOhm}Ω; R_max=${trNs}ns/(0.8473×${cPf}pF)=${maxOhm}Ω`;
  if (rawMin > rawMax) return { minOhm, maxOhm, recommendedE24Ohm: null, formula: `${baseFormula} => INFEASIBLE (R_min > R_max)` };
  const clamped = Math.min(rawMax, Math.max(rawMin, Math.min(rawMax * 0.75, Math.max(rawMin * 1.5, 2200))));
  let rec = nearestE24Ohm(clamped, 'floor');
  if (rec === null || rec < rawMin) rec = nearestE24Ohm(clamped, 'ceil');
  if (rec !== null && (rec < rawMin || rec > rawMax)) {
    const hiFloor = nearestE24Ohm(rawMax, 'floor');
    rec = hiFloor !== null && hiFloor >= rawMin ? hiFloor : null;
  }
  if (rec === null) return { minOhm, maxOhm, recommendedE24Ohm: null, formula: `${baseFormula} => INFEASIBLE (no E24 value in [${minOhm}Ω, ${maxOhm}Ω])` };
  const estTrNs = round1(0.8473 * rec * cPf * 1e-3);
  return { minOhm, maxOhm, recommendedE24Ohm: rec, formula: `${baseFormula} => 推荐 ${formatOhm(rec)} E24 (预计 t_r=${estTrNs}ns)` };
}

type DraftAction = Omit<FixActionItem, 'id'>;
function mk(
  priority: FixPriority, sourceCode: string, targetKind: FixTargetKind, targetRef: string,
  titleZh: string, stepsZh: string[], tool: string, argsHint: Record<string, unknown>,
  opts?: { formula?: string; recommendedValue?: string; locateTarget?: FixLocateTarget; autoApplicable?: boolean },
): DraftAction {
  return {
    priority, sourceCode, targetKind, targetRef, titleZh, stepsZh,
    ...(opts?.formula ? { formula: opts.formula } : {}),
    ...(opts?.recommendedValue ? { recommendedValue: opts.recommendedValue } : {}),
    ...(opts?.locateTarget ? { locateTarget: opts.locateTarget } : {}),
    agentPatchIntent: { tool, argsHint, autoApplicable: opts?.autoApplicable ?? false },
  };
}
function matchPos(text: string, ...patterns: RegExp[]): number | null {
  for (const re of patterns) { const m = text.match(re); if (m?.[1]) { const n = Number.parseFloat(m[1]); if (Number.isFinite(n) && n > 0) return n; } }
  return null;
}
function extractCoords(f: FixPlanFindingInput): { xMm?: number; yMm?: number } {
  if (f.xMm !== undefined && f.yMm !== undefined) return { xMm: f.xMm, yMm: f.yMm };
  const m = f.message.match(/at\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)\s*mm/i);
  return m?.[1] && m[2] ? { xMm: Number.parseFloat(m[1]), yMm: Number.parseFloat(m[2]) } : {};
}
function makeLocate(f: FixPlanFindingInput, designator?: string, net?: string): FixLocateTarget | undefined {
  const c = extractCoords(f);
  const loc: FixLocateTarget = {
    ...(designator ? { designator } : {}), ...(net ? { net } : {}),
    ...(c.xMm !== undefined ? { xMm: c.xMm } : {}), ...(c.yMm !== undefined ? { yMm: c.yMm } : {}),
  };
  return Object.keys(loc).length > 0 ? loc : undefined;
}

function planSingleFinding(f: FixPlanFindingInput, profile: DeratingProfile): DraftAction | null {
  const code = f.code.trim().toUpperCase();
  const cfg = DERATING_PROFILES[profile];
  const ref = (f.designator || f.net || f.location || 'PROJECT').trim();
  const des = (f.designator || f.location || ref).trim();
  const net = (f.net || f.location || ref).trim();
  const msg = f.message;
  if (f.severity === 'info' && !/^(?:BOM_OPT_|HUMAN_SIGN_OFF|SIGNOFF-)/.test(code)) return null;

  if (code === 'PCB_PI_AMPACITY_EXCEEDED' || code === 'PCB_PI_NARROW_POWER_RAIL') {
    const expCur = msg.match(/(?:require[ds]?|for|need|load|target)\s*(\d+(?:\.\d+)?)\s*(mA|A)\b/i) ?? msg.match(/(\d+(?:\.\d+)?)\s*(mA|A)\s*(?:load|required|target)\b/i);
    const cm = expCur ?? (f.limitMm === undefined && !/need\s*>=\s*\d/i.test(msg) ? msg.match(/(\d+(?:\.\d+)?)\s*(mA|A)\b/i) : null);
    const reqA = cm?.[1] ? Number.parseFloat(cm[1]) * (cm[2]?.toLowerCase() === 'ma' ? 1e-3 : 1) : null;
    const [dt, oz, internal] = [matchPos(msg, /dT\s*=\s*(\d+(?:\.\d+)?)/i) ?? 10, matchPos(msg, /(\d+(?:\.\d+)?)\s*oz/i) ?? 1, /\b(?:internal|inner)\b|内层/i.test(msg)];
    const calcMm = reqA && reqA > 0 ? computeIpc2221MinWidthMm(reqA, { copperOz: oz, tempRiseC: dt, internal }) : null;
    const targetMm = Math.max(calcMm ?? 0, f.limitMm ?? 0, matchPos(msg, /need\s*>=\s*(\d+(?:\.\d+)?)\s*mm/i) ?? 0) || 0.5;
    const targetMil = round1(targetMm / MIL_TO_MM);
    const measMm = f.measuredMm ?? matchPos(msg, /width\s+(\d+(?:\.\d+)?)\s*mm/i) ?? undefined;
    return mk('P0_BLOCKER', code, 'pcb_track', net, `加宽电源走线 ${net} 至 >= ${targetMm}mm (${targetMil} mil)`,
      [`定位电源网络 ${net} 最窄瓶颈段${measMm !== undefined ? `（当前 ${measMm}mm）` : ''}。`, `按 IPC-2221B 加宽至 >= ${targetMm}mm (${targetMil} mil) 或改为实心铺铜并补足换层过孔。`],
      'eda_locate_in_editor', { nets: [net], targetWidthMm: targetMm, targetWidthMil: targetMil, docKind: 'pcb' },
      { formula: reqA ? `IPC-2221B (${internal ? 'internal k=0.024' : 'external k=0.048'}, ${oz}oz, ΔT=${dt}°C): I=${round2(reqA)}A => W_min=${targetMm}mm (${targetMil} mil)` : `W_min >= ${targetMm}mm (${targetMil} mil)`, recommendedValue: `>= ${targetMm}mm (${targetMil} mil)`, locateTarget: makeLocate(f, undefined, net) });
  }
  if (/^(?:BOM_|LCSC_|LCSC_CATALOG_)?CAP_(?:VOLTAGE_)?DERATING$/.test(code)) {
    const appliedV = matchPos(msg, /across\s+[^\s(]+\s*\((\d+(?:\.\d+)?)\s*V\)/i, /across\s+(\d+(?:\.\d+)?)\s*V/i, /(?:applied|work(?:ing)?|rail|bus|@)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*V/i, /(\d+(?:\.\d+)?)\s*V\s*(?:rail|bus|supply|applied|working)/i);
    const reqV = appliedV ? round2(appliedV * cfg.capVoltageMultiplier) : matchPos(msg, /min\s+(\d+(?:\.\d+)?)\s*V/i);
    const tierV = reqV ? nextStandardVoltageV(reqV) : null;
    const maxPct = Math.round(100 / cfg.capVoltageMultiplier);
    return mk('P0_BLOCKER', code, 'schematic_component', des, `提升电容 ${des} 耐压至 ${tierV !== null ? `${tierV}V` : '更高耐压'} (${profile} ${cfg.capVoltageMultiplier}x)`,
      [`定位电容 ${des} 并核对工作压差${appliedV ? ` (${appliedV}V)` : ''}。`, `按 ${profile} (${cfg.capVoltageMultiplier}x) 更换为 ${tierV !== null ? `>= ${tierV}V X7R/C0G` : '高压专用'} 同封装现货料号。`],
      'eda_search_jlc_library', { designator: des, minVoltageV: tierV ?? reqV, dielectric: 'X7R', profile },
      { formula: reqV ? (appliedV ? `V_req = ${appliedV}V × ${cfg.capVoltageMultiplier} (${profile}) = ${reqV}V => 标准档位 ${tierV !== null ? `${tierV}V` : '>1000V'}` : `V_req = ${reqV}V => ${tierV !== null ? `${tierV}V` : '>1000V'}`) : undefined, recommendedValue: tierV !== null ? `${tierV}V X7R (<= ${maxPct}% derating)` : `> 1000V 高压电容 (${reqV ?? '?'}V req)`, locateTarget: makeLocate(f, des, f.net) });
  }
  if (/^(?:BOM_)?RES_(?:POWER_)?DERATING$/.test(code)) {
    const pM = msg.match(/(?:dissipat(?:es|ed|ing)?|actual\s*power|P_?diss|P)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mW|W)\b/i) ?? msg.match(/(\d+(?:\.\d+)?)\s*(mW)\s*(?:vs|\/|>)/i);
    const dissMw = pM?.[1] ? round2(Number.parseFloat(pM[1]) * (pM[2]?.toLowerCase() === 'w' ? 1000 : 1)) : null;
    const reqMw = dissMw && dissMw > 0 ? round2(dissMw / cfg.resistorPowerLimitRatio) : null;
    const pkg = reqMw ? nextStandardSmdPackage(reqMw) : null;
    return mk('P0_BLOCKER', code, 'schematic_component', des, `升级电阻 ${des} 功率封装至 ${pkg ? `${pkg.package} (${pkg.ratedPowerMw}mW)` : '高功率/并联电阻'}`,
      [`核对电阻 ${des} 实际功耗${dissMw ? ` (${dissMw}mW)` : ''}。`, `按 ${profile} <= ${cfg.resistorPowerLimitPct}% 降额${pkg ? `更换为 ${pkg.package} (${pkg.ratedPowerMw}mW)` : '改用功率电阻或并联分流'}并更新封装料号。`],
      'eda_search_jlc_library', { designator: des, recommendedPackage: pkg?.package ?? 'POWER_RES', minRatedPowerMw: pkg?.ratedPowerMw ?? reqMw, profile },
      { formula: dissMw && reqMw ? `P_rated_req = ${dissMw}mW / ${cfg.resistorPowerLimitRatio} (${profile} ${cfg.resistorPowerLimitPct}%) = ${reqMw}mW => ${pkg ? `${pkg.package} (${pkg.ratedPowerMw}mW)` : '>1000mW 功率电阻'}` : undefined, recommendedValue: pkg ? `${pkg.package} (${pkg.ratedPowerMw}mW)` : `> 1000mW 功率电阻 (需求 >= ${reqMw ?? '?'}mW)`, locateTarget: makeLocate(f, des, f.net) });
  }
  if (/^(?:L4_|L4_SIM_|SIM_)(?:I2C|RC)_RISETIME(?:_EXCEEDED)?$/.test(code)) {
    const calc = computeI2cPullupTargetOhm({
      maxRiseTimeNs: matchPos(msg, /(?:max(?:\s+rise(?:\s+time)?)?|t_?r_?max|limit)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*ns/i) ?? 300,
      busCapacitancePf: matchPos(msg, /(?:C(?:_?bus)?|bus\s+cap(?:acitance)?)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*pF/i, /(\d+(?:\.\d+)?)\s*pF\b/i) ?? 100,
      vddV: matchPos(msg, /(?:Vdd|Vcc|V_?bus|supply)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*V\b/i) ?? 3.3,
      maxSinkCurrentMa: matchPos(msg, /(?:I_?ol|sink)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*mA\b/i) ?? 3,
    });
    const recText = calc.recommendedE24Ohm !== null ? `${formatOhm(calc.recommendedE24Ohm)} E24` : '无可行 E24 阻值（需减小总线电容或降频）';
    return mk('P0_BLOCKER', code, 'schematic_component', des, `调整 I2C 上拉电阻 ${des} 为 ${recText}`,
      [`定位 I2C 上拉电阻 ${des}（SDA/SCL 成对调整）。`, calc.recommendedE24Ohm !== null ? `改为标准 E24 阻值 ${formatOhm(calc.recommendedE24Ohm)}（可行窗口 [${calc.minOhm}Ω, ${calc.maxOhm}Ω]）并重跑仿真。` : `窗口不可行（R_min=${calc.minOhm}Ω, R_max=${calc.maxOhm}Ω），需缩短总线降低电容或降至 100kHz。`],
      'eda_search_jlc_library', { designator: des, recommendedOhm: calc.recommendedE24Ohm, minOhm: calc.minOhm, maxOhm: calc.maxOhm, e24: true },
      { formula: calc.formula, recommendedValue: recText, locateTarget: makeLocate(f, des, f.net), autoApplicable: calc.recommendedE24Ohm !== null });
  }
  if (code === 'PCB_ACUTE_ANGLE_TRAP' || code === 'PCB_DFM_ACUTE_ACID_TRAP') {
    const ang = matchPos(msg, /(\d+(?:\.\d+)?)\s*(?:deg|°)/i);
    return mk('P1_HIGH', code, 'pcb_track', net, `消除网络 ${net} 锐角酸蚀陷阱${ang ? ` (${ang}°)` : ''}`,
      ['定位 <45° 锐角铜箔拐点，改走 45°/90° 倒角或添加泪滴过渡后复跑 DFM 检查。'],
      'eda_locate_in_editor', { nets: [net], ...extractCoords(f), docKind: 'pcb', action: 'chamfer_45deg_or_teardrop' },
      { recommendedValue: '>= 45° 倒角或泪滴过渡', locateTarget: makeLocate(f, undefined, net) });
  }
  if (code === 'PCB_REF_PLANE_SPLIT' || code === 'PCB_SI_REF_PLANE_SPLIT_CROSSING') {
    return mk('P0_BLOCKER', code, 'pcb_track', net, `修复高速网络 ${net} 跨参考平面分割缝`,
      [`将网络 ${net} 改道至完整连续 GND 平面上方；若无法避开，在跨缝 2mm 内就近加 100nF X7R 缝合电容提供高频回流路径。`],
      'eda_locate_in_editor', { nets: [net], ...extractCoords(f), docKind: 'pcb', action: 'reroute_over_solid_gnd_or_stitch_cap' },
      { recommendedValue: '完整连续 GND 平面或跨缝 100nF 缝合电容', locateTarget: makeLocate(f, undefined, net) });
  }
  if (/^PCB_(?:SI_)?DIFF_?PAIR_|^PCB_(?:DIFF_IMPEDANCE|SI_IMPEDANCE_MISMATCH)$/.test(code)) {
    const isImp = /IMPEDANCE|WIDTH/.test(code);
    const nets = net.split('/').map((s) => s.trim()).filter(Boolean);
    return mk('P1_HIGH', code, 'pcb_track', net, isImp ? `修正差分对 ${net} 阻抗线宽与间距` : `对差分对 ${net} 执行等长蛇形绕线匹配`,
      [isImp ? `按板厂叠层同步调整差分对 ${net} 线宽/间距匹配目标 Z_diff 并保持紧耦合。` : `在差分对 ${net} 较短线做 3W 间距蛇形绕线等长，并保持双线过孔对称。`],
      'eda_locate_in_editor', { nets: nets.length > 0 ? nets : [net], docKind: 'pcb', action: isImp ? 'tune_diff_width_gap' : 'serpentine_length_match' },
      { recommendedValue: isImp ? '按叠层调整差分线宽/间距匹配目标 Z_diff' : '蛇形绕线等长 + 过孔对称', locateTarget: makeLocate(f, undefined, net) });
  }
  if (code === 'AUTO_DECAP_MISSING' || code === 'AUTO_DECAP_DISTANCE') {
    const lim = f.limitMm ?? profileLim(profile, 12, 8, 6);
    return mk('P1_HIGH', code, 'pcb_placement', des, code === 'AUTO_DECAP_MISSING' ? `为芯片 ${des} 补齐 100nF 去耦电容` : `缩短芯片 ${des} 去耦电容距离至 <= ${lim}mm`,
      [`在芯片 ${des}${f.net ? ` (${f.net})` : ''} 电源引脚 <= ${lim}mm 内放置 100nF X7R 去耦电容并就近打 GND 过孔。`],
      'eda_locate_in_editor', { components: [des], ...(f.net ? { nets: [f.net] } : {}), maxDistanceMm: lim, suggestedPart: '100nF X7R', docKind: 'pcb' },
      { formula: f.measuredMm !== undefined ? `实测距离 ${f.measuredMm}mm > ${profile} 上限 ${lim}mm` : undefined, recommendedValue: `100nF X7R <= ${lim}mm`, locateTarget: makeLocate(f, des, f.net) });
  }
  if (code === 'AUTO_ESD_MISSING' || code === 'AUTO_ESD_DISTANCE') {
    const lim = f.limitMm ?? profileLim(profile, 15, 10, 8);
    return mk('P1_HIGH', code, 'pcb_placement', des, code === 'AUTO_ESD_MISSING' ? `为外部接口 ${des} 增加 TVS ESD 防护` : `将接口 ${des} TVS 防护移近至 <= ${lim}mm`,
      [`在连接器 ${des}${f.net ? ` (${f.net})` : ''} 引脚 <= ${lim}mm 处布置 TVS 阵列（如 USBLC6-2SC6 / C7519），信号先过 TVS 再进主控。`],
      'eda_locate_in_editor', { components: [des], maxDistanceMm: lim, suggestedPart: 'USBLC6-2SC6 (C7519)', docKind: 'pcb' },
      { formula: f.measuredMm !== undefined ? `接口到 TVS 实测 ${f.measuredMm}mm > ${profile} 上限 ${lim}mm` : undefined, recommendedValue: `TVS 阵列 <= ${lim}mm`, locateTarget: makeLocate(f, des, f.net) });
  }
  if (code === 'AUTO_XTAL_DISTANCE' || code === 'AUTO_XTAL_LOAD_MISMATCH') {
    const [isMis, lim] = [code === 'AUTO_XTAL_LOAD_MISMATCH', f.limitMm ?? profileLim(profile, 15, 10, 8)];
    return mk('P1_HIGH', code, isMis ? 'schematic_component' : 'pcb_placement', des,
      isMis ? `统一晶振 ${des} 两侧负载电容为相同 C0G 容值` : `将晶振 ${des} 移近主控至 < ${lim}mm 并包地隔离`,
      [isMis ? `将晶振 ${des} 两侧负载电容配对为相同标称值 C0G/NP0（误差 <= 5%）。` : `将晶振 ${des} 与负载电容移近主控时钟脚至 < ${lim}mm 并保留完整 GND 屏蔽区。`],
      'eda_locate_in_editor', { components: [des], maxDistanceMm: lim, dielectric: 'C0G/NP0', docKind: isMis ? 'sch' : 'pcb' },
      { formula: !isMis && f.measuredMm !== undefined ? `晶振距主控实测 ${f.measuredMm}mm > ${profile} 上限 ${lim}mm` : undefined, recommendedValue: isMis ? '对称等值 C0G/NP0 负载电容 (差值 <= 5%)' : `< ${lim}mm + 对称 C0G 负载电容`, locateTarget: makeLocate(f, des, f.net) });
  }
  if (code === 'AUTO_HV_CLEARANCE') {
    const lim = f.limitMm ?? matchPos(msg, /(?:required|>=|limit|<)\s*(\d+(?:\.\d+)?)\s*mm/i) ?? 0.6;
    return mk('P0_BLOCKER', code, 'pcb_track', net, `增大高压网络 ${net} 电气安全间距至 >= ${lim}mm (IPC-2221B)`,
      [`拉大高压网络 ${net} 与相邻低压/GND 铜箔净距至 >= ${lim}mm（必要时开挖隔离槽）并重新铺铜复测。`],
      'eda_locate_in_editor', { nets: [net], minClearanceMm: lim, docKind: 'pcb' },
      { formula: f.measuredMm !== undefined ? `实测净距 ${f.measuredMm}mm < IPC-2221B 要求 ${lim}mm (需增 ${round2(Math.max(0, lim - f.measuredMm))}mm)` : `IPC-2221B 最小净距 >= ${lim}mm`, recommendedValue: `>= ${lim}mm (IPC-2221B)`, locateTarget: makeLocate(f, undefined, net) });
  }
  if (code === 'AUTO_POWER_TRACK_NECK' || code === 'AUTO_POWER_SINGLE_VIA') {
    const isVia = code === 'AUTO_POWER_SINGLE_VIA';
    const lim = f.limitMm ?? (profile === 'automotive' ? 0.3 : 0.25);
    return mk('P1_HIGH', code, 'pcb_track', net, isVia ? `为电源网络 ${net} 补充 >= 2 颗并联换层过孔` : `加宽电源网络 ${net} 瓶颈段至 >= ${lim}mm`,
      [isVia ? `在电源网络 ${net} 换层点并联增加至 >= 2 颗缝合过孔，降低过流与电感瓶颈。` : `将电源网络 ${net} 最细瓶颈段${f.measuredMm !== undefined ? `（${f.measuredMm}mm）` : ''}加宽至 >= ${lim}mm (${round1(lim / MIL_TO_MM)} mil)。`],
      'eda_locate_in_editor', { nets: [net], ...(isVia ? { minParallelVias: 2 } : { minWidthMm: lim }), docKind: 'pcb' },
      { formula: !isVia && f.measuredMm !== undefined ? `电源轨最窄段 ${f.measuredMm}mm < 下限 ${lim}mm` : undefined, recommendedValue: isVia ? '>= 2 颗并联缝合过孔' : `>= ${lim}mm (${round1(lim / MIL_TO_MM)} mil)`, locateTarget: makeLocate(f, undefined, net) });
  }
  if (/^(?:L4_)?PIN_CONTRACT_/.test(code)) {
    const pinDes = ref.includes('.') ? ref.split('.')[0]! : f.designator;
    return mk('P0_BLOCKER', code, 'firmware_contract', ref, `对齐原理图与固件引脚契约: ${ref}`,
      [`核对引脚 ${ref} 原理图实际网络名与固件 pins.h / pin-contract.json 定义，修正连线或同步更新宏定义。`],
      'eda_locate_in_editor', { pins: [ref.replace('.', '_')], docKind: 'sch' }, { recommendedValue: '原理图引脚与固件契约 1:1 一致', locateTarget: makeLocate(f, pinDes, f.net) });
  }
  if (code.startsWith('LCSC_')) {
    const lcsc = msg.match(/\bC\d{3,10}\b/)?.[0];
    return mk('P0_BLOCKER', code, 'bom_part', des, `替换异常立创料号 ${des}${lcsc ? ` (${lcsc})` : ''}`,
      [`检索 ${des} 同参数同封装现货料号（优先 Basic 基础库），更新 LCSC 编号并重跑 BOM 验真。`],
      'eda_search_jlc_library', { designator: des, ...(lcsc ? { currentLcsc: lcsc } : {}), requireInStock: true, preferBasic: true },
      { recommendedValue: '同封装现货 LCSC Basic 料号', locateTarget: makeLocate(f, des, f.net) });
  }
  if (code.startsWith('BOM_OPT_')) {
    return mk(code === 'BOM_OPT_STOCK_RISK' || f.severity === 'error' ? 'P1_HIGH' : 'P2_OPTIMIZE', code, 'bom_part', ref, `BOM 成本与供应链优化: ${ref}`,
      [msg, '在不降级耐压/功率/精度前提下优先选用立创 Basic 现货料号或合并同类物料。'],
      'eda_verify_bom', { targetRef: ref, code }, { recommendedValue: '优先 Basic 现货料号 / 合并同规格物料', locateTarget: makeLocate(f, f.designator, f.net) });
  }
  if (code.startsWith('GEOM_')) {
    const [isSilk, isOut, tmpl] = [code === 'GEOM_SILKSCREEN_DELETED', code === 'GEOM_OUTLINE_TAMPERED', DIAGNOSTIC_CODE_CATALOG[code]];
    const titleZh = isOut ? '恢复基线 PCB 板框轮廓（禁止扩板规避 DRC）' : code === 'GEOM_PAD_TAMPERED' ? `恢复器件 ${des} 基线标准焊盘尺寸与坐标` : code === 'GEOM_COURTYARD_TAMPERED' ? `恢复器件 ${des} 基线 Courtyard 外框边界` : code === 'GEOM_FIXED_PART_MOVED' ? `复位机械锁定器件 ${des} 至基线坐标与旋转角` : `恢复器件 ${des} 位号/极性丝印并移出焊盘`;
    return mk(isSilk ? 'P1_HIGH' : 'P0_BLOCKER', code, 'pcb_placement', isOut ? 'BOARD_OUTLINE' : des, titleZh,
      [msg, tmpl?.zhAction ?? '恢复基线受保护几何尺寸与坐标，通过正规布板与布线解决 DRC 冲突。'],
      'eda_locate_in_editor', { ...(isOut ? {} : { components: [des] }), docKind: 'pcb', code, action: 'restore_baseline_geometry' },
      { recommendedValue: isOut ? '恢复基线板框尺寸 (Δ <= 0.05mm)' : isSilk ? '恢复清晰可读丝印且不压焊盘' : '保持基线封装焊盘/外框与锁定坐标不变', locateTarget: isOut ? undefined : makeLocate(f, des, f.net) });
  }
  if (code.startsWith('MECH_')) {
    const [tmpl, isOver, isH] = [DIAGNOSTIC_CODE_CATALOG[code], code === 'MECH_BOARD_EDGE_OVERHANG', code === 'MECH_HEIGHT_EXCEEDED'];
    const [meas, lim, comps] = [f.measuredMm ?? matchPos(msg, /(?:height|is|protrudes)\s+(\d+(?:\.\d+)?)\s*mm/i), f.limitMm ?? matchPos(msg, /(?:ceiling|<|>)\s*(\d+(?:\.\d+)?)\s*mm/i), parseListDesignators(f.designator || f.location || des)];
    const minClear = lim ?? profileLim(profile, 0.3, 0.4, 0.5);
    const titleZh = isH ? `降低限高区器件 ${des} 高度至 <= ${lim ?? '限高'}mm` : code === 'MECH_CONNECTOR_INTERFERENCE' ? `清除接插件插拔通道干涉: ${ref}` : code === 'MECH_CONNECTOR_CLEARANCE' ? `拉大接插件净空至 >= ${minClear}mm: ${ref}` : `将板边悬伸器件 ${des} 内缩至安全区内`;
    const formula = meas !== null && lim !== null ? (isH ? `实测高度 ${meas}mm > 限高 ${lim}mm` : code === 'MECH_CONNECTOR_CLEARANCE' ? `实测净距 ${meas}mm < ${profile} 要求 ${lim}mm` : `实测 ${meas}mm vs 限值 ${lim}mm`) : undefined;
    return mk(isOver && f.severity !== 'error' ? 'P1_HIGH' : 'P0_BLOCKER', code, 'pcb_placement', ref, titleZh,
      [msg, tmpl?.zhAction ?? '调整干涉器件布局或更换低矮封装，满足外壳限高与接插件插拔净空。'],
      'eda_locate_in_editor', { components: comps.length > 0 ? comps : [des], docKind: 'pcb', code, ...(lim !== null ? { limitMm: lim } : {}) },
      { formula, recommendedValue: isH ? (lim !== null ? `本体高度 <= ${lim}mm` : '换用低矮封装或移出限高区') : isOver ? '距板边 >= 1.0mm (V-Cut >= 2.0mm)' : `接插件净空 >= ${minClear}mm 且插拔区无阻挡`, locateTarget: makeLocate(f, comps[0] ?? des, f.net) });
  }
  if (code.startsWith('POST_LAYOUT_')) {
    const [isInd, tmpl, dropMv, indNh] = [code === 'POST_LAYOUT_LOOP_INDUCTANCE', DIAGNOSTIC_CODE_CATALOG[code], matchPos(msg, /IR drop\s+(\d+(?:\.\d+)?)\s*mV/i), matchPos(msg, /inductance\s+(\d+(?:\.\d+)?)\s*nH/i)];
    return mk(f.severity === 'error' ? 'P0_BLOCKER' : 'P1_HIGH', code, 'pcb_track', net, isInd ? `压缩电源/去耦回路 ${net} 寄生电感至 <= 80nH` : `降低电源轨 ${net} 布板后直流压降 (IR Drop)`,
      [msg, tmpl?.zhAction ?? '加宽电源主干铜皮、改用完整铺铜，并在关键换层点并联 >= 2 颗过孔。'],
      'eda_locate_in_editor', { nets: [net], docKind: 'pcb', code, action: isInd ? 'tighten_decoupling_loop' : 'widen_power_rail_or_pour' },
      { formula: isInd ? (indNh ? `实测回路电感 ${indNh}nH > 80nH` : undefined) : (dropMv ? `布板后实测压降 ${dropMv}mV (预算 <= 50mV warn / 150mV max)` : undefined), recommendedValue: isInd ? '去耦电容紧贴电源脚 + 双 GND 过孔 (<= 80nH)' : '加宽电源主干/铺铜 + 并联过孔 (IR Drop <= 50mV / 3%)', locateTarget: makeLocate(f, undefined, net) });
  }
  if (code.startsWith('RETURN_PATH_')) {
    const [tmpl, isHop, isDisc] = [DIAGNOSTIC_CODE_CATALOG[code], code === 'RETURN_PATH_LAYER_HOP', code === 'RETURN_PATH_DISCONNECTED'];
    return mk(f.severity === 'error' ? 'P0_BLOCKER' : 'P1_HIGH', code, 'pcb_track', ref, isHop ? `在高速换层点 ${ref} 旁 1-2mm 内补打 GND 缝合过孔` : isDisc ? `修复 ${ref} 参考平面回流路径断裂` : `缩短 ${ref} 参考回流绕行长度`,
      [msg, tmpl?.zhAction ?? '确保高速信号参考 GND 平面完整连续并在换层过孔旁 1-2mm 内补打缝合过孔。'],
      'eda_locate_in_editor', { ...(f.net ? { nets: [f.net] } : {}), targetRef: ref, docKind: 'pcb', code, action: isHop ? 'add_gnd_stitching_via' : 'repair_gnd_return_plane' },
      { recommendedValue: isHop ? '换层过孔旁 1-2mm 内补打 GND 缝合过孔' : isDisc ? '连续无割裂 GND 参考平面' : '优化地平面连通性缩短回流长度', locateTarget: makeLocate(f, parseListDesignators(ref)[0], f.net) });
  }
  if (code === 'HUMAN_SIGN_OFF' || code.startsWith('SIGNOFF-')) {
    const tmpl = DIAGNOSTIC_CODE_CATALOG[code];
    return mk('P1_HIGH', code, 'human_signoff', ref, tmpl?.zhTitle ? `人工签字确认: ${tmpl.zhTitle}` : `人工签字确认: ${ref}`,
      [msg, tmpl?.zhAction ?? '人工复核实物/3D/手册后写入带板子指纹的 Sign-Off 签字账本。'],
      'eda_locate_in_editor', { signOffId: code, targetRef: ref, requiresHumanAck: true },
      { recommendedValue: '人工复核并签字放行 (Sign-Off Ack)', locateTarget: makeLocate(f, f.designator, f.net) });
  }
  const tmpl = DIAGNOSTIC_CODE_CATALOG[code];
  const targetKind: FixTargetKind = /^(?:L1_FORMAT|FORMAT_)/.test(code) ? 'project_format' : /^(?:PCB_|DFM_)/.test(code) ? 'pcb_track' : code.startsWith('BOM_') ? 'bom_part' : 'schematic_component';
  return mk(f.severity === 'error' ? 'P0_BLOCKER' : 'P1_HIGH', code, targetKind, ref,
    tmpl ? `${tmpl.zhTitle} (${ref})` : `修复硬件审计告警 ${code} (${ref})`,
    [msg, tmpl?.zhAction ?? '定位问题对象并按规范修正后重跑五层审计验证。'],
    'eda_locate_in_editor', { targetRef: ref, code }, { locateTarget: makeLocate(f, f.designator, f.net) });
}

/** Deterministic, zero-I/O, physics-grounded Hardware Fix Planner (INV-SDD-1 pure). */
export function buildDeterministicFixPlan(input: FixPlannerInput): DeterministicFixPlan {
  const profile: DeratingProfile = input.profile ?? 'desktop';
  const drafts: DraftAction[] = [];
  const dnpSet = new Set<string>(normDesList(input.dnpLeakedInPnp));
  let hasDnpFinding = false;
  for (const f of input.findings ?? []) {
    if (f.code.trim().toUpperCase() !== 'FAB_DNP_IN_PNP') continue;
    hasDnpFinding = true;
    if (f.designator?.trim()) dnpSet.add(f.designator.trim());
    for (const src of [f.location, f.message.includes(':') ? f.message.slice(f.message.indexOf(':') + 1) : '']) {
      if (src) for (const d of parseListDesignators(src)) dnpSet.add(d);
    }
  }
  if (hasDnpFinding || dnpSet.size > 0) {
    const desList = [...dnpSet].sort(asciiCmp);
    const targetRef = desList.join(', ') || 'PickAndPlace.csv';
    drafts.push(mk('P0_BLOCKER', 'FAB_DNP_IN_PNP', 'fab_pnp', targetRef, `从贴片坐标 (PnP) 剔除不贴 (DNP) 器件: ${targetRef}`,
      [`在原理图/BOM 中将 ${targetRef} 标记为不贴片 (DNP / Exclude from PnP)。`, '重新导出 Pick&Place 或通过 PCBA 打包门禁剔除上述位号并在 3D SMT 预览确认空贴。'],
      'eda_export_manufacture_pack', { stripDnpDesignators: desList, markExcludeFromPnp: true },
      { recommendedValue: desList.length > 0 ? `剔除 ${desList.length} 颗 DNP 位号 (${targetRef})` : '剔除所有 DNP 坐标行', locateTarget: desList[0] ? { designator: desList[0] } : undefined, autoApplicable: true }));
  }

  const seenSignOff = new Set<string>();
  for (const f of input.findings ?? []) {
    if (f.code.trim().toUpperCase() === 'FAB_DNP_IN_PNP') continue;
    const item = planSingleFinding(f, profile);
    if (!item) continue;
    if (item.targetKind === 'human_signoff') seenSignOff.add(`${item.sourceCode}::${item.targetRef}`);
    drafts.push(item);
  }
  for (const item of input.humanSignOffItems ?? []) {
    const desList = normDesList(item.designators);
    const targetRef = desList.join(', ') || item.category || item.id;
    const code = item.id.trim() || 'HUMAN_SIGN_OFF';
    if (seenSignOff.has(`${code}::${targetRef}`)) continue;
    seenSignOff.add(`${code}::${targetRef}`);
    const tmpl = DIAGNOSTIC_CODE_CATALOG[code];
    drafts.push(mk('P1_HIGH', code, 'human_signoff', targetRef, tmpl?.zhTitle ? `人工签字确认: ${tmpl.zhTitle}` : `人工签字确认 (${code}): ${targetRef}`,
      [item.reason, item.requiredAction], 'eda_locate_in_editor', { signOffId: code, components: desList, requiresHumanAck: true },
      { recommendedValue: '人工复核并写入 Sign-Off 签字账本', locateTarget: desList[0] ? { designator: desList[0] } : undefined }));
  }
  for (const sub of input.bomSubstitutions ?? []) {
    const desList = normDesList(sub.designators);
    const targetRef = desList.join(', ') || sub.fromLcsc || sub.toLcsc;
    const saveTxt = sub.estimatedSavingsUsd ? ` (预计省 $${round2(sub.estimatedSavingsUsd)})` : '';
    drafts.push(mk('P2_OPTIMIZE', 'BOM_OPT_BASIC_SUBSTITUTION', 'bom_part', targetRef, `替换 ${targetRef} 为立创 Basic 基础库料号 ${sub.toLcsc}${saveTxt}`,
      [`将 ${targetRef}${sub.fromLcsc ? ` (原 ${sub.fromLcsc})` : ''} 替换为同封装 Basic 料号 ${sub.toLcsc}${sub.footprint ? ` (${sub.footprint})` : ''}。`, sub.reason ?? '确认耐压、功率与容差不降级，免除 $3 扩展库换料费。'],
      'eda_verify_bom', { designators: desList, fromLcsc: sub.fromLcsc, toLcsc: sub.toLcsc, estimatedSavingsUsd: sub.estimatedSavingsUsd ?? 0 },
      { recommendedValue: `${sub.toLcsc} Basic${saveTxt}`, locateTarget: desList[0] ? { designator: desList[0] } : undefined, autoApplicable: true }));
  }
  for (const con of input.consolidations ?? []) {
    const desList = normDesList(con.designators);
    const targetRef = desList.join(', ') || con.targetLcsc || 'BOM_GROUP';
    const saveTxt = con.estimatedSavingsUsd ? ` (预计省 $${round2(con.estimatedSavingsUsd)})` : '';
    drafts.push(mk('P2_OPTIMIZE', 'BOM_OPT_CONSOLIDATION', 'bom_part', targetRef, `合并同类物料 ${targetRef} 为单一料号${con.targetLcsc ? ` ${con.targetLcsc}` : ''}${saveTxt}`,
      [`将规格一致的位号 ${targetRef} 统一至同一立创料号${con.targetLcsc ? ` (${con.targetLcsc})` : ''}。`, con.reason ?? '减少贴片飞达数与换料成本。'],
      'eda_verify_bom', { designators: desList, targetLcsc: con.targetLcsc, uniquePartsSaved: con.uniquePartsSaved ?? 1, estimatedSavingsUsd: con.estimatedSavingsUsd ?? 0 },
      { recommendedValue: `${con.targetLcsc ?? con.value ?? '统一单一料号'}${saveTxt}`, locateTarget: desList[0] ? { designator: desList[0] } : undefined, autoApplicable: true }));
  }

  drafts.sort((a, b) =>
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || asciiCmp(a.sourceCode, b.sourceCode) || asciiCmp(a.targetRef, b.targetRef) || asciiCmp(a.titleZh, b.titleZh) || asciiCmp(a.recommendedValue ?? '', b.recommendedValue ?? '') || asciiCmp(a.formula ?? '', b.formula ?? '')
    || asciiCmp(a.stepsZh.join('\u0000'), b.stepsZh.join('\u0000')) || asciiCmp(JSON.stringify(a.agentPatchIntent), JSON.stringify(b.agentPatchIntent)) || asciiCmp(a.targetKind, b.targetKind) || asciiCmp(JSON.stringify(a.locateTarget ?? null), JSON.stringify(b.locateTarget ?? null)));
  const actions: FixActionItem[] = drafts.map((d, idx) => ({ id: `FIX-${String(idx + 1).padStart(3, '0')}`, ...d }));
  const countsByPriority: Record<FixPriority, number> = { P0_BLOCKER: 0, P1_HIGH: 0, P2_OPTIMIZE: 0 };
  let autoApplicableCount = 0;
  for (const a of actions) { countsByPriority[a.priority] += 1; if (a.agentPatchIntent.autoApplicable) autoApplicableCount += 1; }
  const summaryZh = actions.length === 0
    ? `确定性修复计划（${profile}）：无待修复项，可直接进入下一验证阶段。`
    : `确定性修复计划（${profile}）：共 ${actions.length} 项（P0 阻断 ${countsByPriority.P0_BLOCKER}、P1 高优 ${countsByPriority.P1_HIGH}、P2 优化 ${countsByPriority.P2_OPTIMIZE}，可自动应用 ${autoApplicableCount} 项）。`;
  return { profile, totalActions: actions.length, countsByPriority, blockerCount: countsByPriority.P0_BLOCKER, highCount: countsByPriority.P1_HIGH, optimizeCount: countsByPriority.P2_OPTIMIZE, autoApplicableCount, summaryZh, actions };
}
