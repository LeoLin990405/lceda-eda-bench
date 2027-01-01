import type { ParsedComponent, ParsedNetlist } from './netlist-parser.js';
import { parseEngineeringValue } from './spice-sim.js';

export type RegulatorTopology = 'ldo' | 'buck' | 'boost' | 'buck_boost' | 'charger' | 'pmic' | 'unknown';

export interface FeedbackDividerInfo {
  fbNet: string;
  rTopDesignator: string;
  rTopOhm: number;
  rBotDesignator: string;
  rBotOhm: number;
  vRefV: number;
  computedVoutV: number;
  voltageMismatchPct: number | null;
  mismatchWarning: boolean;
}

export interface PowerTreeNode {
  designator: string;
  partName: string;
  footprint: string;
  topology: RegulatorTopology;
  inputRail: string;
  outputRail: string;
  inputVoltageV: number | null;
  namedOutputVoltageV: number | null;
  computedVoutV: number | null;
  effectiveOutputVoltageV: number | null;
  voltageMismatchPct: number | null;
  feedbackDivider: FeedbackDividerInfo | null;
  assumedLoadMa: number;
  efficiency: number | null;
  powerDissW: number | null;
  thetaJaCPerW: number;
  estimatedTjC: number | null;
  thermalWarning: boolean;
  warnings: string[];
}

export interface PowerTreeAnalysis {
  ambientTempC: number;
  assumedLoadMa: number;
  rails: Record<string, number>;
  nodes: PowerTreeNode[];
  warnings: string[];
}

export interface AnalogRcStage {
  id: string;
  kind: 'low_pass' | 'high_pass';
  resistorDesignator: string;
  capacitorDesignator: string;
  resistanceOhm: number;
  capacitanceF: number;
  inputNet: string;
  outputNet: string;
  groundNet: string;
  calculatedCutoffHz: number;
  tauUs: number;
}

export interface ExtractPowerTreeOptions { ambientTempC?: number; assumedLoadMa?: number; switchingEfficiency?: number; }
type TwoPinPassive = { designator: string; value: number; netA: string; netB: string };

const GND_NET_RE = /(?:^|[_+-])(?:[adps]?gnd|vss|0v)(?:$|[_+-])/i;
const PRIMARY_RAIL_RE = /^(?:[+-]?(?:\d+V\d*|\d+\.\d+V)|(?:VCC|VDD|VBUS|VIN|VSYS|VBAT|PWR)(?:[_+-].*)?)$/i;
const FILTERED_NET_RE = /(?:FILT|RC|LPF|HPF|AVDD|VDDA|AREF|VREF|ANA|SMOOTH|DELAY|RST|RESET)/i;
const IC_DES_RE = /^(?:U|VR|REG|IC)\d+/i;
const STRICT_VIN_RE = /^(?:VIN|V_?IN|PVIN|AVIN|IN|IN\d*)$/i;
const LOOSE_VIN_RE = /^(?:VIN|V_?IN|PVIN|AVIN|IN|IN\d*|VCC|VDD_?IN|VBUS|SUPPLY)$/i;
const VOUT_PIN_RE = /^(?:VOUT|V_?OUT|OUT|OUT\d*|VO|VREG|BAT|VBAT)$/i;
const SW_PIN_RE = /^(?:SW|LX|PH|SW\d*)$/i;
const FB_PIN_RE = /^(?:FB|VFB|V_?FB|ADJ|VSENSE|ADJ\/GND|GND\/ADJ)$/i;

