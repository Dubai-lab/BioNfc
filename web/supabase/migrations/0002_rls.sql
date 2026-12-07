-- =====================================================================
-- 0002_rls.sql — Row Level Security on EVERY table
--   admin       → full access
--   instructor  → only their courses / sessions / enrolled students
--   student     → only their own records
--   anon        → nothing (the landing page reads no data)
-- The device API and seed scripts run on the server with the secret key
-- (service role), which bypasses RLS and checks the device key itself.
-- =====================================================================

-- ---------- helper functions (security definer, avoid policy recursion)
grant usage on schema private to authenticated;

create or replace function private.my_role()
returns public.user_role language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid() and active
$$;

create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active)
$$;

create or replace function private.teaches_course(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.courses c where c.id = p_course and c.instructor_id = auth.uid())
$$;

create or replace function private.teaches_session(p_session uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.class_sessions s join public.courses c on c.id = s.course_id
    where s.id = p_session and c.instructor_id = auth.uid())
$$;

create or replace function private.teaches_student(p_student uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.enrollments e join public.courses c on c.id = e.course_id
    where e.student_id = p_student and c.instructor_id = auth.uid())
$$;

create or replace function private.enrolled_in(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.enrollments e where e.course_id = p_course and e.student_id = auth.uid())
$$;

grant execute on all functions in schema private to authenticated;

-- ---------- enable RLS everywhere -------------------------------------
alter table public.profiles               enable row level security;
alter table public.students               enable row level security;
alter table public.instructors            enable row level security;
alter table public.rooms                  enable row level security;
alter table public.devices                enable row level security;
alter table public.device_keys            enable row level security;
alter table public.courses                enable row level security;
alter table public.enrollments            enable row level security;
alter table public.timetable_slots        enable row level security;
alter table public.settings               enable row level security;
alter table public.cards                  enable row level security;
alter table public.fingerprints           enable row level security;
alter table public.class_sessions         enable row level security;
alter table public.attendance_records     enable row level security;
alter table public.pending_verifications  enable row level security;
alter table public.card_flags             enable row level security;
alter table public.experiment_runs        enable row level security;
alter table public.experiment_attempts    enable row level security;
alter table public.scan_events            enable row level security;
alter table public.device_commands        enable row level security;
alter table public.alerts                 enable row level security;
alter table public.audit_log              enable row level security;
alter table public.email_outbox           enable row level security;

-- ---------- admin: full access on every browser-visible table -----------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','students','instructors','rooms','devices','courses','enrollments',
    'timetable_slots','settings','cards','fingerprints','class_sessions','attendance_records',
    'card_flags','experiment_runs','experiment_attempts','scan_events','device_commands','alerts'
  ] loop
    execute format('create policy "admin select" on public.%I for select to authenticated using (private.is_admin())', t);
    execute format('create policy "admin insert" on public.%I for insert to authenticated with check (private.is_admin())', t);
    execute format('create policy "admin update" on public.%I for update to authenticated using (private.is_admin()) with check (private.is_admin())', t);
    execute format('create policy "admin delete" on public.%I for delete to authenticated using (private.is_admin())', t);
  end loop;
end $$;

-- Read-only for admins (written by the server / triggers only)
create policy "admin select" on public.pending_verifications for select to authenticated using (private.is_admin());
create policy "admin select" on public.audit_log             for select to authenticated using (private.is_admin());
create policy "admin select" on public.email_outbox          for select to authenticated using (private.is_admin());
-- public.device_keys: intentionally NO policies. Only the server (service role)
-- may read key hashes; the admin UI shows the prefix via a server action.

-- ---------- profiles ---------------------------------------------------
create policy "own profile" on public.profiles
  for select to authenticated using (id = auth.uid());
create policy "instructor sees own students" on public.profiles
  for select to authenticated using (private.teaches_student(id));
create policy "everyone sees instructor names" on public.profiles
  for select to authenticated using (role = 'instructor');
-- Profile changes (incl. must_change_password) go through server actions.

-- ---------- students / instructors -------------------------------------
create policy "own student row" on public.students
  for select to authenticated using (profile_id = auth.uid());
create policy "instructor sees own students" on public.students
  for select to authenticated using (private.teaches_student(profile_id));

create policy "authenticated read instructors" on public.instructors
  for select to authenticated using (true);  -- staff list is not sensitive

-- ---------- catalogue tables (read for any signed-in user) -------------
create policy "authenticated read" on public.rooms           for select to authenticated using (true);
create policy "authenticated read" on public.courses         for select to authenticated using (true);
create policy "authenticated read" on public.timetable_slots for select to authenticated using (true);
create policy "authenticated read" on public.settings        for select to authenticated using (true);

-- ---------- devices ----------------------------------------------------
create policy "instructor read devices" on public.devices
  for select to authenticated using (private.my_role() = 'instructor');

-- ---------- enrollments ------------------------------------------------
create policy "own enrollments" on public.enrollments
  for select to authenticated using (student_id = auth.uid());
create policy "instructor course enrollments" on public.enrollments
  for select to authenticated using (private.teaches_course(course_id));

-- ---------- credentials -------------------------------------------------
create policy "own cards" on public.cards
  for select to authenticated using (profile_id = auth.uid());
create policy "own fingerprints" on public.fingerprints
  for select to authenticated using (profile_id = auth.uid());

-- ---------- sessions ---------------------------------------------------
create policy "instructor sessions read" on public.class_sessions
  for select to authenticated using (private.teaches_course(course_id));
create policy "instructor sessions update" on public.class_sessions
  for update to authenticated using (private.teaches_course(course_id)) with check (private.teaches_course(course_id));
create policy "student sessions read" on public.class_sessions
  for select to authenticated using (private.enrolled_in(course_id));

-- ---------- attendance -------------------------------------------------
create policy "own attendance" on public.attendance_records
  for select to authenticated using (student_id = auth.uid());
create policy "instructor attendance read" on public.attendance_records
  for select to authenticated using (private.teaches_session(session_id));
create policy "instructor attendance update" on public.attendance_records
  for update to authenticated using (private.teaches_session(session_id)) with check (private.teaches_session(session_id));
create policy "instructor attendance insert" on public.attendance_records
  for insert to authenticated with check (private.teaches_session(session_id));

-- ---------- scan log (instructors see scans of their sessions) ----------
create policy "instructor scans read" on public.scan_events
  for select to authenticated using (session_id is not null and private.teaches_session(session_id));

-- ---------- alerts -----------------------------------------------------
create policy "recipient reads alerts" on public.alerts
  for select to authenticated using (recipient_id = auth.uid());
create policy "recipient marks read" on public.alerts
  for update to authenticated using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());

-- ---------- column guard: users can never change their own role ---------
create or replace function private.protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role and auth.uid() is not null and not private.is_admin() then
    raise exception 'Only an admin can change a role';
  end if;
  return new;
end $$;
create trigger profiles_protect_role before update on public.profiles
  for each row execute function private.protect_profile_role();
