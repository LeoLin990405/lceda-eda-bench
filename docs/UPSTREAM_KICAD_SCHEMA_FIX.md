# Upstream Contribution Package · `easyeda/kicad-to-easyeda-eprj3` (v1.0.9)

> **#嘉立创EDA AI生态热身赛** · Discovered & verified live via **EDA-Bench (`v0.12.0`–`v1.0.0-rc1`)** using official `lceda-pro v4.1.128.eafc08c8 format validate`.  
> **Filed Upstream Issue**: https://github.com/easyeda/kicad-to-easyeda-eprj3/issues/5

## Summary

Converting the official sample project (`example/kicad/kicad-project`) with `easyeda/kicad-to-easyeda-eprj3@1.0.9` (`node scripts/convert-kicad.js`) produces a schematic `.esch2` that passes `lceda-pro format validate` with **0 errors**, but produces a `pcb/PCB1.epcb2` that fails `lceda-pro format validate` with **65 `ERROR`-level schema violations** across 4 deterministic root causes.

Applying the 4 minimal fixes below reduces `lceda-pro format validate` errors on `PCB1.epcb2` from **65 → 0** without altering any copper, net, pad, or silkscreen geometry.

---

## Minimal Reproduction

```bash
git clone https://github.com/easyeda/kicad-to-easyeda-eprj3.git
cd kicad-to-easyeda-eprj3
node scripts/convert-kicad.js example/kicad/kicad-project /tmp/out-eprj3
lceda-pro format validate --file /tmp/out-eprj3/pcb/PCB1.epcb2
```

Observed output on `lceda-pro v4.1.128`:
- `summary.error`: **65** (`SCHEMA_REQUIRED` + illegal `PART` inside `FOOTPRINT` sub-docs).

---

## Root Causes & Surgical Upstream Fixes

### 1 & 2. Embedded `FOOTPRINT` sub-documents omit full `CANVAS` fields and emit illegal `PART` records (63 errors)

In `scripts/lib/elibz2.js:123`, standalone `.elibz2` export already passes `{ includePart: false, canvasBody: FOOTPRINT_CANVAS }` to `buildFootprintRecords(...)`. However, embedded `FOOTPRINT` sub-documents written into `PCB1.epcb2` (`scripts/lib/kicad-to-eprj3.js:521–531`) fall back to bare `{ originX: 0, originY: 0 }` and emit a `PART` record:

```js
// scripts/lib/kicad-to-eprj3.js:521-531
records.push({
  head: { type: 'CANVAS', ticket: ++ticket, id: 'CANVAS' },
  body: opts.canvasBody || { originX: 0, originY: 0 }
});
if (opts.includePart !== false) {
  records.push({
    head: { type: 'PART', ticket: ++ticket, id: partId },
    body: { BBOX: [minX, minY, maxX, maxY], title: '' }
  });
}
```

**Recommended Fix**: Pass `{ includePart: false, canvasBody: FOOTPRINT_CANVAS }` (or default `includePart` to `false` and backfill the 12 required `CANVAS` fields `unit`, `gridXSize`, `gridYSize`, `snapXSize`, `snapYSize`, `altSnapXSize`, `altSnapYSize`, `gridType`, `multiGridType`, `multiGridRatio`, `highlightValue`, `layerBrightness`) when generating `FOOTPRINT` docs for `PCB1.epcb2`.

---

### 3. Empty `RULE_SELECTOR` `{}` stub emitted in `PCB1.epcb2` (1 error)

In `scripts/lib/pcb-convert.js:425`:

```js
// scripts/lib/pcb-convert.js:425
{ head: { type: 'RULE_SELECTOR', ticket: 0, id: JSON.stringify(['RULE_SELECTOR', ['NET', '']]) }, body: {} },
```

`lceda-pro format validate` rejects an empty `RULE_SELECTOR` payload with `SCHEMA_REQUIRED`.

**Recommended Fix**: Omit empty `RULE_SELECTOR` stubs (or populate required selector fields when rules are present).

---

### 4. `PREFERENCE` template omits required `"preferenceConfig"` field (1 error)

In `scripts/lib/pcb-config.json:1991`, the `PREFERENCE` record body omits `"preferenceConfig": ""`, causing:

```json
{
  "severity": "error",
  "code": "SCHEMA_REQUIRED",
  "message": "缺少必填字段 \"preferenceConfig\"",
  "type": "PREFERENCE",
  "id": "PREFERENCE"
}
```

**Recommended Fix**: Add `"preferenceConfig": ""` to the `PREFERENCE` body in `scripts/lib/pcb-config.json`.

---

## Verified Result (`eda-bench import-kicad`)

EDA-Bench ships a pure, zero-I/O post-conversion normalizer ([`src/core/kicad-bridge.ts`](../src/core/kicad-bridge.ts)) and CLI bridge (`eda-bench import-kicad`) that applies these exact 4 fixes deterministically:

```bash
node dist/cli.js import-kicad \
  --kicad /tmp/kicad-to-easyeda-eprj3/example/kicad/kicad-project \
  --out runs/v012-kicad-import \
  --project-name KiCad_Verified_Sample
```

Verified live JSON output on `lceda-pro v4.1.128.eafc08c8`:
- `formatErrorsBefore`: **65**
- `formatErrorsAfter`: **0**
- `normalization`: `{ footprintCanvasPatched: 6, illegalFootprintPartsRemoved: 6, ruleRecordsPatched: 2, totalPatches: 14 }`
