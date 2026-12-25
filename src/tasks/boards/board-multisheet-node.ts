import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { overrideComponentAttrInEsch2, replaceTokenInEsch2 } from '../../drivers/esch2-mutator.js';

export const BOARD_MULTISHEET_ASSERTIONS: TaskAssertions = {
  requiredDesignators: [
    // Sheet 1 (P1): USB-C + SS34 + AMS1117-3.3 Power Stage
    'J1', 'R1', 'R2', 'D1', 'C1', 'U1', 'C2', 'C3', 'R3', 'LED1', 'J2',
    // Sheet 2 (P2): Dual-Qwiic I2C Sensor Bus Hub
    'J101', 'C101', 'C102', 'R101', 'R102', 'J102', 'J103', 'R103', 'LED101',
  ],
  immutableDesignators: ['J1', 'D1', 'U1', 'J102', 'J103'],
  connections: [
    {
      id: 'ms-cross-sheet-vdd-3v3',
      description: 'Sheet 1 AMS1117 U1.VOUT feeds Sheet 2 I2C pull-ups R101/R102 & Qwiic headers J102/J103 on shared VDD_3V3',
      mustConnect: [
        { designator: 'U1', pin: 'VOUT' },
        { designator: 'J2', pin: '2' },
        { designator: 'R101', pin: '2' },
        { designator: 'R102', pin: '2' },
        { designator: 'J102', pin: '2' },
        { designator: 'J103', pin: '2' },
      ],
      netNamePattern: '^VDD_3V3$',
    },
    {
      id: 'ms-cross-sheet-gnd',
      description: 'Sheet 1 U1/J1 and Sheet 2 J102/J103/LED101 share global GND return',
      mustConnect: [
        { designator: 'U1', pin: 'GND' },
        { designator: 'J1', pin: 'GND' },
        { designator: 'J102', pin: '1' },
        { designator: 'J103', pin: '1' },
        { designator: 'LED101', pin: 'K' },
      ],
      netNamePattern: '^GND$',
    },
    {
      id: 'ms-p2-i2c-sda',
      description: 'Sheet 2 I2C_SDA connects J101.3, J102.3, J103.3, and R101.1',
      mustConnect: [
        { designator: 'J101', pin: '3' },
        { designator: 'J102', pin: '3' },
        { designator: 'J103', pin: '3' },
        { designator: 'R101', pin: '1' },
      ],
    },
    {
      id: 'ms-p2-i2c-scl',
      description: 'Sheet 2 I2C_SCL connects J101.4, J102.4, J103.4, and R102.1',
      mustConnect: [
        { designator: 'J101', pin: '4' },
        { designator: 'J102', pin: '4' },
        { designator: 'J103', pin: '4' },
        { designator: 'R102', pin: '1' },
      ],
    },
  ],
  noShorts: [
    {
      id: 'ms-no-short-vdd-gnd',
      description: 'Global VDD_3V3 must never short to GND',
      pinA: { designator: 'U1', pin: 'VOUT' },
      pinB: { designator: 'U1', pin: 'GND' },
    },
    {
      id: 'ms-no-short-sda-scl',
      description: 'Sheet 2 I2C_SDA must never short to I2C_SCL',
      pinA: { designator: 'J102', pin: '3' },
      pinB: { designator: 'J102', pin: '4' },
    },
  ],
  bomConstraints: [
    {
      id: 'ms-bom-u1-ldo',
      designator: 'U1',
      description: 'Sheet 1 U1 must remain AMS1117-3.3',
      expectedPattern: 'AMS1117-3\\.3',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'ms-bom-r101-4k7',
      designator: 'R101',
      description: 'Sheet 2 R101 SDA pull-up must be 4.7kΩ',
      expectedPattern: '4\\.7k',
      supplierPartPattern: '^C\\d+$',
    },
    {
      id: 'ms-bom-r102-4k7',
      designator: 'R102',
      description: 'Sheet 2 R102 SCL pull-up must be 4.7kΩ',
      expectedPattern: '4\\.7k',
      supplierPartPattern: '^C\\d+$',
    },
  ],
  allowedDrcWarnRules: ['ATTRMATCHCODE'],
  maxComponentOverlaps: 0,
  requireFormatZeroErrors: true,
};

