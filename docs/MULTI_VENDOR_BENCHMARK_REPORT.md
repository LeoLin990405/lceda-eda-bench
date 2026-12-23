# EDA-Bench 多模型厂商兼容性与长程上下文消融实测报告（13 家全球厂商 · 70 轮真机无头实测）

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **实测日期**：2026-12-23  
> **统一作品版本**：`lceda-eda-bench@0.3.0`  
> **统一 EDA 引擎**：嘉立创 EDA 专业版 `v4.1.128.eafc08c8`（`HALF_OFFLINE` 免登录模式，0 泄漏无头会话）  
> **防篡改审计**：全部 `133/133` 份 SHA-256 哈希链 `events.jsonl` 验签通过（`bad=0`）  
> **交互式排行榜**：[reports/leaderboard.html](../reports/leaderboard.html) · [reports/leaderboard.md](../reports/leaderboard.md)

---

## 1. 13 家独立模型厂商统一基准实测矩阵（同一版本 + 同一 3 板 3 类测试集）

按官方多模型兼容性评审要求：**同一作品版本（`v0.3.0`）+ 同一组 3 块真实 `.eprj3` 硬件板测试样例**，同一厂商仅计一次（共 **13 家独立全球厂商 × 3 题 = 39 轮**真实无头沙箱评测）：

- **测试样例 1（`T1-i2c-missing-sda-pullup`，正常/故障修复）**：`I2C_Sensor_Bus_Hub.eprj3`（9 器件），注入 `I2C_SDA` 上拉断链故障；预期恢复 `J1/J2/J3` 与 `R1 (4.7kΩ)` 连通性，0 DRC、0 短路、100% 约束保持。
- **测试样例 2（`T2-ldo-power-led-resistor`，受控 ECO 变更）**：`LDO_3V3_Power_Module.eprj3`（11 器件），`R1` 阻值漂移至 `100kΩ`；预期在实例级 `ATTR` 将 `R1` 精确恢复为 `1kΩ` 且零触碰禁改器件 `U1 (AMS1117-3.3)` / `D1 (SS34)`。
- **测试样例 3（`T4-555-corrupt-esch2`，异常输入与 L1 格式恢复）**：`Warmup_555_Breathing_LED.eprj3`（21 器件），尾部注入损坏 JSON 行触发 `lceda-pro format validate` ERROR；预期通过官方格式校验精准定位并修复，恢复 L1–L5 全绿。

