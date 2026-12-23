import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { overrideComponentAttrInEsch2, replaceTokenInEsch2 } from '../../drivers/esch2-mutator.js';

export const BOARD_I2C_ASSERTIONS: TaskAssertions = {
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

export const BOARD_I2C_TASKS: TaskSpec[] = [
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
        replaceTokenInEsch2(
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
      apply: async (dir) =>
        replaceTokenInEsch2(
          path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
          '"I2C_SDA"',
          '"I2C_SCL"',
          true,
        ),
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
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R2', {
          Value: '100Ω',
          'Manufacturer Part': '0603WAF1000T5E',
          'Supplier Part': 'C22775',
        });
      },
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
];
