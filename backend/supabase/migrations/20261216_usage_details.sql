-- Extra daily usage details (2026-12-16). Safe to run twice.
-- Numbers only: counts and seconds. No content, no messages, no files.
create table if not exists public.usage_day_stats (
  device_id uuid not null references public.devices (id) on delete cascade,
  day date not null,
  unlocks integer not null default 0,        -- times the phone was unlocked
  screen_ons integer not null default 0,     -- times the screen turned on
  first_use timestamptz,                     -- first app use of the day
  last_use timestamptz,                      -- last app use so far
  hourly jsonb,                              -- 24 numbers: seconds of use per hour
  opens jsonb,                               -- { package: times opened }
  blocked jsonb,                             -- { package: blocked attempts }
  updated_at timestamptz not null default now(),
  primary key (device_id, day)
);
alter table public.usage_day_stats enable row level security;
drop policy if exists usage_day_stats_read on public.usage_day_stats;
create policy usage_day_stats_read on public.usage_day_stats
  for select using (
    exists (select 1 from public.devices d
            where d.id = usage_day_stats.device_id and d.owner_id = auth.uid())
    or public.has_approved_link(device_id)
  );
-- Writes only through command-engine (service role).
