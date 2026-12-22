-- Reminders and «وقفة قبل ما تفتح». Owner only.
create table if not exists public.user_prefs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  evening_on boolean not null default true,
  evening_min integer not null default 1320 check (evening_min between 0 and 1439), -- minutes from midnight
  goal_on boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.app_pauses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  label text not null default '',
  keys text[] not null check (cardinality(keys) between 1 and 20), -- the same app on the phone and the computer
  created_at timestamptz not null default now()
);
create index if not exists user_prefs_owner_idx on public.user_prefs (owner_id);
create index if not exists app_pauses_owner_idx on public.app_pauses (owner_id);
alter table public.user_prefs enable row level security;
alter table public.app_pauses enable row level security;
drop policy if exists user_prefs_owner on public.user_prefs;
create policy user_prefs_owner on public.user_prefs for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists app_pauses_owner on public.app_pauses;
create policy app_pauses_owner on public.app_pauses for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on public.user_prefs, public.app_pauses from anon;
grant select, insert, update, delete on public.user_prefs, public.app_pauses to authenticated;
