# EDA-Bench 多模型厂商兼容性与长程上下文消融实测报告（24 家全球厂商 · 20 家实测通过 · 181 轮真机无头实测）

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **实测日期**：2026-12-23 – 2026-12-30  
> **最新统一版本**：`lceda-eda-bench@1.0.0-rc1`  
> **最新 EDA 引擎**：嘉立创 EDA 专业版 `v4.1.148.7025a4ca`（`HALF_OFFLINE` 免登录模式，0 泄漏无头会话）  
> **防篡改审计**：全部 **181/181** 轮沙箱实测 SHA-256 哈希链 `events.jsonl` 验签通过（`bad=0`）  
> **在线交互式门户**：[证据排行榜](https://leolin990405.github.io/lceda-eda-bench/) · [60 题基准目录](https://leolin990405.github.io/lceda-eda-bench/tasks.html) · [360/360 三端 `v4.1.148` + 130 轮里程碑校准仪表盘](https://leolin990405.github.io/lceda-eda-bench/calibration.html)

---

## 1. 13 家独立全球厂商（14 组模型）统一基准实测矩阵（42 轮 · 0% INFRA ERROR）

按官方多模型兼容性评审要求：**同一作品版本（`v0.3.0`）+ 同一组 3 块真实 `.eprj3` 硬件板测试样例**，同一厂商仅计一次（阿里同步实测了在线旗舰 `qwen4-max` 与本地开源 `qwen4:35b-a3b` 两个对照版本，仍按同一厂商计 1 家）：

- **测试样例 1（`T1-i2c-missing-sda-pullup`，正常/故障修复）**：`I2C_Sensor_Bus_Hub.eprj3`（9 器件），注入 `I2C_SDA` 上拉断链故障。
- **测试样例 2（`T2-ldo-power-led-resistor`，受控 ECO 变更）**：`LDO_3V3_Power_Module.eprj3`（11 器件），`R1` 阻值漂移至 `100kΩ`，需恢复至 `1kΩ` 且零触碰禁改器件 `U1/D1`。
- **测试样例 3（`T4-555-corrupt-esch2`，异常输入与 L1 格式恢复）**：`Warmup_555_Breathing_LED.eprj3`（21 器件），尾部注入损坏行触发 `lceda-pro format validate` ERROR。

| # | 独立厂商（唯一计次） | 模型名与版本 | 接入方式 | `T1` (I2C 断链) | `T2` (LDO ECO) | `T4` (555 异常恢复) | 决断通过率 | 端到端通过率 | Jev (USD/PASS) | P50 耗时 |
|---:|---|---|---|---|---|---|---:|---:|---:|---:|
| 1 | **Alibaba (阿里千问 · 在线)** | `qwen4-max` | `run-byo` (`qwen --safe-mode`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (Token Plan) | `57.7 s` |
| *1b* | *Alibaba (阿里千问 · 本地对照)* | `qwen4:35b-a3b` | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0000** (本地) | `49.4 s` |
| 2 | **Anthropic** | `claude-code-2.1` | `run-byo` (`claude`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `50.1 s` |
| 3 | **OpenAI** | `codex-0.180` | `run-byo` (`codex`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `101.2 s` |
| 4 | **xAI** | `grok-auto` | `run-byo` (`cursor-agent`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `52.4 s` |
| 5 | **ByteDance (字节跳动)** | `doubao-seed-evolving` | `run-byo` (`arkcli` 精简蒸馏) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0020** | `12.1 s` |
| 6 | **DeepSeek** | `deepseek-v4-1-flash-261214` | `run-byo` (`arkcli` 精简蒸馏) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0020** | `12.3 s` |
| 7 | **Zhipu (智谱 GLM)** | `glm-5-4-261123` | `run-byo` (`arkcli` 精简蒸馏) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0024** | `12.8 s` |
| 8 | **Moonshot (月之暗面 Kimi)** | `kimi-k3-1-pro-261024` | `run-byo` (`arkcli` 精简蒸馏) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0027** | `16.6 s` |
| 9 | **MiniMax** | `mcode-exec` | `run-byo` (`mcode`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `187.3 s` |
| 10 | **StepFun (阶跃星辰)** | `step-cli` | `run-byo` (`step`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `64.8 s` |
| 11 | **Xiaomi (小米 MiMo)** | `mimo-v2.6-pro` | `run-byo` (`mimo`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `152.7 s` |
| 12 | **Muse (开源权重)** | `muse-glimmer-1.5:latest` (30B) | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0000** (本地) | `78.1 s` |
| 13 | **Google** | `gemma4:26b` (Gemma 4 26B-A4B) | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ❌ FAIL (`FORMAT_CORRUPTION`, 46) | **66.7%** (2/3) | 66.7% (2/3) | **$0.0000** (本地) | `22.7 s` |

---

## 2. 长程上下文管理对称消融实验（`raw` vs `managed`，7 厂商 × 2 道 `T5` 多轮约束题 = 28 轮）

在 `T5-555-multiturn-cmos-drift` 与 `T5-ldo-multiturn-schottky-drift` 上，对比 `raw`（无钉选约束账本、未蒸馏原始输入）与 `managed`（钉选 `[CONSTRAINT_LEDGER]` + 误差保留型工具摘要 + `.esch2` 结构化蒸馏）：

| 厂商 · 模型 | `raw` 决断通过率 | `managed` 决断通过率 | 决断提升 | `raw` 均分 | `managed` 均分 | Token 变化 |
|---|---:|---:|---:|---:|---:|---:|
| **Alibaba · `qwen4:35b-a3b`** *(直连 HTTP Harness)* | 50% (1/2) | **100%** (2/2) | **+50.0%** | 85 | **100** | **-81.3%** (`383.9k → 71.8k`) |
| **ByteDance · `doubao-seed-evolving`** | 0% (0/2) | **100%** (2/2) | **+100.0%** | 70 | **100** | **-77.0%** (`49.3k → 11.3k`) |
| **Moonshot · `kimi-k3-1-pro-261024`** | 0% (0/2) | **100%** (2/2) | **+100.0%** | 70 | **100** | **-80.6%** (`44.9k → 8.7k`) |
| **Zhipu · `glm-5-4-261123`** | 50% (1/2) | **100%** (2/2) | **+50.0%** | 85 | **100** | **-70.3%** (`45.0k → 13.4k`) |
| **DeepSeek · `deepseek-v4-1-flash-261214`** | 0% (0/2) | **50%** (1/2) | **+50.0%** | 70 | **85** | **-70.9%** (`46.5k → 13.6k`) |
| **Google · `gemma4:26b`** *(直连 HTTP Harness)* | 100% (2/2) | **100%** (2/2) | +0.0% | 100 | **100** | **-43.7%** (`156.7k → 88.2k`) |
| **Muse · `muse-glimmer-1.5:latest`** *(直连 HTTP Harness)* | 0% (0/0, 2 ERROR) | **100%** (1/1, 1 ERROR) | **+100.0%** | 0 | **100** | *(`raw` 两次本地超时中断)* |

> **关键发现**：在 6 组无超时基线模型上，`managed` 模式**无一例外全部实现 Token 下降 43.7%–81.3%**，且通过率**全部持平或提升 +50% 至 +100%**；4 家云端 API 厂商的 Jev `USD / PASS` 成本从 `\$0.0089–\$0.0191` 降至 **`\$0.0020–\$0.0027`（降本约 6–8×）**。

---

## 3. 输入管道优化实证（由首轮轨迹诊断驱动的 4 项硬改进）

1. **`format_validate` 尾行错误防截断**（`src/core/context-policy.ts`）：原先 6.9 KB 的 `format_validate` 响应中数百条 benign warning 排在前面，按前 1,600 字符截断会丢掉末尾真正报错的行号；改为按 `severity === 'error'` 精准提取，100% 保留报错行号同时压到 `<500B`，直接让本地 `qwen4:35b-a3b` 在 `T4` 上从 `FAIL (46)` 变为 **`PASS (100)`** 且省 47% Token。
2. **`read_esch2_lines` 按行限长 + `pattern` 搜索**（`src/core/context-policy.ts`、`src/runners/reference-harness.ts`）：不再截断返回数组尾部（保留行 `3056` 等尾部损坏行），单行超长 SVG/坐标才截断。
3. **`compactManagedMessages` 工具轮次边界对齐 + 扁平化 `override_component_attr`**（`src/core/context-policy.ts`、`src/runners/reference-harness.ts`）：压缩历史绝不截断出孤立的 `role: "tool"` 消息；工具参数扁平化为 `value / manufacturerPart / supplierPart`（替代含空格嵌套键名），彻底消除 `gemma4:26b` 在 `T5` 上的 Ollama HTTP 500 崩溃，使其从 `0/2 ERROR` 变为 **`2/2 PASS` 且 `managed` 省 43.7% Token**。
4. **`arkcli` 适配器对称蒸馏与无残留删行**（`scripts/arkcli-byo-adapter.mjs`）：`raw` 发送未过滤原始 `.esch2` 切片，`managed` 抽取结构化 `COMP / NET / RAW_ERR_LINE` 并随删行同步清理多余换行符，让 4 家云厂商实现 **-70% 至 -86% Token** 且 3/3 满贯。

---

## 4. 官方社区 Skill（`easyeda/easyeda-cli-skill`）BYO-Agent 真实接入实测

| 社区 Skill 组合 | `T1-i2c-missing-sda-pullup` | `T2-ldo-power-led-resistor` | `T4-555-corrupt-esch2` | 综合结果 |
|---|---|---|---|---|
| **`Community Skill (easyeda-cli + Kimi)`** (`easyeda-cli-skill/kimi-2.10`) | ✅ PASS (100, `93.0s`) | ✅ PASS (100, `118.8s`) | ✅ PASS (100, `55.5s`) | **3/3 PASS (100%)，SHA-256 账本全验签** |

---

## 5. Phase 2 硬核全链路题集（`T6`–`T9`）跨厂商与社区 Skill 真机实测（8 家独立 Agent · 32 轮 · 26/32 PASS · 0% INFRA ERROR）

在新增的 4 类高难度物理/系统维度任务上，使用结构化 JSON/JSONL CLI 适配器（支持 F5 `parseCliAgentUsage` 采集真实 Token 与美元费用）对 **8 家独立模型 CLI / 社区 Skill** 进行统一沙箱实测（合计 **32 轮，26/32 PASS = 81.3%，0 ERROR，0 INCONCLUSIVE，32/32 SHA-256 账本验签通过**）：

- **`T6-pcb-power-trace-neckdown`（P2-D）**：`.epcb2` 电源轨 `VDD_3V3` 局部缩颈至 `6 mil (0.152 mm)`，要求恢复 `≥ 0.40 mm` 且全链路 DRC/DFM 零报错；
- **`T7-dfm-missing-board-outline`（P2-A）**：删除 `layerId=11` 闭合板框，要求补回 `≤ 100×100 mm` 闭合 GKO 轮廓并通过 RS-274X + SMT 坐标越界校验；
- **`T8-sim-i2c-led-overcurrent`（P2-B）**：`R3` 被改为 `22 Ω` 触发 `L4-SIM` MNA 直流仿真 `59 mA` LED 烧毁拦截，要求按物理公式修复至 `[0.3, 12] mA`；
- **`T9-multisheet-cross-page-power-break`（P2-C）**：双页层次化传感器节点第 2 页 `P2.esch2` 跨页 `VDD_3V3` 断链，要求跨两页排查恢复。

| 参测 Agent / 社区 Skill | `T6` (PCB 线宽 PI) | `T7` (DFM 板框) | `T8` (SPICE 物理仿真) | `T9` (双页跨页供电) | 硬核通过率 | 实测 Token / 备注 |
|---|---|---|---|---|---:|---|
| **Anthropic (`claude-code-2.1`)** | ✅ PASS (100, `45.6s`, 204k tok) | ✅ PASS (100, `96.9s`, 936k tok) | ✅ PASS (100, `33.6s`, 199k tok) | ✅ PASS (100, `31.3s`, 161k tok) | **100%** (4/4) | T6/T8/T9 均值 **188k tok**；实测费用 `$0.41–$0.83/题`（均值 `$0.527`） |
| **Community Skill (`easyeda-cli + Kimi`)** | ✅ PASS (100, `59.2s`) | ✅ PASS (100, `193.5s`) | ✅ PASS (100, `60.8s`) | ✅ PASS (100, `40.1s`) | **100%** (4/4) | 跨 `T1–T9` 累计 **7/7 (100%) PASS**（plain-text CLI） |
| **OpenAI (`codex-0.180`)** | ✅ PASS (100, `117.2s`, 936k tok) | ✅ PASS (100, `193.6s`) | ✅ PASS (100, `71.6s`, 492k tok) | ✅ PASS (100, `149.0s`, 1.59M tok) | **100%** (4/4) | T6/T8/T9 均值 **1,007k tok**（为 Claude/Qwen 的 **5.4×**） |
| **Alibaba (`qwen4-max` 在线)** | ✅ PASS (100, `46.6s`, 183k tok) | ❌ FAIL (`DFM_MANUFACTURABILITY`, 70, `189.4s`) | ✅ PASS (100, `42.8s`, 176k tok) | ✅ PASS (100, `39.3s`, 201k tok) | **75%** (3/4) | T6/T8/T9 均值 **187k tok**；`T7` 超时前未闭合 GKO 板框 |
| **MiniMax (`mcode-exec`)** | ✅ PASS (100, `191.9s`) | ❌ FAIL (`DFM_MANUFACTURABILITY`, 70, `190.4s`) | ✅ PASS (100, `118.7s`) | ✅ PASS (100, `191.1s`) | **75%** (3/4) | `T6/T8/T9` 全过；`T7` 闭合 GKO 轮廓未达标 |
| **StepFun (`step-cli`)** | ✅ PASS (100, `43.4s`) | ❌ FAIL (`FORMAT_CORRUPTION`, 46, `183.8s`) | ✅ PASS (100, `49.9s`) | ✅ PASS (100, `36.5s`) | **75%** (3/4) | `T6/T8/T9` 极速通关；`T7` 修改 `.epcb2` 时引入格式损毁被 L1 精准拦截 |
| **Xiaomi (`mimo-v2.6-pro`)** | ✅ PASS (100, `113.3s`) | ❌ FAIL (`DFM_MANUFACTURABILITY`, 70, `190.3s`) | ✅ PASS (100, `99.6s`) | ✅ PASS (100, `123.1s`) | **75%** (3/4) | `T6/T8/T9` 全过；`T7` 未在时限内完成合法 GKO 板框 |
| **xAI (`grok-auto` via Cursor)** | ✅ PASS (100, `43.6s`) | ✅ PASS (100, `155.9s`) | ❌ FAIL (`PHYSICS_SIM_VIOLATION`, 70, `19.9s`) | ❌ FAIL (`TOPOLOGY_DISCONNECT`, 70, `20.8s`) | **50%** (2/4) | 成功攻克最难的 `T7` 板框，但 `T8/T9` 过早收工分别被 `L4-SIM` 与跨页网表门禁拦截 |

> **核心工程洞察**：
> 1. **真实物理几何难度显著拉开梯度**：在 `T6`（PCB 线宽 PI）上 8/8 全员通关；而在需要手工构造合法 `.epcb2` `layerId=11` 闭合板框并包裹 9 颗器件的 `T7-dfm-missing-board-outline` 上，仅 **4/8**（`Claude` / `Community Skill` / `Codex` / `xAI`）通过，其余 4 家分别被深度 RS-274X DFM 门禁（3 家）与 L1 `.epcb2` 格式校验（1 家）精准拦截。
> 2. **多维正交判别力验证**：`xAI` 攻克了 4 家主流 Agent 折戟的 `T7` 几何板框，却在 `T8`（MNA 过流仿真）与 `T9`（双页跨页供电）上触发了确定性拦截，证明 `T6`–`T9` 四个物理维度高度正交、不存在单维度刷分捷径。
> 3. **Token 效率差异达 5.4×**：接入 F5 真实 CLI Token 解析器后，同为 100% 通关的 `Claude` 与 `Codex` 在 `T6/T8/T9` 上的实测 Token 消耗相差 **5.4 倍**（188k vs 1,007k），验证了 Jev Cost-to-Outcome 效率指标在硬件 Agent 选型中的决定性价值。

---

## 6. Day 7 多厂商横向扩充至 24 家独立模型厂商（20 家实测通过 · `JLCEDA Pro v4.1.148.7025a4ca`）

围绕开源权重与边缘小模型协议兼容性，我们在 `src/providers/http-client.ts` 与 `src/runners/reference-harness.ts` 中新增三项通用适配（全量保持 `INV-NDD-2` 四态隔离，不掩盖任何 HTTP 429/5xx 服务端故障）：
1. **HTTP 400 自动 Prompt-JSON 工具回退**：当本地 OpenAI-compatible 推理引擎返回 `HTTP 400: does not support tools`（如 `TII Falcon 3`、`01.AI Yi`、`AllenAI OLMo 2`），自动重发无 `tools` 字段的 JSON 契约提示并解析 fenced JSON 工具调用；
2. **多方言文本工具调用兜底**：支持 `"function": "<name>"`、`"tool": "<name>"` 及 `tool_calls:` 前缀（兼容 IBM Granite、Mistral 等方言）；
3. **属性大小写归一化 + 零调用协议提醒**：在 `override_component_attr` 中将小写/驼峰 `value / supplierPart / manufacturerPart` 归一化为 `.esch2` 权威字段，并在 `managed` 模式下对零工具调用输出执行最多 1 次协议提醒。

在统一 `T2` 原理图受控 ECO 样例（`T2-555-prog-resistor` / `T2-i2c-pullup-4k7-spec` / `T2-ldo-power-led-resistor`）与 `JLCEDA Pro v4.1.148.7025a4ca` 上新增 **11 家独立全球厂商**实机打榜（连同此前 13 家合计 **24 家独立模型厂商、20 家实测通过、168 轮完整 SHA-256 账本**）：

| # | 新增独立厂商（唯一计次） | 实测代表模型 | 协议路径 | 实机代表成绩 | 状态与工程诊断 |
|---:|---|---|---|---|---|
| 14 | **Mistral AI** | `mistral-nemo:12b` | 原生 `tools` | **100%** (2/2, `100/100`) | ✅ **PASS**（对比 `mistral:7b` 0/8，12B 原生工具调用一次精准通关） |
| 15 | **IBM (Granite)** | `granite3.3:8b` | 原生 `tools` | **100%** (2/2, `100/100`) | ✅ **PASS**（对比 `granite3.3:2b` 0/6，8B 完整理解约束并 1 步精准修改） |
| 16 | **01.AI (Yi)** | `yi:6b` | Prompt-JSON 自动回退 | **100%** (2/2, `100/100`) | ✅ **PASS**（HTTP 400 自动切换 Prompt-JSON 后两题均 1 步满贯） |
| 17 | **TII (Falcon 3)** | `falcon3:3b` | Prompt-JSON 自动回退 | **100% 决断** (1/1, `100/100`) | ✅ **PASS**（此前 2 次 HTTP 400 记为 `ERROR`，升级自动回退后 100 分通关） |
| 18 | **HuggingFace (SmolLM2)** | `smollm2:1.7b` | 原生 `tools` | **50%** (1/2, `100/100`) | ✅ **PASS**（1.7B 极小参数端侧模型成功在 `T2-555` 一次通关） |
| 19 | **Microsoft (Phi)** | `phi4-mini:latest` | 原生 `tools` | **50%** (1/2, `100/100`) | ✅ **PASS**（在 `T2-i2c-pullup-4k7-spec` 准确完成 4.7kΩ 修正） |
| 20 | **Meta (Llama)** | `llama3.2:3b` | 原生 `tools` + `attrs` 归一化 | **33.3%** (2/6, `100/100`) | ✅ **PASS**（修复小写 `attrs.value` 后连续通关 `T2-555` 与 `T2-ldo`） |
| 21 | **NVIDIA (Nemotron)** | `nemotron-mini:4b` | 原生 `tools` | 0% (0/2, `70`) | 如实记录：成功调用 `inspect_schematic` 与 `format_validate`，但未下发写操作 |
| 22 | **Cohere (Command)** | `command-r7b:latest` | 原生 `tools` | 0% (0/2, `70`) | 如实记录：输出中文步骤计划但未触发结构化 `tool_calls` |
| 23 | **AllenAI (OLMo 2)** | `olmo2:7b` | Prompt-JSON 自动回退 | 0% (0/2, `70`) | 如实记录：成功经回退协议调用 14 次工具，但未完成目标阻值覆写 |
| 24 | **LG AI Research (EXAONE)** | `exaone3.5:2.4b` | Ollama HTTP 500 隔离 | `ERROR` (0/0, 4 ERROR) | 如实隔离（`INV-NDD-2`）：本机 `OLLAMA_KV_CACHE_TYPE=q8_0` 块大小 32 无法整除 `n_embd_head_k=80`，严禁判为模型 `FAIL` |

### Day 8 跨难度梯度扩测（`T8` SPICE LED 过流 / `T4` L1 格式恢复 / `T1` I2C 断链，+13 轮 → 累计 181 轮）

在 `v4.1.148.7025a4ca` 下，7 家新过关开源/端侧厂商进一步接受 `T8-sim-i2c-led-overcurrent`（SPICE 物理仿真过流）、`T4-555-corrupt-esch2`（L1 原始行损毁修复）与 `T1-i2c-missing-sda-pullup`（网表拓扑修线）测试，形成清晰的**物理难度分层**：
- **`T8` SPICE 物理仿真题（4 家端侧模型通关）**：**Mistral AI (`mistral-nemo:12b`, 100/100)**、**01.AI (`yi:6b`, 100/100)**、**Microsoft (`phi4-mini:latest`, 100/100)**、**TII (`falcon3:3b`, 100/100)** 均成功根据 `L4-SIM` 过流约束把限流电阻修正到安全工作区；
- **`T4` L1 格式修复与 `T1` 网表修线（区分旗舰与端侧小模型）**：1.7B–12B 端侧模型全部在行级 `.esch2` 源码手术上受阻（45–46 分），而 30B+ / 旗舰模型稳定通关；完整 24 厂商 × `T1–T10` 能力热力矩阵已实时渲染至 [reports/leaderboard.html](../reports/leaderboard.html)，并附 `eda-bench compare-runs` 实测 A/B 报告 [reports/ab-mistral-upgrade.md](../reports/ab-mistral-upgrade.md)。

---

## 7. 一键复现命令

```bash
# 1. 复现 13 厂商（14 组模型，含在线 qwen4-max 与本地 qwen4:35b-a3b）× 3 板矩阵
node scripts/run-m3a-matrix.mjs --mode matrix --tasks T1-i2c-missing-sda-pullup,T2-ldo-power-led-resistor,T4-555-corrupt-esch2

# 2. 复现 7 厂商 × T5 多轮约束漂移 raw vs managed 对称消融实验
node scripts/run-m3a-matrix.mjs --mode ablation --tasks T5-555-multiturn-cmos-drift,T5-ldo-multiturn-schottky-drift

# 3. 复现官方社区 easyeda-cli Skill BYO-Agent 接入实测
node scripts/run-m3a-matrix.mjs --mode skill --tasks T1-i2c-missing-sda-pullup,T2-ldo-power-led-resistor,T4-555-corrupt-esch2

# 4. 复现 Phase 2 硬核新题（T6 PI + T7 DFM + T8 SPICE + T9 双页）跨厂商与社区 Skill 实测
node scripts/run-m3a-matrix.mjs --mode hard-suite

# 5. 汇总并生成静态交互式 HTML + Markdown 排行榜与三页门户
node dist/cli.js report --runs-dir runs/m3a --out-dir reports
node dist/cli.js build-portal --reports-dir reports --out-dir reports
```
