import { mergeNativeAndMirrorCatalogPart, parseJlcNativeDeviceItems } from '../core/jlc-native-lib.js';
import { normalizeLcscCode } from '../core/lcsc-truth.js';
import type { LcscCatalogPart, LcscCatalogPort } from '../core/sim-types.js';
import type { EdaDriverPort } from '../core/types.js';
import { LcscCatalogClient } from './lcsc-catalog.js';
import { detectCli, LcedaCliDriver } from './lceda-cli.js';

export interface NativeLibLookupResult {
  ok: boolean;
  parts: Record<string, LcscCatalogPart | null>;
  warnings: string[];
}

export interface NativeLibSearchResult {
  ok: boolean;
  items: LcscCatalogPart[];
  warnings: string[];
}

const CHUNK_SIZE = 30;

/**
 * First-party JLCEDA Pro System Library driver powered by native
 * `eda.lib_Device.getByLcscIds(...)` & `eda.lib_Device.search(...)` (Day 2).
 * Works in HALF_OFFLINE mode without login; gracefully degrades when CLI is unavailable.
 */
export class JlcNativeLibDriver {
  private readonly injectedDriver?: EdaDriverPort;
  private readonly detectCliFn: typeof detectCli;

  constructor(opts?: { driver?: EdaDriverPort; detectCliFn?: typeof detectCli }) {
    this.injectedDriver = opts?.driver;
    this.detectCliFn = opts?.detectCliFn ?? detectCli;
  }

  private async resolveDriver(): Promise<EdaDriverPort | null> {
    if (this.injectedDriver) return this.injectedDriver;
    const det = await this.detectCliFn();
    if (!det.ok || !det.executable) return null;
    return new LcedaCliDriver(det.executable);
  }

  async lookupByLcscIds(
    lcscCodes: string[],
    opts?: { sessionId?: string; timeoutMs?: number },
  ): Promise<NativeLibLookupResult> {
    const uniqueCodes = [
      ...new Set(lcscCodes.map((c) => normalizeLcscCode(c)).filter((c): c is string => Boolean(c))),
    ];
    if (uniqueCodes.length === 0) return { ok: true, parts: {}, warnings: [] };

    const driver = await this.resolveDriver();
    if (!driver) {
      return { ok: false, parts: {}, warnings: ['JLCEDA Pro CLI unavailable for native eda.lib_Device lookup'] };
    }

    const parts: Record<string, LcscCatalogPart | null> = {};
    const warnings: string[] = [];
    const timeoutMs = opts?.timeoutMs ?? 25_000;

    const runInSession = async (sid: string): Promise<boolean> => {
      let anySuccess = false;
      for (let i = 0; i < uniqueCodes.length; i += CHUNK_SIZE) {
        const chunk = uniqueCodes.slice(i, i + CHUNK_SIZE);
        const code = `
          const ids = ${JSON.stringify(chunk)};
          const res = await eda.lib_Device.getByLcscIds(ids);
          return Array.isArray(res) ? res : [];
        `;
        const inv = await driver.invokeCode<unknown[]>(sid, code, {}, timeoutMs);
        if (!inv.ok || !Array.isArray(inv.value)) {
          warnings.push(`eda.lib_Device.getByLcscIds failed: ${inv.error?.message ?? 'invalid response'}`);
          continue;
        }
        anySuccess = true;
        const parsed = parseJlcNativeDeviceItems(inv.value);
        const byCode = new Map(parsed.map((p) => [p.lcscCode.toUpperCase(), p]));
        for (const c of chunk) {
          parts[c] = byCode.get(c.toUpperCase()) ?? null;
        }
      }
      return anySuccess;
    };

    try {
      const ok = opts?.sessionId
        ? await runInSession(opts.sessionId)
        : await driver.withHeadlessSession(undefined, runInSession);
      return { ok, parts, warnings };
    } catch (err) {
      warnings.push(`eda.lib_Device session error: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, parts, warnings };
    }
  }

  async searchDevices(
    query: string,
    opts?: { limit?: number; sessionId?: string; timeoutMs?: number },
  ): Promise<NativeLibSearchResult> {
    const clean = query.trim();
    if (!clean) return { ok: true, items: [], warnings: [] };
    const limit = Math.max(1, Math.min(20, opts?.limit ?? 8));

    const driver = await this.resolveDriver();
    if (!driver) {
      return { ok: false, items: [], warnings: ['JLCEDA Pro CLI unavailable for native eda.lib_Device.search'] };
    }

    const warnings: string[] = [];
    const timeoutMs = opts?.timeoutMs ?? 25_000;
    const code = `
      const q = ${JSON.stringify(clean)};
      const lim = ${limit};
      // Prefer official batchSearchDevices (works cold-start on JLCEDA Pro v4.1.148+ with native unit/basic normalization)
      if (eda.lib_Device && typeof eda.lib_Device.batchSearchDevices === 'function') {
        try {
          const groups = await eda.lib_Device.batchSearchDevices({
            uid: 'lcsc',
            queries: [{ wd: q, limit: lim }],
          });
          if (Array.isArray(groups) && groups.length > 0 && Array.isArray(groups[0].devices) && groups[0].devices.length > 0) {
            return groups[0].devices;
          }
        } catch {}
      }
      const attempt = async () => await eda.lib_Device.search(q, undefined, undefined, undefined, lim, 1);
      try {
        const first = await attempt();
        if (Array.isArray(first) && first.length > 0) return first;
      } catch {}
      await new Promise((r) => setTimeout(r, 2200));
      const retry = await attempt();
      return Array.isArray(retry) ? retry : [];
    `;

    try {
      const runInSession = async (sid: string): Promise<NativeLibSearchResult> => {
        const inv = await driver.invokeCode<unknown[]>(sid, code, {}, timeoutMs);
        if (!inv.ok || !Array.isArray(inv.value)) {
          warnings.push(`eda.lib_Device.search failed: ${inv.error?.message ?? 'invalid response'}`);
          return { ok: false, items: [], warnings };
        }
        return { ok: true, items: parseJlcNativeDeviceItems(inv.value), warnings };
      };
      return opts?.sessionId
        ? await runInSession(opts.sessionId)
        : await driver.withHeadlessSession(undefined, runInSession);
    } catch (err) {
      warnings.push(`eda.lib_Device.search error: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, items: [], warnings };
    }
  }
}

