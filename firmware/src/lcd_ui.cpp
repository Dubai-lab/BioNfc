#include "lcd_ui.h"
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include "config.h"

namespace lcd_ui {

static LiquidCrystal_I2C* lcd = nullptr;
static uint8_t addr = 0;
static String shown[LCD_ROWS];

static bool probe(uint8_t a) {
  Wire.beginTransmission(a);
  return Wire.endTransmission() == 0;
}

bool begin() {
  if (lcd) return true;
  if (probe(LCD_ADDR_PRIMARY)) addr = LCD_ADDR_PRIMARY;
  else if (probe(LCD_ADDR_ALT)) addr = LCD_ADDR_ALT;
  else return false;
  lcd = new LiquidCrystal_I2C(addr, LCD_COLS, LCD_ROWS);
  lcd->init();
  lcd->backlight();
  lcd->clear();
  for (auto& s : shown) s = String();
  return true;
}

bool present() { return lcd != nullptr; }
uint8_t address() { return addr; }

String fit(const String& s) {
  String o;
  for (size_t i = 0; i < s.length() && o.length() < LCD_COLS; i++) {
    const char c = s[i];
    if (c >= 0x20 && c <= 0x7E) o += c;
  }
  return o;
}

String center(const String& s) {
  String t = fit(s);
  const int pad = (LCD_COLS - (int)t.length()) / 2;
  String o;
  for (int i = 0; i < pad; i++) o += ' ';
  return o + t;
}

String twoCols(const String& left, const String& right) {
  String r = fit(right);
  String l = fit(left);
  const int room = LCD_COLS - (int)r.length();
  if ((int)l.length() > room - 1) l = l.substring(0, max(0, room - 1));
  while ((int)l.length() < room) l += ' ';
  return l + r;
}

void line(uint8_t row, const String& text) {
  if (row >= LCD_ROWS) return;
  const String t = fit(text);
  if (t == shown[row]) return;
  shown[row] = t;
  if (lcd) {
    String padded = t;
    while (padded.length() < LCD_COLS) padded += ' ';
    lcd->setCursor(0, row);
    lcd->print(padded);
  }
}

void show(const String& l0, const String& l1, const String& l2, const String& l3) {
  line(0, l0);
  line(1, l1);
  line(2, l2);
  line(3, l3);
  Serial.printf("[LCD] %-20s | %-20s | %-20s | %s\n", fit(l0).c_str(), fit(l1).c_str(), fit(l2).c_str(), fit(l3).c_str());
}

}  // namespace lcd_ui
