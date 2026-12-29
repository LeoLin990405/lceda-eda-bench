import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateEprj3FamilyIntegrity,
  evaluateManufacturePackGate,
  parseEcfgConfig,
  parseEpan2Panel,
  parseEprj3Manifest,
} from '../core/eprj3-family.js';
import { isBenignUpstreamEpcb2Error } from '../core/pcb-evaluator.js';
import type { EdaDriverPort } from '../core/types.js';
import { executeMcpTool } from '../mcp/tools.js';
import { auditEprj3FamilyFromDisk, exportManufacturePack } from '../runners/manufacture-exporter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('Day 3 pure .eprj3/.ecfg/.epan2 format family parser & cross-file DFM integrity gate', async () => {
  // 1. Real Board #7 fixture passes full family integrity check cleanly
  const realAudit = await auditEprj3FamilyFromDisk(path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub'));
  assert.equal(realAudit.passed, true);
  assert.equal(realAudit.manifest.name, 'USB_4Layer_Sensor_Hub');
  assert.equal(realAudit.manifest.sheetCount, 2);
  assert.equal(realAudit.configs.length, 1);
  assert.equal(realAudit.panels.length, 1);
  assert.equal(realAudit.panels[0]?.ok, true);
  assert.equal(realAudit.panels[0]?.isEmptyPanel, true);

  // 2. Catch orphan .ecfg board UUID and multi-board panel missing V-Cut/Stamp Holes & Fiducials
  const manifestRaw = JSON.stringify({
    name: 'PanelBoard',
    format: 'folder',
    profile: {
      boards: { b1: { uuid: 'b1' } },
      schematics: { s1: { uuid: 's1' } },
      sheets: { p1: {}, p2: {} },
      pcbs: { pcb1: {} },
      panels: { pnl1: { uuid: 'pnl1' } },
    },
    config: { settings: { UNIVERSAL: { data: { netLabelCrossPageConnection: false } } } },
  });
  const badEcfg = [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH","uuid":"s1","editVersion":"4.1.148"}|',
    '{"type":"META","ticket":1,"id":"META"}||{"title":"Schematic1","board":"orphan-board-999"}',
  ].join('\n');
  const badPanel = [
    '{"type":"DOCHEAD","ticket":2}||{"docType":"PANEL","uuid":"pnl1","editVersion":"4.1.148"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"Panel1"}',
    '["PCB_REF","b1",0,0]',
    '["PCB_REF","b2",50,0]',
  ].join('\n');

  const m = parseEprj3Manifest(manifestRaw);
  assert.equal(m.ok, true);
  assert.equal(m.universalSettings.netLabelCrossPageConnection, false);

  const cfg = parseEcfgConfig(badEcfg);
  assert.equal(cfg.ok, true);
  assert.equal(cfg.boardUuid, 'orphan-board-999');

  const pnl = parseEpan2Panel(badPanel);
  assert.equal(pnl.ok, true);
  assert.equal(pnl.boardInstanceCount, 2);
  assert.equal(pnl.hasVCut, false);

  const badAudit = evaluateEprj3FamilyIntegrity({
    manifestText: manifestRaw,
    ecfgFiles: [{ relPath: 'sch/Schematic1/Schematic1.ecfg', text: badEcfg }],
    epan2Files: [{ relPath: 'panel/Panel1.epan2', text: badPanel }],
  });
  assert.equal(badAudit.passed, false);
  assert.ok(badAudit.findings.some((f) => f.code === 'ECFG_ORPHAN_BOARD_UUID'));
  assert.ok(badAudit.findings.some((f) => f.code === 'EPAN2_MISSING_SEPARATION_FEATURES'));
  assert.ok(badAudit.findings.some((f) => f.code === 'EPAN2_MISSING_PANEL_FIDUCIALS'));
  assert.ok(badAudit.findings.some((f) => f.code === 'EPRJ3_CROSS_PAGE_NETLABEL_DISABLED'));

  // 3. Manufacture pack gate
  const gateOk = evaluateManufacturePackGate([
    { kind: 'gerber', available: true, bytes: 12000 },
    { kind: 'pickAndPlace', available: true, bytes: 2048 },
    { kind: 'bom', available: true, bytes: 1024 },
    { kind: 'netlist', available: true, bytes: 4096 },
    { kind: 'odb', available: true, bytes: 32000 },
    { kind: 'step3d', available: true, bytes: 88000 },
    { kind: 'pdf', available: true, bytes: 15000 },
  ]);
  assert.equal(gateOk.passed, true);
  assert.equal(gateOk.readyCount, 7);

  const gateFail = evaluateManufacturePackGate([
    { kind: 'gerber', available: false, bytes: 0, error: 'missing outline' },
    { kind: 'pickAndPlace', available: true, bytes: 2048 },
    { kind: 'bom', available: true, bytes: 1024 },
    { kind: 'netlist', available: true, bytes: 4096 },
  ]);
  assert.equal(gateFail.passed, false);
  assert.ok(gateFail.findings.some((f) => f.code === 'MFG_EXPORT_MISSING_GERBER'));

  // 4. JLCEDA Pro v4.1.148 benign editor-UI .epcb2 schema compatibility (never hides real copper/JSON errors)
  assert.equal(
    isBenignUpstreamEpcb2Error({ severity: 'error', code: 'SCHEMA_TYPE', type: 'PRIMITIVE', id: '["PRIMITIVE","ALL"]', field: 'transparency' }),
    true,
  );
  assert.equal(
    isBenignUpstreamEpcb2Error({ severity: 'error', code: 'SCHEMA_PATTERN', type: 'LAYER', id: '["LAYER",24]', field: 'inactiveColor' }),
    true,
  );
  assert.equal(
    isBenignUpstreamEpcb2Error({ severity: 'error', code: 'JSON_PARSE', type: 'LINE', id: 'e1', field: 'width' }),
    false,
  );
});

