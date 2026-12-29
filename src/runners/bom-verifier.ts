import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  summarizeNativeLibraryCoverage,
  type NativeLibraryCoverageSummary,
} from '../core/jlc-native-lib.js';
import {
  evaluateLcscPartTruth,
  normalizeLcscCode,
  normalizePackageFamily,
  type LcscTruthResult,
} from '../core/lcsc-truth.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { LcscCatalogPart, LcscCatalogPort } from '../core/sim-types.js';
import type { EdaDriverPort } from '../core/types.js';
import { createSandboxCopy, discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { DualSourceLcscCatalogClient } from '../drivers/jlc-native-lib.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { buildHeadlessProbeJs, type HeadlessProbeResult } from '../judge/headless-probe.js';

export interface VerifyBomOptions {
  projectPath: string;
  offline?: boolean;
  /** Query JLCEDA Pro native `eda.lib_Device` official system library alongside mirror (default: true) */
  useNativeLib?: boolean;
  /** Query ONLY native `eda.lib_Device` official system library without 3rd-party mirror HTTP calls */
  nativeOnly?: boolean;
  cachePath?: string;
  outDir?: string;
  driver?: EdaDriverPort;
  catalogClient?: LcscCatalogPort;
}

export interface VerifyBomOutput {
  projectName: string;
  sourceProjectPath: string;
  onlineQueried: boolean;
  warnings: string[];
  truth: LcscTruthResult;
  nativeCoverage: NativeLibraryCoverageSummary;
  basicAlternatives: Array<{
    designator: string;
    currentCode: string;
    suggestedCode: string;
    suggestedMfr: string;
    suggestedPackage: string;
    suggestedStock: number;
    suggestedPriceUsd: number | null;
  }>;
  reportJsonPath?: string;
  reportMdPath?: string;
}

/**
 * Exports real `.enet` netlist from any `.eprj3` project via isolated sandbox and verifies
 * every LCSC component against live/cached JLCPCB catalog truth + Basic library cost-down alternatives.
 */
async function resolveEprj3File(inputPath: string): Promise<string> {
  const abs = path.resolve(inputPath);
  const st = await stat(abs);
  if (st.isFile()) return abs;
  if (st.isDirectory()) {
    const found = (await readdir(abs)).find((e) => e.endsWith('.eprj3'));
    if (found) return path.join(abs, found);
  }
  throw new Error(`No .eprj3 project file found at: ${abs}`);
}

export async function verifyProjectBomWithLcsc(opts: VerifyBomOptions): Promise<VerifyBomOutput> {
  const eprj3File = await resolveEprj3File(opts.projectPath);
  const discovered = await discoverEprj3Files(eprj3File);
  const projectName = path.basename(discovered.eprj3Path, '.eprj3');
  let activeDriver = opts.driver;
  if (!activeDriver) {
    const det = await detectCli();
    if (!det.ok) {
      throw new Error(`JLCEDA Pro CLI unavailable: ${det.warnings.join('; ') || 'not detected'}`);
    }
    activeDriver = new LcedaCliDriver(det.executable);
  }

  const eprj3Filename = path.basename(discovered.eprj3Path);
  const sandbox = await createSandboxCopy(discovered.projectDir, eprj3Filename, `verify-bom-${projectName}-${Date.now()}`);
  const useNative = opts.useNativeLib !== false && !opts.offline;
  let netlistText: string | null = null;
  let lookup: { parts: Record<string, LcscCatalogPart | null>; onlineQueried: boolean; warnings: string[] } | null = null;
  let client: LcscCatalogPort;

  try {
    await activeDriver.withHeadlessSession(sandbox.eprj3Path, async (sid) => {
      const res = await activeDriver!.invokeCode<HeadlessProbeResult>(sid, buildHeadlessProbeJs(false), {}, 45000);
      if (!res.ok || !res.value?.netlistText) {
        throw new Error(`Failed to export .enet netlist: ${res.error?.message ?? 'empty netlist'}`);
      }
      netlistText = res.value.netlistText;
      const nl = parseJlcNetlist(netlistText);
      const codes = [...nl.componentsByDesignator.values()]
        .map((c) => normalizeLcscCode(c.supplierPart))
        .filter((c): c is string => Boolean(c));

      client =
        opts.catalogClient ??
        (useNative
          ? new DualSourceLcscCatalogClient({
              driver: activeDriver,
              cachePath: opts.cachePath,
              nativeOnly: opts.nativeOnly === true,
              reuseSessionId: sid,
            })
          : new LcscCatalogClient({ cachePath: opts.cachePath }));
      lookup = await client.lookupParts(codes, { offline: opts.offline });
    });
  } finally {
    await sandbox.cleanup();
  }

  if (!netlistText || !lookup) {
    throw new Error('Failed to export netlist or lookup BOM catalog.');
  }
  const netlist = parseJlcNetlist(netlistText);
  const resolvedLookup = lookup as { parts: Record<string, LcscCatalogPart | null>; onlineQueried: boolean; warnings: string[] };
  const truth = evaluateLcscPartTruth(netlist, resolvedLookup.parts);
  const nativeCoverage = summarizeNativeLibraryCoverage(truth.rows);

  const basicAlternatives: VerifyBomOutput['basicAlternatives'] = [];
  const activeClient = client!;
  if (!opts.offline && activeClient.findBasicAlternative) {
    const extendedPassives = truth.rows.filter(
      (r) => r.status === 'VERIFIED' && r.isBasic === false && /^(R|C|LED)\d+/i.test(r.designator),
    );
    for (const row of extendedPassives.slice(0, 6)) {
      const comp = netlist.componentsByDesignator.get(row.designator);
      if (!comp) continue;
      const pkg = normalizePackageFamily(row.catalogPackage ?? comp.footprintName) ?? undefined;
      const q = `${comp.value || comp.comment || ''}`.trim();
      if (!q) continue;
      const alt: LcscCatalogPart | null = await activeClient.findBasicAlternative(q, pkg);
      if (alt && alt.lcscCode !== row.lcscCode) {
        basicAlternatives.push({
          designator: row.designator,
          currentCode: row.lcscCode,
          suggestedCode: alt.lcscCode,
          suggestedMfr: alt.mfr,
          suggestedPackage: alt.packageName,
          suggestedStock: alt.stock,
          suggestedPriceUsd: alt.unitPriceUsd,
        });
      }
    }
  }

  let reportJsonPath: string | undefined;
  let reportMdPath: string | undefined;
  if (opts.outDir) {
    await mkdir(opts.outDir, { recursive: true });
    reportJsonPath = path.join(opts.outDir, 'lcsc-bom-truth.json');
    reportMdPath = path.join(opts.outDir, 'lcsc-bom-truth.md');
    const mdLines = [
      `# LCSC & JLCEDA Native Library BOM Truth Report · ${projectName}`,
      '',
      `- **Status**: ${truth.passed ? 'PASS' : 'FAIL'}`,
      `- **Summary**: ${truth.summary}`,
      `- **Native JLCEDA Library Coverage**: ${nativeCoverage.nativeVerifiedCount}/${nativeCoverage.totalWithLcsc} native verified (dual-source=${nativeCoverage.dualSourceCount}), 3D Model=${nativeCoverage.with3dModelCount}/${nativeCoverage.totalWithLcsc} (${nativeCoverage.model3dCoveragePct}%), Datasheets=${nativeCoverage.withDatasheetCount}`,
      `- **Estimated Unit BOM Cost**: $${truth.estimatedUnitBomUsd}`,
      '',
      '| Ref | LCSC | Footprint | Catalog Pkg | Tier | Stock | Unit USD | 3D Model | Source | Status |',
      '|---|---|---|---|---|---:|---:|---|---|---|',
      ...truth.rows.map(
        (r) =>
          `| ${r.designator} | ${r.datasheetUrl ? `[${r.lcscCode}](${r.datasheetUrl})` : r.lcscCode} | ${r.footprint} | ${r.catalogPackage ?? '—'} | ${r.isBasic === true ? 'Basic' : r.isBasic === false ? 'Extended' : '—'} | ${r.stock ?? '—'} | ${r.unitPriceUsd !== null && r.unitPriceUsd !== undefined ? `$${r.unitPriceUsd}` : '—'} | ${r.model3DName || (r.model3DUuid ? 'Yes' : '—')} | ${r.source ?? '—'} | ${r.status} |`,
      ),
    ];
    await writeFile(reportMdPath, `${mdLines.join('\n')}\n`, 'utf8');
  }

  const out: VerifyBomOutput = {
    projectName,
    sourceProjectPath: discovered.eprj3Path,
    onlineQueried: resolvedLookup.onlineQueried,
    warnings: resolvedLookup.warnings,
    truth,
    nativeCoverage,
    basicAlternatives,
    reportJsonPath,
    reportMdPath,
  };
  if (reportJsonPath) {
    await writeFile(reportJsonPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  }
  return out;
}
