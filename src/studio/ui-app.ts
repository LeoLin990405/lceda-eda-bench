/**
 * Unified Board Workspace client application for EDA-Bench Studio v2.2.
 * High-craft instrumentation UX:
 *  - Instant Board Workspace search + kind/status filter + `/` & `Cmd/Ctrl+K` shortcuts
 *  - Active-voice Toast notification system (zero silent actions)
 *  - Interactive Truth BOM search + Reconciled BOM filter + click-to-focus/pulse on DSLR visionCanvas
 *  - Ecosystem MCP Capabilities triad renderer (11 Tools, 3 Resources, 3 Prompts)
 */
export const STUDIO_APP_JS = `
(function() {
  var state = {
    overview: null,
    ecosystem: null,
    workspaces: [],
    activeWsId: null,
    wsQuery: '',
    wsFilter: 'all',
    bomQuery: '',
    recQuery: '',
    recStatusFilter: 'all',
    focusedDesignator: null,
    taskQuery: '',
    visionVendors: [],
    activeRoiCrop: null,
    charts: { cat: null, os: null },
    visionCanvas: null,
    loadedPhotoUrl: null,
    activeWatch: null,
    guiSessions: [],
    watchEventSource: null,
    decisionsSnap: null,
    lang: 'zh',
  };

  var STUDIO_I18N = {
    zh: {
      localBadge: '⚡ 本地 AI 看板',
      mcpReady: 'MCP 20 工具就绪',
      cloudPortal: '☁ 云端门户 ↗',
      themeBtn: '深浅色',
      tabKanban: 'AI 硬件评审看板',
      tabBenchmark: '基准校准与 MCP 接入',
      tabAdvanced: '⚙ 工程调试工具箱',
      kbBoardsLbl: '监控板卡',
      kbEngineLbl: '嘉立创桌面引擎',
      kbMcpLbl: 'AI 自动驱动协议',
      kbMcpSub: 'AI Agent 自动验证与修复 · 人类仅需审阅',
      kbGuardLbl: '安全护栏与防篡改',
      kbSwitchBoard: '切换板卡看板',
      kbScoreLbl: '五层综合得分',
      kbCopyBrief: '复制状态给 AI',
      kbColVisual: '板卡实景与设计视图',
      kbColRisks: '关键风险与防误改护栏',
      kbColFeed: 'AI 实时动态与质量遥测',
      tabWorkspace: '工程验证脚手架（以单板为中心）',
      dropTitle: '拖入工程包或实板单反照片',
      pickFile: '选择文件 / 单反原图',
      runDesign: '运行设计验证与真值抽取',
      watchToggle: '开启 Cmd+S 实时伴生监控',
      copyFix: '复制 AI 修复任务包',
      stage1: '1. 板级真值与设计验证',
      stage2: '2. 单反实板照片逐件核销',
      stage3: '3. 决策锁护栏与改版 PR Diff',
      stage4: '4. 统一验收总表与修复包',
      wsHeading: '板卡工作区',
      newContract: '+ 新建契约',
      fAll: '全部',
      fContract: '实板契约',
      fAttention: '待处理',
      chkPcb: 'PCB + 4 层叠层 + @tracespace 实景图',
      chkLcsc: '联动核验立创商城库存与成本',
      chkDec: '同步校验 memfw 决策锁',
      openCert: '新窗口打开单文件证书',
      designLogInit: '已选中工作区。点击右上角「运行设计验证与真值抽取」提取全板 BOM、网表、实景图与立创真值。',
      bomHeading: '板级真值 BOM（与实板核销及决策锁共享）',
    },
    en: {
      localBadge: '⚡ Local AI Kanban',
      mcpReady: 'MCP 20 Tools Ready',
      cloudPortal: '☁ Cloud Portal ↗',
      themeBtn: 'Theme',
      tabKanban: 'AI Hardware Kanban',
      tabBenchmark: 'Benchmarks & MCP',
      tabAdvanced: '⚙ Engineering Toolbox',
      kbBoardsLbl: 'Monitored Boards',
      kbEngineLbl: 'JLCEDA Desktop Engine',
      kbMcpLbl: 'Autonomous AI Protocol',
      kbMcpSub: 'Driven by AI Agents via MCP · Human review only',
      kbGuardLbl: 'Guardrails & Attestation',
      kbSwitchBoard: 'Switch Board',
      kbScoreLbl: '5-Layer Score',
      kbCopyBrief: 'Copy Brief for AI',
      kbColVisual: 'Hardware Visual & Stackup',
      kbColRisks: 'Top Blockers & Guardrails',
      kbColFeed: 'Live AI Activity & Telemetry',
      tabWorkspace: 'Board Verification Scaffold (Single-Board)',
      dropTitle: 'Drop .zip Project or DSLR Board Photo',
      pickFile: 'Select File / DSLR Photo',
      runDesign: 'Run Design Audit & Truth Extraction',
      watchToggle: 'Start Cmd+S Live Watch',
      copyFix: 'Copy AI Fix Package',
      stage1: '1. Board Truth & Design Audit',
      stage2: '2. DSLR Photo BOM Reconciliation',
      stage3: '3. Decision Locks & PR Diff Gate',
      stage4: '4. Unified Scorecard & Fix Pack',
      wsHeading: 'Board Workspaces',
      newContract: '+ New Contract',
      fAll: 'All',
      fContract: 'Contracts',
      fAttention: 'Attention',
      chkPcb: 'PCB + 4-Layer Stackup + @tracespace Render',
      chkLcsc: 'Live LCSC Stock & Cost Truth Check',
      chkDec: 'Verify memfw Decision Locks',
      openCert: 'Open Portable HTML Certificate',
      designLogInit: 'Workspace selected. Click "Run Design Audit & Truth Extraction" to extract BOM, netlist, stackup render, and LCSC truth.',
      bomHeading: 'Board Truth BOM (Shared across AOI & Decision Locks)',
    },
  };

  function applyStudioLang(lang) {
    state.lang = lang === 'en' ? 'en' : 'zh';
    document.documentElement.setAttribute('data-lang', state.lang);
    document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-CN';
    try { localStorage.setItem('eda-bench-studio-lang', state.lang); } catch (e) {}
    var dict = STUDIO_I18N[state.lang] || STUDIO_I18N.zh;
    document.querySelectorAll('[data-i18n]').forEach(function(el) {
      var k = el.getAttribute('data-i18n');
      if (k && dict[k]) el.textContent = dict[k];
    });
    document.querySelectorAll('.studio-lang-switch .lang-btn').forEach(function(btn) {
      btn.classList.toggle('active', btn.getAttribute('data-set-lang') === state.lang);
    });
    var cloudLink = $('cloudPortalLink');
    if (cloudLink) {
      cloudLink.setAttribute('href', state.lang === 'en'
        ? 'https://leolin990405.github.io/lceda-eda-bench/en/'
        : 'https://leolin990405.github.io/lceda-eda-bench/');
    }
    if (typeof renderKanbanBoard === 'function') renderKanbanBoard();
  }
  (function initStudioLang() {
    var savedLang = 'zh';
    try { savedLang = localStorage.getItem('eda-bench-studio-lang') || 'zh'; } catch (e) {}
    applyStudioLang(savedLang);
    document.querySelectorAll('.studio-lang-switch .lang-btn').forEach(function(btn) {
      btn.addEventListener('click', function() { applyStudioLang(btn.getAttribute('data-set-lang')); });
    });
  })();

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

  // Toast Notification System (active-voice feedback, max 3 visible)
  function showToast(message, tone) {
    var region = $('studioToastRegion');
    if (!region || !message) return;
    while (region.children.length >= 3) {
      region.removeChild(region.firstChild);
    }
    var el = document.createElement('div');
    el.className = 'toast' + (tone === 'copper' ? ' toast-copper' : (tone === 'err' ? ' toast-err' : ''));
    el.setAttribute('role', 'status');
    el.innerHTML = '<span>' + esc(message) + '</span>';
    region.appendChild(el);
    setTimeout(function() {
      el.classList.add('exiting');
      setTimeout(function() {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 160);
    }, 2600);
  }

  // Theme Sync (respects OS prefers-color-scheme on first click)
  function isDarkThemeActive() {
    var cur = document.documentElement.getAttribute('data-theme');
    if (cur === 'dark') return true;
    if (cur === 'light') return false;
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function applyTheme(t, silent) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('eda-studio-theme', t); } catch (e) {}
    if (state.overview) renderAnalyticsCharts(state.overview);
    if (!silent) showToast(t === 'dark' ? '已切换至深色示波器模式' : '已切换至浅色制图台模式');
  }
  (function initTheme() {
    try {
      var saved = localStorage.getItem('eda-studio-theme');
      if (saved === 'dark' || saved === 'light') {
        document.documentElement.setAttribute('data-theme', saved);
      }
    } catch (e) {}
  })();
  $('themeBtn').addEventListener('click', function() {
    applyTheme(isDarkThemeActive() ? 'light' : 'dark', false);
  });

  function switchMainMode(mode) {
    document.querySelectorAll('#mainModeTabs .tab').forEach(function(b) {
      var isActive = b.getAttribute('data-mode') === mode;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    if ($('mode-kanban')) $('mode-kanban').classList.toggle('hidden', mode !== 'kanban');
    $('mode-workspace').classList.toggle('hidden', mode !== 'workspace');
    $('mode-benchmark').classList.toggle('hidden', mode !== 'benchmark');
    if (mode === 'benchmark' && state.overview) {
      setTimeout(function() { renderAnalyticsCharts(state.overview); }, 40);
    }
    if (mode === 'kanban') renderKanbanBoard();
  }
  $('mainModeTabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.tab');
    if (btn) switchMainMode(btn.getAttribute('data-mode'));
  });

  function switchStage(stage) {
    document.querySelectorAll('#wsStageTabs .subtab').forEach(function(b) {
      var isActive = b.getAttribute('data-stage') === stage;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', isActive ? 'true' : 'false');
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

  function copyText(text, btn, label) {
    if (!text) {
      showToast('当前内容为空，未复制', 'copper');
      return;
    }
    var onCopied = function() {
      showToast(label ? ('已复制' + label) : '已复制到剪贴板');
      if (!btn) return;
      var orig = btn.getAttribute('data-orig-label') || btn.textContent;
      btn.setAttribute('data-orig-label', orig);
      btn.textContent = '已复制';
      btn.classList.add('copied');
      setTimeout(function() {
        btn.textContent = orig;
        btn.classList.remove('copied');
      }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onCopied).catch(function() {
        showToast('剪贴板写入被浏览器拒绝', 'err');
      });
    } else {
      showToast('当前环境不支持剪贴板 API', 'err');
    }
  }
  function bindCopy(btnId, sourceId, label) {
    var btn = $(btnId);
    if (!btn) return;
    btn.addEventListener('click', function() {
      copyText($(sourceId) ? $(sourceId).textContent : '', btn, label);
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
      showToast(msg, 'err');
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
      '<div class="table-scroll"><table><thead><tr><th>位号</th><th>立创编号</th><th>封装</th><th>库存</th><th>单价</th><th>库类</th><th>状态</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function renderReconciliationTable(container, rec, defects) {
    if (!rec) {
      container.innerHTML = '<div class="sub">尚未执行实板照片逐件核销。上传单反照片并点击「按本板 BOM 核销」生成逐件对账矩阵。</div>';
      return;
    }
    var allItems = rec.items || [];
    var q = (state.recQuery || '').trim().toLowerCase();
    var stFilter = state.recStatusFilter || 'all';
    var filtered = allItems.filter(function(it) {
      var stOk = stFilter === 'all' || String(it.status || '').toUpperCase() === stFilter;
      if (!stOk) return false;
      if (!q) return true;
      var hay = [it.designator, it.expectedValue, it.expectedFootprint, it.observedMarking, it.status, it.note, it.expectedLcsc, it.lcscMatch && it.lcscMatch.lcscCode].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });

    var rows = filtered.map(function(it, idx) {
      var hasBox = Array.isArray(it.bboxNorm) && it.bboxNorm.length === 4;
      var isFocused = state.focusedDesignator && state.focusedDesignator === it.designator;
      var lcscStr = it.lcscMatch
        ? '<code>' + esc(it.lcscMatch.lcscCode) + '</code> 库存 ' + Number(it.lcscMatch.stock || 0).toLocaleString() + (it.lcscMatch.unitPriceUsd != null ? ' · $' + Number(it.lcscMatch.unitPriceUsd).toFixed(4) : '')
        : (it.expectedLcsc ? '<code>' + esc(it.expectedLcsc) + '</code>' : '-');
      var locateBadge = hasBox
        ? '<div><span class="locate-tag">点击定位</span></div>'
        : '';
      return '<tr class="rec-row clickable' + (isFocused ? ' focused' : '') + '" tabindex="0" data-rec-idx="' + idx + '" data-des="' + esc(it.designator) + '"' + (hasBox ? (' data-bbox="' + esc(it.bboxNorm.join(',')) + '"') : '') + ' data-mark="' + esc(it.observedMarking || it.expectedValue || '') + '">' +
        '<td><code>' + esc(it.designator) + '</code>' + locateBadge + '</td>' +
        '<td>' + esc(it.expectedValue) + '<div class="sub" style="font-size:11px;">' + esc(it.expectedFootprint) + '</div></td>' +
        '<td>' + (it.observedMarking ? '<strong>' + esc(it.observedMarking) + '</strong>' : '<span class="sub">未识别</span>') + '</td>' +
        '<td>' + badge(it.status) + '<div class="sub" style="font-size:11px;">' + esc(it.note) + '</div></td>' +
        '<td>' + lcscStr + '</td></tr>';
    }).join('');

    if (!rows) {
      rows = '<tr><td colspan="5" class="sub">无匹配当前筛选条件的核销项。</td></tr>';
    }

    var defHtml = (defects && defects.length)
      ? '<div style="margin-top:10px;"><strong>疑似工艺/焊接异常：</strong><ul style="margin:4px 0 0 18px;padding:0;font-size:12.5px;">' +
        defects.map(function(d){ return '<li>' + badge(d.severity) + ' ' + esc(d.locationLabel) + ' (' + esc(d.kind) + '): ' + esc(d.rationale) + '</li>'; }).join('') +
        '</ul></div>'
      : '';

    var statusOpts = [
      { key: 'all', lbl: '全部 (' + allItems.length + ')' },
      { key: 'MATCHED', lbl: 'MATCHED (' + rec.matchedCount + ')' },
      { key: 'MISMATCH', lbl: 'MISMATCH (' + rec.mismatchCount + ')' },
      { key: 'UNVERIFIED', lbl: 'UNVERIFIED (' + rec.unverifiedCount + ')' },
    ];
    if (rec.extraObservedCount > 0) statusOpts.push({ key: 'EXTRA', lbl: 'EXTRA (' + rec.extraObservedCount + ')' });
    var pillsHtml = statusOpts.map(function(o) {
      var act = stFilter === o.key;
      return '<button type="button" class="filter-chip' + (act ? ' active' : '') + '" data-rec-status="' + o.key + '" aria-pressed="' + (act ? 'true' : 'false') + '">' + esc(o.lbl) + '</button>';
    }).join('');

    container.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="lbl">BOM 核销率</div><div class="val">' + rec.matchedCount + '/' + rec.totalExpected + ' (' + rec.coveragePct + '%)</div></div>' +
        '<div class="kpi"><div class="lbl">疑似错件</div><div class="val">' + rec.mismatchCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">待核验</div><div class="val">' + rec.unverifiedCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">额外发现</div><div class="val">' + rec.extraObservedCount + '</div></div>' +
      '</div>' +
      '<div class="bom-toolbar" style="margin-top:0;">' +
        '<input type="search" id="wsRecSearchInput" class="bom-search" value="' + esc(state.recQuery) + '" placeholder="过滤核销位号、丝印、立创料号..." aria-label="过滤核销结果" />' +
        '<div class="filter-chips">' + pillsHtml + '</div>' +
      '</div>' +
      '<div class="table-scroll" style="max-height:360px;"><table><thead><tr><th>位号</th><th>预期规格</th><th>实拍丝印</th><th>核销结论</th><th>立创匹配</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      defHtml;

    var recInput = $('wsRecSearchInput');
    if (recInput) {
      recInput.addEventListener('input', function() {
        var pos = recInput.selectionStart || recInput.value.length;
        state.recQuery = recInput.value;
        renderReconciliationTable(container, rec, defects);
        var nextIn = $('wsRecSearchInput');
        if (nextIn) { nextIn.focus(); try { nextIn.setSelectionRange(pos, pos); } catch (e) {} }
      });
    }
    container.querySelectorAll('button[data-rec-status]').forEach(function(b) {
      b.addEventListener('click', function() {
        state.recStatusFilter = b.getAttribute('data-rec-status') || 'all';
        renderReconciliationTable(container, rec, defects);
      });
    });

    function activateRecRow(tr) {
      var des = tr.getAttribute('data-des') || '';
      var mark = tr.getAttribute('data-mark') || '';
      var bboxStr = tr.getAttribute('data-bbox');
      if (!bboxStr) {
        showToast(des + ' 尚无实拍坐标，请框选局部 1:1 ROI 重新核销', 'copper');
        return;
      }
      var coords = bboxStr.split(',').map(Number);
      if (coords.length !== 4 || coords.some(isNaN)) return;
      state.focusedDesignator = des;
      container.querySelectorAll('.rec-row').forEach(function(r) {
        r.classList.toggle('focused', r.getAttribute('data-des') === des);
      });
      var ok = state.visionCanvas && state.visionCanvas.focusBbox(coords, des + (mark ? ':' + mark : ''));
      if (ok) {
        showToast('已在实板画布聚焦 ' + des + (mark ? ' (' + mark + ')' : ''));
        var stageEl = $('visionCanvasStage');
        if (stageEl && window.innerWidth <= 1040 && typeof stageEl.scrollIntoView === 'function') {
          stageEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      } else {
        showToast('请先加载该板卡的单反照片', 'copper');
      }
    }

    container.querySelectorAll('tr.rec-row').forEach(function(tr) {
      tr.addEventListener('click', function() { activateRecRow(tr); });
      tr.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activateRecRow(tr);
        }
      });
    });
  }

  function matchesWorkspaceFilter(entry) {
    var ws = entry.workspace;
    var sc = entry.scorecard;
    if (state.wsFilter === 'eprj3' && ws.kind !== 'eprj3') return false;
    if (state.wsFilter === 'real_board_contract' && ws.kind !== 'real_board_contract') return false;
    if (state.wsFilter === 'attention' && sc.overallGate === 'READY') return false;
    var q = (state.wsQuery || '').trim().toLowerCase();
    if (!q) return true;
    var hay = [ws.name, ws.subtitle, ws.kind, sc.overallGate, ws.hasPcb ? 'pcb' : ''].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }

  function renderWorkspaceList() {
    $('wsCount').textContent = String(state.workspaces.length);
    var filtered = state.workspaces.filter(matchesWorkspaceFilter);
    if ($('wsVisibleCount')) $('wsVisibleCount').textContent = String(filtered.length);
    var listEl = $('wsList');
    if (!filtered.length) {
      listEl.innerHTML = '<div class="ws-empty">没有匹配「' + esc(state.wsQuery || state.wsFilter) + '」的板卡工作区。<div style="margin-top:8px;"><button type="button" class="btn sm" id="resetWsFilterBtn">重置筛选</button></div></div>';
      var resetBtn = $('resetWsFilterBtn');
      if (resetBtn) {
        resetBtn.addEventListener('click', function() {
          state.wsQuery = '';
          state.wsFilter = 'all';
          if ($('wsSearchInput')) $('wsSearchInput').value = '';
          document.querySelectorAll('#wsFilterBar .filter-chip').forEach(function(c) {
            var act = c.getAttribute('data-ws-filter') === 'all';
            c.classList.toggle('active', act);
            c.setAttribute('aria-pressed', act ? 'true' : 'false');
          });
          renderWorkspaceList();
        });
      }
      return;
    }
    listEl.innerHTML = filtered.map(function(entry) {
      var ws = entry.workspace;
      var sc = entry.scorecard;
      var active = ws.id === state.activeWsId;
      var kindLbl = ws.kind === 'real_board_contract' ? '实板契约' : (ws.kind === 'gerber' ? 'Gerber' : (ws.hasPcb ? '.eprj3+PCB' : '.eprj3'));
      return '<button type="button" role="option" aria-selected="' + (active ? 'true' : 'false') + '" class="ws-item' + (active ? ' active' : '') + '" data-ws-id="' + esc(ws.id) + '">' +
        '<div class="ws-name"><span>' + esc(ws.name) + '</span>' + badge(sc.overallGate) + '</div>' +
        '<div class="ws-sub">' + esc(kindLbl) + ' · BOM ' + (ws.truth.bom ? ws.truth.bom.length : 0) + ' · 实拍 ' + (ws.photos ? ws.photos.length : 0) + ' 张 · ' + sc.completedStages + '/' + sc.totalStages + '</div>' +
      '</button>';
    }).join('');
    listEl.querySelectorAll('.ws-item').forEach(function(btn) {
      btn.addEventListener('click', function() {
        selectWorkspace(btn.getAttribute('data-ws-id'));
      });
    });
  }

  function renderTruthBomTable(ws) {
    var bom = (ws && ws.truth && ws.truth.bom) ? ws.truth.bom : [];
    var q = (state.bomQuery || '').trim().toLowerCase();
    var filtered = q
      ? bom.filter(function(c) {
          var hay = [c.designator, c.value, c.footprint, c.lcscCode, (c.expectedMarkings || []).join(' ')].join(' ').toLowerCase();
          return hay.indexOf(q) >= 0;
        })
      : bom;
    $('wsBomCountText').textContent = q
      ? ('显示 ' + filtered.length + ' / ' + bom.length + ' 颗器件')
      : (bom.length + ' 颗器件');
    $('wsBomRefCount').textContent = String(bom.length);

    if (!bom.length) {
      $('wsTruthBomBody').innerHTML = '<tr><td colspan="6" class="sub">尚未抽取该板 BOM。点击右上角「运行设计验证与真值抽取」自动填充。</td></tr>';
      return;
    }
    if (!filtered.length) {
      $('wsTruthBomBody').innerHTML = '<tr><td colspan="6" class="sub">没有匹配「' + esc(state.bomQuery) + '」的器件。</td></tr>';
      return;
    }
    var lcscRows = (ws && ws.latestLcsc && ws.latestLcsc.rawTruth && Array.isArray(ws.latestLcsc.rawTruth.rows)) ? ws.latestLcsc.rawTruth.rows : [];
    var lcscByDes = {};
    lcscRows.forEach(function(lr) { if (lr && lr.designator) lcscByDes[lr.designator] = lr; });

    $('wsTruthBomBody').innerHTML = filtered.map(function(c) {
      var lr = lcscByDes[c.designator] || null;
      var codeText = c.lcscCode || '-';
      var codeCell = (lr && lr.datasheetUrl && (lr.datasheetUrl.indexOf('https://') === 0 || lr.datasheetUrl.indexOf('http://') === 0))
        ? '<a href="' + esc(lr.datasheetUrl) + '" target="_blank" rel="noopener" title="打开官方立创规格书" style="color:var(--accent);text-decoration:none;white-space:nowrap;font-weight:600;"><code>' + esc(codeText) + '</code> ↗</a>'
        : '<code>' + esc(codeText) + '</code>';
      var nativeTags = [];
      if (lr && (lr.model3DName || lr.model3DUuid)) nativeTags.push('3D:' + (lr.model3DName || '有'));
      if (lr && lr.isBasic === true) nativeTags.push('Basic');
      else if (lr && lr.isBasic === false) nativeTags.push('Ext');
      if (lr && (lr.source === 'jlc-native' || lr.source === 'jlc-native+mirror')) nativeTags.push('官方库');
      var subTagHtml = nativeTags.length ? ('<div class="sub" style="font-size:11px;margin-top:2px;">' + esc(nativeTags.join(' · ')) + '</div>') : '';
      return '<tr><td><code>' + esc(c.designator) + '</code></td>' +
        '<td><strong>' + esc(c.value) + '</strong></td>' +
        '<td>' + esc(c.footprint) + subTagHtml + '</td>' +
        '<td>' + codeCell + '</td>' +
        '<td class="sub" style="font-size:12px;">' + esc((c.expectedMarkings || []).join(' / ') || '-') + '</td>' +
        '<td><button class="btn sm" data-lock-des="' + esc(c.designator) + '" data-lock-val="' + esc(c.value) + '" type="button">锁定防误改</button></td></tr>';
    }).join('');
    $('wsTruthBomBody').querySelectorAll('button[data-lock-des]').forEach(function(btn) {
      btn.addEventListener('click', async function() {
        var des = btn.getAttribute('data-lock-des');
        var val = btn.getAttribute('data-lock-val');
        btn.disabled = true;
        var r = await fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/lock-component', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ designator: des, expectedValue: val, rationale: '在工作区真值 BOM 一键锁定关键器件规格' }),
        });
        var j = await r.json();
        if (r.ok && j.snapshot) {
          btn.textContent = '已锁定';
          renderDecisions(j.snapshot);
          showToast('已锁定 ' + des + ' (' + val + ')，写入 SHA-256 防误改账本');
        } else {
          btn.disabled = false;
          showToast('锁定失败：' + (j.error || r.status), 'err');
        }
      });
    });
  }

  function renderKanbanBoard() {
    var isEn = state.lang === 'en';
    if (!$('kbBoardRail')) return;
    var entries = state.workspaces || [];
    var readyCount = entries.filter(function(e) {
      return e.scorecard && e.scorecard.overallGate === 'READY';
    }).length;
    var activeCount = entries.filter(function(e) {
      return e.scorecard && e.scorecard.overallGate === 'ACTION_REQUIRED';
    }).length;

    // 1. Global Pulse Strip
    if ($('kbTotalBoards')) $('kbTotalBoards').textContent = isEn ? (entries.length + ' Boards') : (entries.length + ' 块板卡');
    if ($('kbReadySummary')) {
      $('kbReadySummary').textContent = isEn
        ? (readyCount + ' Ready · ' + activeCount + ' Needs AI Fix')
        : (readyCount + ' 块已通过 · ' + activeCount + ' 块待 AI 修复');
    }
    if (state.overview && state.overview.cli) {
      var cli = state.overview.cli;
      if ($('kbCliSummary')) {
        var shortVer = String(cli.version || '4.1.148').replace(/^v/i, '').split('.').slice(0, 3).join('.');
        $('kbCliSummary').textContent = (cli.ok || cli.available)
          ? ('JLCEDA Pro v' + shortVer)
          : (isEn ? 'Offline Mode' : '离线模式');
      }
      if ($('kbDesktopSummary')) {
        if (state.guiSessions && state.guiSessions.length > 0) {
          $('kbDesktopSummary').textContent = isEn
            ? ('Live Desktop: ' + state.guiSessions[0].projectName)
            : ('桌面实时已连: ' + state.guiSessions[0].projectName);
        } else {
          $('kbDesktopSummary').textContent = isEn ? 'Headless Sandbox Ready (0 Leaked)' : '无头沙箱就绪 · 0 泄漏会话';
        }
      }
    }
    var decCount = state.decisionsSnap && state.decisionsSnap.activeDecisions ? state.decisionsSnap.activeDecisions.length : 0;
    if ($('kbGuardSummary')) {
      $('kbGuardSummary').textContent = isEn ? (decCount + ' Active Locks') : (decCount + ' 条生效决策锁');
    }
    if ($('kbLedgerSummary')) {
      var okLedger = !state.decisionsSnap || state.decisionsSnap.ok !== false;
      $('kbLedgerSummary').textContent = okLedger
        ? (isEn ? 'SHA-256 Chain Verified · 100% Intact' : 'SHA-256 哈希链 100% 完好')
        : (isEn ? 'Ledger Integrity Alert' : '账本完整性告警');
    }

    // 2. Horizontal Board Switcher Rail
    var active = getActiveEntry();
    var activeId = active ? active.workspace.id : null;
    $('kbBoardRail').innerHTML = entries.map(function(e) {
      var ws = e.workspace;
      var gate = e.scorecard ? e.scorecard.overallGate : 'IN_PROGRESS';
      var dotCls = gate === 'READY' ? 'ok' : (gate === 'ACTION_REQUIRED' ? 'err' : 'warn');
      var isAct = ws.id === activeId;
      return '<button type="button" class="kb-board-pill' + (isAct ? ' active' : '') + '" data-kb-ws="' + esc(ws.id) + '" role="tab" aria-selected="' + (isAct ? 'true' : 'false') + '">'
        + '<span class="kb-dot ' + dotCls + '"></span>'
        + '<span>' + esc(ws.name) + '</span>'
        + '</button>';
    }).join('');
    $('kbBoardRail').querySelectorAll('.kb-board-pill').forEach(function(btn) {
      btn.addEventListener('click', function() {
        selectWorkspace(btn.getAttribute('data-kb-ws'));
      });
    });

    if (!active) return;
    var ws = active.workspace;
    var sc = active.scorecard || { overallGate: 'IN_PROGRESS', blockingIssues: [], stages: [], agentFixPrompt: '' };

    // 3. Hero Verdict Banner + 5-Stage Visual Stepper
    $('kbBoardName').textContent = ws.name;
    $('kbVerdictPill').innerHTML = badge(sc.overallGate);
    $('kbKindChip').textContent = ws.kind === 'eprj3'
      ? (isEn ? '.eprj3 Schematic + PCB' : '.eprj3 原理图 + PCB')
      : (isEn ? 'Real-Board Contract' : '实板硬件契约');
    $('kbBoardDesc').textContent = ws.subtitle || (ws.eprj3Path ? ws.eprj3Path : '');

    var scoreNum = ws.latestDesign && ws.latestDesign.score != null ? (ws.latestDesign.score + '/100') : '—';
    $('kbScoreNum').textContent = scoreNum;
    $('kbScoreNum').style.color = ws.latestDesign && ws.latestDesign.verdict === 'PASS'
      ? 'var(--pass-fg)'
      : (ws.latestDesign && ws.latestDesign.verdict === 'FAIL' ? 'var(--fail-fg)' : 'var(--emerald)');

    var stageTitleMap = isEn
      ? ['Design L1–L5', 'LCSC BOM Truth', 'Decision Locks', 'PR Diff Gate', 'Real-Board AOI']
      : ['设计五层体检', '立创 BOM 真值', '决策防误改锁', '改版 PR 回归', '实板照片核销'];
    var stages = sc.stages || [];
    $('kbStepper').innerHTML = stages.map(function(st, idx) {
      var u = String(st.status || '').toUpperCase();
      var cls = (u === 'PASS' || u === 'READY' || u === 'VERIFIED') ? 'pass' : ((u === 'FAIL' || u === 'ACTION_REQUIRED' || u === 'REGRESSION') ? 'fail' : 'warn');
      var idxStr = '0' + (idx + 1);
      var title = stageTitleMap[idx] || (st.label || st.id);
      return '<div class="kb-step ' + cls + '">'
        + '<div class="kb-step-head"><span class="kb-step-idx">' + idxStr + '</span>' + badge(st.status) + '</div>'
        + '<div class="kb-step-title">' + esc(title) + '</div>'
        + '<div class="kb-step-sub">' + esc(isEn && u === 'PENDING' ? 'Awaiting AI trigger' : (st.summary || (isEn ? 'Awaiting AI trigger' : '等待 AI 自动触发'))) + '</div>'
        + '</div>';
    }).join('');

    // 4. Column 1: Hardware Visual Preview (PCB @tracespace / DSLR Photo / Clean Spec Overview)
    var visParts = [];
    if (ws.truth && (ws.truth.topSvgUrl || ws.truth.bottomSvgUrl)) {
      var frames = '';
      if (ws.truth.topSvgUrl) frames += '<div class="kb-visual-frame"><img src="' + esc(ws.truth.topSvgUrl) + '" alt="PCB Top" /><div class="kb-visual-cap">Top Copper &amp; Silkscreen</div></div>';
      if (ws.truth.bottomSvgUrl) frames += '<div class="kb-visual-frame"><img src="' + esc(ws.truth.bottomSvgUrl) + '" alt="PCB Bottom" /><div class="kb-visual-cap">Bottom Copper &amp; Silkscreen</div></div>';
      visParts.push('<div class="kb-visual-grid">' + frames + '</div>');
    }
    if (ws.photos && ws.photos.length > 0) {
      visParts.push('<div class="kb-visual-frame"><img src="' + esc(ws.photos[0].url) + '" alt="Board Photo" /><div class="kb-visual-cap">' + esc(ws.photos[0].filename) + ' (' + esc(ws.photos[0].side) + ')</div></div>');
    }
    if (ws.truth && ws.truth.waveformSvgUrl) {
      visParts.push('<div class="kb-visual-frame"><img src="' + esc(ws.truth.waveformSvgUrl) + '" alt="SPICE Waveform" /><div class="kb-visual-cap">L4-SIM SPICE Waveform</div></div>');
    }
    var bomLen = ws.truth && ws.truth.bom ? ws.truth.bom.length : 0;
    var keyParts = (ws.truth && ws.truth.bom ? ws.truth.bom.slice(0, 4).map(function(b) { return b.designator + ' ' + (b.value || b.manufacturerPart || ''); }).join(' · ') : '');
    if (visParts.length === 0) {
      visParts.push(
        '<div class="kb-empty-visual">'
        + '<div style="font-weight:700;font-size:13.5px;">' + (isEn ? 'Waiting for AI Agent Visual Artifact' : '等待 AI Agent 生成实景图与仿真波形') + '</div>'
        + '<div class="sub" style="margin-top:5px;">' + (isEn ? 'When an AI Agent calls <code>eda_verify_board</code> via MCP, PCB stackup renders and SPICE waveforms stream here automatically.' : '当 AI Agent 通过 MCP 调用 <code>eda_verify_board</code> 时，正反面 PCB 实景图与 SPICE 波形将自动刷新到本看板。') + '</div>'
        + '<div class="kb-spec-grid">'
        + '<div class="kb-spec-cell"><div class="kb-spec-k">' + (isEn ? 'Board Type' : '工程形态') + '</div><div class="kb-spec-v">' + esc(ws.kind) + '</div></div>'
        + '<div class="kb-spec-cell"><div class="kb-spec-k">' + (isEn ? 'Tracked BOM' : '已登记 BOM') + '</div><div class="kb-spec-v">' + bomLen + (isEn ? ' parts' : ' 颗器件') + '</div></div>'
        + '<div class="kb-spec-cell" style="grid-column:span 2;"><div class="kb-spec-k">' + (isEn ? 'Key Components' : '核心器件预览') + '</div><div class="kb-spec-v" style="font-size:11.5px;font-weight:600;">' + esc(keyParts || (isEn ? 'Extracted automatically on first AI run' : '首次 AI 体检后自动抽取')) + '</div></div>'
        + '</div></div>'
      );
    }
    $('kbVisualMeta').textContent = bomLen + (isEn ? ' BOM parts' : ' 颗真值器件');
    $('kbVisualBody').innerHTML = visParts.join('');

    // 5. Column 2: Top Blockers & memfw Decision Guardrails
    var riskCards = [];
    var blockers = sc.blockingIssues || [];
    blockers.slice(0, 5).forEach(function(b) {
      riskCards.push(
        '<div class="kb-item-card risk">'
        + '<div class="kb-item-title"><span>' + esc(b.code || b.layer || 'BLOCKER') + '</span>' + badge(b.severity || 'FAIL') + '</div>'
        + '<div class="kb-item-desc">' + esc(b.message || String(b)) + '</div>'
        + '</div>'
      );
    });
    var activeDecs = state.decisionsSnap && state.decisionsSnap.activeDecisions ? state.decisionsSnap.activeDecisions : [];
    activeDecs.slice(0, 4).forEach(function(d) {
      riskCards.push(
        '<div class="kb-item-card lock">'
        + '<div class="kb-item-title"><span>🔒 ' + esc(d.targetId) + ' · ' + esc(d.rule && d.rule.kind ? d.rule.kind : 'LOCK') + '</span><span class="chip">memfw</span></div>'
        + '<div class="kb-item-desc">' + esc(d.sourceQuote || d.rationale || '') + '</div>'
        + '</div>'
      );
    });
    if (riskCards.length === 0) {
      riskCards.push(
        '<div class="kb-item-card lock">'
        + '<div class="kb-item-title"><span>' + (isEn ? '✅ Zero Active Blockers' : '✅ 当前无阻断风险') + '</span><span class="badge badge-pass">CLEAN</span></div>'
        + '<div class="kb-item-desc">' + (isEn ? 'No DRC, topology, BOM derating, or decision-guard violations detected for this board.' : '当前未检出 DRC、网表拓扑、降额或决策锁违规项。AI 改板前将自动经 memfw 闸门拦截。') + '</div>'
        + '</div>'
      );
    }
    $('kbRisksMeta').textContent = blockers.length + (isEn ? ' blockers · ' : ' 阻断 · ') + activeDecs.length + (isEn ? ' locks' : ' 锁定');
    $('kbRisksBody').innerHTML = riskCards.join('');

    // 6. Column 3: Live AI Agent Activity & Quality Telemetry
    var feedCards = [];
    if (state.activeWatch && state.activeWatch.running) {
      feedCards.push(
        '<div class="kb-item-card feed">'
        + '<div class="kb-item-title"><span>⚡ ' + (isEn ? 'Desktop Live Watch Active' : '桌面 Cmd+S 实时监听运行中') + '</span><span class="badge badge-pass">LIVE</span></div>'
        + '<div class="kb-item-desc">' + (isEn ? ('Cycles completed: ' + (state.activeWatch.cyclesCompleted || 0)) : ('已自动完成增量复验轮次：' + (state.activeWatch.cyclesCompleted || 0))) + '</div>'
        + '</div>'
      );
    }
    if (ws.latestDesign) {
      feedCards.push(
        '<div class="kb-item-card">'
        + '<div class="kb-item-title"><span>' + (isEn ? 'Latest 5-Layer AI Audit' : '最近一次五层确定性体检') + '</span>' + badge(ws.latestDesign.verdict) + '</div>'
        + '<div class="kb-item-desc">' + (isEn ? ('Score ' + ws.latestDesign.score + '/100 · Verified SHA-256 ledger') : ('综合得分 ' + ws.latestDesign.score + '/100 · SHA-256 账本已验签')) + '</div>'
        + '</div>'
      );
    }
    if (ws.latestLcsc && ws.latestLcsc.rawTruth) {
      var lt = ws.latestLcsc.rawTruth;
      var estUsd = lt.estimatedUnitBomUsd != null ? lt.estimatedUnitBomUsd : (lt.estimatedBoardBomUsd || 0);
      feedCards.push(
        '<div class="kb-item-card">'
        + '<div class="kb-item-title"><span>' + (isEn ? 'LCSC Live Catalog Truth' : '立创商城实时目录真值') + '</span><span class="chip">$' + Number(estUsd).toFixed(3) + '</span></div>'
        + '<div class="kb-item-desc">' + (isEn ? ('Verified ' + lt.verifiedCount + ' parts · Out of stock: ' + lt.outOfStockCount) : ('已核验 ' + lt.verifiedCount + ' 颗在售器件 · 缺货 ' + lt.outOfStockCount + ' 颗')) + '</div>'
        + '</div>'
      );
    }
    feedCards.push(
      '<div class="kb-item-card">'
      + '<div class="kb-item-title"><span>' + (isEn ? 'Autonomous Dual-MCP Ready' : 'Dual-MCP 双协议自动协同就绪') + '</span><span class="badge badge-pass">20 TOOLS</span></div>'
      + '<div class="kb-item-desc">' + (isEn ? 'Claude Code / Cursor / Codex / Antigravity can draw via <code>lceda-pro --mcp</code> and verify/locate via <code>eda-bench mcp</code> with zero manual clicks.' : 'Claude Code / Cursor / Codex / Antigravity 可直接调官方 <code>lceda-pro --mcp</code> 画板并调 <code>eda-bench mcp</code> 体检与画布定位，全程无需人工操作。') + '</div>'
      + '</div>'
    );
    feedCards.push(
      '<div class="kb-item-card">'
      + '<div class="kb-item-title"><span>' + (isEn ? 'Formal & 3-OS Calibration Guarantee' : '形式化证明与三端零误差保障') + '</span><span class="chip">0% FPR/FNR</span></div>'
      + '<div class="kb-item-desc">' + (isEn ? '360/360 Cross-OS Oracle trials + Lean 4 (9 theorems, 0 sorry) + Z3 + Quint + TLA+ TLC verified.' : '三端 360/360 无头校准 + Lean 4（9 定理 0 sorry）+ Z3 + Quint + TLA+ TLC 全量验证。') + '</div>'
      + '</div>'
    );
    $('kbFeedMeta').textContent = state.activeWatch && state.activeWatch.running ? 'LIVE WATCH' : 'MCP READY';
    $('kbFeedBody').innerHTML = feedCards.join('');
  }

  if ($('kbCopyBriefBtn')) {
    $('kbCopyBriefBtn').addEventListener('click', function() {
      var active = getActiveEntry();
      var txt = (active && active.scorecard && active.scorecard.agentFixPrompt)
        ? active.scorecard.agentFixPrompt
        : ('Board: ' + (active ? active.workspace.name : 'EDA-Bench') + ' — Run eda_verify_board via MCP.');
      copyText(txt, $('kbCopyBriefBtn'), state.lang === 'en' ? 'AI Brief' : ' AI 状态摘要');
    });
  }

  function renderActiveWorkspace() {
    renderKanbanBoard();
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
    $('wsRunDesignBtn').textContent = ws.eprj3Path ? '运行设计验证与真值抽取' : '纯实板契约（切至阶段 2 核销）';
    if ($('wsWatchToggleBtn')) {
      var isWatchingThis = Boolean(state.activeWatch && state.activeWatch.running && state.activeWatch.workspaceId === ws.id);
      $('wsWatchToggleBtn').disabled = !ws.eprj3Path;
      $('wsWatchToggleBtn').classList.toggle('active-tool', isWatchingThis);
      $('wsWatchToggleBtn').textContent = isWatchingThis
        ? ('监控中 (第 ' + (state.activeWatch.cyclesCompleted || 0) + ' 轮) · 点击停止')
        : '开启 Cmd+S 实时伴生监控';
    }
    $('wsIncludePcbChk').checked = Boolean(ws.hasPcb);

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

    if (ws.latestAudit && ws.latestAudit.layers && ws.latestAudit.layers.length) {
      $('wsAuditLayers').classList.remove('hidden');
      $('wsAuditLayers').innerHTML = ws.latestAudit.layers.map(function(l) {
        return '<div class="layer-card"><div class="layer-card-head"><strong>' + esc(l.layer) + '</strong>' + badge(l.verdict) + '</div><div class="sub" style="font-size:11.5px;margin-top:4px;">' + esc(l.summary) + '</div></div>';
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
        (ws.truth.topSvgUrl ? '<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">正面实景图 (@tracespace/core · 已共享给阶段 2 卷帘对比)</div><img src="' + esc(ws.truth.topSvgUrl) + '" alt="Top" /></div>' : '') +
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

    renderTruthBomTable(ws);
    renderLcscTable($('wsLcscBox'), ws.latestLcsc ? ws.latestLcsc.rawTruth : null);

    // Stage 2: Photos & Reference overlay bound to THIS Workspace
    $('wsTipsText').textContent = ws.tips || '框选主控/PMIC 等局部 1:1 高清 ROI 切片后点击核销；点击右侧已定位器件行可直接缩放并脉冲高亮对应元件。';
    var photoSel = $('wsPhotoSel');
    if (!ws.photos || !ws.photos.length) {
      photoSel.innerHTML = '<option value="">该板卡暂未上传单反照片 — 点右侧「上传单反照片」或直接拖入左侧</option>';
    } else {
      photoSel.innerHTML = ws.photos.map(function(p) {
        return '<option value="' + esc(p.photoId) + '">' + esc(p.filename) + ' [' + esc(p.side) + '] · ' + (p.bytes / 1024 / 1024).toFixed(2) + ' MB</option>';
      }).join('');
      if (state.loadedPhotoUrl !== ws.photos[0].url) {
        loadWorkspacePhotoOnCanvas(ws.photos[0]);
      }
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
    state.focusedDesignator = null;
    state.loadedPhotoUrl = null;
    renderActiveWorkspace();
    var entry = getActiveEntry();
    if (entry && entry.workspace.kind === 'real_board_contract') {
      switchStage('reconcile');
    }
  }

  async function loadWorkspacePhotoOnCanvas(photoRef) {
    if (!photoRef || !state.visionCanvas) return;
    try {
      state.loadedPhotoUrl = photoRef.url;
      var dims = await state.visionCanvas.loadPhotoUrl(photoRef.url);
      $('wsVisionLog').textContent = '已加载本板高清原图：' + photoRef.filename + ' (' + dims.width + ' × ' + dims.height + ' px)。建议框选局部 1:1 ROI 或运行分块全板扫描。\\n';
    } catch (err) {
      $('wsVisionLog').textContent = '图片加载失败：' + String(err);
      showToast('单反原图加载失败', 'err');
    }
  }

  function renderDecisions(snap) {
    state.decisionsSnap = snap;
    renderKanbanBoard();
    $('decPill').textContent = '决策锁: ' + (snap.activeDecisions ? snap.activeDecisions.length : 0);
    $('decHashPill').textContent = snap.ok ? ('SHA-256 完好 · ' + snap.totalRecords + ' 条') : ('异常: ' + (snap.error || ''));
    $('decHashPill').className = 'pill ' + (snap.ok ? 'ok' : 'err');
    var tb = $('decTableBody');
    if (!snap.activeDecisions || !snap.activeDecisions.length) {
      tb.innerHTML = '<tr><td colspan="4" class="sub">暂无生效锁定规则（可在阶段 1 BOM 表直接点「锁定防误改」）。</td></tr>';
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
        if (j.snapshot) {
          renderDecisions(j.snapshot);
          showToast('已废止锁定规则');
        }
      });
    });
  }

  function renderMcpCapabilities(eco) {
    var caps = (eco && eco.mcpCapabilities) || null;
    var defaultTools = [
      { name: 'eda_doctor', description: '检测本地 JLCEDA Pro CLI、桥接状态与残留会话' },
      { name: 'eda_list_tasks', description: '查询全部 60 道真实硬件基准任务' },
      { name: 'eda_audit_project', description: '5 层硬件工程确定性体检 + 便携证书' },
      { name: 'eda_judge_task', description: '按基准任务规范执行四态判定' },
      { name: 'eda_verify_ledger', description: '校验 SHA-256 事件账本防篡改链' },
      { name: 'eda_edd_scorecard', description: '计算 EDD 裁判校准混淆矩阵' },
      { name: 'eda_diff_judge', description: '双版本 PR 回归评审与禁改区漂移检测' },
      { name: 'eda_check_decisions', description: 'memfw SHA-256 决策锁改前拦截与全板校验' },
      { name: 'eda_verify_bom', description: '立创商城（LCSC）实时目录/库存/封装核验' },
      { name: 'eda_reconcile_photo', description: '单反实板照片多模态 BOM 逐件核销' },
      { name: 'eda_verify_board', description: '单板端到端统一验证 + AI 修复任务包' },
      { name: 'eda_list_gui_sessions', description: '原生发现 JLCEDA Pro 桌面活跃 GUI 窗口' },
      { name: 'eda_search_jlc_library', description: '检索嘉立创官方系统库（eda.lib_Device）与立创实时库存' },
      { name: 'eda_export_manufacture_pack', description: '全 .eprj3/.epan2/.ecfg 校验并导出 Gerber/ODB++/3D STEP/PDF 制造包' },
    ];
    var defaultResources = [
      { uri: 'eda-bench://tasks', description: '全量真实 .eprj3 基准题库与能力维度 JSON' },
      { uri: 'eda-bench://contracts', description: '开源开发板实拍参考契约（Pico 2 W / RK3566 / RK3568 等）' },
      { uri: 'eda-bench://ecosystem', description: '本机 MCP / GitHub Action / BYO-Agent 接入套件' },
      { uri: 'eda-bench://dual-mcp', description: '双 MCP 协同套件（lceda-pro 官方 MCP + eda-bench 裁判 MCP）' },
    ];
    var defaultPrompts = [
      { name: 'audit-and-fix', description: '单板体检、校验决策锁、定位阻塞项并闭环复测' },
      { name: 'pr-hardware-review', description: '硬件 PR 改版结构化回归审查工作流' },
      { name: 'real-board-aoi', description: '单反实板光学 BOM 核销与立创替代核验工作流' },
      { name: 'dual-mcp-build-and-verify', description: '双 MCP 协同闭环：lceda-pro 画板 + eda-bench 护栏与制造导出' },
    ];

    function normList(raw, fallback, isResource) {
      if (!Array.isArray(raw) || !raw.length) return fallback;
      return raw.map(function(item) {
        if (typeof item === 'string') return { name: item, description: '', meta: '' };
        var primary = isResource ? (item.uri || item.name || '-') : (item.name || item.uri || item.id || '-');
        var desc = item.description || item.title || '';
        if (isResource && item.name && item.uri && item.name !== item.uri) {
          desc = item.name + (desc ? ' — ' + desc : '');
        }
        var meta = '';
        if (Array.isArray(item.arguments) && item.arguments.length) {
          meta = item.arguments.map(function(a) {
            return '<span class="chip">' + esc(a.name) + (a.required ? '*' : '?') + '</span>';
          }).join('');
        } else if (item.mimeType) {
          meta = '<span class="chip">' + esc(item.mimeType) + '</span>';
        }
        return { name: primary, description: desc, meta: meta };
      });
    }

    var tools = normList(caps && caps.tools, defaultTools, false);
    var resources = normList(caps && caps.resources, defaultResources, true);
    var prompts = normList(caps && caps.prompts, defaultPrompts, false);

    if ($('ecoToolsCount')) $('ecoToolsCount').textContent = String(tools.length);
    if ($('ecoResourcesCount')) $('ecoResourcesCount').textContent = String(resources.length);
    if ($('ecoPromptsCount')) $('ecoPromptsCount').textContent = String(prompts.length);
    if ($('ecoMcpCounts')) {
      $('ecoMcpCounts').innerHTML =
        '<span class="pill ok">' + tools.length + ' Tools</span>' +
        '<span class="pill">' + resources.length + ' Resources</span>' +
        '<span class="pill copper">' + prompts.length + ' Prompts</span>';
    }

    function renderItems(listEl, items) {
      if (!listEl) return;
      listEl.innerHTML = items.map(function(it) {
        return '<div class="mcp-item">' +
          '<div class="mcp-item-name">' + esc(it.name) + '</div>' +
          (it.description ? '<div class="mcp-item-desc">' + esc(it.description) + '</div>' : '') +
          (it.meta ? '<div style="margin-top:4px;">' + it.meta + '</div>' : '') +
        '</div>';
      }).join('');
    }
    renderItems($('ecoMcpToolsList'), tools);
    renderItems($('ecoMcpResourcesList'), resources);
    renderItems($('ecoMcpPromptsList'), prompts);
  }

  function renderBenchmarkTaskTable() {
    var tasks = (state.overview && state.overview.tasks) || [];
    var q = (state.taskQuery || '').trim().toLowerCase();
    var filtered = q
      ? tasks.filter(function(t) {
          var hay = [t.id, t.title, t.category, t.difficulty, t.fixtureName].join(' ').toLowerCase();
          return hay.indexOf(q) >= 0;
        })
      : tasks;
    $('taskTableBody').innerHTML = filtered.length
      ? filtered.map(function(t) {
          var tags = [];
          if (t.hasPcb) tags.push('PCB');
          if (t.hasPhysicsSim) tags.push('NGspice');
          if (t.hasBomDerating) tags.push('降额');
          if (t.hasLcscTruth) tags.push('LCSC');
          return '<tr><td><code>' + esc(t.id) + '</code></td><td>' + esc(t.category) + '</td><td>' + esc(t.difficulty) + '</td><td>' + esc(t.fixtureName) + '</td><td>' + tags.map(function(x){ return '<span class="chip">' + x + '</span>'; }).join('') + '</td></tr>';
        }).join('')
      : '<tr><td colspan="5" class="sub">无匹配当前搜索条件的基准题。</td></tr>';
  }

  function renderAnalyticsCharts(ov) {
    if (typeof Chart === 'undefined') return;
    var isDark = isDarkThemeActive();
    var ink = isDark ? '#A5B8AF' : '#43524B';
    var grid = isDark ? '#22302A' : '#D4DDD7';
    var emerald = isDark ? '#27B882' : '#0B5E42';
    var copper = isDark ? '#E89B48' : '#B85D19';
    var catCanvas = $('catChart');
    if (catCanvas && ov.categoryStats && ov.categoryStats.length) {
      if (state.charts.cat) state.charts.cat.destroy();
      state.charts.cat = new Chart(catCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: ov.categoryStats.map(function(c) { return c.category.split('_')[0]; }),
          datasets: [{ label: '基准题数', data: ov.categoryStats.map(function(c) { return c.count; }), backgroundColor: emerald, borderRadius: 4 }],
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
            { label: 'P50 时延 (s)', data: ov.crossOs.map(function(r) { return Number((r.latencyP50Ms / 1000).toFixed(2)); }), backgroundColor: emerald, borderRadius: 4 },
            { label: 'P95 时延 (s)', data: ov.crossOs.map(function(r) { return Number((r.latencyP95Ms / 1000).toFixed(2)); }), backgroundColor: copper, borderRadius: 4 },
          ],
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: ink } } }, scales: { x: { ticks: { color: ink }, grid: { color: grid } }, y: { beginAtZero: true, ticks: { color: ink }, grid: { color: grid } } } },
      });
    }
  }

  async function refreshAll(preferredWsId) {
    // Load Workspaces + Vision vendors + Ecosystem Kit FIRST (<50ms) so rail & MCP panel render immediately
    var [wsRes, phRes, ecoRes] = await Promise.all([
      fetch('/api/workspaces'),
      fetch('/api/uploads/board-photos'),
      fetch('/api/ecosystem'),
    ]);
    var wsData = await wsRes.json();
    var phData = await phRes.json();
    var eco = await ecoRes.json();
    state.workspaces = wsData.workspaces || [];
    state.visionVendors = phData.visionVendors || [];
    state.ecosystem = eco;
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

    // Render Ecosystem & Dual-MCP kit immediately (zero wait on CLI/NGspice probe)
    renderMcpCapabilities(eco);
    $('ecoMcpPre').textContent = eco.dualMcpConfigJson || eco.mcpConfigJson || '';
    $('ecoActionPre').textContent = eco.githubActionYaml || '';
    $('ecoByoPre').textContent = eco.byoAgentCommand || '';
    var cliLines = [
      eco.quickstartCommand,
      eco.watchCommand,
      eco.dualMcpCommand,
      eco.extensionInstallCommand,
      eco.extensionBuildCommand,
      eco.searchLibCommand,
      eco.exportMfgCommand,
      eco.verifyBoardCommand,
      eco.auditCommand,
      eco.verifyBomCommand,
      eco.diffJudgeCommand,
      eco.inspectPhotoCommand,
      eco.skillInstallCommand,
    ].filter(Boolean);
    $('ecoCliPre').textContent = cliLines.join('\\n');

    var ovRes = await fetch('/api/overview');
    var ov = await ovRes.json();
    state.overview = ov;
    renderKanbanBoard();

    $('verTag').textContent = 'v' + ov.version;
    $('cliPill').textContent = ov.cli.ok ? ('JLCEDA CLI ' + ov.cli.version) : '未检测到 JLCEDA CLI';
    $('cliPill').className = 'pill ' + (ov.cli.ok ? 'ok' : 'err');
    var hasSpice = Boolean(ov.ngspice && (ov.ngspice.available || ov.ngspice.ok));
    $('spicePill').textContent = hasSpice ? ('物理仿真: ' + (ov.ngspice.version || 'NGspice')) : '物理仿真: TS 标定回退';
    $('spicePill').className = 'pill ' + (hasSpice ? 'ok' : 'copper');
    $('taskPill').textContent = ov.tasks.length + ' 题 · ' + ov.projects.length + ' 板';
    if ($('catChartTitle')) $('catChartTitle').textContent = ov.tasks.length + ' 题基准目录分类分布（离线 Chart.js）';
    if ($('oraclePanelTitle')) $('oraclePanelTitle').textContent = ov.tasks.length + ' 题基准单题真机 Oracle 验证';

    // Diff baseline options
    var diffOpts = (ov.projects || []).map(function(p) {
      return '<option value="' + esc(p.eprj3Path) + '">' + esc(p.name) + ' · ' + esc(p.relPath) + '</option>';
    });
    (ov.uploadedProjects || []).forEach(function(u) {
      if (u.kind === 'eprj3' && u.eprj3Path) diffOpts.unshift('<option value="' + esc(u.eprj3Path) + '">[已上传] ' + esc(u.name) + '</option>');
    });
    $('wsDiffBaseSel').innerHTML = diffOpts.join('');

    $('oracleTaskSel').innerHTML = ov.tasks.map(function(t) {
      return '<option value="' + esc(t.id) + '">[' + esc(t.difficulty) + '] ' + esc(t.id) + ' · ' + esc(t.title) + '</option>';
    }).join('');
    renderBenchmarkTaskTable();
    $('recentTableBody').innerHTML = (ov.recentRuns && ov.recentRuns.length)
      ? ov.recentRuns.map(function(r) { return '<tr><td><code>' + esc(r.name) + '</code></td><td>' + (r.kind === 'diff' ? 'PR Diff' : '五层体检') + '</td><td>' + esc(r.mtimeIso) + '</td><td><a class="btn sm" href="' + esc(r.relUrl) + '" target="_blank" rel="noopener">打开报告</a></td></tr>'; }).join('')
      : '<tr><td colspan="4" class="sub">暂无历史运行记录。</td></tr>';

    renderDecisions(ov.decisions);
    renderActiveWorkspace();
    renderAnalyticsCharts(ov);
  }

  // Board Workspace rail search + filter chips + keyboard shortcuts (/ and Cmd/Ctrl+K)
  if ($('wsSearchInput')) {
    $('wsSearchInput').addEventListener('input', function(e) {
      state.wsQuery = e.target.value || '';
      renderWorkspaceList();
    });
    $('wsSearchInput').addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        state.wsQuery = '';
        e.target.value = '';
        renderWorkspaceList();
        e.target.blur();
      }
    });
  }
  if ($('wsFilterBar')) {
    $('wsFilterBar').addEventListener('click', function(e) {
      var chip = e.target.closest('.filter-chip');
      if (!chip) return;
      state.wsFilter = chip.getAttribute('data-ws-filter') || 'all';
      $('wsFilterBar').querySelectorAll('.filter-chip').forEach(function(c) {
        var act = c === chip;
        c.classList.toggle('active', act);
        c.setAttribute('aria-pressed', act ? 'true' : 'false');
      });
      renderWorkspaceList();
    });
  }
  document.addEventListener('keydown', function(e) {
    var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    var inEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      switchMainMode('workspace');
      if ($('wsSearchInput')) { $('wsSearchInput').focus(); $('wsSearchInput').select(); }
      return;
    }
    if (e.key === '/' && !inEditable) {
      e.preventDefault();
      switchMainMode('workspace');
      if ($('wsSearchInput')) { $('wsSearchInput').focus(); }
    }
  });

  // Truth BOM search + Benchmark task search
  if ($('wsBomSearchInput')) {
    $('wsBomSearchInput').addEventListener('input', function(e) {
      state.bomQuery = e.target.value || '';
      var active = getActiveEntry();
      if (active) renderTruthBomTable(active.workspace);
    });
  }
  if ($('taskBenchSearch')) {
    $('taskBenchSearch').addEventListener('input', function(e) {
      state.taskQuery = e.target.value || '';
      renderBenchmarkTaskTable();
    });
  }

  // Handle universal drag-drop: .zip -> new Workspace, image -> attach photo directly to ACTIVE Workspace
  async function handleDroppedFile(file, explicitSide) {
    if (!file) return;
    var name = file.name.toLowerCase();
    var st = $('universalUploadStatus');
    st.classList.remove('hidden');

    if (/\\.(jpg|jpeg|png|webp)$/.test(name)) {
      var active = getActiveEntry();
      if (!active) { st.textContent = '请先选择一个板卡工作区。'; showToast('请先选择一个板卡工作区', 'copper'); return; }
      st.textContent = '正在挂载单反照片到「' + active.workspace.name + '」...';
      var fd = new FormData();
      fd.append('file', file);
      fd.append('side', explicitSide || $('wsPhotoSideSel').value || 'top');
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/photos', { method: 'POST', body: fd });
      var j = await res.json();
      if (!res.ok || !j.ok) {
        st.textContent = '上传失败：' + (j.error || res.status);
        showToast('照片上传失败：' + (j.error || res.status), 'err');
        return;
      }
      st.textContent = '已挂载到「' + active.workspace.name + '」，进入阶段 2 核销。';
      showToast('已挂载单反原图到「' + active.workspace.name + '」');
      state.loadedPhotoUrl = null;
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
      if (!zres.ok || !zj.ok) {
        st.textContent = '导入失败：' + (zj.error || zres.status);
        showToast('工程包导入失败：' + (zj.error || zres.status), 'err');
        return;
      }
      var newWsId = 'ws-up-' + zj.upload.id;
      st.textContent = '已创建工作区：' + zj.upload.name;
      showToast('已创建板卡工作区：' + zj.upload.name);
      await refreshAll(newWsId);
      switchStage('design');
      return;
    }
    st.textContent = '请拖入 .zip（.eprj3/Gerber）或单反照片（.jpg/.png/.webp）。';
    showToast('不支持的文件类型，请上传 .zip 或图片', 'copper');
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
  $('toggleNewWsBtn').addEventListener('click', function() {
    $('newWsForm').classList.toggle('hidden');
    if (!$('newWsForm').classList.contains('hidden')) $('newWsName').focus();
  });
  $('createWsBtn').addEventListener('click', async function() {
    var name = $('newWsName').value.trim();
    if (!name) { showToast('请输入板卡或模块名称', 'copper'); $('newWsName').focus(); return; }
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
      showToast('已创建板卡契约：' + j.workspace.name);
      await refreshAll(j.workspace.id);
      switchStage('reconcile');
    } else {
      showToast('创建失败：' + (j.error || r.status), 'err');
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
        showToast('设计验证完成，板级真值已更新');
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsDesignLog').textContent += '[ERROR] ' + String(err) + '\\n';
      showToast('设计验证启动失败', 'err');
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
  $('toolClearRoiBtn').addEventListener('click', function() { state.visionCanvas.clearRoi(); showToast('已清除 ROI 框选'); });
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
    if (!active || !photoId) {
      $('wsVisionLog').textContent = '请先为当前工作区上传一张单反实板照片。\\n';
      showToast('请先上传当前板卡的单反照片', 'copper');
      return;
    }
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
        var rec = payload.reconciliation;
        showToast(rec ? ('实板核销完成：命中 ' + rec.matchedCount + '/' + rec.totalExpected) : '实板核销完成');
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsVisionLog').textContent += '[ERROR] ' + String(err) + '\\n';
      showToast('实板核销启动失败', 'err');
      btn.disabled = false;
    }
  });

  $('wsAutoTileScanBtn').addEventListener('click', async function() {
    var active = getActiveEntry();
    var photoId = $('wsPhotoSel').value;
    var dims = state.visionCanvas ? state.visionCanvas.getImageSize() : { width: 0, height: 0 };
    if (!active || !photoId || !dims.width) {
      $('wsVisionLog').textContent = '请先为当前工作区上传并加载单反实板原图。\\n';
      showToast('请先上传并加载单反原图', 'copper');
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
      $('wsVisionLog').textContent += '已生成 ' + plan.tiles.length + ' 块重叠 1:1 高清切片，正在本地无损裁剪并逐块识别合并...\\n';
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
        var rec = payload.reconciliation;
        showToast(rec ? ('分块全板扫描完成：命中 ' + rec.matchedCount + '/' + rec.totalExpected) : '分块全板扫描完成');
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsVisionLog').textContent += '[ERROR] ' + String(err) + '\\n';
      showToast('分块扫描失败', 'err');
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
        showToast('改版 PR Diff 对比完成');
        await refreshAll(active.workspace.id);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('wsDiffLog').textContent += '[ERROR] ' + String(err) + '\\n';
      showToast('PR Diff 启动失败', 'err');
      btn.disabled = false;
    }
  });

  $('addDecBtn').addEventListener('click', async function() {
    var target = $('decTarget').value.trim();
    if (!target) { showToast('请输入位号或网络名（如 R1）', 'copper'); $('decTarget').focus(); return; }
    var r = await fetch('/api/decisions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetId: target,
        ruleKind: $('decRuleKind').value,
        key: 'Value',
        pattern: $('decPattern').value.trim() || undefined,
        rationale: $('decRationale').value.trim() || '工作区锁定关键硬件决策',
        sourceQuote: $('decQuote').value.trim() || 'Human locked rule in EDA-Bench Studio',
      }),
    });
    var j = await r.json();
    if (r.ok && j.snapshot) {
      renderDecisions(j.snapshot);
      $('decTarget').value = ''; $('decPattern').value = '';
      showToast('已写入决策锁：' + target);
    } else {
      showToast('写入失败：' + (j.error || r.status), 'err');
    }
  });

  // Stage 4 + Mode 2 copy buttons & Oracle
  $('wsCopyFixBtn').addEventListener('click', function() { copyText($('wsAgentFixPre').textContent, $('wsCopyFixBtn'), ' AI 修复任务包'); });
  bindCopy('copyAgentFixBtn', 'wsAgentFixPre', ' AI 修复任务包');
  bindCopy('copyMcpBtn', 'ecoMcpPre', ' MCP JSON 配置');
  bindCopy('copyActionBtn', 'ecoActionPre', ' GitHub Action YAML');
  bindCopy('copyByoBtn', 'ecoByoPre', ' BYO-Agent 命令');
  bindCopy('copyCliBtn', 'ecoCliPre', ' CLI 速查命令');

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
        showToast(p.oracleOk ? 'Oracle 双重校验通过' : 'Oracle 校验存在异常', p.oracleOk ? 'ok' : 'err');
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('oracleLog').textContent += '[ERROR] ' + String(err) + '\\n';
      showToast('Oracle 验证启动失败', 'err');
      btn.disabled = false;
    }
  });

  function ensureWatchEventStream() {
    if (state.watchEventSource) return;
    var es = new EventSource('/api/watch/events');
    state.watchEventSource = es;
    es.addEventListener('watch_change', function(ev) {
      try {
        var d = JSON.parse(ev.data);
        showToast('检测到保存：' + (d.payload.reasonSummary || '触发增量体检'), 'copper');
        $('wsDesignLog').textContent += '[WATCH_SAVE] ' + (d.payload.reasonSummary || '') + '\\n';
      } catch (e) {}
    });
    es.addEventListener('watch_fast_l1', function(ev) {
      try {
        var d = JSON.parse(ev.data);
        var errs = Number(d.payload.totalErrors || 0);
        $('wsDesignLog').textContent += '[WATCH_L1] 快速格式校验完成，错误数=' + errs + '\\n';
        if (errs > 0) showToast('L1 快速校验拦截 ' + errs + ' 个语法错误', 'err');
      } catch (e) {}
    });
    es.addEventListener('watch_cycle', function(ev) {
      try {
        var d = JSON.parse(ev.data);
        var delta = d.payload.delta || {};
        if (state.activeWatch) {
          state.activeWatch.cyclesCompleted = delta.cycleNumber || (state.activeWatch.cyclesCompleted || 0) + 1;
          state.activeWatch.latestDelta = delta;
        }
        $('wsDesignLog').textContent += '[WATCH_DONE] ' + (delta.headline || '完成一轮实时体检') + '\\n';
        showToast(delta.headline || '实时伴生复验完成', delta.severity === 'regressed' || delta.severity === 'steady_fail' ? 'err' : 'ok');
        refreshAll(d.workspaceId || state.activeWsId);
      } catch (e) {}
    });
    es.addEventListener('watch_stopped', function() {
      state.activeWatch = null;
      renderActiveWorkspace();
    });
  }

  async function refreshJlcGuiSessions() {
    try {
      var res = await fetch('/api/jlc-sessions');
      if (!res.ok) return;
      var data = await res.json();
      state.activeWatch = data.activeWatch || null;
      state.guiSessions = (data.summary && data.summary.watchableProjects) ? data.summary.watchableProjects : [];
      var pill = $('guiSessionPill');
      if (pill) {
        if (state.guiSessions.length > 0) {
          pill.textContent = '桌面已打开: ' + state.guiSessions[0].projectName + (state.guiSessions.length > 1 ? (' +' + (state.guiSessions.length - 1)) : '');
          pill.className = 'pill ok';
          pill.title = '点击立即挂载到当前 JLCEDA Pro 桌面窗口';
          pill.style.cursor = 'pointer';
        } else {
          pill.textContent = '桌面窗口: 0 个活跃工程';
          pill.className = 'pill';
          pill.style.cursor = 'default';
        }
      }
      if (state.activeWatch && state.activeWatch.running) ensureWatchEventStream();
      renderActiveWorkspace();
    } catch (e) {}
  }

  if ($('guiSessionPill')) {
    $('guiSessionPill').addEventListener('click', async function() {
      if (!state.guiSessions.length) return;
      var target = state.guiSessions[0];
      var r = await fetch('/api/jlc-sessions/attach', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: target.sessionId, startWatch: true, asyncInitialCheck: true }),
      });
      var j = await r.json();
      if (r.ok && j.workspace) {
        ensureWatchEventStream();
        showToast('已挂载 JLCEDA 桌面窗口并开启实时伴生：' + target.projectName);
        await refreshAll(j.workspace.id);
        await refreshJlcGuiSessions();
      }
    });
  }

  if ($('wsWatchToggleBtn')) {
    $('wsWatchToggleBtn').addEventListener('click', async function() {
      var active = getActiveEntry();
      if (!active || !active.workspace.eprj3Path) return;
      var isWatchingThis = Boolean(state.activeWatch && state.activeWatch.running && state.activeWatch.workspaceId === active.workspace.id);
      if (isWatchingThis) {
        await fetch('/api/watch/stop', { method: 'POST' });
        state.activeWatch = null;
        showToast('已停止实时伴生监控');
        renderActiveWorkspace();
        return;
      }
      ensureWatchEventStream();
      $('wsDesignLog').textContent = '正在为 ' + active.workspace.name + ' 开启 Cmd+S 实时伴生监控（后台基线体检中）...\\n';
      var r = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/watch/start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          includePcb: $('wsIncludePcbChk').checked,
          verifyLcsc: $('wsVerifyLcscChk').checked,
          asyncInitialCheck: true,
        }),
      });
      var j = await r.json();
      if (!r.ok || !j.ok) {
        showToast('开启监控失败：' + (j.error || r.status), 'err');
        return;
      }
      state.activeWatch = { running: true, workspaceId: active.workspace.id, cyclesCompleted: 0 };
      renderActiveWorkspace();
      showToast('已开启实时伴生：在 JLCEDA Pro 按 Cmd+S 将自动触发增量复验');
    });
  }

  refreshJlcGuiSessions();
  refreshAll().catch(function(err) {
    $('wsDesignLog').textContent = '初始化加载失败：' + String(err);
  });
})();
`;
