import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  computeGerberDiffSummary,
  extractGerberScene,
  type GerberDiffSummary,
  type GerberScene,
} from '../core/gerber-primitives.js';
import { computeHardwareDiff, type HardwareDiffReport } from '../core/hardware-diff.js';
import { parseJlcNetlist, type ParsedNetlist } from '../core/netlist-parser.js';
import { parseEpcb2Geometry, type ParsedPcbGeometry } from '../core/pcb-layout-quality.js';
import type { EdaDriverPort } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import { renderHardwareDiffHtml, renderHardwareDiffMarkdown } from '../report/diff-report.js';
import { auditProject, type AuditProjectResult } from './project-auditor.js';

export interface DiffJudgeOptions {
  baseProjectPath: string;
  headProjectPath: string;
  outDir: string;
  baseLabel?: string;
  headLabel?: string;
  includePcb?: boolean;
  immutableDesignators?: string[];
  driver?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface DiffJudgeResult {
  diff: HardwareDiffReport;
  base: AuditProjectResult;
  head: AuditProjectResult;
  diffJsonPath: string;
  diffMdPath: string;
  diffHtmlPath: string;
  reproCommand: string;
}

async function loadOptionalNetlist(netlistPath?: string): Promise<ParsedNetlist | null> {
  if (!netlistPath) return null;
  try {
    const raw = await readFile(netlistPath, 'utf8');
    return parseJlcNetlist(raw);
  } catch {
    return null;
  }
}

async function loadOptionalGerberScene(gerberPath?: string, pnpPath?: string): Promise<GerberScene | null> {
  if (!gerberPath) return null;
  try {
    const zipBuf = await readFile(gerberPath);
    const pnpBuf = pnpPath ? await readFile(pnpPath).catch(() => null) : null;
    return extractGerberScene(zipBuf, pnpBuf);
  } catch {
    return null;
  }
}

async function loadOptionalBase64(filePath?: string): Promise<string | undefined> {
  if (!filePath) return undefined;
  try {
    return (await readFile(filePath)).toString('base64');
  } catch {
    return undefined;
  }
}

async function loadOptionalPcbGeometry(projectPath: string): Promise<ParsedPcbGeometry | null> {
  try {
    const abs = path.resolve(projectPath);
    const st = await stat(abs);
    let epcb2Path: string | null = null;
    if (st.isFile() && abs.toLowerCase().endsWith('.epcb2')) {
      epcb2Path = abs;
    } else if (st.isFile() && abs.toLowerCase().endsWith('.eprj3')) {
      epcb2Path = (await discoverEprj3Files(abs)).epcb2Files[0] ?? null;
    } else if (st.isDirectory()) {
      const entries = (await readdir(abs)).sort();
      const eprj3 = entries.find((f) => f.toLowerCase().endsWith('.eprj3'));
      if (eprj3) {
        epcb2Path = (await discoverEprj3Files(path.join(abs, eprj3))).epcb2Files[0] ?? null;
      }
      if (!epcb2Path) {
        const direct = entries.find((f) => f.toLowerCase().endsWith('.epcb2'));
        if (direct) epcb2Path = path.join(abs, direct);
      }
    }
    if (!epcb2Path) return null;
    return parseEpcb2Geometry(await readFile(epcb2Path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Dual-version hardware PR regression diff judge (`eda-bench diff-judge --base <v1> --head <v2>`).
 * Audits base and head sequentially inside isolated sandboxes (zero source mutation, zero bridge race),
 * computes semantic BOM/netlist/DRC/PCB regressions & immutable guardrail drift,
 * and writes JSON, PR-comment Markdown, and standalone HTML comparison reports.
 */
export async function runDiffJudge(opts: DiffJudgeOptions): Promise<DiffJudgeResult> {
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const baseDir = path.join(outDir, 'base');
  const headDir = path.join(outDir, 'head');

  const base = await auditProject({
    projectPath: opts.baseProjectPath,
    outDir: baseDir,
    runId: `diff-base-${Date.now()}`,
    includePcb: opts.includePcb,
    driver: opts.driver,
    cliVersionOverride: opts.cliVersionOverride,
  });

  const head = await auditProject({
    projectPath: opts.headProjectPath,
    outDir: headDir,
    runId: `diff-head-${Date.now()}`,
    includePcb: opts.includePcb,
    driver: opts.driver,
    cliVersionOverride: opts.cliVersionOverride,
  });

  const baseNetlist = await loadOptionalNetlist(base.report.artifacts.netlistPath);
  const headNetlist = await loadOptionalNetlist(head.report.artifacts.netlistPath);
  const basePcb = base.pcbGeometry ?? (await loadOptionalPcbGeometry(opts.baseProjectPath));
  const headPcb = head.pcbGeometry ?? (await loadOptionalPcbGeometry(opts.headProjectPath));

  const baseLabel = opts.baseLabel ?? `${base.summary.projectName} (base)`;
  const headLabel = opts.headLabel ?? `${head.summary.projectName} (head)`;

  const diff = computeHardwareDiff({
    baseLabel,
    headLabel,
    baseReport: base.report,
    headReport: head.report,
    baseNetlist,
    headNetlist,
    immutableDesignators: opts.immutableDesignators,
    includePcb: opts.includePcb,
    ...(basePcb && headPcb ? { basePcb, headPcb, lockFixedConnectors: true } : {}),
  });

  const immFlag =
    opts.immutableDesignators && opts.immutableDesignators.length > 0
      ? ` --immutable "${opts.immutableDesignators.join(',')}"`
      : '';
  const reproCommand = `node dist/cli.js diff-judge --base "${base.summary.sourceProjectPath}" --head "${head.summary.sourceProjectPath}"${opts.includePcb ? ' --include-pcb' : ''}${immFlag} --out "${outDir}"`;

  const basePngBase64 = await loadOptionalBase64(base.report.artifacts.schematicPngPath);
  const headPngBase64 = await loadOptionalBase64(head.report.artifacts.schematicPngPath);
  const baseGerberScene = await loadOptionalGerberScene(
    base.report.artifacts.gerberPath,
    base.report.artifacts.pickAndPlacePath,
  );
  const headGerberScene = await loadOptionalGerberScene(
    head.report.artifacts.gerberPath,
    head.report.artifacts.pickAndPlacePath,
  );
  const gerberDiffSummary: GerberDiffSummary | null =
    baseGerberScene && headGerberScene ? computeGerberDiffSummary(baseGerberScene, headGerberScene) : null;

  const meta = {
    baseSourcePath: base.summary.sourceProjectPath,
    headSourcePath: head.summary.sourceProjectPath,
    baseLedgerHash: base.ledger.headHash,
    headLedgerHash: head.ledger.headHash,
    baseLedgerVerified: base.ledger.ok,
    headLedgerVerified: head.ledger.ok,
    basePngBase64,
    headPngBase64,
    baseGerberScene,
    headGerberScene,
    gerberDiffSummary,
    reproCommand,
  };

  const diffJsonPath = path.join(outDir, 'diff-report.json');
  const diffMdPath = path.join(outDir, 'diff-report.md');
  const diffHtmlPath = path.join(outDir, 'diff-report.html');

  await writeFile(
    diffJsonPath,
    `${JSON.stringify({ diff, baseLedger: base.ledger, headLedger: head.ledger, reproCommand }, null, 2)}\n`,
    'utf8',
  );
  await writeFile(diffMdPath, renderHardwareDiffMarkdown(diff, meta), 'utf8');
  await writeFile(diffHtmlPath, renderHardwareDiffHtml(diff, meta), 'utf8');

  return {
    diff,
    base,
    head,
    diffJsonPath,
    diffMdPath,
    diffHtmlPath,
    reproCommand,
  };
}
