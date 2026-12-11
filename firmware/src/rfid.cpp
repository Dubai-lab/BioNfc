#include "rfid.h"
#include <SPI.h>
#include <MFRC522.h>
#include "config.h"

namespace rfid {

static MFRC522 reader(PIN_RFID_SS, MFRC522::UNUSED_PIN);  // RST tied to 3.3 V -> soft reset
static uint8_t ver = 0;
static String lastUid;
static uint32_t lastAt = 0;
static uint32_t lastHealth = 0;
constexpr uint32_t HEALTH_MS = 30000;  // re-check the chip; re-init if it stopped answering

static bool ok(uint8_t v) { return v != 0x00 && v != 0xFF; }

bool begin() {
  SPI.begin(PIN_RFID_SCK, PIN_RFID_MISO, PIN_RFID_MOSI, PIN_RFID_SS);
  reader.PCD_Init();
  delay(10);
  ver = reader.PCD_ReadRegister(MFRC522::VersionReg);
  lastHealth = millis();
  return ok(ver);
}

bool present() { return ok(ver); }
uint8_t version() { return ver; }
void forgetLast() { lastUid = String(); }

String poll() {
  if (millis() - lastHealth > HEALTH_MS) {
    lastHealth = millis();
    const uint8_t v = reader.PCD_ReadRegister(MFRC522::VersionReg);
    if (!ok(v)) {
      Serial.println("[RFID] reader stopped answering, re-initialising");
      reader.PCD_Init();
      ver = reader.PCD_ReadRegister(MFRC522::VersionReg);
    }
  }
  if (!reader.PICC_IsNewCardPresent() || !reader.PICC_ReadCardSerial()) return String();
  String uid;
  char b[3];
  for (byte i = 0; i < reader.uid.size; i++) {
    snprintf(b, sizeof b, "%02X", reader.uid.uidByte[i]);
    uid += b;
  }
  reader.PICC_HaltA();
  reader.PCD_StopCrypto1();
  if (uid == lastUid && millis() - lastAt < CARD_DEBOUNCE_MS) {
    lastAt = millis();
    return String();
  }
  lastUid = uid;
  lastAt = millis();
  return uid;
}

}  // namespace rfid
