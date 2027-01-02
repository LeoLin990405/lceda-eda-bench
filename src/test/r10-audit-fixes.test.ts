import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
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
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-j1-usbc-r10"}|',
    '{"type":"META","id":"META"}||{"title":"USB-C_SMD"}|',
    '{"type":"PAD","id":"pj1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pj1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp-c1-0603-r10"}|',
    '{"type":"META","id":"META"}||{"title":"C0603"}|',
    '{"type":"PAD","id":"pc1_1"}||{"num":"1","centerX":-19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"PAD","id":"pc1_2"}||{"num":"2","centerX":19.685,"centerY":0,"layerId":1,"defaultPad":{"width":39.3701,"height":78.7402}}|',
    '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
    '{"type":"POLY","id":"outline"}||{"layerId":11,"path":[0,0,1968.5,0,1968.5,1574.8,0,1574.8]}|',
    '{"type":"COMPONENT","id":"cmp_j1"}||{"x":1000,"y":1000,"layerId":1,"angle":0}|',
    '{"type":"ATTR","id":"a_j1_d"}||{"parentId":"cmp_j1","key":"Designator","value":"J1"}|',
    '{"type":"ATTR","id":"a_j1_f"}||{"parentId":"cmp_j1","key":"Footprint","value":"fp-j1-usbc-r10"}|',
    `{"type":"COMPONENT","id":"cmp_c1"}||{"x":${c1x},"y":1000,"layerId":1,"angle":0}|`,
    '{"type":"ATTR","id":"a_c1_d"}||{"parentId":"cmp_c1","key":"Designator","value":"C1"}|',
    '{"type":"ATTR","id":"a_c1_f"}||{"parentId":"cmp_c1","key":"Footprint","value":"fp-c1-0603-r10"}|',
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
    projectUuid: 'r10-conn-uuid',
    persisted: { ok: true },
    consistent: { ok: true },
    overlaps: { checkedCount: 2, overlaps: [] },
    drcViolations: [],
    netlistText: JSON.stringify({
      version: '2.0.0',
      projectId: 'r10-connector-board',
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
      pcbUuid: 'pcb-r10-conn',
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
      await hooks?.onOpen?.('r10-sid');
      try {
        return await fn('r10-sid');
      } finally {
        await hooks?.onClose?.('r10-sid', true);
      }
    },
  };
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
// 1. R10-01: Never strip quotes a second time after CSV decoding in rotation
//            or coordinate parsers; all 7 literal-quote rotation variants and
//            literal-quote coordinate variants fail closed across Stage 1/2/3
// ---------------------------------------------------------------------------
test('R10-01: Decoded literal quotes in rotation & coordinates fail closed across parser, DFM, Stage 1/2/3 & closure while legal syntax quotes pass', async () => {
  const gerberBuf = makeCleanGerberZipBuf();

  // 1a. minimal10 direct parser checks (rotation)
  for (const [cell, expectOk, expectDeg] of [
    ['""', true, 0],
    ['"90"', true, 90],
    ['"-90°"', true, -90],
    ['" +90 dEg "', true, 90],
    ['""""', false, undefined],
    ['"90"""', false, undefined],
    ['"""90"""', false, undefined],
    ['""""""', false, undefined],
    ['90"', false, undefined],
    ['NaN', false, undefined],
  ] as const) {
    const raw = `Designator,Mid X,Mid Y,Layer,Rotation\nJ1,25.4mm,25.4mm,T,${cell}`;
    const p = parsePickAndPlaceBuffer(Buffer.from(raw, 'utf8'));
    if (expectOk) {
      assert.deepEqual(p.rejectedRows, [], `[rot:${cell}] expected 0 rejections`);
      assert.equal(p.rows[0]?.rotationDeg, expectDeg, `[rot:${cell}] expected ${expectDeg}`);
    } else {
      assert.deepEqual(p.invalidRotationDesignators, ['J1'], `[rot:${cell}] expected J1 invalid_rotation`);
      assert.deepEqual(p.rejectedRows, [{ lineNumber: 2, designator: 'J1', reason: 'invalid_rotation' }]);
      assert.equal(p.rows.length, 0, `[rot:${cell}] must not emit coerced row`);
      assert.ok(
        evaluateDfmManufacturability(gerberBuf, Buffer.from(raw, 'utf8')).findings.some((f) => f.code === 'DFM_PNP_INVALID_ROTATION'),
        `[rot:${cell}] expected DFM_PNP_INVALID_ROTATION`,
      );
    }
  }

  // 1b. Same single-decode discipline for coordinates (parseCoordMm)
  for (const [coordCell, expectOk] of [
    ['"25.4mm"', true],
    ['"25.4"', true],
    ['"25.4mm"""', false],
    ['"""25.4mm"""', false],
    ['25.4mm"', false],
    ['""""', false],
  ] as const) {
    const raw = `Designator,Mid X,Mid Y,Layer,Rotation\nJ1,${coordCell},25.4mm,T,90`;
    const p = parsePickAndPlaceBuffer(Buffer.from(raw, 'utf8'));
    if (expectOk) {
      assert.deepEqual(p.rejectedRows, [], `[coord:${coordCell}] expected 0 rejections`);
      assert.equal(p.rows[0]?.midXMm, 25.4);
    } else {
      assert.deepEqual(p.invalidCoordDesignators, ['J1'], `[coord:${coordCell}] expected J1 invalid_coord`);
      assert.deepEqual(p.rejectedRows, [{ lineNumber: 2, designator: 'J1', reason: 'invalid_coord' }]);
      assert.equal(p.rows.length, 0);
    }
  }

  // 1c. End-to-end Stage 1, verify-board, Stage 2 (direct + forced PASS), Stage 3 (counts 0..3) & closure
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-r10-01-quotes-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  try {
    const eprj3Path = await createMinimalProject(
      path.join(tmp, 'board-100mil'),
      'R1001Quotes',
      buildClean100MilBoardEpcb2(),
    );

    const hdr = 'Designator\tFootprint\tMid X\tMid Y\tLayer\tComment\tRotation';
    const prefix = 'J1\tUSB-C_SMD\t25.4mm\t25.4mm\tT\tUSB\t';
    const mlcc = 'C1\tC0603\t27.94mm\t25.4mm\tB\t100nF\t0';
    const tsvRows = (r: string) => [hdr, prefix + r, mlcc];
    const asCsv = (rr: string[]) => rr.map((x) => x.replaceAll('\t', ','));

    // Clean control for Stage 2 forced-PASS & Stage 3 tampering
    const cleanAudit = await auditProject({
      projectPath: eprj3Path,
      outDir: path.join(tmp, 'ctrl-audit'),
      includePcb: true,
      profile: 'strict',
      driver: makeMockDriver(makeConnectorPayload(tsvRows('"90"').join('\r\n') + '\r\n')),
    });
    assert.equal(cleanAudit.summary.verdict, 'PASS');
    const cleanZip = path.join(tmp, 'ctrl.zip');
    const cleanPack = await exportVerifiedPcbaPack({
      projectPath: eprj3Path,
      outZipPath: cleanZip,
      profile: 'strict',
      auditResult: cleanAudit.summary,
      gerberZipPath: cleanAudit.report.artifacts.gerberPath,
      bomCsvPath: cleanAudit.report.artifacts.bomPath,
      pnpCsvPath: cleanAudit.report.artifacts.pickAndPlacePath,
    });
    assert.equal(cleanPack.status, 'READY');
    const cleanZipBytes = await readFile(cleanZip);
    const forcedPass = { ...cleanAudit.summary, fiveLayerVerdict: 'PASS' as const, verdict: 'PASS' as const, fabGateStatus: 'PASS' as const };

    // Positive controls remain PASS/READY/valid=true
    for (const [name, rows, expectedJ1] of [
      ['emptyQuoted', tsvRows('""'), 'J1,25.4mm,25.4mm,Top,0'],
      ['quoted90', tsvRows('"90"'), 'J1,25.4mm,25.4mm,Top,90'],
      ['negDeg', tsvRows('-90°'), 'J1,25.4mm,25.4mm,Top,270'],
    ] as const) {
      const rawText = rows.join('\r\n') + '\r\n';
      const zipPath = path.join(tmp, `pos-${name}.zip`);
      const p = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: zipPath,
        profile: 'strict',
        includePcb: true,
        driver: makeMockDriver(makeConnectorPayload(rawText)),
      });
      assert.equal(p.status, 'READY', `[pos:${name}] READY`);
      const z = unzipSync(await readFile(zipPath));
      assert.ok(strFromU8(z['jlcpcb-pnp.csv']!).includes(expectedJ1), `[pos:${name}] expected ${expectedJ1}`);
    }

    // All 7 Codex R10-01 literal-quote variants + coordinate literal-quote variant MUST block all 3 stages
    const badCases: Array<{ name: string; rows: string[]; enc?: 'utf8' | 'utf16le' }> = [
      { name: 'literalQuote', rows: tsvRows('""""') },
      { name: 'literalQuoteCSV', rows: asCsv(tsvRows('""""')) },
      { name: 'literalQuote16', rows: tsvRows('""""'), enc: 'utf16le' },
      { name: 'suffixQuote', rows: tsvRows('90"') },
      { name: 'escapedSuffix', rows: tsvRows('"90"""') },
      { name: 'innerQuotes', rows: tsvRows('"""90"""') },
      { name: 'twoQuotes', rows: tsvRows('""""""') },
      { name: 'coordLiteralQuote', rows: [hdr, 'J1\tUSB-C_SMD\t"25.4mm"""\t25.4mm\tT\tUSB\t90', mlcc] },
    ];

    for (const tc of badCases) {
      const rawText = tc.rows.join('\r\n') + '\r\n';
      const rawBuf = tc.enc === 'utf16le' ? Buffer.from(`\ufeff${rawText}`, 'utf16le') : Buffer.from(rawText, 'utf8');
      const driver = makeMockDriver(makeConnectorPayload(rawText, rawBuf));
      const runRoot = path.join(tmp, 'runs', tc.name);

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

      const directZip = path.join(tmp, `direct-${tc.name}.zip`);
      const directPack = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: directZip,
        profile: 'strict',
        includePcb: true,
        driver,
      });
      assert.equal(directPack.status, 'BLOCKED_FAIL', `[${tc.name}] direct pack BLOCKED_FAIL`);
      assert.equal(directPack.exitCode, 1);
      assert.equal(await fileExists(directZip), false);

      const rawFile = path.join(tmp, `s2-${tc.name}.csv`);
      const s2Zip = path.join(tmp, `s2-${tc.name}.zip`);
      await writeFile(rawFile, rawBuf);
      const s2 = await exportVerifiedPcbaPack({
        projectPath: eprj3Path,
        outZipPath: s2Zip,
        profile: 'strict',
        auditResult: forcedPass,
        gerberZipPath: cleanAudit.report.artifacts.gerberPath,
        bomCsvPath: cleanAudit.report.artifacts.bomPath,
        pnpCsvPath: rawFile,
      });
      assert.equal(s2.status, 'BLOCKED_FAIL', `[${tc.name}] Stage 2 forced-PASS BLOCKED_FAIL`);
      assert.equal(s2.exitCode, 1);
      assert.equal(await fileExists(s2Zip), false);

      for (const cnt of [0, 1, 2, 3]) {
        const s3Zip = path.join(tmp, `s3-${tc.name}-${cnt}.zip`);
        await writeFile(s3Zip, rezipWithTamperedPnp(cleanZipBytes, rawBuf, cnt));
        const ver = await verifyPcbaPackZip(s3Zip);
        assert.equal(ver.valid, false, `[${tc.name}:cnt=${cnt}] Stage 3 offline MUST reject`);
      }
    }
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. R10-02: Symmetric integer micrometer & centidegree modulo-36000 bounds
//            (25.399/25.401 symmetric, 90.02/90.04 vs 90.03 symmetric, 359.99/0.00 wraparound)
// ---------------------------------------------------------------------------
test('R10-02: Integer micrometer & centidegree modulo-36000 tolerance arithmetic is symmetric at endpoints and wraparound', () => {
  const toUm = (mm: number): number => Math.round(mm * 1000);
  const toCdeg = (d: number): number => ((Math.round(d * 100) % 36000) + 36000) % 36000;
  const cdegDiff = (a: number, b: number): number => {
    const d = Math.abs(toCdeg(a) - toCdeg(b));
    return Math.min(d, 36000 - d);
  };

  assert.equal(Math.abs(toUm(25.399) - toUm(25.4)), 1);
  assert.equal(Math.abs(toUm(25.401) - toUm(25.4)), 1);
  assert.equal(Math.abs(toUm(25.402) - toUm(25.4)), 2);

  assert.equal(cdegDiff(90.02, 90.03), 1);
  assert.equal(cdegDiff(90.04, 90.03), 1);
  assert.equal(cdegDiff(90.05, 90.03), 2);
  assert.equal(cdegDiff(359.99, 0), 1);
  assert.equal(cdegDiff(-90, 270), 0);
  assert.equal(cdegDiff(90, 0), 9000);
});
