/**
 * Semantic HTML shell for EDA-Bench Studio v2 (Chinese-first hardware workbench).
 * Modular CSS (`/assets/studio.css`), DSLR Optical Canvas (`/assets/vision-canvas.js`),
 * and SPA logic (`/assets/studio-app.js`) are served locally by Hono with zero CDN deps.
 */
export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Studio · 嘉立创 EDA 硬件评测与实板视觉工作台</title>
<link rel="stylesheet" href="/assets/studio.css" />
<script src="/assets/chart.umd.min.js"></script>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <h1>EDA-Bench Studio</h1>
      <span class="ver" id="verTag">v1.0.0-rc1</span>
      <span class="tag">#嘉立创EDA AI生态热身赛 · 开源硬件确定性裁判与实板视觉工作台</span>
    </div>
    <div class="status-strip">
      <span class="pill" id="cliPill">检测 CLI 中...</span>
      <span class="pill" id="spicePill">检测仿真器...</span>
      <span class="pill ok" id="taskPill">50 题 · 7 块真板</span>
      <span class="pill" id="decPill">决策规则: 0</span>
      <button class="btn sm" id="themeBtn" type="button">深浅色切换</button>
    </div>
  </header>

  <section class="dropzone" id="universalDropzone">
    <div>
      <div class="dropzone-title">拖入你的硬件工程或单反实板照片，零命令行直接开始</div>
      <div class="dropzone-desc">支持打包的 <code>.eprj3</code> 工程 <code>.zip</code>、Gerber 制造 <code>.zip</code>，或单反拍摄的高清实板照片（<code>.jpg / .png / .webp</code>，最高 50MB，自动识别进入对应工作台）。</div>
      <div id="universalUploadStatus" class="sub hidden" style="margin-top:6px;color:var(--emerald);font-weight:600;"></div>
    </div>
    <div class="row">
      <label class="btn primary" for="universalFileInput">选择 .zip 或单反照片</label>
      <input type="file" id="universalFileInput" accept=".zip,.jpg,.jpeg,.png,.webp" class="hidden" />
      <button class="btn" type="button" onclick="window.__switchStudioTab('vision')">进入实板单反测试台</button>
      <button class="btn" type="button" onclick="window.__switchStudioTab('ecosystem')">一键接入 MCP / CI</button>
    </div>
  </section>

  <nav class="tabs" id="navTabs">
    <button class="tab active" data-tab="audit" type="button">硬件五层体检</button>
    <button class="tab" data-tab="vision" type="button">实板单反视觉 AOI</button>
    <button class="tab" data-tab="diff" type="button">硬件 PR 改版 Diff</button>
    <button class="tab" data-tab="oracle" type="button">BOM 查价与 50 题基准</button>
    <button class="tab" data-tab="decisions" type="button">设计决策账本</button>
    <button class="tab" data-tab="ecosystem" type="button">一键接入与数据看板</button>
  </nav>

  <!-- Workspace 1: 5-Layer Hardware Audit -->
  <section id="tab-audit">
    <div class="panel">
      <h2>你是谁？点对应场景直接上手</h2>
      <div id="personaGrid" class="grid-4" style="margin-top:10px;"></div>
    </div>

    <div class="panel">
      <h2>五层四态确定性体检（实时流式输出）</h2>
      <div class="row" style="margin-top:8px;">
        <select id="auditProjectSel" style="min-width:340px;flex:1;"></select>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="auditPcbChk" checked /> 启用 PCB + 4 层叠层 + @tracespace 实景图</label>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="auditLcscChk" checked /> 实时核验立创商城 LCSC 库存与单价</label>
        <button class="btn primary" id="runAuditBtn" type="button">开始五层体检</button>
      </div>
      <div id="auditLog" class="log-box">已就绪。拖入自己的 .eprj3 压缩包，或选择上方任意板卡，点击「开始五层体检」即可实时查看 L1–L5 报告、正反面 PCB 实景图、有源仿真波形与立创目录真值。</div>
      <div id="auditResultBar" class="row between hidden" style="margin-top:12px;">
        <div id="auditVerdictSummary"></div>
        <div class="row">
          <button class="btn sm" id="jumpCertBtn" type="button">跳至交互式 Gerber 证书</button>
          <a id="auditOpenLink" class="btn sm" href="#" target="_blank" rel="noopener">新窗口打开单文件证书</a>
        </div>
      </div>
      <div id="auditLayers" class="layer-strip hidden"></div>
      <div id="auditPcbBox" class="pcb-grid hidden"></div>
      <div id="auditWaveBox" class="wave-box hidden"></div>
      <div id="auditLcscBox" class="hidden" style="margin-top:12px;"></div>
      <iframe id="auditCertFrame" class="cert-frame hidden" title="EDA-Bench 审计证书"></iframe>
    </div>
  </section>

  <!-- Workspace 2: DSLR Real-Board Optical Inspection -->
  <section id="tab-vision" class="hidden">
    <div class="panel">
      <div class="row between">
        <div>
          <h2>单反实板高清光学巡检台（实板丝印盘点 + 设计稿卷帘核验）</h2>
          <p class="sub">专为 24MP–60MP 单反高密度开发板实拍设计：浏览器原生 1:1 局部 ROI 裁剪防糊字，识别芯片丝印后自动查立创商城库存与价格。</p>
        </div>
        <div class="row">
          <label class="btn copper" for="visionFileInput">上传单反实板照片</label>
          <input type="file" id="visionFileInput" accept=".jpg,.jpeg,.png,.webp" class="hidden" />
        </div>
      </div>

      <div id="boardProfileGrid" class="grid-3" style="margin-top:12px;"></div>

      <div class="row" style="margin-top:12px;">
        <input type="text" id="photoBoardLabelInput" placeholder="板卡标签（如 Raspberry Pi Pico 2 W / 小宝 NAS RK3566 / RK3568）" style="min-width:280px;flex:1;" />
        <select id="photoSideSel">
          <option value="top">正面 (Top)</option>
          <option value="bottom">背面 (Bottom)</option>
          <option value="detail">局部微距特写</option>
        </select>
        <select id="visionPhotoSel" style="min-width:300px;flex:1;"></select>
      </div>
    </div>

    <div class="vision-layout">
      <div class="panel" style="margin-bottom:0;">
        <div class="row between" style="margin-bottom:10px;">
          <div class="row" style="gap:6px;">
            <button class="btn sm active-tool" id="toolPanBtn" type="button">拖拽平移</button>
            <button class="btn sm" id="toolRoiBtn" type="button">框选 1:1 高清 ROI</button>
            <button class="btn sm" id="toolCornerBtn" type="button">4 点板角标定</button>
            <button class="btn sm" id="toolFitBtn" type="button">适配画布</button>
            <button class="btn sm" id="tool1to1Btn" type="button">1:1 原像素</button>
            <button class="btn sm" id="toolClearRoiBtn" type="button">清除框选</button>
          </div>
          <div class="row" style="gap:6px;">
            <select id="visionRefSel" style="max-width:200px;"></select>
            <select id="visionOverlayModeSel">
              <option value="none">纯实拍图</option>
              <option value="curtain">卷帘对比</option>
              <option value="blend">半透明叠图</option>
            </select>
            <input type="range" id="visionOverlayRange" min="5" max="95" value="50" style="width:90px;" />
          </div>
        </div>
        <div class="canvas-stage">
          <canvas id="visionCanvas"></canvas>
          <div class="canvas-hud">
            <span class="hud-chip" id="visionHudLeft">等待上传实板单反照片</span>
            <span class="hud-chip" id="visionHudRight">未框选 ROI</span>
          </div>
        </div>
        <div id="roiPreviewBox" class="roi-preview-box hidden">
          <img id="roiPreviewImg" alt="ROI 1:1 高清切片" />
          <div>
            <div style="font-weight:700;font-size:13px;">已就绪：1:1 无损局部高清切片</div>
            <div id="roiPreviewMeta" class="sub" style="font-size:12px;"></div>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-bottom:0;">
        <h3>多模态 AOI 丝印读数与立创联查</h3>
        <div class="row" style="margin-top:8px;">
          <select id="visionModeSel" style="width:100%;">
            <option value="inventory_silkscreen">模式 A：仅实板单反图 · 芯片丝印逆向盘点 + 查立创商城</option>
            <option value="design_vs_pcba">模式 B：设计稿 vs 实板 · 漏件/错件/极性/连锡 AOI 核验</option>
          </select>
          <select id="visionVendorSel" style="width:100%;"></select>
          <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="visionLcscChk" checked /> 识别丝印后自动联查立创商城（库存/价格/Basic）</label>
          <button class="btn primary" id="runVisionInspectBtn" type="button" style="width:100%;justify-content:center;">开始实板光学分析（优先用框选 ROI）</button>
        </div>
        <div id="visionLog" class="log-box">提示：拍完 Pico 2 W / 小宝 NAS RK3566 / RK3568 后直接拖进来。建议先点「框选 1:1 高清 ROI」框住主控/PMIC 区域再点分析，细小激光丝印清晰度远超整图压缩。</div>
        <div id="visionResultBox" class="hidden" style="margin-top:12px;"></div>
      </div>
    </div>
  </section>

  <!-- Workspace 3: Hardware PR Visual Diff -->
  <section id="tab-diff" class="hidden">
    <div class="panel">
      <h2>硬件 PR 双版本语义与红绿叠加 Diff</h2>
      <div class="row" style="margin-top:8px;">
        <label>旧版本 Base:</label>
        <select id="diffBaseSel" style="min-width:260px;flex:1;"></select>
        <label>新版本 Head:</label>
        <select id="diffHeadSel" style="min-width:260px;flex:1;"></select>
      </div>
      <div class="row" style="margin-top:10px;">
        <input type="text" id="diffImmutableInput" placeholder="禁改位号（逗号分隔，如 U1,J1）" style="min-width:240px;" />
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="diffPcbChk" checked /> 包含 PCB Gerber 红绿叠加与器件位移箭头</label>
        <button class="btn primary" id="runDiffBtn" type="button">运行 PR Diff 对比</button>
      </div>
      <div id="diffLog" class="log-box">选择两个版本的 .eprj3（支持自己上传的压缩包或内置样板），即可对比网表、BOM、PCB DRC 与禁改区漂移。</div>
      <div id="diffResultBar" class="row between hidden" style="margin-top:12px;">
        <div id="diffSummary"></div>
        <a id="diffOpenLink" class="btn sm" href="#" target="_blank" rel="noopener">新窗口打开 Diff 报告</a>
      </div>
      <iframe id="diffFrame" class="cert-frame hidden" title="EDA-Bench Diff 报告"></iframe>
    </div>
  </section>

  <!-- Workspace 4: BOM & 50-Task Oracle -->
  <section id="tab-oracle" class="hidden">
    <div class="panel">
      <h2>实时立创商城（LCSC）BOM 真值核验与省钱替代</h2>
      <div class="row" style="margin-top:8px;">
        <select id="bomProjectSel" style="min-width:340px;flex:1;"></select>
        <label class="row" style="gap:6px;font-size:13px;"><input type="checkbox" id="bomOfflineChk" /> 离线模式（仅查本地 24h 缓存）</label>
        <button class="btn primary" id="runBomBtn" type="button">核验 BOM 真值与成本</button>
      </div>
      <div id="bomLog" class="log-box">逐一核验 BOM 中每个 C-Code 的真实在售状态、封装兼容性、单价与 Basic/Extended 换料成本。</div>
      <div id="bomTableBox" class="hidden" style="margin-top:12px;"></div>
    </div>

    <div class="panel">
      <h2>50 题基准目录单题真机 Oracle 验证</h2>
      <div class="row" style="margin-top:8px;">
        <select id="oracleTaskSel" style="min-width:380px;flex:1;"></select>
        <button class="btn primary" id="runOracleBtn" type="button">运行黄金解 + 故障注入验证</button>
      </div>
      <div id="oracleLog" class="log-box">任意挑选 T1–T10 中的一题，在真实无头沙箱中验证“黄金解必过、故障态必抓”。</div>
    </div>

    <div class="panel">
      <h3>50 道真实硬件基准题总览（7 块真实 .eprj3 硬件板 × T1–T10）</h3>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>题目 ID</th><th>类别</th><th>难度</th><th>硬件板 Fixture</th><th>能力覆盖</th></tr></thead>
          <tbody id="taskTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- Workspace 5: memfw Decision Ledger -->
  <section id="tab-decisions" class="hidden">
    <div class="panel">
      <div class="row between">
        <h2>硬件设计决策防误改账本（SHA-256 哈希链）</h2>
        <span class="pill" id="decHashPill">检查账本中...</span>
      </div>
      <p class="sub" style="margin-bottom:10px;">锁定关键设计决策（例如电容耐压、上拉阻值、接口位号），在外部 AI Agent 改板前自动拦截“修 B 破 A”。</p>
      <div class="row">
        <input type="text" id="decTarget" placeholder="目标位号或网络（如 R1 / I2C_SDA）" style="width:200px;" />
        <select id="decRuleKind">
          <option value="lock_component">lock_component（完全锁定器件）</option>
          <option value="require_attr_pattern">require_attr_pattern（属性正则约束）</option>
          <option value="forbid_token_edit">forbid_token_edit（禁止改动关键字）</option>
        </select>
        <input type="text" id="decPattern" placeholder="正则或禁止词（如 4\\.7k）" style="width:170px;" />
        <input type="text" id="decRationale" placeholder="工程理由（如 400kHz I2C 规格）" style="flex:1;min-width:190px;" />
        <input type="text" id="decQuote" placeholder="原话溯源（如 Human: R1 必须保持 4.7k）" style="flex:1;min-width:210px;" />
        <button class="btn primary" id="addDecBtn" type="button">追加锁定规则</button>
      </div>
      <div style="overflow-x:auto;margin-top:12px;">
        <table>
          <thead><tr><th>ID</th><th>目标</th><th>规则</th><th>理由</th><th>原话溯源</th><th>操作</th></tr></thead>
          <tbody id="decTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <h3>针对指定工程执行改前决策门禁检查</h3>
      <div class="row">
        <select id="decCheckProjectSel" style="min-width:340px;flex:1;"></select>
        <button class="btn primary" id="runDecCheckBtn" type="button">运行决策门禁校验</button>
      </div>
      <div id="decCheckLog" class="log-box">选择工程后点击运行，核验网表与器件属性是否触发任何已锁定规则。</div>
    </div>
  </section>

  <!-- Workspace 6: Ecosystem Onboarding & Analytics -->
  <section id="tab-ecosystem" class="hidden">
    <div class="panel">
      <h2>30 秒接入你的 AI Agent / GitHub PR / 命令行（已自动填入本机真实路径）</h2>
      <div class="grid-2" style="margin-top:12px;">
        <div>
          <div class="row between"><h3>Claude Code / Cursor / Codex / Antigravity MCP 配置</h3><button class="btn sm" id="copyMcpBtn" type="button">一键复制 JSON</button></div>
          <pre class="code-box" id="ecoMcpPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>GitHub PR 硬件门禁 Action（.github/workflows/hardware-pr-gate.yml）</h3><button class="btn sm" id="copyActionBtn" type="button">一键复制 YAML</button></div>
          <pre class="code-box" id="ecoActionPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>第三方画板 Skill / Agent 接入跑分（BYO-Agent）</h3><button class="btn sm" id="copyByoBtn" type="button">一键复制命令</button></div>
          <pre class="code-box" id="ecoByoPre"></pre>
        </div>
        <div>
          <div class="row between"><h3>高频 CLI 速查命令</h3><button class="btn sm" id="copyCliBtn" type="button">一键复制全部</button></div>
          <pre class="code-box" id="ecoCliPre"></pre>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <h3>50 题基准目录分类分布（离线本地 Chart.js）</h3>
        <div class="chart-wrap"><canvas id="catChart"></canvas></div>
      </div>
      <div class="panel">
        <h3>macOS / Ubuntu / Windows 三端 300/300 校准时延对比</h3>
        <div class="chart-wrap"><canvas id="osChart"></canvas></div>
      </div>
    </div>

    <div class="panel">
      <h3>本机近期生成的审计证书与 Diff 报告</h3>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>目录名</th><th>类型</th><th>生成时间</th><th>报告</th></tr></thead>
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
