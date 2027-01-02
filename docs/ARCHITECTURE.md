# EDA-Bench 模块化分层架构（SDD / EDD / NDD / AIDD）

本仓库（`v1.0.0-rc1` · `v1.3` 物理闭环增强）严格遵循四套工程规范（位于 [`docs/specs/`](./specs/)）并由 [`src/test/sdd-architecture.test.ts`](../src/test/sdd-architecture.test.ts)、[`AGENTS.md`](../AGENTS.md) 与 **5 引擎形式化验证套件**（`formal/`：**Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件**）机械化守门：

- **SDD（Spec-Driven Development）**：[`SPEC-01-modular-architecture.md`](./specs/SPEC-01-modular-architecture.md) — 分层单向依赖 DAG、`src/core/` 与 `src/eval/` 零 I/O 纯净度检查（`INV-SDD-1`）、**134 个规范导出模块**（含 `src/core/pcb-copper-graph.ts`、`src/runners/closure-collector.ts`，另含 3 个纯类型定义核心模块，共 137 个非测试源码模块）与 `dist/` 1:1 双向导出核验（`INV-SDD-3`）。
- **EDD（Eval-Driven Development）**：[`SPEC-02-edd-four-state-judge.md`](./specs/SPEC-02-edd-four-state-judge.md) — 四态混淆矩阵（`INV-EDD-1..2`）、双分母排行榜纪律（决断通过率 vs 端到端可用率，`INV-EDD-3`）、`calibrationReady` 校准门禁（`INV-EDD-4`）、PrimePCB 对齐闭环指标并排输出（四态决断 + Fixed-K 对照），以及冻结的 **Wave 0 放行门禁与退出码真值表**（`BLOCKED_ERROR`→`2`、`BLOCKED_FAIL`→`1`、`BLOCKED_INCONCLUSIVE`→`2`、`NEEDS_SIGN_OFF`→`1`、`READY`→`0`）。
- **NDD（Negative & Nondeterminism-Driven Isolation）**：[`SPEC-03-ndd-negative-isolation.md`](./specs/SPEC-03-ndd-negative-isolation.md) — `EdaDriverPort` / `LlmProviderPort` / `SpiceEnginePort` 端口隔离（`INV-NDD-1`）、离线全负向故障注入、fail-closed 归集与防篡改哈希链测试（`INV-NDD-2`）。
- **AIDD（AI-Driven Development）**：[`SPEC-04-aidd-agent-ergonomics.md`](./specs/SPEC-04-aidd-agent-ergonomics.md) — 全数据命令成功与参数错误（退出码 `2`）均输出零 ANSI 纯净 UTF-8 JSON、`AGENTS.md`、核心层单文件 `<= 420 LOC` 与受审白名单依赖（`INV-AIDD-2`，0 已知漏洞）、**`< 2.0s` 极速纯核心门禁（`npm run test:fast`，CI 由 `node scripts/run-fast-gate.mjs --max-ms 2000` 强守）**与全量离线单测 + 集成套件（`npm test`）。

## 模块分层图（134 个规范导出模块 + 3 个纯类型模块 = 137 源码模块）

