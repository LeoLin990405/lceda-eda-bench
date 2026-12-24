import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  aggregateCalibrationSuites,
  parseEddScorecardMarkdown,
} from '../eval/scorecard-parser.js';
import { VENDOR_PRESETS } from '../providers/presets.js';
import { buildPortalSite } from '../report/portal-builder.js';
import {
  renderCalibrationPortalHtml,
  renderTaskCatalogHtml,
} from '../report/portal-pages.js';
import { TASK_REGISTRY } from '../tasks/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('P2-I pure scorecard-parser parses EDD scorecards and aggregates global FPR/FNR safely', () => {
  const sampleA = `# EDD Evaluation Scorecard · suite-alpha
- **Calibration Gate (INV-EDD-4)**: ✅ CALIBRATION READY
- **Total Labeled Trials**: 8 (Decisive: 8, Inconclusive: 0, Infra Error: 0)
| True Positive (Fault Caught) | 4 | — |
| True Negative (Clean Passed) | 4 | — |
| False Positive (False Alarm) | 0 (**FPR 0%**) | 0% |
| False Negative (Missed Defect) | 0 (**FNR 0%**) | 0% |
| Precision / Recall | 100% / 100% | 100% / 100% |
| Latency P50 / P95 | 6100 ms / 7200 ms | — |`;

  const sampleB = `# EDD Evaluation Scorecard · suite-beta
- **Calibration Gate (INV-EDD-4)**: ❌ NOT READY
- **Total Labeled Trials**: 6 (Decisive: 5, Inconclusive: 0, Infra Error: 1)
| True Positive (Fault Caught) | 2 | — |
| True Negative (Clean Passed) | 2 | — |
| False Positive (False Alarm) | 1 (**FPR 33.3%**) | 0% |
| False Negative (Missed Defect) | 0 (**FNR 0%**) | 0% |
| Precision / Recall | 66.7% / 100% | 100% / 100% |
| Latency P50 / P95 | 8000 ms / 9500 ms | — |`;

  assert.equal(parseEddScorecardMarkdown('invalid.md', '# Not an EDD scorecard'), null);

  const a = parseEddScorecardMarkdown('a.md', sampleA);
  const b = parseEddScorecardMarkdown('b.md', sampleB);
  assert.ok(a && b);
  assert.equal(a.calibrationReady, true);
  assert.equal(b.calibrationReady, false);
  assert.equal(b.errorCount, 1);

  const agg = aggregateCalibrationSuites([a, b]);
  assert.equal(agg.suiteCount, 2);
  assert.equal(agg.allCalibrationReady, false);
  assert.equal(agg.totalTrials, 14);
  assert.equal(agg.totalError, 1);
  assert.equal(agg.truePositive, 6);
  assert.equal(agg.trueNegative, 6);
  assert.equal(agg.falsePositive, 1);
  assert.equal(agg.globalFprPct, 14.3);
  assert.equal(agg.maxP95Ms, 9500);
});

test('P2-I Portal v3 renders 24-task catalog, calibration dashboard + CLI builder, and escapes XSS', async () => {
  const xssTask = {
    ...TASK_REGISTRY[0]!,
    id: 'T1-xss-probe',
    title: 'XSS </script><img src=x onerror=alert(1)>',
  };
  const catalogHtml = renderTaskCatalogHtml([...TASK_REGISTRY, xssTask]);
  assert.ok(catalogHtml.includes('T9-multisheet-cross-page-power-break'));
  assert.ok(catalogHtml.includes('tasks.html'));
  assert.ok(catalogHtml.includes('calibration.html'));
  assert.ok(!catalogHtml.includes('</script><img'), 'Raw </script> injection must be escaped');

  const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'eda-bench-portal-'));
  try {
    const res = await buildPortalSite({
      reportsDir: path.join(REPO_ROOT, 'reports'),
      outDir: tmpOut,
    });
    assert.equal(res.taskCount, TASK_REGISTRY.length);
    assert.ok(res.suiteCount >= 5, `Expected >=5 EDD scorecards, got ${res.suiteCount}`);
    assert.ok(res.totalOracleTrials >= 48, `Expected >=48 oracle trials, got ${res.totalOracleTrials}`);
    assert.equal(res.allCalibrationReady, true);

    const tasksHtml = await readFile(res.tasksHtmlPath, 'utf8');
    const calHtml = await readFile(res.calibrationHtmlPath, 'utf8');
    assert.ok(tasksHtml.includes('#嘉立创EDA AI生态热身赛'));
    assert.ok(calHtml.includes('ALL READY'));
    assert.ok(calHtml.includes('hardware-pr-gate.yml'));
    assert.ok(calHtml.includes('p2c-multisheet-edd-scorecard.md'));

    // Also test standalone renderer with custom vendor list
    const directCal = renderCalibrationPortalHtml(res.suites, TASK_REGISTRY, Object.values(VENDOR_PRESETS));
    assert.ok(directCal.includes('deepseek'));
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
  }
});
