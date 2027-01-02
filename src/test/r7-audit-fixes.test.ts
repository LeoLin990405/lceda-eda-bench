import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsPromises, { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import type { PcbaReleaseManifest } from '../core/signoff-ack.js';
import type { EdaDriverPort } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject } from '../runners/project-auditor.js';
import { startStudioServer } from '../studio/server.js';
import {
  loadWorkspace,
  resolveStudioWaveformSelection,
  saveWorkspace,
  syncVerifyBoardToStudioWorkspace,
} from '../studio/workspace-store.js';
import { buildStoredZip } from './test-helpers.js';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ/0AAAAASUVORK5CYII=';

const CLEAN_GKO = `%FSLAX45Y45*%
%MOMM*%
G01X0Y0D02*
G01X5000000Y0D01*
G01X5000000Y4000000D01*
G01X0Y4000000D01*
G01X0Y0D01*
M02*`;

const CLEAN_DRL = `M48
METRIC,LZ,0000.00000
T01C0.30
%
T01
X10.0Y10.0
M30`;

function makeCleanGerberZipBuf(): Buffer {
  return buildStoredZip({
    'Gerber_TopLayer.GTL': 'G04 top*M02*',
    'Gerber_BottomLayer.GBL': 'G04 bot*M02*',
    'Gerber_TopSolderMaskLayer.GTS': 'G04 mask*M02*',
    'Gerber_BottomSolderMaskLayer.GBS': 'G04 mask*M02*',
    'Gerber_BoardOutlineLayer.GKO': CLEAN_GKO,
    'Drill_PTH_Through.DRL': CLEAN_DRL,
  });
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function createMinimalProject(dir: string, name: string, epcb2Content: string): Promise<string> {
  await mkdir(path.join(dir, 'sch', 'Schematic1'), { recursive: true });
  await mkdir(path.join(dir, 'pcb'), { recursive: true });
  const eprj3Path = path.join(dir, `${name}.eprj3`);
  await writeFile(eprj3Path, JSON.stringify({ name, version: '1.0' }), 'utf8');
  await writeFile(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), '{"type":"DOCHEAD"}||{"docType":"SCHEMATIC"}|\n', 'utf8');
  await writeFile(path.join(dir, 'pcb', 'PCB1.epcb2'), epcb2Content, 'utf8');
  return eprj3Path;
}

function buildClean100MilBoardEpcb2(): string {
  const c1x = 1100;
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc-r7"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603-r7"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc-r7"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603-r7"}|',
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":${c1x - 19.685},"endY":1000}|`,
    `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":24,"startX":1000,"startY":1000,"endX":${c1x},"endY":1000}|`,
  ].join('\n') + '\n';
}

function buildLdoBoardEpcb2(): string {
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-r7"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-d1-r7"}|',
    '{"type":"META","id":"META"}||{"title":"SMA"}|',
    '{"type":"PAD","id":"pd"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1-r7"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-223"}|',
    '{"type":"PAD","id":"pu"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c2-r7"}|',
    '{"type":"META","id":"META"}||{"title":"C0805"}|',
    '{"type":"PAD","id":"pc"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,12000,0,12000,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-r7"}|',
    '{"type":"COMPONENT","id":"cmp_d1"}||{"x":5450,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_d1_d"}||{"parentId":"cmp_d1","key":"Designator","value":"D1"}|',
    '{"type":"ATTR","id":"a_d1_f"}||{"parentId":"cmp_d1","key":"Footprint","value":"fp-d1-r7"}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":10400,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1-r7"}|',
    '{"type":"COMPONENT","id":"cmp_c2"}||{"x":11000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c2_d"}||{"parentId":"cmp_c2","key":"Designator","value":"C2"}|',
    '{"type":"ATTR","id":"a_c2_f"}||{"parentId":"cmp_c2","key":"Footprint","value":"fp-c2-r7"}|',
    '{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":50,"startX":500,"startY":1000,"endX":5450,"endY":1000}|',
    '{"type":"LINE","id":"l_vin"}||{"netName":"VIN_5V","layerId":1,"width":50,"startX":5450,"startY":1000,"endX":10400,"endY":1000}|',
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":100,"startX":500,"startY":1000,"endX":10500,"endY":1000}|',
    '{"type":"LINE","id":"l_vdd"}||{"netName":"VDD_3V3","layerId":1,"width":40,"startX":10400,"startY":1000,"endX":11000,"endY":1000}|',
  ].join('\n') + '\n';
}

function makeConnectorPayload(pnpCsvText: string) {
  const gerberBuf = makeCleanGerberZipBuf();
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
  ].join('\n');
  return {
    projectUuid: 'r7-conn-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({
      version: '2.0.0',
      projectId: 'r7-connector-board',
      components: {
        j1: {
          props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
          pinInfoMap: { '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' }, '2': { number: '2', name: 'GND', net: 'GND' } },
        },
        c1: {
          props: {
            Designator: 'C1',
            Value: '100nF 25V X7R',
            FootprintName: 'C0603',
            'Supplier Part': 'C14663',
            Description: '100nF 25V X7R 0603 MLCC',
          },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VBUS_5V' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
      },
    }),
    bomCsvText: bomText,
    pngBase64: TINY_PNG_B64,
    pcb: {
      pcbUuid: 'pcb-r7-conn',
      pcbName: 'PCB1',
      componentDesignators: ['J1', 'C1'],
      ratlineCount: 0,
      drcPassed: true,
      drcCategories: [],
      gerberBase64: gerberBuf.toString('base64'),
      gerberBytes: gerberBuf.byteLength,
      pickAndPlaceCsv: pnpCsvText,
      pickAndPlaceBase64: Buffer.from(pnpCsvText, 'utf8').toString('base64'),
      pickAndPlaceBytes: Buffer.byteLength(pnpCsvText, 'utf8'),
      exportErrors: {},
    },
    exportErrors: {},
  };
}

