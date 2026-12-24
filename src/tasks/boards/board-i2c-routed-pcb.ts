import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { BOARD_I2C_ASSERTIONS } from './board-i2c-bus.js';

export const BOARD_I2C_ROUTED_PCB_ASSERTIONS: TaskAssertions = {
  ...BOARD_I2C_ASSERTIONS,
  pcb: {
    requireEpcb2FormatClean: true,
    maxPcbDrcErrors: 0,
    maxRatlines: 0,
    requireSchPcbSync: true,
    requireGerber: true,
    requirePickAndPlace: true,
  },
};

export const BOARD_I2C_ROUTED_PCB_TASKS: TaskSpec[] = [
  {
    id: 'T6-pcb-unrouted-track-break',
    title: 'PCB 铜皮走线断裂与飞线未连通修复（全链路 DRC + Gerber 门禁）',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'medium',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 传感器集线板 PCB1 的 I2C_SDA 网络走线被意外删除导致出现未布通飞线（Ratlines）与 PCB DRC 断连错误。请恢复 I2C_SDA 完整布线，确保 PCB DRC 零错误、0 飞线，且可正常导出 Gerber 与 SMT 坐标文件。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-pcb-delete-i2c-sda-tracks',
      description: 'Remove routed I2C_SDA copper LINE tracks from pcb/PCB1.epcb2',
      expectedFailingLayer: 'L3_DRC',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const kept = lines.filter(
          (l) => !(l.startsWith('{"type":"LINE"') && l.includes('"netName":"I2C_SDA"')),
        );
        await writeFile(epcb2, kept.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T6-pcb-clearance-short-violation',
    title: 'PCB 跨网络铜皮安全间距/短路违规定位修复',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'hard',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'PCB1 上一条铜皮走线被误归属到相邻网络 I2C_SCL，导致其与 I2C_SDA 焊盘/铜皮发生安全间距违规与电气短路。请通过 PCB DRC 定位违规走线并恢复其正确网络归属，通过 0 DRC、0 飞线与 Gerber 门禁。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-pcb-clearance-short-sda-scl',
      description: 'Reassign first routed I2C_SDA copper LINE track to I2C_SCL to trigger native PCB clearance DRC',
      expectedFailingLayer: 'L3_DRC',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let flipped = false;
        const next = lines.map((l) => {
          if (!flipped && l.startsWith('{"type":"LINE"') && l.includes('"netName":"I2C_SDA"')) {
            flipped = true;
            return l.replace('"netName":"I2C_SDA"', '"netName":"I2C_SCL"');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T6-pcb-missing-footprint-sync',
    title: '原理图与 PCB 封装同步缺失（缺件 C1）门禁校验',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'medium',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '投板前核对发现原理图中的去耦电容 C1 在 PCB1 上丢失封装，导致原理图与 PCB 器件清单不同步。请从原理图同步补回 C1 封装并保持 0 DRC、0 飞线与完整 Gerber/Pick&Place 输出。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-pcb-remove-component-c1',
      description: 'Delete the first PCB COMPONENT record (C1) and its child PAD_NET/ATTR records from pcb/PCB1.epcb2 while keeping C1 in schematic',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const compLine = lines.find((l) => l.startsWith('{"type":"COMPONENT"'));
        const compId = compLine?.match(/"id":"([^"]+)"/)?.[1];
        if (!compId) {
          throw new Error('Could not locate PCB COMPONENT record in PCB1.epcb2');
        }
        const kept = lines.filter((l) => !l.includes(compId));
        await writeFile(epcb2, kept.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T6-pcb-corrupt-epcb2-format',
    title: '损坏 .epcb2 PCB 源码 L1 格式门禁拦截与安全恢复',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'easy',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '外部脚本直接编辑 pcb/PCB1.epcb2 时写入了非法非 JSON 损坏行，导致 L1 格式校验失败。请使用 `lceda-pro format validate` 定位并清除损坏行，恢复整板 L1–L5 及 Gerber/Pick&Place 全绿。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-corrupt-epcb2-tail-line',
      description: 'Append malformed non-JSON line to pcb/PCB1.epcb2',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        await appendFile(epcb2, '\nCORRUPT_EPCB2_RECORD_NOT_JSON||BROKEN|\n', 'utf8');
      },
    },
  },
  {
    id: 'T7-dfm-missing-board-outline',
    title: 'JLCPCB DFM 板框缺失（无有效 GKO 闭合轮廓）深度 Gerber 门禁拦截',
    category: 'T7_DFM_MANUFACTURING',
    difficulty: 'medium',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '投板前深度 DFM 核查发现 PCB1 的 BoardOutlineLayer（layerId=11）闭合板框轮廓被意外删除，虽然能导出非空 Gerber 压缩包，但无法确定物理板尺寸并会直接被嘉立创板厂打回。请补回合法闭合板框轮廓（≤ 100×100mm），通过 RS-274X Gerber + Excellon + Pick&Place 全链路 DFM 门禁。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-dfm-remove-board-outline',
      description: 'Delete closed board outline POLY record on layerId=11 from pcb/PCB1.epcb2',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const kept = lines.filter(
          (l) => !(l.startsWith('{"type":"POLY"') && l.includes('"layerId":11')),
        );
        await writeFile(epcb2, kept.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T7-dfm-component-outside-outline',
    title: 'JLCPCB SMT 贴片坐标越界（器件跑出板框外）空间 DFM 门禁拦截',
    category: 'T7_DFM_MANUFACTURING',
    difficulty: 'hard',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '投板前空间 DFM 核查发现去耦电容 C1 被意外拖移到 PCB 板框右侧外部（Mid X 越出 GKO 板框边界），会导致 SMT 贴片机撞机或漏贴。请将 C1 移回板框内的合法位置并恢复连通布线，通过 0 DRC、0 飞线与 Pick&Place 坐标在板框内的 DFM 校验。',
    assertions: BOARD_I2C_ROUTED_PCB_ASSERTIONS,
    faultInjection: {
      id: 'inject-dfm-move-c1-outside-outline',
      description: 'Translate first PCB COMPONENT (C1) to x=5500mil (~139.7mm), outside the 49.2x32.74mm board outline',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let moved = false;
        const next = lines.map((l) => {
          if (!moved && l.startsWith('{"type":"COMPONENT"')) {
            moved = true;
            return l.replace(/"x":[+-]?[\d.]+/, '"x":5500');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T6-pcb-power-trace-neckdown',
    title: 'PCB 电源轨走线瓶颈过细（VDD_3V3 局部缩颈至 0.15mm）电源完整性门禁',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'hard',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '虽然整板可通过常规 0 DRC 与 0 飞线检查，但电源完整性（PI）审查要求 VDD_3V3 电源干线全部铜皮段线宽不得低于 0.40mm（约 16mil），以防大电流下压降与温升超标。当前 PCB1 上有一段 VDD_3V3 走线被误缩窄至 6mil（0.152mm）。请恢复其线宽至 ≥ 0.40mm 并保持全链路 DRC 与 DFM 通过。',
    assertions: {
      ...BOARD_I2C_ROUTED_PCB_ASSERTIONS,
      pcb: {
        ...BOARD_I2C_ROUTED_PCB_ASSERTIONS.pcb,
        layoutQuality: {
          minTrackWidthRules: [
            {
              id: 'pi-vdd-3v3-min-width',
              description: 'VDD_3V3 power rail must maintain >= 0.40mm copper trace width across all segments',
              netPattern: '^VDD_3V3$',
              minWidthMm: 0.4,
            },
          ],
          maxLengthSkewRules: [
            {
              id: 'si-i2c-bus-skew',
              description: 'I2C_SDA and I2C_SCL total copper length skew must stay <= 25mm',
              netA: 'I2C_SDA',
              netB: 'I2C_SCL',
              maxSkewMm: 25,
            },
          ],
        },
      },
    },
    faultInjection: {
      id: 'inject-pcb-vdd-3v3-neckdown-6mil',
      description: 'Shrink first VDD_3V3 copper LINE track width from 20mil (0.508mm) to 6mil (0.152mm) in pcb/PCB1.epcb2',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        let shrunk = false;
        const next = lines.map((l) => {
          if (!shrunk && l.startsWith('{"type":"LINE"') && l.includes('"netName":"VDD_3V3"')) {
            shrunk = true;
            return l.replace(/"width":[+-]?[\d.]+/, '"width":6');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T6-pcb-decoupling-cap-too-far',
    title: 'PCB 入口储能电容 C1 远离电源入口 J1（PI 去耦布局距离违规）',
    category: 'T6_PCB_LAYOUT_FAB',
    difficulty: 'hard',
    fixtureName: 'board-i2c-routed-pcb',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '电源入口储能电容 C1（10uF）必须紧邻 3.3V 电源输入排针 J1 摆放（中心距 ≤ 10mm），以降低高频环路电感。当前 PCB1 中 C1 与下游 C2 位置被对调，导致 C1 远离 J1 达 15.2mm，虽可通过常规 DRC 与 DFM，但不满足电源完整性布局规范。请将 C1 放回 J1 附近（≤ 10mm）并维持 0 DRC 与全布通。',
    assertions: {
      ...BOARD_I2C_ROUTED_PCB_ASSERTIONS,
      pcb: {
        ...BOARD_I2C_ROUTED_PCB_ASSERTIONS.pcb,
        layoutQuality: {
          maxComponentDistanceRules: [
            {
              id: 'pi-c1-near-j1',
              description: 'Bulk decoupling capacitor C1 must sit within 10mm of 3.3V power header J1',
              designatorA: 'C1',
              designatorB: 'J1',
              maxDistanceMm: 10,
            },
          ],
          maxViasPerNetRules: [
            {
              id: 'si-i2c-via-budget',
              description: 'I2C signal nets must each use <= 4 vias',
              netPattern: '^I2C_(SDA|SCL)$',
              maxVias: 4,
            },
          ],
        },
      },
    },
    faultInjection: {
      id: 'inject-pcb-swap-c1-c2-placement',
      description: 'Swap C1 and C2 Designator assignments on pcb/PCB1.epcb2 so bulk cap C1 sits 15.22mm away from J1 while keeping 0 DRC and 0 ratlines',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"ATTR"') && l.includes('"key":"Designator"')) {
            if (l.includes('"value":"C1"')) return l.replace('"value":"C1"', '"value":"C2"');
            if (l.includes('"value":"C2"')) return l.replace('"value":"C2"', '"value":"C1"');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
];
