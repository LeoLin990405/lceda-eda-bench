import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EdaDriverPort } from '../core/types.js';
import { runQuickstartTour } from '../runners/quickstart.js';
import { buildStoredZip } from './test-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('P2-G quickstart degrades gracefully offline and runs full PCB+DFM+DecisionGate tour with live driver', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-p2g-qs-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    // 1. Offline mode (no JLCEDA Pro installed, e.g. GitHub Actions runner)
    const offlineRes = await runQuickstartTour({
      repoRoot: REPO_ROOT,
      outDir: path.join(tmp, 'offline'),
      detectCliFn: async () => ({
        ok: false,
        edition: 'unknown',
        command: '',
        executable: '',
        onPath: false,
        version: '',
        mode: 'UNKNOWN',
        warnings: ['not installed'],
      }),
    });
    assert.equal(offlineRes.cliDetected, false);
    assert.equal(offlineRes.liveAuditVerdict, 'SKIPPED_OFFLINE');
    assert.equal(offlineRes.decisionGateBlockedDemo, true);
    assert.equal(offlineRes.taskCount, 50);
    assert.equal(offlineRes.mcpToolCount, 10);
    await access(offlineRes.summaryPath);

    // 2. Online mode with injected mock driver (full PCB + DFM)
    const mockDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      async formatValidate() {
        return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
      },
      async listSessions() {
        return { ok: true, value: [] };
      },
      async invokeCode() {
        return {
          ok: true,
          value: {
            projectUuid: 'qs-uuid',
            persisted: { ok: true },
            consistent: { ok: true },
            overlaps: { checkedCount: 1, overlaps: [] },
            drcViolations: [],
            netlistText: JSON.stringify({
              version: '2.0.0',
              projectId: 'qs',
              components: {
                r1: {
                  props: { Designator: 'R1', Value: '4.7k', 'Supplier Part': 'C23162' },
                  pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SDA' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
                },
              },
            }),
            bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7k,C23162\n',
            pngBase64: Buffer.from('png').toString('base64'),
            exportErrors: {},
            pcb: {
              pcbUuid: 'pcb-1',
              pcbName: 'PCB1',
              componentDesignators: ['R1'],
              ratlineCount: 0,
              drcPassed: true,
              drcCategories: [],
              gerberBase64: buildStoredZip({
                'Gerber_TopLayer.GTL': 'G04 top*M02*',
                'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
                'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
                'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
                'Gerber_BoardOutlineLayer.GKO': '%FSLAX45Y45*%%MOMM*%G01X0Y0D02*G01X4000000Y0D01*G01X4000000Y3000000D01*G01X0Y3000000D01*G01X0Y0D01*M02*',
                'Drill_PTH_Through.DRL': 'M48\nMETRIC\nT01C0.305\n%\nT01\nX10.0Y10.0\nM30',
              }).toString('base64'),
              gerberBytes: 640,
              pickAndPlaceCsv: 'Designator,Mid X,Mid Y,Layer,Rotation\nR1,15,15,T,0\n',
              pickAndPlaceBytes: 56,
              exportErrors: {},
            },
          } as never,
        };
      },
      async withHeadlessSession(_p, fn, hooks) {
        await hooks?.onOpen?.('qs-sid');
        try {
          return await fn('qs-sid');
        } finally {
          await hooks?.onClose?.('qs-sid', true);
        }
      },
    };

    const onlineRes = await runQuickstartTour({
      repoRoot: REPO_ROOT,
      outDir: path.join(tmp, 'online'),
      detectCliFn: async () => ({
        ok: true,
        edition: 'mainland',
        command: 'lceda-pro',
        executable: '/mock/lceda-pro',
        onPath: true,
        version: '4.1.128-mock',
        mode: 'HALF_OFFLINE',
        warnings: [],
      }),
      driver: mockDriver,
      cliVersionOverride: '4.1.128-mock',
    });
    assert.equal(onlineRes.cliDetected, true);
    assert.equal(onlineRes.liveAuditVerdict, 'PASS');
    assert.equal(onlineRes.liveAuditScore, 100);
    assert.ok(onlineRes.dfmSummary?.includes('40x30mm'));
    assert.ok(onlineRes.certificateHtmlPath);
    await access(onlineRes.certificateHtmlPath);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('P2-G companion SKILL.md, composite action.yml, and hardware-pr-gate workflow template are valid', async () => {
  const skillMd = await readFile(path.join(REPO_ROOT, 'skills', 'eda-bench-verify', 'SKILL.md'), 'utf8');
  assert.ok(skillMd.startsWith('---\nname: eda-bench-verify\n'));
  assert.ok(skillMd.includes('#嘉立创EDA AI生态热身赛'));
  assert.ok(skillMd.includes('eda_check_decisions'));

  const actionYml = await readFile(path.join(REPO_ROOT, 'action.yml'), 'utf8');
  assert.ok(actionYml.includes("using: 'composite'"));
  assert.ok(actionYml.includes('diff-judge'));

  const prWf = await readFile(path.join(REPO_ROOT, 'examples', 'workflows', 'hardware-pr-gate.yml'), 'utf8');
  assert.ok(prWf.includes('uses: LeoLin990405/lceda-eda-bench@main'));
});
