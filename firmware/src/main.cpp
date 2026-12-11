// main.cpp - attendance device: setup + a small state machine (CLAUDE.md section 12).
//
//   IDLE --card/finger--> server (or offline rules) --> RESULT (2.5 s) --> IDLE
//                                                  \--> VERIFY (countdown, finger) --> RESULT
//                                                  \--> COURSE CODE (keypad "101#") --> ...
//   IDLE --*--> finger --> instructor: HHMM# check-out time, 9# high security, 0# close
//                      \-> admin: network, status, sync now, tests
//   Commands from the website (enroll, read card, ...) run while idle.
//   Hold * at boot: hardware test menu.
//   New firmware can be uploaded over Wi-Fi (ArduinoOTA, password from secrets.ini).
//
// The server is the brain. The device decides by itself only when the server cannot be
// reached; those decisions are queued and re-checked by the server (/events/batch).

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <Wire.h>
#include "api.h"
#include "config.h"
#include "feedback.h"
#include "fp.h"
#include "keypad_in.h"
#include "lcd_ui.h"
#include "offline.h"
#include "rfid.h"
#include "rtc_time.h"
#include "storage.h"

#ifndef OTA_PASSWORD
#error "OTA_PASSWORD comes from firmware/secrets.ini (copy secrets.example.ini)"
#endif

using lcd_ui::center;
using lcd_ui::twoCols;

enum class St { Idle, Result, Verify, Code, MenuFinger, MenuInput, Admin, Info };
static St st = St::Idle;
static uint32_t stUntil = 0;

static bool serverOk = false;     // last request reached the server
static bool keyBad = false;       // 401/403: wrong or disabled device key
static bool configDirty = false;  // fetch /config at the next quiet moment
static uint32_t tHeartbeat = 0, tCommands = 0, tConfig = 0, tProbe = 0, tFlush = 0, tFp = 0, tDraw = 0;
static uint32_t tCard = 0;  // last card read (fp::lastTouchMs() is the finger equivalent)

static const char* CONFIG_FILE = "/config.json";

struct VerifyCtx {
  bool online = true;
  String token, name;
  uint32_t startMs = 0, deadlineMs = 0;
  int timeoutS = 10, shownS = -1;
  bool hadNoMatch = false;
  // offline only: the card tap being verified (queued once the finger result is known)
  String eventId, deviceTime, card;
  int scanDurationMs = 0;
  std::vector<String> reasons;
} vctx;

struct CodeCtx {
  bool isCard = false;
  String value, input, l0, l1, codes;
} cctx;

struct MenuCtx {
  int slot = -1;
  String name, input;
} mctx;

// ================================================================== small helpers

static void tick() {
  feedback::update();
  delay(5);
}

static String pad10(const String& s) {
  String o = s.substring(0, 10);
  while (o.length() < 10) o += ' ';
  return o;
}

static void wait(const char* what = "Please wait") { lcd_ui::show("", center(what), "", ""); }

static void toIdle() {
  st = St::Idle;
  feedback::led(feedback::Led::None);
  tDraw = 0;
}

static void showResult(const String& l0, const String& l1, const String& l2, const String& l3, const char* led, int beep) {
  lcd_ui::show(l0, l1, l2, l3);
  feedback::fromServer(led, beep);
  st = St::Result;
  stUntil = millis() + RESULT_SCREEN_MS;
}

static void showJson(JsonDocument& d) {
  showResult(d["lcd"][0] | "", d["lcd"][1] | "", d["lcd"][2] | "", d["lcd"][3] | "", d["led"] | "none", d["beep"] | 0);
}

static void showOutcome(const offline::Outcome& o) {
  showResult(o.lcd[0], o.lcd[1], o.lcd[2], o.lcd[3], o.led.c_str(), o.beep);
}

static bool onlineUsable() { return api::wifiUp() && serverOk && !keyBad; }

// Retries once after a timeout (same event_id), and once on 409 event_in_progress.
static api::Resp postRetry(const char* path, const String& body) {
  api::Resp r = api::post(path, body);
  if (r.status <= 0 && r.status != -100) {
    r = api::post(path, body);
  } else if (r.status == 409 && r.body.indexOf("event_in_progress") >= 0) {
    delay(1000);
    r = api::post(path, body);
  }
  return r;
}

// Updates serverOk / keyBad from a response. Returns true when the caller should go offline.
static bool noteFailure(const api::Resp& r) {
  if (r.status == 401 || r.status == 403) {
    keyBad = true;
    serverOk = false;
    Serial.println("[API] device key refused (401/403): check DEVICE_KEY in secrets.h");
    return true;
  }
  if (r.serverDown()) {
    serverOk = false;
    return true;
  }
  return false;
}

static void showHttpError(const api::Resp& r) {
  JsonDocument d;
  deserializeJson(d, r.body);
  const String code = d["code"] | "error";
  showResult("Server error", String(r.status) + " " + code, "Try again or", "ask the admin", "red", 2);
}

// ================================================================== config / heartbeat / queue

