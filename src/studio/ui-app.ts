/**
 * Unified Board Workspace client application for EDA-Bench Studio v2.1.
 * Every stage (Design Verification, LCSC BOM Truth, Real-Board DSLR Reconciliation,
 * Decision Locks, PR Diff, AI Fix Brief) shares ONE selected BoardWorkspace truth model.
 */
export const STUDIO_APP_JS = `
(function() {
  var state = {
    overview: null,
    ecosystem: null,
    workspaces: [],
    activeWsId: null,
    visionVendors: [],
    activeRoiCrop: null,
    charts: { cat: null, os: null },
    visionCanvas: null,
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function badge(v) {
    var u = String(v || '').toUpperCase();
    var cls = (u === 'PASS' || u === 'READY' || u === 'MATCHED' || u === 'VERIFIED' || u === 'PASS_UNCHANGED' || u === 'IMPROVED' || u === 'VALID')
      ? 'badge-pass'
      : (u === 'FAIL' || u === 'ACTION_REQUIRED' || u === 'MISMATCH' || u === 'REGRESSION' || u === 'ERROR' || u === 'NOT_FOUND' || u === 'OUT_OF_STOCK' || u === 'PACKAGE_MISMATCH')
        ? 'badge-fail'
        : 'badge-warn';
    return '<span class="badge ' + cls + '">' + esc(v) + '</span>';
  }

  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('eda-studio-theme', t); } catch (e) {}
    if (state.overview) renderAnalyticsCharts(state.overview);
  }
  applyTheme((function(){ try { return localStorage.getItem('eda-studio-theme') || 'light'; } catch(e){ return 'light'; } })());
  $('themeBtn').addEventListener('click', function() {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });

  function switchMainMode(mode) {
    document.querySelectorAll('#mainModeTabs .tab').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-mode') === mode);
    });
    $('mode-workspace').classList.toggle('hidden', mode !== 'workspace');
    $('mode-benchmark').classList.toggle('hidden', mode !== 'benchmark');
    if (mode === 'benchmark' && state.overview) {
      setTimeout(function() { renderAnalyticsCharts(state.overview); }, 40);
    }
  }
  $('mainModeTabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.tab');
    if (btn) switchMainMode(btn.getAttribute('data-mode'));
  });

  function switchStage(stage) {
    document.querySelectorAll('#wsStageTabs .subtab').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-stage') === stage);
    });
    ['design', 'reconcile', 'change', 'scorecard'].forEach(function(k) {
      var el = $('stage-' + k);
      if (el) el.classList.toggle('hidden', k !== stage);
    });
    if (stage === 'reconcile' && state.visionCanvas) {
      setTimeout(function() { window.dispatchEvent(new Event('resize')); }, 30);
    }
  }
  $('wsStageTabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.subtab');
    if (btn) switchStage(btn.getAttribute('data-stage'));
  });

  function copyText(text, btn) {
    if (!navigator.clipboard || !navigator.clipboard.writeText) return;
    navigator.clipboard.writeText(text).then(function() {
      if (!btn) return;
      var orig = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(function() { btn.textContent = orig; }, 1400);
    });
  }
  function bindCopy(btnId, sourceId) {
    var btn = $(btnId);
    if (!btn) return;
    btn.addEventListener('click', function() {
      copyText($(sourceId) ? $(sourceId).textContent : '', btn);
    });
  }

  function streamJob(jobId, logEl, onDone, onErr) {
    var es = new EventSource('/api/events/' + encodeURIComponent(jobId));
    es.addEventListener('stage', function(ev) {
      var d = JSON.parse(ev.data);
      logEl.textContent += '[' + (d.payload.step || 'STEP') + '] ' + (d.payload.message || '') + '\\n';
      logEl.scrollTop = logEl.scrollHeight;
    });
    es.addEventListener('done', function(ev) {
      es.close();
      var d = JSON.parse(ev.data);
      logEl.textContent += '[DONE] 执行完成。\\n';
      logEl.scrollTop = logEl.scrollHeight;
      onDone(d.payload);
    });
    es.addEventListener('error', function(ev) {
      es.close();
      var msg = 'SSE 流中断或执行失败';
      try { msg = JSON.parse(ev.data).payload.message || msg; } catch (e) {}
      logEl.textContent += '[ERROR] ' + msg + '\\n';
      if (onErr) onErr(msg);
    });
  }

  function getActiveEntry() {
    return state.workspaces.find(function(x) { return x.workspace.id === state.activeWsId; }) || state.workspaces[0] || null;
  }

  function renderLcscTable(container, truth) {
    var items = truth ? (truth.rows || truth.parts || null) : null;
    if (!truth || !items) { container.classList.add('hidden'); return; }
    container.classList.remove('hidden');
    var totalCount = truth.totalWithLcsc || items.length || truth.verifiedCount || 0;
    var basicCnt = truth.catalogBasicUniqueParts != null ? truth.catalogBasicUniqueParts : (truth.basicCount || 0);
    var extCnt = truth.catalogExtendedUniqueParts != null ? truth.catalogExtendedUniqueParts : (truth.extendedCount || 0);
    var estUsd = truth.estimatedUnitBomUsd != null ? truth.estimatedUnitBomUsd : (truth.estimatedBoardBomUsd || 0);
    var rows = items.map(function(p) {
      var fp = p.footprint || p.schematicPackage || '-';
      return '<tr><td><code>' + esc(p.designator) + '</code></td>' +
        '<td><code>' + esc(p.lcscCode || '-') + '</code></td>' +
        '<td>' + esc(fp) + (p.catalogPackage ? ' -> <code>' + esc(p.catalogPackage) + '</code>' : '') + '</td>' +
        '<td>' + (p.stock != null ? p.stock.toLocaleString() : '-') + '</td>' +
        '<td>' + (p.unitPriceUsd != null ? ('$' + Number(p.unitPriceUsd).toFixed(4)) : '-') + '</td>' +
        '<td>' + (p.isBasic === true ? '<span class="badge badge-pass">Basic</span>' : (p.isBasic === false ? '<span class="badge badge-warn">Ext</span>' : '-')) + '</td>' +
        '<td>' + badge(p.status) + '</td></tr>';
    }).join('');
    container.innerHTML =
      '<h3>立创商城（LCSC）实时目录核验明细</h3>' +
      '<div class="kpis" style="margin-top:8px;">' +
        '<div class="kpi"><div class="lbl">在售核验</div><div class="val">' + truth.verifiedCount + '/' + totalCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">Basic / Ext 种类</div><div class="val">' + basicCnt + '/' + extCnt + '</div></div>' +
        '<div class="kpi"><div class="lbl">缺货 / 不存在</div><div class="val">' + truth.outOfStockCount + '/' + truth.notFoundCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">单板 BOM 预估</div><div class="val">$' + Number(estUsd).toFixed(4) + '</div></div>' +
      '</div>' +
      '<table><thead><tr><th>位号</th><th>立创编号</th><th>封装</th><th>库存</th><th>单价</th><th>库类</th><th>状态</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function renderReconciliationTable(container, rec, defects) {
    if (!rec) {
      container.innerHTML = '<div class="sub">尚未执行实板照片逐件核销。上传单反照片并点击「按本板 BOM 逐件核销」即可生成逐件对账矩阵。</div>';
      return;
    }
    var rows = (rec.items || []).map(function(it) {
      var lcscStr = it.lcscMatch
        ? '<code>' + esc(it.lcscMatch.lcscCode) + '</code> 库存 ' + Number(it.lcscMatch.stock || 0).toLocaleString() + (it.lcscMatch.unitPriceUsd != null ? ' · $' + Number(it.lcscMatch.unitPriceUsd).toFixed(4) : '')
        : (it.expectedLcsc ? '<code>' + esc(it.expectedLcsc) + '</code>' : '-');
      return '<tr><td><code>' + esc(it.designator) + '</code></td>' +
        '<td>' + esc(it.expectedValue) + '<div class="sub" style="font-size:11px;">' + esc(it.expectedFootprint) + '</div></td>' +
        '<td>' + (it.observedMarking ? '<strong>' + esc(it.observedMarking) + '</strong>' : '<span class="sub">未识别</span>') + '</td>' +
        '<td>' + badge(it.status) + '<div class="sub" style="font-size:11px;">' + esc(it.note) + '</div></td>' +
        '<td>' + lcscStr + '</td></tr>';
    }).join('');
    var defHtml = (defects && defects.length)
      ? '<div style="margin-top:10px;"><strong>疑似工艺/焊接异常：</strong><ul style="margin:4px 0 0 18px;padding:0;">' +
        defects.map(function(d){ return '<li>' + badge(d.severity) + ' ' + esc(d.locationLabel) + ' (' + esc(d.kind) + '): ' + esc(d.rationale) + '</li>'; }).join('') +
        '</ul></div>'
      : '';
    container.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="lbl">BOM 核销率</div><div class="val">' + rec.matchedCount + '/' + rec.totalExpected + ' (' + rec.coveragePct + '%)</div></div>' +
        '<div class="kpi"><div class="lbl">疑似错件</div><div class="val">' + rec.mismatchCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">待核验</div><div class="val">' + rec.unverifiedCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">额外发现</div><div class="val">' + rec.extraObservedCount + '</div></div>' +
      '</div>' +
      '<div style="overflow-x:auto;max-height:360px;"><table><thead><tr><th>位号</th><th>设计/契约预期</th><th>实拍读取丝印</th><th>逐件核销结论</th><th>立创匹配</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      defHtml;
  }

  function renderWorkspaceList() {
    $('wsCount').textContent = String(state.workspaces.length);
    var listEl = $('wsList');
    listEl.innerHTML = state.workspaces.map(function(entry) {
      var ws = entry.workspace;
      var sc = entry.scorecard;
      var active = ws.id === state.activeWsId;
      var kindLbl = ws.kind === 'real_board_contract' ? '实板契约' : (ws.kind === 'gerber' ? 'Gerber' : (ws.hasPcb ? '.eprj3+PCB' : '.eprj3'));
      return '<button type="button" class="ws-item' + (active ? ' active' : '') + '" data-ws-id="' + esc(ws.id) + '">' +
        '<div class="ws-name"><span>' + esc(ws.name) + '</span>' + badge(sc.overallGate) + '</div>' +
        '<div class="ws-sub">' + esc(kindLbl) + ' · BOM ' + (ws.truth.bom ? ws.truth.bom.length : 0) + ' · 实拍 ' + (ws.photos ? ws.photos.length : 0) + ' 张 · 完成 ' + sc.completedStages + '/' + sc.totalStages + '</div>' +
      '</button>';
    }).join('');
    listEl.querySelectorAll('.ws-item').forEach(function(btn) {
      btn.addEventListener('click', function() {
        selectWorkspace(btn.getAttribute('data-ws-id'));
      });
    });
  }

  function renderActiveWorkspace() {
    var entry = getActiveEntry();
    if (!entry) return;
    var ws = entry.workspace;
    var sc = entry.scorecard;
    state.activeWsId = ws.id;
    renderWorkspaceList();

    $('wsTitle').textContent = ws.name;
    $('wsSubtitle').textContent = ws.subtitle || '';
    $('wsGateBadge').innerHTML = badge(sc.overallGate);
    $('wsKindChip').textContent = ws.kind === 'real_board_contract' ? '实板契约模式（单反核销）' : (ws.hasPcb ? '.eprj3 原理图 + PCB' : '.eprj3 原理图');
    $('wsRunDesignBtn').disabled = !ws.eprj3Path;
    $('wsRunDesignBtn').textContent = ws.eprj3Path ? '① 一键跑设计验证 + 抽真值' : '纯实板契约（请切到 ② 上传单反照片）';
    $('wsIncludePcbChk').checked = Boolean(ws.hasPcb);

    // Unified 5-stage progress cards (clickable to jump to stage!)
    var stageJump = { design_audit: 'design', lcsc_truth: 'design', decision_guard: 'change', pr_diff: 'change', real_board_aoi: 'reconcile' };
    $('wsStageBar').innerHTML = sc.stages.map(function(st) {
      var cls = st.status === 'PASS' ? 'st-pass' : (st.status === 'FAIL' ? 'st-fail' : (st.status === 'WARN' ? 'st-warn' : ''));
      return '<button type="button" class="stage-card ' + cls + '" data-jump-stage="' + esc(stageJump[st.stage] || 'design') + '">' +
        '<div class="st-lbl">' + esc(st.label) + '</div>' +
        '<div class="st-val">' + esc(st.headline) + '</div>' +
        '<div class="st-det">' + esc(st.detail) + '</div>' +
      '</button>';
    }).join('');
    $('wsStageBar').querySelectorAll('.stage-card').forEach(function(c) {
      c.addEventListener('click', function() { switchStage(c.getAttribute('data-jump-stage')); });
    });

    // Stage 1: Design audit + Truth BOM table
    if (ws.latestAudit && ws.latestAudit.layers && ws.latestAudit.layers.length) {
      $('wsAuditLayers').classList.remove('hidden');
      $('wsAuditLayers').innerHTML = ws.latestAudit.layers.map(function(l) {
        return '<div class="layer-card"><div><strong>' + esc(l.layer) + '</strong> ' + badge(l.verdict) + '</div><div class="sub" style="font-size:11.5px;margin-top:3px;">' + esc(l.summary) + '</div></div>';
      }).join('');
      $('wsOpenCertLink').href = ws.latestAudit.certificateUrl;
      $('wsOpenCertLink').classList.remove('hidden');
      $('wsCertFrame').src = ws.latestAudit.certificateUrl;
      $('wsCertFrame').classList.remove('hidden');
    } else {
      $('wsAuditLayers').classList.add('hidden');
      $('wsOpenCertLink').classList.add('hidden');
      $('wsCertFrame').classList.add('hidden');
    }

    if (ws.truth.topSvgUrl || ws.truth.bottomSvgUrl) {
      $('wsPcbBox').classList.remove('hidden');
      $('wsPcbBox').innerHTML =
        (ws.truth.topSvgUrl ? '<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">正面实景图 (@tracespace/core · 已自动共享给阶段 ② 卷帘对比)</div><img src="' + esc(ws.truth.topSvgUrl) + '" alt="Top" /></div>' : '') +
        (ws.truth.bottomSvgUrl ? '<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">背面实景图 (@tracespace/core)</div><img src="' + esc(ws.truth.bottomSvgUrl) + '" alt="Bottom" /></div>' : '');
    } else {
      $('wsPcbBox').classList.add('hidden');
    }

    if (ws.truth.waveformSvgUrl) {
      $('wsWaveBox').classList.remove('hidden');
      $('wsWaveBox').innerHTML = '<div class="sub" style="margin-bottom:6px;">NGspice 物理仿真波形</div><img src="' + esc(ws.truth.waveformSvgUrl) + '" alt="Waveform" />';
    } else {
      $('wsWaveBox').classList.add('hidden');
    }

    var bom = ws.truth.bom || [];
    $('wsBomCountText').textContent = bom.length + ' 颗器件';
    $('wsBomRefCount').textContent = String(bom.length);
    if (!bom.length) {
      $('wsTruthBomBody').innerHTML = '<tr><td colspan="6" class="sub">尚未抽取该板 BOM。点击右上角「① 一键跑设计验证 + 抽真值」即可自动填充。</td></tr>';
    } else {
      $('wsTruthBomBody').innerHTML = bom.map(function(c) {
        return '<tr><td><code>' + esc(c.designator) + '</code></td>' +
          '<td><strong>' + esc(c.value) + '</strong></td>' +
          '<td>' + esc(c.footprint) + '</td>' +
          '<td><code>' + esc(c.lcscCode || '-') + '</code></td>' +
          '<td class="sub" style="font-size:12px;">' + esc((c.expectedMarkings || []).join(' / ') || '-') + '</td>' +
          '<td><button class="btn sm" data-lock-des="' + esc(c.designator) + '" data-lock-val="' + esc(c.value) + '" type="button">锁定防误改</button></td></tr>';
      }).join('');
      $('wsTruthBomBody').querySelectorAll('button[data-lock-des]').forEach(function(btn) {
        btn.addEventListener('click', async function() {
          var des = btn.getAttribute('data-lock-des');
          var val = btn.getAttribute('data-lock-val');
          var r = await fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/lock-component', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ designator: des, expectedValue: val, rationale: '在工作区真值 BOM 一键锁定关键器件规格' }),
          });
          var j = await r.json();
          if (r.ok && j.snapshot) {
            btn.textContent = '已锁定';
            btn.disabled = true;
            renderDecisions(j.snapshot);
          }
        });
      });
    }

    renderLcscTable($('wsLcscBox'), ws.latestLcsc ? ws.latestLcsc.rawTruth : null);

    // Stage 2: Photos & Reference overlay bound to THIS Workspace
    $('wsTipsText').textContent = ws.tips || '框选主控/PMIC 等局部 1:1 高清 ROI 切片后点击「按本板 BOM 逐件核销」，系统会自动注入上方真值 BOM 逐件比对。';
    var photoSel = $('wsPhotoSel');
    if (!ws.photos || !ws.photos.length) {
      photoSel.innerHTML = '<option value="">该板卡暂未上传单反照片 — 请点右侧「上传本板单反照片」或直接拖图进左侧</option>';
    } else {
      photoSel.innerHTML = ws.photos.map(function(p) {
        return '<option value="' + esc(p.photoId) + '">' + esc(p.filename) + ' [' + esc(p.side) + '] · ' + (p.bytes / 1024 / 1024).toFixed(2) + ' MB</option>';
      }).join('');
      loadWorkspacePhotoOnCanvas(ws.photos[0]);
    }

    var refSel = $('wsRefOverlaySel');
    var refOpts = ['<option value="">不叠加设计参考图</option>'];
    if (ws.truth.topSvgUrl) refOpts.push('<option value="' + esc(ws.truth.topSvgUrl) + '">本板正面设计图 (@tracespace)</option>');
    if (ws.truth.bottomSvgUrl) refOpts.push('<option value="' + esc(ws.truth.bottomSvgUrl) + '">本板背面设计图 (@tracespace)</option>');
    refSel.innerHTML = refOpts.join('');

    renderReconciliationTable(
      $('wsReconcileBox'),
      ws.latestVisionReconcile ? ws.latestVisionReconcile.reconciliation : null,
      ws.latestVisionReconcile ? ws.latestVisionReconcile.analysis.suspectedDefects : null,
    );

    // Stage 3: PR Diff baseline options
    $('wsRunDiffBtn').disabled = !ws.eprj3Path;
    if (ws.latestDiff) {
      $('wsDiffLinkBox').classList.remove('hidden');
      $('wsDiffLinkBox').innerHTML = badge(ws.latestDiff.gateVerdict) + ' ' + esc(ws.latestDiff.summary) + ' <a class="btn sm" href="' + esc(ws.latestDiff.diffHtmlUrl) + '" target="_blank" rel="noopener">新窗口打开 Diff</a>';
      $('wsDiffFrame').src = ws.latestDiff.diffHtmlUrl;
      $('wsDiffFrame').classList.remove('hidden');
    } else {
      $('wsDiffLinkBox').classList.add('hidden');
      $('wsDiffFrame').classList.add('hidden');
    }

    // Stage 4: Unified AI Fix Brief
    $('wsAgentFixPre').textContent = sc.agentFixPrompt || '';
  }

  async function selectWorkspace(id) {
    state.activeWsId = id;
    renderActiveWorkspace();
    var entry = getActiveEntry();
    if (entry && entry.workspace.kind === 'real_board_contract') {
      switchStage('reconcile');
    }
  }

  async function loadWorkspacePhotoOnCanvas(photoRef) {
    if (!photoRef || !state.visionCanvas) return;
    try {
      var dims = await state.visionCanvas.loadPhotoUrl(photoRef.url);
      $('wsVisionLog').textContent = '已加载本板高清原图：' + photoRef.filename + ' (' + dims.width + ' × ' + dims.height + ' px)。建议切换「框选 1:1 高清 ROI」后点击核销。\\n';
    } catch (err) {
      $('wsVisionLog').textContent = '图片加载失败：' + String(err);
    }
  }

  function renderDecisions(snap) {
    $('decPill').textContent = '决策锁: ' + (snap.activeDecisions ? snap.activeDecisions.length : 0);
    $('decHashPill').textContent = snap.ok ? ('SHA-256 完好 · ' + snap.totalRecords + ' 条') : ('异常: ' + (snap.error || ''));
    $('decHashPill').className = 'pill ' + (snap.ok ? 'ok' : 'err');
    var tb = $('decTableBody');
    if (!snap.activeDecisions || !snap.activeDecisions.length) {
      tb.innerHTML = '<tr><td colspan="4" class="sub">暂无生效锁定规则（可在阶段 ① BOM 表直接点「锁定防误改」）。</td></tr>';
      return;
    }
    tb.innerHTML = snap.activeDecisions.map(function(d) {
      return '<tr><td><code>' + esc(d.targetId) + '</code></td><td><code>' + esc(d.rule.kind) + '</code></td><td>' + esc(d.rationale) + '</td>' +
        '<td><button class="btn sm" data-sup="' + esc(d.id) + '" type="button">废止</button></td></tr>';
    }).join('');
    tb.querySelectorAll('button[data-sup]').forEach(function(btn) {
      btn.addEventListener('click', async function() {
        var r = await fetch('/api/decisions/supersede', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: btn.getAttribute('data-sup') }),
        });
        var j = await r.json();
        if (j.snapshot) renderDecisions(j.snapshot);
      });
    });
  }

  function renderAnalyticsCharts(ov) {
    if (typeof Chart === 'undefined') return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var ink = isDark ? '#B0BDB6' : '#4B5751';
    var grid = isDark ? '#28352F' : '#DCE2DD';
    var catCanvas = $('catChart');
    if (catCanvas && ov.categoryStats && ov.categoryStats.length) {
      if (state.charts.cat) state.charts.cat.destroy();
      state.charts.cat = new Chart(catCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: ov.categoryStats.map(function(c) { return c.category.split('_')[0]; }),
          datasets: [{ label: '基准题数', data: ov.categoryStats.map(function(c) { return c.count; }), backgroundColor: isDark ? '#22A074' : '#0F5C43', borderRadius: 5 }],
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { color: ink }, grid: { color: grid } }, y: { beginAtZero: true, ticks: { color: ink, stepSize: 2 }, grid: { color: grid } } } },
      });
    }
    var osCanvas = $('osChart');
    if (osCanvas && ov.crossOs && ov.crossOs.length) {
      if (state.charts.os) state.charts.os.destroy();
      state.charts.os = new Chart(osCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: ov.crossOs.map(function(r) { return r.os + ' (' + r.tasksVerified + '题)'; }),
          datasets: [
            { label: 'P50 时延 (s)', data: ov.crossOs.map(function(r) { return Number((r.latencyP50Ms / 1000).toFixed(2)); }), backgroundColor: isDark ? '#22A074' : '#0F5C43', borderRadius: 5 },
            { label: 'P95 时延 (s)', data: ov.crossOs.map(function(r) { return Number((r.latencyP95Ms / 1000).toFixed(2)); }), backgroundColor: isDark ? '#E59A3C' : '#B45309', borderRadius: 5 },
          ],
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: ink } } }, scales: { x: { ticks: { color: ink }, grid: { color: grid } }, y: { beginAtZero: true, ticks: { color: ink }, grid: { color: grid } } } },
      });
    }
  }

  async function refreshAll(preferredWsId) {
    // Load Workspaces + Vision vendors FIRST (<50ms) so left rail renders immediately without waiting for CLI probe
    var [wsRes, phRes] = await Promise.all([
      fetch('/api/workspaces'),
      fetch('/api/uploads/board-photos'),
    ]);
    var wsData = await wsRes.json();
    var phData = await phRes.json();
    state.workspaces = wsData.workspaces || [];
    state.visionVendors = phData.visionVendors || [];
    if (preferredWsId) state.activeWsId = preferredWsId;
    if (!state.activeWsId && state.workspaces.length) {
      var fourL = state.workspaces.find(function(x) { return x.workspace.name.toLowerCase().indexOf('4layer') >= 0; });
      state.activeWsId = fourL ? fourL.workspace.id : state.workspaces[0].workspace.id;
    }
    var vsel = $('wsVisionVendorSel');
    vsel.innerHTML = state.visionVendors.map(function(v) {
      return '<option value="' + esc(v.id) + '">' + esc(v.displayName) + ' · ' + esc(v.model) + (v.configured ? ' [就绪]' : ' [需 ' + esc(v.envKeyHint) + ']') + '</option>';
    }).join('');
    var readyV = state.visionVendors.find(function(v) { return v.configured && v.id !== 'ollama'; }) || state.visionVendors.find(function(v) { return v.configured; });
    if (readyV) vsel.value = readyV.id;
    renderActiveWorkspace();

    var [ovRes, ecoRes] = await Promise.all([
      fetch('/api/overview'),
      fetch('/api/ecosystem'),
    ]);
    var ov = await ovRes.json();
    var eco = await ecoRes.json();
    state.overview = ov;
    state.ecosystem = eco;

    $('verTag').textContent = 'v' + ov.version;
    $('cliPill').textContent = ov.cli.ok ? ('JLCEDA CLI ' + ov.cli.version) : '未检测到 JLCEDA CLI';
    $('cliPill').className = 'pill ' + (ov.cli.ok ? 'ok' : 'err');
    var hasSpice = Boolean(ov.ngspice && (ov.ngspice.available || ov.ngspice.ok));
    $('spicePill').textContent = hasSpice ? ('物理仿真: ' + (ov.ngspice.version || 'NGspice')) : '物理仿真: 纯 TS 标定回退';
    $('spicePill').className = 'pill ' + (hasSpice ? 'ok' : 'copper');
    $('taskPill').textContent = ov.tasks.length + ' 题 · ' + ov.projects.length + ' 板';

    // Diff baseline options
    var diffOpts = (ov.projects || []).map(function(p) {
      return '<option value="' + esc(p.eprj3Path) + '">' + esc(p.name) + ' · ' + esc(p.relPath) + '</option>';
    });
    (ov.uploadedProjects || []).forEach(function(u) {
      if (u.kind === 'eprj3' && u.eprj3Path) diffOpts.unshift('<option value="' + esc(u.eprj3Path) + '">[已上传] ' + esc(u.name) + '</option>');
    });
    $('wsDiffBaseSel').innerHTML = diffOpts.join('');

    // Ecosystem & Benchmark tab
    $('ecoMcpPre').textContent = eco.mcpConfigJson || '';
    $('ecoActionPre').textContent = eco.githubActionYaml || '';
    $('ecoByoPre').textContent = eco.byoAgentCommand || '';
    $('ecoCliPre').textContent = [eco.quickstartCommand, eco.auditCommand, eco.verifyBomCommand, eco.diffJudgeCommand].join('\\n');

    $('oracleTaskSel').innerHTML = ov.tasks.map(function(t) {
      return '<option value="' + esc(t.id) + '">[' + esc(t.difficulty) + '] ' + esc(t.id) + ' · ' + esc(t.title) + '</option>';
    }).join('');
    $('taskTableBody').innerHTML = ov.tasks.map(function(t) {
      var tags = [];
      if (t.hasPcb) tags.push('PCB');
      if (t.hasPhysicsSim) tags.push('NGspice');
      if (t.hasBomDerating) tags.push('降额');
      if (t.hasLcscTruth) tags.push('LCSC');
      return '<tr><td><code>' + esc(t.id) + '</code></td><td>' + esc(t.category) + '</td><td>' + esc(t.difficulty) + '</td><td>' + esc(t.fixtureName) + '</td><td>' + tags.map(function(x){ return '<span class="chip">' + x + '</span>'; }).join('') + '</td></tr>';
    }).join('');
    $('recentTableBody').innerHTML = (ov.recentRuns && ov.recentRuns.length)
      ? ov.recentRuns.map(function(r) { return '<tr><td><code>' + esc(r.name) + '</code></td><td>' + (r.kind === 'diff' ? 'PR Diff' : '五层体检') + '</td><td>' + esc(r.mtimeIso) + '</td><td><a class="btn sm" href="' + esc(r.relUrl) + '" target="_blank" rel="noopener">打开报告</a></td></tr>'; }).join('')
      : '<tr><td colspan="4" class="sub">暂无历史运行记录。</td></tr>';

    renderDecisions(ov.decisions);
    renderActiveWorkspace();
    renderAnalyticsCharts(ov);
  }

  // Handle universal drag-drop: .zip -> new Workspace, image -> attach photo directly to ACTIVE Workspace!
  async function handleDroppedFile(file, explicitSide) {
    if (!file) return;
    var name = file.name.toLowerCase();
    var st = $('universalUploadStatus');
    st.classList.remove('hidden');

    if (/\\.(jpg|jpeg|png|webp)$/.test(name)) {
      var active = getActiveEntry();
      if (!active) { st.textContent = '请先选择一个板卡工作区。'; return; }
      st.textContent = '正在挂载单反照片到「' + active.workspace.name + '」...';
      var fd = new FormData();
      fd.append('file', file);
      fd.append('side', explicitSide || $('wsPhotoSideSel').value || 'top');
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/photos', { method: 'POST', body: fd });
      var j = await res.json();
      if (!res.ok || !j.ok) { st.textContent = '上传失败：' + (j.error || res.status); return; }
      st.textContent = '已挂载到「' + active.workspace.name + '」，自动进入 ② 逐件核销。';
      await refreshAll(active.workspace.id);
      switchStage('reconcile');
      return;
    }

    if (name.endsWith('.zip')) {
      st.textContent = '正在解压并创建板卡工作区：' + file.name + ' ...';
      var zfd = new FormData();
      zfd.append('file', file);
      var zres = await fetch('/api/uploads/project', { method: 'POST', body: zfd });
      var zj = await zres.json();
      if (!zres.ok || !zj.ok) { st.textContent = '导入失败：' + (zj.error || zres.status); return; }
      var newWsId = 'ws-up-' + zj.upload.id;
      st.textContent = '已创建工作区：' + zj.upload.name + '，点击 ① 即可抽真值。';
      await refreshAll(newWsId);
      switchStage('design');
      return;
    }
    st.textContent = '请拖入 .zip（.eprj3/Gerber）或单反照片（.jpg/.png/.webp）。';
  }

  var dz = $('universalDropzone');
  ['dragenter', 'dragover'].forEach(function(ev) { dz.addEventListener(ev, function(e) { e.preventDefault(); dz.classList.add('dragover'); }); });
  ['dragleave', 'drop'].forEach(function(ev) { dz.addEventListener(ev, function(e) { e.preventDefault(); dz.classList.remove('dragover'); }); });
  dz.addEventListener('drop', function(e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleDroppedFile(f);
  });
  $('universalFileInput').addEventListener('change', function(e) {
    if (e.target.files && e.target.files[0]) handleDroppedFile(e.target.files[0]);
    e.target.value = '';
  });
  $('wsPhotoUploadInput').addEventListener('change', function(e) {
    if (e.target.files && e.target.files[0]) handleDroppedFile(e.target.files[0], $('wsPhotoSideSel').value);
    e.target.value = '';
  });

  // Create custom board / screen module contract workspace
  $('toggleNewWsBtn').addEventListener('click', function() { $('newWsForm').classList.toggle('hidden'); });
  $('createWsBtn').addEventListener('click', async function() {
    var name = $('newWsName').value.trim();
    if (!name) return;
    var lines = $('newWsBom').value.split(/\\r?\\n/).map(function(l) { return l.trim(); }).filter(Boolean);
    var expectedBom = lines.map(function(l, idx) {
      var parts = l.split(/[,，]/).map(function(x) { return x.trim(); });
      return { designator: parts[0] || ('U' + (idx + 1)), value: parts[1] || parts[0], footprint: parts[2] || '-' };
    });
    var r = await fetch('/api/workspaces', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name, subtitle: $('newWsSub').value.trim(), expectedBom: expectedBom }),
    });
    var j = await r.json();
    if (r.ok && j.workspace) {
      $('newWsForm').classList.add('hidden');
      $('newWsName').value = ''; $('newWsSub').value = ''; $('newWsBom').value = '';
      await refreshAll(j.workspace.id);
      switchStage('reconcile');
    }
  });

  // Stage 1: Unified Design Verification + Truth Extraction
  $('wsRunDesignBtn').addEventListener('click', async function() {
    var active = getActiveEntry();
    if (!active || !active.workspace.eprj3Path) return;
    var btn = $('wsRunDesignBtn');
    btn.disabled = true;
    switchStage('design');
    $('wsDesignLog').textContent = '正在运行全套工程验证并抽取板级真值...\\n';
    try {
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/verify-design', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          includePcb: $('wsIncludePcbChk').checked,
          verifyLcsc: $('wsVerifyLcscChk').checked,
          runDecisionCheck: $('wsDecisionChk').checked,
        }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('wsDesignLog'), async function() {
        btn.disabled = false;
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsDesignLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  // Stage 2: DSLR Optical Canvas + BOM Reconciliation
  state.visionCanvas = window.createEdaVisionCanvas($('visionCanvas'), {
    onHud: function(info) {
      $('visionHudLeft').textContent = info.hasImage
        ? (info.imgW + ' × ' + info.imgH + ' px · 缩放 ' + Math.round(info.scale * 100) + '% · 工具: ' + info.tool)
        : '等待上传本板单反照片';
      $('visionHudRight').textContent = info.roiRect
        ? ('ROI 1:1 切片: ' + Math.round(info.roiRect.w) + ' × ' + Math.round(info.roiRect.h) + ' px')
        : (info.cornersCount ? ('板角标定: ' + info.cornersCount + '/4') : '未框选 ROI（将核销整图）');
    },
    onRoiChange: function(crop) {
      state.activeRoiCrop = crop;
      var box = $('roiPreviewBox');
      if (!crop) { box.classList.add('hidden'); return; }
      box.classList.remove('hidden');
      $('roiPreviewImg').src = crop.dataUrl;
      $('roiPreviewMeta').textContent = '原图 1:1 区域 ' + crop.srcW + ' × ' + crop.srcH + ' px -> 送检 ' + crop.outW + ' × ' + crop.outH + ' px';
    },
  });
  function setCanvasTool(t) {
    state.visionCanvas.setTool(t);
    ['toolPanBtn', 'toolRoiBtn', 'toolCornerBtn'].forEach(function(id) { $(id).classList.remove('active-tool'); });
    var m = { pan: 'toolPanBtn', roi: 'toolRoiBtn', corners: 'toolCornerBtn' };
    if (m[t]) $(m[t]).classList.add('active-tool');
  }
  $('toolPanBtn').addEventListener('click', function() { setCanvasTool('pan'); });
  $('toolRoiBtn').addEventListener('click', function() { setCanvasTool('roi'); });
  $('toolCornerBtn').addEventListener('click', function() { setCanvasTool('corners'); });
  $('toolFitBtn').addEventListener('click', function() { state.visionCanvas.fitToView(); });
  $('tool1to1Btn').addEventListener('click', function() { state.visionCanvas.zoomOneToOne(); });
  $('toolClearRoiBtn').addEventListener('click', function() { state.visionCanvas.clearRoi(); });
  $('wsPhotoSel').addEventListener('change', function() {
    var active = getActiveEntry();
    if (!active) return;
    var p = (active.workspace.photos || []).find(function(x) { return x.photoId === $('wsPhotoSel').value; });
    if (p) loadWorkspacePhotoOnCanvas(p);
  });
  $('wsRefOverlaySel').addEventListener('change', function() { state.visionCanvas.loadReferenceUrl($('wsRefOverlaySel').value); });
  $('wsOverlayModeSel').addEventListener('change', function() { state.visionCanvas.setOverlay($('wsOverlayModeSel').value, Number($('wsOverlayRange').value) / 100); });
  $('wsOverlayRange').addEventListener('input', function() { state.visionCanvas.setOverlay($('wsOverlayModeSel').value, Number($('wsOverlayRange').value) / 100); });

  $('wsReconcileBtn').addEventListener('click', async function() {
    var active = getActiveEntry();
    var photoId = $('wsPhotoSel').value;
    if (!active || !photoId) { $('wsVisionLog').textContent = '请先为当前工作区上传一张单反实板照片。\\n'; return; }
    var btn = $('wsReconcileBtn');
    btn.disabled = true;
    $('wsVisionLog').textContent = '正在注入本工作区真值 BOM 并执行实板核销...\\n';
    try {
      var refDataUrl = $('wsRefOverlaySel').value ? state.visionCanvas.exportReferenceDataUrl() : undefined;
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/reconcile-photo', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          photoId: photoId,
          vendorId: $('wsVisionVendorSel').value,
          regionLabel: state.activeRoiCrop ? ('ROI ' + state.activeRoiCrop.srcW + 'x' + state.activeRoiCrop.srcH + 'px') : '整板视角',
          lookupLcsc: $('wsVisionLcscChk').checked,
          roiDataUrl: state.activeRoiCrop ? state.activeRoiCrop.dataUrl : undefined,
          referenceDataUrl: refDataUrl || undefined,
        }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('wsVisionLog'), async function(payload) {
        btn.disabled = false;
        var roiNorm = state.activeRoiCrop ? state.activeRoiCrop.normBox : [0, 0, 1, 1];
        function mapBox(b) {
          if (!b || b.length !== 4) return null;
          return [roiNorm[0] + b[0] * (roiNorm[2] - roiNorm[0]), roiNorm[1] + b[1] * (roiNorm[3] - roiNorm[1]), roiNorm[0] + b[2] * (roiNorm[2] - roiNorm[0]), roiNorm[1] + b[3] * (roiNorm[3] - roiNorm[1])];
        }
        var overlays = [];
        ((payload.reconciliation && payload.reconciliation.items) || []).forEach(function(it) {
          var mb = mapBox(it.bboxNorm);
          if (mb) overlays.push({ kind: it.status === 'MISMATCH' ? 'defect' : 'comp', label: it.designator + ':' + (it.observedMarking || ''), bboxNorm: mb });
        });
        state.visionCanvas.setDetections(overlays);
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsVisionLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  $('wsAutoTileScanBtn').addEventListener('click', async function() {
    var active = getActiveEntry();
    var photoId = $('wsPhotoSel').value;
    var dims = state.visionCanvas ? state.visionCanvas.getImageSize() : { width: 0, height: 0 };
    if (!active || !photoId || !dims.width) {
      $('wsVisionLog').textContent = '请先为当前工作区上传并加载单反实板原图。\\n';
      return;
    }
    var btn = $('wsAutoTileScanBtn');
    btn.disabled = true;
    $('wsVisionLog').textContent = '正在为 ' + dims.width + ' × ' + dims.height + ' px 原图规划重叠高清分块网格...\\n';
    try {
      var targetPx = Math.max(800, Math.round(Math.max(dims.width, dims.height) / 2.2));
      var planRes = await fetch('/api/vision/plan-tiles', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ width: dims.width, height: dims.height, targetTilePx: targetPx, overlapRatio: 0.18, maxTiles: 6 }),
      });
      var plan = await planRes.json();
      if (!planRes.ok || !plan.tiles) throw new Error(plan.error || '分块规划失败');
      state.visionCanvas.setTileGrid(plan.tiles);
      $('wsVisionLog').textContent += '已生成 ' + plan.tiles.length + ' 块重叠 1:1 高清切片，正在本地无损裁剪并推送后端逐块识别合并...\\n';
      var crops = state.visionCanvas.extractAllTileCrops(plan.tiles, 1280);
      var scanRes = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/reconcile-tiles', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          photoId: photoId,
          vendorId: $('wsVisionVendorSel').value,
          lookupLcsc: $('wsVisionLcscChk').checked,
          tiles: crops,
        }),
      });
      var j = await scanRes.json();
      if (!scanRes.ok) throw new Error(j.error || ('HTTP ' + scanRes.status));
      streamJob(j.jobId, $('wsVisionLog'), async function(payload) {
        btn.disabled = false;
        var overlays = [];
        ((payload.reconciliation && payload.reconciliation.items) || []).forEach(function(it) {
          if (it.bboxNorm && it.bboxNorm.length === 4) {
            overlays.push({ kind: it.status === 'MISMATCH' ? 'defect' : 'comp', label: it.designator + ':' + (it.observedMarking || ''), bboxNorm: it.bboxNorm });
          }
        });
        state.visionCanvas.setDetections(overlays);
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsVisionLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  // Stage 3: Workspace PR Diff & Decision Ledger
  $('wsRunDiffBtn').addEventListener('click', async function() {
    var active = getActiveEntry();
    if (!active || !active.workspace.eprj3Path) return;
    var btn = $('wsRunDiffBtn');
    btn.disabled = true;
    $('wsDiffLog').textContent = '正在执行当前工作区改版 PR Diff...\\n';
    try {
      var imm = $('wsDiffImmInput').value.split(',').map(function(s) { return s.trim(); }).filter(Boolean);
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/diff', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ compareAgainstPath: $('wsDiffBaseSel').value, includePcb: $('wsDiffPcbChk').checked, immutableDesignators: imm }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('wsDiffLog'), async function() {
        btn.disabled = false;
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsDiffLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  $('addDecBtn').addEventListener('click', async function() {
    var r = await fetch('/api/decisions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetId: $('decTarget').value.trim(),
        ruleKind: $('decRuleKind').value,
        key: 'Value',
        pattern: $('decPattern').value.trim() || undefined,
        rationale: $('decRationale').value.trim() || '工作区锁定关键硬件决策',
        sourceQuote: $('decQuote').value.trim() || 'Human locked rule in EDA-Bench Studio',
      }),
    });
    var j = await r.json();
    if (r.ok && j.snapshot) renderDecisions(j.snapshot);
  });

  // Stage 4 + Mode 2 copy buttons & Oracle
  $('wsCopyFixBtn').addEventListener('click', function() { copyText($('wsAgentFixPre').textContent, $('wsCopyFixBtn')); });
  bindCopy('copyAgentFixBtn', 'wsAgentFixPre');
  bindCopy('copyMcpBtn', 'ecoMcpPre');
  bindCopy('copyActionBtn', 'ecoActionPre');
  bindCopy('copyByoBtn', 'ecoByoPre');
  bindCopy('copyCliBtn', 'ecoCliPre');

  $('runOracleBtn').addEventListener('click', async function() {
    var btn = $('runOracleBtn');
    btn.disabled = true;
    $('oracleLog').textContent = '正在执行黄金解 + 故障注入双重真机验证...\\n';
    try {
      var res = await fetch('/api/verify-oracle', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ taskId: $('oracleTaskSel').value }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('oracleLog'), function(p) {
        btn.disabled = false;
        $('oracleLog').textContent += 'Oracle=' + (p.oracleOk ? 'PASS' : 'FAIL') + ' | 黄金解=' + p.goldenVerdict + ' (' + p.goldenScore + '/100) | 故障态=' + p.faultedVerdict + '\\n';
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('oracleLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  refreshAll().catch(function(err) {
    $('wsDesignLog').textContent = '初始化加载失败：' + String(err);
  });
})();
`;
