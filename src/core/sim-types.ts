export interface TransientRiseAssertion {
  id: string;
  description: string;
  resistorDesignator: string;
  busCapPf: number;
  vddVolts?: number;
  lowThresholdRatio?: number;
  highThresholdRatio?: number;
  maxRiseTimeNs: number;
  minRiseTimeNs?: number;
}

export interface AcCutoffAssertion {
  id: string;
  description: string;
  resistorDesignator: string;
  capacitorDesignator?: string;
  busCapPf?: number;
  minCutoffHz: number;
  maxCutoffHz: number;
  startHz?: number;
  stopHz?: number;
}

export interface BomDeratingSpec {
  enabled?: boolean;
  groundNet?: string;
  railVoltages?: Record<string, number>;
  /** Minimum capacitor V_rated / V_applied ratio (default 1.5) */
  capacitorVoltageDeratingFactor?: number;
  /** Maximum resistor P_diss / P_rated ratio (default 0.5) */
  resistorPowerDeratingMaxRatio?: number;
  /** Optional ceiling on unique JLCPCB Extended SMD part numbers */
  maxExtendedSmtParts?: number;
  /** Fee per unique Extended SMD part in USD (default 3.0) */
  extendedFeePerPartUsd?: number;
  /** Optional explicit component power dissipation overrides (mW) from DC sim */
  resistorPowerMw?: Record<string, number>;
  /** Optional explicit DC node voltages (V) from MNA / NGspice */
  nodeVoltagesV?: Record<string, number>;
}

export interface WaveformPoint {
  x: number;
  y: number;
}

export interface WaveformSeries {
  id: string;
  title: string;
  kind: 'transient' | 'ac_bode';
  xLabel: string;
  yLabel: string;
  xUnit: string;
  yUnit: string;
  logX?: boolean;
  points: WaveformPoint[];
  thresholdLines?: Array<{ y: number; label: string; color?: string }>;
  annotation?: string;
  passed?: boolean;
}

export interface SpiceRunOutput {
  ok: boolean;
  engine: 'ngspice' | 'unavailable';
  version?: string;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface PinContractBinding {
  macro: string;
  designator: string;
  pin: string;
  expectedNet: string;
}

export interface PinContractSpec {
  enabled?: boolean;
  forbidSharedPinConflicts?: boolean;
  bindings: PinContractBinding[];
}

export interface CrossSheetPortSpec {
  enabled?: boolean;
  minSheets?: number;
  requiredCrossSheetNets?: string[];
  forbidDuplicateDesignators?: boolean;
}

/**
 * Port interface isolating nondeterministic external NGspice CLI execution (SPEC-01 / INV-SDD-2).
 */
export interface SpiceEnginePort {
  readonly available: boolean;
  readonly version: string;
  runDeck(cirText: string, timeoutMs?: number): Promise<SpiceRunOutput>;
}
