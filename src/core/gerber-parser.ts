import { readZipEntries } from './zip-reader.js';

export interface BoundingBoxMm {
  minX: number; maxX: number; minY: number; maxY: number;
  widthMm: number; heightMm: number; vertexCount: number;
}
export interface DrillToolSummary { tool: string; diameterMm: number; holeCount: number; }
export interface ExcellonHole {
  xMm: number; yMm: number; tool: string; diameterMm?: number; endXMm?: number; endYMm?: number;
}
export interface ExcellonSlot {
  startXMm: number; startYMm: number; endXMm: number; endYMm: number; tool: string; diameterMm: number;
}
export interface ExcellonFormatSpec {
  unit: 'mm' | 'in'; zeroSuppression: 'LZ' | 'TZ'; intDigits: number; decDigits: number;
  explicitUnit: boolean; explicitZeroSuppression: boolean; explicitFormat: boolean;
}

export interface GerberArchiveAnalysis {
  fileNames: string[];
  layersPresent: {
    topCopper: boolean; bottomCopper: boolean; topSolderMask: boolean; bottomSolderMask: boolean;
    topSilkscreen: boolean; bottomSilkscreen: boolean; topPaste: boolean; bottomPaste: boolean;
    boardOutline: boolean; drill: boolean; flyingProbe: boolean;
  };
  missingRequiredLayers: string[];
  outline: BoundingBoxMm | null;
  drillTools: DrillToolSummary[];
  slots: ExcellonSlot[];
  totalHoles: number;
  minDrillMm: number | null;
  maxDrillMm: number | null;
  outOfBoundsHoles: number;
  outOfBoundsSlots: number;
  ambiguousDrillFiles: string[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round5 = (n: number): number => Math.round(n * 1e5) / 1e5;

function decodeExcellonCoord(raw: string, fmt: ExcellonFormatSpec): { mm: number; isFixedPoint: boolean } {
  const scale = fmt.unit === 'in' ? 25.4 : 1;
  if (raw.includes('.')) {
    return { mm: round5(Number.parseFloat(raw) * scale), isFixedPoint: false };
  }
  const sign = raw.startsWith('-') ? -1 : 1;
  const digits = raw.replace(/^[+-]/, '');
  if (!/^\d+$/.test(digits)) return { mm: NaN, isFixedPoint: true };
  const totalDigits = fmt.intDigits + fmt.decDigits;
  const normalized =
    fmt.zeroSuppression === 'LZ' && digits.length < totalDigits ? digits.padEnd(totalDigits, '0') : digits;
  const val = (sign * Number.parseInt(normalized, 10)) / 10 ** fmt.decDigits;
  return { mm: round5(val * scale), isFixedPoint: true };
}

function parseExcellonHeaderFormat(lines: string[]): ExcellonFormatSpec {
  let unit: 'mm' | 'in' | null = null;
  let zeroSuppression: 'LZ' | 'TZ' | null = null;
  let intDigits: number | null = null;
  let decDigits: number | null = null;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(';')) {
      const ff = line.match(/FILE_FORMAT\s*=\s*(\d+)\s*:\s*(\d+)/i);
      if (ff?.[1] && ff[2]) {
        intDigits = Number.parseInt(ff[1], 10);
        decDigits = Number.parseInt(ff[2], 10);
      }
      const fmtBlock = line.match(/FORMAT\s*=\s*\{([^}]+)\}/i);
      if (fmtBlock?.[1]) {
        const pair = fmtBlock[1].match(/(\d+)\s*:\s*(\d+)/);
        if (pair?.[1] && pair[2]) {
          intDigits = Number.parseInt(pair[1], 10);
          decDigits = Number.parseInt(pair[2], 10);
        }
        if (/\bmetric\b/i.test(fmtBlock[1])) unit ??= 'mm';
        if (/\binch\b/i.test(fmtBlock[1])) unit ??= 'in';
        if (/\btrailing\b/i.test(fmtBlock[1])) zeroSuppression ??= 'TZ';
        if (/\bleading\b/i.test(fmtBlock[1])) zeroSuppression ??= 'LZ';
      }
      continue;
    }
    if (line === '%') break;
    const uMatch = line.match(/^(METRIC|INCH)(?:,(.*))?$/i);
    if (uMatch?.[1]) {
      unit = uMatch[1].toUpperCase() === 'INCH' ? 'in' : 'mm';
      for (const tok of (uMatch[2] ?? '').split(',').map((t) => t.trim())) {
        if (/^LZ$/i.test(tok)) zeroSuppression = 'LZ';
        else if (/^TZ$/i.test(tok)) zeroSuppression = 'TZ';
        else {
          const mask = tok.match(/^(0+)\.(0+)$/);
          if (mask?.[1] && mask[2]) {
            intDigits = mask[1].length;
            decDigits = mask[2].length;
          }
        }
      }
      continue;
    }
    if (/^M71\b/i.test(line)) unit = 'mm';
    else if (/^M72\b/i.test(line)) unit = 'in';
  }

  const resolvedUnit: 'mm' | 'in' = unit ?? 'mm';
  return {
    unit: resolvedUnit,
    zeroSuppression: zeroSuppression ?? 'LZ',
    intDigits: intDigits ?? (resolvedUnit === 'in' ? 2 : 3),
    decDigits: decDigits ?? (resolvedUnit === 'in' ? 4 : 3),
    explicitUnit: unit !== null,
    explicitZeroSuppression: zeroSuppression !== null,
    explicitFormat: intDigits !== null && decDigits !== null,
  };
}

