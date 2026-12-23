-- The "one other person locks my apps" rules. Raises on any hole.
insert into auth.users (id,email) values ('00000000-0000-0000-0000-00000000000c','c@test') on conflict do nothing;
grant all on all tables in schema public to authenticated;
set role authenticated;

do $$
declare a text := '00000000-0000-0000-0000-00000000000a'; b text := '00000000-0000-0000-0000-00000000000b';
  c text := '00000000-0000-0000-0000-00000000000c'; dev uuid := '10000000-0000-0000-0000-00000000000a';
  r jsonb; code text; n int;
begin
  -- owner alone may lock
  perform set_config('request.jwt.claim.sub', a, false);
  insert into app_rules (device_id, package_name, action, created_by) values (dev, 'own.rule', 'block', a::uuid);
  insert into day_insights (device_id, day, data) values (dev, current_date, '{"wake":400}'); insert into usage_goals (minutes) values (240); insert into user_prefs (evening_min) values (1290); insert into app_pauses (label, keys) values ('x', array['x']); insert into shop_items (name) values ('x');
  r := create_lock_invite('أحمد'); code := r->>'code'; if code !~ '^\d{6}$' then raise exception 'no code %', r; end if;
  -- self and wrong codes
  if (redeem_lock_invite(code))->>'error' <> 'self' then raise exception 'self redeem'; end if;
  perform set_config('request.jwt.claim.sub', c, false);
  for n in 1..5 loop if (redeem_lock_invite('zzz'))->>'error' <> 'code' then raise exception 'wrong code %', n; end if; end loop;
  if (redeem_lock_invite(code))->>'error' <> 'wait' then raise exception 'rate limit does not hold'; end if;
  -- B accepts
  perform set_config('request.jwt.claim.sub', b, false);
  if not ((redeem_lock_invite(code))->>'ok')::boolean then raise exception 'accept failed'; end if;
  select count(*) into n from lock_devices(); if n <> 1 then raise exception 'partner devices %', n; end if;
  select count(*) into n from devices where id = dev; if n <> 0 then raise exception 'partner reads the device row'; end if;
  select count(*) into n from usage_daily u where u.device_id = dev; if n <> 0 then raise exception 'partner reads usage'; end if;
  select count(*) into n from tasks; if n <> 0 then raise exception 'partner reads tasks'; end if;
  insert into app_rules (device_id, package_name, action, created_by) values (dev, 'com.instagram.android', 'block', b::uuid);
  insert into usage_limits (device_id, app_key, daily_minutes, created_by) values (dev, 'com.tiktok', 20, b::uuid);
  -- usage: only once the owner says so
  if (lock_stats(a::uuid)->>'shared')::boolean then raise exception 'usage shared without asking'; end if;
  select count(*) into n from day_insights; if n <> 0 then raise exception 'partner reads habits'; end if;
  select count(*) into n from user_prefs; if n <> 0 then raise exception 'partner reads prefs'; end if; select count(*) into n from app_pauses; if n <> 0 then raise exception 'partner reads pauses'; end if;
  select count(*) into n from shop_items; if n <> 0 then raise exception 'partner reads shopping'; end if;
  begin insert into day_insights (device_id, day, data) values (dev, current_date, '{}'); raise exception 'partner writes habits'; exception when insufficient_privilege then null; end;
  if (set_share_stats(true)->>'ok')::boolean then raise exception 'partner switched it on'; end if;
  perform set_config('request.jwt.claim.sub', a, false);
  if not (set_share_stats(true)->>'ok')::boolean or not (my_lock()->>'share_stats')::boolean then raise exception 'owner cannot share'; end if;
  perform set_config('request.jwt.claim.sub', b, false);
  if not (lock_stats(a::uuid)->>'shared')::boolean then raise exception 'shared but not seen'; end if;
  perform set_config('request.jwt.claim.sub', c, false);
  if (lock_stats(a::uuid)->>'shared')::boolean then raise exception 'stranger sees usage'; end if;
  perform set_config('request.jwt.claim.sub', a, false); perform set_share_stats(false);
  perform set_config('request.jwt.claim.sub', b, false);
  if (lock_stats(a::uuid)->>'shared')::boolean then raise exception 'still shared after off'; end if;
  perform set_config('request.jwt.claim.sub', a, false); perform set_share_stats(true); perform set_config('request.jwt.claim.sub', b, false);
  -- owner cannot open, delete the device, or revoke its token
  perform set_config('request.jwt.claim.sub', a, false);
  delete from app_rules where device_id = dev; get diagnostics n = row_count; if n <> 0 then raise exception 'owner opened a lock'; end if;
  update app_rules set action = 'allow' where device_id = dev; get diagnostics n = row_count; if n <> 0 then raise exception 'owner edited a lock'; end if;
  begin insert into app_rules (device_id, package_name, action, created_by) values (dev, 'x', 'allow', a::uuid); raise exception 'owner inserted';
  exception when insufficient_privilege then null; end;
  begin delete from devices where id = dev; raise exception 'owner deleted a locked device';
  exception when insufficient_privilege then null; end;
  begin update lock_partners set ends_at = now(); get diagnostics n = row_count; if n <> 0 then raise exception 'owner ended the lock directly'; end if;
  exception when insufficient_privilege then null; end;
  if (create_lock_invite(''))->>'error' <> 'has_partner' then raise exception 'second partner invited'; end if;
  -- cancel: 24 h, undo, cancel again
  if ((cancel_lock_partner())->>'ends_at')::timestamptz < now() + interval '23 hours' then raise exception 'cancel too fast'; end if;
  perform cancel_lock_partner(false); if my_lock()->>'ends_at' is not null then raise exception 'undo failed'; end if;
  perform cancel_lock_partner();
  delete from app_rules where device_id = dev; get diagnostics n = row_count; if n <> 0 then raise exception 'opened before 24 h'; end if;
  -- a stranger sees and changes nothing
  perform set_config('request.jwt.claim.sub', c, false);
  select count(*) into n from app_rules; if n <> 0 then raise exception 'stranger reads rules'; end if;
  select count(*) into n from lock_partners; if n <> 0 then raise exception 'stranger reads partners'; end if;
  begin perform settle_lock_partner(a::uuid); raise exception 'settle is callable'; exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.lock_partners set ends_at = now() - interval '1 second';
set role authenticated;
do $$ declare n int; dev uuid := '10000000-0000-0000-0000-00000000000a'; begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
  select count(*) into n from lock_devices(); if n <> 0 then raise exception 'partner still in after 24 h'; end if;
  if (lock_stats('00000000-0000-0000-0000-00000000000a')->>'shared')::boolean then raise exception 'usage still seen after 24 h'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
  if my_lock() is not null then raise exception 'still locked'; end if;
  select count(*) into n from app_rules where device_id = dev; if n <> 1 then raise exception 'partner rules not opened / own rule lost: %', n; end if;
  delete from devices where id = dev; get diagnostics n = row_count; if n <> 1 then raise exception 'cannot delete after'; end if;
  raise notice 'LOCK OK';
end $$;
reset role;
