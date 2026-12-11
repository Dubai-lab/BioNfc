# CLAUDE.md — IoT Biometric & RFID Attendance System with Random Fingerprint Verification

> Put this file in the ROOT of the project folder. Read it fully before writing any code.
> If anything here is unclear or conflicts, **ask me before building** — do not guess.
> Work in phases (section 14). At the start, give me a short plan for the current phase and wait for my OK.
> After each phase: run the tests, show me what works, and stop.

---

## 1. What we are building

An approved final-year university project in **Rwanda**:
**"IoT-Based Biometric and RFID Attendance System with Random Fingerprint Verification to Prevent Proxy Attendance."**

Three parts in ONE repository:

| Folder | What | When |
|---|---|---|
| `web/` | Web platform: admin, instructor & student portals, REST API for the device, **device simulator** | **Now** (hardware not here yet) |
| `firmware/` | ESP32 code for the physical device (PlatformIO, Arduino framework) | Write the code now; flash & test when the parts arrive |
| `docs/` | Device API contract, ERD, wiring/pin map, test results (used in the project report) | Throughout |

**Key design principle:** the **server is the brain, the device is thin.** The device reads a card or a fingerprint and sends it; the server decides what it means (instructor opening a class, student check-in, check-out, **verification required**, rejected…) and replies with text for the LCD. The device only decides by itself when it is **offline** (section 7.6).

### The innovation (most important feature — the supervisor approved the project because of this)
Students normally **tap their RFID card** (fast). After a card tap, the server **randomly** decides whether to demand a **fingerprint verification** (default **20%** of taps), and **always** demands it when the tap looks suspicious. If the fingerprint does not match the card owner (or no finger within 10 s), the record is marked **SUSPECTED_PROXY**, the instructor and admin are alerted, and that card must be verified by fingerprint for the next sessions. A student who lends a card cannot predict when the check will come, so card sharing becomes risky and detectable — **without** scanning every student's finger. Detection probability for a card shared n times at rate p: `1 − (1 − p)^n` (67% after 5 shares, 89% after 10 at p = 0.2). The system must also **measure** this (section 10, experiment mode) so the report can show real numbers.

---

## 2. Tech stack

**Web (`web/`):**
- **Next.js (App Router) + React + TypeScript**, Tailwind CSS, shadcn/ui
- **Supabase**: Postgres, Auth (email + password), Row Level Security (RLS), Realtime
- Device API = Next.js Route Handlers under `/api/device/*`, using the Supabase **service role key on the server only** (never in the browser)
- **zod** validation, **date-fns / date-fns-tz**, **Vitest** unit tests (the rules engine MUST be fully tested)
- If a Supabase project-rules skill is available, follow it (RLS, session persistence, realtime, error handling).

**Firmware (`firmware/`):**
- **PlatformIO**, board `esp32dev`, Arduino framework, C++
- Libraries: `adafruit/Adafruit Fingerprint Sensor Library`, `miguelbalboa/MFRC522`, `marcoschwartz/LiquidCrystal_I2C`, `adafruit/RTClib`, `chris--a/Keypad`, `bblanchon/ArduinoJson` (v7), `tzapu/WiFiManager`; built-in `SD`, `SPI`, `WiFi`, `HTTPClient`, `WiFiClientSecure`, `Preferences`.

**Time zone:** store everything in **UTC**; display and apply all rules in **Africa/Kigali (UTC+2)**.

---

## 3. Users and roles (exactly three)

| Role | How they use it |
|---|---|
| **Admin** | Website (+ admin menu on the device). Sets up people, cards, fingerprints, courses, timetable, devices, settings. Sees everything. |
| **Instructor** | Opens/closes classes **on the device** with their **fingerprint**; sets check-out time; uses the website for live attendance, overrides and reports for their courses. |
| **Student** | Taps card (or scans finger) on the device; logs in to see their own attendance. |

One person = one account with one role. Students and instructors are created by the admin (no public sign-up). Support **CSV import** of students.

