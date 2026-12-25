import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  synthesizeFuzzedTask,
  type DeclarativeFaultRecipe,
  type ExternalTaskPackItem,
  type FuzzFaultFamily,
} from '../core/fuzz-generator.js';
import type { TaskSpec } from '../core/types.js';
import { discoverEprj3Files } from '../drivers/eprj3-fs.js';
import {
  overrideComponentAttrInEsch2,
  replaceLastTokensInEsch2,
  replaceTokenInEsch2,
} from '../drivers/esch2-mutator.js';
import { TASK_REGISTRY } from './registry.js';

export async function applyDeclarativeFaultRecipe(
  sandboxDir: string,
  recipe: DeclarativeFaultRecipe,
): Promise<void> {
  switch (recipe.kind) {
    case 'override_attr': {
      const target = path.join(sandboxDir, recipe.esch2RelPath);
      await overrideComponentAttrInEsch2(target, recipe.designator, { [recipe.key]: recipe.value });
      return;
    }
    case 'replace_token': {
      const target = path.join(sandboxDir, recipe.esch2RelPath);
      if (recipe.occurrence === 'last') {
        await replaceLastTokensInEsch2(target, recipe.from, recipe.to, 1);
      } else {
        await replaceTokenInEsch2(target, recipe.from, recipe.to, recipe.occurrence === 'all');
      }
      return;
    }
    case 'append_line': {
      const target = path.join(sandboxDir, recipe.relPath);
      await appendFile(target, `\n${recipe.line}\n`, 'utf8');
      return;
    }
    case 'delete_pcb_net_tracks': {
      const target = path.join(sandboxDir, recipe.epcb2RelPath);
      const lines = (await readFile(target, 'utf8')).split(/\r?\n/);
      const needle = `"netName":"${recipe.netName}"`;
      const kept = lines.filter((l) => !(l.startsWith('{"type":"LINE"') && l.includes(needle)));
      await writeFile(target, kept.join('\n'), 'utf8');
      return;
    }
  }
}

const ExternalTaskItemSchema = z
  .object({
    id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    category: z.string().trim().min(1),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    fixtureName: z.string().trim().min(1),
    eprj3Filename: z.string().trim().min(1),
    prompt: z.string().min(1),
    followUpTurns: z.array(z.string()).optional(),
    assertions: z.record(z.string(), z.unknown()),
    faultRecipe: z
      .object({
        id: z.string().min(1),
        description: z.string().min(1),
        expectedFailingLayer: z.string().min(1),
        recipe: z.record(z.string(), z.unknown()),
      })
      .optional(),
  })
  .passthrough();

export function materializeExternalTask(item: ExternalTaskPackItem): TaskSpec {
  const checked = ExternalTaskItemSchema.safeParse(item);
  if (!checked.success) {
    throw new Error(
      `Invalid external task item (id=${item?.id ?? 'unknown'}): ${checked.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
  }
  return {
    id: item.id,
    title: item.title,
    category: item.category,
    difficulty: item.difficulty,
    fixtureName: item.fixtureName,
    eprj3Filename: item.eprj3Filename,
    prompt: item.prompt,
    followUpTurns: item.followUpTurns,
    assertions: item.assertions,
    faultInjection: item.faultRecipe
      ? {
          id: item.faultRecipe.id,
          description: item.faultRecipe.description,
          expectedFailingLayer: item.faultRecipe.expectedFailingLayer,
          apply: async (sandboxDir) => applyDeclarativeFaultRecipe(sandboxDir, item.faultRecipe!.recipe),
        }
      : undefined,
  };
}

/**
 * Load external JSON task packs from a directory (`--tasks-dir <dir>`).
 * Supports single task object, JSON array of tasks, or `{ tasks: [...] }` pack format.
 */
export async function loadExternalTasksFromDir(tasksDir: string): Promise<TaskSpec[]> {
  const absDir = path.resolve(tasksDir);
  const entries = (await readdir(absDir)).filter((f) => f.endsWith('.json')).sort();
  const loaded: TaskSpec[] = [];

  for (const file of entries) {
    const fullPath = path.join(absDir, file);
    const raw = JSON.parse(await readFile(fullPath, 'utf8')) as unknown;
    let items: ExternalTaskPackItem[];
    if (Array.isArray(raw)) {
      items = raw as ExternalTaskPackItem[];
    } else if (raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks)) {
      items = (raw as { tasks: ExternalTaskPackItem[] }).tasks;
    } else if (raw && typeof raw === 'object') {
      items = [raw as ExternalTaskPackItem];
    } else {
      throw new Error(`Unsupported JSON task pack structure in ${fullPath}`);
    }
    for (const item of items) {
      loaded.push(materializeExternalTask(item));
    }
  }
  return loaded;
}

export async function resolveTaskRegistry(tasksDir?: string): Promise<TaskSpec[]> {
  if (!tasksDir) return TASK_REGISTRY;
  const external = await loadExternalTasksFromDir(tasksDir);
  const seen = new Set(TASK_REGISTRY.map((t) => t.id));
  for (const t of external) {
    if (seen.has(t.id)) {
      throw new Error(`Duplicate task id "${t.id}" found in external tasks dir ${tasksDir}`);
    }
    seen.add(t.id);
  }
  return [...TASK_REGISTRY, ...external];
}

export async function buildFuzzedTaskForBoard(opts: {
  repoRoot: string;
  board: string;
  seed: number;
  family?: FuzzFaultFamily;
}): Promise<{ jsonItem: ExternalTaskPackItem; task: TaskSpec }> {
  const baseTask = TASK_REGISTRY.find((t) => t.fixtureName === opts.board);
  if (!baseTask) {
    const known = [...new Set(TASK_REGISTRY.map((t) => t.fixtureName))].join(', ');
    throw new Error(`Unknown board fixture "${opts.board}". Known boards: ${known}`);
  }
  const fixtureDir = path.join(opts.repoRoot, 'fixtures', baseTask.fixtureName);
  const files = await discoverEprj3Files(path.join(fixtureDir, baseTask.eprj3Filename));
  if (files.esch2Files.length === 0) {
    throw new Error(`No .esch2 files found in fixture ${fixtureDir}`);
  }
  const esch2RelPath = path.relative(fixtureDir, files.esch2Files[0]!).replaceAll('\\', '/');
  const epcb2RelPath =
    files.epcb2Files.length > 0
      ? path.relative(fixtureDir, files.epcb2Files[0]!).replaceAll('\\', '/')
      : undefined;

  const candidatePcbNets: string[] = [];
  if (files.epcb2Files.length > 0) {
    const epcbText = await readFile(files.epcb2Files[0]!, 'utf8');
    const netSet = new Set<string>();
    for (const line of epcbText.split(/\r?\n/)) {
      if (!line.startsWith('{"type":"LINE"')) continue;
      const m = line.match(/"netName":"([^"]+)"/);
      if (m?.[1]) netSet.add(m[1]);
    }
    candidatePcbNets.push(...[...netSet].sort());
  }

  const jsonItem = synthesizeFuzzedTask({
    seed: opts.seed,
    baseTask,
    esch2RelPath,
    epcb2RelPath,
    family: opts.family,
    candidatePcbNets,
  });
  return { jsonItem, task: materializeExternalTask(jsonItem) };
}
