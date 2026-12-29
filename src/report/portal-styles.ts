export type PortalActivePage = 'leaderboard' | 'tasks' | 'calibration';

export const PORTAL_BRAND_MARK_SVG = `<span class="brand-mark" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><circle cx="12" cy="12" r="4" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /><rect x="4" y="4" width="16" height="16" rx="2" stroke-opacity="0.45" /></svg></span>`;

export function buildPortalNavPills(active: PortalActivePage): string {
  const pill = (href: string, label: string, key?: PortalActivePage, external = false): string => {
    const isActive = Boolean(key && key === active);
    const cls = isActive ? 'nav-pill nav-pill-active' : 'nav-pill';
    const currentAttr = isActive ? ' aria-current="page"' : '';
    const extAttrs = external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="${cls}" href="${href}"${currentAttr}${extAttrs}>${label}</a>`;
  };
  return `<nav class="nav-pills" aria-label="EDA-Bench Portal 导航">
      ${pill('index.html', '证据排行榜', 'leaderboard')}
      ${pill('tasks.html', '基准题库目录', 'tasks')}
      ${pill('calibration.html', '校准仪表盘 & 命令台', 'calibration')}
      ${pill('https://github.com/LeoLin990405/lceda-eda-bench', 'GitHub Repo ↗', undefined, true)}
    </nav>`;
}

/**
 * Unified Precision Hardware Engineering Lab Bench visual system for GitHub Pages Portal v4.
 * Shares exact brand identity with local EDA-Bench Studio v2.2:
 *   Soldermask Emerald (#0B5E42 / #27B882) + Etched Copper (#B85D19 / #E89B48)
 *   on Calibrated Mineral Drafting Ground (#F2F4F1) & Oscilloscope Dark (#0B100E).
 */
export const PORTAL_BASE_CSS = `
  :root {
    --bg-canvas: #F2F4F1;
    --bg-surface: #FFFFFF;
    --bg-recessed: #E7ECE8;
    --bg-code: #EDF1EE;
    --ink-1: #101714;
    --ink-2: #43524B;
    --ink-3: #677770;
    --line-1: #D4DDD7;
    --line-2: #B6C4BC;
    --accent: #0B5E42;
    --accent-bright: #107A56;
    --on-accent: #FFFFFF;
    --accent-soft: rgba(11, 94, 66, 0.10);
    --accent-border: rgba(11, 94, 66, 0.34);
    --copper: #B85D19;
    --copper-soft: rgba(184, 93, 25, 0.11);
    --header-glass: rgba(255, 255, 255, 0.88);
    --bevel-top: rgba(255, 255, 255, 0.72);
    --ok: #0E6B47;
    --ok-soft: #E2F4EC;
    --warn: #9A5508;
    --warn-soft: #FEF4E2;
    --danger: #B42318;
    --danger-soft: #FDECEB;
    --shadow-sm: 0 1px 2px rgba(16, 23, 20, 0.05);
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --font-sans: "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  :root[data-theme="dark"] {
    --bg-canvas: #0B100E;
    --bg-surface: #121A17;
    --bg-recessed: #192420;
    --bg-code: #0E1512;
    --ink-1: #EBF2EE;
    --ink-2: #A5B8AF;
    --ink-3: #74887F;
    --line-1: #22302A;
    --line-2: #31453C;
    --accent: #27B882;
    --accent-bright: #34D399;
    --on-accent: #061810;
    --accent-soft: rgba(39, 184, 130, 0.14);
    --accent-border: rgba(39, 184, 130, 0.40);
    --copper: #E89B48;
    --copper-soft: rgba(232, 155, 72, 0.15);
    --header-glass: rgba(18, 26, 23, 0.88);
    --bevel-top: rgba(255, 255, 255, 0.05);
    --ok: #6EE7B7;
    --ok-soft: rgba(39, 184, 130, 0.15);
    --warn: #FCD34D;
    --warn-soft: rgba(251, 191, 36, 0.15);
    --danger: #FCA5A5;
    --danger-soft: rgba(248, 113, 113, 0.16);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.28);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg-canvas: #0B100E;
      --bg-surface: #121A17;
      --bg-recessed: #192420;
      --bg-code: #0E1512;
      --ink-1: #EBF2EE;
      --ink-2: #A5B8AF;
      --ink-3: #74887F;
      --line-1: #22302A;
      --line-2: #31453C;
      --accent: #27B882;
      --accent-bright: #34D399;
      --on-accent: #061810;
      --accent-soft: rgba(39, 184, 130, 0.14);
      --accent-border: rgba(39, 184, 130, 0.40);
      --copper: #E89B48;
      --copper-soft: rgba(232, 155, 72, 0.15);
      --header-glass: rgba(18, 26, 23, 0.88);
      --bevel-top: rgba(255, 255, 255, 0.05);
      --ok: #6EE7B7;
      --ok-soft: rgba(39, 184, 130, 0.15);
      --warn: #FCD34D;
      --warn-soft: rgba(251, 191, 36, 0.15);
      --danger: #FCA5A5;
      --danger-soft: rgba(248, 113, 113, 0.16);
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.28);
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
    background: linear-gradient(90deg, var(--accent) 0%, var(--accent) 74%, var(--copper) 74%, var(--copper) 100%);
  }
  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 30;
    background: var(--header-glass);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--line-1);
    padding: 14px 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    flex-wrap: wrap;
  }
  .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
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
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
  }
  .brand h1 { margin: 0; font-size: 19px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; text-wrap: balance; }
  .tag {
    font-family: var(--font-mono);
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--copper-soft);
    color: var(--copper);
    font-weight: 600;
  }
  .nav-pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .nav-pill {
    font-size: 12px;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 6px;
    border: 1px solid var(--line-2);
    background: var(--bg-canvas);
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
    .nav-pill:not(.nav-pill-active):hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
  }
  .controls { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  button {
    border: 1px solid var(--line-2);
    background: var(--bg-surface);
    color: var(--ink-1);
    border-radius: 6px;
    padding: 6px 12px;
    font-size: 12.5px;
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
    button.primary:hover { background: var(--accent-bright); border-color: var(--accent-bright); }
  }
  main { max-width: 1260px; margin: 0 auto; padding: 22px 28px 64px; }
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }
  .card {
    background: var(--bg-surface);
    border: 1px solid var(--line-1);
    border-radius: 10px;
    padding: 16px 18px;
    margin-bottom: 18px;
    box-shadow: inset 0 1px 0 var(--bevel-top), var(--shadow-sm);
  }
  .kpis .card { margin-bottom: 0; padding: 14px 15px; border-radius: 6px; border-top: 2px solid var(--accent-border); min-width: 0; }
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
  h2 { margin: 0 0 12px; font-size: 15.5px; font-weight: 700; letter-spacing: -0.015em; text-wrap: balance; }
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
  }
  .badge {
    display: inline-flex;
    align-items: center;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
    white-space: nowrap;
  }
  .badge-pass { background: var(--ok-soft); color: var(--ok); }
  .badge-fail { background: var(--danger-soft); color: var(--danger); }
  .badge-warn { background: var(--warn-soft); color: var(--warn); }
  code {
    font-family: var(--font-mono);
    font-size: 12px;
    background: var(--bg-code);
    border: 1px solid var(--line-1);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
  .search-input, .select-input {
    border: 1px solid var(--line-2);
    background: var(--bg-canvas);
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
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
    gap: 12px;
  }
  .item-card {
    background: var(--bg-canvas);
    border: 1px solid var(--line-1);
    border-radius: 6px;
    padding: 14px 15px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
  }
  @media (hover: hover) and (pointer: fine) {
    .item-card:hover { border-color: var(--accent); background: var(--bg-surface); }
  }
  .item-card h3 { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: -0.01em; }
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
  @media (max-width: 680px) {
    header { padding: 14px 16px; }
    main { padding: 16px 14px 48px; }
    .card { padding: 14px; }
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
    const saved = localStorage.getItem('eda-bench-theme');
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
        localStorage.setItem('eda-bench-theme', next);
      });
    }
  })();
`;