static bool fetchConfig() {
  api::Resp r = api::get("/api/device/config");
  if (r.ok()) {
    serverOk = true;
    keyBad = false;
    tConfig = millis();
    configDirty = false;
    if (offline::loadConfig(r.body, storage::queueLength() == 0)) storage::writeFile(CONFIG_FILE, r.body);
    return true;
  }
  noteFailure(r);
  tConfig = millis();  // do not hammer a failing server
  return false;
}

static bool heartbeat() {
  JsonDocument b;
  b["firmware"] = FIRMWARE_VERSION;
  if (api::wifiUp()) b["wifi_rssi"] = constrain(api::rssi(), -127, 0);
  if (storage::sdFreeMb() >= 0) b["sd_free_mb"] = storage::sdFreeMb();
  const int tpl = fp::templateCount();
  if (tpl >= 0) b["stored_templates"] = tpl;
  b["queue_length"] = storage::queueLength();
  b["uptime_s"] = millis() / 1000;
  String body;
  serializeJson(b, body);
  tHeartbeat = millis();
  api::Resp r = api::post("/api/device/heartbeat", body);
  if (!r.ok()) {
    noteFailure(r);
    return false;
  }
  const bool wasOffline = !serverOk;
  serverOk = true;
  keyBad = false;
  JsonDocument d;
  if (!deserializeJson(d, r.body)) {
    if ((long)(d["roster_version"] | -1L) != offline::cfg.rosterVersion) configDirty = true;
    if ((d["pending_commands"] | 0) > 0) tCommands = 0;
  }
  if (wasOffline) {
    Serial.println("[NET] server reachable again");
    configDirty = true;
  }
  return true;
}

static void flushQueue() {
  tFlush = millis();
  std::vector<String> lines;
  storage::queuePeek(QUEUE_BATCH, lines);
  if (lines.empty()) return;
  String body = "{\"events\":[";
  for (size_t i = 0; i < lines.size(); i++) body += (i ? "," : "") + lines[i];
  body += "]}";
  api::Resp r = api::post("/api/device/events/batch", body);
  if (!r.ok()) {
    noteFailure(r);
    return;
  }
  JsonDocument d;
  if (deserializeJson(d, r.body)) return;
  std::vector<String> done;
  for (JsonObjectConst x : d["results"].as<JsonArrayConst>()) {
    const String status = x["status"] | "";
    if (status == "processed" || status == "duplicate" || status == "invalid") done.push_back(x["event_id"] | "");
    if (status == "invalid") Serial.printf("[QUEUE] server dropped an invalid event: %s\n", (const char*)(x["error"] | ""));
  }
  storage::queueRemove(done);
  Serial.printf("[QUEUE] uploaded %u, %d left\n", (unsigned)done.size(), storage::queueLength());
  if (storage::queueLength() == 0) configDirty = true;  // rebuild the offline picture from the server
}

static void queueEvent(JsonDocument& ev) {
  String line;
  serializeJson(ev, line);
  if (!storage::queueAppend(line)) Serial.println("[QUEUE] could not save the event (no storage)");
  offline::saveState();
}

// ================================================================== scans

static void startVerify(const String& name, int timeoutS) {
  vctx.name = name;
  vctx.timeoutS = timeoutS > 0 ? timeoutS : 10;
  vctx.startMs = millis();
  vctx.deadlineMs = vctx.startMs + vctx.timeoutS * 1000UL;
  vctx.hadNoMatch = false;
  vctx.shownS = -1;
  st = St::Verify;
  lcd_ui::show("Verify identity", "Place finger:", name, String(vctx.timeoutS) + "s");
  feedback::led(feedback::Led::BlinkGreen);
  feedback::beep(1);
}

static void startCode(bool isCard, const String& value, const String& l0, const String& l1, const String& codes) {
  cctx.isCard = isCard;
  cctx.value = value;
  cctx.input = "";
  cctx.l0 = l0;
  cctx.l1 = l1;
  cctx.codes = codes;
  st = St::Code;
  stUntil = millis() + MENU_TIMEOUT_MS;
  lcd_ui::show(l0, l1, "Codes: " + codes, "> _      # = OK");
  feedback::beep(1);
}

static void offlineScan(bool isCard, const String& value, const String& keypad, const String& eventId,
                        const String& deviceTime, int durationMs) {
  if (!offline::cfg.loaded) {
    showResult("Not set up yet", "No server and no", "saved roster", "Ask the admin", "red", 2);
    return;
  }
  const offline::Outcome o = offline::scan(rtc_time::now(), isCard, value, keypad);
  if (o.result == "NEED_COURSE_CODE") {  // only a prompt: the follow-up scan is the real event
    startCode(isCard, value, o.lcd[0], o.lcd[1], o.lcd[3]);
    return;
  }
  if (o.result == "VERIFY_REQUIRED") {
    vctx.online = false;
    vctx.token = o.token;
    vctx.eventId = eventId;
    vctx.deviceTime = deviceTime;
    vctx.card = value;
    vctx.scanDurationMs = durationMs;
    vctx.reasons = o.reasons;
    startVerify(o.lcd[2], o.timeoutS);
    return;
  }
  JsonDocument ev;
  ev["event_id"] = eventId;
  ev["kind"] = "scan";
  ev["device_time"] = deviceTime;
  ev["credential"]["type"] = isCard ? "card" : "fingerprint";
  ev["credential"]["value"] = value;
  if (keypad.length()) ev["keypad_input"] = keypad;
  ev["duration_ms"] = durationMs;
  ev["device_result"] = o.result;
  queueEvent(ev);
  showOutcome(o);
}

