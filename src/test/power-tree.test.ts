import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJlcNetlist } from '../core/netlist-parser.js';
import {
  discoverAnalogRcStages,
  extractPowerTree,
  inferRailVoltageV,
  renderPowerTreeAscii,
} from '../core/power-tree.js';
import type { SpiceEnginePort } from '../core/sim-types.js';
import { detectNgspice } from '../drivers/ngspice-driver.js';
import { runAutoPowerTreeAndAnalogAudit } from '../judge/powertree-sim.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const UNAVAILABLE_SPICE: SpiceEnginePort = {
  available: false,
  version: 'unavailable',
  async runDeck() {
    return { ok: false, engine: 'unavailable', stdout: '', stderr: 'disabled in test', durationMs: 0 };
  },
};

function makeFixtureLdoNetlistJson(includeSensorHubSheet2: boolean): string {
  const components: Record<string, unknown> = {
    gge1: {
      props: { Designator: 'J1', Name: '={Manufacturer Part}', 'Manufacturer Part': 'TYPE-C-31-M-12', FootprintName: 'USB-C_SMD-TYPE-C-31-M-12_1' },
      pinInfoMap: {
        A4B9: { number: 'A4B9', name: 'VBUS', net: 'VBUS_RAW' },
        A1B12: { number: 'A1B12', name: 'GND', net: 'GND' },
        A5: { number: 'A5', name: 'CC1', net: 'USB_CC1' },
        B5: { number: 'B5', name: 'CC2', net: 'USB_CC2' },
      },
    },
    gge2: {
      props: { Designator: 'R1', Value: '5.1kΩ', Name: '={Value}', FootprintName: 'R0603' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'USB_CC1' } },
    },
    gge3: {
      props: { Designator: 'R2', Value: '5.1kΩ', Name: '={Value}', FootprintName: 'R0603' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'USB_CC2' } },
    },
    gge4: {
      props: { Designator: 'D1', Name: '={Manufacturer Part}', 'Manufacturer Part': 'SS34', FootprintName: 'SMA_L4.3-W2.6-LS5.2-RD' },
      pinInfoMap: { '1': { number: '1', name: 'K', net: 'VIN_5V' }, '2': { number: '2', name: 'A', net: 'VBUS_RAW' } },
    },
    gge5: {
      props: { Designator: 'C1', Value: '10uF', Name: '={Value}', FootprintName: 'C0805' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'VIN_5V' } },
    },
    gge6: {
      props: {
        Designator: 'U1',
        Name: 'AMS1117-3.3',
        'Manufacturer Part': 'AMS1117-3.3',
        DeviceName: 'AMS1117-3.3_C6186',
        FootprintName: 'SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR',
        Description: '输出极性:正极;工作电压:15V;输出电压:3.3V;输出电流:1A;输出类型:固定;',
      },
      pinInfoMap: {
        '1': { number: '1', name: 'GND', net: 'GND' },
        '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
        '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
        '4': { number: '4', name: 'VOUT', net: 'VDD_3V3' },
      },
    },
    gge7: {
      props: { Designator: 'C2', Value: '10uF', Name: '={Value}', FootprintName: 'C0805' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
    },
    gge8: {
      props: { Designator: 'C3', Value: '100nF', Name: 'CC0603KRX7R9BB104', FootprintName: 'C0603' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
    },
    gge9: {
      props: { Designator: 'R3', Value: '1kΩ', Name: '={Value}', FootprintName: 'R0603' },
      pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'PWR_LED_A' } },
    },
    gge10: {
      props: { Designator: 'LED1', Name: '={Manufacturer Part}', 'Manufacturer Part': 'KT-0603G', FootprintName: 'LED0603-RD' },
      pinInfoMap: { '1': { number: '1', name: 'K', net: 'GND' }, '2': { number: '2', name: 'A', net: 'PWR_LED_A' } },
    },
    gge11: {
      props: { Designator: 'J2', Name: '={Manufacturer Part}', 'Manufacturer Part': 'B-2100S04P-A110', FootprintName: 'HDR-TH_4P-P2.54-V-M' },
      pinInfoMap: {
        '1': { number: '1', name: '1', net: 'VIN_5V' },
        '2': { number: '2', name: '2', net: 'VDD_3V3' },
      },
    },
  };

  if (includeSensorHubSheet2) {
    Object.assign(components, {
      gge202: {
        props: { Designator: 'C101', Value: '10uF', FootprintName: 'C0805' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
      },
      gge203: {
        props: { Designator: 'C102', Value: '100nF', FootprintName: 'C0603' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'GND' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
      },
      gge204: {
        props: { Designator: 'R101', Value: '4.7kΩ', FootprintName: 'R0603' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SDA' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
      },
      gge205: {
        props: { Designator: 'R102', Value: '4.7kΩ', FootprintName: 'R0603' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'I2C_SCL' }, '2': { number: '2', name: '2', net: 'VDD_3V3' } },
      },
      gge208: {
        props: { Designator: 'R103', Value: '2kΩ', FootprintName: 'R0603' },
        pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'P2_BUS_LED_A' } },
      },
    });
  }

  return JSON.stringify({
    version: '2.0.0',
    projectId: includeSensorHubSheet2 ? 'board-4layer-usb-sensor-hub' : 'board-ldo-3v3-power',
    components,
  });
}

