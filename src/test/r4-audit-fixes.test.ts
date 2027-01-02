import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { solveNetEffectiveDcResistanceOhm } from '../core/pcb-copper-graph.js';
import type { CopperSegmentMm, PcbCopperPour, WorldPadMm } from '../core/pcb-geometry-deep.js';
import type { ParsedPcbGeometry, PcbNetRoutingStats } from '../core/pcb-layout-quality.js';
import {
  evaluatePostRoutePowerDrop,
  traceGroundReturnPath,
} from '../core/post-layout-parasitics.js';
import type { EdaDriverPort, TaskSpec } from '../core/types.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack } from '../runners/pcba-packager.js';
import { auditProject, derivePhysicalGate, type AuditSummaryRecord } from '../runners/project-auditor.js';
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

/** Clean 2-component connector board (J1 + C1, 100 mil spacing -> PASS mechanical fit & GND return path). */
function buildCleanBoardEpcb2(): string {
  const c1x = 1100;
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-r4"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-r4"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-r4"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-r4"}|',
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":${c1x - 19.685},"endY":1000}|`,
    `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":1,"width":24,"startX":1019.685,"startY":1000,"endX":${c1x + 19.685},"endY":1000}|`,
  ].join('\n') + '\n';
}

/**
 * Builds a two-segment Schottky power chain PCB:
 *   J1 (x=500) --VBUS_5V (4950 mil = 125.73 mm, wPreMil)--> D1 (x=5450)
 *              --VIN_5V  (4950 mil = 125.73 mm, wPostMil)--> U1 (x=10400) -> C2 (x=11000)
 *   Shared GND return: x=500..10500 (10000 mil = 254 mm, 100 mil wide on L2)
 */
function buildSeriesSchottkyEpcb2(wPreMil: number, wPostMil: number, includeExtraU2 = false): string {
  const lines = [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-s2"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-d1-s2"}|',
    '{"type":"META","id":"META"}||{"title":"SMA"}|',
    '{"type":"PAD","id":"pd"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1-s2"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-223"}|',
    '{"type":"PAD","id":"pu"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c2-s2"}|',
    '{"type":"META","id":"META"}||{"title":"C0805"}|',
    '{"type":"PAD","id":"pc"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    ...(includeExtraU2
      ? [
          '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u2-s2"}|',
          '{"type":"META","id":"META"}||{"title":"SOT-23-5"}|',
          '{"type":"PAD","id":"pu2"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
        ]
      : []),
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,12000,0,12000,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-s2"}|',
    '{"type":"COMPONENT","id":"cmp_d1"}||{"x":5450,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_d1_d"}||{"parentId":"cmp_d1","key":"Designator","value":"D1"}|',
    '{"type":"ATTR","id":"a_d1_f"}||{"parentId":"cmp_d1","key":"Footprint","value":"fp-d1-s2"}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":10400,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1-s2"}|',
    '{"type":"COMPONENT","id":"cmp_c2"}||{"x":11000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c2_d"}||{"parentId":"cmp_c2","key":"Designator","value":"C2"}|',
    '{"type":"ATTR","id":"a_c2_f"}||{"parentId":"cmp_c2","key":"Footprint","value":"fp-c2-s2"}|',
    ...(includeExtraU2
      ? [
          '{"type":"COMPONENT","id":"cmp_u2"}||{"x":10400,"y":1400,"layerId":1,"angle":0}|',
          '{"type":"ATTR","id":"a_u2_d"}||{"parentId":"cmp_u2","key":"Designator","value":"U2"}|',
          '{"type":"ATTR","id":"a_u2_f"}||{"parentId":"cmp_u2","key":"Footprint","value":"fp-u2-s2"}|',
        ]
      : []),
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":${wPreMil},"startX":500,"startY":1000,"endX":5450,"endY":1000}|`,
    `{"type":"LINE","id":"l_vin"}||{"netName":"VIN_5V","layerId":1,"width":${wPostMil},"startX":5450,"startY":1000,"endX":10400,"endY":1000}|`,
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":100,"startX":500,"startY":1000,"endX":10500,"endY":1000}|',
    '{"type":"LINE","id":"l_vdd"}||{"netName":"VDD_3V3","layerId":1,"width":40,"startX":10400,"startY":1000,"endX":11000,"endY":1000}|',
  ];
  return `${lines.join('\n')}\n`;
}

type BomCaseKind = 'bom-ok' | 'bom-null' | 'bom-empty' | 'bom-export-error';

function makeCleanProbePayload(opts: {
  includePng: boolean;
  bomKind: BomCaseKind;
  includePcbPayload?: boolean;
  pcbDrcInfraError?: string;
}) {
  const gerberBuf = makeCleanGerberZipBuf();
  const netlistObj = {
    version: '2.0.0',
    projectId: 'r4-clean-board',
    components: {
      j1: {
        props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
        pinInfoMap: {
          '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
          '2': { number: '2', name: 'GND', net: 'GND' },
        },
      },
      c1: {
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
    },
  };
  const validBomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
  ].join('\n');
  const bomCsvText =
    opts.bomKind === 'bom-ok'
      ? validBomText
      : opts.bomKind === 'bom-empty'
        ? 'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part\n'
        : null;
  const exportErrors: Record<string, string> =
    opts.bomKind === 'bom-export-error' ? { bom: 'Error: BOM export failed in headless probe' } : {};
  const pnpText = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
    'C1,C0603,27.94mm,25.4mm,T,0,100nF',
  ].join('\n');

  const pcbExportErrors: Record<string, string> = opts.pcbDrcInfraError ? { drc: opts.pcbDrcInfraError } : {};
  return {
    projectUuid: 'r4-clean-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify(netlistObj),
    bomCsvText,
    ...(opts.includePng ? { pngBase64: TINY_PNG_B64 } : {}),
    ...(opts.includePcbPayload !== false
      ? {
          pcb: {
            pcbUuid: 'pcb-r4-clean',
            pcbName: 'PCB1',
            componentDesignators: ['J1', 'C1'],
            ratlineCount: 0,
            drcPassed: !opts.pcbDrcInfraError,
            drcCategories: [],
            gerberBase64: gerberBuf.toString('base64'),
            gerberBytes: gerberBuf.byteLength,
            pickAndPlaceCsv: pnpText,
            pickAndPlaceBase64: Buffer.from(pnpText, 'utf8').toString('base64'),
            pickAndPlaceBytes: Buffer.byteLength(pnpText, 'utf8'),
            exportErrors: pcbExportErrors,
          },
        }
      : {}),
    exportErrors,
  };
}

