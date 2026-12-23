export interface HeadlessProbeResult {
  projectUuid: string;
  persisted: { ok: boolean; value?: unknown; error?: unknown };
  consistent: { ok?: boolean; timeout?: boolean };
  overlaps: {
    checkedCount?: number;
    overlaps?: unknown[];
    uncheckedComponents?: unknown[];
  };
  drcViolations: Array<{
    type?: string;
    rule?: string;
    message?: string;
    primitives?: Array<{ primitiveId?: string; name?: string }>;
  }>;
  netlistText: string | null;
  bomCsvText: string | null;
  pngBase64: string | null;
  exportErrors: Record<string, string>;
}

/**
 * Executed inside an isolated JLCEDA Pro headless session via `invoke --code-file`.
 * Polls for project mount (1-3s after open --path), awaits both persistence & canvas barriers,
 * runs overlap check + strict verbose SCH_Drc, and exports Netlist, BOM CSV, and PNG.
 */
export const HEADLESS_PROBE_JS = `
let curProj = null;
for (let i = 0; i < 24; i++) {
  curProj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
  if (curProj && curProj.uuid) break;
  await new Promise(r => eda.sys_Timer.setTimeoutTimer('wait-proj-' + Math.random(), 500, r));
}
if (!curProj || !curProj.uuid) {
  throw new Error('PROJECT_LOAD_TIMEOUT: getCurrentProjectInfo returned null after open --path');
}
await eda.dmt_Project.waitForReady(curProj.uuid, 60000);
const schList = await eda.dmt_Schematic.getAllSchematicsInfo();
if (!schList || schList.length === 0 || !schList[0].page || schList[0].page.length === 0) {
  throw new Error('SCHEMATIC_MISSING: no schematic page found in project');
}
const page = schList[0].page[0];
const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
if (tabId) {
  await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
}

const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId: curProj.uuid, timeoutMs: 60000 });
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const overlaps = await eda.sch_Document.checkComponentOverlaps();
const drcViolations = await eda.sch_Drc.check(true, false, true);

async function blobToText(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('FileReader text error'));
    reader.readAsText(blob);
  });
}
async function blobToBase64(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('FileReader b64 error'));
    reader.readAsDataURL(blob);
  });
}

const exportErrors = {};
let netlistText = null;
let bomCsvText = null;
let pngBase64 = null;

try {
  const nl = await eda.sch_ManufactureData.getNetlistFile('eda_bench_netlist', 'JLCEDA');
  if (nl) netlistText = await blobToText(nl);
} catch (e) { exportErrors.netlist = String(e); }

try {
  const bom = await eda.sch_ManufactureData.getBomFile('eda_bench_bom', 'csv');
  if (bom) bomCsvText = await blobToText(bom);
} catch (e) { exportErrors.bom = String(e); }

try {
  const png = await eda.sch_ManufactureData.getPngFile('eda_bench_schematic', { width: 2000 });
  if (png) pngBase64 = await blobToBase64(png);
} catch (e) { exportErrors.png = String(e); }

return {
  projectUuid: curProj.uuid,
  persisted,
  consistent,
  overlaps,
  drcViolations: Array.isArray(drcViolations) ? drcViolations : [],
  netlistText,
  bomCsvText,
  pngBase64,
  exportErrors,
};
`;
