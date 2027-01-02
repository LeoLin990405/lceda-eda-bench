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
import type { PcbaReleaseManifest } from '../core/signoff-ack.js';
import type { EdaDriverPort } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject } from '../runners/project-auditor.js';
import { startStudioServer } from '../studio/server.js';
import { loadWorkspace, syncVerifyBoardToStudioWorkspace } from '../studio/workspace-store.js';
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

async function createMinimalProject(dir: string, name: string, epcb2Content: string): Promise<string> {
  await mkdir(path.join(dir, 'sch', 'Schematic1'), { recursive: true });
  await mkdir(path.join(dir, 'pcb'), { recursive: true });
  const eprj3Path = path.join(dir, `${name}.eprj3`);
  await writeFile(eprj3Path, JSON.stringify({ name, version: '1.0' }), 'utf8');
  await writeFile(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), '{"type":"DOCHEAD"}||{"docType":"SCHEMATIC"}|\n', 'utf8');
  await writeFile(path.join(dir, 'pcb', 'PCB1.epcb2'), epcb2Content, 'utf8');
  return eprj3Path;
}

/** 100 mil clean connector board (J1 USB-C_SMD + C1 C0603, real courtyards -> PASS mechanical fit, GND return & strict fab gate). */
function buildClean100MilBoardEpcb2(): string {
  const c1x = 1100;
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc-r6"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603-r6"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc-r6"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603-r6"}|',
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":${c1x - 19.685},"endY":1000}|`,
    `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":24,"startX":1000,"startY":1000,"endX":${c1x},"endY":1000}|`,
  ].join('\n') + '\n';
}

/** Clean LDO power-chain PCB (J1 -> D1 -> U1 -> C2) for Studio auto-SPICE waveform tests. */
function buildLdoBoardEpcb2(): string {
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-r6"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-d1-r6"}|',
    '{"type":"META","id":"META"}||{"title":"SMA"}|',
    '{"type":"PAD","id":"pd"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1-r6"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-223"}|',
    '{"type":"PAD","id":"pu"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c2-r6"}|',
    '{"type":"META","id":"META"}||{"title":"C0805"}|',
    '{"type":"PAD","id":"pc"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,12000,0,12000,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-r6"}|',
    '{"type":"COMPONENT","id":"cmp_d1"}||{"x":5450,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_d1_d"}||{"parentId":"cmp_d1","key":"Designator","value":"D1"}|',
    '{"type":"ATTR","id":"a_d1_f"}||{"parentId":"cmp_d1","key":"Footprint","value":"fp-d1-r6"}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":10400,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1-r6"}|',
    '{"type":"COMPONENT","id":"cmp_c2"}||{"x":11000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c2_d"}||{"parentId":"cmp_c2","key":"Designator","value":"C2"}|',
    '{"type":"ATTR","id":"a_c2_f"}||{"parentId":"cmp_c2","key":"Footprint","value":"fp-c2-r6"}|',
    '{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":50,"startX":500,"startY":1000,"endX":5450,"endY":1000}|',
    '{"type":"LINE","id":"l_vin"}||{"netName":"VIN_5V","layerId":1,"width":50,"startX":5450,"startY":1000,"endX":10400,"endY":1000}|',
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":100,"startX":500,"startY":1000,"endX":10500,"endY":1000}|',
    '{"type":"LINE","id":"l_vdd"}||{"netName":"VDD_3V3","layerId":1,"width":40,"startX":10400,"startY":1000,"endX":11000,"endY":1000}|',
  ].join('\n') + '\n';
}

