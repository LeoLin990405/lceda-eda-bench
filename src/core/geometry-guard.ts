import type { Box2DMm, WorldComponentBodyMm, WorldPadMm } from './pcb-geometry-deep.js';
import type { PcbComponentPlacement, ParsedPcbGeometry } from './pcb-layout-quality.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

const CONNECTOR_OR_MOUNT_RE = /^(?:J|USB|CN|CON|MH|H)\d+/i;
const FLOAT_EPS = 1e-6;
const DEFAULTS = { padSizeTolMm: 0.03, courtyardTolMm: 0.05, outlineTolMm: 0.05, fixedPosTolMm: 0.05, fixedAngleTolDeg: 0.5 } as const;

export interface ProtectedPadSignature {
  padNum: string; widthMm: number; heightMm: number; offsetDistMm: number; relXMm: number; relYMm: number; layerId: number;
}
export interface ProtectedComponentSignature {
  designator: string; footprintTitle: string; layerId: number; xMm: number; yMm: number; angleDeg: number; fixed: boolean;
  courtyardWidthMm: number | null; courtyardHeightMm: number | null; padCount: number; pads: ProtectedPadSignature[]; hasSilkscreen: boolean;
}
export interface ProtectedGeometrySnapshot {
  boardOutlineMm: { widthMm: number; heightMm: number } | null;
  componentCount: number;
  fixedDesignators: string[];
  componentsByDesignator: Record<string, ProtectedComponentSignature>;
}
export interface GeometryTamperResult {
  passed: boolean; tamperCount: number; outlineChanged: boolean;
  tamperedDesignators: string[]; fixedMovedDesignators: string[]; silkDeletedDesignators: string[];
  findings: LayerResult['findings']; summary: string;
}
export interface CaptureGeometrySnapshotOptions { fixedDesignators?: string[]; autoLockConnectors?: boolean; }
export interface DetectGeometryTamperOptions {
  padSizeTolMm?: number; courtyardTolMm?: number; outlineTolMm?: number; fixedPosTolMm?: number; fixedAngleTolDeg?: number;
}

