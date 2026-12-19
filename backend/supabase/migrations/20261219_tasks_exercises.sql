-- محاميحو للإنتاجية — tasks + exercises (2026-12-19)
-- Owner-scoped productivity features. No device needed: these belong to the
-- signed-in user (auth.uid()). Safe to run more than once.
-- Apply with: supabase db push  (or paste into the Supabase SQL editor).

-- ---------------------------------------------------------------------------
-- tasks — the user's to-do items, ordered by priority (user arranges `sort`)
--   sort: integer; SMALLER = higher priority (shown first). The user moves
--   items up/down, which swaps sort values. New items go to the bottom.
-- ---------------------------------------------------------------------------
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  note text,
  sort integer not null default 0,
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_owner_idx on public.tasks (owner_id, sort);
drop trigger if exists tasks_updated_at on public.tasks;
create trigger tasks_updated_at
  before update on public.tasks
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- exercises — exercises the user tracks, each a daily or a monthly target.
--   period: 'daily' | 'monthly'
--   target: how many times / units count as "done" for one period
--   emoji:  a small icon the user picks (plain text, e.g. 🏃)
--   sort:   display order (user arranges)
-- ---------------------------------------------------------------------------
do $$ begin
  create type exercise_period as enum ('daily', 'monthly');
exception when duplicate_object then null; end $$;

create table if not exists public.exercises (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  period exercise_period not null default 'daily',
  target integer not null default 1 check (target >= 1),
  emoji text,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists exercises_owner_idx on public.exercises (owner_id, sort);
drop trigger if exists exercises_updated_at on public.exercises;
create trigger exercises_updated_at
  before update on public.exercises
  for each row execute function public.set_updated_at();

-- exercise_logs — one row per exercise per period.
--   period_key: the period this count belongs to.
--     daily   -> 'YYYY-MM-DD'  (e.g. 2026-12-19)
--     monthly -> 'YYYY-MM'     (e.g. 2026-12)
--   count: times done so far in that period.
create table if not exists public.exercise_logs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  exercise_id uuid not null references public.exercises (id) on delete cascade,
  period_key text not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  unique (exercise_id, period_key)
);
create index if not exists exercise_logs_owner_idx
  on public.exercise_logs (owner_id, period_key);
drop trigger if exists exercise_logs_updated_at on public.exercise_logs;
create trigger exercise_logs_updated_at
  before update on public.exercise_logs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security — strictly owner-only on every table.
-- ---------------------------------------------------------------------------
alter table public.tasks enable row level security;
alter table public.exercises enable row level security;
alter table public.exercise_logs enable row level security;

drop policy if exists tasks_owner on public.tasks;
create policy tasks_owner on public.tasks
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists exercises_owner on public.exercises;
create policy exercises_owner on public.exercises
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists exercise_logs_owner on public.exercise_logs;
create policy exercise_logs_owner on public.exercise_logs
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid());