function makeConnectorProbePayload(opts: {
  bomCsvText: string;
  includePng?: boolean;
  c1Dnp?: boolean;
}) {
  const gerberBuf = makeCleanGerberZipBuf();
  const components = {
    j1: {
      props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
      pinInfoMap: {
        '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
        '2': { number: '2', name: 'GND', net: 'GND' },
      },
    },
    c1: opts.c1Dnp
      ? {
          props: {
            Designator: 'C1',
            Value: 'DNP',
            Comment: 'DNP',
            FootprintName: 'C0603',
            'Supplier Part': '',
            Description: 'Optional bypass cap (DNP)',
          },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'VBUS_5V' },
            '2': { number: '2', name: '2', net: 'GND' },
          },
        }
      : {
          props: {
            Designator: 'C1',
            Value: '100nF 25V X7R',
            FootprintName: 'C0603',
            'Supplier Part': 'C14663',
            Description: '100nF 25V X7R 0603 MLCC',
          },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'VBUS_5V' },
            '2': { number: '2', name: '2', net: 'GND' },
          },
        },
  };
  const pnpLines = opts.c1Dnp
    ? [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
      ]
    : [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
        'C1,C0603,27.94mm,25.4mm,T,0,100nF',
      ];
  const pnpText = pnpLines.join('\n');

  return {
    projectUuid: 'r6-connector-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({ version: '2.0.0', projectId: 'r6-connector-board', components }),
    bomCsvText: opts.bomCsvText,
    ...(opts.includePng !== false ? { pngBase64: TINY_PNG_B64 } : {}),
    pcb: {
      pcbUuid: 'pcb-r6-conn',
      pcbName: 'PCB1',
      componentDesignators: ['J1', 'C1'],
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

function makeLdoProbePayload() {
  const gerberBuf = makeCleanGerberZipBuf();
  const components = {
    j1: {
      props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
      pinInfoMap: {
        '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
        '2': { number: '2', name: 'GND', net: 'GND' },
      },
    },
    d1: {
      props: { Designator: 'D1', Value: 'SS34', FootprintName: 'SMA', 'Supplier Part': 'C8678' },
      pinInfoMap: {
        '1': { number: '1', name: 'A', net: 'VBUS_5V' },
        '2': { number: '2', name: 'K', net: 'VIN_5V' },
      },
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
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'GND' },
      },
    },
  };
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
    projectUuid: 'r6-ldo-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 4, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({ version: '2.0.0', projectId: 'r6-ldo-board', components }),
    bomCsvText: bomText,
    pngBase64: TINY_PNG_B64,
    pcb: {
      pcbUuid: 'pcb-r6-ldo',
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
      await hooks?.onOpen?.('r6-sid');
      try {
        return await fn('r6-sid');
      } finally {
        await hooks?.onClose?.('r6-sid', true);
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
      'echo {"ok":true,"value":{"sessionId":"r6-cli-sid"}}',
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
  open) echo '{"ok":true,"value":{"sessionId":"r6-cli-sid"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  *) echo '{"ok":true,"value":[]}' ;;
esac
`;
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function rezipWithTamperedBom(
  sourceZipBytes: Buffer,
  newBomCsv: string,
  newBomLineCount: number,
): Uint8Array {
  const entries = readZipEntries(sourceZipBytes);
  const manifestEntry = entries.get('pcba-manifest.json');
  assert.ok(manifestEntry, 'Expected pcba-manifest.json in source pack');
  const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as PcbaReleaseManifest;
  const newBomU8 = strToU8(newBomCsv);
  const newBomSha = sha256Hex(newBomU8);

  const updatedFiles = manifest.files.map((f) =>
    f.path === 'jlcpcb-bom.csv' ? { ...f, bytes: newBomU8.byteLength, sha256: newBomSha } : f,
  );
  const updatedManifest: PcbaReleaseManifest = {
    ...manifest,
    bomLineCount: newBomLineCount,
    files: updatedFiles,
  };

  const outFiles: Record<string, Uint8Array> = {};
  for (const [name, entry] of entries.entries()) {
    if (name === 'jlcpcb-bom.csv') outFiles[name] = newBomU8;
    else if (name === 'pcba-manifest.json') outFiles[name] = strToU8(`${JSON.stringify(updatedManifest, null, 2)}\n`);
    else outFiles[name] = new Uint8Array(entry.data);
  }
  return zipSync(outFiles, { level: 9 });
}

// ---------------------------------------------------------------------------
// 1. R6-01a: BOM-vs-PnP designator coverage & conflict gate across audit, verify-board, pack, CLI & closure
// ---------------------------------------------------------------------------
test('R6-01a: BOM-vs-PnP designator coverage & conflict gate across audit, verify-board, pack, CLI & closure', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r6-01a-match6-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R601Clean100Mil',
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

    const BOM_HDR = 'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part';
    const match6Variants: Array<{ name: string; bom: string; expectPass: boolean }> = [
      {
        name: 'ok',
        bom: [
          BOM_HDR,
          '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        ].join('\n'),
        expectPass: true,
      },
      {
        name: 'sameCount',
        bom: [
          BOM_HDR,
          '1,C8,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'other',
        bom: [
          BOM_HDR,
          '1,C8,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
          '1,R9,10k,10k,R0603,RC0603FR-0710KL,C25804',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'missC',
        bom: [
          BOM_HDR,
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'mixBlank',
        bom: [
          BOM_HDR,
          '1,,100nF,100nF,C0603,CL10B104KA8NNNC,C14663',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'duplicate',
        bom: [
          BOM_HDR,
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'duplicateCovered',
        bom: [
          BOM_HDR,
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
          '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
        ].join('\n'),
        expectPass: false,
      },
    ];

    // 1. All match6 variants across audit, verify-board, pack, CLI & closure
    for (const v of match6Variants) {
      const payload = makeConnectorProbePayload({ bomCsvText: v.bom, includePng: true });
      const driver = makeMockDriver(payload);
      const runRoot = path.join(tmp, 'runs', v.name);
      const auditOut = path.join(runRoot, 'audit');

      const audited = await auditProject({
        projectPath: eprj3Path,
        outDir: auditOut,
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

      // CLI exit codes for audit, verify-board & export-pcba-pack
      const stub = await makeStubCli(v.name, payload);
      process.env.EDA_BENCH_CLI = stub;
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
        assert.equal(cliAuditExit, 0, `[${v.name}] CLI audit=0`);
        assert.equal(verified.releaseStatus, 'READY', `[${v.name}] verify=READY`);
        assert.equal(cliVerifyExit, 0, `[${v.name}] CLI verify-board=0`);
        assert.equal(packed.allowed, true, `[${v.name}] pack allowed=true`);
        assert.equal(packed.status, 'READY', `[${v.name}] pack=READY`);
        assert.equal(packed.exitCode, 0, `[${v.name}] pack exitCode=0`);
        assert.equal(cliPackExit, 0, `[${v.name}] CLI export-pcba-pack=0`);
        assert.equal(await fileExists(outZip), true, `[${v.name}] pack ZIP written`);
        assert.equal(await fileExists(cliZip), true, `[${v.name}] CLI ZIP written`);
        const zipVer = await verifyPcbaPackZip(outZip);
        assert.equal(zipVer.valid, true, `[${v.name}] verifyPcbaPackZip valid=true: ${zipVer.errors.join('; ')}`);
        assert.equal(closure.metrics.passedTrials, 1, `[${v.name}] closure passed=1`);
        assert.equal(closure.metrics.failedTrials, 0, `[${v.name}] closure failed=0`);
        assert.equal(closure.metrics.inconclusiveTrials, 0, `[${v.name}] closure inconclusive=0`);
        assert.equal(closure.metrics.errorTrials, 0, `[${v.name}] closure error=0`);
      } else {
        assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${v.name}] fabGateStatus=FAIL`);
        assert.ok(
          audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_PNP_MISMATCH' && f.severity === 'error'),
          `[${v.name}] expected FAB_BOM_PNP_MISMATCH error finding`,
        );
        assert.equal(audited.summary.verdict, 'FAIL', `[${v.name}] audit=FAIL`);
        assert.equal(cliAuditExit, 1, `[${v.name}] CLI audit=1`);
        assert.equal(verified.releaseStatus, 'NOT_READY', `[${v.name}] verify=NOT_READY`);
        assert.equal(cliVerifyExit, 1, `[${v.name}] CLI verify-board=1`);
        assert.equal(packed.allowed, false, `[${v.name}] pack allowed=false`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${v.name}] pack=BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1, `[${v.name}] pack exitCode=1`);
        assert.equal(packed.outZipPath, null, `[${v.name}] outZipPath=null`);
        assert.equal(cliPackExit, 1, `[${v.name}] CLI export-pcba-pack=1`);
        assert.equal(await fileExists(outZip), false, `[${v.name}] zero ZIP on BLOCKED_FAIL`);
        assert.equal(await fileExists(cliZip), false, `[${v.name}] zero CLI ZIP on BLOCKED_FAIL`);
        assert.equal(closure.metrics.passedTrials, 0, `[${v.name}] closure passed=0`);
        assert.equal(closure.metrics.failedTrials, 1, `[${v.name}] closure failed=1`);
        assert.equal(closure.metrics.inconclusiveTrials, 0, `[${v.name}] closure inconclusive=0`);
        assert.equal(closure.metrics.errorTrials, 0, `[${v.name}] closure error=0`);
      }
    }

    // 2. Hard FAIL dominates INCONCLUSIVE: `other` (C8, R9) with missing PNG (includePng: false)
    const otherBom = match6Variants.find((v) => v.name === 'other')!.bom;
    const otherNoPngPayload = makeConnectorProbePayload({ bomCsvText: otherBom, includePng: false });
    const otherNoPngDriver = makeMockDriver(otherNoPngPayload);
    const noPngRunRoot = path.join(tmp, 'runs', 'other-nopng');
    const noPngAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(noPngRunRoot, 'audit'),
      includePcb: true,
      profile: 'strict',
      driver: otherNoPngDriver,
    });
    assert.equal(noPngAudit.summary.fabGateStatus, 'FAIL');
    assert.equal(noPngAudit.summary.verdict, 'FAIL', '[other-nopng] hard FAIL must dominate INCONCLUSIVE');
    const noPngVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'verify', 'other-nopng'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: otherNoPngDriver,
    });
    assert.equal(noPngVerify.releaseStatus, 'NOT_READY', '[other-nopng] verify must be NOT_READY');
    const noPngZip = path.join(tmp, 'packs', 'other-nopng.zip');
    const noPngPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: noPngZip,
      profile: 'strict',
      includePcb: true,
      driver: otherNoPngDriver,
    });
    assert.equal(noPngPack.allowed, false);
    assert.equal(noPngPack.status, 'BLOCKED_FAIL');
    assert.equal(noPngPack.exitCode, 1);
    assert.equal(await fileExists(noPngZip), false);
    const noPngClosure = await collectClosureFromRunsDir(noPngRunRoot);
    assert.equal(noPngClosure.metrics.passedTrials, 0);
    assert.equal(noPngClosure.metrics.failedTrials, 1);
    assert.equal(noPngClosure.metrics.inconclusiveTrials, 0);
    assert.equal(noPngClosure.metrics.errorTrials, 0);

    process.env.EDA_BENCH_CLI = await makeStubCli('other-nopng', otherNoPngPayload);
    console.log = () => {};
    const noPngCliAudit = await dispatchCommand(
      parseCliArgs(['audit', '--project', eprj3Path, '--include-pcb', '--profile', 'strict', '--out', path.join(tmp, 'cli-audit', 'other-nopng')]),
      fakeRepoRoot,
    );
    const noPngCliVerify = await dispatchCommand(
      parseCliArgs(['verify-board', '--project', eprj3Path, '--include-pcb', '--no-verify-lcsc', '--profile', 'strict', '--out', path.join(tmp, 'cli-verify', 'other-nopng')]),
      fakeRepoRoot,
    );
    const noPngCliPack = await dispatchCommand(
      parseCliArgs(['export-pcba-pack', '--project', eprj3Path, '--out', path.join(tmp, 'cli-packs', 'other-nopng.zip'), '--profile', 'strict']),
      fakeRepoRoot,
    );
    console.log = origLog;
    assert.equal(noPngCliAudit, 1);
    assert.equal(noPngCliVerify, 1);
    assert.equal(noPngCliPack, 1);

    // 3. Infra ERROR still dominates Hard FAIL: `other` (C8, R9) + EISDIR on artifacts/mechanical-fit.json
    const otherPayload = makeConnectorProbePayload({ bomCsvText: otherBom, includePng: true });
    const otherDriver = makeMockDriver(otherPayload);
    const eisRunRoot = path.join(tmp, 'runs', 'other-eisdir');
    const eisAuditOut = path.join(eisRunRoot, 'audit');
    await mkdir(path.join(eisAuditOut, 'artifacts', 'mechanical-fit.json'), { recursive: true });
    const eisAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: eisAuditOut,
      includePcb: true,
      profile: 'strict',
      driver: otherDriver,
    });
    assert.equal(eisAudit.summary.verdict, 'ERROR', '[other-eisdir] infra ERROR must dominate hard FAIL');
    assert.equal(eisAudit.summary.fabGateStatus, 'FAIL');
    assert.equal(eisAudit.summary.physicalGateStatus, 'ERROR');
    assert.ok(
      eisAudit.summary.artifactWriteErrors?.some((e) => e.includes('artifacts/mechanical-fit.json') && e.includes('EISDIR')),
      `Expected mechanical-fit.json EISDIR, got: ${JSON.stringify(eisAudit.summary.artifactWriteErrors)}`,
    );

    const eisVerifyOut = path.join(tmp, 'verify', 'other-eisdir');
    await mkdir(path.join(eisVerifyOut, 'design-audit', 'artifacts', 'mechanical-fit.json'), { recursive: true });
    const eisVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: eisVerifyOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: otherDriver,
    });
    assert.equal(eisVerify.releaseStatus, 'INFRA_ERROR', '[other-eisdir] verify must be INFRA_ERROR');

    const eisZip = path.join(tmp, 'packs', 'other-eisdir.zip');
    const eisPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: eisZip,
      profile: 'strict',
      auditResult: eisAudit.summary,
      gerberZipPath: eisAudit.report.artifacts.gerberPath,
      bomCsvPath: eisAudit.report.artifacts.bomPath,
      pnpCsvPath: eisAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(eisPack.allowed, false);
    assert.equal(eisPack.status, 'BLOCKED_ERROR');
    assert.equal(eisPack.exitCode, 2);
    assert.equal(await fileExists(eisZip), false);

    const eisClosure = await collectClosureFromRunsDir(eisRunRoot);
    assert.equal(eisClosure.metrics.passedTrials, 0);
    assert.equal(eisClosure.metrics.failedTrials, 0);
    assert.equal(eisClosure.metrics.inconclusiveTrials, 0);
    assert.equal(eisClosure.metrics.errorTrials, 1);

    process.env.EDA_BENCH_CLI = await makeStubCli('other-eisdir', otherPayload);
    const cliEisAuditOut = path.join(tmp, 'cli-audit', 'other-eisdir');
    const cliEisVerifyOut = path.join(tmp, 'cli-verify', 'other-eisdir');
    await mkdir(path.join(cliEisAuditOut, 'artifacts', 'mechanical-fit.json'), { recursive: true });
    await mkdir(path.join(cliEisVerifyOut, 'design-audit', 'artifacts', 'mechanical-fit.json'), { recursive: true });
    console.log = () => {};
    const eisCliAudit = await dispatchCommand(
      parseCliArgs(['audit', '--project', eprj3Path, '--include-pcb', '--profile', 'strict', '--out', cliEisAuditOut]),
      fakeRepoRoot,
    );
    const eisCliVerify = await dispatchCommand(
      parseCliArgs(['verify-board', '--project', eprj3Path, '--include-pcb', '--no-verify-lcsc', '--profile', 'strict', '--out', cliEisVerifyOut]),
      fakeRepoRoot,
    );
    const eisCliPack = await dispatchCommand(
      parseCliArgs([
        'export-pcba-pack',
        '--project', eprj3Path,
        '--out', path.join(tmp, 'cli-packs', 'other-eisdir.zip'),
        '--profile', 'strict',
        '--report', path.join(eisAuditOut, 'audit-summary.json'),
        '--gerber', eisAudit.report.artifacts.gerberPath!,
        '--bom', eisAudit.report.artifacts.bomPath!,
        '--pnp', eisAudit.report.artifacts.pickAndPlacePath!,
      ]),
      fakeRepoRoot,
    );
    console.log = origLog;
    assert.equal(eisCliAudit, 2);
    assert.equal(eisCliVerify, 2);
    assert.equal(eisCliPack, 2);

    // 4. Positive controls: grouped BOM, hand-solder extra connector, and legal partial DNP -> ALL PASS / READY / valid=true
    const positiveControls: Array<{ name: string; bom: string; c1Dnp?: boolean }> = [
      {
        name: 'groupedBom',
        bom: [
          BOM_HDR,
          '2,"C1, J1",GroupedParts,GroupedParts,C0603,GROUPED-PART,C14663',
        ].join('\n'),
      },
      {
        name: 'handSolderExtra',
        bom: [
          BOM_HDR,
          '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
          '1,H1,HandSolderConn,HandSolderConn,HDR-TH_2P,PINHDR-2P,C124375',
        ].join('\n'),
      },
      {
        name: 'partialDnp',
        c1Dnp: true,
        bom: [
          BOM_HDR,
          '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
          '1,C1,DNP,DNP,C0603,DNP,',
        ].join('\n'),
      },
    ];

    for (const pos of positiveControls) {
      const driver = makeMockDriver(
        makeConnectorProbePayload({ bomCsvText: pos.bom, includePng: true, c1Dnp: pos.c1Dnp }),
      );
      const posAudit = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'pos-audit', pos.name),
        includePcb: true,
        profile: 'strict',
        driver,
      });
      assert.equal(posAudit.summary.fabGateStatus, 'PASS', `[${pos.name}] fabGateStatus=PASS`);
      assert.equal(posAudit.summary.verdict, 'PASS', `[${pos.name}] audit=PASS`);

      const posVerify = await verifyBoardUnified({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'pos-verify', pos.name),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      assert.equal(posVerify.releaseStatus, 'READY', `[${pos.name}] verify=READY`);

      const posZip = path.join(tmp, 'pos-packs', `${pos.name}.zip`);
      const posPack = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: posZip,
        profile: 'strict',
        includePcb: true,
        driver,
      });
      assert.equal(posPack.allowed, true, `[${pos.name}] pack allowed=true`);
      assert.equal(posPack.status, 'READY', `[${pos.name}] pack=READY`);
      assert.equal(posPack.exitCode, 0, `[${pos.name}] pack exitCode=0`);
      const zipVer = await verifyPcbaPackZip(posZip);
      assert.equal(zipVer.valid, true, `[${pos.name}] verifyPcbaPackZip valid=true: ${zipVer.errors.join('; ')}`);
      assert.deepEqual(zipVer.dnpLeakedInBom, [], `[${pos.name}] zero DNP leaked in BOM`);
      assert.deepEqual(zipVer.dnpLeakedInPnp, [], `[${pos.name}] zero DNP leaked in PnP`);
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
// 2. R6-01b: Pre-ZIP Stage 2 and offline verifyPcbaPackZip Stage 3 reject mismatched/duplicate BOM even with valid SHA-256
// ---------------------------------------------------------------------------
test('R6-01b: Pre-ZIP Stage 2 and offline verifyPcbaPackZip Stage 3 reject mismatched/duplicate BOM even with valid SHA-256', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r6-01b-stages-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-r601b'),
      'R601bBoard',
      buildClean100MilBoardEpcb2(),
    );
    const okBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
      '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    ].join('\n');
    const okDriver = makeMockDriver(makeConnectorProbePayload({ bomCsvText: okBom, includePng: true }));

    const okAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'ok-audit'),
      includePcb: true,
      profile: 'strict',
      driver: okDriver,
    });
    assert.equal(okAudit.summary.verdict, 'PASS');

    // Stage 2: Synthetic PASS auditResult + mismatched BOM (C8, R9) vs PnP (C1, J1) -> BLOCKED_FAIL(1), zero ZIP
    const mismatchedBomPath = path.join(tmp, 'mismatched-other-bom.csv');
    await writeFile(
      mismatchedBomPath,
      [
        'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
        '1,C8,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
        '1,R9,10k,10k,R0603,RC0603FR-0710KL,C25804',
      ].join('\n'),
      'utf8',
    );
    const stage2OutZip = path.join(tmp, 'stage2-blocked-other.zip');
    const stage2Res = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: stage2OutZip,
      profile: 'strict',
      auditResult: okAudit.summary,
      gerberZipPath: okAudit.report.artifacts.gerberPath,
      bomCsvPath: mismatchedBomPath,
      pnpCsvPath: okAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(stage2Res.allowed, false, 'Stage 2 must block mismatched BOM even with PASS auditResult');
    assert.equal(stage2Res.status, 'BLOCKED_FAIL');
    assert.equal(stage2Res.exitCode, 1);
    assert.equal(stage2Res.outZipPath, null);
    assert.equal(await fileExists(stage2OutZip), false, 'Stage 2 must write zero ZIP on BLOCKED_FAIL');
    assert.ok(
      stage2Res.blockingReasons.some((r) => r.includes('C1, J1')),
      `Stage 2 blockingReasons must cite uncovered C1, J1; got: ${JSON.stringify(stage2Res.blockingReasons)}`,
    );

    // Stage 2 duplicate conflict (J1, J1, C1) with synthetic PASS auditResult -> BLOCKED_FAIL(1), zero ZIP
    const dupBomPath = path.join(tmp, 'duplicate-covered-bom.csv');
    await writeFile(
      dupBomPath,
      [
        'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
        '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
        '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
      ].join('\n'),
      'utf8',
    );
    const stage2DupZip = path.join(tmp, 'stage2-blocked-dup.zip');
    const stage2DupRes = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: stage2DupZip,
      profile: 'strict',
      auditResult: okAudit.summary,
      gerberZipPath: okAudit.report.artifacts.gerberPath,
      bomCsvPath: dupBomPath,
      pnpCsvPath: okAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(stage2DupRes.allowed, false);
    assert.equal(stage2DupRes.status, 'BLOCKED_FAIL');
    assert.equal(stage2DupRes.exitCode, 1);
    assert.equal(await fileExists(stage2DupZip), false);
    assert.ok(
      stage2DupRes.blockingReasons.some((r) => /Duplicate/i.test(r) && r.includes('J1')),
      `Stage 2 duplicate blockingReasons must cite J1; got: ${JSON.stringify(stage2DupRes.blockingReasons)}`,
    );

    // Stage 3: Build valid ZIP, tamper jlcpcb-bom.csv + re-hash manifest validly -> verifyPcbaPackZip rejects every tampered pack
    const okZipPath = path.join(tmp, 'valid-ok.zip');
    const okPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: okZipPath,
      profile: 'strict',
      includePcb: true,
      driver: okDriver,
    });
    assert.equal(okPack.allowed, true);
    assert.equal((await verifyPcbaPackZip(okZipPath)).valid, true);

    const validZipBuf = await readFile(okZipPath);
    const JLC_HDR = 'Comment,Designator,Footprint,LCSC Part #';
    const tamperedCases: Array<{
      name: string;
      csv: string;
      lineCount: number;
      expectedPatterns: RegExp[];
    }> = [
      {
        name: 'sameCount',
        csv: [
          JLC_HDR,
          '100nF 25V X7R,C8,C0603,C14663',
          'USB-C,J1,USB-C_SMD,C165948',
        ].join('\n') + '\n',
        lineCount: 2,
        expectedPatterns: [/missing from mountable BOM: C1\b/i],
      },
      {
        name: 'other',
        csv: [
          JLC_HDR,
          '100nF 25V X7R,C8,C0603,C14663',
          '10k,R9,R0603,C25804',
        ].join('\n') + '\n',
        lineCount: 2,
        expectedPatterns: [/missing from mountable BOM: C1, J1\b/i],
      },
      {
        name: 'missC',
        csv: [
          JLC_HDR,
          'USB-C,J1,USB-C_SMD,C165948',
        ].join('\n') + '\n',
        lineCount: 1,
        expectedPatterns: [/missing from mountable BOM: C1\b/i],
      },
      {
        name: 'duplicate',
        csv: [
          JLC_HDR,
          'USB-C,J1,USB-C_SMD,C165948',
          'USB-C,J1,USB-C_SMD,C165948',
        ].join('\n') + '\n',
        lineCount: 2,
        expectedPatterns: [
          /missing from mountable BOM: C1\b/i,
          /Duplicate\/conflicting BOM designator\(s\): J1\b/i,
        ],
      },
      {
        name: 'duplicateCovered',
        csv: [
          JLC_HDR,
          '100nF 25V X7R,C1,C0603,C14663',
          'USB-C,J1,USB-C_SMD,C165948',
          'USB-C,J1,USB-C_SMD,C165948',
        ].join('\n') + '\n',
        lineCount: 3,
        expectedPatterns: [/Duplicate\/conflicting BOM designator\(s\): J1\b/i],
      },
    ];

    for (const tc of tamperedCases) {
      const tamperedPath = path.join(tmp, `tampered-${tc.name}.zip`);
      await writeFile(tamperedPath, rezipWithTamperedBom(validZipBuf, tc.csv, tc.lineCount));
      const ver = await verifyPcbaPackZip(tamperedPath);
      assert.equal(ver.valid, false, `[Stage3:${tc.name}] verifyPcbaPackZip must return valid=false`);
      assert.ok(
        ver.verifiedFiles.includes('jlcpcb-bom.csv'),
        `[Stage3:${tc.name}] SHA-256 integrity of jlcpcb-bom.csv should pass so rejection proves Stage 3 coverage check`,
      );
      for (const re of tc.expectedPatterns) {
        assert.ok(
          ver.errors.some((e) => re.test(e)),
          `[Stage3:${tc.name}] expected error matching ${re}, got: ${JSON.stringify(ver.errors)}`,
        );
      }
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. R6-02: Studio workspace sync, routes-watch & routes-workspaces clear stale waveformSvgUrl and mirrored SVG when waveformAvailable=false
// ---------------------------------------------------------------------------
test('R6-02: Studio workspace sync, routes-watch & routes-workspaces clear stale waveformSvgUrl and mirrored SVG when waveformAvailable=false', async () => {
  const det = await detectNgspice();
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r6-02-studio6-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const fsPromisesMod = fsPromises as unknown as { rm: typeof fsPromises.rm };
  const origRm = fsPromisesMod.rm;
  const origRunDeck = NgspiceCliDriver.prototype.runDeck;
  let studioHandle: Awaited<ReturnType<typeof startStudioServer>> | null = null;

  try {
    const projectDir = path.join(tmp, 'ws-projects', 'R602LdoBoard');
    const ldoEprj3 = await createMinimalProject(projectDir, 'R602LdoBoard', buildLdoBoardEpcb2());
    const runsDir = path.join(tmp, 'studio-runs');
    const ldoDriver = makeMockDriver(makeLdoProbePayload());
    const noWaveBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
    ].join('\n');
    const noWaveDriver = makeMockDriver(makeConnectorProbePayload({ bomCsvText: noWaveBom, includePng: true }));

    let activeDriver: EdaDriverPort = ldoDriver;
    const delegatingDriver: EdaDriverPort = {
      executable: '/mock/lceda-pro',
      formatValidate: (...args) => activeDriver.formatValidate(...args),
      listSessions: (...args) => activeDriver.listSessions(...args),
      invokeCode: (...args) => activeDriver.invokeCode(...args),
      withHeadlessSession: (...args) => activeDriver.withHeadlessSession(...args),
    };

    const setLdoTimeout = (enabled: boolean): void => {
      if (enabled && det.available) {
        NgspiceCliDriver.prototype.runDeck = async function patchedRunDeck(cirText: string, timeoutMs?: number) {
          if (cirText.includes('LDO_REG')) {
            return { ok: false, engine: 'ngspice', stderr: 'timeout', stdout: '', durationMs: 10000 };
          }
          return origRunDeck.call(this, cirText, timeoutMs);
        };
      } else {
        NgspiceCliDriver.prototype.runDeck = origRunDeck;
      }
      activeDriver = enabled && !det.available ? noWaveDriver : ldoDriver;
    };

    const syncResult = async (verifyRes: Awaited<ReturnType<typeof verifyBoardUnified>>) =>
      syncVerifyBoardToStudioWorkspace(runsDir, {
        boardName: verifyRes.boardName,
        projectPath: ldoEprj3,
        expectedBom: verifyRes.expectedBom,
        designAuditDetail: verifyRes.designAuditDetail,
      });

    // Step 1: success -> waveformSvgUrl defined, mirrored waveform.svg exists, waveformAvailable === true
    setLdoTimeout(false);
    const outSuccess = path.join(tmp, 'vb-success');
    const resSuccess = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: outSuccess,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    const synced1 = await syncResult(resSuccess);
    const wsId = synced1.workspaceId;
    const mirroredWavePath = path.join(runsDir, 'studio-workspaces', 'artifacts', wsId, 'waveform.svg');
    const mirroredCertPath = path.join(runsDir, 'studio-workspaces', 'artifacts', wsId, 'audit-certificate.html');

    const ws1 = await loadWorkspace(runsDir, wsId);
    assert.ok(ws1, '[success] expected synced workspace');
    assert.ok(ws1.truth.waveformSvgUrl, '[success] ws.truth.waveformSvgUrl must be defined');
    assert.equal(await fileExists(mirroredWavePath), true, '[success] mirrored waveform.svg must exist');
    assert.equal(ws1.latestAudit?.waveformAvailable, true, '[success] ws.latestAudit.waveformAvailable must be true');

    // Step 2: timeoutFresh in NEW outDir -> clears waveformSvgUrl, deletes mirrored waveform.svg, mirrors ngspice-error cert
    setLdoTimeout(true);
    const resTimeoutFresh = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: path.join(tmp, 'vb-timeout-fresh'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    await syncResult(resTimeoutFresh);
    const wsTimeout1 = await loadWorkspace(runsDir, wsId);
    assert.ok(wsTimeout1);
    assert.equal(wsTimeout1.truth.waveformSvgUrl, undefined, '[timeoutFresh] waveformSvgUrl must be cleared');
    assert.equal(await fileExists(mirroredWavePath), false, '[timeoutFresh] mirrored waveform.svg must be deleted');
    assert.equal(wsTimeout1.latestAudit?.waveformAvailable, false, '[timeoutFresh] waveformAvailable must be false');
    if (det.available) {
      assert.equal(wsTimeout1.latestAudit?.autoSimInfraError, true, '[timeoutFresh] autoSimInfraError must be true');
      const cert1 = await readFile(mirroredCertPath, 'utf8');
      assert.ok(cert1.includes('SPICE 辅助波形仿真异常'), '[timeoutFresh] mirrored cert must contain SPICE 辅助波形仿真异常');
    }

    // Step 3: timeoutAgain in ANOTHER NEW outDir -> remains cleared with deleted mirrored waveform.svg
    const resTimeoutAgain = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: path.join(tmp, 'vb-timeout-again'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    await syncResult(resTimeoutAgain);
    const wsTimeout2 = await loadWorkspace(runsDir, wsId);
    assert.ok(wsTimeout2);
    assert.equal(wsTimeout2.truth.waveformSvgUrl, undefined, '[timeoutAgain] waveformSvgUrl must remain undefined');
    assert.equal(await fileExists(mirroredWavePath), false, '[timeoutAgain] mirrored waveform.svg must remain deleted');
    assert.equal(wsTimeout2.latestAudit?.waveformAvailable, false, '[timeoutAgain] waveformAvailable must be false');
    if (det.available) {
      assert.equal(wsTimeout2.latestAudit?.autoSimInfraError, true, '[timeoutAgain] autoSimInfraError must be true');
      const cert2 = await readFile(mirroredCertPath, 'utf8');
      assert.ok(cert2.includes('SPICE 辅助波形仿真异常'), '[timeoutAgain] mirrored cert must contain SPICE 辅助波形仿真异常');
    }

    // Step 4: retrySuccess -> restores waveformSvgUrl and mirrored waveform.svg
    setLdoTimeout(false);
    const outRetrySuccess = path.join(tmp, 'vb-retry-success');
    const resRetrySuccess = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: outRetrySuccess,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    await syncResult(resRetrySuccess);
    const wsRestored = await loadWorkspace(runsDir, wsId);
    assert.ok(wsRestored);
    assert.ok(wsRestored.truth.waveformSvgUrl, '[retrySuccess] waveformSvgUrl must be restored');
    assert.equal(await fileExists(mirroredWavePath), true, '[retrySuccess] mirrored waveform.svg must be restored');
    assert.equal(wsRestored.latestAudit?.waveformAvailable, true, '[retrySuccess] waveformAvailable must be true');

    // Step 5: denied (rm EACCES mock via syncBuiltinESMExports) on reused outDir -> clears waveformSvgUrl + sanitized warning, zero tmp path leak
    setLdoTimeout(true);
    let rmDenyHits = 0;
    fsPromisesMod.rm = (async (targetPath: Parameters<typeof fsPromises.rm>[0], options?: Parameters<typeof fsPromises.rm>[1]) => {
      if (path.basename(String(targetPath)) === 'waveform.svg') {
        rmDenyHits += 1;
        throw Object.assign(
          new Error(`EACCES: permission denied, unlink '${String(targetPath)}'`),
          { code: 'EACCES' },
        );
      }
      return origRm(targetPath, options);
    }) as typeof fsPromises.rm;
    syncBuiltinESMExports();

    const resDenied = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: outRetrySuccess,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    await syncResult(resDenied);

    fsPromisesMod.rm = origRm;
    syncBuiltinESMExports();

    assert.ok(rmDenyHits >= 1, '[denied] expected mocked fs/promises.rm EACCES rejection');
    const wsDenied = await loadWorkspace(runsDir, wsId);
    assert.ok(wsDenied);
    assert.equal(wsDenied.truth.waveformSvgUrl, undefined, '[denied] waveformSvgUrl must be undefined');
    assert.equal(wsDenied.latestAudit?.waveformAvailable, false, '[denied] waveformAvailable must be false');
    if (det.available) {
      assert.equal(wsDenied.latestAudit?.autoSimInfraError, true, '[denied] autoSimInfraError must be true');
    }
    const cleanupWarn = wsDenied.latestAudit?.autoSimCleanupWarning ?? '';
    assert.ok(
      cleanupWarn.includes('artifacts/waveform.svg') && cleanupWarn.includes('EACCES'),
      `[denied] expected sanitized autoSimCleanupWarning (artifacts/waveform.svg + EACCES), got: ${cleanupWarn}`,
    );
    const tmpBase = path.basename(tmp);
    const latestAuditRaw = JSON.stringify(wsDenied.latestAudit);
    const deniedSummaryRaw = await readFile(path.join(outRetrySuccess, 'design-audit', 'audit-summary.json'), 'utf8');
    const deniedCertRaw = await readFile(mirroredCertPath, 'utf8');
    if (det.available) {
      assert.ok(deniedCertRaw.includes('SPICE 辅助波形仿真异常'), '[denied] mirrored cert must contain SPICE 辅助波形仿真异常');
    }
    assert.equal(cleanupWarn.includes(tmp), false, `[denied] host tmp path leaked in warning: ${cleanupWarn}`);
    assert.equal(cleanupWarn.includes(tmpBase), false, `[denied] host tmp basename leaked in warning: ${cleanupWarn}`);
    assert.equal(latestAuditRaw.includes(tmp), false, '[denied] host tmp path leaked in ws.latestAudit');
    assert.equal(latestAuditRaw.includes(tmpBase), false, '[denied] host tmp basename leaked in ws.latestAudit');
    assert.equal(deniedSummaryRaw.includes(tmp), false, '[denied] host tmp path leaked in audit-summary.json');
    assert.equal(deniedSummaryRaw.includes(tmpBase), false, '[denied] host tmp basename leaked in audit-summary.json');
    assert.equal(deniedCertRaw.includes(tmp), false, '[denied] host tmp path leaked in mirrored certificate');
    assert.equal(deniedCertRaw.includes(tmpBase), false, '[denied] host tmp basename leaked in mirrored certificate');

    // Step 6: Restore success + verify legacy caller (without waveformAvailable / autoSimInfraError) preserves existing truth.waveformSvgUrl
    setLdoTimeout(false);
    const resForLegacy = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: path.join(tmp, 'vb-for-legacy'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: delegatingDriver,
    });
    await syncResult(resForLegacy);
    const wsPreLegacy = await loadWorkspace(runsDir, wsId);
    assert.ok(wsPreLegacy?.truth.waveformSvgUrl, '[pre-legacy] expected waveformSvgUrl defined');
    const savedWaveUrl = wsPreLegacy.truth.waveformSvgUrl;

    await syncVerifyBoardToStudioWorkspace(runsDir, {
      boardName: resForLegacy.boardName,
      projectPath: ldoEprj3,
      expectedBom: resForLegacy.expectedBom,
      designAuditDetail: {
        resolvedProjectPath: ldoEprj3,
        verdict: 'PASS',
        score: 100,
        componentCount: 4,
        netCount: 4,
        ledgerVerified: true,
        failingLayers: [],
        layers: [],
      },
    });
    const wsPostLegacy = await loadWorkspace(runsDir, wsId);
    assert.equal(wsPostLegacy?.truth.waveformSvgUrl, savedWaveUrl, '[legacy] must preserve existing truth.waveformSvgUrl');
    assert.equal(await fileExists(mirroredWavePath), true, '[legacy] must preserve mirrored waveform.svg');

    // Step 7: Studio HTTP routes-workspaces.ts (POST /api/workspaces/:id/verify-design) & routes-watch.ts (POST /api/workspaces/:id/watch/start)
    studioHandle = await startStudioServer({
      repoRoot: tmp,
      workspaceDir: path.join(tmp, 'ws-projects'),
      runsDir,
      decisionsStorePath: path.join(tmp, 'decisions.jsonl'),
      port: 0,
      driver: delegatingDriver,
      cliVersionOverride: '4.1.148-mock',
    });

    // 7a. routes-workspaces: verify-design with LDO timeout clears truth.waveformSvgUrl & deletes mirrored waveform.svg
    setLdoTimeout(true);
    const vdTimeoutRes = await fetch(`${studioHandle.url}/api/workspaces/${wsId}/verify-design`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ includePcb: true, verifyLcsc: false, runDecisionCheck: false }),
    });
    assert.equal(vdTimeoutRes.status, 202, '[routes-workspaces] verify-design should return 202');
    const { jobId: vdTimeoutJob } = (await vdTimeoutRes.json()) as { jobId: string };
    const vdTimeoutSse = await (await fetch(`${studioHandle.url}/api/events/${vdTimeoutJob}`)).text();
    assert.ok(vdTimeoutSse.includes('event: done'), '[routes-workspaces] verify-design timeout job must finish');

    const wsAfterVdTimeout = await loadWorkspace(runsDir, wsId);
    assert.equal(wsAfterVdTimeout?.truth.waveformSvgUrl, undefined, '[routes-workspaces] timeout must clear waveformSvgUrl');
    assert.equal(await fileExists(mirroredWavePath), false, '[routes-workspaces] timeout must delete mirrored waveform.svg');
    assert.equal(wsAfterVdTimeout?.latestAudit?.waveformAvailable, false, '[routes-workspaces] waveformAvailable must be false');
    if (det.available) {
      assert.equal(wsAfterVdTimeout?.latestAudit?.autoSimInfraError, true, '[routes-workspaces] autoSimInfraError must be true');
    }
    const vdHttpWs = (await (await fetch(`${studioHandle.url}/api/workspaces/${wsId}`)).json()) as {
      workspace: { truth: { waveformSvgUrl?: string }; latestAudit?: { waveformAvailable?: boolean } };
    };
    assert.equal(vdHttpWs.workspace.truth.waveformSvgUrl, undefined, '[routes-workspaces:HTTP] waveformSvgUrl must be undefined');
    assert.equal(vdHttpWs.workspace.latestAudit?.waveformAvailable, false, '[routes-workspaces:HTTP] waveformAvailable must be false');

    // 7b. routes-workspaces: verify-design recovery restores waveformSvgUrl
    setLdoTimeout(false);
    const vdOkRes = await fetch(`${studioHandle.url}/api/workspaces/${wsId}/verify-design`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ includePcb: true, verifyLcsc: false, runDecisionCheck: false }),
    });
    assert.equal(vdOkRes.status, 202);
    const { jobId: vdOkJob } = (await vdOkRes.json()) as { jobId: string };
    const vdOkSse = await (await fetch(`${studioHandle.url}/api/events/${vdOkJob}`)).text();
    assert.ok(vdOkSse.includes('event: done'));
    const wsAfterVdOk = await loadWorkspace(runsDir, wsId);
    assert.ok(wsAfterVdOk?.truth.waveformSvgUrl, '[routes-workspaces] recovery must restore waveformSvgUrl');
    assert.equal(wsAfterVdOk?.latestAudit?.waveformAvailable, true);

    // 7c. routes-watch: re-seed mirrored waveform.svg via sync, then watch/start under LDO timeout clears waveformSvgUrl & deletes mirrored SVG
    await syncResult(resForLegacy);
    assert.equal(await fileExists(mirroredWavePath), true, '[routes-watch:pre] mirrored waveform.svg exists');

    setLdoTimeout(true);
    const watchStartRes = await fetch(`${studioHandle.url}/api/workspaces/${wsId}/watch/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ includePcb: true, verifyLcsc: false, runInitialCheck: true }),
    });
    assert.equal(watchStartRes.status, 200, '[routes-watch] watch/start should return 200');
    const watchStopRes = await fetch(`${studioHandle.url}/api/watch/stop`, { method: 'POST' });
    assert.equal(watchStopRes.status, 200, '[routes-watch] watch/stop should return 200');

    const wsAfterWatchTimeout = await loadWorkspace(runsDir, wsId);
    assert.equal(wsAfterWatchTimeout?.truth.waveformSvgUrl, undefined, '[routes-watch] timeout must clear waveformSvgUrl');
    assert.equal(await fileExists(mirroredWavePath), false, '[routes-watch] timeout must delete mirrored waveform.svg');
    assert.equal(wsAfterWatchTimeout?.latestAudit?.waveformAvailable, false, '[routes-watch] waveformAvailable must be false');
    if (det.available) {
      assert.equal(wsAfterWatchTimeout?.latestAudit?.autoSimInfraError, true, '[routes-watch] autoSimInfraError must be true');
    }
    const watchHttpWs = (await (await fetch(`${studioHandle.url}/api/workspaces/${wsId}`)).json()) as {
      workspace: { truth: { waveformSvgUrl?: string }; latestAudit?: { waveformAvailable?: boolean } };
    };
    assert.equal(watchHttpWs.workspace.truth.waveformSvgUrl, undefined, '[routes-watch:HTTP] waveformSvgUrl must be undefined');
    assert.equal(watchHttpWs.workspace.latestAudit?.waveformAvailable, false, '[routes-watch:HTTP] waveformAvailable must be false');
  } finally {
    if (studioHandle) {
      await fetch(`${studioHandle.url}/api/watch/stop`, { method: 'POST' }).catch(() => {});
      await studioHandle.close();
    }
    fsPromisesMod.rm = origRm;
    syncBuiltinESMExports();
    NgspiceCliDriver.prototype.runDeck = origRunDeck;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
