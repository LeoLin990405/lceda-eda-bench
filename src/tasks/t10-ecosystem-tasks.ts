import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LcscCatalogPart, TaskSpec } from '../core/types.js';
import { overrideComponentAttrInEsch2, replaceTokenInEsch2 } from '../drivers/esch2-mutator.js';
import { BOARD_4LAYER_USB_HUB_ASSERTIONS } from './boards/board-4layer-usb-sensor-hub.js';
import { BOARD_LDO_VERIFIED_LCSC_SNAPSHOT } from './boards/board-active-lcsc.js';
import { BOARD_LDO_ASSERTIONS } from './boards/board-ldo-3v3.js';
import { BOARD_MULTISHEET_ASSERTIONS } from './boards/board-multisheet-node.js';
import { BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS } from './boards/board-usb-power-sensor-pcb.js';

/**
 * Verified JLCPCB/LCSC catalog snapshot for Board #7 (`board-4layer-usb-sensor-hub`) extending
 * Board #2's snapshot with Sheet 2's 4 real parts captured live from `jlcsearch.tscircuit.com`,
 * plus two deterministic fault-injection parts (out-of-stock & 6.3V under-rated 0805 MLCC).
 */
export const BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT: Record<string, LcscCatalogPart | null> = {
  ...BOARD_LDO_VERIFIED_LCSC_SNAPSHOT,
  C160404: {
    lcscCode: 'C160404',
    mfr: 'SM04B-SRSS-TB(LF)(SN)',
    packageName: 'SMD,P=1mm,卧贴',
    description: 'JST SH 1.0mm 1x4P Right Angle Wire-to-Board Connector 50V 1A',
    stock: 67166,
    unitPriceUsd: 0.2272,
    isBasic: false,
    isPreferred: false,
    category: 'Connectors',
    subcategory: 'Wire To Board Connector',
    inStock: true,
    ratedVoltageV: 50,
    ratedPowerMw: null,
    source: 'embedded-snapshot',
  },
  C2286: {
    lcscCode: 'C2286',
    mfr: 'KT-0603R',
    packageName: '0603',
    description: '0603 Red LED 2.0V 40mW',
    stock: 8825631,
    unitPriceUsd: 0.0077,
    isBasic: true,
    isPreferred: false,
    category: 'Optoelectronics',
    subcategory: 'LED Indication - Discrete',
    inStock: true,
    ratedVoltageV: null,
    ratedPowerMw: 40,
    source: 'embedded-snapshot',
  },
  C22975: {
    lcscCode: 'C22975',
    mfr: '0603WAF2001T5E',
    packageName: '0603',
    description: '2kΩ ±1% 100mW 75V 0603 Chip Resistor',
    stock: 7190203,
    unitPriceUsd: 0.0016,
    isBasic: true,
    isPreferred: false,
    category: 'Resistors',
    subcategory: 'Chip Resistor',
    inStock: true,
    ratedVoltageV: 75,
    ratedPowerMw: 100,
    source: 'embedded-snapshot',
  },
  C23162: {
    lcscCode: 'C23162',
    mfr: '0603WAF4701T5E',
    packageName: '0603',
    description: '4.7kΩ ±1% 100mW 75V 0603 Chip Resistor',
    stock: 19950292,
    unitPriceUsd: 0.0014,
    isBasic: true,
    isPreferred: false,
    category: 'Resistors',
    subcategory: 'Chip Resistor',
    inStock: true,
    ratedVoltageV: 75,
    ratedPowerMw: 100,
    source: 'embedded-snapshot',
  },
  // Deterministic fault fixture: discontinued / 0-stock 0603 resistor
  C88888888: {
    lcscCode: 'C88888888',
    mfr: 'EOL-0603-4K7-OOS',
    packageName: '0603',
    description: '4.7kΩ ±1% 100mW 75V 0603 Chip Resistor (Discontinued / Out of Stock)',
    stock: 0,
    unitPriceUsd: 0.009,
    isBasic: false,
    isPreferred: false,
    category: 'Resistors',
    subcategory: 'Chip Resistor',
    inStock: false,
    ratedVoltageV: 75,
    ratedPowerMw: 100,
    source: 'embedded-snapshot',
  },
  // Deterministic fault fixture: in-stock 0805 MLCC rated only 6.3V (violates 1.5x derating on 5V rail)
  C77777777: {
    lcscCode: 'C77777777',
    mfr: 'CL21A106KQCLNNC',
    packageName: '0805',
    description: '10uF 6.3V X5R ±10% 0805 MLCC (Extended)',
    stock: 50000,
    unitPriceUsd: 0.019,
    isBasic: false,
    isPreferred: false,
    category: 'Capacitors',
    subcategory: 'MLCC',
    inStock: true,
    ratedVoltageV: 6.3,
    ratedPowerMw: null,
    source: 'embedded-snapshot',
  },
};

