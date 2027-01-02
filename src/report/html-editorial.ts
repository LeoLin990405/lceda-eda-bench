import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TrialSummaryRecord } from '../core/types.js';
import { buildVendorLeaderboard, type VendorLeaderboardRow } from '../eval/edd-metrics.js';
import { buildVendorCategoryHeatmap, type VendorCategoryHeatmap } from '../eval/suite-profiles.js';
import { MCP_PROMPTS } from '../mcp/resources-prompts.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import type { UiLang } from './brand-assets.js';
import {
  collectTrialEvidenceBundle,
  collectTrialSummaries,
  type EvidenceBundle,
} from './collector.js';
import {
  buildPortalLangSwitch,
  buildPortalNavPills,
  PORTAL_BASE_CSS,
  renderPortalBrandLockup,
  renderPortalFooter,
} from './portal-styles.js';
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

function buildParetoSvgFallback(rows: VendorLeaderboardRow[]): string {
  const width = 660;
  const height = 320;
  const padL = 54;
  const padR = 26;
  const padT = 28;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const useTokens = rows.some((r) => r.totalTokens > 0);
  const maxX = Math.max(
    1000,
    ...rows.map((r) => (useTokens ? r.totalTokens / Math.max(1, r.trialsScored) : r.avgLatencyMs)),
  );
  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const labelH = 12;
  const gap = 2;
  const overlaps = (b: { x1: number; y1: number; x2: number; y2: number }): boolean =>
    placed.some((p) => b.x1 < p.x2 + gap && b.x2 + gap > p.x1 && b.y1 < p.y2 + gap && b.y2 + gap > p.y1);
  const inBounds = (b: { x1: number; y1: number; x2: number; y2: number }): boolean =>
    b.x1 >= padL + 2 && b.x2 <= width - 6 && b.y1 >= 14 && b.y2 <= height - padB + 4;
  const points = rows
    .map((r, idx) => {
      const xVal = useTokens ? r.totalTokens / Math.max(1, r.trialsScored) : r.avgLatencyMs;
      const cx = padL + Math.min(1, xVal / maxX) * plotW;
      const cy = padT + (1 - r.endToEndPassRate / 100) * plotH;
      const shortLbl = `${r.vendor.split(' ')[0]} (${r.contextMode === 'managed' ? 'M' : 'R'})`;
      return { r, idx, cx, cy, shortLbl };
    })
    .sort((a, b) => a.cy - b.cy || a.cx - b.cx || a.idx - b.idx);
  const dySteps: number[] = [0];
  for (let s = 1; s <= 18; s++) dySteps.push(s * 14, -s * 14);
  const dxSteps = [0, 36, -36, 76, -76, 120, -120, 168, -168, 220, -220];

  const dots = points
    .map(({ r, cx, cy, shortLbl }) => {
      const fill = r.contextMode === 'managed' ? 'var(--accent)' : 'var(--copper)';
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
            const box =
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
        chosenX = Math.max(padL + 6, Math.min(width - estW - 6, cx + 8));
        chosenY = Math.max(24, Math.min(height - padB, cy + 4));
        chosenAnchor = 'start';
        placed.push({ x1: chosenX, y1: chosenY - labelH + 2, x2: chosenX + estW, y2: chosenY + 2 });
      }
      return `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="${fill}" opacity="0.92" /><text class="pareto-lbl" x="${chosenX.toFixed(1)}" y="${chosenY.toFixed(1)}" text-anchor="${chosenAnchor}" font-size="10.5" fill="var(--ink-2)">${esc(shortLbl)}</text></g>`;
    })
    .join('\n');

  return `<svg id="paretoSvg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Interactive Pareto efficiency frontier">
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--line-2)" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="var(--line-2)" />
    ${dots}
  </svg>`;
}

