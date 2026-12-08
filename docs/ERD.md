# Entity-relationship diagram

The database is Supabase Postgres. This diagram is generated from the live schema (all migrations in `web/supabase/migrations/` applied): 23 tables, 47 foreign keys. Times are stored in UTC (`timestamptz`); `session_date` is the Kigali calendar date.

Row Level Security is on for every table: the admin can read and change everything, an instructor sees only their own courses, sessions and students, and a student sees only their own records. The device API and the scheduled jobs use the service role on the server (see `0002_rls.sql`).

Key: **PK** primary key, **FK** foreign key, **UK** unique. Crow's feet: `||` exactly one, `|o` zero or one, `o{` zero or more.

## Overview

Main relationships only, without attributes. Columns that record *who* did something (`opened_by`, `created_by`, `overridden_by`, `recipient_id`, …) all reference `profiles` and are shown in the detailed diagrams.

```mermaid
erDiagram
  profiles ||--o| students : "profile_id"
  profiles ||--o| instructors : "profile_id"
  instructors |o--o{ courses : "instructor_id"
  courses ||--o{ enrollments : "course_id"
  students ||--o{ enrollments : "student_id"
  courses ||--o{ timetable_slots : "course_id"
  rooms ||--o{ timetable_slots : "room_id"
  courses |o--o| settings : "course_id"
  profiles ||--o{ cards : "profile_id"
  rooms |o--o{ devices : "room_id"
  devices ||--o| device_keys : "device_id"
  devices ||--o{ fingerprints : "device_id"
  profiles ||--o{ fingerprints : "profile_id"
  devices ||--o{ device_commands : "device_id"
  courses ||--o{ class_sessions : "course_id"
  timetable_slots |o--o{ class_sessions : "timetable_slot_id"
  rooms |o--o{ class_sessions : "room_id"
  devices |o--o{ class_sessions : "device_id"
  class_sessions ||--o{ attendance_records : "session_id"
  students ||--o{ attendance_records : "student_id"
  attendance_records |o--o{ card_flags : "source_record_id"
  class_sessions |o--o{ alerts : "session_id"
  devices |o--o{ scan_events : "device_id"
  class_sessions |o--o{ scan_events : "session_id"
  scan_events |o--o{ pending_verifications : "scan_event_id"
  class_sessions ||--o{ pending_verifications : "session_id"
  class_sessions |o--o{ experiment_runs : "session_id"
  experiment_runs ||--o{ experiment_attempts : "run_id"
  scan_events |o--o| experiment_attempts : "scan_event_id"
  experiment_runs |o--o{ scan_events : "experiment_run_id"
  profiles |o--o{ audit_log : "actor_id"
```

## 1. People, courses and timetable

Who uses the system and what is taught where. A person is one `profiles` row (the Supabase Auth user id) with exactly one role; students and instructors add their numbers in a one-to-one table. `settings` holds one global row (`course_id` null) and optional per-course overrides.

```mermaid
erDiagram
  profiles {
    uuid id PK
    user_role role
    text full_name
    text email UK
    text phone
    boolean active
    boolean must_change_password
    timestamptz created_at
    timestamptz updated_at
  }
  students {
    uuid profile_id PK, FK
    text reg_number UK
    text programme
    smallint year_of_study
  }
  instructors {
    uuid profile_id PK, FK
    text staff_number UK
    text department
  }
  courses {
    uuid id PK
    text code UK
    text name
    uuid instructor_id FK
    boolean active
    timestamptz created_at
  }
  enrollments {
    uuid id PK
    uuid course_id FK, UK
    uuid student_id FK, UK
    timestamptz created_at
  }
  rooms {
    uuid id PK
    text name UK
    text building
    timestamptz created_at
  }
  timetable_slots {
    uuid id PK
    uuid course_id FK
    smallint weekday
    time start_time
    time end_time
    uuid room_id FK
    date valid_from
    date valid_to
    timestamptz created_at
  }
  settings {
    uuid id PK
    uuid course_id FK, UK
    integer checkin_opens_before_min
    integer on_time_until_min
    integer late_until_min
    integer instructor_late_alert_min
    integer min_teaching_pct
    integer checkout_grace_min
    integer attendance_warning_pct
    integer verify_rate_pct
    integer verify_timeout_s
    integer rapid_tap_window_s
    integer flagged_verify_sessions
    boolean email_proxy_alerts
    timestamptz updated_at
  }
  cards {
    uuid id PK
    text uid UK
    uuid profile_id FK
    boolean active
    timestamptz assigned_at
  }
  profiles ||--o| students : "profile_id"
  profiles ||--o| instructors : "profile_id"
  instructors |o--o{ courses : "instructor_id"
  courses ||--o{ enrollments : "course_id"
  students ||--o{ enrollments : "student_id"
  courses ||--o{ timetable_slots : "course_id"
  rooms ||--o{ timetable_slots : "room_id"
  courses |o--o| settings : "course_id"
  profiles ||--o{ cards : "profile_id"
```

