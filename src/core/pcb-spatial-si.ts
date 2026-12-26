import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping';
import RBush from 'rbush';
import type {
  BodyCollisionHit,
  Box2DMm,
  CopperSegmentMm,
  PcbCopperPour,
  SilkscreenLabelMm,
  SilkscreenOnPadHit,
  WorldComponentBodyMm,
  WorldPadMm,
} from './pcb-geometry-deep.js';

export interface MicrostripImpedanceResult { z0Ohm: number; effectiveEr: number; }
export interface DiffImpedanceOptions {
  widthMm: number; spacingMm: number; dielectricHeightMm: number;
  er?: number; copperThicknessMm?: number; mode?: 'microstrip' | 'stripline';
}
export interface DiffImpedanceResult {
  z0Ohm: number; zDiffOhm: number; effectiveEr: number; mode: 'microstrip' | 'stripline';
}
export interface RefPlaneSplitCrossingHit {
  netName: string; signalLayerId: number; refLayerId: number; refNet: string;
  unreferencedLengthMm: number; unreferencedAreaMm2: number; midXMm: number; midYMm: number;
}
export interface AcuteAcidTrapHit {
  netName: string; layerId: number; angleDeg: number; vertexXMm: number; vertexYMm: number;
}
interface BoxTreeItem<T> { minX: number; minY: number; maxX: number; maxY: number; data: T; }

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function ringAreaMm2(ring: Ring): number {
  if (ring.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const p1 = ring[i]!;
    const p2 = ring[(i + 1) % ring.length]!;
    twice += p1[0] * p2[1] - p2[0] * p1[1];
  }
  return Math.abs(twice) / 2;
}

function multiPolygonAreaMm2(mp: MultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    if (poly.length === 0) continue;
    total += ringAreaMm2(poly[0]!);
    for (let h = 1; h < poly.length; h++) {
      total -= ringAreaMm2(poly[h]!);
    }
  }
  return Math.max(0, total);
}

function boxToPolygon(b: Box2DMm): Polygon {
  return [
    [
      [b.minX, b.minY],
      [b.maxX, b.minY],
      [b.maxX, b.maxY],
      [b.minX, b.maxY],
      [b.minX, b.minY],
    ],
  ];
}

function segmentToRibbonPolygon(seg: CopperSegmentMm): Polygon | null {
  const dx = seg.x2Mm - seg.x1Mm;
  const dy = seg.y2Mm - seg.y1Mm;
  const len = Math.hypot(dx, dy);
  const hw = Math.max(0.05, seg.widthMm) / 2;
  if (len < 1e-4) {
    return boxToPolygon({
      minX: seg.x1Mm - hw,
      minY: seg.y1Mm - hw,
      maxX: seg.x1Mm + hw,
      maxY: seg.y1Mm + hw,
    });
  }
  const nx = (-dy / len) * hw;
  const ny = (dx / len) * hw;
  return [
    [
      [seg.x1Mm + nx, seg.y1Mm + ny],
      [seg.x2Mm + nx, seg.y2Mm + ny],
      [seg.x2Mm - nx, seg.y2Mm - ny],
      [seg.x1Mm - nx, seg.y1Mm - ny],
      [seg.x1Mm + nx, seg.y1Mm + ny],
    ],
  ];
}

function toClosedPolygon(pts: Array<[number, number]>): Polygon | null {
  if (pts.length < 3) return null;
  const ring: Ring = pts.map(([x, y]) => [x, y]);
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return [ring];
}

/**
 * Hammerstad-Jensen microstrip single-ended characteristic impedance Z0 (Ohms).
 * Standard for 2-layer and 4-layer FR4 (e.g. JLCPCB JLC04161H-7628: H=0.21mm, Er=4.6, T=0.035mm).
 */
export function computeMicrostripImpedanceOhm(
  widthMm: number,
  dielectricHeightMm: number,
  er = 4.6,
  copperThicknessMm = 0.035,
): MicrostripImpedanceResult {
  const h = Math.max(0.02, dielectricHeightMm);
  const t = Math.max(0.005, copperThicknessMm);
  // Thickness-compensated effective trace width (IPC-2141 / Hammerstad-Jensen)
  const wEff = Math.max(0.02, widthMm + (t / Math.PI) * (1 + Math.log((2 * h) / t)));
  const u = wEff / h;
  const effEr = (er + 1) / 2 + ((er - 1) / 2) * (1 / Math.sqrt(1 + 12 / u));
  const z0 =
    u <= 1
      ? (60 / Math.sqrt(effEr)) * Math.log(8 / u + 0.25 * u)
      : (120 * Math.PI) / (Math.sqrt(effEr) * (u + 1.393 + 0.667 * Math.log(u + 1.444)));
  return { z0Ohm: round3(z0), effectiveEr: round3(effEr) };
}

/**
 * IPC-2141 / Wadell edge-coupled differential pair impedance Z_diff (Ohms)
 * for external microstrip or internal symmetric stripline layers.
 */
