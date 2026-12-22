-- «عاداتك»: the daily goal, and one small summary per device per day (when it
-- was first and last used, quick looks, stretches of social media). Owner only:
-- the person who locks never sees these, whatever share_stats says.
create table if not exists public.usage_goals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  minutes integer not null check (minutes between 15 and 1440),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists usage_goals_owner_idx on public.usage_goals (owner_id);
alter table public.usage_goals enable row level security;
drop policy if exists usage_goals_owner on public.usage_goals;
create policy usage_goals_owner on public.usage_goals for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create table if not exists public.day_insights (
  device_id uuid not null references public.devices (id) on delete cascade,
  day date not null,
  data jsonb not null check (pg_column_size(data) < 20000),
  updated_at timestamptz not null default now(),
  primary key (device_id, day)
);
alter table public.day_insights enable row level security;
drop policy if exists day_insights_owner on public.day_insights;
create policy day_insights_owner on public.day_insights for all using (public.is_device_owner(device_id)) with check (public.is_device_owner(device_id));
revoke all on public.usage_goals, public.day_insights from anon;
grant select, insert, update, delete on public.usage_goals, public.day_insights to authenticated;
