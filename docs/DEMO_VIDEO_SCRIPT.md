# EDA-Bench 参赛演示视频脚本与复现清单（G5 验收产物 · `v0.8` 历史基线稿）

<!-- eda-bench:historical-baseline version=v0.8 date=2026-12-25 -->
> **历史基线声明（Historical Baseline Notice）**：本分镜脚本与对应成片 [`demo/eda-bench-demo.mp4`](../demo/eda-bench-demo.mp4) 录制于 **`2026-12-25`（基线版本 `v0.8`）**，下方历史基线区块严格如实记录已成片视频的实际画面，**不伪造未重录的新镜头**；当前 `v1.0.0-rc1` 最新实测数据（7 块真实 `.eprj3` 硬件板 × 60 题 / 三端 `v4.1.148` 360/360 / 24 家厂商 181 轮 / **24 MCP Tools + 4 Resources + 6 Prompts（Dual-MCP 共 27 工具）** / 5 引擎形式化验证：Lean 4 · 23 定理 0 `sorry`、Z3 · 9 证明、Hypothesis · 21 套件 / 5 块真实 MIT 多层板压测）请以 [`README.md`](../README.md) 与 [`docs/JUDGES_GUIDE.md`](./JUDGES_GUIDE.md) 为准。

> **必填赛事话题**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **成片文件**：[demo/eda-bench-demo.mp4](../demo/eda-bench-demo.mp4)（`1920×1080`, `30 fps`, H.264/AAC, `3m 07s`, `6.84 MB`）  
> **配套字幕**：[demo/eda-bench-demo.srt](../demo/eda-bench-demo.srt)（含内嵌 `mov_text` 轨道 + 独立 UTF-8 SRT，可直接导入 B 站/小红书/抖音）  
> **一键实机复现脚本**：`node scripts/run-demo-showcase.mjs`（视频中所有 CLI 终端输出、体检证书、回归报告与线上门户画面均为 100% 实机产物，零预设/零造假）

---

<!-- HISTORICAL_BASELINE_START -->
> **已录制 `v0.8` 历史基线快照（`2026-12-25`）**：5 板 × 26 题 / 三端 156/156 Oracle / 13 家厂商 105 轮 / 8 工具 MCP / `lceda-pro v4.1.128`。

## 一、视频分镜与时间轴（共 8 幕 · 03:07）

| 时间轴 | 幕次与主题 | 画面来源（全部实机产物） | 核心验证点 |
|---|---|---|---|
| `00:00 – 00:21` | **开场与定位** | 标题总览卡片 | 5 板 × 26 题（T1–T9）、3 OS × 156/156 Oracle、13 家厂商 105 轮、0 运行时依赖 |
| `00:21 – 00:42` | **真实 CLI 桥接与 15 秒极速体验** | `node dist/cli.js doctor` + `quickstart` 实机输出 | `lceda-pro v4.1.128 HALF_OFFLINE` 免登录连接、`PASS 100`、`49.2×32.74mm` DFM、0 泄漏会话 |
| `00:42 – 01:05` | **便携 HTML 体检证书** | 实机生成的 `audit-certificate.html` | 无需写任务规约，L1–L5 结果 + RS-274X/Excellon/PnP + 2000px 原理图快照 + SHA-256 链 |
| `01:05 – 01:36` | **三类真实异常精准拦截** | `T4` / `T6` / `T8` 实机 `verify-oracle` + `edd-eval` | L1 损坏源码安全短路（L4=`INCONCLUSIVE`）、PI 电源轨缩颈 `0.152mm < 0.4mm`、MNA 物理仿真 `52mA` LED 过流 |
| `01:36 – 01:59` | **PR 回归门禁 + 防误改账本 + 原子回滚** | 实机 `diff-report.html` + `decision check` + `repair-loop` | `REGRESSION 100→75`、`memfw` 原话溯源拦截 `R1=100k`、`Conductor` 45→46 回退自动回滚并收敛 100 |
| `01:59 – 02:27` | **线上门户：13 厂商 / 105 轮工作台** | 线上 `index.html` + `T6` Evidence Drawer | 105/105 SHA-256 验签、`managed` 降本 44%–81%、8 家 Agent `T6`–`T9` 50%–100% 真分化 |
| `02:27 – 02:53` | **26 题基准目录 & 三端 156/156 校准台** | 线上 `tasks.html` + `calibration.html` | macOS / Ubuntu / Windows 11 三端 156/156 `0% FPR/FNR` + 8 工具 MCP / Action 命令台 |
| `02:53 – 03:07` | **开源复现收尾** | 复现命令与项目地址卡 | 3 行命令 15 秒本地复现 + `#嘉立创EDA AI生态热身赛` |

---

## 二、上传 B 站 / 小红书 / 抖音可直接复制的标题与简介

**推荐标题**：
> 【嘉立创EDA AI生态热身赛】EDA-Bench：面向嘉立创专业版的硬件 AI 五层四态裁判台（三端156轮0误报 + 13家大模型105轮实测）

**推荐简介（原样保留官方必填话题）**：
```text
#嘉立创EDA AI生态热身赛 工具生态赛道参赛作品 —— EDA-Bench

开源仓库：https://github.com/LeoLin990405/lceda-eda-bench
在线三页证据门户：https://leolin990405.github.io/lceda-eda-bench/

核心能力（全部基于嘉立创 EDA 专业版 v4.1.128 原生 CLI 与 .eprj3 工程，零运行时外部依赖）：
1. 五层四态确定性裁判（PASS / FAIL / INCONCLUSIVE / ERROR）：覆盖 L1 格式合宪、L2 多页布局、L3 原理图+PCB DRC/飞线、L4 跨页网表/BOM/封装同步 + RS-274X/Excellon/UTF-16LE PnP 深度 DFM + .epcb2 线宽/去耦距离 SI-PI + 零依赖 MNA/SPICE 物理仿真、L5 SHA-256 防篡改证据链；
2. 5 块真实立创在售板卡 × 26 道分级任务（T1–T9），macOS / Ubuntu / Windows 11 三端实机 156/156 Oracle 校准 0% 误报 / 0% 漏报 / 0 泄漏会话；
3. 13 家全球独立模型厂商（14 组模型）+ 官方 easyeda-cli Skill 共 105 轮真机实测，T5 长程消融降本 44%–81%，T6–T9 硬核题 8 家 Agent 拉开 50%–100% 差距；
4. 融合 memfw 原话溯源防误改账本、Conductor Diff-Gate 原子回滚闭环、8 工具零依赖 MCP Server、GitHub Action 与 15 秒 quickstart。

本地一键复现：
git clone https://github.com/LeoLin990405/lceda-eda-bench.git && cd lceda-eda-bench
npm install && npm run build
node dist/cli.js quickstart
```
<!-- HISTORICAL_BASELINE_END -->
