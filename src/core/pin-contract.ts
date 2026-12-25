import { resolvePinMatches, type ParsedNetlist } from './netlist-parser.js';
import type { CrossSheetPortSpec, PinContractBinding, PinContractSpec } from './sim-types.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

export interface PinContractEvalResult {
  passed: boolean;
  checkedCount: number;
  failedCount: number;
  summary: string;
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
}

export interface SheetTopology {
  sheetName: string;
  designators: string[];
  netLabels: string[];
}

export interface CrossSheetTopology {
  sheets: SheetTopology[];
  netToSheets: Map<string, string[]>;
  duplicateDesignators: Array<{ designator: string; sheets: string[] }>;
}

export interface CrossSheetEvalResult {
  passed: boolean;
  summary: string;
  sharedNets: string[];
  singleSheetNets: string[];
  duplicateDesignators: Array<{ designator: string; sheets: string[] }>;
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
}

/**
 * Pure parser extracting hardware pin bindings from embedded C/C++ `pins.h` headers.
 * Supports:
 *   // @eda-pin J101.3 I2C_SDA [macro=PIN_I2C_SDA]
 *   #define PIN_I2C_SDA "J101.3" // net=I2C_SDA
 *   #define PIN_USB_DP  J2_3     // net=USB_DP
 */
