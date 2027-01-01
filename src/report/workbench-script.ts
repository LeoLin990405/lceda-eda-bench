import { buildClientErrorExplainerJs } from '../core/error-explainer.js';

export const WORKBENCH_DRAWER_CSS = `
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
  .search-input, .select-input {
    border: 1px solid var(--line-2); background: var(--bg-canvas); color: var(--ink-1);
    border-radius: 5px; padding: 6px 10px; font-size: 12.5px; font-family: inherit;
  }
  .search-input { min-width: 220px; flex: 1; max-width: 340px; }
  th.sortable { cursor: pointer; user-select: none; }
  th.sortable:hover { color: var(--accent); }
  tr.trial-row { cursor: pointer; transition: background-color 120ms var(--ease-out); }
  tr.trial-row:hover { background: var(--accent-soft); }
  .nav-pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .nav-pill {
    font-size: 12px; padding: 5px 10px; border-radius: 5px; border: 1px solid var(--line-2);
    color: var(--ink-2); text-decoration: none;
  }
  .nav-pill:hover { border-color: var(--accent); color: var(--accent); }
  .nav-pill-active { border-color: var(--accent); color: var(--on-accent); background: var(--accent); font-weight: 600; }
  .drawer-backdrop {
    position: fixed; inset: 0; background: rgba(9, 14, 12, 0.48); z-index: 40;
    opacity: 0; pointer-events: none; transition: opacity 180ms var(--ease-out);
  }
  .drawer-backdrop.open { opacity: 1; pointer-events: auto; }
  .drawer {
    position: fixed; top: 0; right: 0; height: 100vh; width: min(620px, 94vw);
    background: var(--bg-surface); border-left: 1px solid var(--line-2); z-index: 50;
    transform: translateX(100%); transition: transform 220ms var(--ease-drawer);
    display: flex; flex-direction: column; box-shadow: -12px 0 36px rgba(0, 0, 0, 0.22);
  }
  .drawer.open { transform: translateX(0); }
  .drawer-head {
    padding: 16px 20px; border-bottom: 1px solid var(--line-1);
    display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
  }
  .drawer-head > div { min-width: 0; }
  .drawer-head h3 { margin: 0 0 4px; font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
  .drawer-head button, #closeDrawerBtn { white-space: nowrap; flex-shrink: 0; }
  .drawer-body { padding: 18px 20px 36px; overflow-y: auto; flex: 1; }
  .drawer-body code { overflow-wrap: anywhere; word-break: break-all; }
  .drawer-meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px; }
  @media (max-width: 520px) { .drawer-meta { grid-template-columns: 1fr; } }
  .meta-box { background: var(--bg-canvas); border: 1px solid var(--line-1); border-radius: 6px; padding: 8px 10px; }
  .meta-box .k { font-size: 11px; color: var(--ink-3); }
  .meta-box .v { font-size: 14px; font-weight: 650; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .layer-card {
    background: var(--bg-canvas); border: 1px solid var(--line-1); border-radius: 4px;
    padding: 10px 12px; margin-bottom: 10px;
  }
  .layer-card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .finding-ul { margin: 6px 0 0; padding-left: 0; list-style: none; font-size: 12px; color: var(--ink-2); }
  .finding-ul li { margin-bottom: 6px; }
  .drawer-img { width: 100%; border: 1px solid var(--line-2); border-radius: 4px; background: #fff; margin-top: 8px; }
  .drawer-pre {
    background: var(--bg-code); border: 1px solid var(--line-1); border-radius: 3px;
    padding: 10px; font-family: var(--font-mono); font-size: 11.5px;
    overflow-x: auto; white-space: pre-wrap; word-break: break-all; margin: 6px 0 0;
  }
`;

