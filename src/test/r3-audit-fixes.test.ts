import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { solveNetEffectiveDcResistanceOhm } from '../core/pcb-copper-graph.js';
import type { CopperSegmentMm, PcbCopperPour, WorldPadMm } from '../core/pcb-geometry-deep.js';
import type { ParsedPcbGeometry, PcbNetRoutingStats, PcbViaMm } from '../core/pcb-layout-quality.js';
import {
  evaluatePostRoutePowerDrop,
  evaluateReturnPathContinuity,
  traceGroundReturnPath,
} from '../core/post-layout-parasitics.js';
import { resolveUnifiedReleaseOutcome } from '../core/signoff-ack.js';
import type { EdaDriverPort, TaskSpec } from '../core/types.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { judgeProject } from '../judge/five-layer-judge.js';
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

/**
 * Builds J1 (USB-C_SMD at x=1000 mil) + C1 (C0603 at x=1000+spacingMil mil).
 * - realCourtyards=true: exact 2.000x2.000mm embedded footprint courtyards (88 mil -> 0.235 mm gap < 0.40 mm FAIL; 100 mil -> 0.540 mm PASS)
 * - realCourtyards=false: fallback 2.000x2.000mm boxes (88 mil -> NEEDS_SIGN_OFF)
 * - withReturnHop=true: routes GND from J1.2 (L1) -> VIA1 -> L2 -> VIA2 -> C1.2 (L1), failing requireSameLayer return-path check
 */