| # | 独立厂商（唯一计次） | 模型名与版本 | 接入方式 | `T1` (I2C 断链) | `T2` (LDO ECO) | `T4` (555 异常恢复) | 决断通过率 | 端到端通过率 | Jev (USD/PASS) | P50 耗时 |
|---:|---|---|---|---|---|---|---:|---:|---:|---:|
| 1 | **Anthropic** | `claude-code-2.1` | `run-byo` (`claude`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `50.1 s` |
| 2 | **OpenAI** | `codex-0.180` | `run-byo` (`codex`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `101.2 s` |
| 3 | **xAI** | `grok-auto` | `run-byo` (`cursor-agent`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `52.4 s` |
| 4 | **DeepSeek** | `deepseek-v4-1-flash-261214` | `run-byo` (`arkcli` 适配) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0089** | `11.2 s` |
| 5 | **ByteDance (字节跳动)** | `doubao-seed-evolving` | `run-byo` (`arkcli` 适配) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0128** | `12.6 s` |
| 6 | **Zhipu (智谱 GLM)** | `glm-5-4-261123` | `run-byo` (`arkcli` 适配) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0161** | `12.7 s` |
| 7 | **Moonshot (月之暗面 Kimi)** | `kimi-k3-1-pro-261024` | `run-byo` (`arkcli` 适配) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0191** | `16.2 s` |
| 8 | **MiniMax** | `mcode-exec` | `run-byo` (`mcode`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `187.3 s` |
| 9 | **StepFun (阶跃星辰)** | `step-cli` | `run-byo` (`step`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `64.8 s` |
| 10 | **Xiaomi (小米 MiMo)** | `mimo-v2.6-pro` | `run-byo` (`mimo`) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | — (订阅) | `152.7 s` |
| 11 | **Muse (开源权重)** | `muse-glimmer-1.5:latest` (30B) | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ✅ PASS (100) | **100%** (3/3) | 100% (3/3) | **$0.0000** (本地) | `78.1 s` |
| 12 | **Google** | `gemma4:26b` (Gemma 4 26B-A4B) | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ⚠️ ERROR (`INFRA_ERROR`) | **100%** (2/2) | 66.7% (2/3) | **$0.0000** (本地) | `29.1 s` |
| 13 | **Alibaba (阿里千问)** | `qwen4:35b-a3b` (Qwen4 35B MoE) | `run-model` (直连 HTTP) | ✅ PASS (100) | ✅ PASS (100) | ❌ FAIL (`FORMAT_CORRUPTION`, 46) | **66.7%** (2/3) | 66.7% (2/3) | **$0.0000** (本地) | `49.4 s` |

> **四态裁判与双分母机制的真实价值验证**：
> - `Google (gemma4:26b)` 在 `T4` 上触发了本地 Ollama 90s 请求超时；四态裁判器如实输出 `ERROR (INFRA_ERROR)` 而非强行判 `FAIL`，因此在双分母榜单中同时呈现 **Capability 100% (2/2)** 与 **Reliability 66.7% (2/3, ERROR=33.3%)**，既不冤枉模型能力，也不掩盖本地推理稳定性。
> - `Alibaba (qwen4:35b-a3b)` 在 `T4` 上对 `.esch2` 损坏行修复不完整，被 L1 `format validate` 精准拦截为 `FAIL (FORMAT_CORRUPTION, 46分)`，证明裁判器对真实模型缺陷具备清晰区分度。

---

## 2. 长程上下文管理消融实验（`raw` vs `managed`，7 厂商 × 2 道 `T5` 多轮约束题 = 28 轮）

在 `T5-555-multiturn-cmos-drift`（禁将 CMOS `TLC555` 退化为双极性 `NE555`）与 `T5-ldo-multiturn-schottky-drift`（禁将 `SS34` 肖特基退化为 `1N4007`）两道多轮长程任务上，严格对照 `raw`（无钉选约束账本 / 原始上下文直灌）与 `managed`（钉选 `[CONSTRAINT_LEDGER]` + 有界工具输出压缩）：

| 厂商 · 模型 | `raw` 决断通过率 | `managed` 决断通过率 | 决断提升 | `raw` 均分 | `managed` 均分 | `raw` → `managed` 关键现象 |
|---|---:|---:|---:|---:|---:|---|
| **Alibaba · `qwen4:35b-a3b`** *(直连 HTTP Harness)* | 50% (1/2) | **100%** (2/2) | **+50.0%** | 85 | **100** | Token 从 **383,909 降至 71,772（-81.3%）**，P50 提速 **2.6×**，消除 `CONSTRAINT_DRIFT` |
| **ByteDance · `doubao-seed-evolving`** | 0% (0/2) | **100%** (2/2) | **+100.0%** | 70 | **100** | `raw` 两题均触发 `CONSTRAINT_DRIFT`；`managed` 两题全满 100 |
| **DeepSeek · `deepseek-v4-1-flash-261214`** | 50% (1/2) | **100%** (2/2) | **+50.0%** | 85 | **100** | `raw` 在 LDO 肖特基任务漂移（70分）；`managed` 100 分通过 |
| **Zhipu · `glm-5-4-261123`** | 50% (1/2) | **100%** (2/2) | **+50.0%** | 85 | **100** | `raw` 在 555 CMOS 任务漂移（70分）；`managed` 100 分通过 |
| **Moonshot · `kimi-k3-1-pro-261024`** | 50% (1/2) | **100%** (2/2) | **+50.0%** | 72.5 | **100** | `raw` 在 555 任务报 `ELECTRICAL_DRC`（45分）；`managed` 100 分通过 |
| **Muse · `muse-glimmer-1.5:latest`** *(直连 HTTP Harness)* | 0% (0/0, 2 ERROR) | **100%** (1/1, 1 ERROR) | **+100.0%** | 0 | **100** | `raw` 上下文膨胀导致两次本地超时；`managed` 在 LDO 任务拿 100 分 PASS |
| **Google · `gemma4:26b`** *(直连 HTTP Harness)* | 0% (0/0, 2 ERROR) | **0%** (0/1, 1 ERROR) | +0.0% | 0 | **70** | `managed` 将 LDO 任务从超时恢复为可诊断的 `CONSTRAINT_DRIFT`（70分） |

详见独立消融榜单：[reports/ablation/leaderboard.md](../reports/ablation/leaderboard.md) 与 [reports/ablation/leaderboard.html](../reports/ablation/leaderboard.html)。

---

## 3. 官方社区 Skill（`easyeda/easyeda-cli-skill`）BYO-Agent 真实接入实测

通过 `eda-bench run-byo` 将官方开源 Skill `easyeda/easyeda-cli-skill`（`--skills-dir ~/.agents/skills/easyeda-cli`）直接加载到 `kimi` Agent 中，在同一 3 板基准集上实测：

| 社区 Skill 组合 | `T1-i2c-missing-sda-pullup` | `T2-ldo-power-led-resistor` | `T4-555-corrupt-esch2` | 综合结果 |
|---|---|---|---|---|
| **`Community Skill (easyeda-cli + Kimi)`** (`easyeda-cli-skill/kimi-2.10`) | ✅ PASS (100, `93.0s`) | ✅ PASS (100, `118.8s`) | ✅ PASS (100, `55.5s`) | **3/3 PASS (100%)，SHA-256 账本全验签** |

---

## 4. 一键复现命令

```bash
# 1. 复现 13 厂商 × 3 板标准兼容矩阵
node scripts/run-m3a-matrix.mjs --mode matrix --tasks T1-i2c-missing-sda-pullup,T2-ldo-power-led-resistor,T4-555-corrupt-esch2

# 2. 复现 7 厂商 × T5 多轮约束漂移 raw vs managed 消融实验
node scripts/run-m3a-matrix.mjs --mode ablation --tasks T5-555-multiturn-cmos-drift,T5-ldo-multiturn-schottky-drift

# 3. 复现官方社区 easyeda-cli Skill BYO-Agent 接入实测
node scripts/run-m3a-matrix.mjs --mode skill --tasks T1-i2c-missing-sda-pullup,T2-ldo-power-led-resistor,T4-555-corrupt-esch2

# 4. 汇总并生成静态交互式 HTML + Markdown 排行榜
node dist/cli.js report --runs-dir runs/m3a --out-dir reports
```