test('extractPowerTree: fixed LDO + switching Buck feedback divider (45.3k/10k, Vref=0.6V -> 3.318V) + cascaded ASCII', () => {
  assert.equal(inferRailVoltageV('VBUS'), 5.0);
  assert.equal(inferRailVoltageV('VIN_5V'), 5.0);
  assert.equal(inferRailVoltageV('VDD_3V3'), 3.3);
  assert.equal(inferRailVoltageV('1V8'), 1.8);
  assert.equal(inferRailVoltageV('12V'), 12.0);
  assert.equal(inferRailVoltageV('VBAT'), 3.7);

  const netlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      projectId: 'power-tree-nominal',
      components: {
        u1: {
          props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223' },
          pinInfoMap: {
            '1': { number: '1', name: 'GND', net: 'GND' },
            '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
            '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
          },
        },
        u2: {
          props: { Designator: 'U2', Value: 'SY8089AAC', FootprintName: 'SOT-23-5' },
          pinInfoMap: {
            '1': { number: '1', name: 'EN', net: 'VIN_5V' },
            '2': { number: '2', name: 'GND', net: 'GND' },
            '3': { number: '3', name: 'SW', net: 'SW_BUCK' },
            '4': { number: '4', name: 'VIN', net: 'VIN_5V' },
            '5': { number: '5', name: 'FB', net: 'FB_3V3' },
          },
        },
        l1: {
          props: { Designator: 'L1', Value: '2.2uH', FootprintName: 'L0603' },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'SW_BUCK' },
            '2': { number: '2', name: '2', net: 'SYS_3V3' },
          },
        },
        r_top: {
          props: { Designator: 'R10', Value: '45.3kΩ', FootprintName: 'R0603' },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'SYS_3V3' },
            '2': { number: '2', name: '2', net: 'FB_3V3' },
          },
        },
        r_bot: {
          props: { Designator: 'R11', Value: '10kΩ', FootprintName: 'R0603' },
          pinInfoMap: {
            '1': { number: '1', name: '1', net: 'FB_3V3' },
            '2': { number: '2', name: '2', net: 'GND' },
          },
        },
        u3: {
          props: { Designator: 'U3', Value: 'ME6211C18M5G', FootprintName: 'QFN-16' },
          pinInfoMap: {
            '1': { number: '1', name: 'VIN', net: 'SYS_3V3' },
            '2': { number: '2', name: 'GND', net: 'GND' },
            '3': { number: '3', name: 'VOUT', net: 'VDD_1V8' },
          },
        },
        u4: {
          props: { Designator: 'U4', Value: 'TP4056', FootprintName: 'SOIC-8' },
          pinInfoMap: {
            '3': { number: '3', name: 'GND', net: 'GND' },
            '4': { number: '4', name: 'VCC', net: 'VBUS' },
            '5': { number: '5', name: 'BAT', net: 'VBAT' },
          },
        },
        u_mcu: {
          props: { Designator: 'U9', Value: 'STM32F103C8T6', FootprintName: 'LQFP-48' },
          pinInfoMap: {
            '1': { number: '1', name: 'VDD', net: 'VDD_3V3' },
            '2': { number: '2', name: 'VSS', net: 'GND' },
            '3': { number: '3', name: 'PA0', net: 'SIG_OUT' },
          },
        },
      },
    }),
  );

  const tree = extractPowerTree(netlist, { ambientTempC: 25, assumedLoadMa: 200 });
  assert.equal(tree.nodes.length, 4); // U9 MCU must NOT be flagged as a regulator
  assert.equal(tree.warnings.length, 0);

  const u1 = tree.nodes.find((n) => n.designator === 'U1')!;
  assert.equal(u1.topology, 'ldo');
  assert.equal(u1.inputRail, 'VIN_5V');
  assert.equal(u1.outputRail, 'VDD_3V3');
  assert.equal(u1.thetaJaCPerW, 60);
  assert.equal(u1.powerDissW, 0.34);
  assert.equal(u1.estimatedTjC, 45.4);
  assert.equal(u1.thermalWarning, false);

  const u2 = tree.nodes.find((n) => n.designator === 'U2')!;
  assert.equal(u2.topology, 'buck');
  assert.equal(u2.inputRail, 'VIN_5V');
  assert.equal(u2.outputRail, 'SYS_3V3');
  assert.equal(u2.thetaJaCPerW, 200);
  assert.ok(u2.feedbackDivider !== null);
  assert.equal(u2.feedbackDivider.vRefV, 0.6);
  assert.equal(u2.feedbackDivider.computedVoutV, 3.318);
  assert.equal(u2.computedVoutV, 3.318);
  assert.ok(u2.feedbackDivider.voltageMismatchPct !== null && u2.feedbackDivider.voltageMismatchPct < 1);
  assert.equal(u2.feedbackDivider.mismatchWarning, false);
  assert.equal(u2.efficiency, 0.88);
  assert.equal(u2.thermalWarning, false);

  const u3 = tree.nodes.find((n) => n.designator === 'U3')!;
  assert.equal(u3.topology, 'ldo');
  assert.equal(u3.thetaJaCPerW, 45);
  assert.equal(u3.inputRail, 'SYS_3V3');
  assert.equal(u3.outputRail, 'VDD_1V8');

  const u4 = tree.nodes.find((n) => n.designator === 'U4')!;
  assert.equal(u4.topology, 'charger');
  assert.equal(u4.thetaJaCPerW, 110);
  assert.equal(u4.inputRail, 'VBUS');
  assert.equal(u4.outputRail, 'VBAT');

  const ascii = renderPowerTreeAscii(tree);
  assert.ok(ascii.includes('VIN_5V ── U1 AMS1117-3.3 → VDD_3V3 (3.30V · Tj≈45°C)'), ascii);
  assert.ok(ascii.includes('VIN_5V ── U2 SY8089AAC → SYS_3V3 (3.32V · Tj≈'), ascii);
  assert.ok(ascii.includes('└─ SYS_3V3 ── U3 ME6211C18M5G → VDD_1V8'), ascii);
});

