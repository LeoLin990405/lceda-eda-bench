import { readZipEntries } from './zip-reader.js';

export interface BoundingBoxMm {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  widthMm: number;
  heightMm: number;
  vertexCount: number;
}

export interface DrillToolSummary {
  tool: string;
  diameterMm: number;
  holeCount: number;
}

export interface GerberArchiveAnalysis {
  fileNames: string[];
  layersPresent: {
    topCopper: boolean;
    bottomCopper: boolean;
    topSolderMask: boolean;
    bottomSolderMask: boolean;
    topSilkscreen: boolean;
    bottomSilkscreen: boolean;
    topPaste: boolean;
    bottomPaste: boolean;
    boardOutline: boolean;
    drill: boolean;
    flyingProbe: boolean;
  };
  missingRequiredLayers: string[];
  outline: BoundingBoxMm | null;
  drillTools: DrillToolSummary[];
  totalHoles: number;
  minDrillMm: number | null;
  maxDrillMm: number | null;
  outOfBoundsHoles: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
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
 * Parses an Excellon drill file (.DRL) for tool diameters (mm) and hole coordinates.
 */
export function parseExcellonDrill(drillText: string): {
  tools: DrillToolSummary[];
  holes: Array<{ xMm: number; yMm: number; tool: string }>;
} {
  const isInch = /^INCH\b/m.test(drillText) && !/^METRIC\b/m.test(drillText);
  const scale = isInch ? 25.4 : 1;
  const toolDiam = new Map<string, number>();
  const toolCount = new Map<string, number>();
  const holes: Array<{ xMm: number; yMm: number; tool: string }> = [];

  let activeTool = '';
  for (const rawLine of drillText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;

    const defMatch = line.match(/^(T\d+)C([\d.]+)/i);
    if (defMatch?.[1] && defMatch[2]) {
      const t = defMatch[1].toUpperCase();
      toolDiam.set(t, round3(Number.parseFloat(defMatch[2]) * scale));
      if (!toolCount.has(t)) toolCount.set(t, 0);
      continue;
    }

    const selMatch = line.match(/^(T\d+)$/i);
    if (selMatch?.[1]) {
      activeTool = selMatch[1].toUpperCase();
      continue;
    }

    const xyMatch = line.match(/^X([+-]?[\d.]+)Y([+-]?[\d.]+)/i);
    if (xyMatch?.[1] && xyMatch[2]) {
      const xMm = Number.parseFloat(xyMatch[1]) * scale;
      const yMm = Number.parseFloat(xyMatch[2]) * scale;
      if (Number.isFinite(xMm) && Number.isFinite(yMm)) {
        holes.push({ xMm, yMm, tool: activeTool || 'T00' });
        if (activeTool) {
          toolCount.set(activeTool, (toolCount.get(activeTool) ?? 0) + 1);
        }
      }
    }
  }

  const tools: DrillToolSummary[] = [...toolDiam.entries()].map(([tool, diameterMm]) => ({
    tool,
    diameterMm,
    holeCount: toolCount.get(tool) ?? 0,
  }));
  return { tools, holes };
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
  const allHoles: Array<{ xMm: number; yMm: number }> = [];
  for (const [name, entry] of entries.entries()) {
    const up = name.toUpperCase();
    if (!up.endsWith('.DRL') && !up.endsWith('.XLN')) continue;
    const parsed = parseExcellonDrill(entry.data.toString('utf8'));
    for (const t of parsed.tools) {
      drillTools.push({ tool: `${name}:${t.tool}`, diameterMm: t.diameterMm, holeCount: t.holeCount });
    }
    for (const h of parsed.holes) {
      allHoles.push({ xMm: h.xMm, yMm: h.yMm });
    }
  }

  const uniqueHoleKeys = new Set<string>();
  let outOfBoundsHoles = 0;
  for (const h of allHoles) {
    const key = `${h.xMm.toFixed(2)},${h.yMm.toFixed(2)}`;
    if (uniqueHoleKeys.has(key)) continue;
    uniqueHoleKeys.add(key);
    if (outline) {
      const margin = 0.5;
      if (
        h.xMm < outline.minX - margin ||
        h.xMm > outline.maxX + margin ||
        h.yMm < outline.minY - margin ||
        h.yMm > outline.maxY + margin
      ) {
        outOfBoundsHoles++;
      }
    }
  }

  const diameters = drillTools.map((t) => t.diameterMm).filter((d) => d > 0);
  return {
    fileNames,
    layersPresent,
    missingRequiredLayers,
    outline,
    drillTools,
    totalHoles: uniqueHoleKeys.size,
    minDrillMm: diameters.length > 0 ? Math.min(...diameters) : null,
    maxDrillMm: diameters.length > 0 ? Math.max(...diameters) : null,
    outOfBoundsHoles,
  };
}
