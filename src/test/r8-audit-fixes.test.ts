import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { parseCliArgs } from '../cli/args.js';
import { dispatchCommand } from '../cli/commands.js';
import { evaluateDfmManufacturability, parsePickAndPlaceBuffer } from '../core/dfm-parser.js';
import type { PcbaReleaseManifest } from '../core/signoff-ack.js';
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
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc-r8"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603-r8"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc-r8"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603-r8"}|',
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
    projectUuid: 'r8-conn-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({
      version: '2.0.0',
      projectId: 'r8-connector-board',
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
      pcbUuid: 'pcb-r8-conn',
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
      await hooks?.onOpen?.('r8-sid');
      try {
        return await fn('r8-sid');
      } finally {
        await hooks?.onClose?.('r8-sid', true);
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
      'echo {"ok":true,"value":{"sessionId":"r8-cli-sid"}}',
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
  open) echo '{"ok":true,"value":{"sessionId":"r8-cli-sid"}}' ;;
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
// 1. R8-01: TSV blank-designator row followed by `#...` column 2 (UTF-8 & UTF-16LE,
//           non-first Designator column, single non-empty col1 `#N/A`, fallback inch-quote)
//           is NEVER misclassified as a comment across parser & all 3 release stages
// ---------------------------------------------------------------------------
test('R8-01: TSV blank-designator with #-prefixed cell (UTF-8/UTF-16LE/fallback/non-first-col) is blocked across all 3 stages while real comments & empty rows pass', async () => {
  const header = 'Designator,Comment,Footprint,Mid X,Mid Y,Layer,Rotation';
  const one = 'J1,USB,USB-C_SMD,25.4mm,25.4mm,T,0';
  const two = ',#2 filter,C0603,27.94mm,25.4mm,T,0';

  // 1a. Direct parser matrix (minimal8 + adjacent column-position & fallback traps)
  const tsvHash = parsePickAndPlaceBuffer(Buffer.from([header, one, two].join('\n').replaceAll(',', '\t'), 'utf8'));
  assert.equal(tsvHash.delimiter, '\t');
  assert.deepEqual(tsvHash.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(tsvHash.blankDesignatorLines, [3]);
  assert.deepEqual(tsvHash.rejectedRows, [{ lineNumber: 3, designator: '', reason: 'blank_designator' }]);

  // UTF-16LE BOM TSV with `\t#N/A\t...`
  const utf16Raw = '\ufeff' + [
    'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\tValue',
    'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t0\tUSB-C',
    '\t#N/A\t27.94mm\t25.4mm\tT\t0\t100nF',
  ].join('\r\n');
  const utf16Parsed = parsePickAndPlaceBuffer(Buffer.from(utf16Raw, 'utf16le'));
  assert.equal(utf16Parsed.encoding, 'utf16le');
  assert.deepEqual(utf16Parsed.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(utf16Parsed.blankDesignatorLines, [3]);

  // Single non-empty cell starting with `#` in column 1 (col 0 blank!) MUST NOT be treated as a comment
  const singleCol1Hash = parsePickAndPlaceBuffer(
    Buffer.from(['Designator\tComment\tFootprint\tMid X\tMid Y\tLayer\tRotation', one.replaceAll(',', '\t'), '\t#N/A\t\t\t\t\t'].join('\n'), 'utf8'),
  );
  assert.deepEqual(singleCol1Hash.blankDesignatorLines, [3]);

  // Non-first Designator column: col 0 is `#2 LED` (Comment), col 1 is blank Designator -> MUST block!
  const nonFirstDes = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Comment,Designator,Footprint,Mid X,Mid Y,Layer,Rotation',
        'USB,J1,USB-C_SMD,25.4mm,25.4mm,T,0',
        '#2 LED,,LED0603,27.94mm,25.4mm,T,0',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(nonFirstDes.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(nonFirstDes.blankDesignatorLines, [3]);

  // Fallback path (JLCEDA Pro unescaped inch quote `"0.05" HEADER"`) + `\t#2 filter` row
  const inchQuoteFallback = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator\tComment\tFootprint\tMid X\tMid Y\tLayer\tRotation',
        '"J1"\t"0.05" HEADER"\t"USB-C_SMD"\t"25.4mm"\t"25.4mm"\t"T"\t"0"',
        '\t#2 filter\tC0603\t27.94mm\t25.4mm\tT\t0',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(inchQuoteFallback.rows.map((r) => r.designator), ['J1']);
  assert.deepEqual(inchQuoteFallback.blankDesignatorLines, [3]);

  // Malformed `#1` designator in col 0 with coords MUST NOT be dropped as a comment
  const hashDes = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value',
        'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C',
        '#1,C0603,27.94mm,25.4mm,T,0,100nF',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(hashDes.rows.map((r) => r.designator), ['J1', '#1']);

  // Real comments & all-empty delimiter rows stay cleanly ignored
  const realComments = parsePickAndPlaceBuffer(
    Buffer.from(
      [
        '# Generated by JLCEDA Pro, unit=mm',
        '"# header note"',
        'Designator\tComment\tFootprint\tMid X\tMid Y\tLayer\tRotation',
        'J1\tUSB\tUSB-C_SMD\t25.4mm\t25.4mm\tT\t0',
        '# inline note',
        '\t\t\t\t\t\t',
        'C1\t#2 filter\tC0603\t27.94mm\t25.4mm\tT\t0',
      ].join('\n'),
      'utf8',
    ),
  );
  assert.deepEqual(realComments.rows.map((r) => r.designator), ['J1', 'C1']);
  assert.deepEqual(realComments.blankDesignatorLines, []);
  assert.deepEqual(realComments.rejectedRows, []);

  // 1b. End-to-end direct8 / tab8 / stages8 across Stage 1, verify-board, Stage 2, Stage 3 (counts 2 & 1), CLI & closure
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r8-01-tsv-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  const prevCli = process.env.EDA_BENCH_CLI;
  const origLog = console.log;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R801Clean100Mil',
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

    const head = 'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value';
    const j1 = 'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C';
    const c1 = 'C1,C0603,27.94mm,25.4mm,T,0,100nF';
    const asTsv = (rows: string[]) => rows.map((r) => r.replaceAll(',', '\t'));
    const missingRow = c1.slice(2).replace('C0603', '#N/A');
    const threadRow = c1.slice(2).replace('C0603', '#4-40');

    const tabCases: Array<{ name: string; lines: string[]; enc?: 'utf8' | 'utf16le'; expectPass: boolean }> = [
      { name: 'completeTsv', lines: asTsv([header, one, `C1${two}`]), expectPass: true },
      { name: 'realCommentTsv', lines: asTsv([head, j1, '# note', c1]), expectPass: true },
      { name: 'tabEmptyTsv', lines: asTsv([head, j1, ',,,,,,', c1]), expectPass: true },
      { name: 'ledCsv', lines: [header, one, two], expectPass: false },
      { name: 'ledTsv', lines: asTsv([header, one, two]), expectPass: false },
      { name: 'missingTsv', lines: asTsv([head, j1, missingRow]), expectPass: false },
      { name: 'missing16', lines: asTsv([head, j1, missingRow]), enc: 'utf16le', expectPass: false },
      { name: 'threadTsv', lines: asTsv([head, j1, threadRow]), expectPass: false },
      { name: 'quotedRefTsv', lines: asTsv([head, j1, `""${missingRow}`]), expectPass: false },
      { name: 'hashDesCsv', lines: [head, j1, `#1${c1.slice(2)}`], expectPass: false },
    ];

    let controlAudit: Awaited<ReturnType<typeof auditProject>> | undefined;
    let controlZipBytes: Buffer | undefined;

    for (const tc of tabCases) {
      const rawText = tc.lines.join('\r\n') + '\r\n';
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
      const verified = await verifyBoardUnified({
        projectPath: eprj3Path,
        outDir: path.join(tmp, 'verify', tc.name),
        includePcb: true,
        verifyLcsc: false,
        profile: 'strict',
        driver,
      });
      const outZip = path.join(tmp, 'packs', `${tc.name}.zip`);
      const packed = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: outZip,
        profile: 'strict',
        includePcb: true,
        driver,
      });
      const closure = await collectClosureFromRunsDir(runRoot);

      process.env.EDA_BENCH_CLI = await makeStubCli(tc.name, payload);
      console.log = () => {};
      const cliAuditExit = await dispatchCommand(
        parseCliArgs(['audit', '--project', eprj3Path, '--include-pcb', '--profile', 'strict', '--out', path.join(tmp, 'cli-audit', tc.name)]),
        fakeRepoRoot,
      );
      const cliVerifyExit = await dispatchCommand(
        parseCliArgs(['verify-board', '--project', eprj3Path, '--include-pcb', '--no-verify-lcsc', '--profile', 'strict', '--out', path.join(tmp, 'cli-verify', tc.name)]),
        fakeRepoRoot,
      );
      console.log = origLog;

      if (tc.expectPass) {
        assert.equal(audited.summary.fabGateStatus, 'PASS', `[${tc.name}] fab=PASS`);
        assert.equal(audited.summary.verdict, 'PASS', `[${tc.name}] audit=PASS`);
        assert.equal(verified.releaseStatus, 'READY', `[${tc.name}] verify=READY`);
        assert.equal(packed.status, 'READY', `[${tc.name}] pack=READY`);
        assert.equal(packed.exitCode, 0);
        assert.equal(cliAuditExit, 0);
        assert.equal(cliVerifyExit, 0);
        assert.equal((await verifyPcbaPackZip(outZip)).valid, true);
        assert.equal(closure.metrics.passedTrials, 1);
        assert.equal(closure.metrics.failedTrials, 0);
        if (tc.name === 'completeTsv') {
          controlAudit = audited;
          controlZipBytes = await readFile(outZip);
        }
      } else {
        assert.equal(audited.summary.fabGateStatus, 'FAIL', `[${tc.name}] fab=FAIL`);
        assert.ok(
          audited.fabSignOff?.findings.some((f) => f.code === 'FAB_BOM_PNP_MISMATCH' && f.severity === 'error'),
          `[${tc.name}] expected FAB_BOM_PNP_MISMATCH`,
        );
        assert.equal(audited.summary.verdict, 'FAIL', `[${tc.name}] audit=FAIL`);
        assert.equal(verified.releaseStatus, 'NOT_READY', `[${tc.name}] verify=NOT_READY`);
        assert.equal(packed.status, 'BLOCKED_FAIL', `[${tc.name}] pack=BLOCKED_FAIL`);
        assert.equal(packed.exitCode, 1);
        assert.equal(cliAuditExit, 1);
        assert.equal(cliVerifyExit, 1);
        assert.equal(await fileExists(outZip), false, `[${tc.name}] zero ZIP`);
        assert.equal(closure.metrics.passedTrials, 0);
        assert.equal(closure.metrics.failedTrials, 1);
      }
    }

    // 1c. stages8: Stage 2 (forced PASS summary) + Stage 3 (offline ZIP with both pnpIncludedCount=2 and 1) on raw UTF-8/UTF-16LE bytes
    assert.ok(controlAudit && controlZipBytes);
    const forcedPass = { ...controlAudit.summary, fiveLayerVerdict: 'PASS' as const, verdict: 'PASS' as const, fabGateStatus: 'PASS' as const };
    for (const tc of tabCases.filter((c) => !c.expectPass)) {
      const rawText = tc.lines.join('\r\n') + '\r\n';
      const rawBuf = tc.enc === 'utf16le' ? Buffer.from(`\ufeff${rawText}`, 'utf16le') : Buffer.from(rawText, 'utf8');
      const pnpPath = path.join(tmp, `s2-${tc.name}.csv`);
      const preZip = path.join(tmp, `s2-${tc.name}.zip`);
      await writeFile(pnpPath, rawBuf);
      const s2 = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        profile: 'strict',
        auditResult: forcedPass,
        gerberZipPath: controlAudit.report.artifacts.gerberPath,
        bomCsvPath: controlAudit.report.artifacts.bomPath,
        pnpCsvPath: pnpPath,
        outZipPath: preZip,
      });
      assert.equal(s2.status, 'BLOCKED_FAIL', `[stages8:pre:${tc.name}] must BLOCKED_FAIL`);
      assert.equal(s2.exitCode, 1);
      assert.equal(await fileExists(preZip), false);

      for (const declaredCount of [2, 1]) {
        const offZip = path.join(tmp, `s3-${tc.name}-${declaredCount}.zip`);
        await writeFile(offZip, rezipWithTamperedPnp(controlZipBytes, rawBuf, declaredCount));
        const ver = await verifyPcbaPackZip(offZip);
        assert.equal(ver.valid, false, `[stages8:offline:${tc.name}:${declaredCount}] MUST be invalid`);
        assert.ok(ver.errors.length > 0);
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
// 2. R8-02: Multi-line quoted CSV/TSV fields preserve exact 1-based physical
//           line numbers for blank_designator, invalid_coord & duplicate_designator
// ---------------------------------------------------------------------------
test('R8-02: Multi-line quoted CSV/TSV descriptions preserve exact 1-based physical line numbers across DFM & fab gates', () => {
  const head = 'Designator,Footprint,Mid X,Mid Y,Layer,Rotation,Value';
  const j1 = 'J1,USB-C_SMD,25.4mm,25.4mm,T,0,USB-C';
  const c1 = 'C1,C0603,27.94mm,25.4mm,T,0,100nF';
  const multiJ1 = j1.replace(/USB-C$/, '"USB\r\nC"');
  const asTsv = (rows: string[]) => rows.map((r) => r.replaceAll(',', '\t'));
  const gerberBuf = makeCleanGerberZipBuf();

  // 2a. Valid multi-line record passes with 0 errors
  const goodBuf = Buffer.from([head, multiJ1, c1].join('\r\n'), 'utf8');
  const goodParsed = parsePickAndPlaceBuffer(goodBuf);
  assert.deepEqual(goodParsed.rows.map((r) => r.designator), ['J1', 'C1']);
  assert.deepEqual(goodParsed.blankDesignatorLines, []);
  assert.deepEqual(goodParsed.rejectedRows, []);
  const goodDfm = evaluateDfmManufacturability(gerberBuf, goodBuf);
  assert.equal(goodDfm.passed, true);

  // 2b. multiBlank: J1 spans lines 2-3, blank-designator row is physical line 4
  const multiBlankBuf = Buffer.from([head, multiJ1, c1.slice(2)].join('\r\n'), 'utf8');
  const multiBlank = parsePickAndPlaceBuffer(multiBlankBuf);
  assert.deepEqual(multiBlank.blankDesignatorLines, [4]);
  assert.deepEqual(multiBlank.rejectedRows, [{ lineNumber: 4, designator: '', reason: 'blank_designator' }]);
  const multiBlankDfm = evaluateDfmManufacturability(gerberBuf, multiBlankBuf);
  assert.ok(
    multiBlankDfm.findings.some((f) => f.code === 'DFM_PNP_BLANK_DESIGNATOR' && f.message.includes('(line(s): 4)')),
    `Expected line(s): 4 in DFM message, got: ${JSON.stringify(multiBlankDfm.findings)}`,
  );

  // 2c. multiBadX: NaN coord on physical line 4
  const multiBadX = parsePickAndPlaceBuffer(Buffer.from([head, multiJ1, c1.replace('27.94mm', 'NaN')].join('\r\n'), 'utf8'));
  assert.deepEqual(multiBadX.invalidCoordDesignators, ['C1']);
  assert.deepEqual(multiBadX.rejectedRows, [{ lineNumber: 4, designator: 'C1', reason: 'invalid_coord' }]);

  // 2d. multiDup: duplicate `j1` on physical line 4
  const multiDup = parsePickAndPlaceBuffer(Buffer.from([head, multiJ1, `j1${c1.slice(2)}`].join('\r\n'), 'utf8'));
  assert.deepEqual(multiDup.duplicateDesignators, ['j1']);
  assert.deepEqual(multiDup.rejectedRows, [{ lineNumber: 4, designator: 'j1', reason: 'duplicate_designator' }]);

  // 2e. multiTsv: TSV multi-line J1 (lines 2-3) + blank-designator with `#2 filter` on physical line 4
  const multiTsv = parsePickAndPlaceBuffer(
    Buffer.from(asTsv([head, multiJ1, c1.slice(2).replace('C0603', '#2 filter')]).join('\r\n'), 'utf8'),
  );
  assert.deepEqual(multiTsv.blankDesignatorLines, [4]);
  assert.deepEqual(multiTsv.rejectedRows, [{ lineNumber: 4, designator: '', reason: 'blank_designator' }]);

  // 2f. commentThenMulti: line 1 header, line 2 comment, lines 3-4 multi-line J1, line 5 blank, line 6 blank-designator -> MUST report 6!
  const commentThenMulti = parsePickAndPlaceBuffer(
    Buffer.from([head, '# prior', multiJ1, '', c1.slice(2)].join('\r\n'), 'utf8'),
  );
  assert.deepEqual(commentThenMulti.blankDesignatorLines, [6]);
  assert.deepEqual(commentThenMulti.rejectedRows, [{ lineNumber: 6, designator: '', reason: 'blank_designator' }]);

  // 2g. Quoted field containing both a blank line AND a `#`-leading line inside quotes (lines 2-5) -> next row is physical line 6!
  const multiBlankAndHashInsideQuote = parsePickAndPlaceBuffer(
    Buffer.from([head, j1.replace(/USB-C$/, '"USB\n\n#inside\nC"'), c1.slice(2)].join('\n'), 'utf8'),
  );
  assert.deepEqual(multiBlankAndHashInsideQuote.blankDesignatorLines, [6]);
  assert.deepEqual(multiBlankAndHashInsideQuote.rejectedRows, [{ lineNumber: 6, designator: '', reason: 'blank_designator' }]);

  // 2h. singleBlank control: physical line 3
  const singleBlank = parsePickAndPlaceBuffer(Buffer.from([head, j1, c1.slice(2)].join('\r\n'), 'utf8'));
  assert.deepEqual(singleBlank.blankDesignatorLines, [3]);
  assert.deepEqual(singleBlank.rejectedRows, [{ lineNumber: 3, designator: '', reason: 'blank_designator' }]);
});
