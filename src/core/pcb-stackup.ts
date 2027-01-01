const MIL_TO_MM = 0.0254;

export interface RawLiveStackupLayer {
  layerId: number;
  layerName: string;
  layerType: string;
  kind: 'copper' | 'dielectric' | 'other' | string;
  material?: string | null;
  thickness: number;
  permittivity?: number;
  lossTangent?: number;
  zIndex: number;
}

export interface RawLiveStackup {
  layers: RawLiveStackupLayer[];
  totalThickness: number;
  unit: string;
}

export interface NormalizedStackupLayer {
  layerId: number;
  layerName: string;
  layerType: string;
  kind: 'copper' | 'dielectric' | 'other';
  material: string;
  thicknessMm: number;
  permittivity: number;
  lossTangent: number;
  zIndex: number;
}

export interface PcbStackupSummary {
  copperLayerCount: number;
  copperLayerIds: number[];
  totalThicknessMm: number;
  outerCopperThicknessMm: number;
  outerDielectricHeightMm: number;
  outerDielectricEr: number;
  /** False when dielectric geometry is unmeasured (e.g. >=6-layer or non-standard count without live stackup). */
  dielectricKnown: boolean;
  /** Outer dielectric thickness in mm, or null when unmeasured. */
  dielectricThicknessMm: number | null;
  /** Outer dielectric relative permittivity (Er), or null when unmeasured. */
  dielectricEr: number | null;
  source:
    | 'lceda-live-stackup'
    | 'epcb2-4layer-jlc-default'
    | 'epcb2-2layer-jlc-default'
    | 'epcb2-unmeasured-multilayer';
  layers: NormalizedStackupLayer[];
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function toMm(val: number, unit: string): number {
  const u = unit.trim().toLowerCase();
  if (u === 'mil') return round3(val * MIL_TO_MM);
  if (u === 'in' || u === 'inch') return round3(val * 25.4);
  return round3(val);
}

/**
 * Pure parser combining `.epcb2` enabled copper `LAYER` records with optional live
 * `eda.pcb_Layer.getStackup()` telemetry (JLCEDA Pro v4.1.93+) into normalized mm
 * stackup parameters for IPC-2141 / Hammerstad-Jensen impedance calculations (INV-SDD-1).
 */
export function parseEpcb2StackupSummary(
  epcb2Text: string,
  liveStackup?: RawLiveStackup | null,
): PcbStackupSummary {
  const lines = epcb2Text.split(/\r?\n/);
  let curDocType = '';
  const enabledCopper = new Map<number, { name: string; type: string }>();

  for (const line of lines) {
    const idx = line.indexOf('||');
    if (idx < 0) continue;
    let head: Record<string, unknown>;
    let body: Record<string, unknown>;
    try {
      head = JSON.parse(line.slice(0, idx)) as Record<string, unknown>;
      const rest = line.slice(idx + 2);
      const trimmed = rest.endsWith('|') ? rest.slice(0, -1) : rest;
      body = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
    } catch {
      continue;
    }
    const type = typeof head.type === 'string' ? head.type : '';
    if (type === 'DOCHEAD') {
      curDocType = typeof body.docType === 'string' ? body.docType : '';
      continue;
    }
    if (curDocType !== 'PCB' || type !== 'LAYER' || typeof head.id !== 'string') continue;

    let lid = -1;
    try {
      const parsedId = JSON.parse(head.id) as unknown[];
      if (Array.isArray(parsedId) && parsedId[0] === 'LAYER') lid = Number(parsedId[1]);
    } catch {
      continue;
    }
    const isCopperId = lid === 1 || lid === 2 || (lid >= 15 && lid <= 46);
    const inUse = body.use !== false;
    if (isCopperId && inUse) {
      enabledCopper.set(lid, {
        name:
          typeof body.layerName === 'string' && body.layerName.trim()
            ? body.layerName.trim()
            : lid === 1
              ? 'Top Layer'
              : lid === 2
                ? 'Bottom Layer'
                : `Inner${lid - 14}`,
        type:
          typeof body.layerType === 'string' && body.layerType.trim()
            ? body.layerType.trim()
            : lid === 1
              ? 'TOP'
              : lid === 2
                ? 'BOTTOM'
                : 'INNER',
      });
    }
  }

  // Ensure Top (1) and Bottom (2) exist as baseline if PCB has no explicit LAYER header
  if (enabledCopper.size === 0) {
    enabledCopper.set(1, { name: 'Top Layer', type: 'TOP' });
    enabledCopper.set(2, { name: 'Bottom Layer', type: 'BOTTOM' });
  }

  const copperLayerIds = [...enabledCopper.keys()].sort((a, b) => {
    const rank = (id: number) => (id === 1 ? 0 : id === 2 ? 999 : id);
    return rank(a) - rank(b);
  });
  const copperLayerCount = copperLayerIds.length;

  const unit = liveStackup?.unit ?? 'mil';
  const liveLayers: NormalizedStackupLayer[] = (liveStackup?.layers ?? [])
    .slice()
    .sort((a, b) => a.zIndex - b.zIndex)
    .map((l) => ({
      layerId: l.layerId,
      layerName: l.layerName,
      layerType: l.layerType,
      kind: l.kind === 'copper' || l.kind === 'dielectric' ? l.kind : 'other',
      material: l.material ? String(l.material) : l.kind === 'copper' ? 'Copper' : '—',
      thicknessMm: toMm(l.thickness, unit),
      permittivity: Number(l.permittivity ?? 0),
      lossTangent: Number(l.lossTangent ?? 0),
      zIndex: l.zIndex,
    }));

  const liveCopperCount = liveLayers.filter((l) => l.kind === 'copper').length;
  const liveTopCu = liveLayers.find((l) => l.layerId === 1 && l.kind === 'copper');
  const liveBotCu = liveLayers.find((l) => l.layerId === 2 && l.kind === 'copper');
  const topZ = liveTopCu?.zIndex ?? -Infinity;
  const botZ = liveBotCu?.zIndex ?? Infinity;
  // Strictly count inter-copper substrate dielectrics (exclude Top/Bottom Solder Mask outside [topZ, botZ])
  const liveSubstrates = liveLayers.filter(
    (l) =>
      l.kind === 'dielectric' &&
      l.thicknessMm > 0 &&
      l.layerId !== 5 &&
      l.layerId !== 6 &&
      l.zIndex > topZ &&
      l.zIndex < botZ,
  );
  const liveFirstDiel = liveSubstrates[0];
  const requiredDielectrics = Math.max(1, copperLayerCount - 1);

  // Use live stackup directly only when copper count matches AND >= (N-1) substrate dielectric layers exist
  if (
    liveLayers.length > 0 &&
    liveCopperCount === copperLayerCount &&
    liveSubstrates.length >= requiredDielectrics &&
    liveFirstDiel
  ) {
    const outerEr = liveFirstDiel.permittivity > 1 ? liveFirstDiel.permittivity : 4.5;
    return {
      copperLayerCount,
      copperLayerIds,
      totalThicknessMm: toMm(liveStackup!.totalThickness, unit),
      outerCopperThicknessMm: liveTopCu?.thicknessMm && liveTopCu.thicknessMm > 0 ? liveTopCu.thicknessMm : 0.035,
      outerDielectricHeightMm: liveFirstDiel.thicknessMm,
      outerDielectricEr: outerEr,
      dielectricKnown: true,
      dielectricThicknessMm: liveFirstDiel.thicknessMm,
      dielectricEr: outerEr,
      source: 'lceda-live-stackup',
      layers: liveLayers,
    };
  }

  // Synthesize standard JLCPCB JLC04161H-7628 4-layer stackup ONLY for 4-layer boards
  if (copperLayerCount === 4) {
    const inner1Id = copperLayerIds[1] ?? 15;
    const inner2Id = copperLayerIds[2] ?? 16;
    const layers: NormalizedStackupLayer[] = [
      { layerId: 1, layerName: 'Top Layer', layerType: 'TOP', kind: 'copper', material: 'Copper (1oz)', thicknessMm: 0.035, permittivity: 0, lossTangent: 0, zIndex: 1000 },
      { layerId: 361, layerName: 'Prepreg 7628', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-7628', thicknessMm: 0.21, permittivity: 4.6, lossTangent: 0.02, zIndex: 1001 },
      { layerId: inner1Id, layerName: 'Inner1 (GND)', layerType: 'INNER', kind: 'copper', material: 'Copper (0.5oz)', thicknessMm: 0.0175, permittivity: 0, lossTangent: 0, zIndex: 2000 },
      { layerId: 362, layerName: 'Core FR4', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-Core', thicknessMm: 1.065, permittivity: 4.5, lossTangent: 0.02, zIndex: 2001 },
      { layerId: inner2Id, layerName: 'Inner2 (PWR)', layerType: 'INNER', kind: 'copper', material: 'Copper (0.5oz)', thicknessMm: 0.0175, permittivity: 0, lossTangent: 0, zIndex: 3000 },
      { layerId: 363, layerName: 'Prepreg 7628', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-7628', thicknessMm: 0.21, permittivity: 4.6, lossTangent: 0.02, zIndex: 3001 },
      { layerId: 2, layerName: 'Bottom Layer', layerType: 'BOTTOM', kind: 'copper', material: 'Copper (1oz)', thicknessMm: 0.035, permittivity: 0, lossTangent: 0, zIndex: 9000 },
    ];
    return {
      copperLayerCount,
      copperLayerIds,
      totalThicknessMm: 1.59,
      outerCopperThicknessMm: 0.035,
      outerDielectricHeightMm: 0.21,
      outerDielectricEr: 4.6,
      dielectricKnown: true,
      dielectricThicknessMm: 0.21,
      dielectricEr: 4.6,
      source: 'epcb2-4layer-jlc-default',
      layers,
    };
  }

  // Standard 2-layer JLCPCB default ONLY when copperLayerCount === 2
  if (copperLayerCount === 2) {
    const layers: NormalizedStackupLayer[] = [
      { layerId: 1, layerName: 'Top Layer', layerType: 'TOP', kind: 'copper', material: 'Copper (1oz)', thicknessMm: 0.035, permittivity: 0, lossTangent: 0, zIndex: 1000 },
      { layerId: 361, layerName: 'Core FR4', layerType: 'SUBSTRATE', kind: 'dielectric', material: 'FR4-Core', thicknessMm: 1.51, permittivity: 4.5, lossTangent: 0.02, zIndex: 5000 },
      { layerId: 2, layerName: 'Bottom Layer', layerType: 'BOTTOM', kind: 'copper', material: 'Copper (1oz)', thicknessMm: 0.035, permittivity: 0, lossTangent: 0, zIndex: 9000 },
    ];
    return {
      copperLayerCount,
      copperLayerIds,
      totalThicknessMm: 1.6,
      outerCopperThicknessMm: 0.035,
      outerDielectricHeightMm: 1.51,
      outerDielectricEr: 4.5,
      dielectricKnown: true,
      dielectricThicknessMm: 1.51,
      dielectricEr: 4.5,
      source: 'epcb2-2layer-jlc-default',
      layers,
    };
  }

  // Unmeasured multilayer (>=6 layers) or odd/non-standard copper counts: preserve exact copper list, do NOT fabricate 4L defaults
  const unmeasuredCopperLayers: NormalizedStackupLayer[] = copperLayerIds.map((id, idx) => {
    const info = enabledCopper.get(id);
    return {
      layerId: id,
      layerName: info?.name ?? (id === 1 ? 'Top Layer' : id === 2 ? 'Bottom Layer' : `Layer${id}`),
      layerType: info?.type ?? (id === 1 ? 'TOP' : id === 2 ? 'BOTTOM' : 'INNER'),
      kind: 'copper',
      material: 'Copper (unmeasured)',
      thicknessMm: 0,
      permittivity: 0,
      lossTangent: 0,
      zIndex: id === 2 ? 9000 : (idx + 1) * 1000,
    };
  });

  return {
    copperLayerCount,
    copperLayerIds,
    totalThicknessMm: 0,
    outerCopperThicknessMm: 0,
    outerDielectricHeightMm: 0,
    outerDielectricEr: 0,
    dielectricKnown: false,
    dielectricThicknessMm: null,
    dielectricEr: null,
    source: 'epcb2-unmeasured-multilayer',
    layers: unmeasuredCopperLayers,
  };
}
