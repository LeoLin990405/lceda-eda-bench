import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  evaluateEprj3FamilyIntegrity,
  evaluateManufacturePackGate,
  type Eprj3FamilyAuditResult,
  type ManufactureExportItem,
  type ManufacturePackGateResult,
} from '../core/eprj3-family.js';
import type { EdaDriverPort } from '../core/types.js';
import { createSandboxCopy, discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';

export interface ExportManufacturePackOptions {
  projectPath: string;
  outDir: string;
  /** When true, missing ODB++/3D STEP/PDF are treated as warnings/errors in the pack gate */
  strictExtended?: boolean;
  /** Export extended formats (ODB++, 3D STEP, PDF, Interactive BOM, PCB Info) in addition to Gerber/PnP/BOM/Netlist (default: true) */
  includeExtended?: boolean;
  driver?: EdaDriverPort;
}

export interface ManufacturePackRawProbe {
  projectUuid: string;
  pcbName?: string | null;
  files: Record<string, { base64?: string | null; bytes: number; ext: string; error?: string }>;
}

export interface ExportManufacturePackResult {
  projectName: string;
  sourceProjectPath: string;
  outDir: string;
  familyAudit: Eprj3FamilyAuditResult;
  gate: ManufacturePackGateResult;
  extraExports: Array<{ kind: string; available: boolean; bytes: number; filePath?: string; error?: string }>;
  reportJsonPath: string;
  reportMdPath: string;
}

const B64_CHUNK_CHARS = 3_500_000; // ~2.6MB binary per IPC chunk, safely below JLCEDA 8MB IPC return cap

async function resolveEprj3File(inputPath: string): Promise<string> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isFile()) return abs;
  if (st.isDirectory()) {
    const found = (await readdir(abs)).find((e) => e.endsWith('.eprj3'));
    if (found) return path.join(abs, found);
  }
  throw new Error(`No .eprj3 project file found at: ${abs}`);
}

/**
 * Reads `.eprj3`, all `.epan2`, and all `.ecfg` files from disk and runs pure cross-file family integrity checks.
 */
export async function auditEprj3FamilyFromDisk(projectPath: string): Promise<Eprj3FamilyAuditResult> {
  const eprj3File = await resolveEprj3File(projectPath);
  const discovered = await discoverEprj3Files(eprj3File);
  const manifestText = await readFile(discovered.eprj3Path, 'utf8');
  const epan2Files = await Promise.all(
    discovered.epan2Files.map(async (f) => ({
      relPath: path.relative(discovered.projectDir, f).split(path.sep).join('/'),
      text: await readFile(f, 'utf8'),
    })),
  );
  const ecfgFiles = await Promise.all(
    discovered.ecfgFiles.map(async (f) => ({
      relPath: path.relative(discovered.projectDir, f).split(path.sep).join('/'),
      text: await readFile(f, 'utf8'),
    })),
  );
  return evaluateEprj3FamilyIntegrity({ manifestText, epan2Files, ecfgFiles });
}

function buildCoreManufactureProbeJs(): string {
  return `
let curProj = null;
for (let i = 0; i < 24; i++) {
  curProj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
  if (curProj && curProj.uuid) break;
  await new Promise(r => eda.sys_Timer.setTimeoutTimer('wait-mfg-' + Math.random(), 500, r));
}
if (!curProj || !curProj.uuid) throw new Error('PROJECT_LOAD_TIMEOUT');
await eda.dmt_Project.waitForReady(curProj.uuid, 60000);

async function blobToBase64(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

const files = {};
async function capture(key, ext, fn) {
  try {
    const f = await fn();
    if (!f) {
      files[key] = { base64: null, bytes: 0, ext, error: 'returned empty' };
      return;
    }
    const b64 = await blobToBase64(f);
    const bytes = Number(f.size || 0) || Math.floor((b64.length * 3) / 4);
    files[key] = { base64: b64, bytes, ext };
  } catch (e) {
    files[key] = { base64: null, bytes: 0, ext, error: String(e && e.message ? e.message : e) };
  }
}

const schList = await eda.dmt_Schematic.getAllSchematicsInfo().catch(() => []);
const allPages = (Array.isArray(schList) ? schList : []).flatMap(s => Array.isArray(s.page) ? s.page : []);
if (allPages.length > 0) {
  const schTab = await eda.dmt_EditorControl.openDocument(allPages[0].uuid);
  if (schTab) await eda.dmt_EditorControl.waitForDocumentReady(schTab, 60000);
}
await capture('netlist', 'enet', () => eda.sch_ManufactureData.getNetlistFile('eda_bench_netlist', 'JLCEDA'));
await capture('bom', 'csv', () => eda.sch_ManufactureData.getBomFile('eda_bench_bom', 'csv'));

let pcbName = null;
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
if (Array.isArray(pcbs) && pcbs.length > 0) {
  pcbName = pcbs[0].name || 'PCB1';
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  if (pcbTab) await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);

  await capture('gerber', 'zip', () => eda.pcb_ManufactureData.getGerberFile('eda_bench_gerber'));
  await capture('pickAndPlace', 'csv', () => eda.pcb_ManufactureData.getPickAndPlaceFile('eda_bench_pnp', 'csv', 'mm'));
}

return { projectUuid: curProj.uuid, pcbName, files };
`;
}

