import type { RawLiveStackup } from './pcb-stackup.js';

export interface PcbLayoutQualitySpec {
  minTrackWidthRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    minWidthMm: number;
  }>;
  maxComponentDistanceRules?: Array<{
    id: string;
    description: string;
    designatorA: string;
    designatorB: string;
    maxDistanceMm: number;
  }>;
  maxNetLengthRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    maxLengthMm: number;
  }>;
  maxLengthSkewRules?: Array<{
    id: string;
    description: string;
    netA: string;
    netB: string;
    maxSkewMm: number;
  }>;
  maxViasPerNetRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    maxVias: number;
  }>;
  /** IPC-2221B trace current-carrying ampacity rules (v0.4.0) */
  minCurrentAmpRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    requiredCurrentA: number;
    maxTempRiseC?: number;
    copperOz?: number;
  }>;
  /** Copper pour / ground plane integrity rules (v0.4.0) */
  requiredPourRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    layerId?: number;
    minAreaMm2: number;
    requirePouredResult?: boolean;
  }>;
  /** Differential pair length, width, and via symmetry rules (v0.4.0) */
  diffPairRules?: Array<{
    id: string;
    description: string;
    netPos: string;
    netNeg: string;
    maxSkewMm: number;
    minWidthMm?: number;
    maxWidthMm?: number;
    maxViaDelta?: number;
  }>;
  /** Detect physical footprint pad/courtyard overlaps between components on same side (v0.4.0) */
  forbidBodyCollisions?: boolean;
  bodyCollisionToleranceMm?: number;
  /** Detect visible Designator silkscreen overlapping exposed copper pads (v0.4.0) */
  forbidSilkscreenOnPad?: boolean;
  /** High-speed reference plane split-crossing EMC rules powered by polygon-clipping (v0.11.0) */
  refPlaneSplitRules?: Array<{
    id: string;
    description: string;
    netPattern: string;
    signalLayerId?: number;
    refNet: string;
    refLayerId: number;
    maxUnreferencedMm?: number;
    requirePouredResult?: boolean;
  }>;
  /** IPC-2141 / Hammerstad-Jensen differential pair impedance envelope rules (v0.11.0) */
  impedanceRules?: Array<{
    id: string;
    description: string;
    netPos: string;
    netNeg: string;
    targetDiffOhm: number;
    tolerancePct: number;
    dielectricHeightMm?: number;
    spacingMm: number;
    er?: number;
    copperThicknessMm?: number;
    mode?: 'microstrip' | 'stripline';
    /** Auto-read dielectric H, Er, and copper T from live/parsed PCB layer stackup (v0.12.0) */
    useBoardStackup?: boolean;
  }>;
  /** Maximum allowed acute-angle acid-trap trace junctions (<45 deg) via rbush (v0.11.0) */
  maxAcuteAngleTraps?: number;
}

export interface PcbAssertions {
  requireEpcb2FormatClean?: boolean;
  maxPcbDrcErrors?: number;
  maxRatlines?: number;
  requireSchPcbSync?: boolean;
  requireGerber?: boolean;
  requirePickAndPlace?: boolean;
  /** Deep RS-274X Gerber / Excellon / Pick&Place JLCPCB DFM gate options (P2-A) */
  dfm?: {
    enabled?: boolean;
    minDrillMm?: number;
    maxBoardWidthMm?: number;
    maxBoardHeightMm?: number;
    pnpMarginMm?: number;
    requireBoardOutline?: boolean;
    checkPnpInBounds?: boolean;
  };
  /** Physical PCB SI/PI layout quality gate parsed directly from .epcb2 geometry (P2-D) */
  layoutQuality?: PcbLayoutQualitySpec;
}

export interface PcbDrcCategorySummary {
  name: string;
  count: number;
  samples: string[];
}

export interface PcbProbeSnapshot {
  pcbUuid: string;
  pcbName: string;
  componentDesignators: string[];
  ratlineCount: number;
  drcPassed: boolean;
  drcCategories: PcbDrcCategorySummary[];
  gerberBase64: string | null;
  gerberBytes: number;
  pickAndPlaceCsv: string | null;
  pickAndPlaceBase64?: string | null;
  pickAndPlaceBytes: number;
  stackup?: RawLiveStackup | null;
  exportErrors: Record<string, string>;
}
