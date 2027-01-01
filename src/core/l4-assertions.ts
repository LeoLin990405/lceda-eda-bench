import { parseBomCsv, resolvePinMatches, type ParsedNetlist } from './netlist-parser.js';
import type { LayerResult, TaskAssertions } from './types.js';

/**
 * Pure deterministic L4 topology, no-short, immutable-designator, and BOM evaluator.
 */
export function evaluateL4TopologyBom(
  netlist: ParsedNetlist,
  assertions: TaskAssertions | undefined,
  bomText?: string,
  durationMs = 0,
): LayerResult {
  const findings: LayerResult['findings'] = [];
  const bomRows = bomText ? parseBomCsv(bomText) : [];

  if (!assertions) {
    return {
      layer: 'L4_TOPOLOGY_BOM',
      verdict: 'PASS',
      summary: `Parsed ${netlist.componentsByDesignator.size} components and ${netlist.nets.size} nets (no task assertions provided).`,
      durationMs,
      metrics: {
        componentCount: netlist.componentsByDesignator.size,
        netCount: netlist.nets.size,
        bomRowCount: bomRows.length,
        assertionsChecked: 0,
        assertionsFailed: 0,
      },
      findings,
    };
  }

  let checked = 0;
  let failed = 0;

  // 1. Required & immutable designators
  const requiredSet = new Set([
    ...assertions.requiredDesignators,
    ...(assertions.immutableDesignators ?? []),
  ]);
  for (const des of requiredSet) {
    checked++;
    if (!netlist.componentsByDesignator.has(des)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'MISSING_COMPONENT',
        message: `Required component ${des} is missing from schematic netlist.`,
        location: des,
      });
    }
  }

  // 2. Electrical connection assertions
  for (const conn of assertions.connections) {
    checked++;
    const resolvedNets = new Set<string>();
    let pinProblem = false;

    for (const ref of conn.mustConnect) {
      const matches = resolvePinMatches(netlist, ref.designator, ref.pin);
      if (matches.length === 0) {
        pinProblem = true;
        findings.push({
          severity: 'error',
          code: 'PIN_NOT_FOUND',
          message: `[${conn.id}] Pin ${ref.designator}.${ref.pin} not found in netlist.`,
          location: `${ref.designator}.${ref.pin}`,
        });
        continue;
      }
      for (const m of matches) {
        if (!m.net) {
          pinProblem = true;
          findings.push({
            severity: 'error',
            code: 'PIN_UNCONNECTED',
            message: `[${conn.id}] Pin ${ref.designator}.${m.number}(${m.name}) has no net connected.`,
            location: `${ref.designator}.${m.number}`,
          });
        } else {
          resolvedNets.add(m.net);
        }
      }
    }

    if (pinProblem) {
      failed++;
      continue;
    }

    if (resolvedNets.size !== 1) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'NET_DISCONNECTED',
        message: `[${conn.id}] ${conn.description}: expected all pins on 1 shared net, found [${[...resolvedNets].join(', ')}].`,
        location: conn.id,
      });
      continue;
    }

    const [netName] = [...resolvedNets];
    if (conn.netNamePattern && netName && !new RegExp(conn.netNamePattern, 'i').test(netName)) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'NET_NAME_MISMATCH',
        message: `[${conn.id}] Expected net matching /${conn.netNamePattern}/i, got "${netName}".`,
        location: conn.id,
      });
    }
  }

  // 3. No-short invariants (verify both components and pins exist before checking net overlap)
  for (const ns of assertions.noShorts) {
    checked++;
    const compA = netlist.componentsByDesignator.get(ns.pinA.designator);
    const compB = netlist.componentsByDesignator.get(ns.pinB.designator);
    const aMatches = compA ? resolvePinMatches(netlist, ns.pinA.designator, ns.pinA.pin) : [];
    const bMatches = compB ? resolvePinMatches(netlist, ns.pinB.designator, ns.pinB.pin) : [];

    let invalidRef = false;
    if (!compA || aMatches.length === 0) {
      invalidRef = true;
      findings.push({
        severity: 'error',
        code: 'NO_SHORT_INVALID_PIN',
        message: !compA
          ? `[${ns.id}] ${ns.description}: component "${ns.pinA.designator}" not found in netlist for no-short check.`
          : `[${ns.id}] ${ns.description}: pin "${ns.pinA.designator}.${ns.pinA.pin}" not found in netlist for no-short check.`,
        location: `${ns.pinA.designator}.${ns.pinA.pin}`,
      });
    }
    if (!compB || bMatches.length === 0) {
      invalidRef = true;
      findings.push({
        severity: 'error',
        code: 'NO_SHORT_INVALID_PIN',
        message: !compB
          ? `[${ns.id}] ${ns.description}: component "${ns.pinB.designator}" not found in netlist for no-short check.`
          : `[${ns.id}] ${ns.description}: pin "${ns.pinB.designator}.${ns.pinB.pin}" not found in netlist for no-short check.`,
        location: `${ns.pinB.designator}.${ns.pinB.pin}`,
      });
    }
    if (invalidRef) {
      failed++;
      continue;
    }

    const aNets = new Set(aMatches.map((p) => p.net).filter(Boolean));
    const bNets = new Set(bMatches.map((p) => p.net).filter(Boolean));
    const overlap = [...aNets].filter((n) => bNets.has(n));
    if (overlap.length > 0) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'SHORT_CIRCUIT',
        message: `[${ns.id}] ${ns.description}: ${ns.pinA.designator}.${ns.pinA.pin} shorted to ${ns.pinB.designator}.${ns.pinB.pin} via net "${overlap[0]}".`,
        location: ns.id,
      });
    }
  }

  // 4. BOM / parameter & LCSC supplier constraints (at most 1 failure per constraint; emit all diagnostics)
  for (const bc of assertions.bomConstraints) {
    checked++;
    const comp = netlist.componentsByDesignator.get(bc.designator);
    if (!comp) {
      failed++;
      findings.push({
        severity: 'error',
        code: 'BOM_COMPONENT_MISSING',
        message: `[${bc.id}] Component ${bc.designator} missing for BOM constraint (${bc.description}).`,
        location: bc.designator,
      });
      continue;
    }
    const primary = [comp.value, comp.manufacturerPart, comp.comment].filter(Boolean).join(' | ');
    const haystack = primary || [comp.deviceName, comp.supplierPart].filter(Boolean).join(' | ');

    let constraintFailed = false;
    if (!new RegExp(bc.expectedPattern, 'i').test(haystack)) {
      constraintFailed = true;
      findings.push({
        severity: 'error',
        code: 'BOM_VALUE_MISMATCH',
        message: `[${bc.id}] ${bc.description}: expected /${bc.expectedPattern}/i on ${bc.designator}, got "${haystack}".`,
        location: bc.designator,
      });
    }
    if (bc.supplierPartPattern && !new RegExp(bc.supplierPartPattern, 'i').test(comp.supplierPart)) {
      constraintFailed = true;
      findings.push({
        severity: 'error',
        code: 'BOM_SUPPLIER_MISMATCH',
        message: `[${bc.id}] Expected LCSC Supplier Part matching /${bc.supplierPartPattern}/i on ${bc.designator}, got "${comp.supplierPart}".`,
        location: bc.designator,
      });
    }
    if (constraintFailed) failed++;
  }

  return {
    layer: 'L4_TOPOLOGY_BOM',
    verdict: failed === 0 ? 'PASS' : 'FAIL',
    summary:
      failed === 0
        ? `All ${checked} topology/no-short/BOM assertions passed (${netlist.componentsByDesignator.size} components, ${netlist.nets.size} nets).`
        : `${failed}/${checked} topology/BOM assertions failed.`,
    durationMs,
    metrics: {
      componentCount: netlist.componentsByDesignator.size,
      netCount: netlist.nets.size,
      bomRowCount: bomRows.length,
      assertionsChecked: checked,
      assertionsFailed: failed,
    },
    findings,
  };
}
