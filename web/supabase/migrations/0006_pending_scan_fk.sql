-- Link a pending verification to the scan that triggered it (used to carry the
-- experiment_run_id to the verification result).
alter table public.pending_verifications
  add constraint pending_verifications_scan_event_fk
  foreign key (scan_event_id) references public.scan_events (id) on delete set null;
create index pending_verifications_scan_event_idx on public.pending_verifications (scan_event_id);
notify pgrst, 'reload schema';