static void handleCredential(bool isCard, const String& value, const String& keypad, uint32_t tapMs) {
  Serial.printf("[SCAN] %s %s%s\n", isCard ? "card" : "finger slot", value.c_str(), keypad.length() ? (" code " + keypad).c_str() : "");
  wait();
  const String eventId = api::uuid4();
  const String deviceTime = rtc_time::iso(rtc_time::nowMs());
  const int durationMs = (int)min<uint32_t>(millis() - tapMs, 120000);

  if (onlineUsable()) {
    JsonDocument b;
    b["event_id"] = eventId;
    b["credential"]["type"] = isCard ? "card" : "fingerprint";
    b["credential"]["value"] = value;
    b["device_time"] = deviceTime;
    if (keypad.length()) b["keypad_input"] = keypad;
    b["duration_ms"] = durationMs;
    String body;
    serializeJson(b, body);
    api::Resp r = postRetry("/api/device/scan", body);
    if (r.ok()) {
      JsonDocument d;
      if (!deserializeJson(d, r.body)) {
        const String result = d["result"] | "";
        if (result == "VERIFY_REQUIRED") {
          vctx.online = true;
          vctx.token = d["verify_token"] | "";
          startVerify(d["lcd"][2] | "", d["verify_timeout_s"] | 10);
        } else if (result == "NEED_COURSE_CODE") {
          startCode(isCard, value, d["lcd"][0] | "", d["lcd"][1] | "", d["lcd"][3] | "");
        } else {
          showJson(d);
          if (result == "SESSION_OPENED" || result == "SESSION_CLOSED") configDirty = true;
        }
        return;
      }
    }
    if (!noteFailure(r)) {  // a 4xx the device cannot fix by going offline
      showHttpError(r);
      return;
    }
    Serial.println("[SCAN] server not reached: deciding offline");
  }
  offlineScan(isCard, value, keypad, eventId, deviceTime, durationMs);
}

static void finishVerify(int slot, const char* reason) {
  const int durationMs = (int)(millis() - vctx.startMs);
  feedback::led(feedback::Led::None);
  wait();
  if (vctx.online) {
    JsonDocument b;
    b["event_id"] = api::uuid4();
    b["verify_token"] = vctx.token;
    if (slot > 0) b["fingerprint_slot"] = slot;
    else {
      b["fingerprint_slot"] = nullptr;
      b["reason"] = reason;
    }
    b["duration_ms"] = durationMs;
    String body;
    serializeJson(b, body);
    api::Resp r = postRetry("/api/device/verify", body);
    JsonDocument d;
    if (r.ok() && !deserializeJson(d, r.body)) {
      showJson(d);
      return;
    }
    noteFailure(r);
    // The server expires the verification by itself (counted as a timeout).
    showResult("Server not reached", "Fingerprint result", "not sent. Tap your", "card again", "red", 2);
    return;
  }

  String why = reason;
  if (slot > 0) why = offline::bySlot(slot) ? "" : "no_match";
  const offline::Outcome o = offline::verify(vctx.token, slot, why, rtc_time::now());
  JsonDocument ev;
  ev["event_id"] = vctx.eventId;
  ev["kind"] = "scan";
  ev["device_time"] = vctx.deviceTime;
  ev["credential"]["type"] = "card";
  ev["credential"]["value"] = vctx.card;
  ev["duration_ms"] = vctx.scanDurationMs;
  ev["device_result"] = o.result;
  JsonObject v = ev["verify"].to<JsonObject>();
  v["performed"] = true;
  JsonArray rs = v["reasons"].to<JsonArray>();
  for (const auto& x : vctx.reasons) rs.add(x);
  if (slot > 0) v["fingerprint_slot"] = slot;
  else v["fingerprint_slot"] = nullptr;
  if (why.length()) v["reason"] = why;
  v["duration_ms"] = durationMs;
  queueEvent(ev);
  showOutcome(o);
}

static void doAction(int slot, const String& act, const String& value) {
  Serial.printf("[MENU] slot %d action %s %s\n", slot, act.c_str(), value.c_str());
  wait();
  const String eventId = api::uuid4();
  const String deviceTime = rtc_time::iso(rtc_time::nowMs());
  if (onlineUsable()) {
    JsonDocument b;
    b["event_id"] = eventId;
    b["fingerprint_slot"] = slot;
    b["action"] = act;
    if (value.length()) b["value"] = value;
    String body;
    serializeJson(b, body);
    api::Resp r = postRetry("/api/device/instructor/action", body);
    JsonDocument d;
    if (r.ok() && !deserializeJson(d, r.body)) {
      showJson(d);
      configDirty = true;
      return;
    }
    if (!noteFailure(r)) {
      showHttpError(r);
      return;
    }
  }
  if (!offline::cfg.loaded) {
    showResult("Not set up yet", "No server and no", "saved roster", "Ask the admin", "red", 2);
    return;
  }
  const offline::Outcome o = offline::action(rtc_time::now(), slot, act, value);
  JsonDocument ev;
  ev["event_id"] = eventId;
  ev["kind"] = "instructor_action";
  ev["device_time"] = deviceTime;
  ev["credential"]["type"] = "fingerprint";
  ev["credential"]["value"] = String(slot);
  ev["action"] = act;
  if (value.length()) ev["value"] = value;
  ev["device_result"] = o.result;
  queueEvent(ev);
  showOutcome(o);
}

