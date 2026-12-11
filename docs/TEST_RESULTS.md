# Test results

Part A covers the software (website, device API, rules engine), tested before the hardware arrived.
Part B is the template for the hardware tests (phases F1 and F5), filled in when the device is built.

## Part A — Software (8 December 2026)

Environment: Linux development laptop, Node.js 26, Next.js dev server on `localhost:3000`, Supabase
project in eu-west-1 (Ireland). Tests were run against the real database.

### Summary

| Check | Command | Result |
|---|---|---|
| TypeScript (strict) | `npm run typecheck` | no errors |
| Lint | `npm run lint` | no errors |
| Unit tests | `npm test` | **113 / 113 passed** |
| Rules-engine coverage | `npm run test:coverage` | `engine.ts`: 97% of statements, 92% of branches |
| Integration tests (device API, jobs, experiments) | `npm run test:api` | **23 / 23 passed** |
| Row Level Security | `npm run check:rls` | each role sees only what it should (table below) |
| Browser end-to-end tests | Playwright scripts (see below) | **7 / 7 scripts passed** (62 numbered steps plus two walk-throughs), no page errors |
| Production build | `npm run build` | succeeds |

### Unit tests (Vitest, no database)

| File | Tests | What it covers |
|---|---|---|
| `lib/attendance/__tests__/engine.test.ts` | 71 | every attendance and verification rule (section 6), listed below |
| `lib/attendance/__tests__/robustness.test.ts` | 3 | the live random source is crypto-based and asks ~20% of the time (20 000 draws); 3 000 random scans never break the engine (every LCD fits, at most one record per student per class) |
| `lib/attendance/__tests__/status.test.ts` | 3 | final status labels and counting |
| `lib/device/__tests__/offline.test.ts` | 10 | the device's offline mode (same engine, cached roster) |
| `lib/jobs/__tests__/device-offline.test.ts` | 4 | "reader offline during a class" alert |
| `lib/experiments/__tests__/experiments.test.ts` | 15 | detection probability, confidence interval, experiment results, scan-to-attempt matching |
| `lib/__tests__/csv.test.ts` | 7 | CSV export (Excel BOM, quoting, formula-injection guard) |

The random source is injected, so every verification test is deterministic.

**Rules required by the specification (section 6.7) and the test that proves each:**

| Rule | Test (in `engine.test.ts`) |
|---|---|
| On time | "on time up to 08:15 inclusive, late after" |
| Late | "on time up to 08:15 inclusive, late after" |
| Too late | "late until 08:30, then refuses with 'Check-in closed'" |
| Too early to check out | "refuses an early check-out with the time it opens" |
| Not enrolled | "refuses a student who is not enrolled ('Not in this course')" |
| Duplicate | "ignores a duplicate check-in ('Already checked in')" |
| Instructor open/close by fingerprint only, card refused | "a card alone is never accepted for instructor actions"; "opens with a fingerprint"; "closes with a second fingerprint…" |
| Two courses at once | "asks for the course code when two of the instructor's classes match" |
| Auto-close | "auto-closes (as of the scheduled end) once the grace period is over" |
| Early end | "flags a class closed before 50% of its time" |
| Kigali time zone | "08:00 in Kigali is 06:00 UTC"; "applies windows and prints times in Kigali time" |
| Verify: random hit / miss | "random hit: roll below the rate…"; "random miss: roll equal to the rate…" |
| Verify: rapid tap | "rapid tap: a different card within 3 s on the same device" |
| Verify: flagged card | "flagged card is always verified" |
| Verify: high-security | "high-security session verifies every tap…" |
| Verify: pass | "pass: the right finger records the check-in at the TAP time" |
| Verify: wrong finger | "wrong finger: SUSPECTED_PROXY, red + 2 beeps, alerts…, flags the card" |
| Verify: timeout | "no match on the sensor → failed; no finger → timeout" |
| Flag expires after N sessions | "the flag expires after N sessions (N = 3)" |
| Offline batch re-check | 8 tests under "offline batch re-check" |

### Integration tests (real API + real database)

`npm run test:api`, with the dev server running. Each file removes the data it created. Audit
entries stay, because the audit log is append-only.

| File | Tests | Flow |
|---|---|---|
| `tests/device-api.int.ts` | 15 | key checks and `{error, code}` errors, zod validation, config and heartbeat, a full class (class not open, instructor card refused, fingerprint opens, forced verification passed, check-out time set from the `*` menu, wrong finger at check-out → suspected proxy + alerts + card flag, unknown cards logged, close with final statuses), idempotent retries, an offline day replayed in device-time order, commands (READ_CARD duplicate UID refused, ENROLL, unknown ids) |
| `tests/jobs.int.ts` | 3 | a class never closed and a verification never answered are cleaned up by `/api/cron/tick`; running it twice changes nothing |
| `tests/experiment.int.ts` | 5 | experiment in `/config`, a planned borrowed-card tap detected by the wrong finger, the owner's verified tap, results and report, no tagging after the run ends |

### Row Level Security

Rows visible to each role in the demo database (`npm run check:rls`):

| Table | anonymous | student | instructor | admin |
|---|---|---|---|---|
| profiles | 0 | 2 (self + instructor names) | 2 | 3 |
| attendance_records | 0 | 13 (own) | 13 (own courses) | 13 |
| scan_events | 0 | 0 | 82 (own courses) | 83 |
| alerts | 0 | 0 | 4 (addressed to them) | 10 |
| audit_log | 0 | 0 | 0 | 206 |
| device_keys | 0 | 0 | 0 | 0 (server only) |
| email_outbox | 0 | 0 | 0 | 33 |

