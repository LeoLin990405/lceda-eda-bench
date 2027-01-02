# `#嘉立创EDA AI生态热身赛` 参赛完备性与评审维度全量审计报告

> **参赛赛道**：工具生态赛道  
> **作品名称**：`EDA-Bench`（`lceda-eda-bench`）  
> **审计版本**：`v1.0.0-rc1`（`v1.3` 物理闭环增强 · 60 道实机校准任务 × 7 块真实 `.eprj3` 硬件板 · 24 MCP Tools + 4 Resources + 6 Prompts（Dual-MCP 共 27 工具） · PrimePCB 对齐物理闭环三引擎 · 哈希绑定签核账本与已验签 PCBA 投板包门禁 · 零配置自动 PCB EMC/PI 体检 · 嘉立创批量 BOM 优化器 · 确定性物理修复规划器 · Studio v4.6 统一板卡工作台 · 嘉立创品牌色双语 GitHub Pages Portal v9）  
> **强制话题标签**：`#嘉立创EDA AI生态热身赛`

---

## 1. 六条官方一票否决红线逐项自检

| # | 官方否决红线 | EDA-Bench 实证对照 | 核验状态 |
|---:|---|---|---|
| **R1** | 严禁简单套壳 / 仅换界面 | 自研五层四态确定性裁判器（`L1–L5`）、60 题双态故障注入基准、有源 NGspice-47 电源链仿真、4 层 `getStackup()` 自动阻抗与内电层跨分割引擎、立创商城 LCSC 实时真值核验、单反实板 ROI/多块分片 BOM 核销与 `memfw` 改前决策闸门，所有核心逻辑位于纯函数 `src/core/`（0 I/O，`INV-SDD-1` 强约束） | ✅ PASS |
| **R2** | 严禁缺乏真实硬件工程痛点 | 直击硬件 AI 开发 6 大真实生产痛点：① AI 改 B 破 A（`memfw` 锁 + `diff-judge`）、② 0 DRC 仍烧板/不工作（IPC-2221B 载流、4 层参考地跨分割、有源 LDO 纹波与 $T_J$ 结温、`<45°` 酸蚀陷阱）、③ 幻觉料号/停产件/封装失配（LCSC 真值）、④ 原理图与固件 `pins.h` 反接、⑤ KiCad 迁移 Schema 报错（上游实证 65→0 归零）、⑥ 回板焊件与 BOM 对账难（单反实板核销） | ✅ PASS |
| **R3** | 严禁简单复刻已有工具而无效率提升 | 首个面向嘉立创 `.eprj3` 与 `lceda-pro` CLI 的自动化基准与确定性裁判台（详见 [docs/BENCHMARK_COMPARISON.md](./BENCHMARK_COMPARISON.md)）；`managed` 上下文策略实证在 7 家厂商上降低 Token **43.7%–81.3%**、Jev 成本下降 **6–8×** 且通过率提升 **+50% 至 +100%** | ✅ PASS |
| **R4** | 严禁以预设/虚假结果替代真实运行 | 全部 60 题均接入真实 `lceda-pro` 无头沙箱（macOS/Linux/Windows 3-OS 统一 `JLCEDA Pro v4.1.148.7025a4ca` × 60 题 = `360/360` 零误差校准），每轮运行产出可离线校验的 SHA-256 哈希链 `events.jsonl`（`node dist/cli.js verify-ledger <file>`）与原始 `.enet`/BOM/Gerber/PNG/SVG 产物 | ✅ PASS |
| **R5** | 严禁截止前一次性打包上传（须连续 Git 提交） | 仓库完整保留自项目启动以来横跨 7 周演进的连续、清晰、原子化 Git Commit 历史与 GitHub Actions 3-OS CI 运行记录 | ✅ PASS |
| **R6** | 严禁缺少可复现测试案例（正常 + 故障 + 异常）与验收表 | 不仅超过最低 3 案例要求，更内置 **7 块真实板 × 60 道完整双态任务（120 轮黄金正常态 + 故障/异常注入态）**，覆盖 `L1` 格式损坏异常、`L3` 电气/PCB DRC 故障、`L4` 拓扑/仿真/供应链/固件契约故障，并附带 [docs/ACCEPTANCE.md](./ACCEPTANCE.md) 量化目标验收表 | ✅ PASS |

