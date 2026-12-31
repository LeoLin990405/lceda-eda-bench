import type { LayerId, LayerResult, Verdict } from './types.js';

/**
 * 4-state verdict aggregation (SPEC-02 / INV-EDD-1).
 * Precedence: ERROR > FAIL > INCONCLUSIVE > PASS.
 * Uncertainty (ERROR / INCONCLUSIVE) is never coerced into PASS or FAIL.
 */
export function aggregateVerdict(layers: LayerResult[]): Verdict {
  if (layers.some((l) => l.verdict === 'ERROR')) return 'ERROR';
  if (layers.some((l) => l.verdict === 'FAIL')) return 'FAIL';
  if (layers.some((l) => l.verdict === 'INCONCLUSIVE')) return 'INCONCLUSIVE';
  return 'PASS';
}

const LAYER_WEIGHTS: Record<LayerId, number> = {
  L1_FORMAT: 20,
  L2_CONSISTENCY_LAYOUT: 15,
  L3_DRC: 25,
  L4_TOPOLOGY_BOM: 30,
  L5_EVIDENCE: 10,
};

const VERDICT_RANK: Record<Verdict, number> = {
  PASS: 0,
  INCONCLUSIVE: 1,
  FAIL: 2,
  ERROR: 3,
};

export function computeDeterministicScore(layers: LayerResult[]): number {
  const worstByLayer = new Map<LayerId, Verdict>();
  for (const layer of layers) {
    const prev = worstByLayer.get(layer.layer);
    if (!prev || VERDICT_RANK[layer.verdict] > VERDICT_RANK[prev]) {
      worstByLayer.set(layer.layer, layer.verdict);
    }
  }
  let total = 0;
  for (const [layerId, v] of worstByLayer.entries()) {
    const w = LAYER_WEIGHTS[layerId] ?? 0;
    if (v === 'PASS') total += w;
    else if (v === 'INCONCLUSIVE') total += Math.round(w * 0.5);
  }
  return Math.max(0, Math.min(100, total));
}
