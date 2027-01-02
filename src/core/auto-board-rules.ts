import type { DeratingProfile } from './fab-verify.js';
import { parseEngineeringValue } from './mna-solver.js';
import type { ParsedComponent, ParsedNetlist } from './netlist-parser.js';
import type { Box2DMm, CopperSegmentMm, WorldComponentBodyMm } from './pcb-geometry-deep.js';
import type { ParsedPcbGeometry, PcbComponentPlacement } from './pcb-layout-quality.js';
import type { PcbStackupSummary } from './pcb-stackup.js';
import { inferRailVoltageV } from './power-tree.js';

export type AutoBoardRuleStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED';
export type Ipc2221LayerKind = 'external_uncoated' | 'external_coated' | 'internal';

export interface AutoBoardFinding {
  severity: 'error' | 'warn' | 'info'; code: string; message: string; location?: string;
  designator?: string; net?: string; measuredMm?: number; limitMm?: number; xMm?: number; yMm?: number;
}
export interface AutoBoardRuleMetric {
  ruleId: string; name: string; checked: number; warnings: number; errors: number; status: AutoBoardRuleStatus;
}
export interface AutoBoardAuditInput {
  netlist?: ParsedNetlist | null; pcb?: ParsedPcbGeometry | null;
  stackup?: PcbStackupSummary | null; profile?: DeratingProfile;
}
export interface AutoBoardAuditResult {
  status: AutoBoardRuleStatus; passed: boolean; profile: DeratingProfile; rulesChecked: number; rulesFailed: number;
  warningCount: number; errorCount: number; ruleMetrics: AutoBoardRuleMetric[]; findings: AutoBoardFinding[]; summary: string;
}
interface ProfileLimits { decapMaxMm: number; esdMaxMm: number; xtalMaxMm: number; minPowerWidthMm: number; hvOuterLayerKind: Ipc2221LayerKind; }
const PROFILE_LIMITS: Record<DeratingProfile, ProfileLimits> = {
  desktop: { decapMaxMm: 12, esdMaxMm: 15, xtalMaxMm: 15, minPowerWidthMm: 0.2, hvOuterLayerKind: 'external_coated' },
  strict: { decapMaxMm: 8, esdMaxMm: 10, xtalMaxMm: 10, minPowerWidthMm: 0.25, hvOuterLayerKind: 'external_uncoated' },
  automotive: { decapMaxMm: 6, esdMaxMm: 8, xtalMaxMm: 8, minPowerWidthMm: 0.3, hvOuterLayerKind: 'external_uncoated' },
};
const IPC2221_BANDS: Record<Ipc2221LayerKind, { b30: number; b100: number; b300: number; b500: number; slope: number }> = {
  external_uncoated: { b30: 0.1, b100: 0.6, b300: 1.25, b500: 2.5, slope: 0.005 },
  external_coated: { b30: 0.05, b100: 0.13, b300: 0.4, b500: 0.8, slope: 0.00305 },
  internal: { b30: 0.05, b100: 0.1, b300: 0.2, b500: 0.25, slope: 0.0025 },
};