function makeSeriesSchottkyProbePayload(includeExtraU2 = false) {
  const gerberBuf = makeCleanGerberZipBuf();
  const components: Record<string, unknown> = {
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
  if (includeExtraU2) {
    components.u2 = {
      props: { Designator: 'U2', Value: 'AUX_LOAD_IC', FootprintName: 'SOT-23-5', 'Supplier Part': 'C11111' },
      pinInfoMap: {
        '1': { number: '1', name: 'VIN', net: 'VIN_5V' },
        '2': { number: '2', name: 'GND', net: 'GND' },
      },
    };
  }
  const bomLines = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,D1,SS34,SS34,SMA,SS34,C8678',
    '1,U1,AMS1117-3.3,AMS1117-3.3,SOT-223,AMS1117-3.3,C6186',
    '1,C2,10uF 25V,10uF 25V,C0805,CL21A106KAFN3NE,C15850',
    ...(includeExtraU2 ? ['1,U2,AUX_LOAD_IC,AUX_LOAD_IC,SOT-23-5,AUX_LOAD_IC,C11111'] : []),
  ];
  const pnpLines = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'J1,USB-C_SMD,12.7mm,25.4mm,T,0,USB-C',
    'D1,SMA,20.0mm,25.4mm,T,0,SS34',
    'U1,SOT-223,25.4mm,25.4mm,T,0,AMS1117-3.3',
    'C2,C0805,35.0mm,25.4mm,T,0,10uF',
    ...(includeExtraU2 ? ['U2,SOT-23-5,30.0mm,30.0mm,T,0,AUX_LOAD_IC'] : []),
  ];
  const pnpText = pnpLines.join('\n');
  return {
    projectUuid: 'r4-series2-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: includeExtraU2 ? 5 : 4, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({ version: '2.0.0', projectId: 'r4-series2', components }),
    bomCsvText: bomLines.join('\n'),
    pngBase64: TINY_PNG_B64,
    pcb: {
      pcbUuid: 'pcb-r4-series2',
      pcbName: 'PCB1',
      componentDesignators: includeExtraU2 ? ['J1', 'D1', 'U1', 'C2', 'U2'] : ['J1', 'D1', 'U1', 'C2'],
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
      await hooks?.onOpen?.('r4-sid');
      try {
        return await fn('r4-sid');
      } finally {
        await hooks?.onClose?.('r4-sid', true);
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
      'echo {"ok":true,"value":{"sessionId":"r4-cli-sid"}}',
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
  open) echo '{"ok":true,"value":{"sessionId":"r4-cli-sid"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  *) echo '{"ok":true,"value":[]}' ;;
esac
`;
}

function makeSyntheticPcb(opts: {
  segments?: CopperSegmentMm[];
  pours?: PcbCopperPour[];
  worldPads?: WorldPadMm[];
}): ParsedPcbGeometry {
  const segments = opts.segments ?? [];
  const pours = opts.pours ?? [];
  const worldPads = opts.worldPads ?? [];
  const tracksByNet: Record<string, PcbNetRoutingStats> = {};
  for (const s of segments) {
    const len = Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm);
    const cur = tracksByNet[s.netName] ?? {
      netName: s.netName,
      segmentCount: 0,
      minWidthMm: Infinity,
      maxWidthMm: 0,
      totalLengthMm: 0,
      layersUsed: [],
      viaCount: 0,
      minViaHoleMm: null,
    };
    cur.segmentCount += 1;
    cur.minWidthMm = Math.min(cur.minWidthMm, s.widthMm);
    cur.maxWidthMm = Math.max(cur.maxWidthMm, s.widthMm);
    cur.totalLengthMm = Number((cur.totalLengthMm + len).toFixed(3));
    if (!cur.layersUsed.includes(s.layerId)) cur.layersUsed.push(s.layerId);
    tracksByNet[s.netName] = cur;
  }
  return {
    components: [],
    componentsByDesignator: {},
    tracksByNet,
    totalTrackSegments: segments.length,
    totalVias: 0,
    globalMinTrackWidthMm: segments.length > 0 ? Math.min(...segments.map((s) => s.widthMm)) : null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 300, heightMm: 250 },
    deep: {
      segments,
      arcs: [],
      pours,
      worldPads,
      componentBodies: [],
      silkLabels: [],
    },
  };
}

function makePad(designator: string, padNum: string, layerId: number, cx: number, cy: number, half = 0.4): WorldPadMm {
  return {
    designator,
    padNum,
    layerId,
    box: { minX: cx - half, minY: cy - half, maxX: cx + half, maxY: cy + half },
  };
}

// ---------------------------------------------------------------------------
// 1. R4-01: matrix2 missing/empty/exportError BOM across all entrypoints
// ---------------------------------------------------------------------------
test('R4-01: missing/empty/exportError BOM fails closed across all 6 includePcb combinations, keeps schematic-only PASS, and yields to infra ERROR (exit 2)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r4-01-matrix2-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(path.join(tmp, 'board-r401'), 'R401Board', buildCleanBoardEpcb2());
    const fakeRepoRoot = path.join(tmp, 'cli-repo');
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

    const bomKinds: Array<Exclude<BomCaseKind, 'bom-ok'>> = ['bom-null', 'bom-empty', 'bom-export-error'];

    // 1. All 6 combinations of [bom-null, bom-empty, bom-export-error] × [includePng=true, includePng=false] with includePcb=true
    for (const bomKind of bomKinds) {
      for (const includePng of [true, false]) {
        const tag = `${bomKind}-${includePng ? 'png' : 'nopng'}`;
        const payload = makeCleanProbePayload({ includePng, bomKind });
        const driver = makeMockDriver(payload);

        const caseRunRoot = path.join(tmp, 'runs', tag);
        const auditOut = path.join(caseRunRoot, 'audit');

        // 1a. auditProject -> fabGateStatus === 'FAIL', verdict === 'FAIL', FAB_BOM_MISSING recorded
        const audited = await auditProject({
          projectPath: eprj3Path,
          outDir: auditOut,
          includePcb: true,
          profile: 'strict',
          driver,
        });
        assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${tag}] expected fabGateStatus=FAIL`);
        assert.equal(audited.summary.verdict, 'FAIL', `[${tag}] expected audit verdict=FAIL`);
        assert.ok(
          audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_MISSING' && f.severity === 'error'),
          `[${tag}] expected FAB_BOM_MISSING error finding`,
        );

        // 1b. verifyBoardUnified -> releaseStatus === 'NOT_READY'
        const verified = await verifyBoardUnified({
          projectPath: eprj3Path,
          outDir: path.join(tmp, 'verify', tag),
          includePcb: true,
          verifyLcsc: false,
          profile: 'strict',
          driver,
        });
        assert.equal(verified.releaseStatus, 'NOT_READY', `[${tag}] expected verifyBoardUnified releaseStatus=NOT_READY`);

        // 1c. exportVerifiedPcbaPack -> BLOCKED_FAIL, exitCode === 1, zero ZIP on disk
        const outZip = path.join(tmp, 'packs', `${tag}.zip`);
        const packed = await exportVerifiedPcbaPack({
          projectPath: eprj3Path,
          outZipPath: outZip,
          profile: 'strict',
          includePcb: true,
          driver,
        });
        assert.equal(packed.allowed, false, `[${tag}] pack must be blocked`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${tag}] expected pack status=BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1, `[${tag}] expected pack exitCode=1`);
        assert.equal(packed.outZipPath, null, `[${tag}] expected null outZipPath`);
        assert.equal(await fileExists(outZip), false, `[${tag}] must NOT write ZIP on BLOCKED_FAIL`);

        // 1d. collectClosureFromRunsDir -> failedTrials === 1, passedTrials === 0, inconclusiveTrials === 0
        const closure = await collectClosureFromRunsDir(caseRunRoot);
        assert.equal(closure.metrics.failedTrials, 1, `[${tag}] closure failedTrials`);
        assert.equal(closure.metrics.passedTrials, 0, `[${tag}] closure passedTrials`);
        assert.equal(closure.metrics.inconclusiveTrials, 0, `[${tag}] closure inconclusiveTrials`);
        assert.equal(closure.metrics.errorTrials, 0, `[${tag}] closure errorTrials`);

        // 1e. CLI dispatchCommand -> exit code 1 for BOTH `audit` and `verify-board`
        process.env.EDA_BENCH_CLI = await makeStubCli(tag, payload);
        console.log = () => {};
        const auditExit = await dispatchCommand(
          parseCliArgs([
            'audit',
            '--project',
            eprj3Path,
            '--include-pcb',
            '--profile',
            'strict',
            '--out',
            path.join(tmp, 'cli-audit', tag),
          ]),
          fakeRepoRoot,
        );
        const verifyExit = await dispatchCommand(
          parseCliArgs([
            'verify-board',
            '--project',
            eprj3Path,
            '--include-pcb',
            '--no-verify-lcsc',
            '--profile',
            'strict',
            '--out',
            path.join(tmp, 'cli-verify', tag),
          ]),
          fakeRepoRoot,
        );
        console.log = origLog;
        assert.equal(auditExit, 1, `[${tag}] CLI audit exit code must be 1`);
        assert.equal(verifyExit, 1, `[${tag}] CLI verify-board exit code must be 1`);
      }
    }

    // 2. Schematic-only (includePcb: false) with missing BOM + PNG stays PASS
    for (const bomKind of bomKinds) {
      const schPayload = makeCleanProbePayload({ includePng: true, bomKind, includePcbPayload: false });
      const schAudit = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'sch-only', bomKind),
        includePcb: false,
        profile: 'strict',
        driver: makeMockDriver(schPayload),
      });
      assert.equal(schAudit.summary.verdict, 'PASS', `[sch-only:${bomKind}] expected verdict=PASS`);
      assert.notEqual(schAudit.summary.fabGateStatus, 'FAIL', `[sch-only:${bomKind}] must not FAIL fabGate without includePcb`);
      assert.equal(
        schAudit.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_MISSING') ?? false,
        false,
        `[sch-only:${bomKind}] must not emit FAB_BOM_MISSING`,
      );
    }

    // 3. Existing infra error (L3 PCB DRC bridge error) still dominates missing BOM -> ERROR / INFRA_ERROR / exit 2
    const errPayload = makeCleanProbePayload({
      includePng: true,
      bomKind: 'bom-null',
      pcbDrcInfraError: 'Error: BRIDGE_DISCONNECTED',
    });
    const errDriver = makeMockDriver(errPayload);
    const errRunRoot = path.join(tmp, 'runs', 'infra-dominates');
    const errAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(errRunRoot, 'audit'),
      includePcb: true,
      profile: 'strict',
      driver: errDriver,
    });
    assert.equal(errAudit.summary.fabGateStatus, 'FAIL');
    assert.equal(errAudit.summary.verdict, 'ERROR', 'Infra ERROR must dominate fabGate FAIL');

    const errVerify = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'verify', 'infra-dominates'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: errDriver,
    });
    assert.equal(errVerify.releaseStatus, 'INFRA_ERROR');

    const errZip = path.join(tmp, 'packs', 'infra-dominates.zip');
    const errPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: errZip,
      profile: 'strict',
      includePcb: true,
      driver: errDriver,
    });
    assert.equal(errPack.allowed, false);
    assert.equal(errPack.status, 'BLOCKED_ERROR');
    assert.equal(errPack.exitCode, 2);
    assert.equal(await fileExists(errZip), false);

    const errClosure = await collectClosureFromRunsDir(errRunRoot);
    assert.equal(errClosure.metrics.errorTrials, 1);
    assert.equal(errClosure.metrics.failedTrials, 0);

    process.env.EDA_BENCH_CLI = await makeStubCli('infra-dominates', errPayload);
    console.log = () => {};
    const errAuditExit = await dispatchCommand(
      parseCliArgs([
        'audit',
        '--project',
        eprj3Path,
        '--include-pcb',
        '--profile',
        'strict',
        '--out',
        path.join(tmp, 'cli-audit', 'infra-dominates'),
      ]),
      fakeRepoRoot,
    );
    const errVerifyExit = await dispatchCommand(
      parseCliArgs([
        'verify-board',
        '--project',
        eprj3Path,
        '--include-pcb',
        '--no-verify-lcsc',
        '--profile',
        'strict',
        '--out',
        path.join(tmp, 'cli-verify', 'infra-dominates'),
      ]),
      fakeRepoRoot,
    );
    console.log = origLog;
    assert.equal(errAuditExit, 2, 'CLI audit must return exit 2 when infra ERROR dominates');
    assert.equal(errVerifyExit, 2, 'CLI verify-board must return exit 2 when infra ERROR dominates');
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
// 2. R4-02: series2 two-segment Schottky power chain in judgeProject with live ngspice
// ---------------------------------------------------------------------------
test('R4-02: two-segment Schottky power chain (VBUS_5V -> D1 -> VIN_5V -> U1) injects both R_pcb_trace & R_pcb_post_diode into live NGspice, counts GND once, and notes branched postNet', async (t) => {
  const det = await detectNgspice();
  if (!det.available) {
    t.skip('ngspice binary not installed on host');
    return;
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r4-02-series2-'));
  try {
    const makeTask = (extraReq: string[] = []): TaskSpec => ({
      id: 'R4-02-SERIES2-SCHOTTKY-LDO',
      title: 'Two-segment Schottky + LDO post-layout parasitic verification',
      category: 'T10_INDUSTRIAL_SI_PI_EMC',
      difficulty: 'hard',
      fixtureName: 'synthetic-series2',
      eprj3Filename: 'Series2Board.eprj3',
      prompt: 'Check 5V -> SS34 -> VIN_5V -> AMS1117-3.3 regulation with split pre/post copper parasitics.',
      assertions: {
        requiredDesignators: ['J1', 'D1', 'U1', 'C2', ...extraReq],
        connections: [],
        noShorts: [],
        bomConstraints: [],
        physicsSim: {
          groundNet: 'GND',
          activePowerChecks: [
            {
              id: 'rail',
              description: 'J1 -> VBUS_5V -> D1(SS34) -> VIN_5V -> U1(AMS1117-3.3) @ 1A',
              vinVolts: 5.0,
              vinRippleVpp: 0,
              schottkyDesignator: 'D1',
              ldoDesignator: 'U1',
              voutTargetVolts: 3.3,
              dropoutVolts: 1.1,
              outputCapDesignator: 'C2',
              loadCurrentMa: 1000,
              loadStepMa: 0,
              minVoutVolts: 3.15,
              maxRippleMv: 140,
              maxJunctionTempC: 150,
            },
          ],
        },
      },
    });

    const driver = makeMockDriver(makeSeriesSchottkyProbePayload(false));
    const widthPairs: Array<{ wPre: number; wPost: number; expectVerdict: 'PASS' | 'FAIL' }> = [
      { wPre: 8, wPost: 8, expectVerdict: 'FAIL' },
      { wPre: 8, wPost: 12, expectVerdict: 'FAIL' },
      { wPre: 12, wPost: 8, expectVerdict: 'FAIL' },
      { wPre: 20, wPost: 20, expectVerdict: 'PASS' },
      { wPre: 50, wPost: 50, expectVerdict: 'PASS' },
    ];

    const resultsByPair = new Map<
      string,
      { rPre: number; rPost: number; rTotal: number; voutV: number }
    >();

    for (const pair of widthPairs) {
      const key = `${pair.wPre}-${pair.wPost}`;
      const eprj3 = await createMinimalProject(
        path.join(tmp, `board-${key}`),
        'Series2Board',
        buildSeriesSchottkyEpcb2(pair.wPre, pair.wPost, false),
      );
      const outDir = path.join(tmp, `judge-${key}`);
      const report = await judgeProject({
        eprj3Path: eprj3,
        outDir,
        task: makeTask(),
        includePcb: true,
        driver,
      });

      assert.equal(
        report.verdict,
        pair.expectVerdict,
        `[${key}] expected verdict=${pair.expectVerdict}, got ${report.verdict} (${JSON.stringify(report.layers)})`,
      );
      const l4 = report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
      assert.ok(l4, `[${key}] missing L4 layer`);
      assert.equal(l4.metrics.parasiticInjected, true);
      assert.ok(
        typeof l4.metrics.simEngine === 'string' && l4.metrics.simEngine.startsWith('ngspice'),
        `[${key}] expected live ngspice engine, got ${String(l4.metrics.simEngine)}`,
      );

      const voutV = Number(l4.metrics.sim_rail_voutV);
      assert.ok(Number.isFinite(voutV) && voutV > 0, `[${key}] invalid voutV=${voutV}`);
      if (pair.expectVerdict === 'FAIL') {
        assert.ok(voutV < 3.15, `[${key}] expected V_out < 3.15V, got ${voutV}V`);
        assert.ok(
          l4.findings.some((f) => f.code === 'SIM_ACTIVE_POWER_VIOLATION'),
          `[${key}] expected SIM_ACTIVE_POWER_VIOLATION`,
        );
      } else {
        assert.ok(voutV >= 3.15, `[${key}] expected V_out >= 3.15V, got ${voutV}V`);
        assert.equal(
          l4.findings.some((f) => f.code === 'SIM_ACTIVE_POWER_VIOLATION'),
          false,
          `[${key}] unexpected SIM_ACTIVE_POWER_VIOLATION`,
        );
      }

      const parCir = await readFile(path.join(outDir, 'artifacts', 'active-rail-parasitic.cir'), 'utf8');
      const preMatch = parCir.match(/^R_pcb_trace vin vin_pcb(?:_mid)? (\d+(?:\.\d+)?)$/m);
      const postMatch = parCir.match(/^R_pcb_post_diode d_prot_k (?:d_prot_k_mid|v_post_d) (\d+(?:\.\d+)?)$/m);
      assert.ok(preMatch, `[${key}] expected R_pcb_trace in active deck:\n${parCir}`);
      assert.ok(postMatch, `[${key}] expected R_pcb_post_diode in active deck:\n${parCir}`);
      const rPre = Number(preMatch[1]);
      const rPost = Number(postMatch[1]);
      const rTotal = Number(l4.metrics.injectedLoopResistanceOhm);
      assert.equal(l4.metrics.sim_rail_preLoopResistanceOhm, rPre);
      assert.equal(l4.metrics.sim_rail_postDiodeResistanceOhm, rPost);
      assert.equal(Number((rPre + rPost).toFixed(6)), rTotal, `[${key}] rPre + rPost must equal totalLoopResistanceOhm`);
      resultsByPair.set(key, { rPre, rPost, rTotal, voutV });
    }

    // Verify shared 254mm 100mil GND (~0.0489 Ohm) is counted ONCE (not twice):
    // [8, 12] and [12, 8] must have identical total loop R, and (rPre[8,12] - rPost[12,8]) === R_gnd (~0.049 Ohm).
    const r8_12 = resultsByPair.get('8-12')!;
    const r12_8 = resultsByPair.get('12-8')!;
    assert.ok(
      Math.abs(r8_12.rTotal - r12_8.rTotal) < 1e-5,
      `Symmetric pairs [8,12] and [12,8] must have identical total R: ${r8_12.rTotal} vs ${r12_8.rTotal}`,
    );
    const inferredGndFrom8 = Number((r8_12.rPre - r12_8.rPost).toFixed(6));
    const inferredGndFrom12 = Number((r12_8.rPre - r8_12.rPost).toFixed(6));
    assert.ok(
      inferredGndFrom8 > 0.03 && inferredGndFrom8 < 0.07,
      `Expected single 254mm 100mil GND R (~0.049 Ohm), got ${inferredGndFrom8} Ohm`,
    );
    assert.ok(
      Math.abs(inferredGndFrom8 - inferredGndFrom12) < 1e-5,
      `GND contribution must be consistent & counted once: ${inferredGndFrom8} vs ${inferredGndFrom12}`,
    );

    // Branched postNet test: add extra non-capacitor load U2 on VIN_5V -> records non-empty sim_rail_parasiticTopologyNote
    const branchedEprj3 = await createMinimalProject(
      path.join(tmp, 'board-branched'),
      'Series2Board',
      buildSeriesSchottkyEpcb2(20, 20, true),
    );
    const branchedReport = await judgeProject({
      eprj3Path: branchedEprj3,
      outDir: path.join(tmp, 'judge-branched'),
      task: makeTask(['U2']),
      includePcb: true,
      driver: makeMockDriver(makeSeriesSchottkyProbePayload(true)),
    });
    const branchedL4 = branchedReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    assert.ok(branchedL4);
    const topoNote = branchedL4.metrics.sim_rail_parasiticTopologyNote;
    assert.ok(
      typeof topoNote === 'string' && topoNote.trim().length > 0 && topoNote.includes('VIN_5V') && topoNote.includes('U2'),
      `Expected non-empty sim_rail_parasiticTopologyNote referencing VIN_5V & U2, got: ${String(topoNote)}`,
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. R4-03: explicit terminalsByNet open-circuit -> hard FAIL; snap-missing -> WARN
// ---------------------------------------------------------------------------
test('R4-03: explicit terminalsByNet open-circuit fails closed across PI, derivePhysicalGate, PCBA pack & closure collector; snap-missing stays WARN', async () => {
  const width20MilMm = 0.508;
  const gndPour254: PcbCopperPour = {
    id: 'pour_gnd_254',
    name: 'GND_POUR_254',
    netName: 'GND',
    layerId: 2,
    areaMm2: 2540,
    hasPouredResult: true,
    polygonMm: [
      [0, -5],
      [254, -5],
      [254, 5],
      [0, 5],
    ],
  };
  const brokenPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 126, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 128, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour254],
  });

  // 1. Confirmed open circuit via explicit snapped sourceNode/loadNode
  const piOpen = evaluatePostRoutePowerDrop({
    pcb: brokenPcb,
    defaultLoadCurrentA: 1,
    terminalsByNet: {
      VBUS_5V: {
        sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
        loadNode: { xMm: 254, yMm: 0, layerId: 1 },
      },
    },
  });
  assert.equal(piOpen.status, 'FAIL');
  assert.equal(piOpen.passed, false);
  assert.equal(piOpen.evidenceLevel, 'heuristic_estimate');
  assert.equal(piOpen.powerDropChecks.length, 1);
  assert.equal(piOpen.powerDropChecks[0]!.openCircuitConfirmed, true);
  assert.equal(piOpen.powerDropChecks[0]!.status, 'FAIL');
  assert.ok(
    piOpen.findings.some((f) => f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
    `Expected POST_LAYOUT_OPEN_CIRCUIT error finding, got ${JSON.stringify(piOpen.findings)}`,
  );

  // 2. derivePhysicalGate -> physicalGateStatus === 'FAIL', physicalFailureDimensions includes 'works'
  const gate = derivePhysicalGate({ postLayoutParasitics: piOpen });
  assert.equal(gate.physicalGateStatus, 'FAIL');
  assert.ok(
    gate.physicalFailureDimensions.includes('works'),
    `Expected physicalFailureDimensions to include 'works', got ${JSON.stringify(gate.physicalFailureDimensions)}`,
  );

  // 3. exportVerifiedPcbaPack -> BLOCKED_FAIL, exitCode === 1, zero ZIP; collectClosureFromRunsDir -> failedTrials === 1, passedTrials === 0
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r4-03-open-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const eprj3Path = await createMinimalProject(path.join(tmp, 'clean-board'), 'CleanR403', buildCleanBoardEpcb2());
    const cleanAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'clean-audit'),
      includePcb: true,
      profile: 'strict',
      driver: makeMockDriver(makeCleanProbePayload({ includePng: true, bomKind: 'bom-ok' })),
    });
    assert.equal(cleanAudit.summary.verdict, 'PASS');

    const summaryWithOpen: AuditSummaryRecord = {
      ...cleanAudit.summary,
      verdict: 'PASS',
      fiveLayerVerdict: 'PASS',
      physicalGateStatus: undefined,
      physicalBlockingReasons: undefined,
      postLayoutParasitics: piOpen,
    };

    const blockedZip = path.join(tmp, 'r403-should-not-exist.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: blockedZip,
      profile: 'strict',
      auditResult: summaryWithOpen,
      gerberZipPath: cleanAudit.report.artifacts.gerberPath,
      bomCsvPath: cleanAudit.report.artifacts.bomPath,
      pnpCsvPath: cleanAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'BLOCKED_FAIL');
    assert.equal(packed.exitCode, 1);
    assert.equal(packed.outZipPath, null);
    assert.equal(await fileExists(blockedZip), false, 'Confirmed open circuit must NOT write ZIP');

    const runsDir = path.join(tmp, 'closure-runs');
    await mkdir(path.join(runsDir, 'trial-open'), { recursive: true });
    await writeFile(
      path.join(runsDir, 'trial-open', 'audit-summary.json'),
      JSON.stringify(summaryWithOpen, null, 2),
      'utf8',
    );
    const closure = await collectClosureFromRunsDir(runsDir);
    assert.equal(closure.metrics.failedTrials, 1);
    assert.equal(closure.metrics.passedTrials, 0);
    assert.equal(closure.metrics.inconclusiveTrials, 0);
    assert.equal(closure.metrics.errorTrials, 0);
    assert.ok(closure.trials[0]?.failureDimensions?.includes('works'));
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }

  // 4. Unmatched coordinates { xMm: 999, yMm: 999, layerId: 1 } -> terminalSnapMissing=true, confirmedOpenCircuit=false, WARN, NO POST_LAYOUT_OPEN_CIRCUIT
  const snapSol = solveNetEffectiveDcResistanceOhm(brokenPcb, 'VBUS_5V', {
    sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
    loadNode: { xMm: 999, yMm: 999, layerId: 1 },
  });
  assert.equal(snapSol.terminalSnapMissing, true);
  assert.equal(snapSol.confirmedOpenCircuit, false);
  assert.equal(snapSol.disconnectedExplicitTerminals, true);
  assert.equal(snapSol.solved, false);

  const piSnapMiss = evaluatePostRoutePowerDrop({
    pcb: brokenPcb,
    defaultLoadCurrentA: 1,
    terminalsByNet: {
      VBUS_5V: {
        sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
        loadNode: { xMm: 999, yMm: 999, layerId: 1 },
      },
    },
  });
  assert.equal(piSnapMiss.status, 'WARN');
  assert.equal(piSnapMiss.passed, true);
  assert.equal(piSnapMiss.powerDropChecks[0]?.openCircuitConfirmed, undefined);
  assert.equal(
    piSnapMiss.findings.some((f) => f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
    false,
    'Unmatched terminal coordinate must NOT emit POST_LAYOUT_OPEN_CIRCUIT',
  );
});

