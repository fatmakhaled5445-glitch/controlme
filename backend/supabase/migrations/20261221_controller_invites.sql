-- محاميحو للإنتاجية — Trusted controllers (المسؤولون الموثوقون)
-- ---------------------------------------------------------------------------
-- Lets a device OWNER invite another signed-in person (a "trusted
-- controller") to lock/unlock apps on ONE device, using a short-lived
-- 6-digit code. Consent-first and reversible:
--   * The owner creates the invite and picks exactly which powers it grants.
--   * The invited person redeems the code from their own account.
--   * The owner can revoke the link at any time (delete the device_links row).
--   * Every command the controller issues already flows through
--     command-engine, which checks device_links.permissions per command
--     type, and lands in the commands log the owner can see.
-- This migration is additive and idempotent. It weakens no existing policy;
-- it only adds one table and two tightly-scoped SECURITY DEFINER functions.

create extension if not exists pgcrypto;

-- A friendly label on the link so the owner recognises who it is
-- (e.g. "ماما", "أختي") — device_links otherwise only stores a user UUID.
alter table public.device_links add column if not exists label text;

-- ---------------------------------------------------------------------------
-- Pending invites, keyed by a hashed 6-digit code (never stored in plain).
-- ---------------------------------------------------------------------------
create table if not exists public.controller_invites (
  id          uuid primary key default gen_random_uuid(),
  device_id   uuid not null references public.devices(id) on delete cascade,
  owner_id    uuid not null references auth.users(id) on delete cascade,
  code_hash   text not null,
  label       text,
  permissions jsonb not null default '[]'::jsonb,
  expires_at  timestamptz not null,
  used_by     uuid references auth.users(id),
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists controller_invites_code  on public.controller_invites(code_hash);
create index if not exists controller_invites_owner on public.controller_invites(owner_id);

alter table public.controller_invites enable row level security;
-- The owner manages their own invites. Redeeming goes through the
-- SECURITY DEFINER function below, so no cross-user SELECT is needed here.
drop policy if exists controller_invites_owner on public.controller_invites;
create policy controller_invites_owner on public.controller_invites
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Only these command types may ever be granted to a controller. Screen
-- share, screenshots and remote input are deliberately excluded: they are
-- sensitive and gated on live on-device consent, not a standing grant.
-- ---------------------------------------------------------------------------
create or replace function public.controller_allowed_perms()
returns text[] language sql immutable as $$
  select array[
    'PING','GET_INSTALLED_APPS','GET_USAGE',
    'LOCK_APP','UNLOCK_APP','TEMP_LOCK','BLOCK_APP','ALLOW_APP',
    'LOCK_DEVICE','UNLOCK_DEVICE','PRESS_HOME','PRESS_BACK'
  ]::text[];
$$;

-- ---------------------------------------------------------------------------
-- Owner creates an invite. Returns the plain code ONCE (only here).
-- ---------------------------------------------------------------------------
create or replace function public.create_controller_invite(
  p_device_id uuid,
  p_permissions jsonb,
  p_label text default null
)
returns table(code text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := auth.uid();
  v_code  text;
  v_exp   timestamptz := now() + interval '15 minutes';
  v_perms jsonb;
begin
  if v_owner is null then raise exception 'not authenticated'; end if;
  if not exists (select 1 from devices d where d.id = p_device_id and d.owner_id = v_owner) then
    raise exception 'not your device';
  end if;

  -- Keep only known-safe command types; silently drop anything else.
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_perms
  from jsonb_array_elements_text(coalesce(p_permissions, '[]'::jsonb)) as x
  where x = any (controller_allowed_perms());
  if jsonb_array_length(v_perms) = 0 then
    raise exception 'pick at least one power';
  end if;

  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
  insert into controller_invites(device_id, owner_id, code_hash, label, permissions, expires_at)
  values (p_device_id, v_owner, encode(extensions.digest(v_code, 'sha256'), 'hex'),
          nullif(btrim(coalesce(p_label, '')), ''), v_perms, v_exp);

  return query select v_code, v_exp;
end $$;

-- ---------------------------------------------------------------------------
-- Invited person redeems the code from their own account → approved link.
-- ---------------------------------------------------------------------------
-- OUT params are prefixed out_* so they never clash with the device_links
-- column names used in the INSERT ... ON CONFLICT below.
create or replace function public.redeem_controller_invite(p_code text)
returns table(out_device_id uuid, out_device_name text, out_permissions jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_inv  controller_invites%rowtype;
begin
  if v_user is null then raise exception 'not authenticated'; end if;
  if p_code !~ '^[0-9]{6}$' then raise exception 'bad code'; end if;

  select * into v_inv from controller_invites
  where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
    and used_at is null
    and expires_at > now()
  order by created_at desc
  limit 1
  for update;
  if not found then raise exception 'code invalid or expired'; end if;

  if exists (select 1 from devices d where d.id = v_inv.device_id and d.owner_id = v_user) then
    raise exception 'own device';
  end if;

  insert into device_links(device_id, user_id, role, status, permissions, label, approved_at)
  values (v_inv.device_id, v_user, 'controller', 'approved', v_inv.permissions, v_inv.label, now())
  on conflict (device_id, user_id, role) do update
    set status      = 'approved',
        permissions = excluded.permissions,
        label       = coalesce(excluded.label, device_links.label),
        approved_at  = now(),
        revoked_at   = null,
        updated_at   = now();

  update controller_invites set used_by = v_user, used_at = now() where id = v_inv.id;

  return query
    select d.id, d.name, v_inv.permissions from devices d where d.id = v_inv.device_id;
end $$;

grant execute on function public.controller_allowed_perms()                          to authenticated;
grant execute on function public.create_controller_invite(uuid, jsonb, text)         to authenticated;
grant execute on function public.redeem_controller_invite(text)                      to authenticated;
