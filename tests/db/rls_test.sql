-- RLS isolation test. Run after auth_stub.sql + schema.sql + migrations.
-- Fails (raises) on any cross-account leak.
grant usage on schema public to authenticated;
grant all on all tables in schema public to authenticated;
insert into auth.users (id,email) values
 ('00000000-0000-0000-0000-00000000000a','a@test'),('00000000-0000-0000-0000-00000000000b','b@test')
 on conflict do nothing;
insert into public.devices (id, owner_id, platform, name) values
 ('10000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000a','android','A phone'),
 ('10000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000b','windows','B laptop')
 on conflict do nothing;
insert into public.commands (device_id, issued_by, type) values
 ('10000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000b','PING');
insert into public.usage_daily (device_id, day, app_key, seconds) values
 ('10000000-0000-0000-0000-00000000000b', current_date, 'chrome.exe', 60) on conflict do nothing;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a', false);
do $$
declare n int;
begin
  select count(*) into n from public.devices;            if n <> 1 then raise exception 'devices leak: %', n; end if;
  select count(*) into n from public.commands;           if n <> 0 then raise exception 'commands leak: %', n; end if;
  select count(*) into n from public.usage_daily;        if n <> 0 then raise exception 'usage leak: %', n; end if;
  select count(*) into n from public.device_tokens;      if n <> 0 then raise exception 'tokens leak: %', n; end if;
  -- A may not create rules / limits on B's device
  begin
    insert into public.usage_limits (device_id, app_key, daily_minutes, created_by)
      values ('10000000-0000-0000-0000-00000000000b','x',10,'00000000-0000-0000-0000-00000000000a');
    raise exception 'A wrote a limit on B device';
  exception when insufficient_privilege then null; end;
  update public.devices set name='hacked' where id='10000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count; if n <> 0 then raise exception 'A renamed B device'; end if;
  delete from public.devices where id='10000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count; if n <> 0 then raise exception 'A deleted B device'; end if;
  -- A can manage its own device
  insert into public.usage_limits (device_id, app_key, daily_minutes, created_by)
    values ('10000000-0000-0000-0000-00000000000a','com.x',30,'00000000-0000-0000-0000-00000000000a');
  raise notice 'RLS OK';
end $$;
reset role;
