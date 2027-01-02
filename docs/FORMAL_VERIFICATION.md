# EDA-Bench 形式化验证与对抗式加固报告（Day 10 · Round-3 加固）

> 话题标签：`#嘉立创EDA AI生态热身赛`  
> **当前 5 引擎形式化验证基线**：**Lean 4 · 23 定理 0 `sorry`** / **Z3 · 9 证明 + UNSAT Core** / **Quint · 2,000 traces** / **TLA+ TLC · 1,285 states (141 distinct)** / **Hypothesis · 21 套件**（直测编译产物 `dist/`）

## 1. 为什么要给硬件评测裁判器做「形式化验证」？

EDA-Bench 是**给所有硬件 AI Agent 打分的裁判台与工程脚手架**。如果裁判器本身在极端输入下出现分数溢出、安全护栏被大小写绕过、或者把不确定（`INCONCLUSIVE`）状态误晋升为干净检查点，那么所有评测排行榜和自动化修复闭环都将失去可信度。

本仓库在完全隔离的 [`formal/`](../formal/) 目录中集成了 **5 套工业级形式化验证与性质检验引擎**（**零增加 `package.json` 依赖**，保证评委和社区用户的 `npm ci && npm test` 依旧 9 秒离线全绿），既给出数学机器证明，也直接对真实编译产物 `dist/` 发起对抗式测试。

---

## 2. 真实战果：在原 100/100 单测全绿的情况下，1.77 秒捕获 4 个真实边界缺陷

在运行任何证明之前，我们先用 `formal/hypothesis/test_dist_refinement.py` 对真实的 `dist/` 模块发起对抗式性质检验，1.77 秒内捕获并修复了 **4 个真实工程缺陷**：

| 缺陷 ID | 严重级别 | 受影响核心模块 | 形式化/对抗检验捕获的真实反例 | 修复方案与数学锁定 |
|---|---|---|---|---|
| **BUG-FV-01** | HIGH | `src/core/verdict.ts` | 重复的 `LayerId`（如 4×`L1_FORMAT` + `L3_DRC`）使 `computeDeterministicScore` 溢出至 **`105 > 100`** | 按 `LayerId` 去重并取最坏态优先级（`ERROR > FAIL > INCONCLUSIVE > PASS`）；由 Lean 4 定理 `dedup_score_bounded` 机器证明永远 `<= 100` |
| **BUG-FV-02** | CRITICAL | `src/core/decision-guard.ts` | 大小写/空白位号（`' u1 '`、`'r1'`）和小写属性键（`{ value: '100k' }`）绕过了 `lock_component` / `require_attr_pattern` / `delete_component`（返回 `allowed: true`） | 统一规范化位号（`trim().toUpperCase()`）与属性键（`trim().toLowerCase()`）跨全部规则生效 |
| **BUG-FV-03** | CRITICAL | `src/core/decision-guard.ts` | `.esch2` 带空格 JSON 片段（`'"value": "U1"' -> '"value": "U99"'`）和小写网络名（`'i2c_sda'`）绕过 `replace_token` 与 `forbid_token_edit` | 对 `replace_token` 做空白/大小写规范化匹配，对 `forbid_token_edit` 做大小写无关拦截 |
| **BUG-FV-04** | HIGH | `src/core/repair-loop.ts` | `INCONCLUSIVE` 候选结果（如分数 `50 > baseline FAIL 45`）被误判为 `ACCEPT_AND_CONTINUE` 污染检查点；且 `PASS` 分支缺少单调性与漂移兜底 | 强制 `INCONCLUSIVE -> ROLLBACK_AND_RETRY`；收敛要求 `PASS` + 0 不可变漂移 + 非 `REGRESSION` + 分数单调不降；由 TLA+ TLC 与 Quint 全状态空间模型检验锁定 |

全部 4 个缺陷已作为离线回归测试永久锁定在 [`src/test/day10-formal-hardening.test.ts`](../src/test/day10-formal-hardening.test.ts)。

---

## 3. 五引擎形式化验证矩阵

一键复现全部 5 套引擎并重新生成机器证书 [`reports/formal-verification-certificate.json`](../reports/formal-verification-certificate.json)：

```bash
bash formal/run_formal.sh
```

