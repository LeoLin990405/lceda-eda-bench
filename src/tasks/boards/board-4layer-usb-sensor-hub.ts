import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskAssertions, TaskSpec } from '../../core/types.js';
import { BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS } from './board-usb-power-sensor-pcb.js';

export const BOARD_4LAYER_USB_HUB_ASSERTIONS: TaskAssertions = {
  ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS,
  pcb: {
    ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!,
    layoutQuality: {
      ...BOARD_INDUSTRIAL_USB_PCB_ASSERTIONS.pcb!.layoutQuality!,
      requiredPourRules: [
        {
          id: '4l-inner1-gnd-plane',
          description: 'Inner1 (layerId=15) must retain >= 1500mm^2 poured GND reference plane',
          netPattern: '^GND$',
          layerId: 15,
          minAreaMm2: 1500,
          requirePouredResult: true,
        },
        {
          id: '4l-inner2-vdd3v3-plane',
          description: 'Inner2 (layerId=16) must retain >= 1500mm^2 poured VDD_3V3 power plane',
          netPattern: '^VDD_3V3$',
          layerId: 16,
          minAreaMm2: 1500,
          requirePouredResult: true,
        },
      ],
      refPlaneSplitRules: [
        {
          id: '4l-usb-inner1-gnd-ref',
          description: 'Top-layer USB_DP/USB_DM must route continuously over Inner1 (L15) GND reference plane',
          netPattern: '^USB_D[PM]$',
          signalLayerId: 1,
          refNet: 'GND',
          refLayerId: 15,
          maxUnreferencedMm: 1.0,
          requirePouredResult: true,
        },
      ],
    },
  },
};