function makeLdoPayload() {
  const gerberBuf = makeCleanGerberZipBuf();
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,D1,SS34,SS34,SMA,SS34,C8678',
    '1,U1,AMS1117-3.3,AMS1117-3.3,SOT-223,AMS1117-3.3,C6186',
    '1,C2,10uF 25V X5R,10uF 25V X5R,C0805,CL21A106KAFN3NE,C15850',
  ].join('\n');
  const pnpText = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'J1,USB-C_SMD,12.7mm,25.4mm,T,0,USB-C',
    'D1,SMA,20.0mm,25.4mm,T,0,SS34',
    'U1,SOT-223,25.4mm,25.4mm,T,0,AMS1117-3.3',
    'C2,C0805,35.0mm,25.4mm,T,0,10uF',
  ].join('\n');
  return {
    projectUuid: 'r7-ldo-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 4, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({
      version: '2.0.0',
      projectId: 'r7-ldo-board',
      components: {
        j1: {
          props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
          pinInfoMap: { '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' }, '2': { number: '2', name: 'GND', net: 'GND' } },
        },
        d1: {
          props: { Designator: 'D1', Value: 'SS34', FootprintName: 'SMA', 'Supplier Part': 'C8678' },
          pinInfoMap: { '1': { number: '1', name: 'A', net: 'VBUS_5V' }, '2': { number: '2', name: 'K', net: 'VIN_5V' } },
        },
        u1: {
          props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223', 'Supplier Part': 'C6186' },
          pinInfoMap: {
            '1': { number: '1', name: 'GND', net: 'GND' },
            '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
            '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
          },
        },
        c2: {
          props: {
            Designator: 'C2',
            Value: '10uF',
            FootprintName: 'C0805',
            'Supplier Part': 'C15850',
            Description: '10uF 25V X5R 0805',
          },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
      },
    }),
    bomCsvText: bomText,
    pngBase64: TINY_PNG_B64,
    pcb: {
      pcbUuid: 'pcb-r7-ldo',
      pcbName: 'PCB1',
      componentDesignators: ['J1', 'D1', 'U1', 'C2'],
      ratlineCount: 0,
      drcPassed: true,
      drcCategories: [],
      gerberBase64: gerberBuf.toString('base64'),
      gerberBytes: gerberBuf.byteLength,
      pickAndPlaceCsv: pnpText,
      pickAndPlaceBase64: Buffer.from(pnpText, 'utf8').toString('base64'),
      pickAndPlaceBytes: Buffer.byteLength(pnpText, 'utf8'),
      exportErrors: {},
    },
    exportErrors: {},
  };
}

function makeMockDriver(payload: unknown): EdaDriverPort {
  return {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode() {
      return { ok: true, value: payload as never };
    },
    async withHeadlessSession(_p, fn, hooks) {
      await hooks?.onOpen?.('r7-sid');
      try {
        return await fn('r7-sid');
      } finally {
        await hooks?.onClose?.('r7-sid', true);
      }
    },
  };
}

function buildStubCliScript(probePath: string, formatPath: string): string {
  if (process.platform === 'win32') {
    return [
      '@echo off',
      'if "%~1"=="--help" goto do_help',
      'if "%~1"=="open" goto do_open',
      'if "%~1"=="invoke" goto do_invoke',
      'if "%~1"=="format" goto do_format',
      'echo {"ok":true,"value":[]}',
      'exit /b 0',
      ':do_help',
      'echo JLCEDA Pro v4.1.148',
      'exit /b 0',
      ':do_open',
      'echo {"ok":true,"value":{"sessionId":"r7-cli-sid"}}',
      'exit /b 0',
      ':do_invoke',
      `type "${probePath}"`,
      'exit /b 0',
      ':do_format',
      `type "${formatPath}"`,
      'exit /b 0',
      '',
    ].join('\r\n');
  }
  return `#!/bin/sh
case "$1" in
  --help) echo "JLCEDA Pro v4.1.148" ;;
  open) echo '{"ok":true,"value":{"sessionId":"r7-cli-sid"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  *) echo '{"ok":true,"value":[]}' ;;
esac
`;
}

function rezipWithTamperedPnp(
  sourceZipBytes: Buffer,
  newPnpCsv: string,
  declaredPnpCount: number,
): Uint8Array {
  const entries = readZipEntries(sourceZipBytes);
  const manifestEntry = entries.get('pcba-manifest.json');
  assert.ok(manifestEntry, 'Expected pcba-manifest.json in source pack');
  const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as PcbaReleaseManifest;
  const newPnpU8 = strToU8(newPnpCsv);
  const newPnpSha = sha256Hex(newPnpU8);

  const updatedFiles = manifest.files.map((f) =>
    f.path === 'jlcpcb-pnp.csv' ? { ...f, bytes: newPnpU8.byteLength, sha256: newPnpSha } : f,
  );
  const updatedManifest: PcbaReleaseManifest = {
    ...manifest,
    pnpIncludedCount: declaredPnpCount,
    files: updatedFiles,
  };

  const outFiles: Record<string, Uint8Array> = {};
  for (const [name, entry] of entries.entries()) {
    if (name === 'jlcpcb-pnp.csv') outFiles[name] = newPnpU8;
    else if (name === 'pcba-manifest.json') outFiles[name] = strToU8(`${JSON.stringify(updatedManifest, null, 2)}\n`);
    else outFiles[name] = new Uint8Array(entry.data);
  }
  return zipSync(outFiles, { level: 9 });
}

