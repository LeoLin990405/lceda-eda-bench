import { parse as parseCsvSync } from 'csv-parse/sync';
import iconv from 'iconv-lite';
import { parseGerberArchive, type GerberArchiveAnalysis } from './gerber-parser.js';

export interface PickAndPlaceRow {
  designator: string;
  midXMm: number;
  midYMm: number;
  layer: string;
  rotationDeg: number;
  footprint: string;
  value: string;
}

export interface PickAndPlaceAnalysis {
  encoding: 'utf16le' | 'utf16be' | 'utf8';
  delimiter: '\t' | ',';
  decodedText: string;
  rows: PickAndPlaceRow[];
  duplicateDesignators: string[];
  invalidCoordDesignators: string[];
  invalidRotationDesignators?: string[];
  blankDesignatorLines?: number[];
  malformedLines?: number[];
  rejectedRows?: Array<{
    lineNumber: number;
    designator: string;
    reason: 'blank_designator' | 'invalid_coord' | 'duplicate_designator' | 'invalid_rotation' | 'parse_error' | 'column_overflow';
  }>;
}

export interface DfmFinding {
  severity: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  location?: string;
}

export interface DfmGateOptions {
  minDrillMm?: number;
  maxBoardWidthMm?: number;
  maxBoardHeightMm?: number;
  pnpMarginMm?: number;
  requireBoardOutline?: boolean;
  checkPnpInBounds?: boolean;
}

export interface DfmAnalysisResult {
  passed: boolean;
  gerber: GerberArchiveAnalysis | null;
  pickAndPlace: PickAndPlaceAnalysis | null;
  qualifiesJlcPromo100x100: boolean;
  outOfBoundsDesignators: string[];
  findings: DfmFinding[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function decodePickAndPlaceText(buf: Buffer): { text: string; encoding: 'utf16le' | 'utf16be' | 'utf8' } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: iconv.decode(buf, 'utf16-le', { stripBOM: true }), encoding: 'utf16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: iconv.decode(buf, 'utf16-be', { stripBOM: true }), encoding: 'utf16be' };
  }
  return { text: iconv.decode(buf, 'utf8', { stripBOM: true }), encoding: 'utf8' };
}

function parseCoordMm(raw: string): number {
  const cleaned = raw.trim().replace(/^"|"$/g, '');
  const m = cleaned.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(mm|mil|in)?$/i);
  if (!m?.[1]) return NaN;
  const val = Number.parseFloat(m[1]);
  const unit = (m[2] ?? 'mm').toLowerCase();
  if (unit === 'mil') return val * 0.0254;
  if (unit === 'in') return val * 25.4;
  return val;
}

function parseRotationDeg(raw: string): number {
  const cleaned = raw.trim().replace(/^"|"$/g, '').trim();
  if (cleaned === '') return 0;
  const m = cleaned.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(?:°|deg)?$/i);
  if (!m?.[1]) return NaN;
  const val = Number.parseFloat(m[1]);
  return Number.isFinite(val) ? val : NaN;
}

/** Escapes JLCEDA Pro unescaped inch marks inside quoted fields (e.g. "0.06" MLCC") without disturbing RFC-4180 tabs/newlines. */
function escapeProInchQuotes(text: string, delimiter: '\t' | ','): { ok: true; text: string } | { ok: false; errorLine: number } {
  const isPad = (c: string): boolean => c === ' ' || (delimiter === ',' && c === '\t');
  let out = '', inQuotes = false, atFieldStart = true, openLine = 1, curLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!inQuotes) {
      if (ch === '\n') { curLine++; atFieldStart = true; out += ch; }
      else if (ch === delimiter) { atFieldStart = true; out += ch; }
      else if (atFieldStart && isPad(ch)) { out += ch; }
      else if (atFieldStart && ch === '"') { inQuotes = true; atFieldStart = false; openLine = curLine; out += ch; }
      else { atFieldStart = false; out += ch; }
    } else if (ch === '\n') { curLine++; out += ch; }
    else if (ch !== '"') { out += ch; }
    else if (text[i + 1] === '"') { out += '""'; i++; }
    else {
      let j = i + 1;
      while (j < text.length && isPad(text[j]!)) j++;
      if (j === text.length || text[j] === delimiter || text[j] === '\n') { inQuotes = false; out += ch; }
      else {
        const prev = i > 0 ? text[i - 1]! : '';
        let hasClosing = false;
        for (let k = i + 1; k < text.length && text[k] !== '\n' && text[k] !== delimiter; k++) {
          if (text[k] === '"') {
            if (text[k + 1] === '"') { k++; continue; }
            let m = k + 1;
            while (m < text.length && isPad(text[m]!)) m++;
            if (m === text.length || text[m] === delimiter || text[m] === '\n') { hasClosing = true; break; }
          }
        }
        if (/[0-9]/.test(prev) && hasClosing) out += '""';
        else return { ok: false, errorLine: curLine };
      }
    }
  }
  return inQuotes ? { ok: false, errorLine: openLine } : { ok: true, text: out };
}

