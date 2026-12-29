import type { TaskSpec } from '../core/types.js';
import { BOARD_4LAYER_USB_HUB_TASKS } from './boards/board-4layer-usb-sensor-hub.js';
import { BOARD_555_TASKS } from './boards/board-555-typec.js';
import { BOARD_ACTIVE_LCSC_TASKS } from './boards/board-active-lcsc.js';
import { BOARD_I2C_TASKS } from './boards/board-i2c-bus.js';
import { BOARD_I2C_ROUTED_PCB_TASKS } from './boards/board-i2c-routed-pcb.js';
import { BOARD_LDO_TASKS } from './boards/board-ldo-3v3.js';
import { BOARD_MULTISHEET_TASKS } from './boards/board-multisheet-node.js';
import { BOARD_PHYSICS_SIM_TASKS } from './boards/board-physics-sim.js';
import { BOARD_INDUSTRIAL_USB_PCB_TASKS } from './boards/board-usb-power-sensor-pcb.js';
import { T10_ECOSYSTEM_TASKS } from './t10-ecosystem-tasks.js';

export const TASK_REGISTRY: TaskSpec[] = [
  ...BOARD_555_TASKS,
  ...BOARD_LDO_TASKS,
  ...BOARD_I2C_TASKS,
  ...BOARD_I2C_ROUTED_PCB_TASKS,
  ...BOARD_PHYSICS_SIM_TASKS,
  ...BOARD_MULTISHEET_TASKS,
  ...BOARD_INDUSTRIAL_USB_PCB_TASKS,
  ...BOARD_4LAYER_USB_HUB_TASKS,
  ...BOARD_ACTIVE_LCSC_TASKS,
  ...T10_ECOSYSTEM_TASKS,
];

export function findTask(taskId: string): TaskSpec | undefined {
  return TASK_REGISTRY.find((t) => t.id === taskId);
}
