# SPEC-01: Modular Layered Architecture (SDD)

> **Status**: Active · **Scope**: `lceda-eda-bench` (`v1.0.0-rc1`)
> **Method**: Spec-Driven Development (SDD) — every layer boundary, port interface, and public export in this spec is enforced mechanically by `src/test/sdd-architecture.test.ts`.

---

## 1. Layer Topology & Allowed Dependency DAG

```text
  cli/ ──► runners/ ──► judge/ ──► drivers/      (Nondeterministic EDA Edge)
    │         │           │   └──► providers/    (Nondeterministic LLM Edge)
    │         │           │   └──► ledger/       (SHA-256 Audit Persistence)
    │         │           │
    ▼         ▼           ▼
  report/   tasks/      eval/ ──► core/          (Pure Deterministic Domain)
```

### Architectural Invariants (`INV-SDD`)

- **INV-SDD-1 (Pure Core Isolation)**: Modules under `src/core/` and `src/eval/` MUST be 100% pure deterministic TypeScript. They MUST NOT import:
  - `node:child_process`, `node:fs`, `node:fs/promises`, `node:os`, `node:http`, `node:https`
  - any module from `src/drivers/`, `src/providers/`, `src/runners/`, `src/judge/`, `src/cli/`, or `src/ledger/`
- **INV-SDD-2 (Port-Driven Edges)**: All nondeterministic external interactions (JLCEDA Pro desktop CLI, HTTP LLM providers) MUST sit behind explicit typed ports (`EdaDriverPort`, `LlmProviderPort`) defined in `src/core/types.ts`, enabling deterministic replay and negative fault tests without live processes or API calls.
- **INV-SDD-3 (Bidirectional Export Contract)**: Section 2 is the canonical module/export contract. `src/test/sdd-architecture.test.ts` parses Section 2 directly and enforces:
  1. Strict bidirectional module & symbol parity between Section 2 of `SPEC-01` and `expectedExports`;
  2. Complete coverage of all non-type-only modules under `src/core/` and `src/eval/` (plus existence of every registered module under `src/`);
  3. Runtime presence of every declared export in compiled `dist/`.

---

## 2. Canonical Module & Export Registry

