import { zlibSync } from 'fflate';

/**
 * Pure HTML + PNG logo asset builders for the JLCEDA Pro native `.eext` Companion Extension.
 * Zero Node.js I/O — satisfies INV-SDD-1.
 */
export interface CompanionIframeOptions {
  studioUrl?: string;
  extensionVersion?: string;
}

export function normalizeStudioBaseUrl(raw?: string): string {
  const cleaned = (raw ?? 'http://127.0.0.1:4173').trim().replace(/\/+$/, '');
  if (!cleaned) return 'http://127.0.0.1:4173';
  return cleaned;
}

export function buildCompanionIframeHtml(opts: CompanionIframeOptions = {}): string {
  const studioUrl = normalizeStudioBaseUrl(opts.studioUrl);
  const version = opts.extensionVersion ?? '1.0.0';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench 硬件裁判与实时伴生</title>
<style>
  :root {
    --bg: #F5F7F5;
    --surface: #FFFFFF;
    --surface-2: #EEF3EF;
    --ink: #13201A;
    --ink-2: #4A5D54;
    --line: #D4DFD8;
    --emerald: #0B5E42;
    --on-emerald: #FFFFFF;
    --emerald-soft: rgba(11, 94, 66, 0.10);
    --copper: #B85D19;
    --copper-soft: rgba(184, 93, 25, 0.12);
    --danger: #B42318;
    --danger-soft: rgba(180, 35, 24, 0.10);
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #101714;
      --surface: #17211D;
      --surface-2: #1E2B26;
      --ink: #EAF3EE;
      --ink-2: #9FB5AA;
      --line: #2B3C35;
      --emerald: #27B882;
      --on-emerald: #061810;
      --emerald-soft: rgba(39, 184, 130, 0.14);
      --copper: #E89B48;
      --copper-soft: rgba(232, 155, 72, 0.16);
      --danger: #F87171;
      --danger-soft: rgba(248, 113, 113, 0.15);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 13px/1.5 var(--sans);
  }
  .top-edge {
    height: 3px;
    background: linear-gradient(90deg, var(--emerald) 0%, var(--emerald) 72%, var(--copper) 72%, var(--copper) 100%);
  }
  .wrap { padding: 12px 14px 20px; display: flex; flex-direction: column; gap: 10px; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .title { font-size: 15px; font-weight: 700; margin: 0; }
  .ver { font: 600 11px/1 var(--mono); color: var(--emerald); background: var(--emerald-soft); padding: 4px 7px; border-radius: 5px; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .card h3 { margin: 0 0 6px; font-size: 12.5px; color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.03em; }
  .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .between { justify-content: space-between; }
  input[type="text"] {
    flex: 1 1 180px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--surface-2);
    color: var(--ink);
    font: 12px/1.3 var(--mono);
  }
  .btn {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    border-radius: 6px;
    padding: 6px 10px;
    font: 600 12px/1.2 var(--sans);
    cursor: pointer;
    touch-action: manipulation;
    transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), transform 110ms var(--ease-out);
  }
  .btn:active:not(:disabled) { transform: scale(0.97); }
  .btn.primary { background: var(--emerald); border-color: var(--emerald); color: var(--on-emerald); }
  .btn.copper { background: var(--copper-soft); border-color: var(--copper); color: var(--copper); }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .pill { display: inline-flex; align-items: center; padding: 3px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; background: var(--surface-2); color: var(--ink-2); }
  .pill.ok { background: var(--emerald-soft); color: var(--emerald); }
  .pill.err { background: var(--danger-soft); color: var(--danger); }
  .pill.warn { background: var(--copper-soft); color: var(--copper); }
  .kv { display: grid; grid-template-columns: 82px 1fr; gap: 4px 8px; font-size: 12px; }
  .kv .k { color: var(--ink-2); }
  .kv .v { font-family: var(--mono); word-break: break-all; }
  .log {
    margin: 0;
    padding: 8px;
    border-radius: 6px;
    background: var(--surface-2);
    font: 11.5px/1.45 var(--mono);
    max-height: 150px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
</style>
</head>
<body>
<div class="top-edge"></div>
<div class="wrap">
  <div class="head">
    <h1 class="title">EDA-Bench 原生伴生裁判</h1>
    <span class="ver">v${version} · #嘉立创EDA AI生态热身赛</span>
  </div>

  <div class="card">
    <div class="row between" style="margin-bottom:6px;">
      <h3 style="margin:0;">本机 Studio 桥接</h3>
      <span class="pill" id="connPill">未检测</span>
    </div>
    <div class="row">
      <input type="text" id="studioUrlInput" value="${studioUrl}" aria-label="EDA-Bench Studio 地址" />
      <button class="btn" id="pingBtn" type="button">检测连接</button>
    </div>
  </div>

  <div class="card">
    <h3>当前打开的嘉立创工程</h3>
    <div class="kv">
      <div class="k">工程名</div><div class="v" id="projName">读取中...</div>
      <div class="k">工程 UUID</div><div class="v" id="projUuid">-</div>
      <div class="k">实时伴生</div><div class="v" id="watchState">未挂载</div>
      <div class="k">决策锁</div><div class="v" id="decState">-</div>
    </div>
  </div>

  <div class="card">
    <h3>一键原生操作</h3>
    <div class="actions">
      <button class="btn primary" id="attachWatchBtn" type="button">挂载 Cmd+S 实时伴生</button>
      <button class="btn copper" id="checkDecBtn" type="button">核验 memfw 决策锁</button>
      <button class="btn" id="togglePanelsBtn" type="button">展开底部日志/DRC</button>
      <button class="btn" id="openStudioBtn" type="button">打开完整 Studio</button>
    </div>
    <div class="url-row" style="margin-top:8px;">
      <input id="locateInput" type="text" placeholder="输入位号或网络 (如 R3, U1, VDD_3V3)" />
      <button class="btn primary" id="locateCanvasBtn" type="button">定位画布</button>
      <button class="btn" id="clearMarkersBtn" type="button">清标记</button>
    </div>
  </div>

  <div class="card">
    <h3>实时回执日志</h3>
    <pre class="log" id="logBox">就绪。点击「检测连接」核验本机 EDA-Bench Studio，或一键开启 Cmd+S 实时伴生监控。</pre>
  </div>
</div>

<script>
(function () {
  var STORAGE_KEY = 'eda_bench_studio_url';
  var urlInput = document.getElementById('studioUrlInput');
  var connPill = document.getElementById('connPill');
  var projNameEl = document.getElementById('projName');
  var projUuidEl = document.getElementById('projUuid');
  var watchStateEl = document.getElementById('watchState');
  var decStateEl = document.getElementById('decState');
  var logBox = document.getElementById('logBox');

  try {
    var saved = localStorage.getItem(STORAGE_KEY);
    if (saved) urlInput.value = saved;
  } catch (e) {}

  function getBaseUrl() {
    var v = (urlInput.value || '${studioUrl}').trim().replace(/\\/+$/, '');
    try { localStorage.setItem(STORAGE_KEY, v); } catch (e) {}
    return v;
  }

  function appendLog(line) {
    var ts = new Date().toTimeString().slice(0, 8);
    logBox.textContent = '[' + ts + '] ' + line + '\\n' + logBox.textContent;
  }

  function toast(msg, kind) {
    try {
      if (window.eda && window.eda.sys_Message && window.eda.sys_Message.showToastMessage) {
        window.eda.sys_Message.showToastMessage(msg, kind || 'info', 3);
      }
    } catch (e) {}
  }

  async function studioFetch(path, init) {
    var target = getBaseUrl() + path;
    var res = await fetch(target, init || { method: 'GET' });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  async function loadCurrentProject() {
    try {
      if (window.eda && window.eda.dmt_Project && window.eda.dmt_Project.getCurrentProjectInfo) {
        var info = await window.eda.dmt_Project.getCurrentProjectInfo();
        if (info) {
          projNameEl.textContent = info.friendlyName || info.name || info.title || '当前工程';
          projUuidEl.textContent = info.uuid || '-';
          return info;
        }
      }
      projNameEl.textContent = '未检测到打开中的工程';
    } catch (err) {
      projNameEl.textContent = '读取受限 (' + String(err) + ')';
    }
    return null;
  }

  async function pingStudio() {
    connPill.className = 'pill';
    connPill.textContent = '检测中...';
    try {
      var [sess, dec] = await Promise.all([
        studioFetch('/api/jlc-sessions'),
        studioFetch('/api/decisions'),
      ]);
      connPill.className = 'pill ok';
      connPill.textContent = 'Studio 已连接';
      var activeWatch = sess.activeWatch;
      watchStateEl.textContent = activeWatch && activeWatch.running
        ? ('运行中 · 轮次 ' + (activeWatch.cyclesCompleted || 0))
        : ('空闲（发现 ' + ((sess.summary && sess.summary.watchableProjects) ? sess.summary.watchableProjects.length : 0) + ' 个桌面窗口）');
      var activeCount = dec.activeDecisions ? dec.activeDecisions.length : 0;
      var chainOk = dec.ok === true || dec.chainValid === true;
      decStateEl.textContent = activeCount + ' 条活跃 · SHA-256 ' + (chainOk ? '完整' : '异常');
      appendLog('已连接 Studio (' + getBaseUrl() + ')，活跃决策锁=' + activeCount + '，哈希链=' + (chainOk ? 'VERIFIED' : 'TAMPERED'));
      return { sess: sess, dec: dec };
    } catch (err) {
      connPill.className = 'pill err';
      connPill.textContent = '未启动 Studio';
      appendLog('连接失败：请先运行 eda-bench studio (' + String(err) + ')');
      return null;
    }
  }

  document.getElementById('pingBtn').addEventListener('click', function () {
    void loadCurrentProject();
    void pingStudio();
  });

  document.getElementById('attachWatchBtn').addEventListener('click', async function () {
    try {
      var sess = await studioFetch('/api/jlc-sessions');
      var list = (sess.summary && sess.summary.watchableProjects) ? sess.summary.watchableProjects : [];
      if (!list.length) {
        appendLog('未找到可挂载的本地 .eprj3 桌面窗口，请先保存为本地 .eprj3 工程。');
        toast('未检测到本地 .eprj3 桌面工程', 'warn');
        return;
      }
      var target = list[0];
      var res = await studioFetch('/api/jlc-sessions/attach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: target.sessionId, startWatch: true, asyncInitialCheck: true }),
      });
      watchStateEl.textContent = '已挂载: ' + target.projectName;
      appendLog('已挂载实时伴生：' + target.projectName + ' (Workspace ' + (res.workspace ? res.workspace.id : '-') + ')');
      toast('EDA-Bench 已挂载实时伴生：' + target.projectName, 'success');
    } catch (err) {
      appendLog('挂载失败：' + String(err));
      toast('挂载失败，请确认本机 Studio 已启动', 'error');
    }
  });

  document.getElementById('checkDecBtn').addEventListener('click', async function () {
    try {
      var dec = await studioFetch('/api/decisions');
      var cnt = dec.activeDecisions ? dec.activeDecisions.length : 0;
      var chainOk = dec.ok === true || dec.chainValid === true;
      decStateEl.textContent = cnt + ' 条活跃 · SHA-256 ' + (chainOk ? '完整' : '异常');
      appendLog('memfw 决策账本校验完成：活跃=' + cnt + '，哈希链=' + (chainOk ? 'VERIFIED' : 'TAMPERED'));
      toast('memfw 决策锁：' + cnt + ' 条活跃，SHA-256 ' + (chainOk ? '验证通过' : '异常'), chainOk ? 'success' : 'error');
    } catch (err) {
      appendLog('决策账本读取失败：' + String(err));
    }
  });

  document.getElementById('togglePanelsBtn').addEventListener('click', async function () {
    try {
      if (window.eda && window.eda.sys_PanelControl) {
        await window.eda.sys_PanelControl.openBottomPanel();
        appendLog('已调用 eda.sys_PanelControl.openBottomPanel() 展开底部面板。');
      }
    } catch (err) {
      appendLog('面板切换失败：' + String(err));
    }
  });

  document.getElementById('openStudioBtn').addEventListener('click', function () {
    var url = getBaseUrl() + '/';
    try {
      if (window.eda && window.eda.sys_Window && window.eda.sys_Window.open) {
        window.eda.sys_Window.open(url, '_blank');
        appendLog('已在外部浏览器打开 Studio：' + url);
        return;
      }
    } catch (e) {}
    window.open(url, '_blank');
  });

  document.getElementById('locateCanvasBtn').addEventListener('click', async function () {
    var raw = (document.getElementById('locateInput').value || '').trim();
    if (!raw) { appendLog('请输入位号或网络名（如 R3, VDD_3V3）。'); return; }
    var toks = raw.split(/[,\\s]+/).filter(Boolean);
    var comps = toks.filter(function (t) { return /^[A-Z]{1,3}\\d+$/i.test(t); });
    var nets = toks.filter(function (t) { return comps.indexOf(t) < 0; });
    try {
      if (window.eda && (window.eda.sch_SelectControl || window.eda.pcb_SelectControl)) {
        if (window.eda.sch_SelectControl) window.eda.sch_SelectControl.doCrossProbeSelect(comps.length ? comps : undefined, undefined, nets.length ? nets : undefined, true, true);
        if (window.eda.pcb_SelectControl) await window.eda.pcb_SelectControl.doCrossProbeSelect(comps.length ? comps : undefined, undefined, nets.length ? nets : undefined, true, true);
        if (window.eda.dmt_EditorControl && window.eda.dmt_EditorControl.zoomToSelectedPrimitives) await window.eda.dmt_EditorControl.zoomToSelectedPrimitives();
        appendLog('画布原生交叉探针已定位：' + toks.join(', ')); toast('EDA-Bench 已定位: ' + toks.join(', '), 'info'); return;
      }
      var res = await studioFetch('/api/locate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ components: comps, nets: nets, severity: 'warn' }) });
      appendLog('Studio 桥接定位：' + JSON.stringify(res.execution || res));
    } catch (err) { appendLog('画布定位失败：' + String(err)); }
  });
  document.getElementById('clearMarkersBtn').addEventListener('click', async function () {
    try {
      if (window.eda && window.eda.dmt_EditorControl && window.eda.dmt_EditorControl.removeIndicatorMarkers) { await window.eda.dmt_EditorControl.removeIndicatorMarkers(); appendLog('已清除画布指示标记。'); return; }
      await studioFetch('/api/locate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clearMarkers: true }) });
      appendLog('已清除画布指示标记。');
    } catch (err) { appendLog('清除标记失败：' + String(err)); }
  });
  void loadCurrentProject(); void pingStudio();
})();
</script>
</body>
</html>`;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}
/** Deterministic 64x64 PCB emerald soldermask + copper annular ring PNG logo (zero external image deps). */
export function buildCompanionLogoPng(): Uint8Array {
  const w = 64, h = 64;
  const raw = new Uint8Array((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x++) {
      const dx = x - 31.5, dy = y - 31.5, r = Math.hypot(dx, dy);
      let rgba: [number, number, number, number] = [11, 94, 66, 255];
      if (x < 4 || x >= 60 || y < 4 || y >= 60) rgba = [19, 32, 26, 255];
      else if (r >= 13 && r <= 20) rgba = [232, 155, 72, 255];
      else if (r < 9) rgba = [19, 32, 26, 255];
      else if ((Math.abs(dx) < 2.2 || Math.abs(dy) < 2.2) && r > 18 && r < 27) rgba = [232, 155, 72, 255];
      raw.set(rgba, rowStart + 1 + x * 4);
    }
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w, false); iv.setUint32(4, h, false); ihdr[8] = 8; ihdr[9] = 6;
  const idat = zlibSync(raw, { level: 6 });
  const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let off = 0;
  for (const c of chunks) { png.set(c, off); off += c.length; }
  return png;
}
