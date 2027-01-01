# EDA-Bench 第三方开源硬件/EDA 基准横向对比与生态栈调研

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **基准版本**：`lceda-eda-bench@1.0.0-rc1`（7 块真实 `.eprj3` 硬件板 × **60 道**分级任务 `T1`–`T10`）  
> **调研目标**：客观梳理当前国际主流开源硬件/EDA 评测基准、数据集与嘉立创 EDA 官方生态仓库的能力边界，定量定位 EDA-Bench 在工程全链路、供应链真值与防篡改校准上的差异化价值。

---

## 1. 第三方开源硬件 / EDA 基准与官方生态调研综述

| 开源项目 / 生态仓库 | 维护方 / 来源 | 目标引擎与格式 | 核心覆盖范围 | 面向嘉立创 EDA 投产全链路的主要缺口 |
|---|---|---|---|---|
| **[PCBWorld / PCBWorld-Bench](https://github.com/LGAI-Research/PCBWorld)** ([arXiv:2607.05915](https://arxiv.org/abs/2607.05915)) | LG AI Research | KiCad (`.kicad_pcb`) | 基于 KiCad 推挤布线器与 DRC 反馈的 RL/LLM 自动布线环境；含 679 块开源板 + 2 类合成板与 8 项布线指标 | 仅限 KiCad PCB 自动布线阶段；无原生 `.eprj3`、无原理图/多页层次/固件引脚契约、无有源 SPICE 仿真、无立创商城真值、无实板光学核销 |
| **[Open-Schematics](https://huggingface.co/datasets/bshada/open-schematics)** (Open-Schematics-Eval 类静态数据集) | 开源硬件社区 / Hugging Face | KiCad / 开源原理图语料 | 开源硬件原理图与 PCB 静态语料集，常用于原理图理解/问答与多模态检索评测 | 静态语料缺乏真实无头 EDA 引擎闭环裁判，无法校验落盘一致、真实 DRC/飞线、Gerber DFM、SPICE 波形或 SMT 供应链库存 |
| **[HWE-Bench](https://github.com/pku-liang/hwe-bench)** (含 RTL/FPGA 硬件修复评测) | 北京大学等学术团队 | Verilog / SystemVerilog / RTL 仿真器 | 面向数字 IC / FPGA / RTL 代码修复与功能仿真评测 | 属于芯片前端 RTL/Verilog 范畴，不涉及板级原理图、PCB 物理 SI/PI/EMC、Gerber 制造与立创 BOM 供应链 |
| **[CircuitNet](https://github.com/circuitnet/CircuitNet)** (`N28` / `N14` / `ISPD15` / `3.0`) | CircuitNet 开源团队 | ASIC LEF/DEF（商业 EDA 张量特征） | 面向芯片物理综合（拥塞、DRC、IR Drop、时序）的 ML/GNN 训练预测数据集 | 面向纳米级 IC 后端特征张量预测，而非板级 EDA 智能体工具调用、PCB 投板制造或 LLM Agent 评测 |
| **[KiCad Official Demos](https://gitlab.com/kicad/code/kicad/-/tree/master/demos)** ([GitHub Mirror](https://github.com/KiCad/kicad-source-mirror/tree/master/demos)) | KiCad 官方 | KiCad (`.kicad_pro/.kicad_sch/.kicad_pcb`) | 官方示例工程集合（单/多层参考板） | 静态示范工程，无故障注入 Oracle、无多厂商 LLM 评测框架、无四态错误隔离与防篡改审计 |
| **[easyeda/easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk)** & **[easyeda/kicad-to-easyeda-eprj3](https://github.com/easyeda/kicad-to-easyeda-eprj3)** | 嘉立创 EDA 官方 | 嘉立创 EDA 专业版 `.eprj3` / `.eext` | 官方扩展开发 SDK 与 KiCad → `.eprj3` 批量迁移工具 | 偏向单点插件开发与格式转换；EDA-Bench 直接复用其生态并向上游实证反馈了 `v1.0.9` 转换 `.epcb2` 的 65 项 Schema 缺损（[Issue #5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)），内置 `import-kicad` 自动归零修复 |

---

## 2. 十维定量对比矩阵：EDA-Bench vs 主流开源硬件/EDA 基准

| # | 评测与工程维度 | **EDA-Bench (`v1.0.0-rc1`)** | **PCBWorld-Bench** | **Open-Schematics-Eval** | **HWE-Bench** | **CircuitNet** | **KiCad Official Demos** |
|---:|---|---|---|---|---|---|---|
| **1** | **原生嘉立创 `.eprj3` 与 CLI 引擎** | ✅ 原生 `.eprj3/.esch2/.epcb2` + `lceda-pro` CLI 无头沙箱（含 `import-kicad` 65→0 桥接） | ❌ KiCad-only (`.kicad_pcb`) | ❌ KiCad / 静态原理图为主 | ❌ Verilog/RTL | ❌ ASIC LEF/DEF | ❌ KiCad 示例 |
| **2** | **4 层板真实叠层与 SI/EMC 几何** | ✅ 原生 4 层 **JLC04161H-7628**、`getStackup()` 自动 IPC-2141 阻抗、`Inner1/Inner2` 跨分割（`polygon-clipping`）与 `<45°` 锐角酸蚀陷阱（`rbush`） | 🟡 支持多层 KiCad 布线长度/过孔/DRC，无自动叠层阻抗与参考平面跨分割门禁 | ❌ 无 PCB 物理叠层验证 | ❌ 不适用 | 🟡 IC 金属层拥塞张量预测（非板级叠层） | 🟡 含静态 4 层示例，无自动门禁 |
| **3** | **有源 NGspice 仿真与热/瞬态闭环** | ✅ 真实 **NGspice-47**（SS34 肖特基 + 闭环 AMS1117 LDO + 负载阶跃纹波 + 欠压 + SOT-223 $T_J$ 结温 + 无源 `.tran/.ac` SVG 波形）+ 标定纯 TS 跨端回退 | ❌ 无电路仿真 | ❌ 无电路仿真 | 🟡 仅数字 RTL 逻辑仿真 | 🟡 静态 IR-Drop 预测（非板级 SPICE） | ❌ 无自动仿真门禁 |
| **4** | **立创商城（LCSC）实时供应链真值与批量 BOM 优化** | ✅ 在线/缓存/快照三级 `jlcsearch` 真值校验 + 嘉立创 `5/20/100` 批量 PCBA 成本与防降级 Basic 基础库替换优化器（`optimize-bom`）：拦截幻觉料号、零库存停产件、JEDEC 封装失配、目录耐压降额与冗余 Extended 换料费 | ❌ 无 BOM/供应链 | ❌ 无实时库存与换料费 | ❌ 不适用 | ❌ 不适用 | ❌ 无供应链校验 |
| **5** | **Sim-to-Real 单反实板光学 BOM 核销** | ✅ 高分辨率单反 ROI/分块单应性（8-DOF Homography）+ VLM 丝印识别 + 4 套内置真板参考契约（Pico 2 W / 小宝 NAS RK3566 / RK3568 / SPI-I2C 屏幕模组）+ LCSC 联动核销 | ❌ 仅仿真/软件态 | ❌ 无实板光学核销 | ❌ 不适用 | ❌ 不适用 | ❌ 无 |
| **6** | **抗刷题动态出题与外部扩展** | ✅ `fuzz-task --seed` 确定性动态出题 + `--tasks-dir` 外部声明式 JSON 任务包热加载 + 60 题（7 板 × `T1`–`T10`） | ✅ 含 2 类可控合成布线生成器 | ❌ 固定静态集 | ❌ 固定题库 | ❌ 固定数据集 | ❌ 固定示例 |
| **7** | **SHA-256 防篡改账本、哈希签核与改前决策护栏** | ✅ 全流程 `events.jsonl` SHA-256 哈希链可离线验签（`verify-ledger`）+ `memfw` 对象级决策账本改前防误改拦截 + 哈希绑定人工签核与已验签 PCBA 投板包门禁（`signoff` / `export-pcba-pack`）+ `Conductor` 原子回滚 | ❌ 无防篡改哈希链 | ❌ 无 | ❌ 无 | ❌ 无 | ❌ 无 |
| **8** | **四态基础设施故障隔离（EDD 校准）** | ✅ 严格区分 `PASS / FAIL / INCONCLUSIVE / ERROR`；实机双态校准 **0% FPR / 0% FNR / 0 ERROR / 0 泄漏会话** | 🟡 区分 DRC/布通指标，无四态 LLM/Infra 混淆矩阵校准 | ❌ 多为二元/LLM-as-Judge | 🟡 编译/测试二态 | 🟡 ML 离线回归指标 | ❌ 无裁判器 |
| **9** | **多厂商 LLM 实测矩阵与上下文消融** | ✅ **26 家预设、24 家独立全球厂商（20 家实测通过）181 轮真机无头实测**（含 7 厂商 `raw` vs `managed` 消融降本 43.7%–81.3%、BYO-Agent 社区 Skill 与 Jev `USD/PASS` 前沿） | 🟡 支持 RL（PPO/GRPO）与少数 LLM 工具基线 | 🟡 少数 VLM/LLM 静态评测 | 🟡 多模型 RTL 评测 | ❌ 非 LLM Agent 基准 | ❌ 无 |
| **10** | **三端跨平台实机校准（macOS/Linux/Win）** | ✅ macOS (`arm64`) + Ubuntu 26.04 (`x64`) + Windows 11 (`x64`) 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` × **60 题 = 360/360** 全量校准（`0% FPR / 0% FNR / 0 ERROR`），3-OS CI 全绿 | 🟡 以 Linux/Docker KiCad 为主 | 🟡 纯 Python 数据读取 | 🟡 Linux 仿真环境 | 🟡 Linux PyTorch 环境 | ✅ 跨平台桌面示例 |

---

## 3. 受审白名单成熟三方工程栈（Zero-Vuln · `INV-AIDD-2`）

为避免「重复造脆弱轮子」与「引入未经审计的臃肿依赖」，EDA-Bench 在 `src/test/sdd-architecture.test.ts` 中通过 `INV-AIDD-2` 强制锁死生产依赖白名单，且 `npm audit --omit=dev` 保持 **0 漏洞**：

| 工程域 | 选用成熟三方库 | 替代的脆弱手写实现与核心收益 |
|---|---|---|
| **PCB Gerber 实景叠层渲染** | `@tracespace/core`, `@tracespace/parser`, `@tracespace/identify-layers` | 替代手写简化 Gerber SVG 解析，真实还原阻焊、铜皮、丝印、钻孔与内电层 `G1/G2` 叠层视图 |
| **PCB 空间索引与多边形布尔运算** | `rbush`, `polygon-clipping` | 替代 $O(N^2)$ 暴力线段/多边形比对，实现毫秒级封装碰撞、丝印压焊盘、`<45°` 锐角酸蚀陷阱与 4 层参考地平面跨分割精确裁切 |
| **AI Agent 协议与多模型适配** | `@modelcontextprotocol/sdk`, `ai` (Vercel AI SDK v7), `@ai-sdk/{anthropic,google,openai,openai-compatible}` | 原生支持 MCP **21 Tools + 4 Resources + 6 Prompts**（与官方 `lceda-pro --mcp` 组成 24 工具双 MCP 闭环）与 26 家全球模型统一调用/流式解析 |
| **本地工作台与离线可视化** | `hono`, `@hono/node-server`, `chart.js` | 轻量化本地 Studio HTTP + SSE 事件总线与 100% 离线打包 Chart.js 图表（零外部 CDN） |
| **文件编解码与严格 Schema 校验** | `zod`, `fflate`, `csv-parse`, `iconv-lite`, `commander` | 严格防 Zip-Slip、无损解码嘉立创 UTF-16LE SMT 坐标表、强类型校验 `jlcsearch` LCSC 目录响应 |

---

## 4. 总结：为什么 EDA-Bench 填补了国内硬件 AI 评测的关键空白

国际现有基准大多呈现**「两极分化」**：学术界强于 KiCad 自动布线（PCBWorld-Bench）或芯片 RTL/LEF-DEF（HWE-Bench / CircuitNet），但几乎完全缺失**嘉立创 EDA 专业版 `.eprj3` 原生引擎、4 层国产工艺叠层、有源 SPICE 电源热可靠性、立创商城实时供应链真值、以及设计稿到实板单反照片的 Sim-to-Real 核销闭环**。EDA-Bench 用 60 道实机双态校准任务与 `0% FPR / 0% FNR` 四态裁判器，为社区提供了可直接落地投产检验与跨厂商横向打榜的开源基础设施。
