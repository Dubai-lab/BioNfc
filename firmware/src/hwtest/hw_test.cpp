// hw_test.cpp - bench test for every module of the attendance device.
//
// Flash:   pio run -e hwtest -t upload
// Monitor: pio device monitor        (115200 baud)
// Then type a menu number and press Enter. Each test runs on its own, so a
// faulty module never blocks the others. 'r' prints a PASS/FAIL summary that
// can be copied into docs/TEST_RESULTS.md.
//
// This is a test program: short delay() calls are fine here. The real device
// firmware keeps its main loop non-blocking.

#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <SD.h>
#include <LiquidCrystal_I2C.h>
#include <RTClib.h>
#include <MFRC522.h>
#include <Adafruit_Fingerprint.h>
#include <Keypad.h>

#include "../config.h"

// ============================================================ results table

enum Part { P_I2C, P_LCD, P_RTC, P_RFID, P_FP, P_KEYPAD, P_FEEDBACK, P_SD, P_COUNT };
static const char* PART_NAME[P_COUNT] = {
    "I2C bus", "LCD 20x4", "DS3231 RTC", "RC522 RFID", "Fingerprint", "Keypad 4x3", "LEDs + buzzer", "SD card"};
enum State : uint8_t { ST_NOT_RUN, ST_PASS, ST_FAIL };
static State partState[P_COUNT];
static String partNote[P_COUNT];

static void record(Part p, bool ok, const String& note) {
  partState[p] = ok ? ST_PASS : ST_FAIL;
  partNote[p] = note;
  Serial.printf("  [%s] %s: %s\n", ok ? "PASS" : "FAIL", PART_NAME[p], note.c_str());
}

// ============================================================ serial helpers

static void flushInput() {
  delay(20);
  while (Serial.available()) Serial.read();
}

// Reads one line. timeoutMs = 0 waits forever. Accepts CR, LF or CRLF.
static String readLine(uint32_t timeoutMs = 0) {
  String s;
  const uint32_t t0 = millis();
  for (;;) {
    while (Serial.available()) {
      const char c = (char)Serial.read();
      if (c == '\r' || c == '\n') {
        if (s.length()) return s;
        continue;
      }
      if (c == 8 || c == 127) {
        if (s.length()) s.remove(s.length() - 1);
        continue;
      }
      s += c;
    }
    if (timeoutMs && millis() - t0 > timeoutMs) return s;
    delay(5);
  }
}

static bool askYes(const char* question) {
  Serial.printf("  %s (y/n): ", question);
  String a = readLine();
  a.trim();
  a.toLowerCase();
  Serial.println();
  return a.startsWith("y");
}

// true when the user typed anything (used to stop the live tests)
static bool stopRequested() {
  if (!Serial.available()) return false;
  flushInput();
  return true;
}

static void header(const char* title) {
  Serial.printf("\n---------------- %s ----------------\n", title);
}

// ============================================================ feedback (LEDs + buzzer)

static void feedbackPinsInit() {
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_LED_GREEN, LOW);
  digitalWrite(PIN_LED_RED, LOW);
  digitalWrite(PIN_BUZZER, LOW);
}

static void beep(uint8_t times, uint16_t onMs = 80) {
  for (uint8_t i = 0; i < times; i++) {
    digitalWrite(PIN_BUZZER, HIGH);
    delay(onMs);
    digitalWrite(PIN_BUZZER, LOW);
    if (i + 1 < times) delay(120);
  }
}

static void flash(int pin, uint16_t ms = 300) {
  digitalWrite(pin, HIGH);
  delay(ms);
  digitalWrite(pin, LOW);
}

