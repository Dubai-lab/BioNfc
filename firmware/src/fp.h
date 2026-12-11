// fp.h - AS608-type fingerprint sensor on UART2 (RX GPIO36, TX GPIO17, 57600 baud).
#pragma once
#include <Arduino.h>
#include <functional>

namespace fp {

enum class Kind { None, Match, NoMatch, Error };
struct Result {
  Kind kind = Kind::None;
  int slot = -1;
  int confidence = 0;
  String error;
};

bool begin();
bool present();
uint16_t capacity();
int templateCount();       // -1 on error

// Call often. Returns None while no finger is on the sensor. Once a finger is seen it is read
// up to FP_TRIES times while it stays on the glass, then one result: Match, NoMatch (read well,
// not enrolled) or Error (could not get a clear image). The finger must be lifted before the
// next result (no repeated triggers).
Result poll();
// Called as soon as a finger is detected, before the (slow) reading: show "Reading finger".
void setReadingHook(void (*hook)());
// millis() of the last poll that saw a finger on the glass (0 = never).
uint32_t lastTouchMs();

// Two captures, then stores the model in `slot`. onStep(1 place, 2 remove, 3 place again,
// 4 saving). cancel() is checked while waiting. Returns "" on success, else the reason.
String enroll(int slot, const std::function<void(int)>& onStep, const std::function<bool()>& cancel);
bool slotUsed(int slot);
bool remove(int slot);
bool emptyAll();
const char* errorText(uint8_t code);

}  // namespace fp
