-- محاميحو للإنتاجية — Daily planner (منظّم الوقت)
-- ---------------------------------------------------------------------------
-- Simple personal time blocks for a day: title + from/to time, mark done.
-- Owner-only, same shape as notes/sleep_logs. Additive and idempotent.

create table if not exists public.plan_blocks (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade default auth.uid(),
  day        date not null,
  start_at   time not null,
  end_at     time not null,
  title      text not null,
  done       boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists plan_blocks_owner_day on public.plan_blocks(owner_id, day);

alter table public.plan_blocks enable row level security;
drop policy if exists plan_blocks_owner on public.plan_blocks;
create policy plan_blocks_owner on public.plan_blocks
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- keep updated_at fresh (reuses the project's existing trigger function if present)
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'set_updated_at') then
    drop trigger if exists plan_blocks_set_updated_at on public.plan_blocks;
    create trigger plan_blocks_set_updated_at before update on public.plan_blocks
      for each row execute function public.set_updated_at();
  end if;
end $$;