static void testFeedback() {
  header("6  LEDs + buzzer");
  Serial.printf("  Green LED GPIO%d, red LED GPIO%d, buzzer GPIO%d\n", PIN_LED_GREEN, PIN_LED_RED, PIN_BUZZER);
  Serial.println("  Green LED on for 1 s ...");
  flash(PIN_LED_GREEN, 1000);
  Serial.println("  Red LED on for 1 s ...");
  flash(PIN_LED_RED, 1000);
  Serial.println("  Buzzer: 1 short beep (OK pattern) ...");
  beep(1);
  delay(700);
  Serial.println("  Red LED + 2 beeps (rejected pattern) ...");
  digitalWrite(PIN_LED_RED, HIGH);
  beep(2);
  delay(300);
  digitalWrite(PIN_LED_RED, LOW);
  Serial.println("  Slow green blink x3 (waiting-for-finger pattern) ...");
  for (int i = 0; i < 3; i++) {
    flash(PIN_LED_GREEN, 400);
    delay(400);
  }
  const bool g = askYes("Did the GREEN LED light?");
  const bool r = askYes("Did the RED LED light?");
  const bool b = askYes("Did the buzzer beep (1, then 2)?");
  String note = String("green ") + (g ? "ok" : "NO") + ", red " + (r ? "ok" : "NO") + ", buzzer " + (b ? "ok" : "NO");
  record(P_FEEDBACK, g && r && b, note);
  if (!g || !r) Serial.println("  Hint: check LED polarity (long leg = +, towards the GPIO through 220 ohm).");
  if (!b) Serial.println("  Hint: active buzzer + to GPIO33, - to GND. A passive buzzer only clicks.");
}

// ============================================================ I2C

static bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

static const char* i2cName(uint8_t a) {
  switch (a) {
    case 0x27: case 0x3F: return "LCD backpack (PCF8574)";
    case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26:
    case 0x38: case 0x39: case 0x3A: case 0x3B: case 0x3C: case 0x3D: case 0x3E:
      return "PCF8574 (LCD backpack, other address)";
    case 0x68: return "DS3231 RTC";
    case 0x57: return "AT24C32 EEPROM (on the RTC board)";
    default:   return "unknown";
  }
}

static void testI2cScan() {
  header("0  I2C scan");
  Serial.printf("  SDA GPIO%d, SCL GPIO%d\n", PIN_I2C_SDA, PIN_I2C_SCL);
  int found = 0;
  bool lcd = false, rtc = false;
  for (uint8_t a = 1; a < 127; a++) {
    if (i2cPresent(a)) {
      Serial.printf("  0x%02X  %s\n", a, i2cName(a));
      found++;
      if (a == LCD_ADDR_PRIMARY || a == LCD_ADDR_ALT) lcd = true;
      if (a == RTC_ADDR) rtc = true;
    }
  }
  if (!found) {
    Serial.println("  Nothing answered. Check SDA/SCL (21/22), GND and power of the LCD and RTC.");
  }
  record(P_I2C, lcd && rtc,
         String(found) + " device(s); LCD " + (lcd ? "found" : "MISSING") + ", RTC " + (rtc ? "found" : "MISSING"));
}

// ============================================================ 1  LCD

static LiquidCrystal_I2C* lcd = nullptr;
static uint8_t lcdAddr = 0;

static bool lcdStart() {
  if (lcd) return true;
  if (i2cPresent(LCD_ADDR_PRIMARY)) lcdAddr = LCD_ADDR_PRIMARY;
  else if (i2cPresent(LCD_ADDR_ALT)) lcdAddr = LCD_ADDR_ALT;
  else return false;
  lcd = new LiquidCrystal_I2C(lcdAddr, LCD_COLS, LCD_ROWS);
  lcd->init();
  lcd->backlight();
  return true;
}

static void lcdLines(const char* l0, const char* l1, const char* l2, const char* l3) {
  if (!lcd) return;
  const char* lines[4] = {l0, l1, l2, l3};
  lcd->clear();
  for (uint8_t r = 0; r < LCD_ROWS; r++) {
    lcd->setCursor(0, r);
    lcd->print(lines[r]);
  }
}

static void testLcd() {
  header("1  LCD 20x4");
  if (!lcdStart()) {
    record(P_LCD, false, "no answer at 0x27 or 0x3F - run 0 (I2C scan)");
    return;
  }
  Serial.printf("  LCD found at 0x%02X\n", lcdAddr);
  lcdLines("Attendance device", "LCD test  line 2", "Line 3: 20x4 OK", "12345678901234567890");
  Serial.println("  Showing 4 lines. The last line must show 1234567890 twice, full width.");
  Serial.println("  Blinking the backlight 2x ...");
  delay(1500);
  for (int i = 0; i < 2; i++) {
    lcd->noBacklight();
    delay(300);
    lcd->backlight();
    delay(300);
  }
  const bool ok = askYes("Do you see all 4 lines clearly?");
  if (!ok) {
    Serial.println("  Hint: backlight on but no text = turn the blue contrast screw on the back.");
    Serial.println("  Hint: garbage characters = loose wire on SDA/SCL or a 3.3/5 V issue.");
  }
  record(P_LCD, ok, String("address 0x") + String(lcdAddr, HEX) + (ok ? ", text readable" : ", text NOT readable"));
}

