import { execFile } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  normalizeConvertedEpcb2,
  normalizeConvertedEsch2,
  type KicadEpcb2NormalizationResult,
  type KicadEsch2NormalizationResult,
} from '../core/kicad-bridge.js';
import type { EdaDriverPort } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { auditProject, type AuditSummaryRecord } from './project-auditor.js';

const execFileAsync = promisify(execFile);

export interface KicadImportOptions {
  kicadDir: string;
  outDir: string;
  projectName?: string;
  converterScriptPath?: string;
  normalizeSchema?: boolean;
  runAudit?: boolean;
  driver?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface KicadImportResult {
  ok: boolean;
  kicadDir: string;
  eprj3Dir: string;
  eprj3Path: string;
  converterScriptPath: string;
  esch2Count: number;
  epcb2Count: number;
  formatErrorsBefore: number;
  formatErrorsAfter: number;
  normalization: KicadEpcb2NormalizationResult | null;
  schNormalization?: KicadEsch2NormalizationResult | null;
  auditSummary?: AuditSummaryRecord | null;
}

async function resolveConverterScript(explicitPath?: string): Promise<string> {
  const candidates = [
    explicitPath,
    process.env.KICAD_TO_EPRJ3_SCRIPT,
    '/tmp/kicad-to-easyeda-eprj3/scripts/convert-kicad.js',
  ].filter((x): x is string => Boolean(x));

  for (const c of candidates) {
    const abs = path.resolve(c);
    try {
      await access(abs);
      return abs;
    } catch {
      // try next
    }
  }
  throw new Error(
    'Official easyeda/kicad-to-easyeda-eprj3 converter script not found. Pass --converter <path/to/convert-kicad.js> or set KICAD_TO_EPRJ3_SCRIPT.',
  );
}

async function countFormatErrors(driver: EdaDriverPort, files: string[]): Promise<number> {
  let total = 0;
  for (const f of files) {
    const res = await driver.formatValidate(f);
    if (res.ok && res.value) {
      total += res.value.summary?.error ?? 0;
    }
  }
  return total;
}

/**
 * Bridges official `easyeda/kicad-to-easyeda-eprj3` conversion with EDA-Bench's
 * L1 schema normalizer and optional 5-layer hardware audit (`eda-bench import-kicad`).
 */
export async function importKicadProject(opts: KicadImportOptions): Promise<KicadImportResult> {
  const kicadDir = path.resolve(opts.kicadDir);
  const outDir = path.resolve(opts.outDir);
  const eprj3Dir = path.join(outDir, 'eprj3');
  const projectName = opts.projectName ?? path.basename(kicadDir).replace(/[^a-zA-Z0-9_-]/g, '_');
  const converterScriptPath = await resolveConverterScript(opts.converterScriptPath);

  await mkdir(eprj3Dir, { recursive: true });
  await execFileAsync(
    process.execPath,
    [converterScriptPath, 'convert', kicadDir, eprj3Dir, '--project-name', projectName],
    { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
  );

  const eprj3Path = path.join(eprj3Dir, `${projectName}.eprj3`);
  const discovered = await discoverEprj3Files(eprj3Path);
  const allFormatFiles = [...discovered.esch2Files, ...discovered.epcb2Files];

  let driver = opts.driver;
  if (!driver) {
    const det = await detectCli();
    if (det.ok) driver = new LcedaCliDriver(det.executable);
  }

  const formatErrorsBefore = driver ? await countFormatErrors(driver, allFormatFiles) : -1;

  let normalization: KicadEpcb2NormalizationResult | null = null;
  let schNormalization: KicadEsch2NormalizationResult | null = null;
  if (opts.normalizeSchema !== false && discovered.epcb2Files.length > 0) {
    let agg: KicadEpcb2NormalizationResult = {
      normalizedText: '',
      footprintCanvasPatched: 0,
      illegalFootprintPartsRemoved: 0,
      ruleRecordsPatched: 0,
      arcRecordsPatched: 0,
      dimensionStubsRemoved: 0,
      totalPatches: 0,
    };
    for (const epcb of discovered.epcb2Files) {
      const raw = await readFile(epcb, 'utf8');
      const res = normalizeConvertedEpcb2(raw);
      if (res.totalPatches > 0) {
        await writeFile(epcb, res.normalizedText, 'utf8');
      }
      agg.footprintCanvasPatched += res.footprintCanvasPatched;
      agg.illegalFootprintPartsRemoved += res.illegalFootprintPartsRemoved;
      agg.ruleRecordsPatched += res.ruleRecordsPatched;
      agg.arcRecordsPatched += res.arcRecordsPatched;
      agg.dimensionStubsRemoved += res.dimensionStubsRemoved;
      agg.totalPatches += res.totalPatches;
    }
    normalization = agg;
  }
  if (opts.normalizeSchema !== false && discovered.esch2Files.length > 0) {
    let schAgg: KicadEsch2NormalizationResult = {
      normalizedText: '',
      missingWireGroupsSynthesized: 0,
      degenerateRectsRemoved: 0,
      totalPatches: 0,
    };
    for (const esch of discovered.esch2Files) {
      const raw = await readFile(esch, 'utf8');
      const res = normalizeConvertedEsch2(raw);
      if (res.totalPatches > 0) {
        await writeFile(esch, res.normalizedText, 'utf8');
      }
      schAgg.missingWireGroupsSynthesized += res.missingWireGroupsSynthesized;
      schAgg.degenerateRectsRemoved += res.degenerateRectsRemoved;
      schAgg.totalPatches += res.totalPatches;
    }
    schNormalization = schAgg;
  }

  const formatErrorsAfter = driver ? await countFormatErrors(driver, allFormatFiles) : -1;

  let auditSummary: AuditSummaryRecord | null | undefined;
  if (opts.runAudit) {
    const auditOut = path.join(outDir, 'audit');
    const auditRes = await auditProject({
      projectPath: eprj3Path,
      outDir: auditOut,
      includePcb: discovered.epcb2Files.length > 0,
      driver: opts.driver,
      cliVersionOverride: opts.cliVersionOverride,
    });
    auditSummary = auditRes.summary;
  }

  const result: KicadImportResult = {
    ok: formatErrorsAfter <= 0 || formatErrorsAfter < formatErrorsBefore,
    kicadDir,
    eprj3Dir,
    eprj3Path,
    converterScriptPath,
    esch2Count: discovered.esch2Files.length,
    epcb2Count: discovered.epcb2Files.length,
    formatErrorsBefore,
    formatErrorsAfter,
    normalization,
    schNormalization,
    auditSummary,
  };
  await writeFile(path.join(outDir, 'kicad-import-report.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}