### 3.1 Accounts, login and email (decided 7 Dec 2026)
- **No mobile app** — the website is responsive and works in a phone browser (section 16).
- **Login identifiers**: students use their **reg number** or email; instructors their **staff number** or email; admin uses email. Supabase Auth still needs an email for every account.
- **Email via Gmail SMTP** (app password in `web/.env.local`, configured in Supabase Auth with `npm run auth:configure`). Used for: password-reset links, **welcome email** with a temporary password when the admin creates an account, and optional suspected-proxy emails to the instructor (setting `email_proxy_alerts`). Emails are queued in `email_outbox` (Gmail limit ~500/day).
- **Temporary password must be changed at first sign-in** (`profiles.must_change_password`).
- **Demo data = one account per role** (admin, instructor, student) using Gmail `+alias` addresses; real test users are created later through the admin pages / CSV import (which needs an email column).
- A public **landing page** sits at `/`; login is at `/login`. UI must look hand-designed and professional (no generic AI-style gradients/emoji/icon-card grids).

---

## 4. Hardware (already designed — for context and for the firmware)

ESP32-WROOM-32 38-pin dev board · AS608 optical fingerprint sensor (UART) · RC522 RFID reader 13.56 MHz (SPI, MIFARE cards — NFC-compatible) · 20x4 LCD with I2C backpack · DS3231 RTC (I2C) · Micro-SD module (SPI) · 4x3 membrane keypad · 2 LEDs (green, red) with 220 Ω · 5 V active buzzer · 5 V 3 A adapter · rocker switch · 3D-printed enclosure. One device per classroom.

### 4.1 Pin map (FINAL — matches the wiring diagram; do not change without asking)