A student who tries to make themselves admin changes nothing, and inserting attendance directly is
blocked.

### Browser end-to-end tests (Playwright, Chromium)

Real browser (Chromium), real dev server, real database, signed in as each demo user. Test data was
removed afterwards.

| Script | Steps | What it checks | Result |
|---|---|---|---|
| Sign-in and routing | walk-through | wrong password refused; sign-in by email, staff number and reg number; session survives refresh; each role is kept in its own portal | passed |
| Admin pages | 11 | every admin page renders; add room and device (key shown once and working); live command history; erase sensor needs `EMPTY`; new key: old refused, new accepted; disable device; proxy queue confirm; phone layout | passed |
| People | 14 | create a student (temporary password shown once), duplicate reg number refused, type a card UID (taken UID refused), enroll fingerprint with live update, CSV import with a bad row flagged, course + enrollments + per-course setting, timetable overlap refused, settings, deletes | passed |
| Instructor portal | 15 | live session updates without reload, high security, check-out time, close from the website, override with reason, CSV export, RLS access checks, phone layout | passed |
| Reports, alerts, audit | 12 | all five reports render and export CSV + PDF, filters, alerts mark-read, audit filters and paging, admin-only exports | passed |
| Experiments | 10 | start a run, one-at-a-time rule, borrowed card in the simulator detected, plan and remove a tap, mark shared / not shared, CSV + PDF, end the run, chart tooltip, phone layout | passed |
| Device simulator | walk-through | full class on the fake device: class not open, open by fingerprint, verified check-in, duplicate, `*` menu check-out time, wrong finger → suspected proxy, offline close and sync; median request 766 ms; no horizontal overflow on a phone | passed |

The Phase 4 script for website → device commands was not re-run: it relied on a temporary helper
that has since been removed. The same flows (READ_CARD, ENROLL) are covered by the device API
integration tests.

### Device API response time (development server)

| Endpoint | Median | 90th percentile |
|---|---|---|
| `GET /api/device/config` | 925 ms | 1041 ms |
| `GET /api/device/commands` | 576 ms | 630 ms |
| `POST /api/device/heartbeat` | 585 ms | 649 ms |
| `POST /api/device/scan` (full class, CLI simulator) | 600–1100 ms | |

These numbers come from the **development** server (compiled on demand, not optimised) on the development laptop. Each request makes one or two round trips to the database in Ireland. The 500 ms target in
the specification assumes the production build, hosted close to the database. Repeat the
measurement after deployment and record it here.

### Proxy-detection experiment: seeded pilot (demo data, not a real measurement)

The demo database contains one completed run, "Pilot: shared-card test (Room B)", at a 20% rate. Its
numbers are **generated by the seed script** to show the reports and must not be presented as
results. The real experiment is run with volunteers on the finished device (Part B, F5).

| Seeded figure | Value |
|---|---|
| Shared-card attempts / detected | 10 / 2 (20.0%; 95% CI 5.7%–51.0%) |
| Expected detection per attempt | 20% |
| False alarms | 1 of 4 genuine verifications |
| Average time, card / card + finger / finger only | 1.2 s / 6.8 s / 2.8 s |

---

## Part B — Hardware (to fill in, phases F1 and F5)

### F1: modules on the bench (one test sketch each)

| Module | Sketch | Expected | Result | Notes |
|---|---|---|---|---|
| I2C scan | `i2c_scanner` | LCD at 0x27 (or 0x3F), RTC at 0x68 | | |
| LCD 20x4 | `lcd_test` | 4 lines of text, backlight | | |
| DS3231 RTC | `rtc_test` | time keeps running after power off | | |
| Keypad 4x3 | `keypad_test` | every key prints the right character | | |
| RC522 RFID | `rfid_test` | card UID printed (uppercase hex) | | |
| AS608 fingerprint | `fp_test` | enroll a finger, then search finds the same slot | | |
| Micro-SD | `sd_test` | write, read back, free space | | |
| LEDs + buzzer | `feedback_test` | green, red, 1 and 2 beeps | | |

### F5: whole device

| Test | Expected | Result |
|---|---|---|
| First start with the Wi-Fi and key from `secrets.h` | device appears online on the Devices page | |
| Enroll fingerprint from the website | done, slot shown on the person's page | |
| Assign card (READ_CARD) | UID saved to the person | |
| Instructor opens and closes the class by fingerprint | `CLASS OPEN` / `CLASS CLOSED` | |
| Student check-in, card only | `Checked in HH:MM` within 2 s | |
| Verification required, right finger | `Verified` | |
| Verification required, wrong finger / no finger | `Not verified`, red LED + 2 beeps, alert on the website | |
| Wi-Fi off: taps work offline, `OFFLINE` marker | events queued on the SD card | |
| Wi-Fi back: queue synced | events appear on the website, queue 0 | |

**Time per student** (stopwatch, or `duration_ms` from the device, n ≥ 20 each):

| Method | Attempts | Average (s) | Min | Max |
|---|---|---|---|---|
| Card only | | | | |
| Card + fingerprint | | | | |
| Fingerprint only | | | | |

**Proxy-detection experiment** (Experiments page, export the PDF for the report):

| Figure | Value |
|---|---|
| Verification rate p | |
| Volunteers | |
| Shared-card attempts | |
| Detected / not detected | |
| Measured detection rate (95% CI) | |
| Expected `1 − (1 − p)^n` for the same n | |
| False alarms (genuine owner failed) | |