// ================================================================== hardware test menu

static int readNumber(const String& title, const String& prompt) {
  String in;
  lcd_ui::show(title, prompt, "> _", "* = back");
  for (;;) {
    const char k = keypad_in::get();
    if (k == '*') return -1;
    if (k == '#' && in.length()) return in.toInt();
    if (k >= '0' && k <= '9' && in.length() < 4) {
      in += k;
      lcd_ui::line(2, "> " + in + "_");
    }
    tick();
  }
}

static void enrollWithScreens(int slot, const String& title) {
  const String err = fp::enroll(
      slot,
      [&](int step) {
        static const char* STEP[] = {"", "Place finger", "Remove finger", "Place same finger", "Saving..."};
        lcd_ui::show(title, "Slot " + String(slot), STEP[step], step == 4 ? "" : "* = cancel");
        if (step == 2 || step == 3) feedback::beep(1);
      },
      [] {
        feedback::update();
        return keypad_in::get() == '*';
      });
  if (err.length()) showResult(title, "Slot " + String(slot), "Failed:", err, "red", 2);
  else showResult(title, "Saved in slot " + String(slot), "(test only: not", "linked to a person)", "green", 1);
  while (millis() < stUntil) tick();
}

static void testMenu() {
  feedback::led(feedback::Led::None);
  for (;;) {
    lcd_ui::show("TEST MENU", "1 Card    2 Enroll", "3 Keys    4 Beep/LED", "5 Search  * = exit");
    char k = 0;
    while (!(k = keypad_in::get())) tick();
    if (k == '*') break;
    if (k == '1') {
      lcd_ui::show("Card test", "Tap a card", "", "* = back");
      rfid::forgetLast();
      while (keypad_in::get() != '*') {
        const String uid = rfid::poll();
        if (uid.length()) {
          Serial.printf("[TEST] card UID %s\n", uid.c_str());
          lcd_ui::line(1, "Card UID:");
          lcd_ui::line(2, uid);
          feedback::led(feedback::Led::Green);
          feedback::beep(1);
        }
        tick();
      }
      feedback::led(feedback::Led::None);
    } else if (k == '2') {
      const int slot = readNumber("Enroll test", "Slot number, then #");
      if (slot < 1) continue;
      if (slot > fp::capacity()) {
        showResult("Enroll test", "Slot must be", "1 to " + String(fp::capacity()), "", "red", 2);
        while (millis() < stUntil) tick();
        continue;
      }
      if (fp::slotUsed(slot)) {
        lcd_ui::show("Slot " + String(slot) + " is in use", "# = overwrite", "* = back", "");
        char c = 0;
        while (!(c = keypad_in::get())) tick();
        if (c != '#') continue;
      }
      enrollWithScreens(slot, "Enroll test");
    } else if (k == '3') {
      lcd_ui::show("Keypad test", "Press keys", "", "(10 s idle = back)");
      String seen;
      uint32_t last = millis();
      while (millis() - last < 10000) {
        const char c = keypad_in::get();
        if (c) {
          last = millis();
          seen += c;
          if (seen.length() > 14) seen = seen.substring(seen.length() - 14);
          lcd_ui::line(1, String("Key: ") + c);
          lcd_ui::line(2, "Seen: " + seen);
          Serial.printf("[TEST] key %c\n", c);
          feedback::beep(1);
        }
        tick();
      }
    } else if (k == '4') {
      lcd_ui::show("LED/buzzer test", "Green LED", "", "");
      feedback::led(feedback::Led::Green);
      delay(1000);
      lcd_ui::line(1, "Red LED");
      feedback::led(feedback::Led::Red);
      delay(1000);
      feedback::led(feedback::Led::None);
      lcd_ui::line(1, "1 beep");
      feedback::beep(1);
      for (int i = 0; i < 100; i++) tick();
      lcd_ui::line(1, "2 beeps");
      feedback::beep(2);
      for (int i = 0; i < 100; i++) tick();
    } else if (k == '5') {
      lcd_ui::show("Search test", "Place finger", "", "* = back");
      while (keypad_in::get() != '*') {
        const fp::Result r = fp::poll();
        if (r.kind == fp::Kind::Match) {
          lcd_ui::line(1, "Match: slot " + String(r.slot));
          lcd_ui::line(2, "Confidence " + String(r.confidence));
          feedback::beep(1);
        } else if (r.kind == fp::Kind::NoMatch) {
          lcd_ui::line(1, "No match");
          lcd_ui::line(2, "");
          feedback::beep(2);
        } else if (r.kind == fp::Kind::Error) {
          lcd_ui::line(1, "Not read:");
          lcd_ui::line(2, r.error);
          feedback::beep(2);
        }
        for (int i = 0; i < 20; i++) tick();
      }
    }
  }
  toIdle();
}

// ================================================================== commands from the website

