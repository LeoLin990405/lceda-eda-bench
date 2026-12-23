# EDA-Bench · 嘉立创 EDA 专业版硬件 AI 自动化评测基准与四态确定性裁判台

> **#嘉立创EDA AI生态热身赛** · 工具生态赛道参赛作品（M3-B 已落地：macOS / Ubuntu Linux / Windows 11 三端 72 轮真机无头 100% 通过 · 3 块真实 `.eprj3` 硬件板 · 12 道分级任务 · 12 家全球模型适配 · BYO-Agent · SHA-256 防篡改账本 · 静态交互式排行榜）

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

# 2. 运行离线单元测试（16 组 SDD/EDD/NDD/AIDD 与跨平台测试，无需启动客户端）
npm test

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

## 当前进展与现有限制（M3-B → M3-A）

- **已完成（M1–M2 + M3-B）**：
  - 跨平台无头沙箱驱动、五层四态裁判器、SHA-256 哈希链事件账本、SDD/EDD/NDD/AIDD 规范与 16 组自动化架构守护测试；
  - 3 块真实 `.eprj3` 硬件板 × 12 道分级任务；
  - **三端真机全量验证通过**（macOS 26.7.1 arm64 / Ubuntu 26.04.1 LTS x86_64 Xvfb / Windows 11 AMD64，三端累计 72 轮真实无头裁判均为 `TP=12 / TN=12 / FP=0 / FN=0 / FPR=0% / FNR=0% / 0 泄漏会话`，详见 [三端跨平台验证报告](docs/CROSS_PLATFORM_REPORT.md)）；
  - 12 家厂商统一适配与 `raw/managed` 消融引擎、BYO-Agent 运行器、Claude.app Editorial 交互式 HTML 排行榜。
- **M3-A 待补全**：使用同一发布版本完成 ≥10 家真实大模型厂商 `raw` vs `managed` 全量实测榜单、接入社区公开 Skill 样例实测，并录制完整演示视频。
