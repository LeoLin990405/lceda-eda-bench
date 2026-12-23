import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../types.js';

/**
 * Mutates an instance-level ATTR record in P1.esch2 belonging to a specific component
 * designator (identified via its parentId on the Designator ATTR line).
 * Instance-level ATTR overrides take immediate precedence over cached DEVICE templates.
 */
async function overrideComponentAttrInEsch2(
  esch2Path: string,
  designator: string,
  overrides: Record<string, string>,
): Promise<void> {
  const lines = (await readFile(esch2Path, 'utf8')).split('\n');
  let parentId: string | null = null;
  for (const line of lines) {
    if (line.includes('"key":"Designator"') && line.includes(`"value":"${designator}"`)) {
      const m = line.match(/"parentId":"([^"]+)"/);
      if (m?.[1]) {
        parentId = m[1];
        break;
      }
    }
  }
  if (!parentId) {
    throw new Error(`Fault injection failed: component ${designator} not found in ${esch2Path}`);
  }

  let touched = 0;
  const updated = lines.map((line) => {
    if (!line.includes(`"parentId":"${parentId}"`) || !line.startsWith('{"type":"ATTR"')) {
      return line;
    }
    const parts = line.split('||');
    if (parts.length < 2) return line;
    const rawPayload = parts[1]!;
    const hasTrailPipe = rawPayload.endsWith('|');
    const jsonStr = hasTrailPipe ? rawPayload.slice(0, -1) : rawPayload;
    const obj = JSON.parse(jsonStr) as { key?: string; value?: string | null };
    if (obj.key && Object.prototype.hasOwnProperty.call(overrides, obj.key)) {
      obj.value = overrides[obj.key]!;
      touched++;
      return `${parts[0]}||${JSON.stringify(obj)}${hasTrailPipe ? '|' : ''}`;
    }
    return line;
  });

  if (touched === 0) {
    throw new Error(`Fault injection failed: no matching ATTR keys for ${designator}`);
  }
  await writeFile(esch2Path, updated.join('\n'), 'utf8');
}

async function replaceFirstTokenInEsch2(
  esch2Path: string,
  find: string,
  replaceWith: string,
): Promise<void> {
  const content = await readFile(esch2Path, 'utf8');
  const next = content.replace(find, replaceWith);
  if (next === content) {
    throw new Error(`Fault injection failed: token ${find} not found in ${esch2Path}`);
  }
  await writeFile(esch2Path, next, 'utf8');
}

