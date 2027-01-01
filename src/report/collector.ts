import { createHash } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { JudgeReport, TrialSummaryRecord, Verdict } from '../core/types.js';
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

function sanitizePublicCommand(cmd: string): string {
  return cmd
    .replace(/(?:\/Users\/[^/\s"']+|\/home\/[^/\s"']+|C:\\Users\\[^\\\s"']+)(?:\/[^\s"']*)?\/lceda-eda-bench\//g, './')
    .replace(/(?:\/Users\/[^/\s"']+|\/home\/[^/\s"']+)\//g, '~/')
    .replace(/C:\\Users\\[^\\\s"']+\\/gi, '~\\');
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
          if (parsed && parsed.runId && parsed.verdict) {
            if (typeof parsed.reproCommand === 'string') {
              parsed.reproCommand = sanitizePublicCommand(parsed.reproCommand);
            }
            results.push(parsed);
          }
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
 * and frequency-prioritized content-hash deduplicated schematic PNGs for the
 * interactive HTML v2 workbench.
 */
export async function collectTrialEvidenceBundle(
  runsDir: string,
  maxUniquePngs = 8,
): Promise<EvidenceBundle> {
  const byRunId: Record<string, TrialEvidenceDetail> = {};
  const pngPool: Record<string, string> = {};
  const trialPngHash = new Map<string, string>();
  const hashStats = new Map<string, { count: number; samplePath: string }>();

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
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
                trialPngHash.set(summary.runId, hash);
                const prev = hashStats.get(hash);
                if (prev) {
                  prev.count += 1;
                } else {
                  hashStats.set(hash, { count: 1, samplePath: pngPath });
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

  // Prioritize the most frequently shared PNGs so rare count-1 snapshots never evict
  // dominant board schematics shared across dozens of trials (e.g., T6-T8 hard-suite).
  const selectedHashes = [...hashStats.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, maxUniquePngs));

  const selectedSet = new Set<string>();
  for (const [hash, info] of selectedHashes) {
    try {
      const bytes = await readFile(info.samplePath);
      if (bytes.length > 0) {
        pngPool[hash] = `data:image/png;base64,${bytes.toString('base64')}`;
        selectedSet.add(hash);
      }
    } catch {
      // skip if file vanished between passes
    }
  }

  for (const [runId, hash] of trialPngHash.entries()) {
    if (selectedSet.has(hash) && byRunId[runId]) {
      byRunId[runId]!.pngHash = hash;
    }
  }

  return { byRunId, pngPool };
}

const VALID_ORACLE_VERDICTS = new Set<Verdict>(['PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR']);

/**
 * Collects labeled golden/faulted oracle reports under an oracle runs directory for EDD calibration.
 * BUG-AUD-11: unreadable, malformed, or verdict-invalid oracle report.json files are never silently
 * dropped; they are recorded as ERROR trials with their path so errorCount increments and
 * calibrationReady becomes false.
 */
export async function collectOracleLabeledTrials(runsDir: string): Promise<EddLabeledTrial[]> {
  const trials: EddLabeledTrial[] = [];
  const rootDir = path.resolve(runsDir);

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      return;
    }
    const parentName = path.basename(dir);
    const isOracleDir = parentName === 'golden' || parentName === 'fault';

    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (isOracleDir && ent.name === 'report.json') {
        const expectedVerdict: 'PASS' | 'FAIL' = parentName === 'golden' ? 'PASS' : 'FAIL';
        const fallbackTaskId = path.basename(path.dirname(dir));
        const relPath = path.relative(rootDir, full).replace(/\\/g, '/');
        try {
          const raw = await readFile(full, 'utf8');
          const parsed = JSON.parse(raw) as Partial<JudgeReport> | null;
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            typeof parsed.verdict === 'string' &&
            VALID_ORACLE_VERDICTS.has(parsed.verdict as Verdict)
          ) {
            const taskId =
              typeof parsed.taskId === 'string' && parsed.taskId.trim().length > 0
                ? parsed.taskId
                : fallbackTaskId;
            const durationMs =
              typeof parsed.totalDurationMs === 'number' && Number.isFinite(parsed.totalDurationMs)
                ? parsed.totalDurationMs
                : 0;
            trials.push({
              taskId,
              expectedVerdict,
              actualVerdict: parsed.verdict as Verdict,
              durationMs,
              sourcePath: relPath,
            });
          } else {
            const isObj = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
            const rawVerdict = isObj
              ? String((parsed as Record<string, unknown>).verdict ?? 'missing')
              : 'non-object';
            const taskId =
              isObj &&
              typeof (parsed as Partial<JudgeReport>).taskId === 'string' &&
              (parsed as Partial<JudgeReport>).taskId!.trim().length > 0
                ? (parsed as Partial<JudgeReport>).taskId!
                : fallbackTaskId;
            trials.push({
              taskId,
              expectedVerdict,
              actualVerdict: 'ERROR',
              durationMs: 0,
              sourcePath: relPath,
              readError: `Invalid or missing 4-state verdict (${rawVerdict}) in ${relPath}`,
            });
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          trials.push({
            taskId: fallbackTaskId,
            expectedVerdict,
            actualVerdict: 'ERROR',
            durationMs: 0,
            sourcePath: relPath,
            readError: `Failed to read/parse ${relPath}: ${msg}`,
          });
        }
        continue;
      }
      if (ent.isDirectory()) {
        await walk(full);
      }
    }
  }
  await walk(rootDir);
  return trials;
}