| Module | Module pin | ESP32 pin | Notes |
|---|---|---|---|
| AS608 fingerprint | TX | **GPIO36 (VP)** | ESP32 RX (input-only pin) |
| AS608 fingerprint | RX | **GPIO17** | ESP32 TX. `Serial2.begin(57600, SERIAL_8N1, 36, 17)` |
| AS608 fingerprint | V+ / GND | 5 V rail / GND | |
| RC522 RFID (SPI #1) | SDA (SS) | **GPIO5** | |
| RC522 RFID | SCK | **GPIO18** | |
| RC522 RFID | MOSI | **GPIO23** | |
| RC522 RFID | MISO | **GPIO35** | input-only pin, fine for MISO. `SPI.begin(18, 35, 23, 5)` |
| RC522 RFID | RST / 3.3V / GND | 3.3 V rail / 3.3 V / GND | **3.3 V only**. IRQ not used. RST tied high → pass `MFRC522::UNUSED_PIN` or soft reset |
| Micro-SD (SPI #2, HSPI) | CS | **GPIO32** | separate SPI bus so the SD module cannot block the RFID reader |
| Micro-SD | SCK | **GPIO14** | |
| Micro-SD | MOSI | **GPIO13** | |
| Micro-SD | MISO | **GPIO34** | input-only. `SPIClass sdSPI(HSPI); sdSPI.begin(14, 34, 13, 32); SD.begin(32, sdSPI)` |
| Micro-SD | VCC / GND | 5 V rail / GND | |
| LCD 20x4 I2C + DS3231 (shared I2C) | SDA | **GPIO21** | LCD address usually `0x27` (else `0x3F` — run an I2C scan); DS3231 `0x68` |
| LCD + DS3231 | SCL | **GPIO22** | LCD VCC 5 V; DS3231 VCC **3.3 V** |
| Keypad 4x3 | Pin 1–4 (rows R1–R4) | **GPIO4, 16, 19, 27** | pins counted from the left, keys facing you |
| Keypad 4x3 | Pin 5–7 (cols C1–C3) | **GPIO2, 12, 15** | strapping pins: firmware must not drive them at boot; "don't hold a key while powering on" |
| Green LED (via 220 Ω) | + | **GPIO26** | |
| Red LED (via 220 Ω) | + | **GPIO25** | |
| Buzzer (active) | + | **GPIO33** | − to GND |

If the keypad reads wrong keys, swap the row/column order **in code** (`firmware/src/config.h`), never rewire. Put every pin in `config.h` as a named constant.

---

## 5. Credentials: cards and fingerprints

- **RFID card**: each student and instructor gets one card. Store the card **UID** (uppercase hex, e.g. `A1B2C3D4`) — unique across the system. Same UID works on any device.
- **Fingerprint**: the AS608 stores templates **inside the sensor** in numbered slots (capacity per device, default **162**, configurable). The server maps `(device_id, slot) → person`. Every student AND instructor is enrolled on the device(s) they use.
- **Enrollment is started from the website** and performed on the device:
  1. Admin opens a person → **Enroll fingerprint** → chooses device. Server picks the next free slot and creates a device command `ENROLL {slot, display_name}`.
  2. Device polls commands, LCD: `Enroll: Jean M.` / `Place finger` / `Remove finger` / `Place same finger`, stores template, reports success/failure (with error reason).
  3. Website shows live status (waiting → in progress → done/failed) via Realtime.
  - **Assign card**: command `READ_CARD` → next card tapped on that device is reported → saved to that person. Also allow typing a UID manually. Reject a UID that already belongs to someone else.
  - Other commands: `DELETE_FINGERPRINT {slot}`, `EMPTY_DATABASE` (admin, double confirm), `SYNC_TIME`, `SYNC_ROSTER`, `REBOOT`.

---

## 6. Attendance rules (implement EXACTLY)

### 6.1 Admin sets (website)
- **Courses**: numeric code (typed on the keypad, e.g. `101`) + name (e.g. "English"), instructor, enrolled students.
- **Timetable**: course, weekday, scheduled start, scheduled end, room/device. Example: English 101, Monday 08:00–13:00, Room B.
- **Settings** (global defaults, overridable per course):

| Setting | Default | Meaning |
|---|---|---|
| `checkin_opens_before_min` | 10 | students can check in from 07:50 |
| `on_time_until_min` | 15 | on time until 08:15 |
| `late_until_min` | 30 | late until 08:30; later → refused `Check-in closed` |
| `instructor_late_alert_min` | 15 | alert admin if class not opened by 08:15 |
| `min_teaching_pct` | 50 | flag sessions closed before 50% of scheduled duration |
| `checkout_grace_min` | 15 | check-out allowed until 15 min after close/scheduled end |
| `attendance_warning_pct` | 75 | student warning threshold |
| `verify_rate_pct` | 20 | random fingerprint verification rate (0–100) |
| `verify_timeout_s` | 10 | time to place finger when verification is required |
| `rapid_tap_window_s` | 3 | two different cards on the same device within this → suspicious |
| `flagged_verify_sessions` | 3 | after a SUSPECTED_PROXY, that card is always verified for N sessions |

### 6.2 Instructor controls the class (on the device, with FINGERPRINT)
1. **Open class**: instructor scans **their fingerprint** (a card alone is NOT accepted for instructor actions) → server finds their course scheduled now (or starting within the check-in window) for this device's room → opens a **class session**, records `opened_at` (instructor arrival). LCD `ENGLISH 101` / `CLASS OPEN`.
   - If two of their courses match, device asks for the course code: `Enter course code` → `101#`.
   - Not their scheduled time → `No class scheduled now`.
2. **Set check-out time**: instructor presses `*`, scans finger, types time `1200#` (= 12:00). Also settable from the website. Default = scheduled end.
3. **High-security session (optional)**: instructor presses `*`, scans finger, presses `9#` → every card tap in this session requires fingerprint (verify rate 100%).
4. **Close class**: instructor scans fingerprint again → session closes (`closed_at`, `closed_by = instructor`). This **is the instructor's check-out** and records actual teaching time.

### 6.3 Students (on the device) — they only TAP or SCAN, time decides
- Card tap or fingerprint during the check-in window → **CHECK-IN** (`on_time` / `late`).
- From `checkout_from` until close + grace → **CHECK-OUT**.
- Any other time → refused with a clear LCD message (`Too early to check out`, `Check-in closed`, `Class not open`).
- Student must be **enrolled** in the session's course, else `Not in this course` (logged).
- Duplicate check-in → `Already checked in` (ignored).
- A fingerprint scan alone (forgot card) is accepted and counts as **verified**.

### 6.4 Random fingerprint verification (THE INNOVATION) — server side
For every **student card tap** that would be accepted (check-in OR check-out):
1. Decide `verify_required` = TRUE if ANY of:
   - **random**: `crypto.randomInt(100) < verify_rate_pct` (must be unpredictable — never time-based or sequential);
   - **rapid tap**: a *different* card was accepted on the same device within `rapid_tap_window_s`;
   - **flagged card**: this card had a SUSPECTED_PROXY within its last `flagged_verify_sessions` sessions;
   - **high-security session** set by the instructor.
   Store the **reason(s)** with the decision.
2. If not required → record immediately (`method = card`, `verification = not_required`).
3. If required → do NOT finalize. Create a **pending verification** (id/token, expires after `verify_timeout_s` + 5 s) and respond `VERIFY_REQUIRED` with the token and the student's display name. Device shows `Verify identity` / `Place finger: Jean M.` and waits.
4. Device sends the fingerprint result (matched slot, or `null` = no finger/timeout/no match):
   - slot belongs to the **same person** → record with `verification = passed` → `Verified ✓`.
   - slot belongs to **another person**, or `null` → record the attendance as **SUSPECTED_PROXY** (`verification = failed` or `timeout`), red LED + 2 beeps, LCD `Not verified` / `Reported to instructor`. Create alerts for the instructor and admin; flag the card for the next N sessions.
5. Admin/instructor can review a suspected-proxy record and **confirm** (counts absent + note) or **clear** it (e.g., finger injury) — audit-logged.
6. The same logic must run **offline** on the device (section 7.6) and be re-checked by the server when the batch is synced.

### 6.5 Final status per student per session (computed when the session closes)
- **Present** = on-time check-in + valid check-out (both not suspected)
- **Late** = late check-in + valid check-out
- **No check-out** = checked in, never checked out (flag; counts as absent for % unless overridden)
- **Suspected proxy** = any of its scans failed verification (counts as absent unless cleared)
- **Absent** = no valid check-in
- Manual override with reason (audit-logged).

### 6.6 Safeguards
- Only the course's instructor (or admin) can open/close/set check-out/high-security.
- **Instructor late**: not opened by start + `instructor_late_alert_min` → admin alert; instructor marked late in punctuality report.
- **Forgot to close**: auto-close at scheduled end (`closed_by = system`, flagged).
- **Ended very early**: closed before `min_teaching_pct` → flag for admin (allowed).
- **Audit log** for every action (open, close, settings, overrides, enrollments, card assignments, deletions, proxy reviews).

### 6.7 Implementation requirement
All rules live in ONE pure, framework-free module: `web/lib/attendance/engine.ts` with functions like
`processScan(ctx, scan) → { action, statusChange, verify?, lcd, led, beep }` and
`processVerification(ctx, pending, fingerprintResult) → {...}`. Inject the random source so tests are deterministic.
**Vitest tests for every rule**: on time, late, too late, too-early check-out, not enrolled, duplicate, instructor open/close (fingerprint only, card refused), two courses at once, auto-close, early end, Kigali time zone, **verify: random hit/miss, rapid tap, flagged card, high-security, pass, wrong finger, timeout, flag expires after N sessions, offline batch re-check.**

---

## 7. Device API contract (keep stable; firmware is written against it)

All requests: HTTPS, JSON, header `X-Device-Key: <secret>`. Keys are generated in the admin panel, shown **once**, stored **hashed**. Respond fast (< 500 ms). Every response includes `server_time` (ISO UTC). Every request from the device includes an `event_id` (UUID generated on the device) so retries are **idempotent**.

| Method & path | Purpose |
|---|---|
| `GET /api/device/config` | device name/room, server time, fp capacity, settings (incl. verify settings), current/next sessions for its room, **roster** for offline mode: `[{person_id, name_short, role, card_uid, fp_slot, course_codes[]}]` + `roster_version` |
| `POST /api/device/scan` | Live scan. Body: `{ event_id, credential: {type: "card"\|"fingerprint", value: "A1B2C3D4"\|"17"}, device_time, keypad_input?: "101" }` → `{ result, lcd: [4 lines ≤ 20 chars], led: "green"\|"red"\|"none", beep: 0\|1\|2, verify_token?, verify_timeout_s? }` |
| `POST /api/device/verify` | `{ event_id, verify_token, fingerprint_slot: 17 \| null, reason?: "timeout"\|"no_match"\|"sensor_error", duration_ms }` → final result + LCD |
| `POST /api/device/instructor/action` | `{ event_id, fingerprint_slot, action: "set_checkout"\|"high_security"\|"close", value?: "12:00" }` |
| `POST /api/device/events/batch` | Offline sync: array of scans/verifications saved on the SD card with original `device_time`. Process in device-time order; idempotent by `event_id`; re-run the rules engine. |
| `GET /api/device/commands` | pending commands |
| `POST /api/device/commands/{id}/result` | `{ status: "done"\|"failed", data?, error? }` |
| `POST /api/device/heartbeat` | `{ firmware, wifi_rssi, sd_free_mb, stored_templates, queue_length, uptime_s }` → last seen (offline after 2 min) |

`result` values: `SESSION_OPENED`, `SESSION_CLOSED`, `NEED_COURSE_CODE`, `CHECKED_IN`, `CHECKED_OUT`, `VERIFY_REQUIRED`, `VERIFIED`, `SUSPECTED_PROXY`, `REJECTED` (+ `reason`), `ALREADY_DONE`, `UNKNOWN_CREDENTIAL`.

- Save **every** scan (accepted or rejected) in a raw `scan_events` log.
- LCD text MUST fit 4 lines × 20 characters. Example: `["ENGLISH 101", "Jean MUGISHA", "Checked in 08:03", "On time"]`.
- Write this contract to `docs/DEVICE_API.md` with request/response examples for every endpoint.

### 7.6 Offline mode (device decides, server re-checks)
- If Wi-Fi/server is unreachable, the device uses the cached **roster + sessions + settings** from `/config` (saved on SD/NVS) and the DS3231 time.
- It applies the same check-in/out windows and the same verification triggers (random using `esp_random()`, rapid tap, flagged cards list from config, high-security).
- Offline verification: device compares the matched fingerprint slot with the card owner's `fp_slot` from the roster.
- Every event is appended to `/queue.jsonl` on the SD card and sent to `/events/batch` when online again (oldest first; delete only after the server confirms each `event_id`).
- LCD shows a small `OFFLINE` marker; status line shows queue length.

---

## 8. Database (Supabase Postgres) — suggested tables

`profiles` (id = auth user, role, full_name, phone, email, active) · `students` (profile_id, reg_number unique, programme, year) · `instructors` (profile_id, staff_number unique) · `courses` (code unique, name, instructor_id, active) · `enrollments` (course_id, student_id, unique) · `rooms` · `devices` (name, room_id, api_key_hash, fp_capacity, last_seen_at, firmware, roster_version) · `timetable_slots` (course_id, weekday, start_time, end_time, room_id, valid_from, valid_to) · `settings` (global row + per-course overrides) · `cards` (uid unique, profile_id, active, assigned_at) · `fingerprints` (device_id, slot, profile_id, unique(device_id, slot)) · `class_sessions` (course_id, timetable_slot_id, date, scheduled_start, scheduled_end, opened_at, opened_by, checkout_from, high_security bool, closed_at, closed_by enum instructor/system/admin, flags jsonb, status) · `attendance_records` (session_id, student_id, check_in_at, check_in_status, check_in_method card/fingerprint, check_in_verification not_required/passed/failed/timeout, check_out_at, check_out_method, check_out_verification, suspected_proxy bool, proxy_review enum pending/confirmed/cleared, final_status, override_status, override_reason, overridden_by, unique(session_id, student_id)) · `pending_verifications` (token, device_id, session_id, card_uid, expected_profile_id, reasons text[], expires_at, resolved) · `card_flags` (card_uid, reason, remaining_sessions, created_at) · `scan_events` (event_id unique, device_id, credential_type, credential_value, profile_id, device_time, received_at, result, verify_reasons, duration_ms, experiment_run_id nullable, details jsonb) · `device_commands` · `alerts` (type, session_id, profile_id, message, read) · `experiment_runs` (section 10) · `audit_log` (actor_id, action, entity, entity_id, before, after, at).

Migrations, foreign keys, indexes (card uid, device+slot, session+student, event_id). **RLS on every table**: admin full; instructor only their courses/sessions/students; student only own records. Device API uses the service role on the server and checks the device key itself.

---

## 9. Pages

**Admin**
- Dashboard: today's classes (not started / open / closed), instructor-late alerts, **suspected-proxy alerts**, devices online/offline + queue length, today's attendance %.
- Students & Instructors (CRUD, CSV import, **Assign card**, **Enroll fingerprint**, see credential status), Courses, Enrollments (bulk), Timetable (weekly grid), Rooms & Devices (create → show API key once; status, last seen, stored templates, firmware), Settings (windows + verification settings), Alerts, **Proxy review queue**, Audit log.
- Reports: per course, per student (% + warnings), **instructor punctuality & teaching hours**, **proxy attempts** (by student, course, reason), **verification statistics** (verify rate actually applied, pass/fail/timeout counts, average time card-only vs card+fingerprint), date filters, **export CSV and PDF**.

**Instructor**
- My courses, today's classes, **live session page** (students appear in real time; counts present/late/missing/suspected), set check-out time, toggle high-security, close session from web if device is down (audit-logged), review suspected proxies in their sessions, overrides with reason, history, export.

**Student**
- My attendance per course (% and history), warning badge below threshold, shows if a record is under proxy review.

UI: clean, responsive (phone-friendly), simple English, Kigali times `08:03`, dates `Mon 17 Nov 2026`.

---

## 10. Experiment mode (for the project's "Proxy detection test")
The proposal promises to MEASURE the innovation. Build an admin page **Experiments**:
- Start an **experiment run** (name, session, verify rate). While active, every scan is tagged with `experiment_run_id`.
- The admin can mark planned "shared card" attempts (e.g., volunteer B taps volunteer A's card) — from the simulator or by noting the card + time.
- Results page: number of shared-card attempts, **detected** (suspected proxy) vs **not detected**, detection rate vs the theoretical `1 − (1 − p)^n`, false alarms (genuine owner failed verification), **average seconds per student** for card-only, card+fingerprint, fingerprint-only. Export CSV + a chart for the report.

---

## 11. Device simulator (REQUIRED — this is how we test before the hardware exists)
Admin-only page `/dev/simulator` (and a small CLI in `web/scripts/sim.ts`) that behaves like the real device:
- Choose a device (uses its API key); fake **20x4 LCD**, **4x3 keypad**, green/red LEDs, beep indicator.
- Buttons: **Tap card** (pick person/UID or type any UID — to simulate a borrowed card), **Scan finger** (pick a person's slot, "wrong finger" = someone else's slot, "no finger" = timeout), keypad input, **Go offline / Go online** (queue then batch), **Poll commands** (complete ENROLL / READ_CARD with success or failure).
- **Time override** (07:55, 08:20, 12:05 …) — server accepts a test clock in dev mode only.
- **Force verification** toggle for demos.
- It must call the **real** `/api/device/*` endpoints.

---

## 12. Firmware (`firmware/`) — structure and behaviour

```
firmware/
  platformio.ini
  src/
    main.cpp            // setup + loop: a small state machine
    config.h            // ALL pins, I2C addresses, timeouts, server URL default
    lcd_ui.{h,cpp}      // 20x4 screens, centred text, status line (time, WiFi/OFFLINE, queue)
    fp.{h,cpp}          // AS608: search, enroll (2 captures), delete, count
    rfid.{h,cpp}        // RC522: read UID, debounce same card (2 s)
    keypad_in.{h,cpp}   // 4x3 keypad, input buffer, * = menu/cancel, # = OK
    rtc_time.{h,cpp}    // DS3231 read/set, Kigali formatting, sync from server_time
    storage.{h,cpp}     // SD: queue.jsonl, cached config/roster, log
    api.{h,cpp}         // HTTPS client for every endpoint in section 7, JSON with ArduinoJson
    offline.{h,cpp}     // same rules as section 6 for offline mode
    feedback.{h,cpp}    // LEDs + buzzer patterns
  test_sketches/        // one tiny sketch per module for bench testing (see phase F1)
```

- **Wi-Fi setup** with WiFiManager captive portal (`Attendance-Setup` AP) where the admin enters Wi-Fi + server URL + device key; stored in `Preferences` (NVS).
- **Main loop states:** IDLE (shows `Tap card or finger`, time, course if session open) → CARD_READ / FINGER_READ → WAIT_SERVER → (VERIFY: countdown `Place finger 10s`) → RESULT (2–3 s) → IDLE. Plus ADMIN_MENU (`*` + admin fingerprint or PIN): enroll, delete, WiFi info, I2C test, time, queue status.
- Poll the fingerprint sensor and the RFID reader without blocking each other (short timeouts, no long `delay()`); keep the loop responsive.
- Heartbeat every 60 s; poll commands every 5 s while idle; refresh `/config` every 10 min and when `roster_version` changes.
- Time: DS3231 is the clock; set it from `server_time` when the drift is > 2 s.
- Feedback: green LED + 1 short beep = OK; red LED + 2 beeps = rejected/suspected; slow green blink = waiting for finger.
- HTTPS: use `WiFiClientSecure` with the server's root CA in `config.h` (or `setInsecure()` only behind a `DEV_MODE` flag).
- **I2C note:** the LCD backpack pulls SDA/SCL up to 5 V; it normally works with the ESP32, but mention in `docs/HARDWARE.md` that removing the backpack pull-ups or adding a level shifter is the safe option.
- Never block boot on missing Wi-Fi: go OFFLINE and keep working.

---

## 13. Seed data (demo + testing)
1 admin, 3 instructors, 30 students (Rwandan-style names, reg numbers like `2022/BSE/001`), 4 courses (101 English, 102 Mathematics, 201 Networking, 202 Databases), enrollments, a weekly timetable, 1 room + 1 device "Room B Device", a card UID and a fingerprint slot for everyone, two weeks of past sessions with realistic attendance **including some suspected-proxy cases and one completed experiment run**, so every report shows real-looking data.

---

## 14. Order of work (stop after each phase and show me)

**Web (start now)**
1. Monorepo setup (`web/`, `firmware/`, `docs/`), Supabase schema + RLS + migrations, auth with 3 roles, seed data.
2. **Rules engine + verification logic + Vitest tests** (section 6).
3. Device API (section 7) + `docs/DEVICE_API.md`.
4. **Device simulator** (section 11). → End-to-end flow must work: instructor opens class, students tap, random verification fires, proxy is detected, class closes.
5. Admin pages (people, cards, fingerprint enrollment flow, courses, timetable, devices, settings, proxy review).
6. Instructor portal (live session, check-out time, high-security, reviews, overrides) + Student portal.
7. Reports (incl. proxy + verification stats) + CSV/PDF export, alerts, audit log, scheduled jobs (auto-close, instructor-late alert, verification expiry).
8. **Experiment mode** (section 10).
9. Polish, README, `docs/ERD.md` (Mermaid), final test run.

**Firmware (write now, flash when parts arrive)**
- F1. `test_sketches/`: I2C scanner, LCD, RTC, keypad, RFID, fingerprint (enroll + search), SD, LEDs/buzzer — each prints clear results to Serial. These are used first, one module at a time, on the real hardware.
- F2. Core modules (`config.h`, lcd_ui, fp, rfid, keypad_in, rtc_time, feedback) with Serial debug output.
- F3. `api` + WiFiManager setup + online flows (scan, verify, instructor actions, commands, heartbeat) against the running web app / simulator API.
- F4. `storage` + `offline` mode + batch sync.
- F5. Full integration test with the real device; record results in `docs/TEST_RESULTS.md` (incl. timing per student and proxy detection experiment).

## 15. Quality rules
- TypeScript strict; no `any` without reason; zod on every API input. C++: no blocking delays in the main loop; all magic numbers in `config.h`.
- Never expose the service role key or device keys to the browser. Hash device keys. Never print the device key to Serial.
- Clear errors (toasts in UI; JSON `{error, code}` in API; readable LCD messages on the device). No silent failures.
- Session persists across refresh/tab switch; pages update via Realtime without manual refresh.
- `README.md`: setup, env variables, migrations, seed, simulator, creating a device key, flashing the firmware (PlatformIO), first-time Wi-Fi setup.
- Docs to produce: `docs/DEVICE_API.md`, `docs/ERD.md`, `docs/HARDWARE.md` (pin map from section 4.1 + power notes), `docs/TEST_RESULTS.md`.

## 16. Out of scope (do not build)
Payments, mobile app, face recognition, multi-university tenancy, SMS, door locks. Keep it a clean, working final-year project.
