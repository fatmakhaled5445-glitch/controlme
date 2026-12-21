-- محاميحو للإنتاجية — rate-limit controller invite redemption
-- ---------------------------------------------------------------------------
-- 6-digit codes have a 1,000,000 space; without an attempt limit an
-- authenticated user could brute-force a live invite inside its 15-minute
-- window. Track failed redemption attempts per user and refuse after 10
-- failures in 15 minutes. Additive and idempotent.

create table if not exists public.controller_redeem_attempts (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  success    boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists controller_redeem_attempts_user_idx
  on public.controller_redeem_attempts(user_id, created_at desc);

alter table public.controller_redeem_attempts enable row level security;
-- RPC-only: no client policies.

create or replace function public.redeem_controller_invite(p_code text)
returns table(out_device_id uuid, out_device_name text, out_permissions jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_inv  controller_invites%rowtype;
  v_fails int;
begin
  if v_user is null then raise exception 'not authenticated'; end if;
  if p_code !~ '^[0-9]{6}$' then raise exception 'bad code'; end if;

  select count(*) into v_fails
  from public.controller_redeem_attempts a
  where a.user_id = v_user and a.success = false
    and a.created_at > now() - interval '15 minutes';
  if v_fails >= 10 then
    raise exception 'too many attempts';
  end if;

  select * into v_inv from controller_invites
  where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
    and used_at is null
    and expires_at > now()
  order by created_at desc
  limit 1
  for update;
  if not found then
    insert into public.controller_redeem_attempts(user_id, success) values (v_user, false);
    raise exception 'code invalid or expired';
  end if;

  if exists (select 1 from devices d where d.id = v_inv.device_id and d.owner_id = v_user) then
    insert into public.controller_redeem_attempts(user_id, success) values (v_user, false);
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
  insert into public.controller_redeem_attempts(user_id, success) values (v_user, true);

  return query
    select d.id, d.name, v_inv.permissions from devices d where d.id = v_inv.device_id;
end $$;

grant execute on function public.redeem_controller_invite(text) to authenticated;
