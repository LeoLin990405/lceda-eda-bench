import type { ParsedComponent, ParsedNetlist } from './netlist-parser.js';
import type { BomDeratingSpec } from './sim-types.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

export interface ComponentRatingInfo {
  designator: string;
  supplierPart: string;
  footprint: string;
  mountType: 'SMD' | 'TH';
  jlcPartClass: 'Basic' | 'Extended' | 'Unknown';
  ratedVoltageV: number | null;
  ratedPowerMw: number | null;
  dielectric: string | null;
}

export interface CapDeratingCheck {
  designator: string;
  netA: string;
  netB: string;
  appliedV: number;
  ratedV: number;
  ratio: number;
  requiredRatio: number;
  passed: boolean;
}

export interface ResDeratingCheck {
  designator: string;
  dissipatedMw: number;
  ratedMw: number;
  utilizationRatio: number;
  maxAllowedRatio: number;
  passed: boolean;
}

export interface JlcSmtCostSummary {
  totalComponents: number;
  uniquePartNumbers: number;
  basicSmtUniqueParts: number;
  extendedSmtUniqueParts: number;
  throughHoleUniqueParts: number;
  unknownClassUniqueParts: number;
  estimatedExtendedFeederFeeUsd: number;
  estimatedExtendedFeederFeeCny: number;
  extendedSmtDesignators: Array<{ designator: string; supplierPart: string; footprint: string; hint?: string }>;
}

export interface BomDeratingResult {
  passed: boolean;
  summary: string;
  ratings: ComponentRatingInfo[];
  capacitorChecks: CapDeratingCheck[];
  resistorChecks: ResDeratingCheck[];
  smtCost: JlcSmtCostSummary;
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
}

const TH_RE = /(?:^|[_-])(TH|DIP|HDR-TH|TO-220|TO-92|THT)(?:$|[_-])|直插|插件/i;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function inferPackagePowerMw(footprint: string): number | null {
  const fp = footprint.toUpperCase();
  if (/(^|[^0-9])0201([^0-9]|$)/.test(fp)) return 50;
  if (/(^|[^0-9])0402([^0-9]|$)/.test(fp)) return 62.5;
  if (/(^|[^0-9])0603([^0-9]|$)/.test(fp)) return 100;
  if (/(^|[^0-9])0805([^0-9]|$)/.test(fp)) return 125;
  if (/(^|[^0-9])1206([^0-9]|$)/.test(fp)) return 250;
  if (/(^|[^0-9])1210([^0-9]|$)/.test(fp)) return 500;
  if (/(^|[^0-9])2010([^0-9]|$)/.test(fp)) return 750;
  if (/(^|[^0-9])2512([^0-9]|$)/.test(fp)) return 1000;
  return null;
}

function parseVoltageFromText(text: string): number | null {
  const tagged = text.match(/(?:额定电压|耐压|工作电压|直流反向耐压[^:：]*|WVDC|Voltage)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*(kV|V)\b/i);
  if (tagged?.[1]) {
    const v = Number.parseFloat(tagged[1]);
    return Number.isFinite(v) ? (tagged[2]?.toLowerCase() === 'kv' ? v * 1000 : v) : null;
  }
  const inline = text.match(/(?:^|[\s/,_-])(\d+(?:\.\d+)?)\s*V(?:DC)?(?=$|[\s/,_-])/i);
  if (inline?.[1]) {
    const v = Number.parseFloat(inline[1]);
    return Number.isFinite(v) && v > 0 && v <= 2000 ? v : null;
  }
  return null;
}