export function computeDiffPairImpedanceOhm(opts: DiffImpedanceOptions): DiffImpedanceResult {
  const er = opts.er ?? 4.6;
  const t = opts.copperThicknessMm ?? 0.035;
  const h = Math.max(0.02, opts.dielectricHeightMm);
  const s = Math.max(0.02, opts.spacingMm);
  const w = Math.max(0.02, opts.widthMm);
  const mode = opts.mode ?? 'microstrip';

  if (mode === 'stripline') {
    // Symmetric stripline (total plane-to-plane spacing b = 2 * H + T)
    const b = 2 * h + t;
    const z0 = (60 / Math.sqrt(er)) * Math.log((4 * b) / (0.67 * Math.PI * (0.8 * w + t)));
    const zDiff = 2 * z0 * (1 - 0.347 * Math.exp(-2.9 * (s / b)));
    return { z0Ohm: round3(z0), zDiffOhm: round3(zDiff), effectiveEr: round3(er), mode };
  }

  const single = computeMicrostripImpedanceOhm(w, h, er, t);
  const coupling = 0.48 * Math.exp(-0.96 * (s / h));
  const zDiff = 2 * single.z0Ohm * (1 - coupling);
  return {
    z0Ohm: single.z0Ohm,
    zDiffOhm: round3(zDiff),
    effectiveEr: single.effectiveEr,
    mode,
  };
}

/**
 * O(N log N) R-tree (`rbush`) + exact 2D boolean intersection (`polygon-clipping`)
 * component body/courtyard collision detector.
 */
export function detectBodyCollisionsIndexed(
  bodies: WorldComponentBodyMm[],
  toleranceMm = 0.05,
): BodyCollisionHit[] {
  const byLayer = new Map<number, WorldComponentBodyMm[]>();
  for (const b of bodies) {
    const arr = byLayer.get(b.layerId) ?? [];
    arr.push(b);
    byLayer.set(b.layerId, arr);
  }

  const hits: BodyCollisionHit[] = [];
  for (const [layerId, list] of byLayer) {
    const tree = new RBush<BoxTreeItem<number>>();
    tree.load(
      list.map((b, idx) => ({
        minX: b.box.minX,
        minY: b.box.minY,
        maxX: b.box.maxX,
        maxY: b.box.maxY,
        data: idx,
      })),
    );
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      const candidates = tree.search(a.box);
      for (const c of candidates) {
        if (c.data <= i) continue;
        const b = list[c.data]!;
        const ox = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
        const oy = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY);
        if (ox <= toleranceMm || oy <= toleranceMm) continue;
        const inter = polygonClipping.intersection(boxToPolygon(a.box), boxToPolygon(b.box));
        if (multiPolygonAreaMm2(inter) > toleranceMm * toleranceMm) {
          hits.push({
            designatorA: a.designator,
            designatorB: b.designator,
            layerId,
            overlapWidthMm: round3(ox),
            overlapHeightMm: round3(oy),
          });
        }
      }
    }
  }
  return hits;
}

/**
 * O(N log N) R-tree (`rbush`) visible silkscreen-over-exposed-pad DFM detector.
 */
export function detectSilkscreenOnPadsIndexed(
  silkLabels: SilkscreenLabelMm[],
  worldPads: WorldPadMm[],
  toleranceMm = 0.05,
): SilkscreenOnPadHit[] {
  const tree = new RBush<BoxTreeItem<WorldPadMm>>();
  tree.load(
    worldPads.map((p) => ({
      minX: p.box.minX,
      minY: p.box.minY,
      maxX: p.box.maxX,
      maxY: p.box.maxY,
      data: p,
    })),
  );

  const hits: SilkscreenOnPadHit[] = [];
  for (const label of silkLabels) {
    const targetCopperLayer = label.layerId === 4 ? 2 : 1;
    const candidates = tree.search(label.box);
    for (const c of candidates) {
      const pad = c.data;
      if (pad.layerId !== 12 && pad.layerId !== targetCopperLayer) continue;
      const ox = Math.min(label.box.maxX, pad.box.maxX) - Math.max(label.box.minX, pad.box.minX);
      const oy = Math.min(label.box.maxY, pad.box.maxY) - Math.max(label.box.minY, pad.box.minY);
      if (ox > toleranceMm && oy > toleranceMm) {
        hits.push({
          silkDesignator: label.designator,
          padDesignator: pad.designator,
          padNum: pad.padNum,
          layerId: label.layerId,
        });
        break;
      }
    }
  }
  return hits;
}

/**
 * Exact 2D polygon boolean (`polygon-clipping`) detector for high-speed signal traces
 * crossing a split/gap in their adjacent reference copper plane (EMC return-path discontinuity).
 */
