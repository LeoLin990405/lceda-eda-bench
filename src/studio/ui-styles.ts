/**
 * Precision Hardware Engineering Lab Bench visual system for EDA-Bench Studio v2.3.
 * Unified brand identity shared with GitHub Pages Portal v5:
 *   Soldermask Emerald (#0A5C40 / #2DD49B) + Etched Copper (#B45309 / #F0A450) + Signal Cyan (#0B6B8A / #38BDF8)
 *   on Calibrated Mineral Drafting Ground (#EEF1ED) and Oscilloscope Chassis Dark (#090E0C).
 */
export const STUDIO_CSS = `
:root {
  --bg: #F2F4F1;
  --surface: #FAFBF9;
  --surface-2: #E6ECE7;
  --surface-code: #EBF0EC;
  --ink: #0E1612;
  --ink-2: #3E4F47;
  --ink-3: #61736B;
  --line: #CFD9D2;
  --line-strong: #AFC0B6;
  --emerald: #0B5E42;
  --emerald-bright: #107A56;
  --on-emerald: #FFFFFF;
  --emerald-soft: rgba(11, 94, 66, 0.11);
  --emerald-border: rgba(11, 94, 66, 0.38);
  --copper: #B85D19;
  --on-copper: #FFFFFF;
  --copper-soft: rgba(184, 93, 25, 0.12);
  --signal: #0B6B8A;
  --signal-soft: rgba(11, 107, 138, 0.11);
  --pass-bg: #DCF3E8;
  --pass-fg: #0C6B47;
  --fail-bg: #FCE7E6;
  --fail-fg: #B42318;
  --warn-bg: #FDF0D5;
  --warn-fg: #924D06;
  --grid-dot: rgba(14, 22, 18, 0.085);
  --bevel-top: rgba(255, 255, 255, 0.80);
  --radius-sm: 5px;
  --radius-md: 6px;
  --radius-lg: 8px;
  --shadow-sm: 0 1px 2px rgba(14, 22, 18, 0.05);
  --shadow-toast: 0 10px 28px rgba(14, 22, 18, 0.14);
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --font-sans: "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

:root[data-theme="dark"] {
  --bg: #090E0C;
  --surface: #101815;
  --surface-2: #17221E;
  --surface-code: #0C1310;
  --ink: #EDF4F0;
  --ink-2: #9FB4AA;
  --ink-3: #6E857B;
  --line: #203029;
  --line-strong: #30473D;
  --emerald: #2DD49B;
  --emerald-bright: #4ADEAC;
  --on-emerald: #051A11;
  --emerald-soft: rgba(45, 212, 155, 0.15);
  --emerald-border: rgba(45, 212, 155, 0.44);
  --copper: #F0A450;
  --on-copper: #1E1104;
  --copper-soft: rgba(240, 164, 80, 0.16);
  --signal: #38BDF8;
  --signal-soft: rgba(56, 189, 248, 0.15);
  --pass-bg: rgba(45, 212, 155, 0.17);
  --pass-fg: #6EE7B7;
  --fail-bg: rgba(248, 113, 113, 0.18);
  --fail-fg: #FCA5A5;
  --warn-bg: rgba(251, 191, 36, 0.17);
  --warn-fg: #FCD34D;
  --grid-dot: rgba(237, 244, 240, 0.075);
  --bevel-top: rgba(255, 255, 255, 0.05);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.34);
  --shadow-toast: 0 12px 32px rgba(0, 0, 0, 0.52);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #090E0C;
    --surface: #101815;
    --surface-2: #17221E;
    --surface-code: #0C1310;
    --ink: #EDF4F0;
    --ink-2: #9FB4AA;
    --ink-3: #6E857B;
    --line: #203029;
    --line-strong: #30473D;
    --emerald: #2DD49B;
    --emerald-bright: #4ADEAC;
    --on-emerald: #051A11;
    --emerald-soft: rgba(45, 212, 155, 0.15);
    --emerald-border: rgba(45, 212, 155, 0.44);
    --copper: #F0A450;
    --on-copper: #1E1104;
    --copper-soft: rgba(240, 164, 80, 0.16);
    --signal: #38BDF8;
    --signal-soft: rgba(56, 189, 248, 0.15);
    --pass-bg: rgba(45, 212, 155, 0.17);
    --pass-fg: #6EE7B7;
    --fail-bg: rgba(248, 113, 113, 0.18);
    --fail-fg: #FCA5A5;
    --warn-bg: rgba(251, 191, 36, 0.17);
    --warn-fg: #FCD34D;
    --grid-dot: rgba(237, 244, 240, 0.075);
    --bevel-top: rgba(255, 255, 255, 0.05);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.34);
    --shadow-toast: 0 12px 32px rgba(0, 0, 0, 0.52);
  }
}

*, *::before, *::after { box-sizing: border-box; }
html, body { overflow-x: clip; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.55 var(--font-sans);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

/* Precision PCB soldermask-to-copper top chassis edge */
body::before {
  content: "";
  display: block;
  height: 3px;
  width: 100%;
  background: linear-gradient(90deg, var(--emerald) 0%, var(--emerald) 74%, var(--copper) 74%, var(--copper) 100%);
}

:focus-visible {
  outline: 2px solid var(--emerald);
  outline-offset: 2px;
}

.shell {
  max-width: 1420px;
  margin: 0 auto;
  padding: 16px 22px 64px;
}

/* Header / Instrumentation Topbar */
header.topbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px 16px;
  border-bottom: 1px solid var(--line);
  padding-bottom: 14px;
  margin-bottom: 16px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.brand-mark {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  background: var(--emerald);
  color: var(--on-emerald);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
}
.brand-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.brand h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.brand .ver {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--emerald);
  background: var(--emerald-soft);
  border: 1px solid var(--emerald-border);
  padding: 1px 7px;
  border-radius: 4px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.brand .tag {
  font-size: 12px;
  color: var(--ink-2);
  padding-left: 8px;
  border-left: 1px solid var(--line-strong);
}

.status-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.pill {
  font-family: var(--font-mono);
  font-size: 11.5px;
  padding: 4px 9px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.pill.ok {
  background: var(--pass-bg);
  color: var(--pass-fg);
  border-color: transparent;
  font-weight: 600;
}
.pill.err {
  background: var(--fail-bg);
  color: var(--fail-fg);
  border-color: transparent;
  font-weight: 600;
}
.pill.copper {
  background: var(--copper-soft);
  color: var(--copper);
  border-color: transparent;
  font-weight: 600;
}

/* Primary Mode Tabs */
nav.tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
  padding-bottom: 10px;
}
.tab {
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink-2);
  border-radius: var(--radius-md);
  padding: 7px 14px;
  font-size: 13.5px;
  cursor: pointer;
  font-weight: 600;
  font-family: inherit;
  touch-action: manipulation;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 110ms var(--ease-out);
}
.tab:active { transform: scale(0.97); }
.tab.active {
  background: var(--emerald);
  color: var(--on-emerald);
  border-color: var(--emerald);
}
@media (hover: hover) and (pointer: fine) {
  .tab:not(.active):hover {
    border-color: var(--emerald);
    color: var(--ink);
    background: var(--surface-2);
  }
}

/* Core Panels & Layout Grids */
.panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: 18px;
  margin-bottom: 16px;
  min-width: 0;
  box-shadow: inset 0 1px 0 var(--bevel-top), var(--shadow-sm);
}
.panel h2 {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.015em;
  text-wrap: balance;
}
.panel h3 {
  margin: 0 0 6px;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  text-wrap: balance;
}
.sub { color: var(--ink-2); font-size: 12.5px; margin: 0; text-wrap: pretty; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.row > * { min-width: 0; max-width: 100%; }
.between { justify-content: space-between; }

.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); gap: 14px; }
.grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 12px; }
.grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 12px; }
.grid-2 > *, .grid-3 > *, .grid-4 > * { min-width: 0; }

/* Buttons & Inputs */
.btn {
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--ink);
  border-radius: var(--radius-md);
  padding: 7px 12px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  font-family: inherit;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  touch-action: manipulation;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 110ms var(--ease-out);
}
.btn:active:not(:disabled) { transform: scale(0.97); }
.btn.primary {
  background: var(--emerald);
  color: var(--on-emerald);
  border-color: var(--emerald);
}
.btn.copper {
  background: var(--copper);
  color: var(--on-copper);
  border-color: var(--copper);
}
.btn.copied {
  background: var(--pass-bg);
  color: var(--pass-fg);
  border-color: var(--emerald-border);
}
.btn.sm { padding: 5px 9px; font-size: 12px; }
.btn.active-tool {
  background: var(--emerald-soft);
  color: var(--emerald);
  border-color: var(--emerald);
}
.btn:disabled { opacity: 0.48; cursor: not-allowed; }
@media (hover: hover) and (pointer: fine) {
  .btn:not(:disabled):not(.primary):not(.copper):hover {
    border-color: var(--emerald);
    color: var(--emerald);
    background: var(--emerald-soft);
  }
  .btn.primary:not(:disabled):hover { background: var(--emerald-bright); border-color: var(--emerald-bright); color: var(--on-emerald); }
  .btn.copper:not(:disabled):hover { filter: brightness(1.07); color: var(--on-copper); }
}

select, input[type="text"], input[type="search"], textarea {
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 13px;
  font-family: inherit;
  min-width: 0;
  max-width: 100%;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
}
select { text-overflow: ellipsis; }
input[type="checkbox"], input[type="radio"] { accent-color: var(--emerald); }
select:focus, input[type="text"]:focus, input[type="search"]:focus, textarea:focus {
  border-color: var(--emerald);
  outline: 2px solid var(--emerald-soft);
  outline-offset: 0;
}

code, pre { font-family: var(--font-mono); }
code {
  font-size: 12px;
  background: var(--surface-code);
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--line);
}
pre.code-box {
  background: var(--surface-code);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 12px;
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  max-width: 100%;
  margin: 8px 0 0;
  max-height: 290px;
  white-space: pre;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

/* KPI Strip */
.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.kpi {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 9px 11px;
}
.kpi .lbl { font-size: 11.5px; color: var(--ink-2); }
.kpi .val {
  font-family: var(--font-mono);
  font-size: 18px;
  font-weight: 700;
  margin-top: 3px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}

/* Layer Strip & PCB Renderers */
.layer-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 8px;
  margin: 12px 0;
}
.layer-card {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px 11px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.layer-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
}
.layer-card-head strong {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.3;
  word-break: break-word;
}
.pcb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 12px;
  margin: 12px 0;
}
.pcb-box {
  background: #0D1411;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px;
  color: #DCE8E1;
}
.pcb-box img {
  width: 100%;
  height: auto;
  max-height: 320px;
  object-fit: contain;
  display: block;
  margin-top: 6px;
  border-radius: 4px;
  background: #09120E;
}
.wave-box {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 12px;
  margin: 12px 0;
  text-align: center;
}
.wave-box img { max-width: 100%; height: auto; display: block; margin: 0 auto; }

.log-box {
  background: var(--surface-code);
  border: 1px solid var(--line);
  border-left: 3px solid var(--emerald);
  border-radius: 6px;
  padding: 10px 12px;
  font: 12px/1.55 var(--font-mono);
  max-height: 190px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
  margin-top: 10px;
}

/* Badges & Chips */
.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.badge-pass { background: var(--pass-bg); color: var(--pass-fg); }
.badge-fail { background: var(--fail-bg); color: var(--fail-fg); }
.badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
.chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-2);
  margin-right: 4px;
}

/* Precision Data Tables */
.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}
table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
th, td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
tbody tr:last-child td { border-bottom: none; }
th {
  color: var(--ink-2);
  font-weight: 700;
  font-size: 12px;
  background: var(--surface-2);
  position: sticky;
  top: 0;
  z-index: 1;
}

.bom-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  margin-bottom: 8px;
}
.bom-search {
  flex: 1 1 200px;
  min-width: min(100%, 180px);
  max-width: 340px;
}

.rec-row {
  transition: background-color 140ms var(--ease-out);
}
.rec-row.clickable { cursor: pointer; }
.rec-row.focused {
  background: var(--emerald-soft);
  box-shadow: inset 3px 0 0 var(--emerald);
}
@media (hover: hover) and (pointer: fine) {
  .rec-row.clickable:hover { background: var(--emerald-soft); }
}
.locate-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-top: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--emerald);
  background: var(--emerald-soft);
  border: 1px solid var(--emerald-border);
}

.chart-wrap { position: relative; height: 280px; width: 100%; }
iframe.cert-frame {
  width: 100%;
  height: 740px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #FFFFFF;
  margin-top: 12px;
}

/* DSLR Real-Board Optical Inspection Canvas */
.vision-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(min(100%, 330px), 1fr);
  gap: 14px;
  align-items: start;
}
@media (max-width: 1040px) { .vision-layout { grid-template-columns: 1fr; } }
.canvas-stage {
  position: relative;
  width: 100%;
  height: 520px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  overflow: hidden;
  background:
    linear-gradient(45deg, #0E1512 25%, #131D19 25%, #131D19 50%, #0E1512 50%, #0E1512 75%, #131D19 75%) 0 0 / 24px 24px;
}
.canvas-stage canvas { width: 100%; height: 100%; display: block; cursor: grab; }
.canvas-stage canvas.roi-mode { cursor: crosshair; }
.canvas-stage canvas.dragging { cursor: grabbing; }
.canvas-hud {
  position: absolute;
  left: 10px;
  bottom: 10px;
  right: 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  pointer-events: none;
}
.hud-chip {
  background: rgba(11, 16, 14, 0.88);
  color: #EBF2EE;
  font: 11.5px/1.4 var(--font-mono);
  padding: 4px 9px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-variant-numeric: tabular-nums;
}
.roi-preview-box {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 10px;
  border: 1px solid var(--emerald-border);
  border-radius: 6px;
  background: var(--emerald-soft);
  margin-top: 10px;
}
.roi-preview-box img {
  width: 96px;
  height: 72px;
  object-fit: contain;
  background: #0D1411;
  border-radius: 4px;
  border: 1px solid var(--line);
}

/* Unified Board Workspace Shell */
.workspace-shell {
  display: grid;
  grid-template-columns: 316px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (max-width: 1020px) {
  .workspace-shell { grid-template-columns: 1fr; }
  .ws-sidebar { position: static !important; }
}
.ws-sidebar {
  position: sticky;
  top: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: var(--shadow-sm);
}
.ws-drop-mini {
  border: 1.5px dashed var(--emerald);
  border-radius: 6px;
  padding: 12px;
  background:
    radial-gradient(var(--grid-dot) 1px, transparent 1px) 0 0 / 14px 14px,
    var(--surface-2);
  text-align: center;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out);
}
.ws-drop-mini.dragover {
  background: var(--emerald-soft);
  border-style: solid;
}

/* Board Rail Search & Filter */
.search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.search-wrap input {
  width: 100%;
  padding-right: 46px;
}
.kbd {
  position: absolute;
  right: 8px;
  pointer-events: none;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--ink-3);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
}
.filter-chips {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.filter-chip {
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--ink-2);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out);
}
.filter-chip.active {
  background: var(--emerald-soft);
  color: var(--emerald);
  border-color: var(--emerald);
}
@media (hover: hover) and (pointer: fine) {
  .filter-chip:not(.active):hover {
    border-color: var(--line-strong);
    color: var(--ink);
  }
}

.ws-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 520px;
  overflow-y: auto;
  padding-right: 2px;
}
.ws-item {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 9px 11px;
  background: var(--surface);
  cursor: pointer;
  text-align: left;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--ink);
  font-family: inherit;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
}
.ws-item.active {
  border-color: var(--emerald);
  background: var(--emerald-soft);
  box-shadow: inset 3px 0 0 var(--emerald);
}
@media (hover: hover) and (pointer: fine) {
  .ws-item:not(.active):hover {
    border-color: var(--emerald-border);
    background: var(--surface-2);
  }
}
.ws-item .ws-name {
  font-weight: 700;
  font-size: 13px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}
.ws-item .ws-name > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-item .ws-sub {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.ws-empty {
  padding: 14px 10px;
  text-align: center;
  border: 1px dashed var(--line-strong);
  border-radius: 6px;
  color: var(--ink-2);
  font-size: 12.5px;
}

/* 5-Stage Telemetry Strip */
.stage-bar {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
  gap: 8px;
  margin: 14px 0;
}
.stage-card {
  border: 1px solid var(--line);
  border-left: 3px solid var(--line-strong);
  border-radius: 6px;
  padding: 9px 11px;
  background: var(--surface-2);
  cursor: pointer;
  text-align: left;
  color: var(--ink);
  font-family: inherit;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), transform 100ms var(--ease-out);
}
.stage-card:active { transform: scale(0.99); }
@media (hover: hover) and (pointer: fine) {
  .stage-card:hover { border-color: var(--emerald); background: var(--surface); }
}
.stage-card.st-pass { border-left-color: var(--pass-fg); }
.stage-card.st-fail { border-left-color: var(--fail-fg); }
.stage-card.st-warn { border-left-color: var(--warn-fg); }
.stage-card .st-lbl { font-size: 11.5px; color: var(--ink-2); font-weight: 600; }
.stage-card .st-val {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 700;
  margin-top: 3px;
  font-variant-numeric: tabular-nums;
}
.stage-card .st-det { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }

/* Stage Subtabs */
.subtabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--line);
  padding-bottom: 10px;
  margin-bottom: 14px;
}
.subtab {
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink-2);
  border-radius: var(--radius-md);
  padding: 6px 12px;
  font-size: 12.5px;
  cursor: pointer;
  font-weight: 600;
  font-family: inherit;
  touch-action: manipulation;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 110ms var(--ease-out);
}
.subtab:active { transform: scale(0.97); }
.subtab.active {
  background: var(--emerald);
  color: var(--on-emerald);
  border-color: var(--emerald);
}
@media (hover: hover) and (pointer: fine) {
  .subtab:not(.active):hover { border-color: var(--emerald); color: var(--ink); }
}

/* MCP Capabilities Triad (Tools / Resources / Prompts) */
.mcp-triad {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 12px;
  margin-top: 12px;
}
.mcp-col {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 12px;
  min-width: 0;
}
.mcp-col-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--line);
}
.mcp-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 290px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}
.mcp-item {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 7px 9px;
}
.mcp-item-name {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 700;
  color: var(--emerald);
  word-break: break-all;
}
.mcp-item-desc {
  font-size: 11.5px;
  color: var(--ink-2);
  margin-top: 2px;
  line-height: 1.45;
}

/* Toast Notification Stack */
.toast-region {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 90;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}
.toast {
  pointer-events: auto;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--line-strong);
  border-left: 3px solid var(--emerald);
  border-radius: 6px;
  padding: 10px 12px;
  font-size: 12.5px;
  font-weight: 600;
  box-shadow: var(--shadow-toast);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  animation: toastEnter 200ms var(--ease-out) forwards;
}
.toast.toast-copper { border-left-color: var(--copper); }
.toast.toast-err { border-left-color: var(--fail-fg); }
.toast.exiting {
  animation: toastExit 150ms var(--ease-out) forwards;
}
@keyframes toastEnter {
  from { opacity: 0; transform: translateY(8px) scale(0.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes toastExit {
  from { opacity: 1; transform: translateY(0) scale(1); }
  to { opacity: 0; transform: translateY(4px) scale(0.98); }
}

.hidden { display: none !important; }

@media (max-width: 680px) {
  .shell { padding: 12px 12px 56px; }
  .panel { padding: 14px; }
  .brand .tag { border-left: none; padding-left: 0; }
  .canvas-stage { height: 360px; }
  select { width: 100%; }
  .toast-region { right: 12px; bottom: 12px; left: 12px; max-width: none; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