function buildConnectorBoardEpcb2(spacingMil: number, realCourtyards: boolean, withReturnHop = false): string {
  const lines: string[] = [];
  if (realCourtyards) {
    lines.push(
      '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc"}|',
      '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
      '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
      '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
      '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603"}|',
      '{"type":"META","id":"META"}||{"title":"C0603"}|',
      '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
      '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    );
  }
  const c1x = 1000 + spacingMil;
  lines.push(
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    ...(realCourtyards ? ['{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc"}|'] : []),
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    ...(realCourtyards ? ['{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603"}|'] : []),
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":${c1x - 19.685},"endY":1000}|`,
  );
  if (withReturnHop) {
    lines.push(
      '{"type":"LINE","id":"gnd_l1_a"}||{"netName":"GND","layerId":1,"width":16,"startX":1019.685,"startY":1000,"endX":1019.685,"endY":1200}|',
      '{"type":"VIA","id":"via_g1"}||{"netName":"GND","centerX":1019.685,"centerY":1200,"holeDiameter":12,"viaDiameter":24}|',
      `{"type":"LINE","id":"gnd_l2_mid"}||{"netName":"GND","layerId":2,"width":16,"startX":1019.685,"startY":1200,"endX":${c1x + 19.685},"endY":1200}|`,
      `{"type":"VIA","id":"via_g2"}||{"netName":"GND","centerX":${c1x + 19.685},"centerY":1200,"holeDiameter":12,"viaDiameter":24}|`,
      `{"type":"LINE","id":"gnd_l1_b"}||{"netName":"GND","layerId":1,"width":16,"startX":${c1x + 19.685},"startY":1200,"endX":${c1x + 19.685},"endY":1000}|`,
    );
  } else {
    lines.push(
      `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":24,"startX":1000,"startY":1000,"endX":${c1x},"endY":1000}|`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function buildLdoBoardEpcb2(vbusWidthMil: number): string {
  // 10000 mil = 254 mm trace for VBUS_5V and 100-mil 254 mm trace for GND
  return [
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-ldo"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"p1"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-u1-ldo"}|',
    '{"type":"META","id":"META"}||{"title":"SOT-223"}|',
    '{"type":"PAD","id":"p2"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c2-ldo"}|',
    '{"type":"META","id":"META"}||{"title":"C0805"}|',
    '{"type":"PAD","id":"p3"}||{"num":"1","centerX":0,"centerY":0,"layerId":1,"defaultPad":{"width":40,"height":40}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,12000,0,12000,2000,0,2000]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-ldo"}|',
    '{"type":"COMPONENT","id":"cmp_u1"}||{"x":10500,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_u1_d"}||{"parentId":"cmp_u1","key":"Designator","value":"U1"}|',
    '{"type":"ATTR","id":"a_u1_f"}||{"parentId":"cmp_u1","key":"Footprint","value":"fp-u1-ldo"}|',
    '{"type":"COMPONENT","id":"cmp_c2"}||{"x":11200,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_c2_d"}||{"parentId":"cmp_c2","key":"Designator","value":"C2"}|',
    '{"type":"ATTR","id":"a_c2_f"}||{"parentId":"cmp_c2","key":"Footprint","value":"fp-c2-ldo"}|',
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":${vbusWidthMil},"startX":500,"startY":1000,"endX":10500,"endY":1000}|`,
    '{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":100,"startX":500,"startY":1000,"endX":10500,"endY":1000}|',
    '{"type":"LINE","id":"l_vdd"}||{"netName":"VDD_3V3","layerId":1,"width":40,"startX":10500,"startY":1000,"endX":11200,"endY":1000}|',
  ].join('\n');
}

function makeConnectorProbePayload(includePng: boolean) {
  const gerberBuf = makeCleanGerberZipBuf();
  const netlistObj = {
    version: '2.0.0',
    projectId: 'r3-connector-board',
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
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
  ].join('\n');
  const pnpText = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
    'C1,C0603,27.94mm,25.4mm,T,0,100nF',
  ].join('\n');
  return {
    projectUuid: 'r3-connector-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify(netlistObj),
    bomCsvText: bomText,
    ...(includePng ? { pngBase64: TINY_PNG_B64 } : {}),
    pcb: {
      pcbUuid: 'pcb-r3',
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

function makeLdoProbePayload(includePng = true) {
  const gerberBuf = makeCleanGerberZipBuf();
  const netlistObj = {
    version: '2.0.0',
    projectId: 'r3-ldo-board',
    components: {
      j1: {
        props: { Designator: 'J1', Value: 'USB-C', FootprintName: 'USB-C_SMD', 'Supplier Part': 'C165948' },
        pinInfoMap: {
          '1': { number: '1', name: 'VBUS', net: 'VBUS_5V' },
          '2': { number: '2', name: 'GND', net: 'GND' },
        },
      },
      u1: {
        props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223', 'Supplier Part': 'C6186' },
        pinInfoMap: {
          '1': { number: '1', name: 'GND', net: 'GND' },
          '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
          '3': { number: '3', name: 'VIN', net: 'VBUS_5V' },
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
    },
  };
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,U1,AMS1117-3.3,AMS1117-3.3,SOT-223,AMS1117-3.3,C6186',
    '1,C2,10uF 25V,10uF 25V,C0805,CL21A106KAFN3NE,C15850',
  ].join('\n');
  const pnpText = [
    'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
    'J1,USB-C_SMD,12.7mm,25.4mm,T,0,USB-C',
    'U1,SOT-223,25.4mm,25.4mm,T,0,AMS1117-3.3',
    'C2,C0805,35.0mm,25.4mm,T,0,10uF',
  ].join('\n');
  return {
    projectUuid: 'r3-ldo-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 3, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify(netlistObj),
    bomCsvText: bomText,
    ...(includePng ? { pngBase64: TINY_PNG_B64 } : {}),
    pcb: {
      pcbUuid: 'pcb-r3-ldo',
      pcbName: 'PCB1',
      componentDesignators: ['J1', 'U1', 'C2'],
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

function makeMockDriverFromPayload(payload: ReturnType<typeof makeConnectorProbePayload> | ReturnType<typeof makeLdoProbePayload>): EdaDriverPort {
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
      await hooks?.onOpen?.('r3-sid');
      try {
        return await fn('r3-sid');
      } finally {
        await hooks?.onClose?.('r3-sid', true);
      }
    },
  };
}

function makeSyntheticPcb(opts: {
  segments?: CopperSegmentMm[];
  pours?: PcbCopperPour[];
  worldPads?: WorldPadMm[];
  viasByNet?: Record<string, number>;
  vias?: PcbViaMm[];
}): ParsedPcbGeometry {
  const segments = opts.segments ?? [];
  const pours = opts.pours ?? [];
  const worldPads = opts.worldPads ?? [];
  const viasByNet = opts.viasByNet ?? {};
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
      viaCount: viasByNet[s.netName] ?? 0,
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
    totalVias: Object.values(viasByNet).reduce((a, b) => a + b, 0) + (opts.vias?.length ?? 0),
    globalMinTrackWidthMm: segments.length > 0 ? Math.min(...segments.map((s) => s.widthMm)) : null,
    globalMinViaHoleMm: null,
    boardOutlineMm: { widthMm: 300, heightMm: 250 },
    ...(opts.vias ? { vias: opts.vias } : {}),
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
      'echo {"ok":true,"value":{"sessionId":"r3-cli-sid"}}',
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
  open) echo '{"ok":true,"value":{"sessionId":"r3-cli-sid"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  *) echo '{"ok":true,"value":[]}' ;;
esac
`;
}

// ---------------------------------------------------------------------------
// 1. R3-01a: EISDIR on mechanical-fit.json & return-path.json
// ---------------------------------------------------------------------------
test('R3-01a: EISDIR writing mechanical-fit.json & return-path.json preserves computed results and fails closed as ERROR (exit 2)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-01a-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'board-r301a');
    const eprj3Path = await createMinimalProject(projDir, 'R301aFailBoard', buildConnectorBoardEpcb2(88, true, true));
    const driver = makeMockDriverFromPayload(makeConnectorProbePayload(true));
    const rpChecks = [
      {
        id: 'RP-R301A',
        netName: 'GND',
        fromDesignator: 'J1',
        fromPin: '2',
        toDesignator: 'C1',
        toPin: '2',
        requireSameLayer: true,
      },
    ];

    const runsRoot = path.join(tmp, 'runs');
    const auditOut = path.join(runsRoot, 'audit-eisdir');
    await mkdir(path.join(auditOut, 'artifacts', 'mechanical-fit.json'), { recursive: true });
    await mkdir(path.join(auditOut, 'artifacts', 'return-path.json'), { recursive: true });

    const audited = await auditProject({
      projectPath: eprj3Path,
      outDir: auditOut,
      includePcb: true,
      profile: 'strict',
      returnPathChecks: rpChecks,
      driver,
    });

    // Computed physical audits MUST remain populated (NOT nulled out by write error)
    assert.ok(audited.mechanicalFit, 'mechanicalFit must stay populated on write error');
    assert.equal(audited.mechanicalFit.status, 'FAIL');
    assert.equal(audited.mechanicalFit.physicalGateStatus, 'FAIL');
    assert.ok(audited.returnPathAudit, 'returnPathAudit must stay populated on write error');
    assert.equal(audited.returnPathAudit.status, 'FAIL');

    // Both write errors must be recorded and elevate physicalGateStatus & verdict to ERROR
    assert.ok(Array.isArray(audited.summary.artifactWriteErrors));
    assert.ok(
      audited.summary.artifactWriteErrors.some((e) => e.includes('artifacts/mechanical-fit.json')),
      `Expected mechanical-fit.json write error, got: ${JSON.stringify(audited.summary.artifactWriteErrors)}`,
    );
    assert.ok(
      audited.summary.artifactWriteErrors.some((e) => e.includes('artifacts/return-path.json')),
      `Expected return-path.json write error, got: ${JSON.stringify(audited.summary.artifactWriteErrors)}`,
    );
    assert.equal(audited.summary.physicalGateStatus, 'ERROR');
    assert.equal(audited.summary.verdict, 'ERROR');

    // exportVerifiedPcbaPack using audited.summary MUST block as BLOCKED_ERROR (exitCode 2) and emit zero ZIP
    const blockedZip = path.join(tmp, 'r301a-should-not-exist.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: blockedZip,
      profile: 'strict',
      auditResult: audited.summary,
      gerberZipPath: audited.report.artifacts.gerberPath,
      bomCsvPath: audited.report.artifacts.bomPath,
      pnpCsvPath: audited.report.artifacts.pickAndPlacePath,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'BLOCKED_ERROR');
    assert.equal(packed.exitCode, 2);
    assert.equal(packed.outZipPath, null);
    assert.equal(await fileExists(blockedZip), false, 'BLOCKED_ERROR must NOT create a ZIP on disk');

    // collectClosureFromRunsDir must classify the EISDIR audit as ERROR (not PASS or FAIL)
    const closure = await collectClosureFromRunsDir(runsRoot);
    assert.equal(closure.metrics.errorTrials, 1);
    assert.equal(closure.metrics.passedTrials, 0);
    assert.equal(closure.metrics.failedTrials, 0);

    // verifyBoardUnified with the same pre-created EISDIR dirs must report INFRA_ERROR
    const verifyOut = path.join(tmp, 'verify-eisdir');
    await mkdir(path.join(verifyOut, 'design-audit', 'artifacts', 'mechanical-fit.json'), { recursive: true });
    await mkdir(path.join(verifyOut, 'design-audit', 'artifacts', 'return-path.json'), { recursive: true });
    const verified = await verifyBoardUnified({
      projectPath: eprj3Path,
      outDir: verifyOut,
      includePcb: true,
      verifyLcsc: false,
      profile: 'strict',
      returnPathChecks: rpChecks,
      driver,
    });
    assert.equal(verified.physicalGateStatus, 'ERROR');
    assert.equal(verified.releaseStatus, 'INFRA_ERROR');
    assert.equal(verified.scorecard.overallGate, 'INFRA_ERROR');
    assert.ok(verified.artifactWriteErrors?.some((e) => e.includes('artifacts/mechanical-fit.json')));
    assert.ok(verified.artifactWriteErrors?.some((e) => e.includes('artifacts/return-path.json')));

    // audit-certificate.html must explicitly disclose PHYSICAL_ARTIFACT_WRITE_ERROR
    const certHtml = await readFile(audited.summary.certificateHtmlPath, 'utf8');
    assert.ok(certHtml.includes('PHYSICAL_ARTIFACT_WRITE_ERROR'), 'audit-certificate.html must contain PHYSICAL_ARTIFACT_WRITE_ERROR');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. R3-01b: returnPathStatus === 'FAIL' without returnPathAudit
// ---------------------------------------------------------------------------
test('R3-01b: returnPathStatus=FAIL without returnPathAudit blocks derivePhysicalGate and exportVerifiedPcbaPack (BLOCKED_FAIL, exit 1)', async () => {
  const gate = derivePhysicalGate({ returnPathStatus: 'FAIL', returnPathAudit: undefined });
  assert.equal(gate.physicalGateStatus, 'FAIL');
  assert.deepEqual(gate.physicalFailureDimensions, ['works']);
  assert.ok(gate.physicalBlockingReasons.some((r) => r.includes('returnPathStatus=FAIL')));

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-01b-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'clean-board');
    const eprj3Path = await createMinimalProject(projDir, 'CleanRpStatus', buildConnectorBoardEpcb2(100, true, false));
    const driver = makeMockDriverFromPayload(makeConnectorProbePayload(true));

    const cleanAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'clean-audit'),
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.equal(cleanAudit.summary.verdict, 'PASS');

    // Simulate a summary where returnPathAudit detail object was omitted/stripped, leaving only returnPathStatus: 'FAIL'
    const summaryWithRpFail: AuditSummaryRecord = {
      ...cleanAudit.summary,
      verdict: 'PASS',
      fiveLayerVerdict: 'PASS',
      physicalGateStatus: undefined,
      physicalBlockingReasons: undefined,
      returnPathAudit: undefined,
      returnPathStatus: 'FAIL',
    };

    const outZip = path.join(tmp, 'r301b-blocked.zip');
    const packed = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: outZip,
      profile: 'strict',
      auditResult: summaryWithRpFail,
      gerberZipPath: cleanAudit.report.artifacts.gerberPath,
      bomCsvPath: cleanAudit.report.artifacts.bomPath,
      pnpCsvPath: cleanAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(packed.allowed, false);
    assert.equal(packed.status, 'BLOCKED_FAIL');
    assert.equal(packed.exitCode, 1);
    assert.equal(packed.outZipPath, null);
    assert.equal(await fileExists(outZip), false, 'returnPathStatus=FAIL must NOT write ZIP');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. R3-02a: Broken power trace KCL auto-picker never downgrades risk
// ---------------------------------------------------------------------------
test('R3-02a: fragmented power trace never downgrades IR drop risk or promotes to solved_network; explicit open terminals flagged', () => {
  const width20MilMm = 0.508; // 20 mil

  // Case A: ~83 mV intact WARN boundary (85 mm x 20 mil @ 1A + co-located GND pour -> halving would cross 50 mV PASS!)
  const gndPour85: PcbCopperPour = {
    id: 'pour_gnd_85',
    name: 'GND_POUR',
    netName: 'GND',
    layerId: 2,
    areaMm2: 850,
    hasPouredResult: true,
    polygonMm: [
      [0, -5],
      [85, -5],
      [85, 5],
      [0, 5],
    ],
  };
  const intact85 = makeSyntheticPcb({
    segments: [{ netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 85, y2Mm: 0, widthMm: width20MilMm }],
    pours: [gndPour85],
  });
  const intact85Eval = evaluatePostRoutePowerDrop({ pcb: intact85, loadCurrentByNetA: { VBUS_5V: 1 } });
  const intact85Chk = intact85Eval.powerDropChecks[0]!;
  assert.equal(intact85Eval.status, 'WARN');
  assert.equal(intact85Chk.status, 'WARN');
  assert.equal(intact85Chk.evidenceLevel, 'solved_network');
  assert.ok(
    intact85Chk.irDropMv > 78 && intact85Chk.irDropMv < 88,
    `Expected intact ~83mV WARN, got ${intact85Chk.irDropMv}mV`,
  );

  // Break VBUS_5V into two disconnected halves (0..42 mm and 43..85 mm; 1 mm open gap)
  const broken85 = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 42, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 43, y1Mm: 0, x2Mm: 85, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour85],
  });
  const sol85 = solveNetEffectiveDcResistanceOhm(broken85, 'VBUS_5V');
  assert.equal(sol85.solved, false);
  assert.equal(sol85.fragmented, true);
  assert.equal(sol85.componentCount, 2);
  assert.equal(sol85.evidenceLevel, 'heuristic_estimate');
  assert.equal(sol85.estimationMethod, 'series_upper_bound');

  const broken85Eval = evaluatePostRoutePowerDrop({ pcb: broken85, loadCurrentByNetA: { VBUS_5V: 1 } });
  const broken85Chk = broken85Eval.powerDropChecks[0]!;
  assert.equal(broken85Eval.status, 'WARN', 'Broken trace must NEVER downgrade WARN to PASS');
  assert.equal(broken85Chk.status, 'WARN');
  assert.equal(broken85Eval.evidenceLevel, 'heuristic_estimate');
  assert.equal(broken85Chk.evidenceLevel, 'heuristic_estimate');
  assert.ok(
    broken85Eval.findings.some((f) => f.code === 'POST_LAYOUT_NET_FRAGMENTED'),
    'Expected POST_LAYOUT_NET_FRAGMENTED finding',
  );
  assert.ok(
    broken85Chk.irDropMv >= intact85Chk.irDropMv * 0.9,
    `IR drop must NOT halve when trace breaks: intact=${intact85Chk.irDropMv}mV vs broken=${broken85Chk.irDropMv}mV`,
  );

  // Case B: 254 mm (10000 mil) x 20 mil VBUS_5V @ 1A + co-located GND broken into two disconnected halves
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
  const intact254 = makeSyntheticPcb({
    segments: [{ netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm }],
    pours: [gndPour254],
  });
  const intact254Eval = evaluatePostRoutePowerDrop({ pcb: intact254, loadCurrentByNetA: { VBUS_5V: 1 } });
  const intact254Chk = intact254Eval.powerDropChecks[0]!;
  assert.equal(intact254Chk.evidenceLevel, 'solved_network');

  const broken254 = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 126.5, y2Mm: 0, widthMm: width20MilMm },
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 127.5, y1Mm: 0, x2Mm: 254, y2Mm: 0, widthMm: width20MilMm },
    ],
    pours: [gndPour254],
  });
  const sol254 = solveNetEffectiveDcResistanceOhm(broken254, 'VBUS_5V');
  assert.equal(sol254.solved, false);
  assert.equal(sol254.fragmented, true);
  assert.equal(sol254.componentCount, 2);
  assert.equal(sol254.evidenceLevel, 'heuristic_estimate');
  assert.equal(sol254.estimationMethod, 'series_upper_bound');

  const broken254Eval = evaluatePostRoutePowerDrop({ pcb: broken254, loadCurrentByNetA: { VBUS_5V: 1 } });
  const broken254Chk = broken254Eval.powerDropChecks[0]!;
  assert.equal(broken254Eval.status, 'WARN');
  assert.equal(broken254Chk.status, 'WARN');
  assert.equal(broken254Chk.evidenceLevel, 'heuristic_estimate');
  assert.ok(broken254Eval.findings.some((f) => f.code === 'POST_LAYOUT_NET_FRAGMENTED'));
  assert.ok(
    broken254Chk.irDropMv >= intact254Chk.irDropMv * 0.9,
    `254mm broken IR drop must NOT halve: intact=${intact254Chk.irDropMv}mV vs broken=${broken254Chk.irDropMv}mV`,
  );

  // Case C: explicit disconnected sourceNode/loadNode terminals -> disconnectedExplicitTerminals: true, resistanceOhm: null
  const explicitOpen = solveNetEffectiveDcResistanceOhm(broken254, 'VBUS_5V', {
    sourceNode: { xMm: 0, yMm: 0, layerId: 1 },
    loadNode: { xMm: 254, yMm: 0, layerId: 1 },
  });
  assert.equal(explicitOpen.disconnectedExplicitTerminals, true);
  assert.equal(explicitOpen.solved, false);
  assert.equal(explicitOpen.resistanceOhm, null);
});

// ---------------------------------------------------------------------------
// 4. R3-02b: Remote isolated GND stub rejected as solved_network
// ---------------------------------------------------------------------------
test('R3-02b: remote isolated GND stub is marked remote_unverified + heuristic_estimate + WARN (never PASS + solved_network)', () => {
  // Exact prompt geometry: power trace x=0..100, y=0 + isolated 10mm GND stub at x=1000..1010, y=200
  const remotePcb = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 100, y2Mm: 0, widthMm: 2.0 },
      { netName: 'GND', layerId: 2, x1Mm: 1000, y1Mm: 200, x2Mm: 1010, y2Mm: 200, widthMm: 2.0 },
    ],
  });
  const res = evaluatePostRoutePowerDrop({ pcb: remotePcb, loadCurrentByNetA: { VBUS_5V: 1 } });
  const chk = res.powerDropChecks[0]!;
  assert.equal(chk.returnPathStatus, 'remote_unverified');
  assert.equal(chk.evidenceLevel, 'heuristic_estimate');
  assert.equal(chk.status, 'WARN');
  assert.equal(res.status, 'WARN');
  assert.equal(res.evidenceLevel, 'heuristic_estimate');
  assert.ok(
    res.findings.some((f) => f.code === 'POST_LAYOUT_IR_DROP' && f.message.includes('remote_unverified')),
    `Expected remote_unverified diagnostic, got: ${JSON.stringify(res.findings)}`,
  );

  // Short low-inductance control (loopL < 80nH, IR drop < 50mV): remote GND still blocks PASS -> WARN; co-located GND -> PASS + solved_network
  const shortRemotePcb = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 25, y2Mm: 0, widthMm: 2.0 },
      { netName: 'GND', layerId: 2, x1Mm: 1000, y1Mm: 200, x2Mm: 1010, y2Mm: 200, widthMm: 2.0 },
    ],
  });
  const shortRemoteRes = evaluatePostRoutePowerDrop({ pcb: shortRemotePcb, loadCurrentByNetA: { VBUS_5V: 1 } });
  assert.equal(shortRemoteRes.powerDropChecks[0]?.returnPathStatus, 'remote_unverified');
  assert.equal(shortRemoteRes.powerDropChecks[0]?.evidenceLevel, 'heuristic_estimate');
  assert.equal(shortRemoteRes.powerDropChecks[0]?.status, 'WARN');
  assert.equal(shortRemoteRes.status, 'WARN');

  const localPcb = makeSyntheticPcb({
    segments: [
      { netName: 'VBUS_5V', layerId: 1, x1Mm: 0, y1Mm: 0, x2Mm: 25, y2Mm: 0, widthMm: 2.0 },
      { netName: 'GND', layerId: 2, x1Mm: 0, y1Mm: 2, x2Mm: 25, y2Mm: 2, widthMm: 2.0 },
    ],
  });
  const localRes = evaluatePostRoutePowerDrop({ pcb: localPcb, loadCurrentByNetA: { VBUS_5V: 1 } });
  const localChk = localRes.powerDropChecks[0]!;
  assert.equal(localChk.returnPathStatus, 'nodal_solved');
  assert.equal(localChk.evidenceLevel, 'solved_network');
  assert.equal(localChk.status, 'PASS');
  assert.equal(localRes.status, 'PASS');
});

// ---------------------------------------------------------------------------
// 5. R3-03: judgeProject({ includePcb: true }) injects PCB parasitics into real NGspice
// ---------------------------------------------------------------------------
test('R3-03: judgeProject({ includePcb: true }) injects PCB R_pcb_trace into live NGspice (5-mil FAIL vs 50-mil PASS)', async (t) => {
  const det = await detectNgspice();
  if (!det.available) {
    t.skip('ngspice binary not installed on host');
    return;
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-03-'));
  try {
    const task: TaskSpec = {
      id: 'R3-03-PCB-PARASITIC-LDO',
      title: 'Verify PCB trace resistance injection into live NGspice LDO simulation',
      category: 'T10_INDUSTRIAL_SI_PI_EMC',
      difficulty: 'hard',
      fixtureName: 'synthetic-ldo',
      eprj3Filename: 'LdoBoard.eprj3',
      prompt: 'Check LDO output regulation under post-layout copper parasitics.',
      assertions: {
        requiredDesignators: ['J1', 'U1', 'C2'],
        connections: [],
        noShorts: [],
        bomConstraints: [],
        physicsSim: {
          groundNet: 'GND',
          activePowerChecks: [
            {
              id: 'ldo-pcb',
              description: '5V -> AMS1117-3.3 @ 1A with PCB VBUS_5V+GND trace parasitics',
              vinVolts: 5.0,
              vinRippleVpp: 0,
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
    };
    const driver = makeMockDriverFromPayload(makeLdoProbePayload(true));

    // Narrow 5-mil 254mm VBUS_5V (~0.98 Ohm) + 100-mil 254mm GND (~0.05 Ohm) -> ~1.03V drop -> LDO drops out (< 3.15V) -> FAIL
    const narrowEprj3 = await createMinimalProject(path.join(tmp, 'narrow-board'), 'LdoBoard', buildLdoBoardEpcb2(5));
    const narrowOut = path.join(tmp, 'judge-narrow');
    const narrowReport = await judgeProject({
      eprj3Path: narrowEprj3,
      outDir: narrowOut,
      task,
      includePcb: true,
      driver,
    });
    assert.equal(narrowReport.verdict, 'FAIL', `Expected narrow 5-mil board FAIL, got ${narrowReport.verdict}`);
    const narrowL4 = narrowReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    assert.ok(narrowL4);
    assert.equal(narrowL4.metrics.parasiticInjected, true);
    assert.ok(
      typeof narrowL4.metrics.simEngine === 'string' && narrowL4.metrics.simEngine.startsWith('ngspice'),
      `Expected live ngspice engine, got ${String(narrowL4.metrics.simEngine)}`,
    );
    assert.ok(
      narrowL4.findings.some((f) => f.code === 'SIM_ACTIVE_POWER_VIOLATION'),
      `Expected SIM_ACTIVE_POWER_VIOLATION, got ${JSON.stringify(narrowL4.findings)}`,
    );
    const narrowParCir = await readFile(path.join(narrowOut, 'artifacts', 'active-ldo-pcb-parasitic.cir'), 'utf8');
    assert.match(narrowParCir, /^R_pcb_trace\s+vin\b/m, 'Generated active deck must contain injected R_pcb_trace');

    // Wide 50-mil 254mm VBUS_5V (~0.10 Ohm) + 100-mil 254mm GND (~0.05 Ohm) -> ~0.15V drop -> regulated (~3.29V) -> PASS
    const wideEprj3 = await createMinimalProject(path.join(tmp, 'wide-board'), 'LdoBoard', buildLdoBoardEpcb2(50));
    const wideOut = path.join(tmp, 'judge-wide');
    const wideReport = await judgeProject({
      eprj3Path: wideEprj3,
      outDir: wideOut,
      task,
      includePcb: true,
      driver,
    });
    assert.equal(wideReport.verdict, 'PASS', `Expected wide 50-mil board PASS, got ${JSON.stringify(wideReport.layers)}`);
    const wideL4 = wideReport.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    assert.ok(wideL4);
    assert.equal(wideL4.metrics.parasiticInjected, true);
    const wideParCir = await readFile(path.join(wideOut, 'artifacts', 'active-ldo-pcb-parasitic.cir'), 'utf8');
    assert.match(wideParCir, /^R_pcb_trace\s+vin\b/m);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. R3-04a: Intermediate plated THT pad layerId=12 consistency
// ---------------------------------------------------------------------------
test('R3-04a: intermediate plated THT pad (layerId=12) bridges L1<->L2 consistently in KCL & return-path; other-net THT pad never bridges', () => {
  const bridgedPcb = makeSyntheticPcb({
    segments: [
      { netName: 'GND', layerId: 1, x1Mm: 10, y1Mm: 10, x2Mm: 20, y2Mm: 10, widthMm: 0.5 },
      { netName: 'GND', layerId: 2, x1Mm: 20, y1Mm: 10, x2Mm: 30, y2Mm: 10, widthMm: 0.5 },
    ],
    worldPads: [
      makePad('U1', '1', 1, 10, 10),
      makePad('TP1', '1', 12, 20, 10), // intermediate plated THT pad contacted by GND on L1 & L2
      makePad('J1', '1', 2, 30, 10),
    ],
  });

  // 1. KCL conductance solver and return-path tracer MUST agree (single connected component, 1 layer transition)
  const kcl = solveNetEffectiveDcResistanceOhm(bridgedPcb, 'GND');
  assert.equal(kcl.solved, true);
  assert.equal(kcl.componentCount, 1);
  assert.equal(kcl.evidenceLevel, 'solved_network');
  assert.ok(kcl.resistanceOhm !== null && kcl.resistanceOhm > 0);

  const rpAllowHop = traceGroundReturnPath(bridgedPcb, {
    id: 'RP-THT-ALLOW',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    requireSameLayer: false,
  });
  assert.equal(rpAllowHop.connected, true);
  assert.equal(rpAllowHop.layerTransitions, 1);
  assert.deepEqual(rpAllowHop.layersTraversed, [1, 2]);
  assert.equal(rpAllowHop.evidenceLevel, 'verified_physical');
  assert.equal(rpAllowHop.passed, true);

  // 2. requireSameLayer: true -> passed: false + RETURN_PATH_LAYER_HOP
  const rpStrict = evaluateReturnPathContinuity(bridgedPcb, [
    {
      id: 'RP-THT-STRICT',
      netName: 'GND',
      fromDesignator: 'U1',
      fromPin: '1',
      toDesignator: 'J1',
      toPin: '1',
      requireSameLayer: true,
    },
  ]);
  assert.equal(rpStrict.status, 'FAIL');
  assert.equal(rpStrict.passed, false);
  assert.equal(rpStrict.traces[0]?.connected, true);
  assert.equal(rpStrict.traces[0]?.passed, false);
  assert.equal(rpStrict.traces[0]?.layerTransitions, 1);
  assert.ok(rpStrict.findings.some((f) => f.code === 'RETURN_PATH_LAYER_HOP'));

  // 3. Untouched THT pad on another net MUST NOT bridge L1 and L2 GND pours or segments
  const otherNetPourPcb = makeSyntheticPcb({
    segments: [
      { netName: 'SIG_OTHER', layerId: 1, x1Mm: 20, y1Mm: 10, x2Mm: 20, y2Mm: 18, widthMm: 0.25 },
    ],
    pours: [
      {
        id: 'gnd_l1',
        name: 'GND_L1',
        netName: 'GND',
        layerId: 1,
        areaMm2: 800,
        hasPouredResult: true,
        polygonMm: [
          [0, 0],
          [40, 0],
          [40, 20],
          [0, 20],
        ],
      },
      {
        id: 'gnd_l2',
        name: 'GND_L2',
        netName: 'GND',
        layerId: 2,
        areaMm2: 800,
        hasPouredResult: true,
        polygonMm: [
          [0, 0],
          [40, 0],
          [40, 20],
          [0, 20],
        ],
      },
    ],
    worldPads: [
      makePad('U1', '1', 1, 5, 10),
      makePad('H_SIG', '1', 12, 20, 10), // belongs to SIG_OTHER, must NOT stitch GND L1<->L2
      makePad('J1', '1', 2, 35, 10),
    ],
  });
  const otherKcl = solveNetEffectiveDcResistanceOhm(otherNetPourPcb, 'GND');
  assert.equal(otherKcl.solved, false);
  assert.equal(otherKcl.componentCount, 2);
  const otherRp = traceGroundReturnPath(otherNetPourPcb, {
    id: 'RP-OTHER-NET-THT',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    requireSameLayer: false,
  });
  assert.equal(otherRp.connected, false);
  assert.equal(otherRp.passed, false);
});

// ---------------------------------------------------------------------------
// 7. R3-04b: Unpoured copper outline (hasPouredResult: false) ignored
// ---------------------------------------------------------------------------
test('R3-04b: unpoured copper outline (hasPouredResult: false) is ignored; identical poured outline connects cleanly', () => {
  const makeBoard = (hasPouredResult: boolean) =>
    makeSyntheticPcb({
      segments: [{ netName: 'VBUS_5V', layerId: 1, x1Mm: 10, y1Mm: 10, x2Mm: 30, y2Mm: 10, widthMm: 0.508 }],
      pours: [
        {
          id: 'pour_gnd',
          name: 'GND_PLANE',
          netName: 'GND',
          layerId: 2,
          areaMm2: 800,
          hasPouredResult,
          polygonMm: [
            [0, 0],
            [40, 0],
            [40, 20],
            [0, 20],
          ],
        },
      ],
      worldPads: [makePad('U1', '1', 2, 10, 10), makePad('J1', '1', 2, 30, 10)],
    });

  // Unpoured outline (hasPouredResult: false) -> disconnected return path + missing_unverified power drop
  const unpoured = makeBoard(false);
  const rpUnpoured = traceGroundReturnPath(unpoured, {
    id: 'RP-UNPOURED',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    requireSameLayer: true,
  });
  assert.equal(rpUnpoured.connected, false);
  assert.equal(rpUnpoured.passed, false);
  assert.match(rpUnpoured.reason, /unpoured|hasPouredResult=false/i);

  const piUnpoured = evaluatePostRoutePowerDrop({ pcb: unpoured, loadCurrentByNetA: { VBUS_5V: 1 } });
  assert.equal(piUnpoured.powerDropChecks[0]?.returnPathStatus, 'missing_unverified');
  assert.equal(piUnpoured.powerDropChecks[0]?.returnResistanceOhm, null);
  assert.equal(piUnpoured.powerDropChecks[0]?.evidenceLevel, 'heuristic_estimate');
  assert.equal(piUnpoured.status, 'WARN');

  // Identical pour with hasPouredResult: true -> connected return path + solid_pour_verified PASS
  const poured = makeBoard(true);
  const rpPoured = traceGroundReturnPath(poured, {
    id: 'RP-POURED',
    netName: 'GND',
    fromDesignator: 'U1',
    fromPin: '1',
    toDesignator: 'J1',
    toPin: '1',
    requireSameLayer: true,
  });
  assert.equal(rpPoured.connected, true);
  assert.equal(rpPoured.passed, true);
  assert.equal(rpPoured.layerTransitions, 0);
  assert.equal(rpPoured.evidenceLevel, 'verified_physical');

  const piPoured = evaluatePostRoutePowerDrop({ pcb: poured, loadCurrentByNetA: { VBUS_5V: 1 } });
  assert.equal(piPoured.powerDropChecks[0]?.returnPathStatus, 'solid_pour_verified');
  assert.equal(piPoured.powerDropChecks[0]?.evidenceLevel, 'solved_network');
  assert.equal(piPoured.status, 'PASS');
});

// ---------------------------------------------------------------------------
// 8. R3-05: Full 6-case Codex P4 Matrix + CLI exit code mapping
// ---------------------------------------------------------------------------
test('R3-05: full 6-case Codex P4 matrix holds across auditProject, verifyBoardUnified, exportVerifiedPcbaPack, collectClosureFromRunsDir & CLI verify-board', async () => {
  // Verify pure resolveUnifiedReleaseOutcome 5-state precedence directly
  assert.deepEqual(
    resolveUnifiedReleaseOutcome({ fiveLayerVerdict: 'ERROR', physicalGateStatus: 'FAIL' }),
    { releaseStatus: 'INFRA_ERROR', auditVerdict: 'ERROR', exitCode: 2 },
  );
  assert.deepEqual(
    resolveUnifiedReleaseOutcome({ fiveLayerVerdict: 'INCONCLUSIVE', physicalGateStatus: 'FAIL' }),
    { releaseStatus: 'NOT_READY', auditVerdict: 'FAIL', exitCode: 1 },
  );
  assert.deepEqual(
    resolveUnifiedReleaseOutcome({ fiveLayerVerdict: 'INCONCLUSIVE', physicalGateStatus: 'NEEDS_SIGN_OFF' }),
    { releaseStatus: 'INCONCLUSIVE', auditVerdict: 'INCONCLUSIVE', exitCode: 2 },
  );
  assert.deepEqual(
    resolveUnifiedReleaseOutcome({ fiveLayerVerdict: 'PASS', physicalGateStatus: 'NEEDS_SIGN_OFF' }),
    { releaseStatus: 'NEEDS_SIGN_OFF', auditVerdict: 'FAIL', exitCode: 1 },
  );
  assert.deepEqual(
    resolveUnifiedReleaseOutcome({ fiveLayerVerdict: 'PASS', physicalGateStatus: 'PASS' }),
    { releaseStatus: 'READY', auditVerdict: 'PASS', exitCode: 0 },
  );

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-05-matrix-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    // Prepare stub CLI binaries (with PNG and without PNG) to test real CLI verify-board exit codes
    const formatPath = path.join(tmp, 'format-ok.json');
    await writeFile(
      formatPath,
      JSON.stringify({ ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } }),
      'utf8',
    );
    const makeStubCli = async (tag: string, includePng: boolean): Promise<string> => {
      const probePath = path.join(tmp, `probe-${tag}.json`);
      await writeFile(probePath, JSON.stringify({ ok: true, value: makeConnectorProbePayload(includePng) }), 'utf8');
      const stubPath = path.join(tmp, process.platform === 'win32' ? `stub-${tag}.cmd` : `stub-${tag}.sh`);
      await writeFile(stubPath, buildStubCliScript(probePath, formatPath), { mode: 0o700 });
      return stubPath;
    };
    const stubPng = await makeStubCli('png', true);
    const stubNoPng = await makeStubCli('nopng', false);

    const boards = {
      clean100: await createMinimalProject(path.join(tmp, 'b-clean100'), 'Clean100', buildConnectorBoardEpcb2(100, true, false)),
      fail88: await createMinimalProject(path.join(tmp, 'b-fail88'), 'Fail88', buildConnectorBoardEpcb2(88, true, false)),
      fallback88: await createMinimalProject(path.join(tmp, 'b-fallback88'), 'Fallback88', buildConnectorBoardEpcb2(88, false, false)),
    };

    const matrix: Array<{
      id: string;
      eprj3Path: string;
      includePng: boolean;
      expectAudit: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
      expectVerify: 'READY' | 'NOT_READY' | 'NEEDS_SIGN_OFF' | 'INCONCLUSIVE';
      expectPackStatus: 'READY' | 'BLOCKED_FAIL' | 'NEEDS_SIGN_OFF' | 'BLOCKED_INCONCLUSIVE';
      expectPackAllowed: boolean;
      expectExit: 0 | 1 | 2;
      expectClosure: { passed: number; failed: number; inconclusive: number; error: number };
    }> = [
      {
        id: 'clean100-png',
        eprj3Path: boards.clean100,
        includePng: true,
        expectAudit: 'PASS',
        expectVerify: 'READY',
        expectPackStatus: 'READY',
        expectPackAllowed: true,
        expectExit: 0,
        expectClosure: { passed: 1, failed: 0, inconclusive: 0, error: 0 },
      },
      {
        id: 'clean100-nopng',
        eprj3Path: boards.clean100,
        includePng: false,
        expectAudit: 'INCONCLUSIVE',
        expectVerify: 'INCONCLUSIVE',
        expectPackStatus: 'BLOCKED_INCONCLUSIVE',
        expectPackAllowed: false,
        expectExit: 2,
        expectClosure: { passed: 0, failed: 0, inconclusive: 1, error: 0 },
      },
      {
        id: 'fail88-png',
        eprj3Path: boards.fail88,
        includePng: true,
        expectAudit: 'FAIL',
        expectVerify: 'NOT_READY',
        expectPackStatus: 'BLOCKED_FAIL',
        expectPackAllowed: false,
        expectExit: 1,
        expectClosure: { passed: 0, failed: 1, inconclusive: 0, error: 0 },
      },
      {
        id: 'fail88-nopng',
        eprj3Path: boards.fail88,
        includePng: false,
        expectAudit: 'FAIL',
        expectVerify: 'NOT_READY',
        expectPackStatus: 'BLOCKED_FAIL',
        expectPackAllowed: false,
        expectExit: 1,
        expectClosure: { passed: 0, failed: 1, inconclusive: 0, error: 0 },
      },
      {
        id: 'fallback88-png',
        eprj3Path: boards.fallback88,
        includePng: true,
        expectAudit: 'FAIL',
        expectVerify: 'NEEDS_SIGN_OFF',
        expectPackStatus: 'NEEDS_SIGN_OFF',
        expectPackAllowed: false,
        expectExit: 1,
        expectClosure: { passed: 0, failed: 1, inconclusive: 0, error: 0 },
      },
      {
        id: 'fallback88-nopng',
        eprj3Path: boards.fallback88,
        includePng: false,
        expectAudit: 'INCONCLUSIVE',
        expectVerify: 'INCONCLUSIVE',
        expectPackStatus: 'BLOCKED_INCONCLUSIVE',
        expectPackAllowed: false,
        expectExit: 2,
        expectClosure: { passed: 0, failed: 0, inconclusive: 1, error: 0 },
      },
    ];

    const fakeRepoRoot = path.join(tmp, 'cli-repo-root');
    await mkdir(fakeRepoRoot, { recursive: true });

    for (const c of matrix) {
      const driver = makeMockDriverFromPayload(makeConnectorProbePayload(c.includePng));
      const caseRunRoot = path.join(tmp, 'runs', c.id);
      const auditOut = path.join(caseRunRoot, 'audit');

      // 1. auditProject
      const audited = await auditProject({
        projectPath: c.eprj3Path,
        outDir: auditOut,
        includePcb: true,
        profile: 'strict',
        driver,
      });
      assert.equal(audited.summary.verdict, c.expectAudit, `[${c.id}] auditProject verdict mismatch`);

      // 2. verifyBoardUnified
      const verified = await verifyBoardUnified({
        projectPath: c.eprj3Path,
        outDir: path.join(tmp, 'verify', c.id),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      assert.equal(verified.releaseStatus, c.expectVerify, `[${c.id}] verifyBoardUnified releaseStatus mismatch`);

      // 3. exportVerifiedPcbaPack
      const outZip = path.join(tmp, 'packs', `${c.id}.zip`);
      const packed = await exportVerifiedPcbaPack({
        projectPath: c.eprj3Path,
        outZipPath: outZip,
        profile: 'strict',
        includePcb: true,
        driver,
      });
      assert.equal(packed.allowed, c.expectPackAllowed, `[${c.id}] pack allowed mismatch`);
      assert.equal(packed.status, c.expectPackStatus, `[${c.id}] pack status mismatch`);
      assert.equal(packed.exitCode, c.expectExit, `[${c.id}] pack exitCode mismatch`);
      assert.equal(await fileExists(outZip), c.expectPackAllowed, `[${c.id}] pack ZIP disk presence mismatch`);

      // 4. collectClosureFromRunsDir
      const closure = await collectClosureFromRunsDir(caseRunRoot);
      assert.equal(closure.metrics.passedTrials, c.expectClosure.passed, `[${c.id}] closure passedTrials`);
      assert.equal(closure.metrics.failedTrials, c.expectClosure.failed, `[${c.id}] closure failedTrials`);
      assert.equal(closure.metrics.inconclusiveTrials, c.expectClosure.inconclusive, `[${c.id}] closure inconclusiveTrials`);
      assert.equal(closure.metrics.errorTrials, c.expectClosure.error, `[${c.id}] closure errorTrials`);

      // 5. Real CLI verify-board exit code mapping via dispatchCommand
      process.env.EDA_BENCH_CLI = c.includePng ? stubPng : stubNoPng;
      console.log = () => {};
      const cliExit = await dispatchCommand(
        parseCliArgs([
          'verify-board',
          '--project',
          c.eprj3Path,
          '--include-pcb',
          '--no-verify-lcsc',
          '--profile',
          'strict',
          '--out',
          path.join(tmp, 'cli-verify', c.id),
        ]),
        fakeRepoRoot,
      );
      console.log = origLog;
      assert.equal(cliExit, c.expectExit, `[${c.id}] CLI verify-board exit code mismatch`);
    }

    // Also verify CLI verify-board returns exit 2 on INFRA_ERROR (missing CLI executable)
    process.env.EDA_BENCH_CLI = path.join(tmp, 'missing-lceda-cli');
    console.log = () => {};
    const infraExit = await dispatchCommand(
      parseCliArgs([
        'verify-board',
        '--project',
        boards.clean100,
        '--include-pcb',
        '--no-verify-lcsc',
        '--profile',
        'strict',
        '--out',
        path.join(tmp, 'cli-verify', 'infra-err'),
      ]),
      fakeRepoRoot,
    );
    console.log = origLog;
    assert.equal(infraExit, 2, 'CLI verify-board must return exit 2 on INFRA_ERROR');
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
// 9. P14: Uppercase .EPRJ3 in auditProject (file & dir) + exportVerifiedPcbaPack
// ---------------------------------------------------------------------------
test('P14: uppercase .EPRJ3 filename resolves cleanly in auditProject (explicit file & parent dir) and exportVerifiedPcbaPack', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-p14-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  try {
    const projDir = path.join(tmp, 'probe-upper');
    const lowerEprj3 = await createMinimalProject(projDir, 'Probe', buildConnectorBoardEpcb2(100, true, false));
    const upperEprj3 = path.join(projDir, 'Probe.EPRJ3');
    // Two-step rename ensures directory entry casing updates even on case-insensitive filesystems (macOS APFS)
    await rename(lowerEprj3, `${upperEprj3}.tmp`);
    await rename(`${upperEprj3}.tmp`, upperEprj3);

    const driver = makeMockDriverFromPayload(makeConnectorProbePayload(true));

    // 1. auditProject with explicit uppercase .EPRJ3 file path
    const auditFile = await auditProject({
      projectPath: upperEprj3,
      outDir: path.join(tmp, 'audit-file'),
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.equal(auditFile.summary.verdict, 'PASS');
    assert.equal(auditFile.summary.projectName, 'Probe');

    // 2. auditProject with parent directory containing Probe.EPRJ3
    const auditDir = await auditProject({
      projectPath: projDir,
      outDir: path.join(tmp, 'audit-dir'),
      includePcb: true,
      profile: 'strict',
      driver,
    });
    assert.equal(auditDir.summary.verdict, 'PASS');
    assert.equal(auditDir.summary.projectName, 'Probe');

    // 3. exportVerifiedPcbaPack with explicit uppercase .EPRJ3 file path
    const zipFromFile = path.join(tmp, 'probe-file.zip');
    const packFile = await exportVerifiedPcbaPack({
      projectPath: upperEprj3,
      outZipPath: zipFromFile,
      profile: 'strict',
      includePcb: true,
      driver,
    });
    assert.equal(packFile.allowed, true, `Unexpected block: ${packFile.blockingReasons.join('; ')}`);
    assert.equal(packFile.status, 'READY');
    assert.equal(packFile.exitCode, 0);
    assert.equal(packFile.manifest?.projectName, 'Probe');
    assert.equal((await verifyPcbaPackZip(zipFromFile)).valid, true);

    // 4. exportVerifiedPcbaPack with parent directory containing Probe.EPRJ3
    const zipFromDir = path.join(tmp, 'probe-dir.zip');
    const packDir = await exportVerifiedPcbaPack({
      projectPath: projDir,
      outZipPath: zipFromDir,
      profile: 'strict',
      includePcb: true,
      driver,
    });
    assert.equal(packDir.allowed, true, `Unexpected block: ${packDir.blockingReasons.join('; ')}`);
    assert.equal(packDir.status, 'READY');
    assert.equal(packDir.exitCode, 0);
    assert.equal(packDir.manifest?.projectName, 'Probe');
    assert.equal((await verifyPcbaPackZip(zipFromDir)).valid, true);
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 10. P15: Auto-waveform NGspice timeout explicit disclosure
// ---------------------------------------------------------------------------
test('P15: auto-waveform NGspice timeout sets autoSimEngine=ngspice-error, autoSimInfraError=true & discloses ngspice-error in audit-certificate.html', async (t) => {
  const det = await detectNgspice();
  if (!det.available) {
    t.skip('ngspice binary not installed on host');
    return;
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r3-p15-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');
  const origRunDeck = NgspiceCliDriver.prototype.runDeck;

  try {
    let stubHit = false;
    NgspiceCliDriver.prototype.runDeck = async function patchedRunDeck(cirText: string, timeoutMs?: number) {
      if (cirText.includes('LDO_REG')) {
        stubHit = true;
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

    const projDir = path.join(tmp, 'ldo-timeout-board');
    const eprj3Path = await createMinimalProject(projDir, 'LdoTimeout', buildLdoBoardEpcb2(50));
    const driver = makeMockDriverFromPayload(makeLdoProbePayload(true));

    const auditOut = path.join(tmp, 'audit-p15');
    const audited = await auditProject({
      projectPath: eprj3Path,
      outDir: auditOut,
      includePcb: true,
      profile: 'strict',
      driver,
    });

    assert.equal(stubHit, true, 'Expected NgspiceCliDriver.prototype.runDeck stub to be invoked on LDO_REG deck');
    assert.equal(audited.summary.autoSimEngine, 'ngspice-error');
    assert.equal(audited.summary.autoSimInfraError, true);
    assert.equal(
      await fileExists(path.join(auditOut, 'artifacts', 'waveform.svg')),
      false,
      'Must NOT emit a fabricated waveform.svg when auto-waveform NGspice times out',
    );
    const certHtml = await readFile(audited.summary.certificateHtmlPath, 'utf8');
    assert.ok(certHtml.includes('ngspice-error'), 'audit-certificate.html must disclose ngspice-error');
  } finally {
    NgspiceCliDriver.prototype.runDeck = origRunDeck;
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