function parsePowerMwFromText(text: string): number | null {
  const frac = text.match(/(\d+)\s*\/\s*(\d+)\s*W\b/i);
  if (frac?.[1] && frac[2]) {
    const num = Number.parseFloat(frac[1]);
    const den = Number.parseFloat(frac[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return round2((num / den) * 1000);
  }
  const tagged = text.match(/(?:功率|额定功率|Power)\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*(mW|W)\b/i);
  if (tagged?.[1]) {
    const p = Number.parseFloat(tagged[1]);
    return Number.isFinite(p) ? round2(tagged[2]?.toLowerCase() === 'w' ? p * 1000 : p) : null;
  }
  const inline = text.match(/(?:^|[\s/,_-])(\d+(?:\.\d+)?)\s*(mW|W)(?=$|[\s/,_-])/i);
  if (inline?.[1]) {
    const p = Number.parseFloat(inline[1]);
    return Number.isFinite(p) ? round2(inline[2]?.toLowerCase() === 'w' ? p * 1000 : p) : null;
  }
  return null;
}

function inferRailVoltageFromName(netName: string, groundNet: string): number | null {
  const n = netName.trim();
  if (!n) return null;
  if (n.toUpperCase() === groundNet.toUpperCase() || /^(A|D|P)?GND$/i.test(n)) return 0;
  if (/VBUS|VIN_?5V|VCC_?5V|VDD_?5V|\b5V\b|_5V/i.test(n)) return 5.0;
  if (/3V3|VDD_?3V3|VCC_?3V3|SYS_?3V3/i.test(n)) return 3.3;
  if (/VBAT|BAT\+|LI_?ION/i.test(n)) return 4.2;
  if (/1V8|VDD_?1V8/i.test(n)) return 1.8;
  if (/2V5|VDD_?2V5/i.test(n)) return 2.5;
  if (/(?:^|[_+-])12V(?:$|[_+-])/i.test(n)) return 12.0;
  if (/(?:^|[_+-])24V(?:$|[_+-])/i.test(n)) return 24.0;
  return null;
}

/**
 * Pure parser extracting real electrical ratings (voltage, power, dielectric) and JLCPCB SMT library tier
 * directly from JLCEDA Pro .enet component attributes (`Description`, `Value`, `FootprintName`, `JLCPCB Part Class`).
 */
export function parseComponentRatings(comp: ParsedComponent): ComponentRatingInfo {
  const combined = `${comp.voltageRatingRaw} ${comp.value} ${comp.comment} ${comp.description}`;
  const clsRaw = comp.jlcPartClass.toLowerCase();
  const jlcPartClass: ComponentRatingInfo['jlcPartClass'] =
    clsRaw.includes('basic') || clsRaw.includes('基础')
      ? 'Basic'
      : clsRaw.includes('extended') || clsRaw.includes('扩展')
        ? 'Extended'
        : 'Unknown';

  const mountType: 'SMD' | 'TH' = TH_RE.test(`${comp.footprintName} ${comp.description}`) ? 'TH' : 'SMD';
  // Explicit Voltage / Value overrides catalog Description (matches real schematic edits)
  const ratedVoltageV =
    parseVoltageFromText(comp.voltageRatingRaw) ??
    parseVoltageFromText(comp.value) ??
    parseVoltageFromText(comp.comment) ??
    parseVoltageFromText(comp.description);
  const parsedPower =
    parsePowerMwFromText(comp.value) ??
    parsePowerMwFromText(comp.comment) ??
    parsePowerMwFromText(comp.description);
  const ratedPowerMw =
    parsedPower ?? (/^R\d+/i.test(comp.designator) ? inferPackagePowerMw(comp.footprintName) : null);
  const dielMatch = combined.match(/\b(C0G|NP0|X7R|X5R|X6S|Y5V|Z5U)\b/i);

  return {
    designator: comp.designator,
    supplierPart: comp.supplierPart,
    footprint: comp.footprintName,
    mountType,
    jlcPartClass,
    ratedVoltageV,
    ratedPowerMw,
    dielectric: dielMatch?.[1] ? dielMatch[1].toUpperCase() : null,
  };
}

function buildBasicSubstitutionHint(comp: ParsedComponent): string | undefined {
  if (/^LED\d+/i.test(comp.designator)) {
    return 'Consider JLCPCB Basic 0603 LED (e.g., C2286 Red / C72043 Green) to save $3 extended feeder fee.';
  }
  if (/^R\d+/i.test(comp.designator)) {
    return 'Standard 0603/0402 E24 resistors are available in JLCPCB Basic library ($0 feeder fee).';
  }
  if (/^C\d+/i.test(comp.designator)) {
    return 'Common 100nF (C14663) / 10uF (C15850) MLCCs are JLCPCB Basic parts ($0 feeder fee).';
  }
  return undefined;
}

/**
 * Pure BOM electrical derating (capacitor V_rated >= 1.5x V_work, resistor P_diss <= 50% P_rated)
 * and JLCPCB Basic/Extended SMT feeder cost auditor (INV-SDD-1 pure).
 */
export function evaluateBomDeratingAndCost(
  netlist: ParsedNetlist,
  spec: BomDeratingSpec = {},
): BomDeratingResult {
  const groundNet = spec.groundNet ?? 'GND';
  const capFactor = spec.capacitorVoltageDeratingFactor ?? 1.5;
  const resMaxRatio = spec.resistorPowerDeratingMaxRatio ?? 0.5;
  const feeUsd = spec.extendedFeePerPartUsd ?? 3.0;
  const cnyRate = 7.2;

  const voltages: Record<string, number> = { [groundNet]: 0 };
  for (const net of netlist.nets.keys()) {
    const inferred = inferRailVoltageFromName(net, groundNet);
    if (inferred !== null) voltages[net] = inferred;
  }
  for (const [k, v] of Object.entries(spec.railVoltages ?? {})) voltages[k] = v;
  for (const [k, v] of Object.entries(spec.nodeVoltagesV ?? {})) voltages[k] = v;

  const sortedComps = [...netlist.componentsByDesignator.values()].sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );
  const ratings: ComponentRatingInfo[] = [];
  const capacitorChecks: CapDeratingCheck[] = [];
  const resistorChecks: ResDeratingCheck[] = [];
  const findings: Finding[] = [];

  const uniqueParts = new Set<string>();
  const basicSmtParts = new Set<string>();
  const extendedSmtParts = new Set<string>();
  const thParts = new Set<string>();
  const unknownParts = new Set<string>();
  const extendedSmtDesignators: JlcSmtCostSummary['extendedSmtDesignators'] = [];

  for (const comp of sortedComps) {
    const info = parseComponentRatings(comp);
    ratings.push(info);
    const partKey = comp.supplierPart || `NO_LCSC:${comp.designator}`;
    uniqueParts.add(partKey);

    if (info.mountType === 'TH') {
      thParts.add(partKey);
    } else if (info.jlcPartClass === 'Basic') {
      basicSmtParts.add(partKey);
    } else if (info.jlcPartClass === 'Extended') {
      extendedSmtParts.add(partKey);
      extendedSmtDesignators.push({
        designator: comp.designator,
        supplierPart: comp.supplierPart || '—',
        footprint: comp.footprintName || '—',
        hint: buildBasicSubstitutionHint(comp),
      });
    } else {
      unknownParts.add(partKey);
    }

    // 1. Capacitor voltage derating check
    if (/^C\d+/i.test(comp.designator) && comp.pins.length >= 2 && info.ratedVoltageV !== null) {
      const nA = comp.pins[0]!.net;
      const nB = comp.pins[1]!.net;
      const vA = voltages[nA];
      const vB = voltages[nB];
      if (vA !== undefined && vB !== undefined) {
        const appliedV = round2(Math.abs(vA - vB));
        if (appliedV > 0.1) {
          const ratio = round2(info.ratedVoltageV / appliedV);
          const passed = ratio >= capFactor;
          capacitorChecks.push({
            designator: comp.designator,
            netA: nA,
            netB: nB,
            appliedV,
            ratedV: info.ratedVoltageV,
            ratio,
            requiredRatio: capFactor,
            passed,
          });
          if (!passed) {
            findings.push({
              severity: 'error',
              code: 'BOM_CAP_VOLTAGE_DERATING',
              message: `Capacitor ${comp.designator} rated ${info.ratedVoltageV}V across ${nA}/${nB} (${appliedV}V): derating ratio ${ratio}x < required ${capFactor}x (min ${round2(appliedV * capFactor)}V).`,
              location: comp.designator,
            });
          }
        }
      }
    }

    // 2. Resistor power derating check
    const dissMw = spec.resistorPowerMw?.[comp.designator];
    if (/^R\d+/i.test(comp.designator) && dissMw !== undefined && info.ratedPowerMw !== null && info.ratedPowerMw > 0) {
      const util = round2(dissMw / info.ratedPowerMw);
      const passed = util <= resMaxRatio;
      resistorChecks.push({
        designator: comp.designator,
        dissipatedMw: round2(dissMw),
        ratedMw: info.ratedPowerMw,
        utilizationRatio: util,
        maxAllowedRatio: resMaxRatio,
        passed,
      });
      if (!passed) {
        findings.push({
          severity: 'error',
          code: 'BOM_RES_POWER_DERATING',
          message: `Resistor ${comp.designator} dissipates ${round2(dissMw)}mW vs rated ${info.ratedPowerMw}mW (${Math.round(util * 100)}% > max ${Math.round(resMaxRatio * 100)}% derating ceiling).`,
          location: comp.designator,
        });
      }
    }
  }

  // 3. Optional Extended SMT feeder budget check
  if (spec.maxExtendedSmtParts !== undefined && extendedSmtParts.size > spec.maxExtendedSmtParts) {
    findings.push({
      severity: 'error',
      code: 'BOM_EXTENDED_SMT_LIMIT',
      message: `Unique JLCPCB Extended SMD parts (${extendedSmtParts.size}) exceeds budget limit (${spec.maxExtendedSmtParts}); estimated extra feeder fee $${round2(extendedSmtParts.size * feeUsd)}.`,
    });
  }

  const estUsd = round2(extendedSmtParts.size * feeUsd);
  const estCny = round2(estUsd * cnyRate);
  const smtCost: JlcSmtCostSummary = {
    totalComponents: sortedComps.length,
    uniquePartNumbers: uniqueParts.size,
    basicSmtUniqueParts: basicSmtParts.size,
    extendedSmtUniqueParts: extendedSmtParts.size,
    throughHoleUniqueParts: thParts.size,
    unknownClassUniqueParts: unknownParts.size,
    estimatedExtendedFeederFeeUsd: estUsd,
    estimatedExtendedFeederFeeCny: estCny,
    extendedSmtDesignators,
  };

  const passed = findings.every((f) => f.severity !== 'error');
  const summary = passed
    ? `BOM Derating & SMT Cost OK (${capacitorChecks.length} cap(s), ${resistorChecks.length} res(s) checked; Basic=${basicSmtParts.size}, Extended=${extendedSmtParts.size}, est. feeder fee $${estUsd}).`
    : `BOM Derating/Cost FAILED (${findings.filter((f) => f.severity === 'error').length} violation(s); Extended SMT=${extendedSmtParts.size}, fee $${estUsd}).`;

  return {
    passed,
    summary,
    ratings,
    capacitorChecks,
    resistorChecks,
    smtCost,
    metrics: {
      deratingPassed: passed,
      deratingCapsChecked: capacitorChecks.length,
      deratingResistorsChecked: resistorChecks.length,
      smtBasicUniqueParts: basicSmtParts.size,
      smtExtendedUniqueParts: extendedSmtParts.size,
      smtThroughHoleUniqueParts: thParts.size,
      smtExtendedFeeUsd: estUsd,
    },
    findings,
  };
}
