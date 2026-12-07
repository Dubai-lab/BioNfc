# Attendance rules engine

Source: [`web/lib/attendance/engine.ts`](../web/lib/attendance/engine.ts) ·
Tests: [`web/lib/attendance/__tests__/`](../web/lib/attendance/__tests__/) (`npm test`, `npm run test:coverage`)

The engine is a pure TypeScript module, with no database, network or clock access. The server
loads a snapshot of one classroom (a `World`), passes in a scan, and gets back:

- the answer for the device: `result`, 4 LCD lines (≤ 20 characters each), `led` and `beep`
- a list of **effects** to save: open or update a session, upsert attendance, create or resolve a
  pending verification, set or consume a card flag, raise an alert

The server saves the effects (phase 3). The same `applyEffects` function updates the in-memory
snapshot, so replaying an offline batch is a loop over exactly the same rules.

The random source and the id generator are passed in. In production these are
`crypto.randomInt` and `crypto.randomUUID` ([`random.ts`](../web/lib/attendance/random.ts)).
The tests use scripted values, so every run gives the same result.

| Function | Used for |
|---|---|
| `processScan` | a card tap or a fingerprint on the device |
| `processVerification` | the fingerprint sent after `VERIFY_REQUIRED` |
| `processInstructorAction` | the `*` menu: set check-out time, high security, close |
| `runScheduledChecks` | auto-close and "class not opened" alerts (cron, phase 7) |
| `replayOfflineBatch` | the SD-card queue after the device comes back online |
| `computeFinalStatus` | present / late / no check-out / suspected proxy / absent |

## Time windows (defaults; Kigali time; class 08:00–13:00)

| Instant | Rule |
|---|---|
| 07:50 | instructor may open; students may check in once it is open |
| ≤ 08:15 | `on_time` |
| ≤ 08:30 | `late`; after this, `Check-in closed` |
| `checkout_from` | default = scheduled end; instructor can set it (`*` + finger + `1200#`); closing the class early brings it forward to the closing time |
| close + 15 min | last moment to check out (`closed_at`, or the scheduled end while the class is still open) |

All window boundaries are **inclusive**: 08:15:00 is on time, 08:30:00 is late, and 13:15:00 is
still a valid check-out.

## Verification decision (section 6.4)

For every student **card** tap that would be accepted, these reasons are collected:

- `random`: `randomInt(100) < verify_rate_pct`
- `rapid_tap`: a different card was tapped on this device within `rapid_tap_window_s`
- `flagged_card`: the card has a flag with sessions remaining
- `high_security`: the instructor switched high security on for this session
- `forced` (simulator) and `offline_device` (offline replay)

Any reason means `VERIFY_REQUIRED`. A pending verification lives `verify_timeout_s + 5 s`.

## Decisions taken where the specification was silent

These choices are tested. They must match in the firmware's offline mode (F4).

1. **The random number is always drawn**, even when another reason already requires a
   fingerprint. This keeps the measured random rate honest for the experiment statistics.
2. **A fingerprint on its own** counts as `verification = passed` and draws no random number.
3. **The check-in time is the tap time**, not the time the finger arrived. A student who taps at
   08:14:55 and is verified at 08:15:03 is on time.
4. **A verification answer after the pending verification expires** is a `timeout` (suspected
   proxy), even if the right finger was used.
5. **`sensor_error` counts as `timeout`**, so the record becomes a suspected proxy. The reason is
   stored, so a reviewer can clear it quickly (section 6.4.5).
6. **Flagged cards:** a failed verification sets the card's flag to `flagged_verify_sessions` (3).
   Each later session where the card owner checks in uses up one. Missed sessions do not count, so
   the card is really checked three times.
7. **Accidental double scan:** an instructor's fingerprint within 2 minutes of opening does not
   close the class (`Class already open`).
8. **Auto-close ("forgot to close")** runs once the check-out grace period after the scheduled end
   has passed (13:15). The closing time is recorded as the scheduled end (13:00), with
   `closed_by = system` and `flags.auto_closed`. An instructor who closes at 13:05 still counts as
   closing it.
9. **Early end:** `teaching % = (closed_at − opened_at) / (scheduled_end − scheduled_start)`. It is
   flagged when below `min_teaching_pct`; exactly 50% is not flagged.
10. **Final status** is set when the session closes, for **every enrolled student**: those who
    never tapped get `absent`. A check-out during the grace period after closing updates it.
    A suspected proxy that is `confirmed` becomes absent; one that is `cleared` is computed normally.
11. **High security** is a toggle: `*` + finger + `9#` switches it on, and the same again
    switches it off.
12. **Admin card or finger on the reader:** the device answers `Press * for the admin menu`. In
    the `*` menu, an admin may close the only open class on that reader (`closed_by = admin`).
13. **Instructor card taps are refused** with `use your fingerprint`. Instructor actions need a
    fingerprint.

## Offline re-check (section 7.6)

The device's queue is replayed in **device-time order**:

- Time windows, enrolment and duplicates are checked again using the device's clock.
- The random draw cannot be redone after the fact, so the **device's own random decision** is used.
- Any fingerprint the device took is re-checked against the **server's** roster. A wrong finger
  becomes a suspected proxy even if the device showed `Verified`.
- If the server would have required a fingerprint that the device didn't ask for (for example, an
  outdated flagged-card list), the tap is accepted and reported as `verification_skipped_offline`.
- Wherever the server's result differs from what the device showed, a discrepancy
  `device_said_<RESULT>` is recorded.
- Open sessions whose grace period ran out between two events are auto-closed during the replay.