// ---------------------------------------------------------------------------
// 1. R7-01: PnP non-empty blank-designator, invalid-coord & duplicate integrity
//           across parser, Stage 1/2/3, CLI dispatch & closure collector
// ---------------------------------------------------------------------------
test('R7-01: PnP blank-designator, invalid-coord & duplicate integrity blocks all 3 stages while preserving valid blank lines & hand-solder subsets', async () => {
  // 1a. Parser unit checks: blank/comment lines ignored vs non-empty blank-designator rows captured
  const parsedBlankCsv = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        '# JLCEDA Pick&Place export',
        '',
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
        ',C0603,27.635mm,25.4mm,T,0,100nF',
        '"",C0603,28.0mm,25.4mm,T,0,100nF',
        '"   ",C0603,28.5mm,25.4mm,T,0,100nF',
        '   ',
        '# trailing comment',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(parsedBlankCsv.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(parsedBlankCsv.blankDesignatorLines, [5, 6, 7]);
  assert.equal(parsedBlankCsv.rejectedRows?.filter((r) => r.reason === 'blank_designator').length, 3);

  const parsedBlankTsv = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\tValue',
        'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tTop\t0\tUSB-C',
        '\tC0603\t27.635mm\t25.4mm\tTop\t0\t100nF',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(parsedBlankTsv.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(parsedBlankTsv.blankDesignatorLines, [3]);

  const parsedDupBadX = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Mid X,Mid Y,Layer,Rotation',
        'J1,25.4mm,25.4mm,Top,0',
        'j1,NaN,25.4mm,Top,0',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(parsedDupBadX.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(parsedDupBadX.duplicateDesignators, ['j1']);
  assert.deepEqual(parsedDupBadX.invalidCoordDesignators, ['j1']);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r7-01-pnp-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R701Clean100Mil',
      buildClean100MilBoardEpcb2(),
    );
    const fakeRepoRoot = path.join(tmp, 'cli-repo-root');
    await mkdir(fakeRepoRoot, { recursive: true });
    const formatPath = path.join(tmp, 'format-ok.json');
    await writeFile(
      formatPath,
      JSON.stringify({ ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } }),
      'utf8',
    );
    const makeStubCli = async (tag: string, payload: unknown): Promise<string> => {
      const probePath = path.join(tmp, `probe-${tag}.json`);
      await writeFile(probePath, JSON.stringify({ ok: true, value: payload }), 'utf8');
      const stubPath = path.join(tmp, process.platform === 'win32' ? `stub-${tag}.cmd` : `stub-${tag}.sh`);
      await writeFile(stubPath, buildStubCliScript(probePath, formatPath), { mode: 0o700 });
      return stubPath;
    };

    const HDR = 'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value';
    const J1 = 'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C';
    const C1 = 'C1,C0603,27.94mm,25.4mm,T,0,100nF';

    // 1b. End-to-end blank7 / pnp7 matrix (Stage 1 + verify-board + Stage 2 + CLI + closure)
    const variants: Array<{ name: string; pnp: string; expectPass: boolean }> = [
      { name: 'ok', pnp: [HDR, J1, C1].join('\n'), expectPass: true },
      { name: 'handOnly', pnp: [HDR, J1].join('\n'), expectPass: true },
      {
        name: 'blankLinesAndComments',
        pnp: ['# exported by JLCEDA', '', HDR, '', J1, '   ', C1, '# end', ''].join('\n'),
        expectPass: true,
      },
      { name: 'emptyField', pnp: [HDR, J1, ',C0603,27.635mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      { name: 'quotedBlank', pnp: [HDR, J1, '"",C0603,27.94mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      { name: 'spaceBlank', pnp: [HDR, J1, '"  ",C0603,27.94mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      {
        name: 'tsvBlank',
        pnp: [
          'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\tValue',
          'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tTop\t0\tUSB-C',
          '\tC0603\t27.94mm\t25.4mm\tTop\t0\t100nF',
        ].join('\n'),
        expectPass: false,
      },
      { name: 'blankOnly', pnp: [HDR, ',C0603,27.94mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      { name: 'badRef', pnp: [HDR, J1, '??,C0603,27.94mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      { name: 'dupCase', pnp: [HDR, J1, 'j1,C0603,27.94mm,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
      { name: 'badX', pnp: [HDR, J1, 'C1,C0603,NaN,25.4mm,T,0,100nF'].join('\n'), expectPass: false },
    ];

    let cleanControlAudit: Awaited<ReturnType<typeof auditProject>> | undefined;
    let cleanControlZipPath = '';

    for (const v of variants) {
      const payload = makeConnectorPayload(v.pnp);
      const driver = makeMockDriver(payload);
      const runRoot = path.join(tmp, 'runs', v.name);

      const audited = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(runRoot, 'audit'),
        includePcb: true,
        profile: 'strict',
        driver,
      });
      const verified = await verifyBoardUnified({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'verify', v.name),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      const outZip = path.join(tmp, 'packs', `${v.name}.zip`);
      const packed = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: outZip,
        profile: 'strict',
        includePcb: true,
        driver,
      });
      const closure = await collectClosureFromRunsDir(runRoot);

      process.env.EDA_BENCH_CLI = await makeStubCli(v.name, payload);
      const cliZip = path.join(tmp, 'cli-packs', `${v.name}.zip`);
      console.log = () => {};
      const cliAuditExit = await dispatchCommand(
        parseCliArgs(['audit', '--project', eprj3Path, '--include-pcb', '--profile', 'strict', '--out', path.join(tmp, 'cli-audit', v.name)]),
        fakeRepoRoot,
      );
      const cliVerifyExit = await dispatchCommand(
        parseCliArgs(['verify-board', '--project', eprj3Path, '--include-pcb', '--no-verify-lcsc', '--profile', 'strict', '--out', path.join(tmp, 'cli-verify', v.name)]),
        fakeRepoRoot,
      );
      const cliPackExit = await dispatchCommand(
        parseCliArgs(['export-pcba-pack', '--project', eprj3Path, '--out', cliZip, '--profile', 'strict']),
        fakeRepoRoot,
      );
      console.log = origLog;

      if (v.expectPass) {
        assert.equal(audited.summary.fabGateStatus, 'PASS', `[${v.name}] fabGateStatus=PASS`);
        assert.equal(audited.summary.verdict, 'PASS', `[${v.name}] audit=PASS`);
        assert.equal(verified.releaseStatus, 'READY', `[${v.name}] verify=READY`);
        assert.equal(packed.status, 'READY', `[${v.name}] pack=READY`);
        assert.equal(packed.exitCode, 0, `[${v.name}] pack exit=0`);
        assert.equal(cliAuditExit, 0, `[${v.name}] CLI audit=0`);
        assert.equal(cliVerifyExit, 0, `[${v.name}] CLI verify=0`);
        assert.equal(cliPackExit, 0, `[${v.name}] CLI pack=0`);
        assert.equal(await fileExists(outZip), true, `[${v.name}] ZIP written`);
        const zipVer = await verifyPcbaPackZip(outZip);
        assert.equal(zipVer.valid, true, `[${v.name}] offline valid=true: ${zipVer.errors.join('; ')}`);
        assert.equal(closure.metrics.passedTrials, 1, `[${v.name}] closure passed=1`);
        assert.equal(closure.metrics.failedTrials, 0, `[${v.name}] closure failed=0`);
        if (v.name === 'ok') {
          cleanControlAudit = audited;
          cleanControlZipPath = outZip;
        }
      } else {
        assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${v.name}] fabGateStatus=FAIL`);
        assert.ok(
          audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_PNP_MISMATCH' && f.severity === 'error'),
          `[${v.name}] expected FAB_BOM_PNP_MISMATCH`,
        );
        assert.equal(audited.summary.verdict, 'FAIL', `[${v.name}] audit=FAIL`);
        assert.equal(verified.releaseStatus, 'NOT_READY', `[${v.name}] verify=NOT_READY`);
        assert.equal(packed.allowed, false, `[${v.name}] pack allowed=false`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${v.name}] pack=BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1, `[${v.name}] pack exit=1`);
        assert.equal(cliAuditExit, 1, `[${v.name}] CLI audit=1`);
        assert.equal(cliVerifyExit, 1, `[${v.name}] CLI verify=1`);
        assert.equal(cliPackExit, 1, `[${v.name}] CLI pack=1`);
        assert.equal(await fileExists(outZip), false, `[${v.name}] zero ZIP`);
        assert.equal(await fileExists(cliZip), false, `[${v.name}] zero CLI ZIP`);
        assert.equal(closure.metrics.passedTrials, 0, `[${v.name}] closure passed=0`);
        assert.equal(closure.metrics.failedTrials, 1, `[${v.name}] closure failed=1`);
      }
    }

    // 1c. pre7: Stage 2 (forced synthetic PASS summary) + Stage 3 (tampered ZIP with both manifest counts 2 and 1)
    assert.ok(cleanControlAudit && cleanControlZipPath);
    const forcedPassSummary = {
      ...cleanControlAudit.summary,
      fiveLayerVerdict: 'PASS' as const,
      verdict: 'PASS' as const,
      fabGateStatus: 'PASS' as const,
    };
    const cleanZipBytes = await readFile(cleanControlZipPath);
    const P_HDR = 'Designator,Mid X,Mid Y,Layer,Rotation';
    const P_J1 = 'J1,25.4mm,25.4mm,Top,0';
    const P_C1 = 'C1,27.94mm,25.4mm,Top,0';

    const pre7Cases: Array<{ name: string; csv: string; expectOk: boolean; declaredCounts: number[] }> = [
      { name: 'ok', csv: [P_HDR, P_J1, P_C1].join('\n') + '\n', expectOk: true, declaredCounts: [2] },
      { name: 'blank', csv: [P_HDR, P_J1, ',27.94mm,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [2, 1] },
      { name: 'badX', csv: [P_HDR, P_J1, 'C1,NaN,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [2, 1] },
      { name: 'dupBadX', csv: [P_HDR, P_J1, 'J1,NaN,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [2, 1] },
      { name: 'unknown', csv: [P_HDR, P_J1, 'C8,27.94mm,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [2] },
      { name: 'dup', csv: [P_HDR, P_J1, 'j1,27.94mm,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [2] },
      { name: 'blankOnly', csv: [P_HDR, ',27.94mm,25.4mm,Top,0'].join('\n') + '\n', expectOk: false, declaredCounts: [1, 0] },
    ];

    for (const tc of pre7Cases) {
      const pnpPath = path.join(tmp, `pre7-${tc.name}.csv`);
      const preZip = path.join(tmp, `pre7-${tc.name}.zip`);
      await writeFile(pnpPath, tc.csv, 'utf8');
      const stage2 = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        profile: 'strict',
        auditResult: forcedPassSummary,
        gerberZipPath: cleanControlAudit.report.artifacts.gerberPath,
        bomCsvPath: cleanControlAudit.report.artifacts.bomPath,
        pnpCsvPath: pnpPath,
        outZipPath: preZip,
      });

      if (tc.expectOk) {
        assert.equal(stage2.status, 'READY', `[pre7:${tc.name}] stage2=READY`);
        assert.equal(stage2.exitCode, 0);
        assert.equal(await fileExists(preZip), true);
      } else {
        assert.equal(stage2.status, 'BLOCKED_FAIL', `[pre7:${tc.name}] stage2=BLOCKED_FAIL`);
        assert.equal(stage2.exitCode, 1);
        assert.equal(await fileExists(preZip), false, `[pre7:${tc.name}] zero ZIP`);
        assert.ok(stage2.blockingReasons.length > 0, `[pre7:${tc.name}] non-empty blockingReasons`);
      }

      for (const cnt of tc.declaredCounts) {
        const tamperedZipPath = path.join(tmp, `offline7-${tc.name}-${cnt}.zip`);
        await writeFile(tamperedZipPath, rezipWithTamperedPnp(cleanZipBytes, tc.csv, cnt));
        const ver = await verifyPcbaPackZip(tamperedZipPath);
        if (tc.expectOk) {
          assert.equal(ver.valid, true, `[offline7:${tc.name}:${cnt}] valid=true: ${ver.errors.join('; ')}`);
        } else {
          assert.equal(ver.valid, false, `[offline7:${tc.name}:${cnt}] MUST be invalid`);
          assert.ok(ver.errors.length > 0, `[offline7:${tc.name}:${cnt}] expected non-empty errors`);
        }
      }
    }
  } finally {
    console.log = origLog;
    if (prevCli === undefined) delete process.env.EDA_BENCH_CLI;
    else process.env.EDA_BENCH_CLI = prevCli;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. R7-02: Studio mirror EACCES warning, privacy redaction & HTTP 404 revocation
// ---------------------------------------------------------------------------
test('R7-02: Studio mirror EACCES records sanitized cleanup warning and revokes stale mirror & run waveform URLs to HTTP 404', async (t) => {
  const ng = await detectNgspice();
  if (!ng.available) {
    t.skip('ngspice binary not installed in this environment');
    return;
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r7-02-mirror-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const origRunDeck = NgspiceCliDriver.prototype.runDeck;
  const origRm = fsPromises.rm;
  let forceLdoTimeout = false;
  let denyMirrorRm = false;
  let denySrcRm = false;
  let mirrorPath = '';
  let srcDenyPath = '';
  let mirrorRmHits = 0;

  NgspiceCliDriver.prototype.runDeck = async function patchedRunDeck(deck: string, timeoutMs?: number) {
    if (forceLdoTimeout && deck.includes('LDO_REG')) {
      return { ok: false, engine: 'ngspice', stdout: '', stderr: 'Simulated NGspice timeout after 10000ms', durationMs: 10000 };
    }
    return origRunDeck.call(this, deck, timeoutMs);
  };

  fsPromises.rm = (async function patchedRm(target: Parameters<typeof origRm>[0], options?: Parameters<typeof origRm>[1]) {
    const resolved = path.resolve(String(target));
    if (denyMirrorRm && mirrorPath && resolved === path.resolve(mirrorPath)) {
      mirrorRmHits++;
      throw Object.assign(new Error(`EACCES: unlink '${resolved}'`), { code: 'EACCES' });
    }
    if (denySrcRm && srcDenyPath && resolved === path.resolve(srcDenyPath)) {
      throw Object.assign(new Error(`EACCES: unlink '${resolved}'`), { code: 'EACCES' });
    }
    return origRm(target, options);
  }) as typeof origRm;
  syncBuiltinESMExports();

  let handle: Awaited<ReturnType<typeof startStudioServer>> | undefined;
  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'ldo-proj'),
      'R702LdoBoard',
      buildLdoBoardEpcb2(),
    );
    const driver = makeMockDriver(makeLdoPayload());
    const runsDir = path.join(tmp, 'runs');

    handle = await startStudioServer({
      repoRoot: tmp,
      runsDir,
      workspaceDir: path.join(tmp, 'projects'),
      decisionsStorePath: path.join(tmp, 'decisions.jsonl'),
      driver,
      host: '127.0.0.1',
      port: 0,
      cliVersionOverride: '4.1.148-mock',
    });

    const base = handle.url;
    const post = (urlPath: string, body: unknown) =>
      fetch(`${base}${urlPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    // Seed workspace via real NGspice success
    const firstVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'seed-verify'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    assert.equal(firstVerify.designAuditDetail?.waveformAvailable, true);
    assert.ok(firstVerify.designAuditDetail?.waveformSvgPath);
    const originalSvg = await readFile(firstVerify.designAuditDetail!.waveformSvgPath!, 'utf8');

    const seedInput = {
      boardName: firstVerify.boardName,
      projectPath: eprj3Path,
      expectedBom: firstVerify.expectedBom,
      designAuditDetail: firstVerify.designAuditDetail,
    };
    const synced = await syncVerifyBoardToStudioWorkspace(runsDir, seedInput);
    const wsId = synced.workspaceId;
    const initialWs = await loadWorkspace(runsDir, wsId);
    assert.ok(initialWs?.truth.waveformSvgUrl, 'Seed must create mirrored waveform URL');
    const mirrorUrl = initialWs!.truth.waveformSvgUrl!;
    mirrorPath = path.join(tmp, mirrorUrl.slice(1));

    const seedRes = await fetch(`${base}${mirrorUrl}`);
    assert.equal(seedRes.status, 200);
    assert.equal(await seedRes.text(), originalSvg);

    // 2a. Direct sync under mirrorDenied & bothDenied (studio7)
    const mirrorDeniedOut = path.join(tmp, 'sync-mirror-denied');
    forceLdoTimeout = true;
    denyMirrorRm = true;
    denySrcRm = false;
    mirrorRmHits = 0;
    const mdVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: mirrorDeniedOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: mdVerify.boardName,
      projectPath: eprj3Path,
      expectedBom: mdVerify.expectedBom,
      designAuditDetail: mdVerify.designAuditDetail,
    });
    assert.ok(mirrorRmHits >= 1, 'Expected mirror rm EACCES hit');
    assert.equal(await fileExists(mirrorPath), true, 'Mirror stays on disk on EACCES');
    const wsAfterMd = await loadWorkspace(runsDir, wsId);
    assert.equal(wsAfterMd?.truth.waveformSvgUrl, undefined);
    assert.equal(wsAfterMd?.latestAudit?.waveformAvailable, false);
    assert.equal(wsAfterMd?.latestAudit?.autoSimInfraError, true);
    const mdWarn = wsAfterMd?.latestAudit?.autoSimCleanupWarning ?? '';
    assert.ok(mdWarn.includes(`studio-workspaces/artifacts/${wsId}/waveform.svg`), `Expected relative mirror path in warning, got: ${mdWarn}`);
    assert.ok(mdWarn.includes('EACCES'), `Expected EACCES in warning, got: ${mdWarn}`);
    assert.equal(mdWarn.includes(tmp) || mdWarn.includes(path.basename(tmp)), false, `Host tmp path leaked in warning: ${mdWarn}`);

    // Stale mirror MUST return HTTP 404 (both canonical and dot-segment URL)
    const revokedRes = await fetch(`${base}${mirrorUrl}`);
    assert.equal(revokedRes.status, 404, 'Revoked stale mirror must return HTTP 404');
    const revokedDotRes = await fetch(`${base}/runs/studio-workspaces/artifacts/${wsId}/./waveform.svg`);
    assert.equal(revokedDotRes.status, 404, 'Dot-segment stale mirror must also return HTTP 404');

    // bothDenied: reuse a directory that has a real waveform.svg, then timeout with BOTH source and mirror rm throwing EACCES
    const reuseOut = path.join(tmp, 'reuse-both-denied');
    forceLdoTimeout = false;
    denyMirrorRm = false;
    denySrcRm = false;
    await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: reuseOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    await syncVerifyBoardToStudioWorkspace(runsDir, seedInput);
    srcDenyPath = path.join(reuseOut, 'design-audit', 'artifacts', 'waveform.svg');
    forceLdoTimeout = true;
    denyMirrorRm = true;
    denySrcRm = true;
    const bothVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: reuseOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver,
    });
    await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: bothVerify.boardName,
      projectPath: eprj3Path,
      expectedBom: bothVerify.expectedBom,
      designAuditDetail: bothVerify.designAuditDetail,
    });
    const wsBoth = await loadWorkspace(runsDir, wsId);
    const bothWarn = wsBoth?.latestAudit?.autoSimCleanupWarning ?? '';
    assert.ok(bothWarn.includes('artifacts/waveform.svg') && bothWarn.includes('EACCES'), `Expected upstream source warning, got: ${bothWarn}`);
    assert.ok(bothWarn.includes(`studio-workspaces/artifacts/${wsId}/waveform.svg`), `Expected mirror warning merged, got: ${bothWarn}`);
    assert.equal(bothWarn.includes(tmp) || bothWarn.includes(path.basename(tmp)), false, `Host tmp path leaked in merged warning: ${bothWarn}`);

    // 2b. Live HTTP verify-design & watch/start routes under mirrorDenied -> cleanup -> recover (live7)
    denySrcRm = false;
    for (const route of ['verify-design', 'watch/start'] as const) {
      // Re-seed mirror before mirrorDenied
      forceLdoTimeout = false;
      denyMirrorRm = false;
      await syncVerifyBoardToStudioWorkspace(runsDir, seedInput);
      assert.equal((await fetch(`${base}${mirrorUrl}`)).status, 200);

      for (const mode of ['mirrorDenied', 'cleanup', 'recover'] as const) {
        forceLdoTimeout = mode !== 'recover';
        denyMirrorRm = mode === 'mirrorDenied';
        mirrorRmHits = 0;

        const res = await post(`/api/workspaces/${wsId}/${route}`, {
          includePcb: true,
          verifyLcsc: false,
          runInitialCheck: true,
          runDecisionCheck: false,
        });
        const body = (await res.json()) as { jobId?: string };
        if (route === 'verify-design') {
          assert.equal(res.status, 202);
          const sseText = await (await fetch(`${base}/api/events/${body.jobId}`)).text();
          assert.ok(sseText.includes('event: done'), `[${route}/${mode}] SSE must complete`);
        } else {
          assert.equal(res.status, 200);
          const stopRes = await post('/api/watch/stop', {});
          assert.equal(stopRes.status, 200);
          await stopRes.text();
        }

        const ws = await loadWorkspace(runsDir, wsId);
        const mirrorGet = await fetch(`${base}${mirrorUrl}`);
        if (mode === 'mirrorDenied') {
          assert.ok(mirrorRmHits >= 1, `[${route}/${mode}] expected mirror rm EACCES`);
          assert.equal(await fileExists(mirrorPath), true, `[${route}/${mode}] mirror still on disk`);
          assert.equal(ws?.truth.waveformSvgUrl, undefined);
          assert.equal(ws?.latestAudit?.waveformAvailable, false);
          assert.equal(mirrorGet.status, 404, `[${route}/${mode}] stale mirror MUST return HTTP 404`);
          const w = ws?.latestAudit?.autoSimCleanupWarning ?? '';
          assert.ok(w.includes(`studio-workspaces/artifacts/${wsId}/waveform.svg`) && w.includes('EACCES'), `[${route}/${mode}] expected mirror EACCES warning, got: ${w}`);
          assert.equal(w.includes(tmp) || w.includes(path.basename(tmp)), false, `[${route}/${mode}] no tmp path leak`);
        } else if (mode === 'cleanup') {
          assert.equal(await fileExists(mirrorPath), false, `[${route}/${mode}] mirror deleted after permission restored`);
          assert.equal(mirrorGet.status, 404);
          assert.equal(ws?.latestAudit?.autoSimCleanupWarning, undefined);
        } else {
          assert.equal(ws?.latestAudit?.waveformAvailable, true, `[${route}/${mode}] waveformAvailable restored`);
          assert.equal(ws?.latestAudit?.autoSimInfraError, false);
          assert.equal(ws?.latestAudit?.autoSimCleanupWarning, undefined);
          assert.ok(ws?.truth.waveformSvgUrl, `[${route}/${mode}] fresh run URL present`);
          const liveGet = await fetch(`${base}${ws!.truth.waveformSvgUrl!}`);
          assert.equal(liveGet.status, 200);
          assert.equal(mirrorGet.status, 404, `[${route}/${mode}] old mirror URL stays 404 when pointing to fresh run URL`);
        }
      }
    }

    // 2c. Per-run / watch-cycle stale waveform.svg revocation when sibling audit-summary.json says waveformAvailable=false
    const revokedRunDir = path.join(runsDir, 'studio-watch-revoked', 'cycle-001');
    await mkdir(path.join(revokedRunDir, 'artifacts'), { recursive: true });
    await writeFile(path.join(revokedRunDir, 'artifacts', 'waveform.svg'), '<svg>stale-cycle</svg>', 'utf8');
    await writeFile(
      path.join(revokedRunDir, 'audit-summary.json'),
      JSON.stringify({ verdict: 'PASS', waveformAvailable: false, autoSimInfraError: true }),
      'utf8',
    );
    const revokedCycleRes = await fetch(`${base}/runs/studio-watch-revoked/cycle-001/artifacts/waveform.svg`);
    assert.equal(revokedCycleRes.status, 404, 'Stale per-run waveform.svg must be revoked to HTTP 404');
  } finally {
    fsPromises.rm = origRm;
    syncBuiltinESMExports();
    NgspiceCliDriver.prototype.runDeck = origRunDeck;
    if (handle) await handle.close();
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. R7-03: Unified waveform selection restores legacy file-only compatibility
//           while ensuring explicit waveformAvailable=false always wins
// ---------------------------------------------------------------------------
test('R7-03: Studio verify-design, watch/start & sync preserve legacy file-only compatibility and let explicit false override path hints', async () => {
  // 3a. Pure helper unit checks
  assert.deepEqual(
    resolveStudioWaveformSelection({
      waveformAvailable: false,
      autoSimInfraError: false,
      currentFileExists: true,
      currentFileUrl: '/runs/a/waveform.svg',
      priorUrl: '/runs/old/waveform.svg',
      keepPriorOnLegacyMiss: true,
    }),
    { url: undefined, shouldClearMirror: true },
  );
  assert.deepEqual(
    resolveStudioWaveformSelection({
      waveformAvailable: undefined,
      autoSimInfraError: undefined,
      currentFileExists: true,
      currentFileUrl: '/runs/a/waveform.svg',
      priorUrl: '/runs/old/waveform.svg',
      keepPriorOnLegacyMiss: false,
    }),
    { url: '/runs/a/waveform.svg', shouldClearMirror: false },
  );
  assert.deepEqual(
    resolveStudioWaveformSelection({
      waveformAvailable: undefined,
      autoSimInfraError: undefined,
      currentFileExists: false,
      priorUrl: '/runs/old/waveform.svg',
      keepPriorOnLegacyMiss: true,
    }),
    { url: '/runs/old/waveform.svg', shouldClearMirror: false },
  );

  // 3b. Full compat7 7-case matrix across real HTTP verify-design & watch/start routes
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r7-03-compat-'));
  const runsDir = path.join(tmp, 'runs');
  const wsId = 'probe';
  const projectPath = path.join(tmp, 'Probe.eprj3');
  const mirrorUrl = `/runs/studio-workspaces/artifacts/${wsId}/waveform.svg`;
  const mirrorPath = path.join(tmp, mirrorUrl.slice(1));
  await mkdir(path.dirname(mirrorPath), { recursive: true });
  await writeFile(projectPath, '{}', 'utf8');

  type CompatSpec = {
    label: string;
    flag: boolean | undefined;
    writeSrc: boolean;
    includeHint: boolean;
    expectVerifyUrl: 'current' | 'none';
    expectWatchUrl: 'current' | 'old' | 'none';
    expectMirrorDeleted: boolean;
  };

  let currentSpec!: CompatSpec;

  const makeMockAuditResult = async (outDir: string) => {
    const artDir = path.join(outDir, 'artifacts');
    await mkdir(artDir, { recursive: true });
    const wavePath = path.join(artDir, 'waveform.svg');
    const certPath = path.join(artDir, 'audit-certificate.html');
    if (currentSpec.writeSrc) await writeFile(wavePath, `<svg>${currentSpec.label}</svg>`, 'utf8');
    await writeFile(certPath, '<html>cert</html>', 'utf8');
    return {
      summary: {
        verdict: 'PASS' as const,
        score: 100,
        componentCount: 2,
        netCount: 1,
        ledgerVerified: true,
        reportJsonPath: path.join(outDir, 'report.json'),
        certificateHtmlPath: certPath,
        ...(currentSpec.flag === undefined
          ? {}
          : { waveformAvailable: currentSpec.flag, autoSimInfraError: !currentSpec.flag }),
      },
      report: {
        layers: [],
        artifacts: currentSpec.includeHint ? { waveformSvgPath: wavePath } : {},
      },
    } as unknown as Awaited<ReturnType<typeof auditProject>>;
  };

  const handle = await startStudioServer({
    repoRoot: tmp,
    runsDir,
    workspaceDir: path.join(tmp, 'projects'),
    decisionsStorePath: path.join(tmp, 'decisions.jsonl'),
    host: '127.0.0.1',
    port: 0,
    cliVersionOverride: '4.1.148-mock',
    auditProjectFn: async ({ outDir }) => makeMockAuditResult(outDir),
    startWatchFn: async (opts) => {
      const audit = await makeMockAuditResult(path.join(opts.outDir, currentSpec.label));
      opts.onEvent?.({
        type: 'cycle_done',
        result: {
          audit,
          snapshot: { cycleNumber: 1, failingLayers: [], decisionBlocked: false, decisionViolations: [] },
          delta: {},
        },
      } as never);
      return {
        stop: async () => {},
        triggerCheck: async () => null,
        getLatest: () => null,
        watchedDirs: [],
        projectDir: tmp,
        eprj3Path: projectPath,
      } as never;
    },
  });

  try {
    const base = handle.url;
    const post = (urlPath: string, body: unknown) =>
      fetch(`${base}${urlPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const compatCases: CompatSpec[] = [
      { label: 'falseMissing', flag: false, writeSrc: false, includeHint: false, expectVerifyUrl: 'none', expectWatchUrl: 'none', expectMirrorDeleted: true },
      { label: 'falseFile', flag: false, writeSrc: true, includeHint: false, expectVerifyUrl: 'none', expectWatchUrl: 'none', expectMirrorDeleted: true },
      { label: 'falsePath', flag: false, writeSrc: true, includeHint: true, expectVerifyUrl: 'none', expectWatchUrl: 'none', expectMirrorDeleted: true },
      { label: 'trueFile', flag: true, writeSrc: true, includeHint: false, expectVerifyUrl: 'current', expectWatchUrl: 'current', expectMirrorDeleted: false },
      { label: 'legacyMissing', flag: undefined, writeSrc: false, includeHint: false, expectVerifyUrl: 'none', expectWatchUrl: 'old', expectMirrorDeleted: false },
      { label: 'legacyFile', flag: undefined, writeSrc: true, includeHint: false, expectVerifyUrl: 'current', expectWatchUrl: 'current', expectMirrorDeleted: false },
      { label: 'legacyPath', flag: undefined, writeSrc: true, includeHint: true, expectVerifyUrl: 'current', expectWatchUrl: 'current', expectMirrorDeleted: false },
    ];

    for (const route of ['verify-design', 'watch/start'] as const) {
      for (const spec of compatCases) {
        currentSpec = spec;
        const now = new Date().toISOString();
        await mkdir(path.dirname(mirrorPath), { recursive: true });
        await writeFile(mirrorPath, '<svg>old</svg>', 'utf8');
        await saveWorkspace(runsDir, {
          id: wsId,
          name: 'Probe',
          subtitle: '',
          kind: 'eprj3',
          eprj3Path: projectPath,
          hasPcb: true,
          createdAt: now,
          updatedAt: now,
          truth: { bom: [], waveformSvgUrl: mirrorUrl },
          photos: [],
        });

        const res = await post(`/api/workspaces/${wsId}/${route}`, {
          includePcb: true,
          verifyLcsc: false,
          runDecisionCheck: false,
          runInitialCheck: true,
        });
        const body = (await res.json()) as { jobId?: string };
        if (route === 'verify-design') {
          assert.equal(res.status, 202);
          const sseText = await (await fetch(`${base}/api/events/${body.jobId}`)).text();
          assert.ok(sseText.includes('event: done'), `[${route}/${spec.label}] SSE done`);
        } else {
          assert.equal(res.status, 200);
          const stopRes = await post('/api/watch/stop', {});
          assert.equal(stopRes.status, 200);
          await stopRes.text();
        }

        const saved = await loadWorkspace(runsDir, wsId);
        const link = saved?.truth.waveformSvgUrl;
        const mirrorStillOnDisk = await fileExists(mirrorPath);
        const expected = route === 'verify-design' ? spec.expectVerifyUrl : spec.expectWatchUrl;

        assert.equal(saved?.latestAudit?.waveformAvailable, spec.flag, `[${route}/${spec.label}] waveformAvailable`);
        assert.equal(mirrorStillOnDisk, !spec.expectMirrorDeleted, `[${route}/${spec.label}] mirror disk state`);

        if (expected === 'none') {
          assert.equal(link, undefined, `[${route}/${spec.label}] URL must be cleared`);
          const oldMirrorRes = await fetch(`${base}${mirrorUrl}`);
          assert.equal(oldMirrorRes.status, 404, `[${route}/${spec.label}] revoked mirror must return 404`);
        } else if (expected === 'old') {
          assert.equal(link, mirrorUrl, `[${route}/${spec.label}] legacy miss must preserve prior URL`);
          const oldRes = await fetch(`${base}${link!}`);
          assert.equal(oldRes.status, 200);
          assert.equal(await oldRes.text(), '<svg>old</svg>');
        } else {
          assert.ok(link && link !== mirrorUrl, `[${route}/${spec.label}] must point to current-run waveform URL`);
          const curRes = await fetch(`${base}${link}`);
          assert.equal(curRes.status, 200);
          assert.equal(await curRes.text(), `<svg>${spec.label}</svg>`);
        }
      }
    }

    // 3c. syncVerifyBoardToStudioWorkspace legacy & conflicting-false compatibility
    const freshSvgPath = path.join(tmp, 'fresh-sync-wave.svg');
    await writeFile(freshSvgPath, '<svg>fresh-sync</svg>', 'utf8');
    await mkdir(path.dirname(mirrorPath), { recursive: true });
    await writeFile(mirrorPath, '<svg>prior-sync</svg>', 'utf8');
    const now = new Date().toISOString();
    await saveWorkspace(runsDir, {
      id: wsId,
      name: 'Probe',
      subtitle: '',
      kind: 'eprj3',
      eprj3Path: projectPath,
      hasPcb: true,
      createdAt: now,
      updatedAt: now,
      truth: { bom: [], waveformSvgUrl: mirrorUrl },
      photos: [],
    });

    const legacySync = await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: 'Probe',
      projectPath,
      expectedBom: [],
      designAuditDetail: {
        resolvedProjectPath: projectPath,
        verdict: 'PASS',
        score: 100,
        componentCount: 2,
        netCount: 1,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
      },
    });
    const afterLegacy = await loadWorkspace(runsDir, legacySync.workspaceId);
    assert.equal(afterLegacy?.truth.waveformSvgUrl, mirrorUrl, 'Direct sync legacy omits flags -> keeps prior mirror');
    assert.equal(await fileExists(mirrorPath), true);

    const conflictSync = await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: 'Probe',
      projectPath,
      expectedBom: [],
      designAuditDetail: {
        resolvedProjectPath: projectPath,
        verdict: 'PASS',
        score: 100,
        componentCount: 2,
        netCount: 1,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
        waveformAvailable: false,
        waveformSvgPath: freshSvgPath,
      },
    });
    const afterConflict = await loadWorkspace(runsDir, conflictSync.workspaceId);
    assert.equal(afterConflict?.truth.waveformSvgUrl, undefined, 'Direct sync explicit false overrides path hint');
    assert.equal(afterConflict?.latestAudit?.waveformAvailable, false);
    assert.equal(await fileExists(mirrorPath), false, 'Direct sync explicit false removes mirror');
  } finally {
    await handle.close();
    await rm(tmp, { recursive: true, force: true });
  }
});
