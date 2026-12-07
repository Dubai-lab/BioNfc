-- =====================================================================
-- 0001_schema.sql — core tables for the BioFRID attendance system
-- All timestamps are stored in UTC (timestamptz). Rules are applied in
-- Africa/Kigali by the application (web/lib/attendance/engine.ts).
-- =====================================================================

create extension if not exists pgcrypto;

create schema if not exists private;

-- ---------- enums ----------------------------------------------------
create type public.user_role            as enum ('admin', 'instructor', 'student');
create type public.session_status       as enum ('scheduled', 'open', 'closed', 'cancelled');
create type public.closed_by_kind       as enum ('instructor', 'system', 'admin');
create type public.check_in_status      as enum ('on_time', 'late');
create type public.scan_method          as enum ('card', 'fingerprint', 'manual');
create type public.verification_status  as enum ('not_required', 'passed', 'failed', 'timeout');
create type public.proxy_review_status  as enum ('pending', 'confirmed', 'cleared');
create type public.final_status         as enum ('present', 'late', 'no_checkout', 'suspected_proxy', 'absent');
create type public.command_type         as enum ('ENROLL', 'READ_CARD', 'DELETE_FINGERPRINT', 'EMPTY_DATABASE', 'SYNC_TIME', 'SYNC_ROSTER', 'REBOOT');
create type public.command_status       as enum ('pending', 'sent', 'in_progress', 'done', 'failed', 'expired', 'cancelled');
create type public.alert_type           as enum ('instructor_late', 'suspected_proxy', 'auto_closed', 'early_end', 'device_offline', 'low_attendance');
create type public.experiment_status    as enum ('active', 'completed');

-- ---------- helpers --------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------- people ---------------------------------------------------
create table public.profiles (
  id                    uuid primary key references auth.users (id) on delete cascade,
  role                  public.user_role not null,
  full_name             text not null check (length(trim(full_name)) between 2 and 120),
  email                 text not null unique,
  phone                 text,
  active                boolean not null default true,
  must_change_password  boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index profiles_role_idx on public.profiles (role);
create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();

create table public.students (
  profile_id     uuid primary key references public.profiles (id) on delete cascade,
  reg_number     text not null unique,
  programme      text,
  year_of_study  smallint check (year_of_study between 1 and 8)
);

create table public.instructors (
  profile_id    uuid primary key references public.profiles (id) on delete cascade,
  staff_number  text not null unique,
  department    text
);

-- ---------- places & devices ----------------------------------------
create table public.rooms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  building    text,
  created_at  timestamptz not null default now()
);

create table public.devices (
  id                uuid primary key default gen_random_uuid(),
  name              text not null unique,
  room_id           uuid references public.rooms (id) on delete set null,
  fp_capacity       integer not null default 162 check (fp_capacity between 1 and 3000),
  active            boolean not null default true,
  last_seen_at      timestamptz,
  firmware          text,
  wifi_rssi         integer,
  sd_free_mb        integer,
  stored_templates  integer,
  queue_length      integer,
  uptime_s          bigint,
  roster_version    integer not null default 1,
  created_at        timestamptz not null default now()
);
create index devices_room_idx on public.devices (room_id);

-- Device secrets live in their own table that no browser role can read.
create table public.device_keys (
  device_id    uuid primary key references public.devices (id) on delete cascade,
  key_hash     text not null unique,         -- sha256 hex of the key
  key_prefix   text not null,                -- first chars, shown in admin UI
  created_at   timestamptz not null default now()
);

-- ---------- courses & timetable -------------------------------------
create table public.courses (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique check (code ~ '^[0-9]{1,6}$'),
  name           text not null,
  instructor_id  uuid references public.instructors (profile_id) on delete set null,
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);
create index courses_instructor_idx on public.courses (instructor_id);

create table public.enrollments (
  id          uuid primary key default gen_random_uuid(),
  course_id   uuid not null references public.courses (id) on delete cascade,
  student_id  uuid not null references public.students (profile_id) on delete cascade,
  created_at  timestamptz not null default now(),
  unique (course_id, student_id)
);
create index enrollments_student_idx on public.enrollments (student_id);

