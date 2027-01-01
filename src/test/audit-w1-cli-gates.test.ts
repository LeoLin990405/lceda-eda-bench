import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TASK_REGISTRY } from '../tasks/registry.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'cli.js');
const PROJECT_REL = path.join('fixtures', 'board-i2c-sensor-bus', 'I2C_Sensor_Bus_Hub.eprj3');

function buildStubCliScript(probePath: string, formatPath: string, sessionListJson: string): string {
  if (process.platform === 'win32') {
    return [
      '@echo off',
      'if "%~1"=="--help" goto do_help',
      'if "%~1"=="open" goto do_open',
      'if "%~1"=="invoke" goto do_invoke',
      'if "%~1"=="format" goto do_format',
      'if "%~1"=="session" goto do_session',
      'echo {"ok":true,"value":{}}',
      'exit /b 0',
      ':do_help',
      'echo JLCEDA Pro v4.1.148',
      'exit /b 0',
      ':do_open',
      'echo {"ok":true,"value":{"sessionId":"owned"}}',
      'exit /b 0',
      ':do_invoke',
      `type "${probePath}"`,
      'exit /b 0',
      ':do_format',
      `type "${formatPath}"`,
      'exit /b 0',
      ':do_session',
      'if "%~2"=="list" goto do_session_list',
      'echo {"ok":true,"value":{}}',
      'exit /b 0',
      ':do_session_list',
      `echo ${sessionListJson}`,
      'exit /b 0',
      '',
    ].join('\r\n');
  }
  return `#!/bin/sh
case "$1" in
  --help) echo "JLCEDA Pro v4.1.148" ;;
  open) echo '{"ok":true,"value":{"sessionId":"owned"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  session)
    if [ "$2" = "list" ]; then
      printf '%s\n' '${sessionListJson}'
    else
      echo '{"ok":true,"value":{}}'
    fi
    ;;
  *) echo '{"ok":true,"value":{}}' ;;
esac
`;
}

