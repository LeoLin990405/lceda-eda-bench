import type { PcbProbeSnapshot } from '../core/types.js';

export interface HeadlessProbeResult {
  projectUuid: string;
  persisted: { ok: boolean; value?: unknown; error?: unknown };
  consistent: { ok?: boolean; timeout?: boolean };
  overlaps: {
    checkedCount?: number;
    overlaps?: unknown[];
    uncheckedComponents?: unknown[];
    sheetCount?: number;
    sheetNames?: string[];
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
  /** Populated when full-chain PCB verification is enabled (F2) */
  pcb?: PcbProbeSnapshot | null;
}

const PCB_PROBE_SNIPPET = `
let pcb = null;
try {
  const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
  if (Array.isArray(pcbs) && pcbs.length > 0) {
    const firstPcb = pcbs[0];
    const pcbTab = await eda.dmt_EditorControl.openDocument(firstPcb.uuid);
    if (pcbTab) {
      await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
    }
    const pcbExportErrors = {};
    let componentDesignators = [];
    try {
      const pcbComps = await eda.pcb_PrimitiveComponent.getAll();
      componentDesignators = Array.isArray(pcbComps)
        ? pcbComps.map(c => String(c.getState_Designator ? c.getState_Designator() : '')).filter(Boolean)
        : [];
    } catch (e) { pcbExportErrors.components = String(e); }

    let ratlineCount = 0;
    try {
      const rat = await eda.pcb_Document.getRatlines();
      ratlineCount = Array.isArray(rat && rat.items) ? rat.items.length : (Array.isArray(rat) ? rat.length : 0);
    } catch (e) { pcbExportErrors.ratlines = String(e); }

    let drcPassed = false;
    let drcCategories = [];
    try {
      drcPassed = Boolean(await eda.pcb_Drc.check(true, false, false));
      const drcTree = await eda.pcb_Drc.check(true, false, true);
      drcCategories = Array.isArray(drcTree)
        ? drcTree.map(cat => {
            const samples = [];
            const sub = Array.isArray(cat.list) ? cat.list : [];
            for (const g of sub) {
              const inner = Array.isArray(g.list) ? g.list : [g];
              for (const item of inner) {
                if (samples.length >= 5) break;
                const s = (item && item.obj1 && item.obj1.suffix) || (item && item.net) || (g && g.name) || '';
                if (s) samples.push(String(s));
              }
            }
            return { name: String(cat.name || 'UNKNOWN'), count: Number(cat.count || sub.length || 0), samples };
          })
        : [];
    } catch (e) { pcbExportErrors.drc = String(e); }

    let gerberBase64 = null;
    let gerberBytes = 0;
    let pickAndPlaceCsv = null;
    let pickAndPlaceBase64 = null;
    let pickAndPlaceBytes = 0;
    try {
      const gb = await eda.pcb_ManufactureData.getGerberFile('eda_bench_gerber');
      if (gb) {
        gerberBase64 = await blobToBase64(gb);
        gerberBytes = Number(gb.size || 0);
      }
    } catch (e) { pcbExportErrors.gerber = String(e); }
    try {
      const pnp = await eda.pcb_ManufactureData.getPickAndPlaceFile('eda_bench_pnp', 'csv', 'mm');
      if (pnp) {
        pickAndPlaceBase64 = await blobToBase64(pnp);
        pickAndPlaceBytes = Number(pnp.size || 0);
      }
    } catch (e) { pcbExportErrors.pickAndPlace = String(e); }
    let stackup = null;
    try {
      if (eda.pcb_Layer && eda.pcb_Layer.getStackup) {
        stackup = await eda.pcb_Layer.getStackup();
      }
    } catch (e) { pcbExportErrors.stackup = String(e); }
    pcb = {
      pcbUuid: firstPcb.uuid,
      pcbName: firstPcb.name || 'PCB1',
      componentDesignators,
      ratlineCount,
      drcPassed,
      drcCategories,
      gerberBase64,
      gerberBytes,
      pickAndPlaceCsv,
      pickAndPlaceBase64,
      pickAndPlaceBytes,
      stackup,
      exportErrors: pcbExportErrors,
    };
  }
} catch (e) {
  exportErrors.pcb = String(e);
}
`;

export function buildHeadlessProbeJs(includePcb: boolean): string {
  return `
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
const allPages = (Array.isArray(schList) ? schList : []).flatMap(s => Array.isArray(s.page) ? s.page : []);
if (allPages.length === 0) {
  throw new Error('SCHEMATIC_MISSING: no schematic page found in project');
}
const exportErrors = {};
let totalCheckedCount = 0;
const allOverlaps = [];
const sheetNames = [];
for (const p of allPages) {
  const tabId = await eda.dmt_EditorControl.openDocument(p.uuid);
  if (tabId) {
    await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000);
  }
  try {
    const sheetOv = await eda.sch_Document.checkComponentOverlaps();
    totalCheckedCount += Number(sheetOv && sheetOv.checkedCount ? sheetOv.checkedCount : 0);
    if (sheetOv && Array.isArray(sheetOv.overlaps)) {
      for (const item of sheetOv.overlaps) {
        allOverlaps.push({ sheet: p.name || p.uuid, item });
      }
    }
  } catch (e) {
    exportErrors.overlaps = exportErrors.overlaps ? exportErrors.overlaps + '; ' + String(e) : String(e);
  }
  sheetNames.push(String(p.name || p.uuid));
}
if (allPages.length > 1) {
  const firstTab = await eda.dmt_EditorControl.openDocument(allPages[0].uuid);
  if (firstTab) await eda.dmt_EditorControl.waitForDocumentReady(firstTab, 60000);
}

const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId: curProj.uuid, timeoutMs: 60000 });
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const overlaps = {
  checkedCount: totalCheckedCount,
  overlaps: allOverlaps,
  sheetCount: allPages.length,
  sheetNames,
};
let drcViolations = [];
try {
  const rawDrc = await eda.sch_Drc.check(true, false, true);
  drcViolations = Array.isArray(rawDrc) ? rawDrc : [];
} catch (e) {
  exportErrors.schDrc = String(e);
}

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

${includePcb ? PCB_PROBE_SNIPPET : 'const pcb = null;'}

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
  pcb,
};
`;
}

export const HEADLESS_PROBE_JS = buildHeadlessProbeJs(false);