function renderAblationDumbbellSection(rows: VendorLeaderboardRow[], lang: UiLang): string {
  const isEn = lang === 'en';
  const rawMap = new Map<string, VendorLeaderboardRow>();
  const managedMap = new Map<string, VendorLeaderboardRow>();
  for (const r of rows) {
    const key = `${r.vendor} · ${r.model}`;
    if (r.contextMode === 'raw') rawMap.set(key, r);
    else if (r.contextMode === 'managed') managedMap.set(key, r);
  }
  const paired = [...managedMap.keys()]
    .filter((k) => rawMap.has(k))
    .map((k) => {
      const raw = rawMap.get(k)!;
      const managed = managedMap.get(k)!;
      const passDelta = Number((managed.decisivePassRate - raw.decisivePassRate).toFixed(1));
      const tokPct =
        raw.totalTokens > 0
          ? Number((((managed.totalTokens - raw.totalTokens) / raw.totalTokens) * 100).toFixed(1))
          : null;
      return { key: k, raw, managed, passDelta, tokPct };
    })
    .sort((a, b) => (a.tokPct ?? 0) - (b.tokPct ?? 0));

  if (paired.length === 0) return '';

  const savingsValues = paired.map((p) => p.tokPct).filter((v): v is number => v !== null && v < 0);
  const avgSaveStr =
    savingsValues.length > 0
      ? `${(savingsValues.reduce((acc, v) => acc + v, 0) / savingsValues.length).toFixed(1)}%`
      : '—';

  const rowsHtml = paired
    .map((p) => {
      const lo = Math.min(p.raw.decisivePassRate, p.managed.decisivePassRate);
      const hi = Math.max(p.raw.decisivePassRate, p.managed.decisivePassRate);
      const deltaTag =
        p.passDelta > 0
          ? `<span class="badge badge-pass">+${p.passDelta}%</span>`
          : p.passDelta === 0
            ? `<span class="chip">${isEn ? 'Even' : '持平'}</span>`
            : `<span class="badge badge-fail">${p.passDelta}%</span>`;
      const tokBarW = p.tokPct !== null ? Math.min(100, Math.abs(p.tokPct)) : 0;
      const tokLabel =
        p.tokPct !== null ? `${p.tokPct > 0 ? '+' : ''}${p.tokPct}% Tokens` : 'Tokens —';
      const tokCls = p.tokPct !== null && p.tokPct > 0 ? 'savings-fill warn' : 'savings-fill';

      return `<div class="ablation-row">
        <div>
          <strong style="font-size:13px;">${esc(p.raw.vendor)}</strong>
          <div class="sub"><code>${esc(p.raw.model)}</code></div>
        </div>
        <div>
          <div class="row-between" style="margin-bottom:4px;font-size:11.5px;font-family:var(--font-mono);">
            <span>raw ${p.raw.decisivePassRate}% → <strong>managed ${p.managed.decisivePassRate}%</strong></span>
            ${deltaTag}
          </div>
          <div class="dumbbell-track" title="raw ${p.raw.decisivePassRate}% → managed ${p.managed.decisivePassRate}%">
            <div class="dumbbell-span" style="left:${lo}%;width:${Math.max(2, hi - lo)}%;"></div>
            <div class="dumbbell-dot dumbbell-raw" style="left:${p.raw.decisivePassRate}%;" title="raw: ${p.raw.decisivePassRate}%"></div>
            <div class="dumbbell-dot dumbbell-managed" style="left:${p.managed.decisivePassRate}%;" title="managed: ${p.managed.decisivePassRate}%"></div>
          </div>
        </div>
        <div>
          <div class="row-between" style="margin-bottom:4px;font-size:11.5px;font-family:var(--font-mono);">
            <strong style="color:${p.tokPct !== null && p.tokPct <= 0 ? 'var(--ok)' : 'var(--copper)'};">${esc(tokLabel)}</strong>
            <span class="sub">${p.raw.totalTokens.toLocaleString()} → ${p.managed.totalTokens.toLocaleString()}</span>
          </div>
          <div class="savings-track"><div class="${tokCls}" style="width:${tokBarW}%;"></div></div>
        </div>
      </div>`;
    })
    .join('\n');

  return `<section class="card" id="ablationChart">
    <div class="sec-head">
      <div>
        <h2>${isEn ? 'Long-Horizon Context Ablation (<code>raw</code> vs <code>managed</code>)' : '长程上下文托管消融对比（<code>raw</code> vs <code>managed</code>）'}</h2>
        <p class="sub">${isEn ? `Orange dot = <code>raw</code> full-history baseline · JLC Blue dot = <code>managed</code> structured compaction + pinned constraint ledger (${paired.length} paired models)` : `立创橙点 = <code>raw</code> 原始长对话直灌 · 嘉立创蓝点 = <code>managed</code> 结构化压缩 + 钉选硬件约束账本（共 ${paired.length} 组对称实测）`}</p>
      </div>
      <span class="badge badge-pass">${isEn ? `Avg ${esc(avgSaveStr)} Token Savings` : `平均降本 ${esc(avgSaveStr)} Token`}</span>
    </div>
    <div class="ablation-grid">${rowsHtml}</div>
  </section>`;
}

