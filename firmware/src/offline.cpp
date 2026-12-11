#include "offline.h"
#include <ArduinoJson.h>
#include <algorithm>
#include "api.h"
#include "config.h"
#include "rtc_time.h"
#include "storage.h"

namespace offline {

Config cfg;

struct Slot {
  String id, code, name, instructorId;
  uint32_t start = 0, end = 0;
};
struct Att {
  String sessionId, personId;
  uint32_t inAt = 0, outAt = 0;
  bool late = false;
};
struct Tap {
  String card;
  uint32_t at;
};
struct Pending {
  String token, sessionId, personId, card;
  bool checkout = false, late = false;
  uint32_t scanAt = 0, expiresAt = 0;
  std::vector<String> reasons;
};

// The device's own picture of the world (engine "World").
static std::vector<Session> sessions;
static std::vector<Att> att;
static std::vector<Tap> taps;
static std::map<String, int> flags;
static std::vector<Pending> pend;

static const char* STATE_FILE = "/offline.json";
static const char* NOT_SET = "";

// ------------------------------------------------------------------ text helpers (lib/attendance/lcd.ts)

static String upper(String s) {
  s.toUpperCase();
  return s;
}

static String courseLine(const String& name, const String& code) {
  const int room = LCD_COLS - (int)code.length() - 1;
  String n = upper(name).substring(0, max(0, room));
  n.trim();
  return n + " " + code;
}

static String hhmm(uint32_t t) { return rtc_time::kigaliHHMM(t); }

static String duration(uint32_t sec) {
  const uint32_t min = (sec + 30) / 60;
  const uint32_t h = min / 60;
  char b[16];
  if (h > 0) snprintf(b, sizeof b, "%luh %02lum", (unsigned long)h, (unsigned long)(min % 60));
  else snprintf(b, sizeof b, "%lum", (unsigned long)min);
  return b;
}

static String digitsOnly(const String& s) {
  String o;
  for (size_t i = 0; i < s.length(); i++)
    if (isDigit(s[i])) o += s[i];
  return o;
}

// ------------------------------------------------------------------ outcome helpers

static Outcome mk(const char* result, const char* led, int beep, const String& l0, const String& l1 = NOT_SET,
                  const String& l2 = NOT_SET, const String& l3 = NOT_SET, const char* reason = "") {
  Outcome o;
  o.result = result;
  o.reason = reason;
  o.led = led;
  o.beep = beep;
  o.lcd[0] = l0;
  o.lcd[1] = l1;
  o.lcd[2] = l2;
  o.lcd[3] = l3;
  return o;
}

static Outcome reject(const char* reason, const String& l0, const String& l1 = NOT_SET, const String& l2 = NOT_SET,
                      const String& l3 = NOT_SET) {
  return mk("REJECTED", "red", 2, l0, l1, l2, l3, reason);
}

// ------------------------------------------------------------------ world lookups

static const Settings& settingsFor(const String& code) {
  auto it = cfg.courseSettings.find(code);
  return it != cfg.courseSettings.end() ? it->second : cfg.settings;
}

const Person* byCard(const String& uid) {
  const String u = upper(uid);
  for (const auto& p : cfg.roster)
    if (p.card.length() && p.card == u) return &p;
  return nullptr;
}

const Person* bySlot(int slot) {
  if (slot < 1) return nullptr;
  for (const auto& p : cfg.roster)
    if (p.slot == slot) return &p;
  return nullptr;
}

static const Person* byId(const String& id) {
  for (const auto& p : cfg.roster)
    if (p.id == id) return &p;
  return nullptr;
}

static bool enrolled(const Person& p, const String& code) {
  if (p.role != "student") return false;
  for (const auto& c : p.courses)
    if (c == code) return true;
  return false;
}

// This room's timetable on the Kigali date of `at` (the device may stay offline past midnight).
static std::vector<Slot> slotsFor(uint32_t at) {
  std::vector<Slot> out;
  const String date = rtc_time::kigaliDate(at);
  const uint8_t wd = rtc_time::kigaliWeekday(at);
  for (const auto& t : cfg.timetable) {
    if (t.weekday != wd) continue;
    if (t.validFrom.length() && t.validFrom > date) continue;
    if (t.validTo.length() && t.validTo < date) continue;
    Slot s;
    s.id = t.slotId;
    s.code = t.code;
    s.name = t.name;
    s.instructorId = t.instructorId;
    s.start = rtc_time::kigaliToUtc(date, t.startLocal);
    s.end = rtc_time::kigaliToUtc(date, t.endLocal);
    out.push_back(s);
  }
  return out;
}

static Session* sessionForSlot(const Slot& slot) {
  for (auto& s : sessions)
    if (s.slotId == slot.id && s.schedStart == slot.start) return &s;
  return nullptr;
}

static Session* sessionById(const String& id) {
  for (auto& s : sessions)
    if (s.id == id) return &s;
  return nullptr;
}

static Att* findAtt(const String& sessionId, const String& personId) {
  for (auto& a : att)
    if (a.sessionId == sessionId && a.personId == personId) return &a;
  return nullptr;
}

struct Windows {
  uint32_t checkInOpens, onTimeUntil, lateUntil, checkoutFrom, checkoutUntil;
};

static Windows windowsFor(const Session& s, const Settings& st) {
  Windows w;
  const uint32_t close = s.closedAt ? s.closedAt : s.schedEnd;
  w.checkInOpens = s.schedStart - st.checkin_opens_before_min * 60;
  w.onTimeUntil = s.schedStart + st.on_time_until_min * 60;
  w.lateUntil = s.schedStart + st.late_until_min * 60;
  w.checkoutFrom = s.checkoutFrom ? s.checkoutFrom : s.schedEnd;
  if (s.closedAt && s.closedAt < w.checkoutFrom) w.checkoutFrom = s.closedAt;
  w.checkoutUntil = close + st.checkout_grace_min * 60;
  return w;
}

String openCourseLine() {
  for (const auto& s : sessions)
    if (!s.closedAt) return courseLine(s.name, s.code);
  return String();
}

// ------------------------------------------------------------------ instructor: open / close

static Outcome openSession(const Slot& slot, const Person& p, uint32_t at) {
  const Settings& st = settingsFor(slot.code);
  const long lateByMin = lround(((double)at - (double)slot.start) / 60.0);
  const bool late = at > slot.start + st.instructor_late_alert_min * 60;
  Session s;
  s.id = api::uuid4();
  s.slotId = slot.id;
  s.code = slot.code;
  s.name = slot.name;
  s.instructorId = slot.instructorId;
  s.schedStart = slot.start;
  s.schedEnd = slot.end;
  s.openedAt = at;
  sessions.push_back(s);
  return mk("SESSION_OPENED", "green", 1, courseLine(slot.name, slot.code), "CLASS OPEN", "Opened " + hhmm(at),
            late ? "Late by " + String(lateByMin) + " min" : String("Students may tap"));
}

static Outcome closeSession(Session& s, uint32_t at) {
  const uint32_t taught = at > s.openedAt ? at - s.openedAt : 0;
  s.closedAt = at;
  return mk("SESSION_CLOSED", "green", 1, courseLine(s.name, s.code), "CLASS CLOSED", "Closed " + hhmm(at),
            "Taught " + duration(taught));
}

static Outcome instructorScan(const Person& p, bool isCard, const String& keypad, uint32_t at) {
  if (isCard) return reject("instructor_needs_fingerprint", "Instructors:", "use your fingerprint", "to open or close", "a class");

  for (auto& s : sessions) {
    if (s.closedAt || s.instructorId != p.id) continue;
    if (at >= s.openedAt && at - s.openedAt < (uint32_t)CLOSE_GUARD_MIN * 60) {
      return mk("ALREADY_DONE", "green", 1, courseLine(s.name, s.code), "Class already open", "Scan again later", "to close it",
                "class_already_open");
    }
    return closeSession(s, at);
  }

  std::vector<Slot> mine, available;
  for (const auto& sl : slotsFor(at)) {
    if (sl.instructorId != p.id) continue;
    const Settings& st = settingsFor(sl.code);
    if (at >= sl.start - st.checkin_opens_before_min * 60 && at < sl.end) mine.push_back(sl);
  }
  for (const auto& sl : mine)
    if (!sessionForSlot(sl)) available.push_back(sl);

  if (available.empty()) {
    if (!mine.empty()) return reject("session_already_closed", courseLine(mine[0].name, mine[0].code), "Class already", "closed today", p.nameLcd);
    return reject("no_class_scheduled", "No class scheduled", "now for you", p.nameLcd);
  }
  if (available.size() > 1) {
    String codes;
    for (const auto& sl : available) codes += (codes.length() ? " " : "") + sl.code;
    const String code = digitsOnly(keypad);
    if (!code.length()) {
      return mk("NEED_COURSE_CODE", "none", 1, String(available.size()) + " classes now", "Enter course code", "then press #", codes);
    }
    for (const auto& sl : available)
      if (sl.code == code) return openSession(sl, p, at);
    return reject("wrong_course_code", "Wrong course code", "You typed " + code, "Try again", codes);
  }
  return openSession(available[0], p, at);
}

// ------------------------------------------------------------------ students

static Outcome record(Session& s, const Person& p, bool checkout, uint32_t at, bool late, bool byCard,
                      const char* verification, bool suspected, const char* resultOverride) {
  Att* a = findAtt(s.id, p.id);
  if (!a) {
    Att n;
    n.sessionId = s.id;
    n.personId = p.id;
    att.push_back(n);
    a = &att.back();
  }
  if (checkout) {
    a->outAt = at;
  } else {
    a->inAt = at;
    a->late = late;
    // a flagged card "uses up" one of its verified sessions at each check-in
    auto f = flags.find(p.card);
    if (p.card.length() && f != flags.end() && f->second > 0) f->second--;
  }
  if (suspected) return mk("SUSPECTED_PROXY", "red", 2, "Not verified", "Reported to", "instructor", "");

  const bool verified = !strcmp(verification, "passed") && byCard;
  const char* result = resultOverride ? resultOverride : checkout ? "CHECKED_OUT" : "CHECKED_IN";
  String line4;
  if (!checkout) line4 = String(late ? "Late" : "On time") + (verified ? ", verified" : "");
  else line4 = verified ? "Verified. Goodbye" : "Goodbye";
  return mk(result, "green", 1, courseLine(s.name, s.code), p.nameLcd,
            String(checkout ? "Checked out " : "Checked in ") + hhmm(at), line4);
}

// Section 6.4 step 1. The random draw always happens so the measured random rate stays honest.
static std::vector<String> verifyReasons(const Session& s, const String& uid, uint32_t at, const Settings& st) {
  std::vector<String> r;
  const int rate = cfg.experimentRate >= 0 ? cfg.experimentRate : st.verify_rate_pct;
  if ((int)api::randomBelow(100) < rate) r.push_back("random");
  for (const auto& t : taps) {
    if (t.card != uid && at >= t.at && at - t.at <= (uint32_t)st.rapid_tap_window_s) {
      r.push_back("rapid_tap");
      break;
    }
  }
  auto f = flags.find(uid);
  if (f != flags.end() && f->second > 0) r.push_back("flagged_card");
  if (s.highSecurity) r.push_back("high_security");
  return r;
}

static void rememberTap(const String& uid, uint32_t at) {
  taps.push_back({uid, at});
  // keep only the last minute
  taps.erase(std::remove_if(taps.begin(), taps.end(), [at](const Tap& t) { return at > t.at + 60; }), taps.end());
}

// Pick the session a student's tap is about, or explain why there is none.
static Session* pickStudentSession(const Person& p, uint32_t at, Outcome& rejection) {
  std::vector<Session*> live, mine;
  for (auto& s : sessions) {
    if (!s.closedAt || at <= windowsFor(s, settingsFor(s.code)).checkoutUntil) live.push_back(&s);
  }
  for (auto* s : live)
    if (enrolled(p, s->code)) mine.push_back(s);

  if (mine.empty()) {
    for (auto* s : live) {
      if (!s->closedAt) {
        rejection = reject("not_in_course", courseLine(s->name, s->code), p.nameLcd, "Not in this course", "");
        return nullptr;
      }
    }
    for (const auto& sl : slotsFor(at)) {
      if (!enrolled(p, sl.code)) continue;
      const Settings& st = settingsFor(sl.code);
      if (!(at >= sl.start - st.checkin_opens_before_min * 60 && at < sl.end + 3600)) continue;
      const String course = courseLine(sl.name, sl.code);
      Session* done = sessionForSlot(sl);
      if (done) {
        Att* rec = findAtt(done->id, p.id);
        if (rec && rec->outAt) {
          rejection = mk("ALREADY_DONE", "green", 1, course, p.nameLcd, "Already checked out", "at " + hhmm(rec->outAt), "already_checked_out");
        } else if (rec && rec->inAt) {
          rejection = reject("checkout_closed", course, p.nameLcd, "Check-out closed", "");
        } else {
          rejection = reject("session_closed", course, "Class is closed", p.nameLcd, "");
        }
        return nullptr;
      }
      if (at < sl.end) {
        rejection = reject("class_not_open", course, "Class not open yet", "Wait for the", "instructor");
        return nullptr;
      }
      break;
    }
    rejection = reject("no_class_now", "No class now", p.nameLcd, "Check your", "timetable");
    return nullptr;
  }

  // Prefer a session where the student still has something to do, then the earliest.
  Session* best = nullptr;
  int bestDone = 2;
  for (auto* s : mine) {
    Att* a = findAtt(s->id, p.id);
    const int d = a && a->outAt ? 1 : 0;
    if (!best || d < bestDone || (d == bestDone && s->schedStart < best->schedStart)) {
      best = s;
      bestDone = d;
    }
  }
  return best;
}

static Outcome studentScan(const Person& p, bool isCard, const String& value, uint32_t at) {
  Outcome rejection;
  Session* sp = pickStudentSession(p, at, rejection);
  if (!sp) return rejection;
  Session& s = *sp;
  const Settings& st = settingsFor(s.code);
  const Windows w = windowsFor(s, st);
  const Att* rec = findAtt(s.id, p.id);
  const String course = courseLine(s.name, s.code);

  for (const auto& x : pend) {
    if (x.sessionId == s.id && x.personId == p.id && x.expiresAt >= at) {
      return mk("ALREADY_DONE", "none", 1, course, p.nameLcd, "Waiting for", "fingerprint", "verification_pending");
    }
  }

  bool checkout = false, late = false;
  if (!rec || !rec->inAt) {
    if (s.closedAt) return reject("session_closed", course, "Class is closed", p.nameLcd, "");
    if (at < w.checkInOpens) return reject("too_early", course, p.nameLcd, "Too early", "Check-in from " + hhmm(w.checkInOpens));
    if (at > w.lateUntil) return reject("checkin_closed", course, p.nameLcd, "Check-in closed", "Closed at " + hhmm(w.lateUntil));
    late = at > w.onTimeUntil;
  } else if (!rec->outAt) {
    if (at >= w.checkoutFrom && at <= w.checkoutUntil) {
      checkout = true;
    } else if (at < w.checkoutFrom) {
      if (at <= w.lateUntil) {
        return mk("ALREADY_DONE", "green", 1, course, p.nameLcd, "Already checked in", "at " + hhmm(rec->inAt), "already_checked_in");
      }
      return reject("too_early_checkout", course, p.nameLcd, "Too early to check", "out. From " + hhmm(w.checkoutFrom));
    } else {
      return reject("checkout_closed", course, p.nameLcd, "Check-out closed", "");
    }
  } else {
    return mk("ALREADY_DONE", "green", 1, course, p.nameLcd, "Already checked out", "at " + hhmm(rec->outAt), "already_checked_out");
  }

  // A fingerprint on its own (forgot the card) counts as verified.
  if (!isCard) return record(s, p, checkout, at, late, false, "passed", false, nullptr);

  const String uid = upper(value);
  const std::vector<String> reasons = verifyReasons(s, uid, at, st);
  rememberTap(uid, at);
  if (reasons.empty()) return record(s, p, checkout, at, late, true, "not_required", false, nullptr);

  Pending x;
  x.token = api::uuid4();
  x.sessionId = s.id;
  x.personId = p.id;
  x.card = uid;
  x.checkout = checkout;
  x.late = late;
  x.scanAt = at;
  x.expiresAt = at + st.verify_timeout_s + PENDING_GRACE_S;
  x.reasons = reasons;
  pend.push_back(x);

  Outcome o = mk("VERIFY_REQUIRED", "none", 1, "Verify identity", "Place finger:", p.nameShort, String(st.verify_timeout_s) + "s");
  o.token = x.token;
  o.timeoutS = st.verify_timeout_s;
  o.reasons = reasons;
  return o;
}

// ------------------------------------------------------------------ public

Outcome scan(uint32_t at, bool isCard, const String& value, const String& keypadInput) {
  const Person* p = isCard ? byCard(value) : bySlot(value.toInt());
  if (!p) {
    return isCard ? mk("UNKNOWN_CREDENTIAL", "red", 2, "Unknown card", upper(value), "Ask the admin to", "register it")
                  : mk("UNKNOWN_CREDENTIAL", "red", 2, "Finger not found", "Try again or", "tap your card", "");
  }
  if (p->role == "admin") return reject("admin_use_menu", "Admin", p->nameLcd, "Press * for the", "admin menu");
  if (p->role == "instructor") return instructorScan(*p, isCard, keypadInput, at);
  return studentScan(*p, isCard, value, at);
}

Outcome verify(const String& token, int slot, const String& reason, uint32_t at) {
  auto it = std::find_if(pend.begin(), pend.end(), [&](const Pending& x) { return x.token == token; });
  if (it == pend.end()) return reject("verification_not_found", "Verification", "not found", "Tap your card", "again");
  const Pending x = *it;
  pend.erase(it);
  Session* s = sessionById(x.sessionId);
  const Person* student = byId(x.personId);
  if (!s || !student) return reject("verification_not_found", "Verification", "not found", "Tap your card", "again");

  const Person* matched = slot > 0 ? bySlot(slot) : nullptr;
  const String why = slot > 0 ? (matched ? String() : String("no_match")) : (reason.length() ? reason : String("timeout"));
  const bool expired = at > x.expiresAt;
  const bool passed = !expired && matched && matched->id == x.personId;
  const char* verification = passed ? "passed" : (expired || (!matched && why != "no_match")) ? "timeout" : "failed";

  Outcome o = record(*s, *student, x.checkout, x.scanAt, x.late, true, verification, !passed, passed ? "VERIFIED" : "SUSPECTED_PROXY");
  if (!passed) flags[x.card] = settingsFor(s->code).flagged_verify_sessions;
  return o;
}

Outcome action(uint32_t at, int slot, const String& act, const String& value) {
  const Person* p = bySlot(slot);
  if (!p) return mk("UNKNOWN_CREDENTIAL", "red", 2, "Finger not found", "Try again", "", "");
  if (p->role == "student") return reject("not_instructor", "Instructors only", p->nameLcd, "", "");

  Session* s = nullptr;
  int open = 0;
  for (auto& x : sessions) {
    if (x.closedAt) continue;
    open++;
    if (p->role == "admin") s = &x;
    else if (x.instructorId == p->id) {
      s = &x;
      break;
    }
  }
  if (p->role == "admin" && open != 1) s = nullptr;
  if (!s) return reject("no_open_session", "No open class", "for you on this", "reader", "");
  const String course = courseLine(s->name, s->code);

  if (act == "close") return closeSession(*s, at);
  if (act == "high_security") {
    s->highSecurity = !s->highSecurity;
    const bool on = s->highSecurity;
    return mk("ACTION_DONE", "green", 1, course, String("High security ") + (on ? "ON" : "OFF"),
              on ? "Every tap needs" : "Normal random", on ? "a fingerprint" : "checks");
  }

  const String d = digitsOnly(value);
  int h = -1, m = -1;
  if (d.length() >= 3 && d.length() <= 4) {
    h = d.substring(0, d.length() - 2).toInt();
    m = d.substring(d.length() - 2).toInt();
  }
  if (h < 0 || h > 23 || m < 0 || m > 59) return reject("invalid_time", course, "Invalid time", "Type e.g. 1200#", "");
  char hm[6];
  snprintf(hm, sizeof hm, "%02d:%02d", h, m);
  const uint32_t t = rtc_time::kigaliToUtc(rtc_time::kigaliDate(s->schedStart), hm);
  if (t <= s->openedAt || t > s->schedEnd) {
    return reject("invalid_time", course, "Time must be", "after " + hhmm(s->openedAt), "and by " + hhmm(s->schedEnd));
  }
  s->checkoutFrom = t;
  return mk("ACTION_DONE", "green", 1, course, "Check-out time set", hhmm(t), "");
}

// ------------------------------------------------------------------ config

static void readSettings(JsonObjectConst o, Settings& s) {
#define RD(k) \
  if (o[#k].is<int>()) s.k = o[#k].as<int>();
  RD(checkin_opens_before_min)
  RD(on_time_until_min)
  RD(late_until_min)
  RD(instructor_late_alert_min)
  RD(min_teaching_pct)
  RD(checkout_grace_min)
  RD(verify_rate_pct)
  RD(verify_timeout_s)
  RD(rapid_tap_window_s)
  RD(flagged_verify_sessions)
#undef RD
}

static uint32_t isoOr0(JsonVariantConst v) {
  uint32_t t = 0;
  if (v.is<const char*>()) rtc_time::parseIso(v.as<const char*>(), t);
  return t;
}

bool loadConfig(const String& json, bool resetWorld) {
  JsonDocument doc;
  const DeserializationError err = deserializeJson(doc, json);
  if (err) {
    Serial.printf("[CFG] JSON error: %s\n", err.c_str());
    return false;
  }
  if (!doc["roster"].is<JsonArrayConst>()) return false;

  Config c;
  c.deviceName = doc["device"]["name"] | "";
  c.room = doc["device"]["room"] | "";
  c.fpCapacity = doc["device"]["fp_capacity"] | 162;
  c.rosterVersion = doc["roster_version"] | -1L;
  c.basis = doc["server_time"] | "";
  readSettings(doc["settings"], c.settings);
  for (JsonPairConst kv : doc["course_settings"].as<JsonObjectConst>()) {
    Settings s = c.settings;
    readSettings(kv.value(), s);
    c.courseSettings[kv.key().c_str()] = s;
  }
  for (JsonObjectConst t : doc["timetable"].as<JsonArrayConst>()) {
    TimetableRow r;
    r.slotId = t["slot_id"] | "";
    r.weekday = t["weekday"] | 0;
    r.startLocal = t["start_local"] | "";
    r.endLocal = t["end_local"] | "";
    r.validFrom = t["valid_from"] | "";
    r.validTo = t["valid_to"] | "";
    r.code = t["course_code"] | "";
    r.name = t["course_name"] | "";
    r.instructorId = t["instructor_id"] | "";
    c.timetable.push_back(r);
  }
  for (JsonObjectConst p : doc["roster"].as<JsonArrayConst>()) {
    Person x;
    x.id = p["person_id"] | "";
    x.nameLcd = p["name_lcd"] | "";
    x.nameShort = p["name_short"] | "";
    x.role = p["role"] | "student";
    x.card = p["card_uid"] | "";
    x.card.toUpperCase();
    x.slot = p["fp_slot"].is<int>() ? p["fp_slot"].as<int>() : -1;
    for (JsonVariantConst code : p["course_codes"].as<JsonArrayConst>()) x.courses.push_back(code.as<const char*>());
    c.roster.push_back(x);
  }
  for (JsonObjectConst t : doc["today"].as<JsonArrayConst>()) {
    JsonObjectConst s = t["session"];
    if (s.isNull()) continue;
    Session x;
    x.id = s["id"] | "";
    x.slotId = t["slot_id"] | "";
    x.code = t["course_code"] | "";
    x.name = t["course_name"] | "";
    x.instructorId = t["instructor_id"] | "";
    x.schedStart = isoOr0(t["start"]);
    x.schedEnd = isoOr0(t["end"]);
    x.openedAt = isoOr0(s["opened_at"]);
    x.checkoutFrom = isoOr0(s["checkout_from"]);
    x.closedAt = isoOr0(s["closed_at"]);
    x.highSecurity = s["high_security"] | false;
    c.today.push_back(x);
  }
  for (JsonObjectConst f : doc["flagged_cards"].as<JsonArrayConst>()) {
    String uid = f["card_uid"] | "";
    uid.toUpperCase();
    c.flags[uid] = f["remaining_sessions"] | 0;
  }
  c.experimentRate = doc["experiment"].isNull() ? -1 : (int)(doc["experiment"]["verify_rate_pct"] | -1);
  c.loaded = true;
  cfg = c;

  if (resetWorld) {
    sessions = cfg.today;
    att.clear();
    taps.clear();
    pend.clear();
    flags = cfg.flags;  // /offline.json from an older config is ignored by loadState()
  }
  Serial.printf("[CFG] %s / %s: %u people, %u timetable rows, %u sessions today, roster v%ld\n", cfg.deviceName.c_str(),
                cfg.room.c_str(), (unsigned)cfg.roster.size(), (unsigned)cfg.timetable.size(), (unsigned)cfg.today.size(),
                cfg.rosterVersion);
  return true;
}

// ------------------------------------------------------------------ offline state on SD / flash

bool saveState() {
  JsonDocument doc;
  doc["basis"] = cfg.basis;
  JsonArray ss = doc["sessions"].to<JsonArray>();
  for (const auto& s : sessions) {
    JsonObject o = ss.add<JsonObject>();
    o["id"] = s.id;
    o["slot"] = s.slotId;
    o["code"] = s.code;
    o["name"] = s.name;
    o["ins"] = s.instructorId;
    o["ss"] = s.schedStart;
    o["se"] = s.schedEnd;
    o["op"] = s.openedAt;
    o["co"] = s.checkoutFrom;
    o["cl"] = s.closedAt;
    o["hs"] = s.highSecurity;
  }
  JsonArray aa = doc["att"].to<JsonArray>();
  for (const auto& a : att) {
    JsonObject o = aa.add<JsonObject>();
    o["s"] = a.sessionId;
    o["p"] = a.personId;
    o["i"] = a.inAt;
    o["o"] = a.outAt;
    o["l"] = a.late;
  }
  JsonObject fl = doc["flags"].to<JsonObject>();
  for (const auto& f : flags) fl[f.first] = f.second;
  String out;
  serializeJson(doc, out);
  return storage::writeFile(STATE_FILE, out);
}

void loadState() {
  String raw;
  if (!storage::readFile(STATE_FILE, raw)) return;
  JsonDocument doc;
  if (deserializeJson(doc, raw) || String(doc["basis"] | "") != cfg.basis) return;  // from an older config
  sessions.clear();
  for (JsonObjectConst o : doc["sessions"].as<JsonArrayConst>()) {
    Session s;
    s.id = o["id"] | "";
    s.slotId = o["slot"] | "";
    s.code = o["code"] | "";
    s.name = o["name"] | "";
    s.instructorId = o["ins"] | "";
    s.schedStart = o["ss"] | 0;
    s.schedEnd = o["se"] | 0;
    s.openedAt = o["op"] | 0;
    s.checkoutFrom = o["co"] | 0;
    s.closedAt = o["cl"] | 0;
    s.highSecurity = o["hs"] | false;
    sessions.push_back(s);
  }
  att.clear();
  for (JsonObjectConst o : doc["att"].as<JsonArrayConst>()) {
    Att a;
    a.sessionId = o["s"] | "";
    a.personId = o["p"] | "";
    a.inAt = o["i"] | 0;
    a.outAt = o["o"] | 0;
    a.late = o["l"] | false;
    att.push_back(a);
  }
  flags.clear();
  for (JsonPairConst kv : doc["flags"].as<JsonObjectConst>()) flags[kv.key().c_str()] = kv.value().as<int>();
  Serial.printf("[OFF] restored offline state: %u sessions, %u records\n", (unsigned)sessions.size(), (unsigned)att.size());
}

}  // namespace offline