function parseCoordSegment(
  segment: string,
  fallbackX: number | null,
  fallbackY: number | null,
  fmt: ExcellonFormatSpec,
): { xMm: number | null; yMm: number | null; usedFixedPoint: boolean; matched: boolean } {
  const xMatch = segment.match(/X([+-]?[\d.]+)/i);
  const yMatch = segment.match(/Y([+-]?[\d.]+)/i);
  let usedFixedPoint = false;
  let xMm = fallbackX;
  let yMm = fallbackY;
  if (xMatch?.[1]) {
    const dec = decodeExcellonCoord(xMatch[1], fmt);
    xMm = dec.mm;
    if (dec.isFixedPoint) usedFixedPoint = true;
  }
  if (yMatch?.[1]) {
    const dec = decodeExcellonCoord(yMatch[1], fmt);
    yMm = dec.mm;
    if (dec.isFixedPoint) usedFixedPoint = true;
  }
  return { xMm, yMm, usedFixedPoint, matched: Boolean(xMatch || yMatch) };
}

function isPointOutsideOutline(xMm: number, yMm: number, radiusMm: number, outline: BoundingBoxMm): boolean {
  const eps = 0.05;
  const r = Math.max(0, radiusMm);
  return (
    xMm - r < outline.minX - eps ||
    xMm + r > outline.maxX + eps ||
    yMm - r < outline.minY - eps ||
    yMm + r > outline.maxY + eps
  );
}

/**
 * Parses a RS-274X Gerber BoardOutline layer (.GKO / .GM1) to extract exact physical board dimensions in mm.
 */
export function parseGerberOutlineMm(gerberText: string): BoundingBoxMm | null {
  const fsMatch = gerberText.match(/%FS[LT][AI]X(\d)(\d)Y(\d)(\d)\*%/);
  const xDec = fsMatch?.[2] ? Number.parseInt(fsMatch[2], 10) : 5;
  const yDec = fsMatch?.[4] ? Number.parseInt(fsMatch[4], 10) : 5;
  const isInches = /%MOIN\*%/.test(gerberText);
  const unitScale = isInches ? 25.4 : 1;
  const xDiv = 10 ** xDec;
  const yDiv = 10 ** yDec;

  let curX: number | null = null;
  let curY: number | null = null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let vertexCount = 0;

  for (const rawCmd of gerberText.split('*')) {
    const cmd = rawCmd.trim();
    if (!cmd || cmd.startsWith('G04') || cmd.startsWith('%')) continue;
    if (!/D0([123])$/.test(cmd)) continue;
    const xMatch = cmd.match(/X([+-]?\d+)/);
    const yMatch = cmd.match(/Y([+-]?\d+)/);
    if (xMatch?.[1]) curX = (Number.parseInt(xMatch[1], 10) / xDiv) * unitScale;
    if (yMatch?.[1]) curY = (Number.parseInt(yMatch[1], 10) / yDiv) * unitScale;
    if (curX !== null && curY !== null) {
      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;
      vertexCount++;
    }
  }

  if (vertexCount < 3 || !Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }

  return {
    minX: round3(minX),
    maxX: round3(maxX),
    minY: round3(minY),
    maxY: round3(maxY),
    widthMm: round2(maxX - minX),
    heightMm: round2(maxY - minY),
    vertexCount,
  };
}

/**
 * Parses an Excellon drill file (.DRL) for tool diameters (mm), fixed-point/decimal hole coordinates, and G85 routed slots.
 */
