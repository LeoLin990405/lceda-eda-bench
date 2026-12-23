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

export function computeDeterministicScore(layers: LayerResult[]): number {
  let total = 0;
  for (const layer of layers) {
    const w = LAYER_WEIGHTS[layer.layer] ?? 0;
    if (layer.verdict === 'PASS') total += w;
    else if (layer.verdict === 'INCONCLUSIVE') total += Math.round(w * 0.5);
  }
  return total;
}
