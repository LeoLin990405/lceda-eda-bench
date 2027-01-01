import type {
  BoardViolationMarker,
  GerberDiffSummary,
  GerberScene,
} from '../core/gerber-primitives.js';
import type { TracespaceStackupResult } from '../core/tracespace-render.js';

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function safeJson(obj: unknown): string {
  return JSON.stringify(obj).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

const VIEWER_RUNTIME_JS = `
function drawLayerPrimitives(ctx, layer, style, alpha) {
  if (!layer) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = style;
  ctx.fillStyle = style;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < layer.polygons.length; i++) {
    const p = layer.polygons[i];
    if (p.length < 6) continue;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let j = 2; j + 1 < p.length; j += 2) ctx.lineTo(p[j], p[j + 1]);
    ctx.closePath();
    ctx.fill('evenodd');
  }
  for (let i = 0; i < layer.segments.length; i++) {
    const s = layer.segments[i];
    ctx.lineWidth = Math.max(0.08, s[4]);
    ctx.beginPath();
    ctx.moveTo(s[0], s[1]);
    ctx.lineTo(s[2], s[3]);
    ctx.stroke();
  }
  for (let i = 0; i < layer.flashes.length; i++) {
    const f = layer.flashes[i];
    const x = f[0], y = f[1], sh = f[2], w = f[3], h = f[4];
    if (sh === 'C') {
      ctx.beginPath();
      ctx.arc(x, y, w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (sh === 'O') {
      const r = Math.min(w, h) / 2;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, r);
      else ctx.rect(x - w / 2, y - h / 2, w, h);
      ctx.fill();
    } else {
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
    }
  }
  ctx.restore();
}
function drawDrillsAndPnp(ctx, scene, vis, scalePxPerMm, labelColor) {
  if (vis.DRL) {
    for (let i = 0; i < scene.drills.length; i++) {
      const d = scene.drills[i];
      const r = Math.max(0.15, d.diameterMm / 2);
      ctx.beginPath();
      ctx.arc(d.xMm, d.yMm, r + 0.12, 0, Math.PI * 2);
      ctx.fillStyle = d.plated ? '#FACC15' : '#94A3B8';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(d.xMm, d.yMm, r, 0, Math.PI * 2);
      ctx.fillStyle = '#0F1412';
      ctx.fill();
    }
  }
  if (vis.PnP) {
    ctx.save();
    const fontSize = Math.max(0.75, Math.min(1.6, 11 / Math.max(scalePxPerMm, 1)));
    ctx.font = '600 ' + fontSize + 'px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < scene.components.length; i++) {
      const c = scene.components[i];
      ctx.fillStyle = labelColor || '#F59E0B';
      ctx.beginPath();
      ctx.arc(c.xMm, c.yMm, Math.max(0.25, 2.6 / Math.max(scalePxPerMm, 1)), 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(c.xMm, c.yMm);
      ctx.scale(1, -1);
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(c.designator, 0, -fontSize * 0.9);
      ctx.restore();
    }
    ctx.restore();
  }
}
`;

export interface GerberViewerWidgetOptions {
  widgetId?: string;
  title?: string;
  scene: GerberScene;
  markers?: BoardViolationMarker[];
}

/**
 * Renders a self-contained interactive HTML5 Canvas Gerber Layer Viewer widget
 * (layer checkboxes, zoom/pan/fit/flip, cursor mm readout, clickable violation markers).
 */
export function renderGerberViewerWidget(opts: GerberViewerWidgetOptions): string {
  const id = (opts.widgetId ?? 'gbv1').replace(/[^a-zA-Z0-9_-]/g, '');
  const scene = opts.scene;
  const markers = opts.markers ?? [];
  const layerMeta: Array<{ key: string; label: string; color: string; defaultOn: boolean }> = [
    { key: 'GBL', label: 'GBL Bottom Cu', color: '#3B82F6', defaultOn: true },
    { key: 'GBS', label: 'GBS Bot Mask', color: '#06B6D4', defaultOn: false },
    { key: 'GTL', label: 'GTL Top Cu', color: '#E25D46', defaultOn: true },
    { key: 'GTS', label: 'GTS Top Mask', color: '#22C55E', defaultOn: false },
    { key: 'GTO', label: 'GTO Top Silk', color: '#F5F2E8', defaultOn: true },
    { key: 'GKO', label: 'GKO Outline', color: '#FACC15', defaultOn: true },
    { key: 'DRL', label: `DRL Drills (${scene.drills.length})`, color: '#EAB308', defaultOn: true },
    { key: 'PnP', label: `PnP Parts (${scene.components.length})`, color: '#F59E0B', defaultOn: true },
  ];

  const checkboxes = layerMeta
    .map(
      (l) =>
        `<label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;padding:3px 8px;border:1px solid var(--line,var(--border,#3A3A36));border-radius:999px;background:var(--surface,#fff);"><input type="checkbox" data-layer="${l.key}" ${l.defaultOn ? 'checked' : ''} /><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${l.color};border:1px solid rgba(0,0,0,0.25);"></span>${esc(l.label)}</label>`,
    )
    .join('');

  const markerChips =
    markers.length > 0
      ? `<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;" id="${id}_markers">${markers
          .slice(0, 24)
          .map(
            (m, i) =>
              `<button type="button" class="btn" data-marker-idx="${i}" style="font-size:12px;padding:4px 9px;max-width:100%;white-space:normal;text-align:left;overflow-wrap:anywhere;border-color:${m.severity === 'error' ? '#DC2626' : '#D97706'};"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${m.severity === 'error' ? '#DC2626' : '#D97706'};margin-right:6px;vertical-align:middle;" aria-hidden="true"></span>${esc(m.designator ?? m.code)} · ${esc(m.code)} (${m.xMm.toFixed(1)}, ${m.yMm.toFixed(1)}mm)</button>`,
          )
          .join('')}</div>`
      : '';

  return `<div id="${id}_root" style="margin-top:8px;min-width:0;max-width:100%;">
  <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
    <div style="display:flex;flex-wrap:wrap;gap:6px;min-width:0;max-width:100%;" id="${id}_layers">${checkboxes}</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-width:0;max-width:100%;">
      <button type="button" class="btn" id="${id}_zin" style="padding:4px 10px;">+</button>
      <button type="button" class="btn" id="${id}_zout" style="padding:4px 10px;">−</button>
      <button type="button" class="btn" id="${id}_fit" style="padding:4px 10px;">Fit</button>
      <button type="button" class="btn" id="${id}_flip" style="padding:4px 10px;">Flip Bottom</button>
      <span id="${id}_coord" class="sub" style="font-family:ui-monospace,monospace;text-align:right;overflow-wrap:anywhere;">Board: ${scene.bounds.widthMm}×${scene.bounds.heightMm} mm</span>
    </div>
  </div>
  <div style="position:relative;border-radius:10px;overflow:hidden;border:1px solid var(--line,var(--border,#3A3A36));background:#111714;">
    <canvas id="${id}_cv" style="display:block;width:100%;height:440px;cursor:grab;"></canvas>
    <div id="${id}_hud" style="position:absolute;left:12px;bottom:10px;background:rgba(17,23,20,0.85);color:#F3F1EA;font:12px/1.4 ui-monospace,monospace;padding:5px 10px;border-radius:6px;pointer-events:none;">Scroll to zoom · Drag to pan · ${scene.bounds.widthMm}×${scene.bounds.heightMm} mm</div>
  </div>
  ${markerChips}