// ============================================================ 2  DS3231

static RTC_DS3231 rtc;
static bool rtcReady = false;

static String fmt(const DateTime& t) {
  char b[32];
  snprintf(b, sizeof b, "%04d-%02d-%02d %02d:%02d:%02d", t.year(), t.month(), t.day(), t.hour(), t.minute(), t.second());
  return b;
}

static DateTime kigali(const DateTime& utc) { return utc + TimeSpan(KIGALI_UTC_OFFSET_S); }

static void testRtc() {
  header("2  DS3231 real-time clock");
  if (!i2cPresent(RTC_ADDR)) {
    record(P_RTC, false, "no answer at 0x68 - check SDA/SCL and 3.3 V");
    return;
  }
  if (!rtcReady) rtcReady = rtc.begin(&Wire);
  if (!rtcReady) {
    record(P_RTC, false, "found at 0x68 but begin() failed");
    return;
  }
  if (rtc.lostPower()) Serial.println("  Note: the RTC lost power (new or flat coin cell). Set the time below.");
  Serial.println("  The RTC keeps UTC; Kigali = UTC+2. Reading for 3 s (seconds must tick):");
  uint8_t firstSec = rtc.now().second();
  bool ticked = false;
  for (int i = 0; i < 3; i++) {
    const DateTime n = rtc.now();
    Serial.printf("    UTC %s   Kigali %s\n", fmt(n).c_str(), fmt(kigali(n)).c_str());
    if (n.second() != firstSec) ticked = true;
    delay(1000);
  }
  if (!ticked) ticked = rtc.now().second() != firstSec;
  Serial.printf("  Temperature: %.2f C\n", rtc.getTemperature());

  Serial.println("  To set the clock type a KIGALI time  YYYY-MM-DD HH:MM:SS");
  Serial.println("  or 'b' = this program's build time (your PC clock), Enter = keep:");
  Serial.print("  > ");
  String s = readLine(30000);
  s.trim();
  Serial.println();
  if (s == "b" || s == "B") {
    const DateTime local(F(__DATE__), F(__TIME__));
    rtc.adjust(local - TimeSpan(KIGALI_UTC_OFFSET_S));
    Serial.printf("  Set to build time %s Kigali (a minute or two behind - fine for a test).\n", fmt(local).c_str());
  } else if (s.length()) {
    int y, mo, d, h, mi, se;
    if (sscanf(s.c_str(), "%d-%d-%d %d:%d:%d", &y, &mo, &d, &h, &mi, &se) == 6 && y >= 2024 && mo >= 1 && mo <= 12 &&
        d >= 1 && d <= 31 && h < 24 && mi < 60 && se < 60) {
      const DateTime local(y, mo, d, h, mi, se);
      rtc.adjust(local - TimeSpan(KIGALI_UTC_OFFSET_S));
      Serial.printf("  Set. Kigali %s\n", fmt(kigali(rtc.now())).c_str());
    } else {
      Serial.println("  Not understood - clock unchanged.");
    }
  }
  const DateTime n = rtc.now();
  const bool sane = n.year() >= 2025 && n.year() < 2100;
  record(P_RTC, ticked && sane,
         String("Kigali ") + fmt(kigali(n)) + (ticked ? ", ticking" : ", NOT ticking") + (sane ? "" : ", time not set"));
  if (lcd) lcdLines("RTC test", ("Kigali " + fmt(kigali(n)).substring(11)).c_str(), fmt(kigali(n)).substring(0, 10).c_str(), "");
}

// ============================================================ 3  RC522

static MFRC522 rfid(PIN_RFID_SS, MFRC522::UNUSED_PIN);
static bool rfidSpiStarted = false;

static uint8_t rfidStart() {
  if (!rfidSpiStarted) {
    SPI.begin(PIN_RFID_SCK, PIN_RFID_MISO, PIN_RFID_MOSI, PIN_RFID_SS);
    rfidSpiStarted = true;
  }
  rfid.PCD_Init();
  delay(50);
  return rfid.PCD_ReadRegister(MFRC522::VersionReg);
}

static String uidHex(const MFRC522::Uid& u) {
  String s;
  char b[3];
  for (byte i = 0; i < u.size; i++) {
    snprintf(b, sizeof b, "%02X", u.uidByte[i]);
    s += b;
  }
  return s;
}