/**
 * Dual-source official catalog client (Day 2):
 * Fuses native JLCEDA Pro `eda.lib_Device` official system library (UUIDs, 3D models,
 * datasheets, JLCPCB Basic/Extended tier, official package) with `jlcsearch` live stock & pricing.
 */
export class DualSourceLcscCatalogClient implements LcscCatalogPort {
  private readonly nativeDriver: JlcNativeLibDriver;
  private readonly mirrorClient: LcscCatalogPort;
  private readonly nativeOnly: boolean;
  private readonly reuseSessionId?: string;

  constructor(opts?: {
    driver?: EdaDriverPort;
    detectCliFn?: typeof detectCli;
    nativeDriver?: JlcNativeLibDriver;
    mirrorClient?: LcscCatalogPort;
    cachePath?: string;
    nativeOnly?: boolean;
    reuseSessionId?: string;
  }) {
    this.nativeDriver = opts?.nativeDriver ?? new JlcNativeLibDriver({ driver: opts?.driver, detectCliFn: opts?.detectCliFn });
    this.mirrorClient = opts?.mirrorClient ?? new LcscCatalogClient({ cachePath: opts?.cachePath });
    this.nativeOnly = opts?.nativeOnly === true;
    this.reuseSessionId = opts?.reuseSessionId;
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
    if (uniqueCodes.length === 0) return { parts: {}, onlineQueried: false, warnings: [] };

    const warnings: string[] = [];
    const [nativeRes, mirrorRes] = await Promise.all([
      opts?.offline
        ? Promise.resolve<NativeLibLookupResult>({ ok: false, parts: {}, warnings: [] })
        : this.nativeDriver.lookupByLcscIds(uniqueCodes, { sessionId: this.reuseSessionId }),
      this.nativeOnly
        ? Promise.resolve({ parts: {} as Record<string, LcscCatalogPart | null>, onlineQueried: false, warnings: [] as string[] })
        : this.mirrorClient.lookupParts(uniqueCodes, opts),
    ]);

    warnings.push(...nativeRes.warnings, ...mirrorRes.warnings);
    const parts: Record<string, LcscCatalogPart | null> = {};

    for (const code of uniqueCodes) {
      const hasNative = code in nativeRes.parts;
      const hasMirror = code in mirrorRes.parts;
      if (!hasNative && !hasMirror) continue;
      parts[code] = mergeNativeAndMirrorCatalogPart(
        hasNative ? nativeRes.parts[code] : undefined,
        hasMirror ? mirrorRes.parts[code] : undefined,
      );
    }

    return {
      parts,
      onlineQueried: nativeRes.ok || mirrorRes.onlineQueried,
      warnings,
    };
  }

