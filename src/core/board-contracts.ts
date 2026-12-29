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
  powerRails?: string[];
  interfaces?: string[];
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
    powerRails: ['VBUS 5V', 'VSYS 1.8V–5.5V', '3V3_OUT (RT6154 800mA)', 'DVDD 1.1V'],
    interfaces: ['Micro-USB 1.1', 'Wi-Fi 4 / BLE 5.2 (CYW43439)', 'SWD 3-pin', '26× GPIO / SPI / I2C / UART'],
    expectedBom: [
      { designator: 'U1', value: 'RP2350A Dual Cortex-M33/Hazard3', footprint: 'QFN-60 (7x7mm)', expectedMarkings: ['RP2350', 'RP2350A'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'W25Q32RV / 4MB QSPI Flash', footprint: 'WSON-8 / SOIC-8', expectedMarkings: ['25Q32', 'W25Q32'], category: 'memory', required: true },
      { designator: 'U3', value: 'RT6154GQW Buck-Boost 3.3V', footprint: 'WDFN-10 (2.5x2.5mm)', expectedMarkings: ['RT6154', '6154'], category: 'pmic_power', required: true },
      { designator: 'RM1', value: 'CYW43439 Wi-Fi/BLE Module', footprint: 'Shielded RF Module', expectedMarkings: ['CYW43439', '43439', 'Infineon'], category: 'wireless_rf', required: true },
      { designator: 'J1', value: 'Micro-USB Receptacle', footprint: 'USB-MicroB-SMD', expectedMarkings: ['USB'], category: 'connector', required: true },
      { designator: 'Y1', value: '12MHz Crystal Oscillator', footprint: 'SMD-3225', expectedMarkings: ['12.0', '12M', '12.000'], category: 'crystal', required: true },
      { designator: 'D1', value: 'MBR120VLSFT1G VBUS Schottky', footprint: 'SOD-123FL', expectedMarkings: ['B12', 'MBR120', 'SS14'], category: 'power_diode', required: false },
      { designator: 'SW1', value: 'BOOTSEL Tactile Switch', footprint: 'SW-SMD-3x4', expectedMarkings: ['BOOTSEL', 'SW'], category: 'switch', required: false },
    ],
  },
  {
    id: 'ws-ref-xiaobao-rk3566',
    name: '小宝 NAS RK3566',
    subtitle: 'RK3566 + RK809 PMIC + DDR4 + eMMC + 千兆网口与存储接口',
    kind: 'real_board_contract',
    tips: '建议按「主控+内存」「PMIC 供电电感」「网口/SATA/NVMe 接口」分区域框选 ROI 核销，系统会自动逐件对账并核查立创商城库存。',
    powerRails: ['DC-12V Input', 'VCC5V0_SYS', 'VCC3V3_SYS', 'VDD_CPU / VDD_LOGIC (RK809-5)', 'VCC_DDR 1.1V/1.2V'],
    interfaces: ['RJ45 Gigabit Ethernet', 'SATA / M.2 NVMe', 'USB 3.0 / USB 2.0', 'eMMC 5.1', 'Debug UART'],
    expectedBom: [
      { designator: 'U1', value: 'Rockchip RK3566 Quad A55 SoC', footprint: 'FCBGA-576', expectedMarkings: ['RK3566'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'RK809-5 Multi-Rail PMIC', footprint: 'QFN-68 (7x7mm)', lcscCode: 'C2875244', expectedMarkings: ['RK809', '809-5'], category: 'pmic_power', required: true },
      { designator: 'U3', value: 'LPDDR4 / DDR4 DRAM', footprint: 'FBGA-200', expectedMarkings: ['DDR4', 'LPDDR4', 'H9H', 'MT53', 'K4F', 'SEC', 'CXDB'], category: 'memory', required: true },
      { designator: 'U4', value: 'eMMC 5.1 Flash', footprint: 'FBGA-153', expectedMarkings: ['EMMC', 'KLMB', 'KLMC', 'THGBM', 'FORESEE', 'SDIN'], category: 'memory', required: true },
      { designator: 'U5', value: 'Gigabit Ethernet PHY', footprint: 'QFN-40 / QFN-48', expectedMarkings: ['RTL8211', '8211F', 'YT8531'], category: 'interface_phy', required: true },
      { designator: 'J_LAN', value: 'RJ45 Gigabit Port', footprint: 'RJ45-TH', expectedMarkings: ['RJ45', 'LAN', 'ETH'], category: 'connector', required: true },
      { designator: 'Y1', value: '24MHz Main Crystal', footprint: 'SMD-3225', expectedMarkings: ['24.0', '24M', '24.000'], category: 'crystal', required: false },
      { designator: 'U6', value: '12V-to-5V Synchronous Buck', footprint: 'SOIC-8 / QFN-16', expectedMarkings: ['SY8113', 'MP1482', 'TPS543', 'JW5068', 'RY8411'], category: 'pmic_power', required: false },
    ],
  },
  {
    id: 'ws-ref-rk3568',
    name: 'RK3568 开发板',
    subtitle: 'RK3568 工业级多层 BGA + RK809 PMIC + DDR4 + 高速外设压测板',
    kind: 'real_board_contract',
    tips: '工业高密度主板，单反原图务必配合 1:1 ROI 局部切片核销各功能区芯片丝印，同时检验多模态模型的高密度读字精度。',
    powerRails: ['DC-12V / Type-C PD', 'VCC5V0_SYS', 'VCC3V3_SYS', 'RK809-5 PMIC Rails', 'VDD_NPU / VDD_GPU'],
    interfaces: ['Gigabit Ethernet (RTL8211F/YT8531)', 'HDMI 2.0 / MIPI-DSI', 'PCIe 3.0 / SATA / NVMe', 'USB 3.0 OTG', 'UART / CAN / RS485'],
    expectedBom: [
      { designator: 'U1', value: 'Rockchip RK3568 Quad A55 SoC', footprint: 'FCBGA-636', expectedMarkings: ['RK3568'], category: 'mcu_soc', required: true },
      { designator: 'U2', value: 'RK809-5 Multi-Rail PMIC', footprint: 'QFN-68 (7x7mm)', lcscCode: 'C2875244', expectedMarkings: ['RK809', '809-5'], category: 'pmic_power', required: true },
      { designator: 'U3', value: 'DDR4 / LPDDR4X DRAM', footprint: 'FBGA-200', expectedMarkings: ['DDR4', 'LPDDR4', 'SEC', 'MT53', 'H9H', 'CXDB'], category: 'memory', required: true },
      { designator: 'U4', value: 'eMMC 5.1 Flash', footprint: 'FBGA-153', expectedMarkings: ['EMMC', 'KLMC', 'KLMD', 'FORESEE', 'THGB'], category: 'memory', required: true },
      { designator: 'U5', value: 'Gigabit PHY (RTL8211F / YT8531)', footprint: 'QFN-40 / QFN-48', expectedMarkings: ['RTL8211', '8211F', 'YT8531'], category: 'interface_phy', required: true },
      { designator: 'U6', value: 'USB-UART / Hub / Audio Codec', footprint: 'QFN / SOIC', expectedMarkings: ['CH340', 'CP210', 'FE1.1', 'GL850', 'ES8388'], category: 'interface_phy', required: false },
      { designator: 'Y1', value: '24MHz Main Crystal', footprint: 'SMD-3225', expectedMarkings: ['24.0', '24M', '24.000'], category: 'crystal', required: false },
      { designator: 'U7', value: 'SPI NOR Flash / Boot Memory', footprint: 'SOIC-8 / WSON-8', expectedMarkings: ['25Q128', 'W25Q', 'GD25Q', 'MX25L'], category: 'memory', required: false },
    ],
  },
  {
    id: 'ws-ref-spi-display',
    name: 'SPI / I2C 屏幕驱动模组参考板',
    subtitle: 'ST7789 / ILI9341 / ILI9488 / SSD1306 · LDO + 电平转换 + 背光驱动 + FPC 排线',
    kind: 'real_board_contract',
    tips: '适合各类 0.96–4.0 寸 SPI/I2C TFT/OLED 屏幕模组背面核验：拍摄背面 PCB 全图并框选 LDO、触摸/电平芯片与 FPC 焊盘，快速核销电源与接口器件。',
    powerRails: ['VCC 5V / 3.3V Input', 'VDD_3V3 (LDO Regulated)', 'LED_BL Backlight Drive'],
    interfaces: ['4-Wire SPI (SCLK/MOSI/CS/DC/RST)', 'I2C (SDA/SCL OLED/Touch)', 'FPC Ribbon (0.5mm Pitch)', '2.54mm Pin Header'],
    expectedBom: [
      { designator: 'U1', value: 'Display / Touch Controller IC', footprint: 'TSSOP-16 / QFN-16 / COG', expectedMarkings: ['XPT2046', 'ST7789', 'ILI9341', 'ILI9488', 'SSD1306', 'FT6336', 'CST816'], category: 'display_ctrl', required: true },
      { designator: 'U2', value: '3.3V LDO Regulator (AMS1117 / XC6206)', footprint: 'SOT-223 / SOT-23-3', lcscCode: 'C6186', expectedMarkings: ['AMS1117', '1117', '662K', 'XC6206', 'ME6211'], category: 'pmic_power', required: true },
      { designator: 'Q1', value: 'Backlight Drive Transistor (J3Y / AO3400)', footprint: 'SOT-23-3', expectedMarkings: ['J3Y', 'S8050', 'Y1', 'A09T', '3400', '2TY'], category: 'power_switch', required: true },
      { designator: 'J_FPC', value: 'Display FPC Ribbon Connector', footprint: 'FPC-0.5mm', expectedMarkings: ['FPC', 'LCD', 'DISP'], category: 'connector', required: true },
      { designator: 'J_HDR', value: '2.54mm SPI/I2C Pin Header', footprint: 'HDR-2.54mm', lcscCode: 'C124378', expectedMarkings: ['VCC', 'GND', 'SCL', 'SDA', 'SCK', 'MOSI'], category: 'connector', required: true },
      { designator: 'U3', value: 'Logic Level Shifter (74HC245 / TXS0108E)', footprint: 'TSSOP-14 / TSSOP-20', expectedMarkings: ['HC245', '74HC', 'LVC125', 'TXS0108', 'HEF4050'], category: 'interface_phy', required: false },
      { designator: 'C1', value: '10uF 3.3V Bulk Decoupling MLCC', footprint: '0805 / 0603', lcscCode: 'C15850', expectedMarkings: ['C1', '10uF'], category: 'passive', required: false },
    ],
  },
];
