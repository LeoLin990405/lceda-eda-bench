/**
 * Official JLCEDA Pro Desktop Graphite + Brand Blue visual system for EDA-Bench Studio v2.4 (Local Edition).
 * Visually distinct from the Light-First Cloud Portal:
 *   - Local Studio defaults to JLCEDA Pro Neutral Graphite Dark (#181B20 / #21252C) + JLCEDA Toolbar Blue (#1890FF)
 *     + Local Live Amber indicator (#FA8C16), matching JLCEDA Pro desktop side-by-side.
 *   - Light toggle switches to JLCEDA Official Glacier Blue-White (#F4F7FC / #FFFFFF) + Brand Blue (#155EEF).
 */
export const STUDIO_CSS = `
:root {
  --bg: #F4F7FC;
  --surface: #FFFFFF;
  --surface-2: #EEF3FA;
  --surface-code: #F1F5FB;
  --ink: #0B1324;
  --ink-2: #334155;
  --ink-3: #64748B;
  --line: #E2E9F3;
  --line-strong: #C7D4E8;
  --emerald: #155EEF;
  --emerald-bright: #1890FF;
  --on-emerald: #FFFFFF;
  --emerald-soft: rgba(21, 94, 239, 0.09);
  --emerald-border: rgba(21, 94, 239, 0.34);
  --copper: #EA580C;
  --on-copper: #FFFFFF;
  --copper-soft: #FFF7ED;
  --signal: #0284C7;
  --signal-soft: #E0F2FE;
  --pass-bg: #ECFDF3;
  --pass-fg: #15803D;
  --fail-bg: #FEF2F2;
  --fail-fg: #DC2626;
  --warn-bg: #FFFBEB;
  --warn-fg: #B45309;
  --grid-dot: rgba(21, 94, 239, 0.10);
  --bevel-top: rgba(255, 255, 255, 0.85);
  --radius-sm: 3px;
  --radius-md: 4px;
  --radius-lg: 4px;
  --shadow-sm: none;
  --shadow-toast: 0 8px 22px rgba(15, 23, 42, 0.14);
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --font-sans: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

:root[data-theme="dark"] {
  --bg: #16181D;
  --surface: #1D2026;
  --surface-2: #232730;
  --surface-code: #121418;
  --ink: #E6EAF0;
  --ink-2: #9AA5B4;
  --ink-3: #6F7B8E;
  --line: #2A2F39;
  --line-strong: #3A4150;
  --emerald: #1890FF;
  --emerald-bright: #40A9FF;
  --on-emerald: #FFFFFF;
  --emerald-soft: rgba(24, 144, 255, 0.12);
  --emerald-border: rgba(24, 144, 255, 0.36);
  --copper: #E5851A;
  --on-copper: #1F1203;
  --copper-soft: rgba(229, 133, 26, 0.12);
  --signal: #38BDF8;
  --signal-soft: rgba(56, 189, 248, 0.12);
  --pass-bg: rgba(47, 179, 109, 0.12);
  --pass-fg: #3ECF82;
  --fail-bg: rgba(224, 82, 82, 0.13);
  --fail-fg: #F26D6D;
  --warn-bg: rgba(217, 147, 38, 0.13);
  --warn-fg: #EAB348;
  --grid-dot: rgba(24, 144, 255, 0.08);
  --bevel-top: rgba(255, 255, 255, 0.02);
  --shadow-sm: none;
  --shadow-toast: 0 10px 26px rgba(0, 0, 0, 0.48);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #181B20;
    --surface: #21252C;
    --surface-2: #2A2F38;
    --surface-code: #14171C;
    --ink: #F1F5F9;
    --ink-2: #A6B4C8;
    --ink-3: #78889E;
    --line: #323844;
    --line-strong: #434C5C;
    --emerald: #1890FF;
    --emerald-bright: #40A9FF;
    --on-emerald: #FFFFFF;
    --emerald-soft: rgba(24, 144, 255, 0.16);
    --emerald-border: rgba(24, 144, 255, 0.45);
    --copper: #FA8C16;
    --on-copper: #1F1203;
    --copper-soft: rgba(250, 140, 22, 0.16);
    --signal: #38BDF8;
    --signal-soft: rgba(56, 189, 248, 0.16);
    --pass-bg: rgba(34, 197, 94, 0.16);
    --pass-fg: #4ADE80;
    --fail-bg: rgba(239, 68, 68, 0.17);
    --fail-fg: #F87171;
    --warn-bg: rgba(245, 158, 11, 0.16);
    --warn-fg: #FBBF24;
    --grid-dot: rgba(24, 144, 255, 0.12);
    --bevel-top: rgba(255, 255, 255, 0.04);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.30);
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

/* Local Studio top chassis bar: JLCEDA Orange Local Indicator + Brand Blue (visually distinct from Cloud solid blue) */
body::before {
  content: "";
  display: block;
  height: 3px;
  width: 100%;
  background: var(--copper);
}
.env-local-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--copper-soft);
  color: var(--copper);
  border: 1px solid rgba(250, 140, 22, 0.38);
  font-family: var(--font-mono);
}
.env-local-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--pass-fg);
}
.eco-lockup {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.eco-sep { color: var(--line-strong); font-size: 14px; user-select: none; }
.jlc-logo { height: 21px; width: auto; display: none; flex-shrink: 0; }
:root[data-lang="zh"][data-theme="light"] .jlc-cn-light { display: block; }
:root[data-lang="zh"][data-theme="dark"] .jlc-cn-dark { display: block; }
:root[data-lang="en"][data-theme="light"] .jlc-en-light { display: block; }
:root[data-lang="en"][data-theme="dark"] .jlc-en-dark { display: block; }
.studio-lang-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 6px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  gap: 2px;
}
.studio-lang-switch .lang-btn {
  border: none;
  background: transparent;
  color: var(--ink-2);
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 4px;
  cursor: pointer;
}
.studio-lang-switch .lang-btn.active {
  background: var(--surface);
  color: var(--emerald);
  box-shadow: var(--shadow-sm);
}

/* ==================== STUDIO v4.0 ULTRA-MINIMAL DROP-TO-AI BOARD ==================== */
.adv-status-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 10px 14px;
  margin-bottom: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
}
.kb-engine-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--ink-2);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.kb-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; background: var(--ink-3); }
.kb-dot.ok { background: var(--pass-fg); }
.kb-dot.warn { background: var(--warn-fg); }
.kb-dot.err { background: var(--fail-fg); }

.kb-board-select {
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 5px 8px;
  font-size: 12px;
  font-weight: 600;
  max-width: 185px;
  cursor: pointer;
}
@media (max-width: 1180px) { .brand .tag { display: none; } }
.kb-board-select:focus { outline: none; border-color: var(--emerald); }

.more-menu { position: relative; }
.more-menu > summary { list-style: none; user-select: none; }
.more-menu > summary::-webkit-details-marker { display: none; }
.more-dropdown {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  min-width: 196px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
  padding: 5px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.more-item {
  display: flex;
  align-items: center;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-radius: 5px;
  padding: 7px 10px;
  color: var(--ink-2);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.more-item:hover { background: var(--surface-2); color: var(--ink); }
.more-item.active { color: var(--emerald); background: var(--emerald-soft); }
.more-sep { height: 1px; background: var(--line); margin: 4px 6px; }

.subview-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.kb-minimal {
  max-width: 1120px;
  margin: 8px auto 0;
}

.kb-drop-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 13px 18px;
  margin-bottom: 18px;
  background: var(--surface);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-lg);
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
}
.kb-drop-bar.dragover {
  border-color: var(--emerald);
  background: var(--emerald-soft);
}
.kb-drop-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
.kb-drop-title { font-size: 13px; color: var(--ink-2); }
.kb-drop-status { font-size: 12px; color: var(--emerald); font-weight: 600; }
.kb-drop-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.kb-agent-select {
  background: var(--surface-2);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 5px 8px;
  font-size: 12px;
  font-weight: 600;
  max-width: 190px;
  cursor: pointer;
}
.kb-agent-select:focus { outline: none; border-color: var(--emerald); }
.kb-agent-meta {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-2);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 6px 10px;
  margin-bottom: 10px;
}
.kb-history-box {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  overflow-x: auto;
}
.kb-info-box { padding: 10px 12px; overflow-x: hidden; }
.kb-history-box.kb-info-box { background: var(--surface-code); }
.kb-spec-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--line);
  border-radius: 3px;
  background: var(--surface);
  margin-bottom: 10px;
}
.kb-spec-cell {
  padding: 5px 8px;
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  font-size: 11px;
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  min-width: 0;
  overflow-wrap: anywhere;
}
.kb-spec-cell:nth-child(3n) { border-right: none; }
.kb-spec-cell:nth-last-child(-n+3) { border-bottom: none; }
.kb-spec-cell strong { color: var(--ink); font-weight: 600; margin-left: 4px; }
.kb-spec-cell strong.ok { color: var(--pass-fg); }
.kb-spec-cell strong.fail { color: var(--fail-fg); }
.kb-spec-cell strong.warn { color: var(--warn-fg); }
.kb-signoff-list { display: flex; flex-direction: column; }
.kb-signoff-item {
  padding: 8px 2px;
  border-bottom: 1px solid var(--line);
}
.kb-signoff-item:last-child { border-bottom: none; padding-bottom: 2px; }
.kb-signoff-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.kb-signoff-title { font-weight: 600; color: var(--ink); }
.kb-signoff-refs { font-family: var(--font-mono); font-size: 11px; color: var(--ink-3); }
.kb-signoff-desc {
  margin-top: 3px;
  font-size: 12px;
  color: var(--ink-2);
  line-height: 1.5;
  white-space: normal;
  word-break: break-word;
}
.raw-log-fold {
  margin-top: 6px;
}
.raw-log-fold > summary {
  font-size: 11.5px;
  color: var(--ink-3);
  cursor: pointer;
  user-select: none;
  list-style: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.raw-log-fold > summary::-webkit-details-marker { display: none; }
.raw-log-fold > summary::before { content: "▸"; font-size: 10px; opacity: 0.8; }
.raw-log-fold[open] > summary::before { content: "▾"; }
.raw-log-fold > summary:hover { color: var(--emerald); }
.raw-log-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: 3px;
  background: var(--surface-code);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}
.raw-log-meta {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.diag-action {
  margin-top: 4px;
  font-size: 12px;
  font-weight: 550;
  color: var(--ink);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.kb-history-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.kb-history-table th, .kb-history-table td {
  padding: 6px 8px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
.kb-history-table td.kb-wrap-cell {
  white-space: normal;
  word-break: break-word;
  line-height: 1.45;
}
.kb-history-table tr:last-child td { border-bottom: none; }
.kb-history-table th { color: var(--ink-3); font-weight: 600; font-size: 11px; }
.kb-history-best { color: var(--pass-fg); font-weight: 700; }

.kb-stage {
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 18px;
  align-items: start;
}
@media (max-width: 860px) { .kb-stage { grid-template-columns: 1fr; } }

.kb-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: 20px 22px;
  box-shadow: var(--shadow-sm);
  min-width: 0;
}
.kb-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
}
.kb-board-name { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }
.kb-visual-body { display: flex; flex-direction: column; gap: 12px; }
.kb-visual-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.kb-visual-frame {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 10px;
  text-align: center;
}
.kb-visual-frame img { width: 100%; max-height: 260px; object-fit: contain; border-radius: 4px; background: #0D1117; }
.kb-visual-frame.kb-wave-frame img { background: #FFFFFF; max-height: 300px; padding: 4px; }
.kb-visual-cap { font-size: 11px; color: var(--ink-3); margin-top: 6px; font-family: var(--font-mono); }
.kb-empty-visual {
  padding: 56px 24px;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  border: 1px solid var(--line);
  text-align: center;
}

.kb-verdict-head {
  padding-bottom: 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.kb-verdict-lbl { font-size: 12px; color: var(--ink-3); font-weight: 600; }
.kb-score-num { font-family: var(--font-mono); font-size: 26px; font-weight: 700; line-height: 1; color: var(--emerald); font-variant-numeric: tabular-nums; }

.kb-risks-body { display: flex; flex-direction: column; gap: 8px; }
.kb-clean-line {
  font-size: 12.5px;
  color: var(--ink-2);
  padding: 9px 12px;
  border-radius: 3px;
  border-left: 2px solid var(--pass-fg);
  background: var(--surface-code);
}
.kb-item-card {
  background: var(--surface-code);
  border: 1px solid var(--line);
  border-radius: 3px;
  padding: 9px 12px;
}
.kb-item-card.risk { border-left: 2px solid var(--fail-fg); }
.kb-item-card.warn { border-left: 2px solid var(--warn-fg); }
.kb-item-title { font-size: 12.5px; font-weight: 650; display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.kb-item-desc { font-size: 12px; color: var(--ink-2); margin-top: 4px; line-height: 1.5; }

.kb-fold {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.kb-fold > summary {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-2);
  cursor: pointer;
  user-select: none;
}
.kb-fold > summary:hover { color: var(--ink); }
.kb-fold-inner { margin-top: 12px; }
.kb-fold-sec-title { font-size: 12px; font-weight: 650; color: var(--ink-2); margin-bottom: 6px; }
.kb-stepper-compact { display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.kb-step-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--line);
  background: transparent;
  font-size: 12.5px;
}
.kb-fold-meta { font-size: 11.5px; color: var(--ink-2); margin-top: 10px; line-height: 1.5; overflow-wrap: anywhere; }
.kb-pcba-gate {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  margin-bottom: 10px;
  border: 1px solid var(--line);
  border-left: 2px solid var(--emerald);
  border-radius: 3px;
  background: var(--surface-code);
  font-size: 12px;
  color: var(--ink-2);
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.kb-pcba-gate.is-ready { border-left-color: var(--pass-fg); }
.kb-pcba-gate.is-warn { border-left-color: var(--warn-fg); }
.kb-pcba-gate.is-fail { border-left-color: var(--fail-fg); }
.kb-signoff-panel {
  margin-top: 12px;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-left: 2px solid var(--warn-fg);
  border-radius: 3px;
  background: var(--surface-code);
  min-width: 0;
  max-width: 100%;
}
.kb-signoff-panel.is-err { border-left-color: var(--fail-fg); }
.kb-signoff-panel-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.kb-signoff-fp {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-3);
  overflow-wrap: anywhere;
}
.kb-signoff-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
  gap: 6px;
  margin-bottom: 8px;
}
.kb-signoff-form input {
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  font-size: 12px;
}
.kb-signoff-ack-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 0;
  border-top: 1px solid var(--line);
}
.kb-signoff-ack-info { min-width: 0; flex: 1 1 180px; overflow-wrap: anywhere; }
.kb-subfold {
  margin-top: 10px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: var(--surface-code);
  min-width: 0;
  max-width: 100%;
}
.kb-subfold > summary {
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 650;
  color: var(--ink-2);
  cursor: pointer;
  user-select: none;
  list-style: none;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 8px;
}
.kb-subfold > summary::-webkit-details-marker { display: none; }
.kb-subfold > summary::before { content: "▸"; font-size: 10px; margin-right: 4px; opacity: 0.8; }
.kb-subfold[open] > summary::before { content: "▾"; }
.kb-subfold > summary:hover { color: var(--ink); }
.kb-subfold-body {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--line);
  min-width: 0;
  max-width: 100%;
  overflow-x: hidden;
}
.kb-formula {
  margin-top: 4px;
  padding: 4px 7px;
  border-radius: 3px;
  border: 1px solid var(--line);
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.kb-prompt-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow: auto;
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
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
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

/* 5-Stage Telemetry Strip — crisp single horizontal row on desktop (zero 4+1 orphan card) */
.stage-bar {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  margin: 14px 0;
}
@media (max-width: 1120px) {
  .stage-bar {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
  }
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
  .kb-card { padding: 14px; }
  .kb-drop-bar { padding: 11px 12px; }
  .kb-spec-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kb-spec-cell { white-space: normal; }
  .kb-spec-cell:nth-child(3n) { border-right: 1px solid var(--line); }
  .kb-spec-cell:nth-child(2n) { border-right: none; }
  .kb-spec-cell:nth-last-child(-n+3) { border-bottom: 1px solid var(--line); }
  .kb-spec-cell:nth-last-child(-n+2) { border-bottom: none; }
  .kb-visual-grid { grid-template-columns: 1fr; }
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