  async findBasicAlternative(query: string, pkgFamily?: string): Promise<LcscCatalogPart | null> {
    if (!this.nativeOnly && this.mirrorClient.findBasicAlternative) {
      const alt = await this.mirrorClient.findBasicAlternative(query, pkgFamily);
      if (alt) return alt;
    }
    const q = pkgFamily ? `${query} ${pkgFamily}` : query;
    const native = await this.nativeDriver.searchDevices(q, { limit: 8, sessionId: this.reuseSessionId });
    return native.items.find((p) => p.isBasic) ?? native.items[0] ?? null;
  }

  async searchByKeyword(query: string, limit = 6): Promise<LcscCatalogPart[]> {
    const [nativeRes, mirrorItems] = await Promise.all([
      this.nativeDriver.searchDevices(query, { limit, sessionId: this.reuseSessionId }),
      !this.nativeOnly && this.mirrorClient.searchByKeyword
        ? this.mirrorClient.searchByKeyword(query, limit)
        : Promise.resolve<LcscCatalogPart[]>([]),
    ]);

    const mirrorByCode = new Map(mirrorItems.map((m) => [m.lcscCode.toUpperCase(), m]));
    const nativeByCode = new Map(nativeRes.items.map((n) => [n.lcscCode.toUpperCase(), n]));

    // Enrich any mirror-only hits via cold-start-safe eda.lib_Device.getByLcscIds
    const unenrichedMirrorCodes = mirrorItems
      .map((m) => m.lcscCode)
      .filter((c) => !nativeByCode.has(c.toUpperCase()));
    if (unenrichedMirrorCodes.length > 0) {
      const enrich = await this.nativeDriver.lookupByLcscIds(unenrichedMirrorCodes, {
        sessionId: this.reuseSessionId,
      });
      for (const [code, part] of Object.entries(enrich.parts)) {
        if (part) nativeByCode.set(code.toUpperCase(), part);
      }
    }

    const out: LcscCatalogPart[] = [];
    const seen = new Set<string>();

    for (const np of nativeRes.items) {
      const key = np.lcscCode.toUpperCase();
      seen.add(key);
      const fused = mergeNativeAndMirrorCatalogPart(np, mirrorByCode.get(key));
      if (fused) out.push(fused);
    }
    for (const mp of mirrorItems) {
      const key = mp.lcscCode.toUpperCase();
      if (!seen.has(key)) {
        seen.add(key);
        const fused = mergeNativeAndMirrorCatalogPart(nativeByCode.get(key), mp);
        if (fused) out.push(fused);
      }
    }
    const isCommunityPseudoCode = (code: string): boolean => /^C99\d{7,}$/i.test(code);
    out.sort((a, b) => {
      const score = (p: LcscCatalogPart): number => {
        let s = 0;
        if (!isCommunityPseudoCode(p.lcscCode)) s += 100;
        if (p.source === 'jlc-native+mirror') s += 40;
        if (p.isBasic) s += 20;
        if (!p.stockUnknown && p.stock > 0) s += 10;
        return s;
      };
      return score(b) - score(a);
    });
    return out.slice(0, limit);
  }
}
