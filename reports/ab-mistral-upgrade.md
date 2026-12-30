# EDA-Bench Agent A/B 回归对比报告 · mistral:7b vs mistral-nemo:12b

- **CI 门禁结论**：✅ PASS（共同任务 3 题：提升 2 · 回归 0 · 持平通过 0 · 持平失败 1 · 基础设施隔离 0）

| 指标 | Baseline (`mistral:7b`) | Candidate (`mistral-nemo:12b`) | 变化 (Δ) |
|---|---:|---:|---:|
| 决断通过率 (Capability) | 0% (0/6) | **60%** (3/5) | +60% |
| 端到端可用率 (Reliability) | 0% (0/6) | **60%** (3/5) | +60% |
| 五层均分 | 65.8 | **78.2** | +12.4 |
| P50 耗时 | 26111 ms | 21313 ms | -4798 ms |
| 总 Token | 21805 | 8953 | -58.9% |

## 逐题回归明细

| 任务 ID | Baseline | Candidate | 得分变化 | 状态 |
|---|---|---|---|---|
| `T1-i2c-missing-sda-pullup` | FAIL (45) | FAIL (45) | 0 | **UNCHANGED_FAIL** |
| `T10-lcsc-hallucinated-part-code` | FAIL (70) | — | — | **ONLY_IN_BASELINE** |
| `T2-555-prog-resistor` | FAIL (70) | PASS (100) | +30 | **IMPROVED** |
| `T2-i2c-pullup-4k7-spec` | FAIL (70) | PASS (100) | +30 | **IMPROVED** |
| `T2-ldo-power-led-resistor` | FAIL (70) | — | — | **ONLY_IN_BASELINE** |
| `T4-555-corrupt-esch2` | — | FAIL (46) | — | **ONLY_IN_CANDIDATE** |
| `T8-sim-active-ldo-ripple-collapse` | FAIL (70) | — | — | **ONLY_IN_BASELINE** |
| `T8-sim-i2c-led-overcurrent` | — | PASS (100) | — | **ONLY_IN_CANDIDATE** |
