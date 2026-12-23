# EDA-Bench 多模型与 Agent 确定性评测排行榜

> **#嘉立创EDA AI生态热身赛** · 自动生成于 `2026-12-23T11:10:43.152Z`
> 共统计 **14** 次沙箱实测，覆盖 **12** 个 `.eprj3` 基准任务（遵循 SPEC-02 双分母纪律：同时公开决断通过率与端到端可用率）。

| 厂商 / Agent | 模型 | 上下文模式 | 决断通过率 (Capability) | 端到端通过率 (Reliability) | 均分 | 约束保持率 | USD / PASS (Jev) | P50/P95 | ERROR 率 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| Oracle (Golden Reference) | `golden-fixture` | `managed` | **100%** (13/13) | 100% (13/13) | 100 | 100% | $0.0000 | 6246/7061ms | 0% |
| Demo-BYO-Fixer | `deterministic-script` | `managed` | **100%** (1/1) | 100% (1/1) | 100 | 100% | $0.0000 | 7282/7282ms | 0% |
