import {
  REFERENCE_BOARD_CONTRACTS,
  type BoardTruthComponent,
  type ReferenceBoardContract,
} from './board-contracts.js';
import type { BoardVisionAnalysis, VisionComponent } from './board-vision.js';
import type { LcscCatalogPart } from './sim-types.js';

export { REFERENCE_BOARD_CONTRACTS, type BoardTruthComponent, type ReferenceBoardContract };

export type ReconcileItemStatus = 'MATCHED' | 'MISMATCH' | 'UNVERIFIED' | 'EXTRA';

export interface BomReconcileItem {
  designator: string;
  expectedValue: string;
  expectedFootprint: string;
  expectedLcsc?: string;
  status: ReconcileItemStatus;
  observedMarking?: string;
  observedPackage?: string;
  confidence?: number;
  bboxNorm?: [number, number, number, number];
  lcscMatch?: LcscCatalogPart | null;
  note: string;
}

export interface BomReconciliationReport {
  totalExpected: number;
  matchedCount: number;
  mismatchCount: number;
  unverifiedCount: number;
  extraObservedCount: number;
  coveragePct: number;
  items: BomReconcileItem[];
  suspectedDefectsCount: number;
  summary: string;
}

export interface UnifiedStageSummary {
  stage: 'design_audit' | 'lcsc_truth' | 'decision_guard' | 'pr_diff' | 'real_board_aoi';
  label: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'PENDING';
  headline: string;
  detail: string;
}

export interface UnifiedBoardScorecard {
  workspaceId: string;
  boardName: string;
  overallGate: 'READY' | 'ACTION_REQUIRED' | 'IN_PROGRESS';
  compositeScore: number | null;
  completedStages: number;
  totalStages: number;
  blockingIssues: string[];
  stages: UnifiedStageSummary[];
  agentFixPrompt: string;
}

