# 嘉立创EDA专业版官方原生扩展（`.eext` Companion Extension）

> `#嘉立创EDA AI生态热身赛`

`lceda-eda-bench-companion` 是严格遵循官方 `easyeda/easyeda-api-sdk` 与嘉立创 EDA 专业版 `V4.1.148+` 规范构建的原生桌面伴生扩展（`.eext`），让工程师无需切出嘉立创 EDA 客户端即可打开内嵌验收面板、挂载 `Cmd+S` 实时五层体检并核验 `memfw` SHA-256 决策防误改锁。

## 1. 扩展架构与官方 API 对齐

| 文件 | 规范对齐点 | 职责 |
|---|---|---|
| `extension.json` | 32 位小写十六进制 `uuid`（`edab34c401a84f0e9b2d71c6f5e8a901`）、`entry: "./dist/index"`、`engines.eda: ">=3.2.0"`（兼容 `v3.2+` 与 `v4.1.148+`） | 在 `home` / `sch` / `pcb` 三套工作台顶部菜单注册「EDA-Bench 裁判台」6 项动作 |
| `dist/index.js` | 官方 browser IIFE 全局名 `edaEsbuildExportName` | 调用 `eda.sys_IFrame.openIFrame`、`eda.sys_Message.showToastMessage`、`eda.sys_PanelControl`、`eda.sys_ClientUrl.request`、`eda.sys_Dialog`、`eda.dmt_Project` |
| `iframe/index.html` | `eda.sys_IFrame.openIFrame('/iframe/index.html', ...)` | 内嵌式硬件实验室验收面板，显示当前工程、Studio 连接态、决策锁与实时日志 |
| `images/logo.png` | 64×64 RGBA PNG | 绿油阻焊 + 铜色过孔焊盘图标 |
| `locales/{zh-Hans,en}.json` | 官方多语言表 | 中英双语菜单本地化 |

## 2. 一键构建、安装与验证

> **真机实测注意事项（`V4.1.148.7025a4ca`）**：若本机嘉立创 EDA 客户端处于半离线未登录态（`lceda-pro auth status` 返回 `logged_out`），客户端对任何本地 `.eext`（含官方 `eext-qrcode-generator`）执行 `lceda-pro extension install --path` 都会返回 `value: false`。`eda-bench extension install` 会诚实检测登录态并输出精确的手动导入路径；登录客户端后再次运行即可全自动安装并验活。

### 方式 A：CLI 一键打包并安装到本机嘉立创 EDA 专业版（推荐）

```bash
# 仅打包并做 ZIP + node:vm 导出校验 + SHA-256 报告
node dist/cli.js extension build --out runs/extension

# 打包 + 通过 lceda-pro extension install 安装到本机客户端 + 开启外部交互权限 + 实机调用 getCompanionStatus 验活
node dist/cli.js extension install --studio-url http://127.0.0.1:4173 --out runs/extension

# 干净卸载
node dist/cli.js extension uninstall
```

### 方式 B：在 EDA-Bench Studio 一键下载 `.eext`

启动 `node dist/cli.js studio` 后，进入「基准评测 · 校准与 MCP 生态接入」点击 **下载嘉立创原生扩展 (.eext)**（或访问 `GET /api/extension/download`），在嘉立创 EDA 专业版「设置 → 扩展管理器 → 导入本地扩展」导入并勾选「允许外部交互」。

### 方式 C：通过 MCP Tool #15 (`eda_manage_extension`)

任何接入 `eda-bench` MCP 的 AI Agent 可直接调用 `eda_manage_extension({ action: "build" | "install" | "uninstall" })`。

## 3. CORS 与安全边界

- 嘉立创 EDA 官方 `eda.sys_ClientUrl.request` 要求目标服务端开启 CORS；`EDA-Bench Studio` 已在 `/api/*` 路由默认响应 `Access-Control-Allow-Origin: *` 与 `OPTIONS 204` 预检，且 Studio 默认仅监听 `127.0.0.1` 回环地址。
- `extension install / uninstall` 全程使用独立无头裸会话并在 `finally` 中 `session close --destroy`，**绝不触碰或关闭用户自己打开的原理图/PCB 桌面窗口**。
