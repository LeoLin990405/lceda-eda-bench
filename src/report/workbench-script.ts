export const WORKBENCH_DRAWER_CSS = `
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
  .search-input, .select-input {
    border: 1px solid var(--line-2); background: var(--bg-canvas); color: var(--ink-1);
    border-radius: 8px; padding: 6px 10px; font-size: 12.5px; font-family: inherit;
  }
  .search-input { min-width: 220px; flex: 1; max-width: 340px; }
  th.sortable { cursor: pointer; user-select: none; }
  th.sortable:hover { color: var(--accent); }
  tr.trial-row { cursor: pointer; transition: background 120ms ease; }
  tr.trial-row:hover { background: var(--accent-soft); }
  .nav-pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .nav-pill {
    font-size: 12px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--line-2);
    color: var(--ink-2); text-decoration: none;
  }
  .nav-pill:hover { border-color: var(--accent); color: var(--accent); }
  .nav-pill-active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); font-weight: 600; }
  .drawer-backdrop {
    position: fixed; inset: 0; background: rgba(20, 20, 19, 0.45); z-index: 40;
    opacity: 0; pointer-events: none; transition: opacity 180ms ease;
  }
  .drawer-backdrop.open { opacity: 1; pointer-events: auto; }
  .drawer {
    position: fixed; top: 0; right: 0; height: 100vh; width: min(620px, 94vw);
    background: var(--bg-surface); border-left: 1px solid var(--line-2); z-index: 50;
    transform: translateX(100%); transition: transform 200ms cubic-bezier(.22,1,.36,1);
    display: flex; flex-direction: column; box-shadow: -12px 0 36px rgba(0, 0, 0, 0.18);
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
  .meta-box { background: var(--bg-canvas); border: 1px solid var(--line-1); border-radius: 8px; padding: 8px 10px; }
  .meta-box .k { font-size: 11px; color: var(--ink-3); }
  .meta-box .v { font-size: 14px; font-weight: 650; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .layer-card {
    background: var(--bg-canvas); border: 1px solid var(--line-1); border-radius: 10px;
    padding: 10px 12px; margin-bottom: 10px;
  }
  .layer-card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .finding-ul { margin: 6px 0 0; padding-left: 16px; font-size: 12px; color: var(--ink-2); }
  .finding-ul li { margin-bottom: 4px; }
  .drawer-img { width: 100%; border: 1px solid var(--line-2); border-radius: 8px; background: #fff; margin-top: 8px; }
  .drawer-pre {
    background: var(--bg-code); border: 1px solid var(--line-1); border-radius: 8px;
    padding: 10px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11.5px;
    overflow-x: auto; white-space: pre-wrap; word-break: break-all; margin: 6px 0 0;
  }
`;

