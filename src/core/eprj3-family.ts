import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

export interface Eprj3ManifestSummary {
  ok: boolean;
  name: string;
  format: string;
  boardUuids: string[];
  schematicUuids: string[];
  sheetCount: number;
  pcbUuids: string[];
  panelUuids: string[];
  universalSettings: {
    netLabelCrossPageConnection?: boolean;
    netFlagCrossLayerConnection?: boolean;
    nonElectronicAddIntoBom?: boolean;
    nonElectronicUpdatePcb?: boolean;
    wireMultipleNet?: boolean;
  };
  parseError?: string;
}

export interface Epan2PanelSummary {
  fileName: string;
  ok: boolean;
  docType: string;
  uuid: string;
  title: string;
  editVersion: string;
  recordCount: number;
  boardInstanceCount: number;
  hasVCut: boolean;
  hasStampHoles: boolean;
  hasFiducials: boolean;
  hasToolingHoles: boolean;
  isEmptyPanel: boolean;
  parseError?: string;
}

export interface EcfgConfigSummary {
  fileName: string;
  ok: boolean;
  docType: string;
  uuid: string;
  title: string;
  boardUuid: string;
  editVersion: string;
  recordCount: number;
  ruleRecordCount: number;
  parseError?: string;
}

export interface Eprj3FamilyAuditResult {
  passed: boolean;
  summary: string;
  manifest: Eprj3ManifestSummary;
  panels: Epan2PanelSummary[];
  configs: EcfgConfigSummary[];
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
}

export interface ManufactureExportItem {
  kind: 'gerber' | 'pickAndPlace' | 'bom' | 'netlist' | 'odb' | 'step3d' | 'pdf';
  available: boolean;
  bytes: number;
  filePath?: string;
  error?: string;
}

export interface ManufacturePackGateResult {
  passed: boolean;
  summary: string;
  readyCount: number;
  totalCount: number;
  items: ManufactureExportItem[];
  findings: Finding[];
}

function parsePipeJsonLines(raw: string): Array<{ head: Record<string, unknown>; body: Record<string, unknown>; rawLine: string }> {
  const out: Array<{ head: Record<string, unknown>; body: Record<string, unknown>; rawLine: string }> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf('||');
    if (sep >= 0) {
      const left = trimmed.slice(0, sep).trim();
      const right = trimmed.slice(sep + 2).replace(/\|$/, '').trim();
      const head = JSON.parse(left) as Record<string, unknown>;
      const body = right ? (JSON.parse(right) as Record<string, unknown>) : {};
      out.push({ head, body, rawLine: trimmed });
    } else if (trimmed.startsWith('[')) {
      const arr = JSON.parse(trimmed) as unknown[];
      const recType = typeof arr[0] === 'string' ? arr[0] : 'ARRAY';
      out.push({ head: { type: recType }, body: { values: arr.slice(1) }, rawLine: trimmed });
    } else {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      out.push({ head: obj, body: obj, rawLine: trimmed });
    }
  }
  return out;
}

/**
 * Parses a JLCEDA Pro `.eprj3` JSON manifest into a structured cross-file summary (INV-SDD-1).
 */
