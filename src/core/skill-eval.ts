import type { LayerId, LayerResult, Verdict } from './types.js';

/**
 * Pure Skill Benchmark & Verifier-Guided Skill Evolver (inspired by NVIDIA Trace2Skill, MLCAD 2026).
 * 100% pure — obeys INV-SDD-1 (zero I/O, process, network, or driver imports) and INV-NDD-2.
 */

export type SkillAbVerdict = 'SKILL_IMPROVED' | 'SKILL_NEUTRAL' | 'SKILL_REGRESSED' | 'INFRA_ERROR';

export interface SkillMeta {
  name: string;
  path: string;
  sha256?: string;
}

export interface SkillFindingRef {
  layer: string;
  code: string;
  message: string;
  severity?: 'error' | 'warn' | 'info';
  location?: string;
}

export interface SkillRunOutcome {
  arm: 'baseline' | 'with-skill';
  verdict: Verdict;
  score: number;
  durationMs: number;
  exitCode?: number;
  timedOut?: boolean;
  infraError?: string;
  inputTokens?: number;
  outputTokens?: number;
  layers: LayerResult[];
  findings?: SkillFindingRef[];
  modifiedFiles?: string[];
  summary?: string;
}

export type SkillArmResult = SkillRunOutcome;

export interface SkillAbComparison {
  skill: SkillMeta;
  verdict: SkillAbVerdict;
  baseline: SkillRunOutcome;
  withSkill: SkillRunOutcome;
  scoreDelta: number;
  durationDeltaMs: number;
  layersFixed: string[];
  layersRegressed: string[];
  findingsResolved: string[];
  findingsIntroduced: string[];
  summary: string;
}

export interface SkillFailureEvidence {
  taskId?: string;
  layer: string;
  code: string;
  message: string;
  location?: string;
}

export interface SkillPatchSuggestion {
  ruleId: string;
  marker: string;
  code: string;
  matchedCodes: string[];
  layer: string;
  title: string;
  ruleMarkdown: string;
  evidenceCount: number;
  sampleMessages: string[];
  locations: string[];
  taskIds: string[];
}

export interface SkillEvolutionReport {
  schemaVersion: 'eda-bench.skill-eval/v1';
  timestamp: string;
  projectPath: string;
  agentId: string;
  taskId?: string | null;
  comparison: SkillAbComparison;
  suggestions: SkillPatchSuggestion[];
  patchMarkdown: string;
}

type RuleRow = readonly [
  ruleId: string,
  code: string,
  layer: LayerId | string,
  title: string,
  match: (code: string, layer: string) => boolean,
  rule: string,
];

const LAYER_ORDER: readonly string[] = ['L1_FORMAT', 'L2_CONSISTENCY_LAYOUT', 'L3_DRC', 'L4_TOPOLOGY_BOM', 'L5_EVIDENCE'];

