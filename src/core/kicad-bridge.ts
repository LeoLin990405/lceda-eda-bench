export interface KicadEpcb2NormalizationResult {
  normalizedText: string;
  footprintCanvasPatched: number;
  illegalFootprintPartsRemoved: number;
  ruleRecordsPatched: number;
  totalPatches: number;
}

const DEFAULT_CANVAS_FIELDS: Record<string, unknown> = {
  unit: 'mil',
  gridXSize: 5,
  gridYSize: 5,
  snapXSize: 5,
  snapYSize: 5,
  altSnapXSize: 1,
  altSnapYSize: 1,
  gridType: 'OUTLETS',
  multiGridType: 'NONE',
  multiGridRatio: 5,
  highlightValue: 0.5,
  layerBrightness: 0.5,
};

const DEFAULT_RULE_FIELDS: Record<string, unknown> = {
  ruleOrder: 0,
  ruleKeyValue: {},
  copperValue: {},
  innerPlaneValue: {},
};

/**
 * Pure post-conversion normalizer for `.epcb2` files produced by official
 * `easyeda/kicad-to-easyeda-eprj3` (v1.0.x), repairing 3 known schema omissions
 * flagged by `lceda-pro format validate` without mutating any copper/net geometry (INV-SDD-1).
 */
export function normalizeConvertedEpcb2(epcb2Text: string): KicadEpcb2NormalizationResult {
  const lines = epcb2Text.split(/\r?\n/);
  let curDocType = '';
  let footprintCanvasPatched = 0;
  let illegalFootprintPartsRemoved = 0;
  let ruleRecordsPatched = 0;

  const outLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const sepIdx = rawLine.indexOf('||');
    if (sepIdx < 0) {
      outLines.push(rawLine);
      continue;
    }

    let head: Record<string, unknown>;
    let body: Record<string, unknown>;
    const hadPipe = rawLine.endsWith('|');
    try {
      head = JSON.parse(rawLine.slice(0, sepIdx)) as Record<string, unknown>;
      const rest = rawLine.slice(sepIdx + 2);
      const bodyStr = hadPipe ? rest.slice(0, -1) : rest;
      body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};
    } catch {
      outLines.push(rawLine);
      continue;
    }

    const type = typeof head.type === 'string' ? head.type : '';
    if (type === 'DOCHEAD') {
      curDocType = typeof body.docType === 'string' ? body.docType : '';
      outLines.push(rawLine);
      continue;
    }

    // 1. Strip illegal PART records inside embedded FOOTPRINT sub-documents
    if (curDocType === 'FOOTPRINT' && type === 'PART') {
      illegalFootprintPartsRemoved += 1;
      continue;
    }

    // 2. Backfill required CANVAS fields inside embedded FOOTPRINT / PCB docs
    if (type === 'CANVAS') {
      let changed = false;
      for (const [k, v] of Object.entries(DEFAULT_CANVAS_FIELDS)) {
        if (body[k] === undefined) {
          body[k] = v;
          changed = true;
        }
      }
      if (changed) {
        footprintCanvasPatched += 1;
        outLines.push(`${JSON.stringify(head)}||${JSON.stringify(body)}|`);
        continue;
      }
    }

    // 3. Drop empty RULE_SELECTOR `{}` stubs emitted by upstream kicad-to-easyeda-eprj3
    if (type === 'RULE_SELECTOR' && Object.keys(body).length === 0) {
      ruleRecordsPatched += 1;
      continue;
    }

    // 4. Backfill missing rule metadata fields on RULE_CONFIG records
    if (type === 'RULE_CONFIG' || (type === 'RULE' && head.id === 'RULE_CONFIG')) {
      let changed = false;
      for (const [k, v] of Object.entries(DEFAULT_RULE_FIELDS)) {
        if (body[k] === undefined) {
          body[k] = v;
          changed = true;
        }
      }
      if (changed) {
        ruleRecordsPatched += 1;
        outLines.push(`${JSON.stringify(head)}||${JSON.stringify(body)}|`);
        continue;
      }
    }

    // 5. Backfill required `preferenceConfig` field on PCB PREFERENCE records
    if (type === 'PREFERENCE' && body.preferenceConfig === undefined) {
      body.preferenceConfig = '';
      ruleRecordsPatched += 1;
      outLines.push(`${JSON.stringify(head)}||${JSON.stringify(body)}|`);
      continue;
    }

    outLines.push(rawLine);
  }

  // Enforce JLCEDA Pro `.epcb2` invariant: every line except the final non-empty line ends with `|`
  for (let i = 0; i < outLines.length; i++) {
    const isLast = i === outLines.length - 1;
    const cur = outLines[i]!;
    if (isLast && cur.endsWith('|')) {
      outLines[i] = cur.slice(0, -1);
    } else if (!isLast && !cur.endsWith('|')) {
      outLines[i] = `${cur}|`;
    }
  }

  return {
    normalizedText: outLines.join('\n'),
    footprintCanvasPatched,
    illegalFootprintPartsRemoved,
    ruleRecordsPatched,
    totalPatches: footprintCanvasPatched + illegalFootprintPartsRemoved + ruleRecordsPatched,
  };
}