const GND_NET_RE = /(?:^|[_+-])(?:[adps]?gnd|[adp]?vss|0v)(?:$|[_+-])/i;
const NAMED_POWER_RAIL_RE = /^(?:VCC|VDD|AVDD|DVDD|VSYS|VIN)$/i;
const DNP_RE = /(?:^|[\s,;/()[\]_-])(?:DNP|D\.N\.P\.?|NM|N\.M\.?)(?:$|[\s,;/()[\]_-])|^\s*NC\s*$|do\s*not\s*(?:populate|place|mount|fit)|不贴|空贴/i;
const EXCLUDED_IC_TEXT_RE = /\b(?:RES(?:ISTOR)?[_\s-]*ARRAY|CAP(?:ACITOR)?[_\s-]*ARRAY|PASSIVE[_\s-]*ARRAY|CONN(?:ECTOR)?|HEADER|SOCKET|JACK|TERMINAL|MOUNT|HOLE|FIDUCIAL|SHIELD|TEST\s*POINT|MECH(?:ANICAL)?|HEATSINK|STANDOFF)\b/i;
const EXT_CONN_DES_RE = /^(?:J\d+|CN\d+|USB[A-Z0-9_-]*)/i;
const EXT_CONN_VAL_RE = /(?:^|[^A-Z0-9])(?:USB|TYPE-?C|HDMI|ETH(?:ERNET)?|RJ45)(?:$|[^A-Z0-9])/i;
const USB_DATA_NET_RE = /(?:^|[_/-])(?:USB\d*_?D[PMN+-]|USB_?D_[PN]|D[+-]|D[PM])(?:$|[_/-])/i;
const EXT_DATA_NET_RE = /(?:^|[_/-])(?:USB\d*_?D[PMN+-]|USB_?D_[PN]|D[+-]|D[PM]|CAN_?[HL]|CAN\d*_[HL]|RS485(?:_[AB+-])?|TXD\d*|RXD\d*|HDMI_\w+|ETH_\w+|MDI[+-]?\d*)(?:$|[_/-])/i;
const ESD_ONLY_DES_RE = /^(?:TVS|ESD)[A-Z0-9_-]*/i;
const ESD_DES_RE = /^(?:D|TVS|ESD|U)[A-Z0-9_-]*/i;
const ESD_TEXT_RE = /(?:TVS|ESD|USBLC|SRV05|TPD|PESD|SMBJ|SMAJ|PRTR|NUP)/i;
const XTAL_DES_RE = /^[YX]\d+/i;
const XTAL_VAL_RE = /(?:MHz|kHz|XTAL|CRYSTAL)/i;
const NON_XTAL_DES_RE = /^(?:U|J|CN|CON|P|TP|H|MH|R|C|L|D|LED|Q|F|FB|SW)\d+/i;
const NON_XTAL_TEXT_RE = /\b(?:CONN(?:ECTOR)?|HEADER|TEST\s*POINT|JACK|SOCKET|USB|MOUNT|HOLE|SWITCH|BUTTON)\b/i;
const HV_AC_NET_RE = /(?:^|[_+-])(?:AC_?[LN]|AC_?LINE|AC_?NEUTRAL|MAINS)(?:$|[_+-])/i;
const HV_NUM_V_RE = /(?:^|[^A-Z0-9]|(?:^|[_+-])(?:AC|DC|HV))(\d{2,4}(?:\.\d{1,2})?)V(AC|DC)?(?=$|[^A-Z0-9]|OUT|IN|SYS|RAW|REG|BUS)/i;
const AC_HINT_RE = /(?:^|[_+-])(?:AC|MAINS)(?:$|[_+-0-9])|VAC(?=$|[^A-Z0-9])/i;
const CAP_TOKEN_RE = /^(?:\d+(?:\.\d+)?|\.\d+)\s*(?:[pnuµμm]f?|f)$|^\d+[pnuµμm]\d+f?$/i;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round5 = (n: number): number => Math.round(n * 1e5) / 1e5;
const normKey = (s: string): string => s.trim().toUpperCase();
const isGroundNet = (net: string): boolean => net.trim().length > 0 && GND_NET_RE.test(net.trim());
const isCopperLayer = (id: number): boolean => id === 1 || id === 2 || (id >= 15 && id <= 46);
const compBlob = (c: ParsedComponent): string => `${c.value} ${c.comment} ${c.manufacturerPart} ${c.deviceName} ${c.description}`;
const isDnp = (c: ParsedComponent): boolean => [c.value, c.comment, c.manufacturerPart, c.supplierPart].some((s) => DNP_RE.test(s));
const isEsdDevice = (c: ParsedComponent): boolean => !isDnp(c) && (ESD_ONLY_DES_RE.test(c.designator) || (ESD_DES_RE.test(c.designator) && ESD_TEXT_RE.test(compBlob(c))));
const distBetween = (a: PcbComponentPlacement, b: PcbComponentPlacement): number => round3(Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm));
const formatCap = (f: number): string => (f >= 1e-6 ? `${round3(f * 1e6)}uF` : f >= 1e-9 ? `${round3(f * 1e9)}nF` : `${round3(f * 1e12)}pF`);

function parsePassiveCapF(comp: ParsedComponent): number | null {
  for (const raw of [comp.value, comp.comment]) {
    if (!raw || raw.startsWith('={')) continue;
    for (const tok of [raw.trim(), ...raw.trim().split(/[\s,/();±%]+/)]) {
      if (!tok || !CAP_TOKEN_RE.test(tok)) continue;
      const norm = tok.replace(/([PNU])F$/i, (_, p: string) => `${p.toLowerCase()}F`).replace(/([PNU])(\d+)F?$/i, (_, p: string, d: string) => `${p.toLowerCase()}${d}`);
      const v = parseEngineeringValue(norm);
      if (v !== null && v > 0 && v <= 100) return v;
    }
  }
  return null;
}

function inferHighVoltagePeakV(netName: string): number | null {
  const n = netName.trim();
  if (!n || isGroundNet(n)) return null;
  const numM = n.match(HV_NUM_V_RE);
  if (numM?.[1]) {
    const parsed = Number.parseFloat(numM[1]);
    if (Number.isFinite(parsed) && parsed >= 24) {
      const isAc = numM[2]?.toUpperCase() === 'AC' || (numM[2]?.toUpperCase() !== 'DC' && AC_HINT_RE.test(n));
      return isAc ? round3(parsed * Math.SQRT2) : parsed;
    }
  }
  const baseV = inferRailVoltageV(n);
  return baseV !== null && baseV >= 24 ? baseV : HV_AC_NET_RE.test(n) ? 325 : null;
}

