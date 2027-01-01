import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskSpec } from '../core/types.js';
import {
  aggregateCalibrationSuites,
  aggregateCrossOsCalibration,
  parseCrossOsCalibrationJson,
  parseEddScorecardMarkdown,
  parseFormalCertificateJson,
  type CrossOsCalibrationRecord,
  type FormalVerificationCertificate,
  type ParsedEddScorecard,
} from '../eval/scorecard-parser.js';
import { parseRealWorldStressJson, type RealWorldStressReport } from '../eval/real-world-parser.js';
import { parseSkillAbJson, type ParsedSkillAbReport } from '../eval/skill-ab-parser.js';
import { VENDOR_PRESETS, type VendorPreset } from '../providers/presets.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import {
  renderCalibrationPortalHtml,
  renderTaskCatalogHtml,
} from './portal-pages.js';

const CROSS_OS_SCORECARD_RE = /^(macos|linux|windows)-.*edd-scorecard\.md$/i;

function osSortRank(osName: string): number {
  const low = osName.toLowerCase();
  if (low.includes('mac') || low.includes('darwin')) return 0;
  if (low.includes('ubuntu') || low.includes('linux')) return 1;
  if (low.includes('win')) return 2;
  return 3;
}

export interface BuildPortalOptions {
  reportsDir: string;
  outDir: string;
  tasks?: TaskSpec[];
  vendors?: VendorPreset[];
}

export interface BuildPortalResult {
  taskCount: number;
  suiteCount: number;
  totalOracleTrials: number;
  allCalibrationReady: boolean;
  crossOsCount: number;
  crossOsTotalTrials: number;
  formalVerificationPassed: boolean;
  realWorldBoardsVerified: number;
  tasksHtmlPath: string;
  calibrationHtmlPath: string;
  suites: ParsedEddScorecard[];
  crossOsRecords: CrossOsCalibrationRecord[];
  formalCertificate: FormalVerificationCertificate | null;
  realWorldStress: RealWorldStressReport | null;
  skillAbReport: ParsedSkillAbReport | null;
}

export async function buildPortalSite(
  options: BuildPortalOptions,
): Promise<BuildPortalResult> {
  const tasks = options.tasks ?? TASK_REGISTRY;
  const vendors = options.vendors ?? Object.values(VENDOR_PRESETS);

  const crossOsRecords: CrossOsCalibrationRecord[] = [];
  const crossOsDir = path.join(options.reportsDir, 'cross-os');
  try {
    const crossEntries = (await readdir(crossOsDir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of crossEntries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const raw = await readFile(path.join(crossOsDir, entry.name), 'utf8');
        const parsed = parseCrossOsCalibrationJson(raw);
        if (parsed) crossOsRecords.push(parsed);
      } catch {
        // Ignore individual unreadable JSON files without aborting remaining OS records
      }
    }
  } catch {
    // reports/cross-os may not exist yet; fall back gracefully to static matrix cards
  }
  crossOsRecords.sort(
    (a, b) =>
      osSortRank(a.os) - osSortRank(b.os) ||
      a.os.localeCompare(b.os) ||
      a.host.localeCompare(b.host),
  );

  const crossOsScorecardFiles = new Set(
    crossOsRecords.map((r) => path.basename(r.scorecardFile)),
  );

  const suites: ParsedEddScorecard[] = [];
  try {
    const entries = (await readdir(options.reportsDir)).sort();
    for (const file of entries) {
      if (!file.endsWith('.md') || !file.includes('edd-scorecard')) continue;
      if (crossOsScorecardFiles.has(file) || CROSS_OS_SCORECARD_RE.test(file)) continue;
      const md = await readFile(path.join(options.reportsDir, file), 'utf8');
      const parsed = parseEddScorecardMarkdown(file, md);
      if (parsed) suites.push(parsed);
    }
  } catch {
    // reportsDir may not exist yet in isolated unit test runs
  }

  let formalCertificate: FormalVerificationCertificate | null = null;
  try {
    const rawFormal = await readFile(
      path.join(options.reportsDir, 'formal-verification-certificate.json'),
      'utf8',
    );
    formalCertificate = parseFormalCertificateJson(rawFormal);
  } catch {
    // formal-verification-certificate.json is optional in isolated unit tests
  }

  let realWorldStress: RealWorldStressReport | null = null;
  try {
    const rawRw = await readFile(path.join(options.reportsDir, 'real-world-stress.json'), 'utf8');
    realWorldStress = parseRealWorldStressJson(rawRw);
  } catch {
    // real-world-stress.json is optional in isolated unit tests
  }

  let skillAbReport: ParsedSkillAbReport | null = null;
  try {
    const rawSkillAb = await readFile(path.join(options.reportsDir, 'skill-benchmark-ab.json'), 'utf8');
    skillAbReport = parseSkillAbJson(rawSkillAb);
  } catch {
    // skill-benchmark-ab.json is optional in isolated unit tests
  }

  await mkdir(options.outDir, { recursive: true });
  const enOutDir = path.join(options.outDir, 'en');
  await mkdir(enOutDir, { recursive: true });

  const tasksHtmlPath = path.join(options.outDir, 'tasks.html');
  const calibrationHtmlPath = path.join(options.outDir, 'calibration.html');
  const enTasksHtmlPath = path.join(enOutDir, 'tasks.html');
  const enCalibrationHtmlPath = path.join(enOutDir, 'calibration.html');

  await writeFile(tasksHtmlPath, renderTaskCatalogHtml(tasks, 'zh'), 'utf8');
  await writeFile(
    calibrationHtmlPath,
    renderCalibrationPortalHtml(suites, tasks, vendors, crossOsRecords, formalCertificate, 'zh', realWorldStress, skillAbReport),
    'utf8',
  );
  await writeFile(enTasksHtmlPath, renderTaskCatalogHtml(tasks, 'en'), 'utf8');
  await writeFile(
    enCalibrationHtmlPath,
    renderCalibrationPortalHtml(suites, tasks, vendors, crossOsRecords, formalCertificate, 'en', realWorldStress, skillAbReport),
    'utf8',
  );

  const agg = aggregateCalibrationSuites(suites);
  const crossOsAgg = aggregateCrossOsCalibration(crossOsRecords);
  return {
    taskCount: tasks.length,
    suiteCount: agg.suiteCount,
    totalOracleTrials: agg.totalTrials,
    allCalibrationReady: agg.allCalibrationReady,
    crossOsCount: crossOsAgg.osCount,
    crossOsTotalTrials: crossOsAgg.totalTrials,
    formalVerificationPassed: formalCertificate?.allPassed ?? false,
    realWorldBoardsVerified: realWorldStress?.summary.boardsTested ?? 0,
    tasksHtmlPath,
    calibrationHtmlPath,
    suites,
    crossOsRecords,
    formalCertificate,
    realWorldStress,
    skillAbReport,
  };
}
