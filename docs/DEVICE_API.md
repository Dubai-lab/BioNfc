# Device API

The contract between the classroom device (ESP32 firmware, or the web simulator) and the server.
The firmware is written against this document, so changes must stay backwards compatible.

The server is the brain: the device sends what it read (a card UID or a fingerprint slot) and shows
what the server replies. The device decides on its own only when it is offline (see
[Offline mode](#offline-mode)).

All examples below are real responses recorded from the integration tests
(`npm run test:api`, Monday 4 Jan 2027, course 101 English, 08:00–13:00 in Room B).
Long ids are shortened.

---

## 1. Basics

| | |
|---|---|
| Base URL | `https://<your-site>/api/device` (development: `http://localhost:3000/api/device`) |
| Format | JSON in, JSON out, UTF-8 |
| Auth | Header `X-Device-Key: bfd_…` on every request |
| Time | All times are ISO-8601 UTC (`2027-01-04T06:03:00.000Z`). The server applies the rules in Africa/Kigali (UTC+2). |
| `server_time` | Every response, including errors, has `server_time`. The device sets its DS3231 from it when the drift is more than 2 s. |
| Idempotency | `scan`, `verify`, `instructor/action` and each batch event carry an `event_id` (UUID v4 generated on the device). Sending the same `event_id` again returns the stored answer with `"duplicate": true` and changes nothing. Retry with the **same** `event_id` after a timeout. |
| Caching | Responses are `Cache-Control: no-store`. |

### Device keys
The admin creates a device in **Rooms & Devices** and the key is shown **once**. The server stores
only its SHA-256 hash. The firmware keeps the key in NVS (`Preferences`) after Wi-Fi setup and never
prints it to Serial.

### Errors
Errors use an HTTP status plus `{ "error": "<readable text>", "code": "<stable code>", "server_time": … }`.

| Status | `code` | Meaning / what the device does |
|---|---|---|
| 400 | `invalid_json` | Body is not JSON. Bug in the firmware. |
| 400 | `invalid_request` | Failed validation; `error` names the field, e.g. `event_id: event_id must be a UUID`. |
| 400 | `invalid_test_clock` | Bad `X-Test-Clock` (development only). |
| 400 | `invalid_uid` | `READ_CARD` result without a valid hex UID. |
| 401 | `missing_device_key` / `invalid_device_key` | Show `Device not registered`; stop calling until reconfigured. |
| 403 | `device_disabled` | The admin disabled this device. |
| 404 | `command_not_found` | The command id is not for this device. Drop it. |
| 409 | `event_in_progress` | The same `event_id` is still being processed. Retry in ~1 s. |
| 409 | `event_id_conflict` | Another device already used this `event_id` (should never happen with UUIDs). |
| 422 | `bad_command` | Corrupt command payload. Report it as failed. |
| 500 | `internal_error` | Server or database problem. **Queue the event and switch to offline mode.** Nothing was saved. |

A *rejected scan* is **not** an HTTP error: it is a `200` with `"result": "REJECTED"` and a
`reason` (see [section 3](#3-result-codes-and-rejection-reasons)).

### Device feedback fields
Live responses (scan, verify, instructor action) always have:

| Field | Type | Notes |
|---|---|---|
| `result` | string | See section 3 |
| `reason` | string? | Only for `REJECTED` (and some `ALREADY_DONE`) |
| `lcd` | string[4] | Exactly 4 lines, each ≤ 20 ASCII characters. Print as they are. |
| `led` | `"green"` \| `"red"` \| `"none"` | |
| `beep` | `0` \| `1` \| `2` | Short beeps |
| `session_id` | uuid? | The class session involved, if any |
| `verify_token`, `verify_timeout_s` | | Only with `VERIFY_REQUIRED` |

Show the result screen for 2–3 s, then go back to idle.

### Development-only headers
Accepted only when the server runs with `DEV_TEST_CLOCK=true` and `NODE_ENV` is not `production`.
They are ignored otherwise, and the firmware never sends them.

| Header | Effect |
|---|---|
| `X-Test-Clock: 2027-01-04T06:03:00Z` | The server treats this as "now" (simulator time override). `server_time` echoes it. |
| `X-Force-Verify: 1` | Every accepted student card tap requires a fingerprint (reason `forced`). Used for demos. |

---

## 2. Endpoints

| Method & path | Purpose |
|---|---|
| [`GET /config`](#get-config) | Settings, today's classes, timetable, offline roster |
| [`POST /scan`](#post-scan) | A card tap or fingerprint scan |
| [`POST /verify`](#post-verify) | Result of a requested fingerprint verification |
| [`POST /instructor/action`](#post-instructoraction) | Set check-out time, high-security, close |
| [`POST /events/batch`](#post-eventsbatch) | Upload events recorded offline |
| [`GET /commands`](#get-commands) | Pending admin commands (enroll, read card…) |
| [`POST /commands/{id}/result`](#post-commandsidresult) | Report a command's outcome |
| [`POST /heartbeat`](#post-heartbeat) | Health report; marks the device online |

### GET /config

Call it at boot, every 10 min, and whenever `roster_version` from the heartbeat changes. Save the
response to SD/NVS: it is what the device uses when offline.

```http
GET /api/device/config
X-Device-Key: bfd_…
```

```json
{
  "device": { "id": "aa0f5482-…", "name": "Room B Device", "room": "Room B", "fp_capacity": 162 },
  "roster_version": 17,
  "settings": {
    "checkin_opens_before_min": 10, "on_time_until_min": 15, "late_until_min": 30,
    "instructor_late_alert_min": 15, "min_teaching_pct": 50, "checkout_grace_min": 15,
    "attendance_warning_pct": 75, "verify_rate_pct": 20, "verify_timeout_s": 10,
    "rapid_tap_window_s": 3, "flagged_verify_sessions": 3
  },
  "course_settings": {
    "101": { "checkin_opens_before_min": 10, "on_time_until_min": 15, "...": "same keys as settings" }
  },
  "today": [
    {
      "slot_id": "55aa1f95-…", "course_code": "101", "course_name": "English",
      "instructor_id": "2f63b565-…",
      "start": "2027-01-04T06:00:00.000Z", "end": "2027-01-04T11:00:00.000Z",
      "start_local": "08:00", "end_local": "13:00",
      "session": null
    }
  ],
  "timetable": [
    { "slot_id": "55aa1f95-…", "weekday": 1, "start_local": "08:00", "end_local": "13:00",
      "valid_from": "2026-11-02", "valid_to": "2027-03-31",
      "course_code": "101", "course_name": "English", "instructor_id": "2f63b565-…" }
  ],
  "roster": [
    { "person_id": "2f63b565-…", "name_short": "Eric H.", "name_lcd": "Eric HABIMANA",
      "role": "instructor", "card_uid": "4F2A9C11", "fp_slot": 2,
      "course_codes": ["101", "102", "201", "202"] },
    { "person_id": "…", "name_short": "Jean M.", "name_lcd": "Jean MUGISHA",
      "role": "student", "card_uid": "A1B2C3D4", "fp_slot": 3,
      "course_codes": ["101", "102", "201", "202"] }
  ],
  "flagged_cards": [ { "card_uid": "A1B2C3D4", "remaining_sessions": 3 } ],
  "experiment": null,
  "server_time": "2027-01-04T05:30:00.000Z"
}
```

Notes:
- `today[].session` is `null` until the class is opened. After that it is
  `{ id, status: "open"|"closed", opened_at, checkout_from, high_security, closed_at }`
(`checkout_from` defaults to the scheduled end).
- `weekday` is ISO (1 = Monday … 7 = Sunday). `*_local` times are Kigali time.
- `course_settings` holds the settings to apply for each course: the global ones with that course's overrides on top.
- `fp_slot` is the slot **on this device**. `card_uid` may be `null` (no card yet), and so may `fp_slot` (not enrolled here).
- `course_codes` for a student are the courses they are enrolled in; for an instructor, the courses they teach.
- `experiment` is `{ id, name, verify_rate_pct }` while an experiment run is active. Offline, use its rate instead of `verify_rate_pct`.

### POST /scan

A card tap or a fingerprint search result. The server decides what it means from who the person
is, what is scheduled now in this room, and the time.

```http
POST /api/device/scan
X-Device-Key: bfd_…
Content-Type: application/json

{
  "event_id": "0d70e0fd-68b7-4dbc-8108-40810ae88c56",
  "credential": { "type": "card", "value": "A1B2C3D4" },
  "device_time": "2027-01-04T06:03:00.000Z"
}
```

| Field | Required | Notes |
|---|---|---|
| `event_id` | yes | UUID v4 |
| `credential.type` | yes | `"card"` or `"fingerprint"` |
| `credential.value` | yes | Card: UID hex, 8–20 characters (lower case and `:`/space separators are accepted and normalised: `de:ad:be:ef` → `DEADBEEF`). Fingerprint: the matched slot number as a string or number (`"17"`). |
| `device_time` | no | The device's RTC time, stored for diagnostics |
| `keypad_input` | no | Course code typed after `NEED_COURSE_CODE`, e.g. `"101"` |
| `duration_ms` | no | Time from tap to send; used for the timing statistics |

**Instructor opens the class (fingerprint, 07:58)**
```json
{ "result": "SESSION_OPENED", "lcd": ["ENGLISH 101", "CLASS OPEN", "Opened 07:58", "Students may tap"],
  "led": "green", "beep": 1, "session_id": "7029e76b-…", "server_time": "2027-01-04T05:58:00.000Z" }
```

**Instructor taps a card instead (refused)**
```json
{ "result": "REJECTED", "reason": "instructor_needs_fingerprint",
  "lcd": ["Instructors:", "use your fingerprint", "to open or close", "a class"], "led": "red", "beep": 2, … }
```

**Instructor scans again while the class is open → closes it**
```json
{ "result": "SESSION_CLOSED", "lcd": ["ENGLISH 101", "CLASS CLOSED", "Closed 12:10", "Taught 4h 12m"],
  "led": "green", "beep": 1, "session_id": "7029e76b-…", … }
```

**Two of the instructor's courses match** → `NEED_COURSE_CODE`:
```json
{ "result": "NEED_COURSE_CODE", "lcd": ["2 classes now", "Enter course code", "then press #", "101 202"],
  "led": "none", "beep": 1, … }
```
The instructor types `101#`, and the device sends the **same credential again with a new
`event_id`** and `"keypad_input": "101"`. A code that is not one of the candidates gets
`REJECTED` / `wrong_course_code`.

**Student check-in, no verification needed**
```json
{ "result": "CHECKED_IN", "lcd": ["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time"],
  "led": "green", "beep": 1, "session_id": "…", … }
```

**Student check-in, verification required** (random 20 %, rapid tap, flagged card, high-security)
```json
{ "result": "VERIFY_REQUIRED", "lcd": ["Verify identity", "Place finger:", "Jean M.", "10s"],
  "led": "none", "beep": 1, "session_id": "7029e76b-…",
  "verify_token": "89388348-e60e-4031-8259-4adce5e9fc04", "verify_timeout_s": 10, … }
```
Nothing is recorded yet. The device counts down `verify_timeout_s`, searches the sensor, and calls
`/verify`. The token expires `verify_timeout_s + 5` s after the tap. If the device never calls
back, the server treats it as a timeout (suspected proxy).

**Retry of the same event** (same `event_id`): the stored answer plus `"duplicate": true`.

**Rejected examples**
```json
{ "result": "REJECTED", "reason": "class_not_open",
  "lcd": ["ENGLISH 101", "Class not open yet", "Wait for the", "instructor"], "led": "red", "beep": 2, … }

{ "result": "REJECTED", "reason": "too_early_checkout",
  "lcd": ["ENGLISH 101", "Jean MUGISHA", "Too early to check", "out. From 12:00"], "led": "red", "beep": 2, … }

{ "result": "UNKNOWN_CREDENTIAL",
  "lcd": ["Unknown card", "DEADBEEF", "Ask the admin to", "register it"], "led": "red", "beep": 2, … }
```

A fingerprint scan by a student (forgot card) is accepted like a card tap and counts as verified.
It never triggers `VERIFY_REQUIRED`.

### POST /verify

Send it after a `VERIFY_REQUIRED`, whether a finger matched or not.

```json
{
  "event_id": "1ec2cea4-d02d-47ab-a461-63d981d05136",
  "verify_token": "89388348-e60e-4031-8259-4adce5e9fc04",
  "fingerprint_slot": 3,
  "duration_ms": 4100
}
```

| Field | Notes |
|---|---|
| `event_id` | **New** UUID (not the scan's) |
| `fingerprint_slot` | Matched slot, or `null` when no finger, no match or a sensor error |
| `reason` | With `null`: `"timeout"` (default), `"no_match"` or `"sensor_error"` |
| `duration_ms` | Time from the `VERIFY_REQUIRED` screen to the result |

**Same person → recorded as verified**
```json
{ "result": "VERIFIED", "lcd": ["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time, verified"],
  "led": "green", "beep": 1, "session_id": "7029e76b-…", … }
```

**Someone else's finger, no finger, or no match → suspected proxy**
```json
{ "result": "SUSPECTED_PROXY", "lcd": ["Not verified", "Reported to", "instructor", ""],
  "led": "red", "beep": 2, "session_id": "7029e76b-…", … }
```
The server records the attendance with `suspected_proxy = true`, alerts the instructor and the
admin, and flags the card for the next `flagged_verify_sessions` sessions. Its check-in time is
the time of the original tap.

If the token is unknown: `REJECTED` / `verification_not_found`. If it was already answered or has
expired: `ALREADY_DONE` / `verification_resolved` (LCD `Already recorded`).

### POST /instructor/action

For the `*` menu: the instructor presses `*`, scans their finger, and types a value.

```json
{ "event_id": "cf9ee7a7-…", "fingerprint_slot": 2, "action": "set_checkout", "value": "1200" }
```

| `action` | `value` | Effect |
|---|---|---|
| `set_checkout` | `"1200"` or `"12:00"` (Kigali) | Students may check out from that time |
| `high_security` | — (the device sends it after `9#`) | Toggles high-security: while ON, every card tap in this session needs a fingerprint. LCD `High security ON` / `OFF`. |
| `close` | — | Closes the session (same as scanning the finger again) |

```json
{ "result": "ACTION_DONE", "lcd": ["ENGLISH 101", "Check-out time set", "12:00", ""],
  "led": "green", "beep": 1, "session_id": "7029e76b-…", … }
```

Rejections: `not_instructor`, `no_open_session`, `invalid_time`, `session_already_closed`.

### POST /events/batch

Uploads what was recorded on the SD card while offline: up to 200 events per call, in any order.
The server sorts them by `device_time`, re-runs the rules engine as if they had arrived live, and
returns one result per event. **Delete an event from `/queue.jsonl` only when its status is
`processed`, `duplicate` or `invalid`.** Keep it and retry later if the whole request fails.

```json
{
  "events": [
    { "event_id": "031f089e-…", "kind": "scan", "device_time": "2027-01-05T05:58:00.000Z",
      "credential": { "type": "fingerprint", "value": "2" }, "device_result": "SESSION_OPENED" },

    { "event_id": "9b7cbac2-…", "kind": "scan", "device_time": "2027-01-05T06:20:00.000Z",
      "credential": { "type": "card", "value": "A1B2C3D4" }, "device_result": "VERIFIED",
      "verify": { "performed": true, "reasons": ["flagged_card"], "fingerprint_slot": 3, "duration_ms": 3800 } },

    { "event_id": "0f34648e-…", "kind": "scan", "device_time": "2027-01-05T09:02:00.000Z",
      "credential": { "type": "card", "value": "A1B2C3D4" }, "device_result": "CHECKED_OUT" },

    { "event_id": "3bd8a1b7-…", "kind": "scan", "device_time": "2027-01-05T09:06:00.000Z",
      "credential": { "type": "fingerprint", "value": "2" }, "device_result": "SESSION_CLOSED" }
  ]
}
```

Event fields:

| Field | Notes |
|---|---|
| `event_id`, `device_time`, `credential` | Required. `device_time` from the DS3231. |
| `kind` | `"scan"` (default) or `"instructor_action"` (then also `action`, `value`) |
| `keypad_input` | Course code, if one was typed |
| `device_result` | What the device decided offline (for the discrepancy report) |
| `verify` | Present when the device required a fingerprint: `performed` (bool), `reasons` (`random`, `rapid_tap`, `flagged_card`, `high_security`), `fingerprint_slot` (matched slot or `null`), `reason` (`timeout`/`no_match`/`sensor_error`), `duration_ms` |

Response:
```json
{
  "results": [
    { "event_id": "broken", "status": "invalid", "error": "event_id: event_id must be a UUID" },
    { "event_id": "031f089e-…", "status": "processed", "result": "SESSION_OPENED", "discrepancies": [] },
    { "event_id": "9b7cbac2-…", "status": "processed", "result": "VERIFIED", "discrepancies": [] },
    { "event_id": "0f34648e-…", "status": "processed", "result": "CHECKED_OUT",
      "discrepancies": ["verification_skipped_offline"] },
    { "event_id": "3bd8a1b7-…", "status": "processed", "result": "SESSION_CLOSED", "discrepancies": [] }
  ],
  "processed": 4,
  "server_time": "2027-01-05T10:00:00.000Z"
}
```

How the server re-checks offline decisions:
- **The fingerprint result is trusted; the slot owner is checked again** against the server's
  `(device, slot) → person` map. A wrong finger the device let through becomes a `SUSPECTED_PROXY`.
- **The verify decision is checked again.** Rules the server can see (rapid tap, flagged card,
  high-security) are applied again. The device's random draw is accepted as it is, since nobody can
  replay a random number. If the server finds that a verification was needed but the device did
  not ask, the record is kept and the discrepancy `verification_skipped_offline` is logged.
- When the server's result differs from `device_result`, a `device_said_<RESULT>` discrepancy is
  logged.
- Events are stored with `offline: true` and their original `device_time`.

Statuses: `processed`, `duplicate` (already received: `result` is the stored one), `invalid` (fix
nothing, drop it).

### GET /commands

Poll every 5 s while idle. Returns the pending commands, oldest first, and marks them as sent. A
command that was sent but never answered is sent again after 2 min. Commands not picked up within
24 h expire.

```json
{
  "commands": [
    { "id": "efd377ce-…", "type": "ENROLL",
      "payload": { "slot": 50, "profile_id": "b4b97a24-…", "display_name": "Grace U." },
      "created_at": "2026-12-07T21:04:58.607Z" }
  ],
  "server_time": "…"
}
```

| `type` | `payload` | What the device does |
|---|---|---|
| `ENROLL` | `slot`, `profile_id`, `display_name` | LCD `Enroll: Grace U.` → `Place finger` → `Remove finger` → `Place same finger`; store the model in `slot` |
| `READ_CARD` | `profile_id`, `display_name` | LCD `Tap card for` / `Grace U.`; report the next UID read |
| `DELETE_FINGERPRINT` | `slot` | Delete that template |
| `EMPTY_DATABASE` | — | Delete all templates (the admin confirmed twice on the website) |
| `SYNC_TIME` | — | Set the RTC from `server_time` |
| `SYNC_ROSTER` | — | Call `GET /config` now |
| `REBOOT` | — | Report `done`, then `ESP.restart()` |

### POST /commands/{id}/result

```json
{ "status": "in_progress" }                                 // optional: "finger placed, working on it"
{ "status": "done", "data": { "stored_templates": 3 } }     // ENROLL / DELETE / EMPTY
{ "status": "done", "data": { "uid": "A1B2C3D4" } }         // READ_CARD
{ "status": "failed", "error": "Fingers did not match" }    // any command
```

`data.stored_templates` (the sensor's template count afterwards) is optional; it updates the device
page.

Responses (the device shows `lcd` if present):
```json
{ "ok": true, "status": "done", "lcd": ["Fingerprint saved", "Slot 50", "", ""], … }
{ "ok": false, "status": "failed", "code": "card_taken",
  "lcd": ["Card already used", "A1B2C3D4", "Try another card", ""], … }
{ "ok": true, "already": true, "status": "done", … }        // the result was already reported
```

`READ_CARD` refuses a UID that belongs to someone else (`card_taken`). Otherwise the person's
old card is deactivated and the new one saved. `ENROLL` maps `(device, slot) → person`, replacing
whoever had the slot and the person's old slot on this device. `ENROLL`, `READ_CARD`,
`DELETE_FINGERPRINT` and `EMPTY_DATABASE` bump `roster_version`. `SYNC_TIME`, `SYNC_ROSTER` and
`REBOOT` just need `{ "status": "done" }`.

### POST /heartbeat

Every 60 s. The device counts as offline on the website after 2 min without any request.

```json
{ "firmware": "1.0.0", "wifi_rssi": -61, "sd_free_mb": 3800, "stored_templates": 3, "queue_length": 0, "uptime_s": 120 }
```
```json
{ "ok": true, "roster_version": 17, "pending_commands": 0, "server_time": "…" }
```
If `roster_version` differs from the cached one, call `/config`. If `pending_commands > 0`, poll
`/commands` now.

---

## 3. Result codes and rejection reasons

| `result` | Meaning | LED / beeps |
|---|---|---|
| `SESSION_OPENED` | Instructor opened the class | green / 1 |
| `SESSION_CLOSED` | Instructor closed the class | green / 1 |
| `NEED_COURSE_CODE` | Two courses match: resend with `keypad_input` | none / 1 |
| `CHECKED_IN` | Student checked in (on time or late, see LCD) | green / 1 |
| `CHECKED_OUT` | Student checked out | green / 1 |
| `VERIFY_REQUIRED` | Ask for the fingerprint, then call `/verify` | none / 1 (blink green while waiting) |
| `VERIFIED` | Fingerprint matched the card owner; recorded | green / 1 |
| `SUSPECTED_PROXY` | Wrong / no finger; recorded and reported | red / 2 |
| `ACTION_DONE` | Instructor action applied | green / 1 |
| `ALREADY_DONE` | Nothing changed. Already checked in/out or class already open: green / 1 (so every tap shows a light). Still waiting for a finger: none / 1 | green or none / 1 |
| `REJECTED` | Refused; see `reason` | red / 2 |
| `UNKNOWN_CREDENTIAL` | Card or slot not registered | red / 2 |

`REJECTED` reasons:

| `reason` | When |
|---|---|
| `class_not_open` | A class is scheduled but the instructor has not opened it |
| `no_class_now` | Nothing scheduled in this room now |
| `too_early` | Before the check-in window opens |
| `checkin_closed` | After `late_until_min` |
| `too_early_checkout` | Already checked in, and check-out has not opened yet |
| `checkout_closed` | After close + `checkout_grace_min` |
| `session_closed` | The class is closed and the student never checked in |
| `not_in_course` | Student not enrolled in this course |
| `account_disabled` | Person is deactivated |
| `instructor_needs_fingerprint` | Instructor used a card for a class action |
| `not_instructor` | Fingerprint is not the course's instructor (or an admin) |
| `no_class_scheduled` | Instructor has no class here now |
| `wrong_course_code` | Typed code does not match a candidate course |
| `no_open_session` | Instructor action with no open class |
| `session_already_closed` | Instructor scans for a class that was already closed today, or acts on a closed class |
| `invalid_time` | Bad check-out time value |
| `admin_use_menu` | Admin scanned at idle: use the `*` admin menu |
| `verification_not_found` | Unknown `verify_token` |

`ALREADY_DONE` reasons: `already_checked_in`, `already_checked_out`, `class_already_open`,
`verification_pending` (this card is already waiting for a fingerprint), `verification_resolved`
(that verification was already answered or expired).

---

## 4. Offline mode

When a request fails (no Wi-Fi, timeout, or `500`), the device:
1. Applies the same rules locally, using the last saved `/config` and the DS3231 time: the check-in
   and check-out windows from `settings`/`course_settings`, enrollment from `roster[].course_codes`,
   and verification when `esp_random() % 100 < verify_rate_pct`, on a rapid tap, for a card in
   `flagged_cards`, or in a high-security session.
2. Verifies offline by comparing the matched slot with the card owner's `fp_slot` from the roster.
3. Appends each event (with `device_result` and `verify`) as one JSON line to `/queue.jsonl`.
4. Shows `OFFLINE` and the queue length on the status line.
5. Once online again, sends the queue oldest first in batches of up to 200, and deletes only the
   events the server confirmed.

The full rule set is in [RULES_ENGINE.md](RULES_ENGINE.md).

---

## 5. Performance

The target is a response in under 500 ms. Each live request needs two database round trips: the
event claim runs in parallel with the reads, then the writes. Device-key lookups are cached for
15 s. A new key, a disabled device or a room change applies at once on the server that handled
the change, and within 15 s on any other server instance.

Measured from the development laptop in Kigali to the Supabase project in **eu-west-1 (Ireland)**,
where one round trip is about 450 ms: scan ≈ 650 ms, heartbeat ≈ 600 ms, config ≈ 1 s. When the
site is deployed in or near eu-west-1 (for example Vercel `dub1`), a round trip is a few ms and
responses are well under 500 ms. The device's HTTP timeout should be **5 s**. After a timeout,
retry once with the same `event_id`, then fall back to offline mode.

---

## 6. Testing

- `npm run test:api` runs the full contract (15 tests) against the dev server and the real
  database: errors, config, heartbeat, a whole online class, an offline batch with a duplicate
  resend, and commands. It removes what it creates.
- `API_TRANSCRIPT=/path/file.jsonl npm run test:api` also writes every request and response; this
  file's examples come from it. The device key is never written.
- The web simulator (`/dev/simulator`) calls these same endpoints.
