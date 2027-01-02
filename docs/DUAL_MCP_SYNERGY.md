# Dual-MCP 协同架构与官方 4 层示例板实机验证报告

> **#嘉立创EDA AI生态热身赛** · Day 4 生态原生协同验证（基于 **JLCEDA Pro `V4.1.148.7025a4ca`** 实机实测）

## 1. 为什么是「双 MCP 协同」而不是替代官方 MCP？

嘉立创 EDA 专业版自 `v4.1.x` 起已内置官方原生 MCP Server（`lceda-pro --mcp stdio` / `--mcp http`）。在 `V4.1.148.7025a4ca` 上实测 `initialize` 与 `tools/list`，官方 MCP 暴露的是 **3 个底层执行入口**：

| MCP Server | 角色定位 | 暴露能力 | 核心职责 |
|---|---|---|---|
| **`lceda-pro --mcp stdio`**（官方） | **Builder / 动手执行器** | 3 Tools：`LCEDA-Pro.help`、`LCEDA-Pro.discover`、`LCEDA-Pro.call` | 放器件、改原理图/PCB、调用编辑器底层命令 |
| **`eda-bench mcp`**（本项目） | **Judge / 确定性裁判与护栏** | **24 Tools + 4 Resources + 6 Prompts** | 五层四态审计、SHA-256 防篡改账本、`memfw` 改前防误改拦截、PR Diff 门禁、双源官方器件库检索、全套 9 类制造包导出、哈希绑定人工签核与冻结 Wave 0 放行门禁 PCBA 投板包（`#19 eda_export_pcba_pack`）、嘉立创批量 BOM 优化（`#20 eda_optimize_bom`）、确定性物理修复规划（`#21 eda_suggest_fixes`）、PrimePCB 对齐物理闭环三工具（`#22 eda_check_geometry_tamper` 防篡改几何守卫、`#23 eda_check_mechanical_fit` 2.5D/3D 限高与接插件装配、`#24 eda_closure_metrics` 共享 fail-closed `closure-collector.ts` 并排输出四态决断与 Fixed-K 物理闭环指标）、单反实板光学 BOM 核销、原生 `.eext` 扩展管理、双模型对比、画布交叉探针定位与 Skill A/B 实测（`#18 eda_eval_skill`） |

两者**命名空间零冲突**（`LCEDA-Pro.*` vs `eda_*`，**Dual-MCP 共 27 工具**），挂载在同一个 Claude Code / Cursor / Codex / OpenCode / Antigravity 会话里，天然形成**「选料与 BOM 优化 → 改前锁校验 → 官方 MCP 动手 → 防篡改与五层物理闭环裁判/修复计划 → 哈希签核与已验签 PCBA 投板包交付」**的闭环。

## 2. 一键挂载配置与实机自检命令

```bash
# 输出本机双 MCP 配置（Claude Code / Cursor / Antigravity JSON + Codex TOML）
node dist/cli.js dual-mcp

# 实机同时拉起 lceda-pro --mcp stdio 与 eda-bench mcp 执行真实 JSON-RPC 握手与互补核验
node dist/cli.js dual-mcp --verify --out runs/dual-mcp-verify
```

标准 `mcpServers` 配置模板（亦可通过 MCP Resource `eda-bench://dual-mcp` 或 Studio 生态页一键复制）：

```json
{
  "mcpServers": {
    "lceda-pro": {
      "command": "lceda-pro",
      "args": ["--mcp", "stdio"]
    },
    "eda-bench": {
      "command": "node",
      "args": ["/abs/path/to/lceda-eda-bench/dist/cli.js", "mcp"]
    }
  }
}
```

## 3. 官方 AI 画板示例仓真实 4 层板实机验证（`V4.1.148`）

为了验证 EDA-Bench 对**非自建、外部真实商业复杂度工程**的零配置兼容性，我们在本机 `JLCEDA Pro 4.1.148.7025a4ca` 上拉取了嘉立创官方仓库 [`easyeda/using-easyeda-cli-to-design-pcb-with-ai`](https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai) 中的 4 层示例工程 `board/rev3-4layer/prompt-badge-4layer.eprj3`（`P1.esch2` 超过 44,000 行）进行实机实测：

| 验证维度 | 实机运行命令 | `V4.1.148` 实测结果 | 工程价值 |
|---|---|---|---|
| **五层四态审计** | `eda-bench audit .../rev3-4layer --include-pcb --verify-lcsc` | L1 精准拦截原仓 `P1.esch2` 中 23 处真实 Schema 缺损（如 `L36834` / `L37217` 缺失必填 `text/value`、`strikeout`），L2–L4 安全短路为 `INCONCLUSIVE`，SHA-256 账本验签通过 | 证明即使面对官方 44,000 行 AI 示例工程，也能零误报揪出隐藏格式隐患且绝不污染后续层 |
| **`.eprj3` 全家族校验** | `eda-bench export-mfg --project .../rev3-4layer` | `.eprj3 Family OK`（1 sheet, 1 `.ecfg`, 1 `.epan2`） | 跨文件清单/规则/拼板一致性通过 |
| **全套 9 类制造包分片导出** | 同上（单无头会话 + 3.5M Base64 分片传输） | **9/9 全部成功**：Gerber `513 KB`、Pick&Place `128 KB`、BOM `6.5 KB`、Netlist `985 KB`、ODB++ `449 KB`、**3D STEP `24.9 MB`**、**PDF `3.96 MB`**、**交互式 HTML BOM `82.0 MB`**、PCB Info `727 B` | 突破嘉立创 8 MB IPC 响应上限，商用级大体积 3D/iBOM 一次导出，**0 泄漏会话** |
