import {
  detectBodyCollisionsIndexed,
  detectSilkscreenOnPadsIndexed,
} from './pcb-spatial-si.js';

const MIL_TO_MM = 0.0254;
const OZ_TO_MIL = 1.378;

export interface Box2DMm { minX: number; minY: number; maxX: number; maxY: number; }
export interface CopperSegmentMm {
  netName: string;
  layerId: number;
  x1Mm: number;
  y1Mm: number;
  x2Mm: number;
  y2Mm: number;
  widthMm: number;
}
export interface PcbArcTrack { netName: string; layerId: number; widthMm: number; lengthMm: number; angleDeg: number; }
export interface PcbCopperPour {
  id: string;
  name: string;
  netName: string;
  layerId: number;
  areaMm2: number;
  hasPouredResult: boolean;
  polygonMm: Array<[number, number]>;
}
export interface WorldPadMm { designator: string; padNum: string; layerId: number; box: Box2DMm; }
export interface WorldComponentBodyMm { designator: string; footprintTitle: string; layerId: number; box: Box2DMm; }
export interface SilkscreenLabelMm { designator: string; layerId: number; box: Box2DMm; }
export interface BodyCollisionHit { designatorA: string; designatorB: string; layerId: number; overlapWidthMm: number; overlapHeightMm: number; }
export interface SilkscreenOnPadHit { silkDesignator: string; padDesignator: string; padNum: string; layerId: number; }
export interface DeepPcbGeometry {
  segments: CopperSegmentMm[];
  arcs: PcbArcTrack[];
  pours: PcbCopperPour[];
  worldPads: WorldPadMm[];
  componentBodies: WorldComponentBodyMm[];
  silkLabels: SilkscreenLabelMm[];
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

/**
 * IPC-2221B standard copper trace ampacity calculation.
 * Formula: I = k * (dT ^ 0.44) * (A_mil2 ^ 0.725)
 * External layer k = 0.048, internal layer k = 0.024.
 */
export function computeIpc2221Ampacity(
  widthMm: number,
  options?: { copperOz?: number; tempRiseC?: number; internal?: boolean },
): { maxCurrentA: number; crossSectionMil2: number } {
  const oz = options?.copperOz ?? 1;
  const dt = options?.tempRiseC ?? 10;
  const k = options?.internal ? 0.024 : 0.048;
  const widthMil = Math.max(0, widthMm) / MIL_TO_MM;
  const areaMil2 = widthMil * oz * OZ_TO_MIL;
  const maxCurrentA = areaMil2 > 0 ? k * dt ** 0.44 * areaMil2 ** 0.725 : 0;
  return { maxCurrentA: round3(maxCurrentA), crossSectionMil2: round3(areaMil2) };
}

/** Inverse IPC-2221B: minimum required copper trace width (mm) for a target DC current. */
export function computeIpc2221MinWidthMm(
  requiredCurrentA: number,
  options?: { copperOz?: number; tempRiseC?: number; internal?: boolean },
): number {
  const oz = options?.copperOz ?? 1;
  const dt = options?.tempRiseC ?? 10;
  const k = options?.internal ? 0.024 : 0.048;
  if (requiredCurrentA <= 0) return 0;
  const areaMil2 = (requiredCurrentA / (k * dt ** 0.44)) ** (1 / 0.725);
  return round3((areaMil2 / (oz * OZ_TO_MIL)) * MIL_TO_MM);
}

/** Exact circular arc length in mm from chord endpoints (mil) and central sweep angle (deg). */
export function computeArcLengthMm(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  angleDeg: number,
): number {
  const chordMm = Math.hypot((ex - sx) * MIL_TO_MM, (ey - sy) * MIL_TO_MM);
  const absDeg = Math.abs(angleDeg);
  if (chordMm <= 0) return 0;
  if (absDeg < 0.01 || absDeg >= 360) return round3(chordMm);
  const theta = (absDeg * Math.PI) / 180;
  const halfSin = Math.sin(theta / 2);
  if (Math.abs(halfSin) < 1e-6) return round3(chordMm);
  const radius = chordMm / (2 * halfSin);
  return round3(radius * theta);
}

function extractPourPolygonMm(pathField: unknown): Array<[number, number]> {
  if (!Array.isArray(pathField) || pathField.length === 0) return [];
  const outer = Array.isArray(pathField[0]) ? (pathField[0] as unknown[]) : pathField;
  // Support JLCEDA Pro rectangle shorthand: ["R", x, y, width, height, cornerRadius?, angle?]
  if (
    outer[0] === 'R' &&
    typeof outer[1] === 'number' &&
    typeof outer[2] === 'number' &&
    typeof outer[3] === 'number' &&
    typeof outer[4] === 'number'
  ) {
    const x = outer[1] * MIL_TO_MM;
    const y = outer[2] * MIL_TO_MM;
    const w = outer[3] * MIL_TO_MM;
    const h = outer[4] * MIL_TO_MM;
    return [
      [round3(x), round3(y)],
      [round3(x + w), round3(y)],
      [round3(x + w), round3(y + h)],
      [round3(x), round3(y + h)],
    ];
  }
  const pts: Array<[number, number]> = [];
  let i = 0;
  while (i < outer.length) {
    const v = outer[i];
    if (typeof v === 'string') {
      i += 1;
      continue;
    }
    const next = outer[i + 1];
    if (typeof v === 'number' && typeof next === 'number' && Number.isFinite(v) && Number.isFinite(next)) {
      pts.push([round3(v * MIL_TO_MM), round3(next * MIL_TO_MM)]);
      i += 2;
    } else {
      i += 1;
    }
  }
  return pts;
}

/** Shoelace polygon area (mm^2) for JLCEDA TPcbSinglePolygon / TPcbComplexPolygon path arrays. */
export function computePourAreaMm2(pathField: unknown): number {
  const pts = extractPourPolygonMm(pathField);
  if (pts.length < 3) return 0;
  let twiceArea = 0;
  for (let k = 0; k < pts.length; k++) {
    const [x1, y1] = pts[k]!;
    const [x2, y2] = pts[(k + 1) % pts.length]!;
    twiceArea += x1 * y2 - x2 * y1;
  }
  return round3(Math.abs(twiceArea) / 2);
}

function rotatePoint(x: number, y: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - y * s, x * s + y * c];
}

