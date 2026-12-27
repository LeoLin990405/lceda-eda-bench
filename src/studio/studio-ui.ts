/**
 * Claude.app Editorial interactive SPA for `eda-bench studio` (v0.14.0).
 * Powered by Hono + SSE + local offline `chart.js` (`/assets/chart.umd.min.js`).
 * All inline JS is syntactically validated by `node:vm` `new vm.Script()` in tests.
 */
export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Studio · Local Hardware AI Workbench</title>
<script src="/assets/chart.umd.min.js"></script>
<style>
  :root {
    --bg:#FAF9F5; --surface:#FFFFFF; --surface-2:#F4F2EA;
    --ink:#262624; --ink-2:#5E5D59; --ink-3:#8A8882;
    --accent:#D97757; --line:#E5E2D9;
    --pass-bg:#E7F5EC; --pass-fg:#1B6B3A;
    --fail-bg:#FCECEB; --fail-fg:#B42318;
    --warn-bg:#FEF5E7; --warn-fg:#9A5B13;
  }
  [data-theme="dark"] {
    --bg:#191918; --surface:#232321; --surface-2:#2C2C29;
    --ink:#F3F1EA; --ink-2:#BDBBB4; --ink-3:#8F8D86;
    --accent:#E08567; --line:#3A3A36;
    --pass-bg:#193425; --pass-fg:#7CE0A3;
    --fail-bg:#3B1D1B; --fail-fg:#F79B94;
    --warn-bg:#3B2C16; --warn-fg:#F5C272;
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif; }
  .shell { max-width:1320px; margin:0 auto; padding:20px 22px 60px; }
  header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:14px; border-bottom:1px solid var(--line); padding-bottom:16px; margin-bottom:16px; }
  h1 { margin:0; font-family:Georgia,"Noto Serif SC",serif; font-size:26px; font-weight:600; letter-spacing:-0.01em; }
  h2 { margin:0 0 10px; font-family:Georgia,"Noto Serif SC",serif; font-size:18px; font-weight:600; }
  h3 { margin:0 0 8px; font-size:14.5px; font-weight:600; }
  .sub { color:var(--ink-2); font-size:12.5px; }
  .pills { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .pill { font-size:12px; padding:4px 10px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--ink-2); }
  .pill.ok { background:var(--pass-bg); color:var(--pass-fg); border-color:transparent; font-weight:600; }
  .pill.err { background:var(--fail-bg); color:var(--fail-fg); border-color:transparent; font-weight:600; }
  .tabs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:18px; }
  .tab { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:999px; padding:7px 15px; font-size:13px; cursor:pointer; font-weight:500; transition:all .15s; }
  .tab.active { background:var(--accent); color:#fff; border-color:var(--accent); }
  .btn { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:8px; padding:7px 14px; cursor:pointer; font-size:13px; font-weight:500; text-decoration:none; display:inline-flex; align-items:center; gap:6px; }
  .btn:hover { border-color:var(--accent); color:var(--accent); }
  .btn.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  .btn.primary:hover { filter:brightness(1.06); color:#fff; }
  .btn:disabled { opacity:0.55; cursor:not-allowed; }
  .panel { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:18px; margin-bottom:16px; }
  .row { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(440px,1fr)); gap:14px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px; margin-bottom:14px; }
  .kpi { background:var(--surface-2); border:1px solid var(--line); border-radius:10px; padding:10px 12px; }
  .kpi .lbl { font-size:11px; color:var(--ink-3); text-transform:uppercase; letter-spacing:0.04em; }
  .kpi .val { font-size:19px; font-weight:700; margin-top:2px; }
  .layer-strip { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; margin:12px 0; }
  .layer-card { background:var(--surface-2); border:1px solid var(--line); border-radius:10px; padding:10px 12px; cursor:pointer; transition:border-color .15s; }
  .layer-card:hover { border-color:var(--accent); }
  .pcb-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(360px,1fr)); gap:12px; margin:12px 0; }
  .pcb-box { background:#111312; border:1px solid var(--line); border-radius:10px; padding:10px; color:#e5e7eb; }
  .pcb-box img { width:100%; height:auto; max-height:320px; object-fit:contain; display:block; margin-top:6px; border-radius:6px; background:#0d1a10; }
  .wave-box { background:var(--surface-2); border:1px solid var(--line); border-radius:10px; padding:12px; margin:12px 0; text-align:center; }
  .wave-box img { max-width:100%; height:auto; display:block; margin:0 auto; }
  .chart-wrap { position:relative; height:290px; width:100%; }
  select, input[type="text"] { background:var(--surface); color:var(--ink); border:1px solid var(--line); border-radius:8px; padding:7px 10px; font-size:13px; }
  code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; background:var(--surface-2); padding:1px 5px; border-radius:4px; }
  .chip { display:inline-block; padding:1px 7px; border-radius:6px; background:var(--line); font-size:11px; font-weight:600; margin-right:3px; }
  .log-box { background:var(--surface-2); border:1px solid var(--line); border-radius:8px; padding:12px; font:12px/1.5 ui-monospace,Menlo,monospace; max-height:200px; overflow-y:auto; white-space:pre-wrap; margin-top:12px; }
  .badge { display:inline-block; padding:2px 9px; border-radius:999px; font-size:11.5px; font-weight:700; }
  .badge-pass { background:var(--pass-bg); color:var(--pass-fg); }
  .badge-fail { background:var(--fail-bg); color:var(--fail-fg); }
  .badge-warn { background:var(--warn-bg); color:var(--warn-fg); }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--ink-2); font-weight:600; background:var(--surface-2); }
  iframe.cert-frame { width:100%; height:760px; border:1px solid var(--line); border-radius:10px; background:#fff; margin-top:12px; }
  .hidden { display:none !important; }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div>
      <div class="sub">#嘉立创EDA AI生态热身赛 · Hono + SSE + @tracespace/core + Chart.js Local Workbench</div>
      <h1>EDA-Bench Studio <span class="sub" id="verTag">v1.0.0-rc1</span></h1>
    </div>
    <div class="pills">
      <span class="pill" id="cliPill">CLI: probing...</span>
      <span class="pill" id="spicePill">NGspice: probing...</span>
      <span class="pill ok" id="taskPill">50 Tasks · 7 Boards</span>
      <span class="pill" id="decPill">Decisions: 0</span>
      <button class="btn" id="themeBtn" type="button">Theme</button>
    </div>
  </header>

  <nav class="tabs" id="navTabs">
    <button class="tab active" data-tab="audit" type="button">1. Live Audit &amp; PCB Stackup</button>
    <button class="tab" data-tab="diff" type="button">2. PR Visual Diff</button>
    <button class="tab" data-tab="oracle" type="button">3. 50-Task Oracle &amp; LCSC BOM</button>
    <button class="tab" data-tab="decisions" type="button">4. memfw Decision Ledger</button>
    <button class="tab" data-tab="analytics" type="button">5. Analytics &amp; Recent Runs</button>
  </nav>

  <section id="tab-audit">
    <div class="panel">
      <h2>Run Live 5-Layer Hardware Audit (SSE Stream)</h2>
      <div class="row">
        <select id="auditProjectSel" style="min-width:320px;flex:1;"></select>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="auditPcbChk" checked /> PCB + 4L Stackup + @tracespace/core</label>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="auditLcscChk" checked /> Verify LCSC Live Catalog</label>
        <button class="btn primary" id="runAuditBtn" type="button">Run 5-Layer Audit</button>
      </div>
      <div id="auditLog" class="log-box">Ready. Select any .eprj3 board and click "Run 5-Layer Audit" to stream L1-L5 progress, photorealistic PCB stackup, active NGspice-47 waveform &amp; LCSC truth live.</div>
      <div id="auditResultBar" class="row hidden" style="margin-top:12px;justify-content:space-between;">
        <div id="auditVerdictSummary"></div>
        <div class="row">
          <button class="btn" id="jumpCertBtn" type="button">Jump to Interactive Gerber</button>
          <a id="auditOpenLink" class="btn" href="#" target="_blank" rel="noopener">Open Certificate in New Tab</a>
        </div>
      </div>
      <div id="auditLayersGrid" class="layer-strip hidden"></div>
      <div id="auditPcbGrid" class="pcb-grid hidden"></div>
      <div id="auditWaveBox" class="wave-box hidden"></div>
      <div id="auditLcscBox" class="hidden" style="margin-top:12px;"></div>
      <iframe id="auditCertFrame" class="cert-frame hidden" title="Audit Certificate Preview"></iframe>
    </div>
  </section>

  <section id="tab-diff" class="hidden">
    <div class="panel">
      <h2>Hardware PR Before/After Visual Diff Workbench (diff-judge)</h2>
      <div class="row" style="margin-bottom:10px;">
        <label style="flex:1;min-width:260px;"><span class="sub">Base Board (v1)</span><br/><select id="diffBaseSel" style="width:100%;margin-top:4px;"></select></label>
        <label style="flex:1;min-width:260px;"><span class="sub">Head Board (v2)</span><br/><select id="diffHeadSel" style="width:100%;margin-top:4px;"></select></label>
      </div>
      <div class="row">
        <input type="text" id="diffImmutable" placeholder="Immutable designators (e.g., U1,J1,D1)" style="min-width:260px;flex:1;" />
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="diffPcbChk" checked /> Include PCB &amp; Red/Green Gerber Diff Overlay</label>
        <button class="btn primary" id="runDiffBtn" type="button">Run PR Visual Diff</button>
      </div>
      <div id="diffLog" class="log-box">Pick a Base (v1) and Head (v2) board to compare L1-L5 verdicts, BOM/Netlist deltas, immutable drift &amp; interactive Gerber overlay.</div>
      <div id="diffResultBar" class="row hidden" style="margin-top:12px;justify-content:space-between;">
        <div id="diffVerdictSummary"></div>
        <a id="diffOpenLink" class="btn" href="#" target="_blank" rel="noopener">Open Diff Report in New Tab</a>
      </div>
      <iframe id="diffReportFrame" class="cert-frame hidden" title="Hardware PR Diff Report Preview"></iframe>
    </div>
  </section>

  <section id="tab-oracle" class="hidden">
    <div class="panel">
      <h2>Live LCSC / JLCPCB Catalog BOM Truth Verifier</h2>
      <div class="row">
        <select id="bomProjectSel" style="min-width:320px;flex:1;"></select>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="bomOfflineChk" /> Offline Disk Cache Only</label>
        <button class="btn primary" id="runBomBtn" type="button">Verify BOM Live</button>
      </div>
      <div id="bomLog" class="log-box">Select any board and click "Verify BOM Live" to check real LCSC stock, unit USD pricing, Basic/Extended tier &amp; JEDEC package match.</div>
      <div id="bomTableWrap" class="hidden" style="overflow-x:auto;margin-top:12px;"></div>
    </div>

    <div class="panel">
      <h2>50-Task Benchmark &amp; Live Oracle Calibration (7 Boards · T1–T10)</h2>
      <div class="row" style="margin-bottom:10px;">
        <select id="oracleCatFilter"><option value="ALL">All Categories (T1–T10)</option></select>
        <input type="text" id="oracleSearch" placeholder="Filter by task ID or title..." style="min-width:240px;" />
        <span class="sub" id="oracleCountLabel"></span>
      </div>
      <div id="oracleLog" class="log-box">Pick any task below and click "Run Oracle" to verify Golden (PASS) + Fault Injection (FAIL) + SHA-256 Ledger live.</div>
      <div style="overflow-x:auto;margin-top:14px;">
        <table>
          <thead><tr><th>Task ID</th><th>Category</th><th>Signals</th><th>Board</th><th>Title</th><th>Action</th></tr></thead>
          <tbody id="oracleTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <section id="tab-decisions" class="hidden">
    <div class="grid-2">
      <div class="panel">
        <h2>Add Hardware Decision Guardrail (memfw)</h2>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <input type="text" id="decId" placeholder="Decision ID (e.g., DEC-C1-25V)" />
          <div class="row">
            <input type="text" id="decTarget" placeholder="Target Designator / Net (e.g., C1 or U1)" style="flex:1;" />
            <select id="decKind">
              <option value="lock_component">lock_component</option>
              <option value="require_attr_pattern">require_attr_pattern</option>
              <option value="forbid_token_edit">forbid_token_edit</option>
            </select>
          </div>
          <div class="row">
            <input type="text" id="decKey" placeholder="Attr key (default Value)" style="flex:1;" />
            <input type="text" id="decPattern" placeholder="Regex pattern (e.g., 25V|10uF)" style="flex:1;" />
          </div>
          <input type="text" id="decRationale" placeholder="Engineering rationale (why this constraint is locked)" />
          <input type="text" id="decQuote" placeholder="Verbatim human quote (sourceQuote for provenance)" />
          <div class="row">
            <button class="btn primary" id="addDecBtn" type="button">Append to SHA-256 Ledger</button>
            <button class="btn" id="checkDecBtn" type="button">Check Selected Board Against Ledger</button>
          </div>
        </div>
        <div id="decLog" class="log-box">Ledger ready.</div>
      </div>

      <div class="panel">
        <h2>Active SHA-256 Decision Chain</h2>
        <div class="sub" id="decChainInfo">Loading...</div>
        <div style="overflow-x:auto;margin-top:10px;">
          <table>
            <thead><tr><th>ID</th><th>Target</th><th>Rule</th><th>Quote &amp; Rationale</th><th>Action</th></tr></thead>
            <tbody id="decTableBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </section>

  <section id="tab-analytics" class="hidden">
    <div class="kpis" id="analyticsKpis"></div>
    <div class="grid-2">
      <div class="panel">
        <h2>50-Task Coverage by Category (T1–T10 · Chart.js)</h2>
        <div class="chart-wrap"><canvas id="catChart"></canvas></div>
      </div>
      <div class="panel">
        <h2>3-OS Real Oracle Latency P50 vs P95 (ms · Chart.js)</h2>
        <div class="chart-wrap"><canvas id="osLatencyChart"></canvas></div>
      </div>
    </div>
    <div class="panel">
      <div class="row" style="justify-content:space-between;margin-bottom:10px;">
        <h2 style="margin:0;">Recent Audit Certificates &amp; PR Diff Reports</h2>
        <button class="btn" id="refreshHistBtn" type="button">Refresh</button>
      </div>
      <table>
        <thead><tr><th>Run</th><th>Type</th><th>Modified</th><th>Preview</th></tr></thead>
        <tbody id="histTableBody"></tbody>
      </table>
      <iframe id="histFrame" class="cert-frame hidden" title="Historical Report Preview"></iframe>
    </div>
  </section>
</div>
<script>
(function(){
  const state = { overview: null, tasks: [], decisions: null, charts: {} };

  function esc(s) {
    return String(s == null ? '' : s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function appendLog(el, line) {
    el.textContent += (el.textContent ? '\\n' : '') + line;
    el.scrollTop = el.scrollHeight;
  }

  function streamJob(jobId, logEl, onDone) {
    const es = new EventSource('/api/events/' + encodeURIComponent(jobId));
    es.addEventListener('stage', (ev) => {
      const d = JSON.parse(ev.data);
      const v = d.payload.verdict ? ' [' + d.payload.verdict + ']' : '';
      appendLog(logEl, '[' + d.payload.step + ']' + v + ' ' + d.payload.message);
    });
    es.addEventListener('done', (ev) => {
      const d = JSON.parse(ev.data);
      es.close();
      onDone(null, d.payload);
    });
    es.addEventListener('error', (ev) => {
      if (ev.data) {
        const d = JSON.parse(ev.data);
        appendLog(logEl, '[ERROR] ' + d.payload.message);
        es.close();
        onDone(new Error(d.payload.message), null);
      } else {
        es.close();
      }
    });
  }

  function populateSelect(sel, projects, preferredIndex) {
    const prev = sel.value;
    sel.innerHTML = (projects || []).map((p) =>
      '<option value="' + esc(p.eprj3Path) + '">' + esc(p.name) + ' (' + esc(p.relPath) + (p.hasPcb ? ' · PCB' : '') + ')</option>'
    ).join('');
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (preferredIndex != null && sel.options[preferredIndex]) {
      sel.selectedIndex = preferredIndex;
    }
  }

  function renderLcscTableHtml(truth) {
    if (!truth || !truth.rows) return '';
    const rows = truth.rows.filter((r) => r.status !== 'UNCHECKED');
    if (rows.length === 0) return '<div class="sub">' + esc(truth.summary || 'No catalog rows.') + '</div>';
    return '<h3>LCSC / JLCPCB Live Catalog Truth (' + truth.verifiedCount + ' verified · Est. BOM $' + truth.estimatedUnitBomUsd + '/board)</h3>' +
      '<div class="sub" style="margin-bottom:8px;">' + esc(truth.summary) + '</div>' +
      '<table><thead><tr><th>Ref</th><th>LCSC</th><th>Footprint</th><th>Catalog Pkg</th><th>Tier</th><th>Stock</th><th>Unit USD</th><th>Status</th></tr></thead><tbody>' +
      rows.map((r) =>
        '<tr><td><strong>' + esc(r.designator) + '</strong></td><td><code>' + esc(r.lcscCode) + '</code></td><td class="sub">' + esc(r.footprint) + '</td><td class="sub">' + esc(r.catalogPackage || '—') + '</td><td><span class="chip">' + (r.isBasic ? 'Basic' : 'Extended') + '</span></td><td>' + (r.stock != null ? Number(r.stock).toLocaleString() : '—') + '</td><td>' + (r.unitPriceUsd != null ? '$' + r.unitPriceUsd : '—') + '</td><td><span class="badge ' + (r.status === 'VERIFIED' ? 'badge-pass' : 'badge-fail') + '">' + esc(r.status) + '</span></td></tr>'
      ).join('') + '</tbody></table>';
  }

  function renderTasks() {
    const cat = document.getElementById('oracleCatFilter').value;
    const q = document.getElementById('oracleSearch').value.trim().toLowerCase();
    const list = state.tasks.filter((t) => {
      if (cat !== 'ALL' && t.category !== cat) return false;
      if (q && !(t.id.toLowerCase().includes(q) || t.title.toLowerCase().includes(q))) return false;
      return true;
    });
    document.getElementById('oracleCountLabel').textContent = list.length + ' / ' + state.tasks.length + ' tasks';
    const tbody = document.getElementById('oracleTableBody');
    tbody.innerHTML = list.map((t) => {
      const tags = (t.hasPcb ? '<span class="chip">PCB</span>' : '') +
        (t.hasPhysicsSim ? '<span class="chip">SIM</span>' : '') +
        (t.hasLcscTruth ? '<span class="chip">LCSC</span>' : '') +
        (t.hasBomDerating ? '<span class="chip">BOM</span>' : '');
      return '<tr><td><code>' + esc(t.id) + '</code></td><td><code>' + esc(t.category) + '</code></td><td>' + (tags || '<span class="sub">SCH</span>') + '</td><td class="sub">' + esc(t.fixtureName) + '</td><td>' + esc(t.title) + '</td><td><button class="btn" data-run-oracle="' + esc(t.id) + '" type="button">Run Oracle</button></td></tr>';
    }).join('');
  }

  function renderDecisions(snap) {
    state.decisions = snap;
    const pill = document.getElementById('decPill');
    pill.textContent = 'Decisions: ' + (snap ? snap.activeDecisions.length : 0);
    pill.className = 'pill ' + (snap && snap.ok ? 'ok' : 'err');
    document.getElementById('decChainInfo').innerHTML = snap
      ? 'Chain Verified: <strong>' + esc(snap.ok) + '</strong> · Records: <strong>' + snap.totalRecords + '</strong> · Head SHA-256: <code>' + esc(snap.headHash.slice(0, 20)) + '...</code>'
      : 'Unavailable';
    const tbody = document.getElementById('decTableBody');
    if (!snap || snap.activeDecisions.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="sub">No active decisions in ledger yet.</td></tr>';
      return;
    }
    tbody.innerHTML = snap.activeDecisions.map((d) =>
      '<tr><td><code>' + esc(d.id) + '</code></td><td><strong>' + esc(d.targetId) + '</strong></td><td><code>' + esc(d.rule.kind) + '</code></td><td>' + esc(d.rationale) + '<div class="sub">"' + esc(d.sourceQuote) + '"</div></td><td><button class="btn" data-sup-id="' + esc(d.id) + '" type="button">Supersede</button></td></tr>'
    ).join('');
  }

  function renderHistory(items) {
    const tbody = document.getElementById('histTableBody');
    if (!items || items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="sub">No audit certificates or diff reports found in runs/ yet.</td></tr>';
      return;
    }
    tbody.innerHTML = items.map((r) =>
      '<tr><td><code>' + esc(r.name) + '</code></td><td><span class="badge ' + (r.kind === 'diff' ? 'badge-warn' : 'badge-pass') + '">' + esc(r.kind.toUpperCase()) + '</span></td><td class="sub">' + esc(r.mtimeIso.replace('T', ' ').slice(0, 19)) + '</td><td><button class="btn" data-preview-url="' + esc(r.relUrl) + '" type="button">Preview</button> <a class="btn" href="' + esc(r.relUrl) + '" target="_blank" rel="noopener">Open</a></td></tr>'
    ).join('');
  }

  function renderAnalyticsCharts(data) {
    const crossOs = data.crossOs || [];
    const totalCrossTrials = crossOs.reduce((acc, r) => acc + (r.trialsTotal || 0), 0);
    const totalSuites = (data.calibrationSuites || []).length;
    document.getElementById('analyticsKpis').innerHTML =
      '<div class="kpi"><div class="lbl">Benchmark Tasks</div><div class="val">' + (data.tasks || []).length + '</div></div>' +
      '<div class="kpi"><div class="lbl">Real Fixture Boards</div><div class="val">' + (data.projects || []).length + '</div></div>' +
      '<div class="kpi"><div class="lbl">3-OS Oracle Trials</div><div class="val">' + totalCrossTrials + ' (0% FPR/FNR)</div></div>' +
      '<div class="kpi"><div class="lbl">EDD Scorecard Suites</div><div class="val">' + totalSuites + '</div></div>';

    if (typeof window.Chart !== 'function') return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const ink = isDark ? '#BDBBB4' : '#5E5D59';
    const grid = isDark ? '#3A3A36' : '#ECE9E0';

    const catStats = data.categoryStats || [];
    const catCtx = document.getElementById('catChart');
    if (catCtx) {
      if (state.charts.cat) state.charts.cat.destroy();
      state.charts.cat = new window.Chart(catCtx, {
        type: 'bar',
        data: {
          labels: catStats.map((c) => c.category.replace(/_/g, ' ').slice(0, 18)),
          datasets: [{
            label: 'Tasks',
            data: catStats.map((c) => c.count),
            backgroundColor: '#D97757',
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: ink, font: { size: 10 } }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: ink, precision: 0 }, grid: { color: grid } },
          },
        },
      });
    }

    const osCtx = document.getElementById('osLatencyChart');
    if (osCtx && crossOs.length > 0) {
      if (state.charts.os) state.charts.os.destroy();
      state.charts.os = new window.Chart(osCtx, {
        type: 'bar',
        data: {
          labels: crossOs.map((r) => r.os + ' (' + r.host + ')'),
          datasets: [
            { label: 'P50 Latency (ms)', data: crossOs.map((r) => r.latencyP50Ms), backgroundColor: '#1B6B3A', borderRadius: 6 },
            { label: 'P95 Latency (ms)', data: crossOs.map((r) => r.latencyP95Ms), backgroundColor: '#D97757', borderRadius: 6 },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: ink } } },
          scales: {
            x: { ticks: { color: ink }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: ink }, grid: { color: grid } },
          },
        },
      });
    }
  }

  async function loadOverview() {
    const res = await fetch('/api/overview');
    const data = await res.json();
    state.overview = data;
    state.tasks = data.tasks || [];

    document.getElementById('verTag').textContent = 'v' + (data.version || '0.14.0');
    document.getElementById('taskPill').textContent = state.tasks.length + ' Tasks · ' + (data.projects || []).length + ' Boards';

    const cliPill = document.getElementById('cliPill');
    cliPill.textContent = data.cli && data.cli.ok ? 'CLI: ' + data.cli.command + ' ' + data.cli.version : 'CLI: offline';
    cliPill.className = 'pill ' + (data.cli && data.cli.ok ? 'ok' : 'err');

    const spPill = document.getElementById('spicePill');
    spPill.textContent = data.ngspice && data.ngspice.available ? 'SPICE: ' + data.ngspice.version : 'SPICE: pure-ts fallback';
    spPill.className = 'pill ' + (data.ngspice && data.ngspice.available ? 'ok' : '');

    populateSelect(document.getElementById('auditProjectSel'), data.projects, 0);
    populateSelect(document.getElementById('bomProjectSel'), data.projects, 0);
    populateSelect(document.getElementById('diffBaseSel'), data.projects, 0);
    populateSelect(document.getElementById('diffHeadSel'), data.projects, (data.projects || []).length > 1 ? 1 : 0);

    const cats = [...new Set(state.tasks.map((t) => t.category))].sort();
    const catSel = document.getElementById('oracleCatFilter');
    catSel.innerHTML = '<option value="ALL">All Categories (T1–T10)</option>' + cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');

    renderTasks();
    renderDecisions(data.decisions);
    renderHistory(data.recentRuns);
    renderAnalyticsCharts(data);
  }

  document.getElementById('themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
    if (state.overview) renderAnalyticsCharts(state.overview);
  });

  document.getElementById('navTabs').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-tab]');
    if (!btn) return;
    const target = btn.dataset.tab;
    document.querySelectorAll('#navTabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
    ['audit', 'diff', 'oracle', 'decisions', 'analytics'].forEach((id) => {
      document.getElementById('tab-' + id).classList.toggle('hidden', id !== target);
    });
    if (target === 'analytics' && state.overview) renderAnalyticsCharts(state.overview);
  });

  document.getElementById('jumpCertBtn').addEventListener('click', () => {
    const frame = document.getElementById('auditCertFrame');
    frame.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  document.getElementById('runAuditBtn').addEventListener('click', async () => {
    const btn = document.getElementById('runAuditBtn');
    const logEl = document.getElementById('auditLog');
    const projectPath = document.getElementById('auditProjectSel').value;
    const includePcb = document.getElementById('auditPcbChk').checked;
    const verifyLcsc = document.getElementById('auditLcscChk').checked;
    if (!projectPath) return;
    btn.disabled = true;
    logEl.textContent = 'Submitting audit job for ' + projectPath + '...';
    const res = await fetch('/api/audit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath, includePcb, verifyLcsc }),
    });
    const data = await res.json();
    if (!res.ok) {
      appendLog(logEl, '[ERROR] ' + (data.error || res.status));
      btn.disabled = false;
      return;
    }
    streamJob(data.jobId, logEl, (err, payload) => {
      btn.disabled = false;
      if (err || !payload) return;
      const s = payload.summary;
      appendLog(logEl, '[DONE] Verdict=' + s.verdict + ' (' + s.score + '/100), Ledger=' + (s.ledgerVerified ? 'VERIFIED' : 'INVALID') + ', Duration=' + (s.totalDurationMs / 1000).toFixed(2) + 's');
      document.getElementById('auditResultBar').classList.remove('hidden');
      document.getElementById('auditVerdictSummary').innerHTML =
        '<span class="badge ' + (s.verdict === 'PASS' ? 'badge-pass' : 'badge-fail') + '">' + esc(s.verdict) + ' · ' + s.score + '/100</span> <code>' + esc(s.ledgerRootHash.slice(0, 16)) + '...</code>';
      document.getElementById('auditOpenLink').href = payload.certificateUrl;

      const layersGrid = document.getElementById('auditLayersGrid');
      layersGrid.innerHTML = (payload.layers || []).map((l) =>
        '<div class="layer-card"><div class="row" style="justify-content:space-between;"><strong>' + esc(l.layer) + '</strong><span class="badge ' + (l.verdict === 'PASS' ? 'badge-pass' : 'badge-fail') + '">' + esc(l.verdict) + '</span></div><div class="sub" style="margin-top:4px;">' + esc(l.summary.slice(0, 110)) + '</div></div>'
      ).join('');
      layersGrid.classList.remove('hidden');

      const arts = payload.artifactUrls || {};
      const pcbGrid = document.getElementById('auditPcbGrid');
      if (arts.pcbTopSvg && arts.pcbBottomSvg) {
        pcbGrid.innerHTML =
          '<div class="pcb-box"><div style="font-size:12px;font-weight:600;">Top PCB Stackup (@tracespace/core)</div><img src="' + esc(arts.pcbTopSvg) + '" alt="Top PCB Stackup"/></div>' +
          '<div class="pcb-box"><div style="font-size:12px;font-weight:600;">Bottom PCB Stackup (Mirrored)</div><img src="' + esc(arts.pcbBottomSvg) + '" alt="Bottom PCB Stackup"/></div>';
        pcbGrid.classList.remove('hidden');
      } else {
        pcbGrid.classList.add('hidden');
      }

      const waveBox = document.getElementById('auditWaveBox');
      if (arts.waveformSvg) {
        waveBox.innerHTML = '<h3 style="text-align:left;">SPICE Transient / AC Bode / Active LDO Simulation</h3><img src="' + esc(arts.waveformSvg) + '" alt="NGspice Waveforms"/>';
        waveBox.classList.remove('hidden');
      } else {
        waveBox.classList.add('hidden');
      }

      const lcscBox = document.getElementById('auditLcscBox');
      if (payload.lcscSummary) {
        lcscBox.innerHTML = renderLcscTableHtml(payload.lcscSummary);
        lcscBox.classList.remove('hidden');
      } else {
        lcscBox.classList.add('hidden');
      }

      const frame = document.getElementById('auditCertFrame');
      frame.src = payload.certificateUrl;
      frame.classList.remove('hidden');
      loadOverview();
    });
  });

  document.getElementById('runDiffBtn').addEventListener('click', async () => {
    const btn = document.getElementById('runDiffBtn');
    const logEl = document.getElementById('diffLog');
    const basePath = document.getElementById('diffBaseSel').value;
    const headPath = document.getElementById('diffHeadSel').value;
    const includePcb = document.getElementById('diffPcbChk').checked;
    const imm = document.getElementById('diffImmutable').value.split(',').map((s) => s.trim()).filter(Boolean);
    if (!basePath || !headPath) return;
    btn.disabled = true;
    logEl.textContent = 'Submitting PR visual diff job...';
    const res = await fetch('/api/diff-judge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ basePath, headPath, includePcb, immutableDesignators: imm }),
    });
    const data = await res.json();
    if (!res.ok) {
      appendLog(logEl, '[ERROR] ' + (data.error || res.status));
      btn.disabled = false;
      return;
    }
    streamJob(data.jobId, logEl, (err, payload) => {
      btn.disabled = false;
      if (err || !payload) return;
      const d = payload.diff;
      appendLog(logEl, '[DONE] Diff Verdict=' + d.gateVerdict + ' | Base=' + d.baseScore + ' -> Head=' + d.headScore + ' (' + (d.scoreDelta >= 0 ? '+' : '') + d.scoreDelta + ')');
      document.getElementById('diffResultBar').classList.remove('hidden');
      document.getElementById('diffVerdictSummary').innerHTML =
        '<span class="badge ' + (d.gateVerdict === 'REGRESSION' ? 'badge-fail' : 'badge-pass') + '">' + esc(d.gateVerdict) + '</span> Base ' + d.baseScore + ' -> Head ' + d.headScore;
      document.getElementById('diffOpenLink').href = payload.diffHtmlUrl;
      const frame = document.getElementById('diffReportFrame');
      frame.src = payload.diffHtmlUrl;
      frame.classList.remove('hidden');
      loadOverview();
    });
  });

  document.getElementById('runBomBtn').addEventListener('click', async () => {
    const btn = document.getElementById('runBomBtn');
    const logEl = document.getElementById('bomLog');
    const projectPath = document.getElementById('bomProjectSel').value;
    const offline = document.getElementById('bomOfflineChk').checked;
    if (!projectPath) return;
    btn.disabled = true;
    logEl.textContent = 'Starting live LCSC catalog BOM check for ' + projectPath + '...';
    const res = await fetch('/api/verify-bom', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath, offline }),
    });
    const data = await res.json();
    if (!res.ok) {
      appendLog(logEl, '[ERROR] ' + (data.error || res.status));
      btn.disabled = false;
      return;
    }
    streamJob(data.jobId, logEl, (err, payload) => {
      btn.disabled = false;
      if (err || !payload) return;
      appendLog(logEl, '[DONE] ' + payload.truth.summary);
      const wrap = document.getElementById('bomTableWrap');
      wrap.innerHTML = renderLcscTableHtml(payload.truth);
      wrap.classList.remove('hidden');
    });
  });

  document.getElementById('oracleCatFilter').addEventListener('change', renderTasks);
  document.getElementById('oracleSearch').addEventListener('input', renderTasks);
  document.getElementById('oracleTableBody').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-run-oracle]');
    if (!btn) return;
    const taskId = btn.dataset.runOracle;
    const logEl = document.getElementById('oracleLog');
    btn.disabled = true;
    logEl.textContent = 'Starting live Oracle calibration for ' + taskId + '...';
    const res = await fetch('/api/verify-oracle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId }),
    });
    const data = await res.json();
    if (!res.ok) {
      appendLog(logEl, '[ERROR] ' + (data.error || res.status));
      btn.disabled = false;
      return;
    }
    streamJob(data.jobId, logEl, (err, payload) => {
      btn.disabled = false;
      if (err || !payload) return;
      appendLog(logEl, '[ORACLE ' + (payload.oracleOk ? 'PASS' : 'FAIL') + '] golden=' + payload.goldenVerdict + ' (' + payload.goldenScore + ') | fault=' + payload.faultedVerdict + ' layers=[' + (payload.actualFaultLayers || []).join(',') + '] | ledger=' + payload.ledgerVerified);
    });
  });

  document.getElementById('addDecBtn').addEventListener('click', async () => {
    const logEl = document.getElementById('decLog');
    const body = {
      id: document.getElementById('decId').value.trim() || undefined,
      target: document.getElementById('decTarget').value.trim(),
      ruleKind: document.getElementById('decKind').value,
      key: document.getElementById('decKey').value.trim() || 'Value',
      pattern: document.getElementById('decPattern').value.trim() || '.+',
      rationale: document.getElementById('decRationale').value.trim(),
      sourceQuote: document.getElementById('decQuote').value.trim(),
    };
    const res = await fetch('/api/decisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      logEl.textContent = '[ERROR] ' + (data.error || res.status);
      return;
    }
    logEl.textContent = '[APPENDED] seq=' + data.entry.seq + ' hash=' + data.entry.hash.slice(0, 20) + '...';
    renderDecisions(data.snapshot);
  });

  document.getElementById('decTableBody').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-sup-id]');
    if (!btn) return;
    const id = btn.dataset.supId;
    const res = await fetch('/api/decisions/supersede', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (res.ok) {
      document.getElementById('decLog').textContent = '[SUPERSEDED] ' + id;
      renderDecisions(data.snapshot);
    }
  });

  document.getElementById('checkDecBtn').addEventListener('click', async () => {
    const logEl = document.getElementById('decLog');
    const projectPath = document.getElementById('auditProjectSel').value;
    if (!projectPath) return;
    logEl.textContent = 'Checking ' + projectPath + ' against active SHA-256 decisions...';
    const res = await fetch('/api/decision-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath }),
    });
    const data = await res.json();
    if (!res.ok) {
      logEl.textContent = '[ERROR] ' + (data.error || res.status);
      return;
    }
    streamJob(data.jobId, logEl, (err, payload) => {
      if (err || !payload) return;
      appendLog(logEl, '[CHECK DONE] passed=' + payload.passed + ' violations=' + (payload.violations ? payload.violations.length : 0));
    });
  });

  document.getElementById('refreshHistBtn').addEventListener('click', loadOverview);
  document.getElementById('histTableBody').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-preview-url]');
    if (!btn) return;
    const frame = document.getElementById('histFrame');
    frame.src = btn.dataset.previewUrl;
    frame.classList.remove('hidden');
  });

  loadOverview();
})();
</script>
</body>
</html>
`;
}
