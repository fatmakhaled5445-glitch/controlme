-- Pairing codes: link a device with a 6-digit code + on-device approval.
-- Applied live 2026-12-14. Service-role only (command-engine); no RLS
-- policies for anon/authenticated, so PostgREST exposes nothing.

create table if not exists public.pairing_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null,              -- SHA-256 of the 6-digit code
  pair_secret_hash text not null,       -- SHA-256 of the device-held secret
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

-- At most one live pairing per code.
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
-- No policies on purpose: only the service-role Edge Function touches these.