function transformRectToWorldBoxMm(
  localCxMil: number,
  localCyMil: number,
  wMil: number,
  hMil: number,
  compXMil: number,
  compYMil: number,
  compAngleDeg: number,
  mirrorX = false,
): Box2DMm {
  const hw = wMil / 2;
  const hh = hMil / 2;
  const corners: Array<[number, number]> = [
    [localCxMil - hw, localCyMil - hh],
    [localCxMil + hw, localCyMil - hh],
    [localCxMil + hw, localCyMil + hh],
    [localCxMil - hw, localCyMil + hh],
  ];
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lx, ly] of corners) {
    const mx = mirrorX ? -lx : lx;
    const [rx, ry] = rotatePoint(mx, ly, compAngleDeg);
    const wx = (compXMil + rx) * MIL_TO_MM;
    const wy = (compYMil + ry) * MIL_TO_MM;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return { minX: round3(minX), minY: round3(minY), maxX: round3(maxX), maxY: round3(maxY) };
}

function boxesOverlap(a: Box2DMm, b: Box2DMm, tolMm = 0): { ox: number; oy: number } | null {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  if (ox > tolMm && oy > tolMm) return { ox: round3(ox), oy: round3(oy) };
  return null;
}

/**
 * Pure parser for deep `.epcb2` physical geometry: embedded FOOTPRINT pads,
 * placed component courtyards, ARC copper traces, POUR/POURED copper planes,
 * and visible Designator silkscreen bounding boxes (SPEC-01 / INV-SDD-1).
 */
