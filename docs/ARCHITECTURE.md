# EDA-Bench 架构说明（M2 完整版）

## 1. 整体架构与数据流

```
用户 / 12 家大模型 (run-model) / 第三方社区 Skill (run-byo)
  │
  ▼
eda-bench CLI (src/cli.ts)
  ├─ createSandboxCopy() ──► ~/Documents/LCEDA-Pro/projects/_eda_bench_sandbox/<runId>/
  ├─ EventLedger (SHA-256) ► <outDir>/events.jsonl（prevHash -> hash 防篡改链，可 verify-ledger 验签）
  ├─ Reference Harness (src/harness.ts + src/providers.ts)
  │    ├─ 12 家模型厂商统一零依赖协议层（OpenAI-Compat / Anthropic Messages / Gemini Generate）
  │    └─ 长程上下文消融开关（--context-mode raw | managed）：
  │         • raw：原始工具输出直灌对话历史
  │         • managed：结构化摘要压缩 + 钉选 [CONSTRAINT_LEDGER] 硬件约束账本
  ├─ BYO-Agent Runner (src/byo-runner.ts)
  │    └─ 注入 EDA_BENCH_* 环境变量，运行任意外部 CLI Agent / Skill
  └─ judgeProject() (src/judge.ts · 五层四态确定性裁判器)
       ├─ L1_FORMAT: lceda-pro format validate --file P1.esch2（有 ERROR 安全短路）
       ├─ LcedaCliDriver.withHeadlessSession() (src/cli-driver.ts)
       │    ├─ open --path <eprj3> --headless true + 轮询等待 getCurrentProjectInfo()
       │    ├─ openDocument(P1) + waitForPersistReady() + waitForAllDocsConsistent()
       │    ├─ L2_CONSISTENCY_LAYOUT: checkComponentOverlaps()
       │    ├─ L3_DRC: sch_Drc.check(true, false, true)
       │    ├─ 实时导出: netlist.enet (JLCEDA v2.0.0 JSON) + bom.csv + schematic.png
       │    └─ finally: 强制 session close --destroy（兜底 session abort）
       ├─ L4_TOPOLOGY_BOM: parseJlcNetlist() + evaluateL4TopologyBom()
       │    └─ 必需/禁改器件 + 引脚同网连通 + 电源/I2C防短路 + BOM阻值/LCSC约束
       └─ L5_EVIDENCE: report.json + report.md + trial-summary.json
  │
  ▼
Taxonomy & Jev Cost-to-Outcome (src/taxonomy.ts) + Editorial HTML Leaderboard (src/report-html.ts)
  └─ reports/leaderboard.md + reports/leaderboard.html（零外部依赖，支持深浅色切换与效率前沿图）
```

## 2. 融合复用自过往工程的核心设计（全部针对 EDA 从零原生实现）

| 架构模式 | 解决的硬件 AI 评测痛点 | 实现模块 |
|---|---|---|
| **4 态门禁（`PASS/FAIL/INCONCLUSIVE/ERROR`）** | 严格区分模型电路缺陷与 CLI/桥接/API 限流故障，不污染榜单 | [types.ts](../src/types.ts), [judge.ts](../src/judge.ts) |
| **SHA-256 哈希链审计账本** | 防篡改、可追溯、支持 `verify-ledger` 独立验签 | [sandbox.ts](../src/sandbox.ts) |
| **Jev Cost-to-Outcome 效率指标** | 衡量 `USD / Verified PASS`、工具浪费率与效率前沿，而非只看裸通过率 | [taxonomy.ts](../src/taxonomy.ts) |
| **长程上下文解耦（`raw` vs `managed` 消融）** | 防止 1MB `.esch2` 与工具日志撑爆上下文导致多轮改版「修 B 破 A」 | [harness.ts](../src/harness.ts) |
| **BYO-Agent 沙箱接入协议** | 让社区任意参赛 Skill / CLI Agent 零改造接入统一评测 | [byo-runner.ts](../src/byo-runner.ts) |
| **Claude.app Editorial 静态工作台** | 零外部 CDN 离线可看，支持深浅色双门控、效率前沿 SVG 与一键复制复现命令 | [report-html.ts](../src/report-html.ts) |

## 3. `.eprj3` 实测底层事实（JLCEDA Pro `v4.1.128`）

1. `open --path` 返回 `sessionId` 后，`getCurrentProjectInfo()` 需等待 1–3 秒才挂载完成，探针内置有界轮询。
2. `.esch2` 嵌入式 `DEVICE` 模板会被客户端按 UUID 缓存，修改器件参数必须作用于 `SCH_PAGE` 中元件实例 `parentId` 下的 `ATTR` 记录。