| 引擎 | 版本与位置 | 验证对象 | 实测结果 |
|---|---|---|---|
| **Lean 4** | `v4.37.1` · [`formal/lean/EdaBenchFormal/JudgeAxioms.lean`](../formal/lean/EdaBenchFormal/JudgeAxioms.lean) | `SPEC-02` 裁判公理（4 态优先级、`INV-EDD-1..4`、去重分数上界 `<= 100`）+ v1.2 哈希绑定签核与 PCBA 放行门禁安全公理（硬 `FAIL` 永不可豁免、未签核阻断、改板指纹失效、基础设施故障强制退出码 `2`）+ **v1.3 物理设计闭环安全公理**（受保护几何篡改永不 `PASS`、3D 干涉或净空不足必阻断 `fitPassed`、同层回流禁跨层跃迁、闭环指标 `ERROR` 分母隔离）+ **Round-2 定理 21**（`inconclusive_maps_to_exit_code_2`：`INCONCLUSIVE` 无硬故障时强制映射至 `BLOCKED_INCONCLUSIVE` 与退出码 `2`）+ **Round-3 定理 22–23**（`physError_implies_blocked_error`：`physError = true` 无论其余门禁如何恒映射 `BLOCKED_ERROR` 与退出码 `2`；`unified_release_precedence_total_order`：全统一 5 态放行门禁严格全序 `ERROR > Hard FAIL > INCONCLUSIVE > NEEDS_SIGN_OFF > READY`） | **23 条定理全通过 · 0 `sorry` · 零 Mathlib 离线编译** |
| **Z3 SMT** | `Z3 5.5.0` · [`formal/z3/verify_eda_physics_and_guard.py`](../formal/z3/verify_eda_physics_and_guard.py) | I2C 400kHz 上拉电阻可行域、`T8` LED 过流安全窗口、BOM 降额边界、`memfw` 冲突决策 `UNSAT Core`、Buck 热耗单调性与 $T_J$ 安全界、降额严格度格（`desktop <= strict <= automotive`）单调性、批量 PCBA 成本守恒与摊薄单调性 + **v1.3 `Z3-PHYS-08` 铜皮走线电阻 $R=\rho(T)L/(W\cdot t)$ 单调性与布板后回路压降 + `Z3-FIT-09` 3D 干涉体积等价与接插件净空档位格单调性** | **9/9 SMT 证明 PROVED + 精确 UNSAT Core** |
| **Quint** | `v0.35.1` · [`formal/quint/conductor_repair.qnt`](../formal/quint/conductor_repair.qnt) | Conductor 自动回滚修复循环 + 无头 CLI 会话池 + `eval-suite --resume` 断点缓存协议 | **2,000 条随机轨迹 × 12 步 · 0 违规（~55ms）** |
| **TLA+ TLC** | `TLC2` · [`formal/tla/ConductorRepair.tla`](../formal/tla/ConductorRepair.tla) | 对上述状态机的全状态空间穷举 BFS 模型检验（7 条安全不变量，含 `NoRegressionPromotion`） | **1,285 状态生成 / 141 去重状态 / 深度 7 · 0 错误** |
| **Hypothesis** | `v6.179.0` · [`formal/hypothesis/test_dist_refinement.py`](../formal/hypothesis/test_dist_refinement.py) | 针对真实编译产物 `dist/`（Node.js 子进程桥接）的规范-代码精化性质检验（含 `signoff-ack` / `bom-optimizer` / `fix-planner` / `auto-board-rules`、`v1.3 geometry-guard` / `mechanical-fit` / `post-layout-parasitics` / `closure-metrics`，以及 **Suite 19 32-cell PCBA 放行门禁 + `physError` + 960-cell 统一 5 态放行门禁 Lean `#eval` 穷举对齐** + **Suite 20 KCL 并联降阻单调性与 Fixed-K 闭环指标对齐** + **Suite 21 `test_prop_r3_fragmented_copper_tht_and_unpoured_invariants`：断裂电源铜皮阻断 `solved_network/PASS`、远端地回流 `>30mm` 标 `remote_unverified`、多层金属化过孔焊盘 L12 连通 L1↔L2 与未灌铜框 `hasPouredResult=false` 永不误判连通**） | **21/21 性质套件 PASS（~3,100+ 自动生成与穷举对抗用例）** |

---

## 4. 关键设计边界说明

- **零污染主包依赖**：所有 Lean / Z3 / Quint / TLA+ / Hypothesis 工具均隔离在 `formal/` 下，`package.json` 的生产依赖数与 `npm audit --omit=dev`（0 漏洞）保持零变更。
- **诚实呈现验证范围**：Lean 4 证明的是 `SPEC-02` 数学模型公理，Hypothesis 负责验证真实 TypeScript 编译产物 `dist/` 满足这些公理（Spec-to-Code Refinement），Z3 负责连续电路物理边界与决策账本冲突求解，TLA+ TLC 与 Quint 负责状态机与资源零泄漏协议验证。四层互补，不把模型等价伪装成编译器验证。