static void testRfid() {
  header("3  RC522 RFID reader");
  Serial.printf("  SS GPIO%d, SCK %d, MOSI %d, MISO %d, RST tied to 3.3 V\n", PIN_RFID_SS, PIN_RFID_SCK, PIN_RFID_MOSI,
                PIN_RFID_MISO);
  const uint8_t v = rfidStart();
  const char* chip = v == 0x91 ? "MFRC522 v1.0" : v == 0x92 ? "MFRC522 v2.0" : v == 0x88 ? "FM17522 clone" :
                     v == 0x12 ? "clone (0x12)" : nullptr;
  Serial.printf("  Version register: 0x%02X %s\n", v, chip ? chip : "");
  if (v == 0x00 || v == 0xFF) {
    record(P_RFID, false, "no SPI answer (0x" + String(v, HEX) + ") - check wiring, 3.3 V, MISO on GPIO35");
    return;
  }
  Serial.println("  Tap cards now (green LED + beep on each read). Press Enter to stop.");
  if (lcd) lcdLines("RFID test", "Tap a card", "", "");
  flushInput();
  int reads = 0;
  String last;
  uint32_t lastAt = 0;
  while (!stopRequested()) {
    if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) {
      delay(20);
      continue;
    }
    const String uid = uidHex(rfid.uid);
    const auto type = rfid.PICC_GetType(rfid.uid.sak);
    rfid.PICC_HaltA();
    rfid.PCD_StopCrypto1();
    if (uid == last && millis() - lastAt < 2000) continue;  // same card held on the reader
    last = uid;
    lastAt = millis();
    reads++;
    Serial.printf("  Card UID %-14s (%d bytes, %s)\n", uid.c_str(), rfid.uid.size,
                  String(rfid.PICC_GetTypeName(type)).c_str());
    if (lcd) lcdLines("RFID test", "Card UID:", uid.c_str(), "");
    digitalWrite(PIN_LED_GREEN, HIGH);
    beep(1);
    digitalWrite(PIN_LED_GREEN, LOW);
  }
  record(P_RFID, reads > 0,
         String("chip 0x") + String(v, HEX) + ", " + reads + " card read(s)" + (reads ? ", last " + last : ""));
}

// ============================================================ 4  fingerprint

static Adafruit_Fingerprint finger(&Serial2);
static bool fpReady = false;
static uint32_t fpBaud = 0;

static const char* fpError(uint8_t c) {
  switch (c) {
    case FINGERPRINT_OK: return "ok";
    case FINGERPRINT_PACKETRECIEVEERR: return "communication error";
    case FINGERPRINT_NOFINGER: return "no finger";
    case FINGERPRINT_IMAGEFAIL: return "imaging error";
    case FINGERPRINT_IMAGEMESS: return "image too messy";
    case FINGERPRINT_FEATUREFAIL: return "could not find features";
    case FINGERPRINT_NOMATCH: return "no match";
    case FINGERPRINT_NOTFOUND: return "not found in the database";
    case FINGERPRINT_ENROLLMISMATCH: return "the two scans did not match";
    case FINGERPRINT_BADLOCATION: return "bad slot number";
    case FINGERPRINT_FLASHERR: return "flash write error";
    case FINGERPRINT_TIMEOUT: return "timeout (no reply)";
    case FINGERPRINT_BADPACKET: return "bad packet";
    default: return "error";
  }
}

// Opens UART2 on our own pins. finger.begin() is NOT used: it would re-open
// Serial2 on the default pins (RX = GPIO16 = keypad row 2).
static bool fpStart() {
  if (fpReady) return true;
  const uint32_t bauds[] = {FP_BAUD, 9600, 19200, 38400, 115200};
  for (uint32_t b : bauds) {
    Serial2.end();
    Serial2.begin(b, SERIAL_8N1, PIN_FP_RX, PIN_FP_TX);
    delay(b == FP_BAUD ? 300 : 100);  // sensor boot time
    if (finger.verifyPassword()) {
      fpReady = true;
      fpBaud = b;
      finger.getParameters();
      return true;
    }
    Serial.printf("  no answer at %lu baud\n", (unsigned long)b);
  }
  return false;
}

