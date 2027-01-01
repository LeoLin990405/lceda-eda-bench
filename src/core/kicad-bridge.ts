export interface KicadEpcb2NormalizationResult {
  normalizedText: string;
  footprintCanvasPatched: number;
  illegalFootprintPartsRemoved: number;
  ruleRecordsPatched: number;
  arcRecordsPatched: number;
  dimensionStubsRemoved: number;
  totalPatches: number;
}

export interface KicadEsch2NormalizationResult {
  normalizedText: string;
  missingWireGroupsSynthesized: number;
  degenerateRectsRemoved: number;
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
  layerBrightness: 'NORMAL',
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
  let arcRecordsPatched = 0;
  let dimensionStubsRemoved = 0;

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

    // 2. Backfill required CANVAS fields & coerce numeric layerBrightness -> ELayerBrightness string
    if (type === 'CANVAS') {
      let changed = false;
      for (const [k, v] of Object.entries(DEFAULT_CANVAS_FIELDS)) {
        if (body[k] === undefined) {
          body[k] = v;
          changed = true;
        }
      }
      if (typeof body.layerBrightness !== 'string' || !['NORMAL', 'INACTIVE_GRAY', 'INACTIVE_HIDDEN'].includes(body.layerBrightness)) {
        body.layerBrightness = 'NORMAL';
        changed = true;
      }
      if (changed) {
        footprintCanvasPatched += 1;
        outLines.push(`${JSON.stringify(head)}||${JSON.stringify(body)}|`);
        continue;
      }
    }

    // 2b. Backfill required `arcType: "DOT"` on KiCad-converted PCB ARC primitives
    if (type === 'ARC' && typeof body.arcType !== 'string') {
      body.arcType = 'DOT';
      arcRecordsPatched += 1;
      outLines.push(`${JSON.stringify(head)}||${JSON.stringify(body)}|`);
      continue;
    }

    // 2c. Strip malformed TPanelDimension stubs (`dimensionType` without `coords`) emitted inside PCB docs
    if (curDocType === 'PCB' && type === 'DIMENSION' && !Array.isArray(body.coords)) {
      dimensionStubsRemoved += 1;
      continue;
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
    arcRecordsPatched,
    dimensionStubsRemoved,
    totalPatches:
      footprintCanvasPatched +
      illegalFootprintPartsRemoved +
      ruleRecordsPatched +
      arcRecordsPatched +
      dimensionStubsRemoved,
  };
}

/**
 * Pure post-conversion normalizer for `.esch2` files emitted by `kicad-to-easyeda-eprj3`:
 *  1. Synthesizes missing `WIRE` parent group records for `LINE` atoms with dangling `lineGroup`
 *     (preventing JLCEDA Pro from silently dropping schematic wires on multi-sheet boards).
 *  2. Removes degenerate zero-area `RECT` atoms (`dotX1 === dotX2 && dotY1 === dotY2`).
 */
export function normalizeConvertedEsch2(esch2Text: string): KicadEsch2NormalizationResult {
  const rawLines = esch2Text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  // Split into embedded sub-documents delimited by DOCHEAD
  const docChunks: string[][] = [];
  for (const line of rawLines) {
    if (line.startsWith('{"type":"DOCHEAD"') || docChunks.length === 0) {
      docChunks.push([line]);
    } else {
      docChunks[docChunks.length - 1]!.push(line);
    }
  }

  let missingWireGroupsSynthesized = 0;
  let degenerateRectsRemoved = 0;
  const outLines: string[] = [];

  for (const chunk of docChunks) {
    const existingGroups = new Set<string>();
    const referencedGroups: string[] = [];
    const seenRef = new Set<string>();
    let firstLineIdx = -1;
    const filtered: string[] = [];

    for (const rawLine of chunk) {
      const sepIdx = rawLine.indexOf('||');
      if (sepIdx < 0) {
        filtered.push(rawLine);
        continue;
      }
      let head: Record<string, unknown>;
      let body: Record<string, unknown>;
      try {
        head = JSON.parse(rawLine.slice(0, sepIdx)) as Record<string, unknown>;
        const rest = rawLine.slice(sepIdx + 2);
        const bodyStr = rest.endsWith('|') ? rest.slice(0, -1) : rest;
        body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};
      } catch {
        filtered.push(rawLine);
        continue;
      }

      const type = typeof head.type === 'string' ? head.type : '';
      const id = typeof head.id === 'string' ? head.id : '';

      if (type === 'WIRE' || type === 'BUS') {
        if (id) existingGroups.add(id);
        filtered.push(rawLine);
        continue;
      }
      if (
        type === 'RECT' &&
        typeof body.dotX1 === 'number' &&
        typeof body.dotX2 === 'number' &&
        typeof body.dotY1 === 'number' &&
        typeof body.dotY2 === 'number' &&
        body.dotX1 === body.dotX2 &&
        body.dotY1 === body.dotY2
      ) {
        degenerateRectsRemoved += 1;
        continue;
      }
      if (type === 'LINE' && typeof body.lineGroup === 'string' && body.lineGroup.trim()) {
        if (firstLineIdx < 0) firstLineIdx = filtered.length;
        const gid = body.lineGroup.trim();
        if (!seenRef.has(gid)) {
          seenRef.add(gid);
          referencedGroups.push(gid);
        }
      }
      filtered.push(rawLine);
    }

    const missing = referencedGroups.filter((gid) => !existingGroups.has(gid));
    if (missing.length > 0 && firstLineIdx >= 0) {
      const synthesized = missing.map(
        (gid) => `{"type":"WIRE","ticket":0,"id":${JSON.stringify(gid)}}||{"groupId":"","locked":false,"zIndex":1}|`,
      );
      missingWireGroupsSynthesized += synthesized.length;
      filtered.splice(firstLineIdx, 0, ...synthesized);
    }
    outLines.push(...filtered);
  }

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
    missingWireGroupsSynthesized,
    degenerateRectsRemoved,
    totalPatches: missingWireGroupsSynthesized + degenerateRectsRemoved,
  };
}
