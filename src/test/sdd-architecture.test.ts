import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TYPE_ONLY_PURE_MODULES = new Set([
  'src/core/types.ts',
  'src/core/pcb-types.ts',
  'src/core/sim-types.ts',
]);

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

function parseSpec01ModuleTable(markdown: string): Map<string, string[]> {
  const sectionStart = markdown.indexOf('## 2. Canonical Module & Export Registry');
  assert.ok(sectionStart >= 0, 'SPEC-01 must contain Section 2 ("## 2. Canonical Module & Export Registry")');
  const nextSection = markdown.indexOf('\n## ', sectionStart + 1);
  const sectionBody = nextSection >= 0 ? markdown.slice(sectionStart, nextSection) : markdown.slice(sectionStart);

  const registry = new Map<string, string[]>();
  for (const rawLine of sectionBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('| `src/')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    assert.ok(cells.length >= 2, `Malformed SPEC-01 table row: ${line}`);
    const modMatch = cells[0]!.match(/^`(src\/[^`]+\.ts)`$/);
    assert.ok(modMatch?.[1], `Invalid module cell in SPEC-01: ${cells[0]}`);
    const modPath = modMatch[1];
    assert.ok(!registry.has(modPath), `Duplicate module "${modPath}" in SPEC-01 Section 2`);

    const symbols = [...cells[1]!.matchAll(/`([A-Za-z0-9_$]+)`/g)].map((m) => m[1]!);
    assert.ok(symbols.length > 0, `SPEC-01 module "${modPath}" must list at least one exported symbol`);
    const uniqueSymbols = [...new Set(symbols)];
    assert.equal(uniqueSymbols.length, symbols.length, `Duplicate symbol listed for "${modPath}" in SPEC-01`);
    registry.set(modPath, symbols);
  }
  assert.ok(registry.size > 0, 'Parsed 0 modules from SPEC-01 Section 2');
  return registry;
}

function distImportPathToSrcPath(modPath: string): string {
  assert.ok(modPath.startsWith('../') && modPath.endsWith('.js'), `Unexpected expectedExports path: ${modPath}`);
  return `src/${modPath.slice(3, -3)}.ts`;
}

function srcPathToDistImportPath(srcRelPath: string): string {
  assert.ok(srcRelPath.startsWith('src/') && srcRelPath.endsWith('.ts'), `Unexpected src path: ${srcRelPath}`);
  return `../${srcRelPath.slice(4, -3)}.js`;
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

test('INV-SDD-3: bidirectional 1:1 export contract parity between SPEC-01, expectedExports, src/core+eval, and runtime dist/', async () => {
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
    [
      '../core/pcb-copper-graph.js',
      ['resolveCopperOz', 'computeCopperResistanceOhm', 'buildNetCopperGraph', 'solveNetEffectiveDcResistanceOhm'],
    ],
    ['../core/geometry-guard.js', ['captureProtectedGeometrySnapshot', 'detectProtectedGeometryTampering']],
    [
      '../core/mechanical-fit.js',
      ['boxEdgeDistanceMm', 'inferComponentHeightMm', 'detectConnectorMatingZones', 'evaluateMechanicalFit'],
    ],
    [
      '../core/post-layout-parasitics.js',
      [
        'computeCopperSegmentParasitics',
        'extractNetTraceParasitics',
        'evaluatePostRoutePowerDrop',
        'injectParasiticsIntoActivePowerDeck',
        'traceGroundReturnPath',
        'evaluateReturnPathContinuity',
      ],
    ],
    ['../core/kicad-bridge.js', ['normalizeConvertedEpcb2', 'normalizeConvertedEsch2']],
    ['../core/error-catalog.js', ['DIAGNOSTIC_CODE_CATALOG', 'LAYER_ZH_NAMES']],
    ['../core/error-catalog-closure.js', ['CLOSURE_DIAGNOSTIC_CATALOG']],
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
        'VisionComponentSchema',
        'VisionDefectSchema',
        'BoardVisionAnalysisSchema',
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
    ['../core/mna-solver.js', ['resolveDiodePins', 'parseEngineeringValue', 'solveLinearDcMna']],
    [
      '../core/spice-sim.js',
      ['parseEngineeringValue', 'resolveDiodePins', 'exportSpiceNetlist', 'solveLinearDcMna', 'evaluatePhysicsSimulation'],
    ],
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
      ['DERATING_PROFILES', 'validateMountableBomPnpCoverage', 'evaluateFabSignOffGate', 'compareModelPredictionsToPhysics'],
    ],
    [
      '../core/signoff-ack.js',
      [
        'sha256HexPure',
        'isProfileAtLeastAsStrict',
        'computeBoardFingerprintFromFiles',
        'evaluateSignOffAgainstFabGate',
        'buildCleanPnpCsv',
        'buildJlcBomCsv',
        'resolveUnifiedReleaseOutcome',
        'evaluatePcbaReleaseGate',
      ],
    ],
    ['../core/auto-board-rules.js', ['computeIpc2221ClearanceMm', 'evaluateAutoBoardRules']],
    [
      '../core/bom-optimizer.js',
      ['JLC_BASIC_DROPIN_CATALOG', 'computeBatchPcbaCost', 'optimizeBomForJlcpcb'],
    ],
    [
      '../core/fix-planner.js',
      [
        'nearestE24Ohm',
        'nextStandardVoltageV',
        'nextStandardSmdPackage',
        'computeI2cPullupTargetOhm',
        'buildDeterministicFixPlan',
      ],
    ],
    [
      '../core/agent-distribution.js',
      [
        'EDA_BENCH_REPO_URL',
        'EASYEDA_VIEWER_REPO_URL',
        'EASYEDA_VIEWER_RELEASE_URL',
        'SUPPORTED_AGENT_TARGETS',
        'BENCHMARK_FIXTURE_BOARDS',
        'buildAgentMcpConfig',
        'buildEasyedaViewerLinks',
      ],
    ],
    [
      '../core/native-agents.js',
      [
        'NATIVE_AGENT_ADAPTERS',
        'getNativeAgentAdapter',
        'buildNativeAgentInvocation',
        'parseNativeAgentVersion',
        'buildSandboxNativeAgentPrompt',
        'extractNativeAgentSummary',
      ],
    ],
    [
      '../core/dual-mcp.js',
      ['buildDualMcpConfigs', 'analyzeDualMcpSynergy', 'buildDualMcpClosedLoopPrompt'],
    ],
    [
      '../core/jlc-extension.js',
      [
        'EDA_BENCH_EXTENSION_UUID',
        'EDA_BENCH_EXTENSION_NAME',
        'EDA_BENCH_EXTENSION_VERSION',
        'validateExtensionUuid',
        'buildCompanionExtensionManifest',
        'buildCompanionEntryScript',
        'buildCompanionLogoPng',
        'buildCompanionEextArchive',
      ],
    ],
    [
      '../core/jlc-extension-iframe.js',
      ['normalizeStudioBaseUrl', 'buildCompanionIframeHtml', 'buildCompanionLogoPng'],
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
    [
      '../core/gerber-scene.js',
      ['extractGerberScene', 'mapFindingsToBoardMarkers', 'computeGerberDiffSummary'],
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
    [
      '../eval/closure-metrics.js',
      ['computeClosureMetrics', 'buildVendorClosureLeaderboard', 'renderClosureMetricsMarkdown'],
    ],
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
    ['../eval/real-world-parser.js', ['parseRealWorldStressJson']],
    ['../ledger/hash-ledger.js', ['EventLedger', 'verifyEventLedger']],
    ['../ledger/decision-store.js', ['loadDecisionLedger', 'appendDecision', 'supersedeDecision']],
    [
      '../ledger/signoff-store.js',
      ['computeBoardFingerprintFromDir', 'loadSignOffLedger', 'verifySignOffLedger', 'appendSignOffAck'],
    ],
    ['../drivers/lceda-cli.js', ['parseVersionHeader', 'detectCli', 'evaluateSessionListEnvelope', 'LcedaCliDriver']],
    ['../drivers/ngspice-driver.js', ['detectNgspice', 'NgspiceCliDriver']],
    ['../drivers/lcsc-catalog.js', ['LcscCatalogClient']],
    ['../drivers/jlc-native-lib.js', ['JlcNativeLibDriver', 'DualSourceLcscCatalogClient']],
    ['../drivers/eprj3-fs.js', ['discoverEprj3Files', 'createSandboxCopy']],
    [
      '../drivers/esch2-mutator.js',
      ['overrideComponentAttrInEsch2', 'replaceTokenInEsch2', 'replaceLastTokensInEsch2'],
    ],
    ['../judge/five-layer-judge.js', ['judgeProject']],
    ['../judge/headless-probe.js', ['buildHeadlessProbeJs', 'HEADLESS_PROBE_JS']],
    [
      '../judge/layer-evaluators.js',
      ['evaluateL2Layout', 'evaluateL3Drc', 'mergePcbSyncAndFabIntoL4', 'mergePhysicsSimIntoL4', 'archiveProbeArtifacts'],
    ],
    ['../judge/report-markdown.js', ['renderJudgeReportMarkdown']],
    ['../judge/powertree-sim.js', ['runAutoPowerTreeAndAnalogAudit']],
    ['../judge/sim-runner.js', ['runL4SimAndDerating', 'buildAutoAuditEnhancements']],
    ['../judge/active-lcsc-runner.js', ['runActivePowerSimChecks', 'runLcscTruthCheck', 'buildAutoActivePowerWaveform']],
    ['../mcp/tools.js', ['MCP_TOOLS', 'executeMcpTool']],
    ['../mcp/resources-prompts.js', ['MCP_RESOURCES', 'MCP_PROMPTS', 'readMcpResource', 'getMcpPrompt']],
    [
      '../mcp/stdio-server.js',
      ['MCP_SUPPORTED_PROTOCOL_VERSIONS', 'MCP_SERVER_INFO', 'createSdkMcpServer', 'handleMcpRequest', 'createMcpStdioServer'],
    ],
    ['../providers/presets.js', ['VENDOR_PRESETS', 'resolveProviderConfig', 'ProviderInfraError']],
    ['../providers/http-client.js', ['HttpLlmProvider', 'ProviderInfraError']],
    ['../providers/vision-inspector.js', ['listVisionVendors', 'inspectBoardImagesWithVlm']],
    ['../runners/reference-harness.js', ['runReferenceHarness']],
    ['../runners/skill-benchmark.js', ['runSkillAbBenchmark']],
    ['../runners/suite-runner.js', ['runEvaluationSuite', 'compareRunsFromDisk']],
    ['../runners/editor-locator.js', ['locateInLiveEditor']],
    ['../runners/repair-orchestrator.js', ['runGuardedRepairLoop']],
    ['../runners/byo-agent.js', ['runByoAgent']],
    ['../runners/closure-collector.js', ['collectClosureFromRunsDir']],
    ['../runners/decision-runner.js', ['checkProjectAgainstDecisions']],
    ['../runners/project-auditor.js', ['auditProject']],
    ['../runners/quickstart.js', ['runQuickstartTour']],
    ['../runners/diff-judge.js', ['runDiffJudge']],
    ['../runners/kicad-importer.js', ['importKicadProject']],
    ['../runners/bom-verifier.js', ['verifyProjectBomWithLcsc']],
    ['../runners/manufacture-exporter.js', ['auditEprj3FamilyFromDisk', 'exportManufacturePack']],
    ['../runners/pcba-packager.js', ['exportVerifiedPcbaPack', 'verifyPcbaPackZip']],
    ['../runners/dual-mcp-verifier.js', ['probeStdioMcpServer', 'verifyDualMcpLive']],
    ['../runners/watch-runner.js', ['discoverActiveJlcGuiProjects', 'startEprj3Watch']],
    [
      '../runners/extension-packager.js',
      ['verifyEntryBundleExports', 'buildCompanionEextPackage', 'installCompanionEextIntoJlc', 'uninstallCompanionEextFromJlc'],
    ],
    ['../runners/native-agent-runner.js', ['detectNativeAgents', 'runNativeAgentInSandbox']],
    [
      '../runners/board-photo-runner.js',
      ['runBoardPhotoInspection', 'runMultiTileBoardInspection', 'resolveReferenceContractById', 'verifyBoardUnified'],
    ],
    [
      '../tasks/external-loader.js',
      ['applyDeclarativeFaultRecipe', 'materializeExternalTask', 'loadExternalTasksFromDir', 'resolveTaskRegistry', 'buildFuzzedTaskForBoard'],
    ],
    ['../tasks/t10-ecosystem-tasks.js', ['BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT', 'T10_ECOSYSTEM_TASKS']],
    ['../tasks/registry.js', ['TASK_REGISTRY', 'findTask']],
    ['../report/audit-certificate.js', ['renderAuditCertificateHtml']],
    [
      '../report/brand-assets.js',
      ['JLCEDA_LOGO_CN_LIGHT_URI', 'JLCEDA_LOGO_CN_DARK_URI', 'JLCEDA_LOGO_EN_LIGHT_URI', 'JLCEDA_LOGO_EN_DARK_URI', 'renderJlcedaEcosystemLockup'],
    ],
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
    [
      '../report/portal-styles.js',
      [
        'PORTAL_BRAND_MARK_SVG',
        'PORTAL_ENV_BADGE_HTML',
        'renderPortalBrandLockup',
        'buildPortalNavPills',
        'buildPortalLangSwitch',
        'renderPortalFooter',
        'PORTAL_BASE_CSS',
        'PORTAL_THEME_SYNC_JS',
      ],
    ],
    ['../report/workbench-script.js', ['WORKBENCH_DRAWER_CSS', 'WORKBENCH_CLIENT_JS']],
    ['../studio/server.js', ['createStudioApp', 'createStudioHandler', 'startStudioServer']],
    ['../studio/studio-ui.js', ['renderStudioHtml']],
    ['../studio/ui-app.js', ['STUDIO_APP_JS']],
    ['../studio/ui-styles.js', ['STUDIO_CSS']],
    ['../studio/ui-vision-canvas.js', ['VISION_CANVAS_JS']],
    ['../studio/job-bus.js', ['StudioJobBus']],
    [
      '../studio/upload-store.js',
      [
        'getStudioUploadsRoot',
        'saveUploadedProjectZip',
        'listUploadedProjects',
        'saveUploadedBoardPhoto',
        'listUploadedBoardPhotos',
        'findUploadedBoardPhoto',
      ],
    ],
    ['../studio/routes-ecosystem.js', ['buildEcosystemIntegrationKit']],
    ['../studio/routes-vision.js', ['registerUploadAndVisionRoutes']],
    [
      '../studio/workspace-store.js',
      [
        'extractOptionalAuditExtras',
        'resolveStudioWaveformSelection',
        'clearWorkspaceWaveformMirror',
        'mergeCleanupWarnings',
        'syncAndListWorkspaces',
        'loadWorkspace',
        'saveWorkspace',
        'updateWorkspaceAtomic',
        'computeWorkspaceScorecard',
        'extractBoardTruthBomFromArtifacts',
        'getWorkspacesRevision',
        'syncVerifyBoardToStudioWorkspace',
      ],
    ],
    ['../studio/routes-workspaces.js', ['registerWorkspaceRoutes']],
    ['../studio/routes-watch.js', ['registerWatchRoutes']],
    ['../cli/args.js', ['parseCliArgs']],
    ['../cli/commands.js', ['printHelp', 'dispatchCommand']],
  ];

  // 1. Read & parse SPEC-01 Section 2 directly (no stale hardcoded one-way drift)
  const specPath = path.join(REPO_ROOT, 'docs', 'specs', 'SPEC-01-modular-architecture.md');
  const specRegistry = parseSpec01ModuleTable(await readFile(specPath, 'utf8'));

  // 2. Build normalized expectedExports map & verify strict bidirectional parity with SPEC-01
  const expectedMap = new Map<string, string[]>();
  for (const [modPath, symbols] of expectedExports) {
    const srcRel = distImportPathToSrcPath(modPath);
    assert.ok(!expectedMap.has(srcRel), `Duplicate module "${srcRel}" in expectedExports`);
    expectedMap.set(srcRel, symbols);
  }

  const specModules = [...specRegistry.keys()].sort();
  const expectedModules = [...expectedMap.keys()].sort();
  const specOnly = specModules.filter((m) => !expectedMap.has(m));
  const testOnly = expectedModules.filter((m) => !specRegistry.has(m));
  assert.deepEqual(specOnly, [], `INV-SDD-3 violation: modules in SPEC-01 missing from expectedExports: ${specOnly.join(', ')}`);
  assert.deepEqual(testOnly, [], `INV-SDD-3 violation: modules in expectedExports missing from SPEC-01: ${testOnly.join(', ')}`);

  for (const srcRel of specModules) {
    const specSyms = [...specRegistry.get(srcRel)!].sort();
    const expectedSyms = [...expectedMap.get(srcRel)!].sort();
    assert.deepEqual(
      expectedSyms,
      specSyms,
      `INV-SDD-3 violation: symbol drift between SPEC-01 and expectedExports for ${srcRel}`,
    );
  }

  // 3. Every non-type-only module in src/core/ and src/eval/ MUST be registered in SPEC-01
  for (const sub of ['core', 'eval']) {
    const files = await listTsFiles(path.join(REPO_ROOT, 'src', sub));
    for (const absFile of files) {
      const rel = path.relative(REPO_ROOT, absFile).replace(/\\/g, '/');
      if (TYPE_ONLY_PURE_MODULES.has(rel)) {
        const mod = (await import(srcPathToDistImportPath(rel))) as Record<string, unknown>;
        assert.deepEqual(
          Object.keys(mod),
          [],
          `INV-SDD-3 violation: type-only module ${rel} gained runtime exports (${Object.keys(mod).join(', ')}); register it in SPEC-01`,
        );
        continue;
      }
      assert.ok(
        specRegistry.has(rel),
        `INV-SDD-3 violation: undocumented pure module "${rel}" is missing from SPEC-01 Section 2`,
      );
    }
  }

  // 4. Every registered SPEC-01 module MUST exist on disk under src/ and expose all declared exports in dist/
  for (const [srcRel, symbols] of specRegistry.entries()) {
    await access(path.join(REPO_ROOT, srcRel));
    const distImport = srcPathToDistImportPath(srcRel);
    const mod = (await import(distImport)) as Record<string, unknown>;
    for (const sym of symbols) {
      assert.ok(sym in mod, `INV-SDD-3 violation: missing runtime export "${sym}" in ${distImport} (declared in SPEC-01 ${srcRel})`);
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