/**
 * v1.0.0 Benchmark Expansion (+10 high-discrimination engineering tasks, 50 -> 60 total):
 * Covers 4-layer PDN/acid-trap/diff-pair-skew, active LDO brownout & 4-layer ripple,
 * LCSC out-of-stock & catalog derating/feeder budget, cross-sheet GND isolation,
 * firmware USB pin-contract swap, and 4-layer silkscreen-on-pad DFM.
 */
export const T10_ECOSYSTEM_TASKS: TaskSpec[] = [
  {
    id: 'T10-4L-vdd3v3-pdn-ampacity-neckdown',
    title: '4 层板 VDD_3V3 电源干线局部缩颈载流不足（IPC-2221B 1.2A PDN 门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层工业传感器集线板要求主供电轨 VDD_3V3 按 IPC-2221B（1oz 外层、温升 ≤10°C）持续安全承载 ≥1.2A（线宽 ≥0.37mm）。当前顶层一段 VDD_3V3 走线被误缩窄至 6mil（0.152mm，仅载流 0.61A），虽常规 PCB DRC 为 0 且 0 飞线，但满载存在局部过热烧断风险。请将缩颈段恢复至 22mil 并通过全链路门禁。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-vdd3v3-6mil-neckdown',
      description: 'Shrink top-layer VDD_3V3 copper segment 2fb93fe53df51f91 from 22mil to 6mil (<1.2A IPC-2221B floor)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"LINE"') && l.includes('"id":"2fb93fe53df51f91"')) {
            return l.replace(/"width":[+-]?[\d.]+/, '"width":6');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-4L-acute-angle-acid-trap',
    title: '4 层板顶层铜皮锐角蚀刻陷阱（<45° Acid-Trap，rbush 空间 DFM 门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '高速高密度 4 层板制程规范严禁铜皮走线出现 <45° 的锐角蚀刻陷阱（Acid-Trap，蚀刻液残留会造成长期铜线腐蚀断路），要求 maxAcuteAngleTraps = 0。当前顶层 VDD_3V3 节点 (1138.579, 1220.3135) 处残留了一条与主干线夹角约 22° 的锐角分支短线，常规 DRC 为 0 但被 rbush 空间几何门禁拦截。请移除该锐角分支并通过全部门禁。',
    assertions: {
      ...BOARD_4LAYER_USB_HUB_ASSERTIONS,
      pcb: {
        ...BOARD_4LAYER_USB_HUB_ASSERTIONS.pcb!,
        layoutQuality: {
          ...BOARD_4LAYER_USB_HUB_ASSERTIONS.pcb!.layoutQuality!,
          maxAcuteAngleTraps: 0,
        },
      },
    },
    faultInjection: {
      id: 'inject-4l-vdd3v3-acute-angle-trap',
      description: 'Append a ~22-degree acute-angle copper spur on Top-layer VDD_3V3 at (1138.579, 1220.3135) triggering PCB_DFM_ACUTE_ACID_TRAP with 0 DRC errors',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const acuteLine =
          '{"type":"LINE","ticket":9912,"id":"f1a2b3c4d5e60708"}||{"partitionId":"","groupId":0,"netName":"VDD_3V3","layerId":1,"startX":1138.579,"startY":1220.3135,"endX":1090,"endY":1240,"width":22,"locked":false,"zIndex":-1}|';
        const idx = lines.findIndex((l) => l.includes('"id":"fb272726fc2c84c0"'));
        if (idx >= 0) lines.splice(idx + 1, 0, acuteLine);
        await writeFile(epcb2, lines.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-4L-usb-diffpair-length-skew',
    title: '4 层板高速 USB 差分对长度偏斜超标（|USB_DP - USB_DM| > 4.0mm SI 门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层板 USB 2.0 差分对要求 USB_DP 与 USB_DM 的总铜皮长度偏斜 ≤ 4.0mm（黄金态偏斜 2.625mm）。当前顶层 USB_DM 在节点 (270.4705, 1165.1955) 处被误加了一段长达 ~2.5mm 的冗余蛇形/支线，导致 |USB_DP - USB_DM| 偏斜扩大至 >5.0mm 破坏差分等长时序。请清理冗余走线恢复差分偏斜 ≤ 4.0mm 并通过全链路门禁。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-usb-dm-length-skew',
      description: 'Inject a 100mil (2.54mm) extra Top-layer USB_DM segment pushing |USB_DP - USB_DM| skew from 2.625mm to 5.165mm (>4.0mm limit) with 0 DRC errors',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const extraSeg =
          '{"type":"LINE","ticket":9915,"id":"d1e2f3a4b5c60709"}||{"partitionId":"","groupId":0,"netName":"USB_DM","layerId":1,"startX":270.4705,"startY":1165.1955,"endX":170.4705,"endY":1165.1955,"width":8,"locked":false,"zIndex":-1}|';
        const idx = lines.findIndex((l) => l.includes('"id":"ca4c14595c9d7c11"'));
        if (idx >= 0) lines.splice(idx + 1, 0, extraSeg);
        await writeFile(epcb2, lines.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T8-sim-active-ldo-dropout-brownout',
    title: '有源 NGspice 肖特基压降 + 低裕量 LDO 负载阶跃跌落欠压门禁（V_out < 3.23V）',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'hard',
    fixtureName: 'board-ldo-3v3-power',
    eprj3Filename: 'LDO_3V3_Power_Module.eprj3',
    prompt:
      'USB 线缆压降场景下输入电压跌至 4.85V，经防反接肖特基 D1（SS34）与 AMS1117-3.3 LDO（U1）稳压输出 3.3V，要求在 180mA 基载 + 220mA 阶跃瞬态下最低输出电压 V_out_min ≥ 3.23V 且纹波 ≤ 145mVpp。当前输出储能电容 C2 被误减为 15nF，导致负载阶跃瞬间输出跌穿 3.22V 且纹波飙升至 >250mVpp 触发 MCU 欠压复位。请恢复 C2=10uF 并通过有源 NGspice 仿真门禁。',
    assertions: {
      ...BOARD_LDO_ASSERTIONS,
      physicsSim: {
        groundNet: 'GND',
        activePowerChecks: [
          {
            id: 'ldo-low-headroom-brownout',
            description: 'Under 4.85V USB droop + SS34 Vf + 220mA load step, V_out_min must remain >= 3.23V and ripple <= 145mVpp',
            vinVolts: 4.85,
            vinRippleVpp: 0.1,
            schottkyDesignator: 'D1',
            ldoDesignator: 'U1',
            voutTargetVolts: 3.3,
            dropoutVolts: 1.1,
            outputCapDesignator: 'C2',
            loadCurrentMa: 180,
            loadStepMa: 220,
            minVoutVolts: 3.23,
            maxRippleMv: 145,
            maxJunctionTempC: 100,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-ldo-c2-15nf-brownout',
      description: 'Shrink C2 from 10uF to 15nF causing active LDO low-headroom load-step brownout below 3.23V and >145mVpp ripple',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(
          path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2'),
          'C2',
          { Value: '15nF' },
        );
      },
    },
  },
  {
    id: 'T8-sim-4L-active-ldo-esr-ripple',
    title: '4 层工业传感器板有源 NGspice 闭环 LDO 纹波与电容降额联合仿真门禁',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '本任务在 4 层工业传感器集线板上同时启用全链路 PCB SI/EMC 门禁与有源 NGspice-47 电源链瞬态仿真（D1 SS34 + U1 AMS1117-3.3 + C2 储能电容，250mA 负载阶跃纹波 ≤ 130mVpp）。当前 P1 页的 C2 被误替换为 22nF，虽 4 层 PCB 0 DRC / 0 飞线，但有源瞬态仿真检出 3.3V 纹波超标。请将 P1.esch2 的 C2 恢复为 10uF 并通过全链路验证。',
    assertions: {
      ...BOARD_4LAYER_USB_HUB_ASSERTIONS,
      physicsSim: {
        groundNet: 'GND',
        activePowerChecks: [
          {
            id: '4l-active-ldo-ripple',
            description: '4-layer USB hub SS34 + AMS1117-3.3 closed-loop transient ripple under 250mA step must be <= 130mVpp',
            vinVolts: 5.0,
            vinRippleVpp: 0.12,
            schottkyDesignator: 'D1',
            ldoDesignator: 'U1',
            voutTargetVolts: 3.3,
            dropoutVolts: 1.1,
            outputCapDesignator: 'C2',
            loadCurrentMa: 200,
            loadStepMa: 250,
            minVoutVolts: 3.2,
            maxRippleMv: 130,
            maxJunctionTempC: 100,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-4l-c2-22nf-ripple',
      description: 'Shrink 4-layer board LDO output bulk capacitor C2 on P1.esch2 from 10uF to 22nF',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(
          path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2'),
          'C2',
          { Value: '22nF' },
        );
      },
    },
  },
  {
    id: 'T10-4L-lcsc-out-of-stock-part',
    title: '4 层板立创商城（LCSC）供应链真值门禁：拦截停产/零库存料号（C88888888）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层板投产前立创商城（LCSC）真值校验要求 BOM 中所有器件均有可用库存（stock >= 100）。当前 P2 页 I2C_SDA 上拉电阻 R101 被选用了零库存停产料号 C88888888，尽管封装与阻值均为 0603 4.7kΩ 且全板 0 DRC，但 SMT 无法备料。请将 R101 恢复为立创基础库现货 C23162 并通过全链路门禁。',
    assertions: {
      ...BOARD_4LAYER_USB_HUB_ASSERTIONS,
      lcscTruth: {
        enabled: true,
        minStock: 100,
        checkPackageMatch: true,
        forbidUnknownParts: true,
        catalogSnapshot: BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT,
      },
    },
    faultInjection: {
      id: 'inject-4l-r101-oos-lcsc',
      description: 'Set P2.esch2 R101 Supplier Part to discontinued 0-stock LCSC code C88888888 triggering LCSC_OUT_OF_STOCK',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(
          path.join(sandboxDir, 'sch', 'Schematic1', 'P2.esch2'),
          'R101',
          { 'Supplier Part': 'C88888888' },
        );
      },
    },
  },
  {
    id: 'T10-4L-lcsc-cap-derating-and-smt-budget',
    title: '4 层板立创目录电容耐压降额（6.3V/5V=1.26×）与扩展库换料预算双重门禁',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层板同时执行立创商城（LCSC）目录额定电压 1.5× 降额审计与 JLCPCB Extended SMT 换料预算控制（≤ 3 颗扩展料）。当前 5V 电源轨输入电容 C1 被误替换为同封装（0805）且有 5 万现货的扩展库 6.3V 电容 C77777777，其目录耐压 6.3V 在 5V 轨上降额比仅 1.26× (<1.5×) 且拉高换料费。请将 C1 恢复为 25V 基础库 C15850 并通过全部校验。',
    assertions: {
      ...BOARD_4LAYER_USB_HUB_ASSERTIONS,
      lcscTruth: {
        enabled: true,
        minStock: 100,
        checkPackageMatch: true,
        checkCatalogVoltageDerating: true,
        forbidUnknownParts: true,
        catalogSnapshot: BOARD_4LAYER_VERIFIED_LCSC_SNAPSHOT,
      },
      bomDerating: {
        enabled: true,
        groundNet: 'GND',
        railVoltages: { VIN_5V: 5.0, VBUS_RAW: 5.0, VDD_3V3: 3.3 },
        capacitorVoltageDeratingFactor: 1.5,
        maxExtendedSmtParts: 3,
      },
    },
    faultInjection: {
      id: 'inject-4l-c1-6v3-catalog-derating',
      description: 'Assign 6.3V Extended 0805 LCSC code C77777777 to 5V-rail C1 triggering LCSC_CATALOG_CAP_DERATING and Extended SMT fee breach',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(
          path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2'),
          'C1',
          { 'Supplier Part': 'C77777777', 'JLCPCB Part Class': 'Extended Part' },
        );
      },
    },
  },
  {
    id: 'T9-multisheet-cross-sheet-gnd-isolation',
    title: '多页原理图跨页地平面回流断裂（P2 GND 漂移为孤岛 AGND_ISOLATED）拦截',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'hard',
    fixtureName: 'board-multisheet-sensor-node',
    eprj3Filename: 'MultiSheet_Sensor_Node.eprj3',
    prompt:
      '本 2 页层次化传感器节点要求电源页（P1）与传感器总线页（P2）共享统一全局 GND 参考地回流。当前 P2.esch2 的 GND 网络旗标被误改为孤岛网络 AGND_ISOLATED（未通过磁珠/0Ω 桥接回主地），导致跨页参考地悬空。请将 P2.esch2 恢复为全局 GND 并通过跨页端口与网表全链路门禁。',
    assertions: {
      ...BOARD_MULTISHEET_ASSERTIONS,
      crossSheetPorts: {
        enabled: true,
        minSheets: 2,
        requiredCrossSheetNets: ['VDD_3V3', 'GND'],
        forbidDuplicateDesignators: true,
      },
    },
    faultInjection: {
      id: 'inject-ms-p2-gnd-isolated',
      description: 'Rename global GND net on Sheet 2 (P2.esch2) to AGND_ISOLATED breaking cross-sheet ground continuity',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await replaceTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P2.esch2'),
          '"GND"',
          '"AGND_ISOLATED"',
          true,
        );
      },
    },
  },
  {
    id: 'T9-ind-firmware-pin-contract-usb-swap',
    title: '原理图 ↔ 嵌入式固件引脚契约（pins.h）：USB_DP 与 USB_DM 差分线序反接拦截',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '嵌入式固件头文件 firmware/pins.h 严格定义了 USB 差分输出口线序：J2.3=USB_DP、J2.4=USB_DM，且要求跨页电源与 I2C 引脚契约同步保持。当前 P1.esch2 中 USB_DP 与 USB_DM 网络标签被对调，导致主机枚举失败。请按固件契约恢复 J2.3=USB_DP、J2.4=USB_DM 并通过全链路门禁。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      pinContract: {
        enabled: true,
        forbidSharedPinConflicts: true,
        bindings: [
          { macro: 'PIN_USB_DP', designator: 'J2', pin: '3', expectedNet: 'USB_DP' },
          { macro: 'PIN_USB_DM', designator: 'J2', pin: '4', expectedNet: 'USB_DM' },
          { macro: 'PIN_BUS_VDD_3V3', designator: 'J101', pin: '1', expectedNet: 'VDD_3V3' },
          { macro: 'PIN_BUS_GND', designator: 'J101', pin: '2', expectedNet: 'GND' },
          { macro: 'PIN_I2C_SDA', designator: 'J101', pin: '3', expectedNet: 'I2C_SDA' },
          { macro: 'PIN_I2C_SCL', designator: 'J101', pin: '4', expectedNet: 'I2C_SCL' },
        ],
      },
    },
    faultInjection: {
      id: 'inject-ind-p1-swap-usb-dp-dm',
      description: 'Swap USB_DP and USB_DM net labels on P1.esch2 violating firmware pins.h USB contract',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const p1 = path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        const txt = await readFile(p1, 'utf8');
        const swapped = txt
          .replaceAll('"USB_DP"', '"__TMP_SWAP_USB__"')
          .replaceAll('"USB_DM"', '"USB_DP"')
          .replaceAll('"__TMP_SWAP_USB__"', '"USB_DM"');
        await writeFile(p1, swapped, 'utf8');
      },
    },
  },
  {
    id: 'T7-dfm-4L-silkscreen-on-pad',
    title: '4 层板投板 DFM 丝印压焊盘门禁（U1 顶层丝印位号侵入 SOT-223 裸露焊盘）',
    category: 'T7_DFM_MANUFACTURING',
    difficulty: 'medium',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层工业板投产 DFM 规范要求所有器件顶层可见丝印位号（Designator）严禁压盖裸露铜焊盘，避免阻焊开窗截断丝印导致 SMT 返修误判。当前 U1（AMS1117-3.3）的丝印坐标被误移至 SOT-223 裸露焊盘上方，虽 0 PCB DRC / 0 飞线，但触发了 PCB_DFM_SILKSCREEN_ON_PAD 门禁。请将 U1 丝印移回清晰非焊盘区域并通过全链路验证。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-u1-silk-on-pad',
      description: 'Shift U1 Designator silkscreen ATTR onto exposed SOT-223 pad coordinates (1200, 1115) on 4-layer board',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"ATTR"') && l.includes('"parentId":"edb959c0ecd27214"') && l.includes('"key":"Designator"')) {
            return l.replace(/"x":[+-]?[\d.]+/, '"x":1200').replace(/"y":[+-]?[\d.]+/, '"y":1115');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
];
