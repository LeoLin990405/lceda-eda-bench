import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  evaluateDecisionsAgainstNetlist,
  type DecisionGateResult,
} from '../core/decision-guard.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { EdaDriverPort } from '../core/types.js';
import { loadDecisionLedger, type DecisionLedgerSnapshot } from '../ledger/decision-store.js';
import { auditProject } from './project-auditor.js';

export interface CheckProjectDecisionsOptions {
  storePath: string;
  projectPath: string;
  outDir: string;
  includePcb?: boolean;
  driver?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface CheckProjectDecisionsResult {
  ledger: DecisionLedgerSnapshot;
  gate: DecisionGateResult;
  auditVerdict: string;
  auditScore: number;
  outDir: string;
}

/**
 * Verifies any .eprj3 project against a SHA-256 hash-chained hardware decision ledger
 * by running an isolated sandbox audit and evaluating every active constraint against the real .enet netlist.
 */
export async function checkProjectAgainstDecisions(
  opts: CheckProjectDecisionsOptions,
): Promise<CheckProjectDecisionsResult> {
  const ledger = await loadDecisionLedger(opts.storePath);
  if (!ledger.ok) {
    throw new Error(`Decision ledger integrity failed: ${ledger.reason ?? 'unknown'}`);
  }

  const outDir = path.resolve(opts.outDir);
  const auditRes = await auditProject({
    projectPath: opts.projectPath,
    outDir,
    includePcb: opts.includePcb,
    driver: opts.driver,
    cliVersionOverride: opts.cliVersionOverride,
  });

  if (!auditRes.report.artifacts.netlistPath) {
    return {
      ledger,
      gate: {
        allowed: false,
        checkedDecisions: ledger.activeDecisions.length,
        violations: [
          {
            decisionId: 'NETLIST_UNAVAILABLE',
            targetId: opts.projectPath,
            ruleKind: 'lock_component',
            message: `Could not extract netlist for decision verification (audit verdict=${auditRes.summary.verdict}).`,
            rationale: 'Decision ledger verification requires a valid exported .enet netlist.',
            sourceQuote: 'EDA-Bench L4 netlist requirement',
            recoveryHint: 'Fix L1 format errors or JLCEDA Pro CLI bridge issues first.',
          },
        ],
      },
      auditVerdict: auditRes.summary.verdict,
      auditScore: auditRes.summary.score,
      outDir,
    };
  }

  const netlistRaw = await readFile(auditRes.report.artifacts.netlistPath, 'utf8');
  const netlist = parseJlcNetlist(netlistRaw);
  const gate = evaluateDecisionsAgainstNetlist(ledger.activeDecisions, netlist);

  return {
    ledger,
    gate,
    auditVerdict: auditRes.summary.verdict,
    auditScore: auditRes.summary.score,
    outDir,
  };
}
