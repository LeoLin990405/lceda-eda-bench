import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildVendorLeaderboard,
  type TrialSummaryRecord,
  type VendorLeaderboardRow,
} from './taxonomy.js';

export async function collectTrialSummaries(runsDir: string): Promise<TrialSummaryRecord[]> {
  const results: TrialSummaryRecord[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name === 'trial-summary.json') {
        try {
          const parsed = JSON.parse(await readFile(full, 'utf8')) as TrialSummaryRecord;
          if (parsed && parsed.runId && parsed.verdict) {
            results.push(parsed);
          }
        } catch {
          // ignore unreadable json
        }
      }
    }
  }
  await walk(path.resolve(runsDir));
  results.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return results;
}

function esc(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderMarkdownLeaderboard(
  rows: VendorLeaderboardRow[],
  records: TrialSummaryRecord[],
): string {
  const lines: string[] = [
    '# EDA-Bench 多模型与 Agent 确定性评测排行榜',
    '',
    '> **#嘉立创EDA AI生态热身赛** · 自动生成于 `' + new Date().toISOString() + '`',
    `> 共统计 **${records.length}** 次沙箱实测，覆盖 **${new Set(records.map((r) => r.taskId)).size}** 个 \`.eprj3\` 基准任务。`,
    '',
    '| 厂商 / Agent | 模型 | 上下文模式 | 有效测试 | 通过率 (PASS) | 均分 | 约束保持率 | 成本 / PASS (Jev) | 工具浪费率 | ERROR 隔离 |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const r of rows) {
    const costStr = r.usdPerVerifiedPass !== null ? `$${r.usdPerVerifiedPass.toFixed(4)}` : '—';
    const retStr = r.avgConstraintRetentionPct !== null ? `${r.avgConstraintRetentionPct}%` : '—';
    lines.push(
      `| ${r.vendor} | \`${r.model}\` | \`${r.contextMode}\` | ${r.trialsScored}/${r.trialsTotal} | **${r.verifiedPassRate}%** (${r.passCount}) | ${r.avgScore} | ${retStr} | ${costStr} | ${r.toolWastePct}% | ${r.errorCount} |`,
    );
  }

  // Raw vs Managed ablation summary when both exist for any vendor+model
  const rawMap = new Map<string, VendorLeaderboardRow>();
  const managedMap = new Map<string, VendorLeaderboardRow>();
  for (const r of rows) {
    const k = `${r.vendor} · ${r.model}`;
    if (r.contextMode === 'raw') rawMap.set(k, r);
    else if (r.contextMode === 'managed') managedMap.set(k, r);
  }
  const pairedKeys = [...managedMap.keys()].filter((k) => rawMap.has(k));
  if (pairedKeys.length > 0) {
    lines.push(
      '',
      '## 长程上下文管理消融对比（`raw` vs `managed`）',
      '',
      '| 模型 | `raw` 通过率 | `managed` 通过率 | 通过率提升 | `raw` 均分 | `managed` 均分 | Token 变化 |',
      '|---|---:|---:|---:|---:|---:|---:|',
    );
    for (const k of pairedKeys) {
      const a = rawMap.get(k)!;
      const b = managedMap.get(k)!;
      const dPass = (b.verifiedPassRate - a.verifiedPassRate).toFixed(1);
      const tokDelta =
        a.totalTokens > 0
          ? `${(((b.totalTokens - a.totalTokens) / a.totalTokens) * 100).toFixed(1)}%`
          : '—';
      lines.push(
        `| ${k} | ${a.verifiedPassRate}% | **${b.verifiedPassRate}%** | ${Number(dPass) >= 0 ? '+' : ''}${dPass}% | ${a.avgScore} | **${b.avgScore}** | ${tokDelta} |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function buildParetoSvg(rows: VendorLeaderboardRow[]): string {
  const width = 640;
  const height = 250;
  const padL = 56;
  const padR = 24;
  const padT = 20;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxX = Math.max(
    1000,
    ...rows.map((r) => (r.totalTokens > 0 ? r.totalTokens / Math.max(1, r.trialsScored) : r.avgLatencyMs)),
  );
  const useTokens = rows.some((r) => r.totalTokens > 0);
  const xLabel = useTokens ? 'Avg Tokens / Trial (lower is leaner)' : 'Avg Latency ms / Trial';

  const dots = rows
    .map((r, idx) => {
      const xVal = useTokens
        ? r.totalTokens / Math.max(1, r.trialsScored)
        : r.avgLatencyMs;
      const cx = padL + Math.min(1, xVal / maxX) * plotW;
      const cy = padT + (1 - r.verifiedPassRate / 100) * plotH;
      const fill = r.contextMode === 'managed' ? '#D97757' : '#5E5D59';
      const shortLbl = `${r.vendor.split(' ')[0]} (${r.contextMode})`;
      return `<g>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="${fill}" opacity="0.92">
          <title>${esc(r.vendor)} · ${esc(r.model)} [${r.contextMode}]: PASS ${r.verifiedPassRate}%, Score ${r.avgScore}, ${Math.round(xVal)}</title>
        </circle>
        <text x="${(cx + 9).toFixed(1)}" y="${(cy + (idx % 2 === 0 ? -4 : 12)).toFixed(1)}" font-size="11" fill="var(--ink-2)">${esc(shortLbl)}</text>
      </g>`;
    })
    .join('\n');

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Pareto efficiency chart">
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--line-2)" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="var(--line-2)" />
    <line x1="${padL}" y1="${padT + plotH * 0.5}" x2="${padL + plotW}" y2="${padT + plotH * 0.5}" stroke="var(--line-1)" stroke-dasharray="4 4" />
    <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="11" fill="var(--ink-3)">100%</text>
    <text x="${padL - 8}" y="${padT + plotH * 0.5 + 4}" text-anchor="end" font-size="11" fill="var(--ink-3)">50%</text>
    <text x="${padL - 8}" y="${padT + plotH + 4}" text-anchor="end" font-size="11" fill="var(--ink-3)">0%</text>
    <text x="${padL + plotW / 2}" y="${height - 8}" text-anchor="middle" font-size="11" fill="var(--ink-3)">${esc(xLabel)}</text>
    ${dots}
  </svg>`;
}

/**
 * Generates a zero-dependency, self-contained Claude.app Editorial HTML leaderboard
 * (#FAF9F5 Warm Alabaster / #262624 Warm Charcoal / #D97757 Terracotta, Dual-Gate Dark Mode).
 */
export function renderHtmlLeaderboard(
  rows: VendorLeaderboardRow[],
  records: TrialSummaryRecord[],
): string {
  const totalPass = records.filter((r) => r.verdict === 'PASS').length;
  const totalScored = records.filter((r) => r.verdict !== 'ERROR').length;
  const totalVerifiedLedger = records.filter((r) => r.ledgerVerified).length;
  const distinctTasks = new Set(records.map((r) => r.taskId)).size;
  const distinctVendors = new Set(records.map((r) => r.vendor)).size;

  const failureTotals: Record<string, number> = {};
  for (const r of records) {
    if (r.failureMode !== 'NONE') {
      failureTotals[r.failureMode] = (failureTotals[r.failureMode] ?? 0) + 1;
    }
  }
  const maxFailCount = Math.max(1, ...Object.values(failureTotals));

  const tableRowsHtml = rows
    .map((r) => {
      const badgeCls =
        r.verifiedPassRate >= 80 ? 'badge-pass' : r.verifiedPassRate >= 50 ? 'badge-warn' : 'badge-fail';
      const costStr = r.usdPerVerifiedPass !== null ? `$${r.usdPerVerifiedPass.toFixed(4)}` : '—';
      const retStr = r.avgConstraintRetentionPct !== null ? `${r.avgConstraintRetentionPct}%` : '—';
      return `<tr data-mode="${esc(r.contextMode)}" data-kind="${esc(r.agentKind)}">
        <td><strong>${esc(r.vendor)}</strong><div class="sub">${esc(r.model)}</div></td>
        <td><span class="chip">${esc(r.contextMode)}</span> <span class="chip chip-muted">${esc(r.agentKind)}</span></td>
        <td class="num"><span class="badge ${badgeCls}">${r.verifiedPassRate}%</span> <span class="sub">(${r.passCount}/${r.trialsScored})</span></td>
        <td class="num">${r.avgScore}</td>
        <td class="num">${retStr}</td>
        <td class="num">${costStr}</td>
        <td class="num">${r.avgLatencyMs} ms</td>
        <td class="num">${r.errorCount}</td>
      </tr>`;
    })
    .join('\n');

  const taxonomyBarsHtml =
    Object.keys(failureTotals).length === 0
      ? '<p class="sub">No failures recorded in this run set.</p>'
      : Object.entries(failureTotals)
          .sort((a, b) => b[1] - a[1])
          .map(([mode, count]) => {
            const pct = Math.round((count / maxFailCount) * 100);
            return `<div class="tax-row">
              <div class="tax-lbl"><code>${esc(mode)}</code><span>${count}</span></div>
              <div class="tax-track"><div class="tax-fill" style="width:${pct}%"></div></div>
            </div>`;
          })
          .join('\n');

  const trialRowsHtml = records
    .slice(0, 60)
    .map((r) => {
      const vCls =
        r.verdict === 'PASS'
          ? 'badge-pass'
          : r.verdict === 'FAIL'
            ? 'badge-fail'
            : r.verdict === 'ERROR'
              ? 'badge-err'
              : 'badge-warn';
      return `<tr>
        <td><code>${esc(r.taskId)}</code></td>
        <td>${esc(r.vendor)} <span class="sub">${esc(r.model)}</span></td>
        <td><span class="chip">${esc(r.contextMode)}</span></td>
        <td><span class="badge ${vCls}">${esc(r.verdict)}</span></td>
        <td class="num">${r.score}</td>
        <td><code>${esc(r.failureMode)}</code></td>
        <td>${r.ledgerVerified ? '<span class="ok-txt">✓ SHA-256</span>' : '<span class="err-txt">Unverified</span>'}</td>
        <td><button class="copy-btn" data-cmd="${esc(r.reproCommand)}">复制命令</button></td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>EDA-Bench · 嘉立创EDA硬件AI四态确定性评测台</title>
<style>
  :root {
    --bg-canvas: #FAF9F5;
    --bg-surface: #FFFFFF;
    --bg-recessed: #F0EEE6;
    --bg-code: #F5F4EE;
    --ink-1: #141413;
    --ink-2: #5E5D59;
    --ink-3: #87867F;
    --line-1: rgba(31, 30, 29, 0.09);
    --line-2: rgba(31, 30, 29, 0.16);
    --accent: #D97757;
    --accent-soft: rgba(217, 119, 87, 0.14);
    --ok: #2D6A4F;
    --ok-soft: rgba(45, 106, 79, 0.12);
    --warn: #9A6700;
    --warn-soft: rgba(154, 103, 0, 0.12);
    --danger: #B42318;
    --danger-soft: rgba(180, 35, 24, 0.12);
  }
  :root[data-theme="dark"] {
    --bg-canvas: #262624;
    --bg-surface: #30302E;
    --bg-recessed: #1F1F1D;
    --bg-code: #1B1B19;
    --ink-1: #ECEBE6;
    --ink-2: #B4B3AC;
    --ink-3: #85847D;
    --line-1: rgba(255, 255, 255, 0.085);
    --line-2: rgba(255, 255, 255, 0.15);
    --accent: #E2886A;
    --accent-soft: rgba(226, 136, 106, 0.16);
    --ok: #52B788;
    --ok-soft: rgba(82, 183, 136, 0.16);
    --warn: #E9C46A;
    --warn-soft: rgba(233, 196, 106, 0.16);
    --danger: #F97066;
    --danger-soft: rgba(249, 112, 102, 0.16);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg-canvas: #262624;
      --bg-surface: #30302E;
      --bg-recessed: #1F1F1D;
      --bg-code: #1B1B19;
      --ink-1: #ECEBE6;
      --ink-2: #B4B3AC;
      --ink-3: #85847D;
      --line-1: rgba(255, 255, 255, 0.085);
      --line-2: rgba(255, 255, 255, 0.15);
      --accent: #E2886A;
      --accent-soft: rgba(226, 136, 106, 0.16);
      --ok: #52B788;
      --ok-soft: rgba(82, 183, 136, 0.16);
      --warn: #E9C46A;
      --warn-soft: rgba(233, 196, 106, 0.16);
      --danger: #F97066;
      --danger-soft: rgba(249, 112, 102, 0.16);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg-canvas);
    color: var(--ink-1);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }
  header {
    border-bottom: 1px solid var(--line-1);
    padding: 18px 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
  .brand { display: flex; align-items: baseline; gap: 12px; }
  .brand h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
  .tag {
    font-size: 12px; padding: 2px 8px; border-radius: 999px;
    background: var(--accent-soft); color: var(--accent); font-weight: 600;
  }
  .controls { display: flex; gap: 8px; align-items: center; }
  button {
    border: 1px solid var(--line-2); background: var(--bg-surface); color: var(--ink-1);
    border-radius: 8px; padding: 6px 12px; font-size: 12.5px; cursor: pointer;
  }
  button:active { transform: scale(0.97); }
  button.active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
  main { max-width: 1180px; margin: 0 auto; padding: 24px 28px 64px; }
  .kpis {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 14px; margin-bottom: 22px;
  }
  .card {
    background: var(--bg-surface); border: 1px solid var(--line-1);
    border-radius: 12px; padding: 16px 18px;
  }
  .kpi-label { font-size: 12px; color: var(--ink-2); }
  .kpi-val { font-size: 26px; font-weight: 650; margin-top: 4px; letter-spacing: -0.02em; }
  .grid-2 { display: grid; grid-template-columns: 1.4fr 1fr; gap: 16px; margin-bottom: 22px; }
  @media (max-width: 860px) { .grid-2 { grid-template-columns: 1fr; } }
  h2 { margin: 0 0 12px; font-size: 15px; font-weight: 650; }
  .sub { font-size: 12px; color: var(--ink-2); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 10px 10px; border-bottom: 1px solid var(--line-1); text-align: left; }
  th { font-size: 11.5px; color: var(--ink-2); font-weight: 600; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .chip {
    display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 6px;
    background: var(--bg-recessed); color: var(--ink-1); font-family: ui-monospace, SFMono-Regular, monospace;
  }
  .chip-muted { color: var(--ink-2); }
  .badge {
    display: inline-block; font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 6px;
  }
  .badge-pass { background: var(--ok-soft); color: var(--ok); }
  .badge-fail { background: var(--danger-soft); color: var(--danger); }
  .badge-warn { background: var(--warn-soft); color: var(--warn); }
  .badge-err  { background: var(--bg-recessed); color: var(--ink-2); border: 1px dashed var(--line-2); }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; background: var(--bg-code); padding: 1px 5px; border-radius: 4px; }
  .tax-row { margin-bottom: 10px; }
  .tax-lbl { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; }
  .tax-track { height: 7px; background: var(--bg-recessed); border-radius: 999px; overflow: hidden; }
  .tax-fill { height: 100%; background: var(--accent); border-radius: 999px; }
  .ok-txt { color: var(--ok); font-weight: 600; font-size: 12px; }
  .err-txt { color: var(--danger); font-weight: 600; font-size: 12px; }
  .table-wrap { overflow-x: auto; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>EDA-Bench · 四态确定性评测台</h1>
    <span class="tag">#嘉立创EDA AI生态热身赛</span>
  </div>
  <div class="controls">
    <button class="filter-btn active" data-filter="all">全部模式</button>
    <button class="filter-btn" data-filter="managed">managed (长程托管)</button>
    <button class="filter-btn" data-filter="raw">raw (基线)</button>
    <button id="themeToggle">切换深/浅色</button>
  </div>
</header>

<main>
  <section class="kpis">
    <div class="card"><div class="kpi-label">总实测次数（沙箱隔离）</div><div class="kpi-val">${records.length}</div></div>
    <div class="card"><div class="kpi-label">总体确定性通过率</div><div class="kpi-val">${totalScored > 0 ? ((totalPass / totalScored) * 100).toFixed(1) : '0.0'}%</div></div>
    <div class="card"><div class="kpi-label">覆盖真实 .eprj3 任务数</div><div class="kpi-val">${distinctTasks}</div></div>
    <div class="card"><div class="kpi-label">参测厂商 / Agent 数</div><div class="kpi-val">${distinctVendors}</div></div>
    <div class="card"><div class="kpi-label">SHA-256 账本防篡改验签</div><div class="kpi-val">${totalVerifiedLedger}/${records.length}</div></div>
  </section>

  <section class="card" style="margin-bottom:22px;">
    <h2>多模型厂商 &amp; BYO-Agent 排行榜（含 Jev Cost-to-Outcome）</h2>
    <div class="table-wrap">
      <table id="lbTable">
        <thead>
          <tr>
            <th>厂商 / 模型</th>
            <th>模式 / 类型</th>
            <th class="num">确定性通过率</th>
            <th class="num">五层均分</th>
            <th class="num">约束保持率</th>
            <th class="num">USD / PASS</th>
            <th class="num">平均耗时</th>
            <th class="num">ERROR 隔离</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="grid-2">
    <div class="card">
      <h2>效率前沿图（Pass Rate vs Token / Latency）</h2>
      ${buildParetoSvg(rows)}
    </div>
    <div class="card">
      <h2>硬件 AI 失效分类分布（Failure Taxonomy）</h2>
      ${taxonomyBarsHtml}
    </div>
  </section>

  <section class="card">
    <h2>单次沙箱实测明细与一键复现命令</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>任务 ID</th>
            <th>厂商 / 模型</th>
            <th>模式</th>
            <th>四态裁决</th>
            <th class="num">得分</th>
            <th>失效归因</th>
            <th>审计账本</th>
            <th>复现</th>
          </tr>
        </thead>
        <tbody>${trialRowsHtml}</tbody>
      </table>
    </div>
  </section>
</main>

<script>
  document.getElementById('themeToggle').addEventListener('click', () => {
    const root = document.documentElement;
    const isDark = root.getAttribute('data-theme') === 'dark';
    root.setAttribute('data-theme', isDark ? 'light' : 'dark');
  });
  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const mode = btn.getAttribute('data-filter');
      document.querySelectorAll('#lbTable tbody tr').forEach((tr) => {
        tr.style.display = mode === 'all' || tr.getAttribute('data-mode') === mode ? '' : 'none';
      });
    });
  });
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cmd = btn.getAttribute('data-cmd') || '';
      try {
        await navigator.clipboard.writeText(cmd);
        btn.textContent = '已复制 ✓';
        setTimeout(() => (btn.textContent = '复制命令'), 1500);
      } catch {
        prompt('复制复现命令：', cmd);
      }
    });
  });
</script>
</body>
</html>
`;
}

export async function generateReports(
  runsDir: string,
  outDir: string,
): Promise<{ mdPath: string; htmlPath: string; recordCount: number; rowCount: number }> {
  const records = await collectTrialSummaries(runsDir);
  const rows = buildVendorLeaderboard(records);
  await mkdir(outDir, { recursive: true });
  const mdPath = path.join(outDir, 'leaderboard.md');
  const htmlPath = path.join(outDir, 'leaderboard.html');
  await writeFile(mdPath, renderMarkdownLeaderboard(rows, records), 'utf8');
  await writeFile(htmlPath, renderHtmlLeaderboard(rows, records), 'utf8');
  return { mdPath, htmlPath, recordCount: records.length, rowCount: rows.length };
}