static uint8_t fpWaitImage(uint32_t timeoutMs) {
  const uint32_t t0 = millis();
  for (;;) {
    const uint8_t r = finger.getImage();
    if (r == FINGERPRINT_OK) return r;
    if (r != FINGERPRINT_NOFINGER) return r;
    if (millis() - t0 > timeoutMs) return FINGERPRINT_NOFINGER;
    if (Serial.available()) {
      flushInput();
      return FINGERPRINT_NOFINGER;
    }
    delay(50);
  }
}

static void fpWaitRemoved() {
  const uint32_t t0 = millis();
  while (finger.getImage() != FINGERPRINT_NOFINGER && millis() - t0 < 10000) delay(50);
}

static void fpInfo() {
  finger.getParameters();
  finger.getTemplateCount();
  Serial.printf("  Baud %lu, status 0x%04X, system id 0x%04X, capacity %u, security level %u\n",
                (unsigned long)fpBaud, finger.status_reg, finger.system_id, finger.capacity, finger.security_level);
  Serial.printf("  Device address 0x%08lX, packet length %u, templates stored: %u\n",
                (unsigned long)finger.device_addr, finger.packet_len, finger.templateCount);
}

static int askSlot(const char* what) {
  Serial.printf("  %s slot (1-%u): ", what, finger.capacity ? finger.capacity : FP_CAPACITY_DEFAULT);
  String s = readLine();
  Serial.println();
  const int id = s.toInt();
  const int cap = finger.capacity ? finger.capacity : FP_CAPACITY_DEFAULT;
  if (id < 1 || id > cap) {
    Serial.println("  Invalid slot.");
    return -1;
  }
  return id;
}

static bool fpEnroll() {
  const int id = askSlot("Enroll into");
  if (id < 0) return false;
  if (finger.loadModel(id) == FINGERPRINT_OK && !askYes("This slot already holds a finger. Overwrite?")) return false;

  Serial.println("  Place a finger on the sensor (15 s) ...");
  if (lcd) lcdLines("Enroll test", ("Slot " + String(id)).c_str(), "Place finger", "");
  uint8_t r = fpWaitImage(15000);
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed: %s\n", fpError(r)), false;
  r = finger.image2Tz(1);
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed: %s\n", fpError(r)), false;

  Serial.println("  Remove finger ...");
  if (lcd) lcdLines("Enroll test", ("Slot " + String(id)).c_str(), "Remove finger", "");
  beep(1);
  delay(800);
  fpWaitRemoved();

  Serial.println("  Place the SAME finger again (15 s) ...");
  if (lcd) lcdLines("Enroll test", ("Slot " + String(id)).c_str(), "Place same finger", "");
  r = fpWaitImage(15000);
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed: %s\n", fpError(r)), false;
  r = finger.image2Tz(2);
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed: %s\n", fpError(r)), false;
  r = finger.createModel();
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed: %s\n", fpError(r)), false;
  r = finger.storeModel(id);
  if (r != FINGERPRINT_OK) return Serial.printf("  Failed to store: %s\n", fpError(r)), false;

  Serial.printf("  Stored in slot %d.\n", id);
  if (lcd) lcdLines("Enroll test", ("Slot " + String(id)).c_str(), "Stored", "");
  digitalWrite(PIN_LED_GREEN, HIGH);
  beep(1);
  digitalWrite(PIN_LED_GREEN, LOW);
  return true;
}

// returns the matched slot, 0 = no match, -1 = no finger/error
static int fpSearch() {
  Serial.println("  Place a finger (10 s) ...");
  if (lcd) lcdLines("Search test", "Place finger", "", "");
  const uint32_t t0 = millis();
  uint8_t r = fpWaitImage(10000);
  if (r != FINGERPRINT_OK) return Serial.printf("  %s\n", fpError(r)), -1;
  r = finger.image2Tz(1);
  if (r != FINGERPRINT_OK) return Serial.printf("  %s\n", fpError(r)), -1;
  r = finger.fingerSearch();
  const uint32_t ms = millis() - t0;
  if (r == FINGERPRINT_OK) {
    Serial.printf("  MATCH: slot %u, confidence %u  (%lu ms from finger to answer)\n", finger.fingerID,
                  finger.confidence, (unsigned long)ms);
    if (lcd) lcdLines("Search test", ("Match: slot " + String(finger.fingerID)).c_str(),
                      ("Confidence " + String(finger.confidence)).c_str(), "");
    digitalWrite(PIN_LED_GREEN, HIGH);
    beep(1);
    digitalWrite(PIN_LED_GREEN, LOW);
    fpWaitRemoved();
    return finger.fingerID;
  }
  Serial.printf("  No match (%s)\n", fpError(r));
  if (lcd) lcdLines("Search test", "No match", "", "");
  digitalWrite(PIN_LED_RED, HIGH);
  beep(2);
  digitalWrite(PIN_LED_RED, LOW);
  fpWaitRemoved();
  return 0;
}