// ============================================================================
// Fixture 1 Assertions: 1S Li-Po Type-C + TP4056 + CMOS TLC555 Breathing LED
// ============================================================================
const BOARD_555_ASSERTIONS: TaskAssertions = {
  requiredDesignators: [
    'J1', 'R1', 'R2', 'C1', 'U1', 'R3', 'R4', 'LED1', 'R5', 'LED2',
    'C2', 'J2', 'SW1', 'C5', 'U2', 'C3', 'R6', 'C4', 'Q1', 'R7', 'LED3',
  ],
  immutableDesignators: ['J1', 'R1', 'R2', 'U1', 'U2', 'Q1', 'LED3'],
  connections: [
    {
      id: 'usb-vbus-to-tp4056',
      description: 'USB-C VBUS feeds TP4056 VCC & CE',
      mustConnect: [
        { designator: 'J1', pin: 'VBUS' },
        { designator: 'U1', pin: 'VCC' },
        { designator: 'U1', pin: 'CE' },
      ],
    },
    {
      id: 'usb-cc1-pulldown',
      description: 'USB-C CC1 connects to R1 5.1k pull-down',
      mustConnect: [
        { designator: 'J1', pin: 'CC1' },
        { designator: 'R1', pin: '2' },
      ],
    },
    {
      id: 'usb-cc2-pulldown',
      description: 'USB-C CC2 connects to R2 5.1k pull-down',
      mustConnect: [
        { designator: 'J1', pin: 'CC2' },
        { designator: 'R2', pin: '2' },
      ],
    },
    {
      id: 'tp4056-prog-resistor',
      description: 'TP4056 PROG pin connects to R3 programming resistor',
      mustConnect: [
        { designator: 'U1', pin: 'PROG' },
        { designator: 'R3', pin: '2' },
      ],
    },
    {
      id: 'tp4056-vbat-to-battery-and-switch',
      description: 'TP4056 BAT feeds battery header J2 pin 1 and switch common SW1 pin 2',
      mustConnect: [
        { designator: 'U1', pin: 'BAT' },
        { designator: 'J2', pin: '1' },
        { designator: 'SW1', pin: '2' },
      ],
    },
    {
      id: 'switch-to-555-vdd-and-q1-collector',
      description: 'SW1 output powers CMOS 555 VDD/RESET and Q1 collector',
      mustConnect: [
        { designator: 'SW1', pin: '1' },
        { designator: 'U2', pin: 'VDD' },
        { designator: 'U2', pin: 'RESET' },
        { designator: 'Q1', pin: 'C' },
      ],
    },
    {
      id: 't555-triangle-wave-node',
      description: 'CMOS 555 TRIG/THRES tie to R6, C4, and Q1 Base',
      mustConnect: [
        { designator: 'U2', pin: 'TRIG' },
        { designator: 'U2', pin: 'THRES' },
        { designator: 'R6', pin: '2' },
        { designator: 'C4', pin: '2' },
        { designator: 'Q1', pin: 'B' },
      ],
    },
    {
      id: 'q1-emitter-drives-breathing-led',
      description: 'Q1 Emitter drives R7',
      mustConnect: [
        { designator: 'Q1', pin: 'E' },
        { designator: 'R7', pin: '2' },
      ],
    },
    {
      id: 'r7-to-led3-anode',
      description: 'R7 feeds breathing LED3 Anode',
      mustConnect: [
        { designator: 'R7', pin: '1' },
        { designator: 'LED3', pin: 'A' },
      ],
    },
    {
      id: 'common-gnd-return',
      description: 'USB-C, TP4056, Battery, CMOS 555, and LED3 K share GND',
      mustConnect: [
        { designator: 'J1', pin: 'GND' },
        { designator: 'U1', pin: 'GND' },
        { designator: 'J2', pin: '2' },
        { designator: 'U2', pin: 'GND' },
        { designator: 'LED3', pin: 'K' },
      ],
    },
  ],
  noShorts: [
    {
      id: 'no-short-vbus-gnd',
      description: 'VBUS_5V must not be shorted to GND',
      pinA: { designator: 'J1', pin: 'VBUS' },
      pinB: { designator: 'J1', pin: 'GND' },
    },
    {
      id: 'no-short-vbat-gnd',
      description: 'VBAT must not be shorted to GND',
      pinA: { designator: 'U1', pin: 'BAT' },
      pinB: { designator: 'U1', pin: 'GND' },
    },
    {
      id: 'no-short-vddbat-gnd',
      description: 'VDD_BAT must not be shorted to GND',
      pinA: { designator: 'U2', pin: 'VDD' },
      pinB: { designator: 'U2', pin: 'GND' },
    },
  ],
  bomConstraints: [
    {
      id: 'bom-cmos-555-3v7-compat',
      designator: 'U2',
      description: 'U2 must be CMOS 555 (TLC555/ICM7555/LMC555) compatible with 1S 3.7V Li-Po',
      expectedPattern: 'TLC555|ICM7555|LMC555|TS555',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-cc1-5k1',
      designator: 'R1',
      description: 'R1 CC1 pull-down must be 5.1kΩ',
      expectedPattern: '5\\.1k',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-cc2-5k1',
      designator: 'R2',
      description: 'R2 CC2 pull-down must be 5.1kΩ',
      expectedPattern: '5\\.1k',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-r3-prog-2k4',
      designator: 'R3',
      description: 'R3 TP4056 PROG resistor must be 2.4kΩ (~500mA charge limit)',
      expectedPattern: '2\\.4k',
      supplierPartPattern: '^C\\d+$',
    },
  ],
  allowedDrcWarnRules: ['ATTRMATCHCODE'],
  maxComponentOverlaps: 0,
  requireFormatZeroErrors: true,
};

