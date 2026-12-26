import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  analyzeActivePowerTelemetry,
  buildActivePowerChainDeck,
  buildActivePowerWaveformSeries,
  parseActivePowerTrace,
  simulateActivePowerFallback,
} from '../core/active-spice.js';
import {
  arePackagesCompatible,
  evaluateLcscPartTruth,
  normalizeLcscCode,
  normalizePackageFamily,
  parseJlcSearchPayload,
} from '../core/lcsc-truth.js';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import { renderWaveformSvg } from '../core/waveform-sim.js';
import { LcscCatalogClient } from '../drivers/lcsc-catalog.js';
import { detectNgspice, NgspiceCliDriver } from '../drivers/ngspice-driver.js';
import { BOARD_LDO_VERIFIED_LCSC_SNAPSHOT } from '../tasks/boards/board-active-lcsc.js';

const SAMPLE_LDO_ENET = JSON.stringify({
  version: '2.0.0',
  components: {
    r1: {
      props: { Designator: 'R1', Value: '5.1kΩ', FootprintName: 'R0603', 'Supplier Part': 'C23186' },
      pins: { '1': 'USB_CC1', '2': 'GND' },
    },
    c2: {
      props: { Designator: 'C2', Value: '10uF', FootprintName: 'C0805', 'Supplier Part': 'C15850' },
      pins: { '1': 'VDD_3V3', '2': 'GND' },
    },
    u1: {
      props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223', 'Supplier Part': 'C6186' },
      pins: { '1': 'GND', '2': 'VDD_3V3', '3': 'VIN_5V' },
    },
    d1: {
      props: { Designator: 'D1', Value: 'SS34', FootprintName: 'SMA', 'Supplier Part': 'C8678' },
      pins: { '1': 'VBUS', '2': 'VIN_5V' },
    },
  },
});

