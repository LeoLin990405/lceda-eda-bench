import { MCP_PROMPTS, MCP_RESOURCES } from '../mcp/resources-prompts.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import {
  JLCEDA_LOGO_CN_DARK_URI,
  JLCEDA_LOGO_CN_LIGHT_URI,
  JLCEDA_LOGO_EN_DARK_URI,
  JLCEDA_LOGO_EN_LIGHT_URI,
} from '../report/brand-assets.js';

/**
 * Semantic HTML shell for EDA-Bench Studio v4.6 — Minimal Drop-to-AI Hardware Board.
 * Clean default surface (Drop-to-AI + Visual Preview + Minimal Verdict + Inline Sign-Off & PCBA Export)
 * with detailed fix plan, BOM cost optimization, auto-board EMC, and 3D mechanical/post-layout closure folded by default.
 */
export function renderStudioHtml(): string {
  const mcpToolCount = MCP_TOOLS.length;
  const mcpResCount = MCP_RESOURCES.length;
  const mcpPromptCount = MCP_PROMPTS.length;
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark" data-lang="zh">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Studio · 嘉立创 EDA AI 硬件验证看板</title>
<link rel="stylesheet" href="/assets/studio.css" />
<script src="/assets/chart.umd.min.js"></script>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="eco-lockup">
        <img class="jlc-logo jlc-cn-light" src="${JLCEDA_LOGO_CN_LIGHT_URI}" alt="嘉立创EDA专业版" height="20" />
        <img class="jlc-logo jlc-cn-dark" src="${JLCEDA_LOGO_CN_DARK_URI}" alt="嘉立创EDA专业版" height="20" />
        <img class="jlc-logo jlc-en-light" src="${JLCEDA_LOGO_EN_LIGHT_URI}" alt="EasyEDA / JLCEDA Pro" height="20" />
        <img class="jlc-logo jlc-en-dark" src="${JLCEDA_LOGO_EN_DARK_URI}" alt="EasyEDA / JLCEDA Pro" height="20" />
        <span class="eco-sep" aria-hidden="true">×</span>
        <h1>EDA-Bench Studio</h1>
        <span class="kb-engine-pill" id="kbEnginePill" title="本地 JLCEDA Pro CLI 与 Dual-MCP 状态" data-i18n-title="titleEnginePill"><span class="kb-dot ok" id="kbEngineDot"></span><span id="kbEngineText">MCP</span></span>
        <span class="tag">#嘉立创EDA AI生态热身赛</span>
      </div>
    </div>
    <div class="status-strip">
      <select id="kbBoardSelect" class="kb-board-select" aria-label="切换板卡" data-i18n-aria="ariaBoardSelect"></select>
      <div class="studio-lang-switch" role="group" aria-label="Language">
        <button type="button" class="lang-btn active" data-set-lang="zh">中文</button>
        <button type="button" class="lang-btn" data-set-lang="en">EN</button>
      </div>
      <button class="btn sm" id="themeBtn" type="button" data-i18n="themeBtn">深浅色</button>
      <details class="more-menu" id="moreMenu">
        <summary class="btn sm" data-i18n="moreBtn">更多 ▾</summary>
        <div class="more-dropdown" id="mainModeTabs" role="menu">
          <button class="more-item tab active" data-mode="kanban" type="button" role="menuitem" data-i18n="menuKanban">极简看板</button>
          <button class="more-item tab" data-mode="benchmark" type="button" role="menuitem" data-i18n="menuBenchmark">MCP 接入与基准校准</button>
          <button class="more-item tab" data-mode="workspace" type="button" role="menuitem" data-i18n="menuToolbox">工程调试工具箱</button>
          <div class="more-sep"></div>
          <a class="more-item" id="cloudPortalLink" href="https://leolin990405.github.io/lceda-eda-bench/" target="_blank" rel="noopener" data-i18n="cloudPortal">云端公开门户</a>
        </div>
      </details>
    </div>
  </header>

  <div class="subview-bar hidden" id="subViewBar">
    <button class="btn sm" id="backToKanbanBtn" type="button" data-i18n="backKanban">← 返回极简看板</button>
    <span class="sub" id="subViewTitle"></span>
  </div>

  <!-- ==================== MODE 0 (DEFAULT): ULTRA-MINIMAL DROP-TO-AI BOARD ==================== -->
  <section id="mode-kanban" class="kb-minimal" role="tabpanel" aria-label="AI 硬件极简看板" data-i18n-aria="ariaKanbanPanel">
    <!-- Single-line Zero-Config Drop-to-AI Strip -->
    <div class="kb-drop-bar" id="kbDropBar">
      <div class="kb-drop-left">
        <span class="kb-drop-title" data-i18n="kbDropPrompt">把工程 <code>.zip</code> 或实板照片拖到这里，让 AI 自动跑完</span>
        <label class="btn sm" for="kbDropInput" data-i18n="kbDropPick">选择文件</label>
        <input type="file" id="kbDropInput" accept=".zip,.jpg,.jpeg,.png,.webp" class="hidden" />
        <span class="kb-drop-status hidden" id="kbDropStatus"></span>
      </div>
      <div class="kb-drop-right">
        <select id="kbAgentSelect" class="kb-agent-select" aria-label="选择本机原生 Agent" data-i18n-aria="ariaAgentSelect"></select>
        <select id="kbSkillSelect" class="kb-agent-select" aria-label="选择伴生 Skill" data-i18n-aria="ariaSkillSelect">
          <option value="">无 Skill</option>
          <option value="skills/eda-bench-verify/SKILL.md">Skill: eda-bench-verify</option>
        </select>
        <button class="btn primary sm" id="kbRunAgentBtn" type="button" data-i18n="kbRunAgent">开始运行</button>
        <button class="btn sm" id="kbCopyBriefBtn" type="button" data-i18n="kbCopyBrief">复制提示词</button>
      </div>
    </div>

    <!-- Calm 2-Column Result Stage (Visual Left · Verdict & Folded Details Right) -->
    <div class="kb-stage">
      <article class="kb-card kb-visual-card">
        <div class="kb-card-head">
          <div class="row" style="gap:8px;align-items:center;min-width:0;">
            <h2 class="kb-board-name" id="kbBoardName">-</h2>
            <span class="chip" id="kbKindChip">-</span>
          </div>
          <span class="sub" id="kbVisualMeta"></span>
        </div>
        <div id="kbVisualBody" class="kb-visual-body"></div>
      </article>

      <article class="kb-card kb-verdict-card">
        <div class="kb-verdict-head">
          <div class="row between" style="align-items:flex-end;">
            <div>
              <div class="kb-verdict-lbl" data-i18n="kbVerdictLbl">验收结论</div>
              <div class="row" style="gap:10px;align-items:center;margin-top:6px;">
                <span id="kbVerdictPill"></span>
                <span class="kb-score-num" id="kbScoreNum">—</span>
              </div>
            </div>
            <div class="row" style="gap:6px;">
              <button class="btn sm hidden" id="kbExportPcbaBtn" type="button" data-i18n="kbExportPcba">导出已验签 PCBA 投板包</button>
              <a class="btn primary sm hidden" id="kbBundleLink" href="#" download data-i18n="kbBundleLink">下载已验证工程</a>
              <a class="btn sm hidden" id="kbCertLink" href="#" target="_blank" rel="noopener" data-i18n="kbCertLink">验收证书</a>
            </div>
          </div>
        </div>

        <div id="kbPcbaGateRow" class="kb-pcba-gate hidden"></div>
        <div id="kbAgentMeta" class="kb-agent-meta hidden"></div>
        <div id="kbRisksBody" class="kb-risks-body"></div>
        <div id="kbSignOffPanel" class="kb-signoff-panel hidden"></div>

        <!-- Secondary Details Folded by Default -->
        <details class="kb-fold" id="kbDetailsFold">
          <summary data-i18n="kbFoldSummary">展开详情（5 阶段 · 电源树 · 制板签核 · 物理闭环 · 成本优化与修复建议）</summary>
          <div class="kb-fold-inner">
            <div class="kb-fold-sec-title" data-i18n="kbFoldStages">5 阶段验证状态</div>
            <div class="kb-stepper-compact" id="kbStepper"></div>
            <div class="kb-fold-meta" id="kbFoldMeta"></div>
            <div class="kb-fold-sec-title hidden" id="kbPowerTreeTitle" style="margin-top:12px;" data-i18n="kbFoldPowerTree">电源树与模拟 RC SPICE 仿真</div>
            <div id="kbPowerTreeBox" class="kb-history-box kb-info-box hidden"></div>
            <div class="kb-fold-sec-title hidden" id="kbFabSignOffTitle" style="margin-top:12px;" data-i18n="kbFoldFabSignOff">制板签核门禁与人工确认项</div>
            <div id="kbFabSignOffBox" class="kb-history-box kb-info-box hidden"></div>
            <details class="kb-subfold hidden" id="kbFixPlanFold">
              <summary data-i18n="kbFoldFixPlan">确定性修复建议（含物理公式）</summary>
              <div id="kbFixPlanBox" class="kb-subfold-body"></div>
            </details>
            <details class="kb-subfold hidden" id="kbBomOptFold">
              <summary data-i18n="kbFoldBomOpt">嘉立创 BOM 成本与基础库优化</summary>
              <div id="kbBomOptBox" class="kb-subfold-body"></div>
            </details>
            <details class="kb-subfold hidden" id="kbAutoBoardFold">
              <summary data-i18n="kbFoldAutoBoard">自动 PCB EMC/PI 体检</summary>
              <div id="kbAutoBoardBox" class="kb-subfold-body"></div>
            </details>
            <details class="kb-subfold hidden" id="kbClosureFold">
              <summary data-i18n="kbFoldClosure">物理闭环体检（3D 装配与后仿真寄生）</summary>
              <div id="kbClosureBox" class="kb-subfold-body"></div>
            </details>
            <div class="kb-fold-sec-title hidden" id="kbAgentHistoryTitle" style="margin-top:12px;" data-i18n="kbFoldHistory">多原生 Agent 同板横向对比</div>
            <div id="kbAgentHistoryBox" class="kb-history-box hidden"></div>
            <div class="kb-fold-sec-title hidden" id="kbAgentLogTitle" style="margin-top:14px;" data-i18n="kbFoldAgentLog">运行日志解读</div>
            <div class="kb-history-box kb-info-box hidden" id="kbAgentLogBox"></div>
            <details class="raw-log-fold" style="margin-top:14px;">
              <summary data-i18n="kbFoldPrompt">查看封装给 AI 的提示词（drop-and-run）</summary>
              <pre class="raw-log-pre" id="kbPromptPreview"></pre>
            </details>
          </div>
        </details>
      </article>
    </div>
  </section>

  <!-- ==================== MODE 1 (COLLAPSED ADVANCED TOOLBOX): ENGINEERING CONTROLS ==================== -->
  <section id="mode-workspace" class="hidden" role="tabpanel">
    <div class="adv-status-bar">
      <span class="pill" id="cliPill">检测 CLI 中...</span>
      <span class="pill" id="guiSessionPill">桌面窗口: 检测中</span>
      <span class="pill" id="spicePill">检测仿真器...</span>
      <span class="pill ok" id="taskPill">基准目录加载中...</span>
      <span class="pill" id="decPill">决策锁: 0</span>
      <span class="ver" id="verTag">v1.0.0-rc1</span>
    </div>
    <div class="workspace-shell">
      <!-- Left Rail: Board Workspaces + Instant Search + Dropzone + New Contract -->
      <aside class="ws-sidebar" aria-label="板卡工作区列表">
        <div class="ws-drop-mini" id="universalDropzone">
          <div style="font-weight:700;font-size:13px;" data-i18n="dropTitle">拖入工程包或实板单反照片</div>
          <div class="sub" style="font-size:11.5px;margin:4px 0 8px;" data-i18n="dropSub"><code>.zip</code> (.eprj3 / Gerber) 建新工作区<br/><code>.jpg/.png/.webp</code> 直接挂到当前板卡核销</div>
          <label class="btn primary sm" for="universalFileInput" data-i18n="pickFile">选择文件 / 单反原图</label>
          <input type="file" id="universalFileInput" accept=".zip,.jpg,.jpeg,.png,.webp" class="hidden" />
          <div id="universalUploadStatus" class="sub hidden" style="margin-top:6px;color:var(--emerald);font-weight:600;font-size:11.5px;"></div>
        </div>

        <div class="row between" style="margin-top:2px;">
          <strong style="font-size:12.5px;"><span data-i18n="wsHeading">板卡工作区</span> (<span id="wsVisibleCount">0</span>/<span id="wsCount">0</span>)</strong>
          <button class="btn sm" id="toggleNewWsBtn" type="button" data-i18n="newContract">+ 新建契约</button>
        </div>

        <div class="search-wrap">
          <input type="search" id="wsSearchInput" placeholder="筛选板卡名称、类型或状态..." aria-label="筛选板卡工作区" />
          <span class="kbd" aria-hidden="true">/</span>
        </div>

        <div class="filter-chips" id="wsFilterBar" role="group" aria-label="板卡分类筛选">
          <button type="button" class="filter-chip active" data-ws-filter="all" aria-pressed="true" data-i18n="fAll">全部</button>
          <button type="button" class="filter-chip" data-ws-filter="eprj3" aria-pressed="false">.eprj3</button>
          <button type="button" class="filter-chip" data-ws-filter="real_board_contract" aria-pressed="false" data-i18n="fContract">实板契约</button>
          <button type="button" class="filter-chip" data-ws-filter="attention" aria-pressed="false" data-i18n="fAttention">待处理</button>
        </div>

        <div id="newWsForm" class="panel hidden" style="padding:10px;margin:0;background:var(--surface-2);box-shadow:none;">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;">新建自定义板卡 / 屏幕模块契约</div>
          <input type="text" id="newWsName" placeholder="名称（如 3.5寸 SPI 屏幕驱动板）" style="width:100%;margin-bottom:6px;" />
          <input type="text" id="newWsSub" placeholder="规格说明（如 ILI9488 + 3.3V LDO）" style="width:100%;margin-bottom:6px;" />
          <textarea id="newWsBom" rows="3" placeholder="预期关键器件 BOM，每行一颗：&#10;U1, ILI9488, QFN-48&#10;U2, AMS1117-3.3, SOT-223" style="width:100%;margin-bottom:6px;font-size:12px;"></textarea>
          <button class="btn primary sm" id="createWsBtn" type="button" style="width:100%;justify-content:center;">创建工作区</button>
        </div>

        <div class="ws-list" id="wsList" role="listbox" aria-label="可选板卡工作区"></div>
      </aside>

      <!-- Right Stage: Selected Board's Unified Engineering Pipeline -->
      <main style="min-width:0;">
        <div class="panel" id="wsHeaderPanel">
          <div class="row between">
            <div style="min-width:0;">
              <div class="row" style="gap:8px;">
                <h2 id="wsTitle" style="margin:0;">请选择左侧一块硬件板卡</h2>
                <span id="wsGateBadge"></span>
                <span class="chip" id="wsKindChip">-</span>
              </div>
              <p class="sub" id="wsSubtitle" style="margin-top:4px;">所有设计验证、立创 BOM、决策锁、改版 Diff 与实板照片核销均共享当前板卡的同一份真值底座。</p>
            </div>
            <div class="row">
              <button class="btn primary" id="wsRunDesignBtn" type="button" data-i18n="runDesign">运行设计验证与真值抽取</button>
              <button class="btn sm" id="wsWatchToggleBtn" type="button" data-i18n="watchToggle">开启 Cmd+S 实时伴生监控</button>
              <button class="btn sm" id="wsCopyFixBtn" type="button" data-i18n="copyFix">复制 AI 修复任务包</button>
            </div>
          </div>

          <div id="wsStageBar" class="stage-bar"></div>

          <div class="subtabs" id="wsStageTabs" role="tablist" aria-label="单板验证阶段">
            <button class="subtab active" data-stage="design" type="button" role="tab" aria-selected="true" aria-controls="stage-design" data-i18n="stage1">1. 板级真值与设计验证</button>
            <button class="subtab" data-stage="reconcile" type="button" role="tab" aria-selected="false" aria-controls="stage-reconcile" data-i18n="stage2">2. 单反实板照片逐件核销</button>
            <button class="subtab" data-stage="change" type="button" role="tab" aria-selected="false" aria-controls="stage-change" data-i18n="stage3">3. 决策锁护栏与改版 PR Diff</button>
            <button class="subtab" data-stage="scorecard" type="button" role="tab" aria-selected="false" aria-controls="stage-scorecard" data-i18n="stage4">4. 统一验收总表与修复包</button>
          </div>

          <!-- Stage 1: Design Verification & Extracted Board Truth -->
          <div id="stage-design" role="tabpanel">
            <div class="row" style="margin-bottom:10px;">
              <label class="row" style="gap:6px;font-size:12.5px;"><input type="checkbox" id="wsIncludePcbChk" checked /> <span data-i18n="chkPcb">PCB + 4 层叠层 + @tracespace 实景图</span></label>
              <label class="row" style="gap:6px;font-size:12.5px;"><input type="checkbox" id="wsVerifyLcscChk" checked /> <span data-i18n="chkLcsc">联动核验立创商城库存与成本</span></label>
              <label class="row" style="gap:6px;font-size:12.5px;"><input type="checkbox" id="wsDecisionChk" checked /> <span data-i18n="chkDec">同步校验 memfw 决策锁</span></label>
              <a id="wsOpenCertLink" class="btn sm hidden" href="#" target="_blank" rel="noopener" data-i18n="openCert">新窗口打开单文件证书</a>
            </div>
            <div id="wsDesignLog" class="log-box" data-i18n="designLogInit">已选中工作区。点击右上角「运行设计验证与真值抽取」提取全板 BOM、网表、实景图与立创真值。</div>
            <div id="wsAuditLayers" class="layer-strip hidden"></div>
            <div id="wsPcbBox" class="pcb-grid hidden"></div>
            <div id="wsWaveBox" class="wave-box hidden"></div>

            <div style="margin-top:16px;">
              <div class="bom-toolbar">
                <div>
                  <h3 style="margin:0;" data-i18n="bomHeading">板级真值 BOM（与实板核销及决策锁共享）</h3>
                  <span class="sub" id="wsBomCountText">0 颗器件</span>
                </div>
                <input type="search" id="wsBomSearchInput" class="bom-search" placeholder="过滤位号、型号、封装、立创编号或丝印..." aria-label="过滤板级真值 BOM" />
              </div>
              <div class="table-scroll">
                <table>
                  <thead><tr><th>位号</th><th>器件值 / 预期型号</th><th>封装</th><th>立创编号</th><th>预期丝印</th><th>防误改保护</th></tr></thead>
                  <tbody id="wsTruthBomBody"></tbody>
                </table>
              </div>
            </div>

            <div id="wsLcscBox" class="hidden" style="margin-top:16px;"></div>
            <iframe id="wsCertFrame" class="cert-frame hidden" title="EDA-Bench 审计证书"></iframe>
          </div>

          <!-- Stage 2: Real-Board DSLR Photo Reconciliation (AUTO-BOUND TO THIS WORKSPACE'S BOM!) -->
          <div id="stage-reconcile" class="hidden" role="tabpanel">
            <div class="row between" style="margin-bottom:10px;">
              <div style="min-width:0;">
                <h3 style="margin:0;">实板单反照片逐件核销（自动绑定本板 <span id="wsBomRefCount">0</span> 颗真值 BOM）</h3>
                <p class="sub" id="wsTipsText">框选主控/PMIC 等局部 1:1 高清 ROI 切片后点击核销；点击右侧已定位器件行可直接缩放并脉冲高亮对应元件。</p>
              </div>
              <div class="row">
                <select id="wsPhotoSideSel" aria-label="板面方向">
                  <option value="top">正面 (Top)</option>
                  <option value="bottom">背面 (Bottom)</option>
                  <option value="detail">局部微距</option>
                </select>
                <label class="btn copper sm" for="wsPhotoUploadInput">上传单反照片</label>
                <input type="file" id="wsPhotoUploadInput" accept=".jpg,.jpeg,.png,.webp" class="hidden" />
              </div>
            </div>

            <div class="row" style="margin-bottom:10px;">
              <select id="wsPhotoSel" style="flex:1 1 240px;width:100%;min-width:0;max-width:100%;" aria-label="选择已挂载实板照片"></select>
              <select id="wsVisionVendorSel" style="flex:1 1 220px;width:100%;min-width:0;max-width:100%;" aria-label="选择多模态视觉模型"></select>
              <label class="row" style="gap:5px;font-size:12.5px;"><input type="checkbox" id="wsVisionLcscChk" checked /> 联动立创查料</label>
              <button class="btn primary" id="wsReconcileBtn" type="button">按本板 BOM 核销</button>
              <button class="btn copper" id="wsAutoTileScanBtn" type="button">分块全板扫描</button>
            </div>

            <div class="vision-layout">
              <div style="min-width:0;">
                <div class="row between" style="margin-bottom:8px;">
                  <div class="row" style="gap:5px;">
                    <button class="btn sm active-tool" id="toolPanBtn" type="button">拖拽平移</button>
                    <button class="btn sm" id="toolRoiBtn" type="button">框选 1:1 ROI</button>
                    <button class="btn sm" id="toolCornerBtn" type="button">4 点板角标定</button>
                    <button class="btn sm" id="toolFitBtn" type="button">适配画布</button>
                    <button class="btn sm" id="tool1to1Btn" type="button">1:1 原像素</button>
                    <button class="btn sm" id="toolClearRoiBtn" type="button">清除框选</button>
                  </div>
                  <div class="row" style="gap:5px;">
                    <select id="wsRefOverlaySel" style="max-width:170px;" aria-label="参考设计图"></select>
                    <select id="wsOverlayModeSel" aria-label="叠图模式">
                      <option value="none">纯实拍图</option>
                      <option value="curtain">卷帘对比</option>
                      <option value="blend">半透明叠图</option>
                    </select>
                    <input type="range" id="wsOverlayRange" min="5" max="95" value="50" style="width:76px;" aria-label="叠图比例" />
                  </div>
                </div>
                <div class="canvas-stage" id="visionCanvasStage">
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

              <div style="min-width:0;">
                <div id="wsVisionLog" class="log-box" style="margin-top:0;">上传单反照片后，点击「按本板 BOM 核销」，系统将自动注入本工作区 BOM 清单并输出逐件核销矩阵。</div>
                <div id="wsReconcileBox" style="margin-top:10px;"></div>
              </div>
            </div>
          </div>

          <!-- Stage 3: Decision Guard & PR Diff bound to THIS Workspace -->
          <div id="stage-change" class="hidden" role="tabpanel">
            <div class="grid-2">
              <div class="panel" style="margin:0;background:var(--surface-2);box-shadow:none;">
                <div class="row between">
                  <h3>改版 PR 回归对比（当前板卡 vs 历史基线）</h3>
                </div>
                <div class="row" style="margin-top:8px;">
                  <select id="wsDiffBaseSel" style="width:100%;" aria-label="选择基线板卡"></select>
                  <input type="text" id="wsDiffImmInput" placeholder="禁改位号（如 U1,J1）" style="flex:1;min-width:140px;" />
                  <label class="row" style="gap:5px;font-size:12.5px;"><input type="checkbox" id="wsDiffPcbChk" checked /> 含 PCB 红绿叠加</label>
                  <button class="btn primary sm" id="wsRunDiffBtn" type="button">运行回归对比</button>
                </div>
                <div id="wsDiffLog" class="log-box">选择旧版基线板卡，自动计算相对当前工作区的网表、BOM、PCB DRC 与禁改区漂移。</div>
                <div id="wsDiffLinkBox" class="hidden" style="margin-top:8px;"></div>
              </div>

              <div class="panel" style="margin:0;background:var(--surface-2);box-shadow:none;">
                <div class="row between">
                  <h3>memfw 设计决策防误改账本</h3>
                  <span class="pill" id="decHashPill">检查账本...</span>
                </div>
                <div class="row" style="margin-top:8px;">
                  <input type="text" id="decTarget" placeholder="位号/网络（如 R1）" style="width:120px;" />
                  <select id="decRuleKind" style="flex:1;min-width:130px;">
                    <option value="lock_component">完全锁定器件</option>
                    <option value="require_attr_pattern">属性正则约束</option>
                    <option value="forbid_token_edit">禁止改动关键字</option>
                  </select>
                  <input type="text" id="decPattern" placeholder="正则/值（如 4.7k）" style="width:130px;" />
                </div>
                <div class="row" style="margin-top:6px;">
                  <input type="text" id="decRationale" placeholder="工程理由" style="flex:1;min-width:130px;" />
                  <input type="text" id="decQuote" placeholder="原话溯源" style="flex:1;min-width:130px;" />
                  <button class="btn primary sm" id="addDecBtn" type="button">写入锁定</button>
                </div>
                <div class="table-scroll" style="margin-top:10px;max-height:220px;background:var(--surface);">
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
          <div id="stage-scorecard" class="hidden" role="tabpanel">
            <div class="row between">
              <h3>统一工程验收总表与结构化 AI 修复任务包</h3>
              <button class="btn primary sm" id="copyAgentFixBtn" type="button">复制给 Claude Code / Cursor</button>
            </div>
            <p class="sub" style="margin:4px 0 10px;">将设计验证、立创真值、决策锁、改版 Diff、实板核销汇总为可执行修复简报，AI 改板后再投回本工作区闭环复测。</p>
            <pre class="code-box" id="wsAgentFixPre" style="max-height:420px;"></pre>
          </div>
        </div>
      </main>
    </div>
  </section>

  <!-- ==================== MODE 2: BENCHMARK & ECOSYSTEM ONBOARDING ==================== -->
  <section id="mode-benchmark" class="hidden" role="tabpanel">
    <!-- MCP Server Full Capability Triad -->
    <div class="panel" id="ecoMcpCapPanel">
      <div class="row between">
        <div>
          <h2 style="margin:0;">MCP 协议能力矩阵（Tools · Resources · Prompts）</h2>
          <p class="sub" style="margin-top:3px;">零依赖 stdio MCP Server 原生向 Claude Code、Cursor、Codex、Antigravity 暴露确定性硬件裁判、知识资源与工作流提示词。</p>
        </div>
        <div class="row" id="ecoMcpCounts">
          <span class="pill ok">${mcpToolCount} Tools</span>
          <span class="pill">${mcpResCount} Resources</span>
          <span class="pill copper">${mcpPromptCount} Prompts</span>
        </div>
      </div>
      <div class="mcp-triad">
        <div class="mcp-col">
          <div class="mcp-col-head">
            <strong style="font-size:13px;">Tools（确定性工具）</strong>
            <span class="chip" id="ecoToolsCount">${mcpToolCount}</span>
          </div>
          <div class="mcp-list" id="ecoMcpToolsList"></div>
        </div>
        <div class="mcp-col">
          <div class="mcp-col-head">
            <strong style="font-size:13px;">Resources（只读上下文资源）</strong>
            <span class="chip" id="ecoResourcesCount">${mcpResCount}</span>
          </div>
          <div class="mcp-list" id="ecoMcpResourcesList"></div>
        </div>
        <div class="mcp-col">
          <div class="mcp-col-head">
            <strong style="font-size:13px;">Prompts（工程验收工作流）</strong>
            <span class="chip" id="ecoPromptsCount">${mcpPromptCount}</span>
          </div>
          <div class="mcp-list" id="ecoMcpPromptsList"></div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="row between">
        <h2 style="margin:0;">接入 AI Agent / 嘉立创原生扩展 (.eext) / GitHub PR 套件</h2>
        <a class="btn primary sm" id="downloadEextBtn" href="/api/extension/download" download>下载嘉立创原生扩展 (.eext)</a>
      </div>
      <div class="grid-2" style="margin-top:10px;">
        <div>
          <div class="row between"><h3>双 MCP 联合配置（lceda-pro + eda-bench）</h3><button class="btn sm" id="copyMcpBtn" type="button">复制双 MCP JSON</button></div>
          <pre class="code-box" id="ecoMcpPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>GitHub PR 硬件门禁 Action</h3><button class="btn sm" id="copyActionBtn" type="button">复制 YAML</button></div>
          <pre class="code-box" id="ecoActionPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>第三方画板 Skill 评测（BYO-Agent）</h3><button class="btn sm" id="copyByoBtn" type="button">复制命令</button></div>
          <pre class="code-box" id="ecoByoPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>高频 CLI 与 Skill 速查</h3><button class="btn sm" id="copyCliBtn" type="button">复制命令</button></div>
          <pre class="code-box" id="ecoCliPre"></pre>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <h3 id="catChartTitle">基准目录分类分布（离线 Chart.js）</h3>
        <div class="chart-wrap"><canvas id="catChart"></canvas></div>
      </div>
      <div class="panel">
        <h3>macOS / Ubuntu / Windows 三端校准时延对比</h3>
        <div class="chart-wrap"><canvas id="osChart"></canvas></div>
      </div>
    </div>

    <div class="panel">
      <div class="row between" style="margin-bottom:8px;">
        <h3 id="oraclePanelTitle" style="margin:0;">基准单题真机 Oracle 验证</h3>
        <input type="search" id="taskBenchSearch" class="bom-search" placeholder="筛选基准题 ID、类别、板卡..." aria-label="筛选基准题库" />
      </div>
      <div class="row" style="margin-top:8px;">
        <select id="oracleTaskSel" style="flex:1 1 260px;width:100%;min-width:0;max-width:100%;" aria-label="选择基准题"></select>
        <button class="btn primary" id="runOracleBtn" type="button">运行黄金解与故障注入验证</button>
      </div>
      <div id="oracleLog" class="log-box">选择任意基准题，在隔离无头沙箱中验证「黄金解必过、故障态必抓」。</div>
      <div class="table-scroll" style="margin-top:12px;max-height:320px;">
        <table>
          <thead><tr><th>题目 ID</th><th>类别</th><th>难度</th><th>硬件板</th><th>覆盖维度</th></tr></thead>
          <tbody id="taskTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <h3>历史审计证书与 PR Diff 报告</h3>
      <div class="table-scroll">
        <table>
          <thead><tr><th>运行目录</th><th>类型</th><th>生成时间</th><th>报告</th></tr></thead>
          <tbody id="recentTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>
</div>
<div id="studioToastRegion" class="toast-region" aria-live="polite" aria-atomic="false"></div>
<script>window.__EDA_STUDIO_BOOT__ = true;</script>
<script src="/assets/vision-canvas.js"></script>
<script src="/assets/studio-app.js"></script>
</body>
</html>`;
}