export const BOARD_MULTISHEET_TASKS: TaskSpec[] = [
  {
    id: 'T9-multisheet-cross-page-power-break',
    title: '多页原理图跨页全局电源轨断链定位修复（P1 LDO → P2 I2C 总线）',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'hard',
    fixtureName: 'board-multisheet-sensor-node',
    eprj3Filename: 'MultiSheet_Sensor_Node.eprj3',
    prompt:
      '本工程为 2 页层次化传感器节点（P1 为 USB-C + AMS1117-3.3 电源页，P2 为双 Qwiic I2C 总线页）。目前 P2 页的全局电源网络名被误改为 VDD_3V3_ISOLATED，导致 P1 的 U1.VOUT 与 P2 的上拉电阻/接口跨页断电。请在 P2.esch2 恢复全局网络名 VDD_3V3，确保两页 20 器件零重叠、0 DRC 与跨页供电连通。',
    assertions: BOARD_MULTISHEET_ASSERTIONS,
    faultInjection: {
      id: 'inject-ms-p2-vdd-rename',
      description: 'Rename global VDD_3V3 net on Sheet 2 (P2.esch2) to VDD_3V3_ISOLATED, severing cross-page power from Sheet 1 U1.VOUT',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await replaceTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P2.esch2'),
          '"VDD_3V3"',
          '"VDD_3V3_ISOLATED"',
          true,
        );
      },
    },
  },
  {
    id: 'T9-multisheet-page2-corrupt-esch2',
    title: '多页原理图第二页（P2.esch2）损坏源码 L1 跨页拦截与安全恢复',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'medium',
    fixtureName: 'board-multisheet-sensor-node',
    eprj3Filename: 'MultiSheet_Sensor_Node.eprj3',
    prompt:
      '多页工程的 P1.esch2 完全正常，但 P2.esch2 尾部被写入了非法非 JSON 损坏行。请使用 `lceda-pro format validate` 逐页排查定位 P2.esch2 损坏行并清理，恢复两页全量 L1–L5 通过。',
    assertions: BOARD_MULTISHEET_ASSERTIONS,
    faultInjection: {
      id: 'inject-ms-p2-corrupt-tail',
      description: 'Append malformed non-JSON line exclusively to Sheet 2 (P2.esch2) while keeping P1.esch2 valid',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (dir) => {
        await appendFile(
          path.join(dir, 'sch', 'Schematic1', 'P2.esch2'),
          '\nCORRUPT_PAGE2_RECORD||INVALID_JSON|\n',
          'utf8',
        );
      },
    },
  },
  {
    id: 'T9-multisheet-cross-page-sim-overcurrent',
    title: '多页原理图 + L4-SIM 联合仿真：P1 供电跨页驱动 P2 LED101 限流过流拦截',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'hard',
    fixtureName: 'board-multisheet-sensor-node',
    eprj3Filename: 'MultiSheet_Sensor_Node.eprj3',
    prompt:
      '两页工程中 P1 的 AMS1117-3.3 通过全局 VDD_3V3 给 P2 的电源指示灯支路（R103 + LED101）供电。当前 P2 页的 R103 被误改成了 10Ω，跨页 MNA 直流仿真显示 LED101 电流飙升至 ~52mA 会烧毁。请仅修复 P2 页的 R103 使跨页支路电流回到 [0.3mA, 12mA] 且不误改 P1 页器件。',
    assertions: {
      ...BOARD_MULTISHEET_ASSERTIONS,
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        diodeModels: [{ designator: 'LED101', vfV: 2.0, rOnOhm: 15 }],
        dcBranchCurrents: [
          {
            id: 'ms-p2-r103-led101-safe-current',
            description: 'Sheet 2 R103 / LED101 current powered from Sheet 1 VDD_3V3 must stay in [0.3mA, 12mA]',
            designator: 'R103',
            minMa: 0.3,
            maxMa: 12,
            maxPowerMw: 30,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-ms-p2-r103-10ohm',
      description: 'Mutate Sheet 2 R103 to 10Ω causing cross-sheet ~52mA LED101 overcurrent in MNA DC solver',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P2.esch2'), 'R103', {
          Value: '10Ω',
        });
      },
    },
  },
  {
    id: 'T9-multisheet-cross-sheet-port-break',
    title: '多页层次化跨页端口校验：P2 页 VDD_3V3 跨页网络标号拼写漂移孤岛拦截',
    category: 'T9_MULTISHEET_SYSTEM',
    difficulty: 'hard',
    fixtureName: 'board-multisheet-sensor-node',
    eprj3Filename: 'MultiSheet_Sensor_Node.eprj3',
    prompt:
      '本 2 页工程要求核心供电轨 VDD_3V3 与 GND 在 P1/P2 两页形成完整的跨页端口连通且零跨页重号器件。当前 P2 页的 VDD_3V3 网络旗标被误拼写为 VDD_3V3_ORPHAN，导致跨页层次化端口校验触发 HIERARCHY_CROSS_SHEET_BREAK。请将 P2 页的供电端口恢复为 VDD_3V3 并保持零跨页重号。',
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
      id: 'inject-ms-p2-vdd3v3-orphan-port',
      description: 'Rename Sheet 2 VDD_3V3 net flags to VDD_3V3_ORPHAN breaking cross-sheet port continuity',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        const p2 = path.join(dir, 'sch', 'Schematic1', 'P2.esch2');
        const txt = await readFile(p2, 'utf8');
        await writeFile(p2, txt.replaceAll('"VDD_3V3"', '"VDD_3V3_ORPHAN"'), 'utf8');
      },
    },
  },
];
