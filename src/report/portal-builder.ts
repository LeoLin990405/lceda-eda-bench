import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskSpec } from '../core/types.js';
import {
  aggregateCalibrationSuites,
  parseEddScorecardMarkdown,
  type ParsedEddScorecard,
} from '../eval/scorecard-parser.js';
import { VENDOR_PRESETS, type VendorPreset } from '../providers/presets.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import {
  renderCalibrationPortalHtml,
  renderTaskCatalogHtml,
} from './portal-pages.js';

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
  tasksHtmlPath: string;
  calibrationHtmlPath: string;
  suites: ParsedEddScorecard[];
}

export async function buildPortalSite(
  options: BuildPortalOptions,
): Promise<BuildPortalResult> {
  const tasks = options.tasks ?? TASK_REGISTRY;
  const vendors = options.vendors ?? Object.values(VENDOR_PRESETS);

  const suites: ParsedEddScorecard[] = [];
  try {
    const entries = (await readdir(options.reportsDir)).sort();
    for (const file of entries) {
      if (!file.endsWith('.md') || !file.includes('edd-scorecard')) continue;
      const md = await readFile(path.join(options.reportsDir, file), 'utf8');
      const parsed = parseEddScorecardMarkdown(file, md);
      if (parsed) suites.push(parsed);
    }
  } catch {
    // reportsDir may not exist yet in isolated unit test runs
  }

  await mkdir(options.outDir, { recursive: true });
  const tasksHtmlPath = path.join(options.outDir, 'tasks.html');
  const calibrationHtmlPath = path.join(options.outDir, 'calibration.html');

  await writeFile(tasksHtmlPath, renderTaskCatalogHtml(tasks), 'utf8');
  await writeFile(calibrationHtmlPath, renderCalibrationPortalHtml(suites, tasks, vendors), 'utf8');

  const agg = aggregateCalibrationSuites(suites);
  return {
    taskCount: tasks.length,
    suiteCount: agg.suiteCount,
    totalOracleTrials: agg.totalTrials,
    allCalibrationReady: agg.allCalibrationReady,
    tasksHtmlPath,
    calibrationHtmlPath,
    suites,
  };
}