static void testFingerprint() {
  header("4  Fingerprint sensor");
  Serial.printf("  UART2: ESP32 RX GPIO%d <- sensor TX, ESP32 TX GPIO%d -> sensor RX, %lu baud\n", PIN_FP_RX, PIN_FP_TX,
                (unsigned long)FP_BAUD);
  if (!fpStart()) {
    record(P_FP, false, "no reply at any baud rate");
    Serial.println("  Hints: sensor TX -> GPIO36 and sensor RX -> GPIO17 (try swapping the two);");
    Serial.println("         V+ on 3.3 V for this 6-pin module; the sensor window glows briefly at power-on.");
    return;
  }
  Serial.println("  Sensor answered (password ok).");
  fpInfo();
  bool enrolled = false, matched = false;
  for (;;) {
    Serial.println("\n  i = info   e = enroll   s = search   c = count   d = delete slot   x = empty ALL   q = back");
    Serial.print("  fp> ");
    String c = readLine();
    c.trim();
    Serial.println();
    if (c == "q" || c == "Q") break;
    if (c == "i") fpInfo();
    else if (c == "e") enrolled |= fpEnroll();
    else if (c == "s") matched |= fpSearch() > 0;
    else if (c == "c") {
      finger.getTemplateCount();
      Serial.printf("  Templates stored: %u\n", finger.templateCount);
    } else if (c == "d") {
      const int id = askSlot("Delete");
      if (id > 0) Serial.printf("  Delete slot %d: %s\n", id, fpError(finger.deleteModel(id)));
    } else if (c == "x") {
      Serial.print("  This deletes EVERY stored finger. Type YES to confirm: ");
      String y = readLine();
      Serial.println();
      if (y == "YES") Serial.printf("  Empty database: %s\n", fpError(finger.emptyDatabase()));
      else Serial.println("  Cancelled.");
    }
  }
  finger.getTemplateCount();
  String note = String("baud ") + fpBaud + ", capacity " + finger.capacity + ", " + finger.templateCount + " stored";
  note += matched ? ", search matched" : (enrolled ? ", enrolled but no match yet" : ", no enroll/search done");
  record(P_FP, matched, note);
}

// ============================================================ 5  keypad

static byte kpRows[KEYPAD_ROWS];
static byte kpCols[KEYPAD_COLS];
static char kpMap[KEYPAD_ROWS * KEYPAD_COLS];
static Keypad* keypad = nullptr;

static void keypadStart() {
  if (keypad) return;
  for (uint8_t r = 0; r < KEYPAD_ROWS; r++) kpRows[r] = KEYPAD_ROW_PINS[r];
  for (uint8_t c = 0; c < KEYPAD_COLS; c++) kpCols[c] = KEYPAD_COL_PINS[c];
  for (uint8_t r = 0; r < KEYPAD_ROWS; r++)
    for (uint8_t c = 0; c < KEYPAD_COLS; c++) kpMap[r * KEYPAD_COLS + c] = KEYPAD_KEYS[r][c];
  keypad = new Keypad(kpMap, kpRows, kpCols, KEYPAD_ROWS, KEYPAD_COLS);
  keypad->setDebounceTime(KEYPAD_DEBOUNCE_MS);
}