const REG_PATTERNS: ReadonlyArray<[RegulatorTopology, RegExp]> = [
  ['buck_boost', /(?:^|[^A-Z0-9])(?:(?:TPS63|RT6154|LTC3115)\w*|BUCK[-_ ]?BOOST\b)/i],
  ['charger', /(?:^|[^A-Z0-9])(?:(?:TP4056|TP4057|MCP73831|BQ24|BQ25|IP5306|CN3791)\w*|CHARGER\b)/i],
  ['pmic', /(?:^|[^A-Z0-9])(?:(?:RK809|AXP\d+|TPS65)\w*|PMIC\b)/i],
  ['boost', /(?:^|[^A-Z0-9])(?:(?:LM27313|MT3608|TPS61|SX1308|XL6009)\w*|BOOST\b)/i],
  ['buck', /(?:^|[^A-Z0-9])(?:(?:TPS54|TPS62|LM2596|TLV62|MIC28|SY8089|SY8088|SY8113|MP1584|MP2307|MP2315|MP1482|MP2451|XL4015|JW5068|RY8411)\w*|BUCK\b)/i],
  ['ldo', /(?:^|[^A-Z0-9])(?:(?:AMS1117|LM1117|LD1117|LM317|AZ1117|NCP1117|ME6211|XC6206|RT9013|AP2112|MIC52\d+|TPS7[A\d]\w*|TLV7\w*|LP2985|HT73\d+|SGM2019|MCP1700|MCP1825|SPX3819)\w*|LDO\b)/i],
];

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const isGroundNet = (net: string): boolean => net.trim().length > 0 && GND_NET_RE.test(net.trim());
const compBlob = (c: ParsedComponent): string => `${c.value} ${c.comment} ${c.manufacturerPart} ${c.deviceName} ${c.description}`;
const sortedComponents = (nl: ParsedNetlist): ParsedComponent[] =>
  [...nl.componentsByDesignator.values()].sort((a, b) => a.designator.localeCompare(b.designator, undefined, { numeric: true }));

function parsePassiveValue(comp: ParsedComponent): number | null {
  for (const raw of [comp.value, comp.comment]) {
    if (!raw || raw.startsWith('={')) continue;
    const v = parseEngineeringValue(raw) ?? parseEngineeringValue(raw.trim().split(/[\s,/]+/)[0] ?? '');
    if (v !== null && v > 0) return v;
  }
  return null;
}

function getPartName(comp: ParsedComponent): string {
  for (const raw of [comp.value, comp.comment, comp.manufacturerPart, comp.deviceName]) {
    const s = raw.trim();
    if (s && !s.startsWith('={')) return s;
  }
  return comp.designator;
}

/** Infers nominal DC rail voltage (V) from a net name (VBUS -> 5.0V, VDD_3V3 -> 3.3V, VBAT -> 3.7V). */
export function inferRailVoltageV(netName: string): number | null {
  const n = netName.trim();
  if (!n) return null;
  if (isGroundNet(n)) return 0;
  const xvy = n.match(/(?:^|[^0-9])(\d{1,2})V(\d{1,2})(?=$|[^0-9])/i);
  if (xvy?.[1] && xvy[2]) return Number.parseFloat(`${xvy[1]}.${xvy[2]}`);
  const decV = n.match(/(?:^|[^0-9])(\d{1,2}\.\d{1,2})V(?=$|[^A-Z0-9]|_)/i);
  if (decV?.[1]) return Number.parseFloat(decV[1]);
  const intV = n.match(/(?:^|[^0-9])(\d{1,2})V(?=$|[^A-Z0-9]|OUT|IN|SYS|RAW|REG|BUS)/i);
  if (intV?.[1]) return Number.parseFloat(intV[1]);
  if (/VBUS/i.test(n)) return 5.0;
  return /VBAT|BATT|LI_?ION|BAT\+/i.test(n) ? 3.7 : null;
}

function classifyRegulator(comp: ParsedComponent): RegulatorTopology | null {
  if (!IC_DES_RE.test(comp.designator)) return null;
  const blob = compBlob(comp);
  for (const [topo, re] of REG_PATTERNS) if (re.test(blob)) return topo;
  const hasVin = comp.pins.some((p) => STRICT_VIN_RE.test(p.name));
  const hasOut = comp.pins.some((p) => VOUT_PIN_RE.test(p.name) || SW_PIN_RE.test(p.name) || FB_PIN_RE.test(p.name));
  return hasVin && hasOut ? (comp.pins.some((p) => SW_PIN_RE.test(p.name)) ? 'buck' : 'ldo') : null;
}