test('extractPowerTree flags bad feedback divider (>5% mismatch) and high junction temperature (Tj > 100°C)', () => {
  const netlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      projectId: 'power-tree-faults',
      components: {
        u1: {
          props: { Designator: 'U1', Value: 'TLV62569DBVR', FootprintName: 'SOT-23-5' },
          pinInfoMap: {
            '1': { number: '1', name: 'VIN', net: 'VIN_5V' },
            '2': { number: '2', name: 'GND', net: 'GND' },
            '3': { number: '3', name: 'SW', net: 'SW_1V8' },
            '4': { number: '4', name: 'FB', net: 'FB_1V8' },
          },
        },
        l1: {
          props: { Designator: 'L1', Value: '2.2uH' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'SW_1V8' }, '2': { number: '2', name: '2', net: 'VDD_1V8' } },
        },
        r1: {
          props: { Designator: 'R1', Value: '45.3kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_1V8' }, '2': { number: '2', name: '2', net: 'FB_1V8' } },
        },
        r2: {
          props: { Designator: 'R2', Value: '10kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'FB_1V8' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
        u2: {
          props: { Designator: 'U2', Value: 'XC6206P332MR', FootprintName: 'SOT-23' },
          pinInfoMap: {
            '1': { number: '1', name: 'GND', net: 'GND' },
            '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
            '3': { number: '3', name: 'VIN', net: 'VIN_12V' },
          },
        },
        u3: {
          props: { Designator: 'U3', Value: 'TPS5430', FootprintName: 'UNKNOWN-PKG' },
          pinInfoMap: {
            '1': { number: '1', name: 'VIN', net: 'VIN_12V' },
            '2': { number: '2', name: 'VOUT', net: 'VCC_5V' },
            '3': { number: '3', name: 'FB', net: 'FB_5V' },
          },
        },
        r3: {
          props: { Designator: 'R3', Value: '52.5kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VCC_5V' }, '2': { number: '2', name: '2', net: 'FB_5V' } },
        },
        r4: {
          props: { Designator: 'R4', Value: '10kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'FB_5V' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
      },
    }),
  );

  const tree = extractPowerTree(netlist, { ambientTempC: 25, assumedLoadMa: 200 });
  const u1 = tree.nodes.find((n) => n.designator === 'U1')!;
  assert.ok(u1.feedbackDivider !== null);
  assert.equal(u1.feedbackDivider.computedVoutV, 3.318);
  assert.equal(u1.namedOutputVoltageV, 1.8);
  assert.equal(u1.feedbackDivider.mismatchWarning, true);
  assert.ok((u1.voltageMismatchPct ?? 0) > 80);

  const u2 = tree.nodes.find((n) => n.designator === 'U2')!;
  assert.equal(u2.thetaJaCPerW, 200);
  assert.equal(u2.powerDissW, 1.74);
  assert.equal(u2.estimatedTjC, 373);
  assert.equal(u2.thermalWarning, true);

  const u3 = tree.nodes.find((n) => n.designator === 'U3')!;
  assert.equal(u3.thetaJaCPerW, 90);
  assert.equal(u3.feedbackDivider?.vRefV, 0.8);
  assert.equal(u3.feedbackDivider?.computedVoutV, 5);
  assert.equal(u3.feedbackDivider?.mismatchWarning, false);

  assert.equal(tree.warnings.length, 2);
  const ascii = renderPowerTreeAscii(tree);
  assert.ok(ascii.includes('FB MISMATCH'));
  assert.ok(ascii.includes('[HOT]'));
});