static void testKeypad() {
  header("5  Keypad 4x3");
  Serial.println("  Rows R1-R4 = GPIO 4, 16, 19, 27   Columns C1-C3 = GPIO 2, 12, 15");
  Serial.println("  Press every key (1-9, *, 0, #). The key shown must be the key you pressed.");
  Serial.println("  Press Enter in the monitor to stop.");
  keypadStart();
  if (lcd) lcdLines("Keypad test", "Press keys", "", "");
  flushInput();
  String seen;
  while (!stopRequested()) {
    const char k = keypad->getKey();
    if (!k) {
      delay(5);
      continue;
    }
    int row = -1, col = -1;
    for (uint8_t r = 0; r < KEYPAD_ROWS; r++)
      for (uint8_t c = 0; c < KEYPAD_COLS; c++)
        if (KEYPAD_KEYS[r][c] == k) row = r, col = c;
    Serial.printf("  Key '%c'   (row R%d = GPIO%d, column C%d = GPIO%d)\n", k, row + 1, KEYPAD_ROW_PINS[row], col + 1,
                  KEYPAD_COL_PINS[col]);
    if (seen.indexOf(k) < 0) seen += k;
    if (lcd) {
      lcd->setCursor(0, 2);
      lcd->print("Key: ");
      lcd->print(k);
      lcd->setCursor(0, 3);
      lcd->print("Seen: ");
      lcd->print(seen.substring(0, 14));
    }
    beep(1, 30);
  }
  const bool ok = seen.length() == KEYPAD_ROWS * KEYPAD_COLS && askYes("Did every key show the right character?");
  if (seen.length() < KEYPAD_ROWS * KEYPAD_COLS)
    Serial.printf("  Only %u of 12 keys were pressed: %s\n", seen.length(), seen.c_str());
  if (!ok)
    Serial.println("  Hint: wrong characters = change the row/column order in src/config.h (do not rewire).");
  record(P_KEYPAD, ok, String(seen.length()) + "/12 keys seen" + (ok ? ", mapping correct" : ""));
}

// ============================================================ 7  SD card

static SPIClass sdSPI(HSPI);
static bool sdSpiStarted = false;

static void testSd() {
  header("7  Micro-SD card (HSPI)");
  Serial.printf("  CS GPIO%d, SCK %d, MOSI %d, MISO %d\n", PIN_SD_CS, PIN_SD_SCK, PIN_SD_MOSI, PIN_SD_MISO);
  if (!sdSpiStarted) {
    sdSPI.begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
    sdSpiStarted = true;
  }
  SD.end();
  bool mounted = SD.begin(PIN_SD_CS, sdSPI, SD_SPI_HZ);
  if (!mounted) {
    Serial.println("  Mount failed at 4 MHz, retrying at 1 MHz ...");
    SD.end();
    mounted = SD.begin(PIN_SD_CS, sdSPI, 1000000);
    if (mounted) Serial.println("  Mounted at 1 MHz: wiring is long/noisy - the device firmware will use 1 MHz.");
  }
  if (!mounted) {
    SD.end();
    // Raw probe: 80 clocks with CS high, then CMD0 (GO_IDLE). A card answers 0x01.
    pinMode(PIN_SD_CS, OUTPUT);
    sdSPI.beginTransaction(SPISettings(400000, MSBFIRST, SPI_MODE0));
    digitalWrite(PIN_SD_CS, HIGH);
    for (int i = 0; i < 10; i++) sdSPI.transfer(0xFF);
    digitalWrite(PIN_SD_CS, LOW);
    const uint8_t cmd0[6] = {0x40, 0, 0, 0, 0, 0x95};
    for (uint8_t b : cmd0) sdSPI.transfer(b);
    uint8_t resp = 0xFF;
    for (int i = 0; i < 16 && resp == 0xFF; i++) resp = sdSPI.transfer(0xFF);
    digitalWrite(PIN_SD_CS, HIGH);
    sdSPI.transfer(0xFF);
    sdSPI.endTransaction();
    Serial.printf("  Raw CMD0 answer: 0x%02X  ", resp);
    if (resp == 0x01) Serial.println("-> the card answers: wiring is OK, so the card is not FAT32 (format it on the PC).");
    else if (resp == 0xFF) Serial.println("-> nothing answers: no card, or MISO(34)/CS(32)/SCK(14)/MOSI(13) or VCC/GND wiring.");
    else if (resp == 0x00) Serial.println("-> MISO stuck low: MISO wire on the wrong pin, or a short to GND.");
    else Serial.println("-> garbled answer: loose wire or noisy connection.");
    record(P_SD, false, String("mount failed, raw CMD0 answer 0x") + String(resp, HEX));
    return;
  }
  const uint8_t t = SD.cardType();
  const char* type = t == CARD_MMC ? "MMC" : t == CARD_SD ? "SDSC" : t == CARD_SDHC ? "SDHC/SDXC" : "unknown";
  Serial.printf("  Card type %s, size %llu MB, used %llu MB\n", type, SD.cardSize() / (1024ULL * 1024ULL),
                SD.usedBytes() / (1024ULL * 1024ULL));

  const char* path = "/hwtest.txt";
  const String line = String("hw test write at uptime ") + millis() + " ms";
  File f = SD.open(path, FILE_WRITE);
  if (!f) {
    record(P_SD, false, "mounted but could not open a file for writing");
    return;
  }
  f.println(line);
  f.close();
  Serial.printf("  Wrote:    %s\n", line.c_str());

  f = SD.open(path, FILE_READ);
  String back = f ? f.readStringUntil('\n') : String();
  if (f) f.close();
  back.trim();
  Serial.printf("  Read back: %s\n", back.c_str());
  const bool same = back == line;

  // append test, the way the offline queue (queue.jsonl) will be written
  f = SD.open(path, FILE_APPEND);
  const bool appended = f && f.println("appended line");
  if (f) f.close();
  record(P_SD, same && appended,
         String(type) + ", " + (unsigned long)(SD.cardSize() / (1024ULL * 1024ULL)) + " MB, write/read " +
             (same ? "match" : "MISMATCH") + ", append " + (appended ? "ok" : "FAILED"));
}