function inferThetaJaCPerW(fp: string): number {
  const u = fp.toUpperCase();
  if (/SOT[-_ ]?223/.test(u)) return 60;
  if (/SOT[-_ ]?23/.test(u)) return 200;
  if (/SOIC[-_ ]?8|SOP[-_ ]?8|SO[-_ ]?8/.test(u)) return 110;
  return /[VW]?[QD]FN/.test(u) ? 45 : 90;
}

function inferVrefV(comp: ParsedComponent): number {
  const blob = compBlob(comp);
  if (/1117|LM317/i.test(blob)) return 1.25;
  if (/TLV62|SY8089|SY8088|SY8113|MIC28|MT3608/i.test(blob)) return 0.6;
  if (/TPS54|TPS62|MP1584|MP2307|MP2315|MP1482/i.test(blob)) return 0.8;
  if (/LM2596|LM27313/i.test(blob)) return 1.23;
  const m = blob.match(/(?:Vref|参考电压)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*V/i);
  const parsed = m?.[1] ? Number.parseFloat(m[1]) : NaN;
  return Number.isFinite(parsed) && parsed >= 0.2 && parsed <= 5 ? parsed : 0.8;
}

function inferFixedVoutV(comp: ParsedComponent): number | null {
  const blob = `${comp.value} ${comp.comment} ${comp.manufacturerPart} ${comp.deviceName}`;
  if (/ADJ/i.test(blob)) return null;
  const dec = blob.match(/[-_](\d\.\d{1,2})(?=$|[^0-9])/);
  if (dec?.[1]) return Number.parseFloat(dec[1]);
  const code = blob.match(/(?:1117|6211|6206|9013|2112|73|5219|5205)[A-Z-]*?(12|15|18|25|28|30|33|50)(?=$|[^0-9])/i);
  if (code?.[1]) return Number.parseInt(code[1], 10) / 10;
  const desc = comp.description.match(/(?:输出电压|Output Voltage)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*V/i);
  if (desc?.[1]) return Number.parseFloat(desc[1]);
  return /TP4056|TP4057|MCP73831/i.test(blob) ? 4.2 : null;
}

function collectPassives(comps: ParsedComponent[], prefixRe: RegExp): TwoPinPassive[] {
  const out: TwoPinPassive[] = [];
  for (const c of comps) {
    if (!prefixRe.test(c.designator) || c.pins.length < 2) continue;
    const [nA, nB] = [c.pins[0]!.net, c.pins[1]!.net];
    const value = nA && nB && nA !== nB ? parsePassiveValue(c) : null;
    if (value !== null) out.push({ designator: c.designator, value, netA: nA, netB: nB });
  }
  return out;
}

function followSeriesNet(comps: ParsedComponent[], fromNet: string, excludeNet: string, prefixRe: RegExp): string | null {
  for (const c of comps) {
    if (!prefixRe.test(c.designator) || c.pins.length < 2) continue;
    const [nA, nB] = [c.pins[0]!.net, c.pins[1]!.net];
    const other = nA === fromNet ? nB : nB === fromNet ? nA : '';
    if (other && other !== fromNet && other !== excludeNet && !isGroundNet(other)) return other;
  }
  return null;
}

