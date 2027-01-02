import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { evaluateDfmManufacturability, parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import { buildCleanPnpCsv, type PcbaReleaseManifest } from '../core/signoff-ack.js';
import type { EdaDriverPort } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import { verifyBoardUnified } from '../runners/board-photo-runner.js';
import { collectClosureFromRunsDir } from '../runners/closure-collector.js';
import { exportVerifiedPcbaPack, verifyPcbaPackZip } from '../runners/pcba-packager.js';
import { auditProject } from '../runners/project-auditor.js';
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
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc-r9"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603-r9"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc-r9"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603-r9"}|',
    `{"type":"LINE","id":"l_vbus"}||{"netName":"VBUS_5V","layerId":1,"width":20,"startX":980.315,"startY":1000,"endX":${c1x - 19.685},"endY":1000}|`,
    `{"type":"LINE","id":"l_gnd"}||{"netName":"GND","layerId":2,"width":24,"startX":1000,"startY":1000,"endX":${c1x},"endY":1000}|`,
  ].join('\n') + '\n';
}

function makeConnectorPayload(pnpText: string, pnpBuf?: Buffer) {
  const gerberBuf = makeCleanGerberZipBuf();
  const rawBuf = pnpBuf ?? Buffer.from(pnpText, 'utf8');
  const bomText = [
    'Quantity,Designator,Comment,Value,Footprint,Manufacturer Part,Supplier Part',
    '1,J1,USB-C,USB-C,USB-C_SMD,TYPE-C-16P,C165948',
    '1,C1,100nF 25V X7R,100nF 25V X7R,C0603,CL10B104KA8NNNC,C14663',
  ].join('\n');
  return {
    projectUuid: 'r9-conn-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({
      version: '2.0.0',
      projectId: 'r9-connector-board',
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
      pcbUuid: 'pcb-r9-conn',
      pcbName: 'PCB1',
      componentDesignators: ['J1', 'C1'],
      ratlineCount: 0,
      drcPassed: true,
      drcCategories: [],
      gerberBase64: gerberBuf.toString('base64'),
      gerberBytes: gerberBuf.byteLength,
      pickAndPlaceCsv: pnpText,
      pickAndPlaceBase64: rawBuf.toString('base64'),
      pickAndPlaceBytes: rawBuf.byteLength,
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
      await hooks?.onOpen?.('r9-sid');
      try {
        return await fn('r9-sid');
      } finally {
        await hooks?.onClose?.('r9-sid', true);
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
      'echo {"ok":true,"value":{"sessionId":"r9-cli-sid"}}',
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
  open) echo '{"ok":true,"value":{"sessionId":"r9-cli-sid"}}' ;;
  invoke) cat "${probePath}" ;;
  format) cat "${formatPath}" ;;
  *) echo '{"ok":true,"value":[]}' ;;