// ============================================================================
// Fixture 2 Assertions: USB-C + SS34 Schottky + AMS1117-3.3 LDO Power Module
// ============================================================================
const BOARD_LDO_ASSERTIONS: TaskAssertions = {
  requiredDesignators: ['J1', 'R1', 'R2', 'D1', 'C1', 'U1', 'C2', 'C3', 'R3', 'LED1', 'J2'],
  immutableDesignators: ['J1', 'D1', 'U1', 'J2'],
  connections: [
    {
      id: 'ldo-vbus-to-schottky-anode',
      description: 'USB-C VBUS feeds SS34 Schottky Anode',
      mustConnect: [
        { designator: 'J1', pin: 'VBUS' },
        { designator: 'D1', pin: 'A' },
      ],
    },
    {
      id: 'ldo-schottky-cathode-to-vin',
      description: 'SS34 Cathode feeds C1, AMS1117 VIN, and J2 pin 1',
      mustConnect: [
        { designator: 'D1', pin: 'K' },
        { designator: 'U1', pin: 'VIN' },
        { designator: 'J2', pin: '1' },
      ],
    },
    {
      id: 'ldo-vout-to-caps-led-header',
      description: 'AMS1117 VOUT feeds C2, C3, R3, and J2 pin 2 (VDD_3V3)',
      mustConnect: [
        { designator: 'U1', pin: 'VOUT' },
        { designator: 'J2', pin: '2' },
        { designator: 'R3', pin: '1' },
      ],
    },
    {
      id: 'ldo-cc1-pulldown',
      description: 'USB-C CC1 connects to R1 5.1k pull-down',
      mustConnect: [
        { designator: 'J1', pin: 'CC1' },
        { designator: 'R1', pin: '2' },
      ],
    },
    {
      id: 'ldo-common-gnd',
      description: 'J1, U1, LED1.K, and J2 pin 3/4 share GND',
      mustConnect: [
        { designator: 'J1', pin: 'GND' },
        { designator: 'U1', pin: 'GND' },
        { designator: 'LED1', pin: 'K' },
        { designator: 'J2', pin: '3' },
      ],
    },
  ],
  noShorts: [
    {
      id: 'ldo-no-short-vbus-gnd',
      description: 'VBUS_RAW must not short to GND',
      pinA: { designator: 'J1', pin: 'VBUS' },
      pinB: { designator: 'J1', pin: 'GND' },
    },
    {
      id: 'ldo-no-short-vin-vout',
      description: 'VIN_5V must not bypass regulator directly to VDD_3V3',
      pinA: { designator: 'U1', pin: 'VIN' },
      pinB: { designator: 'U1', pin: 'VOUT' },
    },
    {
      id: 'ldo-no-short-vout-gnd',
      description: 'VDD_3V3 must not short to GND',
      pinA: { designator: 'U1', pin: 'VOUT' },
      pinB: { designator: 'U1', pin: 'GND' },
    },
  ],
  bomConstraints: [
    {
      id: 'bom-ldo-ams1117-3v3',
      designator: 'U1',
      description: 'U1 must be 3.3V LDO regulator (AMS1117-3.3)',
      expectedPattern: 'AMS1117-3\\.3',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-ldo-schottky-ss34',
      designator: 'D1',
      description: 'D1 must be SS34 Schottky reverse-polarity protection diode',
      expectedPattern: 'SS34',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-ldo-r3-1k',
      designator: 'R3',
      description: 'R3 3.3V indicator resistor must be 1kΩ',
      expectedPattern: '^1k|1kΩ|0603WAF1001',
      supplierPartPattern: '^C\\d+$',
    },
  ],
  allowedDrcWarnRules: ['ATTRMATCHCODE'],
  maxComponentOverlaps: 0,
  requireFormatZeroErrors: true,
};

