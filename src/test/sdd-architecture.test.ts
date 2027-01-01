import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

async function listTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listTsFiles(full)));
    else if (e.isFile() && e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('INV-SDD-1: pure src/core/ and src/eval/ modules NEVER import I/O, child_process, drivers, or providers', async () => {
  const forbiddenPatterns = [
    /from\s+['"]node:(fs|fs\/promises|child_process|os|http|https)['"]/,
    /from\s+['"]\.\.?\/(drivers|providers|runners|judge|cli|ledger)\//,
  ];
  for (const sub of ['core', 'eval']) {
    const files = await listTsFiles(path.join(REPO_ROOT, 'src', sub));
    assert.ok(files.length > 0, `Expected TS files in src/${sub}`);
    for (const f of files) {
      const src = await readFile(f, 'utf8');
      for (const re of forbiddenPatterns) {
        assert.doesNotMatch(
          src,
          re,
          `INV-SDD-1 violation in ${path.relative(REPO_ROOT, f)}: matched forbidden import ${re}`,
        );
      }
    }
  }
});

test('INV-SDD-3: 1:1 export contract matches SPEC-01 canonical registry', async () => {
  const expectedExports: Array<[string, string[]]> = [
    ['../core/verdict.js', ['aggregateVerdict', 'computeDeterministicScore']],
    ['../core/audit-health.js', ['evaluateTaskAgnosticHealth']],
    ['../core/cli-token-parser.js', ['parseCliAgentUsage']],
    ['../core/fuzz-generator.js', ['createSeededRng', 'synthesizeFuzzedTask']],
    ['../core/hardware-diff.js', ['computeHardwareDiff']],
    ['../core/netlist-parser.js', ['parseJlcNetlist', 'resolvePinMatches', 'parseBomCsv']],
    ['../core/pcb-evaluator.js', ['isBenignUpstreamEpcb2Error', 'evaluatePcbDrc', 'evaluatePcbSyncAndFab']],
    ['../core/pcb-layout-quality.js', ['parseEpcb2Geometry', 'evaluatePcbLayoutQuality']],
    [
      '../core/pcb-geometry-deep.js',
      [
        'computeIpc2221Ampacity',
        'computeIpc2221MinWidthMm',
        'computeArcLengthMm',
        'computePourAreaMm2',
        'parseEpcb2DeepGeometry',
        'detectBodyCollisions',
        'detectSilkscreenOnPads',
      ],
    ],
    ['../core/pcb-deep-rules.js', ['evaluateDeepPcbRules']],
    [
      '../core/pcb-spatial-si.js',
      [
        'computeMicrostripImpedanceOhm',
        'computeDiffPairImpedanceOhm',
        'detectBodyCollisionsIndexed',
        'detectSilkscreenOnPadsIndexed',
        'detectRefPlaneSplitCrossings',
        'detectAcuteAngleTraps',
      ],
    ],
    ['../core/pcb-stackup.js', ['parseEpcb2StackupSummary']],
    ['../core/kicad-bridge.js', ['normalizeConvertedEpcb2']],
    ['../core/error-catalog.js', ['DIAGNOSTIC_CODE_CATALOG', 'LAYER_ZH_NAMES']],
    [
      '../core/error-explainer.js',
      [
        'explainDiagnosticEntry',
        'translateLayerLabel',
        'translateRawLogToZh',
        'renderExplainedDiagnosticHtml',
        'buildClientErrorExplainerJs',
      ],
    ],
    ['../core/tracespace-render.js', ['renderGerberStackupSvgs']],
    [
      '../core/board-vision.js',
      [
        'planHighResTileGrid',
        'computeHomography3x3',
        'applyHomography',
        'normalizeSilkscreenQuery',
        'buildBoardVisionPrompt',
        'parseBoardVisionJson',
        'mapTileBboxToBoard',
        'mergeMultiTileVisionAnalyses',
      ],
    ],
    ['../core/board-contracts.js', ['REFERENCE_BOARD_CONTRACTS']],
    [
      '../core/live-watch.js',
      [
        'classifyChangedEprj3File',
        'planIncrementalWatchActions',
        'summarizeJlcSessions',
        'computeWatchDelta',
      ],
    ],
    [
      '../core/bom-reconcile.js',
      [
        'REFERENCE_BOARD_CONTRACTS',
        'formatExpectedBomForVisionPrompt',
        'reconcileBomWithVision',
        'computeUnifiedBoardScorecard',
      ],
    ],
    ['../core/repair-loop.js', ['decideRepairLoopStep', 'computeRepairConvergenceMetrics']],
    ['../core/spice-sim.js', ['parseEngineeringValue', 'exportSpiceNetlist', 'solveLinearDcMna', 'evaluatePhysicsSimulation']],
    [
      '../core/waveform-sim.js',
      [
        'buildRcSpiceDeck',
        'parseNgspicePrintTable',
        'measureRiseTimeNs',
        'measureAcCutoffHz',
        'simulateTransientFallback',
        'simulateAcBodeFallback',
        'renderWaveformSvg',
      ],
    ],
    ['../core/bom-derating.js', ['parseComponentRatings', 'evaluateBomDeratingAndCost']],
    [
      '../core/power-tree.js',
      ['inferRailVoltageV', 'extractPowerTree', 'discoverAnalogRcStages', 'renderPowerTreeAscii'],
    ],
    [
      '../core/skill-eval.js',
      ['compareSkillAbRuns', 'synthesizeSkillPatchSuggestions', 'renderSkillAbMarkdown'],
    ],
    [
      '../core/fab-verify.js',
      ['DERATING_PROFILES', 'evaluateFabSignOffGate', 'compareModelPredictionsToPhysics'],
    ],
    [
      '../core/agent-distribution.js',
      ['SUPPORTED_AGENT_TARGETS', 'BENCHMARK_FIXTURE_BOARDS', 'buildAgentMcpConfig', 'buildEasyedaViewerLinks'],
    ],
    [
      '../core/dual-mcp.js',
      ['buildDualMcpConfigs', 'analyzeDualMcpSynergy', 'buildDualMcpClosedLoopPrompt'],
    ],
    [
      '../core/jlc-extension.js',
      [
        'EDA_BENCH_EXTENSION_UUID',
        'validateExtensionUuid',
        'buildCompanionExtensionManifest',
        'buildCompanionEntryScript',
        'buildCompanionLogoPng',
        'buildCompanionEextArchive',
      ],
    ],
    [
      '../core/jlc-extension-iframe.js',
      ['normalizeStudioBaseUrl', 'buildCompanionIframeHtml'],
    ],
    [
      '../core/eprj3-family.js',
      [
        'parseEprj3Manifest',
        'parseEpan2Panel',
        'parseEcfgConfig',
        'evaluateEprj3FamilyIntegrity',
        'evaluateManufacturePackGate',
      ],
    ],
    [
      '../core/jlc-native-lib.js',
      [
        'parseJlcNativeDeviceItems',
        'mergeNativeAndMirrorCatalogPart',
        'summarizeNativeLibraryCoverage',
      ],
    ],
    [
      '../core/lcsc-truth.js',
      [
        'normalizeLcscCode',
        'parseJlcSearchPayload',
        'normalizePackageFamily',
        'arePackagesCompatible',
        'evaluateLcscPartTruth',
      ],
    ],
    [
      '../core/active-spice.js',
      [
        'buildActivePowerChainDeck',
        'parseActivePowerTrace',
        'simulateActivePowerFallback',
        'analyzeActivePowerTelemetry',
        'buildActivePowerWaveformSeries',
      ],
    ],
    ['../core/zip-reader.js', ['readZipEntries']],
    ['../core/gerber-parser.js', ['parseGerberOutlineMm', 'parseExcellonDrill', 'parseGerberArchive']],
    [
      '../core/gerber-primitives.js',
      [
        'parseGerberLayerPrimitives',
        'extractGerberScene',
        'mapFindingsToBoardMarkers',
        'computeGerberDiffSummary',
      ],
    ],
    ['../core/dfm-parser.js', ['decodePickAndPlaceText', 'parsePickAndPlaceBuffer', 'evaluateDfmManufacturability']],
    ['../core/l4-assertions.js', ['evaluateL4TopologyBom']],
    [
      '../core/pin-contract.js',
      [
        'parseFirmwarePinHeader',
        'parsePinContractJson',
        'evaluatePinContract',
        'extractCrossSheetTopology',
        'evaluateCrossSheetPorts',
      ],
    ],
    ['../core/taxonomy.js', ['classifyFailure']],
    [
      '../core/editor-crossprobe.js',
      [
        'mmToPcbMil',
        'severityToMarkerColor',
        'convertMarkerToCanvasCircle',
        'extractCrossProbeTargetsFromReport',
        'buildCrossProbeInvokeScript',
      ],
    ],
    [
      '../core/context-policy.js',
      ['buildConstraintLedgerBlock', 'summarizeToolResultForManagedMode', 'compactManagedMessages'],
    ],
    [
      '../core/decision-guard.js',
      [
        'resolveActiveDecisions',
        'buildDecisionsFromTaskSpec',
        'evaluatePreWriteGate',
        'evaluateDecisionsAgainstNetlist',
        'formatDecisionsForPrompt',
      ],
    ],
    ['../eval/edd-metrics.js', ['computeEddConfusionMetrics', 'computeLatencyPercentiles', 'buildVendorLeaderboard']],
    ['../eval/scorecard.js', ['renderEddScorecardMarkdown']],
    [
      '../eval/suite-profiles.js',
      ['SUITE_PROFILES', 'listSuiteProfiles', 'resolveSuiteProfile', 'extractCategoryCode', 'buildVendorCategoryHeatmap'],
    ],
    [
      '../eval/run-comparator.js',
      ['compareAgentRuns', 'renderAgentComparisonMarkdown', 'renderEvaluationBadgeSvg'],
    ],
    [
      '../eval/scorecard-parser.js',
      [
        'parseEddScorecardMarkdown',
        'aggregateCalibrationSuites',
        'parseCrossOsCalibrationJson',
        'aggregateCrossOsCalibration',
        'parseFormalCertificateJson',
      ],
    ],
    ['../eval/skill-ab-parser.js', ['parseSkillAbJson']],
    ['../ledger/hash-ledger.js', ['EventLedger', 'verifyEventLedger']],
    ['../ledger/decision-store.js', ['loadDecisionLedger', 'appendDecision', 'supersedeDecision']],
    ['../drivers/lceda-cli.js', ['detectCli', 'LcedaCliDriver']],
    ['../drivers/ngspice-driver.js', ['detectNgspice', 'NgspiceCliDriver']],
    ['../drivers/lcsc-catalog.js', ['LcscCatalogClient']],
    ['../drivers/jlc-native-lib.js', ['JlcNativeLibDriver', 'DualSourceLcscCatalogClient']],
    ['../drivers/eprj3-fs.js', ['discoverEprj3Files', 'createSandboxCopy']],
    [
      '../drivers/esch2-mutator.js',
      ['overrideComponentAttrInEsch2', 'replaceTokenInEsch2', 'replaceLastTokensInEsch2'],
    ],
    ['../judge/five-layer-judge.js', ['judgeProject']],
    ['../judge/powertree-sim.js', ['runAutoPowerTreeAndAnalogAudit']],
    ['../judge/sim-runner.js', ['runL4SimAndDerating', 'buildAutoAuditEnhancements']],
    ['../judge/active-lcsc-runner.js', ['runActivePowerSimChecks', 'runLcscTruthCheck', 'buildAutoActivePowerWaveform']],
    ['../mcp/tools.js', ['MCP_TOOLS', 'executeMcpTool']],
    ['../mcp/resources-prompts.js', ['MCP_RESOURCES', 'MCP_PROMPTS', 'readMcpResource', 'getMcpPrompt']],
    ['../mcp/stdio-server.js', ['handleMcpRequest', 'createMcpStdioServer']],
    ['../providers/presets.js', ['VENDOR_PRESETS', 'resolveProviderConfig', 'ProviderInfraError']],
    ['../providers/http-client.js', ['HttpLlmProvider', 'ProviderInfraError']],
    ['../runners/reference-harness.js', ['runReferenceHarness']],
    ['../runners/skill-benchmark.js', ['runSkillAbBenchmark']],
    ['../runners/suite-runner.js', ['runEvaluationSuite', 'compareRunsFromDisk']],
    ['../runners/editor-locator.js', ['locateInLiveEditor']],
    ['../runners/repair-orchestrator.js', ['runGuardedRepairLoop']],
    ['../runners/byo-agent.js', ['runByoAgent']],
    ['../runners/decision-runner.js', ['checkProjectAgainstDecisions']],
    ['../runners/project-auditor.js', ['auditProject']],
    ['../runners/quickstart.js', ['runQuickstartTour']],
    ['../runners/diff-judge.js', ['runDiffJudge']],
    ['../runners/kicad-importer.js', ['importKicadProject']],
    ['../runners/bom-verifier.js', ['verifyProjectBomWithLcsc']],
    ['../runners/manufacture-exporter.js', ['auditEprj3FamilyFromDisk', 'exportManufacturePack']],
    ['../runners/dual-mcp-verifier.js', ['probeStdioMcpServer', 'verifyDualMcpLive']],
    ['../runners/watch-runner.js', ['discoverActiveJlcGuiProjects', 'startEprj3Watch']],
    ['../tasks/external-loader.js', ['applyDeclarativeFaultRecipe', 'loadExternalTasksFromDir', 'resolveTaskRegistry', 'buildFuzzedTaskForBoard']],
    ['../tasks/t10-ecosystem-tasks.js', ['BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT', 'T10_ECOSYSTEM_TASKS']],
    ['../tasks/registry.js', ['TASK_REGISTRY', 'findTask']],
    ['../report/audit-certificate.js', ['renderAuditCertificateHtml']],
    ['../report/diff-report.js', ['renderHardwareDiffMarkdown', 'renderHardwareDiffHtml']],
    [
      '../report/gerber-viewer.js',
      [
        'renderGerberStackupWidget',
        'renderGerberViewerWidget',
        'renderGerberDiffViewerWidget',
        'renderStandaloneGerberViewerHtml',
      ],
    ],
    ['../report/collector.js', ['collectTrialSummaries', 'collectTrialEvidenceBundle', 'collectOracleLabeledTrials']],
    ['../report/html-editorial.js', ['renderMarkdownLeaderboard', 'renderHtmlLeaderboard', 'generateReports']],
    ['../report/portal-pages.js', ['renderTaskCatalogHtml', 'renderCalibrationPortalHtml']],
    ['../report/portal-builder.js', ['buildPortalSite']],
    ['../studio/server.js', ['createStudioHandler', 'startStudioServer']],
    ['../studio/studio-ui.js', ['renderStudioHtml']],
    ['../studio/job-bus.js', ['StudioJobBus']],
    ['../studio/upload-store.js', ['saveUploadedProjectZip', 'saveUploadedBoardPhoto', 'listUploadedBoardPhotos']],
    ['../studio/routes-ecosystem.js', ['buildEcosystemIntegrationKit']],
    ['../studio/routes-vision.js', ['registerUploadAndVisionRoutes']],
    ['../studio/workspace-store.js', ['syncAndListWorkspaces', 'loadWorkspace', 'saveWorkspace', 'computeWorkspaceScorecard']],
    ['../studio/routes-workspaces.js', ['registerWorkspaceRoutes']],
    ['../studio/routes-watch.js', ['registerWatchRoutes']],
    ['../providers/vision-inspector.js', ['listVisionVendors', 'inspectBoardImagesWithVlm']],
    ['../runners/board-photo-runner.js', ['runBoardPhotoInspection', 'runMultiTileBoardInspection', 'verifyBoardUnified']],
  ];

  for (const [modPath, symbols] of expectedExports) {
    const mod = (await import(modPath)) as Record<string, unknown>;
    for (const sym of symbols) {
      assert.ok(sym in mod, `INV-SDD-3 violation: missing export "${sym}" in ${modPath}`);
    }
  }
});

test('INV-AIDD-2: AGENTS.md, SPEC-01..04, audited dependency allowlist, and modular LOC discipline hold', async () => {
  const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const AUDITED_RUNTIME_DEPS = new Set([
    '@ai-sdk/anthropic',
    '@ai-sdk/google',
    '@ai-sdk/openai',
    '@ai-sdk/openai-compatible',
    '@hono/node-server',
    '@modelcontextprotocol/sdk',
    '@tracespace/core',
    '@tracespace/identify-layers',
    '@tracespace/parser',
    'ai',
    'chart.js',
    'commander',
    'csv-parse',
    'fflate',
    'hono',
    'iconv-lite',
    'polygon-clipping',
    'rbush',
    'zod',
  ]);
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    assert.ok(
      AUDITED_RUNTIME_DEPS.has(dep),
      `INV-AIDD-2 violation: unaudited runtime dependency "${dep}" in package.json`,
    );
  }

  for (const doc of [
    'AGENTS.md',
    'docs/specs/SPEC-01-modular-architecture.md',
    'docs/specs/SPEC-02-edd-four-state-judge.md',
    'docs/specs/SPEC-03-ndd-negative-isolation.md',
    'docs/specs/SPEC-04-aidd-agent-ergonomics.md',
  ]) {
    const text = await readFile(path.join(REPO_ROOT, doc), 'utf8');
    assert.ok(text.length > 200, `Expected non-empty spec/guide: ${doc}`);
  }

  for (const layer of ['core', 'eval', 'ledger', 'drivers', 'judge']) {
    const files = await listTsFiles(path.join(REPO_ROOT, 'src', layer));
    for (const f of files) {
      const loc = (await readFile(f, 'utf8')).split('\n').length;
      assert.ok(
        loc <= 420,
        `INV-AIDD-2 violation: ${path.relative(REPO_ROOT, f)} is ${loc} LOC (limit: 420)`,
      );
    }
  }
});
