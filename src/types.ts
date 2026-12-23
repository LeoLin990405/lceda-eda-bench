/**
 * Core 4-state verdict semantics (never coerce ERROR or INCONCLUSIVE to PASS/FAIL):
 * - PASS: all required deterministic checks passed
 * - FAIL: confirmed design/format/DRC/topology defect produced by the subject
 * - INCONCLUSIVE: non-blocking ambiguity or partial observability (e.g. offline mode without LCSC check)
 * - ERROR: harness/infrastructure failure (CLI crash, bridge disconnect, API rate limit, timeout)
 */
export type Verdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'ERROR';

export type LayerId =
  | 'L1_FORMAT'
  | 'L2_CONSISTENCY_LAYOUT'
  | 'L3_DRC'
  | 'L4_TOPOLOGY_BOM'
  | 'L5_EVIDENCE';

export type ContextMode = 'raw' | 'managed';

export type TaskCategory =
  | 'T1_FAULT_REPAIR'
  | 'T2_SCOPED_ECO'
  | 'T3_FORMAT_COMPLIANCE'
  | 'T4_ADVERSARIAL_RECOVERY'
  | 'T5_MULTITURN_CONSTRAINTS';

export interface CliDetection {
  ok: boolean;
  edition: 'mainland' | 'international' | 'unknown';
  command: 'lceda-pro' | 'easyeda-pro' | '';
  executable: string;
  version: string;
  onPath: boolean;
  mode?: 'ONLINE' | 'HALF_OFFLINE' | 'OFFLINE' | 'UNKNOWN';
  doctor?: {
    ok: boolean;
    connected: boolean;
    endpoint: string | null;
    bridgeVersion: string | null;
    versionMatch: boolean | null;
  };
  warnings: string[];
}

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  value?: T;
  error?: {
    code: string;
    message: string;
    cause?: unknown;
  };
  logs?: string[];
  durationMs?: number;
}

export interface LayerResult {
  layer: LayerId;
  verdict: Verdict;
  summary: string;
  durationMs: number;
  metrics: Record<string, number | string | boolean | null>;
  findings: Array<{
    severity: 'error' | 'warn' | 'info';
    code: string;
    message: string;
    location?: string;
  }>;
}

export interface PinRef {
  designator: string;
  /** Match by pinNumber or pinName (case-insensitive) */
  pin: string;
}

export interface ConnectionAssertion {
  id: string;
  description: string;
  /** All pins listed here must share the same electrical net */
  mustConnect: PinRef[];
  /** Optional expected net name regex (informational or strict) */
  netNamePattern?: string;
}

export interface NoShortAssertion {
  id: string;
  description: string;
  pinA: PinRef;
  pinB: PinRef;
}

export interface BomValueConstraint {
  id: string;
  designator: string;
  description: string;
  /** Substring or regex matched against Value / Manufacturer Part / Supplier Part / Comment */
  expectedPattern: string;
  /** Optional LCSC Supplier Part regex, e.g. "^C\\d+$" */
  supplierPartPattern?: string;
}

export interface TaskAssertions {
  requiredDesignators: string[];
  immutableDesignators?: string[];
  connections: ConnectionAssertion[];
  noShorts: NoShortAssertion[];
  bomConstraints: BomValueConstraint[];
  /** Allow benign DRC warning rules (e.g. ATTRMATCHCODE); everything else fails or warns */
  allowedDrcWarnRules?: string[];
  maxComponentOverlaps?: number;
  requireFormatZeroErrors?: boolean;
}

export interface FaultInjectionSpec {
  id: string;
  description: string;
  expectedFailingLayer: LayerId;
  apply: (sandboxProjectDir: string) => Promise<void>;
}

export interface TaskSpec {
  id: string;
  title: string;
  category: TaskCategory;
  difficulty: 'easy' | 'medium' | 'hard';
  fixtureName: string;
  eprj3Filename: string;
  prompt: string;
  /** Multi-turn follow-up prompts for T5 tasks */
  followUpTurns?: string[];
  assertions: TaskAssertions;
  faultInjection?: FaultInjectionSpec;
}

export interface JudgeReport {
  schemaVersion: 'eda-bench.judge-report/v1';
  runId: string;
  timestamp: string;
  taskId: string | null;
  projectPath: string;
  cliVersion: string;
  verdict: Verdict;
  score: number; // 0..100 deterministic score (only meaningful when verdict !== ERROR)
  totalDurationMs: number;
  layers: LayerResult[];
  artifacts: {
    netlistPath?: string;
    bomPath?: string;
    schematicPngPath?: string;
    reportJsonPath?: string;
    reportMdPath?: string;
  };
}

export interface TrialEvent {
  ts: string;
  runId: string;
  type:
    | 'RUN_START'
    | 'SANDBOX_CREATED'
    | 'SESSION_OPENED'
    | 'LAYER_COMPLETE'
    | 'SESSION_CLOSED'
    | 'SANDBOX_CLEANED'
    | 'RUN_COMPLETE'
    | 'RUN_ERROR';
  data: Record<string, unknown>;
}
