# EDA-Bench · 嘉立创 EDA 专业版硬件 AI 自动化评测基准与四态确定性裁判台

[![EDA-Bench 3-OS CI](https://github.com/LeoLin990405/lceda-eda-bench/actions/workflows/ci.yml/badge.svg)](https://github.com/LeoLin990405/lceda-eda-bench/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/Release-v1.0.0--rc1-141413)](https://github.com/LeoLin990405/lceda-eda-bench/releases)
[![Unit Tests](https://img.shields.io/badge/Unit_Tests-323%2F323_PASS-2D6A4F)](https://github.com/LeoLin990405/lceda-eda-bench/actions/workflows/ci.yml)
[![3-Min Judges Guide](https://img.shields.io/badge/3--Min_Judges_Guide-Quick_Verify-1871FF)](docs/JUDGES_GUIDE.md)
[![Formal Verification](https://img.shields.io/badge/Formal_Verification-Lean4_Z3_Quint_TLA%2B_5%2F5-2D6A4F)](docs/FORMAL_VERIFICATION.md)
[![Real-World OSHW](https://img.shields.io/badge/Real--World_OSHW-5_MIT_Boards_1104%E2%86%920-2D6A4F)](docs/REAL_WORLD_ENGINEERING_BENCHMARK.md)
[![Live Evidence Workbench](https://img.shields.io/badge/Live_Leaderboard-181_Trials_24_Vendors-D97757)](https://leolin990405.github.io/lceda-eda-bench/)
[![60-Task Catalog](https://img.shields.io/badge/60--Task_Catalog-T1--T10-2D6A4F)](https://leolin990405.github.io/lceda-eda-bench/tasks.html)
[![3-OS Oracle Calibration](https://img.shields.io/badge/3--OS_Oracle-360%2F360_v4.1.148-2D6A4F)](https://leolin990405.github.io/lceda-eda-bench/calibration.html)

> **#嘉立创EDA AI生态热身赛** · 工具生态赛道参赛作品 · **[评委 3 分钟一键验收指南 (`docs/JUDGES_GUIDE.md`)](docs/JUDGES_GUIDE.md)** · **`v1.0.0-rc1` 发布候选（`v1.3` 物理闭环增强）** · **macOS / Ubuntu Linux / Windows 11 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` × 60 题 = 360/360 + 15 套里程碑 / 130 轮实机零误差校准（`0% FPR / 0% FNR / 0 ERROR / 0 泄漏会话`）+ 24 家独立全球模型厂商（20 家实测通过）181 轮真机实测 + 5 引擎形式化验证（Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件，实捕并修复 4 个真实边界缺陷）+ 上游官方仓实证缺陷报告 [easyeda/kicad-to-easyeda-eprj3#5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)** · **7 块真实 `.eprj3` 硬件板（含原生 4 层 JLC04161H-7628）× 60 题（`T1`–`T10`）+ 24 MCP Tools（含 `#18 eda_eval_skill`、`#19 eda_export_pcba_pack`、`#20 eda_optimize_bom`、`#21 eda_suggest_fixes`、`#22 eda_check_geometry_tamper`、`#23 eda_check_mechanical_fit`、`#24 eda_closure_metrics`，Dual-MCP 共 27 工具）/ 4 Resources / 6 Prompts + PrimePCB 对齐 `.epcb2` 物理设计闭环（防篡改几何守卫 `check-geometry`、2.5D/3D 限高与接插件装配 `check-fit`、基于 3D 铜皮图精确 KCL 节点电导求解 `pcb-copper-graph.ts` 的布板后寄生与全铜回流路径追踪、并排四态决断与 Fixed-K 物理闭环指标 `closure-metrics` + fail-closed `closure-collector.ts`）+ 哈希绑定人工签核账本（`signoff`）与冻结 Wave 0 放行门禁（`BLOCKED_ERROR`/`BLOCKED_FAIL`/`BLOCKED_INCONCLUSIVE`/`NEEDS_SIGN_OFF`/`READY`）+ 零配置自动 PCB EMC/PI 体检 + 嘉立创批量 BOM 成本与 Basic 基础库优化器（`optimize-bom`）+ 确定性物理修复规划器（`suggest-fixes`）+ 自动电源树与 RC NGspice 发现 + Skill A/B 实测与 Trace2Skill 进化器 + 多 Agent 原生插件分发套件（`.claude-plugin`/`.codex-plugin`/`.cursor`/`.opencode` + `install-agent-kit.mjs` + `easyeda-viewer` 7 板直达）+ Studio v4.6 + 嘉立创品牌色双语云端门户 v9（`/` 与 `/en/`）+ 5 块真实 MIT 开源硬件工业多层板压测（`1,104 → 0` L1 修复）**

**EDA-Bench** 是面向嘉立创 EDA 专业版（`.eprj3` 工程格式 + `lceda-pro` 内置 CLI）的**开源、中立硬件 AI 自动化评测基准、五层四态确定性裁判台与多模型长程回归平台**——首个面向嘉立创 EDA 专业版原生引擎（对比现有 KiCad-only 学术基准如 PrimePCB / PCBWorld-Bench / Open-Schematics-Eval / HWE-Bench）打通 **原理图 → PCB DRC → 飞线 → 封装同步 → 2.5D/3D 装配与布板后铜皮寄生闭环 → Gerber & SMT 坐标制造门禁** 的全链路评测与审计基础设施。

---

## 核心亮点与工程架构

1. **五层四态确定性裁判器（`PASS | FAIL | INCONCLUSIVE | ERROR`）**：
   - 严格隔离模型缺陷（`FAIL`）与基础设施故障（`ERROR`，如缺 CLI、桥接断连、API 限流），绝不把不确定性强行归零污染模型榜单。
   - **L1 格式合宪层**：`lceda-pro format validate` 校验 `.esch2`（及全链路 `.epcb2`）零 ERROR，发现损坏源码立即定位行号并安全短路。
   - **L2 落盘与布局一致层**：强制等待 `waitForPersistReady` + `waitForAllDocsConsistent` 屏障，执行 `checkComponentOverlaps` 零重叠检查。
   - **L3 电气 + PCB 物理 DRC 门禁层**：调用 `eda.sch_Drc.check`、以及 `--include-pcb` / `T6` 下的 `eda.pcb_Drc.check` 与 `eda.pcb_Document.getRatlines()`，分级统计原理图错误、PCB 物理间距/短路/断连违规与未布通飞线。
   - **L4 网表拓扑 + 原理图↔PCB 封装同步 + 深度 JLCPCB DFM + 工业级 SI/PI/EMC 引擎 + NGspice-47 波形仿真 & BOM 降额成本审计**：解析 JLCEDA v2.0.0 JSON 网表（`.enet`）与 BOM；零依赖解压真实 `gerber.zip` 校验 RS-274X 板框/钻孔与 UTF-16LE SMT 坐标越界；解析 `.epcb2` `LINE`/`ARC`/`POUR`/`POURED`/封装焊盘/丝印执行 **IPC-2221B 载流、覆铜平面、USB 差分对、封装碰撞、丝印压焊盘** 门禁；接入真实 **NGspice-47**（无本机时透明回退纯 TS 求解器）跑 `.tran` 瞬态上升沿与 `.ac` 波特图 `-3dB` 带宽并直出内联 **SVG 波形图**；自动审计电容耐压降额（$V_{\text{rated}} \ge 1.5\times V_{\text{work}}$）、电阻功耗降额（$P_{\text{diss}} \le 50\% P_{\text{rated}}$）与 **JLCPCB Basic/Extended SMT 换料费与替代建议**。
   - **L5 视觉与防篡改审计层**：自动归档原理图 PNG、Netlist、BOM、Gerber、UTF-8 解码后的 Pick&Place、`report.json`、`report.md`、`waveform.svg` 以及 **SHA-256 哈希链审计账本（`events.jsonl`）**；`audit-certificate.html` 与 `diff-report.html` 内置**零依赖交互式 HTML5 Canvas Gerber 多层预览器**（支持勾选 GTL/GBL/GTS/GBS/GTO/GKO/DRL/PnP、滚轮缩放拖拽平移、点击违规项跳至精确板面坐标，以及 PR 前后红绿叠加 Diff 与器件位移箭头），也支持 `eda-bench render-gerber` 独立一键出图。
2. **7 块真实在售立创器件 `.eprj3` 工程 × 60 道分级基准任务（覆盖 10 大类 `T1`–`T10`）**：
   - `fixtures/board-555-typec`：21 器件 1S 锂电 Type-C + TP4056 + CMOS TLC555 呼吸灯板
   - `fixtures/board-ldo-3v3-power`：11 器件 USB-C + SS34 防反接肖特基 + AMS1117-3.3 1A 电源模块
   - `fixtures/board-i2c-sensor-bus`：9 器件 3.3V I2C 传感器双 Qwiic 集线板（含 4.7kΩ SDA/SCL 上拉）
   - `fixtures/board-i2c-routed-pcb`：9 器件全布通 PCB + DFM 黄金样本（`49.2 × 32.74 mm`、93 条走线、8 过孔、0 DRC、0 飞线）
   - `fixtures/board-multisheet-sensor-node`：20 器件 2 页层次化传感器节点（`P1` 电源页 + `P2` 双 Qwiic I2C 页）
   - `fixtures/board-usb-power-sensor-pcb`：2 页 20 器件 2 层工业级 USB-C 电源 + USB 差分对 + 双 Qwiic 传感器全布通 PCB（`66.04 × 43.99 mm`、251 条走线、27 过孔、41 钻孔、`2,767 mm²` 底层 `GND` 覆铜、0 DRC、0 飞线）
   - **`fixtures/board-4layer-usb-sensor-hub`（`v0.12.0` 原生 4 层工业板）**：完整 **JLC04161H-7628** 4 层叠层（Top 1oz / Prepreg `0.21mm Er=4.6` / **`Inner1` L15 GND 参考地平面** / Core `1.065mm Er=4.5` / **`Inner2` L16 VDD_3V3 内电层** / Prepreg `0.21mm` / Bottom 1oz，总厚 `1.61mm`），直出 13 层真实 Gerber（含 `Gerber_InnerLayer1.G1`/`G2`），支持 `eda.pcb_Layer.getStackup()` 自动驱动 IPC-2141 阻抗校验与内电层跨分割门禁
   - 覆盖全部 **10 大类**：`T1`–`T9` + **`T10_INDUSTRIAL_SI_PI_EMC`**（IPC-2221B 载流温升、4 层内电层覆铜/跨分割缝、自动叠层 IPC-2141 差分阻抗、锐角酸蚀陷阱、封装碰撞、丝印压焊盘、固件引脚契约、KiCad 迁移 Schema 门禁）。
3. **26 家全球模型预设统一适配（已实测 24 家独立模型厂商 × 181 轮真机沙箱，20 家实测 PASS）+ 长程上下文消融开关（`raw` vs `managed` vs `Conductor-Loop`）**：
   - 基于 Vercel AI SDK v7（`@ai-sdk/openai` / `@ai-sdk/anthropic` / `@ai-sdk/google` / `@ai-sdk/openai-compatible`）+ HTTP 400 自动 Prompt-JSON 回退与开源模型文本工具调用兜底解析，统一适配 Anthropic / OpenAI / Google / DeepSeek / Alibaba(Qwen) / Moonshot(Kimi) / Zhipu(GLM) / MiniMax / ByteDance(豆包) / StepFun / Xiaomi(MiMo) / xAI(Grok) / Mistral AI / Meta(Llama) / Microsoft(Phi) / IBM(Granite) / 01.AI(Yi) / TII(Falcon 3) / HuggingFace(SmolLM2) / NVIDIA(Nemotron) / Cohere(Command) / AllenAI(OLMo 2) / LG(EXAONE) / OpenRouter / Muse / Ollama；社区复现与打榜指南见 [docs/COMMUNITY_EVAL_GUIDE.md](docs/COMMUNITY_EVAL_GUIDE.md)。
   - 支持 `--context-mode raw`（原始长对话直灌）与 `--context-mode managed`（结构化压缩 + 钉选 `[CONSTRAINT_LEDGER]` 硬件约束账本）对照消融实验。
4. **BYO-Agent 社区生态接入 + Jev Cost-to-Outcome 排行榜**：
   - 任意第三方 CLI Agent 或社区参赛 Skill 可通过 `eda-bench run-byo` 一行接入沙箱跑分。
   - `eda-bench report` 生成零外部依赖、支持深浅色切换的交互式 HTML 排行榜（含 Jev `USD/PASS` 效率前沿 SVG 图、Failure Taxonomy 失效分布与一键复制复现命令）。
5. **隔离式 5 引擎形式化验证与对抗式加固（[`formal/`](formal/) · 详见 [docs/FORMAL_VERIFICATION.md](docs/FORMAL_VERIFICATION.md)）**：
   - 零增加 `package.json` 依赖，在独立 `formal/` 目录集成 **Lean 4**（23 条 `SPEC-02` 裁判、签核、物理闭环、`inconclusive_maps_to_exit_code_2`、`physError_implies_blocked_error` 与 `unified_release_precedence_total_order` 公理机器证明，0 `sorry`）、**Z3 SMT**（9 证明：I2C 上拉 / LED 过流 / BOM 降额 / Buck 热耗 / 降额严格度格单调性 / PCBA 批量成本守恒 / 铜皮走线 R-IR Drop / 3D 干涉与接插件净空格 + `memfw` 冲突决策 `UNSAT Core` 抽取）、**Quint**（2,000 轨迹模拟）、**TLA+ TLC**（1,285 状态 / 141 去重状态穷举验证零泄漏与零回退）与 **Hypothesis**（21 套件直接对编译后 `dist/` 发起对抗检验，含 32-cell + 960-cell 统一 5 态放行门禁 Lean `#eval` 对齐、KCL 并联降阻/Fixed-K 闭环与 R3 断裂铜皮/THT L12/未灌铜框不变量），在原 100/100 单测全绿时实捕并修复 4 个真实边界缺陷（`BUG-FV-01`–`BUG-FV-04`），结果直出机器证书 [`reports/formal-verification-certificate.json`](reports/formal-verification-certificate.json) 并展示于 Portal 校准页。
6. **真实工业级开源硬件压测与内核加固（[docs/REAL_WORLD_ENGINEERING_BENCHMARK.md](docs/REAL_WORLD_ENGINEERING_BENCHMARK.md) · [`reports/real-world-stress.json`](reports/real-world-stress.json)）**：
   - 拉取 3 个真实 MIT 开源硬件仓的 **5 块非合成 KiCad 多层板**（含 6 层 5 页 79 器件 `USB-LiDAR-VL53L9` 与 4 层 58 器件 `NeuroDAQ-ADS1299`），通过官方 `kicad-to-easyeda-eprj3` 转换后投入真实 `JLCEDA Pro v4.1.148` 全链路五层审计，实捕并根治 **`BUG-RW-01`**（Pick&Place/BOM TSV 未转义英寸引号 `"0.05" HEADER"` 崩溃）、**`BUG-RW-02`**（`.epcb2` `layerBrightness` / `ARC.arcType` / `DIMENSION` Schema 漂移）与 **`BUG-RW-03`**（`.esch2` 孤立 `LINE_GROUP_DANGLING` 合成 `WIRE` 父组），L1 报错从 **`1,104 → 0`**（100% L1 PASS），并新增自动 400kHz I2C 上拉 RC 上升时间物理估算、同 LCSC 料号参数冲突、IC 电源去耦审计与综合工程门禁耦合评分。
7. **四大工程纵深扩展（Track A–D）+ `v1.3` PrimePCB 对齐物理设计闭环**：
   - **Track A · 自动电源树与模拟 RC NGspice 发现**（`src/core/power-tree.ts` · `src/judge/powertree-sim.ts`）：从 `.enet` 自动识别 LDO / Buck / Boost / Charger / PMIC 稳压器拓扑，反算反馈分压输出电压（$V_{\text{out}} = V_{\text{ref}}(1 + R_{\text{top}}/R_{\text{bot}})$）、估算功耗与结温 $T_j$，自动发现无源低通/高通 RC 滤波级并调用 `ngspice-47` 跑 `.ac` 波特图验证理论 vs 仿真 $-3\text{dB}$ 截止频率，直接写入 `audit`/`verify-board` 证书与 Studio v4.6 折叠详情。
   - **Track B · Skill A/B 实测基准与裁判驱动 Skill 进化器（`Trace2Skill`）**（`src/core/skill-eval.ts` · `src/runners/skill-benchmark.ts` · `eval-skill` · MCP `#18 eda_eval_skill`）：双隔离沙箱量化对照 `baseline`（无 Skill）vs `with-skill`（挂载任意 `SKILL.md`）的分数、耗时与修复层数，并从 L1–L5 确定性裁判失败证据自动去重合成可落盘的 Skill Markdown 规则补丁，结果直出 `reports/skill-benchmark-ab.json` 与云端门户校准页。
   - **Track C · 零失误制板签核门禁、哈希绑定人工签核账本与已验签 PCBA 投板包**（`src/core/fab-verify.ts` · `src/core/signoff-ack.ts` · `src/ledger/signoff-store.ts` · `src/runners/pcba-packager.ts` · `--profile desktop|strict|automotive` · `signoff` / `export-pcba-pack` / `verify-pcba-pack` · `scripts/sync-doc-metrics.mjs`）：拦截 DNP 误入 Pick&Place、非正交 SMT 旋转角、同规格极性器件朝向漂移与 Excellon `G85` 槽孔；通过 `.eda-bench/signoffs.jsonl` SHA-256 链式账本将每项人工签核强绑定至工程源码指纹（改板 1 字节自动失效、硬 `FAIL` 永不可豁免），放行后一键导出 DNP 自动剔除且带全文件 SHA-256 清单的嘉立创 PCBA 投板 ZIP 并支持离线验签；同步提供模型数值声明 vs SPICE 物理真值幻觉核销台账与 CI 文档指标守护。
   - **Track D · 多 Agent 原生插件分发套件、`easyeda-viewer` 离线直达与硬件智能体闭环引擎**（`src/core/auto-board-rules.ts` · `src/core/bom-optimizer.ts` · `src/core/fix-planner.ts` · `.mcp.json` · `.claude-plugin/` · `.codex-plugin/` · `.cursor/` · `.opencode/` · `scripts/install-agent-kit.mjs`）：新增零配置自动 PCB EMC/PI 体检（去耦电容/ESD TVS/晶振对称/IPC-2221B 高压净距/电源走线缩颈与单过孔）、嘉立创 `5/20/100` 批量 BOM 成本与防降级 Basic 基础库替换优化器（`optimize-bom`）、以及零 LLM 幻觉的确定性物理修复规划器（`suggest-fixes`，输出 IPC-2221B 线宽、E24 I2C 上拉、耐压/功率封装档位与中文步骤 + Agent Patch Intent）；开箱支持 Claude Code / Codex / Cursor / OpenCode / Antigravity 双 MCP（Dual-MCP 共 27 工具）与 7 块基准板 `easyeda-viewer` 零 CDN 离线预览。
   - **`v1.3` PrimePCB 对齐物理设计闭环引擎**（`src/core/geometry-guard.ts` · `src/core/mechanical-fit.ts` · `src/core/pcb-copper-graph.ts` · `src/core/post-layout-parasitics.ts` · `src/core/error-catalog-closure.ts`（18 条物理闭环诊断码）· `src/eval/closure-metrics.ts` · `src/runners/closure-collector.ts` · CLI `check-geometry` / `check-fit` / `closure-metrics` · MCP `#22`–`#24`）：在 `.epcb2` 上直接落地防改焊盘/扩板框/删丝印「假绿」的旋转不变受保护几何守卫、2.5D/3D 外壳限高/加强筋与接插件插拔净空干涉审计、基于真实 3D 铜皮图与精确 KCL 节点电导矩阵的布板后 R/L 提取与全铜地回流路径跨层跃迁追踪，以及 fail-closed 归集并排输出四态决断与 PrimePCB Fixed-K 对照口径的闭环评测引擎。

---

## 环境要求与安装

- **嘉立创 EDA 专业版桌面客户端 `v4.1.118+`**（已实测最新 **`v4.1.148.7025a4ca`**，国内版 `lceda-pro` 或国际版 `easyeda-pro`，默认 `HALF_OFFLINE` 免登录运行）
- **Node.js `>= 22.0.0`**（核心依赖采用受审白名单成熟三方库：`@tracespace/core`、`rbush`、`polygon-clipping`、`@modelcontextprotocol/sdk`、`hono`、`chart.js`、`ai` SDK、`commander`、`zod`、`fflate`、`csv-parse`、`iconv-lite`，0 已知漏洞）

```bash
npm install
npm run build
```

---

## 常用命令与预期结果

```bash
# 0. 大众评审 / 新手一键 5 步快速体验（自动检测客户端 + 全链路 PCB/DFM 体检 + 决策闸门演示 + 输出 MCP 配置）
node dist/cli.js quickstart --out runs/quickstart

# 0b. 启动本地 Studio v4.6 原生 Agent 极简可视化外壳（默认监听 http://127.0.0.1:4546：自动探测本机 Claude Code / Codex / Cursor Agent / OpenCode / Gemini CLI，支持隔离沙箱跑板、内联哈希绑定人工签核确认、一键导出已验签 PCBA 投板包、折叠查看确定性修复计划/BOM 批量优化/自动 PCB EMC-PI 体检/2.5D-3D 装配与布板后寄生/电源树，并实时同步 @tracespace/core PCB 实景图与 NGspice 波形）
node dist/cli.js studio --port 4546

# 0c. 嘉立创 EDA 桌面实时伴生监控（不传 --project 自动吸附当前桌面 GUI 打开的 .eprj3；每次 Cmd+S 秒级增量 L1 校验 + 沙箱审计 + 决策锁守卫，绝不触碰用户窗口）
node dist/cli.js watch --include-pcb --out runs/live-watch

# 0d. 嘉立创 EDA 专业版官方原生伴生扩展 (.eext) 一键打包 / 安装到桌面客户端 / 卸载（内嵌 sys_IFrame 验收面板 + home/sch/pcb 顶栏菜单 + sys_Message 吐司）
node dist/cli.js extension build --out runs/extension
node dist/cli.js extension install --studio-url http://127.0.0.1:4546 --out runs/extension
node dist/cli.js extension uninstall

# 0e. 双 MCP 联合协同校验（官方 lceda-pro --mcp stdio 3 工具 + eda-bench mcp 24 工具，Dual-MCP 共 27 工具 0 命名冲突）
node dist/cli.js dual-mcp --verify

# 0f. 双向画布交叉探针定位（直连当前嘉立创 EDA 桌面窗口，高亮器件/网络、绘制红/琥珀色指示圆环并自动缩放；支持 --from-report 批量标图与 --clear-markers 清屏）
node dist/cli.js locate --designator R3,U1 --net VDD_3V3 --x-mm 25.4 --y-mm 18.2
node dist/cli.js locate --clear-markers

# 1. 检测本地 lceda-pro CLI、桥接状态与运行模式
npm run doctor

# 2. 运行离线单元测试（<2s 极速纯核心门禁 test:fast + 全量离线测试 npm test，覆盖 SDD/EDD/NDD/AIDD、形式化回归锁、真实多层板压测、签核账本与 PCBA 打包、自动 EMC/PI、BOM 优化器、确定性修复规划器、v1.3 物理闭环四引擎、MCP 24T+4R+6P 与 Studio v4.6，无需启动客户端）
npm run build && node scripts/run-fast-gate.mjs --max-ms 2000
npm test

# 2-formal. 一键复现 5 引擎形式化验证套件（Lean 4 · 23 定理 / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件 -> reports/formal-verification-certificate.json）
bash formal/run_formal.sh

# 2a. 统一板卡全链路验证（设计五层审计 + 自动 PCB EMC/PI + 2.5D/3D 机械装配与布板后铜皮寄生 + 自动电源树/RC SPICE + BOM 成本优化 + 确定性修复计划 + 零失误制板签核 --profile desktop|strict|automotive + 实时立创 BOM 真值 + 决策护栏）
node dist/cli.js verify-board --project fixtures/board-4layer-usb-sensor-hub --include-pcb --verify-lcsc --profile strict --out runs/verify-4layer

# 2b. 哈希绑定人工签核、已验签 PCBA 投板包导出/验签、批量 BOM 优化、确定性修复规划与 v1.3 物理设计闭环三命令
node dist/cli.js signoff list --project fixtures/board-4layer-usb-sensor-hub
node dist/cli.js signoff ack --project fixtures/board-4layer-usb-sensor-hub --item SIGNOFF-PIN1-ORIENTATION --by "Engineer" --rationale "Verified pin-1 mark on 3D SMT preview" --profile strict
node dist/cli.js export-pcba-pack --project fixtures/board-4layer-usb-sensor-hub --out runs/pcba-release.zip --profile strict
node dist/cli.js verify-pcba-pack runs/pcba-release.zip
node dist/cli.js optimize-bom --project fixtures/board-4layer-usb-sensor-hub --qty 5,20,100
node dist/cli.js suggest-fixes --report runs/audit-4layer/audit-summary.json --profile strict
node dist/cli.js check-geometry --base fixtures/board-i2c-routed-pcb --head fixtures/board-i2c-routed-pcb --auto-lock-connectors
node dist/cli.js check-fit --project fixtures/board-4layer-usb-sensor-hub --ceiling-mm 8.0 --profile strict
node dist/cli.js closure-metrics --runs-dir runs/m3a --out reports/closure-metrics.md

# 2c-skill. Skill A/B 实测对照与裁判驱动 Skill 规则合成（Baseline vs With-Skill + Trace2Skill 补丁）
node dist/cli.js eval-skill --project fixtures/board-i2c-sensor-bus --skill skills/eda-bench-verify/SKILL.md --agent codex --out runs/skill-ab

# 2d-kit. 一键预览/安装多 Agent 原生插件套件（Claude Code / Codex / Cursor / OpenCode）+ CI 文档指标一致性检查
node scripts/install-agent-kit.mjs --target all --dry-run --print-json
node scripts/sync-doc-metrics.mjs --check

# 2g. 一键桥接官方 easyeda/kicad-to-easyeda-eprj3 并自动修复上游 .epcb2 Schema 缺损（65 错 → 0 错，可选 --audit 直跑 L1-L5）
node dist/cli.js import-kicad --kicad <path/to/kicad-project> --out runs/kicad-import --audit

# 2h. 双源官方库 + 立创商城（LCSC）实时 BOM 真值校验 & 全套制造包导出（支持 ODB++/3D STEP/PDF/iBOM 与 .epan2/.ecfg 全家族检查）
node dist/cli.js verify-bom --project fixtures/board-ldo-3v3-power --out runs/verify-bom
node dist/cli.js search-lib "4.7k 0603 basic" --limit 5
node dist/cli.js export-mfg --project fixtures/board-4layer-usb-sensor-hub --out runs/mfg-pack

# 2c. 硬件 PR 双版本回归裁判（对比 v1/v2 原理图、BOM、网表、PCB DRC/飞线与禁改区漂移，输出 MD/HTML 评审报告）
node dist/cli.js diff-judge --base <v1.eprj3|dir> --head <v2.eprj3|dir> --include-pcb --immutable U1,J1 --out runs/diff-pr

# 2d. 抗刷榜确定性种子动态出题（可选 --verify 直接在真机 Oracle 验证）+ 外部 JSON 任务包热加载
node dist/cli.js fuzz-task --seed 20270212 --board board-i2c-routed-pcb --verify --out runs/fuzz-demo
node dist/cli.js list-tasks --tasks-dir examples/external-tasks

# 2e. 对象级硬件设计决策账本与防误改门禁（memfw 融合：原话溯源 + SHA-256 防篡改 + 改前拦截）
node dist/cli.js decision add --store .eda-bench/decisions.jsonl --id DEC-R1 --target R1 --rule-kind require_attr_pattern --key Value --pattern "4\\.7k" --rationale "400kHz I2C 上拉规格" --quote "Human: R1 保持 4.7kΩ"
node dist/cli.js decision check --store .eda-bench/decisions.jsonl --project fixtures/board-i2c-sensor-bus

# 2f. 原理图 ↔ 嵌入式固件引脚契约双向对账（支持 C/C++ pins.h 与 JSON 契约，拦截 SDA/SCL 反接与引脚冲突）
node dist/cli.js check-pins --project fixtures/board-usb-power-sensor-pcb --contract fixtures/board-usb-power-sensor-pcb/firmware/pins.h

# 3. 查看 60 道基准任务（覆盖 T1–T10）与 26 家全球模型厂商预设状态
node dist/cli.js list-tasks
node dist/cli.js list-vendors

# 4. 全量 Oracle 自检（7 块真实板 × 60 题 = 120 次无头沙箱验证 + 零会话泄漏核验）
npm run verify-oracle

# 5. 验证任意运行记录的 SHA-256 哈希链防篡改账本
node dist/cli.js verify-ledger runs/<run-id>/events.jsonl

# 6. 驱动任意模型跑单题（支持 raw vs managed 长程上下文消融）、一键套题打榜（支持 --resume 断点续跑 + SVG 徽章）、双模型 A/B 回归对比，或 Conductor 闭环自愈
DEEPSEEK_API_KEY=... node dist/cli.js run-model --vendor deepseek --task T1-555-broken-cc1 --context-mode managed
DEEPSEEK_API_KEY=... node dist/cli.js eval-suite --suite smoke-3 --vendor deepseek --resume --out runs/suite-deepseek
node dist/cli.js compare-runs --baseline "mistral:7b" --candidate "mistral-nemo:12b" --runs-dir runs/m3a --fail-on-regression --out reports/ab-compare.md
DEEPSEEK_API_KEY=... node dist/cli.js repair-loop --vendor deepseek --task T1-555-broken-cc1 --max-attempts 3

# 7. 接入任意第三方 Skill / CLI Agent（BYO-Agent 协议）
node dist/cli.js run-byo --agent-name "MySkill" --task T1-i2c-missing-sda-pullup --cmd "<your-agent-command>"

# 8. 汇总 runs/ 生成 Markdown + 交互式 HTML 排行榜
node dist/cli.js report --runs-dir runs --out-dir reports

# 9. 作为标准 stdio MCP Server 挂载（或一键输出/实机验证与官方 lceda-pro --mcp 的双 MCP 协同配置）
node dist/cli.js mcp
node dist/cli.js dual-mcp --verify
```

### MCP 客户端一键挂载配置（Claude Code / Cursor / Codex / OpenCode / Antigravity）

基于官方 `@modelcontextprotocol/sdk` 实现完整 MCP 能力三元组（**24 MCP Tools + 4 Resources + 6 Prompts**，自动兼容 NDJSON 与 `Content-Length` 两种 stdio 帧格式），并与嘉立创官方 `lceda-pro --mcp stdio`（`LCEDA-Pro.help` / `discover` / `call`）组成零命名冲突的 **27 工具双 MCP 协同闭环**（详见 [docs/DUAL_MCP_SYNERGY.md](docs/DUAL_MCP_SYNERGY.md)）：
- **24 个原生 Tools**：`eda_doctor`、`eda_list_tasks`、`eda_audit_project`、`eda_judge_task`、`eda_diff_judge`、`eda_check_decisions`、`eda_verify_ledger`、`eda_edd_scorecard`、`eda_verify_bom`、`eda_reconcile_photo`、`eda_verify_board`、`eda_list_gui_sessions`、`eda_search_jlc_library`、`eda_export_manufacture_pack`、`eda_manage_extension`、`eda_compare_agent_runs`、`eda_locate_in_editor`、`eda_eval_skill`、`eda_export_pcba_pack`、`eda_optimize_bom`、`eda_suggest_fixes`、`eda_check_geometry_tamper`、`eda_check_mechanical_fit`、`eda_closure_metrics`
- **4 个只读 Resources**：`eda-bench://tasks`（60 题目录）、`eda-bench://contracts`（4 套真板参考契约）、`eda-bench://ecosystem`（本机集成套件）、`eda-bench://dual-mcp`（双 MCP 配置与闭环协议）
- **6 个编排 Prompts**：`drop-and-run`、`locate-and-fix-in-editor`、`audit-and-fix`、`pr-hardware-review`、`real-board-aoi`、`dual-mcp-build-and-verify`
- **多 Agent 原生插件分发与一键安装**：仓库根目录内置 `.mcp.json`、`.claude-plugin/plugin.json` & `marketplace.json`、`.codex-plugin/plugin.json`、`.cursor/mcp.json` & `.cursor/rules/eda-bench.mdc`、`.opencode/opencode.json`，可直接运行 `node scripts/install-agent-kit.mjs --target all --dry-run` 预览或 `--apply` 写入本机配置。

```json
{
  "mcpServers": {
    "eda-bench": {
      "command": "node",
      "args": ["/abs/path/to/lceda-eda-bench/dist/cli.js", "mcp"]
    }
  }
}
```

### 社区 Agent 伴生 Skill 与可复用硬件 PR CI Action

- **伴生验证 Skill（Claude Code / Cursor / Codex / Antigravity / OpenClaw 通用）**：直接安装 [skills/eda-bench-verify/SKILL.md](skills/eda-bench-verify/SKILL.md)（附 [references/workflows.md](skills/eda-bench-verify/references/workflows.md)、[references/mcp-tools.md](skills/eda-bench-verify/references/mcp-tools.md)、[references/real-board-aoi.md](skills/eda-bench-verify/references/real-board-aoi.md) 三份深度参考手册），让任意画板/改板 Agent 获得五层裁判、DFM、PR Diff、实时立创 BOM、单反实板核销与决策防误改闸门。
- **可复用 GitHub Action（`action.yml` + 硬件 PR 门禁模板）**：任何 `.eprj3` 硬件仓均可直接引用本仓库 `uses: LeoLin990405/lceda-eda-bench@main`（详见 [examples/workflows/hardware-pr-gate.yml](examples/workflows/hardware-pr-gate.yml)），在每次 PR 自动跑 `diff-judge` 并把语义差分表评论到 PR。

---

## 实测证据与报告索引

- **评委 3 分钟一键验收指南（Step 1 云端 30s / Step 2 本地 60s / Step 3 Studio 90s）**：[docs/JUDGES_GUIDE.md](docs/JUDGES_GUIDE.md) · CI 文档指标与隐私守护脚本 `node scripts/sync-doc-metrics.mjs --check`
- **第三方开源硬件/EDA 基准十维对比与生态调研**：[docs/BENCHMARK_COMPARISON.md](docs/BENCHMARK_COMPARISON.md)（横向对比 PrimePCB / PCBWorld-Bench / Open-Schematics-Eval / HWE-Bench / CircuitNet / KiCad Official Demos 与嘉立创官方生态仓库及受审三方依赖白名单）
- **赛事评审维度全量审计与边界披露**：[docs/COMPETITION_AUDIT.md](docs/COMPETITION_AUDIT.md)（对照 `#嘉立创EDA AI生态热身赛` 六条红线、AI 初审 ≥80%、四大评审维度、多模型加分项与局限性坦诚披露）
- **24 家独立全球模型厂商（20 家通过 · 181 轮真机沙箱）实测、对称消融与硬核分化报告**：[docs/MULTI_VENDOR_BENCHMARK_REPORT.md](docs/MULTI_VENDOR_BENCHMARK_REPORT.md) · [reports/leaderboard.md](reports/leaderboard.md) · [reports/ab-mistral-upgrade.md](reports/ab-mistral-upgrade.md)（181/181 SHA-256 账本验签、0 泄漏会话，含 `T1–T10` 厂商能力热力矩阵、7 厂商对称消融、`T6`–`T10` 工业板分化与 `compare-runs` A/B 回归实证）
- **在线实时交互式证据工作台（GitHub Pages 嘉立创品牌色中英双语云端门户 v9）**：[中文版](https://leolin990405.github.io/lceda-eda-bench/) · [English](https://leolin990405.github.io/lceda-eda-bench/en/)（与本地暗色工程工作台 Studio v4.6 严格分离：云端只读门户支持多维筛选、列排序、单条试次 L1–L5 抽屉检察器；[60 题目录 & 7 板 `easyeda-viewer` 预览](https://leolin990405.github.io/lceda-eda-bench/tasks.html) · [360/360 三端校准 / 5 引擎形式化证书 / 5 块真实 MIT 多层板压测 / Skill A/B & 多 Agent 一键套件](https://leolin990405.github.io/lceda-eda-bench/calibration.html)）
- **真实开源硬件极端工程压测与 Skill A/B 实测证据**：[docs/REAL_WORLD_ENGINEERING_BENCHMARK.md](docs/REAL_WORLD_ENGINEERING_BENCHMARK.md) · [reports/real-world-stress.json](reports/real-world-stress.json)（5 块非合成 MIT 多层板 `1,104 → 0` L1 修复与 `BUG-RW-01`–`BUG-RW-03` 根治）· [reports/skill-benchmark-ab.json](reports/skill-benchmark-ab.json)（真实 `Codex CLI` 隔离沙箱 Skill A/B 实跑与 `Trace2Skill` 差分结果）
- **交互式排行榜本地副本（零外部 CDN 依赖，可直接浏览器打开）**：[reports/leaderboard.html](reports/leaderboard.html) · [reports/leaderboard.md](reports/leaderboard.md)（含 [矩阵分榜](reports/matrix/leaderboard.md) 与 [消融分榜](reports/ablation/leaderboard.md)）
- **三端跨平台实机验证报告与 `v4.1.148` 全量校准**：[docs/CROSS_PLATFORM_REPORT.md](docs/CROSS_PLATFORM_REPORT.md) · [reports/v100-expansion-edd-scorecard.md](reports/v100-expansion-edd-scorecard.md)（macOS / Ubuntu 26.04 / Windows 11 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` × **60 题 = 360/360** + 15 套里程碑 / **130 轮**全量 `FPR=0% / FNR=0% / 0 ERROR / 0 泄漏`，实时驱动门户 `calibration.html`）
- **形式化验证与对抗式加固证书（5 引擎）**：[docs/FORMAL_VERIFICATION.md](docs/FORMAL_VERIFICATION.md) · [reports/formal-verification-certificate.json](reports/formal-verification-certificate.json)（Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 + `memfw` UNSAT Core / Quint · 2,000 traces / TLA+ TLC · 1,285 states 穷举 / Hypothesis · 21 套件 `dist/` 精化，实捕并修复 `BUG-FV-01`–`BUG-FV-04`，并展示于 [Portal 校准页](https://leolin990405.github.io/lceda-eda-bench/calibration.html#formalVerificationCert)）
- **官方 `.eext` 伴生扩展、双向画布交叉探针与 Dual-MCP 协同手册**：[docs/JLC_EXTENSION.md](docs/JLC_EXTENSION.md) · [docs/DUAL_MCP_SYNERGY.md](docs/DUAL_MCP_SYNERGY.md)（一键构建并安装至嘉立创 EDA 专业版内部菜单/IFrame，内置 `locate` 画布交叉探针与清屏控制，与 `lceda-pro --mcp` 组成 27 工具双 MCP 闭环）
- **官方上游缺陷贡献包**：[docs/UPSTREAM_KICAD_SCHEMA_FIX.md](docs/UPSTREAM_KICAD_SCHEMA_FIX.md) · 已实名提交官方仓 Issue [easyeda/kicad-to-easyeda-eprj3#5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)（复现并给出 4 类 65 个 `.epcb2` Schema 错误的精准逐行修复方案）
- **参赛演示视频与一键实机复现（G5）**：[demo/eda-bench-demo.mp4](demo/eda-bench-demo.mp4)（`v0.8` 26 题 / 三端 156 轮历史基线版成片 + 字幕 [demo/eda-bench-demo.srt](demo/eda-bench-demo.srt) + 历史分镜脚本 [docs/DEMO_VIDEO_SCRIPT.md](docs/DEMO_VIDEO_SCRIPT.md) + 实机复现脚本 `node scripts/run-demo-showcase.mjs`；正式封板 `v1.0.0` 前将同步更新终版 1080p 演示视频，不伪造未重录镜头）
- **目标验收表（对齐官方 AI 评审模板）**：[docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)

## 当前进展与现有限制（`v1.0.0-rc1` · G1–G5 全量达标）

- **已完成（G1–G5 全量达标 100%）**：
  - 跨平台无头沙箱驱动、五层四态裁判器、SHA-256 哈希链事件账本、受审白名单成熟三方工程栈（0 已知漏洞）、SDD/EDD/NDD/AIDD 规范、**5 引擎形式化验证套件**（Lean 4 · 23 定理 / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件，实捕并修复 4 个真实边界缺陷）、**自动电源树与 RC NGspice 发现（Track A）**、**Skill A/B 实测与 Trace2Skill 进化器（Track B）**、**哈希绑定人工签核账本与已验签 PCBA 投板包门禁（Track C）**、**零配置自动 PCB EMC/PI 体检 + 嘉立创批量 BOM 优化器 + 确定性物理修复规划器 + 多 Agent 原生插件分发套件（Track D）**、**`v1.3` PrimePCB 对齐物理设计闭环引擎（防篡改几何守卫 + 2.5D/3D 机械限高/接插件装配 + 3D 铜皮图 KCL 节点电导求解与全铜地回流追踪 + fail-closed 双口径闭环指标引擎）**以及全套 `<2s` 极速门禁与 Dual-MCP 24T+4R+6P/`.eext` 伴生扩展/双向画布交叉探针 `locate`/`eval-suite`+`compare-runs`/Studio v4.6/Portal v9 守护测试；
  - **7 块真实 `.eprj3` 硬件板（含原生 4 层 JLC04161H-7628）× 60 道分级任务（`T1`–`T10`）**，macOS / Ubuntu Linux / Windows 11 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` **360/360** + 15 套里程碑 **130/130** 无头 Oracle 校准 100% 通过（0% FPR/FNR、0 ERROR、0 泄漏会话）；
  - **181 轮多厂商与社区 Agent 实测**：**24 家独立全球模型厂商**实机沙箱打榜（**20 家独立厂商实测 PASS**，26 家内置预设，排行榜内置 `T1–T10` 能力热力矩阵）、**7 厂商 `raw` vs `managed` T5 对称消融**（6 组基线模型 `managed` **全员降本 -43.7% 至 -81.3% Token** 且通过率持平或最高 +100%）、官方 `easyeda-cli` Skill 9/10 实测验证；
  - **Studio v4.6 统一板卡工作台 + GitHub Pages 双语门户 v9**，内置 4 套真实硬件参考板契约（Raspberry Pi Pico 2 W / 小宝 NAS RK3566 / RK3568 开发板 / SPI-I2C 屏幕驱动模组）、原生 Agent 隔离沙箱与伴生 Skill 选择器、折叠式物理闭环/电源树/制板签核卡片与 `easyeda-viewer` 7 板矩阵；
  - 向上游官方工具 `easyeda/kicad-to-easyeda-eprj3` 提交实证缺陷报告 [#5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)。
- **已知范围边界**：
  - 有源 SPICE 仿真当前内置肖特基二极管（`D_SS34`）、NMOS（`AO3400`）与闭环反馈 LDO 宏模型（`LDO_REG`），尚未覆盖高频开关电源（Buck/Boost PWM）环路与厂商加密 SPICE 模型；
  - 立创目录真值（`verify-bom`）依赖公开目录镜像 API，离线或限流时自动安全降级为 `UNCHECKED`（四态隔离，绝不产生误报）；
  - `v1.3` 已内置 2.5D/3D 元器件 Z 轴限高/外壳加强筋与接插件插拔净空干涉审计（`check-fit`），但任意异形 CAD STEP 曲面网格体精确求交仍列为后续路线图。
