import * as tracespace from '@tracespace/core';
import { identifyLayers } from '@tracespace/identify-layers';
import * as parser from '@tracespace/parser';
import { readZipEntries } from './zip-reader.js';

export interface TracespaceStackupResult {
  topSvg: string;
  bottomSvg: string;
  viewBox: [number, number, number, number];
  layerCount: number;
  identifiedLayers: Array<{ filename: string; side: string; type: string }>;
}

const GERBER_FILE_RE = /\.(gtl|gbl|gts|gbs|gto|gbo|gko|gm\d+|gtp|gbp|g\d+|drl|xln|txt|gbr)$/i;

/**
 * Pure synchronous photorealistic Top & Bottom PCB stackup SVG renderer
 * powered by `@tracespace/core`, `@tracespace/parser`, `@tracespace/identify-layers`,
 * and `fflate` (zero temp files, zero filesystem I/O — INV-SDD-1).
 */
export function renderGerberStackupSvgs(gerberZipBuf: Buffer): TracespaceStackupResult | null {
  const entries = readZipEntries(gerberZipBuf);
  const candidateEntries: Array<[string, Buffer]> = [];
  for (const [rawName, entry] of entries) {
    const base = rawName.split('/').pop() ?? rawName;
    if (!GERBER_FILE_RE.test(base)) continue;
    // Skip non-gerber README / manifest .txt files
    if (/readme|note|bom|order|info/i.test(base) && base.toLowerCase().endsWith('.txt')) continue;
    if (entry.data.length === 0) continue;
    candidateEntries.push([base, entry.data]);
  }

  if (candidateEntries.length === 0) return null;

  const filenames = candidateEntries.map(([name]) => name);
  const identifiedMap = identifyLayers(filenames);

  const layers: tracespace.Layer[] = [];
  const parseTreesById: Record<string, ReturnType<typeof parser.parse>> = {};
  const identifiedLayers: Array<{ filename: string; side: string; type: string }> = [];

  let idx = 0;
  for (const [filename, buf] of candidateEntries) {
    const info = identifiedMap[filename];
    if (!info || !info.type) continue;
    const id = `tsl_${idx++}`;
    try {
      const parseTree = parser.parse(buf.toString('utf8'));
      layers.push({ id, filename, type: info.type, side: info.side });
      parseTreesById[id] = parseTree;
      identifiedLayers.push({
        filename,
        side: String(info.side ?? 'all'),
        type: String(info.type),
      });
    } catch {
      // Skip individual unparseable auxiliary files without aborting board render
    }
  }

  if (layers.length === 0) return null;

  const plotted = tracespace.plot({ layers, parseTreesById });
  const renderedLayers = tracespace.renderLayers(plotted);
  const board = tracespace.renderBoard(renderedLayers);
  const topSvg = tracespace.stringifySvg(board.top);
  const bottomSvg = tracespace.stringifySvg(board.bottom);
  const vb = renderedLayers.boardShapeRender.viewBox;

  return {
    topSvg,
    bottomSvg,
    viewBox: [vb[0], vb[1], vb[2], vb[3]],
    layerCount: layers.length,
    identifiedLayers,
  };
}
