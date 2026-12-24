import { createHash } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { JudgeReport, TrialSummaryRecord } from '../core/types.js';
import type { EddLabeledTrial } from '../eval/edd-metrics.js';

export interface TrialEvidenceLayer {
  layer: string;
  verdict: string;
  summary: string;
  findings: Array<{ severity: string; code: string; message: string; location?: string }>;
}

export interface TrialEvidenceDetail {
  runId: string;
  layers: TrialEvidenceLayer[];
  ledgerHeadHash?: string;
  ledgerEventCount?: number;
  pngHash?: string;
  hasGerber?: boolean;
  hasPickAndPlace?: boolean;
}

export interface EvidenceBundle {
  byRunId: Record<string, TrialEvidenceDetail>;
  pngPool: Record<string, string>;
}

export async function collectTrialSummaries(runsDir: string): Promise<TrialSummaryRecord[]> {
  const results: TrialSummaryRecord[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name === 'trial-summary.json') {
        try {
          const parsed = JSON.parse(await readFile(full, 'utf8')) as TrialSummaryRecord;
          if (parsed && parsed.runId && parsed.verdict) results.push(parsed);
        } catch {
          // ignore unreadable json
        }
      }
    }
  }
  await walk(path.resolve(runsDir));
  results.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return results;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readLedgerSummary(trialDir: string): Promise<{ headHash?: string; eventCount?: number }> {
  for (const rel of ['events.jsonl', path.join('judge', 'events.jsonl')]) {
    const p = path.join(trialDir, rel);
    try {
      const lines = (await readFile(p, 'utf8'))
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) continue;
      const last = JSON.parse(lines[lines.length - 1]!) as { hash?: string };
      return { headHash: last.hash, eventCount: lines.length };
    } catch {
      // try next candidate
    }
  }
  return {};
}

async function readJudgeReport(trialDir: string): Promise<JudgeReport | null> {
  for (const rel of [path.join('judge', 'report.json'), 'report.json']) {
    try {
      const r = JSON.parse(await readFile(path.join(trialDir, rel), 'utf8')) as JudgeReport;
      if (r && Array.isArray(r.layers)) return r;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Collects per-trial L1-L5 findings, SHA-256 ledger head hash, Gerber/PnP flags,
 * and content-hash deduplicated schematic PNGs for the interactive HTML v2 workbench.
 */
export async function collectTrialEvidenceBundle(
  runsDir: string,
  maxUniquePngs = 6,
): Promise<EvidenceBundle> {
  const byRunId: Record<string, TrialEvidenceDetail> = {};
  const pngPool: Record<string, string> = {};

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name === 'trial-summary.json') {
        try {
          const summary = JSON.parse(await readFile(full, 'utf8')) as TrialSummaryRecord;
          if (!summary?.runId) continue;
          const trialDir = path.dirname(full);
          const report = await readJudgeReport(trialDir);
          const ledger = await readLedgerSummary(trialDir);

          const layers: TrialEvidenceLayer[] = (report?.layers ?? []).map((l) => ({
            layer: l.layer,
            verdict: l.verdict,
            summary: l.summary,
            findings: (l.findings ?? []).slice(0, 12).map((f) => ({
              severity: f.severity,
              code: f.code,
              message: f.message,
              location: f.location,
            })),
          }));

          const hasGerber =
            (await fileExists(path.join(trialDir, 'judge', 'artifacts', 'gerber.zip'))) ||
            (await fileExists(path.join(trialDir, 'artifacts', 'gerber.zip')));
          const hasPickAndPlace =
            (await fileExists(path.join(trialDir, 'judge', 'artifacts', 'pick-and-place.csv'))) ||
            (await fileExists(path.join(trialDir, 'artifacts', 'pick-and-place.csv')));

          let pngHash: string | undefined;
          const pngCandidates = [
            summary.schematicPngRelPath ? path.resolve(trialDir, summary.schematicPngRelPath) : '',
            path.join(trialDir, 'judge', 'artifacts', 'schematic.png'),
            path.join(trialDir, 'artifacts', 'schematic.png'),
          ].filter(Boolean);

          for (const pngPath of pngCandidates) {
            try {
              const bytes = await readFile(pngPath);
              if (bytes.length > 0) {
                const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
                if (pngPool[hash]) {
                  pngHash = hash;
                } else if (Object.keys(pngPool).length < maxUniquePngs) {
                  pngPool[hash] = `data:image/png;base64,${bytes.toString('base64')}`;
                  pngHash = hash;
                }
                break;
              }
            } catch {
              // try next candidate
            }
          }

          byRunId[summary.runId] = {
            runId: summary.runId,
            layers,
            ledgerHeadHash: ledger.headHash,
            ledgerEventCount: ledger.eventCount,
            pngHash,
            hasGerber,
            hasPickAndPlace,
          };
        } catch {
          // ignore unreadable trial
        }
      }
    }
  }

  await walk(path.resolve(runsDir));
  return { byRunId, pngPool };
}

/**
 * Collects labeled golden/faulted oracle reports under an oracle runs directory for EDD calibration.
 */
export async function collectOracleLabeledTrials(runsDir: string): Promise<EddLabeledTrial[]> {
  const trials: EddLabeledTrial[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name === 'report.json') {
        const parentName = path.basename(path.dirname(full));
        if (parentName !== 'golden' && parentName !== 'fault') continue;
        try {
          const r = JSON.parse(await readFile(full, 'utf8')) as JudgeReport;
          if (r && r.verdict) {
            trials.push({
              taskId: r.taskId ?? path.basename(path.dirname(path.dirname(full))),
              expectedVerdict: parentName === 'golden' ? 'PASS' : 'FAIL',
              actualVerdict: r.verdict,
              durationMs: r.totalDurationMs ?? 0,
            });
          }
        } catch {
          // skip unreadable report
        }
      }
    }
  }
  await walk(path.resolve(runsDir));
  return trials;
}