</div>
<script>
(function(){
  const SCENE = ${safeJson(scene)};
  const MARKERS = ${safeJson(markers)};
  ${VIEWER_RUNTIME_JS}
  const cv = document.getElementById(${safeJson(`${id}_cv`)});
  const hud = document.getElementById(${safeJson(`${id}_hud`)});
  const coordEl = document.getElementById(${safeJson(`${id}_coord`)});
  const layersBox = document.getElementById(${safeJson(`${id}_layers`)});
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const vis = { GBL: true, GBS: false, GTL: true, GTS: false, GTO: true, GKO: true, DRL: true, PnP: true };
  let flipX = false;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let selectedMarker = null;
  let dragging = false;
  let dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

  function fitView() {
    const b = SCENE.bounds;
    const w = cv.clientWidth || 800;
    const h = cv.clientHeight || 440;
    const pad = 28;
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    zoom = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    panX = w / 2 - ((b.minX + b.maxX) / 2) * zoom * (flipX ? -1 : 1);
    panY = h / 2 + ((b.minY + b.maxY) / 2) * zoom;
  }

  function render() {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 800;
    const h = cv.clientHeight || 440;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#111714';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(flipX ? -zoom : zoom, -zoom);

    const b = SCENE.bounds;
    ctx.fillStyle = '#17251E';
    ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);

    if (vis.GBL) drawLayerPrimitives(ctx, SCENE.layers.GBL, '#3B82F6', 0.72);
    if (vis.GBS) drawLayerPrimitives(ctx, SCENE.layers.GBS, '#06B6D4', 0.35);
    if (vis.GTL) drawLayerPrimitives(ctx, SCENE.layers.GTL, '#E25D46', 0.88);
    if (vis.GTS) drawLayerPrimitives(ctx, SCENE.layers.GTS, '#22C55E', 0.35);
    if (vis.GTO) drawLayerPrimitives(ctx, SCENE.layers.GTO, '#F5F2E8', 0.85);
    if (vis.GKO) drawLayerPrimitives(ctx, SCENE.layers.GKO, '#FACC15', 1.0);
    drawDrillsAndPnp(ctx, SCENE, vis, zoom, '#F59E0B');

    for (let i = 0; i < MARKERS.length; i++) {
      const m = MARKERS[i];
      const isSel = selectedMarker === i;
      const r = Math.max(1.2, (isSel ? 16 : 10) / Math.max(zoom, 1));
      ctx.save();
      ctx.strokeStyle = m.severity === 'error' ? '#FF4D4F' : '#F59E0B';
      ctx.lineWidth = (isSel ? 3 : 2) / Math.max(zoom, 1);
      ctx.beginPath();
      ctx.arc(m.xMm, m.yMm, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(m.xMm - r * 1.4, m.yMm);
      ctx.lineTo(m.xMm + r * 1.4, m.yMm);
      ctx.moveTo(m.xMm, m.yMm - r * 1.4);
      ctx.lineTo(m.xMm, m.yMm + r * 1.4);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  function screenToBoard(sx, sy) {
    const x = ((sx - panX) / zoom) * (flipX ? -1 : 1);
    const y = (panY - sy) / zoom;
    return { x, y };
  }

  layersBox.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t && t.dataset && t.dataset.layer) {
      vis[t.dataset.layer] = Boolean(t.checked);
      render();
    }
  });
  document.getElementById(${safeJson(`${id}_zin`)}).addEventListener('click', () => { zoom = Math.min(80, zoom * 1.3); render(); });
  document.getElementById(${safeJson(`${id}_zout`)}).addEventListener('click', () => { zoom = Math.max(1.5, zoom / 1.3); render(); });
  document.getElementById(${safeJson(`${id}_fit`)}).addEventListener('click', () => { selectedMarker = null; fitView(); render(); });
  document.getElementById(${safeJson(`${id}_flip`)}).addEventListener('click', () => { flipX = !flipX; fitView(); render(); });

  const markerBox = document.getElementById(${safeJson(`${id}_markers`)});
  if (markerBox) {
    markerBox.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-marker-idx]');
      if (!btn) return;
      const idx = Number(btn.dataset.markerIdx);
      const m = MARKERS[idx];
      if (!m) return;
      selectedMarker = idx;
      const w = cv.clientWidth || 800;
      const h = cv.clientHeight || 440;
      zoom = Math.max(zoom, 18);
      panX = w / 2 - m.xMm * zoom * (flipX ? -1 : 1);
      panY = h / 2 + m.yMm * zoom;
      hud.textContent = '[' + m.code + '] ' + (m.designator ? m.designator + ' @ ' : '') + m.xMm.toFixed(2) + ', ' + m.yMm.toFixed(2) + ' mm — ' + m.message.slice(0, 96);
      render();
    });
  }

  cv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const rect = cv.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const before = screenToBoard(mx, my);
    zoom = Math.max(1.5, Math.min(80, zoom * (ev.deltaY < 0 ? 1.15 : 0.87)));
    panX = mx - before.x * zoom * (flipX ? -1 : 1);
    panY = my + before.y * zoom;
    render();
  }, { passive: false });

  cv.addEventListener('mousedown', (ev) => {
    dragging = true;
    cv.style.cursor = 'grabbing';
    dragStart = { x: ev.clientX, y: ev.clientY, panX, panY };
  });
  window.addEventListener('mousemove', (ev) => {
    const rect = cv.getBoundingClientRect();
    if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
      const pt = screenToBoard(ev.clientX - rect.left, ev.clientY - rect.top);
      coordEl.textContent = 'X=' + pt.x.toFixed(2) + ' mm, Y=' + pt.y.toFixed(2) + ' mm';
    }
    if (!dragging) return;
    panX = dragStart.panX + (ev.clientX - dragStart.x);
    panY = dragStart.panY + (ev.clientY - dragStart.y);
    render();
  });
  window.addEventListener('mouseup', () => { dragging = false; cv.style.cursor = 'grab'; });
  window.addEventListener('resize', render);
  fitView();
  render();
})();
</script>`;
}

export interface GerberDiffViewerOptions {
  widgetId?: string;
  baseLabel: string;
  headLabel: string;
  baseScene: GerberScene;
  headScene: GerberScene;
  diffSummary: GerberDiffSummary;
}

/**
 * Renders a self-contained Before/After visual Red/Green Gerber diff overlay widget for diff-report.html.
 */
export function renderGerberDiffViewerWidget(opts: GerberDiffViewerOptions): string {
  const id = (opts.widgetId ?? 'gbdiff').replace(/[^a-zA-Z0-9_-]/g, '');
  const movedHtml =
    opts.diffSummary.movedComponents.length > 0
      ? `<div class="sub" style="margin-top:8px;">Moved components (${opts.diffSummary.movedComponents.length}): ${opts.diffSummary.movedComponents
          .slice(0, 10)
          .map((m) => `<code>${esc(m.designator)} Δ${m.deltaMm}mm</code>`)
          .join(' ')}</div>`
      : '<div class="sub" style="margin-top:8px;">0 physical component displacements (&ge; 0.05mm) detected.</div>';

  return `<div id="${id}_root" style="min-width:0;max-width:100%;">
  <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
    <div style="display:flex;gap:6px;flex-wrap:wrap;min-width:0;max-width:100%;" id="${id}_modes">
      <button type="button" class="btn" data-mode="overlay" style="white-space:normal;text-align:left;overflow-wrap:anywhere;">Overlay Diff (Red=Base / Green=Head)</button>
      <button type="button" class="btn" data-mode="base" style="white-space:normal;text-align:left;overflow-wrap:anywhere;">Base Only (${esc(opts.baseLabel)})</button>
      <button type="button" class="btn" data-mode="head" style="white-space:normal;text-align:left;overflow-wrap:anywhere;">Head Only (${esc(opts.headLabel)})</button>
      <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;"><input type="checkbox" id="${id}_bot" checked /> Bottom Cu (GBL)</label>
      <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;"><input type="checkbox" id="${id}_arrows" checked /> Move Arrows</label>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;">
      <button type="button" class="btn" id="${id}_zin">+</button>
      <button type="button" class="btn" id="${id}_zout">−</button>
      <button type="button" class="btn" id="${id}_fit">Fit</button>
    </div>
  </div>
  <div style="border-radius:4px;overflow:hidden;border:1px solid var(--border,#3A3A36);background:#111714;">
    <canvas id="${id}_cv" style="display:block;width:100%;height:420px;cursor:grab;"></canvas>
  </div>
  ${movedHtml}