## 2. Class sessions and attendance

A class session is created when the instructor opens the class on the device (fingerprint). Each student has at most one attendance record per session (check-in, check-out, verification results, proxy review, override). A suspected proxy flags the card for the next N sessions in `card_flags`; alerts go to the instructor and the admin.

```mermaid
erDiagram
  class_sessions {
    uuid id PK
    uuid course_id FK
    uuid timetable_slot_id FK, UK
    uuid room_id FK
    uuid device_id FK
    date session_date UK
    timestamptz scheduled_start
    timestamptz scheduled_end
    timestamptz opened_at
    uuid opened_by FK
    timestamptz checkout_from
    boolean high_security
    timestamptz closed_at
    closed_by_kind closed_by
    uuid closed_by_profile FK
    jsonb flags
    session_status status
    timestamptz created_at
  }
  attendance_records {
    uuid id PK
    uuid session_id FK, UK
    uuid student_id FK, UK
    timestamptz check_in_at
    check_in_status check_in_status
    scan_method check_in_method
    verification_status check_in_verification
    timestamptz check_out_at
    scan_method check_out_method
    verification_status check_out_verification
    boolean suspected_proxy
    proxy_review_status proxy_review
    text proxy_review_note
    uuid proxy_reviewed_by FK
    timestamptz proxy_reviewed_at
    final_status final_status
    final_status override_status
    text override_reason
    uuid overridden_by FK
    timestamptz overridden_at
    timestamptz created_at
    timestamptz updated_at
  }
  card_flags {
    uuid id PK
    text card_uid
    uuid profile_id FK
    text reason
    integer remaining_sessions
    uuid source_record_id FK
    timestamptz created_at
  }
  alerts {
    uuid id PK
    alert_type type
    uuid session_id FK
    uuid course_id FK
    uuid subject_profile_id FK
    uuid recipient_id FK
    text message
    timestamptz read_at
    timestamptz created_at
    text dedupe_key
  }
  courses ||--o{ class_sessions : "course_id"
  timetable_slots |o--o{ class_sessions : "timetable_slot_id"
  rooms |o--o{ class_sessions : "room_id"
  devices |o--o{ class_sessions : "device_id"
  profiles |o--o{ class_sessions : "opened_by"
  profiles |o--o{ class_sessions : "closed_by_profile"
  class_sessions ||--o{ attendance_records : "session_id"
  students ||--o{ attendance_records : "student_id"
  profiles |o--o{ attendance_records : "proxy_reviewed_by"
  profiles |o--o{ attendance_records : "overridden_by"
  profiles |o--o{ card_flags : "profile_id"
  attendance_records |o--o{ card_flags : "source_record_id"
  class_sessions |o--o{ alerts : "session_id"
  courses |o--o{ alerts : "course_id"
  profiles |o--o{ alerts : "subject_profile_id"
  profiles |o--o{ alerts : "recipient_id"
```

## 3. Devices, scans and fingerprint verification

Each device has a hashed API key (`device_keys`, never readable from the browser), its own fingerprint slots and a command queue. Every request from a device is logged once in `scan_events` (unique `event_id` makes retries idempotent). A card tap that needs a fingerprint creates a `pending_verifications` row until the device answers or it expires.

```mermaid
erDiagram
  devices {
    uuid id PK
    text name UK
    uuid room_id FK
    integer fp_capacity
    boolean active
    timestamptz last_seen_at
    text firmware
    integer wifi_rssi
    integer sd_free_mb
    integer stored_templates
    integer queue_length
    bigint uptime_s
    integer roster_version
    timestamptz created_at
  }
  device_keys {
    uuid device_id PK, FK
    text key_hash UK
    text key_prefix
    timestamptz created_at
  }
  fingerprints {
    uuid id PK
    uuid device_id FK, UK
    integer slot UK
    uuid profile_id FK, UK
    timestamptz enrolled_at
  }
  device_commands {
    uuid id PK
    uuid device_id FK
    command_type type
    jsonb payload
    command_status status
    uuid target_profile_id FK
    uuid created_by FK
    timestamptz created_at
    timestamptz sent_at
    timestamptz completed_at
    jsonb result
    text error
  }
  scan_events {
    uuid id PK
    uuid event_id UK
    uuid device_id FK
    text kind
    text credential_type
    text credential_value
    uuid profile_id FK
    uuid session_id FK
    timestamptz device_time
    timestamptz received_at
    text result
    text reason
    text_array verify_reasons
    integer duration_ms
    boolean offline
    uuid experiment_run_id FK
    jsonb details
  }
  pending_verifications {
    uuid id PK
    text token UK
    uuid device_id FK
    uuid session_id FK
    text card_uid
    uuid expected_profile_id FK
    text scan_kind
    text_array reasons
    uuid scan_event_id FK
    timestamptz created_at
    timestamptz expires_at
    boolean resolved
    timestamptz resolved_at
    verification_status outcome
    timestamptz scan_at
    check_in_status check_in_status
  }
  rooms |o--o{ devices : "room_id"
  devices ||--o| device_keys : "device_id"
  devices ||--o{ fingerprints : "device_id"
  profiles ||--o{ fingerprints : "profile_id"
  devices ||--o{ device_commands : "device_id"
  profiles |o--o{ device_commands : "target_profile_id"
  profiles |o--o{ device_commands : "created_by"
  devices |o--o{ scan_events : "device_id"
  profiles |o--o{ scan_events : "profile_id"
  class_sessions |o--o{ scan_events : "session_id"
  experiment_runs |o--o{ scan_events : "experiment_run_id"
  devices ||--o{ pending_verifications : "device_id"
  class_sessions ||--o{ pending_verifications : "session_id"
  profiles ||--o{ pending_verifications : "expected_profile_id"
  scan_events |o--o{ pending_verifications : "scan_event_id"
```