| Module | Required Exports | Responsibility |
|---|---|---|
| `src/core/verdict.ts` | `aggregateVerdict`, `computeDeterministicScore` | 4-state verdict precedence (`ERROR > FAIL > INCONCLUSIVE > PASS`) and weighted layer scoring |
| `src/core/audit-health.ts` | `evaluateTaskAgnosticHealth` | Pure task-agnostic structural & BOM health analyzer (power rails, dangling nets, missing LCSC/passive values) |
| `src/core/cli-token-parser.ts` | `parseCliAgentUsage` | Pure parser extracting real token/cost telemetry from Claude/Codex/Qwen/Cursor CLI JSON & JSONL output |
| `src/core/fuzz-generator.ts` | `createSeededRng`, `synthesizeFuzzedTask` | Pure deterministic seeded anti-contamination fault task synthesizer (`mulberry32`) |
| `src/core/hardware-diff.ts` | `computeHardwareDiff` | Pure dual-version PR semantic diff (L1–L5 regressions, BOM/netlist delta, PCB/Fab delta, immutable drift gate) |
| `src/core/netlist-parser.ts` | `parseJlcNetlist`, `resolvePinMatches`, `parseBomCsv` | Pure parsing of JLCEDA v2.0.0 `.enet` JSON and BOM CSV |
| `src/core/pcb-evaluator.ts` | `isBenignUpstreamEpcb2Error`, `evaluatePcbDrc`, `evaluatePcbSyncAndFab` | Pure PCB DRC, unrouted ratline, Schematic↔PCB footprint sync, and Gerber/Pick&Place gate |
| `src/core/pcb-layout-quality.ts` | `parseEpcb2Geometry`, `evaluatePcbLayoutQuality` | Pure `.epcb2` geometry parser & physical SI/PI/EMC layout quality gate |
| `src/core/pcb-geometry-deep.ts` | `computeIpc2221Ampacity`, `computeIpc2221MinWidthMm`, `computeArcLengthMm`, `computePourAreaMm2`, `parseEpcb2DeepGeometry`, `detectBodyCollisions`, `detectSilkscreenOnPads` | Pure IPC-2221B ampacity, ARC length, POUR polygon area, embedded footprint courtyard & silkscreen-on-pad geometry engine |
| `src/core/pcb-deep-rules.ts` | `evaluateDeepPcbRules` | Pure industrial PCB rule evaluator (IPC-2221B ampacity, copper pour plane, differential pair symmetry, body collision, silk-on-pad) |
| `src/core/pcb-spatial-si.ts` | `computeMicrostripImpedanceOhm`, `computeDiffPairImpedanceOhm`, `detectBodyCollisionsIndexed`, `detectSilkscreenOnPadsIndexed`, `detectRefPlaneSplitCrossings`, `detectAcuteAngleTraps` | Pure `rbush`/`polygon-clipping` spatial SI/EMC engine (IPC-2141 impedance, reference plane split crossings, acute acid traps) |
| `src/core/pcb-stackup.ts` | `parseEpcb2StackupSummary` | Pure `.epcb2` layer stackup parser and 4-layer `JLC04161H-7628` dielectric resolver |
| `src/core/pcb-copper-graph.ts` | `resolveCopperOz`, `computeCopperResistanceOhm`, `buildNetCopperGraph`, `solveNetEffectiveDcResistanceOhm` | Pure 3D physical copper connectivity graph builder & exact KCL nodal DC conductance solver (parallel paths, pours, vias, temperature-adjusted resistivity) |
| `src/core/geometry-guard.ts` | `captureProtectedGeometrySnapshot`, `detectProtectedGeometryTampering` | Pure rotation-invariant protected geometry baseline snapshot & anti-tamper detector (pads, courtyards, board outline, fixed connectors, silkscreen) |
| `src/core/mechanical-fit.ts` | `boxEdgeDistanceMm`, `inferComponentHeightMm`, `detectConnectorMatingZones`, `evaluateMechanicalFit` | Pure 2.5D/3D mechanical assembly, enclosure height ceiling/rib zones, connector plug mating-envelope interference/clearance & board-edge overhang auditor |
| `src/core/post-layout-parasitics.ts` | `computeCopperSegmentParasitics`, `extractNetTraceParasitics`, `evaluatePostRoutePowerDrop`, `injectParasiticsIntoActivePowerDeck`, `traceGroundReturnPath`, `evaluateReturnPathContinuity` | Pure post-layout copper trace R/L extractor, IR-drop & loop-inductance evaluator, NGspice parasitic deck injector & 3D full-copper return-path layer-hop tracer |
| `src/core/kicad-bridge.ts` | `normalizeConvertedEpcb2`, `normalizeConvertedEsch2` | Pure KiCad-to-`.eprj3` schema normalizer for converted `.epcb2` and `.esch2` records (`BUG-RW-02`/`BUG-RW-03`) |
| `src/core/error-catalog.ts` | `DIAGNOSTIC_CODE_CATALOG`, `LAYER_ZH_NAMES` | Canonical Chinese diagnostic catalog and layer display name registry |
| `src/core/error-catalog-closure.ts` | `CLOSURE_DIAGNOSTIC_CATALOG` | Pure v1.3 physical closure, anti-tamper, mechanical 3D, post-layout SI/PI & return-path bilingual diagnostic catalog |
| `src/core/error-explainer.ts` | `explainDiagnosticEntry`, `translateLayerLabel`, `translateRawLogToZh`, `renderExplainedDiagnosticHtml`, `buildClientErrorExplainerJs` | Pure diagnostic explainer rendering human-readable Chinese summaries with folded raw logs |
| `src/core/tracespace-render.ts` | `renderGerberStackupSvgs` | Pure `@tracespace/core` Gerber top/bottom photorealistic stackup SVG renderer |
| `src/core/board-vision.ts` | `VisionComponentSchema`, `VisionDefectSchema`, `BoardVisionAnalysisSchema`, `planHighResTileGrid`, `computeHomography3x3`, `applyHomography`, `normalizeSilkscreenQuery`, `buildBoardVisionPrompt`, `parseBoardVisionJson`, `mapTileBboxToBoard`, `mergeMultiTileVisionAnalyses` | Pure high-resolution real-board AOI tile planner, 8-DOF homography mapper & Zod-validated VLM output merger |
| `src/core/board-contracts.ts` | `REFERENCE_BOARD_CONTRACTS` | Built-in physical hardware reference board contracts (Pico 2 W, RK3566, RK3568, SPI-I2C Display) |
| `src/core/live-watch.ts` | `classifyChangedEprj3File`, `planIncrementalWatchActions`, `summarizeJlcSessions`, `computeWatchDelta` | Pure live-watch file classifier, incremental check planner, GUI/CLI session separator & save-cycle delta calculator |
| `src/core/bom-reconcile.ts` | `REFERENCE_BOARD_CONTRACTS`, `formatExpectedBomForVisionPrompt`, `reconcileBomWithVision`, `computeUnifiedBoardScorecard` | Pure Sim-to-Real BOM-vs-optical reconciler and unified multi-stage board gate scorecard |
| `src/core/repair-loop.ts` | `decideRepairLoopStep`, `computeRepairConvergenceMetrics` | Pure `Conductor`-inspired closed-loop convergence, regression rollback decision & `pass@1` telemetry |
| `src/core/mna-solver.ts` | `resolveDiodePins`, `parseEngineeringValue`, `solveLinearDcMna` | Pure engineering value parser, diode pin polarity resolver & linear DC MNA circuit solver |
| `src/core/spice-sim.ts` | `parseEngineeringValue`, `resolveDiodePins`, `exportSpiceNetlist`, `solveLinearDcMna`, `evaluatePhysicsSimulation` | Pure SPICE `.cir` exporter, MNA DC linear solver, I2C rise-time & 555 RC physics gate (`L4-SIM`) |
| `src/core/waveform-sim.ts` | `buildRcSpiceDeck`, `parseNgspicePrintTable`, `measureRiseTimeNs`, `measureAcCutoffHz`, `simulateTransientFallback`, `simulateAcBodeFallback`, `renderWaveformSvg` | Pure NGspice `.tran`/`.ac` deck generator, stdout table parser, analytical fallback solver & zero-dep inline SVG waveform plotter |
| `src/core/bom-derating.ts` | `parseComponentRatings`, `evaluateBomDeratingAndCost` | Pure BOM electrical derating (capacitor voltage, resistor power) & JLCPCB Basic/Extended SMT feeder cost auditor |
| `src/core/power-tree.ts` | `inferRailVoltageV`, `extractPowerTree`, `discoverAnalogRcStages`, `renderPowerTreeAscii` | Pure automatic power-tree topology extractor, thermal $T_J$ estimator & passive RC filter discoverer |
| `src/core/skill-eval.ts` | `compareSkillAbRuns`, `synthesizeSkillPatchSuggestions`, `renderSkillAbMarkdown` | Pure Skill A/B comparative scorer and judge-driven `Trace2Skill` rule patch synthesizer |
| `src/core/fab-verify.ts` | `DERATING_PROFILES`, `validateMountableBomPnpCoverage`, `evaluateFabSignOffGate`, `compareModelPredictionsToPhysics` | Pure fabrication sign-off gate (`desktop`/`strict`/`automotive`), mountable BOM-vs-PnP coverage validator, DNP/polarity/slot checks & model-vs-physics hallucination ledger |
| `src/core/signoff-ack.ts` | `sha256HexPure`, `isProfileAtLeastAsStrict`, `computeBoardFingerprintFromFiles`, `evaluateSignOffAgainstFabGate`, `buildCleanPnpCsv`, `buildJlcBomCsv`, `resolveUnifiedReleaseOutcome`, `evaluatePcbaReleaseGate` | Pure hash-bound human sign-off evaluator, profile strictness lattice, DNP-stripped JLCPCB PnP/BOM CSV builders, unified 5-state release outcome resolver & PCBA release gate |
| `src/core/auto-board-rules.ts` | `computeIpc2221ClearanceMm`, `evaluateAutoBoardRules` | Pure zero-config PCB EMC/PI/Safety auditor (IC decap, ESD, crystal symmetry, IPC-2221B HV clearance, power track neck & via stitching) |
| `src/core/bom-optimizer.ts` | `JLC_BASIC_DROPIN_CATALOG`, `computeBatchPcbaCost`, `optimizeBomForJlcpcb` | Pure JLCPCB batch PCBA cost model (`5/20/100`), passive consolidation, safety-gated Basic-library drop-in swaps & supply-chain risk ledger |
| `src/core/fix-planner.ts` | `nearestE24Ohm`, `nextStandardVoltageV`, `nextStandardSmdPackage`, `computeI2cPullupTargetOhm`, `buildDeterministicFixPlan` | Pure deterministic physics-grounded hardware fix planner emitting Chinese repair steps & structured Agent patch intents across 14+ failure families |
| `src/core/agent-distribution.ts` | `EDA_BENCH_REPO_URL`, `EASYEDA_VIEWER_REPO_URL`, `EASYEDA_VIEWER_RELEASE_URL`, `SUPPORTED_AGENT_TARGETS`, `BENCHMARK_FIXTURE_BOARDS`, `buildAgentMcpConfig`, `buildEasyedaViewerLinks` | Pure multi-agent native plugin config builder & `easyeda-viewer` 7-board offline preview link catalog |
| `src/core/native-agents.ts` | `NATIVE_AGENT_ADAPTERS`, `getNativeAgentAdapter`, `buildNativeAgentInvocation`, `parseNativeAgentVersion`, `buildSandboxNativeAgentPrompt`, `extractNativeAgentSummary` | Pure CLI adapter definitions, invocation command builder & output summarizer for native coding agents |
| `src/core/dual-mcp.ts` | `buildDualMcpConfigs`, `analyzeDualMcpSynergy`, `buildDualMcpClosedLoopPrompt` | Pure Dual-MCP (`lceda-pro --mcp` + `eda-bench mcp`) config generator, namespace collision analyzer & closed-loop prompt builder |
| `src/core/jlc-extension.ts` | `EDA_BENCH_EXTENSION_UUID`, `EDA_BENCH_EXTENSION_NAME`, `EDA_BENCH_EXTENSION_VERSION`, `validateExtensionUuid`, `buildCompanionExtensionManifest`, `buildCompanionEntryScript`, `buildCompanionLogoPng`, `buildCompanionEextArchive` | Pure JLCEDA Pro native `.eext` companion extension manifest, entry script & ZIP packager |
| `src/core/jlc-extension-iframe.ts` | `normalizeStudioBaseUrl`, `buildCompanionIframeHtml`, `buildCompanionLogoPng` | Pure `.eext` companion IFrame panel HTML builder & Studio URL normalizer |
| `src/core/eprj3-family.ts` | `parseEprj3Manifest`, `parseEpan2Panel`, `parseEcfgConfig`, `evaluateEprj3FamilyIntegrity`, `evaluateManufacturePackGate` | Pure `.eprj3`/`.epan2`/`.ecfg` project family integrity parser & 9-artifact manufacture pack gate |
| `src/core/jlc-native-lib.ts` | `parseJlcNativeDeviceItems`, `mergeNativeAndMirrorCatalogPart`, `summarizeNativeLibraryCoverage` | Pure dual-source JLCEDA native library + LCSC mirror part normalizer and coverage summarizer |
| `src/core/lcsc-truth.ts` | `normalizeLcscCode`, `parseJlcSearchPayload`, `normalizePackageFamily`, `arePackagesCompatible`, `evaluateLcscPartTruth` | Pure Zod-validated LCSC/JLCPCB catalog truth verifier (existence, stock, JEDEC package match, unit cost, catalog voltage derating) |
| `src/core/active-spice.ts` | `buildActivePowerChainDeck`, `parseActivePowerTrace`, `simulateActivePowerFallback`, `analyzeActivePowerTelemetry`, `buildActivePowerWaveformSeries` | Pure active-device NGspice `.MODEL`/`.SUBCKT` (SS34 Schottky + closed-loop LDO) ripple, dropout & thermal junction-temp engine |
| `src/core/zip-reader.ts` | `readZipEntries` | Pure ZIP archive reader (`fflate`) with Zip-Slip path safety |
| `src/core/gerber-parser.ts` | `parseGerberOutlineMm`, `parseExcellonDrill`, `parseGerberArchive` | Pure RS-274X Gerber layer inventory, board outline geometry (mm), and Excellon drill parser |
| `src/core/gerber-primitives.ts` | `parseGerberLayerPrimitives`, `extractGerberScene`, `mapFindingsToBoardMarkers`, `computeGerberDiffSummary` | Pure RS-274X segments/arcs/flashes/G36-G37 polygons extractor and Gerber scene re-exports |
| `src/core/gerber-scene.ts` | `extractGerberScene`, `mapFindingsToBoardMarkers`, `computeGerberDiffSummary` | Pure Gerber multi-layer scene builder, violation-to-board coordinate mapper & physical diff delta calculator |
| `src/core/dfm-parser.ts` | `decodePickAndPlaceText`, `parsePickAndPlaceBuffer`, `evaluateDfmManufacturability` | Pure UTF-16LE/UTF-8 Pick&Place spatial parser & JLCPCB DFM manufacturability gate |
| `src/core/l4-assertions.ts` | `evaluateL4TopologyBom` | Pure graph connectivity, no-short, immutable designator, and BOM spec assertions |
| `src/core/pin-contract.ts` | `parseFirmwarePinHeader`, `parsePinContractJson`, `evaluatePinContract`, `extractCrossSheetTopology`, `evaluateCrossSheetPorts` | Pure Schematic ↔ Embedded Firmware `pins.h`/JSON pin contract gate & multi-sheet cross-sheet port continuity verifier |
| `src/core/taxonomy.ts` | `classifyFailure` | Deterministic primary/secondary hardware failure classification |
| `src/core/editor-crossprobe.ts` | `mmToPcbMil`, `severityToMarkerColor`, `convertMarkerToCanvasCircle`, `extractCrossProbeTargetsFromReport`, `buildCrossProbeInvokeScript` | Pure bidirectional live-editor cross-probe coordinate converter & invoke script generator |
| `src/core/context-policy.ts` | `buildConstraintLedgerBlock`, `summarizeToolResultForManagedMode`, `compactManagedMessages` | Pure FreeHand `raw` vs `managed` context decoupling & pinned `[CONSTRAINT_LEDGER]` |
| `src/core/decision-guard.ts` | `resolveActiveDecisions`, `buildDecisionsFromTaskSpec`, `evaluatePreWriteGate`, `evaluateDecisionsAgainstNetlist`, `formatDecisionsForPrompt` | Pure `memfw`-inspired `.eprj3` object-level decision provenance & Pre-Write Intercept Gate |
| `src/eval/edd-metrics.ts` | `computeEddConfusionMetrics`, `computeLatencyPercentiles`, `buildVendorLeaderboard` | INV-EDD-1..3 confusion metrics (FPR/FNR/Precision/Recall/Abstention/ErrorRate), dual pass rates, P50/P95, Jev Cost-to-Outcome |
| `src/eval/closure-metrics.ts` | `computeClosureMetrics`, `buildVendorClosureLeaderboard`, `renderClosureMetricsMarkdown` | Pure PrimePCB-aligned physical closure metrics (`pass@1`, `avg@K`, `pass@K`, repeatable `all@K`, Post-DRC Cliff, False-Green rate, 6 failure dimensions) with 4-state `ERROR`/`INCONCLUSIVE` denominator isolation |
| `src/eval/scorecard.ts` | `renderEddScorecardMarkdown` | Calibration readiness scorecard renderer |
| `src/eval/suite-profiles.ts` | `SUITE_PROFILES`, `listSuiteProfiles`, `resolveSuiteProfile`, `extractCategoryCode`, `buildVendorCategoryHeatmap` | Named benchmark suite profiles (`smoke-3` .. `full-60`) and `T1`–`T10` vendor capability heatmap builder |
| `src/eval/run-comparator.ts` | `compareAgentRuns`, `renderAgentComparisonMarkdown`, `renderEvaluationBadgeSvg` | Dual-run A/B regression comparator, Markdown report renderer & SVG badge generator |
| `src/eval/scorecard-parser.ts` | `parseEddScorecardMarkdown`, `aggregateCalibrationSuites`, `parseCrossOsCalibrationJson`, `aggregateCrossOsCalibration`, `parseFormalCertificateJson` | Pure EDD scorecard Markdown parser, multi-suite calibration aggregator, Cross-OS JSON aggregator & formal certificate parser |
| `src/eval/skill-ab-parser.ts` | `parseSkillAbJson` | Pure parser normalizing `reports/skill-benchmark-ab.json` artifacts for Cloud Portal rendering |
| `src/eval/real-world-parser.ts` | `parseRealWorldStressJson` | Pure parser normalizing `reports/real-world-stress.json` MIT OSHW multilayer stress results |
| `src/ledger/hash-ledger.ts` | `EventLedger`, `verifyEventLedger` | Append-only SHA-256 hash-linked audit trail (`GENESIS -> headHash`) |
| `src/ledger/decision-store.ts` | `loadDecisionLedger`, `appendDecision`, `supersedeDecision` | SHA-256 hash-chained append-only hardware design decision ledger (`.eda-bench/decisions.jsonl`) |
| `src/ledger/signoff-store.ts` | `computeBoardFingerprintFromDir`, `loadSignOffLedger`, `verifySignOffLedger`, `appendSignOffAck` | SHA-256 hash-chained append-only human sign-off ledger (`.eda-bench/signoffs.jsonl`) & deterministic board directory fingerprinter |
| `src/drivers/lceda-cli.ts` | `parseVersionHeader`, `detectCli`, `evaluateSessionListEnvelope`, `LcedaCliDriver` | Cross-platform `lceda-pro`/`easyeda-pro` detection, session-list integrity evaluation and headless session watchdog |
| `src/drivers/ngspice-driver.ts` | `detectNgspice`, `NgspiceCliDriver` | Isolated batch `ngspice -b` edge driver implementing `SpiceEnginePort` with clean unavailable fallback |
| `src/drivers/lcsc-catalog.ts` | `LcscCatalogClient` | HTTP + disk-cached `jlcsearch` LCSC part catalog client with offline graceful degradation |
| `src/drivers/jlc-native-lib.ts` | `JlcNativeLibDriver`, `DualSourceLcscCatalogClient` | Native JLCEDA device library query driver and dual-source LCSC catalog merger |
| `src/drivers/eprj3-fs.ts` | `discoverEprj3Files`, `createSandboxCopy` | `.eprj3` manifest discovery and isolated sandbox snapshot lifecycle |
| `src/drivers/esch2-mutator.ts` | `overrideComponentAttrInEsch2`, `replaceTokenInEsch2`, `replaceLastTokensInEsch2` | Surgical instance-level `ATTR` & net-label mutation on `.esch2` |
| `src/judge/five-layer-judge.ts` | `judgeProject` | Orchestrates L1–L5 deterministic judge with L1 corruption short-circuit |
| `src/judge/headless-probe.ts` | `buildHeadlessProbeJs`, `HEADLESS_PROBE_JS` | Generates in-editor JLCEDA Pro headless probe script capturing L2/L3/L4/PCB artifacts and bridge exceptions |
| `src/judge/layer-evaluators.ts` | `evaluateL2Layout`, `evaluateL3Drc`, `mergePcbSyncAndFabIntoL4`, `mergePhysicsSimIntoL4`, `archiveProbeArtifacts` | Deterministic L2/L3/L4 probe evaluators and evidence artifact archiver |
| `src/judge/report-markdown.ts` | `renderJudgeReportMarkdown` | Structured Markdown judge report renderer |
| `src/judge/powertree-sim.ts` | `runAutoPowerTreeAndAnalogAudit` | Runs automatic power-tree extraction and NGspice/fallback `.ac` RC filter verification |
| `src/judge/sim-runner.ts` | `runL4SimAndDerating`, `buildAutoAuditEnhancements` | Orchestrates NGspice `.tran`/`.ac` + pure-TS fallback, SVG waveform output & BOM derating/SMT cost gate |
| `src/judge/active-lcsc-runner.ts` | `runActivePowerSimChecks`, `runLcscTruthCheck`, `buildAutoActivePowerWaveform` | Orchestrates active-device SPICE checks and LCSC catalog truth verification inside L4 |
| `src/mcp/tools.ts` | `MCP_TOOLS`, `executeMcpTool` | 24 MCP tool schemas & handlers (`eda_doctor` .. `eda_closure_metrics`) |
| `src/mcp/resources-prompts.ts` | `MCP_RESOURCES`, `MCP_PROMPTS`, `readMcpResource`, `getMcpPrompt` | 4 read-only MCP Resources (`eda-bench://*`) and 6 workflow Prompts |
| `src/mcp/stdio-server.ts` | `MCP_SUPPORTED_PROTOCOL_VERSIONS`, `MCP_SERVER_INFO`, `createSdkMcpServer`, `handleMcpRequest`, `createMcpStdioServer` | `@modelcontextprotocol/sdk` JSON-RPC 2.0 stdio MCP server supporting NDJSON and `Content-Length` framing |
| `src/providers/presets.ts` | `VENDOR_PRESETS`, `resolveProviderConfig`, `ProviderInfraError` | 26 global vendor configurations (24+ independent model families) and Jev token pricing |
| `src/providers/http-client.ts` | `HttpLlmProvider`, `ProviderInfraError` | Vercel AI SDK v7 multi-protocol LLM provider adapter with HTTP 400 Prompt-JSON fallback |
| `src/providers/vision-inspector.ts` | `listVisionVendors`, `inspectBoardImagesWithVlm` | Multimodal VLM real-board photo inspector for Sim-to-Real AOI silkscreen/BOM verification |
| `src/runners/reference-harness.ts` | `runReferenceHarness` | Multi-turn tool harness with pluggable `LlmProviderPort`, Pre-Write Decision Gate & `raw`/`managed` ablation |
| `src/runners/skill-benchmark.ts` | `runSkillAbBenchmark` | Dual-sandbox `baseline` vs `with-skill` A/B runner with `Trace2Skill` rule synthesis |
| `src/runners/suite-runner.ts` | `runEvaluationSuite`, `compareRunsFromDisk` | Batch suite runner with `--resume` checkpointing and on-disk A/B run comparator |
| `src/runners/editor-locator.ts` | `locateInLiveEditor` | Bidirectional live JLCEDA Pro GUI canvas cross-probe locator & marker clearer |
| `src/runners/repair-orchestrator.ts` | `runGuardedRepairLoop` | `Conductor`-inspired Verify → Diff-Gate Rollback → Targeted Repair closed-loop orchestrator |
| `src/runners/byo-agent.ts` | `runByoAgent` | External CLI / community Skill sandbox runner |
| `src/runners/closure-collector.ts` | `collectClosureFromRunsDir` | Shared fail-closed closure trial & audit-summary collector for CLI and MCP (never silently drops corrupt/unreadable JSON) |
| `src/runners/decision-runner.ts` | `checkProjectAgainstDecisions` | Verifies any `.eprj3` project against a SHA-256 decision ledger via isolated sandbox audit |
| `src/runners/project-auditor.ts` | `auditProject` | One-command task-agnostic `.eprj3` auditor with isolated sandbox, power-tree/fab-signoff & portable HTML certificate |
| `src/runners/quickstart.ts` | `runQuickstartTour` | Zero-friction 5-step onboarding & Mass Review verification tour (`eda-bench quickstart`) |
| `src/runners/diff-judge.ts` | `runDiffJudge` | Dual-version hardware PR regression diff judge with isolated base/head sandboxes and dual SHA-256 ledgers |
| `src/runners/kicad-importer.ts` | `importKicadProject` | Official `kicad-to-easyeda-eprj3` bridge runner with automatic `.epcb2`/`.esch2` schema repair |
| `src/runners/bom-verifier.ts` | `verifyProjectBomWithLcsc` | Dual-source native JLC library + LCSC catalog BOM truth runner |
| `src/runners/manufacture-exporter.ts` | `auditEprj3FamilyFromDisk`, `exportManufacturePack` | `.eprj3` family auditor and chunked 9-artifact manufacture pack exporter (Gerber/PnP/BOM/ODB++/STEP/PDF/iBOM) |
| `src/runners/pcba-packager.ts` | `exportVerifiedPcbaPack`, `verifyPcbaPackZip` | Gated verified JLCPCB PCBA release pack ZIP exporter (DNP-stripped BOM/PnP + SHA-256 manifest + receipt) & offline tamper verifier |
| `src/runners/dual-mcp-verifier.ts` | `probeStdioMcpServer`, `verifyDualMcpLive` | Live JSON-RPC handshake verifier for Dual-MCP (`lceda-pro --mcp` + `eda-bench mcp`) |
| `src/runners/watch-runner.ts` | `discoverActiveJlcGuiProjects`, `startEprj3Watch` | Non-destructive desktop GUI session discovery & real-time filesystem watch runner |
| `src/runners/extension-packager.ts` | `verifyEntryBundleExports`, `buildCompanionEextPackage`, `installCompanionEextIntoJlc`, `uninstallCompanionEextFromJlc` | Native `.eext` companion extension build, install, activation and uninstall lifecycle runner |
| `src/runners/native-agent-runner.ts` | `detectNativeAgents`, `runNativeAgentInSandbox` | Local native CLI coding agent detector & isolated sandbox execution runner for Studio |
| `src/runners/board-photo-runner.ts` | `runBoardPhotoInspection`, `runMultiTileBoardInspection`, `resolveReferenceContractById`, `verifyBoardUnified` | Real-board optical AOI runner and unified design + fab-signoff + LCSC + photo gate verifier |
| `src/tasks/external-loader.ts` | `applyDeclarativeFaultRecipe`, `materializeExternalTask`, `loadExternalTasksFromDir`, `resolveTaskRegistry`, `buildFuzzedTaskForBoard` | Declarative JSON task-pack hot-loader (`--tasks-dir`) & seeded fuzz task materializer |
| `src/tasks/t10-ecosystem-tasks.ts` | `BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT`, `T10_ECOSYSTEM_TASKS` | 4-layer industrial SI/PI/EMC, active SPICE & LCSC truth benchmark task definitions (`T10`) |
| `src/tasks/registry.ts` | `TASK_REGISTRY`, `findTask` | Unified 60-task registry aggregated from modular per-board specs (`T1`–`T10` across 7 boards) |
| `src/report/audit-certificate.ts` | `renderAuditCertificateHtml` | Self-contained Precision Paper HTML audit certificate with embedded PNG, Gerber stackup & SHA-256 fingerprint |
| `src/report/brand-assets.ts` | `JLCEDA_LOGO_CN_LIGHT_URI`, `JLCEDA_LOGO_CN_DARK_URI`, `JLCEDA_LOGO_EN_LIGHT_URI`, `JLCEDA_LOGO_EN_DARK_URI`, `renderJlcedaEcosystemLockup` | Embedded JLCEDA brand lockup SVG assets for light/dark CN/EN reports and portals |
| `src/report/diff-report.ts` | `renderHardwareDiffMarkdown`, `renderHardwareDiffHtml` | PR-comment Markdown & side-by-side HTML hardware regression review report with visual Gerber diff overlay |
| `src/report/gerber-viewer.ts` | `renderGerberStackupWidget`, `renderGerberViewerWidget`, `renderGerberDiffViewerWidget`, `renderStandaloneGerberViewerHtml` | Interactive HTML5 Canvas Gerber Layer Viewer, `@tracespace/core` stackup widget & Before/After Diff Overlay |
| `src/report/collector.ts` | `collectTrialSummaries`, `collectTrialEvidenceBundle`, `collectOracleLabeledTrials` | Trial summary, L1–L5 findings, SHA-256 ledger head, and content-deduplicated PNG collector |
| `src/report/html-editorial.ts` | `renderMarkdownLeaderboard`, `renderHtmlLeaderboard`, `generateReports` | Precision Paper offline HTML Evidence Workbench (drawer + filters + Chart.js) & Pareto SVG |
| `src/report/portal-pages.ts` | `renderTaskCatalogHtml`, `renderCalibrationPortalHtml` | GitHub Pages bilingual 60-task catalog browser & data-driven EDD / Cross-OS / Formal / Real-World / Skill A/B portal pages |
| `src/report/portal-builder.ts` | `buildPortalSite` | Multi-page bilingual static portal generator (`/` and `/en/`) reading live scorecards, certificates and task registry |
| `src/report/portal-styles.ts` | `PORTAL_BRAND_MARK_SVG`, `PORTAL_ENV_BADGE_HTML`, `renderPortalBrandLockup`, `buildPortalNavPills`, `buildPortalLangSwitch`, `renderPortalFooter`, `PORTAL_BASE_CSS`, `PORTAL_THEME_SYNC_JS` | Shared bilingual Cloud Portal v9 chrome, navigation, CSS tokens and theme-sync runtime |
| `src/report/workbench-script.ts` | `WORKBENCH_DRAWER_CSS`, `WORKBENCH_CLIENT_JS` | Client-side interactive table filter, sort and L1–L5 evidence drawer bundle for HTML leaderboards |
| `src/studio/server.ts` | `createStudioApp`, `createStudioHandler`, `startStudioServer` | Loopback (`127.0.0.1`) Hono + `@hono/node-server` + SSE server for `eda-bench studio` (v4.6) |
| `src/studio/studio-ui.ts` | `renderStudioHtml` | Self-contained Studio v4.6 interactive Native Agent & Board Workbench SPA HTML |
| `src/studio/ui-app.ts` | `STUDIO_APP_JS` | Client-side Studio v4.6 Kanban, Native Agent sandbox, live watch & diagnostic drawer controller |
| `src/studio/ui-styles.ts` | `STUDIO_CSS` | Studio v4.6 industrial instrument stylesheet (dark/light themes, responsive grid) |
| `src/studio/ui-vision-canvas.ts` | `VISION_CANVAS_JS` | Interactive real-board photo pan/zoom, ROI crop and BOM-to-silkscreen overlay canvas script |
| `src/studio/job-bus.ts` | `StudioJobBus` | In-memory job lifecycle state and replayable SSE event stream bus for Studio long-running operations |
| `src/studio/upload-store.ts` | `getStudioUploadsRoot`, `saveUploadedProjectZip`, `listUploadedProjects`, `saveUploadedBoardPhoto`, `listUploadedBoardPhotos`, `findUploadedBoardPhoto` | Safe upload persistence for user `.eprj3` ZIP archives and real-board AOI photos |
| `src/studio/routes-ecosystem.ts` | `buildEcosystemIntegrationKit` | Studio ecosystem route payload builder (MCP configs, Dual-MCP, Companion `.eext`, Multi-Agent kit) |
| `src/studio/routes-vision.ts` | `registerUploadAndVisionRoutes` | Studio HTTP endpoints for project ZIP upload, real-board photo upload and VLM AOI inspection |
| `src/studio/workspace-store.ts` | `extractOptionalAuditExtras`, `resolveStudioWaveformSelection`, `clearWorkspaceWaveformMirror`, `mergeCleanupWarnings`, `syncAndListWorkspaces`, `loadWorkspace`, `saveWorkspace`, `updateWorkspaceAtomic`, `computeWorkspaceScorecard`, `extractBoardTruthBomFromArtifacts`, `getWorkspacesRevision`, `syncVerifyBoardToStudioWorkspace` | Atomic workspace persistence, artifact sync and unified scorecard computation for Studio |
| `src/studio/routes-workspaces.ts` | `registerWorkspaceRoutes` | Studio HTTP endpoints for workspace CRUD, native agent runs, audits, fabrication verification & verified ZIP export |
| `src/studio/routes-watch.ts` | `registerWatchRoutes` | Studio HTTP endpoints for desktop JLCEDA GUI session discovery, attach, live watch SSE and cross-probe locate |
| `src/cli/args.ts` | `parseCliArgs` | Typed CLI flag and positional argument parser (`commander`-compatible interface) |
| `src/cli/commands.ts` | `printHelp`, `dispatchCommand` | Thin CLI command router mapping subcommands to runners and standardized exit codes (`0`/`1`/`2`) |

