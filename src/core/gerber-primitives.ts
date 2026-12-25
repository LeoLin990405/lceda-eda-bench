import type { BoundingBoxMm } from './gerber-parser.js';

export type GerberLayerKey = 'GTL' | 'GBL' | 'GTS' | 'GBS' | 'GTO' | 'GBO' | 'GKO';

export interface GerberAperture {
  shape: 'C' | 'R' | 'O';
  w: number;
  h: number;
}

export interface GerberLayerPrimitives {
  key: GerberLayerKey;
  fileName: string;
  /** Line segments: [x1, y1, x2, y2, widthMm] */
  segments: Array<[number, number, number, number, number]>;
  /** Pad flashes: [x, y, shape('C'|'R'|'O'), wMm, hMm] */
  flashes: Array<[number, number, 'C' | 'R' | 'O', number, number]>;
  /** Filled polygon rings (G36..G37): flat [x0, y0, x1, y1, ...] */
  polygons: number[][];
}

export interface GerberDrillHole {
  xMm: number;
  yMm: number;
  diameterMm: number;
  plated: boolean;
}

export interface GerberComponentPin {
  designator: string;
  layer: 'T' | 'B';
  xMm: number;
  yMm: number;
  rotationDeg: number;
}

export interface BoardViolationMarker {
  id: string;
  layer: string;
  severity: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  designator?: string;
  xMm: number;
  yMm: number;
}

export interface GerberScene {
  bounds: BoundingBoxMm;
  layers: Partial<Record<GerberLayerKey, GerberLayerPrimitives>>;
  drills: GerberDrillHole[];
  components: GerberComponentPin[];
}

export interface GerberDiffSummary {
  movedComponents: Array<{
    designator: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    deltaMm: number;
  }>;
  addedComponents: string[];
  removedComponents: string[];
  layerDeltas: Array<{
    layer: GerberLayerKey;
    baseSegments: number;
    headSegments: number;
    baseFlashes: number;
    headFlashes: number;
    basePolygons: number;
    headPolygons: number;
  }>;
  drillDelta: number;
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function parseApertureDef(paramBlock: string, unitScale: number): { code: string; ap: GerberAperture } | null {
  const std = paramBlock.match(/^ADD(\d+)([CRO]),([+-]?[\d.]+)(?:X([+-]?[\d.]+))?/i);
  if (std?.[1] && std[2] && std[3]) {
    const shape = std[2].toUpperCase() as 'C' | 'R' | 'O';
    const w = Number.parseFloat(std[3]) * unitScale;
    const h = std[4] ? Number.parseFloat(std[4]) * unitScale : w;
    if (Number.isFinite(w) && Number.isFinite(h)) {
      return { code: `D${std[1]}`, ap: { shape, w: r3(Math.max(0.05, w)), h: r3(Math.max(0.05, h)) } };
    }
  }
  const rr = paramBlock.match(/^ADD(\d+)RoundRect,([+-]?[\d.]+)(?:X([+-]?[\d.]+))?(?:X([+-]?[\d.]+))?/i);
  if (rr?.[1] && rr[2]) {
    const r = Math.abs(Number.parseFloat(rr[2])) * unitScale;
    const xOff = rr[3] ? Math.abs(Number.parseFloat(rr[3])) * unitScale : r;
    const yOff = rr[4] ? Math.abs(Number.parseFloat(rr[4])) * unitScale : xOff;
    return {
      code: `D${rr[1]}`,
      ap: { shape: 'R', w: r3(Math.max(0.2, 2 * (xOff + r))), h: r3(Math.max(0.2, 2 * (yOff + r))) },
    };
  }
  const macro = paramBlock.match(/^ADD(\d+)[A-Za-z_][\w]*/);
  if (macro?.[1]) {
    return { code: `D${macro[1]}`, ap: { shape: 'C', w: 0.8, h: 0.8 } };
  }
  return null;
}

function interpolateArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  iOff: number,
  jOff: number,
  cw: boolean,
  steps = 10,
): Array<[number, number]> {
  const cx = x1 + iOff;
  const cy = y1 + jOff;
  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (radius < 1e-6) return [[x2, y2]];
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  let a2 = Math.atan2(y2 - cy, x2 - cx);
  if (cw) {
    while (a2 >= a1) a2 -= 2 * Math.PI;
  } else {
    while (a2 <= a1) a2 += 2 * Math.PI;
  }
  const pts: Array<[number, number]> = [];
  for (let s = 1; s <= steps; s++) {
    const a = a1 + ((a2 - a1) * s) / steps;
    pts.push([r3(cx + radius * Math.cos(a)), r3(cy + radius * Math.sin(a))]);
  }
  return pts;
}

/**
 * Pure zero-dependency RS-274X Gerber layer parser extracting segments, pad flashes,
 * arcs, and G36/G37 copper-pour polygons in mm (INV-SDD-1 pure).
 */