export function parseEprj3Manifest(raw: string): Eprj3ManifestSummary {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const profile = (parsed.profile && typeof parsed.profile === 'object' ? parsed.profile : {}) as Record<string, unknown>;
    const boardsObj = (profile.boards && typeof profile.boards === 'object' ? profile.boards : {}) as Record<string, unknown>;
    const schsObj = (profile.schematics && typeof profile.schematics === 'object' ? profile.schematics : {}) as Record<string, unknown>;
    const sheetsObj = (profile.sheets && typeof profile.sheets === 'object' ? profile.sheets : {}) as Record<string, unknown>;
    const pcbsObj = (profile.pcbs && typeof profile.pcbs === 'object' ? profile.pcbs : {}) as Record<string, unknown>;
    const panelsObj = (profile.panels && typeof profile.panels === 'object' ? profile.panels : {}) as Record<string, unknown>;

    const cfg = (parsed.config && typeof parsed.config === 'object' ? parsed.config : {}) as Record<string, unknown>;
    const settings = (cfg.settings && typeof cfg.settings === 'object' ? cfg.settings : {}) as Record<string, unknown>;
    const univ = (settings.UNIVERSAL && typeof settings.UNIVERSAL === 'object' ? settings.UNIVERSAL : {}) as Record<string, unknown>;
    const univData = (univ.data && typeof univ.data === 'object' ? univ.data : {}) as Record<string, unknown>;

    return {
      ok: true,
      name: typeof parsed.name === 'string' ? parsed.name : '',
      format: typeof parsed.format === 'string' ? parsed.format : '',
      boardUuids: Object.keys(boardsObj),
      schematicUuids: Object.keys(schsObj),
      sheetCount: Object.keys(sheetsObj).length,
      pcbUuids: Object.keys(pcbsObj),
      panelUuids: Object.keys(panelsObj),
      universalSettings: {
        netLabelCrossPageConnection:
          typeof univData.netLabelCrossPageConnection === 'boolean' ? univData.netLabelCrossPageConnection : undefined,
        netFlagCrossLayerConnection:
          typeof univData.netFlagCrossLayerConnection === 'boolean' ? univData.netFlagCrossLayerConnection : undefined,
        nonElectronicAddIntoBom:
          typeof univData.nonElectronicAddIntoBom === 'boolean' ? univData.nonElectronicAddIntoBom : undefined,
        nonElectronicUpdatePcb:
          typeof univData.nonElectronicUpdatePcb === 'boolean' ? univData.nonElectronicUpdatePcb : undefined,
        wireMultipleNet: typeof univData.wireMultipleNet === 'boolean' ? univData.wireMultipleNet : undefined,
      },
    };
  } catch (err) {
    return {
      ok: false,
      name: '',
      format: '',
      boardUuids: [],
      schematicUuids: [],
      sheetCount: 0,
      pcbUuids: [],
      panelUuids: [],
      universalSettings: {},
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Parses a JLCEDA Pro `.epan2` panelization document (INV-SDD-1, zero I/O).
 */
export function parseEpan2Panel(raw: string, fileName = 'Panel1.epan2'): Epan2PanelSummary {
  try {
    const records = parsePipeJsonLines(raw);
    let docType = '';
    let uuid = '';
    let title = '';
    let editVersion = '';
    let boardInstanceCount = 0;
    let hasVCut = false;
    let hasStampHoles = false;
    let hasFiducials = false;
    let hasToolingHoles = false;

    for (const rec of records) {
      const t = String(rec.head.type ?? '').toUpperCase();
      if (t === 'DOCHEAD') {
        docType = String(rec.body.docType ?? '');
        uuid = String(rec.body.uuid ?? '');
        editVersion = String(rec.body.editVersion ?? '');
      } else if (t === 'META') {
        title = String(rec.body.title ?? '');
      } else if (/BOARD|SUBBOARD|PANEL_BOARD|PCB_REF|IMPORT_BOARD/.test(t)) {
        boardInstanceCount++;
      } else if (/VCUT|V_CUT|VSCORE/.test(t)) {
        hasVCut = true;
      } else if (/STAMP|MOUSE_BITE|TAB/.test(t)) {
        hasStampHoles = true;
      } else if (/FIDUCIAL|MARK/.test(t)) {
        hasFiducials = true;
      } else if (/TOOLING|LOCATION_HOLE|MOUNT_HOLE/.test(t)) {
        hasToolingHoles = true;
      }
      if (/v[-_]?cut|vscore/i.test(rec.rawLine)) hasVCut = true;
      if (/stamp[-_]?hole|mouse[-_]?bite/i.test(rec.rawLine)) hasStampHoles = true;
      if (/fiducial/i.test(rec.rawLine)) hasFiducials = true;
    }

    const ok = docType.toUpperCase() === 'PANEL' && Boolean(uuid);
    return {
      fileName,
      ok,
      docType,
      uuid,
      title,
      editVersion,
      recordCount: records.length,
      boardInstanceCount,
      hasVCut,
      hasStampHoles,
      hasFiducials,
      hasToolingHoles,
      isEmptyPanel: boardInstanceCount === 0,
      parseError: ok ? undefined : 'Missing valid PANEL DOCHEAD or uuid',
    };
  } catch (err) {
    return {
      fileName,
      ok: false,
      docType: '',
      uuid: '',
      title: '',
      editVersion: '',
      recordCount: 0,
      boardInstanceCount: 0,
      hasVCut: false,
      hasStampHoles: false,
      hasFiducials: false,
      hasToolingHoles: false,
      isEmptyPanel: true,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Parses a JLCEDA Pro `.ecfg` schematic/PCB configuration & rule file (INV-SDD-1, zero I/O).
 */
export function parseEcfgConfig(raw: string, fileName = 'Schematic1.ecfg'): EcfgConfigSummary {
  try {
    const records = parsePipeJsonLines(raw);
    let docType = '';
    let uuid = '';
    let title = '';
    let boardUuid = '';
    let editVersion = '';
    let ruleRecordCount = 0;

    for (const rec of records) {
      const t = String(rec.head.type ?? '').toUpperCase();
      if (t === 'DOCHEAD') {
        docType = String(rec.body.docType ?? '');
        uuid = String(rec.body.uuid ?? '');
        editVersion = String(rec.body.editVersion ?? '');
      } else if (t === 'META') {
        title = String(rec.body.title ?? '');
        boardUuid = String(rec.body.board ?? '');
      } else if (/RULE|DRC|NETCLASS|PREFERENCE|CONSTRAINT/.test(t)) {
        ruleRecordCount++;
      }
    }

    const ok = Boolean(docType) && Boolean(uuid);
    return {
      fileName,
      ok,
      docType,
      uuid,
      title,
      boardUuid,
      editVersion,
      recordCount: records.length,
      ruleRecordCount,
      parseError: ok ? undefined : 'Missing valid DOCHEAD or uuid in .ecfg',
    };
  } catch (err) {
    return {
      fileName,
      ok: false,
      docType: '',
      uuid: '',
      title: '',
      boardUuid: '',
      editVersion: '',
      recordCount: 0,
      ruleRecordCount: 0,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Cross-validates the full `.eprj3` format family: manifest ↔ `.ecfg` ↔ `.epan2` (INV-SDD-1).
 */
export function evaluateEprj3FamilyIntegrity(input: {
  manifestText: string;
  epan2Files: Array<{ relPath: string; text: string }>;
  ecfgFiles: Array<{ relPath: string; text: string }>;
}): Eprj3FamilyAuditResult {
  const manifest = parseEprj3Manifest(input.manifestText);
  const panels = input.epan2Files.map((f) => parseEpan2Panel(f.text, f.relPath));
  const configs = input.ecfgFiles.map((f) => parseEcfgConfig(f.text, f.relPath));
  const findings: Finding[] = [];

  if (!manifest.ok) {
    findings.push({ severity: 'error', code: 'EPRJ3_MANIFEST_INVALID', message: `Manifest .eprj3 JSON failed to parse: ${manifest.parseError ?? 'unknown error'}` });
  } else {
    if (manifest.format && manifest.format !== 'folder') {
      findings.push({ severity: 'warn', code: 'EPRJ3_NON_FOLDER_FORMAT', message: `Expected .eprj3 folder format, got "${manifest.format}".` });
    }
    if (manifest.sheetCount > 1 && manifest.universalSettings.netLabelCrossPageConnection === false) {
      findings.push({ severity: 'warn', code: 'EPRJ3_CROSS_PAGE_NETLABEL_DISABLED', message: `Multi-sheet project (${manifest.sheetCount} sheets) has netLabelCrossPageConnection=false in .eprj3 config.` });
    }
  }

  const boardSet = new Set(manifest.boardUuids);
  const panelSet = new Set(manifest.panelUuids);

  for (const cfg of configs) {
    if (!cfg.ok) {
      findings.push({ severity: 'error', code: 'ECFG_SYNTAX_INVALID', message: `Invalid .ecfg file ${cfg.fileName}: ${cfg.parseError ?? 'parse error'}`, location: cfg.fileName });
      continue;
    }
    if (manifest.ok && cfg.boardUuid && boardSet.size > 0 && !boardSet.has(cfg.boardUuid)) {
      findings.push({ severity: 'error', code: 'ECFG_ORPHAN_BOARD_UUID', message: `${cfg.fileName} references board UUID "${cfg.boardUuid}" not declared in .eprj3 manifest.`, location: cfg.fileName });
    }
  }

  for (const pnl of panels) {
    if (!pnl.ok) {
      findings.push({ severity: 'error', code: 'EPAN2_SYNTAX_INVALID', message: `Invalid .epan2 panel file ${pnl.fileName}: ${pnl.parseError ?? 'parse error'}`, location: pnl.fileName });
      continue;
    }
    if (manifest.ok && panelSet.size > 0 && !panelSet.has(pnl.uuid)) {
      findings.push({ severity: 'warn', code: 'EPAN2_UNREGISTERED_UUID', message: `${pnl.fileName} panel UUID "${pnl.uuid}" is not registered in .eprj3 profile.panels.`, location: pnl.fileName });
    }
    if (pnl.boardInstanceCount >= 2 && !pnl.hasVCut && !pnl.hasStampHoles) {
      findings.push({ severity: 'error', code: 'EPAN2_MISSING_SEPARATION_FEATURES', message: `Panel ${pnl.fileName} places ${pnl.boardInstanceCount} sub-boards without V-Cut or Stamp Hole separation features.`, location: pnl.fileName });
    }
    if (pnl.boardInstanceCount >= 2 && !pnl.hasFiducials) {
      findings.push({ severity: 'warn', code: 'EPAN2_MISSING_PANEL_FIDUCIALS', message: `Panel ${pnl.fileName} places ${pnl.boardInstanceCount} sub-boards without SMT optical fiducial marks.`, location: pnl.fileName });
    }
  }

  const passed = findings.every((f) => f.severity !== 'error');
  const activePanels = panels.filter((p) => !p.isEmptyPanel).length;
  const summary = passed
    ? `.eprj3 Family OK (${manifest.sheetCount} sheets, ${configs.length} .ecfg, ${panels.length} .epan2 [${activePanels} active panel(s)]).`
    : `.eprj3 Family FAILED (${findings.filter((f) => f.severity === 'error').length} error(s) across .eprj3/.ecfg/.epan2).`;

  return {
    passed,
    summary,
    manifest,
    panels,
    configs,
    metrics: {
      eprj3FamilyPassed: passed,
      eprj3SheetCount: manifest.sheetCount,
      ecfgCount: configs.length,
      epan2Count: panels.length,
      epan2ActivePanelCount: activePanels,
    },
    findings,
  };
}

/**
 * Evaluates full native JLCEDA `PCB_ManufactureData` export deliverable pack readiness (INV-SDD-1).
 */
export function evaluateManufacturePackGate(
  items: ManufactureExportItem[],
  opts?: { requireExtendedFormats?: boolean },
): ManufacturePackGateResult {
  const findings: Finding[] = [];
  const requiredCore = new Set<ManufactureExportItem['kind']>(['gerber', 'pickAndPlace', 'bom', 'netlist']);

  for (const item of items) {
    const isCore = requiredCore.has(item.kind);
    if (!item.available || item.bytes <= 0) {
      if (isCore || opts?.requireExtendedFormats) {
        findings.push({
          severity: isCore ? 'error' : 'warn',
          code: `MFG_EXPORT_MISSING_${item.kind.toUpperCase()}`,
          message: `Manufacturing export "${item.kind}" missing or empty${item.error ? ` (${item.error})` : ''}.`,
          location: item.kind,
        });
      }
    }
  }

  const readyCount = items.filter((i) => i.available && i.bytes > 0).length;
  const passed = findings.every((f) => f.severity !== 'error');
  const summary = passed
    ? `Manufacture Export Pack OK (${readyCount}/${items.length} deliverables ready: ${items.filter((i) => i.available && i.bytes > 0).map((i) => i.kind).join(', ')}).`
    : `Manufacture Export Pack FAILED (${findings.filter((f) => f.severity === 'error').length} core export error(s)).`;

  return {
    passed,
    summary,
    readyCount,
    totalCount: items.length,
    items,
    findings,
  };
}
