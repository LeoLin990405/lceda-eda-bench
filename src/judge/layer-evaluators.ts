import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodePickAndPlaceText, evaluateDfmManufacturability } from '../core/dfm-parser.js';
import type { ParsedNetlist } from '../core/netlist-parser.js';
import { evaluatePcbDrc, evaluatePcbSyncAndFab } from '../core/pcb-evaluator.js';
import { evaluatePcbLayoutQuality, parseEpcb2Geometry } from '../core/pcb-layout-quality.js';
import { parseEpcb2StackupSummary } from '../core/pcb-stackup.js';
import { evaluatePhysicsSimulation } from '../core/spice-sim.js';
import type { JudgeReport, LayerResult, PcbAssertions, PhysicsSimSpec, TaskSpec, Verdict } from '../core/types.js';
import { readZipEntries } from '../core/zip-reader.js';
import type { HeadlessProbeResult } from './headless-probe.js';

export function evaluateL2Layout(
  probe: HeadlessProbeResult,
  task: TaskSpec | undefined,
  durationMs: number,
): LayerResult {
  const overlapCount = Array.isArray(probe.overlaps?.overlaps) ? probe.overlaps.overlaps.length : 0;
  const maxOverlaps = task?.assertions.maxComponentOverlaps ?? 0;
  const persistOk = probe.persisted?.ok === true;
  const consistentTimeout = probe.consistent?.timeout === true;
  const consistentOk = probe.consistent?.ok === true && !consistentTimeout;
  const overlapsError = probe.exportErrors?.overlaps;
  const findings: LayerResult['findings'] = [];

  if (!persistOk) {
    findings.push({
      severity: 'error',
      code: 'PERSIST_NOT_READY',
      message: `waitForPersistReady failed: ${JSON.stringify(probe.persisted)}`,
    });
  }
  if (consistentTimeout) {
    findings.push({
      severity: 'error',
      code: 'CANVAS_CONSISTENCY_TIMEOUT',
      message: 'waitForAllDocsConsistent timed out.',
    });
  } else if (!consistentOk) {
    findings.push({
      severity: 'error',
      code: 'CANVAS_NOT_CONSISTENT',
      message: `waitForAllDocsConsistent failed: ${JSON.stringify(probe.consistent)}`,
    });
  }
  if (overlapsError) {
    findings.push({
      severity: 'error',
      code: 'INFRA_PROBE_OVERLAPS_FAILED',
      message: `checkComponentOverlaps bridge call failed: ${overlapsError}`,
    });
  }
  if (overlapCount > maxOverlaps) {
    findings.push({
      severity: 'error',
      code: 'COMPONENT_OVERLAP',
      message: `Detected ${overlapCount} overlapping component pair(s) (max allowed: ${maxOverlaps}).`,
    });
  }

  const infraError = !persistOk || !consistentOk || Boolean(overlapsError);
  const verdict: Verdict = infraError
    ? 'ERROR'
    : overlapCount > maxOverlaps
      ? 'FAIL'
      : 'PASS';

  const sheetCount = probe.overlaps?.sheetCount ?? 1;
  return {
    layer: 'L2_CONSISTENCY_LAYOUT',
    verdict,
    summary:
      verdict === 'PASS'
        ? `Persist & canvas consistent${sheetCount > 1 ? ` across ${sheetCount} sheets` : ''}; ${probe.overlaps?.checkedCount ?? 0} components checked, 0 overlaps.`
        : verdict === 'ERROR'
          ? `L2 infra error (persistOk=${persistOk}, consistentOk=${consistentOk}${overlapsError ? `, overlapsError=${overlapsError}` : ''}).`
          : `L2 failed (${overlapCount} overlaps across ${sheetCount} sheet(s), persistOk=${persistOk}, consistentOk=${consistentOk}).`,
    durationMs,
    metrics: {
      sheetCount,
      checkedComponents: probe.overlaps?.checkedCount ?? 0,
      overlapCount,
      persistOk,
      consistentOk,
    },
    findings,
  };
}