export const WORKBENCH_CLIENT_JS = `
  const savedTheme = localStorage.getItem('eda-bench-theme');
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
    localStorage.setItem('eda-bench-theme', next);
  });

  // Leaderboard mode filter + column sorting
  let activeMode = 'all';
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeMode = btn.getAttribute('data-filter') || 'all';
      document.querySelectorAll('#lbTable tbody tr').forEach((tr) => {
        tr.style.display = activeMode === 'all' || tr.getAttribute('data-mode') === activeMode ? '' : 'none';
      });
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

  // Multi-facet trial table filtering
  const searchEl = document.getElementById('trialSearch');
  const verdictEl = document.getElementById('verdictFilter');
  const catEl = document.getElementById('catFilter');
  const countEl = document.getElementById('trialVisibleCount');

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
      const vis = modeOk && vOk && cOk && qOk;
      tr.style.display = vis ? '' : 'none';
      if (vis) shown++;
    });
    if (countEl) countEl.textContent = String(shown);
  }
  [searchEl, verdictEl, catEl].forEach((el) => el && el.addEventListener('input', applyTrialFilters));
  [verdictEl, catEl].forEach((el) => el && el.addEventListener('change', applyTrialFilters));

  // Evidence Workbench Inspector Drawer
  const workbenchDataEl = document.getElementById('workbenchData');
  const WB = workbenchDataEl ? JSON.parse(workbenchDataEl.textContent || '{}') : { trials: {}, evidence: {}, pngPool: {} };
  const drawer = document.getElementById('evidenceDrawer');
  const backdrop = document.getElementById('drawerBackdrop');
  const drawerTitle = document.getElementById('drawerTitle');
  const drawerSub = document.getElementById('drawerSub');
  const drawerBody = document.getElementById('drawerBody');

  function escHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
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
          const findings = (l.findings && l.findings.length > 0)
            ? '<ul class="finding-ul">' + l.findings.map((f) => '<li><code>' + escHtml(f.code) + '</code> — ' + escHtml(f.message) + (f.location ? ' <span class="sub">(' + escHtml(f.location) + ')</span>' : '') + '</li>').join('') + '</ul>'
            : '<div class="sub">0 findings</div>';
          return '<div class="layer-card"><div class="layer-card-head"><strong>' + escHtml(l.layer) + '</strong><span class="badge ' + badgeClass(l.verdict) + '">' + escHtml(l.verdict) + '</span></div><div class="sub">' + escHtml(l.summary) + '</div>' + findings + '</div>';
        }).join('')
      : '<p class="sub">Per-layer report.json not embedded for this trial.</p>';

    const ledgerHtml = '<div class="layer-card"><div class="layer-card-head"><strong>SHA-256 Audit Ledger</strong><span class="' + (t.ledgerVerified ? 'ok-txt' : 'err-txt') + '">' + (t.ledgerVerified ? '✓ VERIFIED' : 'Unverified') + '</span></div>'
      + '<div class="sub">Head Hash: <code>' + escHtml(ev?.ledgerHeadHash || 'verified-at-run') + '</code>' + (ev?.ledgerEventCount ? ' · Events: ' + ev.ledgerEventCount : '') + '</div>'
      + (ev?.hasGerber || ev?.hasPickAndPlace ? '<div class="sub" style="margin-top:4px;">Manufacturing Artifacts: ' + (ev.hasGerber ? '<code>gerber.zip ✓</code> ' : '') + (ev.hasPickAndPlace ? '<code>pick-and-place.csv ✓</code>' : '') + '</div>' : '')
      + '</div>';

    const pngSrc = ev?.pngHash && WB.pngPool?.[ev.pngHash];
    const pngHtml = pngSrc
      ? '<div style="margin-top:14px;"><strong>L5 Schematic Snapshot</strong><img class="drawer-img" src="' + pngSrc + '" alt="Schematic snapshot" /></div>'
      : '';

    const costTxt = t.estimatedUsd > 0 ? '$' + Number(t.estimatedUsd).toFixed(4) : '—';
    drawerBody.innerHTML =
      '<div class="drawer-meta">'
      + '<div class="meta-box"><div class="k">Score</div><div class="v">' + t.score + '/100</div></div>'
      + '<div class="meta-box"><div class="k">Tokens (In/Out)</div><div class="v">' + (t.inputTokens || 0).toLocaleString() + ' / ' + (t.outputTokens || 0).toLocaleString() + '</div></div>'
      + '<div class="meta-box"><div class="k">Cost / Latency</div><div class="v">' + costTxt + ' · ' + Math.round((t.totalDurationMs || 0) / 100) / 10 + 's</div></div>'
      + '</div>'
      + ledgerHtml
      + '<div style="margin-top:14px;"><strong>L1–L5 Deterministic Judge Breakdown</strong><div style="margin-top:8px;">' + layersHtml + '</div></div>'
      + pngHtml
      + '<div style="margin-top:14px;"><strong>Reproducible CLI Command</strong><pre class="drawer-pre">' + escHtml(t.reproCommand) + '</pre></div>';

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
        btn.textContent = '已复制 ✓';
        setTimeout(() => (btn.textContent = '复制命令'), 1500);
      } catch {
        prompt('复制复现命令：', cmd);
      }
    });
  });
`;
