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
- **INV-SDD-3 (1:1 Export Contract)**: Every canonical module and exported symbol listed in Section 2 MUST match compiled `dist/` exports 1:1 (verified automatically in CI by `sdd-architecture.test.ts`).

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
| `src/core/pcb-deep-rules.ts` | `evaluateDeepPcbRules` |
| `src/core/pcb-spatial-si.ts` | `computeMicrostripImpedanceOhm`, `computeDiffPairImpedanceOhm`, `detectBodyCollisionsIndexed`, `detectSilkscreenOnPadsIndexed`, `detectRefPlaneSplitCrossings`, `detectAcuteAngleTraps` |
| `src/core/pcb-stackup.ts` | `parseEpcb2StackupSummary` |
| `src/core/kicad-bridge.ts` | `normalizeConvertedEpcb2` |
| `src/core/tracespace-render.ts` | `renderGerberStackupSvgs` | Pure industrial PCB rule evaluator (IPC-2221B ampacity, copper pour plane, differential pair symmetry, body collision, silk-on-pad) |
| `src/core/repair-loop.ts` | `decideRepairLoopStep`, `computeRepairConvergenceMetrics` | Pure `Conductor`-inspired closed-loop convergence, regression rollback decision & `pass@1` telemetry |
| `src/core/spice-sim.ts` | `parseEngineeringValue`, `exportSpiceNetlist`, `solveLinearDcMna`, `evaluatePhysicsSimulation` | Pure zero-dep MNA DC linear solver, SPICE `.cir` exporter, I2C rise-time & 555 RC physics gate (`L4-SIM`) |
| `src/core/waveform-sim.ts` | `buildRcSpiceDeck`, `parseNgspicePrintTable`, `measureRiseTimeNs`, `measureAcCutoffHz`, `simulateTransientFallback`, `simulateAcBodeFallback`, `renderWaveformSvg` | Pure NGspice `.tran`/`.ac` deck generator, stdout table parser, analytical fallback solver & zero-dep inline SVG waveform plotter |
| `src/core/bom-derating.ts` | `parseComponentRatings`, `evaluateBomDeratingAndCost` | Pure BOM electrical derating (capacitor `V_rated >= 1.5x`, resistor `P_diss <= 50%`) & JLCPCB Basic/Extended SMT feeder cost auditor |
| `src/core/lcsc-truth.ts` | `normalizeLcscCode`, `parseJlcSearchPayload`, `normalizePackageFamily`, `arePackagesCompatible`, `evaluateLcscPartTruth` | Pure Zod-validated LCSC/JLCPCB catalog truth verifier (existence, stock, JEDEC package match, unit cost, catalog voltage derating) |
| `src/core/active-spice.ts` | `buildActivePowerChainDeck`, `parseActivePowerTrace`, `simulateActivePowerFallback`, `analyzeActivePowerTelemetry`, `buildActivePowerWaveformSeries` | Pure active-device NGspice `.MODEL`/`.SUBCKT` (SS34 Schottky + closed-loop LDO) ripple, dropout & thermal junction-temp engine |
| `src/core/zip-reader.ts` | `readZipEntries` | Pure zero-dependency ZIP archive reader (STORED + DEFLATE via `node:zlib`) |
| `src/core/gerber-parser.ts` | `parseGerberOutlineMm`, `parseExcellonDrill`, `parseGerberArchive` | Pure RS-274X Gerber layer inventory, board outline geometry (mm), and Excellon drill parser |
| `src/core/gerber-primitives.ts` | `parseGerberLayerPrimitives`, `extractGerberScene`, `mapFindingsToBoardMarkers`, `computeGerberDiffSummary` | Pure RS-274X segments/arcs/flashes/G36-G37 polygons extractor, violation-to-coordinate mapper & physical Gerber diff delta calculator |
| `src/core/dfm-parser.ts` | `decodePickAndPlaceText`, `parsePickAndPlaceBuffer`, `evaluateDfmManufacturability` | Pure UTF-16LE/UTF-8 Pick&Place spatial parser & JLCPCB DFM manufacturability gate |
| `src/core/l4-assertions.ts` | `evaluateL4TopologyBom` | Pure graph connectivity, no-short, immutable designator, and BOM spec assertions |
| `src/core/pin-contract.ts` | `parseFirmwarePinHeader`, `parsePinContractJson`, `evaluatePinContract`, `extractCrossSheetTopology`, `evaluateCrossSheetPorts` | Pure Schematic ↔ Embedded Firmware `pins.h`/JSON pin contract gate & multi-sheet cross-sheet port continuity verifier |
| `src/core/taxonomy.ts` | `classifyFailure` | Deterministic primary/secondary hardware failure classification |
| `src/core/context-policy.ts` | `buildConstraintLedgerBlock`, `summarizeToolResultForManagedMode`, `compactManagedMessages` | Pure FreeHand `raw` vs `managed` context decoupling & pinned `[CONSTRAINT_LEDGER]` |
| `src/core/decision-guard.ts` | `resolveActiveDecisions`, `buildDecisionsFromTaskSpec`, `evaluatePreWriteGate`, `evaluateDecisionsAgainstNetlist`, `formatDecisionsForPrompt` | Pure `memfw`-inspired `.eprj3` object-level decision provenance & Pre-Write Intercept Gate |
| `src/eval/edd-metrics.ts` | `computeEddConfusionMetrics`, `computeLatencyPercentiles`, `buildVendorLeaderboard` | INV-EDD-1..3 confusion metrics (FPR/FNR/Precision/Recall/Abstention/ErrorRate), dual pass rates, P50/P95, Jev Cost-to-Outcome |
| `src/eval/scorecard.ts` | `renderEddScorecardMarkdown` | Calibration readiness scorecard renderer |
| `src/eval/scorecard-parser.ts` | `parseEddScorecardMarkdown`, `aggregateCalibrationSuites`, `parseCrossOsCalibrationJson`, `aggregateCrossOsCalibration` | Pure EDD scorecard Markdown parser, multi-suite calibration aggregator, and Cross-OS JSON calibration parser/aggregator |
| `src/ledger/hash-ledger.ts` | `EventLedger`, `verifyEventLedger` | Append-only SHA-256 hash-linked audit trail (`GENESIS -> headHash`) |
| `src/ledger/decision-store.ts` | `loadDecisionLedger`, `appendDecision`, `supersedeDecision` | SHA-256 hash-chained append-only hardware design decision ledger (`.eda-bench/decisions.jsonl`) |
| `src/drivers/lceda-cli.ts` | `detectCli`, `LcedaCliDriver` | Cross-platform `lceda-pro`/`easyeda-pro` detection and headless session watchdog |
| `src/drivers/ngspice-driver.ts` | `detectNgspice`, `NgspiceCliDriver` | Isolated batch `ngspice -b` edge driver implementing `SpiceEnginePort` with clean unavailable fallback |
| `src/drivers/eprj3-fs.ts` | `discoverEprj3Files`, `createSandboxCopy` | `.eprj3` manifest discovery and isolated sandbox snapshot lifecycle |
| `src/drivers/esch2-mutator.ts` | `overrideComponentAttrInEsch2`, `replaceTokenInEsch2`, `replaceLastTokensInEsch2` | Surgical instance-level `ATTR` & net-label mutation on `.esch2` |
| `src/judge/five-layer-judge.ts` | `judgeProject` | Orchestrates L1–L5 deterministic judge with L1 corruption short-circuit |
| `src/judge/sim-runner.ts` | `runL4SimAndDerating`, `buildAutoAuditEnhancements` | Orchestrates NGspice `.tran`/`.ac` + pure-TS fallback, SVG waveform output & BOM derating/SMT cost gate |
| `src/mcp/tools.ts` | `MCP_TOOLS`, `executeMcpTool` | Zero-dependency MCP tool schemas & handlers (`eda_doctor`, `eda_list_tasks`, `eda_audit_project`, `eda_judge_task`, `eda_verify_ledger`, `eda_edd_scorecard`) |
| `src/mcp/stdio-server.ts` | `handleMcpRequest`, `createMcpStdioServer` | JSON-RPC 2.0 stdio MCP server supporting NDJSON and `Content-Length` framing |
| `src/providers/presets.ts` | `VENDOR_PRESETS`, `resolveProviderConfig` | 17 global vendor configurations (16+ independent model families) and Jev token pricing |
| `src/providers/http-client.ts` | `HttpLlmProvider`, `ProviderInfraError` | OpenAI-compatible / Anthropic Messages / Gemini Generate protocol adapter |
| `src/runners/reference-harness.ts` | `runReferenceHarness` | Multi-turn tool harness with pluggable `LlmProviderPort`, Pre-Write Decision Gate & `raw`/`managed` ablation |
| `src/runners/repair-orchestrator.ts` | `runGuardedRepairLoop` | `Conductor`-inspired Verify → Diff-Gate Rollback → Targeted Repair closed-loop orchestrator |
| `src/runners/byo-agent.ts` | `runByoAgent` | External CLI / community Skill sandbox runner |
| `src/runners/decision-runner.ts` | `checkProjectAgainstDecisions` | Verifies any `.eprj3` project against a SHA-256 decision ledger via isolated sandbox audit |
| `src/runners/project-auditor.ts` | `auditProject` | One-command task-agnostic `.eprj3` auditor with isolated sandbox & portable HTML certificate |
| `src/runners/quickstart.ts` | `runQuickstartTour` | Zero-friction 5-step onboarding & Mass Review verification tour (`eda-bench quickstart`) |
| `src/runners/diff-judge.ts` | `runDiffJudge` | Dual-version hardware PR regression diff judge with isolated base/head sandboxes and dual SHA-256 ledgers |
| `src/tasks/external-loader.ts` | `applyDeclarativeFaultRecipe`, `loadExternalTasksFromDir`, `resolveTaskRegistry`, `buildFuzzedTaskForBoard` | Declarative JSON task-pack hot-loader (`--tasks-dir`) & seeded fuzz task materializer |
| `src/tasks/registry.ts` | `TASK_REGISTRY`, `findTask` | Unified 40-task registry aggregated from modular per-board specs (T1–T10 across 6 boards) |
| `src/report/audit-certificate.ts` | `renderAuditCertificateHtml` | Self-contained Claude.app Editorial HTML audit certificate with embedded PNG & SHA-256 fingerprint |
| `src/report/diff-report.ts` | `renderHardwareDiffMarkdown`, `renderHardwareDiffHtml` | PR-comment Markdown & side-by-side HTML hardware regression review report with visual Gerber diff overlay |
| `src/report/gerber-viewer.ts` | `renderGerberViewerWidget`, `renderGerberDiffViewerWidget`, `renderStandaloneGerberViewerHtml` | Zero-dependency interactive HTML5 Canvas Gerber Layer Viewer & Red/Green Before/After Diff Overlay |
| `src/report/collector.ts` | `collectTrialSummaries`, `collectTrialEvidenceBundle`, `collectOracleLabeledTrials` | Trial summary, L1–L5 findings, SHA-256 ledger head, and content-deduplicated PNG collector |
| `src/report/html-editorial.ts` | `renderMarkdownLeaderboard`, `renderHtmlLeaderboard`, `generateReports` | Claude.app Editorial zero-dependency HTML v2 Evidence Workbench (drawer + filters) & Pareto SVG |
| `src/report/portal-pages.ts` | `renderTaskCatalogHtml`, `renderCalibrationPortalHtml` | GitHub Pages v3 interactive 26-task catalog browser & data-driven EDD + Cross-OS calibration / CLI-MCP-Action builder |
| `src/report/portal-builder.ts` | `buildPortalSite` | Multi-page static portal generator reading live EDD scorecards, Cross-OS JSON reports, task registry, and vendor presets |
| `src/studio/server.ts` | `createStudioHandler`, `startStudioServer` | Zero-dependency loopback (`127.0.0.1`) `node:http` + SSE server for `eda-bench studio` (live audit, 36-task Oracle runner, `memfw` decision ledger CRUD) |
| `src/studio/studio-ui.ts` | `renderStudioHtml` | Self-contained Claude.app Editorial interactive Studio Web Workbench SPA |

---

## 3. SDD / EDD / NDD Verification Matrix

| Pillar | Automated Gate | Passing Condition |
|---|---|---|
| **SDD** | `src/test/sdd-architecture.test.ts` | Zero forbidden imports in `src/core/` & `src/eval/`; 100% of Section 2 exports present |
| **EDD** | `src/test/edd-metrics.test.ts` + `eda-bench edd-eval` | `INV-EDD-1..3` hold; Oracle scorecard reports `FPR = 0%`, `FNR = 0%`, `infraErrorRate = 0%` |
| **NDD** | `src/test/ndd-negative.test.ts` | All negative/adversarial faults (CLI crash, HTTP 429, tampered SHA-256 chain, corrupt `.esch2`, power short, context overflow) produce exact expected `ERROR`/`FAIL` isolation |