export function evaluateL3Drc(
  probe: HeadlessProbeResult,
  task: TaskSpec | undefined,
  pcbSpec?: PcbAssertions,
): LayerResult {
  const allowedWarns = new Set(
    (task?.assertions.allowedDrcWarnRules ?? ['ATTRMATCHCODE']).map((r) => r.toUpperCase()),
  );
  const findings: LayerResult['findings'] = [];
  let drcFatalOrError = 0;
  let drcDisallowedWarn = 0;
  let drcAllowedWarn = 0;
  let infraError = false;

  const schDrcError = probe.exportErrors?.schDrc;
  if (schDrcError) {
    infraError = true;
    findings.push({
      severity: 'error',
      code: 'INFRA_PROBE_SCH_DRC_FAILED',
      message: `Schematic DRC bridge probe failed: ${schDrcError}`,
    });
  } else {
    for (const v of probe.drcViolations ?? []) {
      const type = (v.type ?? 'error').toLowerCase();
      const rule = (v.rule ?? 'UNKNOWN').toUpperCase();
      const targets = (v.primitives ?? []).map((x) => x.name || x.primitiveId).filter(Boolean).join(', ');
      if (type === 'fatalerror' || type === 'error') {
        drcFatalOrError++;
        findings.push({
          severity: 'error',
          code: `DRC_${rule}`,
          message: `${v.message ?? rule}${targets ? ` [${targets}]` : ''}`,
          location: targets || undefined,
        });
      } else if (allowedWarns.has(rule)) {
        drcAllowedWarn++;
        findings.push({
          severity: 'info',
          code: `DRC_ALLOWED_${rule}`,
          message: `Allowed benign warning ${rule}${targets ? ` [${targets}]` : ''}`,
        });
      } else {
        drcDisallowedWarn++;
        findings.push({
          severity: 'error',
          code: `DRC_WARN_${rule}`,
          message: `Disallowed DRC warning ${rule}${targets ? ` [${targets}]` : ''}`,
          location: targets || undefined,
        });
      }
    }
  }

  let pcbFailed = false;
  let pcbDrcErrorCount = 0;
  let pcbRatlineCount = 0;
  if (pcbSpec) {
    const pcbProbeError = probe.exportErrors?.pcb;
    if (pcbProbeError) {
      infraError = true;
      findings.push({
        severity: 'error',
        code: 'INFRA_PROBE_PCB_FAILED',
        message: `PCB document bridge probe failed: ${pcbProbeError}`,
      });
    } else if (!probe.pcb) {
      pcbFailed = true;
      findings.push({
        severity: 'error',
        code: 'PCB_DOCUMENT_MISSING',
        message: 'PCB verification requested but no PCB document could be probed.',
      });
    } else {
      const pcbRes = evaluatePcbDrc(probe.pcb, pcbSpec);
      pcbDrcErrorCount = pcbRes.pcbDrcErrorCount;
      pcbRatlineCount = pcbRes.ratlineCount;
      findings.push(...pcbRes.findings);
      if (pcbRes.infraError || pcbRes.verdict === 'ERROR') infraError = true;
      else if (!pcbRes.passed) pcbFailed = true;
    }
  }

  const verdict: Verdict = infraError
    ? 'ERROR'
    : drcFatalOrError > 0 || drcDisallowedWarn > 0 || pcbFailed
      ? 'FAIL'
      : 'PASS';
  return {
    layer: 'L3_DRC',
    verdict,
    summary:
      verdict === 'PASS'
        ? pcbSpec
          ? `0 SCH DRC errors, 0 PCB DRC errors, 0 unrouted ratlines (${drcAllowedWarn} allowed notice).`
          : `0 electrical DRC errors, 0 disallowed warnings (${drcAllowedWarn} allowed notice).`
        : verdict === 'ERROR'
          ? `DRC probe infrastructure error (${findings.filter((f) => f.code.startsWith('INFRA_')).map((f) => f.code).join(', ')}).`
          : pcbFailed
            ? `DRC failed: SCH=${drcFatalOrError}, PCB=${pcbDrcErrorCount} error(s), ratlines=${pcbRatlineCount}.`
            : `DRC failed: ${drcFatalOrError} error(s), ${drcDisallowedWarn} disallowed warning(s).`,
    durationMs: 0,
    metrics: {
      drcFatalOrError,
      drcDisallowedWarn,
      drcAllowedWarn,
      drcTotal: (probe.drcViolations ?? []).length,
      ...(pcbSpec ? { pcbDrcErrorCount, pcbRatlineCount } : {}),
    },
    findings,
  };
}

