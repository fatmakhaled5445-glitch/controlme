-- محاميحو 3.0: المنبّه، قفل التطبيقات من شخص واحد، وشيل المسؤولين ومشاركة الشاشة.
-- Additive and idempotent: no user data is deleted.

-- ===========================================================================
-- 1. «المسؤولين» are gone. The old invites table also had a hole: its owner
--    policy let anyone insert an invite for a device they do not own and then
--    redeem it. Nothing reads or writes it now.
-- ===========================================================================
drop policy if exists controller_invites_owner on public.controller_invites;
drop policy if exists controller_invites_owner_read on public.controller_invites;
drop policy if exists controller_invites_owner_delete on public.controller_invites;
drop function if exists public.create_controller_invite(uuid, jsonb, text);
drop function if exists public.redeem_controller_invite(text);
drop function if exists public.controller_allowed_perms();

-- Linked people used to read everything about a device. Only owners now.
create or replace function public.has_approved_link(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$ select false $$;
create or replace function public.can_access_device(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from devices d where d.id = p_device_id and d.owner_id = auth.uid());
$$;

-- ===========================================================================
-- 2. Screen sharing is gone: close open sessions, drop any stored picture.
-- ===========================================================================
update public.screen_sessions set status = 'ended', ended_at = now() where status::text not in ('ended', 'denied', 'expired');
do $$ begin
  if to_regclass('public.screen_frames') is not null then delete from public.screen_frames; end if;
end $$;

-- ===========================================================================
-- 3. Alarms
-- ===========================================================================
create table if not exists public.alarms (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  hour       smallint not null check (hour between 0 and 23),
  minute     smallint not null check (minute between 0 and 59),
  days       smallint[] not null default '{}',   -- ISO Mon=1..Sun=7; empty = once
  label      text not null default '' check (length(label) <= 80),
  mission    text not null default 'math' check (mission in ('math', 'photo', 'shake', 'type', 'none')),
  mission_data jsonb not null default '{}'::jsonb check (pg_column_size(mission_data) < 60000),
  snooze     smallint not null default 1 check (snooze between 0 and 5),
  on_phone   boolean not null default true,
  on_pc      boolean not null default false,
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists alarms_owner_idx on public.alarms (owner_id);
alter table public.alarms enable row level security;
drop policy if exists alarms_owner on public.alarms;
create policy alarms_owner on public.alarms for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop trigger if exists alarms_set_updated on public.alarms;
create trigger alarms_set_updated before update on public.alarms for each row execute function public.set_updated_at();

-- A planned meal can belong to one weekday (0 = Sunday .. 6); null = every day.
alter table public.fit_meals add column if not exists weekday smallint check (weekday between 0 and 6);

-- ===========================================================================
-- 4. One other person locks the apps
-- ===========================================================================
create table if not exists public.lock_partners (
  owner_id    uuid primary key references auth.users (id) on delete cascade,
  partner_id  uuid not null references auth.users (id) on delete cascade,
  name        text not null default '',
  accepted_at timestamptz not null default now(),
  ends_at     timestamptz,             -- set when the owner cancels: now + 24 h
  check (owner_id <> partner_id)
);
create index if not exists lock_partners_partner_idx on public.lock_partners (partner_id);
create table if not exists public.lock_invites (
  owner_id   uuid primary key references auth.users (id) on delete cascade,
  code_hash  text not null,
  name       text not null default '',
  expires_at timestamptz not null
);
create table if not exists public.lock_attempts (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists lock_attempts_user_idx on public.lock_attempts (user_id, created_at);
alter table public.lock_partners enable row level security;
alter table public.lock_invites  enable row level security;   -- no policies: functions only
alter table public.lock_attempts enable row level security;   -- no policies: functions only
drop policy if exists lock_partners_read on public.lock_partners;
create policy lock_partners_read on public.lock_partners for select
  using (owner_id = auth.uid() or partner_id = auth.uid());

create or replace function public.lock_active(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from lock_partners p
                 where p.owner_id = p_owner and (p.ends_at is null or p.ends_at > now()));
$$;
-- May the caller change what is locked on this device?
create or replace function public.can_lock_device(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from devices d where d.id = p_device_id and (
      (d.owner_id = auth.uid() and not lock_active(d.owner_id))
      or exists (select 1 from lock_partners p where p.owner_id = d.owner_id and p.partner_id = auth.uid()
                 and (p.ends_at is null or p.ends_at > now()))
    ));
$$;
create or replace function public.can_see_locks(p_device_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select is_device_owner(p_device_id) or can_lock_device(p_device_id);
$$;

-- The cancel has taken effect: forget the person and open what they locked.
create or replace function public.settle_lock_partner(p_owner uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_partner uuid;
begin
  delete from lock_partners where owner_id = p_owner and ends_at <= now() returning partner_id into v_partner;
  if v_partner is null then return; end if;
  delete from app_rules r using devices d
    where d.id = r.device_id and d.owner_id = p_owner and r.created_by = v_partner;
  delete from usage_limits l using devices d
    where d.id = l.device_id and d.owner_id = p_owner and l.created_by = v_partner;
end $$;
revoke all on function public.settle_lock_partner(uuid) from public, anon, authenticated;

create or replace function public.create_lock_invite(p_name text default '')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_user uuid := auth.uid(); v_code text; v_exp timestamptz := now() + interval '15 minutes';
begin
  if v_user is null then return jsonb_build_object('ok', false, 'error', 'auth'); end if;
  perform settle_lock_partner(v_user);
  if lock_active(v_user) then return jsonb_build_object('ok', false, 'error', 'has_partner'); end if;
  delete from lock_invites where expires_at < now();
  loop
    v_code := lpad((('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
    exit when not exists (select 1 from lock_invites where code_hash = encode(digest(v_code, 'sha256'), 'hex'));
  end loop;
  insert into lock_invites (owner_id, code_hash, name, expires_at)
    values (v_user, encode(digest(v_code, 'sha256'), 'hex'), left(btrim(coalesce(p_name, '')), 40), v_exp)
    on conflict (owner_id) do update set code_hash = excluded.code_hash, name = excluded.name, expires_at = excluded.expires_at;
  return jsonb_build_object('ok', true, 'code', v_code, 'expires_at', v_exp);
end $$;

-- Returns {ok:false} instead of raising, so the failed attempt stays recorded.
create or replace function public.redeem_lock_invite(p_code text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_user uuid := auth.uid(); v_inv lock_invites%rowtype;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'error', 'auth'); end if;
  if (select count(*) from lock_attempts where user_id = v_user and created_at > now() - interval '10 minutes') >= 5 then
    return jsonb_build_object('ok', false, 'error', 'wait');
  end if;
  select * into v_inv from lock_invites
    where code_hash = encode(digest(coalesce(p_code, ''), 'sha256'), 'hex') and expires_at > now() for update;
  if not found then
    insert into lock_attempts (user_id) values (v_user);
    return jsonb_build_object('ok', false, 'error', 'code');
  end if;
  if v_inv.owner_id = v_user then return jsonb_build_object('ok', false, 'error', 'self'); end if;
  perform settle_lock_partner(v_inv.owner_id);
  if lock_active(v_inv.owner_id) then return jsonb_build_object('ok', false, 'error', 'has_partner'); end if;
  insert into lock_partners (owner_id, partner_id, name) values (v_inv.owner_id, v_user, v_inv.name);
  delete from lock_invites where owner_id = v_inv.owner_id;
  return jsonb_build_object('ok', true);
end $$;

-- Owner cancels (takes effect after 24 h) or changes their mind before then.
create or replace function public.cancel_lock_partner(p_cancel boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ends timestamptz;
begin
  if p_cancel then
    update lock_partners set ends_at = coalesce(ends_at, now() + interval '24 hours')
      where owner_id = auth.uid() returning ends_at into v_ends;
  else
    update lock_partners set ends_at = null where owner_id = auth.uid() and ends_at > now();
  end if;
  return jsonb_build_object('ok', true, 'ends_at', v_ends);
end $$;

-- The other person steps down: immediate, and what they locked opens.
create or replace function public.leave_lock(p_owner uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update lock_partners set ends_at = now() where owner_id = p_owner and partner_id = auth.uid();
  if found then perform settle_lock_partner(p_owner); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.my_lock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if auth.uid() is null then return null; end if;
  perform settle_lock_partner(auth.uid());
  select jsonb_build_object('name', name, 'accepted_at', accepted_at, 'ends_at', ends_at) into v
    from lock_partners where owner_id = auth.uid();
  return v;
end $$;

-- Installed programs, sent by each device, so the other person can pick.
create table if not exists public.device_apps (
  device_id  uuid primary key references public.devices (id) on delete cascade,
  apps       jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.device_apps enable row level security;
drop policy if exists device_apps_read on public.device_apps;
create policy device_apps_read on public.device_apps for select using (public.can_see_locks(device_id));

-- All the other person ever sees: device names, app names and locks.
create or replace function public.lock_devices()
returns table (owner_id uuid, ends_at timestamptz, device_id uuid, name text, platform text, last_seen_at timestamptz, apps jsonb)
language sql stable security definer set search_path = public as $$
  select d.owner_id, p.ends_at, d.id, d.name, d.platform::text, d.last_seen_at, coalesce(a.apps, '[]'::jsonb)
  from lock_partners p join devices d on d.owner_id = p.owner_id left join device_apps a on a.device_id = d.id
  where p.partner_id = auth.uid() and (p.ends_at is null or p.ends_at > now())
  order by d.last_seen_at desc nulls last;
$$;

-- Rules and daily limits: the owner always sees them, but while someone else
-- holds the lock only that person changes them.
drop policy if exists app_rules_owner on public.app_rules;
drop policy if exists app_rules_linked_read on public.app_rules;
drop policy if exists app_rules_read on public.app_rules;
drop policy if exists app_rules_insert on public.app_rules;
drop policy if exists app_rules_update on public.app_rules;
drop policy if exists app_rules_delete on public.app_rules;
create policy app_rules_read   on public.app_rules for select using (public.can_see_locks(device_id));
create policy app_rules_insert on public.app_rules for insert with check (public.can_lock_device(device_id) and created_by = auth.uid());
create policy app_rules_update on public.app_rules for update using (public.can_lock_device(device_id)) with check (public.can_lock_device(device_id));
create policy app_rules_delete on public.app_rules for delete using (public.can_lock_device(device_id));

drop policy if exists usage_limits_owner on public.usage_limits;
drop policy if exists usage_limits_linked_read on public.usage_limits;
drop policy if exists usage_limits_read on public.usage_limits;
drop policy if exists usage_limits_insert on public.usage_limits;
drop policy if exists usage_limits_update on public.usage_limits;
drop policy if exists usage_limits_delete on public.usage_limits;
create policy usage_limits_read   on public.usage_limits for select using (public.can_see_locks(device_id));
create policy usage_limits_insert on public.usage_limits for insert with check (public.can_lock_device(device_id) and created_by = auth.uid());
create policy usage_limits_update on public.usage_limits for update using (public.can_lock_device(device_id)) with check (public.can_lock_device(device_id));
create policy usage_limits_delete on public.usage_limits for delete using (public.can_lock_device(device_id));

-- While locked, removing the device (or its token) must not be a way out.
-- Deleting the whole account still works: that runs without auth.uid().
create or replace function public.guard_locked_device()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_owner uuid;
begin
  if tg_table_name = 'devices' then v_owner := old.owner_id;
  else select owner_id into v_owner from devices where id = old.device_id; end if;
  if auth.uid() is not null and auth.uid() = v_owner and lock_active(v_owner) then
    raise exception 'locked by partner' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists devices_guard_lock on public.devices;
create trigger devices_guard_lock before delete on public.devices for each row execute function public.guard_locked_device();
drop trigger if exists device_tokens_guard_lock on public.device_tokens;
create trigger device_tokens_guard_lock before update or delete on public.device_tokens for each row execute function public.guard_locked_device();

-- The same computer or phone, linked again, keeps its row (and its locks).
alter table public.devices add column if not exists hw text;
create index if not exists devices_owner_hw_idx on public.devices (owner_id, hw);

revoke all on function public.create_lock_invite(text), public.redeem_lock_invite(text), public.cancel_lock_partner(boolean),
  public.leave_lock(uuid), public.my_lock(), public.lock_devices() from public, anon;
grant execute on function public.create_lock_invite(text), public.redeem_lock_invite(text), public.cancel_lock_partner(boolean),
  public.leave_lock(uuid), public.my_lock(), public.lock_devices() to authenticated;
grant execute on function public.settle_lock_partner(uuid) to service_role;
