import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EdaDriverPort } from '../core/types.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { runQuickstartTour } from '../runners/quickstart.js';
import { buildEcosystemIntegrationKit } from '../studio/routes-ecosystem.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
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
    assert.equal(offlineRes.taskCount, TASK_REGISTRY.length);
    assert.equal(offlineRes.mcpToolCount, MCP_TOOLS.length);
    assert.equal(offlineRes.mcpToolCount, 24);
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

test('P2-G companion SKILL.md, references, ecosystem kit, composite action.yml, and hardware-pr-gate workflow template are valid', async () => {
  const skillDir = path.join(REPO_ROOT, 'skills', 'eda-bench-verify');
  const skillMd = await readFile(path.join(skillDir, 'SKILL.md'), 'utf8');
  assert.ok(skillMd.startsWith('---\nname: eda-bench-verify\n'));
  assert.ok(skillMd.includes('#嘉立创EDA AI生态热身赛'));
  for (const tool of MCP_TOOLS) {
    assert.ok(skillMd.includes(tool.name), `SKILL.md missing MCP tool: ${tool.name}`);
  }
  for (const uri of ['eda-bench://tasks', 'eda-bench://contracts', 'eda-bench://ecosystem', 'eda-bench://dual-mcp']) {
    assert.ok(skillMd.includes(uri), `SKILL.md missing MCP resource: ${uri}`);
  }
  for (const prompt of [
    'audit-and-fix',
    'pr-hardware-review',
    'real-board-aoi',
    'dual-mcp-build-and-verify',
    'drop-and-run',
    'locate-and-fix-in-editor',
  ]) {
    assert.ok(skillMd.includes(prompt), `SKILL.md missing MCP prompt: ${prompt}`);
  }
  for (const refFile of ['references/workflows.md', 'references/mcp-tools.md', 'references/real-board-aoi.md']) {
    assert.ok(skillMd.includes(refFile), `SKILL.md missing link to ${refFile}`);
    const refContent = await readFile(path.join(skillDir, refFile), 'utf8');
    assert.ok(refContent.length > 500, `Reference file too short: ${refFile}`);
  }

  const ecoKit = buildEcosystemIntegrationKit(REPO_ROOT);
  assert.equal(ecoKit.mcpCapabilities.counts.tools, 24);
  assert.equal(ecoKit.mcpCapabilities.counts.resources, 4);
  assert.equal(ecoKit.mcpCapabilities.counts.prompts, 6);
  assert.ok(ecoKit.watchCommand.includes('watch'));
  assert.ok(ecoKit.searchLibCommand.includes('search-lib'));
  assert.ok(ecoKit.exportMfgCommand.includes('export-mfg'));
  assert.ok(ecoKit.dualMcpConfigJson.includes('lceda-pro'));
  assert.ok(ecoKit.dualMcpConfigJson.includes('eda-bench'));
  assert.ok(ecoKit.verifyBoardCommand.includes('verify-board'));
  assert.ok(ecoKit.inspectPhotoCommand.includes('inspect-photo'));
  assert.ok(ecoKit.skillInstallCommand.includes('eda-bench-verify'));

  const actionYml = await readFile(path.join(REPO_ROOT, 'action.yml'), 'utf8');
  assert.ok(actionYml.includes("using: 'composite'"));
  assert.ok(actionYml.includes('diff-judge'));

  const prWf = await readFile(path.join(REPO_ROOT, 'examples', 'workflows', 'hardware-pr-gate.yml'), 'utf8');
  assert.ok(prWf.includes('uses: LeoLin990405/lceda-eda-bench@main'));
});
