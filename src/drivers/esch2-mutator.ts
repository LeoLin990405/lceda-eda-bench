import { readFile, writeFile } from 'node:fs/promises';

export interface OverrideComponentAttrOptions {
  /**
   * When true, verify all requested keys exist on the component instance's ATTR records
   * before writing; if any requested key is missing, abort without modifying the file.
   */
  strict?: boolean;
}

export interface OverrideComponentAttrResult {
  ok: boolean;
  matchedKeys: string[];
  missingKeys: string[];
  updatedCount: number;
}

interface LineSegment {
  text: string;
  eol: string;
}

interface ParsedAttrLine {
  header: string;
  payload: Record<string, unknown>;
  hasTrailPipe: boolean;
  trailingWs: string;
}

function splitLinesPreservingEol(raw: string): LineSegment[] {
  const segments: LineSegment[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    if (ch === 13 && raw.charCodeAt(i + 1) === 10) {
      segments.push({ text: raw.slice(start, i), eol: '\r\n' });
      i++;
      start = i + 1;
    } else if (ch === 10) {
      segments.push({ text: raw.slice(start, i), eol: '\n' });
      start = i + 1;
    }
  }
  if (start < raw.length) {
    segments.push({ text: raw.slice(start), eol: '' });
  }
  return segments;
}

function parseAttrLine(line: string): ParsedAttrLine | null {
  if (!line.startsWith('{')) return null;
  const sepIdx = line.indexOf('||');
  if (sepIdx === -1) return null;
  const header = line.slice(0, sepIdx);
  if (!header.includes('"ATTR"')) return null;

  let headerObj: { type?: unknown };
  try {
    headerObj = JSON.parse(header) as { type?: unknown };
  } catch {
    return null;
  }
  if (headerObj.type !== 'ATTR') return null;

  const rest = line.slice(sepIdx + 2);
  const trimmedEnd = rest.trimEnd();
  const trailingWs = rest.slice(trimmedEnd.length);
  const hasTrailPipe = trimmedEnd.endsWith('|');
  const jsonStr = hasTrailPipe ? trimmedEnd.slice(0, -1) : trimmedEnd;

  let payload: unknown;
  try {
    payload = JSON.parse(jsonStr);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

  return {
    header,
    payload: payload as Record<string, unknown>,
    hasTrailPipe,
    trailingWs,
  };
}

/**
 * Mutates instance-level ATTR records in P1.esch2 belonging to a component designator
 * (located via non-empty parentId on its Designator ATTR line), returning per-key match
 * diagnostics and preserving the file's exact line separators and trailing newline.
 * Never touches DEVICE templates or bytes outside the matched instance ATTR lines.
 */
export async function overrideComponentAttrInEsch2Detailed(
  esch2Path: string,
  designator: string,
  overrides: Record<string, string>,
  opts?: OverrideComponentAttrOptions,
): Promise<OverrideComponentAttrResult> {
  const raw = await readFile(esch2Path, 'utf8');
  const segments = splitLinesPreservingEol(raw);

  let parentId: string | null = null;
  for (const seg of segments) {
    const parsed = parseAttrLine(seg.text);
    if (!parsed) continue;
    const { key, value, parentId: pid } = parsed.payload;
    if (key === 'Designator' && value === designator && typeof pid === 'string' && pid.length > 0) {
      parentId = pid;
      break;
    }
  }
  if (!parentId) {
    throw new Error(`Component ${designator} not found in ${esch2Path}`);
  }

  const requestedKeys = Object.keys(overrides);
  if (requestedKeys.length === 0) {
    return { ok: false, matchedKeys: [], missingKeys: [], updatedCount: 0 };
  }

  const matchedKeySet = new Set<string>();
  const matchedTargets: Array<{ index: number; key: string; parsed: ParsedAttrLine }> = [];

  for (let idx = 0; idx < segments.length; idx++) {
    const parsed = parseAttrLine(segments[idx]!.text);
    if (!parsed) continue;
    if (parsed.payload.parentId !== parentId) continue;
    const key = parsed.payload.key;
    if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(overrides, key)) {
      matchedKeySet.add(key);
      matchedTargets.push({ index: idx, key, parsed });
    }
  }

  const matchedKeys = requestedKeys.filter((k) => matchedKeySet.has(k));
  const missingKeys = requestedKeys.filter((k) => !matchedKeySet.has(k));

  if (opts?.strict === true && missingKeys.length > 0) {
    return { ok: false, matchedKeys, missingKeys, updatedCount: 0 };
  }
  if (matchedTargets.length === 0) {
    return { ok: false, matchedKeys: [], missingKeys, updatedCount: 0 };
  }

  for (const target of matchedTargets) {
    target.parsed.payload.value = overrides[target.key]!;
    const { header, payload, hasTrailPipe, trailingWs } = target.parsed;
    segments[target.index]!.text = `${header}||${JSON.stringify(payload)}${hasTrailPipe ? '|' : ''}${trailingWs}`;
  }

  const serialized = segments.map((s) => `${s.text}${s.eol}`).join('');
  await writeFile(esch2Path, serialized, 'utf8');

  return {
    ok: missingKeys.length === 0,
    matchedKeys,
    missingKeys,
    updatedCount: matchedTargets.length,
  };
}

/**
 * Mutates instance-level ATTR records in P1.esch2 belonging to a component designator
 * (located via parentId on its Designator ATTR line). Instance ATTR overrides take immediate
 * precedence over UUID-cached DEVICE templates in JLCEDA Pro v4.1.128+.
 * Preserves the file's original line separator (\r\n vs \n) and trailing newline.
 */
export async function overrideComponentAttrInEsch2(
  esch2Path: string,
  designator: string,
  overrides: Record<string, string>,
): Promise<number> {
  const result = await overrideComponentAttrInEsch2Detailed(esch2Path, designator, overrides, {
    strict: false,
  });
  if (result.updatedCount === 0) {
    throw new Error(`No matching ATTR keys found on ${designator} in ${esch2Path}`);
  }
  return result.updatedCount;
}

export async function replaceTokenInEsch2(
  esch2Path: string,
  find: string,
  replaceWith: string,
  all = false,
): Promise<void> {
  const content = await readFile(esch2Path, 'utf8');
  const next = all ? content.replaceAll(find, replaceWith) : content.replace(find, replaceWith);
  if (next === content) {
    throw new Error(`Token ${find} not found in ${esch2Path}`);
  }
  await writeFile(esch2Path, next, 'utf8');
}

export async function replaceLastTokensInEsch2(
  esch2Path: string,
  find: string,
  replaceWith: string,
  count: number,
): Promise<void> {
  let content = await readFile(esch2Path, 'utf8');
  for (let k = 0; k < count; k++) {
    const idx = content.lastIndexOf(find);
    if (idx === -1) {
      throw new Error(`Token ${find} not found (occurrence ${k + 1}/${count}) in ${esch2Path}`);
    }
    content = `${content.slice(0, idx)}${replaceWith}${content.slice(idx + find.length)}`;
  }
  await writeFile(esch2Path, content, 'utf8');
}
