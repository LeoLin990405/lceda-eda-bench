# EDA-Bench 目标验收表（对齐官方 AI 评审 ≥ 80% 核验模板）

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）
> **核验原则**：每项验收目标均绑定可运行的 CLI 命令与确定性产物，拒绝预设结果。

| 编号 | 验收维度 | 权重 | 目标定义 | 验证命令 | 当前状态 |
|---|---|---|---|---|---|
| **G1** | **CLI 无头沙箱与四态生命周期** | 20% | 跨平台检测 `lceda-pro`/`easyeda-pro`，隔离沙箱拷贝 `.eprj3`，强制等待 `waitForPersistReady` + `waitForAllDocsConsistent`，结束零残留会话，输出 SHA-256 哈希链 `events.jsonl` | `npm run doctor`、`npm run verify-oracle`、`node dist/cli.js verify-ledger <events.jsonl>` | ✅ 已在 macOS / Ubuntu / Windows 11 三端实测（0 泄漏会话） |
| **G2** | **五层四态确定性裁判器** | 25% | 依次执行 L1 `format validate`（`.esch2`/`.epcb2`）、L2 重叠与一致性、L3 `SCH_Drc` + `PCB_Drc` + 飞线、L4 网表拓扑+防短路+BOM+原理图↔PCB 封装同步+Gerber/Pick&Place 制造门禁、L5 PNG/JSON/MD/Gerber/PnP 报告；严格输出 `PASS / FAIL / INCONCLUSIVE / ERROR` 与 Failure Taxonomy | `npm test`（20/20）+ `npm run verify-oracle` + `edd-eval`（三端 72 轮 + F2 PCB 8 轮：`FPR=0% / FNR=0% / calibrationReady=true`） | ✅ 全链路原理图 + PCB + 制造门禁校准通过（[reports/f2-pcb-edd-scorecard.md](../reports/f2-pcb-edd-scorecard.md)） |
| **G3** | **分级基准集与 T5/T6 全链路评测** | 20% | 提供 ≥ 16 个真实 `.eprj3` 任务（覆盖 T1 故障修复、T2 受控 ECO、T3 格式合宪、T4 异常恢复、T5 多轮约束保持、**T6 PCB 走线/间距短路/封装同步/格式与制造门禁**），每题带故障注入器与断言规约 | `node dist/cli.js list-tasks`、`npm run verify-oracle`（4 块真实硬件板 × 16 题）+ `node dist/cli.js audit fixtures/board-i2c-routed-pcb --include-pcb` | ✅ 16 题全量验通（12 题三端 + 4 题 T6 PCB 全链路 100% 校准） |
| **G4** | **10+ 厂商实测矩阵与长程上下文消融** | 20% | 同一版本 + 同一基准集实测 ≥ 10 家模型厂商，并完成 `raw` vs `managed` 长程上下文管理消融对比实验，输出 Jev Cost-to-Outcome 排行榜与轨迹证据 | `scripts/run-m3a-matrix.mjs` + `docs/MULTI_VENDOR_BENCHMARK_REPORT.md` + `reports/leaderboard.html` | ✅ 已完成 **13 家独立厂商（14 组模型，含在线 `qwen4-max`）** 42 轮矩阵（0% ERROR）+ 7 厂商 28 轮对称消融（全员降本 44%–81% Token） |
| **G5** | **社区可复现性与 BYO-Agent / MCP 生态** | 15% | 中文 README、内置零依赖 stdio MCP Server（`eda-bench mcp`，6 个原生工具）、BYO-Agent 接入协议 + ≥1 个社区 Skill 实测、macOS/Windows/Linux 跨端验证、演示视频（含正常跑分与异常拦截） | `node dist/cli.js mcp` + `node dist/cli.js run-byo` + `docs/CROSS_PLATFORM_REPORT.md` + `docs/MULTI_VENDOR_BENCHMARK_REPORT.md` | 🚧 三端实测 + 6 工具 MCP Server + 社区 `easyeda-cli` Skill 3/3 PASS 已完成，待最终演示视频录制 |
