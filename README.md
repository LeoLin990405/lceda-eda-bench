# EDA-Bench · 嘉立创 EDA 专业版硬件 AI 自动化评测基准与四态确定性裁判台

[![EDA-Bench 3-OS CI](https://github.com/LeoLin990405/lceda-eda-bench/actions/workflows/ci.yml/badge.svg)](https://github.com/LeoLin990405/lceda-eda-bench/actions/workflows/ci.yml)

> **#嘉立创EDA AI生态热身赛** · 工具生态赛道参赛作品（M3 工程验收已就绪：**13 家全球独立模型厂商 / 14 组模型 73 轮真机实测** · **macOS / Ubuntu / Windows 11 三端 72 轮 100% 校准** · **7 厂商 `raw vs managed` 对称消融全员降本 44%–81%** · 官方 `easyeda-cli` Skill 3/3 通过 · SHA-256 防篡改账本 · 交互式 HTML 排行榜）

**EDA-Bench** 是面向嘉立创 EDA 专业版（`.eprj3` 工程格式 + `lceda-pro` 内置 CLI）的**开源、中立硬件 AI 自动化评测基准、五层四态确定性裁判台与多模型长程回归平台**——硬件开发领域的「SWE-bench + Harness」。

---

## 核心亮点与工程架构

1. **五层四态确定性裁判器（`PASS | FAIL | INCONCLUSIVE | ERROR`）**：
   - 严格隔离模型缺陷（`FAIL`）与基础设施故障（`ERROR`，如缺 CLI、桥接断连、API 限流），绝不把不确定性强行归零污染模型榜单。
   - **L1 格式合宪层**：`lceda-pro format validate` 校验 `.esch2` 零 ERROR，发现损坏源码立即定位行号并安全短路。
   - **L2 落盘与布局一致层**：强制等待 `waitForPersistReady` + `waitForAllDocsConsistent` 屏障，执行 `checkComponentOverlaps` 零重叠检查。
   - **L3 电气 DRC 门禁层**：调用 `eda.sch_Drc.check(true, false, true)` 分级统计 `fatalError` / `error` / 非允许 `warn`。
   - **L4 网表拓扑 + 防短路 + BOM + 禁改区漂移层**：解析 JLCEDA v2.0.0 JSON 网表（`.enet`）与 BOM，逐条断言关键网络连通、电源/总线防短路、器件阻值与 LCSC 料号规格及禁改器件零漂移。
   - **L5 视觉与防篡改审计层**：自动归档原理图 PNG、Netlist、BOM、`report.json`、`report.md` 以及 **SHA-256 哈希链审计账本（`events.jsonl`）**，支持 `eda-bench verify-ledger` 一键验签防伪造。
2. **3 块真实在售立创器件 `.eprj3` 工程 × 12 道分级基准任务**：
   - `fixtures/board-555-typec`：21 器件 1S 锂电 Type-C + TP4056 + CMOS TLC555 呼吸灯板
   - `fixtures/board-ldo-3v3-power`：11 器件 USB-C + SS34 防反接肖特基 + AMS1117-3.3 1A 电源模块
   - `fixtures/board-i2c-sensor-bus`：9 器件 3.3V I2C 传感器双 Qwiic 集线板（含 4.7kΩ SDA/SCL 上拉）
   - 覆盖全部 5 大类：`T1` 故障修复、`T2` 受控 ECO、`T3` 格式合宪、`T4` 异常恢复、`T5` 多轮长程约束保持。
3. **12 家全球模型统一适配 + 长程上下文消融开关（`raw` vs `managed`）**：
   - 内置 Anthropic / OpenAI / Google / DeepSeek / Alibaba(Qwen) / Moonshot(Kimi) / Zhipu(GLM) / MiniMax / ByteDance(豆包) / StepFun / Xiaomi(MiMo) / Ollama 统一零依赖客户端。
   - 支持 `--context-mode raw`（原始长对话直灌）与 `--context-mode managed`（结构化压缩 + 钉选 `[CONSTRAINT_LEDGER]` 硬件约束账本）对照消融实验。
4. **BYO-Agent 社区生态接入 + Jev Cost-to-Outcome 排行榜**：
   - 任意第三方 CLI Agent 或社区参赛 Skill 可通过 `eda-bench run-byo` 一行接入沙箱跑分。
   - `eda-bench report` 生成零外部依赖、支持深浅色切换的交互式 HTML 排行榜（含 Jev `USD/PASS` 效率前沿 SVG 图、Failure Taxonomy 失效分布与一键复制复现命令）。

---

## 环境要求与安装

- **嘉立创 EDA 专业版桌面客户端 `v4.1.118+`**（已实测 `v4.1.128`，国内版 `lceda-pro` 或国际版 `easyeda-pro`，默认 `HALF_OFFLINE` 免登录运行）
- **Node.js `>= 22.0.0`**（零运行时外部依赖）

```bash
npm install
npm run build
```

---

## 常用命令与预期结果

```bash
# 1. 检测本地 lceda-pro CLI、桥接状态与运行模式
npm run doctor

# 2. 运行离线单元测试（18 组 SDD/EDD/NDD/AIDD、审计与跨平台测试，无需启动客户端）
npm test

# 2b. 对任意本地 .eprj3 工程一键体检，输出 L1-L5 报告 + 单文件 HTML 审计证书（免写任务规约）
node dist/cli.js audit fixtures/board-555-typec --out runs/audit-555

# 3. 查看 12 道基准任务与 12 家模型厂商配置状态
node dist/cli.js list-tasks
node dist/cli.js list-vendors

# 4. 全量 Oracle 自检（3 块真实板 × 12 题 = 24 次无头沙箱验证 + 零会话泄漏核验）
npm run verify-oracle

# 5. 验证任意运行记录的 SHA-256 哈希链防篡改账本
node dist/cli.js verify-ledger runs/<run-id>/events.jsonl

# 6. 驱动任意模型跑单题（支持 raw vs managed 长程上下文消融）
DEEPSEEK_API_KEY=... node dist/cli.js run-model --vendor deepseek --task T1-555-broken-cc1 --context-mode managed

# 7. 接入任意第三方 Skill / CLI Agent（BYO-Agent 协议）
node dist/cli.js run-byo --agent-name "MySkill" --task T1-i2c-missing-sda-pullup --cmd "<your-agent-command>"

# 8. 汇总 runs/ 生成 Markdown + 交互式 HTML 排行榜
node dist/cli.js report --runs-dir runs --out-dir reports
```

---

## 实测证据与报告索引

- **13 家全球厂商（14 组模型，含在线千问 4 `qwen4-max`）实测与对称消融报告**：[docs/MULTI_VENDOR_BENCHMARK_REPORT.md](docs/MULTI_VENDOR_BENCHMARK_REPORT.md)（73 轮真机实测、143/143 SHA-256 账本验签、0 泄漏会话、矩阵 0% INFRA ERROR）
- **交互式排行榜（可直接浏览器打开）**：[reports/leaderboard.html](reports/leaderboard.html) · [reports/leaderboard.md](reports/leaderboard.md)（含 [矩阵分榜](reports/matrix/leaderboard.md) 与 [消融分榜](reports/ablation/leaderboard.md)）
- **三端跨平台实机验证报告**：[docs/CROSS_PLATFORM_REPORT.md](docs/CROSS_PLATFORM_REPORT.md)（macOS / Ubuntu 26.04 Xvfb / Windows 11 三端累计 72 轮无头实测 `FPR=0% / FNR=0%`）
- **目标验收表（对齐官方 AI 评审模板）**：[docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)

## 当前进展与现有限制（M3 收官）

- **已完成（G1–G4 全部完成，G5 完成技术部分）**：
  - 跨平台无头沙箱驱动、五层四态裁判器、SHA-256 哈希链事件账本、SDD/EDD/NDD/AIDD 规范与 16 组自动化架构守护测试；
  - 3 块真实 `.eprj3` 硬件板 × 12 道分级任务，三端实机 72 轮 100% 通过；
  - **13 家独立全球厂商（14 组模型，含阿里在线 `qwen4-max` 与本地 `qwen4:35b-a3b`）**同一版本同测试集实测（42 轮 0% INFRA ERROR，12 家厂商 3/3 满分）、**7 厂商 `raw` vs `managed` T5 对称消融**（6 组基线模型 `managed` **全员降本 -43.7% 至 -81.3% Token** 且通过率持平或最高 +100%）、官方 `easyeda-cli` Skill 3/3 实测接入。
- **最后一步**：录制演示视频（展示真实输入 → 无头五层裁判 → 异常拦截 → 交互式 HTML 排行榜）并提交至 OSHWHub 活动页。
