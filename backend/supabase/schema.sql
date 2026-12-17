-- ControlMe — PostgreSQL schema for Supabase
-- Apply with: supabase db push  (or run in the Supabase SQL editor).
-- Safe to run more than once. Run the files in migrations/ after it.
-- Requires: pgcrypto extension, Supabase Auth (auth.uid()).

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
do $$ begin
  create type device_platform as enum ('android', 'windows');
exception when duplicate_object then null; end $$;

do $$ begin
  create type device_role as enum ('owner', 'controller', 'managed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type link_status as enum ('pending', 'approved', 'revoked');
exception when duplicate_object then null; end $$;

do $$ begin
  create type command_status as enum
    ('pending', 'delivered', 'executing', 'success', 'failed', 'expired');
exception when duplicate_object then null; end $$;

do $$ begin
  create type rule_action as enum ('lock', 'unlock', 'block', 'allow');
exception when duplicate_object then null; end $$;

do $$ begin
  create type screen_session_status as enum
    ('requested', 'active', 'ended', 'denied');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Shared updated_at trigger
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Expire stale pending/delivered/executing commands past their expires_at.
-- Run on a schedule (pg_cron) e.g. every minute:
--   select cron.schedule('expire-commands', '* * * * *',
--     $$select public.expire_stale_commands()$$);
create or replace function public.expire_stale_commands()
returns integer language plpgsql security definer as $$
declare
  n integer;
begin
  update public.commands
     set status = 'expired',
         updated_at = now()
   where status in ('pending', 'delivered', 'executing')
     and expires_at is not null
     and expires_at < now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles — one row per Supabase Auth user
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- devices — a physical device enrolled in ControlMe
-- ---------------------------------------------------------------------------
create table if not exists public.devices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  platform device_platform not null,
  name text not null,
  model text,
  os_version text,
  -- 'online' | 'offline' — maintained by the agent heartbeat; informational only
  status text not null default 'offline' check (status in ('online', 'offline')),
  last_seen_at timestamptz,
  agent_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Per-device authentication tokens (Option B). The managed device holds
-- one token (cm_live_...); only its SHA-256 hash is stored here. The
-- Dashboard (owner JWT) manages rows; command-engine reads them with the
-- service role. No anon access: RLS is owner-only via is_device_owner.
create table if not exists public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  token_hash text not null unique,
  label text,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz
);
create index if not exists device_tokens_device_idx
  on public.device_tokens (device_id);
alter table public.device_tokens enable row level security;
-- (its policy is created in the RLS section below, after the
--  is_device_owner() helper exists — creating it here failed on a
--  fresh database: "function public.is_device_owner(uuid) does not exist")

-- FCM registration token (Android wake-up pushes). Written by the agent
-- itself once device auth lands; read only by command-engine (service
-- role) to target wake-up pushes. Null until the device registers one.
alter table public.devices add column if not exists fcm_token text;
create index if not exists devices_owner_id_idx on public.devices (owner_id);
create index if not exists devices_platform_idx on public.devices (platform);
drop trigger if exists devices_updated_at on public.devices;
create trigger devices_updated_at
  before update on public.devices
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- device_links — who may control a device, and with what permissions
-- role: 'owner' | 'controller' | 'managed'
-- status: 'pending' (pairing requested) | 'approved' | 'revoked'
-- permissions: jsonb array of command types, e.g. ["LOCK_APP","GET_USAGE"]
-- pairing_code: short-lived code shown as QR / typed code; cleared on approve
-- ---------------------------------------------------------------------------
create table if not exists public.device_links (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role device_role not null default 'controller',
  status link_status not null default 'pending',
  permissions jsonb not null default '[]'::jsonb,
  pairing_code text,
  expires_at timestamptz,
  approved_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (device_id, user_id, role)
);
create index if not exists device_links_device_id_idx on public.device_links (device_id);
create index if not exists device_links_user_id_idx on public.device_links (user_id);
create index if not exists device_links_pairing_code_idx on public.device_links (pairing_code)
  where pairing_code is not null;