export function parseFirmwarePinHeader(headerText: string): PinContractBinding[] {
  const bindings: PinContractBinding[] = [];
  const seenKey = new Set<string>();

  const pushBinding = (b: PinContractBinding): void => {
    const k = `${b.macro}|${b.designator}|${b.pin}|${b.expectedNet}`;
    if (seenKey.has(k)) return;
    seenKey.add(k);
    bindings.push(b);
  };

  for (const raw of headerText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    // Form 1: // @eda-pin J101.3 I2C_SDA [macro=PIN_I2C_SDA]
    const annot = line.match(/^\/\/\s*@eda-pin\s+([A-Za-z]+\d+)\.([A-Za-z0-9_+-]+)\s+([A-Za-z0-9_+-]+)(?:\s+macro=([A-Za-z0-9_]+))?/i);
    if (annot?.[1] && annot[2] && annot[3]) {
      pushBinding({
        macro: annot[4] ?? `PIN_${annot[3]}`,
        designator: annot[1],
        pin: annot[2],
        expectedNet: annot[3],
      });
      continue;
    }

    // Form 2: #define PIN_I2C_SDA "J101.3" // net=I2C_SDA   OR   #define PIN_USB_DP J2_3 // net=USB_DP
    const def = line.match(/^#define\s+([A-Za-z_][A-Za-z0-9_]*)\s+"?([A-Za-z]+\d+)[._]([A-Za-z0-9_+-]+)"?.*?\/\/.*?\bnet\s*=\s*([A-Za-z0-9_+-]+)/i);
    if (def?.[1] && def[2] && def[3] && def[4]) {
      pushBinding({
        macro: def[1],
        designator: def[2],
        pin: def[3],
        expectedNet: def[4],
      });
    }
  }
  return bindings;
}

/**
 * Pure parser for JSON firmware pin contract files (`pin-contract.json`).
 */
export function parsePinContractJson(jsonText: string): PinContractSpec {
  const parsed = JSON.parse(jsonText) as Partial<PinContractSpec>;
  const bindings = Array.isArray(parsed.bindings)
    ? parsed.bindings.filter(
        (b): b is PinContractBinding =>
          Boolean(b && typeof b.macro === 'string' && typeof b.designator === 'string' && typeof b.pin === 'string' && typeof b.expectedNet === 'string'),
      )
    : [];
  return {
    enabled: parsed.enabled ?? true,
    forbidSharedPinConflicts: parsed.forbidSharedPinConflicts ?? true,
    bindings,
  };
}

/**
 * Pure deterministic Schematic <-> Embedded Firmware Pin Contract verifier (INV-SDD-1 pure).
 */
export function evaluatePinContract(
  netlist: ParsedNetlist,
  spec: PinContractSpec,
): PinContractEvalResult {
  const findings: Finding[] = [];
  let checked = 0;
  let failed = 0;

  // 1. Detect duplicate physical pin assignments in firmware contract itself
  if (spec.forbidSharedPinConflicts !== false) {
    const pinOwners = new Map<string, PinContractBinding[]>();
    for (const b of spec.bindings) {
      const key = `${b.designator.toUpperCase()}.${b.pin.toUpperCase()}`;
      const list = pinOwners.get(key) ?? [];
      list.push(b);
      pinOwners.set(key, list);
    }
    for (const [pinKey, owners] of pinOwners.entries()) {
      if (owners.length > 1) {
        failed++;
        findings.push({
          severity: 'error',
          code: 'PIN_CONTRACT_CONFLICT',
          message: `Firmware pin conflict: ${owners.map((o) => `${o.macro}(${o.expectedNet})`).join(' & ')} both claim physical pin ${pinKey}.`,
          location: pinKey,
        });
      }
    }
  }

  // 2. Verify each firmware binding against actual JLCEDA .enet netlist
  const netToMacros = new Map<string, string[]>();
  for (const b of spec.bindings) {
    checked++;
    const matches = resolvePinMatches(netlist, b.designator, b.pin);
    if (matches.length === 0) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'PIN_CONTRACT_PIN_MISSING',
        message: `[${b.macro}] Physical pin ${b.designator}.${b.pin} not found in schematic netlist (expected net "${b.expectedNet}").`,
        location: `${b.designator}.${b.pin}`,
      });
      continue;
    }

    const actualNets = [...new Set(matches.map((m) => m.net).filter(Boolean))];
    const expectedRe = new RegExp(`^${b.expectedNet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    if (actualNets.length === 0) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'PIN_CONTRACT_NET_MISMATCH',
        message: `[${b.macro}] Pin ${b.designator}.${b.pin} is unconnected in schematic, but firmware expects net "${b.expectedNet}".`,
        location: `${b.designator}.${b.pin}`,
      });
      continue;
    }

    const matchedNet = actualNets.find((n) => expectedRe.test(n));
    if (!matchedNet) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'PIN_CONTRACT_NET_MISMATCH',
        message: `[${b.macro}] Pin ${b.designator}.${b.pin} wired to [${actualNets.join(', ')}] in schematic, violating firmware contract "${b.expectedNet}".`,
        location: `${b.designator}.${b.pin}`,
      });
      continue;
    }

    const list = netToMacros.get(matchedNet.toUpperCase()) ?? [];
    list.push(`${b.macro}(${b.expectedNet})`);
    netToMacros.set(matchedNet.toUpperCase(), list);
  }

  const passed = findings.every((f) => f.severity !== 'error');
  return {
    passed,
    checkedCount: checked,
    failedCount: failed,
    summary: passed
      ? `Firmware Pin Contract OK (${checked}/${checked} bindings verified cleanly).`
      : `Firmware Pin Contract FAILED (${failed} violation(s) across ${checked} binding(s)).`,
    metrics: {
      pinContractPassed: passed,
      pinContractChecked: checked,
      pinContractFailed: failed,
    },
    findings,
  };
}

/**
 * Pure parser extracting per-sheet designators and net-port/flag labels from multi-sheet .esch2 files.
 */
export function extractCrossSheetTopology(
  sheets: Array<{ name: string; text: string }>,
): CrossSheetTopology {
  const sheetInfos: SheetTopology[] = [];
  const netToSheets = new Map<string, Set<string>>();
  const desToSheets = new Map<string, Set<string>>();

  for (const s of sheets) {
    const compIds = new Set<string>();
    const desSet = new Set<string>();
    const netSet = new Set<string>();

    for (const raw of s.text.split(/\r?\n/)) {
      const idx = raw.indexOf('||');
      if (idx < 0) continue;
      const headRaw = raw.slice(0, idx).trim();
      const bodyRaw = raw.slice(idx + 2).replace(/\|$/, '').trim();
      if (!headRaw || !bodyRaw) continue;

      let head: { type?: string; id?: string };
      let body: Record<string, unknown>;
      try {
        head = JSON.parse(headRaw) as { type?: string; id?: string };
        body = JSON.parse(bodyRaw) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (head.type === 'COMPONENT' && head.id) {
        compIds.add(head.id);
      } else if (head.type === 'ATTR' && typeof body.parentId === 'string' && compIds.has(body.parentId)) {
        const key = String(body.key ?? '');
        const val = String(body.value ?? '').trim();
        if (!val || val.startsWith('={')) continue;
        if (key === 'Designator' && /^[A-Za-z]+\d+$/.test(val)) {
          desSet.add(val);
        } else if (key === 'Name' && /^[A-Za-z0-9_+-]{2,40}$/.test(val)) {
          // Net flags & off-sheet ports use COMPONENT + ATTR(key="Name")
          netSet.add(val);
        }
      } else if (head.type === 'WIRE' && typeof body.net === 'string' && body.net.trim()) {
        netSet.add(body.net.trim());
      }
    }

    const designators = [...desSet].sort();
    const netLabels = [...netSet].sort();
    sheetInfos.push({ sheetName: s.name, designators, netLabels });

    for (const d of designators) {
      const bucket = desToSheets.get(d) ?? new Set<string>();
      bucket.add(s.name);
      desToSheets.set(d, bucket);
    }
    for (const n of netLabels) {
      const bucket = netToSheets.get(n) ?? new Set<string>();
      bucket.add(s.name);
      netToSheets.set(n, bucket);
    }
  }

  const netMap = new Map<string, string[]>();
  for (const [k, v] of netToSheets.entries()) netMap.set(k, [...v].sort());

  const duplicateDesignators: Array<{ designator: string; sheets: string[] }> = [];
  for (const [des, set] of desToSheets.entries()) {
    if (set.size > 1) duplicateDesignators.push({ designator: des, sheets: [...set].sort() });
  }
  duplicateDesignators.sort((a, b) => a.designator.localeCompare(b.designator));

  return { sheets: sheetInfos, netToSheets: netMap, duplicateDesignators };
}

/**
 * Pure multi-sheet hierarchical cross-sheet port continuity & duplicate designator gate.
 */
export function evaluateCrossSheetPorts(
  topology: CrossSheetTopology,
  spec: CrossSheetPortSpec,
): CrossSheetEvalResult {
  const findings: Finding[] = [];
  const sharedNets: string[] = [];
  const singleSheetNets: string[] = [];

  for (const [net, sheets] of topology.netToSheets.entries()) {
    if (sheets.length >= 2) sharedNets.push(net);
    else singleSheetNets.push(net);
  }
  sharedNets.sort();
  singleSheetNets.sort();

  const minSheets = spec.minSheets ?? 2;
  for (const reqNet of spec.requiredCrossSheetNets ?? []) {
    const presentSheets = topology.netToSheets.get(reqNet) ?? [];
    if (presentSheets.length < minSheets) {
      findings.push({
        severity: 'error',
        code: 'HIERARCHY_CROSS_SHEET_BREAK',
        message: `Cross-sheet net/port "${reqNet}" appears on ${presentSheets.length} sheet(s) [${presentSheets.join(', ') || 'none'}], expected >= ${minSheets} sheets.`,
        location: reqNet,
      });
    }
  }

  if (spec.forbidDuplicateDesignators !== false) {
    for (const dup of topology.duplicateDesignators) {
      findings.push({
        severity: 'error',
        code: 'HIERARCHY_DUPLICATE_DESIGNATOR',
        message: `Duplicate designator "${dup.designator}" placed across multiple sheets: [${dup.sheets.join(', ')}].`,
        location: dup.designator,
      });
    }
  }

  const passed = findings.every((f) => f.severity !== 'error');
  return {
    passed,
    summary: passed
      ? `Cross-sheet hierarchy OK (${topology.sheets.length} sheets, ${sharedNets.length} shared net ports, 0 duplicate designators).`
      : `Cross-sheet hierarchy FAILED (${findings.length} violation(s)).`,
    sharedNets,
    singleSheetNets,
    duplicateDesignators: topology.duplicateDesignators,
    metrics: {
      crossSheetPassed: passed,
      crossSheetCount: topology.sheets.length,
      crossSheetSharedNets: sharedNets.length,
      crossSheetDuplicateDesignators: topology.duplicateDesignators.length,
    },
    findings,
  };
}
