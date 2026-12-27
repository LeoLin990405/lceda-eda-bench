export interface BoardTruthComponent {
  designator: string;
  value: string;
  footprint: string;
  lcscCode?: string;
  /** Keywords / laser markings expected on the physical IC/component */
  expectedMarkings?: string[];
  category?: string;
  required?: boolean;
}

export interface ReferenceBoardContract {
  id: string;
  name: string;
  subtitle: string;
  kind: 'real_board_contract';
  tips: string;
  expectedBom: BoardTruthComponent[];
}

/**
 * Built-in Reference Board Contracts for real hardware boards so DSLR real-board photos
 * are reconciled against explicit engineering expectations (never blind guessing).
 */
export const REFERENCE_BOARD_CONTRACTS: readonly ReferenceBoardContract[] = [
  {
    id: 'ws-ref-pico-2w',
    name: 'Raspberry Pi Pico 2 W',
    subtitle: 'RP2350A + CYW43439 无线模组 · 高密度 0402 双面参考板',
    kind: 'real_board_contract',
    tips: '先拍正面全图，再框选 RP2350A 主控、Flash 与电源区做 1:1 局部核销，系统将按下方参考 BOM 逐项比对并查立创替代料。',
    expectedBom: [
      { designator: 'U1', value: 'RP2350A', footprint: 'QFN-60', expectedMarkings: ['RP2350', 'RP2350A'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'W25Q32RV / 4MB QSPI Flash', footprint: 'SOIC-8 / WSON-8', expectedMarkings: ['25Q32', 'W25Q32'], category: 'memory', required: true },
      { designator: 'U3', value: 'RT6154 / Buck-Boost 3.3V', footprint: 'WDFN-10', expectedMarkings: ['RT6154', '6154'], category: 'pmic_power', required: true },
      { designator: 'RM1', value: 'CYW43439 Wi-Fi/BLE Module', footprint: 'Shielded Module', expectedMarkings: ['CYW43439', '43439', 'Infineon'], category: 'wireless_rf', required: true },
      { designator: 'J1', value: 'Micro-USB', footprint: 'USB-MicroB', expectedMarkings: ['USB'], category: 'connector', required: true },
      { designator: 'Y1', value: '12MHz Crystal', footprint: 'SMD-3225', expectedMarkings: ['12.0', '12M'], category: 'crystal', required: true },
    ],
  },
  {
    id: 'ws-ref-xiaobao-rk3566',
    name: '小宝 NAS RK3566',
    subtitle: 'RK3566 + RK809 PMIC + DDR4 + eMMC + 千兆网口与存储接口',
    kind: 'real_board_contract',
    tips: '建议按「主控+内存」「PMIC 供电电感」「网口/SATA/NVMe 接口」分区域框选 ROI 核销，系统会自动逐件对账并核查立创商城库存。',
    expectedBom: [
      { designator: 'U1', value: 'Rockchip RK3566', footprint: 'FCBGA-576', expectedMarkings: ['RK3566'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'RK809-5 PMIC', footprint: 'QFN-68', expectedMarkings: ['RK809', '809-5'], category: 'pmic_power', required: true },
      { designator: 'U3', value: 'LPDDR4 / DDR4 DRAM', footprint: 'FBGA-200', expectedMarkings: ['DDR4', 'LPDDR4', 'H9H', 'MT53', 'K4F', 'SEC'], category: 'memory', required: true },
      { designator: 'U4', value: 'eMMC Flash', footprint: 'FBGA-153', expectedMarkings: ['EMMC', 'KLMB', 'KLMC', 'THGBM', 'FORESEE', 'SDIN'], category: 'memory', required: true },
      { designator: 'U5', value: 'Gigabit Ethernet PHY', footprint: 'QFN-40 / QFN-48', expectedMarkings: ['RTL8211', '8211F', 'YT8531'], category: 'interface_phy', required: true },
      { designator: 'J_LAN', value: 'RJ45 Gigabit Port', footprint: 'RJ45', expectedMarkings: ['RJ45', 'LAN', 'ETH'], category: 'connector', required: true },
    ],
  },
  {
    id: 'ws-ref-rk3568',
    name: 'RK3568 开发板',
    subtitle: 'RK3568 工业级多层 BGA + RK809 PMIC + DDR4 + 高速外设压测板',
    kind: 'real_board_contract',
    tips: '工业高密度主板，单反原图务必配合 1:1 ROI 局部切片核销各功能区芯片丝印，同时检验多模态模型的高密度读字精度。',
    expectedBom: [
      { designator: 'U1', value: 'Rockchip RK3568', footprint: 'FCBGA-636', expectedMarkings: ['RK3568'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'RK809-5 PMIC', footprint: 'QFN-68', expectedMarkings: ['RK809', '809-5'], category: 'pmic_power', required: true },
      { designator: 'U3', value: 'DDR4 / LPDDR4X DRAM', footprint: 'FBGA', expectedMarkings: ['DDR4', 'LPDDR4', 'SEC', 'MT53', 'H9H', 'CXDB'], category: 'memory', required: true },
      { designator: 'U4', value: 'eMMC Flash', footprint: 'FBGA-153', expectedMarkings: ['EMMC', 'KLMC', 'KLMD', 'FORESEE', 'THGB'], category: 'memory', required: true },
      { designator: 'U5', value: 'Gigabit PHY (RTL8211F / YT8531)', footprint: 'QFN-40 / QFN-48', expectedMarkings: ['RTL8211', '8211F', 'YT8531'], category: 'interface_phy', required: true },
      { designator: 'U6', value: 'USB-UART / Hub / Codec IC', footprint: 'QFN / SOIC', expectedMarkings: ['CH340', 'CP210', 'FE1.1', 'GL850', 'ES8388'], category: 'interface_phy', required: false },
    ],
  },
];
