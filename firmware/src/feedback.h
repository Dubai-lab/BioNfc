// feedback.h - green/red LEDs and the buzzer, without blocking the main loop.
#pragma once
#include <Arduino.h>

namespace feedback {

enum class Led { None, Green, Red, BlinkGreen };

void begin();
void update();                  // call every loop
void led(Led l);
void beep(uint8_t times);       // queued short beeps (non-blocking)
void fromServer(const char* led, int beeps);  // "green" | "red" | "none"
void ledCheckBlocking();        // boot self-test: green, red, one beep

}  // namespace feedback
