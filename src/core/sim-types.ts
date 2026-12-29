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

export interface ActivePowerAssertion {
  id: string;
  description: string;
  /** Input supply nominal DC voltage (V), default 5.0 */
  vinVolts?: number;
  /** Input switching ripple peak-to-peak (V), default 0.12 */
  vinRippleVpp?: number;
  /** Optional Schottky reverse-polarity diode designator (e.g. D1) */
  schottkyDesignator?: string;
  /** LDO regulator designator (e.g. U1) */
  ldoDesignator: string;
  /** Target LDO regulated voltage (V), default 3.3 */
  voutTargetVolts?: number;
  /** LDO dropout voltage (V), default 1.1 for AMS1117 */
  dropoutVolts?: number;
  /** Output bulk capacitor designator (e.g. C2 / C102) whose real capacitance is read from .enet */
  outputCapDesignator: string;
  /** Steady-state load current (mA), default 200 */
  loadCurrentMa?: number;
  /** Optional real schematic resistor whose current (V_out / R) adds to LDO load (mA) */
  loadResistorDesignator?: string;
  /** Transient load-step amplitude (mA), default 150 */
  loadStepMa?: number;
  /** Ambient temperature (°C), default 25 */
  ambientTempC?: number;
  /** Package junction-to-ambient thermal resistance (°C/W), default 62 (SOT-223) */
  thetaJaCPerW?: number;
  minVoutVolts?: number;
  maxVoutVolts?: number;
  maxRippleMv?: number;
  maxLdoPowerMw?: number;
  maxJunctionTempC?: number;
}

export interface LcscCatalogPart {
  lcscCode: string;
  mfr: string;
  packageName: string;
  description: string;
  stock: number;
  unitPriceUsd: number | null;
  isBasic: boolean;
  isPreferred: boolean;
  category: string;
  subcategory: string;
  inStock: boolean;
  ratedVoltageV: number | null;
  ratedPowerMw: number | null;
  checkedAt?: string;
  /** True when live warehouse stock was not returned by the source (e.g. native-only JLCEDA library lookup) */
  stockUnknown?: boolean;
  /** Official JLCEDA Pro System Library identifiers & assets (Day 2 native eda.lib_Device) */
  deviceUuid?: string;
  libraryUuid?: string;
  symbolUuid?: string;
  footprintUuid?: string;
  model3DUuid?: string;
  model3DName?: string;
  datasheetUrl?: string;
  manufacturerPart?: string;
  source: 'live-api' | 'disk-cache' | 'embedded-snapshot' | 'jlc-native' | 'jlc-native+mirror';
}

export interface LcscTruthSpec {
  enabled?: boolean;
  /** Minimum acceptable stock count (default 1) */
  minStock?: number;
  /** Enforce footprint package family match against catalog package (default true) */
  checkPackageMatch?: boolean;
  /** Enforce catalog-rated capacitor voltage derating when catalog voltage is known (default true) */
  checkCatalogVoltageDerating?: boolean;
  /** Require every C-code to exist in catalog when online or snapshot-backed (default true) */
  forbidUnknownParts?: boolean;
  /** Optional inline catalog fixture entries for deterministic offline testing */
  catalogSnapshot?: Record<string, LcscCatalogPart | null>;
}

/**
 * Port interface isolating nondeterministic LCSC / JLCPCB catalog HTTP & disk cache I/O (INV-SDD-2).
 */
export interface LcscCatalogPort {
  lookupParts(
    lcscCodes: string[],
    opts?: { offline?: boolean },
  ): Promise<{
    parts: Record<string, LcscCatalogPart | null>;
    onlineQueried: boolean;
    warnings: string[];
  }>;
  findBasicAlternative?(query: string, pkgFamily?: string): Promise<LcscCatalogPart | null>;
  searchByKeyword?(query: string, limit?: number): Promise<LcscCatalogPart[]>;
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
