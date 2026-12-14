-- Screen-share latest-frame store (2026-12-14).
-- One row per device: the most recent JPEG frame uploaded by the
-- device during a consented screen-share session. Frames are deleted
-- when consent is revoked. Service-role only (no RLS policies):
-- the owner reads frames through command-engine, never directly.
create table if not exists public.screen_frames (
  device_id uuid primary key references public.devices (id) on delete cascade,
  jpeg_base64 text not null,
  updated_at timestamptz not null default now()
);
alter table public.screen_frames enable row level security;
