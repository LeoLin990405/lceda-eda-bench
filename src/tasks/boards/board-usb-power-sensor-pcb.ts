import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { overrideComponentAttrInEsch2 } from '../../drivers/esch2-mutator.js';
import { BOARD_MULTISHEET_ASSERTIONS } from './board-multisheet-node.js';

export const BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS: TaskAssertions = {
  ...BOARD_MULTISHEET_ASSERTIONS,
  connections: [
    ...BOARD_MULTISHEET_ASSERTIONS.connections,
    {
      id: 'ind-usb-dp',
      description: 'USB-C J1.DP1/DP2 connect to breakout header J2.3 on USB_DP',
      mustConnect: [
        { designator: 'J1', pin: 'DP1' },
        { designator: 'J1', pin: 'DP2' },
        { designator: 'J2', pin: '3' },
      ],
      netNamePattern: '^USB_DP$',
    },
    {
      id: 'ind-usb-dm',
      description: 'USB-C J1.DN1/DN2 connect to breakout header J2.4 on USB_DM',
      mustConnect: [
        { designator: 'J1', pin: 'DN1' },
        { designator: 'J1', pin: 'DN2' },
        { designator: 'J2', pin: '4' },
      ],
      netNamePattern: '^USB_DM$',
    },
  ],
  noShorts: [
    ...BOARD_MULTISHEET_ASSERTIONS.noShorts,
    {
      id: 'ind-no-short-usb-dp-dm',
      description: 'USB_DP must never short to USB_DM',
      pinA: { designator: 'J2', pin: '3' },
      pinB: { designator: 'J2', pin: '4' },
    },
  ],
  pcb: {
    requireEpcb2FormatClean: true,
    maxPcbDrcErrors: 0,
    maxRatlines: 0,
    requireSchPcbSync: true,
    requireGerber: true,
    requirePickAndPlace: true,
    dfm: {
      enabled: true,
      minDrillMm: 0.3,
      maxBoardWidthMm: 100,
      maxBoardHeightMm: 100,
      requireBoardOutline: true,
      checkPnpInBounds: true,
    },
    layoutQuality: {
      minCurrentAmpRules: [
        {
          id: 'ind-ipc2221-power-rails',
          description: 'VBUS_RAW / VIN_5V / VDD_3V3 rails must safely carry >= 1.2A @ dT<=10C (1oz external IPC-2221B)',
          netPattern: '^(VBUS_RAW|VIN_5V|VDD_3V3)$',
          requiredCurrentA: 1.2,
          maxTempRiseC: 10,
          copperOz: 1,
        },
      ],
      requiredPourRules: [
        {
          id: 'ind-bot-gnd-pour',
          description: 'Bottom-layer GND solid copper plane must cover >= 1500mm^2 with computed POURED geometry',
          netPattern: '^GND$',
          layerId: 2,
          minAreaMm2: 1500,
          requirePouredResult: true,
        },
      ],
      diffPairRules: [
        {
          id: 'ind-usb-diff-pair',
          description: 'USB_DP / USB_DM differential pair must keep skew <= 4mm, width 0.18..0.26mm, and matched vias',
          netPos: 'USB_DP',
          netNeg: 'USB_DM',
          maxSkewMm: 4.0,
          minWidthMm: 0.18,
          maxWidthMm: 0.26,
          maxViaDelta: 0,
        },
      ],
      maxComponentDistanceRules: [
        {
          id: 'ind-ldo-output-cap',
          description: 'LDO output bulk capacitor C2 must remain within 12mm of AMS1117 U1',
          designatorA: 'C2',
          designatorB: 'U1',
          maxDistanceMm: 12,
        },
      ],
      forbidBodyCollisions: true,
      forbidSilkscreenOnPad: true,
    },
  },
};

