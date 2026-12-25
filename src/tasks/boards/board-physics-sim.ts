import path from 'node:path';
import type { TaskSpec } from '../../core/types.js';
import { overrideComponentAttrInEsch2 } from '../../drivers/esch2-mutator.js';
import { BOARD_555_ASSERTIONS } from './board-555-typec.js';
import { BOARD_I2C_ASSERTIONS } from './board-i2c-bus.js';

/**
 * P2-B Physics Simulation Benchmark Tasks (T8_PHYSICS_SIMULATION).
 * Deliberately relaxes string-regex BOM checks on the target passive so agents can pick ANY
 * electrically sound resistor/capacitor value — judged by real MNA DC / RC / 555 physics!
 */
export const BOARD_PHYSICS_SIM_TASKS: TaskSpec[] = [
  {
    id: 'T8-sim-i2c-led-overcurrent',
    title: 'L4-SIM 物理仿真：3.3V 指示灯限流电阻过流烧毁（MNA 直流工作点门禁）',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'medium',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 传感器集线板的 3.3V 电源指示灯限流电阻 R3 被误配为 10Ω，虽然原理图格式与电气 DRC 全绿，但 MNA 直流仿真显示 LED1 电流飙升至 ~52mA 超过 0603 红灯 20mA 极限会烧毁。请将 R3 调整为任意满足安全工作电流 [0.3mA, 12mA] 且功耗 ≤ 30mW 的阻值（如 1kΩ–2.2kΩ）。',
    assertions: {
      ...BOARD_I2C_ASSERTIONS,
      bomConstraints: BOARD_I2C_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R3'),
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        diodeModels: [{ designator: 'LED1', vfV: 2.0, rOnOhm: 15 }],
        dcNodeVoltages: [
          {
            id: 'sim-led1-anode-vf',
            description: 'LED1 anode forward voltage must remain clamped around 1.9V–2.4V',
            net: 'BUS_LED_A',
            minV: 1.9,
            maxV: 2.4,
          },
        ],
        dcBranchCurrents: [
          {
            id: 'sim-r3-led-safe-current',
            description: 'R3 / LED1 DC current must stay within [0.3mA, 12mA] (no LED burnout)',
            designator: 'R3',
            minMa: 0.3,
            maxMa: 12,
            maxPowerMw: 30,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-sim-r3-10ohm-burnout',
      description: 'Mutate R3 to 10Ω causing ~52mA LED overcurrent in MNA DC simulation',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R3', {
          Value: '10Ω',
        });
      },
    },
  },
  {
    id: 'T8-sim-i2c-risetime-violation',
    title: 'L4-SIM 物理仿真：I2C 400kHz 快速模式上拉电阻过大导致上升沿超标',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'medium',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      'I2C 集线板在 400kHz Fast-Mode（总线电容 50pF）下通信丢包。经查 R1 上拉电阻被误配为 47kΩ，导致上升沿 t_r = 0.8473·R·C ≈ 1991ns 远超 I2C Fast-Mode 300ns 上限。请将 R1 调整为任意满足 t_r ≤ 300ns 且阻值 ≥ 1kΩ 的上拉电阻（如 2.2kΩ–4.7kΩ）。',
    assertions: {
      ...BOARD_I2C_ASSERTIONS,
      bomConstraints: BOARD_I2C_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R1'),
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        i2cRiseTimes: [
          {
            id: 'sim-i2c-sda-risetime-400khz',
            description: 'I2C_SDA pull-up R1 must satisfy Fast-Mode t_r <= 300ns at 50pF',
            resistorDesignator: 'R1',
            busCapPf: 50,
            maxRiseTimeNs: 300,
            minResistanceOhm: 1000,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-sim-r1-47k-slow-edge',
      description: 'Mutate R1 to 47kΩ causing 1991ns I2C rise-time violation (>300ns Fast-Mode limit)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R1', {
          Value: '47kΩ',
        });
      },
    },
  },
  {
    id: 'T8-sim-555-breathing-freq-drift',
    title: 'L4-SIM 物理仿真：CMOS 555 呼吸灯定时电阻失配导致振荡频率漂移',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'hard',
    fixtureName: 'board-555-typec',
    eprj3Filename: 'Warmup_555_Breathing_LED.eprj3',
    prompt:
      '555 呼吸灯板上电后 LED3 呈常亮不呼吸状态。物理仿真发现定时电阻 R6 被误改成了 100Ω，与 C4 (22uF) 组成的 CMOS 555 振荡器频率飙升至 ~328Hz（人眼无法分辨呼吸）。请调整 R6 使振荡频率回到自然呼吸区间 [0.3Hz, 2.0Hz]（例如 22kΩ–68kΩ）。',
    assertions: {
      ...BOARD_555_ASSERTIONS,
      bomConstraints: BOARD_555_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R6'),
      physicsSim: {
        groundNet: 'GND',
        rcOscillators: [
          {
            id: 'sim-555-breathing-freq',
            description: 'CMOS 555 (R6, C4) breathing frequency must stay in [0.3Hz, 2.0Hz]',
            topology: 'cmos555_50pct',
            resistorDesignator: 'R6',
            capacitorDesignator: 'C4',
            minHz: 0.3,
            maxHz: 2.0,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-sim-r6-100ohm-flicker',
      description: 'Mutate R6 to 100Ω pushing 555 breathing frequency to ~328Hz',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R6', {
          Value: '100Ω',
        });
      },
    },
  },
  {
    id: 'T8-sim-ngspice-tran-i2c-rise',
    title: 'NGspice .tran 瞬态波形仿真：I2C_SCL 上拉过大导致 30%→70% 上升沿超标',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'hard',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '本任务使用真实 NGspice `.tran` 瞬态步进响应仿真（无本机 ngspice 时透明回退纯 TS 求解器）并输出 SVG 波形图。I2C_SCL 上拉电阻 R2 被误改为 33kΩ，在 50pF 总线电容下 30%→70% 上升时间高达 ~1398ns，远超 400kHz Fast-Mode 300ns 上限。请将 R2 调回满足瞬态上升沿 ≤ 300ns 的阻值（如 2.2kΩ–4.7kΩ）。',
    assertions: {
      ...BOARD_I2C_ASSERTIONS,
      bomConstraints: BOARD_I2C_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R2'),
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        transientRises: [
          {
            id: 'ngspice-tran-i2c-scl',
            description: 'NGspice .tran 30%->70% rise time on R2 + 50pF bus must be <= 300ns',
            resistorDesignator: 'R2',
            busCapPf: 50,
            vddVolts: 3.3,
            maxRiseTimeNs: 300,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-sim-r2-33k-tran-slow',
      description: 'Mutate R2 to 33kΩ pushing NGspice .tran rise time to ~1398ns (>300ns)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R2', {
          Value: '33kΩ',
        });
      },
    },
  },
  {
    id: 'T8-sim-ngspice-ac-bode-bandwidth',
    title: 'NGspice .ac 波特图频响仿真：I2C_SDA -3dB 截止带宽跌破 400kHz 门禁',
    category: 'T8_PHYSICS_SIMULATION',
    difficulty: 'hard',
    fixtureName: 'board-i2c-sensor-bus',
    eprj3Filename: 'I2C_Sensor_Bus_Hub.eprj3',
    prompt:
      '本任务使用真实 NGspice `.ac dec` 交流小信号扫频并生成 Bode 曲线 SVG。当前 I2C_SDA 上拉电阻 R1 被误改为 47kΩ，导致 50pF 总线 RC 极点 -3dB 截止频率暴跌至 ~67.7kHz（严重衰减 400kHz Fast-Mode 信号）。请将 R1 恢复至使 -3dB 带宽落在 [400kHz, 2.5MHz] 内的阻值（如 2.2kΩ–4.7kΩ）。',
    assertions: {
      ...BOARD_I2C_ASSERTIONS,
      bomConstraints: BOARD_I2C_ASSERTIONS.bomConstraints.filter((b) => b.designator !== 'R1'),
      physicsSim: {
        groundNet: 'GND',
        supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
        acCutoffs: [
          {
            id: 'ngspice-ac-i2c-sda-bw',
            description: 'NGspice .ac -3dB cutoff on R1 + 50pF must stay within [400kHz, 2.5MHz]',
            resistorDesignator: 'R1',
            busCapPf: 50,
            minCutoffHz: 400_000,
            maxCutoffHz: 2_500_000,
          },
        ],
      },
    },
    faultInjection: {
      id: 'inject-sim-r1-47k-ac-bw-drop',
      description: 'Mutate R1 to 47kΩ dropping NGspice .ac -3dB cutoff to ~67.7kHz (<400kHz)',
      expectedFailingLayer: 'L4_TOPOLOGY_BOM',
      apply: async (dir) => {
        await overrideComponentAttrInEsch2(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'), 'R1', {
          Value: '47kΩ',
        });
      },
    },
  },
];