export function parseEpcb2DeepGeometry(epcb2Text: string): DeepPcbGeometry {
  const lines = epcb2Text.split(/\r?\n/);
  let curDocType = '';
  let curDocUuid = '';

  const footprints = new Map<
    string,
    { title: string; pads: Array<{ num: string; cx: number; cy: number; w: number; h: number; layerId: number }> }
  >();
  const rawComps = new Map<string, { id: string; x: number; y: number; layerId: number; angle: number }>();
  const desigByComp = new Map<string, string>();
  const fpByComp = new Map<string, string>();
  const rawSilks: Array<{ parentId: string; x: number; y: number; layerId: number; fontSize: number; text: string }> = [];
  const segments: CopperSegmentMm[] = [];
  const arcs: PcbArcTrack[] = [];
  const rawPours: Array<{
    id: string;
    name: string;
    netName: string;
    layerId: number;
    areaMm2: number;
    polygonMm: Array<[number, number]>;
  }> = [];
  const pouredIds = new Set<string>();

  for (const line of lines) {
    const idx = line.indexOf('||');
    if (idx < 0) continue;
    let head: Record<string, unknown>;
    let body: Record<string, unknown>;
    try {
      head = JSON.parse(line.slice(0, idx)) as Record<string, unknown>;
      const rest = line.slice(idx + 2);
      const trimmed = rest.endsWith('|') ? rest.slice(0, -1) : rest;
      body = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
    } catch {
      continue;
    }
    const type = typeof head.type === 'string' ? head.type : '';
    if (type === 'DOCHEAD') {
      curDocType = typeof body.docType === 'string' ? body.docType : '';
      curDocUuid = typeof body.uuid === 'string' ? body.uuid : '';
      if (curDocType === 'FOOTPRINT' && curDocUuid && !footprints.has(curDocUuid)) {
        footprints.set(curDocUuid, { title: curDocUuid, pads: [] });
      }
      continue;
    }

    if (curDocType === 'FOOTPRINT' && curDocUuid) {
      const fp = footprints.get(curDocUuid)!;
      if (type === 'META' && typeof body.title === 'string') fp.title = body.title;
      else if (type === 'PAD') {
        const dp = (body.defaultPad ?? {}) as Record<string, unknown>;
        const w = Number(dp.width ?? 0);
        const h = Number(dp.height ?? w);
        if (w > 0 && h > 0) {
          fp.pads.push({
            num: String(body.num ?? ''),
            cx: Number(body.centerX ?? 0),
            cy: Number(body.centerY ?? 0),
            w,
            h,
            layerId: Number(body.layerId ?? 1),
          });
        }
      }
      continue;
    }

    if (curDocType !== 'PCB') continue;

    if (type === 'COMPONENT' && typeof head.id === 'string') {
      rawComps.set(head.id, {
        id: head.id,
        x: Number(body.x ?? 0),
        y: Number(body.y ?? 0),
        layerId: Number(body.layerId ?? 1),
        angle: Number(body.angle ?? 0),
      });
    } else if (type === 'ATTR' && typeof body.parentId === 'string') {
      if (body.key === 'Designator' && typeof body.value === 'string') {
        desigByComp.set(body.parentId, body.value.trim());
        const lx = body.x;
        const ly = body.y;
        const lid = Number(body.layerId ?? 3);
        if (body.valueVisible !== false && typeof lx === 'number' && typeof ly === 'number' && (lid === 3 || lid === 4)) {
          rawSilks.push({
            parentId: body.parentId,
            x: lx,
            y: ly,
            layerId: lid,
            fontSize: Number(body.fontSize ?? 45),
            text: body.value.trim(),
          });
        }
      } else if (body.key === 'Footprint' && typeof body.value === 'string') {
        fpByComp.set(body.parentId, body.value.trim());
      }
    } else if (type === 'LINE') {
      const netName = typeof body.netName === 'string' ? body.netName.trim() : '';
      const widthMil = Number(body.width ?? 0);
      const layerId = Number(body.layerId ?? 1);
      if (netName && widthMil > 0 && (layerId === 1 || layerId === 2 || (layerId >= 15 && layerId <= 46))) {
        segments.push({
          netName,
          layerId,
          x1Mm: round3(Number(body.startX ?? 0) * MIL_TO_MM),
          y1Mm: round3(Number(body.startY ?? 0) * MIL_TO_MM),
          x2Mm: round3(Number(body.endX ?? 0) * MIL_TO_MM),
          y2Mm: round3(Number(body.endY ?? 0) * MIL_TO_MM),
          widthMm: round3(widthMil * MIL_TO_MM),
        });
      }
    } else if (type === 'ARC') {
      const netName = typeof body.netName === 'string' ? body.netName.trim() : '';
      const widthMil = Number(body.width ?? 0);
      const angleDeg = Number(body.angle ?? 0);
      if (netName && widthMil > 0) {
        arcs.push({
          netName,
          layerId: Number(body.layerId ?? 1),
          widthMm: round3(widthMil * MIL_TO_MM),
          lengthMm: computeArcLengthMm(
            Number(body.startX ?? 0),
            Number(body.startY ?? 0),
            Number(body.endX ?? 0),
            Number(body.endY ?? 0),
            angleDeg,
          ),
          angleDeg,
        });
      }
    } else if (type === 'POUR' && typeof head.id === 'string') {
      const polygonMm = extractPourPolygonMm(body.path);
      rawPours.push({
        id: head.id,
        name: typeof body.name === 'string' ? body.name : head.id,
        netName: typeof body.netName === 'string' ? body.netName.trim() : '',
        layerId: Number(body.layerId ?? 1),
        areaMm2: computePourAreaMm2(body.path),
        polygonMm,
      });
    } else if (type === 'POURED' && typeof head.id === 'string') {
      try {
        const parsedId = JSON.parse(head.id) as unknown[];
        if (Array.isArray(parsedId) && parsedId[0] === 'POURED' && typeof parsedId[1] === 'string') {
          pouredIds.add(parsedId[1]);
        }
      } catch {
        // ignore non-keyed id
      }
    }
  }

  const worldPads: WorldPadMm[] = [];
  const componentBodies: WorldComponentBodyMm[] = [];
  for (const [id, comp] of rawComps) {
    const designator = desigByComp.get(id) ?? id;
    const fpUuid = fpByComp.get(id);
    const fp = fpUuid ? footprints.get(fpUuid) : undefined;
    if (!fp || fp.pads.length === 0) continue;
    const onBottom = comp.layerId === 2;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const pad of fp.pads) {
      const padWorldLayer = pad.layerId === 12 ? 12 : onBottom ? 2 : 1;
      const box = transformRectToWorldBoxMm(pad.cx, pad.cy, pad.w, pad.h, comp.x, comp.y, comp.angle, onBottom);
      worldPads.push({ designator, padNum: pad.num, layerId: padWorldLayer, box });
      if (box.minX < minX) minX = box.minX;
      if (box.minY < minY) minY = box.minY;
      if (box.maxX > maxX) maxX = box.maxX;
      if (box.maxY > maxY) maxY = box.maxY;
    }
    if (Number.isFinite(minX)) {
      componentBodies.push({
        designator,
        footprintTitle: fp.title,
        layerId: comp.layerId,
        box: { minX, minY, maxX, maxY },
      });
    }
  }

  const silkLabels: SilkscreenLabelMm[] = rawSilks.map((s) => {
    const hMm = Math.max(0.5, s.fontSize * MIL_TO_MM);
    const wMm = Math.max(hMm, s.text.length * hMm * 0.62);
    const xMm = s.x * MIL_TO_MM;
    const yMm = s.y * MIL_TO_MM;
    return {
      designator: desigByComp.get(s.parentId) ?? s.text,
      layerId: s.layerId,
      box: { minX: round3(xMm), minY: round3(yMm), maxX: round3(xMm + wMm), maxY: round3(yMm + hMm) },
    };
  });

  const pours: PcbCopperPour[] = rawPours.map((p) => ({
    ...p,
    hasPouredResult: pouredIds.has(p.id),
  }));

  return { segments, arcs, pours, worldPads, componentBodies, silkLabels };
}

/** Detects physical component courtyard/pad-envelope overlaps via R-tree (`rbush`) + `polygon-clipping`. */
export function detectBodyCollisions(
  deep: DeepPcbGeometry,
  toleranceMm = 0.05,
): BodyCollisionHit[] {
  return detectBodyCollisionsIndexed(deep.componentBodies, toleranceMm);
}

/** Detects visible Designator silkscreen text intersecting exposed copper pads via R-tree (`rbush`). */
export function detectSilkscreenOnPads(deep: DeepPcbGeometry): SilkscreenOnPadHit[] {
  return detectSilkscreenOnPadsIndexed(deep.silkLabels, deep.worldPads, 0.05);
}
