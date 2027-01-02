import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsPromises, { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { solveNetEffectiveDcResistanceOhm } from '../core/pcb-copper-graph.js';
import type { CopperSegmentMm, PcbCopperPour, WorldPadMm } from '../core/pcb-geometry-deep.js';
import type { ParsedPcbGeometry, PcbNetRoutingStats } from '../core/pcb-layout-quality.js';
import { evaluatePostRoutePowerDrop } from '../core/post-layout-parasitics.js';
import type { PcbaReleaseManifest } from '../core/signoff-ack.js';
import type { EdaDriverPort } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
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

/** Clean R1 + C1 board (optionally with DNP R2) -> PASS mechanical fit, GND return path & strict fab gate. */
function buildCleanRcBoardEpcb2(includeR2 = false): string {
  const lines = [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-r0603-r5"}|',
    '{"type":"META","id":"META"}||{"title":"R0603"}|',
    '{"type":"PAD","id":"pr_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":39.3701}}|',
    '{"type":"PAD","id":"pr_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":39.3701}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c0603-r5"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":39.3701}}|',
    '{"type":"PAD","id":"pc_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":39.3701}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_r1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_r1_d"}||{"parentId":"cmp_r1","key":"Designator","value":"R1"}|',
    '{"type":"ATTR","id":"a_r1_f"}||{"parentId":"cmp_r1","key":"Footprint","value":"fp-r0603-r5"}|',
    '{"type":"COMPONENT","id":"cmp_c1"}||{"x":1200,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c0603-r5"}|',
    ...(includeR2
      ? [
          '{"type":"COMPONENT","id":"cmp_r2"}||{"x":1400,"y":1000,"layerId":1,"angle":0}|',
          '{"type":"ATTR","id":"a_r2_d"}||{"parentId":"cmp_r2","key":"Designator","value":"R2"}|',
          '{"type":"ATTR","id":"a_r2_f"}||{"parentId":"cmp_r2","key":"Footprint","value":"fp-r0603-r5"}|',
        ]
      : []),
    '{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":1180.315,"endY":1000}|',
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":1,"width":24,"startX":1019.685,"startY":1000,"endX":1219.685,"endY":1000}|',
  ];
  return `${lines.join('\n')}\n`;
}

/** Clean LDO power-chain PCB (J1 -> D1 -> U1 -> C2) for auto-SPICE waveform tests. */
function buildLdoBoardEpcb2(): string {
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-r5"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-d1-r5"}|',
    '{"type":"META","id":"META"}||{"title":"SMA"}|',
    '{"type":"PAD","id":"pd"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1-r5"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-223"}|',
    '{"type":"PAD","id":"pu"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c2-r5"}|',
    '{"type":"META","id":"META"}||{"title":"C0805"}|',
    '{"type":"PAD","id":"pc"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,12000,0,12000,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-r5"}|',
    '{"type":"COMPONENT","id":"cmp_d1"}||{"x":5450,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_d1_d"}||{"parentId":"cmp_d1","key":"Designator","value":"D1"}|',
    '{"type":"ATTR","id":"a_d1_f"}||{"parentId":"cmp_d1","key":"Footprint","value":"fp-d1-r5"}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":10400,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1-r5"}|',
    '{"type":"COMPONENT","id":"cmp_c2"}||{"x":11000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c2_d"}||{"parentId":"cmp_c2","key":"Designator","value":"C2"}|',
    '{"type":"ATTR","id":"a_c2_f"}||{"parentId":"cmp_c2","key":"Footprint","value":"fp-c2-r5"}|',
    '{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":50,"startX":500,"startY":1000,"endX":5450,"endY":1000}|',
    '{"type":"LINE","id":"l_vin"}||{"netName":"VIN_5V","layerId":1,"width":50,"startX":5450,"startY":1000,"endX":10400,"endY":1000}|',
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":100,"startX":500,"startY":1000,"endX":10500,"endY":1000}|',
    '{"type":"LINE","id":"l_vdd"}||{"netName":"VDD_3V3","layerId":1,"width":40,"startX":10400,"startY":1000,"endX":11000,"endY":1000}|',
  ].join('\n') + '\n';
}

