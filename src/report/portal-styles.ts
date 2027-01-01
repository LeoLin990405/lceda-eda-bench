import { renderJlcedaEcosystemLockup, type UiLang } from './brand-assets.js';

export type PortalActivePage = 'leaderboard' | 'tasks' | 'calibration';

export const PORTAL_BRAND_MARK_SVG = `<span class="brand-mark" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M8 12h8M12 8v8" /><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" /></svg></span>`;

export const PORTAL_ENV_BADGE_HTML = `<span class="env-badge env-cloud" title="GitHub Pages 公开评测门户 · 只读浏览">云端门户</span>`;

export function renderPortalBrandLockup(lang: UiLang = 'zh'): string {
  return renderJlcedaEcosystemLockup(lang, 'cloud');
}

export function buildPortalNavPills(active: PortalActivePage, lang: UiLang = 'zh'): string {
  const labels =
    lang === 'en'
      ? { leaderboard: 'Leaderboard', tasks: '60-Task Catalog', calibration: 'Calibration & Proofs', repo: 'GitHub ↗' }
      : { leaderboard: '证据排行榜', tasks: '基准题库', calibration: '校准与形式化验证', repo: 'GitHub ↗' };
  const pill = (href: string, label: string, key?: PortalActivePage, external = false): string => {
    const isActive = Boolean(key && key === active);
    const cls = isActive ? 'nav-pill nav-pill-active' : 'nav-pill';
    const currentAttr = isActive ? ' aria-current="page"' : '';
    const extAttrs = external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="${cls}" href="${href}"${currentAttr}${extAttrs}>${label}</a>`;
  };
  return `<nav class="nav-pills" aria-label="${lang === 'en' ? 'EDA-Bench Cloud Portal Navigation' : 'EDA-Bench 云端门户导航'}">
      ${pill('index.html', labels.leaderboard, 'leaderboard')}
      ${pill('tasks.html', labels.tasks, 'tasks')}
      ${pill('calibration.html', labels.calibration, 'calibration')}
      ${pill('https://github.com/LeoLin990405/lceda-eda-bench', labels.repo, undefined, true)}
    </nav>`;
}

export function buildPortalLangSwitch(active: PortalActivePage, lang: UiLang = 'zh'): string {
  const pageFile = active === 'leaderboard' ? 'index.html' : active === 'tasks' ? 'tasks.html' : 'calibration.html';
  const zhHref = lang === 'en' ? `../${pageFile}` : pageFile;
  const enHref = lang === 'en' ? pageFile : `en/${pageFile}`;
  return `<div class="lang-switch" role="group" aria-label="${lang === 'en' ? 'Language' : '语言切换'}">
      <a class="lang-opt${lang === 'zh' ? ' active' : ''}" href="${zhHref}"${lang === 'zh' ? ' aria-current="true"' : ''}>中文</a>
      <a class="lang-opt${lang === 'en' ? ' active' : ''}" href="${enHref}"${lang === 'en' ? ' aria-current="true"' : ''}>EN</a>
    </div>`;
}

export function renderPortalFooter(lang: UiLang = 'zh'): string {
  if (lang === 'en') {
    return `<footer class="portal-footer">
  <div><strong>EDA-Bench</strong> · Independent Open-Source Benchmark &amp; Deterministic Judge for the <strong>JLCEDA Pro / EasyEDA Pro</strong> Ecosystem · <code>#嘉立创EDA AI生态热身赛</code></div>
  <div>Cloud Portal (GitHub Pages · Read-Only) · Run <code>node dist/cli.js studio</code> locally for live desktop integration</div>
</footer>`;
  }
  return `<footer class="portal-footer">
  <div><strong>EDA-Bench</strong> · 面向 <strong>嘉立创 EDA 专业版（.eprj3 / CLI）</strong> 生态的开源硬件 AI 评测基准与确定性裁判台 · <code>#嘉立创EDA AI生态热身赛</code></div>
  <div>当前为云端只读门户 · 如需直连本机嘉立创 EDA 桌面端，请本地运行 <code>node dist/cli.js studio</code></div>
</footer>`;
}

/**
 * Portal v7 Visual System — Official JLCEDA Brand Blue (#1871FF) + Bilingual CN/EN Cloud Edition
 * Grounded in official prodocs.lceda.cn SVG logo (#1871FF) & oshwhub.com palette (#F4F7FC / #155EEF / #EA580C)
 * + StyleKit corporate-clean + Emil Design Engineering motion rules.
 */
export const PORTAL_BASE_CSS = `
  :root {
    --bg-canvas: #F4F7FC;
    --bg-surface: #FFFFFF;
    --bg-recessed: #EEF3FA;
    --bg-code: #F1F5FB;
    --ink-1: #0B1324;
    --ink-2: #334155;
    --ink-3: #64748B;
    --line-1: #E2E9F3;
    --line-2: #C7D4E8;
    --accent: #1871FF;
    --accent-deep: #155EEF;
    --accent-bright: #3B8BFF;
    --accent-hover: #125CE0;
    --on-accent: #FFFFFF;
    --accent-soft: rgba(24, 113, 255, 0.09);
    --accent-border: rgba(24, 113, 255, 0.30);
    --copper: #EA580C;
    --copper-soft: #FFF7ED;
    --signal: #0284C7;
    --signal-soft: #E0F2FE;
    --header-glass: rgba(255, 255, 255, 0.94);
    --bevel-top: rgba(255, 255, 255, 0.9);
    --ok: #15803D;
    --ok-soft: #ECFDF3;
    --ok-bg: var(--ok-soft);
    --warn: #B45309;
    --warn-soft: #FFFBEB;
    --warn-bg: var(--warn-soft);
    --danger: #DC2626;
    --danger-soft: #FEF2F2;
    --danger-bg: var(--danger-soft);
    --shadow-sm: none;
    --shadow-float: 0 10px 26px rgba(15, 23, 42, 0.14);
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
    --font-sans: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  :root[data-theme="dark"] {
    --bg-canvas: #141820;
    --bg-surface: #1C212B;
    --bg-recessed: #242A36;
    --bg-code: #171B24;
    --ink-1: #F1F5F9;
    --ink-2: #A6B4C8;
    --ink-3: #78889E;
    --line-1: #2B3342;
    --line-2: #3B4659;
    --accent: #2986FF;
    --accent-deep: #1871FF;
    --accent-bright: #529EFF;
    --accent-hover: #1670E8;
    --on-accent: #FFFFFF;
    --accent-soft: rgba(41, 134, 255, 0.16);
    --accent-border: rgba(41, 134, 255, 0.44);
    --copper: #FA8C16;
    --copper-soft: rgba(250, 140, 22, 0.16);
    --signal: #38BDF8;
    --signal-soft: rgba(56, 189, 248, 0.16);
    --header-glass: rgba(28, 33, 43, 0.94);
    --bevel-top: rgba(255, 255, 255, 0.04);
    --ok: #4ADE80;
    --ok-soft: rgba(34, 197, 94, 0.16);
    --ok-bg: var(--ok-soft);
    --warn: #FBBF24;
    --warn-soft: rgba(245, 158, 11, 0.16);
    --warn-bg: var(--warn-soft);
    --danger: #F87171;
    --danger-soft: rgba(239, 68, 68, 0.17);
    --danger-bg: var(--danger-soft);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.28);
    --shadow-float: 0 12px 32px rgba(0, 0, 0, 0.50);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg-canvas: #141820;
      --bg-surface: #1C212B;
      --bg-recessed: #242A36;
      --bg-code: #171B24;
      --ink-1: #F1F5F9;
      --ink-2: #A6B4C8;
      --ink-3: #78889E;
      --line-1: #2B3342;
      --line-2: #3B4659;
      --accent: #2986FF;
      --accent-deep: #1871FF;
      --accent-bright: #529EFF;
      --accent-hover: #1670E8;
      --on-accent: #FFFFFF;
      --accent-soft: rgba(41, 134, 255, 0.16);
      --accent-border: rgba(41, 134, 255, 0.44);
      --copper: #FA8C16;
      --copper-soft: rgba(250, 140, 22, 0.16);
      --signal: #38BDF8;
      --signal-soft: rgba(56, 189, 248, 0.16);
      --header-glass: rgba(28, 33, 43, 0.94);
      --bevel-top: rgba(255, 255, 255, 0.04);
      --ok: #4ADE80;
      --ok-soft: rgba(34, 197, 94, 0.16);
      --ok-bg: var(--ok-soft);
      --warn: #FBBF24;
      --warn-soft: rgba(245, 158, 11, 0.16);
      --warn-bg: var(--warn-soft);
      --danger: #F87171;
      --danger-soft: rgba(239, 68, 68, 0.17);
      --danger-bg: var(--danger-soft);
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.28);
      --shadow-float: 0 12px 32px rgba(0, 0, 0, 0.50);
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { overflow-x: clip; }
  body {
    margin: 0;
    background: var(--bg-canvas);
    color: var(--ink-1);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  body::before {
    content: "";
    display: block;
    height: 3px;
    width: 100%;
    background: var(--accent);
  }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  /* Single-row crisp sticky navigation header */
  header {
    position: sticky;
    top: 0;
    z-index: 30;
    background: var(--header-glass);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--line-1);
    padding: 0 28px;
  }
  section.card[id] { scroll-margin-top: 76px; }
  .header-inner {
    max-width: 1280px;
    margin: 0 auto;
    min-height: 58px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    flex-wrap: wrap;
    padding: 8px 0;
  }
  .brand { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-width: 0; }
  .eco-lockup { display: inline-flex; align-items: center; gap: 9px; flex-wrap: wrap; }
  .jlc-logo { height: 21px; width: auto; display: block; flex-shrink: 0; }
  .jlc-logo-dark { display: none; }
  :root[data-theme="dark"] .jlc-logo-light { display: none; }
  :root[data-theme="dark"] .jlc-logo-dark { display: block; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .jlc-logo-light { display: none; }
    :root:not([data-theme="light"]) .jlc-logo-dark { display: block; }
  }
  .eco-sep { color: var(--line-2); font-weight: 400; font-size: 14px; user-select: none; }
  .eco-product { font-size: 16px; font-weight: 750; letter-spacing: -0.025em; color: var(--ink-1); }
  .brand-mark {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    background: var(--accent);
    color: var(--on-accent);
  }
  .brand h1 { margin: 0; font-size: 16.5px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; }
  .env-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .env-cloud {
    background: var(--accent-soft);
    color: var(--accent);
    border: 1px solid var(--accent-border);
  }
  .tag {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--copper-soft);
    color: var(--copper);
    font-weight: 600;
    border: 1px solid rgba(234, 88, 12, 0.22);
    white-space: nowrap;
  }
  .nav-pills { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
  .nav-pill {
    font-size: 12.5px;
    font-weight: 600;
    padding: 5px 11px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-2);
    text-decoration: none;
    touch-action: manipulation;
    transition: border-color 140ms var(--ease-out), color 140ms var(--ease-out), background-color 140ms var(--ease-out), transform 110ms var(--ease-out);
  }
  .nav-pill:active { transform: scale(0.97); }
  .nav-pill-active {
    border-color: var(--accent);
    color: var(--on-accent);
    background: var(--accent);
    font-weight: 600;
  }
  @media (hover: hover) and (pointer: fine) {
    .nav-pill:not(.nav-pill-active):hover { color: var(--accent); background: var(--accent-soft); }
  }
  .controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .lang-switch {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 6px;
    background: var(--bg-recessed);
    border: 1px solid var(--line-1);
    gap: 2px;
  }
  .lang-opt {
    font-size: 11.5px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 4px;
    color: var(--ink-2);
    text-decoration: none;
    transition: background-color 130ms var(--ease-out), color 130ms var(--ease-out);
  }
  .lang-opt.active {
    background: var(--bg-surface);
    color: var(--accent);
    box-shadow: var(--shadow-sm);
  }
  .lang-opt:not(.active):hover { color: var(--ink-1); }

  button {
    border: 1px solid var(--line-2);
    background: var(--bg-surface);
    color: var(--ink-1);
    border-radius: 6px;
    padding: 5px 11px;
    font-size: 12px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    touch-action: manipulation;
    transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 110ms var(--ease-out);
  }
  button:active { transform: scale(0.97); }
  button.active, button.primary {
    border-color: var(--accent);
    color: var(--on-accent);
    background: var(--accent);
    font-weight: 600;
  }
  @media (hover: hover) and (pointer: fine) {
    button:not(.active):not(.primary):hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
    button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  }
  main { max-width: 1280px; margin: 0 auto; padding: 22px 28px 56px; }

  /* Clean Corporate-Industrial Hero Stage */
  .hero-bench {
    position: relative;
    background: var(--bg-surface);
    border: 1px solid var(--line-1);
    border-left: 3px solid var(--accent);
    border-radius: 4px;
    padding: 20px 22px 0;
    margin-bottom: 16px;
    overflow: hidden;
  }
  .hero-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .hero-top {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
    gap: 20px;
    align-items: end;
    padding-bottom: 18px;
  }
  @media (max-width: 900px) { .hero-top { grid-template-columns: 1fr; } }
  .hero-title {
    margin: 0;
    font-size: clamp(20px, 2.05vw, 25px);
    font-weight: 700;
    letter-spacing: -0.025em;
    line-height: 1.24;
    text-wrap: balance;
  }
  .hero-desc { margin: 7px 0 0; font-size: 13px; color: var(--ink-2); max-width: 68ch; text-wrap: pretty; }
  .spectrum-wrap {
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-radius: 6px;
    padding: 12px 14px;
  }
  .spectrum-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 11.5px;
    color: var(--ink-2);
    margin-bottom: 8px;
  }
  .spectrum-bar {
    display: flex;
    height: 10px;
    border-radius: 4px;
    overflow: hidden;
    background: var(--bg-recessed);
    gap: 2px;
  }
  .spec-seg { height: 100%; min-width: 3px; transition: opacity 150ms var(--ease-out); }
  .spec-pass { background: var(--ok); }
  .spec-fail { background: var(--danger); }
  .spec-err { background: var(--copper); }
  .spec-inc { background: var(--accent); }
  .spectrum-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 14px;
    margin-top: 8px;
    font-size: 11.5px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--ink-2);
  }
  .legend-dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }

  /* Unified Hairline-Divided Telemetry Gauge Strip */
  .gauge-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr));
    margin: 0 -24px;
    border-top: 1px solid var(--line-1);
    background: var(--bg-canvas);
  }
  .gauge-cell {
    padding: 13px 18px;
    border-right: 1px solid var(--line-1);
    min-width: 0;
  }
  .gauge-cell:last-child { border-right: none; }
  .gauge-label { font-size: 11.5px; color: var(--ink-2); font-weight: 600; }
  .gauge-val {
    font-family: var(--font-mono);
    font-size: clamp(17px, 1.35vw, 19.5px);
    line-height: 1.25;
    font-weight: 700;
    margin-top: 3px;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
  }
  .gauge-sub { font-size: 11px; color: var(--ink-3); margin-top: 2px; font-family: var(--font-mono); }

  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
    gap: 10px;
    margin-bottom: 18px;
  }
  .card {
    background: var(--bg-surface);
    border: 1px solid var(--line-1);
    border-radius: 4px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .sec-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px 16px;
    flex-wrap: wrap;
    margin-bottom: 14px;
  }
  .sec-head h2 { margin: 0; }
  .sec-head .sub { margin: 3px 0 0; }
  .kpis .card { margin-bottom: 0; padding: 13px 15px; border-radius: 6px; border-top: 2px solid var(--accent-border); min-width: 0; }
  .kpi-label { font-size: 12px; color: var(--ink-2); font-weight: 600; }
  .kpi-val {
    font-family: var(--font-mono);
    font-size: clamp(17px, 1.35vw, 19.5px);
    line-height: 1.25;
    font-weight: 700;
    margin-top: 4px;
    letter-spacing: -0.025em;
    font-variant-numeric: tabular-nums;
  }
  h2 { margin: 0 0 10px; font-size: 15.5px; font-weight: 700; letter-spacing: -0.015em; text-wrap: balance; }
  .sub { font-size: 12px; color: var(--ink-2); text-wrap: pretty; }
  .chip {
    display: inline-block;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--bg-recessed);
    border: 1px solid var(--line-1);
    color: var(--ink-1);
    font-family: var(--font-mono);
    font-weight: 600;
    white-space: nowrap;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 4px;
    white-space: nowrap;
  }
  .badge-pass { background: var(--ok-soft); color: var(--ok); }
  .badge-fail { background: var(--danger-soft); color: var(--danger); }
  .badge-warn { background: var(--warn-soft); color: var(--warn); }
  .badge-signal { background: var(--accent-soft); color: var(--accent); }
  code {
    font-family: var(--font-mono);
    font-size: 12px;
    background: var(--bg-code);
    border: 1px solid var(--line-1);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
  .search-input, .select-input {
    border: 1px solid var(--line-2);
    background: var(--bg-surface);
    color: var(--ink-1);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12.5px;
    font-family: inherit;
    max-width: 100%;
    transition: border-color 140ms var(--ease-out);
  }
  .search-input:focus, .select-input:focus {
    border-color: var(--accent);
    outline: 2px solid var(--accent-soft);
    outline-offset: 0;
  }
  .search-input { min-width: min(100%, 220px); flex: 1; max-width: 360px; }
  .grid-cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
    gap: 12px;
  }
  .item-card {
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-radius: 4px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
  }
  .raw-log-fold { margin-top: 6px; }
  .raw-log-fold > summary {
    font-size: 11.5px;
    color: var(--ink-3);
    cursor: pointer;
    user-select: none;
    list-style: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .raw-log-fold > summary::-webkit-details-marker { display: none; }
  .raw-log-fold > summary::before { content: "▸"; font-size: 10px; opacity: 0.85; }
  .raw-log-fold[open] > summary::before { content: "▾"; }
  .raw-log-fold > summary:hover { color: var(--accent); }
  .raw-log-pre {
    margin: 6px 0 0;
    padding: 8px 10px;
    border-radius: 3px;
    background: var(--bg-code);
    border: 1px solid var(--line-1);
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.5;
    color: var(--ink-2);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 200px;
    overflow: auto;
  }
  .diag-item {
    border: 1px solid var(--line-1);
    border-left: 2px solid var(--line-2);
    border-radius: 3px;
    background: var(--bg-surface);
    padding: 8px 10px;
    margin-top: 6px;
  }
  .diag-error { border-left-color: var(--danger); }
  .diag-warn { border-left-color: var(--warn); }
  .diag-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .diag-title { font-size: 12.5px; font-weight: 650; color: var(--ink-1); }
  .diag-loc { font-family: var(--font-mono); font-size: 11px; color: var(--ink-3); }
  .diag-desc { font-size: 12px; color: var(--ink-2); margin-top: 3px; line-height: 1.5; }
  .diag-action { font-size: 11.5px; color: var(--ink-3); margin-top: 3px; }
  @media (hover: hover) and (pointer: fine) {
    .item-card:hover { border-color: var(--accent); background: var(--bg-surface); }
  }
  .item-card h3 { margin: 0; font-size: 13.5px; font-weight: 700; letter-spacing: -0.01em; }
  .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pre-box {
    background: var(--bg-code);
    border: 1px solid var(--line-1);
    border-left: 3px solid var(--accent);
    border-radius: 6px;
    padding: 12px 14px;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-all;
    margin: 8px 0 0;
  }
  .builder-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .builder-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .field label { display: block; font-size: 11.5px; color: var(--ink-2); margin-bottom: 4px; font-weight: 600; }
  .field select, .field input { width: 100%; }
  .os-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: 12px;
  }
  .cross-os-card { border-left: 3px solid var(--accent); }

  /* Interactive Data Visualization Components */
  .pareto-stage {
    position: relative;
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-radius: 6px;
    padding: 8px;
  }
  .pareto-dot {
    cursor: pointer;
    transition: transform 140ms var(--ease-out), opacity 140ms var(--ease-out);
    transform-box: fill-box;
    transform-origin: center;
  }
  .pareto-dot:hover, .pareto-dot:focus-visible { transform: scale(1.38); outline: none; }
  .pareto-tooltip {
    position: absolute;
    z-index: 15;
    pointer-events: none;
    min-width: 205px;
    max-width: 270px;
    padding: 9px 11px;
    border-radius: 6px;
    border: 1px solid var(--accent-border);
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
    font-size: 11.5px;
    opacity: 0;
    transform: translateY(4px);
    transition: opacity 120ms var(--ease-out), transform 120ms var(--ease-out);
  }
  .pareto-tooltip.show { opacity: 1; transform: translateY(0); }
  .pareto-tooltip strong { display: block; font-size: 12.5px; margin-bottom: 2px; }
  .pareto-tooltip .tt-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px 10px;
    margin-top: 6px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--ink-2);
  }
  .ablation-row {
    display: grid;
    grid-template-columns: minmax(150px, 1.1fr) minmax(180px, 1.3fr) minmax(150px, 1fr);
    gap: 10px 14px;
    align-items: center;
    padding: 10px 0;
    border-bottom: 1px solid var(--line-1);
  }
  .ablation-row:last-child { border-bottom: none; }
  @media (max-width: 760px) { .ablation-row { grid-template-columns: 1fr; } }
  .dumbbell-track {
    position: relative;
    height: 18px;
    background: var(--bg-recessed);
    border-radius: 4px;
    border: 1px solid var(--line-1);
  }
  .dumbbell-span {
    position: absolute;
    top: 7px;
    height: 4px;
    border-radius: 2px;
    background: var(--accent);
  }
  .dumbbell-dot {
    position: absolute;
    top: 3px;
    width: 10px;
    height: 10px;
    border-radius: 999px;
    transform: translateX(-50%);
    border: 1.5px solid var(--bg-surface);
  }
  .dumbbell-raw { background: var(--copper); }
  .dumbbell-managed { background: var(--accent); }
  .savings-track {
    height: 10px;
    background: var(--bg-recessed);
    border-radius: 4px;
    overflow: hidden;
  }
  .savings-fill { height: 100%; background: var(--accent); border-radius: 4px; }
  .savings-fill.warn { background: var(--copper); }

  .formal-pipeline {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 14px;
  }
  @media (max-width: 900px) { .formal-pipeline { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .fp-node {
    position: relative;
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-top: 2px solid var(--accent);
    border-radius: 6px;
    padding: 9px 10px;
  }
  .fp-step { font-family: var(--font-mono); font-size: 10.5px; color: var(--ink-3); }
  .fp-name { font-size: 12.5px; font-weight: 700; margin-top: 2px; }
  .fp-stat { font-family: var(--font-mono); font-size: 11px; color: var(--accent); margin-top: 3px; font-weight: 600; }

  .latency-chart {
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-radius: 6px;
    padding: 12px 14px;
    margin-bottom: 14px;
  }
  .lat-row {
    display: grid;
    grid-template-columns: 165px 1fr 195px;
    gap: 10px;
    align-items: center;
    padding: 6px 0;
  }
  @media (max-width: 680px) { .lat-row { grid-template-columns: 1fr; } }
  .lat-bars { position: relative; height: 14px; background: var(--bg-recessed); border-radius: 4px; overflow: hidden; }
  .lat-p95 { position: absolute; top: 0; left: 0; height: 100%; background: var(--copper-soft); border-right: 2px solid var(--copper); }
  .lat-p50 { position: absolute; top: 2px; left: 0; height: 10px; background: var(--accent); border-radius: 3px; }

  .cov-table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .cov-table th, .cov-table td { padding: 7px 6px; border-bottom: 1px solid var(--line-1); text-align: center; }
  .cov-table th:first-child, .cov-table td:first-child { text-align: left; font-family: var(--font-mono); font-size: 11.5px; padding-left: 10px; }
  .cov-cell {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 22px;
    border-radius: 4px;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    border: 1px solid transparent;
    background: var(--accent-soft);
    color: var(--accent);
    transition: transform 110ms var(--ease-out), border-color 120ms var(--ease-out), background-color 120ms var(--ease-out);
  }
  .cov-cell:hover { border-color: var(--accent); transform: scale(1.06); }
  .cov-cell.active { background: var(--accent); color: var(--on-accent); }
  .cov-zero { color: var(--ink-3); font-family: var(--font-mono); font-size: 11px; }

  .portal-footer {
    max-width: 1280px;
    margin: 0 auto 32px;
    padding: 16px 28px 0;
    border-top: 1px solid var(--line-1);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px 16px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--ink-3);
  }

  @media (max-width: 680px) {
    header { padding: 0 14px; }
    main { padding: 14px 12px 44px; }
    .card { padding: 14px; }
    .hero-bench { padding: 14px 14px 0; }
    .gauge-strip { margin: 0 -14px; }
    .gauge-cell { border-right: none; border-bottom: 1px solid var(--line-1); }
    .portal-footer { padding: 14px 14px 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      transition-duration: 0.01ms !important;
    }
  }
`;

export const PORTAL_THEME_SYNC_JS = `
  (function() {
    const saved = localStorage.getItem('eda-bench-portal-theme');
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.setAttribute('data-theme', saved);
    }
    const btn = document.getElementById('themeToggle');
    if (btn) {
      btn.addEventListener('click', () => {
        const root = document.documentElement;
        const cur = root.getAttribute('data-theme');
        const isDark =
          cur === 'dark' ||
          (!cur && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        const next = isDark ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        localStorage.setItem('eda-bench-portal-theme', next);
      });
    }
  })();
`;
