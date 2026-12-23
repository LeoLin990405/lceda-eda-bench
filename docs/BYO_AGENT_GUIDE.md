# BYO-Agent 接入指南（让任意社区 Skill / CLI Agent 接入 EDA-Bench 跑分）

任何基于嘉立创 EDA 专业版（`lceda-pro` / `.eprj3`）开发的第三方 Agent、Skill、MCP 或脚本，都可以通过 `eda-bench run-byo` 零改造接入统一沙箱评测。

## 1. 沙箱注入环境变量

执行 `--cmd` 时，EDA-Bench 会在隔离拷贝的 `.eprj3` 沙箱目录中启动你的命令，并自动注入以下环境变量：

| 环境变量 | 含义 |
|---|---|
| `EDA_BENCH_PROJECT` | 沙箱内 `.eprj3` 工程文件绝对路径（原始 fixtures 永不修改） |
| `EDA_BENCH_DIR` | 沙箱工程根目录绝对路径（含 `sch/Schematic1/P1.esch2` 等） |
| `EDA_BENCH_PROMPT` | 当前任务的自然语言需求描述 |
| `EDA_BENCH_CLI` | 已检测到的本地 `lceda-pro` / `easyeda-pro` 可执行文件绝对路径 |
| `EDA_BENCH_TASK_ID` | 当前任务 ID（如 `T1-555-broken-cc1`） |
| `EDA_BENCH_TASK_JSON` | 完整任务上下文 JSON 路径（含多轮 `followUpTurns`） |

## 2. 接入示例

### 接入 Claude Code（配合 `easyeda-cli` Skill）
```bash
node dist/cli.js run-byo \
  --agent-name "ClaudeCode+easyeda-cli" \
  --model "claude-sonnet-4-5" \
  --task T1-555-broken-cc1 \
  --cmd 'claude -p "$EDA_BENCH_PROMPT 请操作工程 $EDA_BENCH_PROJECT 并用 $EDA_BENCH_CLI 验证。"'
```

### 接入 Codex CLI / OpenCode / 自定义脚本
```bash
node dist/cli.js run-byo \
  --agent-name "CodexCLI" \
  --model "gpt-5" \
  --task T2-i2c-pullup-4k7-spec \
  --cmd 'codex exec "$EDA_BENCH_PROMPT (project: $EDA_BENCH_PROJECT)"'
```

## 3. 评测结果与验签

每次运行都会在 `--out` 目录自动产出：
- `trial-summary.json`（含四态裁决 `PASS/FAIL/INCONCLUSIVE/ERROR`、五层得分、约束保持率、Failure Taxonomy 失效归因）
- `events.jsonl`（SHA-256 哈希链防篡改账本，可用 `node dist/cli.js verify-ledger <path>` 校验）
- `judge/report.md`、`judge/artifacts/schematic.png`、`judge/artifacts/netlist.enet`、`judge/artifacts/bom.csv`

运行完毕后执行 `node dist/cli.js report --runs-dir runs --out-dir reports` 即可自动并入统一交互式 HTML 排行榜。
