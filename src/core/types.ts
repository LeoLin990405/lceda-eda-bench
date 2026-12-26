/**
 * Canonical 4-state verdict semantics (SPEC-02 / INV-EDD-1):
 * - PASS: all required deterministic checks passed
 * - FAIL: confirmed design/format/layout/DRC/topology/BOM defect
 * - INCONCLUSIVE: non-blocking ambiguity or upstream L1 short-circuit
 * - ERROR: harness/infrastructure failure (never coerced into PASS or FAIL)
 */
import type { PcbAssertions } from './pcb-types.js';
import type {
  AcCutoffAssertion,
  ActivePowerAssertion,
  BomDeratingSpec,
  CrossSheetPortSpec,
  LcscCatalogPart,
  LcscCatalogPort,
  LcscTruthSpec,
  PinContractBinding,
  PinContractSpec,
  SpiceEnginePort,
  SpiceRunOutput,
  TransientRiseAssertion,
  WaveformPoint,
  WaveformSeries,
} from './sim-types.js';
export type {
  PcbAssertions,
  PcbDrcCategorySummary,
  PcbLayoutQualitySpec,
  PcbProbeSnapshot,
} from './pcb-types.js';
export type {
  AcCutoffAssertion,
  ActivePowerAssertion,
  BomDeratingSpec,
  CrossSheetPortSpec,
  LcscCatalogPart,
  LcscCatalogPort,
  LcscTruthSpec,
  PinContractBinding,
  PinContractSpec,
  SpiceEnginePort,
  SpiceRunOutput,
  TransientRiseAssertion,
  WaveformPoint,
  WaveformSeries,
};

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
  | 'T5_MULTITURN_CONSTRAINTS'
  | 'T6_PCB_LAYOUT_FAB'
  | 'T7_DFM_MANUFACTURING'
  | 'T8_PHYSICS_SIMULATION'
  | 'T9_MULTISHEET_SYSTEM'
  | 'T10_INDUSTRIAL_SI_PI_EMC';

export type FailureMode =
  | 'NONE'
  | 'FORMAT_CORRUPTION'
  | 'LAYOUT_OVERLAP'
  | 'ELECTRICAL_DRC'
  | 'PCB_DRC'
  | 'PCB_SYNC_MISMATCH'
  | 'PCB_PI_SI_VIOLATION'
  | 'DFM_MANUFACTURABILITY'
  | 'PHYSICS_SIM_VIOLATION'
  | 'BOM_DERATING_COST'
  | 'PIN_CONTRACT_DRIFT'
  | 'TOPOLOGY_DISCONNECT'
  | 'POWER_SHORT'
  | 'CONSTRAINT_DRIFT'
  | 'MISSING_COMPONENT'
  | 'INFRA_ERROR'
  | 'INCONCLUSIVE';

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

export interface FormatValidateValue {
  ok: boolean;
  input?: {
    kind?: string;
    bytes?: number;
    records?: number;
    path?: string;
  };
  summary?: {
    error: number;
    warning: number;
    info: number;
    byCode?: Record<string, number>;
  };
  problems?: Array<{
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
    hint?: string;
    field?: string;
    fileLine?: number;
    type?: string;
    id?: string;
  }>;
}

export interface SessionInfo {
  sessionId: string;
  renderId?: number;
  status?: string;
  headless?: boolean;
  origin?: string;
  path?: string | null;
  title?: string | null;
}

/**
 * Port interface isolating nondeterministic desktop EDA CLI calls (SPEC-01 / INV-SDD-2 & INV-NDD-1).
 */
