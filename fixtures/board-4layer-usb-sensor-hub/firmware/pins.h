#pragma once
/*
 * Embedded Firmware Pin Contract for USB_Power_Sensor_Industrial (.eprj3)
 * Verified deterministically by `eda-bench check-pins` against exported .enet netlist.
 */

// @eda-pin J2.3 USB_DP macro=PIN_USB_DP
#define PIN_USB_DP       "J2.3"    // net=USB_DP
#define PIN_USB_DM       "J2.4"    // net=USB_DM

#define PIN_BUS_VDD_3V3  "J101.1"  // net=VDD_3V3
#define PIN_BUS_GND      "J101.2"  // net=GND
#define PIN_I2C_SDA      "J101.3"  // net=I2C_SDA
#define PIN_I2C_SCL      "J101.4"  // net=I2C_SCL