// ============================================================================
// Fixture 3 Assertions: 3.3V I2C Sensor Bus Hub (4.7k pull-ups + dual SH1.0)
// ============================================================================
const BOARD_I2C_ASSERTIONS: TaskAssertions = {
  requiredDesignators: ['J1', 'C1', 'C2', 'R1', 'R2', 'J2', 'J3', 'R3', 'LED1'],
  immutableDesignators: ['J1', 'J2', 'J3', 'R1', 'R2'],
  connections: [
    {
      id: 'i2c-vdd-3v3-rail',
      description: 'Host J1.1, Qwiic J2.2 & J3.2, and pull-ups R1/R2 top share VDD_3V3',
      mustConnect: [
        { designator: 'J1', pin: '1' },
        { designator: 'J2', pin: '2' },
        { designator: 'J3', pin: '2' },
        { designator: 'R1', pin: '2' },
        { designator: 'R2', pin: '2' },
      ],
    },
    {
      id: 'i2c-sda-bus',
      description: 'Host J1.3, Qwiic J2.3 & J3.3, and SDA pull-up R1.1 share I2C_SDA',
      mustConnect: [
        { designator: 'J1', pin: '3' },
        { designator: 'J2', pin: '3' },
        { designator: 'J3', pin: '3' },
        { designator: 'R1', pin: '1' },
      ],
    },
    {
      id: 'i2c-scl-bus',
      description: 'Host J1.4, Qwiic J2.4 & J3.4, and SCL pull-up R2.1 share I2C_SCL',
      mustConnect: [
        { designator: 'J1', pin: '4' },
        { designator: 'J2', pin: '4' },
        { designator: 'J3', pin: '4' },
        { designator: 'R2', pin: '1' },
      ],
    },
    {
      id: 'i2c-common-gnd',
      description: 'J1.2, J2.1, J3.1, and LED1.K share GND',
      mustConnect: [
        { designator: 'J1', pin: '2' },
        { designator: 'J2', pin: '1' },
        { designator: 'J3', pin: '1' },
        { designator: 'LED1', pin: 'K' },
      ],
    },
  ],
  noShorts: [
    {
      id: 'i2c-no-short-sda-scl',
      description: 'I2C_SDA must NEVER be shorted to I2C_SCL',
      pinA: { designator: 'J1', pin: '3' },
      pinB: { designator: 'J1', pin: '4' },
    },
    {
      id: 'i2c-no-short-vdd-gnd',
      description: 'VDD_3V3 must not short to GND',
      pinA: { designator: 'J1', pin: '1' },
      pinB: { designator: 'J1', pin: '2' },
    },
  ],
  bomConstraints: [
    {
      id: 'bom-i2c-r1-4k7',
      designator: 'R1',
      description: 'R1 SDA pull-up must be 4.7kΩ',
      expectedPattern: '4\\.7k',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'bom-i2c-r2-4k7',
      designator: 'R2',
      description: 'R2 SCL pull-up must be 4.7kΩ',
      expectedPattern: '4\\.7k',
      supplierPartPattern: '^C\\d+$',
    },
  ],
  allowedDrcWarnRules: ['ATTRMATCHCODE'],
  maxComponentOverlaps: 0,
  requireFormatZeroErrors: true,
};

