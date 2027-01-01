import { z } from 'zod';

const finiteNum = z.number().finite();

const SkillMetaSchema = z.object({
  name: z.string().trim().min(1),
  path: z.string().trim().min(1),
  sha256: z.string().trim().optional(),
});

const SkillRunArmSchema = z.object({
  arm: z.enum(['baseline', 'with-skill']).optional(),
  verdict: z.string().trim().min(1),
  score: finiteNum,
  durationMs: finiteNum.nonnegative(),
  exitCode: z.number().int().optional(),
  timedOut: z.boolean().optional(),
  inputTokens: finiteNum.nonnegative().optional(),
  outputTokens: finiteNum.nonnegative().optional(),
  modifiedFiles: z.array(z.string()).optional(),
  summary: z.string().optional(),
});

const SuggestionSchema = z.object({
  ruleId: z.string().trim().min(1),
  marker: z.string().optional(),
  code: z.string().trim().min(1),
  matchedCodes: z.array(z.string()).default([]),
  layer: z.string().trim().min(1),
  title: z.string().trim().min(1),
  ruleMarkdown: z.string().trim().min(1),
  evidenceCount: finiteNum.nonnegative().default(1),
  sampleMessages: z.array(z.string()).default([]),
  locations: z.array(z.string()).default([]),
  taskIds: z.array(z.string()).default([]),
});

const ComparisonSchema = z.object({
  verdict: z.enum(['SKILL_IMPROVED', 'SKILL_NEUTRAL', 'SKILL_REGRESSED', 'INFRA_ERROR']),
  scoreDelta: finiteNum,
  durationDeltaMs: finiteNum,
  layersFixed: z.array(z.string()).default([]),
  layersRegressed: z.array(z.string()).default([]),
  findingsResolved: z.array(z.string()).default([]),
  findingsIntroduced: z.array(z.string()).default([]),
  summary: z.string().trim().min(1),
  skill: SkillMetaSchema.optional(),
  baseline: SkillRunArmSchema.optional(),
  withSkill: SkillRunArmSchema.optional(),
});

const SkillAbRawSchema = z.object({
  schemaVersion: z.enum(['eda-bench.skill-ab/v1', 'eda-bench.skill-eval/v1']),
  generatedAt: z.string().trim().min(1).optional(),
  timestamp: z.string().trim().min(1).optional(),
  agentId: z.string().trim().min(1),
  taskOrBoard: z.string().trim().min(1).optional(),
  taskId: z.string().trim().nullable().optional(),
  projectPath: z.string().trim().min(1).optional(),
  cliVersion: z.string().trim().optional(),
  skillMeta: SkillMetaSchema.optional(),
  baseline: SkillRunArmSchema.optional(),
  withSkill: SkillRunArmSchema.optional(),
  comparison: ComparisonSchema,
  suggestions: z.array(SuggestionSchema).default([]),
  patchMarkdown: z.string().optional(),
});

export type ParsedSkillMeta = z.infer<typeof SkillMetaSchema>;
export type ParsedSkillRunArm = Omit<z.infer<typeof SkillRunArmSchema>, 'arm'> & { arm: 'baseline' | 'with-skill' };
export type ParsedSkillPatchSuggestion = z.infer<typeof SuggestionSchema>;
export type ParsedSkillAbComparison = Omit<z.infer<typeof ComparisonSchema>, 'skill' | 'baseline' | 'withSkill'>;

export interface ParsedSkillAbReport {
  schemaVersion: 'eda-bench.skill-ab/v1' | 'eda-bench.skill-eval/v1';
  generatedAt: string;
  agentId: string;
  taskOrBoard: string;
  cliVersion: string;
  skillMeta: ParsedSkillMeta;
  baseline: ParsedSkillRunArm;
  withSkill: ParsedSkillRunArm;
  comparison: ParsedSkillAbComparison;
  suggestions: ParsedSkillPatchSuggestion[];
  patchMarkdown?: string;
}

/**
 * Pure Zod-validated parser for `reports/skill-benchmark-ab.json` (INV-SDD-1, zero I/O).
 * Returns `null` gracefully for missing, malformed, or schema-incompatible payloads.
 */
export function parseSkillAbJson(rawJson: string | null | undefined): ParsedSkillAbReport | null {
  if (!rawJson || !rawJson.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const res = SkillAbRawSchema.safeParse(parsed);
  if (!res.success) return null;
  const d = res.data;
  const skillMeta = d.skillMeta ?? d.comparison.skill;
  const baseRaw = d.baseline ?? d.comparison.baseline;
  const skillRaw = d.withSkill ?? d.comparison.withSkill;
  const generatedAt = d.generatedAt ?? d.timestamp;
  const taskOrBoard = d.taskOrBoard ?? d.taskId ?? d.projectPath;
  if (!skillMeta || !baseRaw || !skillRaw || !generatedAt || !taskOrBoard) return null;

  const { skill: _s, baseline: _b, withSkill: _w, ...comparison } = d.comparison;
  return {
    schemaVersion: d.schemaVersion,
    generatedAt,
    agentId: d.agentId,
    taskOrBoard,
    cliVersion: d.cliVersion || 'unknown',
    skillMeta,
    baseline: { ...baseRaw, arm: 'baseline' },
    withSkill: { ...skillRaw, arm: 'with-skill' },
    comparison,
    suggestions: d.suggestions,
    patchMarkdown: d.patchMarkdown,
  };
}
