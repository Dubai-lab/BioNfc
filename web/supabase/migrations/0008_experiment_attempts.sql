-- =====================================================================
-- 0008_experiment_attempts.sql
-- One experiment attempt per scan: lets the results sync run more than
-- once (or twice at the same time) without creating duplicates.
-- =====================================================================
alter table public.experiment_attempts
  add constraint experiment_attempts_scan_event_key unique (scan_event_id);
notify pgrst, 'reload schema';
