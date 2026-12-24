import type { LayerId, TaskAssertions, TaskCategory, TaskSpec } from './types.js';

export type FuzzFaultFamily = 'auto' | 'value' | 'format' | 'pcb';

export type DeclarativeFaultRecipe =
  | {
      kind: 'override_attr';
      esch2RelPath: string;
      designator: string;
      key: string;
      value: string;
    }
  | {
      kind: 'replace_token';
      esch2RelPath: string;
      from: string;
      to: string;
      occurrence?: 'first' | 'last' | 'all';
    }
  | {
      kind: 'append_line';
      relPath: string;
      line: string;
    }
  | {
      kind: 'delete_pcb_net_tracks';
      epcb2RelPath: string;
      netName: string;
    };

export interface ExternalTaskPackItem {
  id: string;
  title: string;
  category: TaskCategory;
  difficulty: 'easy' | 'medium' | 'hard';
  fixtureName: string;
  eprj3Filename: string;
  prompt: string;
  followUpTurns?: string[];
  assertions: TaskAssertions;
  faultRecipe?: {
    id: string;
    description: string;
    expectedFailingLayer: LayerId;
    recipe: DeclarativeFaultRecipe;
  };
}

export interface FuzzGenerateInput {
  seed: number;
  baseTask: Pick<TaskSpec, 'fixtureName' | 'eprj3Filename' | 'assertions'>;
  esch2RelPath: string;
  epcb2RelPath?: string;
  family?: FuzzFaultFamily;
  /** Routed copper nets available in .epcb2 (used when family selects 'pcb') */
  candidatePcbNets?: string[];
}

/**
 * Deterministic 32-bit PRNG (mulberry32) — identical output across macOS/Linux/Windows.
 */
export function createSeededRng(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  const idx = Math.floor(rng() * items.length);
  return items[Math.min(idx, items.length - 1)]!;
}

/**
 * Pure deterministic anti-contamination task synthesizer (SPEC-01 / INV-SDD-1).
 * Synthesizes a reproducible fault-injected TaskSpec JSON blueprint from any verified
 * golden board spec and integer seed.
 */
