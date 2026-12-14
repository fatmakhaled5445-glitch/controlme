-- Usage dashboard + daily limits + modes (2026-12-15)
-- Paste this whole file into Supabase > SQL Editor > Run. Safe to run twice.

-- 1) Per-day, per-app screen time uploaded by the device itself.
create table if not exists public.usage_daily (
  device_id uuid not null references public.devices (id) on delete cascade,
  day date not null,
  app_key text not null,          -- Android package / Windows app id
  app_label text,
  seconds integer not null check (seconds >= 0 and seconds <= 86400),
  updated_at timestamptz not null default now(),
  primary key (device_id, day, app_key)
);
create index if not exists usage_daily_device_day_idx
  on public.usage_daily (device_id, day desc);
alter table public.usage_daily enable row level security;
drop policy if exists usage_daily_read on public.usage_daily;
create policy usage_daily_read on public.usage_daily
  for select using (
    exists (select 1 from public.devices d
            where d.id = usage_daily.device_id and d.owner_id = auth.uid())
    or public.has_approved_link(device_id)
  );
-- Writes happen only through command-engine (service role).

-- 2) Daily time limit per app (minutes). The managed device reads these
--    (via command-engine) and shows the remaining time to its user.
create table if not exists public.usage_limits (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  app_key text not null,
  app_label text,
  daily_minutes integer not null check (daily_minutes between 1 and 1440),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (device_id, app_key)
);
alter table public.usage_limits enable row level security;
drop policy if exists usage_limits_owner on public.usage_limits;
create policy usage_limits_owner on public.usage_limits
  for all using (
    exists (select 1 from public.devices d
            where d.id = usage_limits.device_id and d.owner_id = auth.uid())
  ) with check (
    exists (select 1 from public.devices d
            where d.id = usage_limits.device_id and d.owner_id = auth.uid())
  );
drop policy if exists usage_limits_linked_read on public.usage_limits;
create policy usage_limits_linked_read on public.usage_limits
  for select using (public.has_approved_link(device_id));

-- 3) Ready-made modes (school / sleep / study) are groups of scheduled
--    block rules. `mode` tags the rules so a mode can be switched off
--    with one tap.
alter table public.app_rules add column if not exists mode text;
create index if not exists app_rules_mode_idx on public.app_rules (device_id, mode);
