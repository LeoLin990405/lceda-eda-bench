import {
  computeIpc2221Ampacity,
  computeIpc2221MinWidthMm,
  detectBodyCollisions,
  detectSilkscreenOnPads,
  type DeepPcbGeometry,
} from './pcb-geometry-deep.js';
import type { PcbNetRoutingStats } from './pcb-layout-quality.js';
import {
  computeDiffPairImpedanceOhm,
  detectAcuteAngleTraps,
  detectRefPlaneSplitCrossings,
} from './pcb-spatial-si.js';
import type { PcbStackupSummary } from './pcb-stackup.js';
import type { LayerResult, PcbLayoutQualitySpec } from './types.js';

type Finding = LayerResult['findings'][number];

function round3(n: number): number {
  return Number(n.toFixed(3));
}

export interface DeepPcbRulesResult {
  rulesChecked: number;
  rulesFailed: number;
  findings: Finding[];
  bodyCollisionCount: number;
  silkOnPadCount: number;
  pourCount: number;
  arcCount: number;
}

/**
 * Pure evaluator for v0.4.0 industrial PCB SI/PI/EMC rules:
 * IPC-2221B ampacity, copper pour integrity, differential pair symmetry,
 * footprint body collisions, and silkscreen-on-pad DFM (SPEC-01 / INV-SDD-1).
 */
