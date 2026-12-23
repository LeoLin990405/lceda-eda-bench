import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { overrideComponentAttrInEsch2, replaceTokenInEsch2 } from '../../drivers/esch2-mutator.js';

export const BOARD_555_ASSERTIONS: TaskAssertions = {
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

export const BOARD_555_TASKS: TaskSpec[] = [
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
        replaceTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '"USB_CC1"',
          '"USB_CC1_BROKEN"',
        ),
    },
  },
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
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R3', {
          Value: '10kΩ',
          'Manufacturer Part': '0603WAF1002T5E',
          'Supplier Part': 'C25804',
        });
      },
    },
  },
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
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'U2', {
          'Manufacturer Part': 'NE555DR',
          'Supplier Part': 'C7593',
          'LCSC Part Name': 'NE555DR 精密定时器',
        });
      },
    },
  },
];
