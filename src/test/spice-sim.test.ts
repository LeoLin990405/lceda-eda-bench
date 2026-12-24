import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import {
  evaluatePhysicsSimulation,
  exportSpiceNetlist,
  parseEngineeringValue,
  solveLinearDcMna,
} from '../core/spice-sim.js';
import { classifyFailure } from '../core/taxonomy.js';
import type { JudgeReport } from '../core/types.js';

const SIM_NETLIST = JSON.stringify({
  version: '2.0.0',
  projectId: 'sim-unit-test',
  components: {
    r1: {
      props: { Designator: 'R1', Value: '4.7kΩ' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'I2C_SDA' },
        '2': { number: '2', name: '2', net: 'VDD_3V3' },
      },
    },
    r3: {
      props: { Designator: 'R3', Value: '2kΩ' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VDD_3V3' },
        '2': { number: '2', name: '2', net: 'BUS_LED_A' },
      },
    },
    led1: {
      props: { Designator: 'LED1', Value: 'RED' },
      pinInfoMap: {
        '1': { number: '1', name: 'A', net: 'BUS_LED_A' },
        '2': { number: '2', name: 'K', net: 'GND' },
      },
    },
    r6: {
      props: { Designator: 'R6', Value: '47kΩ' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'T555_OUT' },
        '2': { number: '2', name: '2', net: 'TRI_WAVE' },
      },
    },
    c4: {
      props: { Designator: 'C4', Value: '22uF' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'GND' },
        '2': { number: '2', name: '2', net: 'TRI_WAVE' },
      },
    },
  },
});

test('P2-B parseEngineeringValue + SPICE exporter + MNA DC solver compute exact physics', () => {
  assert.equal(parseEngineeringValue('4.7kΩ'), 4700);
  assert.equal(parseEngineeringValue('4k7'), 4700);
  assert.equal(parseEngineeringValue('510R'), 510);
  assert.ok(Math.abs((parseEngineeringValue('22uF') ?? 0) - 22e-6) < 1e-12);
  assert.ok(Math.abs((parseEngineeringValue('100nF') ?? 0) - 100e-9) < 1e-15);

  const nl = parseJlcNetlist(SIM_NETLIST);
  const spec = {
    groundNet: 'GND',
    supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
    diodeModels: [{ designator: 'LED1', vfV: 2.0, rOnOhm: 15 }],
  };

  const cir = exportSpiceNetlist(nl, spec);
  assert.ok(cir.includes('V_VDD_3V3 VDD_3V3 0 DC 3.3'));
  assert.ok(cir.includes('R3 VDD_3V3 BUS_LED_A 2000'));
  assert.ok(cir.includes('D_LED1 BUS_LED_A 0 D_LED'));
  assert.ok(cir.includes('.op'));

  const op = solveLinearDcMna(nl, spec);
  assert.equal(op.converged, true);
  // I = (3.3 - 2.0) / (2000 + 15) = 0.645 mA, V(BUS_LED_A) = 2.0 + 0.000645*15 = 2.010 V
  assert.ok(op.resistorCurrentsMa.R3! > 0.6 && op.resistorCurrentsMa.R3! < 0.7);
  assert.ok(op.nodeVoltagesV.BUS_LED_A! > 2.0 && op.nodeVoltagesV.BUS_LED_A! < 2.05);
});

test('P2-B evaluatePhysicsSimulation passes nominal circuit and catches LED burnout, slow I2C edge & 555 frequency drift', () => {
  const nominal = parseJlcNetlist(SIM_NETLIST);
  const fullSpec = {
    groundNet: 'GND',
    supplies: [{ net: 'VDD_3V3', voltageV: 3.3 }],
    diodeModels: [{ designator: 'LED1', vfV: 2.0, rOnOhm: 15 }],
    dcBranchCurrents: [{ id: 'led-i', description: 'Safe LED current', designator: 'R3', minMa: 0.3, maxMa: 12, maxPowerMw: 30 }],
    i2cRiseTimes: [{ id: 'i2c-tr', description: 'Fast-Mode 400kHz', resistorDesignator: 'R1', busCapPf: 50, maxRiseTimeNs: 300 }],
    rcOscillators: [{ id: 'osc-555', description: 'Breathing freq', topology: 'cmos555_50pct' as const, resistorDesignator: 'R6', capacitorDesignator: 'C4', minHz: 0.3, maxHz: 2.0 }],
  };

  const ok = evaluatePhysicsSimulation(nominal, fullSpec);
  assert.equal(ok.passed, true);
  assert.equal(ok.measurements.length, 3);

  // Fault all 3 physics regimes simultaneously: R3=10Ω (52mA burnout), R1=47kΩ (1991ns), R6=100Ω (328Hz)
  const faulted = parseJlcNetlist(
    SIM_NETLIST.replace('"47kΩ"', '"100Ω"').replace('"4.7kΩ"', '"47kΩ"').replace('"2kΩ"', '"10Ω"'),
  );
  const bad = evaluatePhysicsSimulation(faulted, fullSpec);
  assert.equal(bad.passed, false);
  assert.ok(bad.findings.some((f) => f.code === 'SIM_CURRENT_OUT_OF_RANGE'));
  assert.ok(bad.findings.some((f) => f.code === 'SIM_RC_RISETIME_EXCEEDED'));
  assert.ok(bad.findings.some((f) => f.code === 'SIM_RC_FREQ_OUT_OF_RANGE'));

  const mockReport = {
    verdict: 'FAIL',
    layers: [{ layer: 'L4_TOPOLOGY_BOM', verdict: 'FAIL', findings: bad.findings }],
  } as unknown as JudgeReport;
  assert.equal(classifyFailure(mockReport).primary, 'PHYSICS_SIM_VIOLATION');
});
