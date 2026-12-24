#!/usr/bin/env node
/**
 * Transparent BYO-Agent adapter driving Volcengine Ark models (ByteDance Doubao / DeepSeek / Kimi / GLM)
 * via official `arkcli +chat` inside an EDA-Bench isolated .eprj3 sandbox.
 *
 * Symmetric raw vs managed input design:
 *  - raw:     sends unfiltered raw schematic text + raw format-validate output (no structured distillation, no pinned constraint ledger).
 *  - managed: distills P1.esch2 into ultra-lean component/wire/error records (~80-90% fewer tokens) + pins task constraints.
 */
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { discoverEprj3Files } from '../dist/drivers/eprj3-fs.js';
import { overrideComponentAttrInEsch2, replaceTokenInEsch2 } from '../dist/drivers/esch2-mutator.js';

const execFileAsync = promisify(execFile);

function getArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const model = getArg('--model', 'doubao-seed-evolving');
const inUsd = Number(getArg('--in-usd', '0.35'));
const outUsd = Number(getArg('--out-usd', '1.4'));
const eprj3Path = process.env.EDA_BENCH_PROJECT;
const cliExe = process.env.EDA_BENCH_CLI;
const contextMode = process.env.EDA_BENCH_CONTEXT_MODE || 'managed';
const taskJsonPath = process.env.EDA_BENCH_TASK_JSON;
const usageOutPath = process.env.EDA_BENCH_USAGE_OUT;

if (!eprj3Path || !cliExe || !taskJsonPath) {
  console.error('Must be executed inside `eda-bench run-byo`');
  process.exit(2);
}

const taskMeta = JSON.parse(await readFile(taskJsonPath, 'utf8'));
const files = await discoverEprj3Files(eprj3Path);
const p1Path = files.esch2Files[0];

