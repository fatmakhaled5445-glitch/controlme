-- Mahameho 2.0 — personal productivity: notes (thoughts) + sleep logs.
-- Owner-only, same pattern as tasks/exercises: RLS on owner_id = auth.uid(),
-- updated_at kept by public.set_updated_at(). Idempotent so it is safe to
-- re-run and to register in history even if the tables already exist.

-- ---------------------------------------------------------------------------
-- notes — free-form thoughts the owner jots down (optionally by voice).
-- ---------------------------------------------------------------------------
create table if not exists public.notes (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title      text not null default '',
  body       text not null default '',
  pinned     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notes_owner_idx on public.notes (owner_id, pinned desc, updated_at desc);

alter table public.notes enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='notes' and policyname='notes_owner_all') then
    create policy notes_owner_all on public.notes
      for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
  end if;
end $$;

drop trigger if exists notes_set_updated on public.notes;
create trigger notes_set_updated before update on public.notes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- sleep_logs — one entry per night (owner logs bedtime + wake time).
-- minutes is the stored duration so summaries never recompute across zones.
-- ---------------------------------------------------------------------------
create table if not exists public.sleep_logs (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day        date not null,
  bedtime    timestamptz,
  wake_at    timestamptz,
  minutes    integer not null default 0 check (minutes >= 0 and minutes <= 1440),
  quality    smallint check (quality between 1 and 5),
  note       text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, day)
);
create index if not exists sleep_owner_day_idx on public.sleep_logs (owner_id, day desc);

alter table public.sleep_logs enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sleep_logs' and policyname='sleep_owner_all') then
    create policy sleep_owner_all on public.sleep_logs
      for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
  end if;
end $$;

drop trigger if exists sleep_set_updated on public.sleep_logs;
create trigger sleep_set_updated before update on public.sleep_logs
  for each row execute function public.set_updated_at();