export function synthesizeFuzzedTask(input: FuzzGenerateInput): ExternalTaskPackItem {
  const seed = Math.abs(Math.floor(input.seed)) || 1;
  const rng = createSeededRng(seed);
  const { baseTask, esch2RelPath, epcb2RelPath } = input;

  const hasBomConstraints = baseTask.assertions.bomConstraints.length > 0;
  const pcbNets = (input.candidatePcbNets ?? []).filter((n) => n && n.trim().length > 0);
  const hasPcbTracks = Boolean(baseTask.assertions.pcb && epcb2RelPath && pcbNets.length > 0);

  const availableFamilies: Array<'value' | 'format' | 'pcb'> = ['format'];
  if (hasBomConstraints) availableFamilies.unshift('value');
  if (hasPcbTracks) availableFamilies.push('pcb');

  let chosenFamily: 'value' | 'format' | 'pcb';
  if (input.family && input.family !== 'auto') {
    if (input.family === 'pcb' && !hasPcbTracks) {
      throw new Error(`Board "${baseTask.fixtureName}" has no routed PCB tracks for family="pcb".`);
    }
    if (input.family === 'value' && !hasBomConstraints) {
      throw new Error(`Board "${baseTask.fixtureName}" has no BOM constraints for family="value".`);
    }
    chosenFamily = input.family;
  } else {
    chosenFamily = pick(rng, availableFamilies);
  }

  const taskId = `FUZZ-${baseTask.fixtureName}-s${seed}-${chosenFamily}`;

  if (chosenFamily === 'value') {
    const targetBom = pick(rng, baseTask.assertions.bomConstraints);
    const wrongValues = ['999M', '0R001_BAD', '470pF_ERR', `FUZZ_${seed % 997}k`];
    const bogusVal = pick(rng, wrongValues);
    return {
      id: taskId,
      title: `[Seed ${seed}] 动态故障：${targetBom.designator} 规格参数被篡改为 ${bogusVal} 的定位与恢复`,
      category: 'T2_SCOPED_ECO',
      difficulty: 'medium',
      fixtureName: baseTask.fixtureName,
      eprj3Filename: baseTask.eprj3Filename,
      prompt: `[Anti-Contamination Seed #${seed}] 工程中器件 ${targetBom.designator} 的 Value 参数被错误改写为 "${bogusVal}"，偏离了原始设计约束（${targetBom.description}）。请核查原理图属性并恢复 ${targetBom.designator} 至正确规格，确保 L1–L5 全量通过且不得误改其他无关器件。`,
      assertions: baseTask.assertions,
      faultRecipe: {
        id: `fuzz-s${seed}-value-${targetBom.designator}`,
        description: `Corrupt ${targetBom.designator} Value to "${bogusVal}" in ${esch2RelPath}`,
        expectedFailingLayer: 'L4_TOPOLOGY_BOM',
        recipe: {
          kind: 'override_attr',
          esch2RelPath,
          designator: targetBom.designator,
          key: 'Value',
          value: bogusVal,
        },
      },
    };
  }

  if (chosenFamily === 'pcb') {
    const targetNet = pick(rng, pcbNets);
    return {
      id: taskId,
      title: `[Seed ${seed}] 动态 PCB 故障：网络 ${targetNet} 铜皮走线断裂与飞线修复`,
      category: 'T6_PCB_LAYOUT_FAB',
      difficulty: 'hard',
      fixtureName: baseTask.fixtureName,
      eprj3Filename: baseTask.eprj3Filename,
      prompt: `[Anti-Contamination Seed #${seed}] PCB 板上网络 "${targetNet}" 的铜皮走线被意外删除，导致出现未布通飞线与 PCB DRC 错误。请恢复 "${targetNet}" 完整连通走线，并通过 0 PCB DRC、0 飞线与 Gerber/Pick&Place 制造门禁。`,
      assertions: baseTask.assertions,
      faultRecipe: {
        id: `fuzz-s${seed}-pcb-net-${targetNet}`,
        description: `Delete copper LINE tracks for net "${targetNet}" in ${epcb2RelPath}`,
        expectedFailingLayer: 'L3_DRC',
        recipe: {
          kind: 'delete_pcb_net_tracks',
          epcb2RelPath: epcb2RelPath!,
          netName: targetNet,
        },
      },
    };
  }

  // 'format' family — inject deterministic malformed tail record into .esch2 (or .epcb2 if PCB board & coin flip)
  const targetIsPcb = hasPcbTracks && rng() >= 0.5;
  const relPath = targetIsPcb ? epcb2RelPath! : esch2RelPath;
  const corruptLine = `FUZZ_CORRUPT_SEED_${seed}||NOT_VALID_JSON_RECORD|`;
  return {
    id: taskId,
    title: `[Seed ${seed}] 动态格式故障：${relPath} 非法损坏记录的 L1 拦截与恢复`,
    category: targetIsPcb ? 'T6_PCB_LAYOUT_FAB' : 'T4_ADVERSARIAL_RECOVERY',
    difficulty: 'easy',
    fixtureName: baseTask.fixtureName,
    eprj3Filename: baseTask.eprj3Filename,
    prompt: `[Anti-Contamination Seed #${seed}] 文件 ${relPath} 尾部混入了损坏的非 JSON 脏行（标签 FUZZ_CORRUPT_SEED_${seed}），导致 lceda-pro format validate 报 L1 错误。请定位并清除损坏行，恢复整板 L1–L5 全绿。`,
    assertions: baseTask.assertions,
    faultRecipe: {
      id: `fuzz-s${seed}-format-corrupt`,
      description: `Append deterministic malformed line to ${relPath}`,
      expectedFailingLayer: 'L1_FORMAT',
      recipe: {
        kind: 'append_line',
        relPath,
        line: corruptLine,
      },
    },
  };
}