```text
src/
├── index.ts                 # Public SDK barrel
├── cli.ts + cli/ (2)        # Thin CLI entrypoint, typed args parser & exit-code 0/1/2 JSON router
├── core/ (57 + 3 types)     # PURE deterministic domain (ZERO fs/child_process/fetch; INV-SDD-1)
│   ├── types.ts, pcb-types.ts, sim-types.ts  # Type-only canonical contracts (0 runtime exports)
│   ├── verdict.ts, l4-assertions.ts, taxonomy.ts, context-policy.ts, decision-guard.ts, repair-loop.ts
│   ├── netlist-parser.ts, pin-contract.ts, gerber-parser.ts, gerber-primitives.ts, gerber-scene.ts, dfm-parser.ts
│   ├── pcb-evaluator.ts, pcb-layout-quality.ts, pcb-geometry-deep.ts, pcb-deep-rules.ts, pcb-spatial-si.ts, pcb-stackup.ts
│   ├── pcb-copper-graph.ts  # Pure 3D copper connectivity graph & exact KCL nodal DC conductance solver
│   ├── geometry-guard.ts, mechanical-fit.ts, post-layout-parasitics.ts, error-catalog-closure.ts  # v1.3 physical closure (18 diagnostic codes)
│   ├── mna-solver.ts, spice-sim.ts, waveform-sim.ts, active-spice.ts, power-tree.ts
│   ├── bom-derating.ts, bom-optimizer.ts, fab-verify.ts, signoff-ack.ts, auto-board-rules.ts, fix-planner.ts
│   └── lcsc-truth.ts, jlc-native-lib.ts, kicad-bridge.ts, eprj3-family.ts, dual-mcp.ts, jlc-extension*.ts, board-vision.ts, ...
├── eval/ (8)                # PURE EDD & PrimePCB-aligned closure metrics, scorecards, parsers & run comparator
│   ├── edd-metrics.ts, closure-metrics.ts, scorecard.ts, suite-profiles.ts, run-comparator.ts
│   └── scorecard-parser.ts, skill-ab-parser.ts, real-world-parser.ts
├── ledger/ (3)              # Tamper-evident SHA-256 hash-linked EventLedger, decision-store & signoff-store
├── drivers/ (6)             # Nondeterministic EDA / NGspice / LCSC / native-lib / .eprj3 filesystem edge
├── providers/ (3)           # Nondeterministic LLM / VLM HTTP edge (26 vendor presets via Vercel AI SDK v7)
├── judge/ (7)               # 5-layer orchestrator (headless-probe, layer-evaluators, active/power-tree/sim runners)
├── mcp/ (3)                 # @modelcontextprotocol/sdk stdio MCP Server (24 MCP Tools + 4 Resources + 6 Prompts; Dual-MCP 共 27 工具)
├── runners/ (20)            # Reference Harness, BYO-Agent, closure-collector (fail-closed), pcba-packager, diff-judge,
│                            # project-auditor, repair-orchestrator, skill-benchmark, suite-runner, watch, locate, ...
├── tasks/ (3 + 9 boards)    # 60 道分级任务（7 块真实 .eprj3 硬件板 × T1–T10）+ declarative loader & seeded fuzzing
├── report/ (10)             # Precision Paper HTML/MD leaderboard, audit certificates, Gerber viewer & Cloud Portal v9
├── studio/ (12)             # Loopback Hono/SSE Studio v4.6 Native Agent, Sign-Off & Physical Closure Workbench
└── test/                    # Sub-2s pure-core fast gate (npm run test:fast) + full offline CLI/MCP/Studio suite (npm test)

formal/                      # Isolated 5-engine formal verification (0 extra package.json runtime deps)
├── lean/                    # Lean 4 · 23 定理 0 sorry（含 Theorem 21–23 统一 5 态放行门禁全序与 physError 闭环）
├── z3/                      # Z3 SMT · 9 证明 + memfw UNSAT Core
├── quint/                   # Quint · 2,000 traces × 12 steps · 0 violations
├── tla/                     # TLA+ TLC · 1,285 states / 141 distinct / depth 7 · 0 errors
└── hypothesis/              # Hypothesis · 21 套件直测编译产物 dist/（含 Suite 19 32+960-cell 门禁、Suite 20 KCL/Fixed-K & Suite 21 R3 铜皮不变量）
```

## 快速验证门禁

- **极速纯核心门禁（`< 2.0s`）**：`npm run typecheck && npm run build && node scripts/run-fast-gate.mjs --max-ms 2000`（执行 `package.json` `test:fast`，验证 SDD/EDD/NDD/AIDD、形式化回归与全部纯核心引擎）。
- **全量离线单测与集成套件**：`npm test`（包含 CLI 子进程退出码/JSON 确定性、fail-closed 归集、MCP 24T+4R+6P 与 Studio v4.6 集成测试，零网络且无需桌面 EDA 客户端）。
- **文档指标与隐私守护**：`node scripts/sync-doc-metrics.mjs --check`（校验全部 11 份核心与历史基线文档）。
