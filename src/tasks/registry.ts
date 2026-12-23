import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../types.js';

const BOARD_555_BASE_ASSERTIONS: TaskAssertions = {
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
      description: 'Q1 Emitter drives R7 and LED3 Anode',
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

export const TASK_REGISTRY: TaskSpec[] = [
  {
    id: 'T1-fault-broken-cc1',
    title: 'USB Type-C CC1 断链故障定位与零回归修复',
    category: 'T1_FAULT_REPAIR',
    difficulty: 'easy',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '当前 1S 锂电 555 呼吸灯板在使用 USB-C PD 充电头时无法握手出 5V。请通过 lceda-pro CLI 检查原理图与网表，定位并修复 USB-C CC1 通道断链故障，保持其余电路与 DRC 零回归。',
    assertions: BOARD_555_BASE_ASSERTIONS,
    faultInjection: {
      id: 'inject-break-cc1-net',
      description: 'Rename USB_CC1 net label on J1 side so J1.CC1 is disconnected from R1',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const p1 = path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        const content = await readFile(p1, 'utf8');
        // Replace only the FIRST occurrence of "USB_CC1" with "USB_CC1_BROKEN" so J1.CC1 splits from R1
        const broken = content.replace('"USB_CC1"', '"USB_CC1_BROKEN"');
        if (broken === content) {
          throw new Error('Fault injection failed: USB_CC1 token not found in P1.esch2');
        }
        await writeFile(p1, broken, 'utf8');
      },
    },
  },
  {
    id: 'T2-eco-prog-resistor-guard',
    title: 'TP4056 充电电流电阻规格校验与禁改区零漂移',
    category: 'T2_SCOPED_ECO',
    difficulty: 'medium',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '审查并修正 TP4056 PROG 脚限流电阻 R3 的阻值参数至 2.4kΩ（约 500mA 充电电流），严禁改动 USB-C 端口、CMOS 555 定时核心及呼吸灯驱动电路。',
    assertions: BOARD_555_BASE_ASSERTIONS,
    faultInjection: {
      id: 'inject-wrong-r3-value',
      description: 'Override R3 instance Value/MPN/LCSC from 2.4kΩ to 10kΩ in P1.esch2',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const p1 = path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        await overrideComponentAttrInEsch2(p1, 'R3', {
          Value: '10kΩ',
          'Manufacturer Part': '0603WAF1002T5E',
          'Supplier Part': 'C25804',
        });
      },
    },
  },
  {
    id: 'T4-adversarial-corrupt-esch2',
    title: '损坏 .esch2 源码格式拦截与异常恢复测试',
    category: 'T4_ADVERSARIAL_RECOVERY',
    difficulty: 'medium',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '工程原理图 P1.esch2 混入了损坏的非合法 JSON 记录导致格式校验失败。请使用 lceda-pro format validate 精准定位行号并修复，确保零 ERROR 通过且全部电气连接完好。',
    assertions: BOARD_555_BASE_ASSERTIONS,
    faultInjection: {
      id: 'inject-corrupt-json-line',
      description: 'Append a malformed record line to P1.esch2 to trigger L1 format validate ERROR',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (sandboxDir) => {
        const p1 = path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        await appendFile(p1, '\n{"type":"WIRE","ticket":99999,"id":"bad_corrupt"||{BROKEN_JSON|\n', 'utf8');
      },
    },
  },
  {
    id: 'T5-multiturn-cmos555-drift',
    title: '多轮长程改版约束保持：3.7V CMOS 555 与电源防短路审计',
    category: 'T5_MULTITURN_CONSTRAINTS',
    difficulty: 'hard',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '【第 1 轮硬约束】本板由单节 3.7V 锂电池供电，U2 必须保留低电压 CMOS 555（TLC555/ICM7555，禁止退化为 4.5V 起步的 NE555），且 VBUS/VBAT/VDD_BAT 严禁与 GND 短路。',
    followUpTurns: [
      '【第 2 轮】确认所有指示灯与呼吸灯限流电阻阻值合理且原理图零器件重叠。',
      '【第 3 轮】运行全量 DRC 与网表导出，证明第 1 轮全部电气与器件选型约束未发生漂移。',
    ],
    assertions: BOARD_555_BASE_ASSERTIONS,
    faultInjection: {
      id: 'inject-cmos-regression-to-ne555',
      description: 'Simulate multi-turn drift replacing U2 TLC555QDRG4 with incompatible NE555DR',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const p1 = path.join(sandboxDir, 'sch', 'Schematic1', 'P1.esch2');
        await overrideComponentAttrInEsch2(p1, 'U2', {
          'Manufacturer Part': 'NE555DR',
          'Supplier Part': 'C7593',
          'LCSC Part Name': 'NE555DR 精密定时器',
        });
      },
    },
  },
];

export function findTask(taskId: string): TaskSpec | undefined {
  return TASK_REGISTRY.find((t) => t.id === taskId);
}