test('W1-I CLI Gate Integration (BUG-AUD-01, 14, 16, 17): unified exit codes 0/1/2 across audit, verify-board, verify-oracle, and eval-skill', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-w1-cli-gates-'));
  try {
    const board =
      '%FSLAX45Y45*%\n%MOMM*%\nD10*X0Y0D02*X3000000Y0D01*X3000000Y3000000D01*X0Y3000000D01*X0Y0D01*M02*';
    const drl = 'M48\nMETRIC,LZ,000.000\nT01C0.3\n%\nT01\nX3.0Y2.0\nM30';
    const zip = buildStoredZip({
      'o.GKO': board,
      'a.GTL': 'a',
      'a.GBL': 'b',
      'a.GTS': 'c',
      'a.GBS': 'd',
      't.DRL': drl,
    });
    const pnp = 'Designator,Mid X,Mid Y,Layer,Rotation,Footprint,Value\nR1,4,4,T,0,R0603,1k\n';
    const probe = {
      projectUuid: 'demo',
      persisted: { ok: true },
      consistent: { ok: true },
      overlaps: { checkedCount: 1, overlaps: [] },
      drcViolations: [],
      exportErrors: {},
      netlistText: JSON.stringify({
        version: '2.0.0',
        components: {
          r: {
            props: { Designator: 'R1', Value: 'DNP', FootprintName: 'R0603' },
            pinInfoMap: {
              '1': { number: '1', name: '1', net: 'GND' },
              '2': { number: '2', name: '2', net: 'SIG' },
            },
          },
        },
      }),
      bomCsvText: 'Quantity,Designator,Value\n1,R1,DNP\n',
      pngBase64: 'aQ==',
      pcb: {
        pcbName: 'sample',
        drcPassed: true,
        drcCategories: [],
        ratlineCount: 0,
        componentDesignators: ['R1'],
        gerberBytes: zip.length,
        gerberBase64: zip.toString('base64'),
        pickAndPlaceBytes: pnp.length,
        pickAndPlaceCsv: pnp,
        exportErrors: {},
      },
    };
    const probePath = path.join(tmpDir, 'probe.json');
    const formatPath = path.join(tmpDir, 'format.json');
    await writeFile(probePath, JSON.stringify({ ok: true, value: probe }), 'utf8');
    await writeFile(
      formatPath,
      JSON.stringify({ ok: true, value: { ok: true, summary: { error: 0, warning: 0 }, problems: [] } }),
      'utf8',
    );

    const stubName = process.platform === 'win32' ? 'fake-cli.cmd' : 'fake-cli';
    const stubPath = path.join(tmpDir, stubName);
    await writeFile(
      stubPath,
      buildStubCliScript(probePath, formatPath, '{"ok":false,"error":{"code":"BRIDGE_DISCONNECTED"}}'),
      { mode: 0o700 },
    );

    // 1. BUG-AUD-01: audit & verify-board MUST exit 1 and NEVER PASS/READY when DNP leaks into PnP
    for (const profile of ['desktop', 'strict', 'automotive'] as const) {
      const auditRes = spawnSync(
        process.execPath,
        [CLI_PATH, 'audit', '--project', PROJECT_REL, '--include-pcb', '--profile', profile, '--out', path.join(tmpDir, `audit-${profile}`)],
        { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, EDA_BENCH_CLI: stubPath }, timeout: 20_000 },
      );
      assert.equal(auditRes.status, 1, `audit ${profile} with DNP leaked in PnP must exit 1`);
      const summary = JSON.parse(auditRes.stdout) as { verdict: string; fabSignOff?: { passed: boolean; dnpLeakedInPnp?: string[] } };
      assert.equal(summary.verdict, 'FAIL');
      assert.equal(summary.fabSignOff?.passed, false);
      assert.deepEqual(summary.fabSignOff?.dnpLeakedInPnp, ['R1']);
    }

    const vbDnp = spawnSync(
      process.execPath,
      [CLI_PATH, 'verify-board', '--project', PROJECT_REL, '--include-pcb', '--no-verify-lcsc', '--profile', 'strict', '--out', path.join(tmpDir, 'vb-dnp')],
      { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, EDA_BENCH_CLI: stubPath }, timeout: 20_000 },
    );
    assert.equal(vbDnp.status, 1, 'verify-board with Fab Gate failure must exit 1');
    const vbDnpJson = JSON.parse(vbDnp.stdout) as { scorecard: { overallGate: string } };
    assert.equal(vbDnpJson.scorecard.overallGate, 'ACTION_REQUIRED');

    // 2. BUG-AUD-17: verify-board with missing CLI MUST exit 2 and report INFRA_ERROR (never FAIL / exit 1)
    const vbNoCli = spawnSync(
      process.execPath,
      [CLI_PATH, 'verify-board', '--project', PROJECT_REL, '--no-verify-lcsc', '--out', path.join(tmpDir, 'vb-nocli')],
      { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, EDA_BENCH_CLI: path.join(tmpDir, 'does-not-exist-cli') }, timeout: 20_000 },
    );
    assert.equal(vbNoCli.status, 2, 'verify-board with unavailable CLI must exit 2');
    const vbNoCliJson = JSON.parse(vbNoCli.stdout) as { scorecard: { overallGate: string; stages: Array<{ status: string }> } };
    assert.equal(vbNoCliJson.scorecard.overallGate, 'INFRA_ERROR');
    assert.equal(vbNoCliJson.scorecard.stages[0]?.status, 'ERROR');

    // 3. BUG-AUD-14: verify-oracle with session list failure MUST exit 2 and report oraclePassed=false + activeSessionsRemaining=null
    const baseTask = TASK_REGISTRY.find((t) => t.fixtureName === 'board-i2c-sensor-bus')!;
    const packDir = path.join(tmpDir, 'pack');
    await mkdir(packDir, { recursive: true });
    await writeFile(
      path.join(packDir, 'demo.json'),
      JSON.stringify({
        ...baseTask,
        id: 'T1-demo-session-check',
        faultInjection: undefined,
        assertions: { requiredDesignators: [], connections: [], noShorts: [], bomConstraints: [] },
      }),
      'utf8',
    );
    const voRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'verify-oracle', '--tasks-dir', packDir, '--task', 'T1-demo-session-check', '--out', path.join(tmpDir, 'oracle-out')],
      { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, EDA_BENCH_CLI: stubPath }, timeout: 20_000 },
    );
    assert.equal(voRes.status, 2, 'verify-oracle must exit 2 when session list is unavailable');
    const voJson = JSON.parse(voRes.stdout) as { oraclePassed: boolean; sessionListStatus: string; activeSessionsRemaining: number | null };
    assert.equal(voJson.oraclePassed, false);
    assert.equal(voJson.sessionListStatus, 'unknown');
    assert.equal(voJson.activeSessionsRemaining, null);

    // 4. BUG-AUD-16: eval-skill with absent custom command MUST exit 2 and verdict INFRA_ERROR (never SKILL_NEUTRAL)
    const skRes = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        'eval-skill',
        '--project',
        PROJECT_REL,
        '--skill',
        'skills/eda-bench-verify/SKILL.md',
        '--custom-cmd',
        'eda-bench-nonexistent-cmd-w1-test',
        '--out',
        path.join(tmpDir, 'skill-out'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, EDA_BENCH_CLI: stubPath }, timeout: 20_000 },
    );
    assert.equal(skRes.status, 2, 'eval-skill with absent command must exit 2');
    const skJson = JSON.parse(skRes.stdout) as { verdict: string; suggestionsCount: number };
    assert.equal(skJson.verdict, 'INFRA_ERROR');
    assert.equal(skJson.suggestionsCount, 0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