function findFeedbackDivider(
  comp: ParsedComponent, outputRail: string, inputRail: string, resistors: TwoPinPassive[],
): { divider: FeedbackDividerInfo; inferredOutputRail: string } | null {
  const fbNet = comp.pins.find((p) => FB_PIN_RE.test(p.name) && p.net && !isGroundNet(p.net))?.net;
  if (!fbNet) return null;
  const rBot = resistors.find((r) => (r.netA === fbNet && isGroundNet(r.netB)) || (r.netB === fbNet && isGroundNet(r.netA)));
  if (!rBot) return null;
  let resolvedOut = outputRail;
  let rTop = resistors.find((r) => (r.netA === fbNet && r.netB === outputRail) || (r.netB === fbNet && r.netA === outputRail));
  if (!rTop) {
    rTop = resistors.find((r) => {
      const other = r.netA === fbNet ? r.netB : r.netB === fbNet ? r.netA : '';
      return other !== '' && !isGroundNet(other) && other !== inputRail && r.designator !== rBot.designator;
    });
    if (rTop) resolvedOut = rTop.netA === fbNet ? rTop.netB : rTop.netA;
  }
  if (!rTop) return null;
  const vRefV = inferVrefV(comp);
  const computedVoutV = round3(vRefV * (1 + rTop.value / rBot.value));
  const namedV = inferRailVoltageV(resolvedOut);
  const voltageMismatchPct = namedV !== null && namedV > 0 ? round2((Math.abs(computedVoutV - namedV) / namedV) * 100) : null;
  return {
    inferredOutputRail: resolvedOut,
    divider: {
      fbNet, rTopDesignator: rTop.designator, rTopOhm: rTop.value, rBotDesignator: rBot.designator, rBotOhm: rBot.value,
      vRefV, computedVoutV, voltageMismatchPct, mismatchWarning: voltageMismatchPct !== null && voltageMismatchPct > 5,
    },
  };
}

