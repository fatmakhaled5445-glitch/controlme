-- "Start this device's usage from zero". The device keeps its own history, so
-- it must hear about it: command-engine hands `since` over with the rules and
-- stores nothing from the device until it answers with the same number.
create table if not exists public.usage_resets (
  device_id uuid primary key references public.devices (id) on delete cascade,
  since bigint not null default (extract(epoch from now()) * 1000)::bigint
);
alter table public.usage_resets enable row level security; -- no policies: server only
revoke all on public.usage_resets from anon, authenticated;
