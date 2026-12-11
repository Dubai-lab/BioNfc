// offline.h - the attendance rules for offline mode (CLAUDE.md 6 and 7.6).
//
// A C++ port of web/lib/attendance/engine.ts + web/lib/device/offline.ts: the same check-in
// and check-out windows, the same verification triggers and the same LCD text. It works from
// the last GET /config (roster, timetable, settings, flagged cards, today's sessions) and the
// DS3231 time. Every decision is queued and re-checked by the server in /events/batch.
#pragma once
#include <Arduino.h>
#include <map>
#include <vector>

namespace offline {

struct Settings {
  int checkin_opens_before_min = 10, on_time_until_min = 15, late_until_min = 30, instructor_late_alert_min = 15;
  int min_teaching_pct = 50, checkout_grace_min = 15, verify_rate_pct = 20, verify_timeout_s = 10;
  int rapid_tap_window_s = 3, flagged_verify_sessions = 3;
};

struct Person {
  String id, nameLcd, nameShort, role, card;  // role: admin | instructor | student
  int slot = -1;
  std::vector<String> courses;
};

struct TimetableRow {
  String slotId, code, name, instructorId, startLocal, endLocal, validFrom, validTo;
  uint8_t weekday = 0;
};

struct Session {
  String id, slotId, code, name, instructorId;
  uint32_t schedStart = 0, schedEnd = 0, openedAt = 0, checkoutFrom = 0, closedAt = 0;  // 0 = not set / open
  bool highSecurity = false;
};

struct Config {
  bool loaded = false;
  String deviceName, room, basis;  // basis = server_time of the config (ties /offline.json to it)
  int fpCapacity = 162;
  long rosterVersion = -1;
  int experimentRate = -1;         // verify rate of an active experiment run, -1 = none
  Settings settings;
  std::map<String, Settings> courseSettings;
  std::vector<TimetableRow> timetable;
  std::vector<Person> roster;
  std::vector<Session> today;      // sessions the server knew about
  std::map<String, int> flags;     // card uid -> remaining sessions
};

struct Outcome {
  String result, reason;
  String lcd[4];
  String led = "none";
  int beep = 0;
  // VERIFY_REQUIRED
  String token;
  int timeoutS = 0;
  std::vector<String> reasons;
};

extern Config cfg;

// Parses a GET /config body. resetWorld = also forget offline changes (only when the queue is empty).
bool loadConfig(const String& json, bool resetWorld);
const Person* byCard(const String& uid);
const Person* bySlot(int slot);
String openCourseLine();           // "ENGLISH 101" when a class is open, else ""

Outcome scan(uint32_t at, bool isCard, const String& value, const String& keypadInput);
Outcome verify(const String& token, int slot, const String& reason, uint32_t at);
Outcome action(uint32_t at, int slot, const String& action, const String& value);

bool saveState();                  // offline sessions / attendance / flags survive a reboot
void loadState();

}  // namespace offline