## 4. Experiments (proxy detection test)

While a run is active, scans are tagged with `experiment_run_id`. Each student scan becomes one attempt (unique `scan_event_id`); planned borrowed-card taps are attempts without a scan until the card is tapped.

```mermaid
erDiagram
  experiment_runs {
    uuid id PK
    text name
    uuid session_id FK
    integer verify_rate_pct
    experiment_status status
    text notes
    timestamptz started_at
    timestamptz ended_at
    uuid created_by FK
  }
  experiment_attempts {
    uuid id PK
    uuid run_id FK
    text card_uid
    uuid card_owner_id FK
    uuid actual_person_id FK
    boolean is_shared
    uuid scan_event_id FK, UK
    boolean detected
    verification_status verification
    integer duration_ms
    text method
    text note
    timestamptz attempted_at
  }
  class_sessions |o--o{ experiment_runs : "session_id"
  profiles |o--o{ experiment_runs : "created_by"
  experiment_runs ||--o{ experiment_attempts : "run_id"
  profiles |o--o{ experiment_attempts : "card_owner_id"
  profiles |o--o{ experiment_attempts : "actual_person_id"
  scan_events |o--o| experiment_attempts : "scan_event_id"
```

## 5. Audit log and email outbox

Append-only record of every action (the app never edits or deletes it) and the queue of outgoing emails.

```mermaid
erDiagram
  audit_log {
    bigint id PK
    uuid actor_id FK
    text action
    text entity
    text entity_id
    jsonb before
    jsonb after
    timestamptz at
  }
  email_outbox {
    uuid id PK
    text to_email
    text subject
    text html
    text text_body
    text status
    integer attempts
    text last_error
    timestamptz created_at
    timestamptz sent_at
  }
  profiles |o--o{ audit_log : "actor_id"
```

## Enumerated types

| Type | Values |
|---|---|
| `user_role` | admin, instructor, student |
| `session_status` | scheduled, open, closed, cancelled |
| `closed_by_kind` | instructor, system, admin |
| `check_in_status` | on_time, late |
| `scan_method` | card, fingerprint, manual |
| `verification_status` | not_required, passed, failed, timeout |
| `proxy_review_status` | pending, confirmed, cleared |
| `final_status` | present, late, no_checkout, suspected_proxy, absent |
| `alert_type` | instructor_late, suspected_proxy, auto_closed, early_end, device_offline, low_attendance |
| `command_type` | ENROLL, READ_CARD, DELETE_FINGERPRINT, EMPTY_DATABASE, SYNC_TIME, SYNC_ROSTER, REBOOT |
| `command_status` | pending, sent, in_progress, done, failed, expired, cancelled |
| `experiment_status` | active, completed |

## Important constraints

| Table | Constraint | Why |
|---|---|---|
| `cards` | `uid` unique | one card UID belongs to one person across all devices |
| `fingerprints` | `(device_id, slot)` and `(device_id, profile_id)` unique | a sensor slot maps to one person; one template per person per device |
| `attendance_records` | `(session_id, student_id)` unique | one record per student per class |
| `class_sessions` | `(timetable_slot_id, session_date)` unique | a timetable slot is opened at most once a day |
| `scan_events` | `event_id` unique | device retries are idempotent |
| `pending_verifications` | `token` unique | the device answers a verification by token |
| `experiment_runs` | one row with `status = active` (partial unique index) | only one experiment at a time |
| `experiment_attempts` | `scan_event_id` unique | one attempt per scan, safe to re-sync |
| `settings` | `course_id` unique (null = global) | one override row per course |
