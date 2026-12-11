#include "feedback.h"
#include "config.h"

namespace feedback {

static Led ledMode = Led::None;
static uint32_t blinkAt = 0;
static bool blinkOn = false;
static uint8_t beepsLeft = 0;     // remaining beeps
static bool buzzerOn = false;
static uint32_t buzzerAt = 0;

static void setLeds(bool g, bool r) {
  digitalWrite(PIN_LED_GREEN, g ? HIGH : LOW);
  digitalWrite(PIN_LED_RED, r ? HIGH : LOW);
}

void begin() {
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  setLeds(false, false);
  digitalWrite(PIN_BUZZER, LOW);
}

void led(Led l) {
  ledMode = l;
  blinkOn = true;
  blinkAt = millis();
  setLeds(l == Led::Green || l == Led::BlinkGreen, l == Led::Red);
}

void beep(uint8_t times) {
  if (!times) return;
  beepsLeft = times;
  buzzerOn = true;
  buzzerAt = millis();
  digitalWrite(PIN_BUZZER, HIGH);
}

void fromServer(const char* l, int beeps) {
  if (l && !strcmp(l, "green")) led(Led::Green);
  else if (l && !strcmp(l, "red")) led(Led::Red);
  else led(Led::None);
  if (beeps > 0) beep((uint8_t)beeps);
}

void update() {
  const uint32_t now = millis();
  if (ledMode == Led::BlinkGreen && now - blinkAt >= BLINK_MS) {
    blinkOn = !blinkOn;
    blinkAt = now;
    setLeds(blinkOn, false);
  }
  if (beepsLeft) {
    if (buzzerOn && now - buzzerAt >= BEEP_ON_MS) {
      buzzerOn = false;
      buzzerAt = now;
      digitalWrite(PIN_BUZZER, LOW);
      beepsLeft--;
    } else if (!buzzerOn && now - buzzerAt >= BEEP_GAP_MS) {
      buzzerOn = true;
      buzzerAt = now;
      digitalWrite(PIN_BUZZER, HIGH);
    }
  }
}

void ledCheckBlocking() {
  setLeds(true, false);
  digitalWrite(PIN_BUZZER, HIGH);
  delay(BEEP_ON_MS);
  digitalWrite(PIN_BUZZER, LOW);
  delay(400);
  setLeds(false, true);
  delay(400);
  setLeds(false, false);
}

}  // namespace feedback