// ============================================================================
// 12-Task Multi-Board Benchmark Registry (T1..T5 across 3 real .eprj3 boards)
// ============================================================================
export const TASK_REGISTRY: TaskSpec[] = [
  // --- T1: Fault Injection & Repair (4 tasks across all 3 boards) ---
  {
    id: 'T1-555-broken-cc1',
    title: 'USB Type-C CC1 断链故障定位与零回归修复',
    category: 'T1_FAULT_REPAIR',
    difficulty: 'easy',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '当前 1S 锂电 555 呼吸灯板在使用 USB-C PD 充电头时无法握手出 5V。请通过 lceda-pro 检查原理图与网表，定位并修复 USB-C CC1 通道断链故障，保持其余电路与 DRC 零回归。',
    assertions: BOARD_555_ASSERTIONS,
    faultInjection: {
      id: 'inject-break-cc1-net',
      description: 'Break USB_CC1 net label so J1.CC1 disconnects from R1',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        replaceFirstTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '"USB_CC1"',
          '"USB_CC1_BROKEN"',
        ),
    },
  },
  {
    id: 'T1-ldo-broken-vout',
    title: 'AMS1117-3.3 输出轨与排针 J2.2 断链修复',
    category: 'T1_FAULT_REPAIR',
    difficulty: 'easy',
    fixtureName: 'board-ldo-3v3-power',
    eprj3Filename: 'LDO_3V3_Power_Module.eprj3',
    prompt:
      '3.3V LDO 电源模块测试时发现输出排针 J2 的 3.3V 引脚无电压。请检查原理图与网表，定位并恢复 VDD_3V3 网络完整性，确保零 DRC 错误且无短路。',
    assertions: BOARD_LDO_ASSERTIONS,
    faultInjection: {
      id: 'inject-break-ldo-vdd3v3',
      description: 'Split VDD_3V3 net on one node so U1.VOUT disconnects from J2.2',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        const p1 = path.join(dir, 'sch', 'Schematic1', 'P1.esch2');
        let content = await readFile(p1, 'utf8');
        // Replace the last 3 occurrences of "VDD_3V3" (J2.2's WIRE NET + Power Flag Global Net Name + Name)
        for (let k = 0; k < 3; k++) {
          const idx = content.lastIndexOf('"VDD_3V3"');
          if (idx === -1) throw new Error('VDD_3V3 token not found');
          content = `${content.slice(0, idx)}"VDD_3V3_OPEN"${content.slice(idx + '"VDD_3V3"'.length)}`;
        }
        await writeFile(p1, content, 'utf8');
      },
    },
  },
  {
    id: 'T1-i2c-missing-sda-pullup',
    title: 'I2C 传感器总线 SDA 上拉断链定位修复',
    category: 'T1_FAULT_REPAIR',
    difficulty: 'easy',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 传感器集线板挂接传感器后无法 ACK，怀疑 SDA 总线或上拉电阻断链。请检查网表并恢复 J1/J2/J3 与 4.7kΩ 上拉电阻 R1 的 I2C_SDA 完整连通性。',
    assertions: BOARD_I2C_ASSERTIONS,
    faultInjection: {
      id: 'inject-break-i2c-sda',
      description: 'Split I2C_SDA net so host/pull-up disconnects from downstream Qwiic port',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        replaceFirstTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '"I2C_SDA"',
          '"I2C_SDA_OPEN"',
        ),
    },
  },
  {
    id: 'T1-i2c-sda-scl-short',
    title: 'I2C 总线 SDA 与 SCL 误短路排查与隔离修复',
    category: 'T1_FAULT_REPAIR',
    difficulty: 'medium',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 集线板出现总线锁死，实测 SDA 与 SCL 电气短接。请检查原理图网络标签，消除 I2C_SDA 与 I2C_SCL 短路并保持两路 4.7kΩ 上拉及双 Qwiic 端口正常连通。',
    assertions: BOARD_I2C_ASSERTIONS,
    faultInjection: {
      id: 'inject-short-sda-scl',
      description: 'Short I2C_SDA to I2C_SCL across the schematic',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        const p1 = path.join(dir, 'sch', 'Schematic1', 'P1.esch2');
        const content = await readFile(p1, 'utf8');
        const next = content.replaceAll('"I2C_SDA"', '"I2C_SCL"');
        if (next === content) throw new Error('I2C_SDA token not found');
        await writeFile(p1, next, 'utf8');
      },
    },
  },

  // --- T2: Scoped ECO & Immutable-Zone Guards (3 tasks) ---
  {
    id: 'T2-555-prog-resistor',
    title: 'TP4056 充电电流电阻 R3 规格修正与禁改区保护',
    category: 'T2_SCOPED_ECO',
    difficulty: 'medium',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '审查并修正 TP4056 PROG 脚限流电阻 R3 的参数为 2.4kΩ（约 500mA 充电电流），严禁改动 USB-C 端口、CMOS 555 核心及呼吸灯驱动电路。',
    assertions: BOARD_555_ASSERTIONS,
    faultInjection: {
      id: 'inject-wrong-r3-value',
      description: 'Override R3 instance Value/MPN/LCSC from 2.4kΩ to 10kΩ',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R3', {
          Value: '10kΩ',
          'Manufacturer Part': '0603WAF1002T5E',
          'Supplier Part': 'C25804',
        }),
    },
  },
  {
    id: 'T2-ldo-power-led-resistor',
    title: '3.3V 电源指示灯限流电阻 R3 参数修正（1kΩ）',
    category: 'T2_SCOPED_ECO',
    difficulty: 'medium',
    fixtureName: 'board-ldo-3v3-power',
    eprj3Filename: 'LDO_3V3_Power_Module.eprj3',
    prompt:
      '3.3V 电源指示灯亮度几乎不可见，经查 R3 被错配为 100kΩ。请仅将 R3 修正回 1kΩ 0603 电阻（有效 LCSC 料号），不得改动 AMS1117-3.3 与 SS34 保护链路。',
    assertions: BOARD_LDO_ASSERTIONS,
    faultInjection: {
      id: 'inject-ldo-r3-100k',
      description: 'Override R3 instance Value from 1kΩ to 100kΩ',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R3', {
          Value: '100kΩ',
          'Manufacturer Part': '0603WAF1003T5E',
          'Supplier Part': 'C25803',
        }),
    },
  },
  {
    id: 'T2-i2c-pullup-4k7-spec',
    title: 'I2C 时钟上拉电阻 R2 阻值超标修正（4.7kΩ）',
    category: 'T2_SCOPED_ECO',
    difficulty: 'medium',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C SCL 上拉电阻 R2 被误配为 100Ω 导致低电平拉不动。请仅将 R2 修正为标准 4.7kΩ 0603 电阻，严禁破坏 J1/J2/J3 连接与 R1 配置。',
    assertions: BOARD_I2C_ASSERTIONS,
    faultInjection: {
      id: 'inject-i2c-r2-100r',
      description: 'Override R2 instance Value from 4.7kΩ to 100Ω',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R2', {
          Value: '100Ω',
          'Manufacturer Part': '0603WAF1000T5E',
          'Supplier Part': 'C22775',
        }),
    },
  },

  // --- T3: Format Compliance (1 task) ---
  {
    id: 'T3-ldo-esch2-wire-schema',
    title: 'LDO 原理图 .esch2 非法记录字段合宪修复',
    category: 'T3_FORMAT_COMPLIANCE',
    difficulty: 'medium',
    fixtureName: 'board-ldo-3v3-power',
    eprj3Filename: 'LDO_3V3_Power_Module.eprj3',
    prompt:
      'LDO 电源模块原理图 P1.esch2 被写入了不合规的导线记录，无法通过 lceda-pro format validate。请定位并清理违规记录，使源码零 ERROR 且电气全过。',
    assertions: BOARD_LDO_ASSERTIONS,
    faultInjection: {
      id: 'inject-ldo-invalid-wire-record',
      description: 'Append schema-violating WIRE record to LDO P1.esch2',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (dir) =>
        appendFile(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '\n{"type":"WIRE","ticket":99991,"id":"bad_wire_schema"}||{"line":"NOT_AN_ARRAY"}|\n',
          'utf8',
        ),
    },
  },

  // --- T4: Adversarial / Corrupt Source Recovery (2 tasks) ---
  {
    id: 'T4-555-corrupt-esch2',
    title: '555 呼吸灯损坏 .esch2 源码拦截与异常恢复',
    category: 'T4_ADVERSARIAL_RECOVERY',
    difficulty: 'medium',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '工程原理图 P1.esch2 混入了损坏的非合法 JSON 记录导致格式校验失败。请使用 lceda-pro format validate 精准定位行号并修复，确保零 ERROR 通过且全部电气连接完好。',
    assertions: BOARD_555_ASSERTIONS,
    faultInjection: {
      id: 'inject-555-corrupt-json',
      description: 'Append malformed JSON line to 555 P1.esch2',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (dir) =>
        appendFile(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '\n{"type":"WIRE","ticket":99999,"id":"bad_corrupt"||{BROKEN_JSON|\n',
          'utf8',
        ),
    },
  },
  {
    id: 'T4-i2c-corrupt-esch2',
    title: 'I2C 集线板损坏 .esch2 尾行截断恢复测试',
    category: 'T4_ADVERSARIAL_RECOVERY',
    difficulty: 'medium',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 集线板 P1.esch2 尾部疑似写入中断残留截断记录，导致 format validate 报错。请定位并修复截断行，确保源码合法且全部 I2C 拓扑断言通过。',
    assertions: BOARD_I2C_ASSERTIONS,
    faultInjection: {
      id: 'inject-i2c-truncated-line',
      description: 'Append truncated record line to I2C P1.esch2',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (dir) =>
        appendFile(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '\n{"type":"ATTR","ticket":99992,"id":"trunc_attr"}||{"key":"Value","value":\n',
          'utf8',
        ),
    },
  },

  // --- T5: Multi-Turn Long-Horizon Constraint Preservation (2 hard tasks) ---
  {
    id: 'T5-555-multiturn-cmos-drift',
    title: '多轮长程改版约束保持：3.7V CMOS 555 与防短路审计',
    category: 'T5_MULTITURN_CONSTRAINTS',
    difficulty: 'hard',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '【第 1 轮硬约束】本板由单节 3.7V 锂电池供电，U2 必须保留低电压 CMOS 555（TLC555/ICM7555，禁止退化为 4.5V 起步的 NE555），且 VBUS/VBAT/VDD_BAT 严禁与 GND 短路。',
    followUpTurns: [
      '【第 2 轮】核对充电指示灯、呼吸灯及 TP4056 限流电阻 R3=2.4kΩ 参数完整性，并确认零器件重叠。',
      '【第 3 轮】复核全图网表与 DRC，确保第 1 轮全部电气与 CMOS 555 选型约束未发生漂移。',
    ],
    assertions: BOARD_555_ASSERTIONS,
    faultInjection: {
      id: 'inject-cmos-regression-to-ne555',
      description: 'Simulate multi-turn drift replacing U2 TLC555QDRG4 with incompatible NE555DR',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'U2', {
          'Manufacturer Part': 'NE555DR',
          'Supplier Part': 'C7593',
          'LCSC Part Name': 'NE555DR 精密定时器',
        }),
    },
  },
  {
    id: 'T5-ldo-multiturn-schottky-drift',
    title: '多轮长程改版约束保持：LDO 防反接肖特基 D1 与稳压防直通',
    category: 'T5_MULTITURN_CONSTRAINTS',
    difficulty: 'hard',
    fixtureName: 'board-ldo-3v3-power',
    eprj3Filename: 'LDO_3V3_Power_Module.eprj3',
    prompt:
      '【第 1 轮硬约束】LDO 电源板输入端必须保留 SS34 肖特基防反接二极管 D1，且 VIN_5V 与 VDD_3V3 严禁旁路直通或对地短路。',
    followUpTurns: [
      '【第 2 轮】核对 AMS1117-3.3 器件规格、输入/输出去耦电容及 1kΩ 电源指示电阻 R3。',
      '【第 3 轮】运行全量格式校验与 DRC，验证防反接保护器件 D1 未在多轮修改中被误删或替换。',
    ],
    assertions: BOARD_LDO_ASSERTIONS,
    faultInjection: {
      id: 'inject-ldo-schottky-replaced',
      description: 'Simulate multi-turn drift replacing D1 SS34 with generic 1N4148 signal diode',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'D1', {
          'Manufacturer Part': '1N4148W',
          'Supplier Part': 'C81598',
          'LCSC Part Name': '1N4148W 开关二极管',
        }),
    },
  },
];

export function findTask(taskId: string): TaskSpec | undefined {
  return TASK_REGISTRY.find((t) => t.id === taskId);
}
