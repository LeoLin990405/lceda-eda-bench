import type { GerberDiffSummary, GerberScene } from '../core/gerber-primitives.js';
import type { HardwareDiffReport } from '../core/hardware-diff.js';
import { renderGerberDiffViewerWidget } from './gerber-viewer.js';

function esc(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface DiffReportRenderMeta {
  baseSourcePath: string;
  headSourcePath: string;
  baseLedgerHash: string;
  headLedgerHash: string;
  baseLedgerVerified: boolean;
  headLedgerVerified: boolean;
  basePngBase64?: string;
  headPngBase64?: string;
  baseGerberScene?: GerberScene | null;
  headGerberScene?: GerberScene | null;
  gerberDiffSummary?: GerberDiffSummary | null;
  reproCommand: string;
}

export function renderHardwareDiffMarkdown(
  diff: HardwareDiffReport,
  meta?: Partial<DiffReportRenderMeta>,
): string {
  const icon =
    diff.gateVerdict === 'IMPROVED'
      ? '🟢'
      : diff.gateVerdict === 'PASS_UNCHANGED'
        ? '✅'
        : diff.gateVerdict === 'REGRESSION'
          ? '🔴'
          : '🟠';

  const lines: string[] = [
    `# ${icon} EDA-Bench Hardware PR Diff Gate: \`${diff.gateVerdict}\``,
    '',
    `- **Base**: \`${diff.baseLabel}\` (\`${diff.baseVerdict}\`, score **${diff.baseScore}/100**)`,
    `- **Head**: \`${diff.headLabel}\` (\`${diff.headVerdict}\`, score **${diff.headScore}/100**, delta \`${diff.scoreDelta >= 0 ? '+' : ''}${diff.scoreDelta}\`)`,
    `- **Gate Summary**: ${diff.gateReasons.join(' ')}`,
  ];
  if (meta?.baseLedgerHash && meta?.headLedgerHash) {
    lines.push(
      `- **SHA-256 Ledgers**: base=\`${meta.baseLedgerHash.slice(0, 16)}…\` (${meta.baseLedgerVerified ? 'VERIFIED' : 'INVALID'}) · head=\`${meta.headLedgerHash.slice(0, 16)}…\` (${meta.headLedgerVerified ? 'VERIFIED' : 'INVALID'})`,
    );
  }
  lines.push('', '## L1–L5 Layer Transitions', '', '| Layer | Base | Head | Transition |', '|---|---|---|---|');
  for (const l of diff.layerDiffs) {
    lines.push(`| \`${l.layer}\` | ${l.baseVerdict} | ${l.headVerdict} | **${l.transition}** |`);
  }

  if (diff.pcbDelta.enabled) {
    const p = diff.pcbDelta;
    lines.push(
      '',
      '## PCB & Manufacturing Gate Delta',
      '',
      '| Metric | Base | Head | Delta |',
      '|---|---:|---:|---:|',
      `| PCB DRC Errors | ${p.basePcbDrcErrors} | ${p.headPcbDrcErrors} | ${p.pcbDrcDelta >= 0 ? `+${p.pcbDrcDelta}` : p.pcbDrcDelta} |`,
      `| Unrouted Ratlines | ${p.baseRatlines} | ${p.headRatlines} | ${p.ratlineDelta >= 0 ? `+${p.ratlineDelta}` : p.ratlineDelta} |`,
      `| Missing PCB Footprints | ${p.baseMissingFootprints} | ${p.headMissingFootprints} | ${p.missingFootprintDelta >= 0 ? `+${p.missingFootprintDelta}` : p.missingFootprintDelta} |`,
      `| Gerber Zip Bytes | ${p.baseGerberBytes} | ${p.headGerberBytes} | ${p.headGerberBytes - p.baseGerberBytes} |`,
      `| Pick&Place CSV Bytes | ${p.basePnpBytes} | ${p.headPnpBytes} | ${p.headPnpBytes - p.basePnpBytes} |`,
    );
  }

  lines.push('', `## 🔴 New Findings / Regressions (${diff.newFindings.length})`, '');
  if (diff.newFindings.length === 0) {
    lines.push('None.');
  } else {
    for (const f of diff.newFindings) {
      lines.push(`- **[${f.layer} · ${f.severity.toUpperCase()}]** \`${f.code}\`: ${f.message}${f.location ? ` (${f.location})` : ''}`);
    }
  }

  lines.push('', `## 🟢 Resolved Findings (${diff.resolvedFindings.length})`, '');
  if (diff.resolvedFindings.length === 0) {
    lines.push('None.');
  } else {
    for (const f of diff.resolvedFindings) {
      lines.push(`- **[${f.layer} · ${f.severity.toUpperCase()}]** \`${f.code}\`: ${f.message}${f.location ? ` (${f.location})` : ''}`);
    }
  }

  if (diff.immutableViolations.length > 0) {
    lines.push('', `## ⛔ Immutable Guardrail Drift (${diff.immutableViolations.length})`, '');
    for (const v of diff.immutableViolations) {
      lines.push(`- **${v.designator}** (\`${v.reason}\`): ${v.detail}`);
    }
  }

  lines.push(
    '',
    '## Semantic BOM & Netlist Diff',
    '',
    `- **Components**: +${diff.addedComponents.length} added · -${diff.removedComponents.length} removed · ~${diff.modifiedComponents.length} modified`,
    `- **Nets**: +${diff.addedNets.length} added · -${diff.removedNets.length} removed · ~${diff.modifiedNets.length} pin-topology modified`,
  );

  for (const m of diff.modifiedComponents) {
    lines.push(`  - \`${m.designator}\`: ${m.changes.map((c) => `${c.field} (\`${c.before}\` → \`${c.after}\`)`).join(', ')}`);
  }
  for (const n of diff.modifiedNets) {
    const parts: string[] = [];
    if (n.addedPins.length) parts.push(`+${n.addedPins.join(', ')}`);
    if (n.removedPins.length) parts.push(`-${n.removedPins.join(', ')}`);
    lines.push(`  - Net \`${n.net}\`: ${parts.join(' / ')}`);
  }

  if (meta?.reproCommand) {
    lines.push('', '## Reproducible Command', '', '```bash', meta.reproCommand, '```');
  }
  return `${lines.join('\n')}\n`;
}