---

## 2. 四大评审维度 + AI 初审（≥80%）+ 多模型加分项逐条核验

### 2.1 AI 初审验收核验（目标 ≥ 80% 达成率）
- **G1–G5 五维权重 100% 绑定可执行命令**：详见 [docs/ACCEPTANCE.md](./ACCEPTANCE.md)，每一项验收指标均有可一键复现的 CLI 命令、确定性产物路径与离线单元测试覆盖。
- **架构与安全不变式自动化守卫**：`src/test/sdd-architecture.test.ts` 自动守卫 `INV-SDD-1`（`core/` 与 `eval/` 零 I/O）、`INV-SDD-3`（全仓公开 API 1:1 导出契约）与 `INV-AIDD-2`（单文件 `<= 420 LOC` 与受审依赖白名单，`npm audit --omit=dev` **0 漏洞**）。

### 2.2 社区影响力维度
- **上游生态实证回馈**：定位并向嘉立创官方仓库提交实证缺陷报告与修复方案 [easyeda/kicad-to-easyeda-eprj3#5](https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5)（`65 → 0` `.epcb2` Schema 错误），并在本工具内提供 `eda-bench import-kicad` 开箱修复。
- **AI Agent 原生生态即插即用**：
  - 官方 `@modelcontextprotocol/sdk` stdio MCP Server：**24 Tools + 4 Resources (`eda-bench://tasks`, `eda-bench://contracts`, `eda-bench://ecosystem`, `eda-bench://dual-mcp`) + 6 Prompts (`drop-and-run`, `locate-and-fix-in-editor`, `audit-and-fix`, `pr-hardware-review`, `real-board-aoi`, `dual-mcp-build-and-verify`)**，与官方 `lceda-pro --mcp`（3 工具）组成零命名冲突的 **27 工具双 MCP** 闭环（含 `#19 eda_export_pcba_pack`、`#20 eda_optimize_bom`、`#21 eda_suggest_fixes` 及 `v1.3` 物理闭环三工具 `#22 eda_check_geometry_tamper`、`#23 eda_check_mechanical_fit`、`#24 eda_closure_metrics`）；
  - Companion Agent Skill（[skills/eda-bench-verify/SKILL.md](../skills/eda-bench-verify/SKILL.md) 及 3 份深度参考手册）与多 Agent 原生插件套件（`.mcp.json` / `.claude-plugin` / `.codex-plugin` / `.cursor` / `.opencode` + `scripts/install-agent-kit.mjs`），开箱支持 Claude Code / Cursor / Codex / OpenCode / Antigravity；
  - BYO-Agent 协议与官方社区 Skill（`easyeda-cli` Skill）实测 **9/10 PASS**；
  - GitHub Action（`action.yml`）+ GitHub Pages 嘉立创品牌色双语数据驱动三页门户 v9（[在线排行榜](https://leolin990405.github.io/lceda-eda-bench/)、[60 题任务目录](https://leolin990405.github.io/lceda-eda-bench/tasks.html)、[三端校准与 5 引擎形式化仪表盘](https://leolin990405.github.io/lceda-eda-bench/calibration.html)）。

### 2.3 大众评审维度（低门槛上手与直观体验）
- **一键 5 步快速体验**：`node dist/cli.js quickstart` 自动检测本机 `lceda-pro`、跑真实板卡全链路体检、演示决策防误改闸门并输出一键复制 MCP 配置。
- **Studio v4.6 统一板卡工作台**：`node dist/cli.js studio --port 4546` 提供原生 Agent 隔离沙箱与统一板卡视图（支持上传 `.eprj3`/Gerber ZIP、内联哈希绑定人工签核与一键导出已验签 PCBA 投板包、折叠式物理闭环（防篡改/2.5D-3D 装配/布板后铜皮寄生）/ 确定性修复计划 / 批量 BOM 优化 / 自动 PCB EMC-PI 体检 / 电源树卡片、直接体验 7 块内置工程与 **4 套实板参考契约**：Raspberry Pi Pico 2 W / 小宝 NAS RK3566 / RK3568 开发板 / SPI-I2C 屏幕驱动模组、交互式 BOM↔单反画布联动定位、深浅色切换与零外部 CDN 离线运行）。
- **演示视频**：已有 `v0.8` 26 题历史基线演示片 `demo/eda-bench-demo.mp4` 与分镜脚本 [docs/DEMO_VIDEO_SCRIPT.md](./DEMO_VIDEO_SCRIPT.md)，将在最终封板前按 `v1.0.0` Studio v4.6 完整界面重录 1080p 高清版本（不伪造未重录镜头）。

### 2.4 专家评审维度（工程深度与严谨度）
- **四态裁判与 EDD 零误差校准**：不把基础设施报错伪装成模型失败；macOS/Ubuntu/Windows 三端统一 `JLCEDA Pro v4.1.148.7025a4ca` × 60 题 = **360/360** 全量实机校准均达到 **`FPR = 0%, FNR = 0%, ERROR = 0%, calibrationReady = true, activeSessionsRemaining = 0`**，严格遵循冻结的 **Wave 0 放行门禁与退出码真值表**（`BLOCKED_ERROR`/`BLOCKED_INCONCLUSIVE`→`2`、`BLOCKED_FAIL`/`NEEDS_SIGN_OFF`→`1`、`READY`→`0`），并配 **5 引擎形式化验证证书**（Lean 4 · 23 定理 0 `sorry` / Z3 · 9 证明 / Quint · 2,000 traces / TLA+ TLC · 1,285 states / Hypothesis · 21 套件）与 **5 块真实 MIT 开源多层板压测**（`1,104 → 0` L1 修复）。
- **高判别力工业级覆盖（60 题 `T1`–`T10` + `v1.3` PrimePCB 对齐物理闭环）**：涵盖 4 层 `JLC04161H-7628` 内电层跨分割与自动叠层 90Ω 差分阻抗、`rbush` `<45°` 酸蚀陷阱、IPC-2221B 载流温升、有源 NGspice-47 闭环 LDO 纹波/欠压/SOT-223 结温热失控、LCSC 幻觉/缺货/封装失配/目录耐压降额、多页跨页电源与地平面孤岛、固件 `pins.h` 引脚契约、DFM 丝印压焊盘，以及 `v1.3` 新增的 `.epcb2` 防篡改几何守卫、2.5D/3D 限高与接插件装配净空、基于 3D 铜皮图精确 KCL 节点电导矩阵（`pcb-copper-graph.ts`）的布板后寄生与全铜地回流路径跨层跃迁追踪、fail-closed `closure-collector.ts` 与并排四态/Fixed-K `Post-DRC Cliff / False-Green` 闭环评测指标（精确分母披露见 [docs/BENCHMARK_COMPARISON.md](./BENCHMARK_COMPARISON.md)）。

### 2.5 多模型兼容性加分项核验
- **适配广度**：通过 Vercel AI SDK v7 + 开源小模型兜底解析器内置 **26 家全球模型预设**（覆盖国内外闭源与本地开源模型）。
- **同版本同基准实测**：在统一作品版本与统一基准集上已完成 **24 家独立模型厂商（20 家实测 PASS）× 181 轮真机无头实测**（同一厂商不同尺寸/云端与本地对照均严格合并计 1 家），并产出 7 厂商对称消融实验与 8 家 Agent `T6–T9` 硬核能力梯度实证（详见 [docs/MULTI_VENDOR_BENCHMARK_REPORT.md](./MULTI_VENDOR_BENCHMARK_REPORT.md)）。

---

## 3. 坦诚边界与已知局限披露（Limitations Disclosure）

依据严谨工程评审规范，EDA-Bench 明确披露当前版本的适用边界与已知限制，供评委与社区用户参考：

1. **桌面客户端与图形会话依赖**：`lceda-pro` CLI 底层复用嘉立创 EDA 专业版 Electron 渲染引擎，因此真机沙箱评测要求本机或容器具备桌面会话（macOS/Windows 交互桌面，或 Linux `Xvfb` 虚拟帧缓冲），无法在完全无图形栈的纯终端容器内运行无头 DRC（但离线单测、`verify-ledger`、纯函数几何/网表/降额/LCSC 校验与静态门户构建均可在任意无头 CI 环境零客户端运行）。
2. **`HALF_OFFLINE` 免登录模式能力边界**：当前全量评测采用免登录 `HALF_OFFLINE` 模式以确保 CI 与评审零账号门槛；若工程需要在线拉取嘉立创云端私有器件库或云端协同同步，需在桌面端登录账号切换为 `ONLINE` 模式。
3. **NGspice 可选依赖与纯 TS 回退说明**：当宿主机安装了 `ngspice`（如 macOS `ngspice-47`）时，L4 物理仿真优先执行真实 SPICE 网表求解；在未预装 `ngspice` 的主机（如部分 Linux/Windows 机器）上会自动透明降级至已按 `ngspice-47` 标定的纯 TypeScript 求解器并在报告中如实标注 `engine=pure-ts-fallback`，复杂非线性开关电源（如同步 Buck PWM 开关环路）仍建议结合专用时域仿真器复核。
4. **立创商城目录时效与离线快照**：在线 `verify-bom` 实时查询 `jlcsearch.tscircuit.com` 并写入本地磁盘缓存；为保证基准题库 100% 可复现、不受第三方商城库存实时波动影响，基准任务中的 LCSC 门禁默认挂载经实测采集的嵌入式快照（`catalogSnapshot`），真实投板审计请始终以在线 `--verify-lcsc` 结果为准。
5. **单反实板光学核销的物理前提**：Sim-to-Real 光学 BOM 核销受限于拍摄光照反光、芯片激光丝印清晰度与多模态模型读字上限；高密度 BGA/0402 主板（如 RK3566/RK3568）强烈建议配合 Studio 的 1:1 ROI 框选或多块分片扫描（Multi-Tile Auto-Scan）使用，且光学核销结果定位为「辅助工程核对与疑似缺陷预警」，不能替代量产飞针测试（ICT）与 X-Ray BGA 焊接检测。
6. **低功耗硬件上的 Electron 超时波动**：在低功耗 x86 迷你主机（Windows 11）连续百轮无头压测中，单轮 CLI 调用耗时可达 35–55 秒且偶发瞬时桥接超时；EDA-Bench 已实现最多 1 次隔离会话重试并写入 `SESSION_RETRY` 审计事件，仍失败时严格输出 `ERROR`（永不伪造为 `FAIL` 污染模型得分）。

---

## 4. 一键核验命令清单（供评委直接复现）

```bash
# 1. 全量类型检查 + <2s 极速核心门禁 + 离线全量单测 + 11 文档指标守卫 + 安全审计（零客户端即可运行）
npm run typecheck && npm run build && node scripts/run-fast-gate.mjs --max-ms 2000 && npm test && node scripts/sync-doc-metrics.mjs --check && npm audit --omit=dev

# 2. 校验 60 题基准目录与本机 lceda-pro / ngspice 环境
node dist/cli.js list-tasks | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log('Tasks:', d.length, 'Categories:', new Set(d.map(x=>x.category)).size, 'Boards:', new Set(d.map(x=>x.fixture)).size)"
node dist/cli.js doctor

# 3. 4 层板全链路设计审计 + 零失误制板签核 + 实时立创 BOM 真值
node dist/cli.js verify-board --project fixtures/board-4layer-usb-sensor-hub --include-pcb --verify-lcsc --profile strict --out runs/judge-verify-4l

# 4. 复现 60 题三端校准或新增扩充题双态 Oracle 校准与 EDD 成绩单（0% FPR / 0% FNR）
node dist/cli.js edd-eval --runs-dir runs/v100-expansion-oracle --out reports/v100-expansion-edd-scorecard.md

# 5. 启动 Studio v4.6 统一板卡工作台
node dist/cli.js studio --port 4546
```