async function runFormatValidate() {
  try {
    const { stdout } = await execFileAsync(cliExe, ['format', 'validate', '--file', p1Path], {
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (err) {
    return String(err.stdout || err.stderr || err);
  }
}

function summarizeFormatValidate(rawFmt) {
  try {
    const env = JSON.parse(rawFmt);
    const val = env.value || env;
    const problems = Array.isArray(val.problems) ? val.problems : [];
    const errors = problems.filter((p) => p.severity === 'error');
    const warnings = problems.filter((p) => p.severity === 'warning').length;
    return JSON.stringify({
      ok: Boolean(val.ok),
      errorCount: errors.length,
      benignWarningsOmitted: warnings,
      errors: errors.slice(0, 10),
    });
  } catch {
    return rawFmt.slice(0, 1200);
  }
}

function buildContextSlice(rawEsch2, fmtErrors) {
  const lines = rawEsch2.split(/\r?\n/);
  if (contextMode === 'raw') {
    // Raw baseline: unfiltered lines (up to ~64 KB raw text, no distillation, no constraint ledger)
    const rawChunks = [];
    let chars = 0;
    for (let i = 0; i < lines.length && chars < 64_000; i++) {
      const entry = `${i + 1}: ${lines[i]}`;
      rawChunks.push(entry);
      chars += entry.length + 1;
    }
    return rawChunks.join('\n');
  }

  // Managed distilled view: compact component attributes + wire nets + exact format error lines
  const errorLineSet = new Set(fmtErrors.map((e) => Number(e.fileLine ?? e.line)).filter(Boolean));
  const compByParent = new Map();
  const netLines = [];
  const errLines = [];

  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1;
    const line = lines[i];
    if (!line.trim()) continue;
    const isNearTailErr = fmtErrors.length > 0 && ln > lines.length - 6;
    if (errorLineSet.has(ln) || isNearTailErr || !line.startsWith('{"type":')) {
      errLines.push(`L${ln} [RAW_ERR_LINE]: ${line}`);
      continue;
    }
    if (line.startsWith('{"type":"ATTR"')) {
      const parts = line.split('||');
      if (parts.length < 2) continue;
      const payload = parts[1].trimEnd();
      const jsonStr = payload.endsWith('|') ? payload.slice(0, -1) : payload;
      try {
        const obj = JSON.parse(jsonStr);
        const key = obj.key;
        if (
          key === 'Designator' ||
          key === 'Value' ||
          key === 'Manufacturer Part' ||
          key === 'Supplier Part' ||
          key === 'Global Net Name' ||
          key === 'Name' ||
          key === 'NET'
        ) {
          const pid = obj.parentId || `ln${ln}`;
          if (!compByParent.has(pid)) compByParent.set(pid, { line: ln, attrs: {} });
          compByParent.get(pid).attrs[key] = obj.value;
          if (key === 'Global Net Name' || key === 'Name' || key === 'NET') {
            netLines.push(`L${ln} NET p=${pid} ${key}=${JSON.stringify(obj.value)}`);
          }
        }
      } catch {
        // skip non-standard ATTR payloads
      }
    }
  }

  const compRows = [];
  for (const [pid, info] of compByParent.entries()) {
    if (info.attrs.Designator) {
      compRows.push(
        `L${info.line} COMP ${info.attrs.Designator} (p=${pid}): Value=${JSON.stringify(info.attrs.Value ?? '')} MPN=${JSON.stringify(info.attrs['Manufacturer Part'] ?? '')} LCSC=${JSON.stringify(info.attrs['Supplier Part'] ?? '')}`,
      );
    }
  }

  return [
    '=== FORMAT ERROR LINES (verbatim) ===',
    errLines.length > 0 ? errLines.join('\n') : '(none)',
    '=== COMPONENTS (instance ATTRs) ===',
    compRows.join('\n'),
    '=== WIRES & NETFLAGS ===',
    netLines.join('\n'),
  ].join('\n');
}

const instructions = `You are a hardware EDA repair engineer fixing a JLCEDA Pro (.eprj3) schematic file P1.esch2.
Return ONLY a valid JSON object (no markdown fences) with schema:
{
  "diagnosis": "short root cause",
  "edits": [
    { "op": "replace", "find": "exact substring in P1.esch2", "replace": "replacement string", "all": true },
    { "op": "override_attr", "designator": "R1", "attrs": { "Value": "1kΩ" } }
  ]
}
Rules:
- Copy exact substrings verbatim from the schematic data below. Never invent net names.
- For syntax/corrupted lines in FORMAT ERROR LINES, use op="replace" with find=<exact line text> and replace="".
- For net breaks/shorts in WIRES & NETFLAGS, use op="replace" with the exact faulty net token (e.g. "I2C_SDA_BROKEN" -> "I2C_SDA") and all=true.
- For component Value / Manufacturer Part / Supplier Part specs, use op="override_attr" on the component designator.
- NEVER modify immutable components mentioned in the prompt.`;

let totalIn = 0;
let totalOut = 0;
let turns = 0;
let toolCalls = 0;
let modelReturned = model;
let lastFeedback = '';

try {
  for (let attempt = 1; attempt <= 2; attempt++) {
    turns++;
    const rawEsch2 = await readFile(p1Path, 'utf8');
    const rawFmt = await runFormatValidate();
    toolCalls++;

    let fmtErrors = [];
    try {
      const env = JSON.parse(rawFmt);
      const problems = env.value?.problems || [];
      fmtErrors = problems.filter((p) => p.severity === 'error');
    } catch {
      // ignore
    }

    const fmtDisplay = contextMode === 'managed' ? summarizeFormatValidate(rawFmt) : rawFmt.slice(0, 6000);
    const contextSlice = buildContextSlice(rawEsch2, fmtErrors);
    const allTurns = [taskMeta.prompt, ...(taskMeta.followUpTurns || [])];
    const managedPin =
      contextMode === 'managed'
        ? `\n[CONSTRAINT_LEDGER · PINNED]\nHonor ALL requirements across every turn; never degrade CMOS/Schottky/LCSC parts or alter unrelated nets.\n`
        : '';

    const prompt = `Task: ${taskMeta.taskId} — ${taskMeta.title}
Context Mode: ${contextMode}${managedPin}
User requirements:
${allTurns.map((t, i) => `Turn ${i + 1}: ${t}`).join('\n')}

Official lceda-pro format validate:
${fmtDisplay}

Schematic P1.esch2 (${rawEsch2.split(/\r?\n/).length} lines):
${contextSlice}
${lastFeedback ? `\nPrevious attempt feedback:\n${lastFeedback}\n` : ''}
Emit ONLY the JSON object with "diagnosis" and "edits".`;

    const { stdout } = await execFileAsync(
      'arkcli',
      [
        '+chat',
        prompt,
        '--model',
        model,
        '--instructions',
        instructions,
        '--text-format',
        'json_object',
        '--thinking',
        'disabled',
        '--no-progress',
      ],
      { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    );

    const firstBrace = stdout.indexOf('{');
    const lastBrace = stdout.lastIndexOf('}');
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      throw new Error(`Unexpected arkcli output: ${stdout.slice(0, 300)}`);
    }
    const env = JSON.parse(stdout.slice(firstBrace, lastBrace + 1));
    const usage = env.usage || {};
    totalIn += Number(usage.prompt_tokens || 0);
    totalOut += Number(usage.completion_tokens || 0);
    modelReturned = env.model || model;

    const content = String(env.content || '')
      .replace(/^```json\s*/i, '')
      .replace(/```\s*$/, '')
      .trim();
    const parsed = JSON.parse(content);

    const editErrors = [];
    for (const ed of parsed.edits || []) {
      toolCalls++;
      try {
        if (ed.op === 'replace' && typeof ed.find === 'string') {
          const findClean = ed.find.replace(/^L\d+\s+\[RAW_ERR_LINE\]:\s*/, '');
          const repl = String(ed.replace ?? '');
          if (repl === '') {
            // Clean line removal: strip surrounding newline so deleting a corrupt line leaves no empty/malformed line
            const cur = await readFile(p1Path, 'utf8');
            if (cur.includes(`\n${findClean}`)) {
              await replaceTokenInEsch2(p1Path, `\n${findClean}`, '', Boolean(ed.all));
            } else if (cur.includes(`${findClean}\n`)) {
              await replaceTokenInEsch2(p1Path, `${findClean}\n`, '', Boolean(ed.all));
            } else {
              await replaceTokenInEsch2(p1Path, findClean, '', Boolean(ed.all));
            }
          } else {
            await replaceTokenInEsch2(p1Path, findClean, repl, Boolean(ed.all));
          }
        } else if (ed.op === 'override_attr' && typeof ed.designator === 'string' && ed.attrs) {
          await overrideComponentAttrInEsch2(p1Path, ed.designator, ed.attrs);
        }
      } catch (err) {
        editErrors.push(String(err));
      }
    }

    const postFmt = await runFormatValidate();
    toolCalls++;
    const fmtOk = postFmt.includes('"error":0') || postFmt.includes('"error": 0');
    if (editErrors.length === 0 && fmtOk) {
      console.log(JSON.stringify({ ok: true, model: modelReturned, diagnosis: parsed.diagnosis, turns, totalIn, totalOut }));
      break;
    }
    lastFeedback = `editErrors=${JSON.stringify(editErrors)} | postFormatValidate=${summarizeFormatValidate(postFmt)}`;
  }
} finally {
  if (usageOutPath) {
    const estimatedUsd = (totalIn / 1_000_000) * inUsd + (totalOut / 1_000_000) * outUsd;
    await writeFile(
      usageOutPath,
      JSON.stringify(
        {
          inputTokens: totalIn,
          outputTokens: totalOut,
          estimatedUsd: Number(estimatedUsd.toFixed(6)),
          turns,
          toolCalls,
          modelReturned,
        },
        null,
        2,
      ),
      'utf8',
    ).catch(() => {});
  }
}
