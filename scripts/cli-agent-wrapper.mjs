#!/usr/bin/env node
/**
 * Uniform non-interactive runner for native vendor coding CLIs inside `eda-bench run-byo`.
 * Uses spawn(..., { stdio: ['ignore', 'pipe', 'pipe'] }) so CLIs never block waiting on stdin EOF.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

function getArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const cli = getArg('--cli');
const model = getArg('--model');
const skillDir = getArg('--skill-dir');
const taskJsonPath = process.env.EDA_BENCH_TASK_JSON;
const eprj3Path = process.env.EDA_BENCH_PROJECT;
const edaCli = process.env.EDA_BENCH_CLI;
const contextMode = process.env.EDA_BENCH_CONTEXT_MODE || 'managed';

if (!cli || !taskJsonPath || !eprj3Path) {
  console.error('Usage: cli-agent-wrapper.mjs --cli <claude|codex|kimi|glm|mcode|mimo|step|cursor-agent>');
  process.exit(2);
}

const taskMeta = JSON.parse(await readFile(taskJsonPath, 'utf8'));
const allTurns = [taskMeta.prompt, ...(taskMeta.followUpTurns || [])];

const managedNote =
  contextMode === 'managed'
    ? `\n[MANAGED_CONSTRAINT_GUARD]\n- Never alter any immutable component or unrelated nets.\n- Always run \`"${edaCli}" format validate --file <modified_file>\` after editing .esch2 or .epcb2 to confirm 0 real ERRORs.\n- For component Value/Part changes in JLCEDA Pro v4.1.128+, update instance-level ATTR records (with parentId matching the Designator ATTR) in the .esch2 file, NOT only DEVICE templates.\n- For PCB tasks (T6/T7), inspect pcb/*.epcb2 directly (1 internal unit = 1 mil = 0.0254 mm; board outline POLY uses layerId=11; copper LINE tracks carry width in mil and netName).\n- For multi-sheet tasks (T9), inspect ALL schematic pages under sch/**/*.esch2 (e.g. P1.esch2 and P2.esch2).\n`
    : '';

const fullPrompt = `You are operating inside an isolated JLCEDA Pro (.eprj3) project directory: ${taskMeta.sandboxDir}
Project file: ${eprj3Path}
Official EDA CLI executable: ${edaCli}
Task ID: ${taskMeta.taskId} (${taskMeta.title})
${skillDir ? `Official EasyEDA CLI Skill directory available at: ${skillDir}\n` : ''}${managedNote}
User task requirements:
${allTurns.map((t, i) => `Turn ${i + 1}: ${t}`).join('\n')}

Inspect the relevant schematic (sch/**/*.esch2) and/or PCB (pcb/*.epcb2) files directly in this workspace (do NOT search user memory or call unrelated MCP servers), apply the minimal surgical fix directly to the file(s) in this workspace, verify with \`"${edaCli}" format validate --file <modified_file>\`, and exit immediately once verified. Do not create extra temporary files in the project directory.`;

let cmd = cli;
let args = [];
if (cli === 'claude') {
  args = ['-p', fullPrompt, '--permission-mode', 'bypassPermissions', '--output-format', 'json'];
  if (model) args.push('--model', model);
} else if (cli === 'codex') {
  args = ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', fullPrompt];
  if (model) args.splice(1, 0, '-m', model);
} else if (cli === 'kimi') {
  args = ['-p', fullPrompt];
  if (skillDir) args.push('--skills-dir', skillDir);
  if (model) args.push('-m', model);
} else if (cli === 'glm') {
  args = ['-p', fullPrompt];
  if (model) args.push('-m', model);
} else if (cli === 'mcode') {
  args = ['exec', fullPrompt];
  if (model) args.push('-m', model);
} else if (cli === 'mimo') {
  args = ['run', '--pure', fullPrompt];
  if (model) args.push('-m', model);
} else if (cli === 'step') {
  args = ['-p', '--approval-mode', 'auto', '--non-interactive-approval', 'allow', fullPrompt];
  if (model) args.push('--model', model);
} else if (cli === 'cursor-agent') {
  args = ['-p', '--trust', '--force', fullPrompt];
  if (model) args.push('--model', model);
} else if (cli === 'qwen') {
  args = ['--safe-mode', '--approval-mode', 'yolo', '-o', 'json'];
  if (model) args.push('-m', model);
  args.push('-p', fullPrompt);
} else {
  console.error(`Unsupported CLI: ${cli}`);
  process.exit(2);
}

const cleanEnv = {};
for (const [k, v] of Object.entries(process.env)) {
  if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) continue;
  cleanEnv[k] = v;
}

const child = spawn(cmd, args, {
  cwd: taskMeta.sandboxDir,
  env: cleanEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});

const timeout = setTimeout(() => {
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 3000).unref();
}, 180_000);

child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

const code = await new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('close', (c) => resolve(c ?? 1));
});
clearTimeout(timeout);
process.exit(code);
