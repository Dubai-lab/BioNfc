-- Admin pages: tell devices their roster changed (they re-download GET /config).
-- p_device null = every device (cards, people and enrollments appear on every roster).
create or replace function public.bump_roster(p_device uuid default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.devices set roster_version = roster_version + 1
  where p_device is null or id = p_device;
$$;
revoke all on function public.bump_roster(uuid) from public, anon, authenticated;
grant execute on function public.bump_roster(uuid) to service_role;
notify pgrst, 'reload schema';
