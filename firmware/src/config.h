// config.h - every pin, address and hardware constant of the device.
//
// Pin map = CLAUDE.md section 4.1 and docs/HARDWARE.md. Do not rewire to fix a
// wrong reading: change the constant here (e.g. keypad row/column order).
#pragma once
#include <stdint.h>

// ---------------------------------------------------------------- fingerprint
// AS608-type optical sensor, 6-pin 3.3 V module, on UART2.
// V+ -> 3.3 V, GND -> GND. T-OUT (touch) and T-3V3 are not connected.
constexpr int      PIN_FP_RX = 36;  // ESP32 RX  <- sensor TX  (input-only pin)
constexpr int      PIN_FP_TX = 17;  // ESP32 TX  -> sensor RX
constexpr uint32_t FP_BAUD   = 57600;
constexpr uint16_t FP_CAPACITY_DEFAULT = 162;

// ---------------------------------------------------------------- RC522 RFID (SPI #1, VSPI)
constexpr int PIN_RFID_SS   = 5;
constexpr int PIN_RFID_SCK  = 18;
constexpr int PIN_RFID_MOSI = 23;
constexpr int PIN_RFID_MISO = 35;   // input-only pin, fine for MISO
// RST is tied to 3.3 V, so the library does a soft reset (MFRC522::UNUSED_PIN).

// ---------------------------------------------------------------- micro-SD (SPI #2, HSPI)
constexpr int      PIN_SD_CS   = 32;
constexpr int      PIN_SD_SCK  = 14;
constexpr int      PIN_SD_MOSI = 13;
constexpr int      PIN_SD_MISO = 34;  // input-only pin
constexpr uint32_t SD_SPI_HZ   = 4000000;

// ---------------------------------------------------------------- I2C: LCD 20x4 + DS3231
constexpr int      PIN_I2C_SDA = 21;
constexpr int      PIN_I2C_SCL = 22;
constexpr uint32_t I2C_HZ      = 100000;
constexpr uint8_t  LCD_ADDR_PRIMARY = 0x27;
constexpr uint8_t  LCD_ADDR_ALT     = 0x3F;
constexpr uint8_t  LCD_COLS = 20;
constexpr uint8_t  LCD_ROWS = 4;
constexpr uint8_t  RTC_ADDR = 0x68;
constexpr uint8_t  RTC_EEPROM_ADDR = 0x57;  // AT24C32 on most DS3231 boards (unused)

// ---------------------------------------------------------------- keypad 4x3
// Keypad pins 1-7 counted from the left, keys facing you: R1-R4, C1-C3.
// If keys read wrong, swap the order in these arrays - never rewire.
// GPIO2, 12 and 15 are strapping pins: don't hold a key while powering on.
constexpr uint8_t KEYPAD_ROWS = 4;
constexpr uint8_t KEYPAD_COLS = 3;
constexpr uint8_t KEYPAD_ROW_PINS[KEYPAD_ROWS] = {4, 16, 19, 27};
constexpr uint8_t KEYPAD_COL_PINS[KEYPAD_COLS] = {2, 12, 15};
constexpr char KEYPAD_KEYS[KEYPAD_ROWS][KEYPAD_COLS] = {
    {'1', '2', '3'},
    {'4', '5', '6'},
    {'7', '8', '9'},
    {'*', '0', '#'},
};
constexpr uint16_t KEYPAD_DEBOUNCE_MS = 30;

// ---------------------------------------------------------------- feedback
constexpr int PIN_LED_GREEN = 26;  // via 220 ohm (as wired on the real device, 11 Dec 2026)
constexpr int PIN_LED_RED   = 25;  // via 220 ohm
constexpr int PIN_BUZZER    = 33;  // 5 V active buzzer, + to GPIO, - to GND

// ---------------------------------------------------------------- time
// The DS3231 keeps UTC. Everything shown to people is Africa/Kigali (UTC+2, no DST).
constexpr int32_t KIGALI_UTC_OFFSET_S = 2 * 3600;

constexpr uint32_t SERIAL_BAUD = 115200;

// ---------------------------------------------------------------- network & server
// WIFI_SSID, WIFI_PASSWORD, SERVER_URL and DEVICE_KEY live in secrets.h (kept out of
// git because the repository is public). Copy secrets.example.h to secrets.h and edit it.
#if __has_include("secrets.h")
#include "secrets.h"
#elif !defined(HWTEST_BUILD)
#error "Create firmware/src/secrets.h from secrets.example.h (Wi-Fi, server URL, device key)"
#endif

#define FIRMWARE_VERSION "1.2.4"

// Name on the network: Wi-Fi hostname and OTA target "attendance-device.local".
// Give each device its own name when there are several (and match secrets.ini ota_host).
#define DEVICE_HOSTNAME "attendance-device"
constexpr uint16_t OTA_PORT = 3232;

constexpr uint32_t HTTP_TIMEOUT_MS      = 5000;    // DEVICE_API.md section 5
constexpr uint32_t HTTP_CONNECT_MS      = 3000;
constexpr uint32_t WIFI_BOOT_WAIT_MS    = 10000;   // boot never blocks longer on Wi-Fi
constexpr uint32_t HEARTBEAT_MS         = 60000;
constexpr uint32_t COMMAND_POLL_MS      = 5000;
constexpr uint32_t CONFIG_REFRESH_MS    = 10UL * 60UL * 1000UL;
constexpr uint32_t OFFLINE_PROBE_MS     = 30000;   // how often to look for the server when offline
constexpr uint32_t QUEUE_FLUSH_MS       = 10000;
constexpr uint8_t  QUEUE_BATCH          = 20;      // events per /events/batch call (server allows 200)
constexpr uint32_t CLOCK_DRIFT_MAX_S    = 2;       // set the DS3231 from server_time beyond this

// ---------------------------------------------------------------- user interface timing
constexpr uint32_t RESULT_SCREEN_MS     = 2500;
constexpr uint32_t MENU_TIMEOUT_MS      = 20000;
constexpr uint32_t CARD_DEBOUNCE_MS     = 2000;    // same card held on the reader
constexpr uint32_t FP_POLL_MS           = 120;
constexpr int      FP_TRIES             = 3;      // images read per touch before giving up
constexpr uint32_t READER_QUIET_MS      = 4000;   // no network housekeeping this soon after a finger or card
constexpr uint32_t READ_CARD_TIMEOUT_MS = 30000;
constexpr uint32_t ENROLL_STEP_MS       = 20000;
constexpr uint32_t BOOT_MENU_WINDOW_MS  = 1500;    // hold * this long at boot for the test menu
constexpr uint32_t BEEP_ON_MS           = 80;
constexpr uint32_t BEEP_GAP_MS          = 120;
constexpr uint32_t BLINK_MS             = 500;

// ---------------------------------------------------------------- rules (same as the server engine)
constexpr int CLOSE_GUARD_MIN = 2;  // a 2nd instructor scan within 2 min of opening does not close
constexpr int PENDING_GRACE_S = 5;  // a verification lives verify_timeout_s + 5 s
