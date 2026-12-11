// lcd_ui.h - the 20x4 I2C LCD. Only lines that changed are redrawn (no flicker).
#pragma once
#include <Arduino.h>

namespace lcd_ui {

bool begin();                   // finds the backpack at 0x27 or 0x3F
bool present();
uint8_t address();
void show(const String& l0, const String& l1 = "", const String& l2 = "", const String& l3 = "");
void line(uint8_t row, const String& text);
String fit(const String& s);    // ASCII only, cut to 20 characters
String center(const String& s);
String twoCols(const String& left, const String& right);  // left text, right text at the edge

}  // namespace lcd_ui
