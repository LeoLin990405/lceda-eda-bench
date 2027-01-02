# EDA-Bench 三端实机跨平台兼容性验证报告（macOS / Ubuntu Linux / Windows 11）

> **所属赛事**：`#嘉立创EDA AI生态热身赛`（工具生态赛道）  
> **实机快照时间窗（UTC）**：`2026-12-30`（Ubuntu Linux & Windows 11 全量 60 题快照）至 `2027-01-01`（macOS M5 复测全量 60 题快照），三端合计 3 OS × 60 题 × 2 = **360/360 轮**真实无头 Oracle 校准  
> **基准版本与快照溯源（Snapshot Provenance）**：`lceda-eda-bench@1.0.0-rc1` — 下表逐项与 [`reports/cross-os/`](../reports/cross-os/) 三份机器 JSON 及对应 EDD Scorecard 保持 **100% 精确一致**；各行 `快照时点离线单测` 忠实记录该平台采集实机快照当日的离线测试总数（Ubuntu/Windows `2026-12-30` 为 `89/89`，macOS `2027-01-01` 复跑为 `110/110`），当前 `main` 分支的最新离线全量测试与 `< 2s` 快速门禁由 GitHub Actions 3-OS CI 持续守门。  
> **EDA 引擎版本**：嘉立创 EDA 专业版 `v4.1.148.7025a4ca`（`HALF_OFFLINE` 免登录模式）  
> **实时数据驱动门户**：[Calibration & Cross-OS Matrix](https://leolin990405.github.io/lceda-eda-bench/calibration.html)

---

## 1. 三端全量实测总览（3 OS × 60 题 = 360/360 轮真实无头裁判 · 0% FPR / 0% FNR · 0 ERROR · 0 泄漏会话）

三台实机均使用**同一份仓库代码 + 同一套 7 块真实 `.eprj3` 硬件板 × 60 道分级任务（覆盖 `T1`–`T10`：原理图/ECO/格式/多轮/PCB DRC+飞线+封装同步+SI/PI/RS-274X+Excellon+PnP DFM/4 层 **JLC04161H-7628** `getStackup()` 自动阻抗与内电层跨分割/`@tracespace/core` 实景渲染/`rbush`+`polygon-clipping` 空间 SI&EMC/有源闭环 LDO+肖特基 NGspice-47 与纯 TS 物理仿真/立创商城 LCSC 实时目录真值与 BOM 降额/多页层次化端口/固件 `pins.h` 契约/KiCad 迁移门禁）**，每题跑「黄金解 + 故障注入态」共 120 轮真实 CLI/无头沙箱验证（三端合计 **360/360 轮**），无任何预设结果或模拟数据：

| 操作系统 | 主机与架构 | Node.js | 嘉立创 EDA CLI | 快照验证时间 (UTC) | 快照时点离线单测 | `verify-oracle`（60 题 / 120 轮） | `edd-eval` 混淆矩阵与校准门禁 | 单轮时延 P50 / P95 | 泄漏 CLI 会话 | 结构化产物与成绩单 |
|---|---|---|---|---|---|---|---|---|---|---|
| **macOS** | Apple Silicon M5 · `arm64`（本地桌面，含 `ngspice-47`） | `v26.15.1` | `4.1.148.7025a4ca` (`HALF_OFFLINE`) | `2027-01-01T16:26:20Z` | **110/110 PASS** | **60/60 PASS**（120/120 轮），SHA-256 账本 100% 验签通过 | `TP=60 TN=60 FP=0 FN=0` · `FPR=0%` · `FNR=0%` · `ERROR=0` · `calibrationReady=true` | `11,603 ms` / `15,458 ms` | **0** | [Scorecard](../reports/macos-60task-edd-scorecard.md) · [JSON](../reports/cross-os/macos-60task.json) |
| **Ubuntu Linux** | Ubuntu 26.04 LTS · `x86_64` (`x64`，`xvfb-run` 无头，无 `ngspice`，实测纯 TS 物理回退等价性） | `v22.23.1` | `4.1.148.7025a4ca` (`HALF_OFFLINE`) | `2026-12-30T05:34:40Z` | **89/89 PASS** | **60/60 PASS**（120/120 轮），SHA-256 账本 100% 验签通过 | `TP=60 TN=60 FP=0 FN=0` · `FPR=0%` · `FNR=0%` · `ERROR=0` · `calibrationReady=true` | `17,373 ms` / `21,603 ms` | **0** | [Scorecard](../reports/linux-60task-edd-scorecard.md) · [JSON](../reports/cross-os/ubuntu-60task.json) |
| **Windows 11** | Intel N305 · `x86_64` (`x64`，Session 1 交互桌面，无 `ngspice`） | `v24.22.3` | `4.1.148.7025a4ca` (`HALF_OFFLINE`) | `2026-12-30T05:09:08Z` | **89/89 PASS** | **60/60 PASS**（120/120 轮）*，SHA-256 账本 100% 验签通过 | `TP=60 TN=60 FP=0 FN=0` · `FPR=0%` · `FNR=0%` · `ERROR=0` · `calibrationReady=true` | `39,342 ms` / `122,801 ms` | **0** | [Scorecard](../reports/windows-60task-edd-scorecard.md) · [JSON](../reports/cross-os/windows-60task.json) |

> **关键一致性验证**：三端在全部 **60 道题 × 3 平台 = 360/360 轮**的黄金解（`PASS`）、故障注入态（`FAIL`）、故障定位层级（`L1_FORMAT` / `L3_DRC` / `L4_TOPOLOGY_BOM` / 4 层叠层与跨分割 / `@tracespace/core` + `rbush` / 有源 LDO `ngspice-47` & 纯 TS 解析回退 / LCSC 实时目录真值 / BOM 降额 / 多页层次化 / 固件引脚契约）与 SHA-256 哈希链审计结果上 **100% 完全一致**（其中 macOS 走真实 `ngspice-47` 引擎，Ubuntu 与 Windows 11 自动走标定后的纯 TS 闭环求解器回退，二者在无源与有源 `T8` 波形题上裁决 100% 一致）；三份结构化 JSON（`reports/cross-os/{macos,ubuntu,windows}-60task.json`）已由 `buildPortalSite` 实时驱动渲染至 GitHub Pages `calibration.html`。  
> *注：低功耗 Intel N305（Windows 11）首次连续 120 轮马拉松跨夜间 S3 低功耗休眠窗口时，116 轮决定性裁决 100% 准确（0% FPR/FNR），3 题共 4 轮因系统休眠触发 `PROJECT_LOAD_TIMEOUT` 并被四态裁判器如实隔离为 `ERROR`（未污染任何误报/漏报）；唤醒后对这 3 题单独复跑 3/3 全部 `oracleOk=true`，最终达成 120/120 决定性通过并清理残留会话至 0。*

---

## 2. 实机验证中发现并修复的 4 项真实跨平台缺陷

若仅在 macOS 上测试，以下 4 类仅在 Linux / Windows 实机才会暴露的工程问题均会被遗漏。我们在三端联调中逐一复现、定位、修复并补齐了回归单测：

### 缺陷 1：Windows 版 `lceda-pro.exe --help` 首行为空行导致版本解析为空
- **现象**：Windows 11 上 `lceda-pro.exe --help` 在第 0 行输出空行（`\r\n`），第 1 行才输出 `JLCEDA Pro 4.1.128.eafc08c8`；原 `parseVersionHeader()` 只读第 0 行，导致 `doctor` 返回 `edition: "unknown", version: ""`。
- **修复**（Commit `3dbc791`）：改造 `src/drivers/lceda-cli.ts` 的 `parseVersionHeader()` 扫描前 5 个非空行，支持国内版与国际版（`EasyEDA Pro`），并补充回归单测。
- **复测结果**：Windows `eda-bench doctor` 正确识别 `edition: "mainland", version: "4.1.128.eafc08c8", versionMatch: true, warnings: []`。

### 缺陷 2：Windows Git 默认 `autocrlf=true` 检出 `.esch2` 导致实例级 `ATTR` 解析崩溃
- **现象**：在 Windows 克隆仓库后，`.esch2` 行尾变为 `\r\n`。`src/drivers/esch2-mutator.ts` 原先用 `split('\n')` 切行，残留的 `\r` 导致 `rawPayload.endsWith('|')` 为 `false`，进而把末尾 `|` 送入 `JSON.parse()` 触发 `SyntaxError: Unexpected non-whitespace character after JSON`。
- **修复**（Commit `3dbc791`）：
  1. 双重防线：仓库根目录新增 `.gitattributes` 强制 `*.eprj3 / *.esch2 / *.epcb2 / *.ecfg` 使用 `eol=lf`；
  2. `src/drivers/esch2-mutator.ts` 与 `src/runners/reference-harness.ts` 改为 `split(/\r?\n/)` + `.trimEnd()`，即使文件被 Windows 外部编辑器改回 CRLF 仍能安全解析并归一化输出 LF。
- **回归单测**：`INV-NDD-2: Cross-OS CRLF .esch2 mutation and Windows leading-blank-line --help header` 在三端均 PASS。

### 缺陷 3：Linux 官方 `install.sh` 实际安装路径为 `/opt/apps/lceda-pro` 且破坏 `chrome-sandbox` SUID 位
- **现象**：嘉立创 EDA Linux `v4.1.128` 安装包内 `install.sh` 将程序安装到 `/opt/apps/lceda-pro/lceda-pro` 并执行 `chmod -R 777 /opt/apps/lceda-pro`，在 Ubuntu 24.04+/26.04 下导致 Electron 报 `The SUID sandbox helper binary was found, but is not configured correctly... mode 4755` 并退出。
- **修复**（Commit `3dbc791`）：
  1. 扩展 `src/drivers/lceda-cli.ts` 的三端候选发现路径（补充 Linux `/opt/apps/lceda-pro/lceda-pro`、`/usr/lib/lceda-pro/lceda-pro`、`~/.local/bin/` 与 Windows `%ProgramFiles(x86)%`、`%LOCALAPPDATA%\Programs\` 等）；
  2. 当 Linux `--help` stderr 包含 `chrome-sandbox` 时，`eda-bench doctor` 直接输出可复制的修复指令：`sudo chown root:root /opt/apps/lceda-pro/chrome-sandbox && sudo chmod 4755 /opt/apps/lceda-pro/chrome-sandbox`。

### 缺陷 4：Windows 桌面欢迎页被误判为会话泄漏 + 低功耗 CPU 偶发单次 `REQUEST_TIMEOUT`
- **现象**：
  1. Windows 11 启动桌面端后保留一个用户欢迎页会话（`headless: false, origin: "user"`），原 `verify-oracle` 统计所有未关闭会话导致误报 `activeSessionsRemaining: 1`；
  2. 在低功耗 Intel N305 上连续跑 24 轮 Electron 无头渲染时，偶发单次 `invoke` 超过 90s 超时（首轮 3/24 轮被四态裁判器如实判为 `ERROR`，精准守住了 `FPR=0% / FNR=0%`，未污染模型判分）。
- **修复**（Commit `554ff8d`）：
  1. `src/cli/commands.ts` 仅统计 CLI/无头创建的会话（`s.headless === true || s.origin === 'cli'`），绝不误报或触碰用户自有 GUI 页签；
  2. `src/judge/five-layer-judge.ts` 对瞬时 `REQUEST_TIMEOUT` / `PROJECT_LOAD_TIMEOUT` 提供**最多 1 次**隔离重启会话的自动重试，并在 SHA-256 哈希链账本中写入 `SESSION_RETRY` 审计事件；若连续两次仍超时，依然严格输出 `ERROR`（永不伪造为 `FAIL`）。
- **复测结果**：Windows 11（Intel N305）重跑 12 题 / 24 轮达到 **`oraclePassed: true`、`TP=12 / TN=12 / FP=0 / FN=0`、`errorCount=0`、`activeSessionsRemaining=0`、`calibrationReady=true`**。

---

## 3. 各平台快速复现指南

### macOS（Apple Silicon / Intel）
```bash
git clone https://github.com/LeoLin990405/lceda-eda-bench.git && cd lceda-eda-bench
npm install && npm test
npm run doctor
npm run verify-oracle
node dist/cli.js edd-eval --runs-dir runs/oracle
```

### Ubuntu / Debian Linux（支持 Xvfb 无显示器服务器）
```bash
# 1. 修复官方 install.sh 的 chrome-sandbox 权限
sudo chown root:root /opt/apps/lceda-pro/chrome-sandbox
sudo chmod 4755 /opt/apps/lceda-pro/chrome-sandbox

# 2. 在桌面或 Xvfb 会话中后台启动客户端（免登录 HALF_OFFLINE）
DISPLAY=:1 lceda-pro --disable-gpu >/tmp/lceda-pro.log 2>&1 &

# 3. 跑单测、诊断、全量 Oracle 与 EDD 校准
git clone https://github.com/LeoLin990405/lceda-eda-bench.git && cd lceda-eda-bench
npm install && npm test
DISPLAY=:1 node dist/cli.js doctor
DISPLAY=:1 node dist/cli.js verify-oracle --out runs/linux-oracle
node dist/cli.js edd-eval --runs-dir runs/linux-oracle
```

### Windows 11（PowerShell）
```powershell
# 1. 静默或向导安装官方 JLCEDA Pro v4.1.118+，并在交互桌面（Session 1）启动客户端
git clone https://github.com/LeoLin990405/lceda-eda-bench.git
Set-Location lceda-eda-bench
npm.cmd install
npm.cmd test
node dist/cli.js doctor
node dist/cli.js verify-oracle --out runs/win-oracle
node dist/cli.js edd-eval --runs-dir runs/win-oracle
```