// ============================================================ quick check + report

static void quickCheck() {
  header("a  Quick check (no interaction)");
  testI2cScan();
  if (lcdStart()) {
    lcdLines("Quick check", "running...", "", "");
    record(P_LCD, true, String("found at 0x") + String(lcdAddr, HEX) + " (use 1 to check the text)");
  } else {
    record(P_LCD, false, "not found on I2C");
  }
  if (i2cPresent(RTC_ADDR) && (rtcReady || (rtcReady = rtc.begin(&Wire)))) {
    const DateTime n = rtc.now();
    record(P_RTC, n.year() >= 2025, "Kigali " + fmt(kigali(n)) + (rtc.lostPower() ? " (lost power - set it with 2)" : ""));
  } else {
    record(P_RTC, false, "not found at 0x68");
  }
  const uint8_t v = rfidStart();
  record(P_RFID, v != 0x00 && v != 0xFF, String("version register 0x") + String(v, HEX) + " (use 3 to read a card)");
  if (fpStart()) {
    finger.getTemplateCount();
    record(P_FP, true, String("answers at ") + fpBaud + " baud, " + finger.templateCount + " stored (use 4 to enroll/search)");
  } else {
    record(P_FP, false, "no reply");
  }
  testSd();
  digitalWrite(PIN_LED_GREEN, HIGH);
  beep(1);
  digitalWrite(PIN_LED_GREEN, LOW);
  Serial.println("  Keypad and LEDs need a person: run 5 and 6.");
  if (lcd) lcdLines("Quick check", "done - see Serial", "", "");
}

static void report() {
  header("Summary");
  for (int p = 0; p < P_COUNT; p++) {
    const char* s = partState[p] == ST_PASS ? "PASS" : partState[p] == ST_FAIL ? "FAIL" : "not run";
    Serial.printf("  %-14s %-8s %s\n", PART_NAME[p], s, partNote[p].c_str());
  }
}

// ============================================================ menu

static void menu() {
  Serial.println();
  Serial.println("================ Attendance device - hardware test ================");
  Serial.println("  0  I2C scan              4  Fingerprint (info / enroll / search)");
  Serial.println("  1  LCD 20x4              5  Keypad 4x3");
  Serial.println("  2  DS3231 clock          6  LEDs + buzzer");
  Serial.println("  3  RC522 card reader     7  SD card");
  Serial.println("  a  quick check of all    r  summary (PASS/FAIL)    h  this menu");
  Serial.print("> ");
}

void setup() {
  feedbackPinsInit();
  Serial.begin(SERIAL_BAUD);
  delay(300);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, I2C_HZ);
  Serial.println("\n\nHardware test firmware - type a number and press Enter.");
  Serial.println("Typed characters appear only if the monitor echoes them (pio monitor: monitor_echo = yes).");
  if (lcdStart()) lcdLines("Hardware test", "Use Serial monitor", "115200 baud", "");
  menu();
}

void loop() {
  String c = readLine();
  c.trim();
  Serial.println();
  if (c.length() == 0) return;
  switch (c[0]) {
    case '0': testI2cScan(); break;
    case '1': testLcd(); break;
    case '2': testRtc(); break;
    case '3': testRfid(); break;
    case '4': testFingerprint(); break;
    case '5': testKeypad(); break;
    case '6': testFeedback(); break;
    case '7': testSd(); break;
    case 'a': case 'A': quickCheck(); break;
    case 'r': case 'R': report(); break;
    default: break;
  }
  menu();
}