/** Exact IPC-2221B Table 6-1 minimum conductor clearance (mm) by peak voltage (V) and layer kind. */
export function computeIpc2221ClearanceMm(peakVoltageV: number, layerKind: Ipc2221LayerKind): number {
  if (!Number.isFinite(peakVoltageV)) return 0;
  const [v, b] = [Math.abs(peakVoltageV), IPC2221_BANDS[layerKind]];
  return v <= 30 ? b.b30 : v <= 100 ? b.b100 : v <= 300 ? b.b300 : v <= 500 ? b.b500 : round5(b.b500 + b.slope * (v - 500));
}

function pointToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): { dist: number; cx: number; cy: number } {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq)) : 0;
  const [cx, cy] = [x1 + t * dx, y1 + t * dy];
  return { dist: Math.hypot(px - cx, py - cy), cx, cy };
}
const orient2d = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const onSeg = (ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean =>
  px >= Math.min(ax, bx) - 1e-9 && px <= Math.max(ax, bx) + 1e-9 && py >= Math.min(ay, by) - 1e-9 && py <= Math.max(ay, by) + 1e-9;

function segToSegDist(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number): { dist: number; x: number; y: number } {
  const [o1, o2, o3, o4] = [orient2d(ax1, ay1, ax2, ay2, bx1, by1), orient2d(ax1, ay1, ax2, ay2, bx2, by2), orient2d(bx1, by1, bx2, by2, ax1, ay1), orient2d(bx1, by1, bx2, by2, ax2, ay2)];
  if (((o1 > 1e-12 && o2 < -1e-12) || (o1 < -1e-12 && o2 > 1e-12)) && ((o3 > 1e-12 && o4 < -1e-12) || (o3 < -1e-12 && o4 > 1e-12))) {
    const denom = (ax2 - ax1) * (by2 - by1) - (ay2 - ay1) * (bx2 - bx1);
    const t = Math.abs(denom) > 1e-12 ? ((bx1 - ax1) * (by2 - by1) - (by1 - ay1) * (bx2 - bx1)) / denom : 0.5;
    return { dist: 0, x: ax1 + t * (ax2 - ax1), y: ay1 + t * (ay2 - ay1) };
  }
  const touches: Array<[number, number, number, number, number, number, number]> = [
    [o1, ax1, ay1, ax2, ay2, bx1, by1], [o2, ax1, ay1, ax2, ay2, bx2, by2],
    [o3, bx1, by1, bx2, by2, ax1, ay1], [o4, bx1, by1, bx2, by2, ax2, ay2],
  ];
  for (const [o, x1, y1, x2, y2, px, py] of touches) if (Math.abs(o) <= 1e-12 && onSeg(x1, y1, x2, y2, px, py)) return { dist: 0, x: px, y: py };
  const best = [
    { ...pointToSeg(ax1, ay1, bx1, by1, bx2, by2), px: ax1, py: ay1 }, { ...pointToSeg(ax2, ay2, bx1, by1, bx2, by2), px: ax2, py: ay2 },
    { ...pointToSeg(bx1, by1, ax1, ay1, ax2, ay2), px: bx1, py: by1 }, { ...pointToSeg(bx2, by2, ax1, ay1, ax2, ay2), px: bx2, py: by2 },
  ].reduce((a, b) => (b.dist < a.dist ? b : a));
  return { dist: best.dist, x: (best.px + best.cx) / 2, y: (best.py + best.cy) / 2 };
}

function segToBoxDist(s: CopperSegmentMm, b: Box2DMm): { dist: number; x: number; y: number } {
  const inBox = (x: number, y: number): boolean => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
  if (inBox(s.x1Mm, s.y1Mm)) return { dist: 0, x: s.x1Mm, y: s.y1Mm };
  if (inBox(s.x2Mm, s.y2Mm)) return { dist: 0, x: s.x2Mm, y: s.y2Mm };
  return ([[b.minX, b.minY, b.maxX, b.minY], [b.maxX, b.minY, b.maxX, b.maxY], [b.maxX, b.maxY, b.minX, b.maxY], [b.minX, b.maxY, b.minX, b.minY]] as const)
    .map(([x1, y1, x2, y2]) => segToSegDist(s.x1Mm, s.y1Mm, s.x2Mm, s.y2Mm, x1, y1, x2, y2))
    .reduce((a, c) => (c.dist < a.dist ? c : a));
}

function boxToBoxDist(a: Box2DMm, b: Box2DMm): { dist: number; x: number; y: number } {
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const [dx, dy] = [Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY)];
  const [cxA, cyA] = [clamp((b.minX + b.maxX) / 2, a.minX, a.maxX), clamp((b.minY + b.maxY) / 2, a.minY, a.maxY)];
  return { dist: Math.hypot(dx, dy), x: (cxA + clamp(cxA, b.minX, b.maxX)) / 2, y: (cyA + clamp(cyA, b.minY, b.maxY)) / 2 };
}

