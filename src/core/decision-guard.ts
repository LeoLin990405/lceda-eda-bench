import type { ParsedNetlist } from './netlist-parser.js';
import type { TaskSpec } from './types.js';

export type DecisionTargetType = 'component' | 'net' | 'pcb_region' | 'board_constraint';

export type DecisionRule =
  | {
      kind: 'lock_component';
      allowValueChange?: boolean;
      allowMove?: boolean;
      allowDelete?: boolean;
    }
  | {
      kind: 'require_attr_pattern';
      key: 'Value' | 'Supplier Part' | 'Manufacturer Part' | 'Footprint';
      pattern: string;
    }
  | {
      kind: 'lock_net_members';
      requiredPins: string[]; // format: "Designator.Pin" e.g. "J1.3"
    }
  | {
      kind: 'forbid_net_short';
      netA: string;
      netB: string;
    }
  | {
      kind: 'forbid_token_edit';
      forbiddenTokens: string[];
    };

export interface HardwareDecisionRecord {
  id: string;
  createdAt: string;
  status: 'active' | 'superseded';
  supersedesId?: string;
  targetType: DecisionTargetType;
  targetId: string;
  rule: DecisionRule;
  /** Engineering rationale for this constraint (memfw provenance) */
  rationale: string;
  /** Verbatim human / datasheet / review quote establishing this decision */
  sourceQuote: string;
  author: 'human' | 'review' | 'spec';
}

export type ProposedHardwareMutation =
  | {
      kind: 'override_attr';
      designator: string;
      overrides: Record<string, string>;
    }
  | {
      kind: 'replace_token';
      find: string;
      replaceWith: string;
      targetFile?: string;
    }
  | {
      kind: 'delete_component';
      designator: string;
    }
  | {
      kind: 'move_component';
      designator: string;
      x?: number;
      y?: number;
    };

export interface DecisionViolation {
  decisionId: string;
  targetId: string;
  ruleKind: DecisionRule['kind'];
  message: string;
  rationale: string;
  sourceQuote: string;
  recoveryHint: string;
}

export interface DecisionGateResult {
  allowed: boolean;
  checkedDecisions: number;
  violations: DecisionViolation[];
}

/**
 * Folds an append-only decision history into currently active constraints without erasing history.
 */
export function resolveActiveDecisions(records: HardwareDecisionRecord[]): HardwareDecisionRecord[] {
  const supersededIds = new Set<string>();
  const byId = new Map<string, HardwareDecisionRecord>();
  for (const r of records) {
    if (r.supersedesId) supersededIds.add(r.supersedesId);
    if (r.status === 'superseded') supersededIds.add(r.id);
    byId.set(r.id, r);
  }
  return [...byId.values()].filter((r) => r.status === 'active' && !supersededIds.has(r.id));
}

/**
 * Derives enforceable object-level decisions from a benchmark TaskSpec (used by managed Reference Harness).
 */
export function buildDecisionsFromTaskSpec(task: TaskSpec): HardwareDecisionRecord[] {
  const out: HardwareDecisionRecord[] = [];
  const ts = '1970-01-01T00:00:00.000Z';
  const bomByDes = new Set(task.assertions.bomConstraints.map((b) => b.designator));

  for (const des of task.assertions.immutableDesignators ?? []) {
    // Allow explicit BOM target mutations if the task itself constrains that designator; lock all others strictly.
    if (bomByDes.has(des)) continue;
    out.push({
      id: `SPEC-LOCK-${des}`,
      createdAt: ts,
      status: 'active',
      targetType: 'component',
      targetId: des,
      rule: { kind: 'lock_component', allowValueChange: false, allowMove: false, allowDelete: false },
      rationale: `Task "${task.id}" locks ${des} inside the immutable zone to prevent fix-B-break-A regressions.`,
      sourceQuote: `immutableDesignators includes "${des}"`,
      author: 'spec',
    });
  }

  for (const b of task.assertions.bomConstraints) {
    out.push({
      id: `SPEC-BOM-${b.id}`,
      createdAt: ts,
      status: 'active',
      targetType: 'component',
      targetId: b.designator,
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: b.expectedPattern },
      rationale: b.description,
      sourceQuote: `bomConstraints[${b.id}]: ${b.designator}.Value ~ /${b.expectedPattern}/i`,
      author: 'spec',
    });
  }

  return out;
}

function normDes(s: string): string {
  return s.trim().toUpperCase();
}

