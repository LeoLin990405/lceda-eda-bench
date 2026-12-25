# EDA-Bench 社区复现、BYO-Agent 接入与排行榜投稿指南

> **#嘉立创EDA AI生态热身赛** · 面向所有硬件 AI Agent / Skill / 插件开发者与评审专家的中立、可复现评测协议（`v0.9.0` · **40 题 / 6 块真板 / 10 大类 `T1`–`T10`** · 零运行时依赖）

---

## 1. 3 分钟快速复现（大众评审 / 专家评审 / 参赛选手通用）

### 环境要求
- **嘉立创 EDA 专业版** `v4.1.118+`（已实测 `v4.1.128`，默认 `HALF_OFFLINE` 免登录运行）
- **Node.js** `>= 22.0.0`（零外部运行时依赖）
- **可选**：`ngspice`（安装后自动启用真实 `.tran` / `.ac` SPICE 仿真；未安装时透明回退纯 TS 解析求解器并在报告中如实标注引擎名）

```bash
git clone https://github.com/LeoLin990405/lceda-eda-bench.git
cd lceda-eda-bench
npm install && npm run build

# 1. 离线全量单测 + SDD/EDD/NDD/AIDD 架构门禁（57/57，无需桌面端）
npm test

# 2. 检测本地 lceda-pro 与 ngspice 状态
npm run doctor

# 3. 5 步一键体验（自动全链路 PCB/DFM/决策闸门演示）
node dist/cli.js quickstart --out runs/quickstart

# 4. 启动零依赖本地可视化 Web 工作台（默认 http://127.0.0.1:4546）
node dist/cli.js studio --port 4546
```

---

## 2. 把你自己的 EDA Agent / Skill 接入 `EDA-Bench` 跑分（`run-byo`）

无需修改你的 Agent 源码。只需提供一个非交互可执行命令，`eda-bench run-byo` 会：
1. 自动把目标 `.eprj3` 工程复制到隔离沙箱并注入确定性故障（绝不污染原工程）；
2. 通过环境变量注入上下文：`EDA_BENCH_PROJECT`（沙箱 `.eprj3` 路径）、`EDA_BENCH_SANDBOX_DIR`、`EDA_BENCH_TASK_JSON`、`EDA_BENCH_CLI`；
3. 待你的 Agent 退出后，调用五层四态裁判器（`L1` 格式 → `L2` 一致性/重叠 → `L3` SCH/PCB DRC + 飞线 → `L4` 拓扑/BOM/DFM/工业级 SI-PI-EMC/NGspice/降额/固件引脚契约 → `L5` PNG/Gerber/SHA-256 账本）给出不可伪造的确定性裁决。

### 一行评测示例

```bash
# 用工业级 T10 电源载流违规题测试你的 Claude / Codex / Kimi / 自研 Skill
node dist/cli.js run-byo \
  --agent-name "My-EDA-Skill" \
  --model "claude-sonnet-4-5" \
  --task T10-ind-ipc2221-ampacity-violation \
  --cmd 'node scripts/cli-agent-wrapper.mjs --cli claude' \
  --out runs/my-skill-t10

# 验签防篡改 SHA-256 哈希链
node dist/cli.js verify-ledger runs/my-skill-t10/events.jsonl
```

---

## 3. 防刷题与抗污染动态评测（`fuzz-task`）

为防止模型“背下公开基准题”，评测者可使用任意整数种子动态合成新故障题，并直接通过 `--verify` 在本机真机上做 Oracle 双端校验（Golden=PASS, Fault=FAIL）：

```bash
node dist/cli.js fuzz-task \
  --seed 20270212 \
  --board board-usb-power-sensor-pcb \
  --verify \
  --out runs/fuzz-20270212
```

相同的 `--seed` 在 macOS / Linux / Windows 上产生 100% 一致的确定性故障，确保所有参赛者在同一未知题面上公平对比。

---

## 4. 硬件工程日常独立工具命令

| 场景 | 一行命令 | 核心产出 |
|---|---|---|
| 任意 `.eprj3` 全链路体检 | `node dist/cli.js audit <board.eprj3> --include-pcb --out runs/audit` | `audit-certificate.html`（含 7 层交互 Gerber Canvas + NGspice SVG 波形 + BOM 降额/SMT 成本 + SHA-256 指纹） |
| 硬件 PR 前后版本回归审查 | `node dist/cli.js diff-judge --base v1 --head v2 --include-pcb --out runs/diff` | `diff-report.html`（含红绿加色叠加 Gerber Diff + 器件位移箭头）与 PR 评论 Markdown |
| 原理图 ↔ 固件 `pins.h` 双向对账 | `node dist/cli.js check-pins --project <board> --contract firmware/pins.h` | 拦截 SDA/SCL 反接、缺脚与重复引脚冲突 |
| 独立离线 Gerber 多层查看器 | `node dist/cli.js render-gerber --gerber gerber.zip --pnp pnp.csv --out viewer.html` | 单文件离线可交互 7 层 Gerber 预览页 |
| 接入 Claude Code / Cursor / MCP | `node dist/cli.js mcp` | 8 工具零依赖 stdio MCP Server |

---

## 5. 向公开排行榜提交 PR 的验收标准

1. 使用同一版本 `EDA-Bench` 与同一组公开任务集（如 `T6`–`T10` 工业硬核组或指定 `--seed` 防刷题组）；
2. 所有提交的 `runs/<your-agent>/*/events.jsonl` 必须通过 `eda-bench verify-ledger` 验签（`ok: true`）；
3. 注明真实模型厂商、版本、运行命令、Context Mode（`raw` / `managed`）与消耗 Token；
4. 运行 `node dist/cli.js report --runs-dir runs --out-dir reports` 即可生成带证据抽屉与 Jev `USD/PASS` 效率前沿图的 HTML 报告。