drop trigger if exists device_links_updated_at on public.device_links;
create trigger device_links_updated_at
  before update on public.device_links
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- commands — the central command queue / audit trail
-- status: pending -> delivered -> executing -> success | failed, or expired
-- ---------------------------------------------------------------------------
create table if not exists public.commands (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  issued_by uuid not null references auth.users (id) on delete cascade,
  type text not null, -- LOCK_APP, UNLOCK_APP, BLOCK_APP, ALLOW_APP,
                      -- TEMP_LOCK, LOCK_DEVICE, UNLOCK_DEVICE,
                      -- GET_INSTALLED_APPS, GET_USAGE,
                      -- START_SCREEN_SHARE, STOP_SCREEN_SHARE, PING
  payload jsonb not null default '{}'::jsonb,
  status command_status not null default 'pending',
  attempts integer not null default 0,
  result jsonb, -- agent-reported outcome, e.g. {"ok": true, "apps": [...]}
  error text,
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  executed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists commands_device_id_idx on public.commands (device_id);
create index if not exists commands_device_status_idx
  on public.commands (device_id, status);
create index if not exists commands_issued_by_idx on public.commands (issued_by);
create index if not exists commands_pending_idx on public.commands (device_id, created_at)
  where status = 'pending';
drop trigger if exists commands_updated_at on public.commands;
create trigger commands_updated_at
  before update on public.commands
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- app_rules — persistent per-device app policy (lock / block / allow)
-- package_name: Android package (com.example.app)
-- app_id: Windows identifier (executable name or path, e.g. "notepad.exe")
-- schedule: optional jsonb, e.g.
--   {"type":"daily","start":"22:00","end":"07:00","days":[1,2,3,4,5]}
--   days uses ISO numbering (Mon=1 .. Sun=7) and names the day the
--   window STARTS, so an overnight Mon 22:00-07:00 window covers
--   Tue 06:00. Omit days for every day.
-- ---------------------------------------------------------------------------
create table if not exists public.app_rules (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  package_name text, -- Android
  app_id text,       -- Windows
  app_label text,
  action rule_action not null,
  schedule jsonb, -- null = always active
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((package_name is not null) or (app_id is not null))
);
create index if not exists app_rules_device_id_idx on public.app_rules (device_id);
create index if not exists app_rules_device_app_idx
  on public.app_rules (device_id, package_name, app_id);
drop trigger if exists app_rules_updated_at on public.app_rules;
create trigger app_rules_updated_at
  before update on public.app_rules
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- schedules — named time windows that rules / commands can reference
-- ---------------------------------------------------------------------------
create table if not exists public.schedules (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  name text not null,
  -- e.g. {"type":"daily","start":"22:00","end":"07:00","days":[1,2,3,4,5],
  --       "timezone":"Africa/Cairo"}
  definition jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists schedules_device_id_idx on public.schedules (device_id);
drop trigger if exists schedules_updated_at on public.schedules;
create trigger schedules_updated_at
  before update on public.schedules
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- usage_events — app usage reported by the agent (aggregated, not keystrokes)
-- ---------------------------------------------------------------------------
create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  package_name text, -- Android
  app_id text,       -- Windows
  app_label text,
  started_at timestamptz not null,
  ended_at timestamptz,
  duration_seconds integer,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_device_id_idx
  on public.usage_events (device_id, started_at desc);

-- ---------------------------------------------------------------------------
-- screen_sessions — consent-gated screen-share / remote-input sessions
-- No screen content is ever stored. consent_granted_at must be set by the
-- managed device itself (on-device prompt), never by the controller.
-- ---------------------------------------------------------------------------
create table if not exists public.screen_sessions (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices (id) on delete cascade,
  requested_by uuid not null references auth.users (id) on delete cascade,
  status screen_session_status not null default 'requested',
  remote_input boolean not null default false,
  consent_required boolean not null default true,
  consent_granted_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists screen_sessions_device_id_idx
  on public.screen_sessions (device_id, created_at desc);
drop trigger if exists screen_sessions_updated_at on public.screen_sessions;
create trigger screen_sessions_updated_at
  before update on public.screen_sessions
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- activity_logs — append-only audit trail (who did what, to which device)
-- ---------------------------------------------------------------------------
create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  device_id uuid references public.devices (id) on delete set null,
  command_id uuid references public.commands (id) on delete set null,
  action text not null, -- e.g. "command.issued", "command.success",
                        -- "device.linked", "link.revoked", "screen.consent"
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists activity_logs_device_id_idx
  on public.activity_logs (device_id, created_at desc);
create index if not exists activity_logs_user_id_idx
  on public.activity_logs (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- Enable RLS on every table and grant access only through policies below.
-- The Edge Function uses the service-role key and enforces permissions
-- itself; these policies protect direct (client-side) access.
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.devices enable row level security;
alter table public.device_links enable row level security;
alter table public.commands enable row level security;
alter table public.app_rules enable row level security;
alter table public.schedules enable row level security;
alter table public.usage_events enable row level security;
alter table public.screen_sessions enable row level security;
alter table public.activity_logs enable row level security;

-- Helper: is the caller the owner of the device, or an approved link holder?
create or replace function public.can_access_device(p_device_id uuid)
returns boolean language sql stable security definer as $$
  select exists (
    select 1 from public.devices d
    where d.id = p_device_id and d.owner_id = auth.uid()
  ) or exists (
    select 1 from public.device_links l
    where l.device_id = p_device_id
      and l.user_id = auth.uid()
      and l.status = 'approved'
  );
$$;

-- Helpers (added 2026-12-08): SECURITY DEFINER lookups used by the devices /
-- device_links policies. The policies must NOT reference each other's tables
-- directly — that caused "infinite recursion detected in policy for relation
-- devices" (HTTP 500) on every read of public.devices. These definer
-- functions bypass RLS for the lookup and break the cycle.
create or replace function public.is_device_owner(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.devices d where d.id = p_device_id and d.owner_id = auth.uid());
$$;

create or replace function public.has_approved_link(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.device_links l where l.device_id = p_device_id and l.user_id = auth.uid() and l.status = 'approved');
$$;

-- device_tokens: owner-only (command-engine reads them with the service role)
drop policy if exists device_tokens_owner on public.device_tokens;
create policy device_tokens_owner on public.device_tokens
  for all using (public.is_device_owner(device_id))
  with check (public.is_device_owner(device_id));

-- profiles: a user sees/updates only their own row
drop policy if exists profiles_self on public.profiles;
create policy profiles_self on public.profiles
  for all using (id = auth.uid()) with check (id = auth.uid());

-- devices: owner sees all their devices; approved link holders can read them
drop policy if exists devices_owner on public.devices;
create policy devices_owner on public.devices
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists devices_linked_read on public.devices;
create policy devices_linked_read on public.devices
  for select using (public.has_approved_link(id));

-- device_links: owner of the device manages links; a user can read their own links
drop policy if exists device_links_owner on public.device_links;
create policy device_links_owner on public.device_links
  for all using (public.is_device_owner(device_id))
  with check (public.is_device_owner(device_id));

drop policy if exists device_links_self_read on public.device_links;
create policy device_links_self_read on public.device_links
  for select using (user_id = auth.uid());

-- commands: only users who can access the device can read its commands.
-- Commands are created via the command-engine Edge Function (service role),
-- so no client-side INSERT policy is granted here.
drop policy if exists commands_read on public.commands;
create policy commands_read on public.commands
  for select using (public.can_access_device(device_id));

-- commands ack: the agent PATCHes status transitions directly, so without
-- an UPDATE policy every ack is silently filtered by RLS (PostgREST still
-- returns success for a zero-row PATCH) and the command stays pending and
-- re-executes on every poll. Owner-only on purpose: an approved link
-- holder must not be able to forge a device ack. Under a per-device-token
-- design the ack goes through the command-engine (service role), which
-- bypasses RLS, so this policy is only needed for owner sign-in.
drop policy if exists commands_owner_update on public.commands;
create policy commands_owner_update on public.commands
  for update using (public.is_device_owner(device_id))
  with check (public.is_device_owner(device_id));

-- app_rules: owner manages; approved controllers can read
drop policy if exists app_rules_owner on public.app_rules;
create policy app_rules_owner on public.app_rules
  for all using (
    exists (select 1 from public.devices d
            where d.id = app_rules.device_id and d.owner_id = auth.uid())
  );

drop policy if exists app_rules_linked_read on public.app_rules;
create policy app_rules_linked_read on public.app_rules
  for select using (public.can_access_device(device_id));

-- schedules: same pattern as app_rules
drop policy if exists schedules_owner on public.schedules;
create policy schedules_owner on public.schedules
  for all using (
    exists (select 1 from public.devices d
            where d.id = schedules.device_id and d.owner_id = auth.uid())
  );

drop policy if exists schedules_linked_read on public.schedules;
create policy schedules_linked_read on public.schedules
  for select using (public.can_access_device(device_id));

-- usage_events: owner reads; agents insert via service-role Edge Function only
drop policy if exists usage_events_read on public.usage_events;
create policy usage_events_read on public.usage_events
  for select using (public.can_access_device(device_id));

-- screen_sessions: participants (device owner / requester / approved link) read
drop policy if exists screen_sessions_read on public.screen_sessions;
create policy screen_sessions_read on public.screen_sessions
  for select using (
    requested_by = auth.uid()
    or public.can_access_device(device_id)
  );

-- activity_logs: read-only for users who can access the device (or own the log)
drop policy if exists activity_logs_read on public.activity_logs;
create policy activity_logs_read on public.activity_logs
  for select using (
    user_id = auth.uid()
    or (device_id is not null and public.can_access_device(device_id))
  );

-- ---------------------------------------------------------------------------
-- Pairing codes (2026-12-14): 6-digit code + on-device approval linking.
-- Service-role only via command-engine; RLS on with no policies.
-- ---------------------------------------------------------------------------
create table if not exists public.pairing_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null,
  pair_secret_hash text not null,
  platform text not null check (platform in ('android', 'windows')),
  device_info jsonb not null default '{}'::jsonb,
  status text not null default 'waiting'
    check (status in ('waiting', 'claimed', 'approved', 'rejected', 'expired')),
  claimed_by uuid references auth.users (id) on delete cascade,
  device_name text,
  device_id uuid references public.devices (id) on delete set null,
  token_delivered_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create unique index if not exists pairing_codes_active_code_idx
  on public.pairing_codes (code_hash)
  where status in ('waiting', 'claimed');
create index if not exists pairing_codes_expires_idx
  on public.pairing_codes (expires_at);
create table if not exists public.pair_claim_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  success boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists pair_claim_attempts_user_idx
  on public.pair_claim_attempts (user_id, created_at desc);
alter table public.pairing_codes enable row level security;
alter table public.pair_claim_attempts enable row level security;