</div>
<script>
(function(){
  const BASE = ${safeJson(opts.baseScene)};
  const HEAD = ${safeJson(opts.headScene)};
  const MOVED = ${safeJson(opts.diffSummary.movedComponents)};
  ${VIEWER_RUNTIME_JS}
  const cv = document.getElementById(${safeJson(`${id}_cv`)});
  if (!cv) return;
  const ctx = cv.getContext('2d');
  let mode = 'overlay';
  let showBot = true;
  let showArrows = true;
  let zoom = 1, panX = 0, panY = 0;
  let dragging = false, dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

  function fit() {
    const minX = Math.min(BASE.bounds.minX, HEAD.bounds.minX);
    const maxX = Math.max(BASE.bounds.maxX, HEAD.bounds.maxX);
    const minY = Math.min(BASE.bounds.minY, HEAD.bounds.minY);
    const maxY = Math.max(BASE.bounds.maxY, HEAD.bounds.maxY);
    const w = cv.clientWidth || 800, h = cv.clientHeight || 420;
    zoom = Math.min((w - 56) / Math.max(1, maxX - minX), (h - 56) / Math.max(1, maxY - minY));
    panX = w / 2 - ((minX + maxX) / 2) * zoom;
    panY = h / 2 + ((minY + maxY) / 2) * zoom;
  }

  function render() {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 800, h = cv.clientHeight || 420;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#111714';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(zoom, -zoom);

    if (mode === 'overlay') ctx.globalCompositeOperation = 'lighter';
    if (mode === 'overlay' || mode === 'base') {
      if (showBot) drawLayerPrimitives(ctx, BASE.layers.GBL, '#EF4444', mode === 'overlay' ? 0.32 : 0.72);
      drawLayerPrimitives(ctx, BASE.layers.GTL, '#EF4444', mode === 'overlay' ? 0.8 : 0.9);
      drawLayerPrimitives(ctx, BASE.layers.GKO, '#F87171', 0.8);
    }
    if (mode === 'overlay' || mode === 'head') {
      if (showBot) drawLayerPrimitives(ctx, HEAD.layers.GBL, '#10B981', mode === 'overlay' ? 0.32 : 0.72);
      drawLayerPrimitives(ctx, HEAD.layers.GTL, '#10B981', mode === 'overlay' ? 0.8 : 0.9);
      drawLayerPrimitives(ctx, HEAD.layers.GKO, '#34D399', 0.9);
    }
    ctx.globalCompositeOperation = 'source-over';
    if (showArrows && MOVED.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#FACC15';
      ctx.fillStyle = '#FACC15';
      ctx.lineWidth = Math.max(0.25, 2.2 / Math.max(zoom, 1));
      for (let i = 0; i < MOVED.length; i++) {
        const m = MOVED[i];
        ctx.beginPath();
        ctx.moveTo(m.fromX, m.fromY);
        ctx.lineTo(m.toX, m.toY);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(m.toX, m.toY, Math.max(0.5, 4 / Math.max(zoom, 1)), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  document.getElementById(${safeJson(`${id}_modes`)}).addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    render();
  });
  document.getElementById(${safeJson(`${id}_bot`)}).addEventListener('change', (ev) => { showBot = Boolean(ev.target.checked); render(); });
  document.getElementById(${safeJson(`${id}_arrows`)}).addEventListener('change', (ev) => { showArrows = Boolean(ev.target.checked); render(); });
  document.getElementById(${safeJson(`${id}_zin`)}).addEventListener('click', () => { zoom = Math.min(80, zoom * 1.3); render(); });
  document.getElementById(${safeJson(`${id}_zout`)}).addEventListener('click', () => { zoom = Math.max(1.5, zoom / 1.3); render(); });
  document.getElementById(${safeJson(`${id}_fit`)}).addEventListener('click', () => { fit(); render(); });
  cv.addEventListener('wheel', (ev) => { ev.preventDefault(); zoom = Math.max(1.5, Math.min(80, zoom * (ev.deltaY < 0 ? 1.15 : 0.87))); render(); }, { passive: false });
  cv.addEventListener('mousedown', (ev) => { dragging = true; dragStart = { x: ev.clientX, y: ev.clientY, panX, panY }; });
  window.addEventListener('mousemove', (ev) => { if (!dragging) return; panX = dragStart.panX + (ev.clientX - dragStart.x); panY = dragStart.panY + (ev.clientY - dragStart.y); render(); });
  window.addEventListener('mouseup', () => { dragging = false; });
  window.addEventListener('resize', render);
  fit();
  render();
})();
</script>`;
}

/**
 * Renders photorealistic Top & Bottom PCB stackup SVG previews produced by `@tracespace/core`.
 */
export function renderGerberStackupWidget(stackup: TracespaceStackupResult): string {
  const layerList = stackup.identifiedLayers
    .map((l) => `${esc(l.filename)} (${esc(l.side)}/${esc(l.type)})`)
    .join(' · ');
  return `<div style="margin-bottom:16px;min-width:0;max-width:100%;">
  <style>.ts-svg-box svg { width:100%; height:auto; max-height:340px; display:block; margin:0 auto; }</style>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:14px;">
    <div style="border:1px solid var(--border,var(--line,#3A3A36));border-radius:4px;padding:12px;background:#141A16;min-width:0;max-width:100%;">
      <div style="font-size:12px;font-weight:600;color:#B8E0C8;margin-bottom:8px;">Top PCB Stackup (@tracespace/core · SolderMask / Cu / Silk / Drills)</div>
      <div class="ts-svg-box">${stackup.topSvg}</div>
    </div>
    <div style="border:1px solid var(--border,var(--line,#3A3A36));border-radius:4px;padding:12px;background:#141A16;min-width:0;max-width:100%;">
      <div style="font-size:12px;font-weight:600;color:#B8E0C8;margin-bottom:8px;">Bottom PCB Stackup (Mirrored Bottom View · ${stackup.layerCount} Layers)</div>
      <div class="ts-svg-box">${stackup.bottomSvg}</div>
    </div>
  </div>
  <div class="sub" style="margin-top:6px;font-size:11px;overflow-wrap:anywhere;">Identified Gerber/Excellon layers: ${layerList}</div>
</div>`;
}

/**
 * Renders a standalone single-file Gerber Layer Viewer HTML page (`eda-bench render-gerber`).
 */
export function renderStandaloneGerberViewerHtml(
  title: string,
  scene: GerberScene,
  markers: BoardViolationMarker[] = [],
  stackup?: TracespaceStackupResult | null,
): string {
  const stackupHtml = stackup ? renderGerberStackupWidget(stackup) : '';
  const widget = renderGerberViewerWidget({ widgetId: 'standalone', title, scene, markers });
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Gerber Viewer · ${esc(title)}</title>
<style>
  :root { --bg:#F7F8FA; --surface:#FFFFFF; --ink:#111827; --ink-2:#4B5563; --line:#E3E7EE; --accent:#1871FF; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  .wrap { max-width:1180px; margin:0 auto; padding:24px 20px 48px; }
  h1 { margin:0 0 6px; font-size:24px; font-weight:700; letter-spacing:-0.02em; overflow-wrap:anywhere; word-break:break-word; }
  .sub { color:var(--ink-2); font-size:13px; overflow-wrap:anywhere; word-break:break-word; }
  .panel { background:var(--surface); border:1px solid var(--line); border-radius:4px; padding:18px; margin-top:16px; min-width:0; max-width:100%; }
  .btn { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:4px; padding:5px 11px; cursor:pointer; font-size:12px; font-weight:600; max-width:100%; }
  .btn:hover { border-color:var(--accent); color:var(--accent); }
  @media (max-width: 600px) { .wrap { padding:16px 12px 40px; } .panel { padding:14px 12px; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="sub">#嘉立创EDA AI生态热身赛 · EDA-Bench Industrial Gerber Stackup (@tracespace/core) &amp; Layer Inspector</div>
  <h1>${esc(title)}</h1>
  ${stackupHtml ? `<div class="panel">${stackupHtml}</div>` : ''}
  <div class="panel">${widget}</div>
</div>
</body>
</html>
`;
}