export const WORKBENCH_CLIENT_JS = `
${buildClientErrorExplainerJs()}
  const savedTheme = localStorage.getItem('eda-bench-portal-theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
  document.getElementById('themeToggle').addEventListener('click', () => {
    const root = document.documentElement;
    const cur = root.getAttribute('data-theme');
    const isDark =
      cur === 'dark' ||
      (!cur && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const next = isDark ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    localStorage.setItem('eda-bench-portal-theme', next);
  });

  const workbenchDataEl = document.getElementById('workbenchData');
  const WB = workbenchDataEl ? JSON.parse(workbenchDataEl.textContent || '{}') : { lang: 'zh', trials: {}, evidence: {}, pngPool: {}, paretoPoints: [] };
  const IS_EN = WB.lang === 'en';

  let activeMode = 'all';
  let activeHmVendor = null;
  let activeHmCatPrefix = null;
  let activeTaxMode = null;

  function escHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Interactive Pareto Efficiency Frontier Chart with Oscilloscope Crosshair & Tooltip
  const paretoSvg = document.getElementById('paretoSvg');
  const paretoTooltip = document.getElementById('paretoTooltip');
  const paretoStage = document.getElementById('paretoStage');
  let paretoMetric = 'tokens';

  function renderParetoChart() {
    if (!paretoSvg) return;
    const ptsAll = Array.isArray(WB.paretoPoints) ? WB.paretoPoints : [];
    const filtered = ptsAll.filter((p) => {
      if (activeMode !== 'all' && p.contextMode !== activeMode) return false;
      if (paretoMetric === 'cost') return p.usdPerPass !== null && Number.isFinite(p.usdPerPass);
      return true;
    });

    const W = 660, H = 320, padL = 54, padR = 26, padT = 28, padB = 42;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const getX = (p) => paretoMetric === 'cost' ? Number(p.usdPerPass || 0) : (paretoMetric === 'latency' ? Number(p.avgLatencyMs || 0) : Number(p.avgTokens || 0));
    const maxX = Math.max(paretoMetric === 'cost' ? 0.005 : 1000, ...filtered.map(getX)) * 1.06;
    const xLabel = paretoMetric === 'cost'
      ? (IS_EN ? 'USD / Verified PASS (lower is cheaper)' : 'USD / Verified PASS (越左越省钱)')
      : (paretoMetric === 'latency'
        ? (IS_EN ? 'Avg Latency ms / Trial (lower is faster)' : 'Avg Latency ms / Trial (越左越快)')
        : (IS_EN ? 'Avg Tokens / Trial (lower is leaner)' : 'Avg Tokens / Trial (越左越省 Token)'));

    const mapped = filtered.map((p, idx) => {
      const xv = getX(p);
      const cx = padL + Math.min(1, xv / maxX) * plotW;
      const cy = padT + (1 - p.endToEndPassRate / 100) * plotH;
      return { ...p, idx, xv, cx, cy };
    });

    // Compute mathematical non-dominated Pareto Frontier among PASSING entries (endToEndPassRate > 0)
    const byX = [...mapped]
      .filter((p) => p.endToEndPassRate > 0)
      .sort((a, b) => a.xv - b.xv || b.endToEndPassRate - a.endToEndPassRate);
    const frontier = [];
    let bestY = 0;
    for (const pt of byX) {
      if (pt.endToEndPassRate > bestY) {
        frontier.push(pt);
        bestY = pt.endToEndPassRate;
      }
    }
    const frontierIds = new Set(frontier.map((p) => p.idx));
    const frontierPath = frontier.length >= 2
      ? '<polyline points="' + frontier.map((p) => p.cx.toFixed(1) + ',' + p.cy.toFixed(1)).join(' ') + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5 3" opacity="0.85" />'
      : '';

    const gridLines = [0, 25, 50, 75, 100].map((pct) => {
      const y = padT + (1 - pct / 100) * plotH;
      return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (padL + plotW) + '" y2="' + y.toFixed(1) + '" stroke="var(--line-1)" stroke-dasharray="' + (pct === 0 ? 'none' : '3 4') + '" />'
        + '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" font-size="10.5" font-family="var(--font-mono)" fill="var(--ink-3)">' + pct + '%</text>';
    }).join('');

    const fmtX = (v) => paretoMetric === 'cost' ? '$' + v.toFixed(4) : (paretoMetric === 'latency' ? Math.round(v) + 'ms' : (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v))));
    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const x = padL + t * plotW;
      return '<line x1="' + x.toFixed(1) + '" y1="' + padT + '" x2="' + x.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="var(--line-1)" stroke-dasharray="' + (t === 0 ? 'none' : '2 5') + '" />'
        + '<text x="' + x.toFixed(1) + '" y="' + (padT + plotH + 16) + '" text-anchor="middle" font-size="10" font-family="var(--font-mono)" fill="var(--ink-3)">' + fmtX(t * maxX) + '</text>';
    }).join('');

    // Place clean callouts ONLY for Pareto Frontier leaders (prevent 24-dot overlap!)
    const usedBoxes = [];
    const frontierLabels = frontier.map((p) => {
      const estW = Math.max(44, p.shortLabel.length * 6.2);
      const preferLeft = p.cx + 14 + estW > W - 8;
      let lx = preferLeft ? p.cx - 14 : p.cx + 14;
      let ly = Math.max(padT + 10, p.cy - 8);
      const anchor = preferLeft ? 'end' : 'start';
      for (let tries = 0; tries < 6; tries++) {
        const bx1 = anchor === 'start' ? lx : lx - estW;
        const bx2 = anchor === 'start' ? lx + estW : lx;
        const clash = usedBoxes.some((b) => bx1 < b.x2 + 4 && bx2 + 4 > b.x1 && ly - 11 < b.y2 && ly + 3 > b.y1);
        if (!clash) { usedBoxes.push({ x1: bx1, x2: bx2, y1: ly - 11, y2: ly + 3 }); break; }
        ly += 14;
      }
      return '<text x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="' + anchor + '" font-size="10.5" font-weight="700" font-family="var(--font-mono)" fill="var(--ink-1)" stroke="var(--bg-canvas)" stroke-width="3.5" paint-order="stroke">' + escHtml(p.shortLabel) + '</text>';
    }).join('');

    const dotsHtml = mapped.map((p) => {
      const fill = p.contextMode === 'managed' ? 'var(--accent)' : 'var(--copper)';
      const isF = frontierIds.has(p.idx);
      const ring = isF ? '<circle cx="' + p.cx.toFixed(1) + '" cy="' + p.cy.toFixed(1) + '" r="9" fill="none" stroke="' + fill + '" stroke-width="1.3" opacity="0.45" />' : '';
      return '<g class="pareto-dot" tabindex="0" data-pidx="' + p.idx + '" data-cx="' + p.cx.toFixed(1) + '" data-cy="' + p.cy.toFixed(1) + '">'
        + ring
        + '<circle cx="' + p.cx.toFixed(1) + '" cy="' + p.cy.toFixed(1) + '" r="' + (isF ? '6' : '4.8') + '" fill="' + fill + '" stroke="var(--bg-surface)" stroke-width="1.4" opacity="' + (isF ? '1' : '0.84') + '" />'
        + '</g>';
    }).join('');

    paretoSvg.innerHTML =
      gridLines + xTicks
      + '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + plotH) + '" stroke="var(--line-2)" />'
      + '<line x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (padL + plotW) + '" y2="' + (padT + plotH) + '" stroke="var(--line-2)" />'
      + '<g id="paretoCrosshair" style="display:none;pointer-events:none;">'
      + '<line id="chX" x1="' + padL + '" x2="' + (padL + plotW) + '" y1="0" y2="0" stroke="var(--signal)" stroke-width="1" stroke-dasharray="3 3" />'
      + '<line id="chY" x1="0" x2="0" y1="' + padT + '" y2="' + (padT + plotH) + '" stroke="var(--signal)" stroke-width="1" stroke-dasharray="3 3" />'
      + '</g>'
      + frontierPath + frontierLabels + dotsHtml
      + '<text x="' + (padL + plotW / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" fill="var(--ink-2)">' + escHtml(xLabel) + '</text>'
      + '<circle cx="' + (W - 210) + '" cy="13" r="4" fill="var(--accent)" /><text x="' + (W - 202) + '" y="16" font-size="10.5" fill="var(--ink-2)">managed</text>'
      + '<circle cx="' + (W - 135) + '" cy="13" r="4" fill="var(--copper)" /><text x="' + (W - 127) + '" y="16" font-size="10.5" fill="var(--ink-2)">raw</text>'
      + '<line x1="' + (W - 92) + '" y1="13" x2="' + (W - 74) + '" y2="13" stroke="var(--accent)" stroke-width="2" stroke-dasharray="4 2" /><text x="' + (W - 70) + '" y="16" font-size="10.5" fill="var(--ink-2)">' + (IS_EN ? 'Frontier' : '前沿包络') + '</text>';

    const chGroup = paretoSvg.querySelector('#paretoCrosshair');
    const chX = paretoSvg.querySelector('#chX');
    const chY = paretoSvg.querySelector('#chY');

    const showTip = (el) => {
      const idx = Number(el.getAttribute('data-pidx'));
      const pt = mapped.find((m) => m.idx === idx);
      if (!pt || !paretoTooltip || !paretoStage) return;
      if (chGroup && chX && chY) {
        chX.setAttribute('y1', pt.cy.toFixed(1));
        chX.setAttribute('y2', pt.cy.toFixed(1));
        chY.setAttribute('x1', pt.cx.toFixed(1));
        chY.setAttribute('x2', pt.cx.toFixed(1));
        chGroup.style.display = '';
      }
      const costStr = pt.usdPerPass !== null ? '$' + Number(pt.usdPerPass).toFixed(4) : (IS_EN ? 'Local / Free' : '本地/免费');
      paretoTooltip.innerHTML =
        '<strong>' + escHtml(pt.vendor) + '</strong>'
        + '<div class="sub"><code>' + escHtml(pt.model) + '</code> · ' + escHtml(pt.contextMode) + (frontierIds.has(pt.idx) ? (IS_EN ? ' · ★Frontier' : ' · ★前沿') : '') + '</div>'
        + '<div class="tt-grid">'
        + '<span>' + (IS_EN ? 'Decisive: ' : '决断: ') + '<b>' + pt.decisivePassRate + '%</b></span>'
        + '<span>' + (IS_EN ? 'E2E: ' : '端到端: ') + '<b>' + pt.endToEndPassRate + '%</b></span>'
        + '<span>' + (IS_EN ? 'Score: ' : '均分: ') + '<b>' + pt.avgScore + '</b></span>'
        + '<span>Tokens: <b>' + pt.avgTokens.toLocaleString() + '</b></span>'
        + '<span>' + (IS_EN ? 'Latency: ' : '延迟: ') + '<b>' + pt.avgLatencyMs + 'ms</b></span>'
        + '<span>USD/PASS: <b>' + escHtml(costStr) + '</b></span>'
        + '</div>';
      const svgRect = paretoSvg.getBoundingClientRect();
      const stageRect = paretoStage.getBoundingClientRect();
      const px = (pt.cx / W) * svgRect.width + (svgRect.left - stageRect.left);
      const py = (pt.cy / H) * svgRect.height + (svgRect.top - stageRect.top);
      const left = px > stageRect.width * 0.56 ? Math.max(8, px - 235) : Math.min(stageRect.width - 220, px + 14);
      const top = Math.max(28, Math.min(stageRect.height - 110, py - 18));
      paretoTooltip.style.left = left + 'px';
      paretoTooltip.style.top = top + 'px';
      paretoTooltip.classList.add('show');
    };

    const hideTip = () => {
      if (chGroup) chGroup.style.display = 'none';
      if (paretoTooltip) paretoTooltip.classList.remove('show');
    };

    paretoSvg.querySelectorAll('.pareto-dot').forEach((g) => {
      g.addEventListener('mouseenter', () => showTip(g));
      g.addEventListener('focus', () => showTip(g));
      g.addEventListener('mouseleave', hideTip);
      g.addEventListener('blur', hideTip);
    });
  }

  document.querySelectorAll('.pareto-metric-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pareto-metric-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      paretoMetric = btn.getAttribute('data-metric') || 'tokens';
      renderParetoChart();
    });
  });

  // Leaderboard mode filter + column sorting
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeMode = btn.getAttribute('data-filter') || 'all';
      document.querySelectorAll('#lbTable tbody tr').forEach((tr) => {
        tr.style.display = activeMode === 'all' || tr.getAttribute('data-mode') === activeMode ? '' : 'none';
      });
      renderParetoChart();
      applyTrialFilters();
    });
  });

  let sortState = { col: -1, desc: true };
  document.querySelectorAll('#lbTable th.sortable').forEach((th) => {
    th.addEventListener('click', () => {
      const col = Number(th.getAttribute('data-col'));
      const desc = sortState.col === col ? !sortState.desc : true;
      sortState = { col, desc };
      const tbody = document.querySelector('#lbTable tbody');
      const rows = Array.from(tbody.querySelectorAll('tr'));
      rows.sort((a, b) => {
        const av = Number(a.children[col]?.getAttribute('data-val') ?? '-1');
        const bv = Number(b.children[col]?.getAttribute('data-val') ?? '-1');
        return desc ? bv - av : av - bv;
      });
      rows.forEach((r) => tbody.appendChild(r));
    });
  });

  // Multi-facet trial table filtering (Search + Verdict + Category + Heatmap Cell + Failure Taxonomy)
  const searchEl = document.getElementById('trialSearch');
  const verdictEl = document.getElementById('verdictFilter');
  const catEl = document.getElementById('catFilter');
  const countEl = document.getElementById('trialVisibleCount');
  const hmBadge = document.getElementById('hmActiveFilter');
  const clearHmBtn = document.getElementById('clearHmFilterBtn');
  const clearTaxBtn = document.getElementById('clearTaxFilterBtn');

  function applyTrialFilters() {
    const q = (searchEl?.value || '').trim().toLowerCase();
    const v = verdictEl?.value || 'all';
    const c = catEl?.value || 'all';
    let shown = 0;
    document.querySelectorAll('#trialTable tbody tr').forEach((tr) => {
      const modeOk = activeMode === 'all' || tr.getAttribute('data-mode') === activeMode;
      const vOk = v === 'all' || tr.getAttribute('data-verdict') === v;
      const cOk = c === 'all' || tr.getAttribute('data-cat') === c;
      const qOk = !q || (tr.getAttribute('data-search') || '').includes(q);
      const hmVOk = !activeHmVendor || tr.getAttribute('data-vendor') === activeHmVendor;
      const hmCOk = !activeHmCatPrefix || (tr.getAttribute('data-cat') || '').startsWith(activeHmCatPrefix + '_');
      const taxOk = !activeTaxMode || tr.getAttribute('data-failure') === activeTaxMode;
      const vis = modeOk && vOk && cOk && qOk && hmVOk && hmCOk && taxOk;
      tr.style.display = vis ? '' : 'none';
      if (vis) shown++;
    });
    if (countEl) countEl.textContent = String(shown);
  }
  [searchEl, verdictEl, catEl].forEach((el) => el && el.addEventListener('input', applyTrialFilters));
  [verdictEl, catEl].forEach((el) => el && el.addEventListener('change', applyTrialFilters));

  // Heatmap click-to-drill-down
  document.querySelectorAll('.hm-clickable').forEach((td) => {
    td.addEventListener('click', () => {
      const v = td.getAttribute('data-hm-vendor');
      const c = td.getAttribute('data-hm-cat');
      const same = activeHmVendor === v && activeHmCatPrefix === c;
      document.querySelectorAll('.hm-clickable.hm-selected').forEach((el) => el.classList.remove('hm-selected'));
      if (same) {
        activeHmVendor = null;
        activeHmCatPrefix = null;
        if (hmBadge) hmBadge.style.display = 'none';
        if (clearHmBtn) clearHmBtn.style.display = 'none';
      } else {
        activeHmVendor = v;
        activeHmCatPrefix = c;
        td.classList.add('hm-selected');
        if (hmBadge) { hmBadge.textContent = (IS_EN ? 'Filtered: ' : '已筛选: ') + v + ' × ' + c; hmBadge.style.display = ''; }
        if (clearHmBtn) clearHmBtn.style.display = '';
        document.getElementById('trialEvidenceSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      applyTrialFilters();
    });
  });
  if (clearHmBtn) {
    clearHmBtn.addEventListener('click', () => {
      activeHmVendor = null;
      activeHmCatPrefix = null;
      document.querySelectorAll('.hm-clickable.hm-selected').forEach((el) => el.classList.remove('hm-selected'));
      if (hmBadge) hmBadge.style.display = 'none';
      clearHmBtn.style.display = 'none';
      applyTrialFilters();
    });
  }

  // Failure Taxonomy click-to-filter
  document.querySelectorAll('.tax-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-tax-mode');
      const same = activeTaxMode === mode;
      document.querySelectorAll('.tax-btn').forEach((b) => b.classList.remove('active'));
      if (same) {
        activeTaxMode = null;
        if (clearTaxBtn) clearTaxBtn.style.display = 'none';
      } else {
        activeTaxMode = mode;
        btn.classList.add('active');
        if (clearTaxBtn) clearTaxBtn.style.display = '';
        document.getElementById('trialEvidenceSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      applyTrialFilters();
    });
  });
  if (clearTaxBtn) {
    clearTaxBtn.addEventListener('click', () => {
      activeTaxMode = null;
      document.querySelectorAll('.tax-btn').forEach((b) => b.classList.remove('active'));
      clearTaxBtn.style.display = 'none';
      applyTrialFilters();
    });
  }

  // Evidence Workbench Inspector Drawer
  const drawer = document.getElementById('evidenceDrawer');
  const backdrop = document.getElementById('drawerBackdrop');
  const drawerTitle = document.getElementById('drawerTitle');
  const drawerSub = document.getElementById('drawerSub');
  const drawerBody = document.getElementById('drawerBody');

  function badgeClass(verdict) {
    if (verdict === 'PASS') return 'badge-pass';
    if (verdict === 'FAIL') return 'badge-fail';
    if (verdict === 'ERROR') return 'badge-err';
    return 'badge-warn';
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    backdrop.classList.remove('open');
  }
  document.getElementById('closeDrawerBtn').addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  function openInspector(runId) {
    const t = WB.trials?.[runId];
    if (!t) return;
    const ev = WB.evidence?.[runId];
    drawerTitle.innerHTML = escHtml(t.taskId) + ' <span class="badge ' + badgeClass(t.verdict) + '">' + escHtml(t.verdict) + '</span>';
    drawerSub.textContent = t.vendor + ' · ' + t.model + ' · mode=' + t.contextMode + ' · runId=' + t.runId;

    const layersHtml = (ev && ev.layers && ev.layers.length > 0)
      ? ev.layers.map((l) => {
          const layerName = __edaLayerLabel(l.layer, IS_EN);
          const layerSummary = IS_EN ? l.summary : __edaTranslateRawZh(l.summary);
          const findings = (l.findings && l.findings.length > 0)
            ? '<ul class="finding-ul">' + l.findings.map((f) => {
                const ex = __edaExplainDiag(f, IS_EN);
                const sevNorm = f.severity === 'info' ? 'info' : (f.severity === 'warn' || f.severity === 'warning' ? 'warn' : 'error');
                return '<li class="diag-item diag-' + sevNorm + '">'
                  + '<div class="diag-head"><span class="diag-title">' + escHtml(ex.title) + '</span>' + (ex.loc ? '<span class="diag-loc">' + escHtml(ex.loc) + '</span>' : '') + '</div>'
                  + '<div class="diag-desc">' + escHtml(ex.desc) + '</div>'
                  + (ex.action ? '<div class="diag-action">处理建议：' + escHtml(ex.action) + '</div>' : '')
                  + __edaRenderLogFold(ex.raw, IS_EN, '查看具体报错日志', 'View raw error log')
                  + '</li>';
              }).join('') + '</ul>'
            : '<div class="sub">' + (IS_EN ? '0 findings' : '无报错项') + '</div>';
          const layerRawFold = (!IS_EN && l.summary && !__edaHasCjk(l.summary))
            ? __edaRenderLogFold('[' + l.layer + '] ' + l.summary, false, '查看原始层摘要', 'View raw layer summary')
            : '';
          return '<div class="layer-card"><div class="layer-card-head"><strong>' + escHtml(layerName) + '</strong><span class="badge ' + badgeClass(l.verdict) + '">' + escHtml(l.verdict) + '</span></div><div class="sub">' + escHtml(layerSummary) + '</div>' + layerRawFold + findings + '</div>';
        }).join('')
      : '<p class="sub">' + (IS_EN ? 'Per-layer report.json not embedded for this trial.' : '该条历史试次未内嵌逐层明细。') + '</p>';

    const ledgerHtml = '<div class="layer-card"><div class="layer-card-head"><strong>' + (IS_EN ? 'SHA-256 Audit Ledger' : 'SHA-256 防篡改审计账本') + '</strong><span class="' + (t.ledgerVerified ? 'ok-txt' : 'err-txt') + '">' + (t.ledgerVerified ? (IS_EN ? 'VERIFIED' : '已验签') : (IS_EN ? 'Unverified' : '未验签')) + '</span></div>'
      + '<div class="sub">' + (IS_EN ? 'Head Hash: ' : '链头哈希：') + '<code>' + escHtml(ev?.ledgerHeadHash || 'verified-at-run') + '</code>' + (ev?.ledgerEventCount ? ((IS_EN ? ' · Events: ' : ' · 事件数：') + ev.ledgerEventCount) : '') + '</div>'
      + (ev?.hasGerber || ev?.hasPickAndPlace ? '<div class="sub" style="margin-top:4px;">' + (IS_EN ? 'Manufacturing Artifacts: ' : '制造交付物：') + (ev.hasGerber ? '<code>gerber.zip</code> ' : '') + (ev.hasPickAndPlace ? '<code>pick-and-place.csv</code>' : '') + '</div>' : '')
      + '</div>';

    const pngSrc = ev?.pngHash && WB.pngPool?.[ev.pngHash];
    const pngHtml = pngSrc
      ? '<div style="margin-top:14px;"><strong>' + (IS_EN ? 'L5 Schematic Snapshot' : 'L5 原理图实拍快照') + '</strong><img class="drawer-img" src="' + pngSrc + '" alt="Schematic snapshot" /></div>'
      : '';

    const costTxt = t.estimatedUsd > 0 ? '$' + Number(t.estimatedUsd).toFixed(4) : '—';
    drawerBody.innerHTML =
      '<div class="drawer-meta">'
      + '<div class="meta-box"><div class="k">' + (IS_EN ? 'Score' : '综合得分') + '</div><div class="v">' + t.score + '/100</div></div>'
      + '<div class="meta-box"><div class="k">' + (IS_EN ? 'Tokens (In/Out)' : 'Token 消耗（入/出）') + '</div><div class="v">' + (t.inputTokens || 0).toLocaleString() + ' / ' + (t.outputTokens || 0).toLocaleString() + '</div></div>'
      + '<div class="meta-box"><div class="k">' + (IS_EN ? 'Cost / Latency' : '成本与耗时') + '</div><div class="v">' + costTxt + ' · ' + Math.round((t.totalDurationMs || 0) / 100) / 10 + 's</div></div>'
      + '</div>'
      + ledgerHtml
      + '<div style="margin-top:14px;"><strong>' + (IS_EN ? 'L1–L5 Deterministic Judge Breakdown' : 'L1–L5 确定性裁判与报错解读') + '</strong><div style="margin-top:8px;">' + layersHtml + '</div></div>'
      + pngHtml
      + '<div style="margin-top:14px;">' + __edaRenderLogFold(t.reproCommand, IS_EN, '查看本地复现命令', 'Show reproducible CLI command') + '</div>';

    drawer.classList.add('open');
    backdrop.classList.add('open');
  }

  document.querySelectorAll('#trialTable tbody tr').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target && e.target.closest('.copy-btn')) return;
      openInspector(tr.getAttribute('data-run-id'));
    });
  });

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const cmd = btn.getAttribute('data-cmd') || '';
      try {
        await navigator.clipboard.writeText(cmd);
        btn.textContent = IS_EN ? 'Copied ✓' : '已复制 ✓';
        setTimeout(() => (btn.textContent = IS_EN ? 'Copy CLI' : '复制命令'), 1500);
      } catch {
        prompt(IS_EN ? 'Copy repro command:' : '复制复现命令：', cmd);
      }
    });
  });

  renderParetoChart();
`;