create table public.timetable_slots (
  id          uuid primary key default gen_random_uuid(),
  course_id   uuid not null references public.courses (id) on delete cascade,
  weekday     smallint not null check (weekday between 1 and 7),   -- ISO: 1 = Monday
  start_time  time not null,                                       -- Kigali local time
  end_time    time not null,
  room_id     uuid not null references public.rooms (id) on delete restrict,
  valid_from  date,
  valid_to    date,
  created_at  timestamptz not null default now(),
  check (end_time > start_time),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create index timetable_room_day_idx on public.timetable_slots (room_id, weekday);
create index timetable_course_idx on public.timetable_slots (course_id);

-- ---------- settings (one global row + optional per-course overrides) -
create table public.settings (
  id                          uuid primary key default gen_random_uuid(),
  course_id                   uuid unique references public.courses (id) on delete cascade,
  checkin_opens_before_min    integer check (checkin_opens_before_min between 0 and 120),
  on_time_until_min           integer check (on_time_until_min between 0 and 240),
  late_until_min              integer check (late_until_min between 0 and 480),
  instructor_late_alert_min   integer check (instructor_late_alert_min between 0 and 240),
  min_teaching_pct            integer check (min_teaching_pct between 0 and 100),
  checkout_grace_min          integer check (checkout_grace_min between 0 and 240),
  attendance_warning_pct      integer check (attendance_warning_pct between 0 and 100),
  verify_rate_pct             integer check (verify_rate_pct between 0 and 100),
  verify_timeout_s            integer check (verify_timeout_s between 3 and 60),
  rapid_tap_window_s          integer check (rapid_tap_window_s between 0 and 60),
  flagged_verify_sessions     integer check (flagged_verify_sessions between 0 and 50),
  email_proxy_alerts          boolean,
  updated_at                  timestamptz not null default now()
);
-- only one global row (course_id is null)
create unique index settings_one_global on public.settings ((course_id is null)) where course_id is null;
create trigger settings_touch before update on public.settings
  for each row execute function private.touch_updated_at();

insert into public.settings (course_id, checkin_opens_before_min, on_time_until_min, late_until_min,
  instructor_late_alert_min, min_teaching_pct, checkout_grace_min, attendance_warning_pct,
  verify_rate_pct, verify_timeout_s, rapid_tap_window_s, flagged_verify_sessions, email_proxy_alerts)
values (null, 10, 15, 30, 15, 50, 15, 75, 20, 10, 3, 3, true);

-- ---------- credentials ----------------------------------------------
create table public.cards (
  id           uuid primary key default gen_random_uuid(),
  uid          text not null unique check (uid ~ '^[0-9A-F]{8,20}$'),
  profile_id   uuid not null references public.profiles (id) on delete cascade,
  active       boolean not null default true,
  assigned_at  timestamptz not null default now()
);
-- one active card per person
create unique index cards_one_active_per_person on public.cards (profile_id) where active;

create table public.fingerprints (
  id           uuid primary key default gen_random_uuid(),
  device_id    uuid not null references public.devices (id) on delete cascade,
  slot         integer not null check (slot >= 1),
  profile_id   uuid not null references public.profiles (id) on delete cascade,
  enrolled_at  timestamptz not null default now(),
  unique (device_id, slot),
  unique (device_id, profile_id)
);
create index fingerprints_profile_idx on public.fingerprints (profile_id);

-- ---------- sessions & attendance ------------------------------------
create table public.class_sessions (
  id                  uuid primary key default gen_random_uuid(),
  course_id           uuid not null references public.courses (id) on delete cascade,
  timetable_slot_id   uuid references public.timetable_slots (id) on delete set null,
  room_id             uuid references public.rooms (id) on delete set null,
  device_id           uuid references public.devices (id) on delete set null,
  session_date        date not null,                 -- Kigali calendar date
  scheduled_start     timestamptz not null,
  scheduled_end       timestamptz not null,
  opened_at           timestamptz,
  opened_by           uuid references public.profiles (id) on delete set null,
  checkout_from       timestamptz,
  high_security       boolean not null default false,
  closed_at           timestamptz,
  closed_by           public.closed_by_kind,
  closed_by_profile   uuid references public.profiles (id) on delete set null,
  flags               jsonb not null default '{}'::jsonb,
  status              public.session_status not null default 'scheduled',
  created_at          timestamptz not null default now(),
  check (scheduled_end > scheduled_start),
  unique (timetable_slot_id, session_date)
);
create index class_sessions_course_date_idx on public.class_sessions (course_id, session_date);
create index class_sessions_room_status_idx on public.class_sessions (room_id, status);
create index class_sessions_date_idx on public.class_sessions (session_date);

create table public.attendance_records (
  id                        uuid primary key default gen_random_uuid(),
  session_id                uuid not null references public.class_sessions (id) on delete cascade,
  student_id                uuid not null references public.students (profile_id) on delete cascade,
  check_in_at               timestamptz,
  check_in_status           public.check_in_status,
  check_in_method           public.scan_method,
  check_in_verification     public.verification_status,
  check_out_at              timestamptz,
  check_out_method          public.scan_method,
  check_out_verification    public.verification_status,
  suspected_proxy           boolean not null default false,
  proxy_review              public.proxy_review_status,
  proxy_review_note         text,
  proxy_reviewed_by         uuid references public.profiles (id) on delete set null,
  proxy_reviewed_at         timestamptz,
  final_status              public.final_status,
  override_status           public.final_status,
  override_reason           text,
  overridden_by             uuid references public.profiles (id) on delete set null,
  overridden_at             timestamptz,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  unique (session_id, student_id),
  check (override_status is null or (override_reason is not null and length(trim(override_reason)) > 0))
);
create index attendance_student_idx on public.attendance_records (student_id);
create index attendance_proxy_idx on public.attendance_records (suspected_proxy) where suspected_proxy;
create trigger attendance_touch before update on public.attendance_records
  for each row execute function private.touch_updated_at();

-- ---------- verification ---------------------------------------------
create table public.pending_verifications (
  id                    uuid primary key default gen_random_uuid(),
  token                 text not null unique,
  device_id             uuid not null references public.devices (id) on delete cascade,
  session_id            uuid not null references public.class_sessions (id) on delete cascade,
  card_uid              text not null,
  expected_profile_id   uuid not null references public.profiles (id) on delete cascade,
  scan_kind             text not null check (scan_kind in ('check_in', 'check_out')),
  reasons               text[] not null default '{}',
  scan_event_id         uuid,
  created_at            timestamptz not null default now(),
  expires_at            timestamptz not null,
  resolved              boolean not null default false,
  resolved_at           timestamptz,
  outcome               public.verification_status
);
create index pending_verifications_open_idx on public.pending_verifications (expires_at) where not resolved;

create table public.card_flags (
  id                  uuid primary key default gen_random_uuid(),
  card_uid            text not null,
  profile_id          uuid references public.profiles (id) on delete cascade,
  reason              text not null,
  remaining_sessions  integer not null check (remaining_sessions >= 0),
  source_record_id    uuid references public.attendance_records (id) on delete set null,
  created_at          timestamptz not null default now()
);
create index card_flags_uid_idx on public.card_flags (card_uid) where remaining_sessions > 0;

-- ---------- experiments (section 10) --------------------------------
create table public.experiment_runs (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  session_id        uuid references public.class_sessions (id) on delete set null,
  verify_rate_pct   integer not null check (verify_rate_pct between 0 and 100),
  status            public.experiment_status not null default 'active',
  notes             text,
  started_at        timestamptz not null default now(),
  ended_at          timestamptz,
  created_by        uuid references public.profiles (id) on delete set null
);
-- only one active run at a time
create unique index experiment_one_active on public.experiment_runs ((status)) where status = 'active';

-- ---------- raw scan log --------------------------------------------
create table public.scan_events (
  id                  uuid primary key default gen_random_uuid(),
  event_id            uuid not null unique,      -- generated on the device; makes retries idempotent
  device_id           uuid references public.devices (id) on delete set null,
  kind                text not null default 'scan' check (kind in ('scan', 'verify', 'instructor_action')),
  credential_type     text check (credential_type in ('card', 'fingerprint')),
  credential_value    text,
  profile_id          uuid references public.profiles (id) on delete set null,
  session_id          uuid references public.class_sessions (id) on delete set null,
  device_time         timestamptz,
  received_at         timestamptz not null default now(),
  result              text not null,
  reason              text,
  verify_reasons      text[],
  duration_ms         integer,
  offline             boolean not null default false,
  experiment_run_id   uuid references public.experiment_runs (id) on delete set null,
  details             jsonb not null default '{}'::jsonb
);
create index scan_events_device_time_idx on public.scan_events (device_id, received_at desc);
create index scan_events_session_idx on public.scan_events (session_id);
create index scan_events_experiment_idx on public.scan_events (experiment_run_id) where experiment_run_id is not null;

create table public.experiment_attempts (
  id                 uuid primary key default gen_random_uuid(),
  run_id             uuid not null references public.experiment_runs (id) on delete cascade,
  card_uid           text not null,
  card_owner_id      uuid references public.profiles (id) on delete set null,
  actual_person_id   uuid references public.profiles (id) on delete set null,
  is_shared          boolean not null,              -- true = someone tapped another person's card
  scan_event_id      uuid references public.scan_events (id) on delete set null,
  detected           boolean,                       -- filled once the scan is resolved
  verification       public.verification_status,
  duration_ms        integer,
  method             text check (method in ('card', 'card_fingerprint', 'fingerprint')),
  note               text,
  attempted_at       timestamptz not null default now()
);
create index experiment_attempts_run_idx on public.experiment_attempts (run_id);

-- ---------- device commands ------------------------------------------
create table public.device_commands (
  id                 uuid primary key default gen_random_uuid(),
  device_id          uuid not null references public.devices (id) on delete cascade,
  type               public.command_type not null,
  payload            jsonb not null default '{}'::jsonb,
  status             public.command_status not null default 'pending',
  target_profile_id  uuid references public.profiles (id) on delete set null,
  created_by         uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  sent_at            timestamptz,
  completed_at       timestamptz,
  result             jsonb,
  error              text
);
create index device_commands_pending_idx on public.device_commands (device_id, created_at) where status in ('pending', 'sent', 'in_progress');

-- ---------- alerts ---------------------------------------------------
create table public.alerts (
  id                  uuid primary key default gen_random_uuid(),
  type                public.alert_type not null,
  session_id          uuid references public.class_sessions (id) on delete cascade,
  course_id           uuid references public.courses (id) on delete cascade,
  subject_profile_id  uuid references public.profiles (id) on delete set null,   -- who the alert is about
  recipient_id        uuid references public.profiles (id) on delete cascade,    -- null = all admins
  message             text not null,
  read_at             timestamptz,
  created_at          timestamptz not null default now()
);
create index alerts_recipient_idx on public.alerts (recipient_id, created_at desc);
create index alerts_unread_idx on public.alerts (created_at desc) where read_at is null;

-- ---------- audit ----------------------------------------------------
create table public.audit_log (
  id         bigint generated always as identity primary key,
  actor_id   uuid references public.profiles (id) on delete set null,
  action     text not null,
  entity     text not null,
  entity_id  text,
  before     jsonb,
  after      jsonb,
  at         timestamptz not null default now()
);
create index audit_log_at_idx on public.audit_log (at desc);
create index audit_log_entity_idx on public.audit_log (entity, entity_id);

-- ---------- outgoing email queue ------------------------------------
create table public.email_outbox (
  id          uuid primary key default gen_random_uuid(),
  to_email    text not null,
  subject     text not null,
  html        text not null,
  text_body   text not null,
  status      text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts    integer not null default 0,
  last_error  text,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
create index email_outbox_pending_idx on public.email_outbox (created_at) where status = 'pending';

-- ---------- new auth user → profile ---------------------------------
-- Accounts are only ever created by an admin (server side, service role),
-- which passes role + full_name in user metadata. No public sign-up.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
begin
  v_role := coalesce((new.raw_app_meta_data ->> 'role'), 'student')::public.user_role;
  insert into public.profiles (id, role, full_name, email, must_change_password)
  values (
    new.id,
    v_role,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(new.email, '@', 1)),
    lower(new.email),
    coalesce((new.raw_app_meta_data ->> 'must_change_password')::boolean, true)
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();
