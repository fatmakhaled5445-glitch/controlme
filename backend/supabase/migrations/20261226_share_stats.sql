-- The person who locks may also see how long each app was used, but only while
-- the owner has switched that on. Sites and page names are never on the server.
alter table public.lock_partners add column if not exists share_stats boolean not null default false;

create or replace function public.set_share_stats(p_on boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update lock_partners set share_stats = coalesce(p_on, false) where owner_id = auth.uid();
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.lock_stats(p_owner uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from lock_partners p where p.owner_id = p_owner and p.partner_id = auth.uid()
                 and p.share_stats and (p.ends_at is null or p.ends_at > now())) then
    return jsonb_build_object('shared', false);
  end if;
  return jsonb_build_object('shared', true,
    'usage', coalesce((select jsonb_agg(jsonb_build_object('device_id', u.device_id, 'day', u.day, 'app_key', u.app_key, 'app_label', u.app_label, 'seconds', u.seconds))
      from usage_daily u join devices d on d.id = u.device_id where d.owner_id = p_owner and u.day >= current_date - 61), '[]'::jsonb),
    'stats', coalesce((select jsonb_agg(jsonb_build_object('device_id', s.device_id, 'day', s.day, 'unlocks', s.unlocks, 'first_use', s.first_use, 'last_use', s.last_use, 'hourly', s.hourly, 'opens', s.opens, 'blocked', s.blocked))
      from usage_day_stats s join devices d on d.id = s.device_id where d.owner_id = p_owner and s.day >= current_date - 61), '[]'::jsonb));
end $$;

create or replace function public.my_lock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if auth.uid() is null then return null; end if;
  perform settle_lock_partner(auth.uid());
  select jsonb_build_object('name', name, 'accepted_at', accepted_at, 'ends_at', ends_at, 'share_stats', share_stats) into v
    from lock_partners where owner_id = auth.uid();
  return v;
end $$;

revoke all on function public.set_share_stats(boolean), public.lock_stats(uuid) from public, anon;
grant execute on function public.set_share_stats(boolean), public.lock_stats(uuid) to authenticated;
