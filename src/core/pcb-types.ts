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
  exportErrors: Record<string, string>;
}