test('extractPowerTree handles 1117-ADJ (Vref=1.25V), LM27313 boost via diode, generic VIN/VOUT IC, and empty tree', () => {
  const nl = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      projectId: 'power-tree-extended',
      components: {
        u1: {
          props: { Designator: 'U1', Value: 'AMS1117-ADJ', FootprintName: 'SOT-223' },
          pinInfoMap: {
            '1': { number: '1', name: 'ADJ', net: 'ADJ_3V3' },
            '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
            '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
          },
        },
        r1: {
          props: { Designator: 'R1', Value: '1.64kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'ADJ_3V3' } },
        },
        r2: {
          props: { Designator: 'R2', Value: '1kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'ADJ_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
        u2: {
          props: { Designator: 'U2', Value: 'LM27313XMF', FootprintName: 'SOT-23-5' },
          pinInfoMap: {
            '1': { number: '1', name: 'SW', net: 'BOOST_SW' },
            '2': { number: '2', name: 'GND', net: 'GND' },
            '3': { number: '3', name: 'FB', net: 'BOOST_FB' },
            '5': { number: '5', name: 'VIN', net: 'VIN_5V' },
          },
        },
        l2: {
          props: { Designator: 'L2', Value: '10uH' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VIN_5V' }, '2': { number: '2', name: '2', net: 'BOOST_SW' } },
        },
        d2: {
          props: { Designator: 'D2', Value: 'SS34' },
          pinInfoMap: { '1': { number: '1', name: 'A', net: 'BOOST_SW' }, '2': { number: '2', name: 'K', net: 'VOUT_12V' } },
        },
        r3: {
          props: { Designator: 'R3', Value: '88.7kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VOUT_12V' }, '2': { number: '2', name: '2', net: 'BOOST_FB' } },
        },
        r4: {
          props: { Designator: 'R4', Value: '10kΩ' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'BOOST_FB' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
        u3: {
          props: { Designator: 'U3', Value: 'CUSTOM_REG_X', FootprintName: 'SOIC-8' },
          pinInfoMap: {
            '1': { number: '1', name: 'IN', net: 'VIN_5V' },
            '2': { number: '2', name: 'GND', net: 'GND' },
            '3': { number: '3', name: 'OUT', net: 'VDD_2V5' },
          },
        },
      },
    }),
  );

  const tree = extractPowerTree(nl);
  assert.equal(tree.nodes.length, 3);
  const u1 = tree.nodes.find((n) => n.designator === 'U1')!;
  assert.equal(u1.feedbackDivider?.vRefV, 1.25);
  assert.equal(u1.feedbackDivider?.computedVoutV, 3.3);
  assert.equal(u1.feedbackDivider?.mismatchWarning, false);

  const u2 = tree.nodes.find((n) => n.designator === 'U2')!;
  assert.equal(u2.topology, 'boost');
  assert.equal(u2.outputRail, 'VOUT_12V');
  assert.ok(u2.feedbackDivider !== null && Math.abs(u2.feedbackDivider.computedVoutV - 12.14) < 0.2);

  const u3 = tree.nodes.find((n) => n.designator === 'U3')!;
  assert.equal(u3.topology, 'ldo');
  assert.equal(u3.outputRail, 'VDD_2V5');
  assert.equal(u3.effectiveOutputVoltageV, 2.5);

  const emptyTree = extractPowerTree(parseJlcNetlist(JSON.stringify({ version: '2.0.0', components: {} })));
  assert.equal(renderPowerTreeAscii(emptyTree), '(no power regulators detected)');
});

test('discoverAnalogRcStages & runAutoPowerTreeAndAnalogAudit: LP + HP real NGspice vs analytical within 5% & cap at 6', async () => {
  const netlist = parseJlcNetlist(
    JSON.stringify({
      version: '2.0.0',
      projectId: 'analog-rc-audit',
      components: {
        u1: {
          props: { Designator: 'U1', Value: 'AMS1117-3.3', FootprintName: 'SOT-223' },
          pinInfoMap: {
            '1': { number: '1', name: 'GND', net: 'GND' },
            '2': { number: '2', name: 'VOUT', net: 'VDD_3V3' },
            '3': { number: '3', name: 'VIN', net: 'VIN_5V' },
          },
        },
        c_dec: {
          props: { Designator: 'C1', Value: '10uF', FootprintName: 'C0805' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
        r_pull: {
          props: { Designator: 'R1', Value: '4.7kΩ', FootprintName: 'R0603' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'VDD_3V3' }, '2': { number: '2', name: '2', net: 'I2C_SDA' } },
        },
        // Low-pass filter: R10=1kΩ + C10=100nF -> fc = 1591.549 Hz, tau = 100 us
        r10: {
          props: { Designator: 'R10', Value: '1kΩ', FootprintName: 'R0603' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'SENSOR_RAW' }, '2': { number: '2', name: '2', net: 'ADC_LPF' } },
        },
        c10: {
          props: { Designator: 'C10', Value: '100nF', FootprintName: 'C0603' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'ADC_LPF' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
        // High-pass filter: C11=100nF + R11=10kΩ -> fc = 159.155 Hz, tau = 1000 us
        c11: {
          props: { Designator: 'C11', Value: '100nF', FootprintName: 'C0603' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'MIC_IN' }, '2': { number: '2', name: '2', net: 'MIC_HPF' } },
        },
        r11: {
          props: { Designator: 'R11', Value: '10kΩ', FootprintName: 'R0603' },
          pinInfoMap: { '1': { number: '1', name: '1', net: 'MIC_HPF' }, '2': { number: '2', name: '2', net: 'GND' } },
        },
      },
    }),
  );

  const stages = discoverAnalogRcStages(netlist);
  assert.equal(stages.length, 2);
  const lp = stages.find((s) => s.kind === 'low_pass')!;
  const hp = stages.find((s) => s.kind === 'high_pass')!;
  assert.equal(lp.resistorDesignator, 'R10');
  assert.equal(lp.capacitorDesignator, 'C10');
  assert.equal(lp.inputNet, 'SENSOR_RAW');
  assert.equal(lp.outputNet, 'ADC_LPF');
  assert.ok(Math.abs(lp.calculatedCutoffHz - 1591.549) < 0.05);
  assert.equal(lp.tauUs, 100);

  assert.equal(hp.resistorDesignator, 'R11');
  assert.equal(hp.capacitorDesignator, 'C11');
  assert.equal(hp.inputNet, 'MIC_IN');
  assert.equal(hp.outputNet, 'MIC_HPF');
  assert.ok(Math.abs(hp.calculatedCutoffHz - 159.155) < 0.05);
  assert.equal(hp.tauUs, 1000);

  // 1. Deterministic analytical fallback run
  const analyticalRes = await runAutoPowerTreeAndAnalogAudit(netlist, { spiceDriver: UNAVAILABLE_SPICE });
  assert.equal(analyticalRes.engine, 'analytical');
  assert.equal(analyticalRes.passed, true);
  assert.equal(analyticalRes.rcSimulations.length, 2);
  for (const sim of analyticalRes.rcSimulations) {
    assert.equal(sim.engine, 'analytical');
    assert.equal(sim.passed, true);
    assert.ok(sim.errorPct < 2, `Analytical errorPct too high: ${sim.errorPct}%`);
  }

  // 2. Real NGspice run when available (verify live ngspice vs analytical match within 5%)
  const det = await detectNgspice();
  const liveRes = await runAutoPowerTreeAndAnalogAudit(netlist);
  assert.equal(liveRes.passed, true);
  assert.equal(liveRes.rcSimulations.length, 2);
  if (det.available) {
    assert.equal(liveRes.engine, 'ngspice');
    for (const sim of liveRes.rcSimulations) {
      assert.equal(sim.engine, 'ngspice');
      assert.equal(sim.passed, true);
      assert.ok(sim.errorPct <= 5, `NGspice vs analytical mismatch ${sim.errorPct}% > 5% on ${sim.stage.id}`);
    }
  }

  // 3. Stage cap at 6 when more than 6 RC stages exist
  const manyComps: Record<string, unknown> = {};
  for (let i = 1; i <= 8; i++) {
    manyComps[`r${i}`] = {
      props: { Designator: `R${i}`, Value: `${i}kΩ` },
      pinInfoMap: { '1': { number: '1', name: '1', net: `IN_${i}` }, '2': { number: '2', name: '2', net: `OUT_${i}` } },
    };
    manyComps[`c${i}`] = {
      props: { Designator: `C${i}`, Value: '100nF' },
      pinInfoMap: { '1': { number: '1', name: '1', net: `OUT_${i}` }, '2': { number: '2', name: '2', net: 'GND' } },
    };
  }
  const manyRes = await runAutoPowerTreeAndAnalogAudit(
    parseJlcNetlist(JSON.stringify({ version: '2.0.0', projectId: 'rc-cap-test', components: manyComps })),
    { spiceDriver: UNAVAILABLE_SPICE },
  );
  assert.equal(manyRes.discoveredStagesCount, 8);
  assert.equal(manyRes.rcStages.length, 6);
  assert.equal(manyRes.rcSimulations.length, 6);
});

test('real fixture boards (board-ldo-3v3-power & board-4layer-usb-sensor-hub) power-tree and analog audit', async () => {
  const ldoProject = JSON.parse(
    await readFile(path.join(REPO_ROOT, 'fixtures', 'board-ldo-3v3-power', 'LDO_3V3_Power_Module.eprj3'), 'utf8'),
  ) as { name: string };
  const hubProject = JSON.parse(
    await readFile(path.join(REPO_ROOT, 'fixtures', 'board-4layer-usb-sensor-hub', 'USB_4Layer_Sensor_Hub.eprj3'), 'utf8'),
  ) as { name: string };
  assert.equal(ldoProject.name, 'LDO_3V3_Power_Module');
  assert.equal(hubProject.name, 'USB_4Layer_Sensor_Hub');

  for (const isHub of [false, true]) {
    const nl = parseJlcNetlist(makeFixtureLdoNetlistJson(isHub));
    const audit = await runAutoPowerTreeAndAnalogAudit(nl);
    assert.equal(audit.passed, true);
    assert.equal(audit.powerTree.nodes.length, 1);
    const ldo = audit.powerTree.nodes[0]!;
    assert.equal(ldo.designator, 'U1');
    assert.equal(ldo.partName, 'AMS1117-3.3');
    assert.equal(ldo.inputRail, 'VIN_5V');
    assert.equal(ldo.outputRail, 'VDD_3V3');
    assert.equal(ldo.effectiveOutputVoltageV, 3.3);
    assert.equal(ldo.thetaJaCPerW, 60);
    assert.equal(ldo.estimatedTjC, 45.4);
    assert.equal(ldo.thermalWarning, false);
    assert.equal(audit.rcStages.length, 0); // Decoupling caps & I2C pull-ups must not false-trigger RC stages
    assert.ok(audit.powerTreeAscii.includes('VIN_5V ── U1 AMS1117-3.3 → VDD_3V3 (3.30V · Tj≈45°C)'));
  }

  // If a real JLCEDA CLI-exported .enet for board-4layer-usb-sensor-hub exists locally, verify it directly too
  const exportedEnet = path.join(REPO_ROOT, 'runs', 'v012-audit', 'artifacts', 'netlist.enet');
  const hasExported = await access(exportedEnet).then(() => true).catch(() => false);
  if (hasExported) {
    const realNl = parseJlcNetlist(await readFile(exportedEnet, 'utf8'));
    const realAudit = await runAutoPowerTreeAndAnalogAudit(realNl);
    assert.equal(realAudit.passed, true);
    assert.equal(realAudit.powerTree.nodes.length, 1);
    assert.equal(realAudit.powerTree.nodes[0]!.partName, 'AMS1117-3.3');
    assert.equal(realAudit.powerTree.nodes[0]!.outputRail, 'VDD_3V3');
    assert.equal(realAudit.rcStages.length, 0);
  }
});