export function parseGerberLayerPrimitives(
  gerberText: string,
  key: GerberLayerKey,
  fileName: string,
  maxSegments = 6000,
): GerberLayerPrimitives {
  const fsMatch = gerberText.match(/%FS[LT][AI]X(\d)(\d)Y(\d)(\d)\*%/);
  const xDec = fsMatch?.[2] ? Number.parseInt(fsMatch[2], 10) : 5;
  const yDec = fsMatch?.[4] ? Number.parseInt(fsMatch[4], 10) : 5;
  const unitScale = /%MOIN\*%/.test(gerberText) ? 25.4 : 1;
  const xDiv = 10 ** xDec;
  const yDiv = 10 ** yDec;

  const apertures = new Map<string, GerberAperture>();
  // Parse all %...% extended parameter blocks cleanly BEFORE splitting standard `*` commands
  const stripped = gerberText.replace(/%([\s\S]*?)%/g, (_full, inner: string) => {
    for (const part of inner.split('*')) {
      const p = part.trim();
      if (!p) continue;
      const def = parseApertureDef(p, unitScale);
      if (def) apertures.set(def.code, def.ap);
    }
    return '\n';
  });

  const segments: Array<[number, number, number, number, number]> = [];
  const flashes: Array<[number, number, 'C' | 'R' | 'O', number, number]> = [];
  const polygons: number[][] = [];

  let activeAp: GerberAperture = { shape: 'C', w: 0.2, h: 0.2 };
  let curX = 0;
  let curY = 0;
  let interp: 'G01' | 'G02' | 'G03' = 'G01';
  let inRegion = false;
  let currentPoly: number[] = [];

  const flushPoly = (): void => {
    if (currentPoly.length >= 6) polygons.push(currentPoly);
    currentPoly = [];
  };

  for (const raw of stripped.split('*')) {
    const cmd = raw.trim();
    if (!cmd || cmd.startsWith('G04')) continue;
    if (cmd === 'G36') {
      inRegion = true;
      currentPoly = [];
      continue;
    }
    if (cmd === 'G37') {
      flushPoly();
      inRegion = false;
      continue;
    }

    if (cmd.startsWith('G01')) interp = 'G01';
    else if (cmd.startsWith('G02')) interp = 'G02';
    else if (cmd.startsWith('G03')) interp = 'G03';

    const apSel = cmd.match(/^(?:G54)?(D\d+)$/);
    if (apSel?.[1] && !/^D0[123]$/.test(apSel[1])) {
      const found = apertures.get(apSel[1]);
      if (found) activeAp = found;
      continue;
    }

    const opMatch = cmd.match(/D0([123])$/);
    if (!opMatch?.[1]) continue;
    const op = opMatch[1];

    const xM = cmd.match(/X([+-]?\d+)/);
    const yM = cmd.match(/Y([+-]?\d+)/);
    const iM = cmd.match(/I([+-]?\d+)/);
    const jM = cmd.match(/J([+-]?\d+)/);
    const nextX = xM?.[1] ? r3((Number.parseInt(xM[1], 10) / xDiv) * unitScale) : curX;
    const nextY = yM?.[1] ? r3((Number.parseInt(yM[1], 10) / yDiv) * unitScale) : curY;

    if (op === '2') {
      if (inRegion) {
        flushPoly();
        currentPoly.push(nextX, nextY);
      }
      curX = nextX;
      curY = nextY;
    } else if (op === '1') {
      if (interp === 'G02' || interp === 'G03') {
        const iOff = iM?.[1] ? (Number.parseInt(iM[1], 10) / xDiv) * unitScale : 0;
        const jOff = jM?.[1] ? (Number.parseInt(jM[1], 10) / yDiv) * unitScale : 0;
        const arcPts = interpolateArc(curX, curY, nextX, nextY, iOff, jOff, interp === 'G02', inRegion ? 8 : 10);
        if (inRegion) {
          if (currentPoly.length === 0) currentPoly.push(curX, curY);
          for (const [px, py] of arcPts) currentPoly.push(px, py);
        } else {
          let px = curX;
          let py = curY;
          for (const [ax, ay] of arcPts) {
            if (segments.length < maxSegments) segments.push([px, py, ax, ay, activeAp.w]);
            px = ax;
            py = ay;
          }
        }
      } else if (inRegion) {
        if (currentPoly.length === 0) currentPoly.push(curX, curY);
        currentPoly.push(nextX, nextY);
      } else if (segments.length < maxSegments) {
        segments.push([curX, curY, nextX, nextY, activeAp.w]);
      }
      curX = nextX;
      curY = nextY;
    } else if (op === '3') {
      flashes.push([nextX, nextY, activeAp.shape, activeAp.w, activeAp.h]);
      curX = nextX;
      curY = nextY;
    }
  }
  flushPoly();

  return { key, fileName, segments, flashes, polygons };
}

export {
  computeGerberDiffSummary,
  extractGerberScene,
  mapFindingsToBoardMarkers,
} from './gerber-scene.js';