function parseRawRecords(source: string, delimiter: '\t' | ','): Array<{ cols: string[]; lineNumber: number; raw: string }> {
  const parsed = parseCsvSync(source, {
    delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, trim: true, raw: true,
  }) as unknown as Array<{ record: string[]; raw: string }>;
  let curLine = 1;
  return parsed.map(({ record, raw }) => {
    const lineNumber = curLine;
    for (let j = 0; j < raw.length; j++) if (raw.charCodeAt(j) === 10) curLine++;
    return { cols: record, lineNumber, raw };
  });
}

function isPnpCommentRecord(cols: string[], raw: string, inHeaderPreamble: boolean): boolean {
  const first = (cols[0] ?? '').trim();
  if (!first.startsWith('#')) return false;
  if (cols.slice(1).every((c) => c.trim().length === 0)) return true;
  return inHeaderPreamble && /^ *#/.test(raw) && !cols.slice(1).some((c) => Number.isFinite(parseCoordMm(c)));
}

/**
 * Decodes JLCEDA Pro Pick&Place files (UTF-16LE BOM TSV from `getPickAndPlaceFile(..., 'csv', 'mm')`
 * as well as standard UTF-8 CSV/TSV) into typed placement rows in mm using `iconv-lite` + `csv-parse`.
 */