export function renderHardwareDiffHtml(
  diff: HardwareDiffReport,
  meta: DiffReportRenderMeta,
): string {
  const badgeCls =
    diff.gateVerdict === 'IMPROVED' || diff.gateVerdict === 'PASS_UNCHANGED'
      ? 'badge-pass'
      : diff.gateVerdict === 'REGRESSION'
        ? 'badge-fail'
        : 'badge-warn';

  const layerRows = diff.layerDiffs
    .map((l) => {
      const tCls =
        l.transition === 'IMPROVED'
          ? 'badge-pass'
          : l.transition === 'REGRESSED'
            ? 'badge-fail'
            : l.transition === 'ERROR'
              ? 'badge-warn'
              : 'badge-neutral';
      return `<tr>
        <td><code>${esc(l.layer)}</code></td>
        <td>${esc(l.baseVerdict)}</td>
        <td>${esc(l.headVerdict)}</td>
        <td><span class="badge ${tCls}">${esc(l.transition)}</span></td>
      </tr>`;
    })
    .join('\n');

  const renderFindingsList = (items: HardwareDiffReport['newFindings'], emptyText: string) =>
    items.length === 0
      ? `<p class="sub">${esc(emptyText)}</p>`
      : `<ul class="finding-list">${items
          .map(
            (f) =>
              `<li><span class="chip">${esc(f.layer)}</span> <code>${esc(f.code)}</code> — ${esc(f.message)}${f.location ? ` <span class="sub">(${esc(f.location)})</span>` : ''}</li>`,
          )
          .join('')}</ul>`;

  const immutableBlock =
    diff.immutableViolations.length > 0
      ? `<section class="panel alert-panel">
          <h2>Immutable Guardrail Drift (${diff.immutableViolations.length})</h2>
          <ul class="finding-list">${diff.immutableViolations
            .map((v) => `<li><strong>${esc(v.designator)}</strong> <code>${esc(v.reason)}</code> — ${esc(v.detail)}</li>`)
            .join('')}</ul>
        </section>`
      : '';

  const compRows = [
    ...diff.addedComponents.map(
      (c) => `<tr><td><span class="badge badge-pass">+ ADDED</span></td><td><strong>${esc(c.designator)}</strong></td><td>${esc(c.value)} / <code>${esc(c.supplierPart)}</code> / ${esc(c.footprint)}</td></tr>`,
    ),
    ...diff.removedComponents.map(
      (c) => `<tr><td><span class="badge badge-fail">- REMOVED</span></td><td><strong>${esc(c.designator)}</strong></td><td>${esc(c.value)} / <code>${esc(c.supplierPart)}</code> / ${esc(c.footprint)}</td></tr>`,
    ),
    ...diff.modifiedComponents.map(
      (m) => `<tr><td><span class="badge badge-warn">~ MODIFIED</span></td><td><strong>${esc(m.designator)}</strong></td><td>${m.changes.map((c) => `${esc(c.field)}: <code>${esc(c.before)}</code> → <code>${esc(c.after)}</code>`).join('; ')}</td></tr>`,
    ),
  ].join('\n');

  const netRows = [
    ...diff.addedNets.map((n) => `<tr><td><span class="badge badge-pass">+ NET</span></td><td><code>${esc(n)}</code></td><td>Added in head</td></tr>`),
    ...diff.removedNets.map((n) => `<tr><td><span class="badge badge-fail">- NET</span></td><td><code>${esc(n)}</code></td><td>Removed in head</td></tr>`),
    ...diff.modifiedNets.map(
      (n) => `<tr><td><span class="badge badge-warn">~ PINS</span></td><td><code>${esc(n.net)}</code></td><td>${n.addedPins.length ? `<code>+${esc(n.addedPins.join(', '))}</code> ` : ''}${n.removedPins.length ? `<code>-${esc(n.removedPins.join(', '))}</code>` : ''}</td></tr>`,
    ),
  ].join('\n');

  const gerberDiffSection =
    meta.baseGerberScene && meta.headGerberScene && meta.gerberDiffSummary
      ? `<section class="panel">
          <h2>Interactive Visual Gerber Before/After Diff Overlay</h2>
          <div class="sub" style="margin-bottom:8px;">Overlay mode renders Base copper in red and Head copper in green; yellow vectors highlight moved SMD parts (&ge; 0.05mm).</div>
          ${renderGerberDiffViewerWidget({
            widgetId: 'diff_gb',
            baseLabel: diff.baseLabel,
            headLabel: diff.headLabel,
            baseScene: meta.baseGerberScene,
            headScene: meta.headGerberScene,
            diffSummary: meta.gerberDiffSummary,
          })}
        </section>`
      : '';

  const visualSection =
    meta.basePngBase64 || meta.headPngBase64
      ? `<section class="panel">
          <h2>Visual Side-by-Side Comparison (Base vs Head)</h2>
          <div class="compare-grid">
            <div><div class="sub">Base: ${esc(diff.baseLabel)}</div>${meta.basePngBase64 ? `<img src="data:image/png;base64,${meta.basePngBase64}" alt="Base schematic"/>` : '<p class="sub">No PNG</p>'}</div>
            <div><div class="sub">Head: ${esc(diff.headLabel)}</div>${meta.headPngBase64 ? `<img src="data:image/png;base64,${meta.headPngBase64}" alt="Head schematic"/>` : '<p class="sub">No PNG</p>'}</div>
          </div>
        </section>`
      : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench PR Diff Gate — ${esc(diff.baseLabel)} vs ${esc(diff.headLabel)}</title>
<style>
  :root {
    --bg: #F5F4EF; --surface: #FAF9F5; --text: #141413; --muted: #5E5D59;
    --border: #E2E0D8; --accent: #C96442; --pass: #1F7A4D; --fail: #B42318; --warn: #B54708;
    --font-serif: Georgia, "Noto Serif SC", serif;
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  }
  [data-theme="dark"] {
    --bg: #161615; --surface: #1F1F1D; --text: #EEEDE8; --muted: #A1A09A;
    --border: #30302D; --accent: #E07A57; --pass: #4ADE80; --fail: #F87171; --warn: #FBBF24;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font-sans); line-height: 1.55; }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 36px 24px 72px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 1px solid var(--border); padding-bottom: 20px; margin-bottom: 24px; }
  h1 { margin: 0 0 6px; font-family: var(--font-serif); font-size: 28px; font-weight: 600; }
  h2 { margin: 0 0 12px; font-family: var(--font-serif); font-size: 19px; font-weight: 600; }
  .sub { color: var(--muted); font-size: 13px; }
  .btn { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 999px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
  .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
  .badge-pass { background: color-mix(in srgb, var(--pass) 15%, transparent); color: var(--pass); }
  .badge-fail { background: color-mix(in srgb, var(--fail) 15%, transparent); color: var(--fail); }
  .badge-warn { background: color-mix(in srgb, var(--warn) 15%, transparent); color: var(--warn); }
  .badge-neutral { background: color-mix(in srgb, var(--muted) 14%, transparent); color: var(--muted); }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .kpi .k { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi .v { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 20px; margin-bottom: 18px; }
  .alert-panel { border-color: var(--fail); }
  .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 12px; }
  code { font-family: var(--font-mono); font-size: 12px; background: color-mix(in srgb, var(--muted) 12%, transparent); padding: 1px 5px; border-radius: 4px; }
  .finding-list { margin: 0; padding-left: 18px; font-size: 13px; }
  .finding-list li { margin-bottom: 6px; }
  .chip { display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--border); font-weight: 600; }
  .compare-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
  .compare-grid img { width: 100%; border: 1px solid var(--border); border-radius: 8px; margin-top: 6px; background: #fff; }
  pre { margin: 0; padding: 12px; border-radius: 8px; background: color-mix(in srgb, var(--muted) 10%, transparent); overflow-x: auto; font-family: var(--font-mono); font-size: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="sub">EDA-Bench Hardware PR Regression Diff Gate · #嘉立创EDA AI生态热身赛</div>
      <h1>${esc(diff.baseLabel)} → ${esc(diff.headLabel)} <span class="badge ${badgeCls}">${esc(diff.gateVerdict)}</span></h1>
      <div class="sub">${esc(diff.gateReasons.join(' '))}</div>
    </div>
    <button class="btn" onclick="document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? '' : 'dark'">Toggle Theme</button>
  </header>

  <div class="kpi-grid">
    <div class="kpi"><div class="k">Base → Head Score</div><div class="v">${diff.baseScore} → ${diff.headScore}</div><div class="sub">Delta: ${diff.scoreDelta >= 0 ? '+' : ''}${diff.scoreDelta}</div></div>
    <div class="kpi"><div class="k">New Regressions</div><div class="v">${diff.newFindings.length}</div><div class="sub">Resolved: ${diff.resolvedFindings.length}</div></div>
    <div class="kpi"><div class="k">BOM Semantic Diff</div><div class="v">+${diff.addedComponents.length} / -${diff.removedComponents.length} / ~${diff.modifiedComponents.length}</div><div class="sub">Immutable drift: ${diff.immutableViolations.length}</div></div>
    <div class="kpi"><div class="k">Netlist Diff</div><div class="v">+${diff.addedNets.length} / -${diff.removedNets.length} / ~${diff.modifiedNets.length}</div><div class="sub">Pin-level topology check</div></div>
  </div>

  ${immutableBlock}

  <section class="panel">
    <h2>L1–L5 Layer Transitions</h2>
    <table>
      <thead><tr><th>Layer</th><th>Base</th><th>Head</th><th>Transition</th></tr></thead>
      <tbody>${layerRows}</tbody>
    </table>
  </section>

  <div class="two-col">
    <section class="panel">
      <h2>New Findings / Regressions (${diff.newFindings.length})</h2>
      ${renderFindingsList(diff.newFindings, '0 new regressions introduced in head.')}
    </section>
    <section class="panel">
      <h2>Resolved Findings (${diff.resolvedFindings.length})</h2>
      ${renderFindingsList(diff.resolvedFindings, '0 findings resolved.')}
    </section>
  </div>

  <section class="panel">
    <h2>Component &amp; BOM Semantic Diff</h2>
    ${compRows ? `<table><thead><tr><th>Change</th><th>Designator</th><th>Details</th></tr></thead><tbody>${compRows}</tbody></table>` : '<p class="sub">0 component or BOM attribute changes.</p>'}
  </section>

  <section class="panel">
    <h2>Netlist Topology Diff</h2>
    ${netRows ? `<table><thead><tr><th>Change</th><th>Net</th><th>Pin Delta</th></tr></thead><tbody>${netRows}</tbody></table>` : '<p class="sub">0 netlist topology changes.</p>'}
  </section>

  ${gerberDiffSection}

  ${visualSection}

  <section class="panel">
    <h2>Dual SHA-256 Ledger &amp; Reproducibility</h2>
    <p class="sub">Base Ledger: <code>${esc(meta.baseLedgerHash)}</code> (${meta.baseLedgerVerified ? 'VERIFIED' : 'INVALID'}) · Head Ledger: <code>${esc(meta.headLedgerHash)}</code> (${meta.headLedgerVerified ? 'VERIFIED' : 'INVALID'})</p>
    <pre>${esc(meta.reproCommand)}</pre>
  </section>
</div>
</body>
</html>
`;
}