type HvPrim = { kind: 'seg'; net: string; layerId: number; box: Box2DMm; seg: CopperSegmentMm } | { kind: 'pad'; net: string; layerId: number; box: Box2DMm };
function primEdgeClearance(a: HvPrim, b: HvPrim): { clearanceMm: number; x: number; y: number } {
  if (a.kind === 'seg' && b.kind === 'seg') {
    const r = segToSegDist(a.seg.x1Mm, a.seg.y1Mm, a.seg.x2Mm, a.seg.y2Mm, b.seg.x1Mm, b.seg.y1Mm, b.seg.x2Mm, b.seg.y2Mm);
    return { clearanceMm: Math.max(0, r.dist - a.seg.widthMm / 2 - b.seg.widthMm / 2), x: r.x, y: r.y };
  }
  if (a.kind === 'seg' && b.kind === 'pad') { const r = segToBoxDist(a.seg, b.box); return { clearanceMm: Math.max(0, r.dist - a.seg.widthMm / 2), x: r.x, y: r.y }; }
  if (a.kind === 'pad' && b.kind === 'seg') { const r = segToBoxDist(b.seg, a.box); return { clearanceMm: Math.max(0, r.dist - b.seg.widthMm / 2), x: r.x, y: r.y }; }
  const r = boxToBoxDist(a.box, b.box);
  return { clearanceMm: r.dist, x: r.x, y: r.y };
}

function nearestPlaced(origin: PcbComponentPlacement, candidates: ParsedComponent[], placementByDes: Map<string, PcbComponentPlacement>): { comp: ParsedComponent; distMm: number; pos: PcbComponentPlacement } | null {
  if (!Number.isFinite(origin.xMm) || !Number.isFinite(origin.yMm)) return null;
  let best: { comp: ParsedComponent; distMm: number; pos: PcbComponentPlacement } | null = null;
  for (const comp of candidates) {
    const pos = placementByDes.get(normKey(comp.designator));
    if (!pos || !Number.isFinite(pos.xMm) || !Number.isFinite(pos.yMm)) continue;
    const distMm = distBetween(origin, pos);
    if (Number.isFinite(distMm) && (!best || distMm < best.distMm)) best = { comp, distMm, pos };
  }
  return best;
}

function makeMetric(ruleId: string, name: string, checked: number, ruleFindings: AutoBoardFinding[]): AutoBoardRuleMetric {
  const errors = ruleFindings.filter((f) => f.severity === 'error').length;
  const warnings = ruleFindings.filter((f) => f.severity === 'warn').length;
  return { ruleId, name, checked, warnings, errors, status: errors > 0 ? 'FAIL' : warnings > 0 ? 'WARN' : checked === 0 ? 'SKIPPED' : 'PASS' };
}