// ---------------------------------------------------------------------------
// 4. R4-04: disk4 zero host absolute path leak in artifactWriteErrors, audit-summary.json, audit-certificate.html
// ---------------------------------------------------------------------------
test('R4-04: all 4 EISDIR artifact blocking combos (mech, pi, rp, all) fail closed as ERROR with zero host path leak', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r4-04-disk4-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(path.join(tmp, 'board-r404'), 'R404DiskBoard', buildCleanBoardEpcb2());
    const driver = makeMockDriver(makeCleanProbePayload({ includePng: true, bomKind: 'bom-ok' }));
    const rpChecks = [
      {
        id: 'RP-R404',
        netName: 'GND',
        fromDesignator: 'J1',
        fromPin: '2',
        toDesignator: 'C1',
        toPin: '2',
        requireSameLayer: true,
      },
    ];

    const combos: Array<{ id: string; relTargets: string[] }> = [
      { id: 'mech', relTargets: ['artifacts/mechanical-fit.json'] },
      { id: 'pi', relTargets: ['artifacts/post-layout-parasitics.json'] },
      { id: 'rp', relTargets: ['artifacts/return-path.json'] },
      {
        id: 'all',
        relTargets: [
          'artifacts/mechanical-fit.json',
          'artifacts/post-layout-parasitics.json',
          'artifacts/return-path.json',
        ],
      },
    ];

    for (const combo of combos) {
      const auditOut = path.join(tmp, `audit-${combo.id}`);
      for (const rel of combo.relTargets) {
        await mkdir(path.join(auditOut, rel), { recursive: true });
      }

      const audited = await auditProject({
        projectPath: eprj3Path,
        outDir: auditOut,
        includePcb: true,
        profile: 'strict',
        returnPathChecks: rpChecks,
        driver,
      });

      assert.equal(audited.summary.verdict, 'ERROR', `[${combo.id}] expected verdict=ERROR`);
      assert.equal(audited.summary.physicalGateStatus, 'ERROR', `[${combo.id}] expected physicalGateStatus=ERROR`);
      assert.ok(Array.isArray(audited.summary.artifactWriteErrors), `[${combo.id}] expected artifactWriteErrors array`);
      assert.equal(
        audited.summary.artifactWriteErrors.length,
        combo.relTargets.length,
        `[${combo.id}] expected ${combo.relTargets.length} write error(s), got ${JSON.stringify(audited.summary.artifactWriteErrors)}`,
      );
      for (const rel of combo.relTargets) {
        assert.ok(
          audited.summary.artifactWriteErrors.some((e) => e.includes(rel) && e.includes('EISDIR')),
          `[${combo.id}] expected relative "${rel}" + EISDIR in ${JSON.stringify(audited.summary.artifactWriteErrors)}`,
        );
      }

      // Blocked PCBA pack -> BLOCKED_ERROR exit 2, zero ZIP
      const outZip = path.join(tmp, `pack-${combo.id}.zip`);
      const packed = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: outZip,
        profile: 'strict',
        auditResult: audited.summary,
        gerberZipPath: audited.report.artifacts.gerberPath,
        bomCsvPath: audited.report.artifacts.bomPath,
        pnpCsvPath: audited.report.artifacts.pickAndPlacePath,
      });
      assert.equal(packed.allowed, false);
      assert.equal(packed.status, 'BLOCKED_ERROR', `[${combo.id}] expected BLOCKED_ERROR`);
      assert.equal(packed.exitCode, 2, `[${combo.id}] expected exitCode=2`);
      assert.equal(await fileExists(outZip), false, `[${combo.id}] must NOT write ZIP`);

      // Zero host temp path leak in artifactWriteErrors, disk audit-summary.json, and audit-certificate.html
      const errsJson = JSON.stringify(audited.summary.artifactWriteErrors);
      const summaryDisk = await readFile(path.join(auditOut, 'audit-summary.json'), 'utf8');
      const certHtml = await readFile(audited.summary.certificateHtmlPath, 'utf8');

      assert.ok(certHtml.includes('PHYSICAL_ARTIFACT_WRITE_ERROR'), `[${combo.id}] certificate must disclose PHYSICAL_ARTIFACT_WRITE_ERROR`);
      assert.equal(errsJson.includes(tmp), false, `[${combo.id}] host tmp path leaked in artifactWriteErrors: ${errsJson}`);
      assert.equal(summaryDisk.includes(tmp), false, `[${combo.id}] host tmp path leaked in audit-summary.json`);
      assert.equal(certHtml.includes(tmp), false, `[${combo.id}] host tmp path leaked in audit-certificate.html`);
      const tmpBase = path.basename(tmp);
      assert.equal(errsJson.includes(tmpBase), false, `[${combo.id}] host tmp basename leaked in artifactWriteErrors`);
      assert.equal(summaryDisk.includes(tmpBase), false, `[${combo.id}] host tmp basename leaked in audit-summary.json`);
      assert.equal(certHtml.includes(tmpBase), false, `[${combo.id}] host tmp basename leaked in audit-certificate.html`);
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. R4-05: traceGroundReturnPath evidenceLevel honesty
// ---------------------------------------------------------------------------
test('R4-05: traceGroundReturnPath reports honest evidenceLevel across unpoured, zero-copper, missing-pad, air-gap, and poured cases', () => {
  const spec = {
    id: 'RP-R405',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    requireSameLayer: true,
  };
  const pads = [makePad('U1', '1', 2, 10, 10), makePad('J1', '1', 2, 30, 10)];
  const pourPolygon: Array<[number, number]> = [
    [0, 0],
    [40, 0],
    [40, 20],
    [0, 20],
  ];

  // 1. hasPouredResult: false -> connected: false, passed: false, evidenceLevel === 'unpoured_outline_unverified'
  const unpouredPcb = makeSyntheticPcb({
    worldPads: pads,
    pours: [{ id: 'p1', name: 'GND_POUR', netName: 'GND', layerId: 2, areaMm2: 800, hasPouredResult: false, polygonMm: pourPolygon }],
  });
  const unpouredRes = traceGroundReturnPath(unpouredPcb, spec);
  assert.equal(unpouredRes.connected, false);
  assert.equal(unpouredRes.passed, false);
  assert.equal(unpouredRes.evidenceLevel, 'unpoured_outline_unverified');

  // 2. Zero copper on net (pours: [], segments: []) -> connected: false, evidenceLevel === undefined
  const zeroCopperPcb = makeSyntheticPcb({ worldPads: pads, pours: [], segments: [] });
  const zeroCopperRes = traceGroundReturnPath(zeroCopperPcb, spec);
  assert.equal(zeroCopperRes.connected, false);
  assert.equal(zeroCopperRes.passed, false);
  assert.equal(zeroCopperRes.evidenceLevel, undefined);

  // 3. Missing pads -> connected: false, evidenceLevel === undefined
  const missingPadsPcb = makeSyntheticPcb({
    worldPads: [makePad('U1', '1', 2, 10, 10)],
    pours: [{ id: 'p2', name: 'GND_POUR', netName: 'GND', layerId: 2, areaMm2: 800, hasPouredResult: true, polygonMm: pourPolygon }],
  });
  const missingPadsRes = traceGroundReturnPath(missingPadsPcb, spec);
  assert.equal(missingPadsRes.connected, false);
  assert.equal(missingPadsRes.passed, false);
  assert.equal(missingPadsRes.evidenceLevel, undefined);

  // 4. Physical copper air-gap -> connected: false, evidenceLevel === 'verified_physical'
  const airGapPcb = makeSyntheticPcb({
    worldPads: pads,
    segments: [
      { netName: 'GND', layerId: 2, x1Mm: 10, y1Mm: 10, x2Mm: 18, y2Mm: 10, widthMm: 0.5 },
      { netName: 'GND', layerId: 2, x1Mm: 22, y1Mm: 10, x2Mm: 30, y2Mm: 10, widthMm: 0.5 },
    ],
  });
  const airGapRes = traceGroundReturnPath(airGapPcb, spec);
  assert.equal(airGapRes.connected, false);
  assert.equal(airGapRes.passed, false);
  assert.equal(airGapRes.evidenceLevel, 'verified_physical');

  // 5. hasPouredResult: true -> connected: true, passed: true, evidenceLevel === 'verified_physical'
  const pouredPcb = makeSyntheticPcb({
    worldPads: pads,
    pours: [{ id: 'p3', name: 'GND_POUR', netName: 'GND', layerId: 2, areaMm2: 800, hasPouredResult: true, polygonMm: pourPolygon }],
  });
  const pouredRes = traceGroundReturnPath(pouredPcb, spec);
  assert.equal(pouredRes.connected, true);
  assert.equal(pouredRes.passed, true);
  assert.equal(pouredRes.evidenceLevel, 'verified_physical');
});