export function parseExcellonDrill(drillText: string): {
  tools: DrillToolSummary[];
  holes: ExcellonHole[];
  slots: ExcellonSlot[];
  format: ExcellonFormatSpec;
  ambiguousFixedPointCoords: boolean;
} {
  const lines = drillText.split(/\r?\n/).map((l) => l.trim());
  const format = parseExcellonHeaderFormat(lines);
  let activeUnit: 'mm' | 'in' = format.unit;
  const currentFmt = (): ExcellonFormatSpec => ({ ...format, unit: activeUnit });

  const toolDiam = new Map<string, number>();
  const toolCount = new Map<string, number>();
  const holes: ExcellonHole[] = [];
  const slots: ExcellonSlot[] = [];

  let activeTool = '';
  let curX: number | null = null;
  let curY: number | null = null;
  let hasAnyCoord = false;
  let hasFixedPointCoord = false;

  for (const line of lines) {
    if (!line || line.startsWith(';')) continue;
    if (/^M71\b/i.test(line)) { activeUnit = 'mm'; continue; }
    if (/^M72\b/i.test(line)) { activeUnit = 'in'; continue; }
    if (/^(?:METRIC|INCH|M48|M30|M95|FMAT|ICI|%)\b/i.test(line) || line === '%') continue;

    const defMatch = line.match(/^(T\d+)(?:[^C\r\n]*)C([\d.]+)/i);
    if (defMatch?.[1] && defMatch[2]) {
      const t = defMatch[1].toUpperCase();
      toolDiam.set(t, round3(Number.parseFloat(defMatch[2]) * (activeUnit === 'in' ? 25.4 : 1)));
      if (!toolCount.has(t)) toolCount.set(t, 0);
      continue;
    }
    const selMatch = line.match(/^(T\d+)$/i);
    if (selMatch?.[1]) { activeTool = selMatch[1].toUpperCase(); continue; }

    const slotMatch = line.match(/^(.*?)(?<![A-Z])G85(?![0-9])(.*)$/i);
    if (slotMatch) {
      const fmt = currentFmt();
      const start = parseCoordSegment(slotMatch[1] ?? '', curX, curY, fmt);
      const end = parseCoordSegment(slotMatch[2] ?? '', start.xMm, start.yMm, fmt);
      if (start.usedFixedPoint || end.usedFixedPoint) hasFixedPointCoord = true;
      const valid = [start.xMm, start.yMm, end.xMm, end.yMm].every((v): v is number => v !== null && Number.isFinite(v));
      if (valid) {
        hasAnyCoord = true;
        curX = end.xMm!;
        curY = end.yMm!;
        const tool = activeTool || 'T00';
        const diameterMm = toolDiam.get(activeTool) ?? 0;
        slots.push({ startXMm: start.xMm!, startYMm: start.yMm!, endXMm: end.xMm!, endYMm: end.yMm!, tool, diameterMm });
        holes.push({ xMm: start.xMm!, yMm: start.yMm!, endXMm: end.xMm!, endYMm: end.yMm!, tool, diameterMm });
        if (activeTool) toolCount.set(activeTool, (toolCount.get(activeTool) ?? 0) + 1);
      }
      continue;
    }

    if (/^(?:G0?[015]|G81)?(?:\s*[XY][+-]?[\d.]+)+$/i.test(line)) {
      const parsed = parseCoordSegment(line, curX, curY, currentFmt());
      if (parsed.usedFixedPoint) hasFixedPointCoord = true;
      if (parsed.matched && parsed.xMm !== null && parsed.yMm !== null && Number.isFinite(parsed.xMm) && Number.isFinite(parsed.yMm)) {
        hasAnyCoord = true;
        curX = parsed.xMm;
        curY = parsed.yMm;
        const tool = activeTool || 'T00';
        const diameterMm = toolDiam.get(activeTool) ?? 0;
        holes.push({ xMm: parsed.xMm, yMm: parsed.yMm, tool, diameterMm });
        if (activeTool) toolCount.set(activeTool, (toolCount.get(activeTool) ?? 0) + 1);
      }
    }
  }

  const tools: DrillToolSummary[] = [...toolDiam.entries()].map(([tool, diameterMm]) => ({
    tool,
    diameterMm,
    holeCount: toolCount.get(tool) ?? 0,
  }));
  const ambiguousFixedPointCoords =
    (hasAnyCoord && !format.explicitUnit) ||
    (hasFixedPointCoord && !format.explicitFormat && !format.explicitZeroSuppression);
  return { tools, holes, slots, format, ambiguousFixedPointCoords };
}