function makeRcProbePayload(opts: {
  bomCsvText: string | null;
  includePcbPayload?: boolean;
  includePartialDnpR2?: boolean;
  includeNoWaveformParts?: boolean;
}) {
  const gerberBuf = makeCleanGerberZipBuf();
  const components: Record<string, unknown> = opts.includeNoWaveformParts
    ? {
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
      }
    : {
        r1: {
          props: {
            Designator: 'R1',
            Value: '10k',
            FootprintName: 'R0603',
            'Supplier Part': 'C25804',
            Description: '10k 1% 1/10W 0603',
          },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'VBUS_5V' },
            '2': { number: '2', name: '2', net: 'GND' },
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
        ...(opts.includePartialDnpR2
          ? {
              r2: {
                props: {
                  Designator: 'R2',
                  Value: 'DNP',
                  Comment: 'DNP',
                  FootprintName: 'R0603',
                  'Supplier Part': '',
                  Description: 'Optional pull-down (DNP)',
                },
                pinInfoMap: {
                  '1': { number: '1', name: '1', net: 'VBUS_5V' },
                  '2': { number: '2', name: '2', net: 'GND' },
                },
              },
            }
          : {}),
      };

  const designators = opts.includeNoWaveformParts
    ? ['J1', 'C1']
    : opts.includePartialDnpR2
      ? ['R1', 'C1', 'R2']
      : ['R1', 'C1'];
  const pnpLines = opts.includeNoWaveformParts
    ? [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
        'C1,C0603,27.94mm,25.4mm,T,0,100nF',
      ]
    : [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'R1,R0603,25.4mm,25.4mm,T,0,10k',
        'C1,C0603,30.48mm,25.4mm,T,0,100nF',
      ];
  const pnpText = pnpLines.join('\n');

  return {
    projectUuid: 'r5-rc-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: designators.length, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({ version: '2.0.0', projectId: 'r5-rc-board', components }),
    bomCsvText: opts.bomCsvText,
    pngBase64: TINY_PNG_B64,
    ...(opts.includePcbPayload !== false
      ? {
          pcb: {
            pcbUuid: 'pcb-r5-rc',
            pcbName: 'PCB1',
            componentDesignators: designators,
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
        }
      : {}),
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
    projectUuid: 'r5-ldo-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 4, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({ version: '2.0.0', projectId: 'r5-ldo-board', components }),
    bomCsvText: bomText,
    pngBase64: TINY_PNG_B64,
    pcb: {
      pcbUuid: 'pcb-r5-ldo',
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
      await hooks?.onOpen?.('r5-sid');
      try {
        return await fn('r5-sid');
      } finally {
        await hooks?.onClose?.('r5-sid', true);
      }
    },
  };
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

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function rezipWithTamperedBom(
  sourceZipBytes: Buffer,
  newBomCsv: string,
  overrideBomLineCount?: number,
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
    ...(overrideBomLineCount !== undefined ? { bomLineCount: overrideBomLineCount } : {}),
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
// 1. R5-01: refs5 malformed/empty-mountable BOM variants, pre-ZIP guard, tampered ZIP, partial DNP & sch-only
// ---------------------------------------------------------------------------
test('R5-01: refs5 BOM variants fail closed across audit/verify/pack/closure, pre-ZIP guard & verifyPcbaPackZip reject invalid BOMs, while partial DNP & schematic-only stay PASS', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r5-01-refs5-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(path.join(tmp, 'board-r501'), 'R501Board', buildCleanRcBoardEpcb2(false));
    const okBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k,10k,R0603,RC0603FR-0710KL,C25804',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
    ].join('\n');

    const refs5Variants: Array<{ name: string; bom: string; expectPass: boolean }> = [
      { name: 'ok', bom: okBom, expectPass: true },
      {
        name: 'header',
        bom: 'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part\n',
        expectPass: false,
      },
      {
        name: 'junk',
        bom: [
          'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
          '1,@@@BAD REF!!,10k,10k,R0603,RC0603FR-0710KL,C25804',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'quote',
        bom: [
          'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
          '1,R1,"10k unclosed,10k,R0603,RC0603FR-0710KL,C25804',
          '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'comment',
        bom: '# Generated BOM note only\n# No valid component table\n',
        expectPass: false,
      },
      {
        name: 'blankRef',
        bom: [
          'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
          '1,   ,10k,10k,R0603,RC0603FR-0710KL,C25804',
          '1,,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'missingRef',
        bom: [
          'Quantity,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
          '1,10k,10k,R0603,RC0603FR-0710KL,C25804',
          '1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
        ].join('\n'),
        expectPass: false,
      },
      {
        name: 'allDnpVsPnp',
        bom: [
          'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
          '1,R99,DNP,DNP,R0603,DNP,',
        ].join('\n'),
        expectPass: false,
      },
    ];

    let okAuditRes: Awaited<ReturnType<typeof auditProject>> | null = null;
    let okZipPath = '';

    for (const v of refs5Variants) {
      const driver = makeMockDriver(makeRcProbePayload({ bomCsvText: v.bom }));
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

      if (v.expectPass) {
        okAuditRes = audited;
        okZipPath = outZip;
        assert.equal(audited.summary.fabGateStatus, 'PASS', `[${v.name}] expected fabGateStatus=PASS`);
        assert.equal(audited.summary.verdict, 'PASS', `[${v.name}] expected audit verdict=PASS`);
        assert.equal(verified.releaseStatus, 'READY', `[${v.name}] expected verifyBoardUnified READY`);
        assert.equal(packed.allowed, true, `[${v.name}] expected pack allowed=true`);
        assert.equal(packed.status, 'READY', `[${v.name}] expected pack status=READY`);
        assert.equal(packed.exitCode, 0, `[${v.name}] expected pack exitCode=0`);
        assert.equal(await fileExists(outZip), true, `[${v.name}] expected ZIP written on READY`);
        const zipVer = await verifyPcbaPackZip(outZip);
        assert.equal(zipVer.valid, true, `[${v.name}] expected verifyPcbaPackZip valid=true: ${zipVer.errors.join('; ')}`);
        assert.equal(closure.metrics.passedTrials, 1, `[${v.name}] closure passedTrials=1`);
        assert.equal(closure.metrics.failedTrials, 0, `[${v.name}] closure failedTrials=0`);
      } else {
        assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${v.name}] expected fabGateStatus=FAIL`);
        assert.equal(audited.summary.verdict, 'FAIL', `[${v.name}] expected audit verdict=FAIL`);
        assert.ok(
          audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_MISSING' && f.severity === 'error'),
          `[${v.name}] expected FAB_BOM_MISSING error finding`,
        );
        assert.equal(verified.releaseStatus, 'NOT_READY', `[${v.name}] expected verifyBoardUnified NOT_READY`);
        assert.equal(packed.allowed, false, `[${v.name}] pack must be blocked`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${v.name}] expected pack status=BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1, `[${v.name}] expected pack exitCode=1`);
        assert.equal(packed.outZipPath, null, `[${v.name}] expected null outZipPath`);
        assert.equal(await fileExists(outZip), false, `[${v.name}] must NOT write ZIP on BLOCKED_FAIL`);
        assert.equal(closure.metrics.passedTrials, 0, `[${v.name}] closure passedTrials=0`);
        assert.equal(closure.metrics.failedTrials, 1, `[${v.name}] closure failedTrials=1`);
        assert.equal(closure.metrics.inconclusiveTrials, 0, `[${v.name}] closure inconclusiveTrials=0`);
        assert.equal(closure.metrics.errorTrials, 0, `[${v.name}] closure errorTrials=0`);
      }
    }

    // Pre-ZIP guard: synthetic PASS auditResult with DNP-only BOM vs mountable PnP -> BLOCKED_FAIL(1), zero ZIP
    assert.ok(okAuditRes, 'Expected ok audit result');
    const dnpOnlyBomPath = path.join(tmp, 'dnp-only-bom.csv');
    await writeFile(
      dnpOnlyBomPath,
      ['Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part', '1,R99,DNP,DNP,R0603,DNP,'].join('\n'),
      'utf8',
    );
    const preZipBlockedPath = path.join(tmp, 'packs', 'prezip-dnp-blocked.zip');
    const preZipPacked = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: preZipBlockedPath,
      profile: 'strict',
      auditResult: okAuditRes.summary,
      gerberZipPath: okAuditRes.report.artifacts.gerberPath,
      bomCsvPath: dnpOnlyBomPath,
      pnpCsvPath: okAuditRes.report.artifacts.pickAndPlacePath,
    });
    assert.equal(preZipPacked.allowed, false, 'Pre-ZIP guard must reject 0-mountable BOM vs mountable PnP');
    assert.equal(preZipPacked.status, 'BLOCKED_FAIL');
    assert.equal(preZipPacked.exitCode, 1);
    assert.equal(preZipPacked.outZipPath, null);
    assert.equal(await fileExists(preZipBlockedPath), false, 'Pre-ZIP guard must NOT write ZIP');
    assert.ok(
      preZipPacked.blockingReasons.some((r) => /0 mountable rows/i.test(r)),
      `Expected post-DNP 0 mountable rows blocking reason, got: ${JSON.stringify(preZipPacked.blockingReasons)}`,
    );

    // verifyPcbaPackZip: reject valid-hash re-zipped archive with 0-row BOM + 2-row PnP OR unclosed-quote BOM
    const validZipBuf = await readFile(okZipPath);
    const emptyBomZipPath = path.join(tmp, 'packs', 'tampered-0row-bom.zip');
    await writeFile(
      emptyBomZipPath,
      rezipWithTamperedBom(validZipBuf, 'Comment,Designator,Footprint,LCSC Part #\n', 0),
    );
    const emptyBomVer = await verifyPcbaPackZip(emptyBomZipPath);
    assert.equal(emptyBomVer.valid, false, 'verifyPcbaPackZip must reject 0-row BOM with 2-row PnP even when SHA-256 matches');
    assert.ok(
      emptyBomVer.errors.some((e) => /0 mountable rows|Inconsistent PCBA pack/i.test(e)),
      `Expected 0-row BOM inconsistency error, got: ${JSON.stringify(emptyBomVer.errors)}`,
    );

    const unclosedQuoteZipPath = path.join(tmp, 'packs', 'tampered-unclosed-quote-bom.zip');
    await writeFile(
      unclosedQuoteZipPath,
      rezipWithTamperedBom(validZipBuf, 'Comment,Designator,Footprint,LCSC Part #\n"10k,R1,R0603,C25804\n'),
    );
    const quoteZipVer = await verifyPcbaPackZip(unclosedQuoteZipPath);
    assert.equal(quoteZipVer.valid, false, 'verifyPcbaPackZip must reject unclosed-quote BOM even when SHA-256 matches');
    assert.ok(
      quoteZipVer.errors.some((e) => /Malformed CSV quotes/i.test(e)),
      `Expected malformed quote error, got: ${JSON.stringify(quoteZipVer.errors)}`,
    );

    // Legal partial DNP (R2 DNP, R1/C1 mountable) stays PASS across audit, verify, pack & zip verification
    const partialDnpEprj3 = await createMinimalProject(
      path.join(tmp, 'board-partial-dnp'),
      'R501PartialDnp',
      buildCleanRcBoardEpcb2(true),
    );
    const partialDnpBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k,10k,R0603,RC0603FR-0710KL,C25804',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
      '1,R2,DNP,DNP,R0603,DNP,',
    ].join('\n');
    const partialDriver = makeMockDriver(
      makeRcProbePayload({ bomCsvText: partialDnpBom, includePartialDnpR2: true }),
    );
    const partialAudit = await auditProject({
      projectPath: partialDnpEprj3,
      outDir: path.join(tmp, 'partial-dnp-audit'),
      includePcb: true,
      profile: 'strict',
      driver: partialDriver,
    });
    assert.equal(partialAudit.summary.fabGateStatus, 'PASS');
    assert.equal(partialAudit.summary.verdict, 'PASS');
    const partialVerify = await verifyBoardUnified({
      projectPath: partialDnpEprj3,
      outDir: path.join(tmp, 'partial-dnp-verify'),
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: partialDriver,
    });
    assert.equal(partialVerify.releaseStatus, 'READY');
    const partialZipPath = path.join(tmp, 'packs', 'partial-dnp.zip');
    const partialPack = await exportVerifiedPcbaPack({
      projectPath: partialDnpEprj3,
      outZipPath: partialZipPath,
      profile: 'strict',
      includePcb: true,
      driver: partialDriver,
    });
    assert.equal(partialPack.allowed, true);
    assert.equal(partialPack.status, 'READY');
    assert.equal(partialPack.exitCode, 0);
    const partialZipVer = await verifyPcbaPackZip(partialZipPath);
    assert.equal(partialZipVer.valid, true, `Partial DNP pack must verify cleanly: ${partialZipVer.errors.join('; ')}`);
    assert.deepEqual(partialZipVer.dnpLeakedInBom, []);
    assert.deepEqual(partialZipVer.dnpLeakedInPnp, []);

    // Schematic-only (includePcb: false) with invalid/empty BOM variants stays unaffected (PASS)
    for (const v of refs5Variants.filter((x) => !x.expectPass)) {
      const schAudit = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'sch-only', v.name),
        includePcb: false,
        profile: 'strict',
        driver: makeMockDriver(makeRcProbePayload({ bomCsvText: v.bom, includePcbPayload: false })),
      });
      assert.equal(schAudit.summary.verdict, 'PASS', `[sch-only:${v.name}] expected verdict=PASS`);
      assert.notEqual(schAudit.summary.fabGateStatus, 'FAIL', `[sch-only:${v.name}] must not FAIL fabGate when includePcb=false`);
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. R5-02: rail5 non-voltage-suffixed rails with explicit terminalsByNet + zero-copper net
// ---------------------------------------------------------------------------
test('R5-02: broken trace across VBUS_5V/VIN/VCC/AVCC with terminalsByNet fails closed under both defaultLoadCurrentA and loadCurrentByNetA, and zero-copper net emits WARN', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r5-02-rail5-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const width20MilMm = 0.508;
    const gndPour254: PcbCopperPour = {
      id: 'pour_gnd_r502',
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

    const eprj3Path = await createMinimalProject(path.join(tmp, 'clean-board'), 'CleanR502', buildCleanRcBoardEpcb2(false));
    const okBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,R1,10k,10k,R0603,RC0603FR-0710KL,C25804',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
    ].join('\n');
    const cleanAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'clean-audit'),
      includePcb: true,
      profile: 'strict',
      driver: makeMockDriver(makeRcProbePayload({ bomCsvText: okBom })),
    });
    assert.equal(cleanAudit.summary.verdict, 'PASS');

    const rails = ['VBUS_5V', 'VIN', 'VCC', 'AVCC'] as const;
    const loadModes = ['defaultLoadCurrentA', 'loadCurrentByNetA'] as const;

    for (const rail of rails) {
      const brokenPcb = makeSyntheticPcb({
        segments: [
          { netName: rail, layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 126, y2Mm: 0, widthMm: width20MilMm },
          { netName: rail, layerId: 1, x1Mm: 128, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
        ],
        pours: [gndPour254],
      });
      const terminals = {
        [rail]: {
          sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
          loadNode: { xMm: 254, yMm: 0, layerId: 1 },
        },
      };

      for (const loadMode of loadModes) {
        const tag = `${rail}-${loadMode}`;
        const piRes = evaluatePostRoutePowerDrop({
          pcb: brokenPcb,
          ...(loadMode === 'defaultLoadCurrentA'
            ? { defaultLoadCurrentA: 1 }
            : { loadCurrentByNetA: { [rail]: 1 } }),
          terminalsByNet: terminals,
        });

        assert.equal(piRes.powerDropChecks.length, 1, `[${tag}] expected 1 powerDropCheck`);
        assert.equal(piRes.powerDropChecks[0]!.powerNet, rail, `[${tag}] expected powerNet=${rail}`);
        assert.equal(piRes.status, 'FAIL', `[${tag}] expected PI status=FAIL`);
        assert.equal(piRes.passed, false, `[${tag}] expected PI passed=false`);
        assert.equal(piRes.powerDropChecks[0]!.status, 'FAIL', `[${tag}] expected check status=FAIL`);
        assert.equal(piRes.powerDropChecks[0]!.openCircuitConfirmed, true, `[${tag}] expected openCircuitConfirmed=true`);
        assert.ok(
          piRes.findings.some((f) => f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
          `[${tag}] expected POST_LAYOUT_OPEN_CIRCUIT error finding`,
        );

        const gate = derivePhysicalGate({ postLayoutParasitics: piRes });
        assert.equal(gate.physicalGateStatus, 'FAIL', `[${tag}] expected derivePhysicalGate=FAIL`);
        assert.ok(gate.physicalFailureDimensions.includes('works'), `[${tag}] expected 'works' failure dimension`);

        const summaryWithOpen: AuditSummaryRecord = {
          ...cleanAudit.summary,
          verdict: 'PASS',
          fiveLayerVerdict: 'PASS',
          physicalGateStatus: undefined,
          physicalBlockingReasons: undefined,
          postLayoutParasitics: piRes,
        };

        const blockedZip = path.join(tmp, 'packs', `${tag}.zip`);
        const packed = await exportVerifiedPcbaPack({
          projectPath: eprj3Path,
          outZipPath: blockedZip,
          profile: 'strict',
          auditResult: summaryWithOpen,
          gerberZipPath: cleanAudit.report.artifacts.gerberPath,
          bomCsvPath: cleanAudit.report.artifacts.bomPath,
          pnpCsvPath: cleanAudit.report.artifacts.pickAndPlacePath,
        });
        assert.equal(packed.allowed, false, `[${tag}] pack must be blocked`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${tag}] expected pack BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1, `[${tag}] expected pack exitCode=1`);
        assert.equal(packed.outZipPath, null, `[${tag}] expected null outZipPath`);
        assert.equal(await fileExists(blockedZip), false, `[${tag}] must NOT write ZIP`);

        const runsDir = path.join(tmp, 'closure', tag);
        await mkdir(path.join(runsDir, 'trial-1'), { recursive: true });
        await writeFile(
          path.join(runsDir, 'trial-1', 'audit-summary.json'),
          JSON.stringify(summaryWithOpen, null, 2),
          'utf8',
        );
        const closure = await collectClosureFromRunsDir(runsDir);
        assert.equal(closure.metrics.failedTrials, 1, `[${tag}] closure failedTrials=1`);
        assert.equal(closure.metrics.passedTrials, 0, `[${tag}] closure passedTrials=0`);
        assert.equal(closure.metrics.inconclusiveTrials, 0, `[${tag}] closure inconclusiveTrials=0`);
        assert.equal(closure.metrics.errorTrials, 0, `[${tag}] closure errorTrials=0`);
      }
    }

    // Zero-copper net in terminalsByNet (`VIN` with 0 segments) -> 1 check with WARN (never silently 0 checks PASS)
    const zeroCopperPcb = makeSyntheticPcb({ segments: [], pours: [gndPour254] });
    const zeroPi = evaluatePostRoutePowerDrop({
      pcb: zeroCopperPcb,
      defaultLoadCurrentA: 1,
      terminalsByNet: {
        VIN: {
          sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
          loadNode: { xMm: 254, yMm: 0, layerId: 1 },
        },
      },
    });
    assert.equal(zeroPi.powerDropChecks.length, 1, 'Zero-copper explicit terminal net must produce 1 check, never 0');
    assert.equal(zeroPi.powerDropChecks[0]!.powerNet, 'VIN');
    assert.equal(zeroPi.status, 'WARN', 'Zero-copper explicit terminal net must be WARN, never silent PASS');
    assert.equal(zeroPi.powerDropChecks[0]!.status, 'WARN');
    assert.equal(zeroPi.powerDropChecks[0]!.openCircuitConfirmed, undefined);
    assert.equal(
      zeroPi.findings.some((f) => f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
      false,
      'Zero-copper snap-missing net must not fabricate POST_LAYOUT_OPEN_CIRCUIT',
    );
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. R5-03: collinear segmentation invariance & narrow-trace snap tolerance (snap5)
// ---------------------------------------------------------------------------
test('R5-03: collinear segmentation produces identical open-circuit/resistance results, and narrow 0.1mm trace obeys width/2 + eps (0.06mm) snap radius', () => {
  const width20MilMm = 0.508;
  const gndPour254: PcbCopperPour = {
    id: 'pour_gnd_r503',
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

  // Part 1: Collinear broken trace invariance: [50, 200] on 2-seg [[0,126],[128,254]] vs 4-seg [[0,50],[50,126],[128,200],[200,254]]
  const broken2Seg = makeSyntheticPcb({
    segments: [
      { netName: 'VIN', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 126, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 128, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour254],
  });
  const broken4Seg = makeSyntheticPcb({
    segments: [
      { netName: 'VIN', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 50, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 50, y1Mm: 0, x2Mm: 126, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 128, y1Mm: 0, x2Mm: 200, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 200, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour254],
  });
  const interiorTerms = {
    sourceNode: { xMm: 50, yMm: 0, layerId: 1 },
    loadNode: { xMm: 200, yMm: 0, layerId: 1 },
  };

  for (const [label, pcb] of [
    ['2-seg-broken', broken2Seg],
    ['4-seg-broken', broken4Seg],
  ] as const) {
    const sol = solveNetEffectiveDcResistanceOhm(pcb, 'VIN', interiorTerms);
    assert.equal(sol.solved, false, `[${label}] solved must be false`);
    assert.equal(sol.confirmedOpenCircuit, true, `[${label}] confirmedOpenCircuit must be true`);
    assert.equal(sol.terminalSnapMissing, false, `[${label}] terminalSnapMissing must be false`);
    assert.equal(sol.disconnectedExplicitTerminals, true, `[${label}] disconnectedExplicitTerminals must be true`);
    assert.equal(sol.resistanceOhm, null, `[${label}] resistanceOhm must be null`);

    const pi = evaluatePostRoutePowerDrop({
      pcb,
      defaultLoadCurrentA: 1,
      terminalsByNet: { VIN: interiorTerms },
    });
    assert.equal(pi.status, 'FAIL', `[${label}] PI status must be FAIL`);
    assert.equal(pi.passed, false, `[${label}] PI passed must be false`);
    assert.equal(pi.powerDropChecks.length, 1, `[${label}] expected 1 check`);
    assert.equal(pi.powerDropChecks[0]!.openCircuitConfirmed, true, `[${label}] openCircuitConfirmed must be true`);
    assert.ok(
      pi.findings.some((f) => f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
      `[${label}] expected POST_LAYOUT_OPEN_CIRCUIT`,
    );
  }

  // Part 2: Intact collinear invariance: 1-seg [0,254] vs 3-seg [[0,50],[50,200],[200,254]] at terminals [50, 200]
  const intact1Seg = makeSyntheticPcb({
    segments: [{ netName: 'VIN', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm }],
    pours: [gndPour254],
  });
  const intact3Seg = makeSyntheticPcb({
    segments: [
      { netName: 'VIN', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 50, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 50, y1Mm: 0, x2Mm: 200, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VIN', layerId: 1, x1Mm: 200, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour254],
  });
  const sol1 = solveNetEffectiveDcResistanceOhm(intact1Seg, 'VIN', interiorTerms);
  const sol3 = solveNetEffectiveDcResistanceOhm(intact3Seg, 'VIN', interiorTerms);
  assert.equal(sol1.solved, true);
  assert.equal(sol3.solved, true);
  assert.equal(sol1.estimationMethod, 'nodal_solved');
  assert.equal(sol3.estimationMethod, 'nodal_solved');
  assert.ok(sol1.resistanceOhm !== null && sol1.resistanceOhm > 0);
  assert.ok(sol3.resistanceOhm !== null && sol3.resistanceOhm > 0);
  assert.ok(
    Math.abs(sol1.resistanceOhm - sol3.resistanceOhm) < 1e-9,
    `Intact 1-seg (${sol1.resistanceOhm}) vs 3-seg (${sol3.resistanceOhm}) resistance mismatch`,
  );

  // Part 3: snap5 — 0.1mm wide broken trace (width/2 + eps = 0.06mm)
  const narrowBrokenPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VIN', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 126, y2Mm: 0, widthMm: 0.1 },
      { netName: 'VIN', layerId: 1, x1Mm: 128, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: 0.1 },
    ],
    pours: [gndPour254],
  });

  // On-copper (y = 0, 0.04 <= 0.06mm) -> confirmedOpenCircuit: true, FAIL, POST_LAYOUT_OPEN_CIRCUIT
  for (const yMm of [0, 0.04]) {
    const terms = {
      sourceNode: { xMm: 50, yMm, layerId: 1 },
      loadNode: { xMm: 200, yMm, layerId: 1 },
    };
    const sol = solveNetEffectiveDcResistanceOhm(narrowBrokenPcb, 'VIN', terms);
    assert.equal(sol.confirmedOpenCircuit, true, `[snap5 y=${yMm}] expected confirmedOpenCircuit=true`);
    assert.equal(sol.terminalSnapMissing, false, `[snap5 y=${yMm}] expected terminalSnapMissing=false`);

    const pi = evaluatePostRoutePowerDrop({
      pcb: narrowBrokenPcb,
      defaultLoadCurrentA: 1,
      terminalsByNet: { VIN: terms },
    });
    assert.equal(pi.status, 'FAIL', `[snap5 y=${yMm}] expected FAIL`);
    assert.equal(pi.powerDropChecks[0]!.openCircuitConfirmed, true, `[snap5 y=${yMm}] expected openCircuitConfirmed=true`);
    assert.ok(
      pi.findings.some((f) => f.severity === 'error' && f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
      `[snap5 y=${yMm}] expected POST_LAYOUT_OPEN_CIRCUIT`,
    );
  }

  // Off-copper (y = 0.20, 0.25, 0.251, 1.0 > 0.06mm) -> terminalSnapMissing: true, confirmedOpenCircuit: false, WARN, no POST_LAYOUT_OPEN_CIRCUIT
  for (const yMm of [0.20, 0.25, 0.251, 1.0]) {
    const terms = {
      sourceNode: { xMm: 50, yMm, layerId: 1 },
      loadNode: { xMm: 200, yMm, layerId: 1 },
    };
    const sol = solveNetEffectiveDcResistanceOhm(narrowBrokenPcb, 'VIN', terms);
    assert.equal(sol.terminalSnapMissing, true, `[snap5 y=${yMm}] expected terminalSnapMissing=true`);
    assert.equal(sol.confirmedOpenCircuit, false, `[snap5 y=${yMm}] expected confirmedOpenCircuit=false`);
    assert.equal(sol.disconnectedExplicitTerminals, true, `[snap5 y=${yMm}] expected disconnectedExplicitTerminals=true`);

    const pi = evaluatePostRoutePowerDrop({
      pcb: narrowBrokenPcb,
      defaultLoadCurrentA: 1,
      terminalsByNet: { VIN: terms },
    });
    assert.equal(pi.status, 'WARN', `[snap5 y=${yMm}] expected WARN`);
    assert.equal(pi.passed, true, `[snap5 y=${yMm}] expected passed=true`);
    assert.equal(pi.powerDropChecks[0]!.openCircuitConfirmed, undefined, `[snap5 y=${yMm}] openCircuitConfirmed must be undefined`);
    assert.equal(
      pi.findings.some((f) => f.code === 'POST_LAYOUT_OPEN_CIRCUIT'),
      false,
      `[snap5 y=${yMm}] must NOT emit POST_LAYOUT_OPEN_CIRCUIT`,
    );
  }
});

// ---------------------------------------------------------------------------
// 4. R5-04: time5 verifyBoardUnified waveform cleanup denial (EACCES via fs/promises.rm mock) & normalRetry
// ---------------------------------------------------------------------------
test('R5-04: time5 verifyBoardUnified suppresses stale waveform.svg on EACCES cleanup denial without leaking host tmp paths, then cleans up on normalRetry', async () => {
  const det = await detectNgspice();
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r5-04-time5-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  const fsPromisesMod = fsPromises as unknown as { rm: typeof fsPromises.rm };
  const origRm = fsPromisesMod.rm;
  const origRunDeck = NgspiceCliDriver.prototype.runDeck;

  try {
    const ldoEprj3 = await createMinimalProject(path.join(tmp, 'board-r504-ldo'), 'R504LdoBoard', buildLdoBoardEpcb2());
    const ldoDriver = makeMockDriver(makeLdoProbePayload());
    const noWaveBom = [
      'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
      '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
      '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
    ].join('\n');
    const noWaveDriver = makeMockDriver(
      makeRcProbePayload({ bomCsvText: noWaveBom, includeNoWaveformParts: true }),
    );

    const sharedVerifyOut = path.join(tmp, 'verify-time5');
    const auditSummaryPath = path.join(sharedVerifyOut, 'design-audit', 'audit-summary.json');
    const waveformPath = path.join(sharedVerifyOut, 'design-audit', 'artifacts', 'waveform.svg');

    // Step 1: success -> waveformAvailable === true, waveformSvgPath defined
    const resSuccess = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: sharedVerifyOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: ldoDriver,
    });
    assert.equal(resSuccess.designAuditDetail?.waveformAvailable, true, '[success] waveformAvailable must be true');
    assert.ok(resSuccess.designAuditDetail?.waveformSvgPath, '[success] waveformSvgPath must be defined');
    assert.equal(await fileExists(waveformPath), true, '[success] waveform.svg must exist on disk');
    const successSummary = JSON.parse(await readFile(auditSummaryPath, 'utf8')) as AuditSummaryRecord;
    assert.equal(successSummary.waveformAvailable, true, '[success] disk audit-summary.json waveformAvailable must be true');
    assert.equal(successSummary.autoSimCleanupWarning, undefined, '[success] no cleanup warning expected');

    // Step 2: denied -> LDO timeout (when ngspice available) + fs/promises.rm rejects EACCES on waveform.svg
    let timeoutHits = 0;
    if (det.available) {
      NgspiceCliDriver.prototype.runDeck = async function patchedRunDeck(cirText: string, timeoutMs?: number) {
        if (cirText.includes('LDO_REG')) {
          timeoutHits += 1;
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
    }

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

    const deniedDriver = det.available ? ldoDriver : noWaveDriver;
    const resDenied = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: sharedVerifyOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: deniedDriver,
    });

    assert.ok(rmDenyHits >= 1, '[denied] expected mocked fs/promises.rm EACCES rejection on waveform.svg');
    if (det.available) {
      assert.ok(timeoutHits >= 1, '[denied] expected LDO_REG timeout stub to trigger');
      assert.equal(resDenied.designAuditDetail?.autoSimEngine, 'ngspice-error');
      assert.equal(resDenied.designAuditDetail?.autoSimInfraError, true);
    }

    // Stale waveform.svg remains on disk because rm failed with EACCES
    assert.equal(await fileExists(waveformPath), true, '[denied] stale waveform.svg should still exist on disk');

    // Yet audit-summary.json & verifyBoardUnified refuse to expose stale waveform.svg
    const deniedSummaryRaw = await readFile(auditSummaryPath, 'utf8');
    const deniedSummary = JSON.parse(deniedSummaryRaw) as AuditSummaryRecord;
    assert.equal(deniedSummary.waveformAvailable, false, '[denied] audit-summary.json waveformAvailable must be false');
    assert.equal(resDenied.designAuditDetail?.waveformAvailable, false, '[denied] designAuditDetail.waveformAvailable must be false');
    assert.equal(resDenied.designAuditDetail?.waveformSvgPath, undefined, '[denied] designAuditDetail.waveformSvgPath must be undefined');

    const cleanupWarn = deniedSummary.autoSimCleanupWarning ?? '';
    assert.ok(
      cleanupWarn.includes('artifacts/waveform.svg') && cleanupWarn.includes('EACCES'),
      `[denied] expected sanitized autoSimCleanupWarning with artifacts/waveform.svg & EACCES, got: ${cleanupWarn}`,
    );
    assert.equal(resDenied.designAuditDetail?.autoSimCleanupWarning, cleanupWarn);

    // ZERO host tmp path leak in autoSimCleanupWarning or audit-summary.json
    const tmpBase = path.basename(tmp);
    assert.equal(cleanupWarn.includes(tmp), false, `[denied] host tmp path leaked in autoSimCleanupWarning: ${cleanupWarn}`);
    assert.equal(cleanupWarn.includes(tmpBase), false, `[denied] host tmp basename leaked in autoSimCleanupWarning: ${cleanupWarn}`);
    assert.equal(deniedSummaryRaw.includes(tmp), false, '[denied] host tmp path leaked in audit-summary.json');
    assert.equal(deniedSummaryRaw.includes(tmpBase), false, '[denied] host tmp basename leaked in audit-summary.json');

    assert.ok(resDenied.designAuditDetail?.certificateHtmlPath, '[denied] certificateHtmlPath must be defined');
    const deniedCert = await readFile(resDenied.designAuditDetail.certificateHtmlPath, 'utf8');
    if (det.available) {
      assert.ok(deniedCert.includes('SPICE 辅助波形仿真异常'), '[denied] certificate must contain SPICE 辅助波形仿真异常');
      assert.ok(deniedCert.includes('ngspice-error'), '[denied] certificate must contain ngspice-error');
    }
    assert.equal(deniedCert.includes(tmp), false, '[denied] host tmp path leaked in audit-certificate.html');
    assert.equal(deniedCert.includes(tmpBase), false, '[denied] host tmp basename leaked in audit-certificate.html');

    // Step 3: normalRetry -> restore fs/promises.rm (keep LDO timeout) -> stale waveform.svg removed, waveformSvgPath === undefined
    fsPromisesMod.rm = origRm;
    syncBuiltinESMExports();

    const resRetry = await verifyBoardUnified({
      projectPath: ldoEprj3,
      outDir: sharedVerifyOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      driver: deniedDriver,
    });
    assert.equal(await fileExists(waveformPath), false, '[normalRetry] stale waveform.svg must be removed');
    assert.equal(resRetry.designAuditDetail?.waveformAvailable, false, '[normalRetry] waveformAvailable must be false');
    assert.equal(resRetry.designAuditDetail?.waveformSvgPath, undefined, '[normalRetry] waveformSvgPath must be undefined');
    assert.equal(resRetry.designAuditDetail?.autoSimCleanupWarning, undefined, '[normalRetry] autoSimCleanupWarning must be cleared');
    const retrySummary = JSON.parse(await readFile(auditSummaryPath, 'utf8')) as AuditSummaryRecord;
    assert.equal(retrySummary.waveformAvailable, false);
    assert.equal(retrySummary.autoSimCleanupWarning, undefined);
  } finally {
    fsPromisesMod.rm = origRm;
    syncBuiltinESMExports();
    NgspiceCliDriver.prototype.runDeck = origRunDeck;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
