import type { AuditHealthSummary } from '../core/audit-health.js';
import type { BomDeratingResult } from '../core/bom-derating.js';
import type { DeratingProfile, FabSignOffGateResult } from '../core/fab-verify.js';
import type { BoardViolationMarker, GerberScene } from '../core/gerber-primitives.js';
import type { LcscTruthResult } from '../core/lcsc-truth.js';
import type { PcbStackupSummary } from '../core/pcb-stackup.js';
import type { PowerTreeNode } from '../core/power-tree.js';
import type { TracespaceStackupResult } from '../core/tracespace-render.js';
import type { JudgeReport } from '../core/types.js';
import type { AnalogRcSimResult } from '../judge/powertree-sim.js';
import type { LedgerVerification } from '../ledger/hash-ledger.js';
import { renderGerberStackupWidget, renderGerberViewerWidget } from './gerber-viewer.js';

export interface CertificatePowerTreeInput {
  nodes: PowerTreeNode[];
  asciiTree: string;
  rcSimResults: AnalogRcSimResult[];
  discoveredStagesCount?: number;
  engine?: string;
  ngspiceVersion?: string;
  passed?: boolean;
  warnings?: string[];
}

export interface CertificateFabSignOffInput {
  profile: DeratingProfile;
  passed: boolean;
  jlcFreeProtoEligible: boolean;
  slotHoleCount: number;
  dnpDesignators: string[];
  dnpLeakedInPnp: string[];
  nonOrthogonalRotations?: FabSignOffGateResult['nonOrthogonalRotations'];
  polarizedRotationDrifts?: FabSignOffGateResult['polarizedRotationDrifts'];
  findings: FabSignOffGateResult['findings'];
  humanSignOffItems: FabSignOffGateResult['humanSignOffItems'];
  checklist: FabSignOffGateResult['checklist'];
  summary: string;
}