export function parseGerberArchive(zipBuf: Buffer): GerberArchiveAnalysis {
  const entries = readZipEntries(zipBuf);
  const fileNames = [...entries.keys()].sort();
  const hasExt = (ext: string) => fileNames.some((n) => n.toUpperCase().endsWith(ext));

  const layersPresent = {
    topCopper: hasExt('.GTL'),
    bottomCopper: hasExt('.GBL'),
    topSolderMask: hasExt('.GTS'),
    bottomSolderMask: hasExt('.GBS'),
    topSilkscreen: hasExt('.GTO'),
    bottomSilkscreen: hasExt('.GBO'),
    topPaste: hasExt('.GTP'),
    bottomPaste: hasExt('.GBP'),
    boardOutline: hasExt('.GKO') || hasExt('.GM1'),
    drill: hasExt('.DRL') || hasExt('.XLN'),
    flyingProbe: fileNames.some((n) => n.toLowerCase() === 'flyingprobetesting.json'),
  };

  const missingRequiredLayers: string[] = [];
  if (!layersPresent.topCopper) missingRequiredLayers.push('GTL (Top Copper)');
  if (!layersPresent.bottomCopper) missingRequiredLayers.push('GBL (Bottom Copper)');
  if (!layersPresent.topSolderMask) missingRequiredLayers.push('GTS (Top SolderMask)');
  if (!layersPresent.bottomSolderMask) missingRequiredLayers.push('GBS (Bottom SolderMask)');
  if (!layersPresent.boardOutline) missingRequiredLayers.push('GKO/GM1 (Board Outline)');
  if (!layersPresent.drill) missingRequiredLayers.push('DRL (Excellon Drill)');

  let outline: BoundingBoxMm | null = null;
  for (const [name, entry] of entries.entries()) {
    const up = name.toUpperCase();
    if (up.endsWith('.GKO') || up.endsWith('.GM1')) {
      outline = parseGerberOutlineMm(entry.data.toString('utf8'));
      if (outline) break;
    }
  }

  const drillTools: DrillToolSummary[] = [];
  const allHoles: ExcellonHole[] = [];
  const allSlots: ExcellonSlot[] = [];
  const ambiguousDrillFiles: string[] = [];
  for (const [name, entry] of entries.entries()) {
    const up = name.toUpperCase();
    if (!up.endsWith('.DRL') && !up.endsWith('.XLN')) continue;
    const parsed = parseExcellonDrill(entry.data.toString('utf8'));
    if (parsed.ambiguousFixedPointCoords) ambiguousDrillFiles.push(name);
    for (const t of parsed.tools) {
      drillTools.push({ tool: `${name}:${t.tool}`, diameterMm: t.diameterMm, holeCount: t.holeCount });
    }
    for (const h of parsed.holes) {
      if (h.endXMm === undefined) allHoles.push(h);
    }
    for (const s of parsed.slots) {
      allSlots.push(s);
    }
  }

  const uniqueHoleKeys = new Set<string>();
  let outOfBoundsHoles = 0;
  for (const h of allHoles) {
    const key = `${h.xMm.toFixed(2)},${h.yMm.toFixed(2)}`;
    if (uniqueHoleKeys.has(key)) continue;
    uniqueHoleKeys.add(key);
    if (outline && isPointOutsideOutline(h.xMm, h.yMm, (h.diameterMm ?? 0) / 2, outline)) {
      outOfBoundsHoles++;
    }
  }

  const uniqueSlotKeys = new Set<string>();
  let outOfBoundsSlots = 0;
  for (const s of allSlots) {
    const key = `S:${s.startXMm.toFixed(2)},${s.startYMm.toFixed(2)}-${s.endXMm.toFixed(2)},${s.endYMm.toFixed(2)}`;
    if (uniqueSlotKeys.has(key)) continue;
    uniqueSlotKeys.add(key);
    const radius = s.diameterMm / 2;
    if (
      outline &&
      (isPointOutsideOutline(s.startXMm, s.startYMm, radius, outline) ||
        isPointOutsideOutline(s.endXMm, s.endYMm, radius, outline))
    ) {
      outOfBoundsSlots++;
      outOfBoundsHoles++;
    }
  }

  const diameters = drillTools.map((t) => t.diameterMm).filter((d) => d > 0);
  return {
    fileNames,
    layersPresent,
    missingRequiredLayers,
    outline,
    drillTools,
    slots: allSlots,
    totalHoles: uniqueHoleKeys.size + uniqueSlotKeys.size,
    minDrillMm: diameters.length > 0 ? Math.min(...diameters) : null,
    maxDrillMm: diameters.length > 0 ? Math.max(...diameters) : null,
    outOfBoundsHoles,
    outOfBoundsSlots,
    ambiguousDrillFiles,
  };
}