### 2.1 Type-Only, Entrypoint & Board-Spec Modules

- **Type-Only Core Modules (0 runtime exports, verified in `dist/`)**: `src/core/types.ts`, `src/core/pcb-types.ts`, `src/core/sim-types.ts`.
- **Top-Level Entrypoints**: `src/cli.ts` (executable binary wrapper), `src/index.ts` (public barrel re-export).
- **Per-Board Task Specs**: `src/tasks/boards/*.ts` (aggregated and re-exported via `src/tasks/registry.ts`).
- **Internal Helpers**: Individual modules MAY export small internal helper symbols needed by sibling modules or regression tests without weakening the required public exports in Section 2; every module under `src/core/` and `src/eval/` (outside the type-only set above) MUST be registered in Section 2.

---

## 3. SDD / EDD / NDD Verification Matrix

| Pillar | Automated Gate | Passing Condition |
|---|---|---|
| **SDD** | `src/test/sdd-architecture.test.ts` | Zero forbidden imports in `src/core/` & `src/eval/`; bidirectional parity between `SPEC-01` Section 2 and `expectedExports`; all non-type-only `src/core/` & `src/eval/` modules registered; 100% of Section 2 exports present in `dist/` |
| **EDD** | `src/test/edd-metrics.test.ts` + `eda-bench edd-eval` | `INV-EDD-1..3` hold; Oracle scorecard reports `FPR = 0%`, `FNR = 0%`, `infraErrorRate = 0%` |
| **NDD** | `src/test/ndd-negative.test.ts` | All negative/adversarial faults (CLI crash, real `withHeadlessSession` cleanup on `invokeCode`/`onOpen`/cancel/close failure, HTTP 429, tampered SHA-256 chain, real corrupted `.esch2`, power short, context overflow) produce exact expected `ERROR`/`FAIL` isolation |