static void reportCommand(const String& id, const char* status, JsonDocument* data, const String& error, bool showReply) {
  JsonDocument b;
  b["status"] = status;
  if (data) b["data"] = data->as<JsonObject>();
  if (error.length()) b["error"] = error.substring(0, 300);
  String body;
  serializeJson(b, body);
  api::Resp r = api::post(("/api/device/commands/" + id + "/result").c_str(), body);
  if (!r.ok()) {
    noteFailure(r);
    return;
  }
  JsonDocument d;
  if (showReply && !deserializeJson(d, r.body) && d["lcd"].is<JsonArray>()) {
    const bool good = d["ok"] | false;
    showResult(d["lcd"][0] | "", d["lcd"][1] | "", d["lcd"][2] | "", d["lcd"][3] | "", good ? "green" : "red", good ? 1 : 2);
  }
}

static void runCommand(JsonObjectConst c, const char* serverTime) {
  const String id = c["id"] | "";
  const String type = c["type"] | "";
  const int slot = c["payload"]["slot"] | -1;
  const String name = c["payload"]["display_name"] | "";
  Serial.printf("[CMD] %s %s\n", type.c_str(), id.c_str());

  if (type == "ENROLL") {
    bool told = false;
    const String err = fp::enroll(
        slot,
        [&](int step) {
          static const char* STEP[] = {"", "Place finger", "Remove finger", "Place same finger", "Saving..."};
          lcd_ui::show("Enroll: " + name, "Slot " + String(slot), STEP[step], step == 4 ? "" : "* = cancel");
          if (step == 2 || step == 3) feedback::beep(1);
          if (step == 2 && !told) {
            told = true;
            reportCommand(id, "in_progress", nullptr, "", false);
          }
        },
        [] {
          feedback::update();
          return keypad_in::get() == '*';
        });
    if (err.length()) {
      reportCommand(id, "failed", nullptr, err, false);
      showResult("Enroll: " + name, "Failed:", err, "", "red", 2);
    } else {
      JsonDocument data;
      data["stored_templates"] = fp::templateCount();
      showResult("Fingerprint saved", name, "Slot " + String(slot), "", "green", 1);
      reportCommand(id, "done", &data, "", true);
    }
  } else if (type == "READ_CARD") {
    lcd_ui::show("Tap card for", name, "", "* = cancel");
    feedback::led(feedback::Led::BlinkGreen);
    rfid::forgetLast();
    String uid;
    bool cancelled = false;
    const uint32_t t0 = millis();
    while (!uid.length() && millis() - t0 < READ_CARD_TIMEOUT_MS) {
      uid = rfid::poll();
      if (keypad_in::get() == '*') {
        cancelled = true;
        break;
      }
      tick();
    }
    feedback::led(feedback::Led::None);
    if (uid.length()) {
      JsonDocument data;
      data["uid"] = uid;
      showResult("Card read", uid, name, "", "green", 1);
      reportCommand(id, "done", &data, "", true);
    } else {
      reportCommand(id, "failed", nullptr, cancelled ? "Cancelled on the device" : "No card tapped", false);
      showResult("Assign card", cancelled ? "Cancelled" : "No card tapped", "", "", "red", 2);
    }
  } else if (type == "DELETE_FINGERPRINT") {
    if (fp::remove(slot)) {
      JsonDocument data;
      data["stored_templates"] = fp::templateCount();
      reportCommand(id, "done", &data, "", false);
      showResult("Fingerprint deleted", "Slot " + String(slot), "", "", "green", 1);
    } else {
      reportCommand(id, "failed", nullptr, "Could not delete the slot", false);
    }
  } else if (type == "EMPTY_DATABASE") {
    if (fp::emptyAll()) {
      JsonDocument data;
      data["stored_templates"] = 0;
      reportCommand(id, "done", &data, "", false);
      showResult("All fingerprints", "deleted", "", "", "green", 1);
    } else {
      reportCommand(id, "failed", nullptr, "Sensor refused to empty", false);
    }
  } else if (type == "SYNC_TIME") {
    uint32_t t;
    if (rtc_time::parseIso(serverTime, t)) rtc_time::setUtc(t);
    reportCommand(id, "done", nullptr, "", false);
    showResult("Clock set", rtc_time::idleLine(rtc_time::now()), "", "", "green", 1);
  } else if (type == "SYNC_ROSTER") {
    if (fetchConfig()) reportCommand(id, "done", nullptr, "", false);
    else reportCommand(id, "failed", nullptr, "Could not load the roster", false);
  } else if (type == "REBOOT") {
    reportCommand(id, "done", nullptr, "", false);
    lcd_ui::show("", center("Restarting..."), "", "");
    delay(500);
    ESP.restart();
  } else {
    reportCommand(id, "failed", nullptr, "Unknown command " + type, false);
  }
}

static void pollCommands() {
  tCommands = millis();
  api::Resp r = api::get("/api/device/commands");
  if (!r.ok()) {
    noteFailure(r);
    return;
  }
  JsonDocument d;
  if (deserializeJson(d, r.body)) return;
  const String serverTime = d["server_time"] | "";
  for (JsonObjectConst c : d["commands"].as<JsonArrayConst>()) {
    runCommand(c, serverTime.c_str());
    while (st == St::Result && millis() < stUntil) tick();  // let each result be read
  }
}