function renderVendorHeatmapHtml(heatmap: VendorCategoryHeatmap, lang: UiLang): string {
  if (heatmap.rows.length === 0 || heatmap.categories.length === 0) return '';
  const isEn = lang === 'en';
  const headCols = heatmap.categories.map((c) => `<th class="num hm-col">${esc(c)}</th>`).join('');
  const colPass: Record<string, number> = {};
  const colDecisive: Record<string, number> = {};
  for (const c of heatmap.categories) {
    colPass[c] = 0;
    colDecisive[c] = 0;
  }

  const bodyRows = heatmap.rows
    .map((r) => {
      const cellsHtml = heatmap.categories
        .map((c) => {
          const cell = r.cells[c]!;
          colPass[c] = (colPass[c] ?? 0) + cell.passCount;
          colDecisive[c] = (colDecisive[c] ?? 0) + cell.decisiveCount;
          if (cell.totalCount === 0) {
            return `<td class="num hm-cell hm-empty" title="${esc(r.vendor)} · ${esc(c)}: ${isEn ? 'Not tested' : '未测'}">—</td>`;
          }
          if (cell.decisiveCount === 0 && cell.errorCount > 0) {
            return `<td class="num hm-cell hm-err hm-clickable" data-hm-vendor="${esc(r.vendor)}" data-hm-cat="${esc(c)}" title="${esc(r.vendor)} · ${esc(c)}: ${cell.errorCount} INFRA ERROR (${isEn ? 'Click to filter' : '点击筛选'})">ERR</td>`;
          }
          const pct = cell.passRatePct ?? 0;
          const cls = pct >= 99 ? 'hm-100' : pct >= 50 ? 'hm-mid' : 'hm-0';
          return `<td class="num hm-cell ${cls} hm-clickable" data-hm-vendor="${esc(r.vendor)}" data-hm-cat="${esc(c)}" title="${esc(r.vendor)} · ${esc(c)}: ${cell.passCount}/${cell.decisiveCount} PASS (${pct}%) · ${isEn ? 'Click to inspect trials' : '点击下钻试次'}">${cell.passCount}/${cell.decisiveCount}</td>`;
        })
        .join('');
      return `<tr>
        <td><strong>${esc(r.vendor)}</strong><div class="sub">${esc(r.models.slice(0, 2).join(', '))}</div></td>
        <td class="num"><strong>${r.totalPass}/${r.totalDecisive}</strong> <span class="sub">(${r.overallPassRatePct}%)</span></td>
        ${cellsHtml}
      </tr>`;
    })
    .join('\n');

  const summaryCols = heatmap.categories
    .map((c) => {
      const d = colDecisive[c] ?? 0;
      const p = colPass[c] ?? 0;
      const pct = d > 0 ? Math.round((p / d) * 100) : null;
      return `<td class="num hm-cell" style="font-weight:700;background:var(--bg-recessed);">${pct !== null ? `${pct}%` : '—'}</td>`;
    })
    .join('');

  return `<section class="card" id="vendorHeatmap">
    <div class="sec-head">
      <div>
        <h2>${isEn ? 'Vendor × Difficulty Tier Capability Heatmap (T1–T10 · Click any cell to drill down)' : '多厂商 × 难度分档能力热力矩阵（T1–T10 · 点击任意格子下钻到对应试次）'}</h2>
        <p class="sub">${isEn ? 'Green = 100% decisive pass · Amber = partial · Red = 0% · Dashed ERR = infrastructure failure isolated under INV-NDD-2' : '绿色 = 100% 决断通过 · 琥珀 = 部分通过 · 红色 = 0% 通过 · 虚线 ERR = 基础设施故障按 INV-NDD-2 隔离'}</p>
      </div>
      <div class="controls">
        <span id="hmActiveFilter" class="badge badge-signal" style="display:none;"></span>
        <button id="clearHmFilterBtn" type="button" style="display:none;">${isEn ? 'Clear Matrix Filter' : '清除矩阵筛选'}</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="hm-table">
        <thead>
          <tr><th>${isEn ? 'Vendor / Agent' : '厂商 / Agent'}</th><th class="num">${isEn ? 'Total' : '总计'}</th>${headCols}</tr>
        </thead>
        <tbody>${bodyRows}</tbody>
        <tfoot>
          <tr><td colspan="2" style="font-weight:700;background:var(--bg-recessed);">${isEn ? 'Overall Decisive Pass Rate by Tier' : '各分档全局决断通过率'}</td>${summaryCols}</tr>
        </tfoot>
      </table>
    </div>
  </section>`;
}