function normToken(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

/**
 * Formats the Workspace's real BOM into a concise, structured checklist injected
 * directly into the VLM prompt so visual inspection checks exact board parts.
 */
export function formatExpectedBomForVisionPrompt(expectedBom: BoardTruthComponent[]): string {
  if (!expectedBom.length) return '';
  return expectedBom
    .slice(0, 35)
    .map((c) => {
      const marks = c.expectedMarkings?.length ? ` | 预期丝印=${c.expectedMarkings.join('/')}` : '';
      const lcsc = c.lcscCode ? ` | LCSC=${c.lcscCode}` : '';
      return `- ${c.designator}: ${c.value} (${c.footprint})${lcsc}${marks}`;
    })
    .join('\n');
}

function evaluateComponentMatch(
  expected: BoardTruthComponent,
  observed: VisionComponent,
): { score: number; desMatched: boolean; markingMatched: boolean } {
  const obsDes = normToken(observed.designatorGuess || '');
  const expDes = normToken(expected.designator);
  const desMatched = Boolean(obsDes && expDes && obsDes === expDes);

  const obsMark = normToken(observed.silkscreenMarking || '');
  const obsNotes = normToken(observed.notes || '');
  const candidates = [...(expected.expectedMarkings ?? []), expected.value]
    .map((t) => normToken(t))
    .filter((t) => t.length >= 3);

  let markingMatched = false;
  let score = desMatched ? 50 : 0;

  for (const tok of candidates) {
    if (obsMark && (obsMark.includes(tok) || tok.includes(obsMark))) {
      markingMatched = true;
      score += 60;
      break;
    }
    if (obsNotes && obsNotes.includes(tok)) {
      markingMatched = true;
      score += 35;
      break;
    }
  }
  if (expected.category && observed.category && expected.category === observed.category) {
    score += 5;
  }
  return { score, desMatched, markingMatched };
}

/**
 * Deterministic BOM-to-Real-Board Reconciliation Engine (pure, zero I/O — INV-SDD-1).
 * Cross-checks every component extracted from the board's `.eprj3` or Reference Contract
 * against visual detections from DSLR photography + live LCSC catalog hits.
 */
export function reconcileBomWithVision(
  expectedBom: BoardTruthComponent[],
  analysis: BoardVisionAnalysis,
  lcscMatches: Array<{ silkscreenMarking: string; matches: LcscCatalogPart[] }>,
): BomReconciliationReport {
  const lcscMap = new Map<string, LcscCatalogPart | null>();
  for (const m of lcscMatches) lcscMap.set(m.silkscreenMarking, m.matches[0] ?? null);

  const usedObserved = new Set<number>();
  const items: BomReconcileItem[] = [];

  for (const exp of expectedBom) {
    let bestIdx = -1;
    let best = { score: 0, desMatched: false, markingMatched: false };
    for (let i = 0; i < analysis.detectedComponents.length; i++) {
      if (usedObserved.has(i)) continue;
      const ev = evaluateComponentMatch(exp, analysis.detectedComponents[i]!);
      if (ev.score > best.score) {
        best = ev;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0 && (best.markingMatched || best.desMatched)) {
      usedObserved.add(bestIdx);
      const obs = analysis.detectedComponents[bestIdx]!;
      const isMismatch = best.desMatched && !best.markingMatched;
      items.push({
        designator: exp.designator,
        expectedValue: exp.value,
        expectedFootprint: exp.footprint,
        expectedLcsc: exp.lcscCode,
        status: isMismatch ? 'MISMATCH' : 'MATCHED',
        observedMarking: obs.silkscreenMarking,
        observedPackage: obs.packageGuess,
        confidence: obs.confidence,
        bboxNorm: obs.bboxNorm,
        lcscMatch: lcscMap.get(obs.silkscreenMarking) ?? null,
        note: isMismatch
          ? `位号 ${exp.designator} 实拍丝印 "${obs.silkscreenMarking}" 与预期 "${exp.value}" 不符，请复核是否错件。`
          : `实拍已核验：丝印 "${obs.silkscreenMarking}"（置信度 ${Math.round((obs.confidence ?? 0.75) * 100)}%）。`,
      });
    } else {
      items.push({
        designator: exp.designator,
        expectedValue: exp.value,
        expectedFootprint: exp.footprint,
        expectedLcsc: exp.lcscCode,
        status: 'UNVERIFIED',
        note: '当前视野/切片未确认到该器件（可能不在当前 ROI 框内、位于背面、或存在漏贴）。',
      });
    }
  }

  for (let i = 0; i < analysis.detectedComponents.length; i++) {
    if (usedObserved.has(i)) continue;
    const obs = analysis.detectedComponents[i]!;
    items.push({
      designator: obs.designatorGuess || `OBS-${i + 1}`,
      expectedValue: '（当前 BOM 未登记）',
      expectedFootprint: '-',
      status: 'EXTRA',
      observedMarking: obs.silkscreenMarking,
      observedPackage: obs.packageGuess,
      confidence: obs.confidence,
      bboxNorm: obs.bboxNorm,
      lcscMatch: lcscMap.get(obs.silkscreenMarking) ?? null,
      note: obs.notes || '实板照片中额外识别到的器件，建议核对是否需补录进 BOM。',
    });
  }

  const matchedCount = items.filter((i) => i.status === 'MATCHED').length;
  const mismatchCount = items.filter((i) => i.status === 'MISMATCH').length;
  const unverifiedCount = items.filter((i) => i.status === 'UNVERIFIED').length;
  const extraObservedCount = items.filter((i) => i.status === 'EXTRA').length;
  const totalExpected = expectedBom.length;
  const coveragePct = totalExpected > 0 ? Math.round((matchedCount / totalExpected) * 100) : 0;

  return {
    totalExpected,
    matchedCount,
    mismatchCount,
    unverifiedCount,
    extraObservedCount,
    coveragePct,
    items,
    suspectedDefectsCount: analysis.suspectedDefects.length,
    summary:
      totalExpected > 0
        ? `BOM 核销 ${matchedCount}/${totalExpected} (${coveragePct}%) · 疑似错件 ${mismatchCount} · 未核验 ${unverifiedCount} · 额外识别 ${extraObservedCount} · 工艺异常 ${analysis.suspectedDefects.length}`
        : `无预设 BOM，纯实板盘点识别 ${extraObservedCount} 颗器件 · 工艺异常 ${analysis.suspectedDefects.length}`,
  };
}

/**
 * Computes the single Unified Board Scorecard across Design, Supply Chain, Decision Locks,
 * PR Diff, and Real-Board Photo Reconciliation, plus an actionable AI Agent Fix Brief.
 */
export function computeUnifiedBoardScorecard(input: {
  workspaceId: string;
  boardName: string;
  kind: 'eprj3' | 'gerber' | 'real_board_contract';
  designAudit?: {
    verdict: string;
    score: number;
    componentCount: number;
    netCount: number;
    ledgerVerified: boolean;
    failingLayers: string[];
  };
  lcscTruth?: {
    verifiedCount: number;
    totalWithLcsc: number;
    outOfStockCount: number;
    notFoundCount: number;
    packageMismatchCount: number;
    estimatedBoardBomUsd: number;
  };
  decisionCheck?: {
    blocked: boolean;
    activeRules: number;
    violationMessages: string[];
  };
  prDiff?: {
    gateVerdict: string;
    scoreDelta: number;
    summary: string;
  };
  realBoardReconcile?: BomReconciliationReport;
}): UnifiedBoardScorecard {
  const stages: UnifiedStageSummary[] = [];
  const blockingIssues: string[] = [];

  if (input.kind === 'real_board_contract') {
    stages.push({
      stage: 'design_audit',
      label: '① 设计稿五层验证 (L1–L5)',
      status: 'PENDING',
      headline: '实板契约模式',
      detail: '已加载参考硬件 BOM 契约；导入 .eprj3 后自动升级完整五层电路验证。',
    });
  } else if (input.designAudit) {
    const ok = input.designAudit.verdict === 'PASS';
    stages.push({
      stage: 'design_audit',
      label: '① 设计稿五层验证 (L1–L5)',
      status: ok ? 'PASS' : 'FAIL',
      headline: `${input.designAudit.verdict} (${input.designAudit.score}/100)`,
      detail: `器件 ${input.designAudit.componentCount} · 网络 ${input.designAudit.netCount} · 账本${input.designAudit.ledgerVerified ? '已验签' : '异常'}`,
    });
    if (!ok) {
      blockingIssues.push(
        `[设计稿未通过] ${input.designAudit.verdict} (${input.designAudit.score}/100)，失败层：${input.designAudit.failingLayers.join(', ') || '详见证书'}`,
      );
    }
  } else {
    stages.push({
      stage: 'design_audit',
      label: '① 设计稿五层验证 (L1–L5)',
      status: 'PENDING',
      headline: '待运行',
      detail: '点击「① 一键跑设计验证 + 抽真值」提取 BOM/网表/叠层/@tracespace 实景图。',
    });
  }

  if (input.lcscTruth) {
    const bad = input.lcscTruth.notFoundCount + input.lcscTruth.outOfStockCount + input.lcscTruth.packageMismatchCount;
    stages.push({
      stage: 'lcsc_truth',
      label: '② 立创商城 BOM 真值',
      status: bad === 0 ? 'PASS' : 'FAIL',
      headline: bad === 0 ? `${input.lcscTruth.verifiedCount}/${input.lcscTruth.totalWithLcsc} 在售 · \$${input.lcscTruth.estimatedBoardBomUsd.toFixed(4)}` : `${bad} 项供应链异常`,
      detail: `不存在 ${input.lcscTruth.notFoundCount} · 缺货 ${input.lcscTruth.outOfStockCount} · 封装失配 ${input.lcscTruth.packageMismatchCount}`,
    });
    if (bad > 0) blockingIssues.push(`[立创 BOM 异常] 不存在=${input.lcscTruth.notFoundCount}，缺货=${input.lcscTruth.outOfStockCount}，封装失配=${input.lcscTruth.packageMismatchCount}`);
  } else {
    stages.push({ stage: 'lcsc_truth', label: '② 立创商城 BOM 真值', status: 'PENDING', headline: '待核验', detail: '随设计验证自动联查库存、单价与 Basic 替代。' });
  }

  if (input.decisionCheck) {
    stages.push({
      stage: 'decision_guard',
      label: '③ 决策防误改护栏 (memfw)',
      status: input.decisionCheck.blocked ? 'FAIL' : 'PASS',
      headline: input.decisionCheck.blocked ? `拦截 ${input.decisionCheck.violationMessages.length} 项违规` : `通过（${input.decisionCheck.activeRules} 条锁定）`,
      detail: input.decisionCheck.blocked ? input.decisionCheck.violationMessages.slice(0, 2).join('；') : '所有锁定器件/阻容值/网络未被破坏。',
    });
    if (input.decisionCheck.blocked) {
      for (const msg of input.decisionCheck.violationMessages) blockingIssues.push(`[决策锁拦截] ${msg}`);
    }
  } else {
    stages.push({ stage: 'decision_guard', label: '③ 决策防误改护栏 (memfw)', status: 'PENDING', headline: '待校验', detail: '可在 BOM 表一键锁定关键器件防止 AI 修 B 破 A。' });
  }

  if (input.prDiff) {
    const bad = input.prDiff.gateVerdict === 'REGRESSION' || input.prDiff.gateVerdict === 'ERROR';
    stages.push({
      stage: 'pr_diff',
      label: '④ 改版 PR 回归门禁',
      status: bad ? 'FAIL' : 'PASS',
      headline: `${input.prDiff.gateVerdict} (Δ${input.prDiff.scoreDelta >= 0 ? '+' : ''}${input.prDiff.scoreDelta})`,
      detail: input.prDiff.summary,
    });
    if (bad) blockingIssues.push(`[PR 改版退化] ${input.prDiff.gateVerdict}: ${input.prDiff.summary}`);
  } else {
    stages.push({ stage: 'pr_diff', label: '④ 改版 PR 回归门禁', status: 'PENDING', headline: '可选（改版触发）', detail: '对比新旧两版网表、BOM、PCB 红绿叠加与禁改区。' });
  }

  if (input.realBoardReconcile) {
    const r = input.realBoardReconcile;
    const hasErr = r.mismatchCount > 0 || r.suspectedDefectsCount > 0;
    stages.push({
      stage: 'real_board_aoi',
      label: '⑤ 单反实板照片逐件核销',
      status: hasErr ? 'FAIL' : r.matchedCount > 0 ? 'PASS' : 'WARN',
      headline: `${r.matchedCount}/${r.totalExpected} 核销 (${r.coveragePct}%)`,
      detail: r.summary,
    });
    if (hasErr) blockingIssues.push(`[实板核销异常] 疑似错件=${r.mismatchCount}，疑似焊接/贴片缺陷=${r.suspectedDefectsCount}`);
  } else {
    stages.push({ stage: 'real_board_aoi', label: '⑤ 单反实板照片逐件核销', status: 'PENDING', headline: '待上传单反实板图', detail: '上传实板高清照片后自动调用本工作区 BOM 逐件核销。' });
  }

  const completedStages = stages.filter((s) => s.status !== 'PENDING').length;
  const passedStages = stages.filter((s) => s.status === 'PASS').length;
  const overallGate: UnifiedBoardScorecard['overallGate'] =
    blockingIssues.length > 0 ? 'ACTION_REQUIRED' : passedStages >= 1 ? 'READY' : 'IN_PROGRESS';

  // Unified Composite Engineering Score: couples 5-layer structural score with supply-chain,
  // memfw decision guard, PR regression, and real-board AOI penalties so ACTION_REQUIRED never shows 100/100.
  let compositeScore: number | null = null;
  if (completedStages > 0) {
    let base = input.designAudit ? input.designAudit.score : 100;
    if (input.lcscTruth) {
      base -= Math.min(35, input.lcscTruth.notFoundCount * 15);
      base -= Math.min(20, input.lcscTruth.outOfStockCount * 8);
      base -= Math.min(24, input.lcscTruth.packageMismatchCount * 12);
    }
    if (input.decisionCheck?.blocked) base -= 25;
    if (input.prDiff && (input.prDiff.gateVerdict === 'REGRESSION' || input.prDiff.gateVerdict === 'ERROR')) base -= 20;
    if (input.realBoardReconcile) {
      base -= Math.min(30, (input.realBoardReconcile.mismatchCount + input.realBoardReconcile.suspectedDefectsCount) * 15);
    }
    compositeScore = Math.max(0, Math.min(100, Math.round(base)));
  }

  const agentFixPrompt = [
    `# EDA-Bench 工程验证修复任务包 · ${input.boardName}`,
    `工作区 ID: ${input.workspaceId}`,
    `当前总门禁状态: ${overallGate}（已完成 ${completedStages}/${stages.length} 项工程验证${compositeScore !== null ? ` · 综合工程分 ${compositeScore}/100` : ''}）`,
    '',
    blockingIssues.length > 0 ? '## 需要立即修复的阻塞项' : '## 当前无阻塞项（可继续补充实板核销或锁规则）',
    ...(blockingIssues.length > 0 ? blockingIssues.map((b, i) => `${i + 1}. ${b}`) : ['- 所有已执行验证环节全部通过。']),
    '',
    '## 给 AI Agent / 工程师的下一步指令',
    '1. 严格遵守 memfw 决策账本中的锁定器件，禁止为修当前问题而擅自删改已锁定器件/网络。',
    '2. 修改完成后重新通过 `eda-bench audit` 或 Studio 工作区复测，确认全部阻塞项归零。',
  ].join('\n');

  return {
    workspaceId: input.workspaceId,
    boardName: input.boardName,
    overallGate,
    compositeScore,
    completedStages,
    totalStages: stages.length,
    blockingIssues,
    stages,
    agentFixPrompt,
  };
}