// ================================================================== screens

static void drawIdle() {
  tDraw = millis();
  const uint32_t now = rtc_time::now();
  lcd_ui::line(0, rtc_time::valid() ? rtc_time::idleLine(now) : String("Clock not set"));
  String course = offline::openCourseLine();
  if (!course.length()) course = offline::cfg.room.length() ? offline::cfg.room : String("Attendance");
  lcd_ui::line(1, center(course));
  lcd_ui::line(2, center("Tap card or finger"));
  String left = keyBad ? "Not registered" : !api::wifiUp() ? "OFFLINE no WiFi" : !serverOk ? "OFFLINE" : "* = menu";
  const int q = storage::queueLength();
  lcd_ui::line(3, twoCols(left, q > 0 ? "Q" + String(q) : String()));
}

static void drawAdmin() {
  lcd_ui::show("Admin menu", "1 Network 2 Status", "3 Sync now 4 Tests", "* = exit");
}

static void syncNow() {
  wait("Syncing...");
  if (!api::wifiUp()) {
    showResult("Sync", "No Wi-Fi", WIFI_SSID, "", "red", 2);
    return;
  }
  const bool hb = heartbeat();
  if (hb && storage::queueLength() > 0) flushQueue();
  const bool cf = hb && fetchConfig();
  showResult("Sync", hb ? "Server OK" : keyBad ? "Device key refused" : "Server not reached", cf ? "Roster updated" : "",
             "Queue " + String(storage::queueLength()), hb ? "green" : "red", hb ? 1 : 2);
}

// ================================================================== over-the-air updates

static bool otaStarted = false;

// Started once Wi-Fi is up (it may come up long after boot). The update runs inside
// ArduinoOTA.handle(); the device restarts on the new firmware when it is complete.
static void otaBegin() {
  ArduinoOTA.setHostname(DEVICE_HOSTNAME);
  ArduinoOTA.setPort(OTA_PORT);
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.setRebootOnSuccess(true);
  ArduinoOTA.onStart([] {
    offline::saveState();
    Serial.println("[OTA] update started");
    lcd_ui::show("Updating firmware", "over Wi-Fi", "Do not switch off", "0%");
    feedback::led(feedback::Led::Green);
  });
  ArduinoOTA.onProgress([](unsigned int done, unsigned int total) {
    static int last = -1;
    const int pct = total ? (int)((uint64_t)done * 100 / total) : 0;
    if (pct != last) {
      last = pct;
      lcd_ui::line(3, String(pct) + "%");
    }
  });
  ArduinoOTA.onEnd([] {
    Serial.println("[OTA] done, restarting");
    lcd_ui::show("Updating firmware", "Done", "Restarting...", "100%");
  });
  ArduinoOTA.onError([](ota_error_t e) {
    const char* why = e == OTA_AUTH_ERROR ? "Wrong password" : e == OTA_BEGIN_ERROR ? "Not enough space"
                    : e == OTA_CONNECT_ERROR ? "PC not reachable" : e == OTA_RECEIVE_ERROR ? "Transfer broke"
                    : "Could not finish";
    Serial.printf("[OTA] failed: %s (%d)\n", why, (int)e);
    showResult("Update failed", why, "Old firmware kept", "", "red", 2);
  });
  ArduinoOTA.begin();
  otaStarted = true;
  Serial.printf("[OTA] ready: %s.local (%s), port %u\n", DEVICE_HOSTNAME, api::ip().c_str(), OTA_PORT);
}

// ================================================================== setup / loop

static String okText(const char* name, bool ok) { return pad10(String(name) + (ok ? " OK" : " ERR")); }