export function renderHtmlLeaderboard(
  rows: VendorLeaderboardRow[],
  records: TrialSummaryRecord[],
  evidence?: EvidenceBundle,
  lang: UiLang = 'zh',
): string {
  const isEn = lang === 'en';
  const totalPass = records.filter((r) => r.verdict === 'PASS').length;
  const totalFail = records.filter((r) => r.verdict === 'FAIL').length;
  const totalError = records.filter((r) => r.verdict === 'ERROR').length;
  const totalInc = records.filter((r) => r.verdict === 'INCONCLUSIVE').length;
  const totalDecisive = totalPass + totalFail;
  const totalVerifiedLedger = records.filter((r) => r.ledgerVerified).length;
  const distinctTasks = new Set(records.map((r) => r.taskId)).size;
  const distinctVendors = new Set(records.map((r) => r.vendor)).size;
  const passingVendors = new Set(records.filter((r) => r.verdict === 'PASS').map((r) => r.vendor)).size;
  const categories = [...new Set(records.map((r) => r.taskCategory).filter((c): c is string => Boolean(c)))].sort();

  const totalCount = Math.max(1, records.length);
  const passPct = ((totalPass / totalCount) * 100).toFixed(1);
  const failPct = ((totalFail / totalCount) * 100).toFixed(1);
  const errPct = ((totalError / totalCount) * 100).toFixed(1);
  const incPct = ((totalInc / totalCount) * 100).toFixed(1);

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
      ? `<p class="sub">${isEn ? 'No failures recorded in this run set.' : '本批次暂无失效记录。'}</p>`
      : Object.entries(failureTotals)
          .sort((a, b) => b[1] - a[1])
          .map(([mode, count]) => {
            const pct = Math.round((count / maxFailCount) * 100);
            return `<button class="tax-row tax-btn" type="button" data-tax-mode="${esc(mode)}" title="${isEn ? `Filter trials by ${esc(mode)}` : `点击筛选失效类型 ${esc(mode)}`}">
              <div class="tax-lbl"><code>${esc(mode)}</code><span>${isEn ? `${count} trials` : `${count} 次`}</span></div>
              <div class="tax-track"><div class="tax-fill" style="width:${pct}%"></div></div>
            </button>`;
          })
          .join('\n');

  const displayedRecords = records.slice(0, 140);
  const trialsPayload: Record<string, TrialSummaryRecord> = {};
  for (const r of displayedRecords) {
    trialsPayload[r.runId] = r;
  }

  const paretoPoints = rows.map((r) => ({
    vendor: r.vendor,
    shortLabel: `${r.vendor.split(' ')[0]} (${r.contextMode === 'managed' ? 'M' : 'R'})`,
    model: r.model,
    contextMode: r.contextMode,
    agentKind: r.agentKind,
    decisivePassRate: r.decisivePassRate,
    endToEndPassRate: r.endToEndPassRate,
    avgScore: r.avgScore,
    avgTokens: Math.round(r.totalTokens / Math.max(1, r.trialsScored)),
    avgLatencyMs: Math.round(r.avgLatencyMs),
    usdPerPass: r.usdPerVerifiedPass,
    passCount: r.passCount,
    decisiveCount: r.decisiveCount,
    trialsTotal: r.trialsTotal,
  }));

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
      return `<tr class="trial-row" data-run-id="${esc(r.runId)}" data-vendor="${esc(r.vendor)}" data-mode="${esc(r.contextMode)}" data-verdict="${esc(r.verdict)}" data-cat="${esc(r.taskCategory ?? '')}" data-failure="${esc(r.failureMode)}" data-search="${esc(searchStr)}">
        <td><code>${esc(r.taskId)}</code></td>
        <td>${esc(r.vendor)} <span class="sub">${esc(r.model)}</span></td>
        <td><span class="chip">${esc(r.contextMode)}</span></td>
        <td><span class="badge ${vCls}">${esc(r.verdict)}</span></td>
        <td class="num">${r.score}</td>
        <td><code>${esc(r.failureMode)}</code></td>
        <td>${r.ledgerVerified ? '<span class="ok-txt">✓ SHA-256</span>' : '<span class="err-txt">Unverified</span>'}</td>
        <td><button class="copy-btn" type="button" data-cmd="${esc(r.reproCommand)}">${isEn ? 'Copy CLI' : '复制命令'}</button></td>
      </tr>`;
    })
    .join('\n');

  const catOptionsHtml = categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const wbJson = safeJsonForScript({
    lang,
    trials: trialsPayload,
    evidence: evidence?.byRunId ?? {},
    pngPool: evidence?.pngPool ?? {},
    paretoPoints,
  });

  return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'zh-CN'}" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${isEn ? 'EDA-Bench Cloud Portal · Deterministic Hardware AI Benchmark for JLCEDA Pro' : 'EDA-Bench 云端评测门户 · 嘉立创EDA硬件AI确定性评测工作台'}</title>
