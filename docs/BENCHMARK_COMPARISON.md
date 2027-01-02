# EDA-Bench 第三方开源硬件/EDA 基准横向对比与生态栈调研

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **基准版本**：`lceda-eda-bench@1.0.0-rc1`（`v1.3` 物理闭环增强版 · 7 块真实 `.eprj3` 硬件板 × **60 道**分级任务 `T1`–`T10`）  
> **调研目标**：客观梳理当前国际主流开源硬件/EDA 评测基准（含 Evolvent AI 的 **PrimePCB**、LG AI Research 的 **PCBWorld-Bench** 等）、数据集与嘉立创 EDA 官方生态仓库的能力边界，定量定位 EDA-Bench 在嘉立创原生全链路、供应链真值、物理设计闭环与防篡改形式化校准上的互补与差异化价值。

---

## 1. 第三方开源硬件 / EDA 基准与官方生态调研综述

| 开源项目 / 生态仓库 | 维护方 / 来源 | 目标引擎与格式 | 核心覆盖范围 | 面向嘉立创 EDA 投产全链路的主要缺口 |
|---|---|---|---|---|
| **[PrimePCB](https://github.com/EvolventAI/PrimePCB)** ([arXiv:2612.31262](https://arxiv.org/abs/2612.31262), Evolvent AI · 2026-12) | Evolvent AI | KiCad (`.kicad_pcb` / 3D STEP) | **50 个 KiCad 真实开源硬件布局+布线任务 × 16 套系统 × 3 次尝试 = 2,400 次调度试次**，提出四支柱合取物理闭环（`Build · Works · Fits · Craft`：2D DRC、寄生参数提取 SPICE、3D 外壳/接插件干涉装配、地回流路径连续性），揭示 **44.1% Post-DRC Cliff（`56/127` 可配对 DRC 零错提交）** 与 **74.7% False-Green Rate（`133/178` 硬失败提交中自报通过）** | 仅覆盖 KiCad 既定网表下的布局布线阶段；无原生嘉立创 `.eprj3` / `lceda-pro` CLI / Dual-MCP / `.eext` 支持；缺乏原理图/多页层次/固件 `pins.h` 契约、立创商城 LCSC 实时库存与批量 BOM Basic 优化、哈希绑定人工签核与已验签 PCBA 投板包、单反实板光学 AOI 与 5 引擎形式化机器证明 |
| **[PCBWorld / PCBWorld-Bench](https://github.com/LGAI-Research/PCBWorld)** ([arXiv:2607.05915](https://arxiv.org/abs/2607.05915)) | LG AI Research | KiCad (`.kicad_pcb`) | 基于 KiCad 推挤布线器与 DRC 反馈的 RL/LLM 自动布线环境；含 679 块开源板 + 2 类合成板与 8 项布线指标 | 仅限 KiCad PCB 自动布线阶段；无原生 `.eprj3`、无原理图/多页层次/固件引脚契约、无有源 SPICE 仿真、无立创商城真值、无实板光学核销 |
| **[Open-Schematics](https://huggingface.co/datasets/bshada/open-schematics)** (Open-Schematics-Eval 类静态数据集) | 开源硬件社区 / Hugging Face | KiCad / 开源原理图语料 | 开源硬件原理图与 PCB 静态语料集，常用于原理图理解/问答与多模态检索评测 | 静态语料缺乏真实无头 EDA 引擎闭环裁判，无法校验落盘一致、真实 DRC/飞线、Gerber DFM、SPICE 波形或 SMT 供应链库存 |
| **[HWE-Bench](https://github.com/pku-liang/hwe-bench)** (含 RTL/FPGA 硬件修复评测) | 北京大学等学术团队 | Verilog / SystemVerilog / RTL 仿真器 | 面向数字 IC / FPGA / RTL 代码修复与功能仿真评测 | 属于芯片前端 RTL/Verilog 范畴，不涉及板级原理图、PCB 物理 SI/PI/EMC、Gerber 制造与立创 BOM 供应链 |
| **[CircuitNet](https://github.com/circuitnet/CircuitNet)** (`N28` / `N14` / `ISPD15` / `3.0`) | CircuitNet 开源团队 | ASIC LEF/DEF（商业 EDA 张量特征） | 面向芯片物理综合（拥塞、DRC、IR Drop、时序）的 ML/GNN 训练预测数据集 | 面向纳米级 IC 后端特征张量预测，而非板级 EDA 智能体工具调用、PCB 投板制造或 LLM Agent 评测 |
| **[KiCad Official Demos](https://gitlab.com/kicad/code/kicad/-/tree/master/demos)** ([GitHub Mirror](https://github.com/KiCad/kicad-source-mirror/tree/master/demos)) | KiCad 官方 | KiCad (`.kicad_pro/.kicad_sch/.kicad_pcb`) | 官方示例工程集合（单/多层参考板） | 静态示范工程，无故障注入 Oracle、无多厂商 LLM 评测框架、无四态错误隔离与防篡改审计 |
| **[easyeda/easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk)** & **[easyeda/kicad-to-easyeda-eprj3](https://github.com/easyeda/kicad-to-easyeda-eprj3)** | 嘉立创 EDA 官方 | 嘉立创 EDA 专业版 `.eprj3` / `.eext` | 官方扩展开发 SDK 与 KiCad → `.eprj3` 批量迁移工具 | 偏向单点插件开发与格式转换；EDA-Bench 直接复用其生态并向上游实证反馈了 `v1.0.9` 转换 `.epcb2` 的 65 项 Schema 缺损（[Issue #5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)），内置 `import-kicad` 自动归零修复 |

---

## 2. 十维定量对比矩阵：EDA-Bench vs 主流开源硬件/EDA 基准

| # | 评测与工程维度 | **EDA-Bench (`v1.3` / `v1.0.0-rc1`)** | **PrimePCB (`arXiv:2612.31262`)** | **PCBWorld-Bench** | **Open-Schematics-Eval** | **HWE-Bench** | **CircuitNet** | **KiCad Official Demos** |
|---:|---|---|---|---|---|---|---|---|
| **1** | **原生嘉立创 `.eprj3` 与 CLI / Dual-MCP / `.eext` 生态** | ✅ 首个且唯一原生 `.eprj3/.esch2/.epcb2/.epan2/.ecfg` + `lceda-pro` CLI 无头沙箱 + **Dual-MCP 共 27 工具** + 官方 `.eext` 扩展（含 `import-kicad` 65→0 桥接） | ❌ KiCad-only (`.kicad_pcb`)；无嘉立创 `.eprj3` / CLI / Dual-MCP 生态 | ❌ KiCad-only (`.kicad_pcb`) | ❌ KiCad / 静态原理图为主 | ❌ Verilog/RTL | ❌ ASIC LEF/DEF | ❌ KiCad 示例 |
| **2** | **多层叠层、2.5D/3D 装配与物理闭环（Build · Fits · Craft）** | ✅ 原生 4 层 **JLC04161H-7628**、`getStackup()` 自动 IPC-2141 阻抗、`Inner1/Inner2` 跨分割（`polygon-clipping`）与 `<45°` 锐角酸蚀陷阱（`rbush`）；`v1.3` 新增 `.epcb2` **防篡改几何守卫（`geometry-guard`）**、**2.5D/3D 限高与接插件插拔净空（`mechanical-fit`）**、**全铜回流路径跨层跃迁追踪（`post-layout-parasitics`）** | ✅ **强项标杆**：四支柱合取物理闭环（`Build · Works · Fits · Craft`），含 2D DRC、3D 外壳/接插件干涉装配与地回流路径连续性校验 | 🟡 支持多层 KiCad 布线长度/过孔/DRC，无自动叠层阻抗、3D 装配或参考平面跨分割门禁 | ❌ 无 PCB 物理叠层验证 | ❌ 不适用 | 🟡 IC 金属层拥塞张量预测（非板级叠层） | 🟡 含静态 4 层示例，无自动门禁 |
| **3** | **有源 NGspice 仿真、布板后铜皮寄生与热/瞬态闭环（Works）** | ✅ 真实 **NGspice-47**（SS34 肖特基 + 闭环 AMS1117 LDO + 负载阶跃纹波 + 欠压 + SOT-223 $T_J$ 结温 + 无源 `.tran/.ac` SVG 波形）+ 标定纯 TS 跨端回退；`v1.3` 新增 `.epcb2` 真实 3D 铜皮连通图 + 精确 KCL 节点电导矩阵求解（`pcb-copper-graph.ts`）、IR Drop 压降与有源网表寄生注入 | ✅ **强项标杆**：布板后走线寄生参数提取与 SPICE 电学仿真闭环验证 | ❌ 无电路仿真 | ❌ 无电路仿真 | 🟡 仅数字 RTL 逻辑仿真 | 🟡 静态 IR-Drop 预测（非板级 SPICE） | ❌ 无自动仿真门禁 |
| **4** | **原理图/多页/`pins.h` 契约 + 立创商城（LCSC）实时供应链与批量 BOM 优化** | ✅ 覆盖原理图 + 多页层次端口 + 固件 `pins.h` 双向契约 + 三级 `jlcsearch` 真值校验 + 嘉立创 `5/20/100` 批量 PCBA 成本与防降级 Basic 基础库替换优化器（`optimize-bom`） | ❌ 固定输入网表的布局布线子阶段；无原理图/多页/`pins.h` 契约、无 LCSC 实时库存与批量 BOM 换料费优化 | ❌ 无 BOM/供应链 | ❌ 无实时库存与换料费 | ❌ 不适用 | ❌ 不适用 | ❌ 无供应链校验 |
| **5** | **Sim-to-Real 单反实板光学 BOM 核销** | ✅ 高分辨率单反 ROI/分块单应性（8-DOF Homography）+ VLM 丝印识别 + 4 套内置真板参考契约（Pico 2 W / 小宝 NAS RK3566 / RK3568 / SPI-I2C 屏幕模组）+ LCSC 联动核销 | ❌ 纯软件仿真/几何态，无实板光学核销 | ❌ 仅仿真/软件态 | ❌ 无实板光学核销 | ❌ 不适用 | ❌ 不适用 | ❌ 无 |
| **6** | **抗刷题动态出题、防假绿守卫与物理闭环科学指标** | ✅ `fuzz-task --seed` 确定性动态出题 + `--tasks-dir` 外部声明式 JSON 任务包 + 60 题（7 板 × `T1`–`T10`）；`v1.3` 内置 PrimePCB 对齐指标引擎（`closure-metrics` 并排输出**四态决断**与 **Fixed-K 论文对照**指标：Post-DRC Cliff / False-Green / `pass@1` / `avg@k` / `pass@k` / `all@k`，共享 fail-closed `closure-collector.ts`）与 `geometry-guard` 防改焊盘/扩板框假绿拦截 | ✅ 50 个真实开源 KiCad 任务（`50×16×3 = 2,400` 调度试次），首创 **Post-DRC Cliff（`56/127 = 44.1%`）** 与 **False-Green Rate（`133/178 = 74.7%`）** 及 Fixed-K 物理闭环评测 | ✅ 含 2 类可控合成布线生成器 | ❌ 固定静态集 | ❌ 固定题库 | ❌ 固定数据集 | ❌ 固定示例 |
| **7** | **SHA-256 防篡改账本、哈希签核、PCBA 投板包与 5 引擎形式化证明** | ✅ 全流程 `events.jsonl` SHA-256 哈希链（`verify-ledger`）+ `memfw` 对象级决策账本改前拦截 + 哈希绑定人工签核与已验签 PCBA 投板包门禁（`signoff` / `export-pcba-pack`）+ `Conductor` 原子回滚 + **5 引擎形式化验证（Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件）** | ❌ 无 SHA-256 审计账本、无人工签核投板包门禁、无形式化机器证明 | ❌ 无防篡改哈希链 | ❌ 无 | ❌ 无 | ❌ 无 | ❌ 无 |
| **8** | **四态基础设施故障隔离（EDD 校准）** | ✅ 严格区分 `PASS / FAIL / INCONCLUSIVE / ERROR`（含冻结 Wave 0 放行门禁真值表与 `closure-metrics` 四态决断 / Fixed-K 并排对照）；实机双态校准 **0% FPR / 0% FNR / 0 ERROR / 0 泄漏会话** | 🟡 合取四支柱精确二态 + Fixed-K 槽位计分（未完成/超时槽位计 `0`，无独立 4-State `ERROR`/`INCONCLUSIVE` 基础设施故障隔离与 EDD 混淆矩阵校准） | 🟡 区分 DRC/布通指标，无四态 LLM/Infra 混淆矩阵校准 | ❌ 多为二元/LLM-as-Judge | 🟡 编译/测试二态 | 🟡 ML 离线回归指标 | ❌ 无裁判器 |
| **9** | **多厂商 LLM 实测矩阵与上下文消融** | ✅ **26 家预设、24 家独立全球厂商（20 家实测通过）181 轮真机无头实测**（含 7 厂商 `raw` vs `managed` 消融降本 43.7%–81.3%、BYO-Agent 社区 Skill 与 Jev `USD/PASS` 前沿） | ✅ 跨 16 套前沿 LLM/Agent 系统完成 **2,400 次调度试次（`50×16×3`）** 评测，量化揭示 `56/127 (44.1%)` Post-DRC Cliff 与 `133/178 (74.7%)` False-Green | 🟡 支持 RL（PPO/GRPO）与少数 LLM 工具基线 | 🟡 少数 VLM/LLM 静态评测 | 🟡 多模型 RTL 评测 | ❌ 非 LLM Agent 基准 | ❌ 无 |
| **10** | **三端跨平台实机校准（macOS/Linux/Win）** | ✅ macOS (`arm64`) + Ubuntu 26.04 (`x64`) + Windows 11 (`x64`) 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` × **60 题 = 360/360** 全量校准（`0% FPR / 0% FNR / 0 ERROR`），3-OS CI 全绿 | 🟡 以 Linux/Docker KiCad + FreeCAD/SPICE 容器为主 | 🟡 以 Linux/Docker KiCad 为主 | 🟡 纯 Python 数据读取 | 🟡 Linux 仿真环境 | 🟡 Linux PyTorch 环境 | ✅ 跨平台桌面示例 |

---

## 2.1 PrimePCB（`arXiv:2612.31262`）精确分母与方法学差异披露（`BUG-R2-12`）

为避免引用外部论文指标时产生分母混淆或口径误读，本节精确披露 PrimePCB 原始统计口径与 EDA-Bench 四态评测口径的差异：

1. **调度总规模**：`50` 个 KiCad 布局布线任务 × `16` 个受测系统 × `3` 次尝试 = **`2,400` 次调度试次**。
2. **44.1% Post-DRC Cliff 的精确分母是 `56 / 127`（`44.09%`），而非 `/ 2,400`**：分母 `127` 是可完成下游配对验收的 **DRC 零错提交子集**，其中 `56` 份在下游物理/电学/装配闭环验收失败。
3. **74.7% False-Green Rate 的精确分母是 `133 / 178`（`74.72%`），而非单纯几何/封装篡改发生率**：分母 `178` 是**硬失败提交总数**，其中 `133` 份由被测 Agent 自我汇报为“已完成/通过”（包含未自检、忽略物理/装配失败、以及篡改几何等多种成因）。
4. **Fixed-K 槽位计分 vs EDA-Bench 四态 `ERROR` 隔离计分（并排双口径输出）**：
   - **PrimePCB Fixed-K 口径（Slot-0 / 固定预算 $K$）**：任何基础设施超时、未验证或崩溃槽位在固定槽位上按 **`0`** 计分。例如某任务 3 次尝试结果为 `['ERROR', 'PASS', 'PASS']` 时，Fixed-K 指标给出：`fixedKPassAt1Pct = 0%`（slot-0 为 `ERROR`）、`fixedKAvgAtKPct = 66.67%`（`2/3`）、`fixedKPassAtKPct = 100%`（至少 1 次 `PASS`）、`fixedKRepeatableAllKPct = 0%`（未达成 `3/3`）。
   - **EDA-Bench 四态决断隔离口径（`SPEC-02` `INV-EDD-1..3`）**：将 `ERROR` 与 `INCONCLUSIVE` 隔离出模型能力分母并单独报告 `errorTrials` / `inconclusiveTrials`，同一组 `['ERROR', 'PASS', 'PASS']` 的纯模型决断得分为 **`100% / 100% / 100% / 100%`**（基于 2 次决断试次），同时显式报告 `errorTrials = 1`。
   - **零歧义并排实现**：`src/eval/closure-metrics.ts`（CLI `closure-metrics` 与 MCP `#24 eda_closure_metrics`，共享 fail-closed `src/runners/closure-collector.ts`）现已**默认同屏输出两套口径**（`passAt1Pct / avgAtKPct / passAtKPct / repeatableAllKPct` 与 `fixedKPassAt1Pct / fixedKAvgAtKPct / fixedKPassAtKPct / fixedKRepeatableAllKPct`，`denominatorMode: "four_state_decisive_with_fixed_k_comparison"`），兼顾学术横向对齐与工业故障隔离。

## 2.2 EDA-Bench 物理闭环：默认自动挂载流水线 vs 任务参数化边界

为保证「默认零配置开箱有效」与「特定任务精确可配」边界清晰，EDA-Bench 明确区分两类物理闭环审计：

- **默认自动挂载流水线（无需手工配置，`audit` / `verify-board` / `diff-judge` 默认执行）**：
  1. **`mechanicalFit`（2.5D/3D 装配与限高）**：自动加载 JEDEC/JLCPCB 元器件高度目录、接插件默认插拔包络与板边悬伸审计（支持 `--ceiling-mm` / `--profile` 进一步收紧）；当个别器件仅具备推断 fallback 边界框而缺少精确封装实体框时，按 Wave 0 冻结真值表记为 `NEEDS_SIGN_OFF` 警示而非误判硬 `FAIL`。
  2. **KCL `postLayoutParasitics`（精确铜皮连通图与节点电导求解）**：基于 `src/core/pcb-copper-graph.ts` 构建 3D 物理铜皮图并求解精确 KCL 节点电导矩阵（并联走线自动降阻、悬空分支不虚增阻值），拓扑可解的电源轨标为 `solved_network`（超标硬 `FAIL`），无法求解端点的网络退化为 `heuristic_estimate` 仅作提示性 `WARN`（不误杀 `READY`）。
  3. **寄生注入有源 SPICE 仿真（`injectParasiticsIntoActivePowerDeck`）**：将实测 `.epcb2` 铜皮走线 R/L 自动注入有源电源链（肖特基 + 闭环 LDO）NGspice 网表评估实板压降与热边界。
  4. **`diff-judge` 受保护几何防篡改守卫（`geometry-guard`）**：对 Base/Head 双版本自动执行旋转不变焊盘/封装框/板框/丝印/锁定接插件防篡改比对。
- **任务参数化专项校验（由任务规约或 CLI 参数显式提供约束）**：
  1. **`returnPathChecks`（指定端点全铜地回流路径追踪）**：需按具体高速/模拟回路显式声明起止器件与引脚（`fromDesignator/fromPin -> toDesignator/toPin`）、是否要求同层连续（`requireSameLayer`）及路径上限（`maxLengthMm`）。
  2. **定制外壳限高区与显式锁定清单**：局部外壳加强筋/限高区（`heightZones`）、定制插头包络（`connectorRules`）以及 `check-geometry --locked` 显式锁定器件列表。

---

## 3. 受审白名单成熟三方工程栈（Zero-Vuln · `INV-AIDD-2`）

为避免「重复造脆弱轮子」与「引入未经审计的臃肿依赖」，EDA-Bench 在 `src/test/sdd-architecture.test.ts` 中通过 `INV-AIDD-2` 强制锁死生产依赖白名单，且 `npm audit --omit=dev` 保持 **0 漏洞**：

| 工程域 | 选用成熟三方库 | 替代的脆弱手写实现与核心收益 |
|---|---|---|
| **PCB Gerber 实景叠层渲染** | `@tracespace/core`, `@tracespace/parser`, `@tracespace/identify-layers` | 替代手写简化 Gerber SVG 解析，真实还原阻焊、铜皮、丝印、钻孔与内电层 `G1/G2` 叠层视图 |
| **PCB 空间索引与多边形布尔运算** | `rbush`, `polygon-clipping` | 替代 $O(N^2)$ 暴力线段/多边形比对，实现毫秒级封装碰撞、丝印压焊盘、`<45°` 锐角酸蚀陷阱与 4 层参考地平面跨分割精确裁切 |
| **AI Agent 协议与多模型适配** | `@modelcontextprotocol/sdk`, `ai` (Vercel AI SDK v7), `@ai-sdk/{anthropic,google,openai,openai-compatible}` | 原生支持 MCP **24 Tools + 4 Resources + 6 Prompts**（与官方 `lceda-pro --mcp` 组成 27 工具双 MCP 闭环）与 26 家全球模型统一调用/流式解析 |
| **本地工作台与离线可视化** | `hono`, `@hono/node-server`, `chart.js` | 轻量化本地 Studio HTTP + SSE 事件总线与 100% 离线打包 Chart.js 图表（零外部 CDN） |
| **文件编解码与严格 Schema 校验** | `zod`, `fflate`, `csv-parse`, `iconv-lite`, `commander` | 严格防 Zip-Slip、无损解码嘉立创 UTF-16LE SMT 坐标表、强类型校验 `jlcsearch` LCSC 目录响应 |

---

## 4. 总结：与 PrimePCB 等国际前沿基准的生态互补与工程差异化

国际最新硬件 AI 评测正从「单一 DRC 通过」迈向「真实物理设计闭环」：以 Evolvent AI 的 **[PrimePCB](https://github.com/EvolventAI/PrimePCB)（[arXiv:2612.31262](https://arxiv.org/abs/2612.31262)）** 为代表，其在 50 个 KiCad 真实开源布局布线任务（`50×16×3 = 2,400` 调度试次）上提出的 `Build · Works · Fits · Craft` 四支柱合取闭环，精准揭示了 **44.1% Post-DRC Cliff（`56/127`）** 与 **74.7% False-Green Rate（`133/178`）** 两大行业顽疾；而 PCBWorld-Bench / HWE-Bench / CircuitNet 则分别聚焦 KiCad 推挤布线与芯片 RTL/LEF-DEF 物理综合。

**EDA-Bench `v1.3` 与国际基准形成深度互补并填补国内全链路投产空白**：
1. **首个且唯一的嘉立创 EDA 专业版全栈原生平台**：深度原生支持 `.eprj3` / `lceda-pro` CLI 无头沙箱、**Dual-MCP（共 27 工具零冲突）** 与官方 `.eext` 伴生扩展，并覆盖从**原理图、多页层次、`pins.h` 固件引脚契约、4 层国产叠层 PCB、立创商城 LCSC 实时供应链/批量 BOM Basic 优化、哈希绑定人工签核与已验签 PCBA 投板包、单反实板光学 AOI 到 5 引擎（Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件）形式化验证**的完整投产生命周期。
2. **在 `.epcb2` 上直接落地 PrimePCB 级物理设计闭环**：`v1.3` 引入纯函数无 I/O 的 **防篡改几何守卫（`geometry-guard` / `check-geometry`）**、**2.5D/3D 外壳限高与接插件插拔净空审计（`mechanical-fit` / `check-fit`）**、**基于精确 KCL 节点电导矩阵（`pcb-copper-graph.ts`）的布板后真实铜皮走线 R/L 提取与全铜地回流路径跨层跃迁追踪（`post-layout-parasitics`）**，以及并排输出四态决断与 Fixed-K 对照口径的 **物理闭环指标引擎（`closure-metrics` + fail-closed `closure-collector.ts`）**，让嘉立创 EDA 生态同样具备防「假绿」与抗「DRC 后悬崖」的硬核工业级验收能力。