export function mergePcbSyncAndFabIntoL4(
  l4: LayerResult,
  probe: HeadlessProbeResult,
  schematicDesignators: string[],
  pcbSpec: PcbAssertions,
  epcb2Text?: string,
): LayerResult {
  const pcbProbeError = probe.exportErrors?.pcb;
  if (pcbProbeError) {
    return {
      ...l4,
      verdict: 'ERROR',
      summary: `${l4.summary} | PCB probe infrastructure error: ${pcbProbeError}`,
      findings: [
        ...l4.findings,
        {
          severity: 'error',
          code: 'INFRA_PROBE_PCB_FAILED',
          message: `PCB document bridge probe failed: ${pcbProbeError}`,
        },
      ],
    };
  }
  if (!probe.pcb) {
    return {
      ...l4,
      verdict: l4.verdict === 'ERROR' ? 'ERROR' : 'FAIL',
      summary: `${l4.summary} | PCB sync/fab failed: PCB document missing.`,
      findings: [
        ...l4.findings,
        { severity: 'error', code: 'PCB_SYNC_DOCUMENT_MISSING', message: 'No PCB document available for sync/fab check.' },
      ],
    };
  }
  const syncRes = evaluatePcbSyncAndFab(probe.pcb, schematicDesignators, pcbSpec);
  const runDeepDfm = pcbSpec.dfm?.enabled !== false && Boolean(probe.pcb.gerberBase64 || probe.pcb.pickAndPlaceBase64 || probe.pcb.pickAndPlaceCsv);
  const dfmRes = runDeepDfm
    ? evaluateDfmManufacturability(
        probe.pcb.gerberBase64 ? Buffer.from(probe.pcb.gerberBase64, 'base64') : null,
        probe.pcb.pickAndPlaceBase64
          ? Buffer.from(probe.pcb.pickAndPlaceBase64, 'base64')
          : probe.pcb.pickAndPlaceCsv
            ? Buffer.from(probe.pcb.pickAndPlaceCsv, 'utf8')
            : null,
        pcbSpec.dfm,
      )
    : null;
  const stackupSummary = epcb2Text
    ? parseEpcb2StackupSummary(epcb2Text, probe.pcb.stackup)
    : null;
  const piRes = epcb2Text
    ? evaluatePcbLayoutQuality(parseEpcb2Geometry(epcb2Text), pcbSpec.layoutQuality, stackupSummary)
    : null;

  const dfmPassed = dfmRes ? dfmRes.passed : true;
  const piPassed = piRes ? piRes.passed : true;
  const hasInfraError = l4.verdict === 'ERROR' || syncRes.infraError || syncRes.verdict === 'ERROR';
  const allPassed = syncRes.passed && dfmPassed && piPassed;
  const verdict: Verdict = hasInfraError
    ? 'ERROR'
    : l4.verdict === 'FAIL' || !allPassed
      ? 'FAIL'
      : l4.verdict === 'INCONCLUSIVE'
        ? 'INCONCLUSIVE'
        : 'PASS';
  const dfmTag = dfmRes?.gerber?.outline
    ? `, DFM=${dfmRes.gerber.outline.widthMm}x${dfmRes.gerber.outline.heightMm}mm, drills=${dfmRes.gerber.totalHoles} (min=${dfmRes.gerber.minDrillMm ?? 0}mm), PnP=${dfmRes.pickAndPlace?.rows.length ?? 0}`
    : '';
  const piTag = piRes ? ` | ${piRes.summary}` : '';
  return {
    ...l4,
    verdict,
    summary: hasInfraError
      ? `${l4.summary} | PCB sync/fab probe infrastructure error (${syncRes.findings.filter((f) => f.code.startsWith('INFRA_')).map((f) => f.code).join(', ') || 'ERROR'}).${piTag}`
      : allPassed
        ? `${l4.summary} | PCB sync & DFM OK (${probe.pcb.componentDesignators.length} footprints, Gerber=${probe.pcb.gerberBytes}B, PnP=${probe.pcb.pickAndPlaceBytes}B${dfmTag}).${piTag}`
        : `${l4.summary} | PCB sync/DFM/PI failed (missing=${syncRes.missingOnPcb.length}, extra=${syncRes.extraOnPcb.length}, gerberOk=${syncRes.gerberOk}, pnpOk=${syncRes.pickAndPlaceOk}, dfmOk=${dfmPassed}, piOk=${piPassed}).${piTag}`,
    metrics: {
      ...l4.metrics,
      pcbFootprintCount: probe.pcb.componentDesignators.length,
      pcbMissingFootprints: syncRes.missingOnPcb.length,
      pcbExtraFootprints: syncRes.extraOnPcb.length,
      pcbGerberBytes: probe.pcb.gerberBytes,
      pcbPickAndPlaceBytes: probe.pcb.pickAndPlaceBytes,
      ...(dfmRes
        ? {
            dfmPassed: dfmRes.passed,
            dfmBoardWidthMm: dfmRes.gerber?.outline?.widthMm ?? 0,
            dfmBoardHeightMm: dfmRes.gerber?.outline?.heightMm ?? 0,
            dfmMinDrillMm: dfmRes.gerber?.minDrillMm ?? 0,
            dfmTotalHoles: dfmRes.gerber?.totalHoles ?? 0,
            dfmPnpCount: dfmRes.pickAndPlace?.rows.length ?? 0,
            dfmPromo100x100: dfmRes.qualifiesJlcPromo100x100,
          }
        : {}),
      ...(piRes ? piRes.metrics : {}),
      ...(stackupSummary
        ? {
            pcbCopperLayers: stackupSummary.copperLayerCount,
            pcbTotalThicknessMm: stackupSummary.totalThicknessMm,
            pcbOuterDielectricMm: stackupSummary.outerDielectricHeightMm,
            pcbOuterEr: stackupSummary.outerDielectricEr,
          }
        : {}),
    },
    findings: [...l4.findings, ...syncRes.findings, ...(dfmRes?.findings ?? []), ...(piRes?.findings ?? [])],
  };
}