export const BOARD_4LAYER_USB_HUB_TASKS: TaskSpec[] = [
  {
    id: 'T10-4L-inner1-gnd-plane-split',
    title: '4 层板 Inner1（L15）参考地平面分割缝导致高速 USB 跨分割（polygon-clipping EMC 门禁）',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层板叠层规范要求 Inner1（layerId=15）的 GND 参考地平面完整覆盖顶层 USB_DP/USB_DM 差分区域（无参考悬空段 ≤ 1.0mm）。当前 Inner1 的 GND 覆铜左边界被误缩至 X=650mil，虽整层面积仍达 2,089mm²（>1500mm²）且 0 DRC / 0 飞线，但高速 USB 差分线已跨过 Inner1 地平面缺口。请恢复 Inner1 GND 覆铜至 ["R",25,25,2550,1682,0,0] 并通过全链路门禁。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-retract-inner1-gnd',
      description: 'Retract Inner1 (layerId=15) GND_PLANE_INNER1 left boundary from X=25mil to X=650mil leaving 2089mm^2 while splitting ref plane under USB_DP/USB_DM',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const txt = await readFile(epcb2, 'utf8');
        const mutated = txt.replace(
          '"name":"GND_PLANE_INNER1","order":0,"path":[["R",25,25,2550,1682,0,0]]',
          '"name":"GND_PLANE_INNER1","order":0,"path":[["R",650,25,1925,1682,0,0]]',
        );
        await writeFile(epcb2, mutated, 'utf8');
      },
    },
  },
  {
    id: 'T10-4L-inner2-pwr-plane-deleted',
    title: '4 层板 Inner2（L16）VDD_3V3 内电层覆铜平面缺失门禁',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '4 层板电源分配网络（PDN）要求 Inner2（layerId=16）保留 ≥ 1500mm² 的 VDD_3V3 实心内电层覆铜以降低电源平面阻抗。当前 Inner2 的 VDD3V3_PLANE_INNER2 覆铜被误删，虽无飞线且 DRC 为 0，但破坏了 4 层 PDN 设计。请恢复 Inner2 VDD_3V3 实心覆铜并通过全链路门禁。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-delete-inner2-pwr-pour',
      description: 'Remove Inner2 (layerId=16) VDD3V3_PLANE_INNER2 POUR and POURED records while keeping 0 DRC and 0 ratlines',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const kept = lines.filter(
          (l) => !l.includes('"name":"VDD3V3_PLANE_INNER2"') && !l.includes('"982dc6dde25c8e7a"'),
        );
        for (let i = kept.length - 1; i >= 0; i--) {
          if (kept[i] && kept[i]!.trim().length > 0) {
            kept[i] = kept[i]!.replace(/\|$/, '');
            break;
          }
        }
        await writeFile(epcb2, kept.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-4L-stackup-auto-impedance-drift',
    title: '4 层板自动叠层解析（useBoardStackup）驱动 IPC-2141 90Ω USB 差分阻抗门禁',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'hard',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '本任务不手写固定介质厚度，而是由裁判器自动读取 4 层板真实叠层参数（eda.pcb_Layer.getStackup()，JLC04161H-7628 叠层 H=0.21mm, Er=4.6），再按 IPC-2141 / Hammerstad-Jensen 计算 USB_DP/USB_DM 差分阻抗并要求保持在 90Ω ±15% 窗口内。当前 USB_DP 全部顶层铜皮被误改窄至 5.2mil（满足 ≥5mil DRC 线宽规则且 0 DRC / 0 飞线），但自动叠层差分阻抗已漂移至 ~114Ω（超出 [76.5, 103.5]Ω）。请将 USB_DP 线宽恢复至 8mil 并通过全部门禁。',
    assertions: {
      ...BOARD_4LAYER_USB_HUB_ASSERTIONS,
      pcb: {
        ...BOARD_4LAYER_USB_HUB_ASSERTIONS.pcb!,
        layoutQuality: {
          ...BOARD_4LAYER_USB_HUB_ASSERTIONS.pcb!.layoutQuality!,
          diffPairRules: [],
          impedanceRules: [
            {
              id: '4l-auto-stackup-usb-90ohm',
              description: 'USB_DP/USB_DM Z_diff computed from auto-parsed 4-layer stackup must stay within 90Ω ±15%',
              netPos: 'USB_DP',
              netNeg: 'USB_DM',
              targetDiffOhm: 90,
              tolerancePct: 15,
              spacingMm: 0.15,
              mode: 'microstrip',
              useBoardStackup: true,
            },
          ],
        },
      },
    },
    faultInjection: {
      id: 'inject-4l-usb-dp-5p2mil',
      description: 'Narrow USB_DP top traces from 8mil to 5.2mil (>= 5mil DRC floor, 0 PCB DRC errors) triggering auto-stackup IPC-2141 impedance failure (~114Ω > 103.5Ω)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const next = lines.map((l) => {
          if (l.startsWith('{"type":"LINE"') && l.includes('"netName":"USB_DP"')) {
            return l.replace(/"width":[+-]?[\d.]+/, '"width":5.2');
          }
          return l;
        });
        await writeFile(epcb2, next.join('\n'), 'utf8');
      },
    },
  },
  {
    id: 'T10-4L-kicad-epcb2-schema-corruption',
    title: 'KiCad 迁移工程 .epcb2 常见上游 Schema 缺损（非法 FOOTPRINT PART + 空 RULE_SELECTOR）拦截与修复',
    category: 'T10_INDUSTRIAL_SI_PI_EMC',
    difficulty: 'medium',
    fixtureName: 'board-4layer-usb-sensor-hub',
    eprj3Filename: 'USB_4Layer_Sensor_Hub.eprj3',
    prompt:
      '通过外部工具（如 kicad-to-easyeda-eprj3）迁移生成的 PCB1.epcb2 可能残留空的 RULE_SELECTOR 记录，导致嘉立创专业版 L1 format validate 报 SCHEMA_REQUIRED 错误。请清理非法空 RULE_SELECTOR 记录并通过 L1–L5 全链路门禁。',
    assertions: BOARD_4LAYER_USB_HUB_ASSERTIONS,
    faultInjection: {
      id: 'inject-4l-kicad-empty-rule-selector',
      description: 'Inject empty RULE_SELECTOR stub matching upstream kicad-to-easyeda-eprj3 v1.0.9 schema bug',
      expectedFailingLayer: 'L1_FORMAT',
      apply: async (sandboxDir) => {
        const epcb2 = path.join(sandboxDir, 'pcb', 'PCB1.epcb2');
        const lines = (await readFile(epcb2, 'utf8')).split(/\r?\n/);
        const pcbMetaIdx = lines.findIndex((l) => l.startsWith('{"type":"META"') && l.includes('"title":"PCB1"'));
        const badLine = '{"type":"RULE_SELECTOR","ticket":9999,"id":"[\\"RULE_SELECTOR\\",[\\"NET\\",\\"\\"]]"}||{}|';
        if (pcbMetaIdx >= 0) lines.splice(pcbMetaIdx + 1, 0, badLine);
        await writeFile(epcb2, lines.join('\n'), 'utf8');
      },
    },
  },
];