/** Extracts power tree edges, feedback divider Vout back-calculations, and thermal dissipation/Tj estimates. */
export function extractPowerTree(netlist: ParsedNetlist, opts: ExtractPowerTreeOptions = {}): PowerTreeAnalysis {
  const ambientTempC = opts.ambientTempC ?? 25;
  const assumedLoadMa = opts.assumedLoadMa ?? 200;
  const requestedEta = opts.switchingEfficiency ?? 0.88;
  const validSwitchingEta = Number.isFinite(requestedEta) && requestedEta > 0 && requestedEta <= 1;
  const comps = sortedComponents(netlist);
  const resistors = collectPassives(comps, /^R\d+/i);
  const rails: Record<string, number> = {};
  for (const net of netlist.nets.keys()) { const v = inferRailVoltageV(net); if (v !== null && v > 0) rails[net] = v; }

  const nodes: PowerTreeNode[] = [];
  for (const comp of comps) {
    const topology = classifyRegulator(comp);
    if (!topology) continue;
    const inputRail =
      (comp.pins.find((p) => STRICT_VIN_RE.test(p.name) && p.net && !isGroundNet(p.net)) ??
        comp.pins.find((p) => LOOSE_VIN_RE.test(p.name) && p.net && !isGroundNet(p.net)))?.net ?? '';
    let outputRail = comp.pins.find((p) => VOUT_PIN_RE.test(p.name) && p.net && !isGroundNet(p.net))?.net ?? '';
    let fromSwFallback = false;
    if (!outputRail) {
      const swNet = comp.pins.find((p) => SW_PIN_RE.test(p.name) && p.net && !isGroundNet(p.net))?.net;
      if (swNet) {
        const traced = followSeriesNet(comps, swNet, inputRail, /^L\d+/i) ?? followSeriesNet(comps, swNet, inputRail, /^D\d+/i);
        outputRail = traced ?? swNet;
        fromSwFallback = traced === null;
      }
    }
    const fbFound = findFeedbackDivider(comp, outputRail, inputRail, resistors);
    if ((!outputRail || fromSwFallback) && fbFound?.inferredOutputRail) outputRail = fbFound.inferredOutputRail;

    const namedOutputVoltageV = outputRail ? inferRailVoltageV(outputRail) : null;
    const computedVoutV = fbFound?.divider.computedVoutV ?? null;
    const effectiveOutputVoltageV = computedVoutV ?? namedOutputVoltageV ?? inferFixedVoutV(comp);
    if (outputRail && effectiveOutputVoltageV !== null && rails[outputRail] === undefined) rails[outputRail] = effectiveOutputVoltageV;
    const isSwitching = topology === 'buck' || topology === 'boost' || topology === 'buck_boost' || topology === 'pmic';
    nodes.push({
      designator: comp.designator, partName: getPartName(comp), footprint: comp.footprintName, topology,
      inputRail, outputRail, inputVoltageV: inputRail ? (rails[inputRail] ?? null) : null,
      namedOutputVoltageV, computedVoutV, effectiveOutputVoltageV,
      voltageMismatchPct: fbFound?.divider.voltageMismatchPct ?? null, feedbackDivider: fbFound?.divider ?? null,
      assumedLoadMa, efficiency: isSwitching ? (validSwitchingEta ? requestedEta : null) : null, powerDissW: null,
      thetaJaCPerW: inferThetaJaCPerW(comp.footprintName), estimatedTjC: null, thermalWarning: false, warnings: [],
    });
  }

  const allWarnings: string[] = [];
  for (const node of nodes) {
    if (node.inputVoltageV === null && node.inputRail) {
      const src = rails[node.inputRail] !== undefined ? node.inputRail : followSeriesNet(comps, node.inputRail, node.outputRail, /^(?:D|F|FB|L)\d+/i);
      if (src && rails[src] !== undefined) node.inputVoltageV = rails[src]!;
    }
    const iLoadA = node.assumedLoadMa / 1000;
    const vOut = node.effectiveOutputVoltageV;
    const isSwitching = node.topology === 'buck' || node.topology === 'boost' || node.topology === 'buck_boost' || node.topology === 'pmic';
    let rawPowerDissW: number | null = null;
    if (isSwitching) {
      if (node.efficiency === null || node.efficiency <= 0 || node.efficiency > 1) {
        const msg = `${node.designator} (${node.partName}) invalid switching efficiency ${requestedEta} (must satisfy 0 < η <= 1); thermal dissipation indeterminate`;
        node.warnings.push(msg);
        allWarnings.push(msg);
      } else if (vOut !== null) {
        // Exact energy conservation: Pin = Pout / eta => Pdiss = Pin - Pout = Pout * (1/eta - 1)
        rawPowerDissW = Math.max(0, vOut * iLoadA) * (1 / node.efficiency - 1);
      }
    } else if (node.inputVoltageV !== null && vOut !== null) {
      rawPowerDissW = Math.max(0, node.inputVoltageV - vOut) * iLoadA;
    }
    if (rawPowerDissW !== null) {
      node.powerDissW = round3(rawPowerDissW);
      node.estimatedTjC = round2(ambientTempC + rawPowerDissW * node.thetaJaCPerW);
      node.thermalWarning = node.estimatedTjC > 100;
    }
    if (node.feedbackDivider?.mismatchWarning) {
      const msg = `${node.designator} (${node.partName}) FB divider yields ${node.feedbackDivider.computedVoutV}V vs ${node.outputRail} (${node.namedOutputVoltageV}V, mismatch ${node.feedbackDivider.voltageMismatchPct}% > 5%)`;
      node.warnings.push(msg);
      allWarnings.push(msg);
    }
    if (node.thermalWarning && node.estimatedTjC !== null) {
      const msg = `${node.designator} (${node.partName}) estimated Tj=${node.estimatedTjC}°C > 100°C (P=${node.powerDissW}W, θJA=${node.thetaJaCPerW}°C/W)`;
      node.warnings.push(msg);
      allWarnings.push(msg);
    }
  }
  return { ambientTempC, assumedLoadMa, rails, nodes, warnings: allWarnings };
}