export function mergePhysicsSimIntoL4(
  l4: LayerResult,
  netlist: ParsedNetlist,
  simSpec: PhysicsSimSpec,
): { layer: LayerResult; spiceCirText: string } {
  const sim = evaluatePhysicsSimulation(netlist, simSpec);
  const verdict: Verdict =
    l4.verdict === 'ERROR'
      ? 'ERROR'
      : l4.verdict === 'FAIL' || !sim.passed
        ? 'FAIL'
        : l4.verdict === 'INCONCLUSIVE'
          ? 'INCONCLUSIVE'
          : 'PASS';
  const summaryNote = sim.measurements.map((m) => m.detail).join('; ');
  const simMetrics: Record<string, number | string | boolean | null> = {
    simPassed: sim.passed,
    simChecks: sim.measurements.length,
  };
  for (const m of sim.measurements) {
    simMetrics[`sim_${m.id}`] = m.actual;
  }
  return {
    spiceCirText: sim.spiceCirText,
    layer: {
      ...l4,
      verdict,
      summary: sim.passed
        ? `${l4.summary} | L4-SIM Physics OK (${summaryNote || 'converged'}).`
        : `${l4.summary} | L4-SIM Physics FAILED (${sim.findings.length} violation(s): ${summaryNote}).`,
      metrics: { ...l4.metrics, ...simMetrics },
      findings: [...l4.findings, ...sim.findings],
    },
  };
}

export async function archiveProbeArtifacts(
  probe: HeadlessProbeResult,
  artDir: string,
  artifacts: JudgeReport['artifacts'],
): Promise<void> {
  await mkdir(artDir, { recursive: true });
  if (probe.netlistText) {
    artifacts.netlistPath = path.join(artDir, 'netlist.enet');
    await writeFile(artifacts.netlistPath, probe.netlistText, 'utf8');
  }
  if (probe.bomCsvText) {
    artifacts.bomPath = path.join(artDir, 'bom.csv');
    await writeFile(artifacts.bomPath, probe.bomCsvText, 'utf8');
  }
  if (probe.pngBase64) {
    artifacts.schematicPngPath = path.join(artDir, 'schematic.png');
    const rawBuf = Buffer.from(probe.pngBase64, 'base64');
    // Multi-sheet JLCEDA schematics export a ZIP containing per-sheet PNGs (PK\x03\x04)
    if (rawBuf.length >= 4 && rawBuf[0] === 0x50 && rawBuf[1] === 0x4b && rawBuf[2] === 0x03 && rawBuf[3] === 0x04) {
      const entries = readZipEntries(rawBuf);
      const pngEntries = [...entries.entries()]
        .filter(([name]) => name.toLowerCase().endsWith('.png'))
        .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
      if (pngEntries[0]) {
        await writeFile(artifacts.schematicPngPath, pngEntries[0][1].data);
      } else {
        await writeFile(artifacts.schematicPngPath, rawBuf);
      }
    } else {
      await writeFile(artifacts.schematicPngPath, rawBuf);
    }
  }
  if (probe.pcb?.gerberBase64) {
    artifacts.gerberPath = path.join(artDir, 'gerber.zip');
    await writeFile(artifacts.gerberPath, Buffer.from(probe.pcb.gerberBase64, 'base64'));
  }
  if (probe.pcb?.stackup) {
    await writeFile(path.join(artDir, 'stackup.json'), JSON.stringify(probe.pcb.stackup, null, 2), 'utf8');
  }
  if (probe.pcb?.pickAndPlaceBase64 || probe.pcb?.pickAndPlaceCsv) {
    artifacts.pickAndPlacePath = path.join(artDir, 'pick-and-place.csv');
    const pnpOut = probe.pcb.pickAndPlaceBase64
      ? decodePickAndPlaceText(Buffer.from(probe.pcb.pickAndPlaceBase64, 'base64')).text
      : (probe.pcb.pickAndPlaceCsv ?? '');
    await writeFile(artifacts.pickAndPlacePath, pnpOut, 'utf8');
  }
}
