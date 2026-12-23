import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import {
  overrideComponentAttrInEsch2,
  replaceLastTokensInEsch2,
} from '../../drivers/esch2-mutator.js';

export const BOARD_LDO_ASSERTIONS: TaskAssertions = {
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

export const BOARD_LDO_TASKS: TaskSpec[] = [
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
      description: 'Disconnect J2.2 wire + Power flag from VDD_3V3',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) =>
        replaceLastTokensInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '"VDD_3V3"',
          '"VDD_3V3_OPEN"',
          3,
        ),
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
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R3', {
          Value: '100kΩ',
          'Manufacturer Part': '0603WAF1003T5E',
          'Supplier Part': 'C25803',
        });
      },
    },
  },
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
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'D1', {
          'Manufacturer Part': '1N4148W',
          'Supplier Part': 'C81598',
          'LCSC Part Name': '1N4148W 开关二极管',
        });
      },
    },
  },
];
