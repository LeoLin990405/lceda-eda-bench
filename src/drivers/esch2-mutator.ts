import { readFile, writeFile } from 'node:fs/promises';

/**
 * Mutates instance-level ATTR records in P1.esch2 belonging to a component designator
 * (located via parentId on its Designator ATTR line). Instance ATTR overrides take immediate
 * precedence over UUID-cached DEVICE templates in JLCEDA Pro v4.1.128+.
 */
export async function overrideComponentAttrInEsch2(
  esch2Path: string,
  designator: string,
  overrides: Record<string, string>,
): Promise<number> {
  const lines = (await readFile(esch2Path, 'utf8')).split(/\r?\n/);
  let parentId: string | null = null;
  for (const line of lines) {
    if (line.includes('"key":"Designator"') && line.includes(`"value":"${designator}"`)) {
      const m = line.match(/"parentId":"([^"]+)"/);
      if (m?.[1]) {
        parentId = m[1];
        break;
      }
    }
  }
  if (!parentId) {
    throw new Error(`Component ${designator} not found in ${esch2Path}`);
  }

  let touched = 0;
  const updated = lines.map((line) => {
    if (!line.includes(`"parentId":"${parentId}"`) || !line.startsWith('{"type":"ATTR"')) {
      return line;
    }
    const parts = line.split('||');
    if (parts.length < 2) return line;
    const rawPayload = parts[1]!.trimEnd();
    const hasTrailPipe = rawPayload.endsWith('|');
    const jsonStr = hasTrailPipe ? rawPayload.slice(0, -1) : rawPayload;
    const obj = JSON.parse(jsonStr) as { key?: string; value?: string | null };
    if (obj.key && Object.prototype.hasOwnProperty.call(overrides, obj.key)) {
      obj.value = overrides[obj.key]!;
      touched++;
      return `${parts[0]}||${JSON.stringify(obj)}${hasTrailPipe ? '|' : ''}`;
    }
    return line;
  });

  if (touched === 0) {
    throw new Error(`No matching ATTR keys found on ${designator} in ${esch2Path}`);
  }
  await writeFile(esch2Path, updated.join('\n'), 'utf8');
  return touched;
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
