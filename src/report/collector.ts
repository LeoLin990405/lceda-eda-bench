import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { JudgeReport, TrialSummaryRecord } from '../core/types.js';
import type { EddLabeledTrial } from '../eval/edd-metrics.js';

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