export function parsePickAndPlaceBuffer(buf: Buffer): PickAndPlaceAnalysis {
  const { text, encoding } = decodePickAndPlaceText(buf);
  const normText = text.replace(/\r\n?/g, '\n');
  const rawPhysicalLines = normText.split('\n');
  const nonCommentLines = rawPhysicalLines.filter(
    (line) => line.trim().length > 0 && !/^ *#/.test(line) && !/^ *"\s*#[^"]*" *$/.test(line),
  );
  const headerProbe =
    nonCommentLines.find((line) => /(?:designator|refdes|位号|mid\s*x|footprint)/i.test(line)) ??
    nonCommentLines.find((line) => line.includes('\t') || line.includes(',')) ??
    nonCommentLines[0];

  const emptyResult = (
    delimiter: '\t' | ',', malformedLines: number[] = [], rejectedRows: NonNullable<PickAndPlaceAnalysis['rejectedRows']> = [],
  ): PickAndPlaceAnalysis => ({
    encoding, delimiter, decodedText: text, rows: [], duplicateDesignators: [],
    invalidCoordDesignators: [], invalidRotationDesignators: [], blankDesignatorLines: [], malformedLines, rejectedRows,
  });

  if (!headerProbe) return emptyResult('\t');

  const delimiter: '\t' | ',' = headerProbe.includes('\t') ? '\t' : ',';
  let rawRecords: Array<{ cols: string[]; lineNumber: number; raw: string }>;
  try {
    rawRecords = parseRawRecords(normText, delimiter);
  } catch (err) {
    const repaired = escapeProInchQuotes(normText, delimiter);
    if (!repaired.ok) {
      return emptyResult(delimiter, [repaired.errorLine], [{ lineNumber: repaired.errorLine, designator: '', reason: 'parse_error' }]);
    }
    try {
      rawRecords = parseRawRecords(repaired.text, delimiter);
    } catch {
      const m = err instanceof Error ? err.message.match(/line\s+(\d+)/i) : null;
      const errLine = m?.[1] ? Number.parseInt(m[1], 10) : 1;
      return emptyResult(delimiter, [errLine], [{ lineNumber: errLine, designator: '', reason: 'parse_error' }]);
    }
  }

  const parsedRows: Array<{ cols: string[]; lineNumber: number }> = [];
  for (const rec of rawRecords) {
    if (rec.cols.every((c) => c.trim().length === 0)) continue;
    if (isPnpCommentRecord(rec.cols, rec.raw, parsedRows.length === 0)) continue;
    parsedRows.push({ cols: rec.cols, lineNumber: rec.lineNumber });
  }
  if (parsedRows.length === 0) return emptyResult(delimiter);

  const headers = parsedRows[0]!.cols.map((h) => h.toLowerCase().replace(/\s+/g, ''));
  const findCol = (patterns: RegExp[]): number => headers.findIndex((h) => patterns.some((re) => re.test(h)));
  const desIdx = findCol([/^designator$/, /^refdes$/, /^位号$/]);
  const xIdx = findCol([/^midx$/, /^centerx$/, /^posx$/, /^中心x$/, /^x$/]);
  const yIdx = findCol([/^midy$/, /^centery$/, /^posy$/, /^中心y$/, /^y$/]);
  const layerIdx = findCol([/^layer$/, /^side$/, /^图层$/, /^层$/]);
  const rotIdx = findCol([/^rotation$/, /^rot$/, /^旋转$/, /^角度$/]);
  const fpIdx = findCol([/^footprint$/, /^package$/, /^封装$/]);
  const valIdx = findCol([/^value$/, /^comment$/, /^器件值$/, /^名称$/]);
  const desColIdx = desIdx >= 0 ? desIdx : 0;

  const rows: PickAndPlaceRow[] = [];
  const seen = new Set<string>();
  const duplicateDesignators: string[] = [];
  const invalidCoordDesignators: string[] = [];
  const invalidRotationDesignators: string[] = [];
  const blankDesignatorLines: number[] = [];
  const malformedLines: number[] = [];
  const rejectedRows: NonNullable<PickAndPlaceAnalysis['rejectedRows']> = [];

  for (let i = 1; i < parsedRows.length; i++) {
    const { cols, lineNumber } = parsedRows[i]!;
    const designator = (cols[desColIdx] ?? '').trim();
    if (cols.length > headers.length && cols.slice(headers.length).some((c) => c.trim().length > 0)) {
      malformedLines.push(lineNumber);
      rejectedRows.push({ lineNumber, designator, reason: 'column_overflow' });
      continue;
    }
    if (!designator) {
      if (cols.some((c, idx) => idx !== desColIdx && c.trim().length > 0)) {
        blankDesignatorLines.push(lineNumber);
        rejectedRows.push({ lineNumber, designator: '', reason: 'blank_designator' });
      }
      continue;
    }

    const midXMm = parseCoordMm((xIdx >= 0 ? cols[xIdx] : '') ?? '');
    const midYMm = parseCoordMm((yIdx >= 0 ? cols[yIdx] : '') ?? '');
    const rotationDeg = rotIdx >= 0 ? parseRotationDeg(cols[rotIdx] ?? '') : 0;

    const desKey = designator.toUpperCase();
    if (seen.has(desKey)) {
      duplicateDesignators.push(designator);
      rejectedRows.push({ lineNumber, designator, reason: 'duplicate_designator' });
    }
    seen.add(desKey);

    let rowInvalid = false;
    if (!Number.isFinite(midXMm) || !Number.isFinite(midYMm)) {
      invalidCoordDesignators.push(designator);
      rejectedRows.push({ lineNumber, designator, reason: 'invalid_coord' });
      rowInvalid = true;
    }
    if (!Number.isFinite(rotationDeg)) {
      invalidRotationDesignators.push(designator);
      rejectedRows.push({ lineNumber, designator, reason: 'invalid_rotation' });
      rowInvalid = true;
    }
    if (rowInvalid) continue;

    rows.push({
      designator, midXMm: round3(midXMm), midYMm: round3(midYMm),
      layer: (layerIdx >= 0 ? cols[layerIdx] : 'T') || 'T',
      rotationDeg, footprint: (fpIdx >= 0 ? cols[fpIdx] : '') || '', value: (valIdx >= 0 ? cols[valIdx] : '') || '',
    });
  }

  return {
    encoding, delimiter, decodedText: text, rows, duplicateDesignators, invalidCoordDesignators,
    invalidRotationDesignators, blankDesignatorLines, malformedLines, rejectedRows,
  };
}