export function evaluateDeepPcbRules(
  tracksByNet: Record<string, PcbNetRoutingStats>,
  deep: DeepPcbGeometry,
  spec: PcbLayoutQualitySpec,
  stackup?: PcbStackupSummary | null,
): DeepPcbRulesResult {
  const findings: Finding[] = [];
  let rulesChecked = 0;
  let rulesFailed = 0;

  // 1. IPC-2221B trace current capacity rules
  for (const rule of spec.minCurrentAmpRules ?? []) {
    rulesChecked += 1;
    const re = new RegExp(rule.netPattern);
    const matched = Object.values(tracksByNet).filter((n) => re.test(n.netName) && n.segmentCount > 0);
    if (matched.length === 0) {
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_PI_AMPACITY_EXCEEDED',
        message: `[${rule.id}] ${rule.description}: no routed copper segments found matching /${rule.netPattern}/ for ${rule.requiredCurrentA}A.`,
        location: rule.netPattern,
      });
      continue;
    }
    const worst = matched.reduce((a, b) => (b.minWidthMm < a.minWidthMm ? b : a));
    const isInternalOnly = worst.layersUsed.length > 0 && worst.layersUsed.every((l) => l !== 1 && l !== 2);
    const amp = computeIpc2221Ampacity(worst.minWidthMm, {
      copperOz: rule.copperOz ?? 1,
      tempRiseC: rule.maxTempRiseC ?? 10,
      internal: isInternalOnly,
    });
    if (amp.maxCurrentA + 1e-3 < rule.requiredCurrentA) {
      const reqW = computeIpc2221MinWidthMm(rule.requiredCurrentA, {
        copperOz: rule.copperOz ?? 1,
        tempRiseC: rule.maxTempRiseC ?? 10,
        internal: isInternalOnly,
      });
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_PI_AMPACITY_EXCEEDED',
        message: `[${rule.id}] ${rule.description}: net "${worst.netName}" min width ${worst.minWidthMm}mm carries max ${amp.maxCurrentA}A (< required ${rule.requiredCurrentA}A @ dT=${rule.maxTempRiseC ?? 10}C, ${rule.copperOz ?? 1}oz; need >= ${reqW}mm).`,
        location: worst.netName,
      });
    }
  }

  // 2. Copper pour / ground plane integrity rules
  for (const rule of spec.requiredPourRules ?? []) {
    rulesChecked += 1;
    const re = new RegExp(rule.netPattern);
    const matched = deep.pours.filter(
      (p) => re.test(p.netName) && (rule.layerId === undefined || p.layerId === rule.layerId),
    );
    const valid = matched.filter((p) => !rule.requirePouredResult || p.hasPouredResult);
    const totalArea = round3(valid.reduce((acc, p) => acc + p.areaMm2, 0));
    if (valid.length === 0 || totalArea + 1e-3 < rule.minAreaMm2) {
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_PI_POUR_MISSING',
        message: `[${rule.id}] ${rule.description}: copper pour matching /${rule.netPattern}/${rule.layerId ? ` on layer ${rule.layerId}` : ''} has area ${totalArea}mm^2 (< required ${rule.minAreaMm2}mm^2, matching pours=${matched.length}, poured=${valid.length}).`,
        location: rule.netPattern,
      });
    }
  }

  // 3. Differential pair length, width & via symmetry rules
  for (const rule of spec.diffPairRules ?? []) {
    rulesChecked += 1;
    const pos = tracksByNet[rule.netPos];
    const neg = tracksByNet[rule.netNeg];
    if (!pos || !neg) {
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_DIFFPAIR_SKEW',
        message: `[${rule.id}] ${rule.description}: missing routed tracks for differential net ${!pos ? rule.netPos : rule.netNeg}.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
      continue;
    }
    let pairFailed = false;
    const skewMm = round3(Math.abs(pos.totalLengthMm - neg.totalLengthMm));
    if (skewMm > rule.maxSkewMm + 1e-4) {
      pairFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_DIFFPAIR_SKEW',
        message: `[${rule.id}] ${rule.description}: |${rule.netPos}(${pos.totalLengthMm}mm) - ${rule.netNeg}(${neg.totalLengthMm}mm)| = ${skewMm}mm > max ${rule.maxSkewMm}mm.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
    }
    if (rule.minWidthMm !== undefined && (pos.minWidthMm + 1e-4 < rule.minWidthMm || neg.minWidthMm + 1e-4 < rule.minWidthMm)) {
      pairFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_DIFFPAIR_WIDTH',
        message: `[${rule.id}] ${rule.description}: differential trace width (${pos.minWidthMm}mm / ${neg.minWidthMm}mm) below min ${rule.minWidthMm}mm.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
    }
    if (rule.maxWidthMm !== undefined && (pos.maxWidthMm > rule.maxWidthMm + 1e-4 || neg.maxWidthMm > rule.maxWidthMm + 1e-4)) {
      pairFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_DIFFPAIR_WIDTH',
        message: `[${rule.id}] ${rule.description}: differential trace width (${pos.maxWidthMm}mm / ${neg.maxWidthMm}mm) exceeds max ${rule.maxWidthMm}mm.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
    }
    if (rule.maxViaDelta !== undefined && Math.abs(pos.viaCount - neg.viaCount) > rule.maxViaDelta) {
      pairFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_DIFFPAIR_VIA_SKEW',
        message: `[${rule.id}] ${rule.description}: via mismatch |${pos.viaCount} - ${neg.viaCount}| > max ${rule.maxViaDelta}.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
    }
    if (pairFailed) rulesFailed += 1;
  }

  // 4. Component footprint courtyard / pad envelope collisions
  const bodyHits = detectBodyCollisions(deep, spec.bodyCollisionToleranceMm ?? 0.05);
  if (spec.forbidBodyCollisions) {
    rulesChecked += 1;
    if (bodyHits.length > 0) {
      rulesFailed += 1;
      for (const h of bodyHits.slice(0, 5)) {
        findings.push({
          severity: 'error',
          code: 'PCB_LAYOUT_BODY_COLLISION',
          message: `Component footprint overlap between ${h.designatorA} and ${h.designatorB} on layer ${h.layerId} (${h.overlapWidthMm}x${h.overlapHeightMm}mm).`,
          location: `${h.designatorA}/${h.designatorB}`,
        });
      }
    }
  }

  // 5. Silkscreen-over-pad DFM check
  const silkHits = detectSilkscreenOnPads(deep);
  if (spec.forbidSilkscreenOnPad) {
    rulesChecked += 1;
    if (silkHits.length > 0) {
      rulesFailed += 1;
      for (const h of silkHits.slice(0, 5)) {
        findings.push({
          severity: 'error',
          code: 'PCB_DFM_SILKSCREEN_ON_PAD',
          message: `Designator silkscreen "${h.silkDesignator}" overlaps exposed pad ${h.padDesignator}.${h.padNum} (layer ${h.layerId}).`,
          location: `${h.silkDesignator}->${h.padDesignator}.${h.padNum}`,
        });
      }
    }
  }

  // 6. Reference-plane split crossing EMC check (polygon-clipping, v0.11.0)
  for (const rule of spec.refPlaneSplitRules ?? []) {
    rulesChecked += 1;
    const splitHits = detectRefPlaneSplitCrossings(deep.segments, deep.pours, rule);
    if (splitHits.length > 0) {
      rulesFailed += 1;
      for (const h of splitHits.slice(0, 5)) {
        findings.push({
          severity: 'error',
          code: 'PCB_SI_REF_PLANE_SPLIT_CROSSING',
          message: `[${rule.id}] ${rule.description}: net "${h.netName}" crosses reference plane (${h.refNet} L${h.refLayerId}) split by ${h.unreferencedLengthMm}mm at (${h.midXMm}, ${h.midYMm})mm.`,
          location: h.netName,
        });
      }
    }
  }

  // 7. IPC-2141 / Hammerstad-Jensen differential impedance envelope (v0.11.0)
  for (const rule of spec.impedanceRules ?? []) {
    rulesChecked += 1;
    const pos = tracksByNet[rule.netPos];
    const neg = tracksByNet[rule.netNeg];
    if (!pos || !neg) {
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_IMPEDANCE_MISMATCH',
        message: `[${rule.id}] ${rule.description}: missing routed tracks for ${rule.netPos}/${rule.netNeg}.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
      continue;
    }
    const worstMinW = Math.min(pos.minWidthMm, neg.minWidthMm);
    const worstMaxW = Math.max(pos.maxWidthMm, neg.maxWidthMm);
    const effH =
      rule.useBoardStackup && stackup
        ? stackup.outerDielectricHeightMm
        : (rule.dielectricHeightMm ?? stackup?.outerDielectricHeightMm ?? 0.21);
    const effEr =
      rule.useBoardStackup && stackup
        ? stackup.outerDielectricEr
        : (rule.er ?? stackup?.outerDielectricEr ?? 4.6);
    const effT =
      rule.useBoardStackup && stackup
        ? stackup.outerCopperThicknessMm
        : (rule.copperThicknessMm ?? stackup?.outerCopperThicknessMm ?? 0.035);
    const zMinW = computeDiffPairImpedanceOhm({
      widthMm: worstMinW,
      spacingMm: rule.spacingMm,
      dielectricHeightMm: effH,
      er: effEr,
      copperThicknessMm: effT,
      mode: rule.mode,
    });
    const zMaxW = computeDiffPairImpedanceOhm({
      widthMm: worstMaxW,
      spacingMm: rule.spacingMm,
      dielectricHeightMm: effH,
      er: effEr,
      copperThicknessMm: effT,
      mode: rule.mode,
    });
    const lo = rule.targetDiffOhm * (1 - rule.tolerancePct / 100);
    const hi = rule.targetDiffOhm * (1 + rule.tolerancePct / 100);
    const outOfRange = [zMinW, zMaxW].find((z) => z.zDiffOhm < lo - 1e-2 || z.zDiffOhm > hi + 1e-2);
    if (outOfRange) {
      rulesFailed += 1;
      findings.push({
        severity: 'error',
        code: 'PCB_SI_IMPEDANCE_MISMATCH',
        message: `[${rule.id}] ${rule.description}: computed IPC-2141 ${outOfRange.mode} Z_diff=${outOfRange.zDiffOhm}Ω (Z0=${outOfRange.z0Ohm}Ω, widths ${worstMinW}–${worstMaxW}mm) outside ${rule.targetDiffOhm}Ω ±${rule.tolerancePct}% [${round3(lo)}, ${round3(hi)}]Ω.`,
        location: `${rule.netPos}/${rule.netNeg}`,
      });
    }
  }

  // 8. Acute-angle acid-trap check (rbush, v0.11.0)
  if (spec.maxAcuteAngleTraps !== undefined) {
    rulesChecked += 1;
    const traps = detectAcuteAngleTraps(deep.segments, 45);
    if (traps.length > spec.maxAcuteAngleTraps) {
      rulesFailed += 1;
      for (const t of traps.slice(0, 5)) {
        findings.push({
          severity: 'error',
          code: 'PCB_DFM_ACUTE_ACID_TRAP',
          message: `Acute copper junction (${t.angleDeg} deg < 45 deg) on net "${t.netName}" L${t.layerId} at (${t.vertexXMm}, ${t.vertexYMm})mm.`,
          location: t.netName,
        });
      }
    }
  }

  return {
    rulesChecked,
    rulesFailed,
    findings,
    bodyCollisionCount: bodyHits.length,
    silkOnPadCount: silkHits.length,
    pourCount: deep.pours.length,
    arcCount: deep.arcs.length,
  };
}
