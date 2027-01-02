import { buildClientErrorExplainerJs } from '../core/error-explainer.js';

/**
 * Unified Board Workspace client application for EDA-Bench Studio v4.6.
 * Precision hardware instrumentation UX + plain-Chinese error translation with hidden raw logs.
 */
export const STUDIO_APP_JS = `
(function() {
${buildClientErrorExplainerJs()}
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
    signOffCache: {},
    intelCache: {},
    inflightExtra: {},
  };

  var STUDIO_I18N = {
    zh: {
      cloudPortal: '云端公开门户',
      themeBtn: '深浅色',
      moreBtn: '更多',
      menuKanban: '极简看板',
      menuBenchmark: 'MCP 接入与基准校准',
      menuToolbox: '工程调试工具箱',
      backKanban: '返回看板',
      kbDropPrompt: '拖入工程 .zip 或实板照片，交给本机原生 Agent 跑完验证',
      kbDropPick: '选择文件',
      kbRunAgent: '开始运行',
      kbCopyBrief: '复制提示词',
      kbVerdictLbl: '验收结论',
      kbBundleLink: '下载已验证工程',
      kbCertLink: '验收证书',
      kbExportPcba: '导出已验签 PCBA 投板包',
      kbFoldSummary: '展开详情（五阶段 · 电源树 · 制板签核 · 物理闭环 · 成本优化与修复建议）',
      kbFoldStages: '验证阶段',
      kbFoldPowerTree: '电源树与模拟 RC 仿真',
      kbFoldFabSignOff: '制板检查与人工签核',
      kbFoldFixPlan: '确定性修复建议（含物理公式）',
      kbFoldBomOpt: '嘉立创 BOM 成本与基础库优化',
      kbFoldAutoBoard: '自动 PCB EMC/PI 体检',
      kbFoldClosure: '物理闭环体检（3D 装配与后仿真寄生）',
      kbFoldHistory: '多原生 Agent 同板对比',
      kbFoldAgentLog: '运行日志解读',
      kbFoldPrompt: '查看封装给 AI 的提示词（drop-and-run）',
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
      ariaBoardSelect: '切换板卡',
      ariaKanbanPanel: 'AI 硬件极简看板',
      ariaAgentSelect: '选择本机原生 Agent',
      ariaSkillSelect: '选择伴生 Skill',
      titleEnginePill: '本地 JLCEDA Pro CLI 与 Dual-MCP 状态',
    },
    en: {
      cloudPortal: 'Cloud Portal',
      themeBtn: 'Theme',
      moreBtn: 'More',
      menuKanban: 'Board',
      menuBenchmark: 'MCP & Benchmarks',
      menuToolbox: 'Engineering Toolbox',
      backKanban: 'Back to Board',
      kbDropPrompt: 'Drop a .zip or board photo here & run with your native Agent',
      kbDropPick: 'Choose File',
      kbRunAgent: 'Run Agent',
      kbCopyBrief: 'Copy Prompt',
      kbVerdictLbl: 'Verdict',
      kbBundleLink: 'Download Verified .zip',
      kbCertLink: 'Certificate',
      kbExportPcba: 'Export Verified PCBA Pack',
      kbFoldSummary: 'Details (5 Stages · Power Tree · Fab Sign-Off · Physical Closure · BOM Cost · Fix Plan)',
      kbFoldStages: '5-Stage Verification',
      kbFoldPowerTree: 'Power Tree & Analog RC SPICE',
      kbFoldFabSignOff: 'Fab Sign-Off Gate & Human Checklist',
      kbFoldFixPlan: 'Deterministic Fix Plan (Physics Formulas)',
      kbFoldBomOpt: 'JLCPCB BOM Cost & Basic-Swap Optimizer',
      kbFoldAutoBoard: 'Automatic PCB EMC / PI Audit',
      kbFoldClosure: 'Physical Closure (3D Mechanical Fit & Post-Layout Parasitics)',
      kbFoldHistory: 'Native Agent Same-Board Comparison',
      kbFoldAgentLog: 'Native Agent Output Summary',
      kbFoldPrompt: 'Encapsulated AI Run Prompt (drop-and-run)',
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
      ariaBoardSelect: 'Switch board',
      ariaKanbanPanel: 'Minimal AI Hardware Board',
      ariaAgentSelect: 'Select local native Agent',
      ariaSkillSelect: 'Select companion Skill',
      titleEnginePill: 'Local JLCEDA Pro CLI & Dual-MCP status',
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
    document.querySelectorAll('[data-i18n-aria]').forEach(function(el) {
      var k = el.getAttribute('data-i18n-aria');
      if (k && dict[k]) el.setAttribute('aria-label', dict[k]);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(function(el) {
      var k = el.getAttribute('data-i18n-title');
      if (k && dict[k]) el.setAttribute('title', dict[k]);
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
    if (typeof renderNativeAgentSelect === 'function') renderNativeAgentSelect();
    if (typeof renderSkillSelect === 'function') renderSkillSelect();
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
    });
    if ($('moreMenu')) $('moreMenu').open = false;
    if ($('mode-kanban')) $('mode-kanban').classList.toggle('hidden', mode !== 'kanban');
    $('mode-workspace').classList.toggle('hidden', mode !== 'workspace');
    $('mode-benchmark').classList.toggle('hidden', mode !== 'benchmark');
    if ($('subViewBar')) {
      $('subViewBar').classList.toggle('hidden', mode === 'kanban');
      if ($('subViewTitle')) {
        var isEn = state.lang === 'en';
        $('subViewTitle').textContent = mode === 'workspace'
          ? (isEn ? 'Engineering Toolbox' : '工程调试工具箱')
          : (mode === 'benchmark' ? (isEn ? 'MCP Integration & Benchmarks' : 'MCP 接入与基准校准') : '');
      }
    }
    if (mode === 'benchmark' && state.overview) {
      setTimeout(function() { renderAnalyticsCharts(state.overview); }, 40);
    }
    if (mode === 'kanban') renderKanbanBoard();
  }
  $('mainModeTabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.tab');
    if (btn) switchMainMode(btn.getAttribute('data-mode'));
  });
  if ($('backToKanbanBtn')) {
    $('backToKanbanBtn').addEventListener('click', function() { switchMainMode('kanban'); });
  }
  document.addEventListener('click', function(e) {
    var mm = $('moreMenu');
    if (mm && mm.open && !mm.contains(e.target)) mm.open = false;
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

  function buildDropAndRunPrompt(ws, sc, isEn) {
    var hasPhoto = ws.photos && ws.photos.length > 0;
    var targetPath = ws.eprj3Path || (hasPhoto ? ws.photos[0].filename : ws.name);
    var lines = isEn
      ? [
          'Use EDA-Bench MCP prompt [drop-and-run] on hardware target: ' + ws.name,
          'Target: ' + targetPath + (ws.contractId ? (' (contractId: ' + ws.contractId + ')') : ''),
          '1. Call eda_doctor to confirm JLCEDA Pro CLI health and 0 leaked sessions.',
          ws.eprj3Path
            ? '2. Call eda_verify_board with { "projectPath": "' + ws.eprj3Path + '", "includePcb": true, "verifyLcsc": true }.'
            : '2. Call eda_reconcile_photo / eda_verify_board with the latest board photo + live LCSC verification.',
          '3. Enforce eda_check_decisions before any edit; call eda_locate_in_editor if JLCEDA Pro GUI is open.',
          '4. Fix root-cause blockers until overallGate === "READY", verify eda_verify_ledger, and return a 5-line verdict.',
        ]
      : [
          '请使用 EDA-Bench MCP 的 [drop-and-run] 提示词自动完成该板卡的全链路验证与修复：' + ws.name,
          '输入目标：' + targetPath + (ws.contractId ? ('（参考契约：' + ws.contractId + '）') : ''),
          '1. 调用 eda_doctor 确认嘉立创 EDA CLI 就绪且无残留无头会话；',
          ws.eprj3Path
            ? '2. 调用 eda_verify_board（projectPath: "' + ws.eprj3Path + '", includePcb: true, verifyLcsc: true）跑完五层体检与立创真值；'
            : '2. 调用 eda_reconcile_photo / eda_verify_board 对该板实拍图完成丝印与 BOM 核销及立创库存校验；',
          '3. 修改任何元件或网络前先经 eda_check_decisions 护栏，若桌面端已打开则调用 eda_locate_in_editor 高亮报错位置；',
          '4. 修复所有阻断项直至 overallGate === "READY"，验签 eda_verify_ledger 后输出极简 5 行结论。',
        ];
    if (sc && sc.blockingIssues && sc.blockingIssues.length > 0) {
      lines.push((isEn ? 'Current blockers: ' : '当前已知阻断项：') + sc.blockingIssues.slice(0, 3).map(function(b) { return b.code || b.message || String(b); }).join('; '));
    }
    return lines.join('\\n');
  }

  function renderKanbanBoard() {
    var isEn = state.lang === 'en';
    if (!$('kbBoardSelect')) return;
    var entries = state.workspaces || [];

    // 1. Minimal Topbar Engine Status Pill
    if (state.overview && state.overview.cli && $('kbEngineText')) {
      var cli = state.overview.cli;
      var shortVer = String(cli.version || '4.1.148').replace(/^v/i, '').split('.').slice(0, 3).join('.');
      $('kbEngineText').textContent = (cli.ok || cli.available)
        ? ('v' + shortVer + ' · MCP')
        : (isEn ? 'Offline · MCP' : '离线 · MCP');
      if ($('kbEngineDot')) {
        $('kbEngineDot').className = 'kb-dot ' + ((cli.ok || cli.available) ? 'ok' : 'warn');
      }
    }

    // 2. Compact Board Selector Dropdown
    var active = getActiveEntry();
    var activeId = active ? active.workspace.id : null;
    $('kbBoardSelect').innerHTML = entries.map(function(e) {
      var ws = e.workspace;
      var gate = e.scorecard ? e.scorecard.overallGate : 'IN_PROGRESS';
      var icon = gate === 'READY' ? '✓ ' : (gate === 'ACTION_REQUIRED' ? '! ' : '• ');
      return '<option value="' + esc(ws.id) + '"' + (ws.id === activeId ? ' selected' : '') + '>' + icon + esc(ws.name) + '</option>';
    }).join('');

    if (!active) return;
    var ws = active.workspace;
    var sc = active.scorecard || { overallGate: 'IN_PROGRESS', blockingIssues: [], stages: [], agentFixPrompt: '' };

    // 3. Left Card: Pure Visual Preview
    $('kbBoardName').textContent = ws.name;
    $('kbKindChip').textContent = ws.kind === 'eprj3'
      ? (isEn ? '.eprj3' : '.eprj3 工程')
      : (isEn ? 'Real-Board' : '实板契约');

    var visParts = [];
    if (ws.truth && (ws.truth.topSvgUrl || ws.truth.bottomSvgUrl)) {
      var frames = '';
      if (ws.truth.topSvgUrl) frames += '<a class="kb-visual-frame" href="' + esc(ws.truth.topSvgUrl) + '" target="_blank" rel="noopener" style="text-decoration:none;"><img src="' + esc(ws.truth.topSvgUrl) + '" alt="PCB Top" /><div class="kb-visual-cap">Top</div></a>';
      if (ws.truth.bottomSvgUrl) frames += '<a class="kb-visual-frame" href="' + esc(ws.truth.bottomSvgUrl) + '" target="_blank" rel="noopener" style="text-decoration:none;"><img src="' + esc(ws.truth.bottomSvgUrl) + '" alt="PCB Bottom" /><div class="kb-visual-cap">Bottom</div></a>';
      visParts.push('<div class="kb-visual-grid">' + frames + '</div>');
    }
    if (ws.photos && ws.photos.length > 0) {
      visParts.push('<a class="kb-visual-frame" href="' + esc(ws.photos[0].url) + '" target="_blank" rel="noopener" style="text-decoration:none;"><img src="' + esc(ws.photos[0].url) + '" alt="Board Photo" /><div class="kb-visual-cap">' + esc(ws.photos[0].filename) + '</div></a>');
    }
    if (ws.truth && ws.truth.waveformSvgUrl) {
      visParts.push('<a class="kb-visual-frame kb-wave-frame" href="' + esc(ws.truth.waveformSvgUrl) + '" target="_blank" rel="noopener" style="text-decoration:none;"><img src="' + esc(ws.truth.waveformSvgUrl) + '" alt="SPICE Waveform" /><div class="kb-visual-cap">SPICE (NGspice)</div></a>');
    }
    var bomLen = ws.truth && ws.truth.bom ? ws.truth.bom.length : 0;
    if (visParts.length === 0) {
      visParts.push(
        '<div class="kb-empty-visual">'
        + '<div style="font-weight:700;font-size:14px;">' + (isEn ? 'Waiting for AI visual output' : '等待 AI 输出 PCB 实景或波形') + '</div>'
        + '<div class="sub" style="margin-top:6px;">' + (isEn ? 'Drop a file above or click "Copy AI Prompt" to let your AI Agent run.' : '在上方拖入文件，或点「复制 AI 提示词」交给 AI 运行即可自动刷新。') + '</div>'
        + '</div>'
      );
    }
    $('kbVisualMeta').textContent = bomLen > 0 ? (bomLen + (isEn ? ' parts' : ' 颗器件')) : '';
    $('kbVisualBody').innerHTML = visParts.join('');

    // 4. Right Card: Minimal Verdict & Blockers Only
    $('kbVerdictPill').innerHTML = badge(sc.overallGate);
    var auditSnap = ws.latestAudit || ws.latestDesign || null;
    var dispScore = typeof sc.compositeScore === 'number'
      ? sc.compositeScore
      : (auditSnap && auditSnap.score != null ? auditSnap.score : null);
    var scoreNum = dispScore != null ? (dispScore + '/100') : '—';
    $('kbScoreNum').textContent = scoreNum;
    $('kbScoreNum').style.color = sc.overallGate === 'READY'
      ? 'var(--pass-fg)'
      : (sc.overallGate === 'ACTION_REQUIRED' ? 'var(--fail-fg)' : 'var(--emerald)');
    var certHref = (auditSnap && auditSnap.certificateUrl) || (ws.truth && ws.truth.certificateUrl) || '';
    if ($('kbCertLink')) {
      if (certHref) {
        $('kbCertLink').href = certHref;
        $('kbCertLink').classList.remove('hidden');
      } else {
        $('kbCertLink').classList.add('hidden');
      }
    }

    var blockers = sc.blockingIssues || [];
    var detailedLayerFindings = [];
    if (auditSnap && Array.isArray(auditSnap.layers)) {
      auditSnap.layers.forEach(function(l) {
        if (l.verdict === 'FAIL' || l.verdict === 'ERROR') {
          var lf = Array.isArray(l.findings) ? l.findings.filter(function(f) {
            var sv = String(f.severity || '').toLowerCase();
            return sv === 'error' || sv === 'fail' || sv === 'fatal' || sv === 'warn' || sv === 'warning';
          }) : [];
          if (lf.length > 0) {
            lf.slice(0, 4).forEach(function(f) {
              detailedLayerFindings.push({
                code: f.code || l.layer,
                layer: l.layer,
                severity: f.severity || l.verdict,
                message: f.message || l.summary,
                location: f.location,
                rawLog: typeof f.rawLog === 'string' ? f.rawLog : undefined,
              });
            });
          } else {
            detailedLayerFindings.push({
              code: l.layer,
              layer: l.layer,
              severity: l.verdict,
              message: l.summary,
            });
          }
        }
      });
    }
    var nonDesignBlockers = blockers
      .map(function(b) {
        return typeof b === 'string' ? { code: 'BLOCKER', severity: 'FAIL', message: b } : b;
      })
      .filter(function(b) {
        if (b.stage === 'design' || b.stage === 'design_audit') return false;
        if (detailedLayerFindings.length > 0 && typeof b.message === 'string' && b.message.indexOf('[设计稿未通过]') === 0) return false;
        return true;
      });
    var riskCards = detailedLayerFindings.length > 0
      ? detailedLayerFindings.concat(nonDesignBlockers)
      : blockers;
    if (riskCards.length > 0) {
      $('kbRisksBody').innerHTML = riskCards.slice(0, 6).map(function(b) {
        var ex = __edaExplainDiag(b, isEn);
        var svLow = String(b.severity || '').toLowerCase();
        var sevCls = (svLow === 'warn' || svLow === 'warning') ? 'warn' : 'risk';
        return '<div class="kb-item-card ' + sevCls + '">'
          + '<div class="kb-item-title"><span>' + esc(ex.title) + (ex.loc ? (' · ' + esc(ex.loc)) : '') + '</span>' + badge(b.severity || 'FAIL') + '</div>'
          + (ex.action ? ('<div class="diag-action">' + (isEn ? 'Next: ' : '处理建议：') + esc(ex.action) + '</div>') : '')
          + '<div class="kb-item-desc">' + esc(ex.desc) + '</div>'
          + __edaRenderDiagFold(ex, isEn)
          + '</div>';
      }).join('');
    } else {
      $('kbRisksBody').innerHTML = '<div class="kb-clean-line">'
        + (sc.overallGate === 'READY'
          ? (isEn ? 'All checks passed — ready for manufacturing.' : '全部检查通过，当前无阻断风险。')
          : (isEn ? 'No blockers yet — run your native Agent or copy the prompt above.' : '当前无阻断项，选本机原生 Agent 开跑或复制提示词即可开始验证。'))
        + '</div>';
    }

    // 5. Folded Details (closed by default)
    var stageTitleMap = isEn
      ? ['Design Audit (L1–L5)', 'LCSC BOM Truth', 'Decision Locks', 'PR Diff Gate', 'Real-Board AOI']
      : ['设计五层体检', '立创 BOM 真值', '决策防误改锁', '改版 PR 回归', '实板照片核销'];
    $('kbStepper').innerHTML = (sc.stages || []).map(function(st, idx) {
      return '<div class="kb-step-row"><span>' + esc(stageTitleMap[idx] || st.label || st.id) + '</span>' + badge(st.status) + '</div>';
    }).join('');

    var decCount = state.decisionsSnap && state.decisionsSnap.activeDecisions ? state.decisionsSnap.activeDecisions.length : 0;
    var ledgerOk = !state.decisionsSnap || state.decisionsSnap.ok !== false;
    var mcpToolsCnt = (state.ecosystem && state.ecosystem.mcpCapabilities && state.ecosystem.mcpCapabilities.counts && state.ecosystem.mcpCapabilities.counts.tools) || 24;
    var dualMcpCnt = mcpToolsCnt + 3;
    $('kbFoldMeta').textContent = isEn
      ? ('Locks: ' + decCount + '  |  SHA-256 Ledger: ' + (ledgerOk ? 'OK' : 'Alert') + '  |  Dual-MCP: ' + dualMcpCnt + ' tools')
      : ('决策锁 ' + decCount + ' 条  |  SHA-256 账本' + (ledgerOk ? '完好' : '告警') + '  |  双 MCP ' + dualMcpCnt + ' 工具');

    // 5a. Hydrate live v1.2 Sign-Off, PCBA Export Readiness & Intelligence Panels
    renderKanbanSignOffAndPcba(ws, sc, isEn);
    renderKanbanIntelligence(ws, isEn);
    hydrateWorkspaceV12Data(ws);

    // 5b. Folded Power Tree & Analog SPICE Card (read-only, shown when present)
    var pt = auditSnap && auditSnap.powerTree ? auditSnap.powerTree : null;
    if ($('kbPowerTreeBox') && $('kbPowerTreeTitle')) {
      if (pt && (pt.asciiTree || (pt.nodes && pt.nodes.length) || (pt.rcSimResults && pt.rcSimResults.length))) {
        var ptParts = [];
        if (pt.asciiTree) {
          ptParts.push('<pre class="kb-prompt-pre" style="margin:0 0 8px;">' + esc(pt.asciiTree) + '</pre>');
        }
        if (Array.isArray(pt.nodes) && pt.nodes.length) {
          var nodePills = pt.nodes.map(function(n) {
            var tjTxt = typeof n.estimatedTjC === 'number' ? (' · Tj ' + n.estimatedTjC.toFixed(1) + '°C') : '';
            var cls = n.thermalWarning ? 'badge-fail' : 'badge-pass';
            return '<span class="badge ' + cls + '" style="margin:0 6px 6px 0;">' + esc(n.designator + ' ' + n.partName + ' (' + n.inputRail + '→' + n.outputRail + ')' + tjTxt) + '</span>';
          }).join('');
          ptParts.push('<div style="display:flex;flex-wrap:wrap;margin-bottom:6px;">' + nodePills + '</div>');
        }
        if (Array.isArray(pt.rcSimResults) && pt.rcSimResults.length) {
          var rcRows = pt.rcSimResults.map(function(r) {
            var lbl = (r.resistorDesignator && r.capacitorDesignator)
              ? (r.resistorDesignator + '/' + r.capacitorDesignator + (r.kind ? (' (' + r.kind + ')') : ''))
              : (r.id || 'RC');
            return '<tr><td><code>' + esc(lbl) + '</code></td>'
              + '<td>' + Number(r.calculatedCutoffHz || 0).toFixed(1) + ' Hz</td>'
              + '<td>' + Number(r.simulatedCutoffHz || 0).toFixed(1) + ' Hz</td>'
              + '<td>' + Number(r.errorPct || 0).toFixed(2) + '%</td>'
              + '<td><code>' + esc(r.engine || 'analytical') + '</code></td>'
              + '<td>' + badge(r.passed ? 'PASS' : 'FAIL') + '</td></tr>';
          }).join('');
          ptParts.push('<table class="kb-history-table"><thead><tr><th>' + (isEn ? 'RC Stage' : 'RC 网络') + '</th><th>' + (isEn ? 'Calc f_c' : '理论 f_c') + '</th><th>' + (isEn ? 'Sim f_c' : '仿真 f_c') + '</th><th>' + (isEn ? 'Err' : '误差') + '</th><th>' + (isEn ? 'Engine' : '引擎') + '</th><th>' + (isEn ? 'Gate' : '判定') + '</th></tr></thead><tbody>' + rcRows + '</tbody></table>');
        }
        $('kbPowerTreeBox').innerHTML = ptParts.join('');
        $('kbPowerTreeBox').classList.remove('hidden');
        $('kbPowerTreeTitle').classList.remove('hidden');
      } else {
        $('kbPowerTreeBox').classList.add('hidden');
        $('kbPowerTreeTitle').classList.add('hidden');
      }
    }

    // 5c. Folded Fab Sign-Off & Human Checklist Card (clean instrument strip + plain Chinese + hidden raw English)
    var fab = auditSnap && auditSnap.fabSignOff ? auditSnap.fabSignOff : null;
    if ($('kbFabSignOffBox') && $('kbFabSignOffTitle')) {
      if (fab) {
        var dnpCnt = Array.isArray(fab.dnpLeakedInPnp) ? fab.dnpLeakedInPnp.length : 0;
        var slotCnt = Number(fab.slotHoleCount || 0);
        var rotCnt = Number(fab.nonOrthogonalCount || 0) + Number(fab.polarizedDriftCount || 0);
        var profileLabel = fab.profile === 'strict'
          ? (isEn ? 'strict' : '严格')
          : (fab.profile === 'automotive' ? (isEn ? 'automotive' : '车规') : (isEn ? 'desktop' : '常规'));
        var fabParts = [
          '<div class="kb-spec-strip">'
            + '<div class="kb-spec-cell">' + (isEn ? 'Gate' : '门禁') + '<strong class="' + (fab.passed ? 'ok' : 'fail') + '">' + (fab.passed ? (isEn ? 'PASS' : '通过') : (isEn ? 'FAIL' : '未过')) + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'Profile' : '降额档位') + '<strong>' + esc(profileLabel) + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'Proto' : '打样') + '<strong class="' + (fab.jlcFreeProtoEligible ? 'ok' : 'warn') + '">' + (fab.jlcFreeProtoEligible ? (isEn ? 'Free eligible' : '满足免费') : (isEn ? 'Paid' : '常规计费')) + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'DNP' : 'DNP 混入') + '<strong class="' + (dnpCnt > 0 ? 'fail' : '') + '">' + dnpCnt + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'Rot/Pol' : '旋偏/极性') + '<strong>' + rotCnt + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'G85 Slots' : '槽孔') + '<strong>' + slotCnt + '</strong></div>'
          + '</div>',
        ];
        if (Array.isArray(fab.findings) && fab.findings.length) {
          fabParts.push('<div class="kb-signoff-list" style="margin-bottom:8px;">' + fab.findings.slice(0, 5).map(function(f) {
            var ex = __edaExplainDiag(f, isEn);
            return '<div class="kb-signoff-item">'
              + '<div class="kb-signoff-head"><span class="kb-signoff-title">' + esc(ex.title) + '</span>' + badge(f.severity || 'WARN') + '</div>'
              + (ex.action ? ('<div class="diag-action">' + (isEn ? 'Next: ' : '处理建议：') + esc(ex.action) + '</div>') : '')
              + '<div class="kb-signoff-desc">' + esc(ex.desc) + '</div>'
              + __edaRenderDiagFold(ex, isEn)
              + '</div>';
          }).join('') + '</div>');
        }
        if (Array.isArray(fab.humanSignOffItems) && fab.humanSignOffItems.length) {
          var hsRows = fab.humanSignOffItems.map(function(h) {
            var partsTxt = (h.designators || []).join(', ');
            var ex = __edaExplainDiag({ code: h.id, message: h.requiredAction || h.reason, rawLog: h.reason && h.requiredAction && h.reason !== h.requiredAction ? (h.reason + '\\nAction: ' + h.requiredAction) : '' }, isEn);
            return '<div class="kb-signoff-item">'
              + '<div class="kb-signoff-head"><span class="kb-signoff-title">' + esc(ex.title) + '</span>' + (partsTxt ? ('<span class="kb-signoff-refs">' + esc(partsTxt) + '</span>') : '') + '</div>'
              + (!isEn && ex.action ? ('<div class="diag-action">处理建议：' + esc(ex.action) + '</div>') : '')
              + '<div class="kb-signoff-desc">' + esc(isEn ? (h.requiredAction || h.reason) : ex.desc) + '</div>'
              + (!isEn ? __edaRenderDiagFold(ex, false) : '')
              + '</div>';
          }).join('');
          fabParts.push('<div class="kb-signoff-list">' + hsRows + '</div>');
        } else {
          fabParts.push('<div class="sub">' + (isEn ? 'No extra manual sign-off items triggered.' : '未触发额外人工签核告警项。') + '</div>');
        }
        $('kbFabSignOffBox').innerHTML = fabParts.join('');
        $('kbFabSignOffBox').classList.remove('hidden');
        $('kbFabSignOffTitle').classList.remove('hidden');
      } else {
        $('kbFabSignOffBox').classList.add('hidden');
        $('kbFabSignOffTitle').classList.add('hidden');
      }
    }

    var promptTxt = buildDropAndRunPrompt(ws, sc, isEn);
    state.currentAiPrompt = promptTxt;
    if ($('kbPromptPreview')) $('kbPromptPreview').textContent = promptTxt;

    // 6. Native Agent Attribution (quiet 1-line strip + verified bundle download + folded output tail)
    var nrun = ws.latestNativeAgentRun || null;
    if ($('kbBundleLink')) {
      if (nrun && nrun.fixedBundleUrl) {
        $('kbBundleLink').href = nrun.fixedBundleUrl;
        $('kbBundleLink').classList.remove('hidden');
      } else {
        $('kbBundleLink').classList.add('hidden');
      }
    }
    if ($('kbAgentMeta')) {
      if (nrun) {
        var sec = (Number(nrun.durationMs || 0) / 1000).toFixed(1) + 's';
        var tokTotal = Number(nrun.inputTokens || 0) + Number(nrun.outputTokens || 0);
        var tokPart = tokTotal > 0 ? (' · ' + tokTotal + ' tok') : '';
        var skillPart = nrun.skillLabel ? (' · Skill:' + nrun.skillLabel) : '';
        var modLen = Array.isArray(nrun.modifiedFiles) ? nrun.modifiedFiles.length : 0;
        var modPart = modLen > 0 ? (isEn ? (' · ' + modLen + ' edited') : (' · 改动 ' + modLen + ' 文件')) : '';
        var deltaPart = (typeof nrun.beforeScore === 'number' && typeof nrun.afterScore === 'number' && nrun.beforeScore !== nrun.afterScore)
          ? (' · ' + nrun.beforeScore + '→' + nrun.afterScore)
          : '';
        var exitPart = nrun.timedOut ? ' · TIMEOUT' : (nrun.exitCode === 0 ? '' : (' · exit ' + nrun.exitCode));
        $('kbAgentMeta').textContent = (isEn ? 'Native Agent: ' : '执行引擎：') + nrun.agentName + skillPart + ' · ' + sec + tokPart + modPart + deltaPart + exitPart;
        $('kbAgentMeta').classList.remove('hidden');
      } else {
        $('kbAgentMeta').classList.add('hidden');
      }
    }
    if ($('kbAgentLogBox') && $('kbAgentLogTitle')) {
      var modList = (nrun && Array.isArray(nrun.modifiedFiles) && nrun.modifiedFiles.length)
        ? ((isEn ? 'Modified in sandbox: ' : '沙箱内已修改文件：') + nrun.modifiedFiles.join(', ') + '\\n\\n')
        : '';
      var rawLogTxt = nrun ? (modList + [nrun.stderrTail || '', nrun.stdoutTail || ''].filter(Boolean).join('\\n---\\n')) : '';
      if (rawLogTxt) {
        var zhBrief = isEn
          ? ((nrun.exitCode === 0 ? 'Native agent exited cleanly.' : ('Native agent exited with code ' + nrun.exitCode + '.')) + (nrun.modifiedFiles && nrun.modifiedFiles.length ? (' Edited ' + nrun.modifiedFiles.length + ' file(s).') : ''))
          : ((nrun.exitCode === 0 ? '原生 Agent 执行完成，退出码为 0。' : ('原生 Agent 返回异常退出码 ' + nrun.exitCode + '。')) + ' ' + __edaTranslateRawZh(nrun.stderrTail || nrun.stdoutTail || ''));
        $('kbAgentLogBox').innerHTML = '<div class="kb-signoff-desc" style="margin-top:0;">' + esc(zhBrief) + '</div>'
          + __edaRenderLogFold(rawLogTxt, isEn, '查看完整原始运行日志', 'Show full stdout/stderr log');
        $('kbAgentLogBox').classList.remove('hidden');
        $('kbAgentLogTitle').classList.remove('hidden');
      } else {
        $('kbAgentLogBox').classList.add('hidden');
        $('kbAgentLogTitle').classList.add('hidden');
      }
    }

    // 7. Folded Multi-Native-Agent Same-Board Comparison Table
    var hist = Array.isArray(ws.nativeAgentHistory) && ws.nativeAgentHistory.length
      ? ws.nativeAgentHistory
      : (nrun ? [nrun] : []);
    if ($('kbAgentHistoryBox') && $('kbAgentHistoryTitle')) {
      if (hist.length > 0) {
        var bestScore = Math.max.apply(null, hist.map(function(h) { return typeof h.afterScore === 'number' ? h.afterScore : -1; }));
        var rowsHtml = hist.map(function(h) {
          var s = typeof h.afterScore === 'number'
            ? ((typeof h.beforeScore === 'number' && h.beforeScore !== h.afterScore) ? (h.beforeScore + '→' + h.afterScore) : String(h.afterScore))
            : '—';
          var isBest = typeof h.afterScore === 'number' && h.afterScore === bestScore && bestScore >= 0;
          var tok = Number(h.inputTokens || 0) + Number(h.outputTokens || 0);
          var modCnt = Array.isArray(h.modifiedFiles) ? h.modifiedFiles.length : 0;
          var zipCell = h.fixedBundleUrl
            ? ('<a href="' + esc(h.fixedBundleUrl) + '" download style="color:var(--emerald);font-weight:600;text-decoration:none;">.zip</a>')
            : '—';
          var skillBadge = h.skillLabel
            ? (' <span class="chip">Skill: ' + esc(h.skillLabel) + '</span>')
            : '';
          return '<tr>'
            + '<td><strong>' + esc(h.agentName) + '</strong>' + skillBadge + (h.exitCode !== 0 ? (' <span class="sub">(exit ' + h.exitCode + ')</span>') : '') + '</td>'
            + '<td>' + (h.verdict ? badge(h.verdict) : '—') + '</td>'
            + '<td class="' + (isBest ? 'kb-history-best' : '') + '">' + esc(s) + '</td>'
            + '<td>' + modCnt + '</td>'
            + '<td>' + (Number(h.durationMs || 0) / 1000).toFixed(1) + 's</td>'
            + '<td>' + (tok > 0 ? tok : '—') + '</td>'
            + '<td>' + zipCell + '</td>'
            + '</tr>';
        }).join('');
        $('kbAgentHistoryBox').innerHTML = '<table class="kb-history-table"><thead><tr>'
          + '<th>Agent</th><th>' + (isEn ? 'Verdict' : '裁决') + '</th><th>' + (isEn ? 'Score' : '得分') + '</th>'
          + '<th>' + (isEn ? 'Edits' : '改动') + '</th><th>' + (isEn ? 'Time' : '耗时') + '</th>'
          + '<th>Tokens</th><th>' + (isEn ? 'Bundle' : '产物') + '</th>'
          + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>';
        $('kbAgentHistoryBox').classList.remove('hidden');
        $('kbAgentHistoryTitle').classList.remove('hidden');
      } else {
        $('kbAgentHistoryBox').classList.add('hidden');
        $('kbAgentHistoryTitle').classList.add('hidden');
      }
    }
  }

  function renderSkillSelect() {
    var sel = $('kbSkillSelect');
    if (!sel) return;
    var isEn = state.lang === 'en';
    var prev = sel.value;
    sel.innerHTML =
      '<option value="">' + (isEn ? 'Skill: None' : '无 Skill') + '</option>' +
      '<option value="skills/eda-bench-verify/SKILL.md">Skill: eda-bench-verify</option>';
    if (prev) sel.value = prev;
  }

  function renderNativeAgentSelect() {
    var sel = $('kbAgentSelect');
    var btn = $('kbRunAgentBtn');
    if (!sel) return;
    var isEn = state.lang === 'en';
    var agents = state.nativeAgents || [];
    var avail = agents.filter(function(a) { return a.available; });
    if (!avail.length) {
      sel.innerHTML = '<option value="">' + (isEn ? 'No local CLI Agent' : '未检测到本地 Agent') + '</option>';
      if (btn) btn.disabled = true;
      return;
    }
    var prev = sel.value;
    sel.innerHTML = avail.map(function(a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.displayName) + '</option>';
    }).join('');
    if (prev && avail.some(function(a) { return a.id === prev; })) sel.value = prev;
    if (btn && !state.nativeAgentRunning) btn.disabled = false;
  }

  async function refreshNativeAgents() {
    try {
      var r = await fetch('/api/native-agents', { cache: 'no-store' });
      if (!r.ok) return;
      var j = await r.json();
      state.nativeAgents = j.agents || [];
      renderNativeAgentSelect();
    } catch (e) {}
  }

  if ($('kbRunAgentBtn')) {
    $('kbRunAgentBtn').addEventListener('click', async function() {
      var active = getActiveEntry();
      var agentId = $('kbAgentSelect') ? $('kbAgentSelect').value : '';
      if (!active || !agentId) {
        showToast(state.lang === 'en' ? 'No native Agent CLI selected' : '未选择可用的本地原生 Agent', 'copper');
        return;
      }
      var btn = $('kbRunAgentBtn');
      var st = $('kbDropStatus');
      state.nativeAgentRunning = true;
      btn.disabled = true;
      if (st) {
        st.classList.remove('hidden');
        st.textContent = state.lang === 'en' ? ('Starting ' + agentId + ' in sandbox...') : ('正在隔离沙箱启动 ' + agentId + '...');
      }
      var skillPath = $('kbSkillSelect') ? ($('kbSkillSelect').value || undefined) : undefined;
      try {
        var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/run-native-agent', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: agentId, skillPath: skillPath, includePcb: true, verifyLcsc: true }),
        });
        var j = await res.json();
        if (!res.ok || !j.ok) {
          throw new Error(j.error || ('HTTP ' + res.status));
        }
        var es = new EventSource('/api/events/' + encodeURIComponent(j.jobId));
        es.addEventListener('stage', function(ev) {
          try {
            var d = JSON.parse(ev.data);
            var msg = d.payload && d.payload.message ? d.payload.message : '';
            if (st && msg) st.textContent = msg;
          } catch (e) {}
        });
        es.addEventListener('done', async function() {
          es.close();
          state.nativeAgentRunning = false;
          btn.disabled = false;
          if (st) st.textContent = state.lang === 'en' ? 'Done — judged deterministically' : '已完成原生 Agent 运行与确定性裁决';
          showToast(state.lang === 'en' ? (j.agentName + ' finished & judged') : (j.agentName + ' 已跑完并完成客观裁决'));
          await refreshAll(active.workspace.id);
        });
        es.addEventListener('error', function(ev) {
          es.close();
          state.nativeAgentRunning = false;
          btn.disabled = false;
          var errMsg = state.lang === 'en' ? 'Native agent run failed' : '原生 Agent 运行异常';
          try {
            if (ev && ev.data) {
              var ed = JSON.parse(ev.data);
              if (ed.payload && ed.payload.message) errMsg = ed.payload.message;
            }
          } catch (e) {}
          if (st) st.textContent = errMsg;
          showToast(errMsg, 'err');
        });
      } catch (err) {
        state.nativeAgentRunning = false;
        btn.disabled = false;
        var m = err && err.message ? err.message : String(err);
        if (st) st.textContent = m;
        showToast(m, 'err');
      }
    });
  }

  if ($('kbBoardSelect')) {
    $('kbBoardSelect').addEventListener('change', function(e) {
      if (e.target.value) selectWorkspace(e.target.value);
    });
  }

  function wsCacheKey(ws) {
    return ws ? (ws.id + '@' + (ws.updatedAt || '')) : '';
  }

  function hydrateWorkspaceV12Data(ws) {
    if (!ws || !ws.id) return;
    var key = wsCacheKey(ws);
    if (state.inflightExtra[key]) return;
    var needSignOff = !state.signOffCache[key] && Boolean(ws.eprj3Path || (ws.latestAudit && ws.latestAudit.fabSignOff));
    var needIntel = !state.intelCache[key] && Boolean(ws.latestAudit || ws.eprj3Path || (ws.truth && ws.truth.bom && ws.truth.bom.length));
    if (!needSignOff && !needIntel) return;
    state.inflightExtra[key] = true;
    var tasks = [];
    if (needSignOff) {
      tasks.push(fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/signoff', { cache: 'no-store' })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(j) { if (j && j.ok) state.signOffCache[key] = j; })
        .catch(function() {}));
    }
    if (needIntel) {
      tasks.push(fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/intelligence', { cache: 'no-store' })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(j) { if (j && j.ok) state.intelCache[key] = j; })
        .catch(function() {}));
    }
    Promise.all(tasks).finally(function() {
      delete state.inflightExtra[key];
      var cur = getActiveEntry();
      if (cur && cur.workspace.id === ws.id) {
        renderKanbanSignOffAndPcba(cur.workspace, cur.scorecard, state.lang === 'en');
        renderKanbanIntelligence(cur.workspace, state.lang === 'en');
      }
    });
  }

  function renderKanbanSignOffAndPcba(ws, sc, isEn) {
    var key = wsCacheKey(ws);
    var live = state.signOffCache[key] || null;
    var auditSnap = ws.latestAudit || null;
    var so = (live && live.signOffEvaluation) || (auditSnap && auditSnap.signOffEvaluation) || null;
    var fp = (live && live.boardFingerprint) || (auditSnap && auditSnap.boardFingerprint) || '';
    var fpShort = fp ? fp.slice(0, 12) : '';
    var elig = (live && live.pcbaReleaseEligibility) || null;
    var fab = auditSnap && auditSnap.fabSignOff ? auditSnap.fabSignOff : null;

    var exportBtn = $('kbExportPcbaBtn');
    var gateRow = $('kbPcbaGateRow');
    if (exportBtn) {
      if (ws.eprj3Path) {
        exportBtn.classList.remove('hidden');
        var isReady = Boolean(elig && elig.allowed);
        exportBtn.classList.toggle('primary', isReady);
      } else {
        exportBtn.classList.add('hidden');
      }
    }
    if (gateRow) {
      if (ws.eprj3Path && (elig || so || fab)) {
        var st = elig ? elig.status : (so ? (so.effectiveGateStatus === 'PASS' ? 'READY' : (so.effectiveGateStatus === 'ERROR' ? 'BLOCKED_ERROR' : (so.effectiveGateStatus === 'NEEDS_SIGN_OFF' ? 'NEEDS_SIGN_OFF' : 'BLOCKED_FAIL'))) : (fab && fab.gateStatus === 'NEEDS_SIGN_OFF' ? 'NEEDS_SIGN_OFF' : 'BLOCKED_FAIL'));
        var cls = st === 'READY' ? 'is-ready' : (st === 'NEEDS_SIGN_OFF' ? 'is-warn' : 'is-fail');
        var lbl = st === 'READY'
          ? (isEn ? 'PCBA Release Ready — verified Gerber + clean BOM/PnP + receipt' : '可导出已验签 PCBA 投板包（含去 DNP 坐标与签核回执）')
          : st === 'NEEDS_SIGN_OFF'
            ? (isEn ? 'Pending human sign-off before PCBA export' : '待完成人工签核后即可导出 PCBA 投板包')
            : st === 'BLOCKED_ERROR'
              ? (isEn ? 'Blocked (ERROR): sign-off ledger or audit integrity alert' : '已阻断（ERROR）：签核账本损坏或环境异常')
              : (isEn ? 'Hard blocked: fix errors or export Gerber/BOM/PnP first' : '硬阻断：存在未修复错误或缺少 Gerber/BOM/PnP 制造文件');
        var fpChip = fpShort ? ('<span class="kb-signoff-fp">SHA-256: ' + esc(fpShort) + '</span>') : '';
        gateRow.className = 'kb-pcba-gate ' + cls;
        gateRow.innerHTML = '<span>' + esc(lbl) + '</span>' + fpChip;
      } else {
        gateRow.className = 'kb-pcba-gate hidden';
      }
    }

    var panel = $('kbSignOffPanel');
    if (!panel) return;
    var effStatus = so ? so.effectiveGateStatus : (fab && fab.gateStatus === 'NEEDS_SIGN_OFF' ? 'NEEDS_SIGN_OFF' : null);
    var pendingItems = so && Array.isArray(so.pendingItems) ? so.pendingItems : (fab && Array.isArray(fab.humanSignOffItems) ? fab.humanSignOffItems : []);
    var acceptedIds = {};
    if (so && Array.isArray(so.acceptedAcks)) so.acceptedAcks.forEach(function(a) { acceptedIds[a.itemId] = a; });
    var allItems = (fab && Array.isArray(fab.humanSignOffItems) && fab.humanSignOffItems.length) ? fab.humanSignOffItems : pendingItems;

    if (effStatus === 'ERROR') {
      panel.className = 'kb-signoff-panel is-err';
      panel.innerHTML = '<div class="kb-signoff-panel-head"><strong>' + (isEn ? 'Sign-Off Ledger Integrity Error' : '签核账本完整性告警') + '</strong>' + badge('ERROR') + '</div>'
        + '<div class="kb-signoff-desc">' + esc((so && (so.ledgerError || so.summary)) || 'Ledger verification failed.') + '</div>';
      return;
    }
    if (effStatus !== 'NEEDS_SIGN_OFF' || allItems.length === 0) {
      panel.className = 'kb-signoff-panel hidden';
      panel.innerHTML = '';
      return;
    }

    var prevBy = ($('kbSignOffBy') && $('kbSignOffBy').value) || '';
    var prevRat = ($('kbSignOffRationale') && $('kbSignOffRationale').value) || '';
    var rowsHtml = allItems.map(function(item) {
      var ack = acceptedIds[item.id] || null;
      var ex = __edaExplainDiag({ code: item.id, message: item.requiredAction || item.reason }, isEn);
      var refs = (item.designators || []).join(', ');
      return '<div class="kb-signoff-ack-row">'
        + '<div class="kb-signoff-ack-info">'
          + '<div class="kb-signoff-title">' + esc(ex.title) + (refs ? (' <span class="kb-signoff-refs">' + esc(refs) + '</span>') : '') + '</div>'
          + '<div class="kb-signoff-desc">' + esc(isEn ? (item.requiredAction || item.reason) : (ex.action || ex.desc)) + '</div>'
        + '</div>'
        + (ack
          ? ('<span class="badge badge-pass">' + esc(isEn ? ('Signed · ' + ack.signedBy) : ('已签 · ' + ack.signedBy)) + '</span>')
          : ('<button type="button" class="btn sm primary" data-signoff-item="' + esc(item.id) + '">' + (isEn ? 'Confirm Sign-Off' : '确认签核') + '</button>'))
      + '</div>';
    }).join('');

    panel.className = 'kb-signoff-panel';
    panel.innerHTML =
      '<div class="kb-signoff-panel-head">'
        + '<strong>' + (isEn ? 'Human Engineering Sign-Off' : '人工签核确认') + '</strong>'
        + '<span class="kb-signoff-fp">' + (fpShort ? (isEn ? ('Board ' + fpShort + ' · auto-invalidates on edit') : ('板卡指纹 ' + fpShort + ' · 改板自动失效')) : '') + '</span>'
      + '</div>'
      + '<div class="kb-signoff-form">'
        + '<input type="text" id="kbSignOffBy" value="' + esc(prevBy) + '" placeholder="' + (isEn ? 'Signer name (e.g. Leo)' : '签核工程师姓名') + '" aria-label="' + (isEn ? 'Signer name' : '签核工程师姓名') + '" />'
        + '<input type="text" id="kbSignOffRationale" value="' + esc(prevRat) + '" placeholder="' + (isEn ? 'Engineering rationale (required)' : '工程确认依据（必填）') + '" aria-label="' + (isEn ? 'Sign-off rationale' : '工程确认依据') + '" />'
      + '</div>'
      + rowsHtml;

    panel.querySelectorAll('button[data-signoff-item]').forEach(function(btn) {
      btn.addEventListener('click', async function() {
        var itemId = btn.getAttribute('data-signoff-item');
        var signedBy = ($('kbSignOffBy') ? $('kbSignOffBy').value : '').trim();
        var rationale = ($('kbSignOffRationale') ? $('kbSignOffRationale').value : '').trim();
        if (!signedBy || !rationale) {
          showToast(isEn ? 'Please enter signer name and rationale' : '请先填写签核人姓名与工程确认依据', 'copper');
          return;
        }
        btn.disabled = true;
        try {
          var r = await fetch('/api/workspaces/' + encodeURIComponent(ws.id) + '/signoff', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ itemId: itemId, signedBy: signedBy, rationale: rationale }),
          });
          var j = await r.json();
          if (!r.ok || !j.ok) {
            btn.disabled = false;
            showToast(j.error || ('HTTP ' + r.status), 'err');
            return;
          }
          delete state.signOffCache[key];
          var nextWs = j.workspace || ws;
          state.signOffCache[wsCacheKey(nextWs)] = j;
          renderKanbanSignOffAndPcba(nextWs, j.scorecard, isEn);
          showToast(isEn ? ('Signed off ' + itemId) : ('已完成人工签核：' + itemId));
          await refreshAll(ws.id);
        } catch (err) {
          btn.disabled = false;
          showToast(String(err), 'err');
        }
      });
    });
  }

  function renderKanbanIntelligence(ws, isEn) {
    var key = wsCacheKey(ws);
    var intel = state.intelCache[key] || null;
    var la = ws.latestAudit || null;
    var fixPlan = (intel && intel.fixPlan) || (la && la.fixPlan) || null;
    var bomOpt = (intel && intel.bomOptimization) || (la && la.bomOptimization) || null;
    var autoBoard = (intel && intel.autoBoardAudit) || (la && la.autoBoardAudit) || null;

    var fixFold = $('kbFixPlanFold'), fixBox = $('kbFixPlanBox');
    if (fixFold && fixBox) {
      if (fixPlan && Array.isArray(fixPlan.actions) && fixPlan.actions.length > 0) {
        fixFold.classList.remove('hidden');
        fixBox.innerHTML = '<div class="sub" style="margin-bottom:8px;">' + esc(fixPlan.summaryZh || '') + '</div>'
          + fixPlan.actions.slice(0, 8).map(function(a) {
            var pCls = a.priority === 'P0_BLOCKER' ? 'badge-fail' : (a.priority === 'P1_HIGH' ? 'badge-warn' : 'badge-pass');
            return '<div class="kb-signoff-item">'
              + '<div class="kb-signoff-head"><span class="kb-signoff-title">' + esc(a.titleZh) + '</span><span class="badge ' + pCls + '">' + esc(a.priority) + '</span></div>'
              + (a.formula ? ('<div class="kb-formula">' + esc(a.formula) + '</div>') : '')
              + (a.recommendedValue ? ('<div class="diag-action">' + (isEn ? 'Target: ' : '推荐规格：') + esc(a.recommendedValue) + '</div>') : '')
              + '<div class="kb-signoff-desc">' + esc((a.stepsZh || []).join(' ')) + '</div>'
            + '</div>';
          }).join('');
      } else {
        fixFold.classList.add('hidden');
      }
    }

    var bomFold = $('kbBomOptFold'), bomBox = $('kbBomOptBox');
    if (bomFold && bomBox) {
      if (bomOpt && bomOpt.beforeBatchCosts && Array.isArray(bomOpt.beforeBatchCosts.tiers)) {
        bomFold.classList.remove('hidden');
        var tierRows = bomOpt.beforeBatchCosts.tiers.map(function(bt, i) {
          var at = bomOpt.afterBatchCosts && bomOpt.afterBatchCosts.tiers ? bomOpt.afterBatchCosts.tiers[i] : bt;
          var save = Math.max(0, Number(bt.totalAssemblyDeltaUsd || 0) - Number((at && at.totalAssemblyDeltaUsd) || 0));
          return '<tr><td>' + bt.quantity + ' pcs</td><td>$' + Number(bt.totalAssemblyDeltaUsd).toFixed(2) + '</td><td>$' + Number((at && at.totalAssemblyDeltaUsd) || 0).toFixed(2) + '</td><td class="kb-history-best">-$' + save.toFixed(2) + '</td></tr>';
        }).join('');
        var subsHtml = (bomOpt.basicSubstitutions || []).slice(0, 6).map(function(s) {
          return '<div class="kb-signoff-item"><div class="kb-signoff-head"><span class="kb-signoff-title">' + esc((s.designators || []).join(', ')) + ' → Basic ' + esc(s.candidate && s.candidate.lcsc) + '</span><span class="badge badge-pass">-$' + Number(s.estimatedFeederFeeSavingsUsd || 0).toFixed(2) + '</span></div><div class="kb-signoff-desc">' + esc(s.rationale || '') + '</div></div>';
        }).join('');
        bomBox.innerHTML =
          '<div class="kb-spec-strip">'
            + '<div class="kb-spec-cell">' + (isEn ? 'Basic Swaps' : '基础库可替') + '<strong class="ok">' + (bomOpt.basicSubstitutions || []).length + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'Max Savings' : '最高可省') + '<strong class="ok">$' + Number(bomOpt.maxEstimatedSavingsUsd || 0).toFixed(2) + '</strong></div>'
            + '<div class="kb-spec-cell">' + (isEn ? 'Supply Risk' : '供应链风险') + '<strong class="' + (bomOpt.riskLevel === 'HIGH' ? 'fail' : (bomOpt.riskLevel === 'MEDIUM' ? 'warn' : 'ok')) + '">' + esc(bomOpt.riskLevel || 'LOW') + '</strong></div>'
          + '</div>'
          + '<div class="table-scroll"><table class="kb-history-table"><thead><tr><th>' + (isEn ? 'Batch' : '批量') + '</th><th>' + (isEn ? 'Before' : '优化前') + '</th><th>' + (isEn ? 'After' : '优化后') + '</th><th>' + (isEn ? 'Save' : '省费') + '</th></tr></thead><tbody>' + tierRows + '</tbody></table></div>'
          + (subsHtml ? ('<div class="kb-signoff-list" style="margin-top:8px;">' + subsHtml + '</div>') : '');
      } else {
        bomFold.classList.add('hidden');
      }
    }

    var abFold = $('kbAutoBoardFold'), abBox = $('kbAutoBoardBox');
    if (abFold && abBox) {
      if (autoBoard && autoBoard.status !== 'SKIPPED') {
        abFold.classList.remove('hidden');
        var mStrip = (autoBoard.ruleMetrics || []).map(function(m) {
          var cls = m.status === 'FAIL' ? 'fail' : (m.status === 'WARN' ? 'warn' : (m.status === 'PASS' ? 'ok' : ''));
          return '<div class="kb-spec-cell">' + esc(m.ruleId.replace(/^AUTO_/, '')) + '<strong class="' + cls + '">' + esc(m.status) + '</strong></div>';
        }).join('');
        var fHtml = (autoBoard.findings || []).length > 0
          ? '<div class="kb-signoff-list">' + autoBoard.findings.slice(0, 6).map(function(f) {
              var ex = __edaExplainDiag(f, isEn);
              var dim = (typeof f.measuredMm === 'number' && typeof f.limitMm === 'number') ? (' (' + f.measuredMm + 'mm / ' + f.limitMm + 'mm)') : '';
              return '<div class="kb-signoff-item"><div class="kb-signoff-head"><span class="kb-signoff-title">' + esc(ex.title + dim) + '</span>' + badge(f.severity || 'WARN') + '</div>'
                + (ex.action ? ('<div class="diag-action">' + (isEn ? 'Next: ' : '处理建议：') + esc(ex.action) + '</div>') : '')
                + '<div class="kb-signoff-desc">' + esc(ex.desc) + '</div>'
                + __edaRenderDiagFold(ex, isEn) + '</div>';
            }).join('') + '</div>'
          : '<div class="sub">' + (isEn ? 'All automatic PCB EMC / PI / HV clearance checks passed.' : '自动 PCB EMC/PI/高压间距体检全部通过。') + '</div>';
        abBox.innerHTML = '<div class="kb-spec-strip">' + mStrip + '</div>' + fHtml;
      } else {
        abFold.classList.add('hidden');
      }
    }

    var mechFit = (intel && intel.mechanicalFit) || (la && la.mechanicalFit) || null;
    var postPi = (intel && intel.postLayoutParasitics) || (la && la.postLayoutParasitics) || null;
    var hasMech = Boolean(mechFit && mechFit.status !== 'SKIPPED');
    var hasPostPi = Boolean(postPi && postPi.status !== 'SKIPPED');
    var clFold = $('kbClosureFold'), clBox = $('kbClosureBox');
    if (clFold && clBox) {
      if (hasMech || hasPostPi) {
        clFold.classList.remove('hidden');
        var clParts = [];
        var stCls = function(st) {
          return st === 'FAIL' ? 'fail' : (st === 'WARN' ? 'warn' : (st === 'PASS' ? 'ok' : ''));
        };
        var cells = [];
        if (hasMech) {
          var mechIssues = Number(mechFit.interferenceCount || 0) + Number(mechFit.heightViolations || 0);
          cells.push('<div class="kb-spec-cell">' + (isEn ? '3D Fit' : '3D 装配') + '<strong class="' + stCls(mechFit.status) + '">' + esc(mechFit.status) + '</strong></div>');
          cells.push('<div class="kb-spec-cell">' + (isEn ? 'Connectors' : '核检接插件') + '<strong>' + Number(mechFit.connectorsChecked || 0) + '</strong></div>');
          cells.push('<div class="kb-spec-cell">' + (isEn ? 'Interf / Height' : '干涉 / 限高') + '<strong class="' + (mechIssues > 0 ? 'fail' : 'ok') + '">' + Number(mechFit.interferenceCount || 0) + ' / ' + Number(mechFit.heightViolations || 0) + '</strong></div>');
        }
        if (hasPostPi) {
          var piChecks = Array.isArray(postPi.powerDropChecks) ? postPi.powerDropChecks : [];
          var maxIr = piChecks.length ? Math.max.apply(null, piChecks.map(function(c) { return Number(c.irDropMv || 0); })) : 0;
          var maxInd = piChecks.length ? Math.max.apply(null, piChecks.map(function(c) { return Number(c.loopInductanceNh || 0); })) : 0;
          cells.push('<div class="kb-spec-cell">' + (isEn ? 'Post-Layout PI' : '后仿真 PI') + '<strong class="' + stCls(postPi.status) + '">' + esc(postPi.status) + '</strong></div>');
          cells.push('<div class="kb-spec-cell">' + (isEn ? 'Max IR Drop' : '最大 IR 压降') + '<strong class="' + stCls(postPi.status) + '">' + (piChecks.length ? (maxIr.toFixed(1) + ' mV') : '—') + '</strong></div>');
          cells.push('<div class="kb-spec-cell">' + (isEn ? 'Loop Induct.' : '环路电感') + '<strong>' + (piChecks.length ? (maxInd.toFixed(1) + ' nH') : '—') + '</strong></div>');
        }
        clParts.push('<div class="kb-spec-strip">' + cells.join('') + '</div>');

        if (hasPostPi && Array.isArray(postPi.powerDropChecks) && postPi.powerDropChecks.length > 0) {
          var piRows = postPi.powerDropChecks.slice(0, 6).map(function(c) {
            return '<tr>'
              + '<td><code>' + esc(c.powerNet) + '</code> <span class="sub">/' + esc(c.returnNet) + '</span></td>'
              + '<td>' + Number(c.irDropMv || 0).toFixed(2) + ' mV' + (c.irDropPct != null ? (' (' + Number(c.irDropPct).toFixed(2) + '%)') : '') + '</td>'
              + '<td>' + Number(c.loopInductanceNh || 0).toFixed(1) + ' nH</td>'
              + '<td>' + badge(c.status) + '</td>'
              + '</tr>';
          }).join('');
          clParts.push('<div class="table-scroll" style="margin-bottom:8px;"><table class="kb-history-table"><thead><tr>'
            + '<th>' + (isEn ? 'Rail / Return' : '电源轨 / 回流') + '</th>'
            + '<th>' + (isEn ? 'IR Drop' : 'IR 压降') + '</th>'
            + '<th>' + (isEn ? 'Loop L' : '环路电感') + '</th>'
            + '<th>' + (isEn ? 'Gate' : '状态') + '</th>'
            + '</tr></thead><tbody>' + piRows + '</tbody></table></div>');
        }

        var clFindings = [];
        if (hasMech && Array.isArray(mechFit.findings)) {
          mechFit.findings.forEach(function(f) { clFindings.push(f); });
        }
        if (hasPostPi && Array.isArray(postPi.findings)) {
          postPi.findings.forEach(function(f) { clFindings.push(f); });
        }
        if (clFindings.length > 0) {
          clParts.push('<div class="kb-signoff-list">' + clFindings.slice(0, 6).map(function(f) {
            var ex = __edaExplainDiag(f, isEn);
            return '<div class="kb-signoff-item">'
              + '<div class="kb-signoff-head"><span class="kb-signoff-title">' + esc(ex.title) + (ex.loc ? (' · ' + esc(ex.loc)) : '') + '</span>' + badge(f.severity || 'WARN') + '</div>'
              + (ex.action ? ('<div class="diag-action">' + (isEn ? 'Next: ' : '处理建议：') + esc(ex.action) + '</div>') : '')
              + '<div class="kb-signoff-desc">' + esc(ex.desc) + '</div>'
              + __edaRenderDiagFold(ex, isEn)
              + '</div>';
          }).join('') + '</div>');
        } else {
          clParts.push('<div class="sub">' + (isEn
            ? 'All 3D mechanical fit, connector clearance, and post-layout power IR/inductance checks passed.'
            : '3D 限高、接插件插拔净空与布板后铜皮 IR 压降/环路电感体检全部通过。') + '</div>');
        }

        var rawSummaries = [
          hasMech && mechFit.summary ? mechFit.summary : '',
          hasPostPi && postPi.summary ? postPi.summary : '',
        ].filter(Boolean).join('\\n');
        if (rawSummaries) {
          clParts.push(__edaRenderLogFold(rawSummaries, isEn, '查看原始闭环体检摘要', 'View raw closure summary'));
        }
        clBox.innerHTML = clParts.join('');
      } else {
        clFold.classList.add('hidden');
        clBox.innerHTML = '';
      }
    }
  }

  if ($('kbExportPcbaBtn')) {
    $('kbExportPcbaBtn').addEventListener('click', async function() {
      var active = getActiveEntry();
      if (!active) return;
      var btn = $('kbExportPcbaBtn');
      var isEn = state.lang === 'en';
      btn.disabled = true;
      try {
        var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/export-pcba-pack', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
        });
        if (!res.ok) {
          var j = await res.json().catch(function() { return {}; });
          showToast(j.error || (isEn ? 'PCBA pack export blocked' : 'PCBA 投板包导出已阻断'), 'err');
          delete state.signOffCache[wsCacheKey(active.workspace)];
          await refreshAll(active.workspace.id);
          return;
        }
        var blob = await res.blob();
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        var cd = res.headers.get('content-disposition') || '';
        var fm = cd.match(/filename="([^"]+)"/);
        a.href = url;
        a.download = fm ? fm[1] : (active.workspace.id + '-pcba-release.zip');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        showToast(isEn ? 'Verified PCBA release pack exported' : '已导出通过验签的 PCBA 投板包 (.zip)');
      } catch (err) {
        showToast(String(err), 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }
  if ($('kbCopyBriefBtn')) {
    $('kbCopyBriefBtn').addEventListener('click', function() {
      var active = getActiveEntry();
      var txt = state.currentAiPrompt || (active ? buildDropAndRunPrompt(active.workspace, active.scorecard, state.lang === 'en') : 'Run eda_verify_board via EDA-Bench MCP.');
      copyText(txt, $('kbCopyBriefBtn'), state.lang === 'en' ? ' AI Prompt' : ' AI 提示词');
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
        var isEnL = state.lang === 'en';
        var zhSummary = isEnL ? l.summary : __edaTranslateRawZh(l.summary);
        var rawLines = ['[' + l.layer + ' · ' + l.verdict + '] ' + l.summary];
        if (Array.isArray(l.findings) && l.findings.length) {
          l.findings.forEach(function(f) {
            rawLines.push('[' + (f.severity || 'info') + '] [' + (f.code || 'DIAG') + ']' + (f.location ? (' @ ' + f.location) : '') + ' ' + (f.message || ''));
          });
        }
        return '<div class="layer-card"><div class="layer-card-head"><strong>' + esc(__edaLayerLabel(l.layer, isEnL)) + '</strong>' + badge(l.verdict) + '</div>'
          + '<div class="sub" style="font-size:12px;margin-top:4px;">' + esc(zhSummary) + '</div>'
          + __edaRenderLogFold(rawLines.join('\\n'), isEnL, '查看具体分层日志', 'Show raw layer log')
          + '</div>';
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
      { name: 'eda_manage_extension', description: '构建、安装或卸载 JLCEDA Pro 原生伴侣扩展（.eext）' },
      { name: 'eda_compare_agent_runs', description: '横向对比两组 Agent 运行目录或模型评测结果与回归门禁' },
      { name: 'eda_locate_in_editor', description: 'JLCEDA Pro 桌面画布双向联动定位、高亮网络与标注告警圈' },
      { name: 'eda_eval_skill', description: 'Skill 评测与 Verifier 驱动的 SKILL.md 自动化补丁演化（Trace2Skill）' },
      { name: 'eda_export_pcba_pack', description: '门禁校验并导出 SHA-256 验签 PCBA 投板包（或离线验包）' },
      { name: 'eda_optimize_bom', description: '立创 PCBA 批量成本摊销与 Basic 基础库无降级替代优化' },
      { name: 'eda_suggest_fixes', description: '基于物理公式的确定性硬件修复计划与结构化 Agent 补丁指令' },
      { name: 'eda_check_geometry_tamper', description: '防作弊受保护几何守卫：拦截焊盘/封装/板框/接插件静默篡改' },
      { name: 'eda_check_mechanical_fit', description: '2.5D/3D 机械装配高度与接插件插拔净空干涉检查' },
      { name: 'eda_closure_metrics', description: '物理闭环科学指标汇总（pass@1/avg@K/pass@K/all@K/后DRC悬崖率/假绿率）' },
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
      { name: 'drop-and-run', description: '零配置万能投喂工作流：自动路由 .eprj3 / Gerber / KiCad / 实板照片闭环体检' },
      { name: 'locate-and-fix-in-editor', description: '桌面画布交叉定位与决策锁护栏闭环修复工作流' },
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
  async function handleDroppedFile(file, explicitSide, stayMinimal) {
    if (!file) return;
    var name = file.name.toLowerCase();
    var st = stayMinimal && $('kbDropStatus') ? $('kbDropStatus') : $('universalUploadStatus');
    st.classList.remove('hidden');

    if (/\\.(jpg|jpeg|png|webp)$/.test(name)) {
      var active = getActiveEntry();
      if (!active) { st.textContent = '请先选择一个板卡工作区。'; showToast('请先选择一个板卡工作区', 'copper'); return; }
      st.textContent = state.lang === 'en' ? ('Attaching photo to ' + active.workspace.name + '...') : ('正在挂载照片到「' + active.workspace.name + '」...');
      var fd = new FormData();
      fd.append('file', file);
      fd.append('side', explicitSide || ($('wsPhotoSideSel') ? $('wsPhotoSideSel').value : 'top') || 'top');
      var res = await fetch('/api/workspaces/' + encodeURIComponent(active.workspace.id) + '/photos', { method: 'POST', body: fd });
      var j = await res.json();
      if (!res.ok || !j.ok) {
        st.textContent = '上传失败：' + (j.error || res.status);
        showToast('照片上传失败：' + (j.error || res.status), 'err');
        return;
      }
      st.textContent = stayMinimal
        ? (state.lang === 'en' ? 'Attached — AI prompt ready' : '已挂载，右侧可一键复制 AI 提示词')
        : ('已挂载到「' + active.workspace.name + '」，进入阶段 2 核销。');
      showToast(stayMinimal
        ? (state.lang === 'en' ? 'Photo ready — click "Copy AI Prompt"' : '已登记照片并生成 AI 提示词，复制给 AI 即可运行')
        : ('已挂载单反原图到「' + active.workspace.name + '」'));
      state.loadedPhotoUrl = null;
      await refreshAll(active.workspace.id);
      if (stayMinimal) {
        if (state.currentAiPrompt && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(state.currentAiPrompt).then(function() {
            showToast(state.lang === 'en' ? 'Photo saved & AI Prompt auto-copied — paste to AI!' : '已登记照片并自动复制 AI 提示词，去粘贴给 AI 即可');
          }).catch(function() {});
        }
      } else {
        switchStage('reconcile');
      }
      return;
    }

    if (name.endsWith('.zip')) {
      st.textContent = state.lang === 'en' ? ('Importing ' + file.name + '...') : ('正在登记工程包：' + file.name + ' ...');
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
      st.textContent = stayMinimal
        ? (state.lang === 'en' ? ('Ready: ' + zj.upload.name + ' — prompt ready') : ('已登记：' + zj.upload.name + '，AI 提示词已就绪'))
        : ('已创建工作区：' + zj.upload.name);
      showToast(stayMinimal
        ? (state.lang === 'en' ? ('Board ready: ' + zj.upload.name) : ('已登记板卡：' + zj.upload.name))
        : ('已创建板卡工作区：' + zj.upload.name));
      await refreshAll(newWsId);
      if (stayMinimal) {
        if (state.currentAiPrompt && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(state.currentAiPrompt).then(function() {
            showToast(state.lang === 'en' ? 'Board saved & AI Prompt auto-copied — paste to AI!' : '已登记板卡并自动复制 AI 提示词，去粘贴给 AI 即可');
          }).catch(function() {});
        }
      } else {
        switchStage('design');
      }
      return;
    }
    st.textContent = state.lang === 'en' ? 'Drop a .zip (.eprj3/Gerber) or photo (.jpg/.png/.webp).' : '请拖入 .zip（.eprj3/Gerber）或实板照片（.jpg/.png/.webp）。';
    showToast('不支持的文件类型，请上传 .zip 或图片', 'copper');
  }

  var kbDrop = $('kbDropBar');
  if (kbDrop) {
    ['dragenter', 'dragover'].forEach(function(ev) { kbDrop.addEventListener(ev, function(e) { e.preventDefault(); kbDrop.classList.add('dragover'); }); });
    ['dragleave', 'drop'].forEach(function(ev) { kbDrop.addEventListener(ev, function(e) { e.preventDefault(); kbDrop.classList.remove('dragover'); }); });
    kbDrop.addEventListener('drop', function(e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleDroppedFile(f, undefined, true);
    });
  }
  if ($('kbDropInput')) {
    $('kbDropInput').addEventListener('change', function(e) {
      if (e.target.files && e.target.files[0]) handleDroppedFile(e.target.files[0], undefined, true);
      e.target.value = '';
    });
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

  // Silent live auto-refresh: whenever an external AI Agent runs MCP/CLI verify-board,
  // Studio v4.0 detects the workspace revision bump and streams new PCB renders & verdict live.
  var lastWorkspaceRev = null;
  async function pollWorkspaceRevision() {
    if (document.hidden) return;
    try {
      var r = await fetch('/api/workspaces/revision', { cache: 'no-store' });
      if (!r.ok) return;
      var j = await r.json();
      if (!j || !j.revision) return;
      if (lastWorkspaceRev === null) {
        lastWorkspaceRev = j.revision;
        return;
      }
      if (j.revision !== lastWorkspaceRev) {
        lastWorkspaceRev = j.revision;
        var wsRes = await fetch('/api/workspaces', { cache: 'no-store' });
        if (!wsRes.ok) return;
        var wsJson = await wsRes.json();
        state.workspaces = wsJson.workspaces || state.workspaces;
        renderActiveWorkspace();
        var act = getActiveEntry();
        showToast(state.lang === 'en'
          ? ('AI updated board: ' + (act ? act.workspace.name : 'Workspace'))
          : ('AI 已同步最新结果：' + (act ? act.workspace.name : '板卡看板')));
      }
    } catch (e) {}
  }

  refreshNativeAgents();
  refreshJlcGuiSessions();
  refreshAll().then(function() {
    pollWorkspaceRevision();
    setInterval(pollWorkspaceRevision, 2500);
  }).catch(function(err) {
    $('wsDesignLog').textContent = '初始化加载失败：' + String(err);
  });
})();
`;