test('Day 3 exportManufacturePack + MCP #14 eda_export_manufacture_pack writes full deliverable bundle in 1 session', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day3-mfg-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  let sessionOpens = 0;
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>() {
      return {
        ok: true,
        value: {
          projectUuid: 'mfg-proj-1',
          pcbName: 'PCB1',
          files: {
            gerber: { base64: b64('PK-mock-gerber'), bytes: 14, ext: 'zip' },
            pickAndPlace: { base64: b64('Designator,Mid X,Mid Y\nU1,10,10\n'), bytes: 32, ext: 'csv' },
            bom: { base64: b64('Quantity,Designator\n1,U1\n'), bytes: 25, ext: 'csv' },
            netlist: { base64: b64('{"version":"2.0.0"}'), bytes: 19, ext: 'enet' },
            odb: { base64: b64('PK-mock-odb++'), bytes: 13, ext: 'zip' },
            step3d: { base64: b64('ISO-10303-21;END-ISO-10303-21;'), bytes: 30, ext: 'step' },
            pdf: { base64: b64('%PDF-1.4 mock'), bytes: 13, ext: 'pdf' },
            interactiveBom: { base64: b64('<html>iBOM</html>'), bytes: 17, ext: 'html' },
            pcbInfo: { base64: b64('Layers: 4\nSize: 66x44mm\n'), bytes: 24, ext: 'txt' },
          },
        } as unknown as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      sessionOpens++;
      await hooks?.onOpen?.('mfg-sid');
      try {
        return await fn('mfg-sid');
      } finally {
        await hooks?.onClose?.('mfg-sid', true);
      }
    },
  };

  try {
    const outDir = path.join(tmp, 'mfg-out');
    const pack = await exportManufacturePack({
      projectPath: path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub'),
      outDir,
      strictExtended: true,
      driver: mockDriver,
    });
    assert.equal(sessionOpens, 1);
    assert.equal(pack.familyAudit.passed, true);
    assert.equal(pack.gate.passed, true);
    assert.equal(pack.gate.readyCount, 7);
    assert.equal(pack.extraExports.length, 2);
    await access(pack.reportJsonPath);
    await access(pack.reportMdPath);
    const md = await readFile(pack.reportMdPath, 'utf8');
    assert.ok(md.includes('step3d'));
    assert.ok(md.includes('odb'));
    assert.ok(md.includes('interactiveBom'));

    // MCP Tool #14 eda_export_manufacture_pack
    const mcpRes = await executeMcpTool(
      'eda_export_manufacture_pack',
      {
        projectPath: path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub'),
        outDir: path.join(tmp, 'mcp-mfg-out'),
        strictExtended: true,
      },
      { driver: mockDriver },
    );
    assert.ok(!mcpRes.isError);
    const parsed = JSON.parse(mcpRes.content[0]!.text) as {
      familyAudit: { passed: boolean };
      gate: { passed: boolean; readyCount: number };
    };
    assert.equal(parsed.familyAudit.passed, true);
    assert.equal(parsed.gate.passed, true);
    assert.equal(parsed.gate.readyCount, 7);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
