# Hardware

One device per classroom. It reads cards and fingerprints and shows the server's answer; the server
decides what a scan means (see [DEVICE_API.md](DEVICE_API.md)). When the network is down it decides
by itself from its cached roster and settings and syncs later.

## Parts

| Part | Notes |
|---|---|
| ESP32-WROOM-32 dev board, 38 pins | Wi-Fi, two SPI buses, two UARTs |
| AS608 optical fingerprint sensor (UART) | templates stored inside the sensor, capacity 162 by default |
| RC522 RFID reader, 13.56 MHz (SPI) | MIFARE cards (NFC-compatible); **3.3 V only** |
| LCD 20x4 with I2C backpack | address `0x27` (or `0x3F`) |
| DS3231 real-time clock (I2C) | address `0x68`; keeps time without Wi-Fi |
| Micro-SD module (SPI) | offline queue `/queue.jsonl`, cached config |
| 4x3 membrane keypad | `*` = menu / cancel, `#` = OK |
| 2 LEDs (green, red) + 2 × 220 Ω | |
| 5 V active buzzer | |
| 5 V 3 A adapter, rocker switch | |
| 3D-printed enclosure | |

## Pin map (final)

This matches the wiring diagram. Every pin is a named constant in `firmware/src/config.h`. Do not move
a wire without updating both.

| Module | Module pin | ESP32 pin | Notes |
|---|---|---|---|
| AS608 fingerprint | TX | **GPIO36 (VP)** | ESP32 RX (input-only pin). `Serial2.begin(57600, SERIAL_8N1, 36, 17)` |
| AS608 fingerprint | RX | **GPIO17** | ESP32 TX |
| AS608 fingerprint | V+ / GND | **3.3 V** / GND | 6-pin 3.3 V module. T-OUT (touch) and T-3V3 are not connected |
| RC522 RFID (SPI #1, VSPI) | SDA (SS) | **GPIO5** | |
| RC522 RFID | SCK | **GPIO18** | |
| RC522 RFID | MOSI | **GPIO23** | |
| RC522 RFID | MISO | **GPIO35** | input-only, fine for MISO. `SPI.begin(18, 35, 23, 5)` |
| RC522 RFID | RST / 3.3V / GND | 3.3 V rail / 3.3 V / GND | RST tied high: use `MFRC522::UNUSED_PIN` (soft reset). IRQ not used |
| Micro-SD (SPI #2, HSPI) | CS | **GPIO32** | separate bus, so the SD card cannot block the RFID reader |
| Micro-SD | SCK | **GPIO14** | |
| Micro-SD | MOSI | **GPIO13** | |
| Micro-SD | MISO | **GPIO34** | input-only. `SPIClass sdSPI(HSPI); sdSPI.begin(14, 34, 13, 32); SD.begin(32, sdSPI)` |
| Micro-SD | VCC / GND | 5 V rail / GND | the module has its own 3.3 V regulator |
| LCD + DS3231 (shared I2C) | SDA | **GPIO21** | |
| LCD + DS3231 | SCL | **GPIO22** | LCD VCC 5 V; DS3231 VCC **3.3 V** |
| Keypad 4x3 | pins 1–4 (rows R1–R4) | **GPIO4, 16, 19, 27** | pins counted from the left, keys facing you |
| Keypad 4x3 | pins 5–7 (columns C1–C3) | **GPIO2, 12, 15** | strapping pins, see below |
| Green LED (via 220 Ω) | + | **GPIO25** | − to GND |
| Red LED (via 220 Ω) | + | **GPIO26** | − to GND |
| Buzzer (active) | + | **GPIO33** | − to GND |

If the keypad reports the wrong keys, swap the row or column order **in `config.h`**. Never rewire.

## Power

The 5 V 3 A adapter feeds the 5 V rail through the rocker switch. The ESP32 board's regulator makes 3.3 V
for the RC522, the DS3231 and the fingerprint sensor.

Rough peak current:

| Load | Peak |
|---|---|
| ESP32 (Wi-Fi transmit) | ~250 mA |
| AS608 while capturing | ~120 mA |
| SD card while writing | ~100 mA |
| LCD backlight | ~80 mA |
| RC522 | ~30 mA |
| Buzzer + LEDs | ~50 mA |
| **Total** | **~630 mA** |

That is well inside 3 A, so the adapter has plenty of headroom. The board's 3.3 V regulator carries only
the ESP32, the RC522, the DS3231 and the fingerprint sensor (about 420 mA at peak; most dev boards use a 1 A AMS1117).

- Use a short, thick USB/power lead. Voltage dips during Wi-Fi transmit are the most common cause of
  random resets ("brownout detector was triggered").
- A 100–470 µF capacitor across the 3.3 V supply near the fingerprint sensor smooths its start-up current.
- The DS3231 coin cell (CR2032) keeps the clock running while the power is off.

## Things to watch

- **I2C at 5 V:** the LCD backpack pulls SDA/SCL up to 5 V. The ESP32 is a 3.3 V part. It normally works
  because the pull-ups are weak, but the safe options are to remove the backpack's pull-up resistors
  (the DS3231 board already has pull-ups to 3.3 V) or to add a small I2C level shifter.
- **Strapping pins (GPIO2, 12, 15):** the keypad columns use them. GPIO12 must be low at boot, or the
  flash voltage is set wrong and the board fails to start. The firmware must not drive these pins until
  boot has finished. **Don't hold a key while switching the device on.**
- **Input-only pins (GPIO34, 35, 36)** have no internal pull-ups. They are used only as inputs (MISO,
  sensor TX), which is correct.
- **RC522 is 3.3 V only.** 5 V on its VCC pin destroys it.
- **Buzzer:** the active buzzer is driven straight from GPIO33. If it is too quiet, or draws more than
  about 20 mA, drive it through an NPN transistor (e.g. 2N2222 with a 1 kΩ base resistor) instead.
  This needs no pin change.
- **Fingerprint UART** runs at 57 600 baud. The AS608's TX is 3.3 V logic, safe for GPIO36.

## Bring-up order

Flash the hardware test firmware (`firmware/src/hwtest/hw_test.cpp`) and use its Serial menu
(115 200 baud) to test one module at a time:

```bash
cd firmware
pio run -e hwtest -t upload
pio device monitor
```

Order: `0` I2C scan (LCD + RTC addresses), `1` LCD, `2` RTC, `5` keypad, `3` RFID, `4` fingerprint
(enroll + search), `7` SD, `6` LEDs and buzzer. `a` runs the checks that need no person; `r` prints a
PASS/FAIL summary to copy into [TEST_RESULTS.md](TEST_RESULTS.md).
