#include "fp.h"
#include <Adafruit_Fingerprint.h>
#include "config.h"

namespace fp {

static Adafruit_Fingerprint sensor(&Serial2);
static bool ok = false;
static bool waitRelease = false;
static uint32_t lastTouch = 0;
static void (*readingHook)() = nullptr;

uint32_t lastTouchMs() { return lastTouch; }

const char* errorText(uint8_t c) {
  switch (c) {
    case FINGERPRINT_OK: return "ok";
    case FINGERPRINT_PACKETRECIEVEERR: return "Communication error";
    case FINGERPRINT_NOFINGER: return "No finger";
    case FINGERPRINT_IMAGEFAIL: return "Imaging error";
    case FINGERPRINT_IMAGEMESS: return "Image too messy";
    case FINGERPRINT_FEATUREFAIL: return "No features found";
    case FINGERPRINT_NOMATCH: return "No match";
    case FINGERPRINT_NOTFOUND: return "Not found";
    case FINGERPRINT_INVALIDIMAGE: return "Invalid image";
    case FINGERPRINT_ENROLLMISMATCH: return "Fingers did not match";
    case FINGERPRINT_BADLOCATION: return "Bad slot number";
    case FINGERPRINT_FLASHERR: return "Sensor flash error";
    case FINGERPRINT_TIMEOUT: return "Sensor timeout";
    case FINGERPRINT_BADPACKET: return "Bad packet";
    default: return "Sensor error";
  }
}

// sensor.begin() is not used: it would re-open Serial2 on its default pins
// (RX = GPIO16, which is keypad row 2).
bool begin() {
  Serial2.begin(FP_BAUD, SERIAL_8N1, PIN_FP_RX, PIN_FP_TX);
  delay(300);  // sensor boot time
  ok = sensor.verifyPassword();
  if (ok) sensor.getParameters();
  return ok;
}

bool present() { return ok; }
uint16_t capacity() { return ok && sensor.capacity ? sensor.capacity : FP_CAPACITY_DEFAULT; }

int templateCount() {
  if (!ok) return -1;
  return sensor.getTemplateCount() == FINGERPRINT_OK ? sensor.templateCount : -1;
}

void setReadingHook(void (*hook)()) { readingHook = hook; }

// One touch = up to FP_TRIES captures while the finger stays on the glass: a partial or
// smudged image is read again instead of failing (the old code gave up after one image and
// then waited for the finger to be lifted, which looked like "nothing happens").
Result poll() {
  Result res;
  if (!ok) return res;
  uint32_t t0 = millis();
  uint8_t r = sensor.getImage();
  if (r == FINGERPRINT_NOFINGER) {
    waitRelease = false;
    return res;
  }
  lastTouch = millis();
  if (waitRelease) return res;
  if (readingHook) readingHook();  // "Reading finger" on the LCD at once
  waitRelease = true;              // one result per touch

  uint8_t last = r;
  for (int attempt = 1; attempt <= FP_TRIES; attempt++) {
    if (attempt > 1) {
      t0 = millis();
      r = sensor.getImage();
      if (r == FINGERPRINT_NOFINGER) break;  // lifted: report what we have
    }
    uint8_t t = r == FINGERPRINT_OK ? sensor.image2Tz(1) : r;
    if (t == FINGERPRINT_OK) t = sensor.fingerSearch();
    last = t;
    Serial.printf("[FP] try %d: %s (code 0x%02X, slot %d, conf %d, %u ms)\n", attempt, errorText(t), t,
                  t == FINGERPRINT_OK ? (int)sensor.fingerID : -1, t == FINGERPRINT_OK ? (int)sensor.confidence : 0,
                  (unsigned)(millis() - t0));
    if (t == FINGERPRINT_OK) {
      res.kind = Kind::Match;
      res.slot = sensor.fingerID;
      res.confidence = sensor.confidence;
      return res;
    }
  }
  if (last == FINGERPRINT_NOTFOUND) {
    res.kind = Kind::NoMatch;
  } else {
    res.kind = Kind::Error;
    res.error = errorText(last);
  }
  return res;
}

static uint8_t waitImage(const std::function<bool()>& cancel) {
  const uint32_t t0 = millis();
  for (;;) {
    const uint8_t r = sensor.getImage();
    if (r == FINGERPRINT_OK) return r;
    if (r != FINGERPRINT_NOFINGER && r != FINGERPRINT_IMAGEFAIL) return r;
    if (millis() - t0 > ENROLL_STEP_MS || (cancel && cancel())) return FINGERPRINT_TIMEOUT;
    delay(60);
  }
}

String enroll(int slot, const std::function<void(int)>& onStep, const std::function<bool()>& cancel) {
  if (!ok) return "Sensor not found";
  if (slot < 1 || slot > capacity()) return "Bad slot number";
  for (int pass = 1; pass <= 2; pass++) {
    if (onStep) onStep(pass == 1 ? 1 : 3);
    uint8_t r = waitImage(cancel);
    if (r == FINGERPRINT_TIMEOUT) return cancel && cancel() ? "Cancelled" : "No finger placed";
    if (r != FINGERPRINT_OK) return errorText(r);
    r = sensor.image2Tz(pass);
    if (r != FINGERPRINT_OK) return errorText(r);
    if (pass == 1) {
      if (onStep) onStep(2);
      const uint32_t t0 = millis();
      while (sensor.getImage() != FINGERPRINT_NOFINGER && millis() - t0 < ENROLL_STEP_MS) delay(60);
    }
  }
  if (onStep) onStep(4);
  uint8_t r = sensor.createModel();
  if (r != FINGERPRINT_OK) return errorText(r);
  r = sensor.storeModel(slot);
  if (r != FINGERPRINT_OK) return errorText(r);
  waitRelease = true;  // the finger is probably still on the sensor
  return String();
}

bool slotUsed(int slot) { return ok && sensor.loadModel(slot) == FINGERPRINT_OK; }
bool remove(int slot) { return ok && sensor.deleteModel(slot) == FINGERPRINT_OK; }
bool emptyAll() { return ok && sensor.emptyDatabase() == FINGERPRINT_OK; }

}  // namespace fp
