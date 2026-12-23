# EDA-Bench 模块化分层架构（SDD / EDD / NDD / AIDD）

本仓库严格遵循四套工程规范（位于 [`docs/specs/`](./specs/)）并由 [`src/test/sdd-architecture.test.ts`](../src/test/sdd-architecture.test.ts) 与 [`AGENTS.md`](../AGENTS.md) 机械化守门：

- **SDD（Spec-Driven Development）**：[`SPEC-01-modular-architecture.md`](./specs/SPEC-01-modular-architecture.md) — 分层单向依赖 DAG、`src/core/` 与 `src/eval/` 零 I/O 纯净度检查（`INV-SDD-1`）、18 个规范模块 1:1 导出核验（`INV-SDD-3`）。
- **EDD（Eval-Driven Development）**：[`SPEC-02-edd-four-state-judge.md`](./specs/SPEC-02-edd-four-state-judge.md) — 四态混淆矩阵（`INV-EDD-1..2`）、双分母排行榜纪律（决断通过率 vs 端到端可用率，`INV-EDD-3`）、`calibrationReady` 校准门禁（`INV-EDD-4`）与 `eda-bench edd-eval`。
- **NDD（Negative & Nondeterminism-Driven Isolation）**：[`SPEC-03-ndd-negative-isolation.md`](./specs/SPEC-03-ndd-negative-isolation.md) — `EdaDriverPort` / `LlmProviderPort` 端口隔离（`INV-NDD-1`）、离线全负向故障注入与防篡改哈希链测试（`INV-NDD-2`）。
- **AIDD（AI-Driven Development）**：[`SPEC-04-aidd-agent-ergonomics.md`](./specs/SPEC-04-aidd-agent-ergonomics.md) — 机器可读零 ANSI JSON CLI、`AGENTS.md`、核心模块 ≤ 420 LOC 约束（`INV-AIDD-2`）与 <1s 离线全量门禁。

## 模块分层图

```text
src/
├── index.ts                 # Public SDK barrel
├── cli.ts + cli/            # Thin CLI entrypoint & command dispatcher
├── core/                    # PURE deterministic domain (ZERO fs/child_process/fetch)
│   ├── types.ts             # Canonical 4-state types & EdaDriverPort / LlmProviderPort
│   ├── verdict.ts           # aggregateVerdict & weighted deterministic score
│   ├── netlist-parser.ts    # Pure JLCEDA v2.0.0 .enet JSON & BOM CSV parsers
│   ├── l4-assertions.ts     # Topology, no-short, immutable-zone & BOM evaluator
│   ├── taxonomy.ts          # Deterministic Failure Taxonomy classifier
│   └── context-policy.ts    # FreeHand raw/managed compaction & [CONSTRAINT_LEDGER]
├── eval/                    # PURE EDD metrics & calibration scorecard
│   ├── edd-metrics.ts       # TP/FP/TN/FN, FPR/FNR, P50/P95, Dual PassRate, Jev $/PASS
│   └── scorecard.ts         # Markdown EDD Calibration Scorecard
├── ledger/                  # Tamper-evident SHA-256 hash-linked EventLedger
├── drivers/                 # Nondeterministic EDA CLI edge (lceda-cli, eprj3-fs, esch2-mutator)
├── providers/               # Nondeterministic LLM HTTP edge (12 presets + OpenAI/Anthropic/Gemini)
├── judge/                   # 5-layer orchestrator (headless-probe, layer-evaluators, five-layer-judge)
├── runners/                 # Reference Harness (raw/managed) + BYO-Agent runner
├── tasks/                   # Modular board specs (boards/board-*.ts) + 12-task registry
├── report/                  # Run collector + Claude.app Editorial HTML/MD leaderboard
└── test/                    # sdd-architecture, edd-metrics, ndd-negative, core-parser-l4
```