export const BOARD_INDUSTRIAL_USB_PCB_TASKS: TaskSpec[] = [
  {
    id: 'T10-ind-ipc2221-ampacity-violation',
    title: '工业板 IPC-2221B 载流温升违规（VIN_5V 局部缩颈至 6mil 载流不足 1.2A）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '本工程为 2 页 20 器件工业级 USB-C 电源与双 Qwiic 传感器节点（含底层 GND 实心覆铜与 USB 差分对）。按 IPC-2221B 标准（1oz 外层、温升 ≤10°C），VIN_5V 干线须安全承载 ≥1.2A（线宽 ≥0.37mm）。当前 PCB1 上一段 VIN_5V 走线被缩窄至 6mil（0.152mm，仅能承载 0.61A），虽过常规 DRC 但会过热。请恢复至 ≥22mil 并通过全链路门禁。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-vin5v-6mil-ampacity',
      description: 'Shrink first VIN_5V copper LINE track from 22mil (1.57A) to 6mil (0.61A < 1.2A IPC-2221B)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let done = false;
        const next = lines.map((l) => {
          if (!done && l.startsWith('{"type":"LINE"') && l.includes('"netName":"VIN_5V"')) {
            done = true;
            return l.replace(/"width":[+-]?[\d.]+/, '"width":6');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-gnd-pour-deleted',
    title: '工业板底层 GND 实心覆铜平面缺失（EMC 回流平面破坏门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      'EMC 审查要求底层（layerId=2）保留覆盖面积 ≥1500mm² 且已完成铺铜计算（POURED）的 GND 实心参考地平面。当前 PCB1 的底层 GND 覆铜（POUR/POURED）被误删，虽无飞线且 DRC 为 0，但破坏了 USB 差分信号回流路径。请重建底层 GND 实心覆铜并通过全链路门禁。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-delete-gnd-pour',
      description: 'Delete Bottom-layer GND POUR and POURED records from pcb/PCB1.epcb2 while keeping 0 DRC and 0 ratlines',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const kept = lines.filter(
          (l) => !l.startsWith('{"type":"POUR"') && !l.startsWith('{"type":"POURED"'),
        );
        // .epcb2 lines are `|`-delimited records where the final line omits the trailing `|`
        for (let i = kept.length - 1; i >= 0; i--) {
          const line = kept[i];
          if (line !== undefined && line.trim().length > 0) {
            kept[i] = line.replace(/\|$/, '');
            break;
          }
        }
        await writeFile(epcb2, kept.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-usb-diffpair-impedance-width',
    title: 'USB 差分对（USB_DP/USB_DM）线宽畸变破坏 90Ω 阻抗连续性拦截',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '高速 SI 规范要求 USB_DP 与 USB_DM 差分对保持等长（偏斜 ≤4mm）、同过孔数且线宽严格控制在 0.18–0.26mm（~8mil）内以维持 90Ω 差分阻抗。当前 USB_DP 的一段走线被误改宽至 13mil（0.330mm），破坏了阻抗连续性。请恢复 USB_DP 差分线宽至 8mil（0.203mm）并通过全部校验。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-usb-dp-width-13mil',
      description: 'Widen first USB_DP copper LINE track from 8mil (0.203mm) to 13mil (0.330mm > 0.26mm diff-pair limit)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let done = false;
        const next = lines.map((l) => {
          if (!done && l.startsWith('{"type":"LINE"') && l.includes('"netName":"USB_DP"')) {
            done = true;
            return l.replace(/"width":[+-]?[\d.]+/, '"width":13');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-body-courtyard-collision',
    title: '工业板顶层 SMD 器件封装体物理碰撞（C102 与 C101 坐标重叠）拦截',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '自动布局脚本错误地将传感器侧去耦电容 C102 拖拽到与 C101 重叠的坐标，导致顶层 SMD 封装物理碰撞无法 SMT 贴装。请将 C102 移回无碰撞的合法位置并保持 0 DRC、0 飞线与完整覆铜。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-c102-collide-c101',
      description: 'Move C102 (bbd3da3df750b52d) onto C101 exact coordinates (1520, 860) causing Top-layer body collision',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"COMPONENT"') && l.includes('"id":"bbd3da3df750b52d"')) {
            return l.replace(/"x":[+-]?[\d.]+/, '"x":1520').replace(/"y":[+-]?[\d.]+/, '"y":860');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-silkscreen-on-pad',
    title: '工业板丝印压焊盘 DFM 违规（U1 位号丝印覆盖在裸露铜焊盘上）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '投板前丝印可制造性检查发现稳压器 U1 的顶层丝印位号（Designator）被误移到了 U1 的裸露铜焊盘上方，回流焊后丝印会被阻焊开窗裁断导致返修无法识别位号。请将 U1 丝印移至焊盘外的清晰区域，通过零丝印压焊盘与全链路 DFM 门禁。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-u1-silk-on-pad',
      description: 'Shift U1 Designator silkscreen ATTR directly onto U1 exposed pad coordinates (1217, 1129 mil)',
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
  {
    id: 'T10-ind-ldo-decoupling-loop-violation',
    title: '工业板 LDO 输出储能电容 C2 远离稳压芯片 U1（PI 环路超距违规）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      'AMS1117-3.3 稳压器要求输出储能电容 C2 紧邻 U1 放置（中心距 ≤12mm）以防环路电感引发输出自激振荡。当前 C2 被挪到了板卡右下角远离 U1 约 39mm 处。请将 C2 移回 U1 附近（≤12mm）并恢复全布通、0 DRC 与完整底层覆铜。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-move-c2-far-from-u1',
      description: 'Move LDO output cap C2 (44b6cb35624b2665) to (2300, 220 mil) inside board outline, ~39mm away from U1',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"COMPONENT"') && l.includes('"id":"44b6cb35624b2665"')) {
            return l.replace(/"x":[+-]?[\d.]+/, '"x":2300').replace(/"y":[+-]?[\d.]+/, '"y":220');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-cap-voltage-derating-violation',
    title: '工业板 BOM 电气降额：5V 电源滤波电容 C1 耐压跌破 1.5× 降额安全线（6.3V）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '可靠性降额规范要求所有电源轨滤波电容耐压满足 V_rated ≥ 1.5 × V_work（5V 电源轨至少选用 ≥10V/16V/25V 耐压电容，避免 X5R 直流偏压失效与浪涌击穿）。当前 VIN_5V 输入电容 C1 被误选为 10uF 6.3V（降额比仅 1.26× < 1.5×），虽然 DRC 全绿但存在长期击穿风险。请将 C1 恢复为 ≥10V（如 16V/25V）耐压的 10uF 电容并通过全链路门禁。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      bomConstraints: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'C1'),
      bomDerating: {
        enabled: true,
        groundNet: 'GND',
        railVoltages: { VIN_5V: 5.0, VBUS_RAW: 5.0, VDD_3V3: 3.3 },
        capacitorVoltageDeratingFactor: 1.5,
        maxExtendedSmtParts: 3,
      },
    },
    faultInjection: {
      id: 'inject-ind-c1-6v3-derating-violation',
      description: 'Downgrade VIN_5V capacitor C1 to 10uF 6.3V (1.26x < 1.5x voltage derating limit)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2'), 'C1', {
          Value: '10uF 6.3V',
        });
      },
    },
  },
  {
    id: 'T10-ind-res-power-derating-and-smt-budget',
    title: '工业板 BOM 功率降额与 SMT 成本门禁：0603 电阻 R103 功耗突破 50% 降额红线',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '本工程 0603 封装电阻额定功率为 100mW，工业降额规范要求稳态功耗 P_diss ≤ 50% P_rated（≤50mW），且全板 JLCPCB 扩展库 SMD 物料种类 ≤3（控制换料费）。当前 P2 页传感器指示灯限流电阻 R103 被误改为 8.2Ω，MNA 直流仿真显示其稳态功耗高达 ~80mW（80% 负载超标）。请将 R103 恢复至安全降额阻值（如 1kΩ–2kΩ）并通过全部校验。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      bomConstraints: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R103'),
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        diodeModels: [{ designator: 'LED101', vfV: 2.0, rOnOhm: 5 }],
      },
      bomDerating: {
        enabled: true,
        groundNet: 'GND',
        railVoltages: { VIN_5V: 5.0, VBUS_RAW: 5.0, VDD_3V3: 3.3 },
        capacitorVoltageDeratingFactor: 1.5,
        resistorPowerDeratingMaxRatio: 0.5,
        maxExtendedSmtParts: 3,
      },
    },
    faultInjection: {
      id: 'inject-ind-r103-8r2-power-derating',
      description: 'Mutate 0603 resistor R103 on P2.esch2 to 8.2Ω causing ~80mW (>50% of 100mW rating)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(path.join(sandboxDir, 'sch', 'Schematic1', 'P2.esch2'), 'R103', {
          Value: '8.2Ω',
        });
      },
    },
  },
  {
    id: 'T10-ind-firmware-pin-contract-swap',
    title: '原理图 ↔ 嵌入式固件引脚契约（pins.h）：I2C_SDA 与 I2C_SCL 线序反接拦截',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '嵌入式固件头文件 firmware/pins.h 锁定了板卡对外接口引脚契约：J2.3=USB_DP、J2.4=USB_DM、J101.1=VDD_3V3、J101.2=GND、J101.3=I2C_SDA、J101.4=I2C_SCL。当前 P2 原理图上 I2C_SDA 与 I2C_SCL 网络标签被对调，虽 0 电气 DRC 但固件烧录后 I2C 必然通信失败。请按固件引脚契约恢复 J101.3=I2C_SDA、J101.4=I2C_SCL 并通过全链路验证。',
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
      id: 'inject-ind-p2-swap-i2c-sda-scl',
      description: 'Swap I2C_SDA and I2C_SCL net labels on P2.esch2 violating embedded firmware pins.h contract',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const p2 = path.join(sandboxDir, 'sch', 'Schematic1', 'P2.esch2');
        const txt = await readFile(p2, 'utf8');
        const swapped = txt
          .replaceAll('"I2C_SDA"', '"__TMP_SWAP_I2C__"')
          .replaceAll('"I2C_SCL"', '"I2C_SDA"')
          .replaceAll('"__TMP_SWAP_I2C__"', '"I2C_SCL"');
        await writeFile(p2, swapped, 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-usb-diffpair-via-skew',
    title: 'USB 差分对过孔数不对称（USB_DP 多出 1 颗过孔破坏差分阻抗对称）拦截',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '高速 SI 规范要求 USB_DP 与 USB_DM 差分对保持严格对称（过孔数差 maxViaDelta = 0）。当前 PCB1 上 USB_DP 多出了一颗不对称过孔（2 vs 1），导致差分对寄生电感与阻抗失配。请移除多余的 USB_DP 过孔使差分对过孔数一致（1 vs 1）并通过全链路门禁。',
    assertions: BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-ind-usb-dp-extra-via',
      description: 'Insert an asymmetric extra VIA on USB_DP (2 vias vs 1 on USB_DM, viaDelta=1 > 0)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const extraVia =
          '{"type":"VIA","ticket":1299,"id":"a1d5cb90930736f8"}||{"partitionId":"","groupId":0,"netName":"USB_DP","ruleName":"","centerX":420,"centerY":1106.1405,"holeDiameter":12.0078,"viaDiameter":24.0158,"viaType":"NORMAL","topSolderExpansion":null,"bottomSolderExpansion":null,"locked":false,"unusedInnerLayers":[],"propagationDelay":0}|';
        const idx = lines.findIndex((l) => l.includes('"id":"a1d5cb90930736e7"'));
        if (idx >= 0) lines.splice(idx + 1, 0, extraVia);
        await writeFile(epcb2, lines.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-smt-extended-budget-exceeded',
    title: 'JLCPCB SMT 贴片成本门禁：基础库电阻 R1/R2 退化为扩展库导致换料费超预算',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '量产 SMT 成本门禁要求全板 JLCPCB 扩展库（Extended Part）SMD 唯一料号数 ≤ 3（控制贴片换料费 ≤ $9）。当前 P1 页的 5.1kΩ 0603 电阻器件（0603WAF5101T5E / C23186）被误标为 Extended Part，导致扩展库唯一料号涨至 4 个（超预算）。请将其恢复为 JLCPCB Basic Part 并通过全部门禁。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      bomDerating: {
        enabled: true,
        groundNet: 'GND',
        railVoltages: { VIN_5V: 5.0, VBUS_RAW: 5.0, VDD_3V3: 3.3 },
        capacitorVoltageDeratingFactor: 1.5,
        maxExtendedSmtParts: 3,
      },
    },
    faultInjection: {
      id: 'inject-ind-r1-extended-smt-fee',
      description: 'Downgrade R1 (C23186) instance ATTR in P1.esch2 from Basic Part to Extended Part (4 > 3 limit)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        await overrideComponentAttrInEsch2(path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2'), 'R1', {
          'JLCPCB Part Class': 'Extended Part',
          'Supplier Part': 'C999988',
        });
      },
    },
  },
  {
    id: 'T10-ind-usb-ref-plane-split-crossing',
    title: '高速 USB 差分对跨底层 GND 参考平面分割缝（polygon-clipping EMC 回流路径断裂门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '高速 EMC 规范要求顶层（Layer 1）USB_DP / USB_DM 差分走线下方必须保持连续的底层（Layer 2）GND 参考地平面（无参考悬空段 ≤ 1.0mm）。当前底层 GND 覆铜左边界被误缩至 X=650mil，虽然整板覆铜总面积仍达 2089mm²（>1500mm²）且 0 DRC / 0 飞线，但 USB 差分线已完全悬空跨过参考地平面缺口。请恢复底层 GND 覆铜左边界至 X=25mil 以完整覆盖 USB 差分区域。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      pcb: {
        ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!,
        layoutQuality: {
          ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!.layoutQuality!,
          refPlaneSplitRules: [
            {
              id: 'ind-usb-gnd-ref-plane',
              description: 'Top-layer USB_DP/USB_DM must route continuously over Bottom-layer GND pour (max overhang 1.0mm)',
              netPattern: '^USB_D[PM]$',
              signalLayerId: 1,
              refNet: 'GND',
              refLayerId: 2,
              maxUnreferencedMm: 1.0,
              requirePouredResult: true,
            },
          ],
        },
      },
    },
    faultInjection: {
      id: 'inject-ind-split-gnd-pour-under-usb',
      description: 'Retract Bottom GND POUR left boundary from X=25mil to X=650mil leaving 2089mm^2 pour (>1500mm^2) while exposing USB_DP/USB_DM over unreferenced void',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const txt = await readFile(epcb2, 'utf8');
        const mutated = txt.replace(
          '[[25,25,"L",25,1707,2575,1707,2575,25,25,25]]',
          '[[650,25,"L",650,1707,2575,1707,2575,25,650,25]]',
        );
        await writeFile(epcb2, mutated, 'utf8');
      },
    },
  },
  {
    id: 'T10-ind-usb-ipc2141-impedance-violation',
    title: 'IPC-2141 / Hammerstad-Jensen 4 层板 USB 90Ω 差分阻抗失配门禁',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-usb-power-sensor-pcb',
    eprj3Filename: 'USB_Power_Sensor_Industrial.eprj3',
    prompt:
      '按嘉立创 JLC04161H-7628 4 层叠层参数（H=0.21mm, Er=4.6, T=0.035mm, 差分间距 S=0.15mm），要求 USB_DP / USB_DM 的 IPC-2141 微带差分阻抗严格落在 90Ω ±15%（76.5Ω–103.5Ω）内。当前 USB_DP 走线被误改宽至 16mil（0.406mm），导致实时计算的差分阻抗跌破 65Ω 引起严重信号反射。请将 USB_DP 线宽恢复至 8mil（0.203mm）使差分阻抗回到 90Ω 目标窗口内。',
    assertions: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
      pcb: {
        ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!,
        layoutQuality: {
          ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!.layoutQuality!,
          diffPairRules: [],
          impedanceRules: [
            {
              id: 'ind-usb-ipc2141-90ohm',
              description: 'USB_DP/USB_DM edge-coupled microstrip Z_diff must stay within 90Ω ±15% (JLC04161H-7628)',
              netPos: 'USB_DP',
              netNeg: 'USB_DM',
              targetDiffOhm: 90,
              tolerancePct: 15,
              dielectricHeightMm: 0.21,
              spacingMm: 0.15,
              er: 4.6,
              copperThicknessMm: 0.035,
              mode: 'microstrip',
            },
          ],
        },
      },
    },
    faultInjection: {
      id: 'inject-ind-usb-dp-16mil-impedance-drop',
      description: 'Widen USB_DP trace from 8mil (0.203mm, ~91Ω Z_diff) to 16mil (0.406mm, ~62Ω Z_diff < 76.5Ω floor)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let done = false;
        const next = lines.map((l) => {
          if (!done && l.startsWith('{"type":"LINE"') && l.includes('"netName":"USB_DP"')) {
            done = true;
            return l.replace(/"width":[+-]?[\d.]+/, '"width":16');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
];
