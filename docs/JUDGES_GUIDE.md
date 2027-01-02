# 评委 3 分钟一键验收指南 · 3-Minute Judges Verification Guide

> **#嘉立创EDA AI生态热身赛**（工具生态赛道） · **EDA-Bench `v1.0.0-rc1`**  
> 面向嘉立创 EDA 专业版（`.eprj3` + `lceda-pro` CLI）的开源硬件 AI 五层四态确定性裁判台、多模型评测基准与零失误制板签核基础设施。

---

## Step 1 (30s) · Zero-Install Cloud Portal Online Verification（零安装云端门户在线核验）

无需克隆仓库或安装任何本地软件，直接打开 GitHub Pages 实时数据驱动门户（支持中/英双语切换，所有数据均由仓库真实实测产物自动生成）：

- **中文证据工作台与排行榜**：https://leolin990405.github.io/lceda-eda-bench/
- **English Cloud Portal**：https://leolin990405.github.io/lceda-eda-bench/en/
- **60 题分级任务目录（`T1`–`T10`）**：https://leolin990405.github.io/lceda-eda-bench/tasks.html
- **三端校准矩阵与 5 引擎形式化证明证书**：https://leolin990405.github.io/lceda-eda-bench/calibration.html

### 30 秒一眼核验的核心实证指标

| 核验维度 | 真实可复核结果 | 在线定位 |
|---|---|---|
| **多厂商真机沙箱打榜** | **24 家独立全球模型厂商（20 家实测 PASS）· 181 轮**真实沙箱评测，181/181 SHA-256 哈希链账本验签通过，含 7 厂商长程上下文消融（Token 降幅 43.7%–81.3%） | 门户首页 · 点击任意试次展开 L1–L5 明细、原理图 PNG 与账本抽屉 |
| **分级真板基准目录** | **7 块真实 `.eprj3` 硬件板 × 60 道分级任务**（覆盖 `T1`–`T10`，含原生 4 层 `JLC04161H-7628` 工业传感器集线板） | `/tasks.html` · 按 `T1–T10` / 难度 / 板卡筛选 |
| **三端跨平台 Oracle 校准** | macOS / Ubuntu 26.04 / Windows 11 统一 `JLCEDA Pro v4.1.148.7025a4ca` × 60 题 = **360/360** 无头校准（`0% FPR / 0% FNR / 0 ERROR / 0 泄漏会话`） | `/calibration.html` · 三端指标与 P50/P95 时延矩阵 |
| **5 引擎形式化验证证书** | **Lean 4 · 21 定理 0 `sorry`** + **Z3 · 9 证明 + UNSAT Core** + **Quint · 2,000 traces** + **TLA+ TLC · 1,285 states 穷举** + **Hypothesis · 20 套件（直测 `dist/`）**，实捕并修复 4 个真实边界缺陷（`BUG-FV-01`–`BUG-FV-04`） | `/calibration.html#formalVerificationCert` |
| **真实 MIT 工业多层板压测** | **5 块真实 MIT 开源多层板**（含 6 层 5 页 79 器件 `USB_LiDAR_VL53L9` 与 4 层 58 器件 `NeuroDAQ_ADS1299_Shield`），L1 格式报错 **`1,104 → 0`**（根治 `BUG-RW-01`–`BUG-RW-03`） | [docs/REAL_WORLD_ENGINEERING_BENCHMARK.md](./REAL_WORLD_ENGINEERING_BENCHMARK.md) |

---

## Step 2 (60s) · Local 1-Command Offline + Live Verification（本地一键离线单测与实机复现）

在任意配备 Node.js `>= 22.0.0` 的机器上执行以下单行命令（离线构建与单测不依赖 `lceda-pro` 客户端）：

```bash
# 1. 离线安装、TypeScript 构建、<2s 极速核心门禁与全套单元测试（零外部网络依赖）
npm ci && npm run build && node scripts/run-fast-gate.mjs --max-ms 2000 && npm test

# 2. 动态校验全部 11 份文档核心指标一致性与隐私路径零泄漏（退出码 0 即通过）
node scripts/sync-doc-metrics.mjs --check

# 3. 实机 5 步快速体验（自动探测本机 lceda-pro/easyeda-pro，执行全链路体检、决策门禁演示与 MCP 配置输出）
node dist/cli.js quickstart --out runs/quickstart

# 4. 一键复现 5 引擎形式化验证（Lean 4 · 21 定理 / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 20 套件 -> reports/formal-verification-certificate.json）
bash formal/run_formal.sh
```

### 预期核验现象