export function detectRefPlaneSplitCrossings(
  segments: CopperSegmentMm[],
  pours: PcbCopperPour[],
  opts: {
    netPattern: string;
    signalLayerId?: number;
    refNet: string;
    refLayerId: number;
    maxUnreferencedMm?: number;
    requirePouredResult?: boolean;
  },
): RefPlaneSplitCrossingHit[] {
  const re = new RegExp(opts.netPattern);
  const maxOverhang = opts.maxUnreferencedMm ?? 1.0;
  const refPours = pours.filter(
    (p) =>
      p.netName === opts.refNet &&
      p.layerId === opts.refLayerId &&
      (!opts.requirePouredResult || p.hasPouredResult) &&
      p.polygonMm.length >= 3,
  );
  const refPolys: Polygon[] = [];
  for (const p of refPours) {
    const poly = toClosedPolygon(p.polygonMm);
    if (poly) refPolys.push(poly);
  }
  const refUnion: MultiPolygon | null =
    refPolys.length === 0
      ? null
      : refPolys.length === 1
        ? [refPolys[0]!]
        : polygonClipping.union(refPolys[0]!, ...refPolys.slice(1));

  const hits: RefPlaneSplitCrossingHit[] = [];
  for (const seg of segments) {
    if (!re.test(seg.netName)) continue;
    if (opts.signalLayerId !== undefined && seg.layerId !== opts.signalLayerId) continue;
    const ribbon = segmentToRibbonPolygon(seg);
    if (!ribbon) continue;
    const segLen = Math.hypot(seg.x2Mm - seg.x1Mm, seg.y2Mm - seg.y1Mm);
    if (segLen < 0.05) continue;

    let unrefAreaMm2 = 0;
    if (!refUnion) {
      unrefAreaMm2 = segLen * Math.max(0.05, seg.widthMm);
    } else {
      const diff = polygonClipping.difference(ribbon, refUnion);
      unrefAreaMm2 = multiPolygonAreaMm2(diff);
    }
    const unrefLenMm = unrefAreaMm2 / Math.max(0.05, seg.widthMm);
    if (unrefLenMm > maxOverhang + 1e-3) {
      hits.push({
        netName: seg.netName,
        signalLayerId: seg.layerId,
        refLayerId: opts.refLayerId,
        refNet: opts.refNet,
        unreferencedLengthMm: round3(unrefLenMm),
        unreferencedAreaMm2: round3(unrefAreaMm2),
        midXMm: round3((seg.x1Mm + seg.x2Mm) / 2),
        midYMm: round3((seg.y1Mm + seg.y2Mm) / 2),
      });
    }
  }
  return hits;
}

/**
 * R-tree (`rbush`) indexed acute-angle acid-trap detector (< minAngleDeg between same-net traces).
 */
export function detectAcuteAngleTraps(
  segments: CopperSegmentMm[],
  minAngleDeg = 45,
): AcuteAcidTrapHit[] {
  interface EpItem {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    segIdx: number;
    vx: number;
    vy: number;
    ox: number;
    oy: number;
  }
  const eps = 0.03;
  const tree = new RBush<EpItem>();
  const items: EpItem[] = [];
  segments.forEach((s, idx) => {
    if (Math.hypot(s.x2Mm - s.x1Mm, s.y2Mm - s.y1Mm) < 0.15) return;
    items.push(
      { minX: s.x1Mm - eps, minY: s.y1Mm - eps, maxX: s.x1Mm + eps, maxY: s.y1Mm + eps, segIdx: idx, vx: s.x1Mm, vy: s.y1Mm, ox: s.x2Mm, oy: s.y2Mm },
      { minX: s.x2Mm - eps, minY: s.y2Mm - eps, maxX: s.x2Mm + eps, maxY: s.y2Mm + eps, segIdx: idx, vx: s.x2Mm, vy: s.y2Mm, ox: s.x1Mm, oy: s.y1Mm },
    );
  });
  tree.load(items);

  const hits: AcuteAcidTrapHit[] = [];
  const seenPairs = new Set<string>();
  for (const a of items) {
    const segA = segments[a.segIdx]!;
    const neighbors = tree.search(a);
    for (const b of neighbors) {
      if (b.segIdx <= a.segIdx) continue;
      const segB = segments[b.segIdx]!;
      if (segA.layerId !== segB.layerId || segA.netName !== segB.netName) continue;
      if (Math.hypot(a.vx - b.vx, a.vy - b.vy) > eps) continue;
      const key = `${a.segIdx}:${b.segIdx}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);

      const v1x = a.ox - a.vx;
      const v1y = a.oy - a.vy;
      const v2x = b.ox - b.vx;
      const v2y = b.oy - b.vy;
      const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
      if (mag < 1e-6) continue;
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / mag));
      const angleDeg = (Math.acos(cos) * 180) / Math.PI;
      if (angleDeg > 2 && angleDeg < minAngleDeg - 0.5) {
        hits.push({
          netName: segA.netName,
          layerId: segA.layerId,
          angleDeg: round3(angleDeg),
          vertexXMm: round3(a.vx),
          vertexYMm: round3(a.vy),
        });
      }
    }
  }
  return hits;
}
