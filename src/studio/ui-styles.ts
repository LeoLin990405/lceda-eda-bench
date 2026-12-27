/**
 * Hardware Lab Bench visual system for EDA-Bench Studio v2.
 * Palette grounded in PCB soldermask emerald (#0F5C43) + etched copper (#B45309)
 * on drafting vellum (#F6F7F5), with a toggleable dark oscilloscope lab mode.
 */
export const STUDIO_CSS = `
:root {
  --bg: #F6F7F5;
  --surface: #FFFFFF;
  --surface-2: #EEF1EC;
  --ink: #141917;
  --ink-2: #4B5751;
  --ink-3: #7A8680;
  --line: #DCE2DD;
  --emerald: #0F5C43;
  --emerald-soft: #E4F2EC;
  --copper: #B45309;
  --copper-soft: #FEF3E2;
  --pass-bg: #E6F4EC; --pass-fg: #15623A;
  --fail-bg: #FDECEC; --fail-fg: #B42318;
  --warn-bg: #FEF4E2; --warn-fg: #9A5508;
  --grid-dot: rgba(15, 92, 67, 0.11);
}
[data-theme="dark"] {
  --bg: #0F1412;
  --surface: #161D1A;
  --surface-2: #1E2723;
  --ink: #EDF2EF;
  --ink-2: #B0BDB6;
  --ink-3: #7D8B84;
  --line: #28352F;
  --emerald: #22A074;
  --emerald-soft: #143227;
  --copper: #E59A3C;
  --copper-soft: #332411;
  --pass-bg: #153325; --pass-fg: #6EE7B7;
  --fail-bg: #3A1B1A; --fail-fg: #FCA5A5;
  --warn-bg: #362712; --warn-fg: #FCD34D;
  --grid-dot: rgba(34, 160, 116, 0.16);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.6 "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.shell { max-width: 1380px; margin: 0 auto; padding: 18px 22px 64px; }
header.topbar {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
  gap: 14px; border-bottom: 1px solid var(--line); padding-bottom: 14px; margin-bottom: 16px;
}
.brand { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.brand h1 { margin: 0; font-size: 21px; font-weight: 700; letter-spacing: -0.015em; }
.brand .ver { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--emerald); background: var(--emerald-soft); padding: 2px 8px; border-radius: 6px; font-weight: 600; }
.brand .tag { font-size: 12px; color: var(--ink-3); }
.status-strip { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.pill {
  font-size: 12px; padding: 4px 10px; border-radius: 6px;
  border: 1px solid var(--line); background: var(--surface); color: var(--ink-2);
}
.pill.ok { background: var(--pass-bg); color: var(--pass-fg); border-color: transparent; font-weight: 600; }
.pill.err { background: var(--fail-bg); color: var(--fail-fg); border-color: transparent; font-weight: 600; }
.pill.copper { background: var(--copper-soft); color: var(--copper); border-color: transparent; font-weight: 600; }

nav.tabs {
  display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px;
  border-bottom: 1px solid var(--line); padding-bottom: 10px;
}
.tab {
  border: 1px solid transparent; background: transparent; color: var(--ink-2);
  border-radius: 8px; padding: 7px 14px; font-size: 13.5px; cursor: pointer; font-weight: 600;
}
.tab:hover { background: var(--surface-2); color: var(--ink); }
.tab.active { background: var(--emerald); color: #fff; border-color: var(--emerald); }

.panel {
  background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
  padding: 18px; margin-bottom: 16px;
}
.panel h2 { margin: 0 0 8px; font-size: 16.5px; font-weight: 700; letter-spacing: -0.01em; }
.panel h3 { margin: 0 0 8px; font-size: 14px; font-weight: 700; }
.sub { color: var(--ink-2); font-size: 13px; margin: 0; }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.between { justify-content: space-between; }
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(430px, 1fr)); gap: 14px; }
.grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; }
.grid-2 > *, .grid-3 > *, .grid-4 > * { min-width: 0; }

.btn {
  border: 1px solid var(--line); background: var(--surface); color: var(--ink);
  border-radius: 7px; padding: 7px 13px; cursor: pointer; font-size: 13px; font-weight: 600;
  text-decoration: none; display: inline-flex; align-items: center; gap: 6px;
}
.btn:hover { border-color: var(--emerald); color: var(--emerald); }
.btn.primary { background: var(--emerald); color: #fff; border-color: var(--emerald); }
.btn.primary:hover { filter: brightness(1.08); color: #fff; }
.btn.copper { background: var(--copper); color: #fff; border-color: var(--copper); }
.btn.copper:hover { filter: brightness(1.08); color: #fff; }
.btn.sm { padding: 5px 10px; font-size: 12px; }
.btn.active-tool { background: var(--emerald-soft); color: var(--emerald); border-color: var(--emerald); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }

select, input[type="text"], textarea {
  background: var(--surface); color: var(--ink); border: 1px solid var(--line);
  border-radius: 7px; padding: 7px 10px; font-size: 13px; font-family: inherit;
}
select:focus, input[type="text"]:focus, textarea:focus {
  outline: 2px solid var(--emerald); outline-offset: 1px;
}
code, pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
code { font-size: 12px; background: var(--surface-2); padding: 1px 5px; border-radius: 4px; }
pre.code-box {
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px;
  padding: 12px; font-size: 12px; line-height: 1.5; overflow-x: auto; margin: 8px 0 0;
  max-height: 280px; white-space: pre;
}

/* Universal Zero-CLI Dropzone */
.dropzone {
  border: 1.5px dashed var(--emerald);
  border-radius: 10px;
  padding: 18px 20px;
  background:
    radial-gradient(var(--grid-dot) 1px, transparent 1px) 0 0 / 16px 16px,
    var(--surface);
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px;
  margin-bottom: 16px;
}
.dropzone.dragover {
  background: var(--emerald-soft);
  border-style: solid;
}
.dropzone-title { font-size: 15px; font-weight: 700; margin-bottom: 3px; }
.dropzone-desc { font-size: 12.5px; color: var(--ink-2); }

.persona-card {
  border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px;
  background: var(--surface-2); cursor: pointer; text-align: left;
  display: flex; flex-direction: column; gap: 4px;
}
.persona-card:hover { border-color: var(--emerald); background: var(--surface); }
.persona-card .p-title { font-weight: 700; font-size: 13.5px; color: var(--ink); }
.persona-card .p-who { font-size: 12px; color: var(--emerald); font-weight: 600; }
.persona-card .p-desc { font-size: 12px; color: var(--ink-2); }

.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 12px; }
.kpi { background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.kpi .lbl { font-size: 11.5px; color: var(--ink-3); }
.kpi .val { font-size: 19px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }

.layer-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin: 12px 0; }
.layer-card { background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; cursor: pointer; }
.layer-card:hover { border-color: var(--emerald); }

.pcb-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 12px; margin: 12px 0; }
.pcb-box { background: #101613; border: 1px solid var(--line); border-radius: 8px; padding: 10px; color: #e2ece7; }
.pcb-box img { width: 100%; height: auto; max-height: 320px; object-fit: contain; display: block; margin-top: 6px; border-radius: 6px; background: #0a140f; }
.wave-box { background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin: 12px 0; text-align: center; }
.wave-box img { max-width: 100%; height: auto; display: block; margin: 0 auto; }

.log-box {
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px;
  padding: 11px 12px; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  max-height: 190px; overflow-y: auto; white-space: pre-wrap; margin-top: 10px;
}
.badge { display: inline-block; padding: 2px 8px; border-radius: 5px; font-size: 11.5px; font-weight: 700; }
.badge-pass { background: var(--pass-bg); color: var(--pass-fg); }
.badge-fail { background: var(--fail-bg); color: var(--fail-fg); }
.badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
.chip { display: inline-block; padding: 1px 7px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--line); font-size: 11px; font-weight: 600; margin-right: 4px; }

table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--ink-2); font-weight: 700; background: var(--surface-2); }
.chart-wrap { position: relative; height: 280px; width: 100%; }
iframe.cert-frame { width: 100%; height: 740px; border: 1px solid var(--line); border-radius: 8px; background: #fff; margin-top: 12px; }

/* DSLR Real-Board Optical Inspection Canvas */
.vision-layout { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr); gap: 14px; align-items: start; }
@media (max-width: 980px) { .vision-layout { grid-template-columns: 1fr; } }
.canvas-stage {
  position: relative; width: 100%; height: 520px;
  border: 1px solid var(--line); border-radius: 8px; overflow: hidden;
  background:
    linear-gradient(45deg, #131a17 25%, #18211d 25%, #18211d 50%, #131a17 50%, #131a17 75%, #18211d 75%) 0 0 / 24px 24px;
}
.canvas-stage canvas { width: 100%; height: 100%; display: block; cursor: grab; }
.canvas-stage canvas.roi-mode { cursor: crosshair; }
.canvas-stage canvas.dragging { cursor: grabbing; }
.canvas-hud {
  position: absolute; left: 10px; bottom: 10px; right: 10px;
  display: flex; justify-content: space-between; align-items: center; gap: 8px; pointer-events: none;
}
.hud-chip {
  background: rgba(16, 22, 19, 0.84); color: #eef5f1; font: 11.5px/1.4 ui-monospace, Menlo, monospace;
  padding: 4px 9px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.12);
}
.roi-preview-box {
  display: flex; gap: 10px; align-items: center; padding: 10px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--surface-2); margin-top: 10px;
}
.roi-preview-box img { width: 96px; height: 72px; object-fit: contain; background: #101613; border-radius: 5px; border: 1px solid var(--line); }
.profile-card {
  border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px;
  background: var(--surface-2); cursor: pointer;
}
.profile-card:hover { border-color: var(--emerald); }
.profile-card.selected { border-color: var(--emerald); background: var(--emerald-soft); }

/* Unified Board Workspace Shell */
.workspace-shell {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (max-width: 1020px) { .workspace-shell { grid-template-columns: 1fr; } }
.ws-sidebar {
  position: sticky; top: 14px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
  padding: 14px; display: flex; flex-direction: column; gap: 10px;
}
.ws-drop-mini {
  border: 1.5px dashed var(--emerald); border-radius: 8px; padding: 12px;
  background: radial-gradient(var(--grid-dot) 1px, transparent 1px) 0 0 / 14px 14px, var(--surface-2);
  text-align: center; cursor: pointer;
}
.ws-drop-mini.dragover { background: var(--emerald-soft); border-style: solid; }
.ws-list { display: flex; flex-direction: column; gap: 6px; max-height: 540px; overflow-y: auto; }
.ws-item {
  border: 1px solid var(--line); border-radius: 8px; padding: 10px 11px;
  background: var(--surface); cursor: pointer; text-align: left; width: 100%;
  display: flex; flex-direction: column; gap: 3px; color: var(--ink);
}
.ws-item:hover { border-color: var(--emerald); background: var(--surface-2); }
.ws-item.active { border-color: var(--emerald); background: var(--emerald-soft); box-shadow: inset 3px 0 0 var(--emerald); }
.ws-item .ws-name { font-weight: 700; font-size: 13px; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.ws-item .ws-sub { font-size: 11.5px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.stage-bar {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 8px; margin: 12px 0;
}
.stage-card {
  border: 1px solid var(--line); border-radius: 8px; padding: 10px 11px;
  background: var(--surface-2); cursor: pointer; text-align: left; color: var(--ink);
}
.stage-card:hover { border-color: var(--emerald); }
.stage-card.st-pass { border-left: 3px solid var(--pass-fg); }
.stage-card.st-fail { border-left: 3px solid var(--fail-fg); }
.stage-card.st-warn { border-left: 3px solid var(--warn-fg); }
.stage-card .st-lbl { font-size: 11.5px; color: var(--ink-2); font-weight: 600; }
.stage-card .st-val { font-size: 13.5px; font-weight: 700; margin-top: 3px; }
.stage-card .st-det { font-size: 11.5px; color: var(--ink-3); margin-top: 3px; }

.subtabs { display: flex; gap: 6px; flex-wrap: wrap; border-bottom: 1px solid var(--line); padding-bottom: 10px; margin-bottom: 14px; }
.subtab {
  border: 1px solid var(--line); background: var(--surface); color: var(--ink-2);
  border-radius: 7px; padding: 6px 12px; font-size: 13px; cursor: pointer; font-weight: 600;
}
.subtab:hover { border-color: var(--emerald); color: var(--ink); }
.subtab.active { background: var(--emerald); color: #fff; border-color: var(--emerald); }
.hidden { display: none !important; }
`;