esac
`;
}

function rezipWithTamperedPnp(
  sourceZipBytes: Buffer,
  newPnpBuf: Uint8Array,
  declaredPnpCount: number,
): Uint8Array {
  const entries = readZipEntries(sourceZipBytes);
  const manifestEntry = entries.get('pcba-manifest.json');
  assert.ok(manifestEntry, 'Expected pcba-manifest.json in source pack');
  const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as PcbaReleaseManifest;
  const newPnpSha = sha256Hex(newPnpBuf);
  const updatedManifest: PcbaReleaseManifest = {
    ...manifest,
    pnpIncludedCount: declaredPnpCount,
    files: manifest.files.map((f) =>
      f.path === 'jlcpcb-pnp.csv' ? { ...f, bytes: newPnpBuf.byteLength, sha256: newPnpSha } : f,
    ),
  };
  const outFiles: Record<string, Uint8Array> = {};
  for (const [name, entry] of entries.entries()) {
    if (name === 'jlcpcb-pnp.csv') outFiles[name] = newPnpBuf;
    else if (name === 'pcba-manifest.json') outFiles[name] = strToU8(`${JSON.stringify(updatedManifest, null, 2)}\n`);
    else outFiles[name] = new Uint8Array(entry.data);
  }
  return zipSync(outFiles, { level: 9 });
}

// ---------------------------------------------------------------------------
// 1. R9-01a: Mixed JLCEDA Pro inch-quote + embedded-tab/multiline quoted TSV
//            preserves exact rotation (90° stays 90°, never coerced to 0°),
//            coordinates, layer & values across UTF-8, UTF-16LE & all 3 stages
// ---------------------------------------------------------------------------
test('R9-01a: Mixed Pro inch-quote + quoted tab/multiline TSV preserves exact rotation & field boundaries across all 3 stages', async () => {
  const hdr = 'Designator\tFootprint\tMid X\tMid Y\tLayer\tComment\tRotation';
  const usbTab = 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB\tinput"\t90';
  const mlccPro = 'C1\tC0603\t27.94mm\t25.4mm\tB\t"0.06" MLCC"\t0';
  const mlccStd = mlccPro.replace('06" MLCC', '06"" MLCC');

  // 1a. minimal9 parity: standard vs pro produce identical parsed rows and clean PnP CSV (J1 = 90°!)
  const pStd = parsePickAndPlaceBuffer(Buffer.from([hdr, usbTab, mlccStd].join('\n'), 'utf8'));
  const pPro = parsePickAndPlaceBuffer(Buffer.from([hdr, usbTab, mlccPro].join('\n'), 'utf8'));
  assert.deepEqual(pPro.rejectedRows, []);
  assert.deepEqual(pPro.rows, pStd.rows);
  assert.equal(pPro.rows[0]?.designator, 'J1');
  assert.equal(pPro.rows[0]?.rotationDeg, 90);
  assert.equal(pPro.rows[0]?.value, 'USB\tinput');
  assert.equal(pPro.rows[1]?.value, '0.06" MLCC');
  assert.equal(buildCleanPnpCsv(pPro, []).csv, buildCleanPnpCsv(pStd, []).csv);
  assert.ok(buildCleanPnpCsv(pPro, []).csv.includes('J1,25.4mm,25.4mm,Top,90'));

  // 1b. Full direct9 / trace9 / export9 / mix9 matrix across Stage 1, verify-board, Stage 2, Stage 3, CLI & closure
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r9-01a-mixed-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R901Clean100Mil',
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

    const hAlt = 'Designator\tComment\tFootprint\tMid X\tMid Y\tLayer\tRotation';
    const plugPro = 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"0.05" HEADER"\t0';
    const capTab = 'C1\tC0603\t27.94mm\t25.4mm\tB\t"100nF\tfilter"\t90';
    const wrappedJ1 = 'J1\t"USB\r\npower connector"\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t90';
    const otherC1 = 'C1\t"0.05" HEADER"\tC0603\t27.94mm\t25.4mm\tB\t0';

    const validMixedCases: Array<{
      name: string;
      rows: string[];
      enc?: 'utf8' | 'utf16le';
      expectedJ1Line: string;
      expectedC1Line: string;
    }> = [
      {
        name: 'standard',
        rows: [hdr, usbTab, mlccStd],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'mixed',
        rows: [hdr, usbTab, mlccPro],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'mixedReverse',
        rows: [hdr, mlccPro, usbTab],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'mixed16',
        rows: [hdr, usbTab, mlccPro],
        enc: 'utf16le',
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'multiPro',
        rows: [hdr, usbTab.replace('USB\tinput', 'USB\r\ninput'), mlccPro],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'mix9BottomC1',
        rows: [hdr, plugPro, capTab],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,0',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,90',
      },
      {
        name: 'mix9BottomC1_16',
        rows: [hdr, plugPro, capTab],
        enc: 'utf16le',
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,0',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,90',
      },
      {
        name: 'mix9MultiPro',
        rows: [hAlt, wrappedJ1, otherC1],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,90',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'negAngleNormalized',
        rows: [hdr, usbTab.replace('\t90', '\t-90'), mlccPro.replace('\t0', '\t360')],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,270',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
      {
        name: 'optionalNoRotCol',
        rows: [
          'Designator\tFootprint\tMid X\tMid Y\tLayer\tComment',
          'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB\tinput"',
          'C1\tC0603\t27.94mm\t25.4mm\tB\t"0.06" MLCC"',
        ],
        expectedJ1Line: 'J1,25.4mm,25.4mm,Top,0',
        expectedC1Line: 'C1,27.94mm,25.4mm,Bottom,0',
      },
    ];

    for (const tc of validMixedCases) {
      const rawText = tc.rows.join('\r\n') + '\r\n';
      const rawBuf = tc.enc === 'utf16le' ? Buffer.from(`\ufeff${rawText}`, 'utf16le') : Buffer.from(rawText, 'utf8');
      const payload = makeConnectorPayload(rawText, rawBuf);
      const driver = makeMockDriver(payload);
      const runRoot = path.join(tmp, 'runs', tc.name);

      const audited = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(runRoot, 'audit'),
        includePcb: true,
        profile: 'strict',
        driver,
      });
      assert.equal(audited.summary.verdict, 'PASS', `[${tc.name}] audit=PASS`);
      assert.equal(audited.summary.fabGateStatus, 'PASS', `[${tc.name}] fab=PASS`);

      const verified = await verifyBoardUnified({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'verify', tc.name),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      assert.equal(verified.releaseStatus, 'READY', `[${tc.name}] verify=READY`);

      // Direct Stage 2 with raw bytes (so UTF-16LE BOM is preserved verbatim!)
      const rawPnpFile = path.join(tmp, `raw-${tc.name}.tsv`);
      await writeFile(rawPnpFile, rawBuf);
      const outZip = path.join(tmp, 'packs', `${tc.name}.zip`);
      const packed = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: outZip,
        profile: 'strict',
        auditResult: audited.summary,
        gerberZipPath: audited.report.artifacts.gerberPath,
        bomCsvPath: audited.report.artifacts.bomPath,
        pnpCsvPath: rawPnpFile,
      });
      assert.equal(packed.status, 'READY', `[${tc.name}] pack=READY: ${packed.blockingReasons.join('; ')}`);
      assert.equal(packed.exitCode, 0);
      const zipVer = await verifyPcbaPackZip(outZip);
      assert.equal(zipVer.valid, true, `[${tc.name}] offline valid=true: ${zipVer.errors.join('; ')}`);

      // Exact field-level verification of unpacked jlcpcb-pnp.csv!
      const unpacked = unzipSync(await readFile(outZip));
      const cleanLines = strFromU8(unpacked['jlcpcb-pnp.csv']!).trim().split(/\r?\n/);
      assert.ok(cleanLines.includes(tc.expectedJ1Line), `[${tc.name}] expected "${tc.expectedJ1Line}", got: ${cleanLines.join(' | ')}`);
      assert.ok(cleanLines.includes(tc.expectedC1Line), `[${tc.name}] expected "${tc.expectedC1Line}", got: ${cleanLines.join(' | ')}`);

      const closure = await collectClosureFromRunsDir(runRoot);
      assert.equal(closure.metrics.passedTrials, 1, `[${tc.name}] closure passed=1`);

      if (tc.name === 'mixed') {
        process.env.EDA_BENCH_CLI = await makeStubCli(tc.name, payload);
        console.log = () => {};
        const cliAuditExit = await dispatchCommand(
          parseCliArgs(['audit', '--project', eprj3Path, '--include-pcb', '--profile', 'strict', '--out', path.join(tmp, 'cli-audit', tc.name)]),
          fakeRepoRoot,
        );
        console.log = origLog;
        assert.equal(cliAuditExit, 0);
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
// 2. R9-01b: Non-numeric rotation, unclosed/ambiguous quotes & shifted columns
//            fail closed across parser, DFM, Stage 1, Stage 2 & Stage 3
//            (zero silent NaN->0° coercion!)
// ---------------------------------------------------------------------------
test('R9-01b: Non-numeric rotation, malformed/unclosed quotes & shifted-column overflow fail closed across all 3 stages', async () => {
  const hdr = 'Designator\tFootprint\tMid X\tMid Y\tLayer\tComment\tRotation';
  const jOk = 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\tUSB\t90';
  const cOk = 'C1\tC0603\t27.94mm\t25.4mm\tB\t100nF\t0';
  const gerberBuf = makeCleanGerberZipBuf();

  // Direct parser & DFM assertions
  const badRot = parsePickAndPlaceBuffer(Buffer.from([hdr, jOk.replace('\t90', '\tinput"'), cOk].join('\n'), 'utf8'));
  assert.deepEqual(badRot.invalidRotationDesignators, ['J1']);
  assert.deepEqual(badRot.rejectedRows, [{ lineNumber: 2, designator: 'J1', reason: 'invalid_rotation' }]);
  assert.deepEqual(badRot.rows.map((r) => r.designator), ['C1']);
  assert.ok(
    evaluateDfmManufacturability(gerberBuf, Buffer.from([hdr, jOk.replace('\t90', '\tT'), cOk].join('\n'), 'utf8'))
      .findings.some((f) => f.code === 'DFM_PNP_INVALID_ROTATION'),
  );

  const unclosed = parsePickAndPlaceBuffer(Buffer.from([hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB\t90', cOk].join('\n'), 'utf8'));
  assert.deepEqual(unclosed.malformedLines, [2]);
  assert.deepEqual(unclosed.rejectedRows, [{ lineNumber: 2, designator: '', reason: 'parse_error' }]);
  assert.ok(
    evaluateDfmManufacturability(gerberBuf, Buffer.from([hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB\t90', cOk].join('\n'), 'utf8'))
      .findings.some((f) => f.code === 'DFM_PNP_PARSE_ERROR'),
  );

  const colShift = parsePickAndPlaceBuffer(
    Buffer.from([hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\tUSB\t0\t90', cOk].join('\n'), 'utf8'),
  );
  assert.deepEqual(colShift.malformedLines, [2]);
  assert.deepEqual(colShift.rejectedRows, [{ lineNumber: 2, designator: 'J1', reason: 'column_overflow' }]);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r9-01b-failclosed-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R901FailClosed',
      buildClean100MilBoardEpcb2(),
    );

    // Clean control pack for Stage 2 forced-PASS and Stage 3 offline tampering
    const cleanText = [hdr, jOk, cOk].join('\n') + '\n';
    const cleanAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'control-audit'),
      includePcb: true,
      profile: 'strict',
      driver: makeMockDriver(makeConnectorPayload(cleanText)),
    });
    assert.equal(cleanAudit.summary.verdict, 'PASS');
    const cleanZipPath = path.join(tmp, 'control.zip');
    const cleanPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: cleanZipPath,
      profile: 'strict',
      auditResult: cleanAudit.summary,
      gerberZipPath: cleanAudit.report.artifacts.gerberPath,
      bomCsvPath: cleanAudit.report.artifacts.bomPath,
      pnpCsvPath: cleanAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(cleanPack.status, 'READY');
    const cleanZipBytes = await readFile(cleanZipPath);
    const forcedPass = { ...cleanAudit.summary, fiveLayerVerdict: 'PASS' as const, verdict: 'PASS' as const, fabGateStatus: 'PASS' as const };

    const badCases: Array<{ name: string; rows: string[] }> = [
      { name: 'badRotText', rows: [hdr, jOk.replace('\t90', '\tinput"'), cOk] },
      { name: 'badRotNaN', rows: [hdr, jOk.replace('\t90', '\tNaN'), cOk] },
      { name: 'badRotLayer', rows: [hdr, jOk.replace('\t90', '\tTop'), cOk] },
      { name: 'unclosedQuote', rows: [hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB\t90', cOk] },
      { name: 'brokenNonInchQuote', rows: [hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"USB"garbage\t90', cOk] },
      { name: 'inchNoClosingQuote', rows: [hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t"0.05" HEADER\t90', cOk] },
      { name: 'shiftedColOverflow', rows: [hdr, 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\tUSB\t0\t90', cOk] },
    ];

    for (const tc of badCases) {
      const rawText = tc.rows.join('\n') + '\n';
      const rawBuf = Buffer.from(rawText, 'utf8');
      const driver = makeMockDriver(makeConnectorPayload(rawText, rawBuf));
      const runRoot = path.join(tmp, 'runs', tc.name);

      // Stage 1: audit + verify-board + closure
      const audited = await auditProject({
        projectPath: eprj3Path,
        outDir: path.join(runRoot, 'audit'),
        includePcb: true,
        profile: 'strict',
        driver,
      });
      assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${tc.name}] fab=FAIL`);
      assert.ok(
        audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_PNP_MISMATCH' && f.severity === 'error'),
        `[${tc.name}] expected FAB_BOM_PNP_MISMATCH`,
      );
      assert.equal(audited.summary.verdict, 'FAIL', `[${tc.name}] audit=FAIL`);

      const verified = await verifyBoardUnified({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'verify', tc.name),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      assert.equal(verified.releaseStatus, 'NOT_READY', `[${tc.name}] verify=NOT_READY`);

      const closure = await collectClosureFromRunsDir(runRoot);
      assert.equal(closure.metrics.passedTrials, 0);
      assert.equal(closure.metrics.failedTrials, 1);

      // Stage 2: forced-PASS pre-ZIP gate MUST still BLOCKED_FAIL with zero ZIP
      const badPnpPath = path.join(tmp, `s2-${tc.name}.tsv`);
      const s2Zip = path.join(tmp, `s2-${tc.name}.zip`);
      await writeFile(badPnpPath, rawBuf);
      const s2 = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: s2Zip,
        profile: 'strict',
        auditResult: forcedPass,
        gerberZipPath: cleanAudit.report.artifacts.gerberPath,
        bomCsvPath: cleanAudit.report.artifacts.bomPath,
        pnpCsvPath: badPnpPath,
      });
      assert.equal(s2.status, 'BLOCKED_FAIL', `[${tc.name}] Stage 2 BLOCKED_FAIL`);
      assert.equal(s2.exitCode, 1);
      assert.equal(await fileExists(s2Zip), false);

      // Stage 3: offline ZIP verifier rejects for every declared count (2, 1, 0)
      for (const cnt of [2, 1, 0]) {
        const s3Zip = path.join(tmp, `s3-${tc.name}-${cnt}.zip`);
        await writeFile(s3Zip, rezipWithTamperedPnp(cleanZipBytes, rawBuf, cnt));
        const ver = await verifyPcbaPackZip(s3Zip);
        assert.equal(ver.valid, false, `[${tc.name}:cnt=${cnt}] Stage 3 MUST reject`);
      }
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});