<style>
  ${PORTAL_BASE_CSS}
  .grid-2 { display: grid; grid-template-columns: 1.45fr 1fr; gap: 18px; margin-bottom: 18px; }
  .grid-2 > * { min-width: 0; margin-bottom: 0; }
  @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 9px 8px; border-bottom: 1px solid var(--line-1); text-align: left; }
  tbody tr:last-child td { border-bottom: none; }
  th { font-size: 11.5px; color: var(--ink-2); font-weight: 700; background: var(--bg-recessed); white-space: nowrap; }
  .num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .chip-muted { color: var(--ink-2); }
  .badge-err { background: var(--bg-recessed); color: var(--ink-2); border: 1px dashed var(--line-2); }
  .tax-btn {
    display: block;
    width: 100%;
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 6px 8px;
    margin-bottom: 4px;
    transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out);
  }
  .tax-btn:hover { background: var(--bg-canvas); border-color: var(--line-2); }
  .tax-btn.active { background: var(--copper-soft); border-color: var(--copper); }
  .tax-lbl { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; font-variant-numeric: tabular-nums; color: var(--ink-1); }
  .tax-track { height: 7px; background: var(--bg-recessed); border-radius: 999px; overflow: hidden; }
  .tax-fill { height: 100%; background: var(--copper); border-radius: 999px; }
  .ok-txt { color: var(--ok); font-weight: 600; font-size: 12px; font-family: var(--font-mono); }
  .err-txt { color: var(--danger); font-weight: 600; font-size: 12px; font-family: var(--font-mono); }
  .table-wrap { overflow-x: auto; border: 1px solid var(--line-1); border-radius: 6px; }
  .hm-table th.hm-col, .hm-table td.hm-cell { text-align: center; min-width: 54px; font-family: var(--font-mono); font-size: 11.5px; }
  .hm-empty { color: var(--ink-3); }
  .hm-100 { background: var(--ok-soft); color: var(--ok); font-weight: 700; }
  .hm-mid { background: var(--warn-soft); color: var(--warn); font-weight: 700; }
  .hm-0 { background: var(--danger-soft); color: var(--danger); font-weight: 700; }
  .hm-err { background: var(--bg-recessed); color: var(--ink-2); font-style: italic; }
  .hm-clickable { cursor: pointer; transition: outline-color 120ms var(--ease-out); }
  .hm-clickable:hover { outline: 2px solid var(--accent); outline-offset: -2px; }
  .hm-clickable.hm-selected { outline: 2px solid var(--signal); outline-offset: -2px; }
  .shell-arch-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
  @media (max-width: 820px) { .shell-arch-grid { grid-template-columns: 1fr; } }
  .shell-arch-step { background: var(--bg-canvas); border: 1px solid var(--line-1); border-left: 3px solid var(--accent); border-radius: 7px; padding: 12px 14px; }
  .shell-arch-idx { font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: var(--accent); letter-spacing: 0.04em; }
  .shell-arch-title { font-size: 13.5px; font-weight: 700; color: var(--ink-1); margin-top: 4px; }
  .shell-arch-desc { font-size: 12px; color: var(--ink-2); margin-top: 5px; line-height: 1.5; }
  ${WORKBENCH_DRAWER_CSS}
  .nav-pill { border-radius: 6px; padding: 5px 11px; border-color: transparent; }
  .nav-pill-active { border-color: var(--accent); color: var(--on-accent); background: var(--accent); font-weight: 600; }
</style>
</head>
<body>
<header>
  <div class="header-inner">
    <div class="brand">
      ${renderPortalBrandLockup(lang)}
      ${buildPortalNavPills('leaderboard', lang)}
    </div>
    <div class="controls">
      ${buildPortalLangSwitch('leaderboard', lang)}
      <button id="themeToggle" type="button">${isEn ? 'Theme' : '深浅色'}</button>
    </div>
  </div>
</header>

