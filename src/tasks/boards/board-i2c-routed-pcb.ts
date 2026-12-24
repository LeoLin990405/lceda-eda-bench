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
];