// A finger was just detected; reading and matching it takes about a second, so say so at once.
static void onFingerReading() {
  switch (st) {
    case St::Idle:
    case St::Result:
      lcd_ui::show("", "Reading finger...", "Hold still", "");
      break;
    case St::Verify:
    case St::MenuFinger:
      lcd_ui::line(3, "Reading finger...");
      break;
    default:
      break;
  }
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(100);
  Serial.printf("\n\nAttendance device firmware %s\n", FIRMWARE_VERSION);
  feedback::begin();
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, I2C_HZ);
  const bool lcdOk = lcd_ui::begin();
  lcd_ui::show(center("Attendance device"), center("Firmware " FIRMWARE_VERSION), "", center("Hold * = test menu"));

  const bool rtcOk = rtc_time::begin();
  const bool rfidOk = rfid::begin();
  const bool fpOk = fp::begin();
  fp::setReadingHook(onFingerReading);
  storage::begin();
  keypad_in::begin();

  if (keypad_in::starHeld(BOOT_MENU_WINDOW_MS)) testMenu();

  // ---- self-test screen (filled in as each part answers)
  const bool sd = storage::medium() == storage::Medium::SD;
  String l0 = twoCols("SELF-TEST", sd ? "SD OK" : "SD none");
  String l1 = okText("LCD", lcdOk) + (rtcOk ? (rtc_time::valid() ? "Clock OK" : "Clock SET") : "Clock ERR");
  String l2 = okText("RFID", rfidOk) + (fpOk ? "Finger OK" : "Finger ERR");
  lcd_ui::show(l0, l1, l2, "WiFi ..");

  // ---- cached roster for offline mode
  String cached;
  if (storage::readFile(CONFIG_FILE, cached) && offline::loadConfig(cached, true)) offline::loadState();

  // ---- Wi-Fi (never blocks boot for more than WIFI_BOOT_WAIT_MS)
  api::begin();
  const uint32_t t0 = millis();
  while (!api::wifiUp() && millis() - t0 < WIFI_BOOT_WAIT_MS) {
    lcd_ui::line(3, "WiFi " + String((millis() - t0) / 1000) + "s");
    delay(250);
  }
  const bool wifi = api::wifiUp();
  String l3 = pad10(wifi ? "WiFi OK" : "WiFi ERR") + "Server ..";
  lcd_ui::line(3, l3);
  bool server = false;
  if (wifi) {
    server = fetchConfig();
    if (server) heartbeat();
  }
  l3 = pad10(wifi ? "WiFi OK" : "WiFi ERR") + (server ? "Server OK" : keyBad ? "Server KEY" : "Server --");
  if (rtcOk) l1 = okText("LCD", lcdOk) + (rtc_time::valid() ? "Clock OK" : "Clock SET");
  lcd_ui::show(l0, l1, l2, l3);

  Serial.printf("[SELF-TEST] LCD %s (0x%02X), clock %s, RFID %s (0x%02X), finger %s, storage %s, Wi-Fi %s (%s), server %s\n",
                lcdOk ? "ok" : "MISSING", lcd_ui::address(), rtcOk ? (rtc_time::valid() ? "ok" : "not set") : "MISSING",
                rfidOk ? "ok" : "MISSING", rfid::version(), fpOk ? "ok" : "MISSING", storage::mediumName(),
                wifi ? "ok" : "FAILED", api::ip().c_str(), server ? "ok" : keyBad ? "KEY REFUSED" : "not reached");
  if (!wifi) Serial.printf("[SELF-TEST] could not join \"%s\" (2.4 GHz only)\n", WIFI_SSID);
  if (wifi && !server && !keyBad) Serial.printf("[SELF-TEST] no answer from %s - is `npm run dev` running?\n", SERVER_URL);

  feedback::ledCheckBlocking();
  if (!(lcdOk && rtcOk && rfidOk && fpOk && wifi && server)) {
    delay(200);
    feedback::beep(2);
  }
  const uint32_t t1 = millis();
  while (millis() - t1 < 2500) tick();
  tProbe = tHeartbeat = tCommands = tFlush = millis();
  toIdle();
}

