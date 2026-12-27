/**
 * Chinese-first client application script for EDA-Bench Studio v2.
 * Served locally at `/assets/studio-app.js` (zero CDN dependencies, validated by `node:vm` in unit tests).
 */
export const STUDIO_APP_JS = `
(function() {
  var state = {
    overview: null,
    ecosystem: null,
    photos: [],
    profiles: [],
    visionVendors: [],
    activePhotoId: null,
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
    var cls = (u === 'PASS' || u === 'PASS_UNCHANGED' || u === 'IMPROVED' || u === 'OK' || u === 'VALID')
      ? 'badge-pass'
      : (u === 'FAIL' || u === 'REGRESSION' || u === 'ERROR' || u === 'NOT_FOUND' || u === 'OUT_OF_STOCK' || u === 'PACKAGE_MISMATCH')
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

  function switchTab(tab) {
    document.querySelectorAll('#navTabs .tab').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    ['audit', 'vision', 'diff', 'oracle', 'decisions', 'ecosystem'].forEach(function(k) {
      var el = $('tab-' + k);
      if (el) el.classList.toggle('hidden', k !== tab);
    });
    if (tab === 'ecosystem' && state.overview) {
      setTimeout(function() { renderAnalyticsCharts(state.overview); }, 40);
    }
    if (tab === 'vision' && state.visionCanvas) {
      setTimeout(function() { window.dispatchEvent(new Event('resize')); }, 30);
    }
  }
  window.__switchStudioTab = switchTab;

  $('navTabs').addEventListener('click', function(e) {
    var btn = e.target.closest('.tab');
    if (!btn) return;
    switchTab(btn.getAttribute('data-tab'));
  });

  function bindCopy(btnId, sourceId) {
    var btn = $(btnId);
    if (!btn) return;
    btn.addEventListener('click', function() {
      var text = $(sourceId) ? $(sourceId).textContent : '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function() {
          var orig = btn.textContent;
          btn.textContent = '已复制';
          setTimeout(function() { btn.textContent = orig; }, 1400);
        });
      }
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
      var msg = 'SSE 流连接中断或任务失败';
      try { msg = JSON.parse(ev.data).payload.message || msg; } catch (e) {}
      logEl.textContent += '[ERROR] ' + msg + '\\n';
      if (onErr) onErr(msg);
    });
  }

  function renderLcscTable(container, truth, alts) {
    if (!truth || !truth.parts) { container.classList.add('hidden'); return; }
    container.classList.remove('hidden');
    var rows = truth.parts.map(function(p) {
      var alt = (alts && alts[p.designator])
        ? '<br><span class="sub">省钱 Basic 替代: <code>' + esc(alts[p.designator].lcscCode) + '</code> ($' + Number(alts[p.designator].unitPriceUsd || 0).toFixed(4) + ')</span>'
        : '';
      return '<tr><td><code>' + esc(p.designator) + '</code></td>' +
        '<td><code>' + esc(p.lcscCode || '-') + '</code></td>' +
        '<td>' + esc(p.schematicPackage || '-') + (p.catalogPackage ? ' -> <code>' + esc(p.catalogPackage) + '</code>' : '') + '</td>' +
        '<td>' + (p.stock != null ? p.stock.toLocaleString() : '-') + '</td>' +
        '<td>' + (p.unitPriceUsd != null ? ('$' + Number(p.unitPriceUsd).toFixed(4)) : '-') + '</td>' +
        '<td>' + (p.isBasic === true ? '<span class="badge badge-pass">Basic</span>' : (p.isBasic === false ? '<span class="badge badge-warn">Extended</span>' : '-')) + '</td>' +
        '<td>' + badge(p.status) + (p.reason ? '<div class="sub">' + esc(p.reason) + '</div>' : '') + alt + '</td></tr>';
    }).join('');
    container.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="lbl">立创校验器件</div><div class="val">' + truth.verifiedCount + ' / ' + truth.totalWithLcsc + '</div></div>' +
        '<div class="kpi"><div class="lbl">Basic / Extended</div><div class="val">' + truth.basicCount + ' / ' + truth.extendedCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">缺货 / 不存在</div><div class="val">' + truth.outOfStockCount + ' / ' + truth.notFoundCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">封装失配</div><div class="val">' + truth.packageMismatchCount + '</div></div>' +
        '<div class="kpi"><div class="lbl">预估单板 BOM 成本</div><div class="val">$' + Number(truth.estimatedBoardBomUsd || 0).toFixed(4) + '</div></div>' +
      '</div>' +
      '<table><thead><tr><th>位号</th><th>立创编号</th><th>封装匹配</th><th>实时库存</th><th>单价</th><th>库类别</th><th>核验状态</th></tr></thead><tbody>' + rows + '</tbody></table>';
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
          datasets: [{
            label: '基准题数',
            data: ov.categoryStats.map(function(c) { return c.count; }),
            backgroundColor: isDark ? '#22A074' : '#0F5C43',
            borderRadius: 5,
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: ink }, grid: { color: grid } },
            y: { beginAtZero: true, ticks: { color: ink, stepSize: 2 }, grid: { color: grid } },
          },
        },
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
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { labels: { color: ink } } },
          scales: {
            x: { ticks: { color: ink }, grid: { color: grid } },
            y: { beginAtZero: true, ticks: { color: ink }, grid: { color: grid } },
          },
        },
      });
    }
  }

  function renderDecisions(snap) {
    $('decPill').textContent = '决策规则: ' + (snap.activeDecisions ? snap.activeDecisions.length : 0);
    $('decHashPill').textContent = snap.ok ? ('SHA-256 账本完好 · 共 ' + snap.totalRecords + ' 条记录') : ('账本异常: ' + (snap.error || ''));
    $('decHashPill').className = 'pill ' + (snap.ok ? 'ok' : 'err');
    var tb = $('decTableBody');
    if (!snap.activeDecisions || snap.activeDecisions.length === 0) {
      tb.innerHTML = '<tr><td colspan="6" class="sub">当前暂无生效的防误改规则。可在上方添加例如“锁定 R1=4.7k”等硬件约束。</td></tr>';
      return;
    }
    tb.innerHTML = snap.activeDecisions.map(function(d) {
      return '<tr><td><code>' + esc(d.id) + '</code></td><td><code>' + esc(d.targetId) + '</code></td>' +
        '<td><code>' + esc(JSON.stringify(d.rule)) + '</code></td><td>' + esc(d.rationale) + '</td>' +
        '<td><em>' + esc(d.sourceQuote) + '</em></td>' +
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

  function populateProjectSelectors(ov) {
    var allProjects = [];
    (ov.uploadedProjects || []).forEach(function(u) {
      if (u.kind === 'eprj3' && u.eprj3Path) {
        allProjects.push({ name: '[已上传] ' + u.name, relPath: u.relPath || u.originalFilename, eprj3Path: u.eprj3Path, hasPcb: !!u.hasPcb });
      }
    });
    (ov.projects || []).forEach(function(p) {
      allProjects.push({ name: p.name, relPath: p.relPath, eprj3Path: p.eprj3Path, hasPcb: !!p.hasPcb });
    });
    var projOpts = allProjects.map(function(p) {
      return '<option value="' + esc(p.eprj3Path) + '">' + esc(p.name) + (p.hasPcb ? ' [含PCB]' : '') + ' · ' + esc(p.relPath) + '</option>';
    }).join('');
    ['auditProjectSel', 'diffBaseSel', 'diffHeadSel', 'bomProjectSel', 'decCheckProjectSel'].forEach(function(id) {
      var sel = $(id);
      if (sel) sel.innerHTML = projOpts;
    });
    // Prefer 4-layer board by default if no uploaded project
    var uploadedFirst = allProjects[0];
    if (uploadedFirst && uploadedFirst.name.indexOf('[已上传]') === 0) {
      $('auditProjectSel').value = uploadedFirst.eprj3Path;
    } else {
      var fourL = allProjects.find(function(p) { return p.relPath.indexOf('4layer') >= 0; });
      if (fourL) $('auditProjectSel').value = fourL.eprj3Path;
    }
    var refOpts = ['<option value="">不叠加参考设计图（纯实板模式）</option>'];
    (ov.uploadedProjects || []).forEach(function(u) {
      if (u.topSvgUrl) refOpts.push('<option value="' + esc(u.topSvgUrl) + '">已上传 Gerber 正面: ' + esc(u.name) + '</option>');
      if (u.bottomSvgUrl) refOpts.push('<option value="' + esc(u.bottomSvgUrl) + '">已上传 Gerber 背面: ' + esc(u.name) + '</option>');
    });
    if (state.lastAuditTopSvg) refOpts.push('<option value="' + esc(state.lastAuditTopSvg) + '">最近体检 @tracespace 正面图</option>');
    if (state.lastAuditBottomSvg) refOpts.push('<option value="' + esc(state.lastAuditBottomSvg) + '">最近体检 @tracespace 背面图</option>');
    if ($('visionRefSel')) $('visionRefSel').innerHTML = refOpts.join('');
  }

  function renderEcosystem(kit) {
    if (!kit) return;
    $('ecoMcpPre').textContent = kit.mcpConfigJson || '';
    $('ecoActionPre').textContent = kit.githubActionYaml || '';
    $('ecoByoPre').textContent = kit.byoAgentCommand || '';
    $('ecoCliPre').textContent = [
      '# 1. 一键体验五层体检与决策闸门',
      kit.quickstartCommand,
      '# 2. 4层板完整体检 + 实时立创 LCSC 真值核验',
      kit.auditCommand,
      '# 3. 独立 BOM 立创查价与 Basic 省钱替代',
      kit.verifyBomCommand,
      '# 4. 双版本硬件 PR 改版红绿 Diff',
      kit.diffJudgeCommand,
    ].join('\\n');

    var pGrid = $('personaGrid');
    if (pGrid && kit.personas) {
      pGrid.innerHTML = kit.personas.map(function(p) {
        return '<button type="button" class="persona-card" data-jump="' + esc(p.actionTab) + '">' +
          '<div class="p-title">' + esc(p.title) + '</div>' +
          '<div class="p-who">' + esc(p.who) + '</div>' +
          '<div class="p-desc">' + esc(p.summary) + '</div>' +
        '</button>';
      }).join('');
      pGrid.querySelectorAll('button[data-jump]').forEach(function(b) {
        b.addEventListener('click', function() { switchTab(b.getAttribute('data-jump')); });
      });
    }
  }

  function renderVisionList() {
    var profEl = $('boardProfileGrid');
    if (profEl && state.profiles.length) {
      profEl.innerHTML = state.profiles.map(function(p) {
        return '<div class="profile-card" data-prof-name="' + esc(p.name) + '" data-prof-mode="' + esc(p.recommendedMode) + '">' +
          '<div style="font-weight:700;font-size:13px;">' + esc(p.name) + '</div>' +
          '<div class="sub" style="font-size:12px;">' + esc(p.subtitle) + '</div>' +
          '<div class="sub" style="font-size:11.5px;margin-top:4px;color:var(--emerald);">' + esc(p.tips) + '</div>' +
        '</div>';
      }).join('');
      profEl.querySelectorAll('.profile-card').forEach(function(card) {
        card.addEventListener('click', function() {
          profEl.querySelectorAll('.profile-card').forEach(function(c) { c.classList.remove('selected'); });
          card.classList.add('selected');
          $('photoBoardLabelInput').value = card.getAttribute('data-prof-name') || '';
        });
      });
    }

    var sel = $('visionPhotoSel');
    if (sel) {
      if (!state.photos.length) {
        sel.innerHTML = '<option value="">尚未上传单反实板照片 — 请先上传 JPG/PNG/WEBP</option>';
      } else {
        sel.innerHTML = state.photos.map(function(p) {
          var mb = (p.bytes / 1024 / 1024).toFixed(2);
          return '<option value="' + esc(p.id) + '">' + esc(p.boardLabel) + ' [' + esc(p.side) + '] · ' + esc(p.filename) + ' (' + mb + ' MB)</option>';
        }).join('');
        if (state.activePhotoId) sel.value = state.activePhotoId;
      }
    }

    var vsel = $('visionVendorSel');
    if (vsel && state.visionVendors.length) {
      vsel.innerHTML = state.visionVendors.map(function(v) {
        return '<option value="' + esc(v.id) + '">' + esc(v.displayName) + ' · ' + esc(v.model) + (v.configured ? ' [已就绪]' : ' [需配置 ' + esc(v.envKeyHint) + ']') + '</option>';
      }).join('');
      var ready = state.visionVendors.find(function(v) { return v.configured && v.id !== 'ollama'; }) || state.visionVendors.find(function(v) { return v.configured; });
      if (ready) vsel.value = ready.id;
    }
  }

  async function selectVisionPhoto(photoId) {
    var photo = state.photos.find(function(p) { return p.id === photoId; });
    if (!photo || !state.visionCanvas) return;
    state.activePhotoId = photo.id;
    $('visionPhotoSel').value = photo.id;
    $('visionLog').textContent = '正在加载原图 ' + photo.filename + ' (' + (photo.bytes / 1024 / 1024).toFixed(2) + ' MB)...\\n';
    try {
      var dims = await state.visionCanvas.loadPhotoUrl(photo.url);
      $('visionLog').textContent += '已加载高清原图：' + dims.width + ' × ' + dims.height + ' px（可直接滚轮缩放或切换“框选 ROI”做 1:1 无损切片）。\\n';
    } catch (err) {
      $('visionLog').textContent += '加载失败：' + String(err) + '\\n';
    }
  }

  async function handleUniversalFile(file) {
    if (!file) return;
    var name = file.name.toLowerCase();
    var statusEl = $('universalUploadStatus');
    statusEl.classList.remove('hidden');
    if (/\\.(jpg|jpeg|png|webp)$/.test(name)) {
      statusEl.textContent = '正在上传单反实板照片：' + file.name + ' ...';
      var fd = new FormData();
      fd.append('file', file);
      fd.append('boardLabel', ($('photoBoardLabelInput') && $('photoBoardLabelInput').value.trim()) || file.name.replace(/\\.[^.]+$/, ''));
      fd.append('side', ($('photoSideSel') && $('photoSideSel').value) || 'top');
      var res = await fetch('/api/uploads/board-photo', { method: 'POST', body: fd });
      var j = await res.json();
      if (!res.ok || !j.ok) {
        statusEl.textContent = '上传失败：' + (j.error || res.status);
        return;
      }
      statusEl.textContent = '已上传实板照片：' + j.photo.boardLabel + '（' + (j.photo.bytes / 1024 / 1024).toFixed(2) + ' MB），已自动切换到「实板视觉 AOI」工作台。';
      await loadVisionData();
      switchTab('vision');
      await selectVisionPhoto(j.photo.id);
      return;
    }

    if (name.endsWith('.zip')) {
      statusEl.textContent = '正在安全解压并校验压缩包：' + file.name + ' ...';
      var zfd = new FormData();
      zfd.append('file', file);
      var zres = await fetch('/api/uploads/project', { method: 'POST', body: zfd });
      var zj = await zres.json();
      if (!zres.ok || !zj.ok) {
        statusEl.textContent = '上传失败：' + (zj.error || zres.status);
        return;
      }
      await loadOverview();
      if (zj.upload.kind === 'eprj3') {
        statusEl.textContent = '已导入 .eprj3 工程：' + zj.upload.name + '，已自动选中，点击下方「开始五层体检」即可运行。';
        $('auditProjectSel').value = zj.upload.eprj3Path;
        switchTab('audit');
      } else {
        statusEl.textContent = '已渲染 Gerber 制造包：' + zj.upload.name + '（识别 ' + (zj.upload.layerCount || 0) + ' 层），已展示 @tracespace 正反面图，并可在「实板视觉 AOI」中作为设计稿叠加对比。';
        renderUploadedGerberPreview(zj.upload);
        switchTab('audit');
      }
      return;
    }

    statusEl.textContent = '暂不支持该文件格式，请拖入 .zip（.eprj3 工程包或 Gerber 包）或 .jpg/.png/.webp 单反实板照片。';
  }

  function renderUploadedGerberPreview(upload) {
    var box = $('auditPcbBox');
    var items = [];
    if (upload.topSvgUrl) items.push('<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">已上传 Gerber 正面 (@tracespace/core)</div><img src="' + esc(upload.topSvgUrl) + '" alt="Gerber Top" /></div>');
    if (upload.bottomSvgUrl) items.push('<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">已上传 Gerber 背面 (@tracespace/core)</div><img src="' + esc(upload.bottomSvgUrl) + '" alt="Gerber Bottom" /></div>');
    if (items.length) {
      box.classList.remove('hidden');
      box.innerHTML = items.join('');
    }
  }

  async function loadVisionData() {
    var res = await fetch('/api/uploads/board-photos');
    var data = await res.json();
    state.photos = data.photos || [];
    state.profiles = data.profiles || [];
    state.visionVendors = data.visionVendors || [];
    renderVisionList();
  }

  async function loadOverview() {
    var [ovRes, ecoRes] = await Promise.all([fetch('/api/overview'), fetch('/api/ecosystem')]);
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

    populateProjectSelectors(ov);
    renderEcosystem(eco);
    renderDecisions(ov.decisions);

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

    var recentBody = $('recentTableBody');
    if (!ov.recentRuns || !ov.recentRuns.length) {
      recentBody.innerHTML = '<tr><td colspan="4" class="sub">暂无历史运行记录，请先在「硬件体检」或「改版 Diff」运行一次。</td></tr>';
    } else {
      recentBody.innerHTML = ov.recentRuns.map(function(r) {
        return '<tr><td><code>' + esc(r.name) + '</code></td><td>' + (r.kind === 'diff' ? 'PR Diff' : '五层体检') + '</td><td>' + esc(r.mtimeIso) + '</td><td><a class="btn sm" href="' + esc(r.relUrl) + '" target="_blank" rel="noopener">打开报告</a></td></tr>';
      }).join('');
    }
    renderAnalyticsCharts(ov);
  }

  // Bind universal dropzone & file pickers
  var dz = $('universalDropzone');
  ['dragenter', 'dragover'].forEach(function(ev) {
    dz.addEventListener(ev, function(e) { e.preventDefault(); dz.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach(function(ev) {
    dz.addEventListener(ev, function(e) { e.preventDefault(); dz.classList.remove('dragover'); });
  });
  dz.addEventListener('drop', function(e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleUniversalFile(f);
  });
  $('universalFileInput').addEventListener('change', function(e) {
    if (e.target.files && e.target.files[0]) handleUniversalFile(e.target.files[0]);
    e.target.value = '';
  });
  $('visionFileInput').addEventListener('change', function(e) {
    if (e.target.files && e.target.files[0]) handleUniversalFile(e.target.files[0]);
    e.target.value = '';
  });

  // Tab 1: Live Audit
  $('runAuditBtn').addEventListener('click', async function() {
    var btn = $('runAuditBtn');
    btn.disabled = true;
    $('auditLog').textContent = '正在启动隔离沙箱五层体检...\\n';
    $('auditResultBar').classList.add('hidden');
    $('auditLayers').classList.add('hidden');
    $('auditPcbBox').classList.add('hidden');
    $('auditWaveBox').classList.add('hidden');
    $('auditLcscBox').classList.add('hidden');
    $('auditCertFrame').classList.add('hidden');
    try {
      var res = await fetch('/api/audit', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectPath: $('auditProjectSel').value,
          includePcb: $('auditPcbChk').checked,
          verifyLcsc: $('auditLcscChk').checked,
        }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('auditLog'), function(payload) {
        btn.disabled = false;
        $('auditResultBar').classList.remove('hidden');
        $('auditVerdictSummary').innerHTML = badge(payload.summary.verdict) +
          ' <strong>' + payload.summary.score + '/100</strong> · 器件 ' + payload.summary.componentCount +
          ' · 网络 ' + payload.summary.netCount + ' · SHA-256 账本 ' + (payload.summary.ledgerVerified ? '已验签' : '异常');
        $('auditOpenLink').href = payload.certificateUrl;
        $('auditCertFrame').src = payload.certificateUrl;
        $('auditCertFrame').classList.remove('hidden');

        if (payload.layers && payload.layers.length) {
          $('auditLayers').classList.remove('hidden');
          $('auditLayers').innerHTML = payload.layers.map(function(l) {
            return '<div class="layer-card"><div><strong>' + esc(l.layer) + '</strong> ' + badge(l.verdict) + '</div>' +
              '<div class="sub" style="margin-top:4px;font-size:12px;">' + esc(l.summary) + '</div></div>';
          }).join('');
        }
        var arts = payload.artifactUrls || {};
        if (arts.pcbTopSvg) state.lastAuditTopSvg = arts.pcbTopSvg;
        if (arts.pcbBottomSvg) state.lastAuditBottomSvg = arts.pcbBottomSvg;
        if (arts.pcbTopSvg || arts.pcbBottomSvg) {
          $('auditPcbBox').classList.remove('hidden');
          $('auditPcbBox').innerHTML =
            (arts.pcbTopSvg ? '<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">正面实景叠层 (@tracespace/core)</div><img src="' + esc(arts.pcbTopSvg) + '" alt="PCB Top" /></div>' : '') +
            (arts.pcbBottomSvg ? '<div class="pcb-box"><div class="sub" style="color:#b7d4c6;">背面实景叠层 (@tracespace/core)</div><img src="' + esc(arts.pcbBottomSvg) + '" alt="PCB Bottom" /></div>' : '');
        }
        if (arts.waveformSvg) {
          $('auditWaveBox').classList.remove('hidden');
          $('auditWaveBox').innerHTML = '<div class="sub" style="margin-bottom:6px;">有源/无源 NGspice 仿真波形</div><img src="' + esc(arts.waveformSvg) + '" alt="Waveform" />';
        }
        if (payload.lcscSummary) {
          renderLcscTable($('auditLcscBox'), payload.lcscSummary, null);
        }
        loadOverview();
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('auditLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });
  $('jumpCertBtn').addEventListener('click', function() {
    $('auditCertFrame').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Tab 2: DSLR Real-Board Vision AOI Canvas
  state.visionCanvas = window.createEdaVisionCanvas($('visionCanvas'), {
    onHud: function(info) {
      $('visionHudLeft').textContent = info.hasImage
        ? (info.imgW + ' × ' + info.imgH + ' px · 缩放 ' + Math.round(info.scale * 100) + '% · 工具: ' + info.tool)
        : '等待上传实板单反照片';
      $('visionHudRight').textContent = info.roiRect
        ? ('ROI 切片: ' + Math.round(info.roiRect.w) + ' × ' + Math.round(info.roiRect.h) + ' px')
        : (info.cornersCount ? ('已标定角点: ' + info.cornersCount + '/4') : '未框选 ROI（将分析整图）');
    },
    onRoiChange: function(crop) {
      state.activeRoiCrop = crop;
      var box = $('roiPreviewBox');
      if (!crop) {
        box.classList.add('hidden');
        return;
      }
      box.classList.remove('hidden');
      $('roiPreviewImg').src = crop.dataUrl;
      $('roiPreviewMeta').textContent = '原图 1:1 裁剪区：' + crop.srcW + ' × ' + crop.srcH + ' px -> 送检尺寸 ' + crop.outW + ' × ' + crop.outH + ' px（无损保留芯片激光丝印）';
    },
    onCorners: function(pts) {
      if (pts.length === 4) {
        $('visionLog').textContent += '[4-POINT] 已标定 4 个板角坐标，已可调用后端单应性矩阵校验。\\n';
      }
    },
  });

  function setActiveCanvasTool(t) {
    state.visionCanvas.setTool(t);
    ['toolPanBtn', 'toolRoiBtn', 'toolCornerBtn'].forEach(function(id) { $(id).classList.remove('active-tool'); });
    var map = { pan: 'toolPanBtn', roi: 'toolRoiBtn', corners: 'toolCornerBtn' };
    if (map[t]) $(map[t]).classList.add('active-tool');
  }
  $('toolPanBtn').addEventListener('click', function() { setActiveCanvasTool('pan'); });
  $('toolRoiBtn').addEventListener('click', function() { setActiveCanvasTool('roi'); });
  $('toolCornerBtn').addEventListener('click', function() { setActiveCanvasTool('corners'); });
  $('toolFitBtn').addEventListener('click', function() { state.visionCanvas.fitToView(); });
  $('tool1to1Btn').addEventListener('click', function() { state.visionCanvas.zoomOneToOne(); });
  $('toolClearRoiBtn').addEventListener('click', function() { state.visionCanvas.clearRoi(); });
  $('visionPhotoSel').addEventListener('change', function() { selectVisionPhoto($('visionPhotoSel').value); });
  $('visionRefSel').addEventListener('change', function() {
    state.visionCanvas.loadReferenceUrl($('visionRefSel').value);
  });
  $('visionOverlayModeSel').addEventListener('change', function() {
    state.visionCanvas.setOverlay($('visionOverlayModeSel').value, Number($('visionOverlayRange').value) / 100);
  });
  $('visionOverlayRange').addEventListener('input', function() {
    state.visionCanvas.setOverlay($('visionOverlayModeSel').value, Number($('visionOverlayRange').value) / 100);
  });

  $('runVisionInspectBtn').addEventListener('click', async function() {
    var photoId = $('visionPhotoSel').value;
    if (!photoId) {
      $('visionLog').textContent = '请先上传一张实板单反照片（JPG / PNG / WEBP）。\\n';
      return;
    }
    var btn = $('runVisionInspectBtn');
    btn.disabled = true;
    $('visionLog').textContent = '正在准备实板视觉核验...\\n';
    $('visionResultBox').classList.add('hidden');
    try {
      var mode = $('visionModeSel').value;
      var refUrl = $('visionRefSel').value ? state.visionCanvas.exportReferenceDataUrl() : undefined;
      var body = {
        photoId: photoId,
        mode: mode,
        vendorId: $('visionVendorSel').value,
        boardLabel: $('photoBoardLabelInput').value.trim() || undefined,
        regionLabel: state.activeRoiCrop ? ('ROI ' + state.activeRoiCrop.srcW + 'x' + state.activeRoiCrop.srcH + 'px') : '整板视角',
        lookupLcsc: $('visionLcscChk').checked,
        roiDataUrl: state.activeRoiCrop ? state.activeRoiCrop.dataUrl : undefined,
        referenceDataUrl: refUrl || undefined,
      };
      var res = await fetch('/api/vision/inspect', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('visionLog'), function(payload) {
        btn.disabled = false;
        var r = payload.result;
        var an = r.analysis || {};
        $('visionResultBox').classList.remove('hidden');

        // Map bounding boxes back onto full image coordinates if ROI crop was inspected
        var roiNorm = state.activeRoiCrop ? state.activeRoiCrop.normBox : [0, 0, 1, 1];
        function mapBox(b) {
          if (!b || b.length !== 4) return null;
          var rx1 = roiNorm[0], ry1 = roiNorm[1], rw = roiNorm[2] - roiNorm[0], rh = roiNorm[3] - roiNorm[1];
          return [rx1 + b[0] * rw, ry1 + b[1] * rh, rx1 + b[2] * rw, ry1 + b[3] * rh];
        }
        var overlays = [];
        (an.detectedComponents || []).forEach(function(c) {
          var mb = mapBox(c.bboxNorm);
          if (mb) overlays.push({ kind: 'comp', label: c.silkscreenMarking, bboxNorm: mb });
        });
        (an.suspectedDefects || []).forEach(function(d) {
          var mb = mapBox(d.bboxNorm);
          if (mb) overlays.push({ kind: 'defect', label: d.locationLabel + ':' + d.kind, bboxNorm: mb });
        });
        state.visionCanvas.setDetections(overlays);

        var lcscByMark = {};
        (r.lcscMatches || []).forEach(function(m) { lcscByMark[m.silkscreenMarking] = m.matches || []; });
        var compRows = (an.detectedComponents || []).map(function(c) {
          var hits = lcscByMark[c.silkscreenMarking] || [];
          var hitHtml = hits.length
            ? hits.slice(0, 2).map(function(h) {
                return '<code>' + esc(h.lcscCode) + '</code> ' + (h.isBasic ? '<span class="badge badge-pass">Basic</span>' : '<span class="badge badge-warn">Ext</span>') + ' 库存 ' + h.stock.toLocaleString() + ' · $' + Number(h.unitPriceUsd || 0).toFixed(4);
              }).join('<br>')
            : '<span class="sub">无直接立创匹配 / 专用主控</span>';
          return '<tr><td><code>' + esc(c.designatorGuess || '-') + '</code></td><td><strong>' + esc(c.silkscreenMarking) + '</strong></td><td>' + esc(c.packageGuess || '-') + '</td><td>' + Math.round((c.confidence || 0) * 100) + '%</td><td>' + hitHtml + '</td></tr>';
        }).join('') || '<tr><td colspan="5" class="sub">未识别出可读丝印（建议框选更小 ROI 局部放大重测）。</td></tr>';

        var defRows = (an.suspectedDefects || []).map(function(d) {
          return '<li>' + badge(d.severity) + ' <strong>' + esc(d.locationLabel) + '</strong> (' + esc(d.kind) + '): ' + esc(d.rationale) + '</li>';
        }).join('') || '<li class="sub">当前视角未发现明显焊接/错漏件异常。</li>';

        $('visionResultBox').innerHTML =
          '<div class="kpis">' +
            '<div class="kpi"><div class="lbl">识别模型</div><div class="val" style="font-size:14px;">' + esc(r.vendorId + ' / ' + r.model) + '</div></div>' +
            '<div class="kpi"><div class="lbl">耗时</div><div class="val">' + (r.durationMs / 1000).toFixed(1) + 's</div></div>' +
            '<div class="kpi"><div class="lbl">识别器件数</div><div class="val">' + (an.detectedComponents || []).length + '</div></div>' +
            '<div class="kpi"><div class="lbl">疑似异常</div><div class="val">' + (an.suspectedDefects || []).length + '</div></div>' +
          '</div>' +
          (an.boardIdentityGuess ? '<p style="margin:6px 0;"><strong>板卡研判：</strong>' + esc(an.boardIdentityGuess) + (an.overallNotes ? ' — ' + esc(an.overallNotes) : '') + '</p>' : '') +
          '<h3>识别器件与立创商城（LCSC）实时联动</h3>' +
          '<table><thead><tr><th>推测位号</th><th>读取丝印</th><th>封装</th><th>置信度</th><th>立创实时匹配</th></tr></thead><tbody>' + compRows + '</tbody></table>' +
          '<h3 style="margin-top:12px;">疑似 AOI 缺陷与工艺观察</h3><ul style="margin:6px 0 0 18px;padding:0;">' + defRows + '</ul>';
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('visionLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  // Tab 3: PR Diff
  $('runDiffBtn').addEventListener('click', async function() {
    var btn = $('runDiffBtn');
    btn.disabled = true;
    $('diffLog').textContent = '正在执行双版本隔离沙箱对比...\\n';
    $('diffResultBar').classList.add('hidden');
    $('diffFrame').classList.add('hidden');
    var imm = $('diffImmutableInput').value.split(',').map(function(s) { return s.trim(); }).filter(Boolean);
    try {
      var res = await fetch('/api/diff-judge', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          basePath: $('diffBaseSel').value,
          headPath: $('diffHeadSel').value,
          includePcb: $('diffPcbChk').checked,
          immutableDesignators: imm,
        }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('diffLog'), function(payload) {
        btn.disabled = false;
        $('diffResultBar').classList.remove('hidden');
        $('diffSummary').innerHTML = badge(payload.diff.gateVerdict) +
          ' 评分 ' + payload.diff.baseScore + ' -> ' + payload.diff.headScore +
          ' (变化 ' + (payload.diff.scoreDelta >= 0 ? '+' : '') + payload.diff.scoreDelta + ')';
        $('diffOpenLink').href = payload.diffHtmlUrl;
        $('diffFrame').src = payload.diffHtmlUrl;
        $('diffFrame').classList.remove('hidden');
        loadOverview();
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('diffLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  // Tab 4: BOM & Oracle
  $('runBomBtn').addEventListener('click', async function() {
    var btn = $('runBomBtn');
    btn.disabled = true;
    $('bomLog').textContent = '正在导出网表并向立创商城目录核验...\\n';
    $('bomTableBox').classList.add('hidden');
    try {
      var res = await fetch('/api/verify-bom', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectPath: $('bomProjectSel').value, offline: $('bomOfflineChk').checked }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('bomLog'), function(payload) {
        btn.disabled = false;
        renderLcscTable($('bomTableBox'), payload.truth, payload.basicAlternatives);
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('bomLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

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
        $('oracleLog').textContent += 'Oracle 结果: ' + (p.oracleOk ? 'PASS' : 'FAIL') +
          ' | 黄金解=' + p.goldenVerdict + ' (' + p.goldenScore + '/100)' +
          ' | 故障态=' + p.faultedVerdict + ' (命中层: ' + (p.actualFaultLayers || []).join(',') + ')' +
          ' | 账本验签=' + p.ledgerVerified + '\\n';
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('oracleLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  // Tab 5: Decision Ledger
  $('addDecBtn').addEventListener('click', async function() {
    var r = await fetch('/api/decisions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetId: $('decTarget').value.trim(),
        ruleKind: $('decRuleKind').value,
        key: 'Value',
        pattern: $('decPattern').value.trim() || undefined,
        rationale: $('decRationale').value.trim(),
        sourceQuote: $('decQuote').value.trim(),
      }),
    });
    var j = await r.json();
    if (!r.ok) { $('decCheckLog').textContent = '[ERROR] ' + (j.error || '添加失败'); return; }
    if (j.snapshot) renderDecisions(j.snapshot);
    $('decCheckLog').textContent = '已写入防篡改规则 ' + j.entry.record.id + '（SHA-256: ' + j.entry.hash.slice(0, 16) + '...）';
  });

  $('runDecCheckBtn').addEventListener('click', async function() {
    var btn = $('runDecCheckBtn');
    btn.disabled = true;
    $('decCheckLog').textContent = '正在核验当前工程是否触犯已锁定决策...\\n';
    try {
      var res = await fetch('/api/decision-check', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectPath: $('decCheckProjectSel').value }),
      });
      var j = await res.json();
      if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
      streamJob(j.jobId, $('decCheckLog'), function(p) {
        btn.disabled = false;
        $('decCheckLog').textContent += JSON.stringify(p, null, 2) + '\\n';
      }, function() { btn.disabled = false; });
    } catch (err) {
      $('decCheckLog').textContent += '[ERROR] ' + String(err) + '\\n';
      btn.disabled = false;
    }
  });

  bindCopy('copyMcpBtn', 'ecoMcpPre');
  bindCopy('copyActionBtn', 'ecoActionPre');
  bindCopy('copyByoBtn', 'ecoByoPre');
  bindCopy('copyCliBtn', 'ecoCliPre');

  Promise.all([loadOverview(), loadVisionData()]).catch(function(err) {
    $('auditLog').textContent = '初始化加载失败：' + String(err);
  });
})();
`;
