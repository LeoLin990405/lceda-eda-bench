import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  evaluatePreWriteGate,
  type HardwareDecisionRecord,
} from '../core/decision-guard.js';
import type { CliDetection, EdaDriverPort } from '../core/types.js';
import { detectCli } from '../drivers/lceda-cli.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { TASK_REGISTRY } from '../tasks/registry.js';
import { auditProject } from './project-auditor.js';

export interface QuickstartOptions {
  repoRoot: string;
  outDir: string;
  detectCliFn?: () => Promise<CliDetection>;
  driver?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface QuickstartResult {
  cliDetected: boolean;
  cliVersion: string;
  cliMode: string;
  taskCount: number;
  categoryCount: number;
  mcpToolCount: number;
  liveAuditVerdict: string;
  liveAuditScore: number | null;
  dfmSummary: string | null;
  certificateHtmlPath: string | null;
  decisionGateBlockedDemo: boolean;
  mcpConfigSnippet: Record<string, unknown>;
  nextCommands: string[];
  summaryPath: string;
}

/**
 * Zero-friction 5-step guided onboarding & mass-review verification tour (`eda-bench quickstart`).
 * Works both with live JLCEDA Pro installed (runs real full-chain PCB + DFM audit) and offline
 * (gracefully prints download guidance while still verifying catalog, MCP config, and decision gate).
 */
export async function runQuickstartTour(opts: QuickstartOptions): Promise<QuickstartResult> {
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const detect = opts.detectCliFn ?? detectCli;
  const cliInfo = await detect();

  const categories = new Set(TASK_REGISTRY.map((t) => t.category));

  // Step 3: Live full-chain PCB + DFM audit if CLI is available
  let liveAuditVerdict = 'SKIPPED_OFFLINE';
  let liveAuditScore: number | null = null;
  let dfmSummary: string | null = null;
  let certificateHtmlPath: string | null = null;

  if (cliInfo.ok) {
    const sampleBoard = path.join(opts.repoRoot, 'fixtures', 'board-i2c-routed-pcb');
    const auditOut = path.join(outDir, 'sample-pcb-audit');
    const res = await auditProject({
      projectPath: sampleBoard,
      outDir: auditOut,
      includePcb: true,
      driver: opts.driver,
      cliVersionOverride: opts.cliVersionOverride,
    });
    liveAuditVerdict = res.summary.verdict;
    liveAuditScore = res.summary.score;
    certificateHtmlPath = res.summary.certificateHtmlPath;
    const l4 = res.report.layers.find((l) => l.layer === 'L4_TOPOLOGY_BOM');
    if (l4?.metrics.dfmBoardWidthMm) {
      dfmSummary = `${l4.metrics.dfmBoardWidthMm}x${l4.metrics.dfmBoardHeightMm}mm, drills=${l4.metrics.dfmTotalHoles} (min=${l4.metrics.dfmMinDrillMm}mm), PnP=${l4.metrics.dfmPnpCount}, promo100x100=${l4.metrics.dfmPromo100x100}`;
    }
  }

  // Step 4: Instant Pre-Write Decision Gate demonstration (zero-I/O, always runs)
  const demoDecisions: HardwareDecisionRecord[] = [
    {
      id: 'DEC-DEMO-R1',
      createdAt: new Date().toISOString(),
      status: 'active',
      targetType: 'component',
      targetId: 'R1',
      rule: { kind: 'require_attr_pattern', key: 'Value', pattern: '4\\.7k' },
      rationale: '400kHz I2C bus requires 4.7kΩ pull-up for <300ns rise time.',
      sourceQuote: 'Quickstart Demo: "R1 must stay 4.7kΩ"',
      author: 'spec',
    },
  ];
  const demoGate = evaluatePreWriteGate(demoDecisions, {
    kind: 'override_attr',
    designator: 'R1',
    overrides: { Value: '100k' },
  });

  const cliAbs = path.join(opts.repoRoot, 'dist', 'cli.js');
  const mcpConfigSnippet = {
    mcpServers: {
      'eda-bench': {
        command: 'node',
        args: [cliAbs, 'mcp'],
      },
    },
  };

  const nextCommands = [
    'node dist/cli.js audit fixtures/board-i2c-routed-pcb --include-pcb --out runs/my-audit',
    'node dist/cli.js diff-judge --base <v1.eprj3|dir> --head <v2.eprj3|dir> --include-pcb --immutable U1,J1',
    'node dist/cli.js fuzz-task --seed 20270212 --board board-i2c-routed-pcb --verify',
    'node dist/cli.js verify-oracle --task T8-sim-i2c-led-overcurrent',
    'node dist/cli.js mcp',
  ];

  const result: QuickstartResult = {
    cliDetected: cliInfo.ok,
    cliVersion: cliInfo.ok ? cliInfo.version : 'not-installed (download https://lceda.cn/page/download)',
    cliMode: cliInfo.ok ? (cliInfo.mode ?? 'UNKNOWN') : 'OFFLINE',
    taskCount: TASK_REGISTRY.length,
    categoryCount: categories.size,
    mcpToolCount: MCP_TOOLS.length,
    liveAuditVerdict,
    liveAuditScore,
    dfmSummary,
    certificateHtmlPath,
    decisionGateBlockedDemo: !demoGate.allowed,
    mcpConfigSnippet,
    nextCommands,
    summaryPath: path.join(outDir, 'quickstart-summary.json'),
  };

  await writeFile(result.summaryPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}
