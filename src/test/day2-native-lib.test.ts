import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  mergeNativeAndMirrorCatalogPart,
  parseJlcNativeDeviceItems,
  summarizeNativeLibraryCoverage,
} from '../core/jlc-native-lib.js';
import { evaluateLcscPartTruth } from '../core/lcsc-truth.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import type { LcscCatalogPart, LcscCatalogPort } from '../core/sim-types.js';
import type { EdaDriverPort } from '../core/types.js';
import { DualSourceLcscCatalogClient, JlcNativeLibDriver } from '../drivers/jlc-native-lib.js';
import { executeMcpTool } from '../mcp/tools.js';
import { verifyProjectBomWithLcsc } from '../runners/bom-verifier.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const REAL_NATIVE_DEVICES_SAMPLE = [
  {
    uuid: '0f0661658cdd4f45888ea39caf7e9650',
    libraryUuid: '0819f05c4eef4c71ace90d822a990e87',
    name: '0603WAF4701T5E',
    symbolUuid: 'f0d0fbaf53fd47efac1bc2b7375ab3ea',
    footprintUuid: '50b4943912284dab97752312e589e9e2',
    model3DName: 'R0603',
    model3DUuid: 'fc143cca1e79419f9cd78b61e9279f08',
    description: '电阻类型:厚膜电阻;阻值:4.7kΩ;精度:±1%;功率:100mW;工作电压:75V;',
    otherProperty: {
      'Supplier Part': 'C23162',
      Manufacturer: 'UNI-ROYAL(厚声)',
      'Manufacturer Part': '0603WAF4701T5E',
      'Supplier Footprint': '0603',
      'JLCPCB Part Class': 'Basic Part',
      Datasheet: 'https://item.szlcsc.com/datasheet/0603WAF4701T5E/23889.html',
      'Power(Watts)': '100mW',
      'Voltage-Supply(Max)': '75V',
    },
  },
  {
    uuid: '8c1f4a9e9d204b148b36ce719c891bd1',
    libraryUuid: '0819f05c4eef4c71ace90d822a990e87',
    name: 'CL21A106KAYNNNE_C15850',
    symbolUuid: '5f9529790e034d94aefbb6c46308260a',
    footprintUuid: 'ccb32feceadc4298b406326a506ce8e7',
    model3DName: 'C0805_L2.0-W1.3-H1.3',
    model3DUuid: '1ba041120af144c991958decab20d241',
    description: '容值:10uF;精度:±10%;额定电压:25V;温度系数:X5R;',
    otherProperty: {
      'Supplier Part': 'C15850',
      Manufacturer: 'SAMSUNG(三星)',
      'Manufacturer Part': 'CL21A106KAYNNNE',
      'Supplier Footprint': '0805',
      'JLCPCB Part Class': 'Basic Part',
      Datasheet: 'https://item.szlcsc.com/datasheet/CL21A106KAYNNNE/16532.html',
    },
  },
];