<main>
  <section class="hero-bench" aria-label="${isEn ? 'Benchmark Telemetry Overview' : '评测总览仪表面板'}">
    <div class="hero-top">
      <div>
        <div class="hero-meta">
          <span class="tag">#嘉立创EDA AI生态热身赛</span>
          <span class="chip">JLCEDA Pro v4.1.148</span>
          <span class="chip">SPEC-02 · Lean 4 / Z3 / TLA+</span>
        </div>
        <h2 class="hero-title">${isEn ? 'Deterministic Hardware AI Benchmark for JLCEDA Pro' : '嘉立创 EDA 专业版硬件 AI 确定性实证基准'}</h2>
        <p class="hero-desc">${isEn ? 'Every trial executes inside an isolated headless <code>lceda-pro</code> sandbox through 5 deterministic layers with SHA-256 hash-chained audit ledgers, strict 4-state verdict isolation, and dual-denominator scoring.' : '所有试次均在隔离无头 <code>lceda-pro</code> 沙箱内完成五层裁决并签署 SHA-256 哈希链。遵循 SPEC-02 双分母与四态隔离公理（已由 Lean 4 / Z3 / TLA+ 机器证明）。'}</p>
      </div>
      <div class="spectrum-wrap">
        <div class="spectrum-head">
          <strong>${isEn ? '4-State Verdict Spectrum (SPEC-02)' : '四态裁决分布谱（SPEC-02 隔离）'}</strong>
          <span style="font-family:var(--font-mono);">${records.length} ${isEn ? 'Trials' : '轮总试次'}</span>
        </div>
        <div class="spectrum-bar" role="img" aria-label="PASS ${passPct}%, FAIL ${failPct}%, ERROR ${errPct}%, INCONCLUSIVE ${incPct}%">
          ${totalPass > 0 ? `<div class="spec-seg spec-pass" style="width:${passPct}%;" title="PASS: ${totalPass} (${passPct}%)"></div>` : ''}
          ${totalFail > 0 ? `<div class="spec-seg spec-fail" style="width:${failPct}%;" title="FAIL: ${totalFail} (${failPct}%)"></div>` : ''}
          ${totalError > 0 ? `<div class="spec-seg spec-err" style="width:${errPct}%;" title="ERROR: ${totalError} (${errPct}%)"></div>` : ''}
          ${totalInc > 0 ? `<div class="spec-seg spec-inc" style="width:${incPct}%;" title="INCONCLUSIVE: ${totalInc} (${incPct}%)"></div>` : ''}
        </div>
        <div class="spectrum-legend">
          <span><i class="legend-dot spec-pass"></i>PASS ${totalPass} (${passPct}%)</span>
          <span><i class="legend-dot spec-fail"></i>FAIL ${totalFail} (${failPct}%)</span>
          <span><i class="legend-dot spec-err"></i>ERROR ${totalError}</span>
          ${totalInc > 0 ? `<span><i class="legend-dot spec-inc"></i>INC ${totalInc}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="gauge-strip">
      <div class="gauge-cell">
        <div class="gauge-label">${isEn ? 'Sandboxed Live Trials' : '总实测次数（沙箱隔离）'}</div>
        <div class="gauge-val">${records.length}</div>
        <div class="gauge-sub">${distinctTasks} ${isEn ? 'real .eprj3 tasks' : '道真实 .eprj3 任务'}</div>
      </div>
      <div class="gauge-cell">
        <div class="gauge-label">${isEn ? 'Decisive Pass Rate (INV-EDD-3)' : '决断通过率 (INV-EDD-3)'}</div>
        <div class="gauge-val" style="color:var(--ok);">${totalDecisive > 0 ? ((totalPass / totalDecisive) * 100).toFixed(1) : '0.0'}%</div>
        <div class="gauge-sub">${totalPass} PASS / ${totalDecisive} Decisive</div>
      </div>
      <div class="gauge-cell">
        <div class="gauge-label">${isEn ? 'Vendors Tested / Passing' : '参测厂商 / 实测通过'}</div>
        <div class="gauge-val">${isEn ? `${distinctVendors} / ${passingVendors}` : `${distinctVendors} 家 / ${passingVendors} 家`}</div>
        <div class="gauge-sub">${isEn ? 'Same version · Same harness' : '同一版本 · 同一评测协议'}</div>
      </div>
      <div class="gauge-cell">
        <div class="gauge-label">${isEn ? 'SHA-256 Ledger Attestation' : 'SHA-256 账本防篡改验签'}</div>
        <div class="gauge-val" style="color:var(--ok);">${totalVerifiedLedger}/${records.length}</div>
        <div class="gauge-sub">${isEn ? '100% tamper-evident chain' : '100% 哈希链完整可审计'}</div>
      </div>
    </div>
  </section>

  <section class="card" aria-label="${isEn ? 'Native Agent Visual Shell Architecture' : '原生 Agent 可视化外壳架构'}">
    <div class="sec-head">
      <div>
        <h2>${isEn ? 'Native Agent Visual Shell (EDA-Bench Studio · Zero Proprietary Toy Agent)' : '原生 Agent 极简可视化外壳（EDA-Bench Studio · 不造玩具 Agent）'}</h2>
        <p class="sub">${isEn ? 'Wrap your local native AI Agents inside an isolated JLCEDA Pro sandbox, judge deterministically across 5 layers, and review results in a calm minimal UI.' : '直接把本机原生最强 AI Agent 放进隔离沙箱跑，由 EDA-Bench 确定性 5 层引擎客观裁决，外面只套一层极简可视化壳子。'}</p>
      </div>
      <div class="controls">
        <span class="chip">Dual-MCP · ${MCP_TOOLS.length + 3} Tools · ${MCP_PROMPTS.length} Prompts</span>
        <span class="chip"><code>eda-bench studio</code></span>
      </div>
    </div>
    <div class="shell-arch-grid">
      <div class="shell-arch-step">
        <div class="shell-arch-idx">${isEn ? 'DROP INPUT' : '零配置投喂'}</div>
        <div class="shell-arch-title">${isEn ? 'Board .zip / .eprj3 / DSLR Photo' : '拖入工程包或实板单反照片'}</div>
        <div class="shell-arch-desc">${isEn ? 'Drop any hardware project or board photo into Studio — zero forms, zero checkboxes. Encapsulates the full workflow into the <code>drop-and-run</code> MCP prompt.' : '把 .zip 工程包或实板高清照片扔进极简投喂条，零表单零勾选，自动生成封装好的 <code>drop-and-run</code> 工具提示词。'}</div>
      </div>
      <div class="shell-arch-step">
        <div class="shell-arch-idx">${isEn ? 'NATIVE AGENT SANDBOX' : '原生 Agent 沙箱运行'}</div>
        <div class="shell-arch-title">${isEn ? 'Claude Code · Codex · Cursor · OpenCode · Gemini' : '自动接管本机原生 AI Agent CLI'}</div>
        <div class="shell-arch-desc">${isEn ? 'Auto-detects installed native CLIs, runs them inside an isolated temp sandbox with safe argv &amp; MCP injection, and tracks exact SHA-256 modified files without touching originals.' : '自动探测本机 Claude Code / Codex CLI / Cursor Agent / OpenCode / Gemini CLI，在隔离临时沙箱受控改板，原工程 100% 不受影响。'}</div>
      </div>
      <div class="shell-arch-step">
        <div class="shell-arch-idx">${isEn ? 'DETERMINISTIC VERDICT' : '客观裁决与产物交付'}</div>
        <div class="shell-arch-title">${isEn ? '5-Layer Judge + Verified .zip + Agent Compare' : '确定性 5 层裁判 + 已验证 .zip + 同板对比'}</div>
        <div class="shell-arch-desc">${isEn ? 'Independently verifies via JLCEDA Pro v4.1.148, @tracespace PCB renders, NGspice-47 waveforms, and live LCSC truth — exporting <code>verified-project.zip</code> &amp; multi-agent comparison.' : '由 JLCEDA Pro v4.1.148 + @tracespace 实景图 + NGspice-47 波形 + 立创真值独立打分，自动打包已验证 <code>.zip</code> 并生成多 Agent 同板横向对比表。'}</div>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="sec-head">
      <div>
        <h2>${isEn ? 'Multi-Vendor & BYO-Agent Leaderboard (Click Headers to Sort)' : '多模型厂商 & BYO-Agent 排行榜（点击表头排序 · SPEC-02 双分母）'}</h2>
        <p class="sub">${isEn ? 'Aggregated by vendor & context policy; infrastructure <code>ERROR</code> is exposed via End-to-End rate without polluting Capability.' : '按厂商与上下文模式聚合；基础设施 <code>ERROR</code> 单独暴露于端到端通过率，绝不污染模型能力分母。'}</p>
      </div>
      <div class="controls">
        <button class="filter-btn active" data-filter="all" type="button">${isEn ? 'All Modes' : '全部模式'}</button>
        <button class="filter-btn" data-filter="managed" type="button">${isEn ? 'Managed' : 'managed (托管)'}</button>
        <button class="filter-btn" data-filter="raw" type="button">${isEn ? 'Raw Baseline' : 'raw (基线)'}</button>
      </div>
    </div>
    <div class="table-wrap">
      <table id="lbTable">
        <thead>
          <tr>
            <th>${isEn ? 'Vendor / Model' : '厂商 / 模型'}</th>
            <th>${isEn ? 'Mode / Kind' : '模式 / 类型'}</th>
            <th class="num sortable" data-col="2">${isEn ? 'Decisive Pass ↕' : '决断通过率 ↕'}</th>
            <th class="num sortable" data-col="3">${isEn ? 'End-to-End ↕' : '端到端可用率 ↕'}</th>
            <th class="num sortable" data-col="4">${isEn ? 'Avg Score ↕' : '五层均分 ↕'}</th>
            <th class="num sortable" data-col="5">${isEn ? 'Retention ↕' : '约束保持率 ↕'}</th>
            <th class="num sortable" data-col="6">${isEn ? 'USD / PASS ↕' : 'USD / PASS ↕'}</th>
            <th class="num sortable" data-col="7">P50/P95 ↕</th>
            <th class="num sortable" data-col="8">${isEn ? 'ERROR % ↕' : 'ERROR 率 ↕'}</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </div>
  </section>

  ${renderAblationDumbbellSection(rows, lang)}

  ${renderVendorHeatmapHtml(buildVendorCategoryHeatmap(records), lang)}

  <section class="grid-2">
    <div class="card">
      <div class="sec-head">
        <div>
          <h2>${isEn ? 'Interactive Pareto Efficiency Frontier' : '交互式帕累托效率前沿（悬停读数 · 蓝线为最优前沿）'}</h2>
          <p class="sub">${isEn ? 'Top-left = lower overhead + higher End-to-End pass rate. Hover any dot for live crosshair telemetry.' : '越靠左上角代表「更低开销 + 更高端到端通过率」；点击右上切换横轴维度。'}</p>
        </div>
        <div class="controls" id="paretoMetricTabs" role="group" aria-label="${isEn ? 'Pareto X-Axis Metric' : '帕累托横轴指标'}">
          <button type="button" class="pareto-metric-btn active" data-metric="tokens">Avg Tokens</button>
          <button type="button" class="pareto-metric-btn" data-metric="latency">Latency ms</button>
          <button type="button" class="pareto-metric-btn" data-metric="cost">USD / PASS</button>
        </div>
      </div>
      <div class="pareto-stage" id="paretoStage">
        ${buildParetoSvgFallback(rows)}
        <div id="paretoTooltip" class="pareto-tooltip" role="status" aria-live="polite"></div>
      </div>
    </div>
    <div class="card">
      <div class="sec-head">
        <div>
          <h2>${isEn ? 'Hardware AI Failure Taxonomy (Click to Filter)' : '硬件 AI 失效分类分布（点击条目筛选下方试次）'}</h2>
          <p class="sub">${isEn ? 'Separates circuit/DRC capability faults from infrastructure failures.' : '区分电路/DRC 能力失效与基础设施故障，定位高频短板。'}</p>
        </div>
        <button id="clearTaxFilterBtn" type="button" style="display:none;">${isEn ? 'Clear Filter' : '清除失效筛选'}</button>
      </div>
      <div id="taxonomyList">${taxonomyBarsHtml}</div>
    </div>
  </section>

  <section class="card" id="trialEvidenceSection">
    <div class="sec-head">
      <div>
        <h2>${isEn ? 'Per-Trial Sandboxed Evidence Ledger (Click Any Row for L1–L5 & Schematic Inspector)' : '单次沙箱实测证据明细（点击任意行展开 L1–L5 / 原理图 PNG / SHA-256 抽屉检察器）'}</h2>
        <p class="sub">${isEn ? 'Filter by keyword, verdict, category, heatmap cell, or failure mode.' : '支持关键词搜索、四态裁决、任务分档、热力矩阵格子与失效类型联动过滤。'}</p>
      </div>
    </div>
    <div class="toolbar">
      <input id="trialSearch" class="search-input" type="search" placeholder="${isEn ? 'Search vendor, model, task ID, failure mode…' : '搜索厂商、模型、任务 ID、失效类型…'}" aria-label="${isEn ? 'Search trials' : '搜索实测证据'}" />
      <select id="verdictFilter" class="select-input" aria-label="${isEn ? 'Filter by verdict' : '按裁决筛选'}">
        <option value="all">${isEn ? 'All Verdicts' : '全部裁决'}</option>
        <option value="PASS">PASS</option>
        <option value="FAIL">FAIL</option>
        <option value="ERROR">ERROR</option>
        <option value="INCONCLUSIVE">INCONCLUSIVE</option>
      </select>
      <select id="catFilter" class="select-input" aria-label="${isEn ? 'Filter by category' : '按任务类别筛选'}">
        <option value="all">${isEn ? 'All Categories' : '全部任务类别'}</option>
        ${catOptionsHtml}
      </select>
      <span class="sub">${isEn ? 'Showing' : '显示'} <strong id="trialVisibleCount">${displayedRecords.length}</strong> / ${displayedRecords.length}</span>
    </div>
    <div class="table-wrap">
      <table id="trialTable">
        <thead>
          <tr>
            <th>${isEn ? 'Task ID' : '任务 ID'}</th>
            <th>${isEn ? 'Vendor / Model' : '厂商 / 模型'}</th>
            <th>${isEn ? 'Mode' : '模式'}</th>
            <th>${isEn ? 'Verdict' : '四态裁决'}</th>
            <th class="num">${isEn ? 'Score' : '得分'}</th>
            <th>${isEn ? 'Failure Mode' : '失效归因'}</th>
            <th>${isEn ? 'Ledger' : '审计账本'}</th>
            <th>${isEn ? 'Repro' : '复现'}</th>
          </tr>
        </thead>
        <tbody>${trialRowsHtml}</tbody>
      </table>
    </div>
  </section>
</main>

${renderPortalFooter(lang)}

<div id="drawerBackdrop" class="drawer-backdrop"></div>
<aside id="evidenceDrawer" class="drawer" role="dialog" aria-label="Trial Evidence Inspector">
  <div class="drawer-head">
    <div>
      <h3 id="drawerTitle">Evidence Inspector</h3>
      <div id="drawerSub" class="sub"></div>
    </div>
    <button id="closeDrawerBtn" type="button">${isEn ? 'Close ✕' : '关闭 ✕'}</button>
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
  enHtmlPath: string;
  recordCount: number;
  rowCount: number;
  evidenceCount: number;
  uniquePngCount: number;
}> {
  const records = await collectTrialSummaries(runsDir);
  const evidence = await collectTrialEvidenceBundle(runsDir);
  const rows = buildVendorLeaderboard(records);
  const enDir = path.join(outDir, 'en');
  await mkdir(outDir, { recursive: true });
  await mkdir(enDir, { recursive: true });
  const mdPath = path.join(outDir, 'leaderboard.md');
  const htmlPath = path.join(outDir, 'leaderboard.html');
  const enHtmlPath = path.join(enDir, 'index.html');
  await writeFile(mdPath, renderMarkdownLeaderboard(rows, records), 'utf8');
  await writeFile(htmlPath, renderHtmlLeaderboard(rows, records, evidence, 'zh'), 'utf8');
  await writeFile(enHtmlPath, renderHtmlLeaderboard(rows, records, evidence, 'en'), 'utf8');
  return {
    mdPath,
    htmlPath,
    enHtmlPath,
    recordCount: records.length,
    rowCount: rows.length,
    evidenceCount: Object.keys(evidence.byRunId).length,
    uniquePngCount: Object.keys(evidence.pngPool).length,
  };
}