/** Automatically discovers passive 1st-order RC low-pass and high-pass stages from a ParsedNetlist. */
export function discoverAnalogRcStages(netlist: ParsedNetlist): AnalogRcStage[] {
  const comps = sortedComponents(netlist);
  const resistors = collectPassives(comps, /^R\d+/i);
  const capacitors = collectPassives(comps, /^C\d+/i);
  const regNets = new Set<string>();
  for (const c of comps) {
    if (!classifyRegulator(c)) continue;
    for (const p of c.pins) if ((VOUT_PIN_RE.test(p.name) || STRICT_VIN_RE.test(p.name) || FB_PIN_RE.test(p.name)) && p.net) regNets.add(p.net);
  }
  const isExcludedOut = (net: string): boolean =>
    isGroundNet(net) || regNets.has(net) || (PRIMARY_RAIL_RE.test(net) && !FILTERED_NET_RE.test(net));

  const stages: AnalogRcStage[] = [];
  const seen = new Set<string>();
  const scan = (kind: 'low_pass' | 'high_pass', seriesList: TwoPinPassive[], shuntList: TwoPinPassive[]): void => {
    for (const s of seriesList) {
      if (isGroundNet(s.netA) || isGroundNet(s.netB)) continue;
      for (const [srcNet, outNet] of [[s.netA, s.netB], [s.netB, s.netA]] as const) {
        if (isExcludedOut(outNet)) continue;
        for (const sh of shuntList) {
          const gndNet = sh.netA === outNet && isGroundNet(sh.netB) ? sh.netB : sh.netB === outNet && isGroundNet(sh.netA) ? sh.netA : '';
          if (!gndNet) continue;
          const [r, c] = kind === 'low_pass' ? [s, sh] : [sh, s];
          const key = `${kind}:${r.designator}:${c.designator}:${outNet}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const tau = r.value * c.value;
          stages.push({
            id: `rc-${kind === 'low_pass' ? 'lp' : 'hp'}-${r.designator}-${c.designator}`.toLowerCase(),
            kind, resistorDesignator: r.designator, capacitorDesignator: c.designator,
            resistanceOhm: r.value, capacitanceF: c.value, inputNet: srcNet, outputNet: outNet, groundNet: gndNet,
            calculatedCutoffHz: round3(1 / (2 * Math.PI * tau)), tauUs: round3(tau * 1e6),
          });
        }
      }
    }
  };
  scan('low_pass', resistors, capacitors);
  scan('high_pass', capacitors, resistors);
  return stages;
}

/** Renders a concise multi-line ASCII power tree summary. */
export function renderPowerTreeAscii(result: PowerTreeAnalysis): string {
  if (result.nodes.length === 0) return '(no power regulators detected)';
  const outputRails = new Set(result.nodes.map((n) => n.outputRail).filter(Boolean));
  const byInput = new Map<string, PowerTreeNode[]>();
  for (const n of result.nodes) byInput.set(n.inputRail, [...(byInput.get(n.inputRail) ?? []), n]);
  const lines: string[] = [];
  const visited = new Set<string>();
  const visit = (n: PowerTreeNode, depth: number): void => {
    if (visited.has(n.designator)) return;
    visited.add(n.designator);
    const meta = [n.effectiveOutputVoltageV !== null ? `${n.effectiveOutputVoltageV.toFixed(2)}V` : '?V'];
    if (n.feedbackDivider?.mismatchWarning) meta.push(`FB MISMATCH ${n.feedbackDivider.voltageMismatchPct}%`);
    if (n.estimatedTjC !== null) meta.push(`Tj≈${Math.round(n.estimatedTjC)}°C${n.thermalWarning ? ' [HOT]' : ''}`);
    const prefix = depth === 0 ? '' : `${'  '.repeat(depth - 1)}  └─ `;
    lines.push(`${prefix}${n.inputRail || '?VIN'} ── ${n.designator} ${n.partName} → ${n.outputRail || '?VOUT'} (${meta.join(' · ')})`);
    for (const child of byInput.get(n.outputRail) ?? []) visit(child, depth + 1);
  };
  for (const node of result.nodes) if (!outputRails.has(node.inputRail)) visit(node, 0);
  for (const node of result.nodes) if (!visited.has(node.designator)) visit(node, 0);
  return lines.join('\n');
}
