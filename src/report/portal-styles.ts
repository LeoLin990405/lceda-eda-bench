export type PortalActivePage = 'leaderboard' | 'tasks' | 'calibration';

export function buildPortalNavPills(active: PortalActivePage): string {
  const pill = (href: string, label: string, key?: PortalActivePage, external = false): string => {
    const cls = key && key === active ? 'nav-pill nav-pill-active' : 'nav-pill';
    const attrs = external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="${cls}" href="${href}"${attrs}>${label}</a>`;
  };
  return `<div class="nav-pills">
      ${pill('index.html', '证据排行榜', 'leaderboard')}
      ${pill('tasks.html', '基准题库目录', 'tasks')}
      ${pill('calibration.html', '校准仪表盘 & 命令台', 'calibration')}
      ${pill('https://github.com/LeoLin990405/lceda-eda-bench', 'GitHub Repo ↗', undefined, true)}
    </div>`;
}

export const PORTAL_BASE_CSS = `
  :root {
    --bg-canvas: #FAF9F5; --bg-surface: #FFFFFF; --bg-recessed: #F0EEE6; --bg-code: #F5F4EE;
    --ink-1: #141413; --ink-2: #5E5D59; --ink-3: #87867F;
    --line-1: rgba(31, 30, 29, 0.09); --line-2: rgba(31, 30, 29, 0.16);
    --accent: #D97757; --accent-soft: rgba(217, 119, 87, 0.14);
    --ok: #2D6A4F; --ok-soft: rgba(45, 106, 79, 0.12);
    --warn: #9A6700; --warn-soft: rgba(154, 103, 0, 0.12);
    --danger: #B42318; --danger-soft: rgba(180, 35, 24, 0.12);
  }
  :root[data-theme="dark"] {
    --bg-canvas: #262624; --bg-surface: #30302E; --bg-recessed: #1F1F1D; --bg-code: #1B1B19;
    --ink-1: #ECEBE6; --ink-2: #B4B3AC; --ink-3: #85847D;
    --line-1: rgba(255, 255, 255, 0.085); --line-2: rgba(255, 255, 255, 0.15);
    --accent: #E2886A; --accent-soft: rgba(226, 136, 106, 0.16);
    --ok: #52B788; --ok-soft: rgba(82, 183, 136, 0.16);
    --warn: #E9C46A; --warn-soft: rgba(233, 196, 106, 0.16);
    --danger: #F97066; --danger-soft: rgba(249, 112, 102, 0.16);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg-canvas: #262624; --bg-surface: #30302E; --bg-recessed: #1F1F1D; --bg-code: #1B1B19;
      --ink-1: #ECEBE6; --ink-2: #B4B3AC; --ink-3: #85847D;
      --line-1: rgba(255, 255, 255, 0.085); --line-2: rgba(255, 255, 255, 0.15);
      --accent: #E2886A; --accent-soft: rgba(226, 136, 106, 0.16);
      --ok: #52B788; --ok-soft: rgba(82, 183, 136, 0.16);
      --warn: #E9C46A; --warn-soft: rgba(233, 196, 106, 0.16);
      --danger: #F97066; --danger-soft: rgba(249, 112, 102, 0.16);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg-canvas); color: var(--ink-1);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    line-height: 1.55; -webkit-font-smoothing: antialiased;
  }
  header {
    border-bottom: 1px solid var(--line-1); padding: 18px 28px;
    display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  }
  .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .brand h1 { margin: 0; font-size: 19px; font-weight: 650; letter-spacing: -0.02em; }
  .tag { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .nav-pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .nav-pill {
    font-size: 12px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line-2);
    color: var(--ink-2); text-decoration: none; transition: border-color 120ms, color 120ms;
  }
  .nav-pill:hover { border-color: var(--accent); color: var(--accent); }
  .nav-pill-active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); font-weight: 600; }
  button {
    border: 1px solid var(--line-2); background: var(--bg-surface); color: var(--ink-1);
    border-radius: 8px; padding: 6px 12px; font-size: 12.5px; cursor: pointer;
  }
  button:active { transform: scale(0.97); }
  button.active, button.primary { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); font-weight: 600; }
  main { max-width: 1220px; margin: 0 auto; padding: 24px 28px 64px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 14px; margin-bottom: 22px; }
  .card { background: var(--bg-surface); border: 1px solid var(--line-1); border-radius: 12px; padding: 16px 18px; margin-bottom: 18px; }
  .kpi-label { font-size: 12px; color: var(--ink-2); }
  .kpi-val { font-size: 25px; font-weight: 650; margin-top: 4px; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  h2 { margin: 0 0 12px; font-size: 15.5px; font-weight: 650; }
  .sub { font-size: 12px; color: var(--ink-2); }
  .chip { display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 6px; background: var(--bg-recessed); color: var(--ink-1); font-family: ui-monospace, SFMono-Regular, monospace; }
  .badge { display: inline-block; font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 6px; }
  .badge-pass { background: var(--ok-soft); color: var(--ok); }
  .badge-fail { background: var(--danger-soft); color: var(--danger); }
  .badge-warn { background: var(--warn-soft); color: var(--warn); }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; background: var(--bg-code); padding: 1px 5px; border-radius: 4px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
  .search-input, .select-input {
    border: 1px solid var(--line-2); background: var(--bg-canvas); color: var(--ink-1);
    border-radius: 8px; padding: 6px 10px; font-size: 12.5px; font-family: inherit;
  }
  .search-input { min-width: 220px; flex: 1; max-width: 360px; }
  .grid-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 14px; }
  .item-card {
    background: var(--bg-canvas); border: 1px solid var(--line-1); border-radius: 10px;
    padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; transition: border-color 120ms;
  }
  .item-card:hover { border-color: var(--accent); }
  .item-card h3 { margin: 0; font-size: 14px; font-weight: 650; }
  .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pre-box {
    background: var(--bg-code); border: 1px solid var(--line-1); border-radius: 8px;
    padding: 12px 14px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px;
    overflow-x: auto; white-space: pre-wrap; word-break: break-all; margin: 8px 0 0;
  }
  .builder-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .builder-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-bottom: 12px; }
  .field label { display: block; font-size: 11.5px; color: var(--ink-2); margin-bottom: 4px; font-weight: 600; }
  .field select, .field input { width: 100%; }
  .os-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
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