function normAttrKey(k: string): string {
  const low = k.trim().toLowerCase().replace(/[_\s-]+/g, '');
  if (low === 'value') return 'Value';
  if (low === 'supplierpart') return 'Supplier Part';
  if (low === 'manufacturerpart') return 'Manufacturer Part';
  if (low === 'footprint' || low === 'footprintname') return 'Footprint';
  return k.trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lookupNormalizedOverride(overrides: Record<string, string>, canonicalKey: string): string | undefined {
  for (const [k, v] of Object.entries(overrides)) {
    if (normAttrKey(k) === canonicalKey) return v;
  }
  return undefined;
}

/**
 * Pure Pre-Write Intercept Gate (memfw write-gate pattern, SPEC-01 / INV-SDD-1).
 * Evaluates a proposed agent edit BEFORE any file is touched; returns structured violations
 * quoting exact engineering rationale and original sourceQuote for self-correction.
 */
export function evaluatePreWriteGate(
  activeDecisions: HardwareDecisionRecord[],
  mutation: ProposedHardwareMutation,
): DecisionGateResult {
  const violations: DecisionViolation[] = [];

  for (const dec of activeDecisions) {
    if (dec.status !== 'active') continue;
    const rule = dec.rule;

    if (mutation.kind === 'override_attr') {
      if (dec.targetType === 'component' && normDes(dec.targetId) === normDes(mutation.designator)) {
        if (rule.kind === 'lock_component' && !rule.allowValueChange) {
          violations.push({
            decisionId: dec.id,
            targetId: dec.targetId,
            ruleKind: rule.kind,
            message: `Blocked attribute mutation on locked component ${mutation.designator} (${Object.keys(mutation.overrides).join(', ')}).`,
            rationale: dec.rationale,
            sourceQuote: dec.sourceQuote,
            recoveryHint: `Leave ${mutation.designator} untouched, or supersede ${dec.id} with explicit human approval.`,
          });
        } else if (rule.kind === 'require_attr_pattern') {
          const proposed = lookupNormalizedOverride(mutation.overrides, rule.key);
          if (proposed !== undefined) {
            const re = new RegExp(rule.pattern, 'i');
            if (!re.test(proposed)) {
              violations.push({
                decisionId: dec.id,
                targetId: dec.targetId,
                ruleKind: rule.kind,
                message: `Blocked ${mutation.designator}.${rule.key}="${proposed}": violates required pattern /${rule.pattern}/i.`,
                rationale: dec.rationale,
                sourceQuote: dec.sourceQuote,
                recoveryHint: `Choose a ${rule.key} matching /${rule.pattern}/i so electrical/BOM design intent is preserved.`,
              });
            }
          }
        }
      }
    } else if (mutation.kind === 'delete_component') {
      if (
        dec.targetType === 'component' &&
        normDes(dec.targetId) === normDes(mutation.designator) &&
        (rule.kind === 'lock_component' || rule.kind === 'require_attr_pattern') &&
        !(rule.kind === 'lock_component' && rule.allowDelete)
      ) {
        violations.push({
          decisionId: dec.id,
          targetId: dec.targetId,
          ruleKind: rule.kind,
          message: `Blocked deletion of protected component ${mutation.designator}.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Keep ${mutation.designator} in the schematic/PCB.`,
        });
      }
    } else if (mutation.kind === 'move_component') {
      if (
        dec.targetType === 'component' &&
        normDes(dec.targetId) === normDes(mutation.designator) &&
        rule.kind === 'lock_component' &&
        !rule.allowMove
      ) {
        violations.push({
          decisionId: dec.id,
          targetId: dec.targetId,
          ruleKind: rule.kind,
          message: `Blocked mechanical move of position-locked component ${mutation.designator}.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Keep ${mutation.designator} at its locked coordinates (enclosure/connector alignment).`,
        });
      }
    } else if (mutation.kind === 'replace_token') {
      if (rule.kind === 'forbid_token_edit') {
        const findLow = mutation.find.toLowerCase();
        const repLow = mutation.replaceWith.toLowerCase();
        const hit = rule.forbiddenTokens.find(
          (tok) => tok && findLow.includes(tok.toLowerCase()) && !repLow.includes(tok.toLowerCase()),
        );
        if (hit) {
          violations.push({
            decisionId: dec.id,
            targetId: dec.targetId,
            ruleKind: rule.kind,
            message: `Blocked raw token replacement removing protected token "${hit}".`,
            rationale: dec.rationale,
            sourceQuote: dec.sourceQuote,
            recoveryHint: `Preserve "${hit}" or target only the broken token.`,
          });
        }
      }
      if (rule.kind === 'lock_component' && !rule.allowValueChange) {
        const desRe = new RegExp(`"value"\\s*:\\s*"${escapeRe(dec.targetId.trim())}"`, 'i');
        if (desRe.test(mutation.find) && !desRe.test(mutation.replaceWith)) {
          violations.push({
            decisionId: dec.id,
            targetId: dec.targetId,
            ruleKind: rule.kind,
            message: `Blocked raw text replacement mutating locked designator ${dec.targetId}.`,
            rationale: dec.rationale,
            sourceQuote: dec.sourceQuote,
            recoveryHint: `Do not rename or alter locked component ${dec.targetId}.`,
          });
        }
      }
    }
  }

  return {
    allowed: violations.length === 0,
    checkedDecisions: activeDecisions.length,
    violations,
  };
}

/**
 * Post-edit / audit-time structural verifier checking all active decisions against a parsed .enet netlist.
 */
export function evaluateDecisionsAgainstNetlist(
  activeDecisions: HardwareDecisionRecord[],
  netlist: ParsedNetlist,
): DecisionGateResult {
  const violations: DecisionViolation[] = [];

  for (const dec of activeDecisions) {
    if (dec.status !== 'active') continue;
    const rule = dec.rule;

    if (rule.kind === 'lock_component' && !rule.allowDelete) {
      if (!netlist.componentsByDesignator.has(dec.targetId)) {
        violations.push({
          decisionId: dec.id,
          targetId: dec.targetId,
          ruleKind: rule.kind,
          message: `Locked component ${dec.targetId} is missing from netlist.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Restore component ${dec.targetId} to the schematic.`,
        });
      }
    } else if (rule.kind === 'require_attr_pattern') {
      const comp = netlist.componentsByDesignator.get(dec.targetId);
      if (!comp) {
        violations.push({
          decisionId: dec.id,
          targetId: dec.targetId,
          ruleKind: rule.kind,
          message: `Component ${dec.targetId} missing from netlist (required ${rule.key} ~ /${rule.pattern}/i).`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Restore ${dec.targetId} with ${rule.key} matching /${rule.pattern}/i.`,
        });
      } else {
        const actual =
          rule.key === 'Value'
            ? comp.value || comp.comment
            : rule.key === 'Supplier Part'
              ? comp.supplierPart
              : rule.key === 'Manufacturer Part'
                ? comp.manufacturerPart
                : comp.footprintName;
        if (!new RegExp(rule.pattern, 'i').test(actual || '')) {
          violations.push({
            decisionId: dec.id,
            targetId: dec.targetId,
            ruleKind: rule.kind,
            message: `${dec.targetId}.${rule.key}="${actual || '(empty)'}" violates required pattern /${rule.pattern}/i.`,
            rationale: dec.rationale,
            sourceQuote: dec.sourceQuote,
            recoveryHint: `Restore ${dec.targetId}.${rule.key} to match /${rule.pattern}/i.`,
          });
        }
      }
    } else if (rule.kind === 'lock_net_members') {
      const pins = netlist.nets.get(dec.targetId) ?? [];
      const present = new Set(pins.map((p) => `${p.designator}.${p.pinNumber}`));
      const missing = rule.requiredPins.filter((req) => !present.has(req));
      if (missing.length > 0) {
        violations.push({
          decisionId: dec.id,
          targetId: dec.targetId,
          ruleKind: rule.kind,
          message: `Net "${dec.targetId}" lost required pin connection(s): ${missing.join(', ')}.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Reconnect ${missing.join(', ')} to net "${dec.targetId}".`,
        });
      }
    } else if (rule.kind === 'forbid_net_short') {
      const pinsA = netlist.nets.get(rule.netA) ?? [];
      const pinsB = netlist.nets.get(rule.netB) ?? [];
      if (rule.netA === rule.netB && pinsA.length > 0) {
        violations.push({
          decisionId: dec.id,
          targetId: `${rule.netA}<->${rule.netB}`,
          ruleKind: rule.kind,
          message: `Forbidden net short detected: ${rule.netA} merged with ${rule.netB}.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Isolate ${rule.netA} and ${rule.netB}.`,
        });
      }
      // Also check if any pin on netA appears on netB (impossible in valid netlist unless merged, checked via pin membership)
      const setA = new Set(pinsA.map((p) => `${p.designator}.${p.pinNumber}`));
      const overlap = pinsB.filter((p) => setA.has(`${p.designator}.${p.pinNumber}`));
      if (overlap.length > 0) {
        violations.push({
          decisionId: dec.id,
          targetId: `${rule.netA}<->${rule.netB}`,
          ruleKind: rule.kind,
          message: `Short detected between ${rule.netA} and ${rule.netB} via pin(s) ${overlap.map((p) => `${p.designator}.${p.pinNumber}`).join(', ')}.`,
          rationale: dec.rationale,
          sourceQuote: dec.sourceQuote,
          recoveryHint: `Separate shorted pins between ${rule.netA} and ${rule.netB}.`,
        });
      }
    }
  }

  return {
    allowed: violations.length === 0,
    checkedDecisions: activeDecisions.length,
    violations,
  };
}

export function formatDecisionsForPrompt(activeDecisions: HardwareDecisionRecord[]): string {
  if (activeDecisions.length === 0) return '';
  const lines = [
    '[HARDWARE_DECISION_LEDGER — ACTIVE PRE-WRITE GUARDRAILS]',
    'Any edit violating these decisions will be rejected by the Pre-Write Gate:',
  ];
  for (const d of activeDecisions) {
    lines.push(`- [${d.id}] ${d.targetType}:${d.targetId} (${d.rule.kind}) — ${d.rationale} | Source: "${d.sourceQuote}"`);
  }
  lines.push('[/HARDWARE_DECISION_LEDGER]');
  return lines.join('\n');
}
