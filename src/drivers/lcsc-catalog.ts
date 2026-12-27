import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeLcscCode, parseJlcSearchPayload } from '../core/lcsc-truth.js';
import type { LcscCatalogPart, LcscCatalogPort } from '../core/sim-types.js';

interface DiskCacheEntry {
  fetchedAt: number;
  part: LcscCatalogPart | null;
}

interface DiskCacheFile {
  schemaVersion: 'eda-bench.lcsc-cache/v1';
  entries: Record<string, DiskCacheEntry>;
}

const DEFAULT_BASE_URL = 'https://jlcsearch.tscircuit.com/components/list.json';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Live LCSC / JLCPCB component catalog driver backed by `jlcsearch.tscircuit.com`
 * (synced daily from jlcpcb_website) with local disk cache and graceful offline fallback (INV-SDD-2).
 */
export class LcscCatalogClient implements LcscCatalogPort {
  private readonly baseUrl: string;
  private readonly cachePath: string;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts?: {
    baseUrl?: string;
    cachePath?: string;
    ttlMs?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.baseUrl = opts?.baseUrl ?? DEFAULT_BASE_URL;
    this.cachePath = opts?.cachePath ?? path.resolve(process.cwd(), '.eda-bench', 'lcsc-cache.json');
    this.ttlMs = opts?.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = opts?.timeoutMs ?? 6000;
    this.fetchImpl = opts?.fetchImpl ?? fetch;
  }

  private async loadCache(): Promise<DiskCacheFile> {
    try {
      const raw = await readFile(this.cachePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DiskCacheFile>;
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        return { schemaVersion: 'eda-bench.lcsc-cache/v1', entries: parsed.entries };
      }
    } catch {
      // Cache absent or unreadable; start clean
    }
    return { schemaVersion: 'eda-bench.lcsc-cache/v1', entries: {} };
  }

  private async saveCache(cache: DiskCacheFile): Promise<void> {
    try {
      await mkdir(path.dirname(this.cachePath), { recursive: true });
      await writeFile(this.cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    } catch {
      // Best-effort cache write
    }
  }

  private async fetchSingleCode(code: string): Promise<{ ok: boolean; part: LcscCatalogPart | null; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `${this.baseUrl}?search=${encodeURIComponent(code)}&limit=5`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, part: null, error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as unknown;
      const items = parseJlcSearchPayload(json, 'live-api');
      const exact = items.find((p) => p.lcscCode.toUpperCase() === code.toUpperCase()) ?? null;
      return { ok: true, part: exact };
    } catch (err) {
      return { ok: false, part: null, error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async lookupParts(
    lcscCodes: string[],
    opts?: { offline?: boolean },
  ): Promise<{
    parts: Record<string, LcscCatalogPart | null>;
    onlineQueried: boolean;
    warnings: string[];
  }> {
    const uniqueCodes = [
      ...new Set(lcscCodes.map((c) => normalizeLcscCode(c)).filter((c): c is string => Boolean(c))),
    ];
    const cache = await this.loadCache();
    const now = Date.now();
    const parts: Record<string, LcscCatalogPart | null> = {};
    const toFetch: string[] = [];
    const warnings: string[] = [];

    for (const code of uniqueCodes) {
      const hit = cache.entries[code];
      if (hit && (opts?.offline || now - hit.fetchedAt < this.ttlMs)) {
        parts[code] = hit.part ? { ...hit.part, source: 'disk-cache' } : null;
      } else if (!opts?.offline) {
        toFetch.push(code);
      }
    }

    let onlineQueried = false;
    let cacheDirty = false;
    const concurrency = 4;

    for (let i = 0; i < toFetch.length; i += concurrency) {
      const batch = toFetch.slice(i, i + concurrency);
      const results = await Promise.all(batch.map((code) => this.fetchSingleCode(code)));
      for (let j = 0; j < batch.length; j++) {
        const code = batch[j]!;
        const r = results[j]!;
        if (r.ok) {
          onlineQueried = true;
          parts[code] = r.part;
          cache.entries[code] = { fetchedAt: now, part: r.part };
          cacheDirty = true;
        } else {
          // Network failure: degrade cleanly without false-failing as NOT_FOUND
          warnings.push(`LCSC lookup skipped for ${code} (${r.error ?? 'network unavailable'})`);
          const stale = cache.entries[code];
          if (stale) {
            parts[code] = stale.part ? { ...stale.part, source: 'disk-cache' } : null;
          }
        }
      }
    }

    if (cacheDirty) await this.saveCache(cache);
    return { parts, onlineQueried, warnings };
  }

  async findBasicAlternative(query: string, pkgFamily?: string): Promise<LcscCatalogPart | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const q = pkgFamily ? `${query} ${pkgFamily}` : query;
      const url = `${this.baseUrl}?search=${encodeURIComponent(q)}&is_basic=true&limit=5`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const items = parseJlcSearchPayload(await res.json(), 'live-api');
      return items.find((p) => p.isBasic && p.stock > 100) ?? items[0] ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async searchByKeyword(query: string, limit = 3): Promise<LcscCatalogPart[]> {
    const clean = query.trim();
    if (!clean) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `${this.baseUrl}?search=${encodeURIComponent(clean)}&limit=${Math.max(1, Math.min(10, limit))}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return [];
      return parseJlcSearchPayload(await res.json(), 'live-api');
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}