// ---------------------------------------------------------------------------
// 6. R4-06: retime stale waveform.svg removal + derating.json EISDIR isolation
// ---------------------------------------------------------------------------
test('R4-06: re-running timeout in same outDir removes stale waveform.svg, and derating.json EISDIR isolates health & ngspice-error disclosure', async (t) => {
  const det = await detectNgspice();
  if (!det.available) {
    t.skip('ngspice binary not installed on host');
    return;
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r4-06-retime-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  const origRunDeck = NgspiceCliDriver.prototype.runDeck;

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-r406'),
      'R406LdoBoard',
      buildSeriesSchottkyEpcb2(50, 50, false),
    );
    const driver = makeMockDriver(makeSeriesSchottkyProbePayload(false));

    // Part 1: Run success then timeout in the SAME outDir -> stale waveform.svg must be removed
    const sharedOut = path.join(tmp, 'shared-retime');
    const firstRun = await auditProject({
      projectPath: eprj3Path,
      outDir: sharedOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.equal(firstRun.summary.autoSimInfraError, false);
    assert.ok(
      typeof firstRun.summary.autoSimEngine === 'string' && firstRun.summary.autoSimEngine.startsWith('ngspice'),
      `Expected successful ngspice engine on first run, got ${String(firstRun.summary.autoSimEngine)}`,
    );
    const waveformPath = path.join(sharedOut, 'artifacts', 'waveform.svg');
    assert.equal(await fileExists(waveformPath), true, 'First successful run must produce artifacts/waveform.svg');

    // Stub LDO_REG deck timeout for second run in the SAME outDir
    let timeoutStubHits = 0;
    NgspiceCliDriver.prototype.runDeck = async function patchedRunDeck(cirText: string, timeoutMs?: number) {
      if (cirText.includes('LDO_REG')) {
        timeoutStubHits += 1;
        return {
          ok: false,
          engine: 'ngspice',
          stderr: 'timeout',
          stdout: '',
          durationMs: 10000,
        };
      }
      return origRunDeck.call(this, cirText, timeoutMs);
    };

    const secondRun = await auditProject({
      projectPath: eprj3Path,
      outDir: sharedOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.ok(timeoutStubHits >= 1, 'Expected LDO_REG timeout stub to trigger on second run');
    assert.equal(await fileExists(waveformPath), false, 'Stale artifacts/waveform.svg MUST be removed on timeout');
    assert.equal(secondRun.summary.autoSimEngine, 'ngspice-error');
    assert.equal(secondRun.summary.autoSimInfraError, true);
    const secondCert = await readFile(secondRun.summary.certificateHtmlPath, 'utf8');
    assert.ok(secondCert.includes('ngspice-error'), 'Certificate must display ngspice-error');
    assert.ok(secondCert.includes('SPICE 辅助波形仿真异常'), 'Certificate must display SPICE 辅助波形仿真异常');

    // Part 2: Pre-create artifacts/derating.json as directory (EISDIR) + LDO_REG timeout in same run
    const deratingEisdirOut = path.join(tmp, 'derating-eisdir');
    await mkdir(path.join(deratingEisdirOut, 'artifacts', 'derating.json'), { recursive: true });

    const isolatedRun = await auditProject({
      projectPath: eprj3Path,
      outDir: deratingEisdirOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.ok(isolatedRun.health !== null, 'health must remain populated when derating.json hits EISDIR');
    assert.ok(isolatedRun.summary.componentCount > 0, 'componentCount from health must be preserved');
    assert.equal(isolatedRun.summary.autoSimEngine, 'ngspice-error');
    assert.equal(isolatedRun.summary.autoSimInfraError, true);
    assert.equal(await fileExists(path.join(deratingEisdirOut, 'artifacts', 'waveform.svg')), false);
    const isolatedCert = await readFile(isolatedRun.summary.certificateHtmlPath, 'utf8');
    assert.ok(isolatedCert.includes('ngspice-error'), 'Certificate must still display ngspice-error despite derating.json EISDIR');
    assert.ok(
      isolatedCert.includes('SPICE 辅助波形仿真异常'),
      'Certificate must still display SPICE 辅助波形仿真异常 despite derating.json EISDIR',
    );
  } finally {
    NgspiceCliDriver.prototype.runDeck = origRunDeck;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