/** Pure zero-config, task-agnostic automatic PCB EMC / PI / Safety auditor (INV-SDD-1). */
export function evaluateAutoBoardRules(input: AutoBoardAuditInput): AutoBoardAuditResult {
  const profile: DeratingProfile = input.profile ?? 'desktop';
  if (!input.pcb || !input.netlist) {
    const missing = [!input.netlist ? 'netlist' : null, !input.pcb ? 'pcb' : null].filter(Boolean).join(' and ');
    return { status: 'SKIPPED', passed: true, profile, rulesChecked: 0, rulesFailed: 0, warningCount: 0, errorCount: 0, ruleMetrics: [], findings: [], summary: `Auto board EMC/PI/Safety audit skipped: missing ${missing}.` };
  }

  const { netlist, pcb, stackup } = input;
  const limits = PROFILE_LIMITS[profile];
  const comps = [...netlist.componentsByDesignator.values()].sort((a, b) => a.designator.localeCompare(b.designator, undefined, { numeric: true }));
  const compNets = new Map<string, string[]>();
  const padNetMap = new Map<string, string>();
  for (const c of comps) {
    compNets.set(c.designator, [...new Set(c.pins.map((p) => p.net.trim()).filter(Boolean))].sort());
    for (const p of c.pins) if (p.net.trim()) padNetMap.set(`${normKey(c.designator)}::${normKey(p.number)}`, p.net.trim());
  }
  const placementByDes = new Map<string, PcbComponentPlacement>();
  for (const p of pcb.components ?? []) placementByDes.set(normKey(p.designator), p);
  for (const [k, p] of Object.entries(pcb.componentsByDesignator ?? {})) placementByDes.set(normKey(k), p);
  const bodyByDes = new Map<string, WorldComponentBodyMm>();
  for (const b of pcb.deep?.componentBodies ?? []) bodyByDes.set(normKey(b.designator), b);

  // Rule 1: IC Decoupling Capacitor Proximity
  const decapFindings: AutoBoardFinding[] = [];
  let decapChecked = 0;
  const caps = comps.filter((c) => /^C\d+/i.test(c.designator) && !isDnp(c)).map((c) => {
    const nets = compNets.get(c.designator) ?? [];
    const capF = parsePassiveCapF(c);
    return { comp: c, nets, hasGnd: nets.some(isGroundNet), capF, isDecapVal: capF === null || (capF >= 1e-9 * (1 - 1e-9) && capF <= 4.7e-6 * (1 + 1e-9)) };
  });
  for (const ic of comps) {
    if (!/^U\d+/i.test(ic.designator) || isDnp(ic) || EXCLUDED_IC_TEXT_RE.test(compBlob(ic)) || ESD_TEXT_RE.test(compBlob(ic))) continue;
    const nets = compNets.get(ic.designator) ?? [];
    const powerRails = nets.some(isGroundNet) ? nets.filter((n) => (inferRailVoltageV(n) ?? 0) > 0) : [];
    if (powerRails.length === 0) continue;
    const icPos = placementByDes.get(normKey(ic.designator));
    const body = bodyByDes.get(normKey(ic.designator));
    const halfCourtyardMm = body ? Math.max(0, body.box.maxX - body.box.minX, body.box.maxY - body.box.minY) / 2 : 0;
    const limitMm = round3(limits.decapMaxMm + halfCourtyardMm);
    for (const rail of powerRails) {
      decapChecked += 1;
      const railCaps = caps.filter((c) => c.hasGnd && c.isDecapVal && c.nets.includes(rail)).map((c) => c.comp);
      const best = icPos && railCaps.length > 0 ? nearestPlaced(icPos, railCaps, placementByDes) : null;
      if (railCaps.length === 0 || (icPos && !best)) {
        const why = railCaps.length === 0 ? 'no decoupling capacitor (1nF–4.7uF) to ground' : 'no placed decoupling capacitor on PCB';
        decapFindings.push({ severity: 'warn', code: 'AUTO_DECAP_MISSING', location: `${ic.designator} (${rail})`, designator: ic.designator, net: rail, limitMm, ...(icPos ? { xMm: icPos.xMm, yMm: icPos.yMm } : {}), message: `Active IC ${ic.designator} on rail ${rail} has ${why}.` });
      } else if (icPos && best && best.distMm > limitMm + 1e-4) {
        const sev = profile !== 'desktop' && best.distMm > limitMm * 1.5 + 1e-4 ? 'error' : 'warn';
        decapFindings.push({ severity: sev, code: 'AUTO_DECAP_DISTANCE', location: `${ic.designator} (${rail}) -> ${best.comp.designator}`, designator: ic.designator, net: rail, measuredMm: best.distMm, limitMm, xMm: icPos.xMm, yMm: icPos.yMm, message: `IC ${ic.designator} nearest ${rail} decap ${best.comp.designator} is ${best.distMm}mm away (limit ${limitMm}mm${halfCourtyardMm > 0 ? `, incl. ${round3(halfCourtyardMm)}mm courtyard` : ''}).` });
      }
    }
  }

  // Rule 2: USB / External Interface ESD Proximity
  const esdFindings: AutoBoardFinding[] = [];
  let esdChecked = 0;
  const esdDevs = comps.filter(isEsdDevice);
  for (const conn of comps) {
    if (!EXT_CONN_DES_RE.test(conn.designator) || isDnp(conn)) continue;
    const nets = compNets.get(conn.designator) ?? [];
    const dataNets = nets.filter((n) => EXT_DATA_NET_RE.test(n));
    if (dataNets.length === 0 && !EXT_CONN_VAL_RE.test(compBlob(conn))) continue;
    const sigNets = dataNets.length > 0 ? dataNets : nets.filter((n) => !isGroundNet(n) && (inferRailVoltageV(n) ?? 0) <= 0 && !NAMED_POWER_RAIL_RE.test(n));
    const usbNets = nets.filter((n) => USB_DATA_NET_RE.test(n));
    const matchingEsds = esdDevs.filter((e) => (compNets.get(e.designator) ?? []).some((n) => sigNets.includes(n)));
    const connPos = placementByDes.get(normKey(conn.designator));
    if (usbNets.length > 0 && !esdDevs.some((e) => (compNets.get(e.designator) ?? []).some((n) => usbNets.includes(n)))) {
      esdChecked += 1;
      esdFindings.push({ severity: 'warn', code: 'AUTO_ESD_MISSING', location: conn.designator, designator: conn.designator, net: usbNets[0], limitMm: limits.esdMaxMm, ...(connPos ? { xMm: connPos.xMm, yMm: connPos.yMm } : {}), message: `External USB connector ${conn.designator} (${usbNets.join(', ')}) has no ESD/TVS protection device.` });
    }
    if (matchingEsds.length > 0 && connPos) {
      esdChecked += 1;
      let worst: { comp: ParsedComponent; net: string; distMm: number; pos: PcbComponentPlacement } | null = null;
      for (const net of sigNets) {
        const bestForNet = nearestPlaced(connPos, matchingEsds.filter((e) => (compNets.get(e.designator) ?? []).includes(net)), placementByDes);
        if (bestForNet && (!worst || bestForNet.distMm > worst.distMm)) worst = { ...bestForNet, net };
      }
      if (worst && worst.distMm > limits.esdMaxMm + 1e-4) {
        esdFindings.push({ severity: worst.distMm > limits.esdMaxMm * 1.5 + 1e-4 ? 'error' : 'warn', code: 'AUTO_ESD_DISTANCE', location: `${conn.designator} -> ${worst.comp.designator}`, designator: worst.comp.designator, net: worst.net, measuredMm: worst.distMm, limitMm: limits.esdMaxMm, xMm: worst.pos.xMm, yMm: worst.pos.yMm, message: `ESD device ${worst.comp.designator} on ${worst.net} is ${worst.distMm}mm from connector ${conn.designator} (limit ${limits.esdMaxMm}mm).` });
      }
    }
  }

  // Rule 3: Crystal / Oscillator Proximity & Load-Cap Symmetry
  const xtalFindings: AutoBoardFinding[] = [];
  let xtalChecked = 0;
  for (const xtal of comps) {
    if (isDnp(xtal) || NON_XTAL_DES_RE.test(xtal.designator) || NON_XTAL_TEXT_RE.test(compBlob(xtal))) continue;
    if (!XTAL_DES_RE.test(xtal.designator) && !XTAL_VAL_RE.test(`${xtal.value} ${xtal.comment} ${xtal.deviceName}`)) continue;
    const sigNets = (compNets.get(xtal.designator) ?? []).filter((n) => !isGroundNet(n) && (inferRailVoltageV(n) ?? 0) <= 0 && !NAMED_POWER_RAIL_RE.test(n));
    if (sigNets.length === 0) continue;
    const xtalPos = placementByDes.get(normKey(xtal.designator));
    for (const ic of comps) {
      if (!/^U\d+/i.test(ic.designator) || isDnp(ic)) continue;
      const shared = (compNets.get(ic.designator) ?? []).filter((n) => sigNets.includes(n));
      const icPos = placementByDes.get(normKey(ic.designator));
      if (shared.length === 0 || !xtalPos || !icPos) continue;
      xtalChecked += 1;
      const d = distBetween(xtalPos, icPos);
      if (d > limits.xtalMaxMm + 1e-4) {
        xtalFindings.push({ severity: d > limits.xtalMaxMm * 1.5 + 1e-4 ? 'error' : 'warn', code: 'AUTO_XTAL_DISTANCE', location: `${xtal.designator} -> ${ic.designator}`, designator: xtal.designator, net: shared[0], measuredMm: d, limitMm: limits.xtalMaxMm, xMm: xtalPos.xMm, yMm: xtalPos.yMm, message: `Crystal ${xtal.designator} is ${d}mm from IC ${ic.designator} on ${shared[0]} (limit ${limits.xtalMaxMm}mm).` });
      }
    }
    const loadCaps = caps.filter((c) => c.hasGnd && c.capF !== null && c.nets.some((n) => sigNets.includes(n)));
    if (loadCaps.length >= 2) {
      xtalChecked += 1;
      const minC = loadCaps.reduce((a, b) => (b.capF! < a.capF! ? b : a));
      const maxC = loadCaps.reduce((a, b) => (b.capF! > a.capF! ? b : a));
      if (maxC.capF! / minC.capF! > 1.05 + 1e-9) {
        const diffPct = round3(((maxC.capF! - minC.capF!) / minC.capF!) * 100);
        xtalFindings.push({ severity: 'error', code: 'AUTO_XTAL_LOAD_MISMATCH', location: `${xtal.designator} (${minC.comp.designator}/${maxC.comp.designator})`, designator: xtal.designator, net: sigNets[0], ...(xtalPos ? { xMm: xtalPos.xMm, yMm: xtalPos.yMm } : {}), message: `Crystal ${xtal.designator} load capacitors mismatch by ${diffPct}% (>5%): ${minC.comp.designator}=${formatCap(minC.capF!)} vs ${maxC.comp.designator}=${formatCap(maxC.capF!)}.` });
      }
    }
  }

  // Rule 4: IPC-2221B High-Voltage Rail Clearance Check
  const hvFindings: AutoBoardFinding[] = [];
  let hvChecked = 0;
  const hvVoltageByNet = new Map<string, number>();
  for (const net of new Set<string>([...netlist.nets.keys(), ...Object.keys(pcb.tracksByNet ?? {}), ...(pcb.deep?.segments ?? []).map((s) => s.netName)])) {
    const v = inferHighVoltagePeakV(net);
    if (v !== null && v >= 24) hvVoltageByNet.set(net, v);
  }
  const [prims, hvNets] = [[], [...hvVoltageByNet.keys()].sort()] as [HvPrim[], string[]];
  if (hvNets.length > 0 && pcb.deep) {
    for (const seg of pcb.deep.segments ?? []) {
      if (!seg.netName) continue;
      const hw = seg.widthMm / 2;
      prims.push({ kind: 'seg', net: seg.netName, layerId: seg.layerId, seg, box: { minX: Math.min(seg.x1Mm, seg.x2Mm) - hw, minY: Math.min(seg.y1Mm, seg.y2Mm) - hw, maxX: Math.max(seg.x1Mm, seg.x2Mm) + hw, maxY: Math.max(seg.y1Mm, seg.y2Mm) + hw } });
    }
    for (const pad of pcb.deep.worldPads ?? []) {
      const net = padNetMap.get(`${normKey(pad.designator)}::${normKey(pad.padNum)}`);
      if (net) prims.push({ kind: 'pad', net, layerId: pad.layerId, box: pad.box });
    }
    const hvNetsWithGeom = hvNets.filter((n) => prims.some((p) => p.net === n));
    hvChecked = hvNetsWithGeom.length;
    const worstByPair = new Map<string, { hvNet: string; otherNet: string; peakV: number; rawMm: number; measuredMm: number; limitMm: number; xMm: number; yMm: number; kind: Ipc2221LayerKind }>();
    for (const hvNet of hvNetsWithGeom) {
      const hvV = hvVoltageByNet.get(hvNet)!;
      for (const a of prims.filter((p) => p.net === hvNet)) {
        for (const b of prims) {
          if (b.net === hvNet || (a.layerId !== b.layerId && a.layerId !== 12 && b.layerId !== 12)) continue;
          const otherHvV = hvVoltageByNet.get(b.net);
          if (otherHvV !== undefined && (otherHvV > hvV || (otherHvV === hvV && b.net < hvNet))) continue;
          const lKind: Ipc2221LayerKind = (a.layerId >= 15 && a.layerId <= 46) || (b.layerId >= 15 && b.layerId <= 46) ? 'internal' : limits.hvOuterLayerKind;
          const reqMm = computeIpc2221ClearanceMm(hvV, lKind);
          if (a.box.maxX + reqMm < b.box.minX || b.box.maxX + reqMm < a.box.minX || a.box.maxY + reqMm < b.box.minY || b.box.maxY + reqMm < a.box.minY) continue;
          const { clearanceMm, x, y } = primEdgeClearance(a, b);
          if (clearanceMm + 1e-4 < reqMm) {
            const prev = worstByPair.get(`${hvNet}::${b.net}`);
            if (!prev || clearanceMm < prev.rawMm) worstByPair.set(`${hvNet}::${b.net}`, { hvNet, otherNet: b.net, peakV: hvV, rawMm: clearanceMm, measuredMm: round3(clearanceMm), limitMm: round3(reqMm), xMm: round3(x), yMm: round3(y), kind: lKind });
          }
        }
      }
    }
    for (const v of [...worstByPair.values()].sort((a, b) => `${a.hvNet}:${a.otherNet}`.localeCompare(`${b.hvNet}:${b.otherNet}`))) {
      hvFindings.push({ severity: 'error', code: 'AUTO_HV_CLEARANCE', location: `${v.hvNet} <-> ${v.otherNet}`, net: v.hvNet, measuredMm: v.measuredMm, limitMm: v.limitMm, xMm: v.xMm, yMm: v.yMm, message: `IPC-2221B clearance violation between ${v.hvNet} (${v.peakV}Vpk) and ${v.otherNet}: edge-to-edge ${v.measuredMm}mm < required ${v.limitMm}mm (${v.kind}).` });
    }
  }

  // Rule 5: Power-Rail Narrow-Neck & Via-Stitching Check
  const pwrFindings: AutoBoardFinding[] = [];
  let pwrChecked = 0;
  for (const stats of Object.values(pcb.tracksByNet ?? {}).sort((a, b) => a.netName.localeCompare(b.netName))) {
    if (!Number.isFinite(stats.segmentCount) || stats.segmentCount <= 0) continue;
    const isPwr = isGroundNet(stats.netName) || (inferRailVoltageV(stats.netName) ?? 0) > 0 || inferHighVoltagePeakV(stats.netName) !== null || NAMED_POWER_RAIL_RE.test(stats.netName);
    if (!isPwr) continue;
    pwrChecked += 1;
    if (!Number.isFinite(stats.minWidthMm) || stats.minWidthMm <= 0) {
      pwrFindings.push({ severity: 'error', code: 'AUTO_POWER_TRACK_NECK', location: stats.netName, net: stats.netName, limitMm: limits.minPowerWidthMm, message: `Power rail ${stats.netName} has invalid/non-finite measured minimum trace width (${String(stats.minWidthMm)}mm; required >= ${limits.minPowerWidthMm}mm for ${profile}).` });
    } else if (stats.minWidthMm + 1e-4 < limits.minPowerWidthMm) {
      const narrowSeg = (pcb.deep?.segments ?? []).filter((s) => s.netName === stats.netName && Number.isFinite(s.widthMm) && s.widthMm > 0).reduce<CopperSegmentMm | null>((a, b) => (!a || b.widthMm < a.widthMm ? b : a), null);
      const xy = narrowSeg && [narrowSeg.x1Mm, narrowSeg.y1Mm, narrowSeg.x2Mm, narrowSeg.y2Mm].every(Number.isFinite) ? { xMm: round3((narrowSeg.x1Mm + narrowSeg.x2Mm) / 2), yMm: round3((narrowSeg.y1Mm + narrowSeg.y2Mm) / 2) } : {};
      pwrFindings.push({ severity: stats.minWidthMm + 1e-4 < 0.15 ? 'error' : 'warn', code: 'AUTO_POWER_TRACK_NECK', location: stats.netName, net: stats.netName, measuredMm: round3(stats.minWidthMm), limitMm: limits.minPowerWidthMm, ...xy, message: `Power rail ${stats.netName} minimum trace width ${round3(stats.minWidthMm)}mm is below ${limits.minPowerWidthMm}mm (${profile}).` });
    }
    const copperLayers = (stats.layersUsed ?? []).filter(isCopperLayer);
    if (!Number.isFinite(stats.viaCount) || stats.viaCount < 0) {
      pwrFindings.push({ severity: 'error', code: 'AUTO_POWER_SINGLE_VIA', location: stats.netName, net: stats.netName, message: `Power rail ${stats.netName} has invalid/non-finite via count (${String(stats.viaCount)}).` });
    } else if (copperLayers.length >= 2 && stats.viaCount === 1) {
      pwrFindings.push({ severity: 'warn', code: 'AUTO_POWER_SINGLE_VIA', location: stats.netName, net: stats.netName, message: `Power rail ${stats.netName} spans ${copperLayers.length} copper layers (${copperLayers.join(', ')}) with only 1 via; add parallel stitching vias.` });
    }
  }

  const ruleMetrics: AutoBoardRuleMetric[] = [
    makeMetric('AUTO_DECAP', 'IC Decoupling Capacitor Proximity', decapChecked, decapFindings),
    makeMetric('AUTO_ESD', 'External Interface ESD Proximity', esdChecked, esdFindings),
    makeMetric('AUTO_XTAL', 'Crystal Proximity & Load-Cap Symmetry', xtalChecked, xtalFindings),
    makeMetric('AUTO_HV_CLEARANCE', 'IPC-2221B High-Voltage Rail Clearance', hvChecked, hvFindings),
    makeMetric('AUTO_POWER_INTEGRITY', 'Power-Rail Width & Via Stitching', pwrChecked, pwrFindings),
  ];
  const findings = [...decapFindings, ...esdFindings, ...xtalFindings, ...hvFindings, ...pwrFindings];
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warn').length;
  const rulesChecked = ruleMetrics.reduce((s, m) => s + m.checked, 0);
  const rulesFailed = ruleMetrics.filter((m) => m.errors > 0).length;
  const status: AutoBoardRuleStatus = errorCount > 0 ? 'FAIL' : warningCount > 0 ? 'WARN' : 'PASS';
  return { status, passed: status !== 'FAIL', profile, rulesChecked, rulesFailed, warningCount, errorCount, ruleMetrics, findings, summary: `Auto board EMC/PI/Safety audit ${status} (${profile}${stackup ? `, ${stackup.copperLayerCount}L` : ''}; checked=${rulesChecked}, errors=${errorCount}, warnings=${warningCount}).` };
}