export interface EdaDriverPort {
  readonly executable: string;
  formatValidate(filePath: string, timeoutMs?: number): Promise<CliEnvelope<FormatValidateValue>>;
  listSessions(timeoutMs?: number): Promise<CliEnvelope<SessionInfo[]>>;
  invokeCode<T = unknown>(
    sessionId: string,
    code: string,
    argsObj?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<CliEnvelope<T>>;
  withHeadlessSession<T>(
    projectPath: string | undefined,
    fn: (sessionId: string) => Promise<T>,
    hooks?: {
      onOpen?: (sessionId: string) => Promise<void> | void;
      onClose?: (sessionId: string, ok: boolean) => Promise<void> | void;
    },
  ): Promise<T>;
}

export type ProviderProtocol = 'openai-chat' | 'anthropic-messages' | 'gemini-generate';

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ProviderResponse {
  content: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
}

/**
 * Port interface isolating nondeterministic LLM network calls (SPEC-01 / INV-SDD-2 & INV-NDD-1).
 */
export interface LlmProviderPort {
  readonly vendorId: string;
  readonly displayName: string;
  readonly model: string;
  complete(
    messages: ChatMessage[],
    tools: ToolDef[],
    timeoutMs?: number,
  ): Promise<ProviderResponse>;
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
  pin: string;
}

export interface ConnectionAssertion {
  id: string;
  description: string;
  mustConnect: PinRef[];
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
  expectedPattern: string;
  supplierPartPattern?: string;
}

export interface PhysicsSimSpec {
  groundNet?: string;
  supplies?: Array<{ net: string; voltageV: number }>;
  diodeModels?: Array<{ designator: string; vfV: number; rOnOhm?: number }>;
  dcNodeVoltages?: Array<{ id: string; description: string; net: string; minV: number; maxV: number }>;
  dcBranchCurrents?: Array<{
    id: string;
    description: string;
    designator: string;
    minMa: number;
    maxMa: number;
    maxPowerMw?: number;
  }>;
  i2cRiseTimes?: Array<{
    id: string;
    description: string;
    resistorDesignator: string;
    busCapPf: number;
    maxRiseTimeNs: number;
    minResistanceOhm?: number;
  }>;
  rcOscillators?: Array<{
    id: string;
    description: string;
    topology: 'cmos555_50pct' | 'rc_cutoff';
    resistorDesignator: string;
    capacitorDesignator: string;
    minHz: number;
    maxHz: number;
  }>;
  /** v0.5.0 real NGspice (.tran) step-response rise-time checks with fallback */
  transientRises?: TransientRiseAssertion[];
  /** v0.5.0 real NGspice (.ac) Bode -3dB cutoff frequency checks with fallback */
  acCutoffs?: AcCutoffAssertion[];
  /** v0.13.0 active-device NGspice subcircuit (Schottky + LDO + ripple + thermal) checks */
  activePowerChecks?: ActivePowerAssertion[];
}

export interface TaskAssertions {
  requiredDesignators: string[];
  immutableDesignators?: string[];
  connections: ConnectionAssertion[];
  noShorts: NoShortAssertion[];
  bomConstraints: BomValueConstraint[];
  allowedDrcWarnRules?: string[];
  maxComponentOverlaps?: number;
  requireFormatZeroErrors?: boolean;
  /** Optional full-chain PCB DRC, schematic-to-PCB sync, and manufacturing assertions (F2/P2-A) */
  pcb?: PcbAssertions;
  /** Optional L4-SIM real SPICE/MNA circuit physics simulation assertions (P2-B / v0.5.0) */
  physicsSim?: PhysicsSimSpec;
  /** Optional v0.5.0 BOM electrical derating & JLCPCB Basic/Extended SMT cost gate */
  bomDerating?: BomDeratingSpec;
  /** Optional v0.13.0 real LCSC / JLCPCB component catalog truth verification gate */
  lcscTruth?: LcscTruthSpec;
  /** Optional v0.8.0 Schematic <-> Embedded Firmware Pin Contract gate */
  pinContract?: PinContractSpec;
  /** Optional v0.8.0 Multi-sheet hierarchical cross-sheet port continuity gate */
  crossSheetPorts?: CrossSheetPortSpec;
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
  score: number;
  totalDurationMs: number;
  layers: LayerResult[];
  artifacts: {
    netlistPath?: string;
    bomPath?: string;
    schematicPngPath?: string;
    gerberPath?: string;
    pickAndPlacePath?: string;
    spiceCirPath?: string;
    waveformSvgPath?: string;
    deratingJsonPath?: string;
    lcscTruthJsonPath?: string;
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
    | 'SESSION_RETRY'
    | 'DECISION_GATE_BLOCKED'
    | 'SNAPSHOT_CREATED'
    | 'CHECKPOINT_PROMOTED'
    | 'REGRESSION_ROLLBACK'
    | 'REPAIR_CONVERGED'
    | 'LAYER_COMPLETE'
    | 'SESSION_CLOSED'
    | 'SANDBOX_CLEANED'
    | 'RUN_COMPLETE'
    | 'RUN_ERROR';
  data: Record<string, unknown>;
}

export interface TrialSummaryRecord {
  runId: string;
  timestamp: string;
  vendor: string;
  model: string;
  agentKind: 'reference-harness' | 'byo-agent' | 'oracle';
  contextMode: ContextMode;
  taskId: string;
  taskCategory?: string;
  /** Optional ground truth label for EDD oracle calibration */
  expectedVerdict?: 'PASS' | 'FAIL';
  verdict: Verdict;
  score: number;
  failureMode: FailureMode;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  turns: number;
  toolCalls: number;
  failedToolCalls: number;
  constraintRetentionPct: number | null;
  ledgerVerified: boolean;
  reproCommand: string;
  schematicPngRelPath?: string;
}
