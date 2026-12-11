// keypad_in.h - 4x3 membrane keypad. '*' = menu / cancel, '#' = OK.
#pragma once
#include <Arduino.h>

namespace keypad_in {

void begin();
char get();                 // 0 when no key
bool starHeld(uint32_t ms); // true if '*' is held down for the whole time (boot test menu)

}  // namespace keypad_in
