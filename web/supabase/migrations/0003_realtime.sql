-- =====================================================================
-- 0003_realtime.sql
-- Realtime: live session page, enrollment status, alerts, device status.
-- RLS still applies to realtime events.
-- =====================================================================

alter publication supabase_realtime add table
  public.attendance_records,
  public.class_sessions,
  public.alerts,
  public.device_commands,
  public.scan_events,
  public.devices;

-- Full row data on UPDATE so clients can merge changes.
alter table public.attendance_records replica identity full;
alter table public.class_sessions     replica identity full;
alter table public.device_commands    replica identity full;