test('v0.13.0 pure LCSC catalog parser, package normalizer, and truth gate catch hallucinated code, OOS & pkg mismatch', () => {
  assert.equal(normalizeLcscCode(' c23186 '), 'C23186');
  assert.equal(normalizePackageFamily('RES-SMD_0603'), '0603');
  assert.equal(normalizePackageFamily('SMA(DO-214AC)'), 'SMA');
  assert.equal(arePackagesCompatible('C0805', '0805').compatible, true);
  assert.equal(arePackagesCompatible('C0805', '0603').compatible, false);

  const parsed = parseJlcSearchPayload({
    components: [
      {
        lcsc: 23186,
        mfr: '0603WAF5101T5E',
        package: '0603',
        description: '100mW 5.1kΩ 75V 0603 Resistor',
        stock: 11736093,
        price: '1-999:0.0015,1000-4999:0.0011',
        is_basic: true,
      },
    ],
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.lcscCode, 'C23186');
  assert.equal(parsed[0]!.unitPriceUsd, 0.0015);
  assert.equal(parsed[0]!.ratedVoltageV, 75);
  assert.equal(parsed[0]!.ratedPowerMw, 100);

  // Clean BOM passes
  const nl = parseJlcNetlist(SAMPLE_LDO_ENET);
  const clean = evaluateLcscPartTruth(nl, BOARD_LDO_VERIFIED_LCSC_SNAPSHOT);
  assert.equal(clean.passed, true);
  assert.equal(clean.verifiedCount, 4);
  assert.ok(clean.estimatedUnitBomUsd > 0.25 && clean.estimatedUnitBomUsd < 0.3);

  // Hallucinated C99999999 + 0805/0603 package mismatch + OOS part caught cleanly
  const badNl = parseJlcNetlist(
    SAMPLE_LDO_ENET.replace('C23186', 'C99999999').replace('C15850', 'C14663'),
  );
  const badRes = evaluateLcscPartTruth(badNl, {
    ...BOARD_LDO_VERIFIED_LCSC_SNAPSHOT,
    C6186: { ...BOARD_LDO_VERIFIED_LCSC_SNAPSHOT.C6186!, stock: 0, inStock: false },
  });
  assert.equal(badRes.passed, false);
  const codes = new Set(badRes.findings.map((f) => f.code));
  assert.ok(codes.has('LCSC_PART_NOT_FOUND'));
  assert.ok(codes.has('LCSC_PACKAGE_MISMATCH'));
  assert.ok(codes.has('LCSC_OUT_OF_STOCK'));
});

test('v0.13.0 LcscCatalogClient caches HTTP payloads on disk and degrades gracefully offline', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eda-lcsc-test-'));
  const cachePath = path.join(tmpDir, 'lcsc-cache.json');
  let fetchCalls = 0;
  try {
    const mockFetch: typeof fetch = async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes('C23186')) {
        return new Response(
          JSON.stringify({
            components: [
              {
                lcsc: 23186,
                mfr: '0603WAF5101T5E',
                package: '0603',
                description: '100mW 5.1kΩ 75V 0603 Resistor',
                stock: 999999,
                price: '1-999:0.0015',
                is_basic: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ components: [] }), { status: 200 });
    };

    const client = new LcscCatalogClient({ cachePath, fetchImpl: mockFetch });
    const first = await client.lookupParts(['C23186', 'C99999999']);
    assert.equal(first.onlineQueried, true);
    assert.equal(first.parts.C23186?.mfr, '0603WAF5101T5E');
    assert.equal(first.parts.C99999999, null);
    assert.equal(fetchCalls, 2);

    // Second lookup hits disk cache (0 HTTP calls even in offline mode)
    const second = await client.lookupParts(['C23186'], { offline: true });
    assert.equal(second.onlineQueried, false);
    assert.equal(second.parts.C23186?.source, 'disk-cache');
    assert.equal(fetchCalls, 2);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('v0.13.0 active-device NGspice subcircuit (SS34 + closed-loop LDO) catches ripple collapse & thermal runaway', async () => {
  const normalOpts = {
    title: 'Active LDO Nominal 10uF',
    vinVolts: 5.0,
    vinRippleVpp: 0.12,
    hasSchottky: true,
    voutTargetVolts: 3.3,
    dropoutVolts: 1.1,
    outputCapF: 10e-6,
    loadCurrentMa: 200,
    loadStepMa: 250,
  };
  const shrunkOpts = { ...normalOpts, title: 'Active LDO Shrunk 10nF', outputCapF: 10e-9 };
  const hotOpts = { ...normalOpts, title: 'Active LDO Heavy Thermal', loadCurrentMa: 900, loadStepMa: 150 };

  const deck = buildActivePowerChainDeck(normalOpts);
  assert.ok(deck.includes('.MODEL D_SS34') && deck.includes('.SUBCKT LDO_REG'));

  const det = await detectNgspice();
  const drv = new NgspiceCliDriver(det);

  async function runOne(opts: typeof normalOpts) {
    if (drv.available) {
      const out = await drv.runDeck(buildActivePowerChainDeck(opts));
      if (out.ok) {
        const parsed = parseActivePowerTrace(out.stdout);
        if (parsed.length >= 10) return parsed;
      }
    }
    return simulateActivePowerFallback(opts);
  }

  const normalSamples = await runOne(normalOpts);
  const shrunkSamples = await runOne(shrunkOpts);
  const hotSamples = await runOne(hotOpts);

  const rippleRule = {
    id: 'ldo-ripple',
    description: 'Ripple <= 130mVpp',
    ldoDesignator: 'U1',
    outputCapDesignator: 'C2',
    maxRippleMv: 130,
    maxJunctionTempC: 100,
  };
  const normalAn = analyzeActivePowerTelemetry(normalSamples, rippleRule);
  const shrunkAn = analyzeActivePowerTelemetry(shrunkSamples, rippleRule);
  const hotAn = analyzeActivePowerTelemetry(hotSamples, {
    ...rippleRule,
    maxRippleMv: undefined,
    maxJunctionTempC: 100,
  });

  assert.equal(normalAn.passed, true, `Expected nominal 10uF pass, got ${JSON.stringify(normalAn)}`);
  assert.equal(shrunkAn.passed, false, `Expected 10nF ripple fail, got ${JSON.stringify(shrunkAn)}`);
  assert.ok(shrunkAn.vOutRippleMv > normalAn.vOutRippleMv + 25);
  assert.equal(hotAn.passed, false, `Expected heavy-load thermal fail, got ${JSON.stringify(hotAn)}`);
  assert.ok(hotAn.ldoJunctionTempC > 100);

  // Explicitly verify pure-TS fallback parity so hosts without ngspice match ngspice-47 calibration
  const fbNormal = analyzeActivePowerTelemetry(simulateActivePowerFallback(normalOpts), rippleRule);
  const fbShrunk = analyzeActivePowerTelemetry(simulateActivePowerFallback(shrunkOpts), rippleRule);
  const fbHot = analyzeActivePowerTelemetry(simulateActivePowerFallback(hotOpts), {
    ...rippleRule,
    maxRippleMv: undefined,
    maxJunctionTempC: 100,
  });
  assert.equal(fbNormal.passed, true, `Expected fallback 10uF pass, got ${JSON.stringify(fbNormal)}`);
  assert.equal(fbShrunk.passed, false, `Expected fallback 10nF fail, got ${JSON.stringify(fbShrunk)}`);
  assert.equal(fbHot.passed, false, `Expected fallback heavy-load thermal fail, got ${JSON.stringify(fbHot)}`);

  const svg = renderWaveformSvg([buildActivePowerWaveformSeries(rippleRule, normalSamples, normalAn, '10uF')], drv.available ? drv.version : 'pure-ts-fallback');
  assert.ok(svg.includes('<svg') && svg.includes('Active Power Chain'));
});
