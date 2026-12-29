# Sim-to-Real DSLR Optical BOM Reconciliation (`inspect-photo` / AOI)

EDA-Bench bridges **CAD design truth** (`.eprj3` or Reference Board Contracts) with **physical PCBA photographs** via high-resolution DSLR inspection, 1:1 ROI cropping / multi-tile scanning, deterministic BOM reconciliation, and live JLCPCB/LCSC silkscreen lookup.

## Why Blind Full-Board VLM Prompts Fail (and How EDA-Bench Prevents It)

1. **Downscaling destroys laser markings**: Feeding a 24MP DSLR image directly into a VLM shrinks QFN/BGA laser markings to <4 px, causing hallucinated IC part numbers.
   - **Solution**: Capture a sharp orthogonal overview photo, then inspect dense functional regions with **1:1 lossless ROI crops** or **overlapping multi-tile scans** (Studio's `visionCanvas` + `runMultiTileBoardInspection`, which deduplicates overlapping border detections via `mergeMultiTileVisionAnalyses`).
2. **Unanchored guessing**: Asking a VLM "list every chip" without expected BOM context yields inconsistent designators and missed substitutions.
   - **Solution**: EDA-Bench injects the structured ground-truth BOM (`formatExpectedBomForVisionPrompt`) into the VLM prompt and runs deterministic matching (`reconcileBomWithVision`) against expected designators, laser markings, and live LCSC search hits.

---

## Built-in Reference Board Contracts (`eda-bench://contracts`)

When you have a physical board photo **without** a `.eprj3` source project, anchor reconciliation to a built-in Reference Board Contract (or inspect `eda-bench://contracts` for the live list):

| Contract Slug (`--contract` / `contractId`) | Board | Primary Focus Areas |
|---|---|---|
| `pico-2w` (`ws-ref-pico-2w`) | Raspberry Pi Pico 2 W | RP2350A (QFN-60), W25Q32RV Flash, RT6154 PMIC, CYW43439 wireless shield, 12MHz crystal |
| `xiaobao-rk3566` (`ws-ref-xiaobao-rk3566`) | 小宝 NAS RK3566 | RK3566 SoC, RK809-5 PMIC, DDR4/LPDDR4, eMMC Flash, Gigabit PHY (RTL8211F/YT8531), RJ45 |
| `rk3568` (`ws-ref-rk3568`) | RK3568 开发板 | RK3568 industrial BGA, RK809-5 PMIC, DDR4/LPDDR4X, eMMC, Gigabit PHY, USB-UART/Hub/Codec |

*(Additional contracts added to `REFERENCE_BOARD_CONTRACTS`, such as SPI/I2C display modules, are automatically exposed by `eda-bench://contracts`.)*

---

## Running Optical Reconciliation

### Via MCP (Recommended for Agents)
1. Optionally read `eda-bench://contracts` to pick a `contractId` when no `.eprj3` exists.
2. Invoke Prompt `real-board-aoi`, or call `eda_verify_board` / `eda_reconcile_photo`:
   ```json
   {
     "photoPath": "/abs/path/to/board-top-dslr.jpg",
     "contractId": "xiaobao-rk3566",
     "vendorId": "ollama",
     "modelOverride": "gemma4:26b",
     "verifyLcsc": true
   }
   ```
   Or with a real `.eprj3` project (runs **both** 5-layer CAD audit AND optical BOM reconciliation together):
   ```json
   {
     "projectPath": "/abs/path/to/MyBoard.eprj3",
     "includePcb": true,
     "verifyLcsc": true,
     "photoPath": "/abs/path/to/board-top-dslr.jpg",
     "vendorId": "google",
     "modelOverride": "gemini-2.5-flash"
   }
   ```

### Via CLI
```bash
# Reconcile against built-in Reference Board Contract (local Ollama VLM)
node dist/cli.js inspect-photo \
  --photo ./photos/xiaobao-rk3566-top.jpg \
  --contract xiaobao-rk3566 \
  --vendor ollama \
  --model gemma4:26b \
  --out runs/aoi-rk3566

# Reconcile against your own .eprj3 project
node dist/cli.js inspect-photo \
  --photo ./photos/my-board-top.jpg \
  --project ./hardware/MyBoard.eprj3 \
  --vendor google \
  --model gemini-2.5-flash \
  --out runs/aoi-my-board
```

### Via EDA-Bench Studio (`node dist/cli.js studio`)
Use Studio when you need interactive:
- Pan/zoom on full DSLR resolution + drag-box **1:1 lossless ROI crop** over tiny QFN/BGA ICs;
- Automatic **multi-tile grid scan** across dense 6-layer boards;
- **4-point homography alignment** to overlay the real board photo against the `@tracespace` CAD Gerber render with a wipe slider;
- One-click **Lock Component** from the reconciled BOM table straight into `.eda-bench/decisions.jsonl`.

---

## Triaging Reconciliation Statuses

Every row in `reconciliation.items` receives one deterministic status:

| Status | Meaning | Required Engineering Action |
|---|---|---|
| `MATCHED` | Expected designator and/or laser marking confirmed on photo (+ optional live LCSC stock hit). | Verify confidence score and check `lcscMatch` stock/pricing if preparing a production run. |
| `MISMATCH` | Designator matches expected board position, **but observed laser marking conflicts with BOM value**. | **Blocking (`ACTION_REQUIRED`)**. Inspect 1:1 crop immediately for wrong part, pin-incompatible substitute, or stale BOM before power-on! |
| `UNVERIFIED` | Expected BOM component not seen in current photo/ROI. | Do **not** assume missing yet — check if component is on the bottom layer, covered by heatsink/shield, DNP, or outside the ROI crop. Take a targeted 1:1 ROI shot to confirm. |
| `EXTRA` | Physical component detected on board but absent from BOM. | Determine whether it is a mechanical/shield part, an undocumented rework/bodge, or a BOM omission that must be back-annotated into `.eprj3`. |

---

## Photography & Lighting Checklist for Best Accuracy
- Shoot **perpendicular (90°)** to the PCB to minimize perspective distortion and BGA/QFN shadow occlusion.
- Use **diffused raking light** (45° soft light) so laser-etched black-on-black IC markings pop without specular glare on flux/solder mask.
- Avoid heavy JPEG recompression; PNG or high-quality DSLR JPEG (`>= 2000px` on the long edge) gives the highest silkscreen recall.
- Keep `reconciliation.suspectedDefectsCount` separate from BOM mismatches: suspected solder bridges, tombstones, or skewed leads trigger `ACTION_REQUIRED` even when BOM coverage is high.
