# Real-World Industrial OSHW Engineering Stress Benchmark

> `#嘉立创EDA AI生态热身赛` · 工具生态赛道 · **EDA-Bench v1.0** 真实开源硬件极端工程压测与内核加固报告

为了验证 **EDA-Bench** 在**非人工合成（non-synthetic）**的真实复杂工业级硬件工程上的极限鲁棒性，本轮压测直接拉取了 GitHub 上 3 个高星/高复杂度 MIT 开源硬件仓库中的 **5 块真实 KiCad 多层电路板**（涵盖 **6 层 30×30mm 3D dToF LiDAR + 6 轴 IMU 五页层次原理图** 与 **4 层 24-bit 8 通道 ADS1299 脑电采集扩展板**），经由嘉立创官方转换器 [`easyeda/kicad-to-easyeda-eprj3`](https://github.com/easyeda/kicad-to-easyeda-eprj3) 转为 `.eprj3` 后，直接投入真实无头 **`JLCEDA Pro v4.1.148.7025a4ca`** 运行完整五层（`L1 → L2 → L3 → L4 → L5`）确定性工程审计。

压测并非「展示漂亮假分数」，而是**主动暴露并根治了 3 类真实世界才触发的隐蔽边界缺陷（`BUG-RW-01` ~ `BUG-RW-03`）**，将 5 块真实板卡的 L1 格式校验报错从 **`1,104 → 0`（通过率 `0% → 100%`）**，并将真实 6 层板上的 L4 解析崩溃率从 **`20% → 0%`**。

---

## 1. 真实开源硬件压测语料库（MIT License）

| 真实工程 | 上游开源仓库（MIT） | 物理规格与复杂度 | 原始转换 L1 报错 | 旧版 v0.12 残余报错 | **加固后 L1 报错** | 五层审计结果（`JLCEDA Pro v4.1.148`） | 耗时 |
|---|---|---|---:|---:|---:|---|---:|
| **`USB_LiDAR_VL53L9`** | [`RemiFM/USB-LiDAR-VL53L9`](https://github.com/RemiFM/USB-LiDAR-VL53L9) | **6 层** · 30×30mm · **5 页原理图** · 79 器件 · 46 网络 · 765 走线 · 175 过孔 · 415 铺铜 · 187 钻孔 · 652 KB Gerber | `690` | `127` | **`0`** | `L1/L2/L5 PASS`，`L3` 捕获 2248 PCB DRC + 4 飞线，`L4` 捕获 1 孤立封装 + 电源线宽告警（0 崩溃） | 21.7s |
| **`NeuroDAQ_ADS1299_Shield`** | [`carlos-lorenzo/neurodaq-hardware`](https://github.com/carlos-lorenzo/neurodaq-hardware) | **4 层** · 45×42mm · 58 器件 · 48 网络 · 412 走线 · 64 过孔 · 118 钻孔 · 181.8 KB Gerber · 58 贴片坐标 | `299` | `51` | **`0`** | **`L1/L2/L4/L5 全部 PASS`**，`L3` 捕获 4 处 PCB DRC，`L4` 捕获 `PCB_PI_NARROW_POWER_RAIL (0.15mm)` | 12.3s |
| **`Kraken_ESP32_Main`** | [`Lab217MX/Kraken-Kit`](https://github.com/Lab217MX/Kraken-Kit) | **2 层** · 57.0×64.0mm · 10 器件 · 40 网络 · 130 走线 · 80 钻孔 · 432.9 KB Gerber | `65` | `6` | **`0`** | `L1/L5 PASS`，真实检出 9 处原理图重叠、280 PCB DRC、1 缺失封装与电源线宽告警 | 13.4s |
| **`Kraken_W5500_Ethernet`** | [`Lab217MX/Kraken-Kit`](https://github.com/Lab217MX/Kraken-Kit) | **2 层** · 46.0×35.9mm · 4 器件 · 12 网络 · 41 走线 · 33 钻孔 · 127.1 KB Gerber | `25` | `2` | **`0`** | `L1/L5 PASS`，真实检出 3 处原理图重叠、97 PCB DRC、1 缺失封装与电源线宽告警 | 12.2s |
| **`Kraken_PN532_NFC`** | [`Lab217MX/Kraken-Kit`](https://github.com/Lab217MX/Kraken-Kit) | **2 层** · 74.0×43.9mm · 4 器件 · 10 网络 · 21 走线 · 24 钻孔 · 153.4 KB Gerber | `25` | `2` | **`0`** | `L1/L5 PASS`，真实检出 3 处原理图重叠、54 PCB DRC、1 缺失封装与电源线宽告警 | 12.0s |
| **合计（5 块真实工程）** | **3 个独立 MIT 开源项目** | **2L / 4L / 6L · 1~5 页 · 155 器件 · 1,369 走线 · 442 钻孔 · 1.55 MB Gerber** | **`1,104`** | **`188`** | **`0`（-100%）** | **5/5 完成完整 L1–L5 审计与 SHA-256 账本校验，`0` 基础设施崩溃** | 平均 14.3s |

完整机器可读遥测数据见 [`reports/real-world-stress.json`](../reports/real-world-stress.json)。

---

## 2. 真实工程暴露并根治的 3 类深水区缺陷

### `BUG-RW-01`：嘉立创 Pick&Place / BOM TSV 中未转义英寸双引号导致 L4 解析崩溃

- **触发工程**：`USB_LiDAR_VL53L9`（第 38 行器件 `J4` 的 Comment 为 `0.05" HEADER`）。
- **真实根因**：`JLCEDA Pro v4.1.148` 导出的 UTF-16LE/UTF-8 TSV 坐标文件会对单元格外包 `"..."`，但**不会对字段内部自带的英寸符号 `"` 做 RFC-4180 双写转义**，输出原始文本为 `"0.05" HEADER"`。`csv-parse` 遇到内部未转义引号抛出 `Invalid Closing Quote at line 38`，导致 `L4_TOPOLOGY_BOM` 整体落入 `ERROR (0分)`。
- **工程修复**：在纯函数解析器 [`src/core/dfm-parser.ts`](../src/core/dfm-parser.ts) 与 [`src/core/netlist-parser.ts`](../src/core/netlist-parser.ts) 中保留 RFC-4180 `csv-parse` 主路径，当遇到未转义引号异常时自动降级为确定性分隔符切分 + 外层配对引号剥离，**零外部新增依赖**，实测 `USB_LiDAR_VL53L9` 完整解析全部 80 行坐标与 79 器件且 `0 ERROR`。

### `BUG-RW-02`：官方 KiCad 转换器在 `.epcb2` 中遗留的 3 类 Schema 漂移（`v4.1.148` 实测查证）

通过 `lceda-pro doc format --class-name ...` 逐项核对嘉立创官方最新 Schema 后确认：

1. **`CANVAS.layerBrightness` 类型错配（99 处）**：上游转换器写入数值 `0.5`，而官方枚举 `ELayerBrightness` 严格要求 `"NORMAL" | "INACTIVE_GRAY" | "INACTIVE_HIDDEN"`。
2. **`ARC.arcType` 缺失（12 处）**：`TPcbArc` 两点+角度弧必须显式携带 `"arcType": "DOT"`。
3. **PCB `DIMENSION` 畸形占位记录（32 处）**：`LENGTH-CONSTRAINT` 尺寸桩缺少合法单位/标注格式字段。

- **工程修复**：升级纯函数 [`normalizeConvertedEpcb2()`](../src/core/kicad-bridge.ts)，将上述 3 类 Schema 漂移自动补齐/清理，不改动任何电气网络、焊盘坐标或铜皮拓扑。

### `BUG-RW-03`：多页原理图 `.esch2` 中的孤立 `LINE_GROUP_DANGLING` 与零面积 `RECT`

- **触发工程**：`USB_LiDAR_VL53L9`（5 页）与 `NeuroDAQ_ADS1299_Shield` 共 44 条原理图连线 `LINE` 引用了未声明的 `lineGroup`，另有 1 处 `dotX1===dotX2 && dotY1===dotY2` 的退化矩形。若不修复，`JLCEDA Pro` 会直接拒绝校验或静默丢弃连线。
- **工程修复**：新增纯函数 [`normalizeConvertedEsch2()`](../src/core/kicad-bridge.ts) 并在 [`src/runners/kicad-importer.ts`](../src/runners/kicad-importer.ts) 接入：在同一嵌入式 `SCH_PAGE` 文档内为缺失的 `lineGroup` 自动合成标准 `{"type":"WIRE","ticket":0,"id":"<gid>"}` 父记录，并剔除零面积退化图形。5 块真实工程 L1 报错合计从 **`1,104 → 0`**。

---

## 3. 同步落地的硬核工程健康度与综合门禁升级

除真实工程兼容性修复外，本轮同步强化了任务无关（task-agnostic）的纯物理/供应链审查引擎（均严格遵守 `INV-SDD-1` 纯内核零 I/O 约束与 `<= 420 LOC`）：

1. **同 LCSC 料号参数冲突检测（`sameLcscConflicts`）**：在 [`src/core/audit-health.ts`](../src/core/audit-health.ts) 中自动识别不同器件误用同一立创商城料号但标称值/封装相互矛盾的 BOM 致命错误（例如 `R1=100kΩ` 与 `R2=4.7kΩ` 同写 `C23162`）。
2. **自动 400kHz I2C 上拉 RC 上升时间物理估算（`i2cPullupFindings`）**：无需人工编写断言，自动扫描连接至 `SDA/SCL` 与电源轨之间的上拉电阻，按默认典型总线电容 $C_{\text{bus}} = 50\text{ pF}$ 估算 $t_r \approx 0.8473 \cdot R \cdot C_{\text{bus}}$（10%–90% RC 常数），凡超过 I2C Fast-Mode 300 ns 规范上限即自动标红告警。
3. **IC 电源轨去耦电容审计（`decoupledPowerRails` / `undecoupledIcRails`）**：自动核查每个带 `U*` 集成电路供电轨是否存在跨接电源与 `GND` 的去耦电容。
4. **综合工程门禁耦合评分（`compositeScore`）**：在 [`src/core/bom-reconcile.ts`](../src/core/bom-reconcile.ts) 与 Studio 看板中将结构分与 LCSC 幻觉料号/缺货/封装错配、`memfw` 架构锁违背、PR 回归及 AOI 缺陷耦合扣分，彻底消除「结构 100 分却 `ACTION_REQUIRED`」的误导展示。
5. **回归测试锁定**：[`src/test/real-world-hardening.test.ts`](../src/test/real-world-hardening.test.ts) 固化全部 3 项真实 Bug 与 4 项工程健康度单测，单测套件扩展至 **110/110 全绿**。

---

## 4. 一键复现命令

```bash
# 1. 拉取官方 KiCad -> eprj3 转换器与任一真实 MIT 开源硬件仓库
git clone --depth 1 https://github.com/easyeda/kicad-to-easyeda-eprj3 /tmp/kicad-to-easyeda-eprj3
git clone --depth 1 https://github.com/RemiFM/USB-LiDAR-VL53L9 /tmp/USB-LiDAR-VL53L9

# 2. 使用 EDA-Bench 自动规范化并运行真实 JLCEDA Pro v4.1.148 五层全量工程审计
node dist/cli.js import-kicad \
  --kicad /tmp/USB-LiDAR-VL53L9/pcb \
  --converter /tmp/kicad-to-easyeda-eprj3/scripts/convert-kicad.js \
  --project-name USB_LiDAR_VL53L9 \
  --audit \
  --out /tmp/usb-lidar-audit
```
