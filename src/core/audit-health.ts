import type { BomRow, ParsedNetlist } from './netlist-parser.js';
import { parseEngineeringValue } from './spice-sim.js';

export interface AuditBomItem {
  designator: string;
  value: string;
  manufacturerPart: string;
  supplierPart: string;
  footprint: string;
  pinCount: number;
  nets: string[];
}

export interface SameLcscConflict {
  lcscCode: string;
  designators: string[];
  values: string[];
  footprints: string[];
}

export interface AutoI2cPullupFinding {
  designator: string;
  signalNet: string;
  railNet: string;
  resistanceOhm: number;
  estRiseTimeNs: number;
  fastModePass: boolean;
}

export interface AuditHealthSummary {
  componentCount: number;
  netCount: number;
  powerNets: string[];
  danglingNets: Array<{ net: string; connectedPin: string }>;
  unconnectedPinCount: number;
  missingLcscDesignators: string[];
  missingPassiveValueDesignators: string[];
  sameLcscConflicts: SameLcscConflict[];
  i2cPullupFindings: AutoI2cPullupFinding[];
  decoupledPowerRails: string[];
  undecoupledIcRails: string[];
  bomRowCount: number;
  components: AuditBomItem[];
}

const POWER_NET_RE = /(?:^|[_+-])(gnd|agnd|dgnd|pgnd|vcc|vdd|vbus|vbat|vin|vout|3v3|5v|1v8|2v5|12v|24v|sys_?3v3|sys_?5v)(?:$|[_+-])/i;
const GND_NET_RE = /(?:^|[_+-])(gnd|agnd|dgnd|pgnd|vss)(?:$|[_+-])/i;
const I2C_NET_RE = /(?:^|[_/-])(sda|scl)(?:$|[_0-9/-])/i;
const PASSIVE_DES_RE = /^[RCL]\d+/i;

function normPkg(fp: string): string {
  return fp.toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

/**
 * Pure task-agnostic hardware structural health analyzer for `eda-bench audit` (SPEC-01 / INV-SDD-1).
 * Works on any JLCEDA Pro v2.0.0 .enet netlist without requiring a pre-authored benchmark TaskSpec.
 * Covers power rails, dangling nets, missing LCSC/values, same-LCSC part conflicts,
 * automatic 400kHz I2C pull-up RC rise-time physics, and IC power-rail decoupling checks.
 */
export function evaluateTaskAgnosticHealth(
  netlist: ParsedNetlist,
  bomRows?: BomRow[],
): AuditHealthSummary {
  const powerNets: string[] = [];
  const danglingNets: Array<{ net: string; connectedPin: string }> = [];

  for (const [netName, pins] of netlist.nets.entries()) {
    if (POWER_NET_RE.test(netName)) {
      powerNets.push(netName);
    }
    if (pins.length === 1) {
      const p = pins[0]!;
      danglingNets.push({
        net: netName,
        connectedPin: `${p.designator}.${p.pinNumber}${p.pinName ? ` (${p.pinName})` : ''}`,
      });
    }
  }
  powerNets.sort();
  danglingNets.sort((a, b) => a.net.localeCompare(b.net));

  const missingLcscDesignators: string[] = [];
  const missingPassiveValueDesignators: string[] = [];
  let unconnectedPinCount = 0;
  const components: AuditBomItem[] = [];
  const byLcsc = new Map<string, Array<{ designator: string; value: string; footprint: string }>>();
  const i2cPullupFindings: AutoI2cPullupFinding[] = [];
  const decoupledRails = new Set<string>();
  const icPoweredRails = new Set<string>();

  const sortedComps = [...netlist.componentsByDesignator.values()].sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );

  for (const comp of sortedComps) {
    const uniqueNets = [...new Set(comp.pins.map((p) => p.net).filter(Boolean))].sort();
    for (const p of comp.pins) {
      if (!p.net) unconnectedPinCount++;
    }
    if (!comp.supplierPart) {
      missingLcscDesignators.push(comp.designator);
    } else if (/^C\d{4,}$/i.test(comp.supplierPart.trim())) {
      const code = comp.supplierPart.trim().toUpperCase();
      const bucket = byLcsc.get(code) ?? [];
      bucket.push({
        designator: comp.designator,
        value: (comp.value || comp.comment || '').trim(),
        footprint: (comp.footprintName || '').trim(),
      });
      byLcsc.set(code, bucket);
    }
    if (PASSIVE_DES_RE.test(comp.designator) && !comp.value) {
      missingPassiveValueDesignators.push(comp.designator);
    }

    // Automatic I2C pull-up RC rise-time physics check (400kHz Fast-Mode <= 300ns @ 50pF bus)
    if (/^R\d+/i.test(comp.designator) && uniqueNets.length === 2) {
      const sigNet = uniqueNets.find((n) => I2C_NET_RE.test(n));
      const railNet = uniqueNets.find((n) => POWER_NET_RE.test(n) && !GND_NET_RE.test(n));
      if (sigNet && railNet) {
        const ohm = parseEngineeringValue(comp.value || '');
        if (ohm !== null && ohm > 0) {
          const riseNs = Number((0.8473 * ohm * 50e-12 * 1e9).toFixed(1));
          i2cPullupFindings.push({
            designator: comp.designator,
            signalNet: sigNet,
            railNet,
            resistanceOhm: ohm,
            estRiseTimeNs: riseNs,
            fastModePass: riseNs <= 300,
          });
        }
      }
    }

    // Power-rail decoupling tracking
    if (/^C\d+/i.test(comp.designator) && uniqueNets.some((n) => GND_NET_RE.test(n))) {
      for (const n of uniqueNets) {
        if (POWER_NET_RE.test(n) && !GND_NET_RE.test(n)) decoupledRails.add(n);
      }
    }
    if (/^U\d+/i.test(comp.designator)) {
      for (const n of uniqueNets) {
        if (POWER_NET_RE.test(n) && !GND_NET_RE.test(n)) icPoweredRails.add(n);
      }
    }

    components.push({
      designator: comp.designator,
      value: comp.value || comp.comment || '—',
      manufacturerPart: comp.manufacturerPart || '—',
      supplierPart: comp.supplierPart || '—',
      footprint: comp.footprintName || '—',
      pinCount: comp.pins.length,
      nets: uniqueNets,
    });
  }

  const sameLcscConflicts: SameLcscConflict[] = [];
  for (const [lcscCode, items] of byLcsc.entries()) {
    if (items.length < 2) continue;
    const distinctVals = [...new Set(items.map((x) => x.value.toLowerCase()).filter(Boolean))];
    const distinctFps = [...new Set(items.map((x) => normPkg(x.footprint)).filter(Boolean))];
    if (distinctVals.length > 1 || distinctFps.length > 1) {
      sameLcscConflicts.push({
        lcscCode,
        designators: items.map((x) => x.designator),
        values: [...new Set(items.map((x) => x.value || '—'))],
        footprints: [...new Set(items.map((x) => x.footprint || '—'))],
      });
    }
  }

  const decoupledPowerRails = [...decoupledRails].sort();
  const undecoupledIcRails = [...icPoweredRails].filter((r) => !decoupledRails.has(r)).sort();

  return {
    componentCount: components.length,
    netCount: netlist.nets.size,
    powerNets,
    danglingNets,
    unconnectedPinCount,
    missingLcscDesignators,
    missingPassiveValueDesignators,
    sameLcscConflicts,
    i2cPullupFindings,
    decoupledPowerRails,
    undecoupledIcRails,
    bomRowCount: bomRows ? bomRows.length : components.length,
    components,
  };
}
