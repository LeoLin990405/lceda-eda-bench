import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TrialSummaryRecord } from '../core/types.js';
import { buildVendorLeaderboard, type VendorLeaderboardRow } from '../eval/edd-metrics.js';
import {
  collectTrialEvidenceBundle,
  collectTrialSummaries,
  type EvidenceBundle,
} from './collector.js';
import { buildPortalNavPills } from './portal-styles.js';
import { WORKBENCH_CLIENT_JS, WORKBENCH_DRAWER_CSS } from './workbench-script.js';

function esc(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}

export function renderMarkdownLeaderboard(
  rows: VendorLeaderboardRow[],
  records: TrialSummaryRecord[],
): string {
  const lines: string[] = [
    '# EDA-Bench 多模型与 Agent 确定性评测排行榜',
    '',
    `> **#嘉立创EDA AI生态热身赛** · 自动生成于 \`${new Date().toISOString()}\``,
    `> 共统计 **${records.length}** 次沙箱实测，覆盖 **${new Set(records.map((r) => r.taskId)).size}** 个 \`.eprj3\` 基准任务（遵循 SPEC-02 双分母纪律：同时公开决断通过率与端到端可用率）。`,
    '',
    '| 厂商 / Agent | 模型 | 上下文模式 | 决断通过率 (Capability) | 端到端通过率 (Reliability) | 均分 | 约束保持率 | USD / PASS (Jev) | P50/P95 | ERROR 率 |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const r of rows) {
    const costStr = r.usdPerVerifiedPass !== null ? `$${r.usdPerVerifiedPass.toFixed(4)}` : '—';
    const retStr = r.avgConstraintRetentionPct !== null ? `${r.avgConstraintRetentionPct}%` : '—';
    lines.push(
      `| ${r.vendor} | \`${r.model}\` | \`${r.contextMode}\` | **${r.decisivePassRate}%** (${r.passCount}/${r.decisiveCount}) | ${r.endToEndPassRate}% (${r.passCount}/${r.trialsTotal}) | ${r.avgScore} | ${retStr} | ${costStr} | ${r.latencyP50Ms}/${r.latencyP95Ms}ms | ${r.infraErrorRatePct}% |`,
    );
  }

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
      '| 模型 | `raw` 决断通过率 | `managed` 决断通过率 | 提升 | `raw` 均分 | `managed` 均分 | Token 变化 |',
      '|---|---:|---:|---:|---:|---:|---:|',
    );
    for (const k of pairedKeys) {
      const a = rawMap.get(k)!;
      const b = managedMap.get(k)!;
      const dPass = (b.decisivePassRate - a.decisivePassRate).toFixed(1);
      const tokDelta =
        a.totalTokens > 0
          ? `${(((b.totalTokens - a.totalTokens) / a.totalTokens) * 100).toFixed(1)}%`
          : '—';
      lines.push(
        `| ${k} | ${a.decisivePassRate}% | **${b.decisivePassRate}%** | ${Number(dPass) >= 0 ? '+' : ''}${dPass}% | ${a.avgScore} | **${b.avgScore}** | ${tokDelta} |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function buildParetoSvg(rows: VendorLeaderboardRow[]): string {
  const width = 640;
  const height = 310;
  const padL = 56;
  const padR = 24;
  const padT = 28;
  const padB = 40;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const useTokens = rows.some((r) => r.totalTokens > 0);
  const maxX = Math.max(
    1000,
    ...rows.map((r) => (useTokens ? r.totalTokens / Math.max(1, r.trialsScored) : r.avgLatencyMs)),
  );
  const xLabel = useTokens ? 'Avg Tokens / Trial (lower is leaner)' : 'Avg Latency ms / Trial';

  interface PlacedBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const placed: PlacedBox[] = [];
  const labelH = 12;
  const gap = 2;

  const overlaps = (b: PlacedBox): boolean =>
    placed.some(
      (p) =>
        b.x1 < p.x2 + gap &&
        b.x2 + gap > p.x1 &&
        b.y1 < p.y2 + gap &&
        b.y2 + gap > p.y1,
    );

  const inBounds = (b: PlacedBox): boolean =>
    b.x1 >= padL + 2 && b.x2 <= width - 6 && b.y1 >= 14 && b.y2 <= height - padB + 4;

  const points = rows.map((r, idx) => {
    const xVal = useTokens ? r.totalTokens / Math.max(1, r.trialsScored) : r.avgLatencyMs;
    const cx = padL + Math.min(1, xVal / maxX) * plotW;
    const cy = padT + (1 - r.endToEndPassRate / 100) * plotH;
    const shortLbl = `${r.vendor.split(' ')[0]} (${r.contextMode === 'managed' ? 'M' : 'R'})`;
    return { r, idx, cx, cy, shortLbl };
  });

  const ordered = [...points].sort((a, b) => a.cy - b.cy || a.cx - b.cx || a.idx - b.idx);
  const dySteps: number[] = [0];
  for (let step = 1; step <= 18; step++) {
    dySteps.push(step * 14, -step * 14);
  }
  const dxSteps = [0, 36, -36, 76, -76, 120, -120, 168, -168, 220, -220];

  const dots = ordered
    .map(({ r, cx, cy, shortLbl }) => {
      const fill = r.contextMode === 'managed' ? '#D97757' : '#5E5D59';
      const estW = Math.max(36, shortLbl.length * 6.4 + 4);
      const preferEnd = cx + 8 + estW > width - 8;
      const sides: Array<'start' | 'end'> = preferEnd ? ['end', 'start'] : ['start', 'end'];

      let chosenX = preferEnd ? cx - 8 : cx + 8;
      let chosenY = cy + 4;
      let chosenAnchor: 'start' | 'end' = preferEnd ? 'end' : 'start';
      let found = false;

      outer: for (const dx of dxSteps) {
        for (const dy of dySteps) {
          for (const anchor of sides) {
            const lx = (anchor === 'start' ? cx + 8 : cx - 8) + dx;
            const ly = cy + 4 + dy;
            const box: PlacedBox =
              anchor === 'start'
                ? { x1: lx, y1: ly - labelH + 2, x2: lx + estW, y2: ly + 2 }
                : { x1: lx - estW, y1: ly - labelH + 2, x2: lx, y2: ly + 2 };
            if (inBounds(box) && !overlaps(box)) {
              placed.push(box);
              chosenX = lx;
              chosenY = ly;
              chosenAnchor = anchor;
              found = true;
              break outer;
            }
          }
        }
      }

      if (!found) {
        const fallbackY = Math.max(24, Math.min(height - padB, cy + 4));
        const fallbackX = Math.max(padL + 6, Math.min(width - estW - 6, cx + 8));
        chosenX = fallbackX;
        chosenY = fallbackY;
        chosenAnchor = 'start';
        placed.push({ x1: fallbackX, y1: fallbackY - labelH + 2, x2: fallbackX + estW, y2: fallbackY + 2 });
      }

      const dist = Math.hypot(chosenX - cx, chosenY - 3 - cy);
      const leader =
        dist > 16
          ? `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${chosenX.toFixed(1)}" y2="${(chosenY - 3).toFixed(1)}" stroke="var(--line-2)" stroke-width="0.9" stroke-dasharray="2 2" />`
          : '';

      return `<g>
        ${leader}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="${fill}" opacity="0.92">
          <title>${esc(r.vendor)} · ${esc(r.model)} [${r.contextMode}]: Decisive ${r.decisivePassRate}%, E2E ${r.endToEndPassRate}%, Score ${r.avgScore}</title>
        </circle>
        <text class="pareto-lbl" x="${chosenX.toFixed(1)}" y="${chosenY.toFixed(1)}" text-anchor="${chosenAnchor}" font-size="10.5" fill="var(--ink-2)">${esc(shortLbl)}</text>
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
    <circle cx="${width - 148}" cy="11" r="4" fill="#D97757" /><text x="${width - 140}" y="14" font-size="10" fill="var(--ink-3)">M=managed</text>
    <circle cx="${width - 68}" cy="11" r="4" fill="#5E5D59" /><text x="${width - 60}" y="14" font-size="10" fill="var(--ink-3)">R=raw</text>
    ${dots}
  </svg>`;
}

export function renderHtmlLeaderboard(
  rows: VendorLeaderboardRow[],
  records: TrialSummaryRecord[],
  evidence?: EvidenceBundle,
): string {
  const totalPass = records.filter((r) => r.verdict === 'PASS').length;
  const totalDecisive = records.filter((r) => r.verdict === 'PASS' || r.verdict === 'FAIL').length;
  const totalVerifiedLedger = records.filter((r) => r.ledgerVerified).length;
  const distinctTasks = new Set(records.map((r) => r.taskId)).size;
  const distinctVendors = new Set(records.map((r) => r.vendor)).size;
  const categories = [...new Set(records.map((r) => r.taskCategory).filter((c): c is string => Boolean(c)))].sort();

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
        r.decisivePassRate >= 80 ? 'badge-pass' : r.decisivePassRate >= 50 ? 'badge-warn' : 'badge-fail';
      const costStr = r.usdPerVerifiedPass !== null ? `$${r.usdPerVerifiedPass.toFixed(4)}` : '—';
      const retStr = r.avgConstraintRetentionPct !== null ? `${r.avgConstraintRetentionPct}%` : '—';
      return `<tr data-mode="${esc(r.contextMode)}" data-kind="${esc(r.agentKind)}">
        <td><strong>${esc(r.vendor)}</strong><div class="sub">${esc(r.model)}</div></td>
        <td><span class="chip">${esc(r.contextMode)}</span> <span class="chip chip-muted">${esc(r.agentKind)}</span></td>
        <td class="num" data-val="${r.decisivePassRate}"><span class="badge ${badgeCls}">${r.decisivePassRate}%</span> <span class="sub">(${r.passCount}/${r.decisiveCount})</span></td>
        <td class="num" data-val="${r.endToEndPassRate}">${r.endToEndPassRate}% <span class="sub">(${r.passCount}/${r.trialsTotal})</span></td>
        <td class="num" data-val="${r.avgScore}">${r.avgScore}</td>
        <td class="num" data-val="${r.avgConstraintRetentionPct ?? -1}">${retStr}</td>
        <td class="num" data-val="${r.usdPerVerifiedPass ?? 999}">${costStr}</td>
        <td class="num" data-val="${r.latencyP50Ms}">${r.latencyP50Ms}/${r.latencyP95Ms}ms</td>
        <td class="num" data-val="${r.infraErrorRatePct}">${r.infraErrorRatePct}%</td>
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

  const displayedRecords = records.slice(0, 120);
  const trialsPayload: Record<string, TrialSummaryRecord> = {};
  for (const r of displayedRecords) {
    trialsPayload[r.runId] = r;
  }

  const trialRowsHtml = displayedRecords
    .map((r) => {
      const vCls =
        r.verdict === 'PASS'
          ? 'badge-pass'
          : r.verdict === 'FAIL'
            ? 'badge-fail'
            : r.verdict === 'ERROR'
              ? 'badge-err'
              : 'badge-warn';
      const searchStr = `${r.taskId} ${r.vendor} ${r.model} ${r.failureMode} ${r.contextMode}`.toLowerCase();
      return `<tr class="trial-row" data-run-id="${esc(r.runId)}" data-mode="${esc(r.contextMode)}" data-verdict="${esc(r.verdict)}" data-cat="${esc(r.taskCategory ?? '')}" data-search="${esc(searchStr)}">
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

  const catOptionsHtml = categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const wbJson = safeJsonForScript({
    trials: trialsPayload,
    evidence: evidence?.byRunId ?? {},
    pngPool: evidence?.pngPool ?? {},
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>EDA-Bench v2 · 嘉立创EDA硬件AI四态确定性评测证据工作台</title>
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
    margin: 0; background: var(--bg-canvas); color: var(--ink-1);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    line-height: 1.55; -webkit-font-smoothing: antialiased;
  }
  header {
    border-bottom: 1px solid var(--line-1); padding: 18px 28px;
    display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  }
  .brand { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  .brand h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
  .tag { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  button {
    border: 1px solid var(--line-2); background: var(--bg-surface); color: var(--ink-1);
    border-radius: 8px; padding: 6px 12px; font-size: 12.5px; cursor: pointer;
  }
  button:active { transform: scale(0.97); }
  button.active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
  main { max-width: 1220px; margin: 0 auto; padding: 24px 28px 64px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin-bottom: 22px; }
  .card { background: var(--bg-surface); border: 1px solid var(--line-1); border-radius: 12px; padding: 16px 18px; }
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
  .chip { display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 6px; background: var(--bg-recessed); color: var(--ink-1); font-family: ui-monospace, SFMono-Regular, monospace; }
  .chip-muted { color: var(--ink-2); }
  .badge { display: inline-block; font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 6px; }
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
  ${WORKBENCH_DRAWER_CSS}
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>EDA-Bench · 四态确定性评测证据工作台</h1>
    <span class="tag">#嘉立创EDA AI生态热身赛</span>
    ${buildPortalNavPills('leaderboard')}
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
    <div class="card"><div class="kpi-label">决断通过率 (INV-EDD-3)</div><div class="kpi-val">${totalDecisive > 0 ? ((totalPass / totalDecisive) * 100).toFixed(1) : '0.0'}%</div></div>
    <div class="card"><div class="kpi-label">覆盖真实 .eprj3 任务数</div><div class="kpi-val">${distinctTasks}</div></div>
    <div class="card"><div class="kpi-label">参测厂商 / Agent 数</div><div class="kpi-val">${distinctVendors}</div></div>
    <div class="card"><div class="kpi-label">SHA-256 账本防篡改验签</div><div class="kpi-val">${totalVerifiedLedger}/${records.length}</div></div>
  </section>

  <section class="card" style="margin-bottom:22px;">
    <h2>多模型厂商 &amp; BYO-Agent 排行榜（点击表头排序 · SPEC-02 双分母 · Jev Cost-to-Outcome）</h2>
    <div class="table-wrap">
      <table id="lbTable">
        <thead>
          <tr>
            <th>厂商 / 模型</th>
            <th>模式 / 类型</th>
            <th class="num sortable" data-col="2">决断通过率 ↕</th>
            <th class="num sortable" data-col="3">端到端可用率 ↕</th>
            <th class="num sortable" data-col="4">五层均分 ↕</th>
            <th class="num sortable" data-col="5">约束保持率 ↕</th>
            <th class="num sortable" data-col="6">USD / PASS ↕</th>
            <th class="num sortable" data-col="7">P50/P95 ↕</th>
            <th class="num sortable" data-col="8">ERROR 率 ↕</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="grid-2">
    <div class="card">
      <h2>效率前沿图（E2E Pass Rate vs Token / Latency）</h2>
      ${buildParetoSvg(rows)}
    </div>
    <div class="card">
      <h2>硬件 AI 失效分类分布（Failure Taxonomy）</h2>
      ${taxonomyBarsHtml}
    </div>
  </section>

  <section class="card">
    <h2>单次沙箱实测证据明细（点击任意行展开 L1–L5 / 原理图 PNG / SHA-256 抽屉检察器）</h2>
    <div class="toolbar">
      <input id="trialSearch" class="search-input" type="search" placeholder="搜索厂商、模型、任务 ID、失效类型…" />
      <select id="verdictFilter" class="select-input">
        <option value="all">全部裁决</option>
        <option value="PASS">PASS</option>
        <option value="FAIL">FAIL</option>
        <option value="ERROR">ERROR</option>
        <option value="INCONCLUSIVE">INCONCLUSIVE</option>
      </select>
      <select id="catFilter" class="select-input">
        <option value="all">全部任务类别</option>
        ${catOptionsHtml}
      </select>
      <span class="sub">显示 <strong id="trialVisibleCount">${displayedRecords.length}</strong> / ${displayedRecords.length} 条</span>
    </div>
    <div class="table-wrap">
      <table id="trialTable">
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

<div id="drawerBackdrop" class="drawer-backdrop"></div>
<aside id="evidenceDrawer" class="drawer" role="dialog" aria-label="Trial Evidence Inspector">
  <div class="drawer-head">
    <div>
      <h3 id="drawerTitle">Evidence Inspector</h3>
      <div id="drawerSub" class="sub"></div>
    </div>
    <button id="closeDrawerBtn">关闭 ✕</button>
  </div>
  <div id="drawerBody" class="drawer-body"></div>
</aside>

<script id="workbenchData" type="application/json">${wbJson}</script>
<script>
${WORKBENCH_CLIENT_JS}
</script>
</body>
</html>
`;
}

export async function generateReports(
  runsDir: string,
  outDir: string,
): Promise<{
  mdPath: string;
  htmlPath: string;
  recordCount: number;
  rowCount: number;
  evidenceCount: number;
  uniquePngCount: number;
}> {
  const records = await collectTrialSummaries(runsDir);
  const evidence = await collectTrialEvidenceBundle(runsDir);
  const rows = buildVendorLeaderboard(records);
  await mkdir(outDir, { recursive: true });
  const mdPath = path.join(outDir, 'leaderboard.md');
  const htmlPath = path.join(outDir, 'leaderboard.html');
  await writeFile(mdPath, renderMarkdownLeaderboard(rows, records), 'utf8');
  await writeFile(htmlPath, renderHtmlLeaderboard(rows, records, evidence), 'utf8');
  return {
    mdPath,
    htmlPath,
    recordCount: records.length,
    rowCount: rows.length,
    evidenceCount: Object.keys(evidence.byRunId).length,
    uniquePngCount: Object.keys(evidence.pngPool).length,
  };
}