function esc(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface AuditCertificateInput {
  projectName: string;
  sourceProjectPath: string;
  report: JudgeReport;
  health: AuditHealthSummary | null;
  ledger: LedgerVerification;
  schematicPngBase64?: string;
  derating?: BomDeratingResult | null;
  lcscTruth?: LcscTruthResult | null;
  waveformSvg?: string;
  simEngine?: string;
  powerTree?: CertificatePowerTreeInput | null;
  fabSignOff?: CertificateFabSignOffInput | null;
  gerberScene?: GerberScene | null;
  gerberStackup?: TracespaceStackupResult | null;
  pcbStackup?: PcbStackupSummary | null;
  boardMarkers?: BoardViolationMarker[];
  reproCommand: string;
}

/**
 * Renders a self-contained Claude.app Editorial HTML hardware audit certificate
 * (zero external assets, offline shareable, light/dark toggle, embedded schematic PNG & SHA-256 fingerprint).
 */
export function renderAuditCertificateHtml(input: AuditCertificateInput): string {
  const {
    projectName,
    sourceProjectPath,
    report,
    health,
    ledger,
    schematicPngBase64,
    derating,
    lcscTruth,
    waveformSvg,
    simEngine,
    powerTree,
    fabSignOff,
    gerberScene,
    gerberStackup,
    pcbStackup,
    boardMarkers,
    reproCommand,
  } = input;
  const verdictCls =
    report.verdict === 'PASS'
      ? 'badge-pass'
      : report.verdict === 'FAIL'
        ? 'badge-fail'
        : 'badge-warn';

  const layerCards = report.layers
    .map((l) => {
      const cls =
        l.verdict === 'PASS' ? 'badge-pass' : l.verdict === 'FAIL' ? 'badge-fail' : 'badge-warn';
      const findingsHtml =
        l.findings.length === 0
          ? '<div class="sub">0 findings.</div>'
          : `<ul class="finding-list">${l.findings
              .slice(0, 15)
              .map(
                (f) =>
                  `<li><span class="chip">${esc(f.severity.toUpperCase())}</span> <code>${esc(f.code)}</code> — ${esc(f.message)}${f.location ? ` <span class="sub">(${esc(f.location)})</span>` : ''}</li>`,
              )
              .join('')}</ul>`;
      return `<div class="card">
        <div class="card-head">
          <strong>${esc(l.layer)}</strong>
          <span class="badge ${cls}">${esc(l.verdict)}</span>
        </div>
        <p>${esc(l.summary)}</p>
        ${findingsHtml}
      </div>`;
    })
    .join('\n');

  const bomRowsHtml = health
    ? health.components
        .map(
          (c) => `<tr>
            <td><strong>${esc(c.designator)}</strong></td>
            <td>${esc(c.value)}</td>
            <td><code>${esc(c.manufacturerPart)}</code></td>
            <td><code>${esc(c.supplierPart)}</code></td>
            <td class="sub">${esc(c.footprint)}</td>
            <td class="sub">${esc(c.nets.join(', ') || '—')}</td>
          </tr>`,
        )
        .join('\n')
    : '<tr><td colspan="6" class="sub">Netlist unavailable (L1 or session failure).</td></tr>';

  const danglingHtml =
    health && health.danglingNets.length > 0
      ? `<ul class="finding-list">${health.danglingNets
          .map((d) => `<li><code>${esc(d.net)}</code> → single pin <code>${esc(d.connectedPin)}</code></li>`)
          .join('')}</ul>`
      : '<p class="sub">0 dangling single-pin nets detected.</p>';

  const pngSection = schematicPngBase64
    ? `<section class="panel">
        <h2>Schematic Visual Snapshot (L5)</h2>
        <div class="img-wrap">
          <img src="data:image/png;base64,${schematicPngBase64}" alt="Schematic snapshot of ${esc(projectName)}" />
        </div>
      </section>`
    : '';

  const stackupHtml =
    pcbStackup && pcbStackup.layers.length > 0
      ? `<div style="margin:0 0 14px;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2);">
          <div style="font-size:13px;font-weight:600;margin-bottom:8px;">Physical PCB Layer Stackup (${pcbStackup.copperLayerCount}-Layer · Total ${pcbStackup.totalThicknessMm}mm · Outer H=${pcbStackup.outerDielectricHeightMm}mm, Er=${pcbStackup.outerDielectricEr}, Cu=${pcbStackup.outerCopperThicknessMm}mm · <code>${esc(pcbStackup.source)}</code>)</div>
          <table><thead><tr><th>Layer</th><th>Kind</th><th>Material</th><th>Thickness</th><th>Er</th></tr></thead>
          <tbody>${pcbStackup.layers
            .filter((l) => l.kind === 'copper' || l.kind === 'dielectric')
            .map(
              (l) =>
                `<tr><td><strong>${esc(l.layerName)}</strong> <span class="sub">(L${l.layerId})</span></td><td class="sub">${esc(l.kind)}</td><td class="sub">${esc(l.material)}</td><td>${l.thicknessMm} mm</td><td>${l.permittivity > 0 ? l.permittivity : '—'}</td></tr>`,
            )
            .join('')}</tbody></table>
        </div>`
      : '';

  const gerberSection = gerberScene
    ? `<section class="panel">
        <h2>Industrial PCB Stackup (@tracespace/core) &amp; Interactive Layer Inspector</h2>
        <div class="sub" style="margin-bottom:10px;">Photorealistic Top/Bottom PCB stackup rendered via <code>@tracespace/core</code> (RS-274X + Excellon) paired with interactive 7-layer zoom/pan inspection and violation coordinate jump.</div>
        ${stackupHtml}
        ${gerberStackup ? renderGerberStackupWidget(gerberStackup) : ''}
        ${renderGerberViewerWidget({ widgetId: 'cert_gb', title: projectName, scene: gerberScene, markers: boardMarkers ?? [] })}
      </section>`
    : '';

  const simWaveformSection = waveformSvg
    ? `<section class="panel">
        <h2>SPICE Transient &amp; AC Bode Simulation (${esc(simEngine ?? 'ngspice')})</h2>
        <div class="sub" style="margin-bottom:12px;">Real time-domain step response (.tran) and frequency-domain Bode transfer (.ac) computed deterministically from extracted .enet passives.</div>
        <div style="display:flex;justify-content:center;">${waveformSvg}</div>
      </section>`
    : '';

  const powerTreeSection =
    powerTree && (powerTree.nodes.length > 0 || powerTree.rcSimResults.length > 0)
      ? `<section class="panel">
          <h2>Auto Power Tree &amp; Analog RC SPICE Verification (${esc(powerTree.engine ?? 'ngspice')})</h2>
          <pre><code>${esc(powerTree.asciiTree)}</code></pre>
          ${
            powerTree.nodes.length > 0
              ? `<h3 style="margin:14px 0 6px;font-size:15px;">Detected Regulators &amp; Thermal Estimation (${powerTree.nodes.length})</h3>
                 <table><thead><tr><th>Ref</th><th>Part</th><th>Topology</th><th>Rail Flow</th><th>Vout</th><th>P_diss</th><th>Est. Tj</th><th>Status</th></tr></thead>
                 <tbody>${powerTree.nodes
                   .map(
                     (n) =>
                       `<tr><td><strong>${esc(n.designator)}</strong></td><td>${esc(n.partName)}</td><td><code>${esc(n.topology)}</code></td><td class="sub">${esc(n.inputRail || '?')} &rarr; ${esc(n.outputRail || '?')}</td><td>${n.effectiveOutputVoltageV !== null ? `${n.effectiveOutputVoltageV.toFixed(2)}V` : '—'}</td><td>${n.powerDissW !== null ? `${n.powerDissW}W` : '—'}</td><td>${n.estimatedTjC !== null ? `${n.estimatedTjC}&deg;C` : '—'}</td><td><span class="badge ${n.warnings.length > 0 ? 'badge-warn' : 'badge-pass'}">${n.warnings.length > 0 ? 'WARN' : 'OK'}</span></td></tr>`,
                   )
                   .join('')}</tbody></table>`
              : ''
          }
          ${
            powerTree.rcSimResults.length > 0
              ? `<h3 style="margin:14px 0 6px;font-size:15px;">Auto-Discovered Analog RC Stages (${powerTree.rcSimResults.length} simulated)</h3>
                 <table><thead><tr><th>Stage</th><th>Kind</th><th>Components</th><th>Calc fc</th><th>Sim fc</th><th>Error</th><th>Engine</th><th>Status</th></tr></thead>
                 <tbody>${powerTree.rcSimResults
                   .map(
                     (r) =>
                       `<tr><td><code>${esc(r.stage.id)}</code></td><td class="sub">${esc(r.stage.kind)}</td><td>${esc(r.stage.resistorDesignator)} / ${esc(r.stage.capacitorDesignator)}</td><td>${r.calculatedCutoffHz} Hz</td><td>${r.simulatedCutoffHz} Hz</td><td>${r.errorPct}%</td><td><code>${esc(r.engine)}</code></td><td><span class="badge ${r.passed ? 'badge-pass' : 'badge-fail'}">${r.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
                   )
                   .join('')}</tbody></table>`
              : ''
          }
        </section>`
      : '';

  const fabSignOffSection = fabSignOff
    ? `<section class="panel">
        <h2>Zero-Failure Fabrication &amp; Explicit Human Sign-Off Gate (${esc(fabSignOff.profile)})</h2>
        <p class="sub">${esc(fabSignOff.summary)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">Fab Gate</div><div class="val">${fabSignOff.passed ? 'PASS' : 'FAIL'}</div></div>
          <div class="kpi"><div class="lbl">Derating Profile</div><div class="val">${esc(fabSignOff.profile)}</div></div>
          <div class="kpi"><div class="lbl">JLCPCB Free-Proto</div><div class="val">${fabSignOff.jlcFreeProtoEligible ? 'ELIGIBLE' : 'CHECK'}</div></div>
          <div class="kpi"><div class="lbl">DNP Leaked / G85 Slots</div><div class="val">${fabSignOff.dnpLeakedInPnp.length} / ${fabSignOff.slotHoleCount}</div></div>
          <div class="kpi"><div class="lbl">Human Sign-Off Items</div><div class="val">${fabSignOff.humanSignOffItems.length}</div></div>
        </div>
        <h3 style="margin:10px 0 6px;font-size:15px;">Fabrication Checklist</h3>
        <table><thead><tr><th>Check Item</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>${fabSignOff.checklist
          .map(
            (c) =>
              `<tr><td><strong>${esc(c.item)}</strong></td><td><span class="badge ${c.status === 'PASS' ? 'badge-pass' : c.status === 'FAIL' ? 'badge-fail' : 'badge-warn'}">${esc(c.status)}</span></td><td class="sub">${esc(c.detail)}</td></tr>`,
          )
          .join('')}</tbody></table>
        ${
          fabSignOff.humanSignOffItems.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:15px;">Explicit Human Engineer Sign-Off Required</h3>
               <table><thead><tr><th>ID</th><th>Category</th><th>Designators</th><th>Reason &amp; Required Action</th></tr></thead>
               <tbody>${fabSignOff.humanSignOffItems
                 .map(
                   (h) =>
                     `<tr><td><code>${esc(h.id)}</code></td><td class="sub">${esc(h.category)}</td><td><code>${esc(h.designators.join(', ') || 'board')}</code></td><td>${esc(h.reason)}<br/><span class="sub"><strong>Action:</strong> ${esc(h.requiredAction)}</span></td></tr>`,
                 )
                 .join('')}</tbody></table>`
            : ''
        }
      </section>`
    : '';

  const deratingSection = derating
    ? `<section class="panel">
        <h2>BOM Electrical Derating &amp; JLCPCB SMT Feeder Cost Audit</h2>
        <p class="sub">${esc(derating.summary)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">Basic SMD Parts</div><div class="val">${derating.smtCost.basicSmtUniqueParts}</div></div>
          <div class="kpi"><div class="lbl">Extended SMD Parts</div><div class="val">${derating.smtCost.extendedSmtUniqueParts}</div></div>
          <div class="kpi"><div class="lbl">Through-Hole Parts</div><div class="val">${derating.smtCost.throughHoleUniqueParts}</div></div>
          <div class="kpi"><div class="lbl">Est. Extended Fee</div><div class="val">$${derating.smtCost.estimatedExtendedFeederFeeUsd} (¥${derating.smtCost.estimatedExtendedFeederFeeCny})</div></div>
        </div>
        ${
          derating.capacitorChecks.length > 0
            ? `<h3 style="margin:10px 0 6px;font-size:15px;">Capacitor Voltage Derating (V_rated / V_applied &ge; 1.5&times;)</h3>
               <table><thead><tr><th>Ref</th><th>Nets</th><th>Applied</th><th>Rated</th><th>Ratio</th><th>Status</th></tr></thead>
               <tbody>${derating.capacitorChecks
                 .map(
                   (c) =>
                     `<tr><td><strong>${esc(c.designator)}</strong></td><td class="sub">${esc(c.netA)} / ${esc(c.netB)}</td><td>${c.appliedV}V</td><td>${c.ratedV}V</td><td>${c.ratio}&times;</td><td><span class="badge ${c.passed ? 'badge-pass' : 'badge-fail'}">${c.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
                 )
                 .join('')}</tbody></table>`
            : ''
        }
        ${
          derating.smtCost.extendedSmtDesignators.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:15px;">Extended SMD Parts &amp; Cost-Down Hints</h3>
               <ul class="finding-list">${derating.smtCost.extendedSmtDesignators
                 .map(
                   (e) =>
                     `<li><strong>${esc(e.designator)}</strong> (<code>${esc(e.supplierPart)}</code> · ${esc(e.footprint)})${e.hint ? ` — <span class="sub">${esc(e.hint)}</span>` : ''}</li>`,
                 )
                 .join('')}</ul>`
            : ''
        }
        ${
          lcscTruth && lcscTruth.rows.some((r) => r.status !== 'UNCHECKED')
            ? `<h3 style="margin:16px 0 6px;font-size:15px;">LCSC / JLCPCB Live Catalog Truth (${lcscTruth.verifiedCount} verified · Est. BOM $${lcscTruth.estimatedUnitBomUsd}/board)</h3>
               <p class="sub" style="margin:0 0 8px;">${esc(lcscTruth.summary)}</p>
               <table><thead><tr><th>Ref</th><th>LCSC</th><th>Footprint</th><th>Catalog Pkg</th><th>Tier</th><th>Stock</th><th>Unit USD</th><th>Status</th></tr></thead>
               <tbody>${lcscTruth.rows
                 .filter((r) => r.status !== 'UNCHECKED')
                 .map(
                   (r) =>
                     `<tr><td><strong>${esc(r.designator)}</strong></td><td><code>${esc(r.lcscCode)}</code></td><td class="sub">${esc(r.footprint)}</td><td class="sub">${esc(r.catalogPackage ?? '—')}</td><td>${r.isBasic === true ? '<span class="chip">Basic</span>' : r.isBasic === false ? '<span class="chip">Extended</span>' : '—'}</td><td>${r.stock !== undefined ? r.stock.toLocaleString() : '—'}</td><td>${r.unitPriceUsd !== null && r.unitPriceUsd !== undefined ? `$${r.unitPriceUsd}` : '—'}</td><td><span class="badge ${r.status === 'VERIFIED' ? 'badge-pass' : 'badge-fail'}">${esc(r.status)}</span></td></tr>`,
                 )
                 .join('')}</tbody></table>`
            : ''
        }
      </section>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>EDA-Bench Audit Certificate · ${esc(projectName)}</title>
<style>
  :root {
    --bg:#FAF9F5; --surface:#FFFFFF; --surface-2:#F4F2EA;
    --ink:#262624; --ink-2:#5E5D59; --ink-3:#8A8882;
    --accent:#D97757; --line:#E5E2D9;
    --pass-bg:#E7F5EC; --pass-fg:#1B6B3A;
    --fail-bg:#FCECEB; --fail-fg:#B42318;
    --warn-bg:#FEF5E7; --warn-fg:#9A5B13;
  }
  [data-theme="dark"] {
    --bg:#1E1E1C; --surface:#262624; --surface-2:#2E2E2B;
    --ink:#F3F1EA; --ink-2:#BDBBB4; --ink-3:#8F8D86;
    --accent:#E08567; --line:#3A3A36;
    --pass-bg:#193425; --pass-fg:#7CE0A3;
    --fail-bg:#3B1D1B; --fail-fg:#F79B94;
    --warn-bg:#3B2C16; --warn-fg:#F5C272;
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  .wrap { max-width:1100px; margin:0 auto; padding:32px 20px 64px; }
  header { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; border-bottom:1px solid var(--line); padding-bottom:20px; margin-bottom:24px; }
  h1 { margin:0 0 6px; font-family:Georgia,"Times New Roman",serif; font-size:28px; font-weight:600; letter-spacing:-0.01em; }
  h2 { margin:0 0 14px; font-family:Georgia,"Times New Roman",serif; font-size:20px; font-weight:600; }
  .sub { color:var(--ink-2); font-size:13px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:12px; margin-bottom:24px; }
  .kpi { background:var(--surface); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
  .kpi .lbl { font-size:12px; color:var(--ink-3); text-transform:uppercase; letter-spacing:0.04em; }
  .kpi .val { font-size:22px; font-weight:700; margin-top:4px; }
  .panel { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:20px; margin-bottom:20px; }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:14px; }
  .card { background:var(--surface-2); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
  .card-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
  .badge { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:700; }
  .badge-pass { background:var(--pass-bg); color:var(--pass-fg); }
  .badge-fail { background:var(--fail-bg); color:var(--fail-fg); }
  .badge-warn { background:var(--warn-bg); color:var(--warn-fg); }
  .chip { display:inline-block; padding:1px 7px; border-radius:6px; background:var(--line); font-size:11px; font-weight:600; }
  .finding-list { margin:8px 0 0; padding-left:18px; font-size:13px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--ink-2); font-weight:600; background:var(--surface-2); }
  code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
  pre { background:var(--surface-2); border:1px solid var(--line); border-radius:8px; padding:12px; overflow-x:auto; margin:8px 0 0; }
  .img-wrap { background:#fff; border:1px solid var(--line); border-radius:8px; padding:12px; text-align:center; }
  .img-wrap img { max-width:100%; height:auto; display:block; margin:0 auto; }
  .btn { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:8px; padding:7px 12px; cursor:pointer; font-size:13px; }
  .btn:hover { border-color:var(--accent); color:var(--accent); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="sub">#嘉立创EDA AI生态热身赛 · EDA-Bench Deterministic Audit Certificate</div>
      <h1>${esc(projectName)}</h1>
      <div class="sub">Source: <code>${esc(sourceProjectPath)}</code> · CLI <code>${esc(report.cliVersion)}</code> · ${esc(report.timestamp)}</div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;">
      <span class="badge ${verdictCls}" style="font-size:14px;padding:6px 14px;">${esc(report.verdict)} · ${report.score}/100</span>
      <button class="btn" id="themeBtn" type="button">Theme</button>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="lbl">Verdict &amp; Score</div><div class="val">${esc(report.verdict)} (${report.score})</div></div>
    <div class="kpi"><div class="lbl">Components / Nets</div><div class="val">${health ? `${health.componentCount} / ${health.netCount}` : '—'}</div></div>
    <div class="kpi"><div class="lbl">Dangling Nets</div><div class="val">${health ? health.danglingNets.length : '—'}</div></div>
    <div class="kpi"><div class="lbl">Missing LCSC Parts</div><div class="val">${health ? health.missingLcscDesignators.length : '—'}</div></div>
    <div class="kpi"><div class="lbl">Audit Duration</div><div class="val">${(report.totalDurationMs / 1000).toFixed(2)} s</div></div>
    <div class="kpi"><div class="lbl">SHA-256 Ledger</div><div class="val">${ledger.ok ? 'VERIFIED' : 'BROKEN'}</div></div>
  </section>

  <section class="panel">
    <h2>Five-Layer Deterministic Judge (L1–L5)</h2>
    <div class="grid-2">${layerCards}</div>
  </section>

  ${pngSection}

  ${gerberSection}

  ${simWaveformSection}

  ${powerTreeSection}

  ${fabSignOffSection}

  ${deratingSection}

  <section class="panel">
    <h2>Structural &amp; BOM Health Summary</h2>
    <p class="sub">
      Power rails detected: <code>${esc(health?.powerNets.join(', ') || 'none')}</code> ·
      Unconnected pins: <strong>${health?.unconnectedPinCount ?? 0}</strong> ·
      Missing R/C/L values: <code>${esc(health?.missingPassiveValueDesignators.join(', ') || 'none')}</code> ·
      Missing LCSC codes: <code>${esc(health?.missingLcscDesignators.join(', ') || 'none')}</code>
    </p>
    <h3 style="margin:14px 0 6px;font-size:15px;">Single-Pin Dangling Nets</h3>
    ${danglingHtml}
    <h3 style="margin:16px 0 8px;font-size:15px;">Bill of Materials &amp; Connectivity (${health?.componentCount ?? 0} parts)</h3>
    <div style="overflow-x:auto;">
      <table>
        <thead><tr><th>Designator</th><th>Value</th><th>Manufacturer Part</th><th>LCSC Part</th><th>Footprint</th><th>Nets</th></tr></thead>
        <tbody>${bomRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <h2>Tamper-Evident SHA-256 Audit Provenance</h2>
    <div class="sub">Run ID: <code>${esc(report.runId)}</code> · Events: <strong>${ledger.eventCount}</strong> · Chain Verified: <strong>${ledger.ok}</strong></div>
    <div class="sub" style="margin-top:4px;">Ledger Root Hash: <code>${esc(ledger.headHash)}</code></div>
    <pre><code>${esc(reproCommand)}</code></pre>
  </section>
</div>
<script>
  document.getElementById('themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
  });
</script>
</body>
</html>
`;
}
