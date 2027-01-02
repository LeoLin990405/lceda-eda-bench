import path from 'node:path';
import type { AuditHealthSummary } from '../core/audit-health.js';
import type { AutoBoardAuditResult } from '../core/auto-board-rules.js';
import type { BomDeratingResult } from '../core/bom-derating.js';
import type { BomOptimizationReport } from '../core/bom-optimizer.js';
import {
  renderExplainedDiagnosticHtml,
  translateLayerLabel,
  translateRawLogToZh,
} from '../core/error-explainer.js';
import type { DeratingProfile, FabSignOffGateResult } from '../core/fab-verify.js';
import type { DeterministicFixPlan } from '../core/fix-planner.js';
import type { BoardViolationMarker, GerberScene } from '../core/gerber-primitives.js';
import type { LcscTruthResult } from '../core/lcsc-truth.js';
import type { MechanicalFitResult } from '../core/mechanical-fit.js';
import type { PcbStackupSummary } from '../core/pcb-stackup.js';
import type { PostLayoutPowerDropResult } from '../core/post-layout-parasitics.js';
import type { PowerTreeNode } from '../core/power-tree.js';
import type { SignOffEvaluationResult } from '../core/signoff-ack.js';
import type { TracespaceStackupResult } from '../core/tracespace-render.js';
import type { JudgeReport, Verdict } from '../core/types.js';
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
  gateStatus?: 'PASS' | 'NEEDS_SIGN_OFF' | 'FAIL';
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

function isAbsoluteAnyPlatform(p: string): boolean {
  return path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

function sanitizeCertificateSourcePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !isAbsoluteAnyPlatform(trimmed)) return trimmed.replaceAll('\\', '/');
  if (path.isAbsolute(trimmed)) {
    const rel = path.relative(path.resolve(process.cwd()), path.resolve(trimmed));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  const base = path.posix.basename(trimmed.replaceAll('\\', '/'));
  return `<project-dir>/${base || 'project.eprj3'}`;
}

function sanitizeCertificateOutPath(raw: string, runId: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !isAbsoluteAnyPlatform(trimmed)) return trimmed.replaceAll('\\', '/');
  if (path.isAbsolute(trimmed)) {
    const rel = path.relative(path.resolve(process.cwd()), path.resolve(trimmed));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  const cleanRunId = (runId || 'run').replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleanRunId.startsWith('audit-') ? `runs/${cleanRunId}` : `runs/audit-${cleanRunId}`;
}