/**
 * Pure JLCPCB DFM Manufacturability Gate (SPEC-01 / INV-SDD-1).
 * Validates real RS-274X Gerber layers, board outline geometry, Excellon drill floor,
 * and UTF-16LE/UTF-8 Pick&Place spatial placement inside the board outline.
 */
export function evaluateDfmManufacturability(
  gerberZipBuf: Buffer | null,
  pickAndPlaceBuf: Buffer | null,
  opts: DfmGateOptions = {},
): DfmAnalysisResult {
  const findings: DfmFinding[] = [];
  let gerber: GerberArchiveAnalysis | null = null;
  let pickAndPlace: PickAndPlaceAnalysis | null = null;

  if (gerberZipBuf && gerberZipBuf.length > 0) {
    try {
      gerber = parseGerberArchive(gerberZipBuf);
    } catch (err) {
      findings.push({
        severity: 'error',
        code: 'DFM_GERBER_ZIP_INVALID',
        message: `Failed to parse gerber.zip archive: ${err instanceof Error ? err.message : String(err)}`,
        location: 'gerber.zip',
      });
    }
  }

  if (gerber) {
    if (gerber.missingRequiredLayers.length > 0) findings.push({ severity: 'error', code: 'DFM_MISSING_LAYER', message: `Gerber archive missing required manufacturing layer(s): ${gerber.missingRequiredLayers.join(', ')}`, location: 'gerber.zip' });
    if (!gerber.outline || gerber.outline.widthMm < 5 || gerber.outline.heightMm < 5) {
      if (opts.requireBoardOutline !== false) findings.push({ severity: 'error', code: 'DFM_OUTLINE_INVALID', message: gerber.outline ? `Board outline dimensions too small or degenerate (${gerber.outline.widthMm}mm x ${gerber.outline.heightMm}mm).` : 'Gerber_BoardOutlineLayer (.GKO/.GM1) contains no valid closed board outline geometry.', location: 'Gerber_BoardOutlineLayer.GKO' });
    } else {
      if (opts.maxBoardWidthMm !== undefined && gerber.outline.widthMm > opts.maxBoardWidthMm) findings.push({ severity: 'error', code: 'DFM_BOARD_SIZE_EXCEEDED', message: `Board width ${gerber.outline.widthMm}mm exceeds max ${opts.maxBoardWidthMm}mm.`, location: 'Gerber_BoardOutlineLayer.GKO' });
      if (opts.maxBoardHeightMm !== undefined && gerber.outline.heightMm > opts.maxBoardHeightMm) findings.push({ severity: 'error', code: 'DFM_BOARD_SIZE_EXCEEDED', message: `Board height ${gerber.outline.heightMm}mm exceeds max ${opts.maxBoardHeightMm}mm.`, location: 'Gerber_BoardOutlineLayer.GKO' });
    }
    const minDrillFloor = opts.minDrillMm ?? 0.15;
    if (gerber.minDrillMm !== null && gerber.minDrillMm < minDrillFloor) findings.push({ severity: 'error', code: 'DFM_DRILL_TOO_SMALL', message: `Minimum drill diameter ${gerber.minDrillMm}mm is below JLCPCB floor (${minDrillFloor}mm).`, location: 'Drill_PTH_Through.DRL' });
    if (gerber.ambiguousDrillFiles.length > 0) findings.push({ severity: 'error', code: 'DFM_DRILL_FORMAT_AMBIGUOUS', message: `Excellon drill file(s) lack explicit unit or zero-suppression/format header for fixed-point coordinates: ${gerber.ambiguousDrillFiles.join(', ')}.`, location: gerber.ambiguousDrillFiles[0] ?? 'Drill_PTH_Through.DRL' });
    if (gerber.outOfBoundsHoles > 0) {
      const slotNote = gerber.outOfBoundsSlots > 0 ? ` (including ${gerber.outOfBoundsSlots} routed G85 slot(s))` : '';
      findings.push({ severity: 'error', code: 'DFM_DRILL_OUT_OF_BOUNDS', message: `Detected ${gerber.outOfBoundsHoles} drill hole(s)${slotNote} outside the Gerber board outline.`, location: 'Drill_PTH_Through.DRL' });
    }
  }

  if (pickAndPlaceBuf && pickAndPlaceBuf.length > 0) {
    if (pickAndPlaceBuf.length >= 2 && pickAndPlaceBuf[0] === 0x50 && pickAndPlaceBuf[1] === 0x4b) {
      findings.push({ severity: 'warn', code: 'DFM_PNP_BINARY_XLSX', message: 'Pick&Place payload is binary XLSX; export with fileType="csv" for deep spatial verification.', location: 'pick-and-place' });
    } else {
      pickAndPlace = parsePickAndPlaceBuffer(pickAndPlaceBuf);
      if (pickAndPlace.rows.length === 0) findings.push({ severity: 'error', code: 'DFM_PNP_EMPTY', message: 'Pick&Place file parsed with 0 placement rows.', location: 'pick-and-place.csv' });
      if ((pickAndPlace.malformedLines?.length ?? 0) > 0) findings.push({ severity: 'error', code: 'DFM_PNP_PARSE_ERROR', message: `Pick&Place contains malformed quote or shifted-column syntax error(s) (line(s): ${pickAndPlace.malformedLines!.join(', ')}).`, location: 'pick-and-place.csv' });
      if ((pickAndPlace.blankDesignatorLines?.length ?? 0) > 0) findings.push({ severity: 'error', code: 'DFM_PNP_BLANK_DESIGNATOR', message: `Pick&Place contains ${pickAndPlace.blankDesignatorLines!.length} non-empty placement row(s) with blank designator (line(s): ${pickAndPlace.blankDesignatorLines!.join(', ')}).`, location: 'pick-and-place.csv' });
      if (pickAndPlace.duplicateDesignators.length > 0) findings.push({ severity: 'error', code: 'DFM_PNP_DUPLICATE_DESIGNATOR', message: `Duplicate designator(s) in Pick&Place: ${pickAndPlace.duplicateDesignators.join(', ')}`, location: 'pick-and-place.csv' });
      if (pickAndPlace.invalidCoordDesignators.length > 0) findings.push({ severity: 'error', code: 'DFM_PNP_INVALID_COORD', message: `Non-numeric Mid X/Y coordinate(s) in Pick&Place for: ${pickAndPlace.invalidCoordDesignators.join(', ')}`, location: 'pick-and-place.csv' });
      if ((pickAndPlace.invalidRotationDesignators?.length ?? 0) > 0) findings.push({ severity: 'error', code: 'DFM_PNP_INVALID_ROTATION', message: `Non-numeric rotation angle(s) in Pick&Place for: ${pickAndPlace.invalidRotationDesignators!.join(', ')}`, location: 'pick-and-place.csv' });
    }
  }

  const outOfBoundsDesignators: string[] = [];
  if (opts.checkPnpInBounds !== false && gerber?.outline && pickAndPlace && pickAndPlace.rows.length > 0) {
    const margin = opts.pnpMarginMm ?? 2.5;
    const o = gerber.outline;
    for (const row of pickAndPlace.rows) {
      if (
        row.midXMm < o.minX - margin ||
        row.midXMm > o.maxX + margin ||
        row.midYMm < o.minY - margin ||
        row.midYMm > o.maxY + margin
      ) {
        outOfBoundsDesignators.push(row.designator);
      }
    }
    if (outOfBoundsDesignators.length > 0) {
      findings.push({
        severity: 'error',
        code: 'DFM_PNP_OUT_OF_BOUNDS',
        message: `Pick&Place component(s) placed outside Gerber board outline (${o.widthMm}x${o.heightMm}mm): ${outOfBoundsDesignators.join(', ')}`,
        location: 'pick-and-place.csv',
      });
    }
  }

  const qualifiesJlcPromo100x100 = Boolean(
    gerber?.outline && gerber.outline.widthMm <= 100 && gerber.outline.heightMm <= 100,
  );
  return {
    passed: findings.every((f) => f.severity !== 'error'),
    gerber,
    pickAndPlace,
    qualifiesJlcPromo100x100,
    outOfBoundsDesignators,
    findings,
  };
}