void loop() {
  static uint32_t tLoop = 0;
  if (tLoop && millis() - tLoop > 1500) Serial.printf("[LOOP] stalled %lu ms\n", (unsigned long)(millis() - tLoop));
  tLoop = millis();
  if (api::wifiUp()) {
    if (!otaStarted) otaBegin();
    ArduinoOTA.handle();
  }
  feedback::update();
  const uint32_t now = millis();
  const char key = keypad_in::get();

  switch (st) {
    case St::Idle:
    case St::Result: {
      if (st == St::Result && now >= stUntil) toIdle();
      // a new card or finger is taken at once, even while the last result is on screen
      const String uid = rfid::poll();
      if (uid.length()) {
        tCard = now;
        handleCredential(true, uid, "", now);
        return;
      }
      if (now - tFp >= FP_POLL_MS) {
        tFp = now;
        const fp::Result r = fp::poll();
        if (r.kind == fp::Kind::Match) {
          handleCredential(false, String(r.slot), "", now);
          return;
        }
        if (r.kind == fp::Kind::NoMatch) {
          showResult("Finger not found", "Try again or", "tap your card", "", "red", 2);
          return;
        }
        if (r.kind == fp::Kind::Error) {
          showResult("Finger not read", "Press it flat", "and try again", "", "red", 1);
          return;
        }
      }
      if (st == St::Result) return;
      if (key == '*') {
        st = St::MenuFinger;
        stUntil = now + MENU_TIMEOUT_MS;
        lcd_ui::show("Menu", "Place your finger", "(instructor/admin)", "* = cancel");
        feedback::led(feedback::Led::BlinkGreen);
        return;
      }
      if (now - tDraw >= 500) drawIdle();

      // network housekeeping, one job per pass so the reader stays responsive. A request blocks
      // the loop, so none starts while someone is using the reader (finger on the glass,
      // or a card or finger in the last few seconds): the next person is never missed.
      const uint32_t touch = fp::lastTouchMs();
      if ((touch && now - touch < READER_QUIET_MS) || (tCard && now - tCard < READER_QUIET_MS)) return;
      if (!api::wifiUp()) {
        serverOk = false;
      } else if (!serverOk) {
        if (now - tProbe >= OFFLINE_PROBE_MS) {
          tProbe = now;
          heartbeat();
        }
      } else if (storage::queueLength() > 0 && now - tFlush >= QUEUE_FLUSH_MS) {
        flushQueue();
      } else if (configDirty || now - tConfig >= CONFIG_REFRESH_MS) {
        fetchConfig();
      } else if (now - tHeartbeat >= HEARTBEAT_MS) {
        heartbeat();
      } else if (now - tCommands >= COMMAND_POLL_MS) {
        pollCommands();
      }
      return;
    }

    case St::Verify: {
      if (now >= vctx.deadlineMs) {
        finishVerify(-1, vctx.hadNoMatch ? "no_match" : "timeout");
        return;
      }
      const int left = (int)((vctx.deadlineMs - now + 999) / 1000);
      if (left != vctx.shownS) {
        vctx.shownS = left;
        lcd_ui::line(3, vctx.hadNoMatch ? "No match, again " + String(left) + "s" : String(left) + "s");
      }
      if (now - tFp >= FP_POLL_MS) {
        tFp = now;
        const fp::Result r = fp::poll();
        if (r.kind == fp::Kind::Match) {
          finishVerify(r.slot, "");
        } else if (r.kind == fp::Kind::NoMatch) {
          vctx.hadNoMatch = true;  // smudge or wrong finger: let them try until the time is up
          vctx.shownS = -1;
          feedback::beep(1);
        } else if (r.kind == fp::Kind::Error) {
          vctx.shownS = -1;  // not read at all: not a mismatch, just try again
          feedback::beep(1);
        }
      }
      return;
    }

    case St::Code: {
      if (now >= stUntil || key == '*') return toIdle();
      if (key >= '0' && key <= '9' && cctx.input.length() < 4) {
        cctx.input += key;
        stUntil = now + MENU_TIMEOUT_MS;
        lcd_ui::line(3, "> " + cctx.input + "_      # = OK");
      } else if (key == '#' && cctx.input.length()) {
        handleCredential(cctx.isCard, cctx.value, cctx.input, now);
      }
      return;
    }

    case St::MenuFinger: {
      if (now >= stUntil || key == '*') return toIdle();
      if (now - tFp < FP_POLL_MS) return;
      tFp = now;
      const fp::Result r = fp::poll();
      if (r.kind == fp::Kind::NoMatch) {
        showResult("Finger not found", "Try again", "", "", "red", 2);
      } else if (r.kind == fp::Kind::Error) {
        showResult("Finger not read", "Press it flat", "and try again", "", "red", 1);
      } else if (r.kind == fp::Kind::Match) {
        feedback::led(feedback::Led::None);
        const offline::Person* p = offline::bySlot(r.slot);
        if (p && p->role == "admin") {
          st = St::Admin;
          stUntil = now + MENU_TIMEOUT_MS;
          drawAdmin();
          feedback::beep(1);
        } else if (p && p->role == "student") {
          showResult("Instructors only", p->nameLcd, "", "", "red", 2);
        } else {
          mctx.slot = r.slot;
          mctx.name = p ? p->nameLcd : "Slot " + String(r.slot);
          mctx.input = "";
          st = St::MenuInput;
          stUntil = now + MENU_TIMEOUT_MS;
          lcd_ui::show(mctx.name, "HHMM#=checkout time", "9#=high-sec 0#=close", "> _");
          feedback::beep(1);
        }
      }
      return;
    }

    case St::MenuInput: {
      if (now >= stUntil || key == '*') return toIdle();
      if (key >= '0' && key <= '9' && mctx.input.length() < 4) {
        mctx.input += key;
        stUntil = now + MENU_TIMEOUT_MS;
        lcd_ui::line(3, "> " + mctx.input + "_");
      } else if (key == '#') {
        if (mctx.input == "9") doAction(mctx.slot, "high_security", "");
        else if (mctx.input == "0") doAction(mctx.slot, "close", "");
        else if (mctx.input.length() >= 3) doAction(mctx.slot, "set_checkout", mctx.input.length() == 3 ? "0" + mctx.input : mctx.input);
        else {
          mctx.input = "";
          lcd_ui::line(3, "> _   (e.g. 1200#)");
          feedback::beep(2);
        }
      }
      return;
    }

    case St::Admin: {
      if (now >= stUntil || key == '*') return toIdle();
      if (!key) return;
      stUntil = now + MENU_TIMEOUT_MS;
      if (key == '1') {
        lcd_ui::show(api::wifiUp() ? "Wi-Fi connected" : "Wi-Fi DOWN", WIFI_SSID, "IP " + api::ip(),
                     api::wifiUp() ? String(DEVICE_HOSTNAME ".local") : String(""));
        st = St::Info;
      } else if (key == '2') {
        const int tpl = fp::templateCount();
        lcd_ui::show(String("Server ") + (serverOk ? "OK" : keyBad ? "key refused" : "offline"),
                     "Queue " + String(storage::queueLength()) + " (" + storage::mediumName() + ")",
                     "Fingers " + String(tpl < 0 ? 0 : tpl) + "/" + String(fp::capacity()),
                     "Roster v" + String(offline::cfg.rosterVersion) + "  fw " FIRMWARE_VERSION);
        st = St::Info;
      } else if (key == '3') {
        syncNow();
      } else if (key == '4') {
        testMenu();
      }
      return;
    }

    case St::Info: {
      if (now >= stUntil) return toIdle();
      if (key) {
        st = St::Admin;
        stUntil = now + MENU_TIMEOUT_MS;
        drawAdmin();
      }
      return;
    }
  }
}
