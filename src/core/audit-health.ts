import type { BomRow, ParsedNetlist } from './netlist-parser.js';

export interface AuditBomItem {
  designator: string;
  value: string;
  manufacturerPart: string;
  supplierPart: string;
  footprint: string;
  pinCount: number;
  nets: string[];
}

export interface AuditHealthSummary {
  componentCount: number;
  netCount: number;
  powerNets: string[];
  danglingNets: Array<{ net: string; connectedPin: string }>;
  unconnectedPinCount: number;
  missingLcscDesignators: string[];
  missingPassiveValueDesignators: string[];
  bomRowCount: number;
  components: AuditBomItem[];
}

const POWER_NET_RE = /(?:^|[_+-])(gnd|agnd|dgnd|pgnd|vcc|vdd|vbus|vbat|vin|vout|3v3|5v|1v8|2v5|12v|24v|sys_?3v3|sys_?5v)(?:$|[_+-])/i;
const PASSIVE_DES_RE = /^[RCL]\d+/i;

/**
 * Pure task-agnostic hardware structural health analyzer for `eda-bench audit` (SPEC-01 / INV-SDD-1).
 * Works on any JLCEDA Pro v2.0.0 .enet netlist without requiring a pre-authored benchmark TaskSpec.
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
    }
    if (PASSIVE_DES_RE.test(comp.designator) && !comp.value) {
      missingPassiveValueDesignators.push(comp.designator);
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

  return {
    componentCount: components.length,
    netCount: netlist.nets.size,
    powerNets,
    danglingNets,
    unconnectedPinCount,
    missingLcscDesignators,
    missingPassiveValueDesignators,
    bomRowCount: bomRows ? bomRows.length : components.length,
    components,
  };
}
