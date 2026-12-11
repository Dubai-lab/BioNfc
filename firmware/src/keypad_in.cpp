#include "keypad_in.h"
#include <Keypad.h>
#include "config.h"

namespace keypad_in {

static byte rows[KEYPAD_ROWS];
static byte cols[KEYPAD_COLS];
static char keymap[KEYPAD_ROWS * KEYPAD_COLS];
static Keypad* kp = nullptr;

void begin() {
  if (kp) return;
  for (uint8_t r = 0; r < KEYPAD_ROWS; r++) rows[r] = KEYPAD_ROW_PINS[r];
  for (uint8_t c = 0; c < KEYPAD_COLS; c++) cols[c] = KEYPAD_COL_PINS[c];
  for (uint8_t r = 0; r < KEYPAD_ROWS; r++)
    for (uint8_t c = 0; c < KEYPAD_COLS; c++) keymap[r * KEYPAD_COLS + c] = KEYPAD_KEYS[r][c];
  kp = new Keypad(keymap, rows, cols, KEYPAD_ROWS, KEYPAD_COLS);
  kp->setDebounceTime(KEYPAD_DEBOUNCE_MS);
}

char get() {
  if (!kp) return 0;
  const char k = kp->getKey();
  return k == NO_KEY ? 0 : k;
}

// Reads the '*' key directly: its column driven low, its row with a pull-up.
bool starHeld(uint32_t ms) {
  int row = -1, col = -1;
  for (uint8_t r = 0; r < KEYPAD_ROWS; r++)
    for (uint8_t c = 0; c < KEYPAD_COLS; c++)
      if (KEYPAD_KEYS[r][c] == '*') row = r, col = c;
  if (row < 0) return false;
  const uint8_t rp = KEYPAD_ROW_PINS[row], cp = KEYPAD_COL_PINS[col];
  pinMode(rp, INPUT_PULLUP);
  pinMode(cp, OUTPUT);
  digitalWrite(cp, LOW);
  bool held = true;
  const uint32_t t0 = millis();
  while (millis() - t0 < ms) {
    delay(10);
    if (digitalRead(rp) == HIGH) {
      held = false;
      break;
    }
  }
  pinMode(cp, INPUT);
  pinMode(rp, INPUT);
  return held;
}

}  // namespace keypad_in
