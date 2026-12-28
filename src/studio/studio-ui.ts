/**
 * Semantic HTML shell for EDA-Bench Studio v2.1 — Unified Board Workspace Verification Scaffold.
 * Two cohesive top-level modes:
 *   1. 工程验证脚手架 (Unified Board Workspaces: Left Board Rail + Right All-in-One Pipeline)
 *   2. 基准评测与生态接入 (50-Task Oracle, 3-OS Calibration Analytics, MCP/Action/BYO Onboarding)
 */
export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Studio · 硬件工程验证脚手架与基准工作台</title>
<link rel="stylesheet" href="/assets/studio.css" />
<script src="/assets/chart.umd.min.js"></script>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <h1>EDA-Bench Studio</h1>
      <span class="ver" id="verTag">v1.0.0-rc1</span>
      <span class="tag">#嘉立创EDA AI生态热身赛 · 单板统一工程验证脚手架（设计 → 改版 → 实板核销）</span>
    </div>
    <div class="status-strip">
      <span class="pill" id="cliPill">检测 CLI 中...</span>
      <span class="pill" id="spicePill">检测仿真器...</span>
      <span class="pill ok" id="taskPill">50 题 · 7 块真板</span>
      <span class="pill" id="decPill">决策锁: 0</span>
      <button class="btn sm" id="themeBtn" type="button">深浅色切换</button>
    </div>
  </header>

  <nav class="tabs" id="mainModeTabs">
    <button class="tab active" data-mode="workspace" type="button">工程验证脚手架（以单板为中心）</button>
    <button class="tab" data-mode="benchmark" type="button">基准评测 · 300/300 校准与一键接入</button>
  </nav>

  <!-- ==================== MODE 1: UNIFIED BOARD WORKSPACE SCAFFOLD ==================== -->
  <section id="mode-workspace">
    <div class="workspace-shell">
      <!-- Left Rail: Board Workspaces + Dropzone + New Contract -->
      <aside class="ws-sidebar">
        <div class="ws-drop-mini" id="universalDropzone">
          <div style="font-weight:700;font-size:13.5px;">拖入工程包或实板单反照片</div>
          <div class="sub" style="font-size:11.5px;margin:4px 0 8px;"><code>.zip</code> (.eprj3 / Gerber) 建新工作区<br/><code>.jpg/.png/.webp</code> 直接挂到当前板卡核销</div>
          <label class="btn primary sm" for="universalFileInput">选择文件 / 单反原图</label>
          <input type="file" id="universalFileInput" accept=".zip,.jpg,.jpeg,.png,.webp" class="hidden" />
          <div id="universalUploadStatus" class="sub hidden" style="margin-top:6px;color:var(--emerald);font-weight:600;font-size:11.5px;"></div>
        </div>

        <div class="row between" style="margin-top:2px;">
          <strong style="font-size:13px;">板卡工作区 (<span id="wsCount">0</span>)</strong>
          <button class="btn sm" id="toggleNewWsBtn" type="button">+ 新建板卡/模块契约</button>
        </div>

        <div id="newWsForm" class="panel hidden" style="padding:10px;margin:0;background:var(--surface-2);">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;">新建自定义板卡 / 屏幕模块契约</div>
          <input type="text" id="newWsName" placeholder="名称（如 3.5寸 SPI 屏幕驱动板）" style="width:100%;margin-bottom:6px;" />
          <input type="text" id="newWsSub" placeholder="规格说明（如 ILI9488 + 3.3V LDO）" style="width:100%;margin-bottom:6px;" />
          <textarea id="newWsBom" rows="3" placeholder="预期关键器件 BOM，每行一颗：&#10;U1, ILI9488, QFN-48&#10;U2, AMS1117-3.3, SOT-223" style="width:100%;margin-bottom:6px;font-size:12px;"></textarea>
          <button class="btn primary sm" id="createWsBtn" type="button" style="width:100%;justify-content:center;">创建工作区</button>
        </div>

        <div class="ws-list" id="wsList"></div>
      </aside>

      <!-- Right Stage: Selected Board's Unified Engineering Pipeline -->
      <main style="min-width:0;">
        <!-- Unified Board Header + 5-Stage Engineering Scorecard -->
        <div class="panel" id="wsHeaderPanel">
          <div class="row between">
            <div>
              <div class="row" style="gap:8px;">
                <h2 id="wsTitle" style="margin:0;">请选择左侧一块硬件板卡</h2>
                <span id="wsGateBadge"></span>
                <span class="chip" id="wsKindChip">-</span>
              </div>
              <p class="sub" id="wsSubtitle" style="margin-top:4px;">所有设计验证、立创 BOM、决策锁、改版 Diff 与实板照片核销均共享当前板卡的同一份真值底座。</p>
            </div>
            <div class="row">
              <button class="btn primary" id="wsRunDesignBtn" type="button">① 一键跑设计验证 + 抽真值</button>
              <button class="btn sm" id="wsCopyFixBtn" type="button">复制 AI 修复任务包</button>
            </div>
          </div>

          <div id="wsStageBar" class="stage-bar"></div>

          <div class="subtabs" id="wsStageTabs">
            <button class="subtab active" data-stage="design" type="button">① 板级真值与设计验证</button>
            <button class="subtab" data-stage="reconcile" type="button">② 单反实板照片逐件核销（自动调本板 BOM）</button>
            <button class="subtab" data-stage="change" type="button">③ 决策锁护栏与改版 PR Diff</button>
            <button class="subtab" data-stage="scorecard" type="button">④ 统一验收总表 &amp; AI 修复包</button>
          </div>

          <!-- Stage 1: Design Verification & Extracted Board Truth -->
          <div id="stage-design">
            <div class="row" style="margin-bottom:10px;">
              <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="wsIncludePcbChk" checked /> PCB + 4 层叠层 + @tracespace 实景图</label>
              <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="wsVerifyLcscChk" checked /> 联动核验立创商城库存与成本</label>
              <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="wsDecisionChk" checked /> 同步校验 memfw 决策锁</label>
              <a id="wsOpenCertLink" class="btn sm hidden" href="#" target="_blank" rel="noopener">新窗口打开单文件证书</a>
            </div>
            <div id="wsDesignLog" class="log-box">已选中工作区。点击右上角「① 一键跑设计验证 + 抽真值」即可提取全板 BOM/网表/实景图/立创真值并自动喂给后续所有核销环节。</div>
            <div id="wsAuditLayers" class="layer-strip hidden"></div>
            <div id="wsPcbBox" class="pcb-grid hidden"></div>
            <div id="wsWaveBox" class="wave-box hidden"></div>

            <div style="margin-top:14px;">
              <div class="row between">
                <h3>当前板卡真值 BOM（已被阶段 ② 实板核销与阶段 ③ 决策锁自动共享）</h3>
                <span class="sub" id="wsBomCountText">0 颗器件</span>
              </div>
              <div style="overflow-x:auto;margin-top:8px;">
                <table>
                  <thead><tr><th>位号</th><th>器件值 / 预期型号</th><th>封装</th><th>立创编号</th><th>预期丝印</th><th>防误改保护</th></tr></thead>
                  <tbody id="wsTruthBomBody"></tbody>
                </table>
              </div>
            </div>

            <div id="wsLcscBox" class="hidden" style="margin-top:14px;"></div>
            <iframe id="wsCertFrame" class="cert-frame hidden" title="EDA-Bench 审计证书"></iframe>
          </div>

          <!-- Stage 2: Real-Board DSLR Photo Reconciliation (AUTO-BOUND TO THIS WORKSPACE'S BOM!) -->
          <div id="stage-reconcile" class="hidden">
            <div class="row between" style="margin-bottom:10px;">
              <div>
                <h3 style="margin:0;">把实板单反照片拖进本工作区，自动拿本板 <span id="wsBomRefCount">0</span> 颗真值 BOM 逐件核销</h3>
                <p class="sub" id="wsTipsText">框选主控/PMIC 等局部 1:1 高清 ROI 切片后点击核销，避免单反大图压缩糊字，并自动把核销框回标到实板图上。</p>
              </div>
              <div class="row">
                <select id="wsPhotoSideSel">
                  <option value="top">正面 (Top)</option>
                  <option value="bottom">背面 (Bottom)</option>
                  <option value="detail">局部微距</option>
                </select>
                <label class="btn copper sm" for="wsPhotoUploadInput">上传本板单反照片</label>
                <input type="file" id="wsPhotoUploadInput" accept=".jpg,.jpeg,.png,.webp" class="hidden" />
              </div>
            </div>

            <div class="row" style="margin-bottom:10px;">
              <select id="wsPhotoSel" style="min-width:280px;flex:1;"></select>
              <select id="wsVisionVendorSel" style="min-width:240px;"></select>
              <label class="row" style="gap:5px;font-size:12.5px;"><input type="checkbox" id="wsVisionLcscChk" checked /> 同步查立创库存/替代</label>
              <button class="btn primary" id="wsReconcileBtn" type="button">按本板 BOM 逐件核销</button>
              <button class="btn copper" id="wsAutoTileScanBtn" type="button">自动分块全板扫描</button>
            </div>

            <div class="vision-layout">
              <div>
                <div class="row between" style="margin-bottom:8px;">
                  <div class="row" style="gap:5px;">
                    <button class="btn sm active-tool" id="toolPanBtn" type="button">拖拽平移</button>
                    <button class="btn sm" id="toolRoiBtn" type="button">框选 1:1 高清 ROI</button>
                    <button class="btn sm" id="toolCornerBtn" type="button">4 点板角标定</button>
                    <button class="btn sm" id="toolFitBtn" type="button">适配画布</button>
                    <button class="btn sm" id="tool1to1Btn" type="button">1:1 原像素</button>
                    <button class="btn sm" id="toolClearRoiBtn" type="button">清除框选</button>
                  </div>
                  <div class="row" style="gap:5px;">
                    <select id="wsRefOverlaySel" style="max-width:170px;"></select>
                    <select id="wsOverlayModeSel">
                      <option value="none">纯实拍图</option>
                      <option value="curtain">卷帘对比</option>
                      <option value="blend">半透明叠图</option>
                    </select>
                    <input type="range" id="wsOverlayRange" min="5" max="95" value="50" style="width:76px;" />
                  </div>
                </div>
                <div class="canvas-stage">
                  <canvas id="visionCanvas"></canvas>
                  <div class="canvas-hud">
                    <span class="hud-chip" id="visionHudLeft">等待上传本板单反照片</span>
                    <span class="hud-chip" id="visionHudRight">未框选 ROI</span>
                  </div>
                </div>
                <div id="roiPreviewBox" class="roi-preview-box hidden">
                  <img id="roiPreviewImg" alt="ROI 1:1 高清切片" />
                  <div>
                    <div style="font-weight:700;font-size:12.5px;">已就绪：1:1 无损局部高清切片</div>
                    <div id="roiPreviewMeta" class="sub" style="font-size:11.5px;"></div>
                  </div>
                </div>
              </div>

              <div>
                <div id="wsVisionLog" class="log-box" style="margin-top:0;">上传单反照片后，点击「按本板 BOM 逐件核销」，系统将自动把本工作区的 BOM 清单和设计参考图喂给多模态核验器，输出逐件核销矩阵。</div>
                <div id="wsReconcileBox" style="margin-top:10px;"></div>
              </div>
            </div>
          </div>

          <!-- Stage 3: Decision Guard & PR Diff bound to THIS Workspace -->
          <div id="stage-change" class="hidden">
            <div class="grid-2">
              <div class="panel" style="margin:0;background:var(--surface-2);">
                <div class="row between">
                  <h3>改版 PR 回归对比（对比当前板卡 vs 历史基线）</h3>
                </div>
                <div class="row" style="margin-top:8px;">
                  <select id="wsDiffBaseSel" style="width:100%;"></select>
                  <input type="text" id="wsDiffImmInput" placeholder="禁改位号（如 U1,J1）" style="flex:1;" />
                  <label class="row" style="gap:5px;font-size:12.5px;"><input type="checkbox" id="wsDiffPcbChk" checked /> 含 PCB 红绿叠加</label>
                  <button class="btn primary sm" id="wsRunDiffBtn" type="button">对比当前工作区</button>
                </div>
                <div id="wsDiffLog" class="log-box">选择旧版基线板卡，自动计算相对当前工作区的网表、BOM、PCB DRC 与禁改区漂移。</div>
                <div id="wsDiffLinkBox" class="hidden" style="margin-top:8px;"></div>
              </div>

              <div class="panel" style="margin:0;background:var(--surface-2);">
                <div class="row between">
                  <h3>memfw 设计决策防误改账本</h3>
                  <span class="pill" id="decHashPill">检查账本...</span>
                </div>
                <div class="row" style="margin-top:8px;">
                  <input type="text" id="decTarget" placeholder="位号/网络（如 R1）" style="width:120px;" />
                  <select id="decRuleKind" style="flex:1;">
                    <option value="lock_component">完全锁定器件</option>
                    <option value="require_attr_pattern">属性正则约束</option>
                    <option value="forbid_token_edit">禁止改动关键字</option>
                  </select>
                  <input type="text" id="decPattern" placeholder="正则/值（如 4.7k）" style="width:130px;" />
                </div>
                <div class="row" style="margin-top:6px;">
                  <input type="text" id="decRationale" placeholder="工程理由" style="flex:1;" />
                  <input type="text" id="decQuote" placeholder="原话溯源" style="flex:1;" />
                  <button class="btn primary sm" id="addDecBtn" type="button">锁定</button>
                </div>
                <div style="overflow-x:auto;margin-top:10px;max-height:220px;">
                  <table>
                    <thead><tr><th>目标</th><th>规则</th><th>理由</th><th>操作</th></tr></thead>
                    <tbody id="decTableBody"></tbody>
                  </table>
                </div>
              </div>
            </div>
            <iframe id="wsDiffFrame" class="cert-frame hidden" title="EDA-Bench PR Diff 报告"></iframe>
          </div>

          <!-- Stage 4: Unified Engineering Scorecard & AI Agent Fix Brief -->
          <div id="stage-scorecard" class="hidden">
            <div class="row between">
              <h3>统一工程验收总表 &amp; 结构化 AI 修复任务包</h3>
              <button class="btn primary sm" id="copyAgentFixBtn" type="button">一键复制给 Claude Code / Cursor 修复</button>
            </div>
            <p class="sub" style="margin:4px 0 10px;">将设计验证、立创真值、决策锁、改版 Diff、实板核销全部汇总成一份可执行修复简报，AI 按此改板后再扔回工作区闭环复测。</p>
            <pre class="code-box" id="wsAgentFixPre" style="max-height:420px;"></pre>
          </div>
        </div>
      </main>
    </div>
  </section>

  <!-- ==================== MODE 2: BENCHMARK & ECOSYSTEM ONBOARDING ==================== -->
  <section id="mode-benchmark" class="hidden">
    <div class="panel">
      <h2>把这套工程验证脚手架一键挂到你的 AI Agent / GitHub PR / 命令行</h2>
      <div class="grid-2" style="margin-top:10px;">
        <div>
          <div class="row between"><h3>Claude Code / Cursor / Codex / Antigravity MCP 配置</h3><button class="btn sm" id="copyMcpBtn" type="button">一键复制 JSON</button></div>
          <pre class="code-box" id="ecoMcpPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>GitHub PR 硬件门禁 Action</h3><button class="btn sm" id="copyActionBtn" type="button">一键复制 YAML</button></div>
          <pre class="code-box" id="ecoActionPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>第三方画板 Skill 评测（BYO-Agent）</h3><button class="btn sm" id="copyByoBtn" type="button">一键复制命令</button></div>
          <pre class="code-box" id="ecoByoPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>高频 CLI 速查</h3><button class="btn sm" id="copyCliBtn" type="button">一键复制全部</button></div>
          <pre class="code-box" id="ecoCliPre"></pre>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <h3>50 题基准目录分类分布（离线 Chart.js）</h3>
        <div class="chart-wrap"><canvas id="catChart"></canvas></div>
      </div>
      <div class="panel">
        <h3>macOS / Ubuntu / Windows 三端 300/300 校准时延对比</h3>
        <div class="chart-wrap"><canvas id="osChart"></canvas></div>
      </div>
    </div>

    <div class="panel">
      <h3>50 题基准单题真机 Oracle 验证</h3>
      <div class="row" style="margin-top:8px;">
        <select id="oracleTaskSel" style="min-width:360px;flex:1;"></select>
        <button class="btn primary" id="runOracleBtn" type="button">运行黄金解 + 故障注入验证</button>
      </div>
      <div id="oracleLog" class="log-box">选择 50 题中的任意一题，在隔离无头沙箱中验证“黄金解必过、故障态必抓”。</div>
      <div style="overflow-x:auto;margin-top:12px;max-height:320px;">
        <table>
          <thead><tr><th>题目 ID</th><th>类别</th><th>难度</th><th>硬件板</th><th>覆盖维度</th></tr></thead>
          <tbody id="taskTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <h3>历史生成的审计证书与 PR Diff 报告</h3>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>运行目录</th><th>类型</th><th>生成时间</th><th>报告</th></tr></thead>
          <tbody id="recentTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>
</div>
<script>window.__EDA_STUDIO_BOOT__ = true;</script>
<script src="/assets/vision-canvas.js"></script>
<script src="/assets/studio-app.js"></script>
</body>
</html>`;
}