1. `scripts/run-fast-gate.mjs --max-ms 2000`（`< 2s`）与 `npm test`：全部离线单元与架构守护测试 PASS（含 `INV-SDD-1` 纯内核零 I/O、`INV-AIDD-2` 白名单依赖与 LOC 约束、形式化回归锁、真实多层板压测回归锁、哈希绑定签核账本与冻结 Wave 0 放行门禁、零配置自动 PCB EMC/PI、BOM 批量优化器、确定性物理修复规划器、KCL 铜皮电导图与 `v1.3` PrimePCB 对齐物理闭环四引擎测试）。
2. `sync-doc-metrics.mjs --check`：动态读取 `dist/tasks/registry.js`（60 题）、`fixtures/`（7 块板）、`dist/mcp/tools.js`（24 MCP Tools，Dual-MCP 共 27 工具）与 `reports/` 机器证书（Lean 4 · 21 定理 / Z3 · 9 证明 / Hypothesis · 20 套件），确认全部 11 份文档无过期数字冲突与个人路径泄漏（历史脚本仅豁免显式 `HISTORICAL_BASELINE` 标记区块）。
3. `quickstart`：在 `runs/quickstart` 生成完整 L1–L5 报告与单文件交互式 HTML 审计证书，结束时无头 CLI 残留会话为 `0`。
4. `formal/run_formal.sh`：输出 `5/5` 引擎全绿与最新 `reports/formal-verification-certificate.json`。

---

## Step 3 (90s) · Local Studio v4.6 Native Agent Visual Shell（本地 Studio v4.6 原生 Agent 可视化外壳）

启动本地极简可视化工作台（不自造黑盒 Agent，直接复用评委本机已安装的 Claude Code / Codex / Cursor / OpenCode / Gemini CLI，并在独立沙箱内完成改板与五层客观裁决）：

```bash
node dist/cli.js studio --port 4546
```

浏览器打开 `http://127.0.0.1:4546` 后按 4 步完成 90 秒实操验收：

1. **拖入工程包（Drop `.zip`）**：将任意 `.eprj3` 压缩包（或直接点击内置 7 块真实基准板）拖入画布工作台。
2. **隔离沙箱驱动原生 Agent**：选择本机检测到的 Codex / Claude Code 等原生 CLI Agent，一键下发修复或 ECO 变更任务（原始工程零污染，且受 `memfw` 对象级决策锁保护）。
3. **实时观察 Red → Green 闭环与哈希绑定签核**：在面板中实时查看 `@tracespace/core` 渲染的正反面 Gerber PCB 实景叠层图与 NGspice 瞬态/波特图波形，折叠展开物理设计闭环（防篡改几何守卫 / 2.5D-3D 机械装配 / 布板后铜皮寄生与回流）、确定性物理修复计划（`fixPlan`）、嘉立创批量 BOM 优化与自动 PCB EMC/PI 体检，在 `NEEDS_SIGN_OFF` 状态下对人工签核项完成指纹绑定确认（改板自动失效、硬 `FAIL` 不可豁免）。
4. **导出已验签 PCBA 投板包（`.zip`）**：所有门禁转绿后一键下载带 SHA-256 文件清单、DNP 自动剔除的 `jlcpcb-bom.csv` & `jlcpcb-pnp.csv`、签核回执与 HTML 审计证书的 PCBA 投板包，并用 `node dist/cli.js verify-pcba-pack <release.zip>` 离线验签。

---

## Direct Evidence Index · 实证文档与机器报告直达索引

| 报告文档 | 核心覆盖内容 | 对应机器产物 |
|---|---|---|
| [docs/FORMAL_VERIFICATION.md](./FORMAL_VERIFICATION.md) | 5 引擎形式化验证（Lean 4 · 21 定理 / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 20 套件）与 `BUG-FV-01`–`BUG-FV-04` 实证修复 | [`reports/formal-verification-certificate.json`](../reports/formal-verification-certificate.json) |
| [docs/REAL_WORLD_ENGINEERING_BENCHMARK.md](./REAL_WORLD_ENGINEERING_BENCHMARK.md) | 5 块真实 MIT 开源多层板（6L LiDAR / 4L EEG / 2L Kraken）压测，`1,104 → 0` L1 修复与 `BUG-RW-01`–`BUG-RW-03` | [`reports/real-world-stress.json`](../reports/real-world-stress.json) |
| [docs/CROSS_PLATFORM_REPORT.md](./CROSS_PLATFORM_REPORT.md) | macOS / Ubuntu 26.04 / Windows 11 三端统一 `v4.1.148` **360/360** 零误差 Oracle 校准与 4 项跨平台缺陷根治 | [`reports/cross-os/`](../reports/cross-os/) |
| [docs/MULTI_VENDOR_BENCHMARK_REPORT.md](./MULTI_VENDOR_BENCHMARK_REPORT.md) | **24 家独立全球模型厂商（20 家 PASS）· 181 轮**真机沙箱打榜、`raw` vs `managed` 消融与 `T6–T9` 硬核分化 | [`reports/leaderboard.md`](../reports/leaderboard.md) |
| [docs/ACCEPTANCE.md](./ACCEPTANCE.md) | 对齐官方 AI 初审 ≥ 80% 模板的 **G1–G5** 全量目标验收表与确定性验证命令 | [`docs/COMPETITION_AUDIT.md`](./COMPETITION_AUDIT.md) |
| [docs/DUAL_MCP_SYNERGY.md](./DUAL_MCP_SYNERGY.md) & [docs/JLC_EXTENSION.md](./JLC_EXTENSION.md) | 24 工具 `eda-bench mcp` + 官方 `lceda-pro --mcp`（27 工具零冲突双 MCP）与原生 `.eext` 伴生扩展 / 双向画布交叉探针 | `node dist/cli.js dual-mcp --verify` |
