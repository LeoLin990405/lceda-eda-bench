# EDA-Bench 目标验收表（对齐官方 AI 评审 ≥ 80% 核验模板）

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）
> **核验原则**：每项验收目标均绑定可运行的 CLI 命令与确定性产物，拒绝预设结果。

| 编号 | 验收维度 | 权重 | 目标定义 | 验证命令 | 当前状态 |
|---|---|---|---|---|---|
| **G1** | **CLI 无头沙箱与四态生命周期** | 20% | 跨平台检测 `lceda-pro`/`easyeda-pro`，隔离沙箱拷贝 `.eprj3`，强制等待 `waitForPersistReady` + `waitForAllDocsConsistent`，结束零残留会话，输出 `events.jsonl` 断点日志 | `npm run doctor`、`npm run verify-oracle`（检查 `activeSessionsRemaining === 0`） | ✅ M1 已实现并实测 |
| **G2** | **五层四态确定性裁判器** | 25% | 依次执行 L1 `format validate`、L2 重叠与一致性、L3 `SCH_Drc`、L4 网表拓扑+BOM+禁改区断言、L5 PNG/JSON/MD 报告；严格输出 `PASS / FAIL / INCONCLUSIVE / ERROR` | `npm test` + `npm run verify-oracle`（黄金解 100% PASS，注入故障态 100% 在预期层级 FAIL） | ✅ M1 已实现并实测 |
| **G3** | **分级基准集与 T5 多轮约束评测** | 20% | 提供 ≥ 12 个 `.eprj3` 基准任务（覆盖 T1 故障修复、T2 受控 ECO、T3 格式合宪、T4 异常恢复、T5 多轮约束保持），每题含故障注入器与断言规约 | `node dist/cli.js list-tasks`、`npm run verify-oracle` | 🚧 M1 已完成 4 题，M2 扩至 12+ 题 |
| **G4** | **10+ 厂商实测矩阵与长程上下文消融** | 20% | 同一版本 + 同一基准集实测 ≥ 10 家模型厂商，并完成 `raw` vs `managed` 长程上下文管理消融对比实验，公开排行榜与轨迹证据 | `reports/leaderboard.md`、`reports/leaderboard.html`、`reports/runs/<vendor>/` | ⏳ M2–M3 实施 |
| **G5** | **社区可复现性与 BYO-Agent 生态** | 15% | 中文 README、BYO-Agent 接入协议 + ≥1 个社区 Skill 实测、演示视频（含正常跑分与异常拦截） | 大众评审按 `README.md` 10 分钟复现 | 🚧 README 已就绪，M2–M3 补全 BYO 与视频 |
