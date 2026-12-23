# EDA-Bench · 嘉立创 EDA 专业版硬件 AI 自动化评测基准与四态确定性裁判台

> **#嘉立创EDA AI生态热身赛** · 工具生态赛道参赛作品（M1 骨架与确定性裁判核心已跑通）

**EDA-Bench** 是面向嘉立创 EDA 专业版（`.eprj3` 工程格式 + `lceda-pro` 内置 CLI）的**开源、中立硬件 AI 自动化评测基准与五层四态确定性裁判台**——硬件开发领域的「SWE-bench + Harness」。

它不替代画板 Agent，而是为所有画板/改板/审图 Agent 与多厂商大模型提供**可复现、确定性、零主观拍脑袋**的工程评测标尺。

---

## 核心特性

1. **五层四态确定性裁判器（`PASS | FAIL | INCONCLUSIVE | ERROR`）**：
   - 严格区分模型产出的电路/格式缺陷（`FAIL`）与 CLI 崩溃/桥接断连/超时等环境故障（`ERROR`），不把不确定性强行归零。
   - **L1 格式合宪层**：调用 `lceda-pro format validate` 校验 `.esch2` 零 ERROR，发现损坏源码立即精准定位行号并安全短路。
   - **L2 落盘与布局一致层**：强制经过 `waitForPersistReady` + `waitForAllDocsConsistent` 屏障，执行 `checkComponentOverlaps` 零重叠核验。
   - **L3 电气 DRC 门禁层**：执行 `eda.sch_Drc.check(true, false, true)`，分级统计 `fatalError` / `error` / 非允许 `warn`。
   - **L4 网表拓扑 + BOM + 禁改区零漂移层**：解析实时导出的 JLCEDA `.enet` 网表与 BOM，断言关键节点连通性、电源防短路不变量、器件 LCSC 料号/阻值规格及禁改器件零缺失。
   - **L5 可视化与审计证据层**：自动导出原理图 PNG、Netlist、BOM、`report.json`、`report.md` 与 `events.jsonl` 断点事件账本。
2. **无头沙箱看门狗（Zero-Leak Session Watchdog）**：每次评测自动复制干净 `.eprj3` 快照至隔离沙箱，执行结束强制 `session close --destroy`（兜底 `abort`），确保百次评测零窗口残留、绝不污染原始工程。
3. **分级真实 `.eprj3` 基准集与 Oracle 自检**：内置真实立创在售器件构成的基准工程与故障注入器，`verify-oracle` 一键证明「黄金解 100% `PASS`，注入故障态 100% 在预期层级 `FAIL`」。

---

## 环境要求与安装

- **嘉立创 EDA 专业版桌面客户端 `v4.1.118+`**（已实测 `v4.1.128`，国内版 `lceda-pro` 或国际版 `easyeda-pro`，无需登录即可在默认 `HALF_OFFLINE` 模式运行）
- **Node.js `>= 22.0.0`**（零运行时外部依赖）

```bash
npm install
npm run build
```

---

## 快速开始与预期结果

### 1. 检测本地 `lceda-pro` CLI 与无头桥接状态
```bash
npm run doctor
```
**预期结果**：返回 JSON，包含 `"ok": true`、`version`（如 `"4.1.128.eafc08c8"`）、`mode`（`"HALF_OFFLINE"`）与 `doctor.connected`。

### 2. 运行单元测试（离线、无需启动 EDA 客户端）
```bash
npm test
```
**预期结果**：全部 4 组测试通过（4 态聚合语义、`.enet` 解析、网表断链/短路/BOM 漂移检出、BOM CSV 解析）。

### 3. 查看内置基准任务列表
```bash
node dist/cli.js list-tasks
```

### 4. 运行端到端 Oracle 自检（真实驱动 `lceda-pro` 无头会话）
```bash
npm run verify-oracle
```
**预期结果**：对首批 4 个基准任务（`T1-fault-broken-cc1`、`T2-eco-prog-resistor-guard`、`T4-adversarial-corrupt-esch2`、`T5-multiturn-cmos555-drift`）逐一校验：
- 黄金工程全部 `PASS`；
- 故障注入工程全部在预期层级（`L1_FORMAT` 或 `L4_TOPOLOGY_BOM`）精确 `FAIL`；
- `activeSessionsRemaining === 0`（零窗口泄漏）。

### 5. 对任意 `.eprj3` 工程独立执行裁判
```bash
node dist/cli.js judge --project fixtures/board-555-typec/Warmup_555_Breathing_LED.eprj3 --task T1-fault-broken-cc1
```

---

## 当前版本范围与现有限制（M1）

- **已完成（M1）**：跨平台 CLI 探测与无头看门狗、五层四态确定性裁判器、`.eprj3`/`.enet`/BOM 解析器、1 套完整 21 器件 1S 锂电 555 呼吸灯基准工程与 4 个带故障注入的基准任务。
- **现有限制 & 下阶段路线（M2–M3）**：
  - M2 将扩展至 12+ 个涵盖多类硬件电路的分级任务，并实现可插拔 Reference Harness（含 `raw` vs `managed` 长程上下文管理消融实验开关与 BYO-Agent 外部 Skill 接入协议）。
  - M3 将在同一版本下完成 **10+ 家大模型厂商**全量实测、生成静态交互式 HTML 排行榜，并补充 PCB 级 DRC/布局断言。