const SAMPLE_NETLIST = parseJlcNetlist(
  JSON.stringify({
    version: '2.0.0',
    projectId: 'day2-native-test',
    components: {
      r1: {
        props: { Designator: 'R1', Value: '4.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'I2C_SDA' } },
      },
      c1: {
        props: { Designator: 'C1', Value: '10uF', FootprintName: 'C0805', 'Supplier Part': 'C15850' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
      },
    },
  }),
);

test('Day 2 pure eda.lib_Device parser, dual-source fusion & native-only stockUnknown truth check', () => {
  const parsed = parseJlcNativeDeviceItems(REAL_NATIVE_DEVICES_SAMPLE);
  assert.equal(parsed.length, 2);
  const r1 = parsed[0]!;
  assert.equal(r1.lcscCode, 'C23162');
  assert.equal(r1.mfr, 'UNI-ROYAL(厚声)');
  assert.equal(r1.packageName, '0603');
  assert.equal(r1.isBasic, true);
  assert.equal(r1.stock, -1);
  assert.equal(r1.stockUnknown, true);
  assert.equal(r1.inStock, false);
  assert.equal(r1.stockStatus, 'unknown');
  assert.equal(r1.ratedPowerMw, 100);
  assert.equal(r1.ratedVoltageV, 75);
  assert.equal(r1.model3DName, 'R0603');
  assert.ok(r1.datasheetUrl?.includes('szlcsc.com'));
  assert.equal(r1.source, 'jlc-native');

  const c1 = parsed[1]!;
  assert.equal(c1.lcscCode, 'C15850');
  assert.equal(c1.ratedVoltageV, 25);
  assert.equal(c1.stock, -1);
  assert.equal(c1.stockUnknown, true);
  assert.equal(c1.inStock, false);
  assert.equal(c1.stockStatus, 'unknown');

  // Dual-source fusion enriches official native metadata with live mirror stock & pricing
  const mirrorC23162: LcscCatalogPart = {
    lcscCode: 'C23162',
    mfr: 'UNI-ROYAL',
    packageName: '0603',
    description: '4.7k 0603',
    stock: 950000,
    unitPriceUsd: 0.0012,
    isBasic: true,
    isPreferred: false,
    category: 'Resistors',
    subcategory: 'Chip Resistor',
    inStock: true,
    ratedVoltageV: null,
    ratedPowerMw: null,
    source: 'live-api',
  };
  const fused = mergeNativeAndMirrorCatalogPart(r1, mirrorC23162);
  assert.ok(fused);
  assert.equal(fused.source, 'jlc-native+mirror');
  assert.equal(fused.stock, 950000);
  assert.equal(fused.stockUnknown, false);
  assert.equal(fused.inStock, true);
  assert.equal(fused.stockStatus, 'in_stock');
  assert.equal(fused.unitPriceUsd, 0.0012);
  assert.equal(fused.model3DName, 'R0603');
  assert.equal(fused.datasheetUrl, r1.datasheetUrl);
  assert.equal(fused.ratedPowerMw, 100);

  // Native-only part with stockUnknown=true & inStock=false MUST NOT false-fail OUT_OF_STOCK
  const truth = evaluateLcscPartTruth(SAMPLE_NETLIST, {
    C23162: fused,
    C15850: c1,
  });
  assert.equal(truth.passed, true);
  assert.equal(truth.verifiedCount, 2);
  assert.equal(truth.outOfStockCount, 0);
  assert.equal(truth.rows.find((r) => r.designator === 'R1')?.stockStatus, 'in_stock');
  assert.equal(truth.rows.find((r) => r.designator === 'C1')?.stockStatus, 'unknown');
  assert.equal(truth.rows.find((r) => r.designator === 'C1')?.stockUnknown, true);
  assert.equal(truth.metrics.lcscNativeVerifiedCount, 2);
  assert.equal(truth.metrics.lcscWith3dModelCount, 2);

  const cov = summarizeNativeLibraryCoverage(truth.rows);
  assert.equal(cov.totalWithLcsc, 2);
  assert.equal(cov.nativeVerifiedCount, 2);
  assert.equal(cov.dualSourceCount, 1);
  assert.equal(cov.nativeOnlyCount, 1);
  assert.equal(cov.with3dModelCount, 2);
  assert.equal(cov.withDatasheetCount, 2);
  assert.equal(cov.model3dCoveragePct, 100);
});

test('Day 2 DualSourceLcscCatalogClient, single-session verifyProjectBomWithLcsc & MCP #13 eda_search_jlc_library', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day2-lib-'));
  const prevSandbox = process.env.EDA_BENCH_SANDBOX_ROOT;
  process.env.EDA_BENCH_SANDBOX_ROOT = path.join(tmp, 'sandboxes');

  let sessionOpens = 0;
  const mockDriver: EdaDriverPort = {
    executable: '/mock/lceda-pro',
    async formatValidate() {
      return { ok: true, value: { ok: true, summary: { error: 0, warning: 0, info: 0 }, problems: [] } };
    },
    async listSessions() {
      return { ok: true, value: [] };
    },
    async invokeCode<T>(_sid: string, code: string) {
      if (code.includes('getByLcscIds')) {
        return { ok: true, value: REAL_NATIVE_DEVICES_SAMPLE as unknown as T };
      }
      if (code.includes('lib_Device.search')) {
        return { ok: true, value: REAL_NATIVE_DEVICES_SAMPLE as unknown as T };
      }
      return {
        ok: true,
        value: {
          projectUuid: 'day2-proj',
          persisted: { ok: true },
          consistent: { ok: true },
          overlaps: { checkedCount: 2, overlaps: [] },
          drcViolations: [],
          netlistText: JSON.stringify({
            version: '2.0.0',
            projectId: 'day2-bom',
            components: {
              r1: {
                props: { Designator: 'R1', Value: '4.7kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23162' },
                pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'I2C_SDA' } },
              },
              c1: {
                props: { Designator: 'C1', Value: '10uF', FootprintName: 'C0805', 'Supplier Part': 'C15850' },
                pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
              },
            },
          }),
          bomCsvText: 'Quantity,Designator,Value,Supplier Part\n1,R1,4.7kΩ,C23162\n1,C1,10uF,C15850\n',
          exportErrors: {},
        } as unknown as T,
      };
    },
    async withHeadlessSession(_projectPath, fn, hooks) {
      sessionOpens++;
      await hooks?.onOpen?.('day2-sid');
      try {
        return await fn('day2-sid');
      } finally {
        await hooks?.onClose?.('day2-sid', true);
      }
    },
  };

  const mockMirror: LcscCatalogPort = {
    async lookupParts(codes) {
      const parts: Record<string, LcscCatalogPart | null> = {};
      for (const c of codes) {
        if (c === 'C23162') {
          parts[c] = {
            lcscCode: 'C23162',
            mfr: 'UNI-ROYAL',
            packageName: '0603',
            description: '4.7k 0603',
            stock: 800000,
            unitPriceUsd: 0.001,
            isBasic: true,
            isPreferred: false,
            category: 'Resistors',
            subcategory: 'Chip',
            inStock: true,
            ratedVoltageV: null,
            ratedPowerMw: null,
            source: 'live-api',
          };
        }
      }
      return { parts, onlineQueried: true, warnings: [] };
    },
    async searchByKeyword() {
      return [];
    },
  };

  try {
    // 1. DualSourceLcscCatalogClient fuses native + mirror and keeps native-only when mirror misses C15850
    const dual = new DualSourceLcscCatalogClient({
      nativeDriver: new JlcNativeLibDriver({ driver: mockDriver }),
      mirrorClient: mockMirror,
    });
    const res = await dual.lookupParts(['C23162', 'C15850', 'C999999999']);
    assert.equal(res.onlineQueried, true);
    assert.equal(res.parts.C23162?.source, 'jlc-native+mirror');
    assert.equal(res.parts.C23162?.stock, 800000);
    assert.equal(res.parts.C23162?.model3DName, 'R0603');
    assert.equal(res.parts.C15850?.source, 'jlc-native');
    assert.equal(res.parts.C15850?.stockUnknown, true);
    assert.equal(res.parts.C999999999, null);

    // 2. verifyProjectBomWithLcsc reuses the SAME headless session (sessionOpens increases by 1 only!)
    const opensBefore = sessionOpens;
    const bomOutDir = path.join(tmp, 'bom-out');
    const bomRes = await verifyProjectBomWithLcsc({
      projectPath: path.join(REPO_ROOT, 'fixtures', 'board-i2c-sensor-bus'),
      nativeOnly: true,
      outDir: bomOutDir,
      driver: mockDriver,
    });
    assert.equal(sessionOpens - opensBefore, 1, 'verifyProjectBomWithLcsc must reuse 1 headless session');
    assert.equal(bomRes.truth.passed, true);
    assert.equal(bomRes.nativeCoverage.nativeVerifiedCount, 2);
    assert.equal(bomRes.nativeCoverage.model3dCoveragePct, 100);
    assert.ok(bomRes.reportMdPath);
    const mdText = await readFile(bomRes.reportMdPath, 'utf8');
    assert.ok(mdText.includes('3D Model'));
    assert.ok(mdText.includes('szlcsc.com'));

    // 3. MCP Tool #13 eda_search_jlc_library works end-to-end
    const mcpRes = await executeMcpTool(
      'eda_search_jlc_library',
      { query: '4.7k 0603', limit: 4, nativeOnly: true },
      { driver: mockDriver },
    );
    assert.ok(!mcpRes.isError);
    const mcpJson = JSON.parse(mcpRes.content[0]!.text) as {
      query: string;
      count: number;
      nativeCount: number;
      items: Array<{
        lcscCode: string;
        stock: number;
        stockUnknown?: boolean;
        inStock: boolean;
        stockStatus: string;
        model3DName?: string;
        datasheetUrl?: string;
      }>;
    };
    assert.equal(mcpJson.query, '4.7k 0603');
    assert.equal(mcpJson.count, 2);
    assert.equal(mcpJson.nativeCount, 2);
    assert.equal(mcpJson.items[0]?.lcscCode, 'C23162');
    assert.equal(mcpJson.items[0]?.model3DName, 'R0603');
    assert.equal(mcpJson.items[0]?.stock, -1);
    assert.equal(mcpJson.items[0]?.stockUnknown, true);
    assert.equal(mcpJson.items[0]?.inStock, false);
    assert.equal(mcpJson.items[0]?.stockStatus, 'unknown');
  } finally {
    if (prevSandbox === undefined) delete process.env.EDA_BENCH_SANDBOX_ROOT;
    else process.env.EDA_BENCH_SANDBOX_ROOT = prevSandbox;
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