function sanitizeCertificateReproCommand(cmd: string, runId: string): string {
  return cmd
    .replace(/(--project\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/g, (_m, prefix: string, q1?: string, q2?: string, bare?: string) => {
      const val = q1 ?? q2 ?? bare ?? '';
      const clean = sanitizeCertificateSourcePath(val);
      return q1 !== undefined ? `${prefix}"${clean}"` : q2 !== undefined ? `${prefix}'${clean}'` : `${prefix}${clean}`;
    })
    .replace(/(--out\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/g, (_m, prefix: string, q1?: string, q2?: string, bare?: string) => {
      const val = q1 ?? q2 ?? bare ?? '';
      const clean = sanitizeCertificateOutPath(val, runId);
      return q1 !== undefined ? `${prefix}"${clean}"` : q2 !== undefined ? `${prefix}'${clean}'` : `${prefix}${clean}`;
    });
}

export interface AuditCertificateInput {
  projectName: string;
  sourceProjectPath: string;
  report: JudgeReport;
  finalVerdict?: Verdict;
  finalScore?: number;
  fabGateStatus?: 'PASS' | 'NEEDS_SIGN_OFF' | 'FAIL' | 'ERROR' | 'NOT_RUN';
  health: AuditHealthSummary | null;
  ledger: LedgerVerification;
  schematicPngBase64?: string;
  derating?: BomDeratingResult | null;
  lcscTruth?: LcscTruthResult | null;
  waveformSvg?: string;
  simEngine?: string;
  autoSimInfraError?: boolean;
  artifactWriteErrors?: string[];
  powerTree?: CertificatePowerTreeInput | null;
  fabSignOff?: CertificateFabSignOffInput | null;
  boardFingerprint?: string | null;
  signOffEvaluation?: SignOffEvaluationResult | null;
  autoBoardAudit?: AutoBoardAuditResult | null;
  bomOptimization?: BomOptimizationReport | null;
  mechanicalFit?: MechanicalFitResult | null;
  postLayoutParasitics?: PostLayoutPowerDropResult | null;
  fixPlan?: DeterministicFixPlan | null;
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
    autoSimInfraError,
    artifactWriteErrors,
    powerTree,
    fabSignOff,
    signOffEvaluation,
    autoBoardAudit,
    bomOptimization,
    mechanicalFit,
    postLayoutParasitics,
    fixPlan,
    gerberScene,
    gerberStackup,
    pcbStackup,
    boardMarkers,
    reproCommand,
  } = input;
  const safeSourceProjectPath = sanitizeCertificateSourcePath(sourceProjectPath);
  const safeReproCommand = sanitizeCertificateReproCommand(reproCommand, report.runId);
  const boardFingerprint =
    (typeof input.boardFingerprint === 'string' && input.boardFingerprint.trim()) ||
    (typeof signOffEvaluation?.boardFingerprint === 'string' && signOffEvaluation.boardFingerprint.trim()) ||
    null;
  const fabGateLabel =
    input.fabGateStatus ??
    (signOffEvaluation
      ? signOffEvaluation.effectiveGateStatus
      : fabSignOff
        ? fabSignOff.gateStatus ?? (fabSignOff.passed ? 'PASS' : fabSignOff.dnpLeakedInPnp.length > 0 || fabSignOff.findings.some((f) => f.severity === 'error') ? 'FAIL' : 'NEEDS_SIGN_OFF')
        : 'NOT_RUN');
  const displayVerdict: Verdict =
    input.finalVerdict ??
    (report.verdict === 'ERROR' || fabGateLabel === 'ERROR' || Boolean(artifactWriteErrors?.length)
      ? 'ERROR'
      : signOffEvaluation
        ? signOffEvaluation.effectiveGateStatus === 'PASS'
          ? report.verdict
          : 'FAIL'
        : fabSignOff && !fabSignOff.passed
          ? 'FAIL'
          : report.verdict);
  const displayScore =
    input.finalScore ??
    (displayVerdict === 'ERROR'
      ? report.score
      : fabGateLabel === 'FAIL' || fabGateLabel === 'NEEDS_SIGN_OFF'
        ? Math.min(report.score, fabGateLabel === 'FAIL' ? 65 : 85)
        : report.score);
  const verdictCls =
    displayVerdict === 'PASS'
      ? 'badge-pass'
      : displayVerdict === 'FAIL'
        ? 'badge-fail'
        : 'badge-warn';

  const layerCards = report.layers
    .map((l) => {
      const cls =
        l.verdict === 'PASS' ? 'badge-pass' : l.verdict === 'FAIL' ? 'badge-fail' : 'badge-warn';
      const zhSummary = translateRawLogToZh(l.summary);
      const summaryFold =
        l.summary && !/[\u4e00-\u9fff]/.test(l.summary)
          ? `<details class="raw-log-fold"><summary>查看原始层日志</summary><pre class="raw-log-pre">${esc(`[${l.layer}] ${l.summary}`)}</pre></details>`
          : '';
      const findingsHtml =
        l.findings.length === 0
          ? '<div class="sub">无报错项。</div>'
          : `<div class="diag-list">${l.findings
              .slice(0, 15)
              .map((f) =>
                renderExplainedDiagnosticHtml(
                  {
                    code: f.code,
                    layer: l.layer,
                    severity: f.severity,
                    message: f.message,
                    location: f.location,
                  },
                  'zh',
                ),
              )
              .join('')}</div>`;
      return `<div class="card">
        <div class="card-head">
          <strong>${esc(translateLayerLabel(l.layer, 'zh'))}</strong>
          <span class="badge ${cls}">${esc(l.verdict)}</span>
        </div>
        <p>${esc(zhSummary)}</p>
        ${summaryFold}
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
    pcbStackup && (pcbStackup.layers.length > 0 || pcbStackup.copperLayerCount > 0)
      ? `<div style="margin:0 0 14px;padding:12px;border:1px solid var(--line);border-radius:4px;background:var(--surface-2);min-width:0;max-width:100%;">
          <div style="font-size:13px;font-weight:600;margin-bottom:${pcbStackup.layers.length > 0 ? '8px' : '0'};overflow-wrap:anywhere;">Physical PCB Layer Stackup (${pcbStackup.copperLayerCount}-Layer · Total ${pcbStackup.totalThicknessMm}mm · Outer H=${pcbStackup.outerDielectricHeightMm}mm, Er=${pcbStackup.outerDielectricEr}, Cu=${pcbStackup.outerCopperThicknessMm}mm · <code>${esc(pcbStackup.source)}</code>)</div>
          ${
            pcbStackup.layers.length > 0
              ? `<div class="table-wrap"><table><thead><tr><th>Layer</th><th>Kind</th><th>Material</th><th>Thickness</th><th>Er</th></tr></thead>
          <tbody>${pcbStackup.layers
            .filter((l) => l.kind === 'copper' || l.kind === 'dielectric')
            .map(
              (l) =>
                `<tr><td><strong>${esc(l.layerName)}</strong> <span class="sub">(L${l.layerId})</span></td><td class="sub">${esc(l.kind)}</td><td class="sub">${esc(l.material)}</td><td>${l.thicknessMm} mm</td><td>${l.permittivity > 0 ? l.permittivity : '—'}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
              : ''
          }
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
    : stackupHtml
      ? `<section class="panel">
        <h2>Physical PCB Layer Stackup</h2>
        ${stackupHtml}
      </section>`
      : '';

  const artifactWriteErrorSection =
    artifactWriteErrors && artifactWriteErrors.length > 0
      ? `<section class="panel" style="border-color:var(--fail-fg);background:var(--fail-bg);">
          <h2 style="color:var(--fail-fg);">产物落盘失败（PHYSICAL_ARTIFACT_WRITE_ERROR）</h2>
          <p class="sub" style="color:var(--fail-fg);">以下审计产物写入磁盘失败，物理闭环门禁已自动按 Fail-Closed 策略升级为 <code>ERROR</code>，禁止放行 <code>READY</code>。/ Required audit artifact write failed; physical closure gate escalated to <code>ERROR</code>.</p>
          <ul class="finding-list">${artifactWriteErrors
            .map((err) => `<li><code>PHYSICAL_ARTIFACT_WRITE_ERROR</code>: <code>${esc(err)}</code></li>`)
            .join('')}</ul>
        </section>`
      : '';

  const isAutoSimError = autoSimInfraError === true || simEngine === 'ngspice-error';
  const simWaveformSection = isAutoSimError
    ? `<section class="panel" style="border-color:var(--warn-fg);background:var(--warn-bg);">
        <h2 style="color:var(--warn-fg);">SPICE 辅助波形仿真异常（<code>ngspice-error</code>）</h2>
        <p class="sub" style="color:var(--ink);">辅助自动波形 NGspice 仿真执行超时或失败（<code>ngspice-error</code>），系统已严格中止渲染，未捏造或回退生成伪波形 SVG。/ Auxiliary auto-waveform NGspice simulation timed out or failed (<code>ngspice-error</code>); waveform SVG was not fabricated.</p>
      </section>`
    : waveformSvg
      ? `<section class="panel">
          <h2>SPICE Transient &amp; AC Bode Simulation (${esc(simEngine ?? 'ngspice')})</h2>
          <div class="sub" style="margin-bottom:12px;">Real time-domain step response (.tran) and frequency-domain Bode transfer (.ac) computed deterministically from extracted .enet passives.</div>
          <div style="display:flex;justify-content:center;overflow-x:auto;max-width:100%;">${waveformSvg}</div>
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
                 <div class="table-wrap"><table><thead><tr><th>Ref</th><th>Part</th><th>Topology</th><th>Rail Flow</th><th>Vout</th><th>P_diss</th><th>Est. Tj</th><th>Status</th></tr></thead>
                 <tbody>${powerTree.nodes
                   .map(
                     (n) =>
                       `<tr><td><strong>${esc(n.designator)}</strong></td><td>${esc(n.partName)}</td><td><code>${esc(n.topology)}</code></td><td class="sub">${esc(n.inputRail || '?')} &rarr; ${esc(n.outputRail || '?')}</td><td>${n.effectiveOutputVoltageV !== null ? `${n.effectiveOutputVoltageV.toFixed(2)}V` : '—'}</td><td>${n.powerDissW !== null ? `${n.powerDissW}W` : '—'}</td><td>${n.estimatedTjC !== null ? `${n.estimatedTjC}&deg;C` : '—'}</td><td><span class="badge ${n.warnings.length > 0 ? 'badge-warn' : 'badge-pass'}">${n.warnings.length > 0 ? 'WARN' : 'OK'}</span></td></tr>`,
                   )
                   .join('')}</tbody></table></div>`
              : ''
          }
          ${
            powerTree.rcSimResults.length > 0
              ? `<h3 style="margin:14px 0 6px;font-size:15px;">Auto-Discovered Analog RC Stages (${powerTree.rcSimResults.length} simulated)</h3>
                 <div class="table-wrap"><table><thead><tr><th>Stage</th><th>Kind</th><th>Components</th><th>Calc fc</th><th>Sim fc</th><th>Error</th><th>Engine</th><th>Status</th></tr></thead>
                 <tbody>${powerTree.rcSimResults
                   .map(
                     (r) =>
                       `<tr><td><code>${esc(r.stage.id)}</code></td><td class="sub">${esc(r.stage.kind)}</td><td>${esc(r.stage.resistorDesignator)} / ${esc(r.stage.capacitorDesignator)}</td><td>${r.calculatedCutoffHz} Hz</td><td>${r.simulatedCutoffHz} Hz</td><td>${r.errorPct}%</td><td><code>${esc(r.engine)}</code></td><td><span class="badge ${r.passed ? 'badge-pass' : 'badge-fail'}">${r.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
                   )
                   .join('')}</tbody></table></div>`
              : ''
          }
        </section>`
      : '';

  const signOffLedgerDetailHtml = signOffEvaluation
    ? `<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line);">
        <h3 style="margin:0 0 6px;font-size:14.5px;">哈希链人工签核账本（改板自动失效）</h3>
        <div class="sub" style="margin-bottom:8px;">
          绑定工程指纹：<code>${esc(signOffEvaluation.boardFingerprint || boardFingerprint || '—')}</code> ·
          账本校验：<span class="badge ${signOffEvaluation.ledgerValid ? 'badge-pass' : 'badge-fail'}">${signOffEvaluation.ledgerValid ? 'VALID' : 'TAMPERED'}</span> ·
          签核进度：<strong>${signOffEvaluation.signedOffCount}/${signOffEvaluation.requiredCount}</strong> ·
          放行门禁：<span class="badge ${signOffEvaluation.effectiveGateStatus === 'PASS' ? 'badge-pass' : signOffEvaluation.effectiveGateStatus === 'NEEDS_SIGN_OFF' ? 'badge-warn' : 'badge-fail'}">${esc(signOffEvaluation.effectiveGateStatus)}</span>
        </div>
        ${signOffEvaluation.ledgerError ? `<p class="sub" style="color:var(--fail-fg);">账本异常：${esc(signOffEvaluation.ledgerError)}</p>` : ''}
        ${
          signOffEvaluation.acceptedAcks.length > 0
            ? `<div class="table-wrap"><table><thead><tr><th>签核项</th><th>签核人</th><th>档位</th><th>时间</th><th>工程理由</th><th>绑定指纹</th></tr></thead>
               <tbody>${signOffEvaluation.acceptedAcks
                 .map(
                   (a) =>
                     `<tr><td><code>${esc(a.itemId)}</code></td><td><strong>${esc(a.signedBy)}</strong></td><td class="sub">${esc(a.profile)}</td><td class="sub">${esc(a.signedAt)}</td><td>${esc(a.rationale)}</td><td><code>${esc(a.boardFingerprint.slice(0, 12))}</code></td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : '<p class="sub">当前工程版本尚无已生效人工签核记录。</p>'
        }
        ${
          signOffEvaluation.rejectedAcks.length > 0
            ? `<h4 style="margin:10px 0 6px;font-size:13.5px;">已失效 / 被拒签核记录（${signOffEvaluation.rejectedAcks.length}）</h4>
               <div class="table-wrap"><table><thead><tr><th>签核项</th><th>失效原因</th><th>详情</th></tr></thead>
               <tbody>${signOffEvaluation.rejectedAcks
                 .map(
                   (r) =>
                     `<tr><td><code>${esc(r.itemId)}</code></td><td><span class="badge badge-warn">${esc(r.reason)}</span></td><td class="sub">${esc(r.detail)}</td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : ''
        }
      </div>`
    : '';

  const pendingHumanItems = signOffEvaluation ? signOffEvaluation.pendingItems : (fabSignOff?.humanSignOffItems ?? []);
  const fabSignOffSection = fabSignOff
    ? `<section class="panel">
        <h2>Zero-Failure Fabrication &amp; Explicit Human Sign-Off Gate (${esc(fabSignOff.profile)})</h2>
        <p class="sub">${esc(signOffEvaluation ? signOffEvaluation.summary : fabSignOff.summary)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">Fab Gate</div><div class="val">${esc(fabGateLabel)}</div></div>
          <div class="kpi"><div class="lbl">Derating Profile</div><div class="val">${esc(fabSignOff.profile)}</div></div>
          <div class="kpi"><div class="lbl">JLCPCB Free-Proto</div><div class="val">${fabSignOff.jlcFreeProtoEligible ? 'ELIGIBLE' : 'CHECK'}</div></div>
          <div class="kpi"><div class="lbl">DNP Leaked / G85 Slots</div><div class="val">${fabSignOff.dnpLeakedInPnp.length} / ${fabSignOff.slotHoleCount}</div></div>
          <div class="kpi"><div class="lbl">Pending Sign-Off</div><div class="val">${pendingHumanItems.length}</div></div>
        </div>
        <h3 style="margin:10px 0 6px;font-size:15px;">Fabrication Checklist</h3>
        <div class="table-wrap"><table><thead><tr><th>Check Item</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>${fabSignOff.checklist
          .map(
            (c) =>
              `<tr><td><strong>${esc(c.item)}</strong></td><td><span class="badge ${c.status === 'PASS' ? 'badge-pass' : c.status === 'FAIL' ? 'badge-fail' : 'badge-warn'}">${esc(c.status)}</span></td><td class="sub">${esc(c.detail)}</td></tr>`,
          )
          .join('')}</tbody></table></div>
        ${
          pendingHumanItems.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">待人工签核确认项（${pendingHumanItems.length}）</h3>
               <div class="diag-list">${pendingHumanItems
                 .map((h) =>
                   renderExplainedDiagnosticHtml(
                     {
                       code: h.id,
                       severity: 'info',
                       location: h.designators.join(', ') || '整板',
                       message: h.requiredAction,
                       rawLog: `${h.reason}\nAction: ${h.requiredAction}`,
                     },
                     'zh',
                   ),
                 )
                 .join('')}</div>`
            : signOffEvaluation && signOffEvaluation.acceptedAcks.length > 0
              ? '<p class="sub" style="margin-top:10px;color:var(--pass-fg);">全部人工签核项均已针对当前工程指纹完成签核确认。</p>'
              : ''
        }
        ${signOffLedgerDetailHtml}
      </section>`
    : signOffEvaluation
      ? `<section class="panel">
          <h2>Explicit Human Sign-Off Gate &amp; Hash-Chained Ledger</h2>
          <p class="sub">${esc(signOffEvaluation.summary)}</p>
          ${signOffLedgerDetailHtml}
        </section>`
      : '';

  const autoBoardSection = autoBoardAudit
    ? `<section class="panel">
        <h2>零配置自动板级 EMC / PI / 安全规则审计（${esc(autoBoardAudit.profile)}）</h2>
        <p class="sub">${esc(autoBoardAudit.summary)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">自动规则裁决</div><div class="val">${esc(autoBoardAudit.status)}</div></div>
          <div class="kpi"><div class="lbl">执行规则数</div><div class="val">${autoBoardAudit.rulesChecked}</div></div>
          <div class="kpi"><div class="lbl">阻断 / 告警</div><div class="val">${autoBoardAudit.errorCount} / ${autoBoardAudit.warningCount}</div></div>
          <div class="kpi"><div class="lbl">降额档位</div><div class="val">${esc(autoBoardAudit.profile)}</div></div>
        </div>
        ${
          autoBoardAudit.ruleMetrics.length > 0
            ? `<div class="table-wrap"><table><thead><tr><th>规则 ID</th><th>检查项</th><th>受检对象</th><th>告警</th><th>阻断</th><th>状态</th></tr></thead>
               <tbody>${autoBoardAudit.ruleMetrics
                 .map(
                   (m) =>
                     `<tr><td><code>${esc(m.ruleId)}</code></td><td>${esc(m.name)}</td><td>${m.checked}</td><td>${m.warnings}</td><td>${m.errors}</td><td><span class="badge ${m.status === 'PASS' ? 'badge-pass' : m.status === 'FAIL' ? 'badge-fail' : 'badge-warn'}">${esc(m.status)}</span></td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : ''
        }
        ${
          autoBoardAudit.findings.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">自动规则检出明细（${autoBoardAudit.findings.length}）</h3>
               <div class="diag-list">${autoBoardAudit.findings
                 .slice(0, 20)
                 .map((f) => {
                   const locParts = [
                     f.designator,
                     f.net,
                     f.location,
                     typeof f.measuredMm === 'number' && typeof f.limitMm === 'number'
                       ? `实测 ${f.measuredMm}mm / 限值 ${f.limitMm}mm`
                       : null,
                     typeof f.xMm === 'number' && typeof f.yMm === 'number' ? `(${f.xMm}, ${f.yMm})mm` : null,
                   ].filter(Boolean);
                   return renderExplainedDiagnosticHtml(
                     {
                       code: f.code,
                       layer: 'AUTO_BOARD_AUDIT',
                       severity: f.severity,
                       location: locParts.join(' · ') || undefined,
                       message: f.message,
                     },
                     'zh',
                   );
                 })
                 .join('')}</div>`
            : '<p class="sub" style="margin-top:8px;">全部自动 EMC / PI / IPC-2221B 规则均无异常。</p>'
        }
      </section>`
    : '';

  const mechKindLabel = (kind: string): string => {
    switch (kind) {
      case 'height':
        return '高度超限';
      case 'connector_interference':
        return '接插件干涉';
      case 'connector_clearance':
        return '接插件净空不足';
      case 'board_edge_overhang':
        return '板边悬伸';
      default:
        return kind;
    }
  };
  const mechanicalFitSection =
    mechanicalFit && mechanicalFit.status !== 'SKIPPED'
      ? `<section class="panel">
        <h2>3D 机械装配与接插件净空体检（Mechanical Fit · ${esc(mechanicalFit.profile)}）</h2>
        <p class="sub">已校验 <strong>${mechanicalFit.componentsAnalyzed}</strong> 颗器件与 <strong>${mechanicalFit.connectorsChecked}</strong> 个接插件插拔通道，限高违规 ${mechanicalFit.heightViolations} 处、干涉/净空不足 ${mechanicalFit.interferenceCount} 处（${esc(mechanicalFit.profile)} 档位）。</p>
        ${mechanicalFit.summary ? `<details class="raw-log-fold"><summary>查看原始机械体检摘要</summary><pre class="raw-log-pre">${esc(mechanicalFit.summary)}</pre></details>` : ''}
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">3D 装配裁决</div><div class="val">${esc(mechanicalFit.status)}</div></div>
          <div class="kpi"><div class="lbl">核检器件 / 接插件</div><div class="val">${mechanicalFit.componentsAnalyzed} / ${mechanicalFit.connectorsChecked}</div></div>
          <div class="kpi"><div class="lbl">限高违规</div><div class="val">${mechanicalFit.heightViolations}</div></div>
          <div class="kpi"><div class="lbl">干涉 / 净空不足</div><div class="val">${mechanicalFit.interferenceCount}</div></div>
        </div>
        ${
          mechanicalFit.items.length > 0
            ? `<div class="table-wrap"><table><thead><tr><th>类型</th><th>位号</th><th>区域 / 相邻件</th><th>层</th><th>实测</th><th>限值</th><th>干涉体积</th></tr></thead>
               <tbody>${mechanicalFit.items
                 .slice(0, 24)
                 .map(
                   (it) =>
                     `<tr><td><span class="badge ${it.kind === 'board_edge_overhang' ? 'badge-warn' : 'badge-fail'}">${esc(mechKindLabel(it.kind))}</span></td><td><strong>${esc(it.designator)}</strong></td><td class="sub">${esc(it.neighborDesignator ?? it.zoneId ?? '—')}</td><td><code>L${it.layerId}</code></td><td>${it.measuredMm.toFixed(3)} mm</td><td>${it.limitMm.toFixed(3)} mm</td><td>${typeof it.overlapVolumeMm3 === 'number' ? `${it.overlapVolumeMm3.toFixed(3)} mm&sup3;` : '—'}</td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : ''
        }
        ${
          mechanicalFit.findings.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">机械装配检出明细（${mechanicalFit.findings.length}）</h3>
               <div class="diag-list">${mechanicalFit.findings
                 .slice(0, 16)
                 .map((f) =>
                   renderExplainedDiagnosticHtml(
                     {
                       code: f.code,
                       layer: 'MECHANICAL_FIT',
                       severity: f.severity,
                       location: f.location,
                       message: f.message,
                     },
                     'zh',
                   ),
                 )
                 .join('')}</div>`
            : '<p class="sub" style="margin-top:8px;">3D 限高包络、接插件插拔净空与板边悬伸体检全部通过。</p>'
        }
      </section>`
      : '';

  const postLayoutSection = (() => {
    if (!postLayoutParasitics || postLayoutParasitics.status === 'SKIPPED') return '';
    const checks = postLayoutParasitics.powerDropChecks;
    const netList = Object.values(postLayoutParasitics.netParasitics);
    const maxIrMv = checks.length > 0 ? Math.max(...checks.map((c) => c.irDropMv)) : 0;
    const maxIndNh = checks.length > 0 ? Math.max(...checks.map((c) => c.loopInductanceNh)) : 0;
    const topNets = [...netList]
      .sort((a, b) => b.seriesResistanceOhm - a.seriesResistanceOhm)
      .slice(0, 12);
    return `<section class="panel">
        <h2>布板后铜皮寄生参数与电源 IR 压降审计（Post-Layout Parasitics &amp; PI）</h2>
        <p class="sub">已提取 <strong>${netList.length}</strong> 条网络铜皮/过孔寄生 R/L，评估 <strong>${checks.length}</strong> 条电源回路，最大环路压降 ${checks.length > 0 ? `${maxIrMv.toFixed(2)} mV` : '—'}，最大环路寄生电感 ${checks.length > 0 ? `${maxIndNh.toFixed(2)} nH` : '—'}。</p>
        ${postLayoutParasitics.summary ? `<details class="raw-log-fold"><summary>查看原始后仿真摘要</summary><pre class="raw-log-pre">${esc(postLayoutParasitics.summary)}</pre></details>` : ''}
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">后仿真 PI 裁决</div><div class="val">${esc(postLayoutParasitics.status)}</div></div>
          <div class="kpi"><div class="lbl">电源回路 / 提取网络</div><div class="val">${checks.length} / ${netList.length}</div></div>
          <div class="kpi"><div class="lbl">最大环路 IR 压降</div><div class="val">${checks.length > 0 ? `${maxIrMv.toFixed(2)} mV` : '—'}</div></div>
          <div class="kpi"><div class="lbl">最大环路电感</div><div class="val">${checks.length > 0 ? `${maxIndNh.toFixed(2)} nH` : '—'}</div></div>
        </div>
        ${
          checks.length > 0
            ? `<div class="table-wrap"><table><thead><tr><th>电源轨</th><th>回流地</th><th>负载电流</th><th>环路电阻</th><th>环路电感</th><th>IR 压降</th><th>压降占比</th><th>状态</th></tr></thead>
               <tbody>${checks
                 .map(
                   (c) =>
                     `<tr><td><strong>${esc(c.powerNet)}</strong></td><td class="sub"><code>${esc(c.returnNet)}</code></td><td>${c.loadCurrentA.toFixed(2)} A</td><td>${(c.loopResistanceOhm * 1000).toFixed(2)} m&Omega;</td><td>${c.loopInductanceNh.toFixed(2)} nH</td><td><strong>${c.irDropMv.toFixed(2)} mV</strong></td><td>${c.irDropPct !== null ? `${c.irDropPct.toFixed(2)}%` : '—'}</td><td><span class="badge ${c.status === 'PASS' ? 'badge-pass' : c.status === 'FAIL' ? 'badge-fail' : 'badge-warn'}">${esc(c.status)}</span></td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : topNets.length > 0
              ? `<div class="table-wrap"><table><thead><tr><th>提取网络</th><th>铜线段</th><th>总长度</th><th>最窄线宽</th><th>过孔数</th><th>串联电阻</th><th>串联电感</th><th>铜厚</th></tr></thead>
                 <tbody>${topNets
                   .map(
                     (n) =>
                       `<tr><td><code>${esc(n.netName)}</code></td><td>${n.segmentCount}</td><td>${n.totalLengthMm.toFixed(2)} mm</td><td>${n.minWidthMm.toFixed(3)} mm</td><td>${n.viaCount}</td><td>${(n.seriesResistanceOhm * 1000).toFixed(2)} m&Omega;</td><td>${n.seriesInductanceNh.toFixed(2)} nH</td><td>${n.copperThicknessUm} &mu;m</td></tr>`,
                   )
                   .join('')}</tbody></table></div>`
              : ''
        }
        ${
          postLayoutParasitics.findings.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">后仿真寄生检出明细（${postLayoutParasitics.findings.length}）</h3>
               <div class="diag-list">${postLayoutParasitics.findings
                 .slice(0, 16)
                 .map((f) =>
                   renderExplainedDiagnosticHtml(
                     {
                       code: f.code,
                       layer: 'POST_LAYOUT_PI',
                       severity: f.severity,
                       location: f.location,
                       message: f.message,
                     },
                     'zh',
                   ),
                 )
                 .join('')}</div>`
            : '<p class="sub" style="margin-top:8px;">全部电源回路直流 IR 压降与寄生环路电感均在安全预算内。</p>'
        }
      </section>`;
  })();

  const bomOptSection = bomOptimization
    ? `<section class="panel">
        <h2>嘉立创 SMT 换料降本与供应链优化（BOM Optimizer）</h2>
        <p class="sub">${esc(bomOptimization.summary)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">料号去重</div><div class="val">${bomOptimization.uniquePartsBefore} &rarr; ${bomOptimization.uniquePartsAfter}</div></div>
          <div class="kpi"><div class="lbl">扩展库料号</div><div class="val">${bomOptimization.extendedUniqueBefore} &rarr; ${bomOptimization.extendedUniqueAfter}</div></div>
          <div class="kpi"><div class="lbl">最大预估省费</div><div class="val">$${bomOptimization.maxEstimatedSavingsUsd} (&yen;${bomOptimization.maxEstimatedSavingsCny})</div></div>
          <div class="kpi"><div class="lbl">供应链风险</div><div class="val">${esc(bomOptimization.riskLevel)}</div></div>
        </div>
        ${
          bomOptimization.beforeBatchCosts.tiers.length > 0
            ? `<h3 style="margin:10px 0 6px;font-size:14.5px;">分批量 SMT 费用对比（优化前 vs 优化后）</h3>
               <div class="table-wrap"><table><thead><tr><th>批量</th><th>优化前换料/插件费</th><th>优化后换料/插件费</th><th>单板均摊（前 &rarr; 后）</th><th>预计节省</th></tr></thead>
               <tbody>${bomOptimization.beforeBatchCosts.tiers
                 .map((bt, idx) => {
                   const at = bomOptimization.afterBatchCosts.tiers[idx] ?? bt;
                   const savedUsd = Math.max(0, Math.round((bt.totalAssemblyDeltaUsd - at.totalAssemblyDeltaUsd) * 100) / 100);
                   const savedCny = Math.max(0, Math.round((bt.totalAssemblyDeltaCny - at.totalAssemblyDeltaCny) * 100) / 100);
                   return `<tr><td><strong>${bt.quantity} pcs</strong></td><td>$${bt.setupFeesTotalUsd} (&yen;${bt.setupFeesTotalCny})</td><td>$${at.setupFeesTotalUsd} (&yen;${at.setupFeesTotalCny})</td><td>$${bt.perBoardUsd} &rarr; <strong>$${at.perBoardUsd}</strong></td><td><span class="badge ${savedUsd > 0 ? 'badge-pass' : 'badge-warn'}">-$${savedUsd} (&yen;${savedCny})</span></td></tr>`;
                 })
                 .join('')}</tbody></table></div>`
            : ''
        }
        ${
          bomOptimization.basicSubstitutions.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">基础库等规替代建议（${bomOptimization.basicSubstitutions.length}）</h3>
               <div class="table-wrap"><table><thead><tr><th>位号</th><th>原扩展料号</th><th>推荐基础库料号</th><th>封装 / 参数</th><th>预计省换料费</th><th>说明</th></tr></thead>
               <tbody>${bomOptimization.basicSubstitutions
                 .map(
                   (s) =>
                     `<tr><td><strong>${esc(s.designators.join(', '))}</strong></td><td><code>${esc(s.fromLcscCode ?? '—')}</code></td><td><code>${esc(s.candidate.lcsc)}</code> <span class="sub">(${esc(s.candidate.mfr)})</span></td><td class="sub">${esc(s.packageFamily)} · ${esc(s.candidate.valueLabel)}</td><td>$${s.estimatedFeederFeeSavingsUsd}</td><td class="sub">${esc(s.rationale)}</td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : ''
        }
        ${
          bomOptimization.consolidations.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">同值同封装料号合并（${bomOptimization.consolidations.length}）</h3>
               <div class="table-wrap"><table><thead><tr><th>参数 / 封装</th><th>保留位号</th><th>可合并位号</th><th>减少料号</th><th>说明</th></tr></thead>
               <tbody>${bomOptimization.consolidations
                 .map(
                   (c) =>
                     `<tr><td><strong>${esc(c.valueLabel)}</strong> <span class="sub">${esc(c.packageFamily)}</span></td><td>${esc(c.keepDesignators.join(', '))}</td><td>${esc(c.absorbedDesignators.join(', '))}</td><td>-${c.eliminatedUniqueParts}</td><td class="sub">${esc(c.rationale)}</td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
            : ''
        }
        ${
          bomOptimization.rejectedSubstitutions.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">安全拦截的换料候选（${bomOptimization.rejectedSubstitutions.length}）</h3>
               <ul class="finding-list">${bomOptimization.rejectedSubstitutions
                 .map(
                   (r) =>
                     `<li><strong>${esc(r.designators.join(', '))}</strong> <code>${esc(r.reasonCode)}</code> — <span class="sub">${esc(r.message)}</span></li>`,
                 )
                 .join('')}</ul>`
            : ''
        }
        ${
          bomOptimization.supplyRisks.length > 0
            ? `<h3 style="margin:14px 0 6px;font-size:14.5px;">供应链风险项（${bomOptimization.supplyRisks.length}）</h3>
               <ul class="finding-list">${bomOptimization.supplyRisks
                 .map(
                   (r) =>
                     `<li><span class="badge ${r.severity === 'high' ? 'badge-fail' : 'badge-warn'}">${esc(r.severity.toUpperCase())}</span> <code>${esc(r.code)}</code> <strong>${esc(r.designators.join(', '))}</strong> — <span class="sub">${esc(r.message)}</span></li>`,
                 )
                 .join('')}</ul>`
            : ''
        }
      </section>`
    : '';

  const fixPlanSection = fixPlan
    ? `<section class="panel">
        <h2>确定性整改路线图（Deterministic Fix Planner · ${esc(fixPlan.profile)}）</h2>
        <p class="sub">${esc(fixPlan.summaryZh)}</p>
        <div class="kpis" style="margin:12px 0 14px;">
          <div class="kpi"><div class="lbl">总整改动作</div><div class="val">${fixPlan.totalActions}</div></div>
          <div class="kpi"><div class="lbl">P0 阻断</div><div class="val">${fixPlan.blockerCount}</div></div>
          <div class="kpi"><div class="lbl">P1 高优</div><div class="val">${fixPlan.highCount}</div></div>
          <div class="kpi"><div class="lbl">P2 优化</div><div class="val">${fixPlan.optimizeCount}</div></div>
          <div class="kpi"><div class="lbl">可自动修复</div><div class="val">${fixPlan.autoApplicableCount}</div></div>
        </div>
        ${
          fixPlan.actions.length > 0
            ? `<div class="table-wrap"><table><thead><tr><th>优先级</th><th>目标</th><th>工程整改动作与计算公式</th><th>建议工具</th></tr></thead>
               <tbody>${fixPlan.actions
                 .map((a) => {
                   const pCls =
                     a.priority === 'P0_BLOCKER'
                       ? 'badge-fail'
                       : a.priority === 'P1_HIGH'
                         ? 'badge-warn'
                         : 'badge-pass';
                   const stepsHtml = a.stepsZh.map((s) => `<li>${esc(s)}</li>`).join('');
                   const formulaHtml = a.formula
                     ? `<div class="sub" style="margin-top:4px;">公式：<code>${esc(a.formula)}</code>${a.recommendedValue ? ` &rarr; 建议值 <strong>${esc(a.recommendedValue)}</strong>` : ''}</div>`
                     : a.recommendedValue
                       ? `<div class="sub" style="margin-top:4px;">建议值：<strong>${esc(a.recommendedValue)}</strong></div>`
                       : '';
                   return `<tr><td><span class="badge ${pCls}">${esc(a.priority)}</span><div class="sub"><code>${esc(a.sourceCode)}</code></div></td><td><strong>${esc(a.targetRef)}</strong><div class="sub">${esc(a.targetKind)}</div></td><td><strong>${esc(a.titleZh)}</strong>${formulaHtml}<ul class="finding-list">${stepsHtml}</ul></td><td><code>${esc(a.agentPatchIntent.tool)}</code><div class="sub">${a.agentPatchIntent.autoApplicable ? '可自动应用' : '人工复核'}</div></td></tr>`;
                 })
                 .join('')}</tbody></table></div>`
            : '<p class="sub">当前零整改动作，满足放行标准。</p>'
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
               <div class="table-wrap"><table><thead><tr><th>Ref</th><th>Nets</th><th>Applied</th><th>Rated</th><th>Ratio</th><th>Status</th></tr></thead>
               <tbody>${derating.capacitorChecks
                 .map(
                   (c) =>
                     `<tr><td><strong>${esc(c.designator)}</strong></td><td class="sub">${esc(c.netA)} / ${esc(c.netB)}</td><td>${c.appliedV}V</td><td>${c.ratedV}V</td><td>${c.ratio}&times;</td><td><span class="badge ${c.passed ? 'badge-pass' : 'badge-fail'}">${c.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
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
               <div class="table-wrap"><table><thead><tr><th>Ref</th><th>LCSC</th><th>Footprint</th><th>Catalog Pkg</th><th>Tier</th><th>Stock</th><th>Unit USD</th><th>Status</th></tr></thead>
               <tbody>${lcscTruth.rows
                 .filter((r) => r.status !== 'UNCHECKED')
                 .map(
                   (r) =>
                     `<tr><td><strong>${esc(r.designator)}</strong></td><td><code>${esc(r.lcscCode)}</code></td><td class="sub">${esc(r.footprint)}</td><td class="sub">${esc(r.catalogPackage ?? '—')}</td><td>${r.isBasic === true ? '<span class="chip">Basic</span>' : r.isBasic === false ? '<span class="chip">Extended</span>' : '—'}</td><td>${r.stock !== undefined ? r.stock.toLocaleString() : '—'}</td><td>${r.unitPriceUsd !== null && r.unitPriceUsd !== undefined ? `$${r.unitPriceUsd}` : '—'}</td><td><span class="badge ${r.status === 'VERIFIED' ? 'badge-pass' : 'badge-fail'}">${esc(r.status)}</span></td></tr>`,
                 )
                 .join('')}</tbody></table></div>`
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
    --bg:#F7F8FA; --surface:#FFFFFF; --surface-2:#F2F4F8;
    --ink:#111827; --ink-2:#4B5563; --ink-3:#6B7280;
    --accent:#1871FF; --line:#E3E7EE;
    --pass-bg:#ECFDF3; --pass-fg:#15803D;
    --fail-bg:#FEF2F2; --fail-fg:#DC2626;
    --warn-bg:#FFFBEB; --warn-fg:#B45309;
  }
  [data-theme="dark"] {
    --bg:#16181D; --surface:#1D2026; --surface-2:#121418;
    --ink:#E6EAF0; --ink-2:#9AA5B4; --ink-3:#6F7B8E;
    --accent:#1890FF; --line:#2A2F39;
    --pass-bg:rgba(47,179,109,0.12); --pass-fg:#3ECF82;
    --fail-bg:rgba(224,82,82,0.13); --fail-fg:#F26D6D;
    --warn-bg:rgba(217,147,38,0.13); --warn-fg:#EAB348;
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.6 "PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  .wrap { max-width:1120px; margin:0 auto; padding:28px 20px 64px; }
  header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-start; gap:12px 16px; border-bottom:1px solid var(--line); padding-bottom:18px; margin-bottom:20px; }
  header > * { min-width:0; max-width:100%; }
  h1 { margin:0 0 6px; font-size:24px; font-weight:700; letter-spacing:-0.02em; overflow-wrap:anywhere; word-break:break-word; }
  h2 { margin:0 0 12px; font-size:16px; font-weight:700; letter-spacing:-0.01em; overflow-wrap:anywhere; word-break:break-word; }
  h3 { overflow-wrap:anywhere; word-break:break-word; }
  .sub { color:var(--ink-2); font-size:12.5px; overflow-wrap:anywhere; word-break:break-word; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr)); gap:10px; margin-bottom:18px; }
  .kpi { background:var(--surface); border:1px solid var(--line); border-radius:4px; padding:12px 14px; min-width:0; max-width:100%; }
  .kpi .lbl { font-size:12px; color:var(--ink-3); }
  .kpi .val { font-size:20px; font-weight:700; margin-top:4px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
  .panel { background:var(--surface); border:1px solid var(--line); border-radius:4px; padding:18px 20px; margin-bottom:16px; min-width:0; max-width:100%; }
  .panel svg { max-width:100%; height:auto; }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr)); gap:12px; }
  .grid-2 > *, .card { min-width:0; max-width:100%; }
  .card { background:var(--surface-2); border:1px solid var(--line); border-radius:4px; padding:12px 14px; overflow-wrap:anywhere; word-break:break-word; }
  .card-head { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:6px; margin-bottom:6px; }
  .badge { display:inline-block; padding:2px 8px; border-radius:3px; font-size:11.5px; font-weight:700; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .badge-pass { background:var(--pass-bg); color:var(--pass-fg); }
  .badge-fail { background:var(--fail-bg); color:var(--fail-fg); }
  .badge-warn { background:var(--warn-bg); color:var(--warn-fg); }
  .chip { display:inline-block; padding:1px 6px; border-radius:3px; background:var(--line); font-size:11px; font-weight:600; }
  .finding-list { margin:8px 0 0; padding-left:18px; font-size:13px; }
  .finding-list li { overflow-wrap:anywhere; word-break:break-word; }
  .diag-list { display:flex; flex-direction:column; gap:8px; margin-top:8px; min-width:0; }
  .diag-item { border:1px solid var(--line); border-left:2px solid var(--ink-3); border-radius:3px; background:var(--surface); padding:8px 10px; min-width:0; max-width:100%; }
  .diag-error { border-left-color:var(--fail-fg); }
  .diag-warn { border-left-color:var(--warn-fg); }
  .diag-head { display:flex; justify-content:space-between; align-items:baseline; gap:8px; flex-wrap:wrap; }
  .diag-title { font-weight:650; font-size:13px; overflow-wrap:anywhere; word-break:break-word; }
  .diag-loc { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:var(--ink-3); overflow-wrap:anywhere; word-break:break-word; }
  .diag-action { font-size:12.5px; color:var(--ink); font-weight:550; margin-top:4px; overflow-wrap:anywhere; word-break:break-word; }
  .diag-desc { font-size:12.5px; color:var(--ink-2); margin-top:3px; overflow-wrap:anywhere; word-break:break-word; }
  .raw-log-fold { margin-top:6px; max-width:100%; }
  .raw-log-fold > summary { font-size:11.5px; color:var(--ink-3); cursor:pointer; user-select:none; list-style:none; }
  .raw-log-fold > summary::-webkit-details-marker { display:none; }
  .raw-log-fold > summary::before { content:"▸ "; font-size:10px; }
  .raw-log-fold[open] > summary::before { content:"▾ "; }
  .raw-log-fold > summary:hover { color:var(--accent); }
  .raw-log-meta { margin:6px 0 0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:var(--ink-3); overflow-wrap:anywhere; word-break:break-word; }
  .raw-log-pre { margin:6px 0 0; padding:8px 10px; border-radius:3px; background:var(--surface-2); border:1px solid var(--line); font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; max-width:100%; max-height:220px; overflow:auto; }
  .table-wrap { width:100%; max-width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  .table-wrap table { min-width:560px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--ink-2); font-weight:600; background:var(--surface-2); white-space:nowrap; }
  .table-wrap td:first-child, .table-wrap .badge, .table-wrap .chip { white-space:nowrap; }
  code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; overflow-wrap:anywhere; word-break:break-word; }
  pre { background:var(--surface-2); border:1px solid var(--line); border-radius:3px; padding:10px 12px; max-width:100%; overflow-x:auto; margin:8px 0 0; }
  .img-wrap { background:#fff; border:1px solid var(--line); border-radius:4px; padding:12px; text-align:center; max-width:100%; }
  .img-wrap img { max-width:100%; height:auto; display:block; margin:0 auto; }
  .btn { border:1px solid var(--line); background:var(--surface); color:var(--ink); border-radius:4px; padding:6px 11px; cursor:pointer; font-size:12.5px; font-weight:600; max-width:100%; }
  .btn:hover { border-color:var(--accent); color:var(--accent); }
  @media (max-width: 600px) {
    .wrap { padding:18px 12px 48px; }
    .panel { padding:14px 12px; }
    h1 { font-size:20px; }
  }
  @media print {
    body { background:#fff; color:#111; }
    .wrap { max-width:none; padding:0; }
    .btn { display:none; }
    .panel, .card, .kpi { break-inside:avoid; border-color:#cbd5e1; }
    .table-wrap { overflow:visible; }
    .table-wrap table { min-width:0; }
    th, .table-wrap td:first-child { white-space:normal; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="sub">#嘉立创EDA AI生态热身赛 · EDA-Bench Deterministic Audit Certificate</div>
      <h1>${esc(projectName)}</h1>
      <div class="sub">Source: <code>${esc(safeSourceProjectPath)}</code> · CLI <code>${esc(report.cliVersion)}</code> · ${esc(report.timestamp)}${boardFingerprint ? ` · Board SHA-256: <code>${esc(boardFingerprint.slice(0, 12))}</code>` : ''}</div>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;max-width:100%;">
      <span class="badge ${verdictCls}" style="font-size:14px;padding:6px 14px;">${esc(displayVerdict)} · ${displayScore}/100</span>
      <button class="btn" id="themeBtn" type="button">深浅色</button>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="lbl">综合裁决与得分</div><div class="val">${esc(displayVerdict)} (${displayScore})</div>${displayVerdict !== report.verdict ? `<div class="sub">五层裁判 ${esc(report.verdict)} (${report.score}) · 制板签核 ${esc(fabGateLabel)}</div>` : ''}</div>
    <div class="kpi"><div class="lbl">器件 / 网络数</div><div class="val">${health ? `${health.componentCount} / ${health.netCount}` : '—'}</div></div>
    <div class="kpi"><div class="lbl">单端悬空网络</div><div class="val">${health ? health.danglingNets.length : '—'}</div></div>
    <div class="kpi"><div class="lbl">缺失立创料号</div><div class="val">${health ? health.missingLcscDesignators.length : '—'}</div></div>
    <div class="kpi"><div class="lbl">审计耗时</div><div class="val">${(report.totalDurationMs / 1000).toFixed(2)} s</div></div>
    <div class="kpi"><div class="lbl">SHA-256 账本</div><div class="val">${ledger.ok ? '已验签' : '异常'}</div></div>
  </section>

  ${artifactWriteErrorSection}

  <section class="panel">
    <h2>五层确定性裁判结果（L1–L5）</h2>
    <div class="grid-2">${layerCards}</div>
  </section>

  ${pngSection}

  ${gerberSection}

  ${simWaveformSection}

  ${powerTreeSection}

  ${fabSignOffSection}

  ${autoBoardSection}

  ${mechanicalFitSection}

  ${postLayoutSection}

  ${bomOptSection}

  ${fixPlanSection}

  ${deratingSection}

  <section class="panel">
    <h2>结构与 BOM 体检汇总</h2>
    <p class="sub">
      识别电源轨：<code>${esc(health?.powerNets.join(', ') || '无')}</code> ·
      未连接引脚：<strong>${health?.unconnectedPinCount ?? 0}</strong> ·
      缺失阻容值：<code>${esc(health?.missingPassiveValueDesignators.join(', ') || '无')}</code> ·
      缺失立创料号：<code>${esc(health?.missingLcscDesignators.join(', ') || '无')}</code>
    </p>
    <h3 style="margin:14px 0 6px;font-size:15px;">单端悬空网络</h3>
    ${danglingHtml}
    <h3 style="margin:16px 0 8px;font-size:15px;">物料清单与网络连接（共 ${health?.componentCount ?? 0} 颗器件）</h3>
    <div class="table-wrap">
      <table>
        <thead><tr><th>位号</th><th>参数值</th><th>原厂型号</th><th>立创料号</th><th>封装</th><th>关联网络</th></tr></thead>
        <tbody>${bomRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <h2>防篡改 SHA-256 审计溯源</h2>
    <div class="sub">运行编号：<code>${esc(report.runId)}</code> · 账本事件数：<strong>${ledger.eventCount}</strong> · 哈希链校验：<strong>${ledger.ok ? '完好' : '失败'}</strong></div>
    <div class="sub" style="margin-top:4px;">账本链头哈希：<code>${esc(ledger.headHash)}</code></div>
    ${boardFingerprint ? `<div class="sub" style="margin-top:4px;">板卡工程指纹（改板自动失效）：<code>${esc(boardFingerprint)}</code></div>` : ''}
    <pre><code>${esc(safeReproCommand)}</code></pre>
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
