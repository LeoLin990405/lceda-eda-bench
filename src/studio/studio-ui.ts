/**
 * Zero-dependency Claude.app Editorial interactive SPA for `eda-bench studio`.
 * All inline JS is syntactically validated by `node:vm` `new vm.Script()` in tests.
 */
export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Studio · Local Hardware AI Workbench</title>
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
  .shell { max-width:1280px; margin:0 auto; padding:20px 22px 56px; }
  header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:14px; border-bottom:1px solid var(--line); padding-bottom:16px; margin-bottom:18px; }
  h1 { margin:0; font-family:Georgia,"Noto Serif SC",serif; font-size:26px; font-weight:600; letter-spacing:-0.01em; }
  h2 { margin:0 0 10px; font-family:Georgia,"Noto Serif SC",serif; font-size:18px; font-weight:600; }
  .sub { color:var(--ink-2); font-size:12.5px; }
  .pills { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .pill { font-size:12px; padding:4px 10px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--ink-2); }
  .pill.ok { background:var(--pass-bg); color:var(--pass-fg); border-color:transparent; font-weight:600; }
  .pill.err { background:var(--fail-bg); color:var(--fail-fg); border-color:transparent; font-weight:600; }
  .tabs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:18px; }
  .tab { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:999px; padding:7px 15px; font-size:13px; cursor:pointer; font-weight:500; }
  .tab.active { background:var(--accent); color:#fff; border-color:var(--accent); }
  .btn { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:8px; padding:7px 14px; cursor:pointer; font-size:13px; font-weight:500; }
  .btn:hover { border-color:var(--accent); color:var(--accent); }
  .btn.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  .btn.primary:hover { filter:brightness(1.06); color:#fff; }
  .btn:disabled { opacity:0.55; cursor:not-allowed; }
  .panel { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:18px; margin-bottom:16px; }
  .row { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(460px,1fr)); gap:14px; }
  select, input[type="text"] { background:var(--surface); color:var(--ink); border:1px solid var(--line); border-radius:8px; padding:7px 10px; font-size:13px; }
  code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; background:var(--surface-2); padding:1px 5px; border-radius:4px; }
  .log-box { background:var(--surface-2); border:1px solid var(--line); border-radius:8px; padding:12px; font:12px/1.5 ui-monospace,Menlo,monospace; max-height:220px; overflow-y:auto; white-space:pre-wrap; margin-top:12px; }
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
      <div class="sub">#嘉立创EDA AI生态热身赛 · Local Loopback Workbench (Zero Runtime Dependencies)</div>
      <h1>EDA-Bench Studio <span class="sub" id="verTag">v0.10.0</span></h1>
    </div>
    <div class="pills">
      <span class="pill" id="cliPill">CLI: probing...</span>
      <span class="pill" id="spicePill">NGspice: probing...</span>
      <span class="pill" id="decPill">Decisions: 0</span>
      <button class="btn" id="themeBtn" type="button">Theme</button>
    </div>
  </header>

  <nav class="tabs" id="navTabs">
    <button class="tab active" data-tab="audit" type="button">1. Live Audit &amp; Gerber</button>
    <button class="tab" data-tab="oracle" type="button">2. 40-Task Oracle Runner</button>
    <button class="tab" data-tab="decisions" type="button">3. memfw Decision Ledger</button>
    <button class="tab" data-tab="history" type="button">4. Recent Runs</button>
  </nav>

  <section id="tab-audit">
    <div class="panel">
      <h2>Run Live 5-Layer Hardware Audit (SSE Stream)</h2>
      <div class="row">
        <select id="auditProjectSel" style="min-width:340px;flex:1;"></select>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="auditPcbChk" checked /> Include PCB + Gerber + DFM + SI/PI</label>
        <button class="btn primary" id="runAuditBtn" type="button">Run 5-Layer Audit</button>
      </div>
      <div id="auditLog" class="log-box">Ready. Select any .eprj3 board and click "Run 5-Layer Audit" to stream L1-L5 progress live.</div>
      <div id="auditResultBar" class="row hidden" style="margin-top:12px;justify-content:space-between;">
        <div id="auditVerdictSummary"></div>
        <a id="auditOpenLink" class="btn" href="#" target="_blank" rel="noopener">Open Certificate in New Tab</a>
      </div>
      <iframe id="auditCertFrame" class="cert-frame hidden" title="Audit Certificate Preview"></iframe>
    </div>
  </section>

  <section id="tab-oracle" class="hidden">
    <div class="panel">
      <h2>40-Task Benchmark &amp; Live Oracle Calibration</h2>
      <div class="row" style="margin-bottom:10px;">
        <select id="oracleCatFilter"><option value="ALL">All Categories (T1–T10)</option></select>
        <input type="text" id="oracleSearch" placeholder="Filter by task ID or title..." style="min-width:240px;" />
        <span class="sub" id="oracleCountLabel"></span>
      </div>
      <div id="oracleLog" class="log-box">Pick any task below and click "Run Oracle" to verify Golden (PASS) + Fault Injection (FAIL) + SHA-256 Ledger live.</div>
      <div style="overflow-x:auto;margin-top:14px;">
        <table>
          <thead><tr><th>Task ID</th><th>Category</th><th>Difficulty</th><th>Board</th><th>Title</th><th>Action</th></tr></thead>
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

  <section id="tab-history" class="hidden">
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
  const state = { overview: null, tasks: [], decisions: null };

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
    tbody.innerHTML = list.map((t) =>
      '<tr><td><code>' + esc(t.id) + '</code></td><td><code>' + esc(t.category) + '</code></td><td>' + esc(t.difficulty) + '</td><td class="sub">' + esc(t.fixtureName) + '</td><td>' + esc(t.title) + '</td><td><button class="btn" data-run-oracle="' + esc(t.id) + '" type="button">Run Oracle</button></td></tr>'
    ).join('');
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

  async function loadOverview() {
    const res = await fetch('/api/overview');
    const data = await res.json();
    state.overview = data;
    state.tasks = data.tasks || [];

    const cliPill = document.getElementById('cliPill');
    cliPill.textContent = data.cli && data.cli.ok ? 'CLI: ' + data.cli.command + ' ' + data.cli.version : 'CLI: offline';
    cliPill.className = 'pill ' + (data.cli && data.cli.ok ? 'ok' : 'err');

    const spPill = document.getElementById('spicePill');
    spPill.textContent = data.ngspice && data.ngspice.available ? 'SPICE: ' + data.ngspice.version : 'SPICE: pure-ts fallback';
    spPill.className = 'pill ' + (data.ngspice && data.ngspice.available ? 'ok' : '');

    const sel = document.getElementById('auditProjectSel');
    const prevSel = sel.value;
    sel.innerHTML = (data.projects || []).map((p) =>
      '<option value="' + esc(p.eprj3Path) + '">' + esc(p.name) + ' (' + esc(p.relPath) + (p.hasPcb ? ' · PCB' : '') + ')</option>'
    ).join('');
    if (prevSel && [...sel.options].some((o) => o.value === prevSel)) sel.value = prevSel;

    const cats = [...new Set(state.tasks.map((t) => t.category))].sort();
    const catSel = document.getElementById('oracleCatFilter');
    catSel.innerHTML = '<option value="ALL">All Categories (T1–T10)</option>' + cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');

    renderTasks();
    renderDecisions(data.decisions);
    renderHistory(data.recentRuns);
  }

  document.getElementById('themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
  });

  document.getElementById('navTabs').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-tab]');
    if (!btn) return;
    const target = btn.dataset.tab;
    document.querySelectorAll('#navTabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
    ['audit', 'oracle', 'decisions', 'history'].forEach((id) => {
      document.getElementById('tab-' + id).classList.toggle('hidden', id !== target);
    });
  });

  document.getElementById('runAuditBtn').addEventListener('click', async () => {
    const btn = document.getElementById('runAuditBtn');
    const logEl = document.getElementById('auditLog');
    const projectPath = document.getElementById('auditProjectSel').value;
    const includePcb = document.getElementById('auditPcbChk').checked;
    if (!projectPath) return;
    btn.disabled = true;
    logEl.textContent = 'Submitting audit job for ' + projectPath + '...';
    const res = await fetch('/api/audit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectPath, includePcb }),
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
      const frame = document.getElementById('auditCertFrame');
      frame.src = payload.certificateUrl;
      frame.classList.remove('hidden');
      loadOverview();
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