const RULE_TEMPLATES: readonly RuleRow[] = [
  ['SKILL-RULE-L1-FORMAT', 'L1_FORMAT', 'L1_FORMAT', 'L1 Source Format Integrity (.esch2/.epcb2/.eprj3)',
    (c, l) => c === 'L1_FORMAT' || c.startsWith('EPRJ3_') || c.startsWith('ECFG_') || c.startsWith('EPAN2_') || c === 'NO_SCHEMATIC_FILES' || c.includes('FORMAT_VALIDATE') || l === 'L1_FORMAT',
    'Preserve `.esch2`/`.epcb2`/`.eprj3` JSONL schema and required attributes; run `lceda-pro format validate` (`eda_audit_project`) immediately after edits to guarantee 0 format ERRORs.'],
  ['SKILL-RULE-L2-LAYOUT', 'COMPONENT_OVERLAP', 'L2_CONSISTENCY_LAYOUT', 'Zero Schematic Component Overlaps & Canvas Persistence',
    (c, l) => c === 'COMPONENT_OVERLAP' || c === 'PERSIST_NOT_READY' || c === 'CANVAS_CONSISTENCY_TIMEOUT' || l === 'L2_CONSISTENCY_LAYOUT',
    'Keep schematic symbol bounding boxes non-overlapping and confirm canvas persistence (`L2_CONSISTENCY_LAYOUT`) after any placement or wiring edit.'],
  ['SKILL-RULE-PCB-DRC', 'PCB_DRC', 'L3_DRC', 'Zero-Violation PCB & Schematic DRC Gate',
    (c) => c === 'PCB_DRC' || c.startsWith('PCB_DRC_') || c.startsWith('DRC_') || c === 'PCB_LAYOUT_BODY_COLLISION' || c === 'PCB_DFM_SILKSCREEN_ON_PAD' || c === 'PCB_DFM_ACUTE_ACID_TRAP',
    'Run schematic + PCB DRC (`eda_verify_board --include-pcb`) and resolve every clearance, courtyard collision, silkscreen-on-pad, and acute acid-trap ERROR before completion.'],
  ['SKILL-RULE-PCB-RATLINE', 'PCB_RATLINE', 'L3_DRC', 'Zero Unrouted Ratlines & SCH-to-PCB Netlist Sync',
    (c) => c === 'PCB_RATLINE' || c === 'PCB_UNROUTED_RATLINES' || c.startsWith('PCB_SYNC_') || c === 'NET_DISCONNECTED' || c === 'PIN_UNCONNECTED' || c === 'SHORT_CIRCUIT',
    'Verify 0 unrouted ratlines (`maxRatlines = 0`), zero shorts, and 1:1 schematic-to-PCB footprint sync after every ECO or routing change.'],
  ['SKILL-RULE-L4-SIM-I2C', 'L4_SIM_I2C', 'L4_TOPOLOGY_BOM', 'I2C Pull-Up & Physics/SPICE Timing Compliance',
    (c) => c === 'L4_SIM_I2C' || c.startsWith('SIM_'),
    'Size I2C pull-up resistors against bus capacitance (t_r ~= 0.8473 * R * C_bus, typically 2.2k-4.7k for 400kHz Fast-Mode) and confirm DC bias, RC cutoff, and active-power margins via SPICE/MNA.'],
  ['SKILL-RULE-LCSC-NOTFOUND', 'LCSC_NOTFOUND', 'L4_TOPOLOGY_BOM', 'Verified Live LCSC Part Numbers Only',
    (c) => c === 'LCSC_NOTFOUND' || c === 'LCSC_PART_NOT_FOUND',
    'Never invent or guess LCSC `C-codes`; query `eda_search_jlc_library` / `eda_verify_bom` so every BOM line binds to a real catalog part.'],
  ['SKILL-RULE-LCSC-OOS', 'LCSC_OOS', 'L4_TOPOLOGY_BOM', 'In-Stock JLCPCB Basic Part Selection',
    (c) => c === 'LCSC_OOS' || c === 'LCSC_OUT_OF_STOCK',
    'Verify live LCSC inventory (`stock > 0`) via `eda_verify_bom` and prefer in-stock JLCPCB Basic Parts to prevent SMT assembly blockers and extended feeder fees.'],
  ['SKILL-RULE-LCSC-PKG-MISMATCH', 'LCSC_PKG_MISMATCH', 'L4_TOPOLOGY_BOM', 'Footprint-to-LCSC Package Parity',
    (c) => c === 'LCSC_PKG_MISMATCH' || c === 'LCSC_PACKAGE_MISMATCH',
    'Match every component `Footprint` (e.g. `R0603`, `SOIC-8`, `QFN-32`) strictly to the physical package declared by its LCSC `C-code` in `eda_verify_bom`.'],
  ['SKILL-RULE-DECISION-VIOLATION', 'DECISION_VIOLATION', 'L4_TOPOLOGY_BOM', 'Pre-Write Decision Ledger & Immutable Zone Guard',
    (c) => c === 'DECISION_VIOLATION' || c === 'BLOCKED_BY_DECISION_GATE' || c === 'BOM_VALUE_MISMATCH' || c === 'BOM_SUPPLIER_MISMATCH',
    'Call `eda_check_decisions` with `proposedMutation` BEFORE editing `.esch2`/`.epcb2`; never alter locked designators, immutable nets, or approved BOM specs without supersession.'],
  ['SKILL-RULE-DFM-PNP-BOUNDS', 'DFM_PNP_OUT_OF_BOUNDS', 'L4_TOPOLOGY_BOM', 'Pick&Place Centroids Inside Closed Board Outline',
    (c) => c === 'DFM_PNP_OUT_OF_BOUNDS' || c === 'DFM_DRILL_OUT_OF_BOUNDS' || c === 'DFM_OUTLINE_INVALID' || c === 'DFM_BOARD_SIZE_EXCEEDED' || c.startsWith('DFM_PNP_'),
    'Ensure every Pick&Place centroid (`Mid X`/`Mid Y`) and drill hole lies strictly inside the closed Gerber `BoardOutline` (`.GKO`/`.GM1`) with numeric coordinates and unique designators.'],
  ['SKILL-RULE-DFM-DRILL-MIN', 'DFM_DRILL_TOO_SMALL', 'L4_TOPOLOGY_BOM', 'JLCPCB Minimum Drill Diameter Floor (>= 0.15mm)',
    (c) => c === 'DFM_DRILL_TOO_SMALL',
    'Keep all Excellon PTH/NPTH pad and via drill diameters >= 0.15mm (JLCPCB floor; >= 0.20mm recommended for standard 2-layer boards).'],
  ['SKILL-RULE-FAB-DNP-PNP', 'FAB_DNP_IN_PNP', 'L4_TOPOLOGY_BOM', 'Exclude DNP Parts from Pick&Place & Verify Fab Pack',
    (c) => c === 'FAB_DNP_IN_PNP' || c === 'PCB_FAB_DNP_IN_PNP' || c.startsWith('PCB_FAB_') || c.startsWith('MFG_EXPORT_MISSING_'),
    'Exclude all `DNP` (Do Not Populate) components from `pick-and-place.csv` SMT export and verify complete Gerber + Excellon + PnP archive output.'],
  ['SKILL-RULE-BOM-DERATING', 'BOM_CAP_DERATING', 'L4_TOPOLOGY_BOM', 'MLCC Voltage & Resistor Power Derating Margin',
    (c) => c === 'BOM_CAP_DERATING' || c === 'BOM_CAP_VOLTAGE_DERATING' || c === 'BOM_RES_POWER_DERATING' || c === 'BOM_EXTENDED_SMT_LIMIT' || c === 'LCSC_CATALOG_CAP_DERATING',
    'Enforce >= 2x DC voltage derating on ceramic capacitors (e.g. >= 10V rated MLCC on 3.3V/5V rails) and >= 2x power derating on resistors.'],
  ['SKILL-RULE-PIN-CONTRACT', 'PIN_CONTRACT_MISMATCH', 'L4_TOPOLOGY_BOM', 'Schematic-to-Firmware Pin Contract & Cross-Sheet Continuity',
    (c) => c === 'PIN_CONTRACT_MISMATCH' || c.startsWith('PIN_CONTRACT_') || c.startsWith('HIERARCHY_'),
    'Keep MCU GPIO/peripheral pin-to-net bindings synchronized with the firmware pin contract header and verify matching hierarchical cross-sheet ports.'],
  ['SKILL-RULE-PCB-PI-RAIL', 'PCB_PI_NARROW_POWER_RAIL', 'L4_TOPOLOGY_BOM', 'Power Rail IPC-2221 Width & SI/PI Routing Hygiene',
    (c) => c === 'PCB_PI_NARROW_POWER_RAIL' || c.startsWith('PCB_PI_') || c.startsWith('PCB_SI_'),
    'Route power rails (`VCC`, `3V3`, `5V`, `VBUS`, `GND`) >= 0.30mm (or IPC-2221 ampacity width + solid ground pours), keep decoupling caps close to IC pins, and avoid split reference plane crossings.'],
];

