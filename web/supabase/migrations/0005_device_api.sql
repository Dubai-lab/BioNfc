-- =====================================================================
-- 0005_device_api.sql — columns the device API needs
-- =====================================================================

-- A verified check-in is recorded at the TAP time with the status decided then.
alter table public.pending_verifications
  add column scan_at timestamptz,
  add column check_in_status public.check_in_status;
update public.pending_verifications set scan_at = created_at where scan_at is null;
alter table public.pending_verifications alter column scan_at set not null;

-- Alerts raised by the rules engine carry a key so the same alert is never stored twice.
alter table public.alerts add column dedupe_key text;
create index alerts_dedupe_idx on public.alerts (dedupe_key) where dedupe_key is not null;

-- Fast lookup of a device's recent card taps (rapid-tap rule).
create index scan_events_device_card_recent_idx
  on public.scan_events (device_id, received_at desc)
  where credential_type = 'card';
