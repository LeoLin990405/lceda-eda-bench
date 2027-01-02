import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface Eprj3ProjectFiles {
  projectDir: string;
  eprj3Path: string;
  projectName: string;
  esch2Files: string[];
  epcb2Files: string[];
  epan2Files: string[];
  ecfgFiles: string[];
}

export async function discoverEprj3Files(eprj3Path: string): Promise<Eprj3ProjectFiles> {
  const absPath = path.resolve(eprj3Path);
  const projectDir = path.dirname(absPath);
  const raw = await readFile(absPath, 'utf8');
  const manifest = JSON.parse(raw) as { name?: string };

  const esch2Files: string[] = [];
  const epcb2Files: string[] = [];
  const epan2Files: string[] = [];
  const ecfgFiles: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (lower.endsWith('.esch2')) esch2Files.push(full);
        else if (lower.endsWith('.epcb2')) epcb2Files.push(full);
        else if (lower.endsWith('.epan2')) epan2Files.push(full);
        else if (lower.endsWith('.ecfg')) ecfgFiles.push(full);
      }
    }
  }

  const walkedDirs = new Set<string>();
  const rootEntries = await readdir(projectDir, { withFileTypes: true }).catch(() => []);
  for (const ent of rootEntries) {
    const lower = ent.name.toLowerCase();
    if ((ent.isDirectory() || ent.isSymbolicLink()) && (lower === 'sch' || lower === 'pcb' || lower === 'panel')) {
      walkedDirs.add(lower);
      await walk(path.join(projectDir, ent.name));
    }
  }
  for (const fallback of ['sch', 'pcb', 'panel']) {
    if (!walkedDirs.has(fallback)) {
      await walk(path.join(projectDir, fallback));
    }
  }

  esch2Files.sort();
  epcb2Files.sort();
  epan2Files.sort();
  ecfgFiles.sort();

  return {
    projectDir,
    eprj3Path: absPath,
    projectName: manifest.name ?? path.basename(absPath).replace(/\.eprj3$/i, ''),
    esch2Files,
    epcb2Files,
    epan2Files,
    ecfgFiles,
  };
}

export interface SandboxHandle {
  runId: string;
  sandboxDir: string;
  eprj3Path: string;
  cleanup: () => Promise<void>;
}

function resolveSandboxRoot(): string {
  const custom = process.env.EDA_BENCH_SANDBOX_ROOT?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), 'Documents', 'LCEDA-Pro', 'projects', '_eda_bench_sandbox');
}

export async function createSandboxCopy(
  fixtureDir: string,
  eprj3Filename: string,
  runId: string,
): Promise<SandboxHandle> {
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'sandbox';
  const root = resolveSandboxRoot();
  await mkdir(root, { recursive: true });
  const sandboxDir = await mkdtemp(path.join(root, `${safeId}-`));

  try {
    await cp(fixtureDir, sandboxDir, { recursive: true });
  } catch (err) {
    await rm(sandboxDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
    throw err;
  }

  const eprj3Path = path.join(sandboxDir, eprj3Filename);
  return {
    runId,
    sandboxDir,
    eprj3Path,
    cleanup: async () => {
      await rm(sandboxDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
    },
  };
}
