import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  buildCrossProbeInvokeScript,
  convertMarkerToCanvasCircle,
  extractCrossProbeTargetsFromReport,
  mmToPcbMil,
  severityToMarkerColor,
} from '../core/editor-crossprobe.js';
import type { EdaDriverPort, JudgeReport } from '../core/types.js';
import { locateInLiveEditor } from '../runners/editor-locator.js';
import { executeMcpTool, MCP_TOOLS } from '../mcp/tools.js';
import { buildCompanionIframeHtml } from '../core/jlc-extension-iframe.js';
import { startStudioServer } from '../studio/server.js';

function createMockJudgeReport(): JudgeReport {
  return {
    schemaVersion: 'eda-bench.judge-report/v1',
    runId: 'test-run-1',
    taskId: 'T8-sim-i2c-led-overcurrent',
    timestamp: '2026-12-31T06:00:00.000Z',
    projectPath: '/tmp/Board.eprj3',
    cliVersion: '4.1.148.7025a4ca',
    verdict: 'FAIL',
    score: 70,
    totalDurationMs: 5000,
    layers: [
      {
        layer: 'L4_TOPOLOGY_BOM',
        verdict: 'FAIL',
        summary: '2 findings',
        durationMs: 100,
        metrics: {},
        findings: [
          {
            severity: 'error',
            code: 'LED_OVERCURRENT',
            message: 'Resistor R3 on net VDD_3V3 causes 59 mA LED current at (25.4, 12.7) mm',
          },
          {
            severity: 'warn',
            code: 'LCSC_EXTENDED',
            message: 'Component C4 on I2C_SDA uses extended part',
          },
        ],
      },
    ],
    artifacts: { reportJsonPath: '/tmp/report.json', reportMdPath: '/tmp/report.md' },
  };
}

test('Day9 CrossProbe Pure: mm->mil conversion, integer RGBA colors, report extraction & valid JS invoke script', () => {
  assert.equal(mmToPcbMil(25.4), 1000);
  const red = severityToMarkerColor('error');
  assert.deepEqual(red, { r: 220, g: 38, b: 38, alpha: 255 });
  assert.equal(Number.isInteger(red.alpha), true);

  const circle = convertMarkerToCanvasCircle({ xMm: 25.4, yMm: 12.7, radiusMm: 2.54 }, 'pcb');
  assert.deepEqual(circle, { type: 'circle', x: 1000, y: 500, r: 100 });

  const extracted = extractCrossProbeTargetsFromReport(createMockJudgeReport());
  assert.equal(extracted.findingCount, 2);
  assert.ok(extracted.designatorsFound.includes('R3'));
  assert.ok(extracted.designatorsFound.includes('C4'));
  assert.ok(extracted.netsFound.includes('VDD_3V3'));
  assert.ok(extracted.netsFound.includes('I2C_SDA'));
  assert.equal(extracted.markersCount, 1);

  const locateScript = buildCrossProbeInvokeScript(extracted.target);
  const clearScript = buildCrossProbeInvokeScript({ clearMarkers: true });
  new vm.Script(`async function __jlcInvoke() {\n${locateScript}\n}`);
  new vm.Script(`async function __jlcInvoke() {\n${clearScript}\n}`);
  assert.ok(locateScript.includes('doCrossProbeSelect'));
  assert.ok(locateScript.includes('generateIndicatorMarkers'));
  assert.ok(clearScript.includes('removeIndicatorMarkers'));
});

test('Day9 CrossProbe Runner, MCP #17 & Studio POST /api/locate: attaches to live GUI session without closing it', async () => {
  assert.equal(MCP_TOOLS.length, 24);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-day9-'));
  try {
    const reportPath = path.join(tmpDir, 'report.json');
    await writeFile(reportPath, JSON.stringify(createMockJudgeReport()), 'utf8');

    const invokedScripts: string[] = [];
    let headlessOpened = 0;
    const mockDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, files: [] } };
      },
      async invokeCode<T>(_sid: string, script: string) {
        invokedScripts.push(script);
        return {
          ok: true,
          value: {
            ok: true,
            mode: script.includes('"clearMarkers":true') ? 'clear' : 'locate',
            tabId: 'tab-pcb-1',
            crossProbedSch: true,
            crossProbedPcb: true,
            highlightedNets: ['VDD_3V3'],
            markersPlaced: 1,
            markersCleared: script.includes('"clearMarkers":true'),
            zoomed: true,
            toastShown: true,
            warnings: [],
          } as unknown as T,
        };
      },
      async withHeadlessSession<T>(_p: string | undefined, fn: (sid: string) => Promise<T>) {
        headlessOpened++;
        return await fn('temp-headless-1');
      },
      async listSessions() {
        return {
          ok: true,
          value: [
            {
              sessionId: 'gui-user-session-42',
              status: 'alive',
              headless: false,
              origin: 'user',
              path: '/mock/Board.eprj3',
              title: 'Board | 嘉立创EDA(专业版) - V4.1.148',
            },
          ],
        };
      },
    };

    const res = await locateInLiveEditor({
      fromReportPath: reportPath,
      driver: mockDriver,
      detectCliFn: async () => ({
        ok: true,
        edition: 'mainland',
        command: 'lceda-pro',
        executable: '/mock/lceda-pro',
        onPath: true,
        version: '4.1.148.7025a4ca',
        mode: 'HALF_OFFLINE',
        warnings: [],
      }),
    });

    assert.equal(res.ok, true);
    assert.equal(res.attachedMode, 'gui-session');
    assert.equal(res.sessionId, 'gui-user-session-42');
    assert.equal(res.execution?.markersPlaced, 1);
    assert.equal(headlessOpened, 0, 'Must reuse user GUI session without spawning headless');
    assert.equal(invokedScripts.length, 1);

    const mcpRes = await executeMcpTool(
      'eda_locate_in_editor',
      { components: ['R3'], nets: ['VDD_3V3'], clearMarkers: false },
      { repoRoot: tmpDir, driver: mockDriver },
    );
    assert.ok(!mcpRes.isError);
    const parsed = JSON.parse(mcpRes.content[0]!.text) as { ok: boolean; sessionId: string };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.sessionId, 'gui-user-session-42');

    // Verify Studio POST /api/locate live HTTP route
    const srv = await startStudioServer({
      port: 0,
      repoRoot: tmpDir,
      runsDir: path.join(tmpDir, 'runs'),
      decisionsStorePath: path.join(tmpDir, 'decisions.jsonl'),
      driver: mockDriver,
    });
    try {
      const httpRes = await fetch(`${srv.url}/api/locate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ components: ['R3'], nets: ['VDD_3V3'], severity: 'error' }),
      });
      assert.equal(httpRes.status, 200);
      const body = (await httpRes.json()) as { ok: boolean; sessionId: string };
      assert.equal(body.ok, true);
      assert.equal(body.sessionId, 'gui-user-session-42');
    } finally {
      await srv.close();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('Day9 .eext Companion IFrame embeds cross-probe locate & clear controls and compiles cleanly via node:vm', () => {
  const html = buildCompanionIframeHtml({ studioUrl: 'http://127.0.0.1:4546', extensionVersion: '1.0.0' });
  assert.ok(html.includes('id="locateInput"'));
  assert.ok(html.includes('id="locateCanvasBtn"'));
  assert.ok(html.includes('id="clearMarkersBtn"'));
  assert.ok(html.includes('/api/locate'));
  assert.ok(html.includes('doCrossProbeSelect'));
  assert.ok(html.includes('removeIndicatorMarkers'));
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m?.[1], 'expected inline script inside companion IFrame');
  new vm.Script(m[1]);
});
