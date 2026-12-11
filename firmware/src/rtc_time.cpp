#include "rtc_time.h"
#include <RTClib.h>
#include <Wire.h>
#include <sys/time.h>
#include "config.h"

namespace rtc_time {

static RTC_DS3231 rtc;
static bool hasRtc = false;
static uint64_t baseMs = 0;      // UTC ms at baseMillis
static uint32_t baseMillis = 0;
static uint32_t lastRtcRead = 0;
constexpr uint32_t RTC_REREAD_MS = 10UL * 60UL * 1000UL;

// Also sets the ESP32's own clock: HTTPS needs it to check certificate dates.
static void rebase(uint32_t epoch) {
  baseMs = (uint64_t)epoch * 1000ULL;
  baseMillis = millis();
  if (DateTime(epoch).year() >= 2025) {
    timeval tv = {(time_t)epoch, 0};
    settimeofday(&tv, nullptr);
  }
}

bool begin() {
  Wire.beginTransmission(RTC_ADDR);
  hasRtc = Wire.endTransmission() == 0 && rtc.begin(&Wire);
  if (hasRtc) {
    rebase(rtc.now().unixtime());
    lastRtcRead = millis();
  }
  return hasRtc;
}

bool present() { return hasRtc; }

uint64_t nowMs() {
  if (hasRtc && millis() - lastRtcRead > RTC_REREAD_MS) {
    rebase(rtc.now().unixtime());
    lastRtcRead = millis();
  }
  return baseMs + (uint64_t)(millis() - baseMillis);
}

uint32_t now() { return (uint32_t)(nowMs() / 1000ULL); }

bool valid() { return DateTime(now()).year() >= 2025; }

void setUtc(uint32_t epoch) {
  if (hasRtc) rtc.adjust(DateTime(epoch));
  rebase(epoch);
  lastRtcRead = millis();
}

bool parseIso(const char* s, uint32_t& epoch) {
  if (!s) return false;
  int y, mo, d, h, mi, se;
  if (sscanf(s, "%d-%d-%dT%d:%d:%d", &y, &mo, &d, &h, &mi, &se) != 6 || y < 2000) return false;
  epoch = DateTime(y, mo, d, h, mi, se).unixtime();  // the server always sends UTC ("Z")
  return true;
}

bool syncFromIso(const char* s) {
  uint32_t server;
  if (!parseIso(s, server)) return false;
  const int64_t drift = (int64_t)server - (int64_t)now();
  if (drift > (int64_t)CLOCK_DRIFT_MAX_S || drift < -(int64_t)CLOCK_DRIFT_MAX_S) {
    setUtc(server);
    Serial.printf("[RTC] set from server (was off by %lld s)\n", (long long)drift);
    return true;
  }
  return false;
}

String iso(uint64_t ms) {
  const DateTime t((uint32_t)(ms / 1000ULL));
  char b[32];
  snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.year(), t.month(), t.day(), t.hour(), t.minute(),
           t.second(), (int)(ms % 1000ULL));
  return b;
}

static DateTime local(uint32_t epoch) { return DateTime(epoch + KIGALI_UTC_OFFSET_S); }

String kigaliHHMM(uint32_t epoch) {
  const DateTime t = local(epoch);
  char b[8];
  snprintf(b, sizeof b, "%02d:%02d", t.hour(), t.minute());
  return b;
}

String kigaliDate(uint32_t epoch) {
  const DateTime t = local(epoch);
  char b[16];
  snprintf(b, sizeof b, "%04d-%02d-%02d", t.year(), t.month(), t.day());
  return b;
}

uint8_t kigaliWeekday(uint32_t epoch) {
  const uint8_t d = local(epoch).dayOfTheWeek();  // 0 = Sunday
  return d == 0 ? 7 : d;
}

uint32_t kigaliToUtc(const String& date, const String& hhmm) {
  int y = 0, mo = 0, d = 0, h = 0, mi = 0;
  sscanf(date.c_str(), "%d-%d-%d", &y, &mo, &d);
  sscanf(hhmm.c_str(), "%d:%d", &h, &mi);
  return DateTime(y, mo, d, h, mi, 0).unixtime() - KIGALI_UTC_OFFSET_S;
}

String idleLine(uint32_t epoch) {
  static const char* DAYS[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  static const char* MONTHS[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  const DateTime t = local(epoch);
  char b[24];
  snprintf(b, sizeof b, "%02d:%02d  %s %d %s", t.hour(), t.minute(), DAYS[t.dayOfTheWeek()], t.day(), MONTHS[t.month() - 1]);
  return b;
}

float temperature() { return hasRtc ? rtc.getTemperature() : NAN; }

}  // namespace rtc_time
