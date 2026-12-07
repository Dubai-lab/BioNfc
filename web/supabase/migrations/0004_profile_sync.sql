-- =====================================================================
-- 0004_profile_sync.sql
-- GoTrue inserts a new auth user first and writes app_metadata afterwards,
-- so the insert trigger alone can miss the role. Keep the profile in sync
-- whenever the server (service role) sets role / must_change_password.
-- Users cannot change their own app_metadata, so this cannot be abused.
-- =====================================================================

create or replace function private.sync_profile_from_auth()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles p
  set role = coalesce((new.raw_app_meta_data ->> 'role')::public.user_role, p.role),
      must_change_password = coalesce((new.raw_app_meta_data ->> 'must_change_password')::boolean, p.must_change_password),
      full_name = coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), p.full_name),
      email = lower(new.email)
  where p.id = new.id;
  return new;
end $$;

create trigger on_auth_user_updated
  after update of raw_app_meta_data, raw_user_meta_data, email on auth.users
  for each row
  when (old.raw_app_meta_data is distinct from new.raw_app_meta_data
        or old.raw_user_meta_data is distinct from new.raw_user_meta_data
        or old.email is distinct from new.email)
  execute function private.sync_profile_from_auth();

-- The role guard must let this sync through (it runs without auth.uid()).
-- private.protect_profile_role already allows auth.uid() is null.

-- Fix rows created before this migration.
update public.profiles p
set role = coalesce((u.raw_app_meta_data ->> 'role')::public.user_role, p.role),
    must_change_password = coalesce((u.raw_app_meta_data ->> 'must_change_password')::boolean, p.must_change_password)
from auth.users u
where u.id = p.id;
