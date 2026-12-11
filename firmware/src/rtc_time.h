// rtc_time.h - the DS3231 keeps UTC; people see Africa/Kigali (UTC+2).
// A millis()-based copy gives millisecond times between DS3231 reads, and keeps the
// device working (from the server's clock) if the DS3231 is missing.
#pragma once
#include <Arduino.h>

namespace rtc_time {

bool begin();                       // false = no DS3231 (the software clock is used)
bool present();
bool valid();                       // the time has been set (year >= 2025)
uint32_t now();                     // UTC, seconds since 1970
uint64_t nowMs();
void setUtc(uint32_t epoch);
bool syncFromIso(const char* iso);  // sets the clock when off by more than CLOCK_DRIFT_MAX_S
bool parseIso(const char* iso, uint32_t& epoch);
String iso(uint64_t ms);            // 2026-12-11T06:03:00.000Z
String kigaliHHMM(uint32_t epoch);  // 08:03
String kigaliDate(uint32_t epoch);  // 2026-12-11
uint8_t kigaliWeekday(uint32_t epoch);  // ISO: 1 = Monday ... 7 = Sunday
uint32_t kigaliToUtc(const String& date, const String& hhmm);  // ("2026-12-11", "08:00")
String idleLine(uint32_t epoch);    // "08:03  Fri 11 Dec"
float temperature();

}  // namespace rtc_time
