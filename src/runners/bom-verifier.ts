import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';
import { detectCli, LcedaCliDriver } from '../drivers/lceda-cli.js';
import { buildHeadlessProbeJs, type HeadlessProbeResult } from '../judge/headless-probe.js';

export interface VerifyBomOptions {
  projectPath: string;
  offline?: boolean;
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
  let netlistText: string | null = null;
  try {
    netlistText = await activeDriver.withHeadlessSession(sandbox.eprj3Path, async (sid) => {
      const res = await activeDriver!.invokeCode<HeadlessProbeResult>(sid, buildHeadlessProbeJs(false), {}, 45000);
      if (!res.ok || !res.value?.netlistText) {
        throw new Error(`Failed to export .enet netlist: ${res.error?.message ?? 'empty netlist'}`);
      }
      return res.value.netlistText;
    });
  } finally {
    await sandbox.cleanup();
  }

  const netlist = parseJlcNetlist(netlistText);
  const codes = [...netlist.componentsByDesignator.values()]
    .map((c) => normalizeLcscCode(c.supplierPart))
    .filter((c): c is string => Boolean(c));

  const client =
    opts.catalogClient ??
    new LcscCatalogClient({
      cachePath: opts.cachePath,
    });
  const lookup = await client.lookupParts(codes, { offline: opts.offline });
  const truth = evaluateLcscPartTruth(netlist, lookup.parts);

  const basicAlternatives: VerifyBomOutput['basicAlternatives'] = [];
  if (!opts.offline && client.findBasicAlternative) {
    const extendedPassives = truth.rows.filter(
      (r) => r.status === 'VERIFIED' && r.isBasic === false && /^(R|C|LED)\d+/i.test(r.designator),
    );
    for (const row of extendedPassives.slice(0, 6)) {
      const comp = netlist.componentsByDesignator.get(row.designator);
      if (!comp) continue;
      const pkg = normalizePackageFamily(row.catalogPackage ?? comp.footprintName) ?? undefined;
      const q = `${comp.value || comp.comment || ''}`.trim();
      if (!q) continue;
      const alt: LcscCatalogPart | null = await client.findBasicAlternative(q, pkg);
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
      `# LCSC Catalog BOM Truth Report · ${projectName}`,
      '',
      `- **Status**: ${truth.passed ? 'PASS' : 'FAIL'}`,
      `- **Summary**: ${truth.summary}`,
      `- **Estimated Unit BOM Cost**: $${truth.estimatedUnitBomUsd}`,
      '',
      '| Ref | LCSC | Footprint | Catalog Pkg | Tier | Stock | Unit USD | Status |',
      '|---|---|---|---|---|---:|---:|---|',
      ...truth.rows.map(
        (r) =>
          `| ${r.designator} | ${r.lcscCode} | ${r.footprint} | ${r.catalogPackage ?? '—'} | ${r.isBasic === true ? 'Basic' : r.isBasic === false ? 'Extended' : '—'} | ${r.stock ?? '—'} | ${r.unitPriceUsd !== null && r.unitPriceUsd !== undefined ? `$${r.unitPriceUsd}` : '—'} | ${r.status} |`,
      ),
    ];
    await writeFile(reportMdPath, `${mdLines.join('\n')}\n`, 'utf8');
  }

  const out: VerifyBomOutput = {
    projectName,
    sourceProjectPath: discovered.eprj3Path,
    onlineQueried: lookup.onlineQueried,
    warnings: lookup.warnings,
    truth,
    basicAlternatives,
    reportJsonPath,
    reportMdPath,
  };
  if (reportJsonPath) {
    await writeFile(reportJsonPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  }
  return out;
}