function hasIdentifierToken(markdown: string, token: string): boolean {
  const clean = token.trim();
  if (!clean) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i').test(markdown);
}

function collectActionableCodes(run: SkillRunOutcome): Set<string> {
  const codes = new Set<string>();
  for (const layer of run.layers) {
    for (const f of layer.findings) if (f.severity !== 'info') codes.add(f.code || layer.layer);
  }
  for (const f of run.findings ?? []) if (f.severity !== 'info') codes.add(f.code || f.layer);
  return codes;
}

function isNonDecisive(run: SkillRunOutcome): boolean {
  return (
    run.verdict === 'ERROR' ||
    run.verdict === 'INCONCLUSIVE' ||
    Boolean(run.timedOut) ||
    run.exitCode === 127 ||
    run.exitCode === 126 ||
    Boolean(run.infraError) ||
    run.layers.some((l) => l.verdict === 'ERROR')
  );
}

function sortLayers(layers: Iterable<string>): string[] {
  return [...new Set(layers)].sort((a, b) => {
    const ia = LAYER_ORDER.indexOf(a);
    const ib = LAYER_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

export function compareSkillAbRuns(
  baseline: SkillRunOutcome,
  withSkill: SkillRunOutcome,
  skillMeta: SkillMeta,
): SkillAbComparison {
  const scoreDelta = Number((withSkill.score - baseline.score).toFixed(1));
  const durationDeltaMs = Math.round(withSkill.durationMs - baseline.durationMs);
  const baseLayers = new Map(baseline.layers.map((l) => [l.layer as string, l.verdict]));
  const skillLayers = new Map(withSkill.layers.map((l) => [l.layer as string, l.verdict]));
  const layersFixed: string[] = [];
  const layersRegressed: string[] = [];
  for (const lid of sortLayers([...baseLayers.keys(), ...skillLayers.keys()])) {
    const bv = baseLayers.get(lid);
    const sv = skillLayers.get(lid);
    if (bv === 'FAIL' && sv === 'PASS') layersFixed.push(lid);
    else if (bv === 'PASS' && sv === 'FAIL') layersRegressed.push(lid);
  }

  const baseCodes = collectActionableCodes(baseline);
  const skillCodes = collectActionableCodes(withSkill);
  const findingsResolved = [...baseCodes].filter((c) => !skillCodes.has(c)).sort();
  const findingsIntroduced = [...skillCodes].filter((c) => !baseCodes.has(c)).sort();

  let verdict: SkillAbVerdict = 'SKILL_NEUTRAL';
  let summary = `No decisive net change (baseline=${baseline.verdict}/${baseline.score}, with-skill=${withSkill.verdict}/${withSkill.score}).`;
  if (isNonDecisive(baseline) || isNonDecisive(withSkill)) {
    verdict = 'INFRA_ERROR';
    const reasons: string[] = [];
    if (baseline.infraError) reasons.push(`baseline=${baseline.infraError}`);
    else if (baseline.timedOut) reasons.push('baseline=TIMEOUT');
    else if (baseline.exitCode === 127 || baseline.exitCode === 126) reasons.push(`baseline=exit(${baseline.exitCode})`);
    if (withSkill.infraError) reasons.push(`with-skill=${withSkill.infraError}`);
    else if (withSkill.timedOut) reasons.push('with-skill=TIMEOUT');
    else if (withSkill.exitCode === 127 || withSkill.exitCode === 126) reasons.push(`with-skill=exit(${withSkill.exitCode})`);
    const detail = reasons.length > 0 ? ` [${reasons.join('; ')}]` : '';
    summary = `Isolated as INFRA_ERROR (INV-NDD-2): baseline=${baseline.verdict}, with-skill=${withSkill.verdict}${detail}.`;
  } else if (baseline.verdict === 'FAIL' && withSkill.verdict === 'PASS') {
    verdict = 'SKILL_IMPROVED';
    summary = `Skill lifted run from FAIL (${baseline.score}) to PASS (${withSkill.score}), Δscore=+${scoreDelta}.`;
  } else if (baseline.verdict === 'PASS' && withSkill.verdict === 'FAIL') {
    verdict = 'SKILL_REGRESSED';
    summary = `Skill regressed run from PASS (${baseline.score}) to FAIL (${withSkill.score}), Δscore=${scoreDelta}.`;
  } else if (scoreDelta < 0 || (layersRegressed.length > 0 && layersFixed.length === 0)) {
    verdict = 'SKILL_REGRESSED';
    summary = `Skill regressed score/layers (${baseline.score} → ${withSkill.score}, regressed=[${layersRegressed.join(', ')}]).`;
  } else if ((scoreDelta > 0 || layersFixed.length > 0) && layersRegressed.length === 0) {
    verdict = 'SKILL_IMPROVED';
    summary = `Skill improved score/layers (${baseline.score} → ${withSkill.score}, fixed=[${layersFixed.join(', ')}]).`;
  } else if (scoreDelta === 0 && layersRegressed.length === 0 && findingsResolved.length > 0 && findingsIntroduced.length === 0) {
    verdict = 'SKILL_IMPROVED';
    summary = `Skill resolved ${findingsResolved.length} finding(s): ${findingsResolved.join(', ')}.`;
  } else if (scoreDelta === 0 && layersFixed.length === 0 && findingsIntroduced.length > 0 && findingsResolved.length === 0) {
    verdict = 'SKILL_REGRESSED';
    summary = `Skill introduced ${findingsIntroduced.length} finding(s): ${findingsIntroduced.join(', ')}.`;
  }

  return {
    skill: { ...skillMeta }, verdict, baseline, withSkill, scoreDelta, durationDeltaMs,
    layersFixed, layersRegressed, findingsResolved, findingsIntroduced, summary,
  };
}

export function synthesizeSkillPatchSuggestions(
  failures: SkillFailureEvidence[],
  currentSkillMarkdown: string,
): { suggestions: SkillPatchSuggestion[]; patchMarkdown: string } {
  const buckets = new Map<string, {
    ruleId: string; code: string; layer: string; title: string; ruleMarkdown: string;
    matchedCodes: Set<string>; evidenceCount: number; sampleMessages: string[];
    locations: Set<string>; taskIds: Set<string>;
  }>();

  for (const f of failures) {
    const rawCode = f.code.trim().toUpperCase();
    if (!rawCode) continue;
    const tpl = RULE_TEMPLATES.find((t) => t[4](rawCode, f.layer));
    const ruleId = tpl ? tpl[0] : `SKILL-RULE-${rawCode.replace(/[^A-Z0-9]+/g, '-')}`;
    const b = buckets.get(ruleId) ?? {
      ruleId,
      code: tpl ? tpl[1] : rawCode,
      layer: tpl ? tpl[2] : f.layer,
      title: tpl ? tpl[3] : `Resolve Verifier Rule ${rawCode}`,
      ruleMarkdown: tpl
        ? tpl[5]
        : `Remediate \`${rawCode}\` violations in \`${f.layer}\` (${f.message.trim() || 'verify deterministically before finishing'}).`,
      matchedCodes: new Set<string>(),
      evidenceCount: 0,
      sampleMessages: [],
      locations: new Set<string>(),
      taskIds: new Set<string>(),
    };
    b.evidenceCount += 1;
    b.matchedCodes.add(rawCode);
    if (b.sampleMessages.length < 3 && f.message.trim()) b.sampleMessages.push(f.message.trim());
    if (f.location?.trim()) b.locations.add(f.location.trim());
    if (f.taskId?.trim()) b.taskIds.add(f.taskId.trim());
    buckets.set(ruleId, b);
  }

  const suggestions: SkillPatchSuggestion[] = [];
  for (const b of buckets.values()) {
    if ([b.ruleId, b.code, ...b.matchedCodes].some((tok) => hasIdentifierToken(currentSkillMarkdown, tok))) continue;
    suggestions.push({
      ruleId: b.ruleId, marker: b.ruleId, code: b.code, matchedCodes: [...b.matchedCodes].sort(),
      layer: b.layer, title: b.title, ruleMarkdown: b.ruleMarkdown, evidenceCount: b.evidenceCount,
      sampleMessages: b.sampleMessages, locations: [...b.locations].sort(), taskIds: [...b.taskIds].sort(),
    });
  }
  suggestions.sort((a, b) => b.evidenceCount - a.evidenceCount || a.code.localeCompare(b.code));

  if (suggestions.length === 0) {
    return {
      suggestions,
      patchMarkdown: '## Verifier-Guided Skill Patch\n\nNo new rules suggested (all observed failure codes are already covered in `SKILL.md` or zero failures occurred).\n',
    };
  }
  const lines = ['## Verifier-Guided Skill Patch', '', `<!-- eda-bench:skill-patch rules=${suggestions.length} -->`, ''];
  for (const s of suggestions) {
    lines.push(
      `### [${s.marker}] ${s.title}`,
      `- **Trigger Codes**: ${s.matchedCodes.map((c) => `\`${c}\``).join(', ')} (canonical: \`${s.code}\`, evidence: ${s.evidenceCount}, layer: \`${s.layer}\`)`,
      `- **Rule**: ${s.ruleMarkdown}`,
    );
    if (s.locations.length > 0) lines.push(`- **Locations**: ${s.locations.map((l) => `\`${l}\``).join(', ')}`);
    if (s.sampleMessages[0]) lines.push(`- **Evidence**: ${s.sampleMessages[0]}`);
    lines.push('');
  }
  return { suggestions, patchMarkdown: `${lines.join('\n').trimEnd()}\n` };
}

export function renderSkillAbMarkdown(report: SkillEvolutionReport): string {
  const { comparison: c } = report;
  const fmt = (n: number, u = ''): string => `${n > 0 ? '+' : ''}${n}${u}`;
  const badge = c.verdict === 'SKILL_IMPROVED' ? '✅ SKILL_IMPROVED' : c.verdict === 'SKILL_REGRESSED' ? '❌ SKILL_REGRESSED' : c.verdict === 'INFRA_ERROR' ? '⚠️ INFRA_ERROR' : '➖ SKILL_NEUTRAL';
  const baseMap = new Map(c.baseline.layers.map((l) => [l.layer as string, l.verdict]));
  const skillMap = new Map(c.withSkill.layers.map((l) => [l.layer as string, l.verdict]));

  const lines = [
    `# EDA-Bench Skill A/B Benchmark · ${c.skill.name}`,
    '',
    `- **Verdict**: ${badge} — ${c.summary}`,
    `- **Skill**: \`${c.skill.path}\`${c.skill.sha256 ? ` (\`sha256:${c.skill.sha256.slice(0, 12)}\`)` : ''}`,
    `- **Agent**: \`${report.agentId}\` · **Project**: \`${report.projectPath}\``,
    '',
    '## A/B Scorecard',
    '',
    '| Metric | Baseline (No Skill) | With Skill | Delta (Δ) |',
    '|---|---:|---:|---:|',
    `| Verdict | ${c.baseline.verdict} | **${c.withSkill.verdict}** | ${c.verdict} |`,
    `| Score | ${c.baseline.score} | **${c.withSkill.score}** | ${fmt(c.scoreDelta)} |`,
    `| Duration | ${c.baseline.durationMs} ms | ${c.withSkill.durationMs} ms | ${fmt(c.durationDeltaMs, ' ms')} |`,
    `| Actionable Findings | ${collectActionableCodes(c.baseline).size} | ${collectActionableCodes(c.withSkill).size} | -${c.findingsResolved.length} / +${c.findingsIntroduced.length} |`,
    '',
    '## Layer Diff (L1–L5)',
    '',
    '| Layer | Baseline | With Skill | Status |',
    '|---|---|---|---|',
  ];
  for (const lid of sortLayers([...baseMap.keys(), ...skillMap.keys()])) {
    const bv = baseMap.get(lid) ?? '—';
    const sv = skillMap.get(lid) ?? '—';
    const status = bv === 'ERROR' || sv === 'ERROR' ? 'INFRA_ERROR' : bv === 'FAIL' && sv === 'PASS' ? 'FIXED' : bv === 'PASS' && sv === 'FAIL' ? 'REGRESSED' : 'UNCHANGED';
    lines.push(`| \`${lid}\` | ${bv} | ${sv} | **${status}** |`);
  }
  const fmtList = (xs: string[]): string => (xs.length > 0 ? xs.map((x) => `\`${x}\``).join(', ') : 'none');
  lines.push(
    '',
    `- **Layers Fixed**: ${fmtList(c.layersFixed)} · **Layers Regressed**: ${fmtList(c.layersRegressed)}`,
    `- **Findings Resolved**: ${fmtList(c.findingsResolved)} · **Findings Introduced**: ${fmtList(c.findingsIntroduced)}`,
    '',
    report.patchMarkdown.trimEnd(),
    '',
  );
  return lines.join('\n');
}