const EXTENDED_SPECS: ReadonlyArray<{ kind: string; ext: string; expr: string }> = [
  { kind: 'odb', ext: 'zip', expr: `eda.pcb_ManufactureData.getOpenDatabaseDoublePlusFile('eda_bench_odb')` },
  { kind: 'step3d', ext: 'step', expr: `eda.pcb_ManufactureData.get3DFile('eda_bench_3d', 'step', ['Component Model'], 'Outfit', true)` },
  { kind: 'pdf', ext: 'pdf', expr: `eda.pcb_ManufactureData.getPdfFile('eda_bench_drawing')` },
  { kind: 'interactiveBom', ext: 'html', expr: `eda.pcb_ManufactureData.getInteractiveBomFile('eda_bench_ibom')` },
  { kind: 'pcbInfo', ext: 'txt', expr: `eda.pcb_ManufactureData.getPcbInfoFile('eda_bench_pcb_info')` },
];

async function captureExtendedDeliverableChunked(
  driver: EdaDriverPort,
  sid: string,
  spec: { kind: string; ext: string; expr: string },
): Promise<{ base64: string | null; bytes: number; ext: string; error?: string }> {
  const prepCode = `
    try {
      const f = await (${spec.expr});
      if (!f) return { ok: false, bytes: 0, chunks: 0, error: 'returned empty' };
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = () => reject(reader.error || new Error('FileReader error'));
        reader.readAsDataURL(f);
      });
      const bytes = Number(f.size || 0) || Math.floor((b64.length * 3) / 4);
      if (b64.length <= ${B64_CHUNK_CHARS}) {
        return { ok: true, bytes, chunks: 1, inlineBase64: b64 };
      }
      globalThis.__edaBenchMfgBuf = b64;
      const chunks = Math.ceil(b64.length / ${B64_CHUNK_CHARS});
      return { ok: true, bytes, chunks, inlineBase64: null };
    } catch (e) {
      return { ok: false, bytes: 0, chunks: 0, error: String(e && e.message ? e.message : e) };
    }
  `;
  const prep = await driver.invokeCode<{
    ok: boolean;
    bytes: number;
    chunks: number;
    inlineBase64?: string | null;
    error?: string;
  }>(sid, prepCode, {}, 90_000);
  if (!prep.ok || !prep.value || !prep.value.ok) {
    return {
      base64: null,
      bytes: 0,
      ext: spec.ext,
      error: prep.value?.error ?? prep.error?.message ?? 'export failed',
    };
  }
  if (typeof prep.value.inlineBase64 === 'string') {
    return { base64: prep.value.inlineBase64, bytes: prep.value.bytes, ext: spec.ext };
  }

  const parts: string[] = [];
  for (let i = 0; i < prep.value.chunks; i++) {
    const start = i * B64_CHUNK_CHARS;
    const end = start + B64_CHUNK_CHARS;
    const isLast = i === prep.value.chunks - 1;
    const chunkCode = `
      const s = String(globalThis.__edaBenchMfgBuf || '');
      const slice = s.slice(${start}, ${end});
      ${isLast ? 'delete globalThis.__edaBenchMfgBuf;' : ''}
      return slice;
    `;
    const cRes = await driver.invokeCode<string>(sid, chunkCode, {}, 30_000);
    if (!cRes.ok || typeof cRes.value !== 'string') {
      return { base64: null, bytes: 0, ext: spec.ext, error: `chunk ${i} transfer failed` };
    }
    parts.push(cRes.value);
  }
  return { base64: parts.join(''), bytes: prep.value.bytes, ext: spec.ext };
}

/**
 * Exports a complete native JLCEDA Pro manufacturing package (Gerber, Pick&Place, BOM, Netlist,
 * ODB++, 3D STEP, Fabrication PDF, Interactive BOM, PCB Info) inside an isolated sandbox
 * with automatic chunked binary transfer over JLCEDA's 8MB IPC bridge (Day 3).
 */