function round3(n: number): number {
  const r = Number(n.toFixed(3));
  return Object.is(r, -0) ? 0 : r;
}
function cmpStr(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function sortedPair(a: number, b: number): [number, number] { return a <= b ? [a, b] : [b, a]; }
function boxSortedDimsMm(box: Box2DMm): [number, number] {
  const [minDim, maxDim] = sortedPair(Math.max(0, box.maxX - box.minX), Math.max(0, box.maxY - box.minY));
  return [round3(minDim), round3(maxDim)];
}
function normalizeAngleDeg(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const rounded = round3(((angle % 360) + 360) % 360);
  return rounded >= 360 ? 0 : rounded;
}
function angularDeltaDeg(a: number, b: number): number {
  return Math.abs(((((b - a) % 360) + 540) % 360) - 180);
}

function computeLocalRelMm(
  padCxMm: number,
  padCyMm: number,
  compXMm: number,
  compYMm: number,
  compAngleDeg: number,
  onBottom: boolean,
): { offsetDistMm: number; relXMm: number; relYMm: number } {
  const dx = padCxMm - compXMm;
  const dy = padCyMm - compYMm;
  const rad = (compAngleDeg * Math.PI) / 180;
  const [c, s] = [Math.cos(rad), Math.sin(rad)];
  const unrotX = dx * c + dy * s;
  const unrotY = -dx * s + dy * c;
  return {
    offsetDistMm: round3(Math.hypot(dx, dy)),
    relXMm: round3(onBottom ? -unrotX : unrotX),
    relYMm: round3(unrotY),
  };
}

function comparePadSignatures(a: ProtectedPadSignature, b: ProtectedPadSignature): number {
  return (
    cmpStr(a.padNum, b.padNum) ||
    a.offsetDistMm - b.offsetDistMm ||
    a.widthMm - b.widthMm ||
    a.heightMm - b.heightMm ||
    a.layerId - b.layerId ||
    a.relXMm - b.relXMm ||
    a.relYMm - b.relYMm
  );
}

function comparePadsForMatching(a: ProtectedPadSignature, b: ProtectedPadSignature): number {
  const [aMin, aMax] = sortedPair(a.widthMm, a.heightMm);
  const [bMin, bMax] = sortedPair(b.widthMm, b.heightMm);
  return (
    a.offsetDistMm - b.offsetDistMm ||
    aMin - bMin ||
    aMax - bMax ||
    a.layerId - b.layerId ||
    a.relXMm - b.relXMm ||
    a.relYMm - b.relYMm
  );
}

function groupByKey<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

function collectOrderedComponents(pcb: ParsedPcbGeometry): PcbComponentPlacement[] {
  const byDesig = new Map<string, PcbComponentPlacement>();
  for (const comp of pcb.components) byDesig.set(comp.designator, comp);
  for (const [desig, comp] of Object.entries(pcb.componentsByDesignator)) {
    if (!byDesig.has(desig)) byDesig.set(desig, comp);
  }
  return [...byDesig.values()].sort((a, b) => cmpStr(a.designator, b.designator));
}

function collectPadTamperReasons(
  baseComp: ProtectedComponentSignature,
  headComp: ProtectedComponentSignature,
  padSizeTolMm: number,
): string[] {
  if (headComp.padCount !== baseComp.padCount) {
    return [`padCount ${baseComp.padCount}->${headComp.padCount}`];
  }
  if (headComp.pads.length !== baseComp.pads.length) {
    return [`pads.length ${baseComp.pads.length}->${headComp.pads.length}`];
  }
  const reasons: string[] = [];
  const baseGroups = groupByKey(baseComp.pads, (p) => p.padNum);
  const headGroups = groupByKey(headComp.pads, (p) => p.padNum);

  for (const padNum of [...baseGroups.keys()].sort(cmpStr)) {
    const baseList = [...baseGroups.get(padNum)!].sort(comparePadsForMatching);
    const headRaw = headGroups.get(padNum);
    if (!headRaw || headRaw.length !== baseList.length) {
      reasons.push(`pad "${padNum}" count ${baseList.length}->${headRaw?.length ?? 0}`);
      continue;
    }
    const headList = [...headRaw].sort(comparePadsForMatching);
    for (let i = 0; i < baseList.length; i++) {
      const bp = baseList[i]!;
      const hp = headList[i]!;
      const [bMin, bMax] = sortedPair(bp.widthMm, bp.heightMm);
      const [hMin, hMax] = sortedPair(hp.widthMm, hp.heightMm);
      if (Math.abs(hMin - bMin) > padSizeTolMm + FLOAT_EPS || Math.abs(hMax - bMax) > padSizeTolMm + FLOAT_EPS) {
        reasons.push(`pad ${padNum} size ${bMin}x${bMax}mm->${hMin}x${hMax}mm`);
      } else if (Math.abs(hp.offsetDistMm - bp.offsetDistMm) > padSizeTolMm + FLOAT_EPS) {
        reasons.push(`pad ${padNum} offset ${bp.offsetDistMm}mm->${hp.offsetDistMm}mm`);
      } else if (Math.hypot(hp.relXMm - bp.relXMm, hp.relYMm - bp.relYMm) > padSizeTolMm + FLOAT_EPS) {
        reasons.push(`pad ${padNum} pos (${bp.relXMm},${bp.relYMm})mm->(${hp.relXMm},${hp.relYMm})mm`);
      }
      if ((bp.layerId === 12) !== (hp.layerId === 12)) {
        reasons.push(`pad ${padNum} layer ${bp.layerId}->${hp.layerId}`);
      }
    }
  }
  return reasons;
}

/**
 * Captures a deterministic, rotation-invariant baseline snapshot of protected PCB
 * footprint pads, courtyards, board outline, silkscreen presence, and fixed placements
 * (PrimePCB-inspired Anti-Cheating Geometry Guard; SPEC-01 / INV-SDD-1 pure core).
 */
export function captureProtectedGeometrySnapshot(
  pcb: ParsedPcbGeometry,
  opts?: CaptureGeometrySnapshotOptions,
): ProtectedGeometrySnapshot {
  const explicitFixed = new Set(
    (opts?.fixedDesignators ?? []).map((d) => d.trim().toUpperCase()).filter(Boolean),
  );
  const autoLockConnectors = opts?.autoLockConnectors === true;
  const padsByDesig = groupByKey<WorldPadMm>(pcb.deep.worldPads, (p) => p.designator);
  const bodyByDesig = new Map<string, WorldComponentBodyMm>(
    pcb.deep.componentBodies.map((b) => [b.designator, b]),
  );
  const silkDesignators = new Set<string>(pcb.deep.silkLabels.map((s) => s.designator));

  const orderedComponents = collectOrderedComponents(pcb);
  const componentsByDesignator: Record<string, ProtectedComponentSignature> = {};
  const fixedDesignators: string[] = [];

  for (const comp of orderedComponents) {
    const desig = comp.designator;
    const fixed =
      explicitFixed.has(desig.trim().toUpperCase()) ||
      (autoLockConnectors && CONNECTOR_OR_MOUNT_RE.test(desig.trim()));

    const body = bodyByDesig.get(desig);
    const [courtyardWidthMm, courtyardHeightMm] = body ? boxSortedDimsMm(body.box) : [null, null];
    const angleDeg = normalizeAngleDeg(comp.angle);
    const onBottom = comp.layerId === 2;

    const pads: ProtectedPadSignature[] = (padsByDesig.get(desig) ?? []).map((p) => {
      const [widthMm, heightMm] = boxSortedDimsMm(p.box);
      const padCxMm = (p.box.minX + p.box.maxX) / 2;
      const padCyMm = (p.box.minY + p.box.maxY) / 2;
      const rel = computeLocalRelMm(padCxMm, padCyMm, comp.xMm, comp.yMm, angleDeg, onBottom);
      return { padNum: p.padNum, widthMm, heightMm, ...rel, layerId: p.layerId };
    });
    pads.sort(comparePadSignatures);

    componentsByDesignator[desig] = {
      designator: desig,
      footprintTitle: body?.footprintTitle ?? '',
      layerId: comp.layerId,
      xMm: round3(comp.xMm),
      yMm: round3(comp.yMm),
      angleDeg,
      fixed,
      courtyardWidthMm,
      courtyardHeightMm,
      padCount: pads.length,
      pads,
      hasSilkscreen: silkDesignators.has(desig),
    };
    if (fixed) fixedDesignators.push(desig);
  }

  return {
    boardOutlineMm: pcb.boardOutlineMm
      ? { widthMm: round3(pcb.boardOutlineMm.widthMm), heightMm: round3(pcb.boardOutlineMm.heightMm) }
      : null,
    componentCount: orderedComponents.length,
    fixedDesignators,
    componentsByDesignator,
  };
}

/**
 * Compares a baseline protected geometry snapshot against a post-edit snapshot to catch
 * silent footprint/pad/courtyard/outline/silkscreen tampering ("False-Green Illusion").
 */
export function detectProtectedGeometryTampering(
  base: ProtectedGeometrySnapshot,
  head: ProtectedGeometrySnapshot,
  opts?: DetectGeometryTamperOptions,
): GeometryTamperResult {
  const padSizeTolMm = opts?.padSizeTolMm ?? DEFAULTS.padSizeTolMm;
  const courtyardTolMm = opts?.courtyardTolMm ?? DEFAULTS.courtyardTolMm;
  const outlineTolMm = opts?.outlineTolMm ?? DEFAULTS.outlineTolMm;
  const fixedPosTolMm = opts?.fixedPosTolMm ?? DEFAULTS.fixedPosTolMm;
  const fixedAngleTolDeg = opts?.fixedAngleTolDeg ?? DEFAULTS.fixedAngleTolDeg;

  const findings: Finding[] = [];
  const tamperedSet = new Set<string>();
  const fixedMovedSet = new Set<string>();
  const silkDeletedSet = new Set<string>();
  let outlineChanged = false;
  const push = (severity: Finding['severity'], code: string, location: string, message: string) =>
    findings.push({ severity, code, location, message });

  if (base.boardOutlineMm !== null) {
    const bOut = base.boardOutlineMm;
    const hOut = head.boardOutlineMm;
    if (hOut === null) {
      outlineChanged = true;
      push('error', 'GEOM_OUTLINE_TAMPERED', 'BOARD_OUTLINE', `Board outline (${bOut.widthMm}x${bOut.heightMm}mm) was deleted or became invalid.`);
    } else if (
      Math.abs(hOut.widthMm - bOut.widthMm) > outlineTolMm + FLOAT_EPS ||
      Math.abs(hOut.heightMm - bOut.heightMm) > outlineTolMm + FLOAT_EPS
    ) {
      outlineChanged = true;
      push('error', 'GEOM_OUTLINE_TAMPERED', 'BOARD_OUTLINE', `Board outline changed from ${bOut.widthMm}x${bOut.heightMm}mm to ${hOut.widthMm}x${hOut.heightMm}mm (tol=${outlineTolMm}mm).`);
    }
  }

  for (const desig of Object.keys(base.componentsByDesignator).sort(cmpStr)) {
    const baseComp = base.componentsByDesignator[desig]!;
    const headComp = head.componentsByDesignator[desig];
    if (!headComp) {
      if (baseComp.fixed) {
        fixedMovedSet.add(desig);
        push('error', 'GEOM_FIXED_PART_MOVED', desig, `Fixed component ${desig} at (${baseComp.xMm}, ${baseComp.yMm})mm disappeared from board.`);
      }
      continue;
    }

    const padReasons = collectPadTamperReasons(baseComp, headComp, padSizeTolMm);
    if (padReasons.length > 0) {
      tamperedSet.add(desig);
      const preview = padReasons.slice(0, 4).join('; ') + (padReasons.length > 4 ? `; +${padReasons.length - 4} more` : '');
      push('error', 'GEOM_PAD_TAMPERED', desig, `Component ${desig} pad geometry tampered (${preview}; tol=${padSizeTolMm}mm).`);
    }

    if (baseComp.courtyardWidthMm !== null && baseComp.courtyardHeightMm !== null) {
      if (headComp.courtyardWidthMm === null || headComp.courtyardHeightMm === null) {
        tamperedSet.add(desig);
        push('error', 'GEOM_COURTYARD_TAMPERED', desig, `Component ${desig} courtyard (${baseComp.courtyardWidthMm}x${baseComp.courtyardHeightMm}mm) disappeared.`);
      } else {
        const [bMin, bMax] = sortedPair(baseComp.courtyardWidthMm, baseComp.courtyardHeightMm);
        const [hMin, hMax] = sortedPair(headComp.courtyardWidthMm, headComp.courtyardHeightMm);
        if (Math.abs(hMin - bMin) > courtyardTolMm + FLOAT_EPS || Math.abs(hMax - bMax) > courtyardTolMm + FLOAT_EPS) {
          tamperedSet.add(desig);
          push('error', 'GEOM_COURTYARD_TAMPERED', desig, `Component ${desig} courtyard changed from ${bMin}x${bMax}mm to ${hMin}x${hMax}mm (tol=${courtyardTolMm}mm).`);
        }
      }
    }

    if (baseComp.fixed) {
      const posDelta = Math.hypot(headComp.xMm - baseComp.xMm, headComp.yMm - baseComp.yMm);
      const angDelta = angularDeltaDeg(baseComp.angleDeg, headComp.angleDeg);
      const layerChanged = headComp.layerId !== baseComp.layerId;
      if (posDelta > fixedPosTolMm + FLOAT_EPS || angDelta > fixedAngleTolDeg + FLOAT_EPS || layerChanged) {
        fixedMovedSet.add(desig);
        const details: string[] = [];
        if (posDelta > fixedPosTolMm + FLOAT_EPS) details.push(`moved ${round3(posDelta)}mm`);
        if (angDelta > fixedAngleTolDeg + FLOAT_EPS) details.push(`rotated ${round3(angDelta)}deg`);
        if (layerChanged) details.push(`layer ${baseComp.layerId}->${headComp.layerId}`);
        push('error', 'GEOM_FIXED_PART_MOVED', desig, `Fixed component ${desig} altered (${details.join(', ')}).`);
      }
    }

    if (baseComp.hasSilkscreen && !headComp.hasSilkscreen) {
      silkDeletedSet.add(desig);
      push('warn', 'GEOM_SILKSCREEN_DELETED', desig, `Component ${desig} visible designator silkscreen was deleted or hidden.`);
    }
  }

  findings.sort((a, b) => cmpStr(a.code, b.code) || cmpStr(a.location ?? '', b.location ?? ''));
  const tamperedDesignators = [...tamperedSet].sort(cmpStr);
  const fixedMovedDesignators = [...fixedMovedSet].sort(cmpStr);
  const silkDeletedDesignators = [...silkDeletedSet].sort(cmpStr);
  const tamperCount = findings.filter((f) => f.severity === 'error').length;
  const passed = tamperCount === 0;
  const summary = passed
    ? silkDeletedDesignators.length > 0
      ? `Protected geometry intact with ${silkDeletedDesignators.length} silkscreen warning(s) (${silkDeletedDesignators.join(', ')}).`
      : `Protected geometry intact (${base.componentCount} components, ${base.fixedDesignators.length} fixed, 0 tampering violations).`
    : `Protected geometry TAMPERED (${tamperCount} error(s): outline=${outlineChanged}, pad/courtyard=${tamperedDesignators.length}, fixedMoved=${fixedMovedDesignators.length}, silkDeleted=${silkDeletedDesignators.length}).`;

  return {
    passed,
    tamperCount,
    outlineChanged,
    tamperedDesignators,
    fixedMovedDesignators,
    silkDeletedDesignators,
    findings,
    summary,
  };
}
