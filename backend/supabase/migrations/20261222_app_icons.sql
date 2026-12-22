-- Real app icons for the analytics screens (2026-12-22). Safe to run twice.
-- The device uploads a small PNG for each app it reports usage for, so the
-- dashboard (and the Windows analytics) can show the real icon instead of a
-- coloured letter. Icons are cosmetic: no content, just a picture per app.
--
-- Keyed by (device_id, app_key) exactly like usage_daily, so the same RLS
-- pattern applies: the owner reads their devices' icons, an approved linked
-- controller reads them too, and writes happen only through command-engine
-- (service role).
create table if not exists public.app_icons (
  device_id uuid not null references public.devices (id) on delete cascade,
  app_key text not null,          -- Android package / Windows app id
  png text not null,              -- base64 PNG (no data: prefix), small (~96px)
  updated_at timestamptz not null default now(),
  primary key (device_id, app_key)
);
alter table public.app_icons enable row level security;
drop policy if exists app_icons_read on public.app_icons;
create policy app_icons_read on public.app_icons
  for select using (
    exists (select 1 from public.devices d
            where d.id = app_icons.device_id and d.owner_id = auth.uid())
    or public.has_approved_link(device_id)
  );
-- Writes happen only through command-engine (service role).