export async function exportManufacturePack(
  opts: ExportManufacturePackOptions,
): Promise<ExportManufacturePackResult> {
  const eprj3File = await resolveEprj3File(opts.projectPath);
  const discovered = await discoverEprj3Files(eprj3File);
  const projectName = path.basename(discovered.eprj3Path, '.eprj3');
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const familyAudit = await auditEprj3FamilyFromDisk(eprj3File);

  let activeDriver = opts.driver;
  if (!activeDriver) {
    const det = await detectCli();
    if (!det.ok) {
      throw new Error(`JLCEDA Pro CLI unavailable: ${det.warnings.join('; ') || 'not detected'}`);
    }
    activeDriver = new LcedaCliDriver(det.executable);
  }

  const includeExtended = opts.includeExtended !== false;
  const sandbox = await createSandboxCopy(
    discovered.projectDir,
    path.basename(discovered.eprj3Path),
    `export-mfg-${projectName}-${Date.now()}`,
  );

  let fileEntries: ManufacturePackRawProbe['files'] = {};
  try {
    await activeDriver.withHeadlessSession(sandbox.eprj3Path, async (sid) => {
      const coreRes = await activeDriver!.invokeCode<ManufacturePackRawProbe>(
        sid,
        buildCoreManufactureProbeJs(),
        {},
        90_000,
      );
      if (!coreRes.ok || !coreRes.value) {
        throw new Error(`Manufacture export probe failed: ${coreRes.error?.message ?? 'empty result'}`);
      }
      fileEntries = { ...(coreRes.value.files ?? {}) };

      if (includeExtended && coreRes.value.pcbName) {
        for (const spec of EXTENDED_SPECS) {
          if (fileEntries[spec.kind]?.base64) continue;
          fileEntries[spec.kind] = await captureExtendedDeliverableChunked(activeDriver!, sid, spec);
        }
      }
    });
  } finally {
    await sandbox.cleanup();
  }

  const savedPaths: Record<string, string> = {};
  for (const [key, info] of Object.entries(fileEntries)) {
    if (info && info.base64 && info.bytes > 0) {
      const outPath = path.join(outDir, `${projectName}-${key}.${info.ext}`);
      await writeFile(outPath, Buffer.from(info.base64, 'base64'));
      savedPaths[key] = outPath;
    }
  }

  const trackedKinds: ManufactureExportItem['kind'][] = includeExtended
    ? ['gerber', 'pickAndPlace', 'bom', 'netlist', 'odb', 'step3d', 'pdf']
    : ['gerber', 'pickAndPlace', 'bom', 'netlist'];

  const items: ManufactureExportItem[] = trackedKinds.map((kind) => {
    const raw = fileEntries[kind];
    const available = Boolean(raw && raw.bytes > 0 && savedPaths[kind]);
    return {
      kind,
      available,
      bytes: raw?.bytes ?? 0,
      filePath: savedPaths[kind],
      error: raw?.error,
    };
  });

  const extraExports = ['interactiveBom', 'pcbInfo']
    .filter((k) => k in fileEntries)
    .map((kind) => {
      const raw = fileEntries[kind]!;
      return {
        kind,
        available: Boolean(raw.bytes > 0 && savedPaths[kind]),
        bytes: raw.bytes,
        filePath: savedPaths[kind],
        error: raw.error,
      };
    });

  const gate = evaluateManufacturePackGate(items, { requireExtendedFormats: opts.strictExtended === true });
  const reportJsonPath = path.join(outDir, 'manufacture-pack.json');
  const reportMdPath = path.join(outDir, 'manufacture-pack.md');

  const mdLines = [
    `# Native JLCEDA Pro Manufacture Export Pack · ${projectName}`,
    '',
    `- **Family Integrity (.eprj3/.ecfg/.epan2)**: ${familyAudit.passed ? 'PASS' : 'FAIL'} — ${familyAudit.summary}`,
    `- **Manufacture Pack Gate**: ${gate.passed ? 'PASS' : 'FAIL'} — ${gate.summary}`,
    '',
    '| Deliverable | Status | Size (bytes) | File | Notes |',
    '|---|---|---:|---|---|',
    ...[...items, ...extraExports].map(
      (i) =>
        `| ${i.kind} | ${i.available ? 'READY' : 'MISSING'} | ${i.bytes} | ${i.filePath ? path.basename(i.filePath) : '—'} | ${i.error ?? 'OK'} |`,
    ),
  ];

  const result: ExportManufacturePackResult = {
    projectName,
    sourceProjectPath: discovered.eprj3Path,
    outDir,
    familyAudit,
    gate,
    extraExports,
    reportJsonPath,
    reportMdPath,
  };

  await writeFile(reportMdPath, `${mdLines.join('\n')}\n`, 'utf8');
  await writeFile(reportJsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}
