#!/usr/bin/env node
/**
 * Transparent BYO-Agent adapter driving Volcengine Ark models (ByteDance Doubao / DeepSeek)
 * via official `arkcli +chat` inside an EDA-Bench isolated .eprj3 sandbox.
 * Zero hardcoded task answers: the model inspects format validate + P1.esch2 and returns a JSON patch.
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

function buildContextSlice(rawEsch2) {
  const lines = rawEsch2.split(/\r?\n/);
  if (contextMode === 'raw') {
    // Raw mode: uncurated head+tail truncation without structured filtering or constraint ledger
    return lines
      .slice(0, 120)
      .concat(['... (raw truncated) ...'], lines.slice(-20))
      .map((l, i) => `${i + 1}: ${l.slice(0, 220)}`)
      .join('\n');
  }
  const picked = [];
  lines.forEach((l, i) => {
    const ln = i + 1;
    const isKeyAttr =
      l.includes('"type":"ATTR"') &&
      (l.includes('"key":"Designator"') ||
        l.includes('"key":"Value"') ||
        l.includes('"key":"Manufacturer Part"') ||
        l.includes('"key":"Supplier Part"') ||
        l.includes('"key":"Global Net Name"') ||
        l.includes('"key":"Name"'));
    const isWireOrNet = l.includes('"type":"WIRE"') || l.includes('NET');
    const isTail = ln > lines.length - 12;
    const isSuspicious = !l.startsWith('{"type":') && l.trim().length > 0;
    if (isKeyAttr || isWireOrNet || isTail || isSuspicious) {
      picked.push(`${ln}: ${l.slice(0, 420)}`);
    }
  });
  return picked.join('\n');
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
- Copy exact substrings verbatim from the P1.esch2 lines provided below. Never invent net names.
- For syntax/corrupted line errors reported by format validate, use op="replace" with the exact corrupted line (or token) and replace="".
- For net name breaks/shorts in WIRE or NetFlag ATTR lines, use op="replace" with exact fault token and all=true to restore the target net name.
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
    const fmtValidate = await runFormatValidate();
    toolCalls++;
    const contextSlice = buildContextSlice(rawEsch2);
    const allTurns = [taskMeta.prompt, ...(taskMeta.followUpTurns || [])];
    const prompt = `Task: ${taskMeta.taskId} — ${taskMeta.title}
Context Mode: ${contextMode}
User requirements:
${allTurns.map((t, i) => `Turn ${i + 1}: ${t}`).join('\n')}

Official lceda-pro format validate output:
${fmtValidate.slice(0, 2500)}

Relevant P1.esch2 lines (${rawEsch2.split(/\r?\n/).length} total lines):
${contextSlice}
${lastFeedback ? `\nPrevious attempt error feedback:\n${lastFeedback}\n` : ''}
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
          await replaceTokenInEsch2(p1Path, ed.find, String(ed.replace ?? ''), Boolean(ed.all));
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
    lastFeedback = `editErrors=${JSON.stringify(editErrors)} | postFormatValidate=${postFmt.slice(0, 800)}`;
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
