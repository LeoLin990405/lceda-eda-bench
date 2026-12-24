import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TrialSummaryRecord } from '../core/types.js';
import { buildVendorLeaderboard } from '../eval/edd-metrics.js';
import { collectTrialEvidenceBundle } from '../report/collector.js';
import { renderHtmlLeaderboard } from '../report/html-editorial.js';

test('F6 HTML v2 workbench deduplicates identical PNGs in pngPool, extracts L1-L5 & SHA-256 hash, and escapes XSS safely', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-f6-wb-'));
  try {
    const sharedPng = Buffer.from('identical-schematic-png-payload-bytes');
    const makeTrial = async (dirName: string, runId: string, verdict: 'PASS' | 'FAIL') => {
      const tDir = path.join(tmp, dirName);
      await mkdir(path.join(tDir, 'judge', 'artifacts'), { recursive: true });
      const summary: TrialSummaryRecord = {
        runId,
        timestamp: '2026-12-24T00:00:00.000Z',
        vendor: 'TestVendor',
        model: 'test-model-1',
        agentKind: 'reference-harness',
        contextMode: 'managed',
        taskId: 'T1-i2c-missing-sda-pullup',
        taskCategory: 'T1_FAULT_REPAIR',
        verdict,
        score: verdict === 'PASS' ? 100 : 60,
        failureMode: verdict === 'PASS' ? 'NONE' : 'TOPOLOGY_DISCONNECT',
        totalDurationMs: 4200,
        inputTokens: 1500,
        outputTokens: 300,
        estimatedUsd: 0.0025,
        turns: 2,
        toolCalls: 3,
        failedToolCalls: 0,
        constraintRetentionPct: verdict === 'PASS' ? 100 : 80,
        ledgerVerified: true,
        reproCommand: 'node dist/cli.js run-model --vendor test --task T1-i2c-missing-sda-pullup',
        schematicPngRelPath: 'judge/artifacts/schematic.png',
      };
      await writeFile(path.join(tDir, 'trial-summary.json'), JSON.stringify(summary), 'utf8');
      await writeFile(
        path.join(tDir, 'judge', 'report.json'),
        JSON.stringify({
          layers: [
            {
              layer: 'L1_FORMAT',
              verdict: 'PASS',
              summary: 'Validated <script>alert(1)</script> cleanly',
              findings: [],
            },
          ],
        }),
        'utf8',
      );
      await writeFile(
        path.join(tDir, 'events.jsonl'),
        `${JSON.stringify({ seq: 1, hash: 'aaa111' })}\n${JSON.stringify({ seq: 2, hash: 'bbb222deadbeef' })}\n`,
        'utf8',
      );
      await writeFile(path.join(tDir, 'judge', 'artifacts', 'schematic.png'), sharedPng);
      return summary;
    };

    const s1 = await makeTrial('run-a', 'run-a-id', 'PASS');
    const s2 = await makeTrial('run-b', 'run-b-id', 'FAIL');

    const bundle = await collectTrialEvidenceBundle(tmp);
    // 2 trials share 1 deduplicated PNG entry
    assert.equal(Object.keys(bundle.byRunId).length, 2);
    assert.equal(Object.keys(bundle.pngPool).length, 1);
    assert.equal(bundle.byRunId['run-a-id']!.ledgerHeadHash, 'bbb222deadbeef');
    assert.equal(bundle.byRunId['run-a-id']!.ledgerEventCount, 2);
    assert.equal(bundle.byRunId['run-a-id']!.pngHash, bundle.byRunId['run-b-id']!.pngHash);

    const rows = buildVendorLeaderboard([s1, s2]);
    const html = renderHtmlLeaderboard(rows, [s1, s2], bundle);
    assert.ok(html.includes('id="evidenceDrawer"'));
    assert.ok(html.includes('id="workbenchData"'));
    assert.ok(html.includes('bbb222deadbeef'));
    // Must escape raw </script> inside embedded JSON payload
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('\\u003cscript\\u003ealert(1)\\u003c/script\\u003e'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
