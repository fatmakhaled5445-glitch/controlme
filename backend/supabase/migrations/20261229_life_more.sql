-- Tasks with a day, a time and repeats; the shopping list; water and rest settings.
alter table public.tasks add column if not exists due date;
alter table public.tasks add column if not exists remind_min smallint check (remind_min between 0 and 1439);
alter table public.tasks add column if not exists repeat text check (repeat ~ '^(day|w:[0-6])$');
alter table public.user_prefs add column if not exists water_on boolean not null default false;
alter table public.user_prefs add column if not exists water_cups smallint not null default 8 check (water_cups between 1 and 20);
alter table public.user_prefs add column if not exists rest_sec smallint not null default 60 check (rest_sec between 15 and 600);
create table if not exists public.shop_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists shop_items_owner_idx on public.shop_items (owner_id);
alter table public.shop_items enable row level security;
drop policy if exists shop_items_owner on public.shop_items;
create policy shop_items_owner on public.shop_items for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on public.shop_items from anon;
grant select, insert, update, delete on public.shop_items to authenticated;
