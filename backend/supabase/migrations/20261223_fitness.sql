-- محاميحو — موديول اللياقة والتغذية (Fitness & Nutrition) — 2026-12-23
-- An owner-scoped extension of the existing Mahameho app. Everything here
-- belongs to the signed-in user (auth.uid()); there is no trainer/coach/admin.
-- All tables are prefixed `fit_` so nothing collides with existing tables
-- (note: the existing `exercises` table is the habit tracker — untouched).
-- Additive only: no existing table is changed or dropped. Safe to re-run.
-- Reuses the existing public.set_updated_at() trigger function.

-- ===========================================================================
-- Enums
-- ===========================================================================
do $$ begin create type fit_month_status  as enum ('draft','active','completed','archived'); exception when duplicate_object then null; end $$;
do $$ begin create type fit_plan_status   as enum ('draft','active','completed','archived'); exception when duplicate_object then null; end $$;
do $$ begin create type fit_day_kind      as enum ('workout','rest','recovery','custom');    exception when duplicate_object then null; end $$;
do $$ begin create type fit_meal_category as enum ('breakfast','snack_am','lunch','snack_pm','dinner','custom'); exception when duplicate_object then null; end $$;
do $$ begin create type fit_reminder_kind as enum ('workout','meal','water','weight','measurement','month_review'); exception when duplicate_object then null; end $$;

-- ===========================================================================
-- Profile & settings (one row per owner)
-- ===========================================================================
create table if not exists public.fit_profiles (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  height_cm numeric(5,1),
  birth_year integer,
  sex text,                       -- free text, optional (self-reported)
  activity_level text,            -- optional
  default_goal text,              -- e.g. "إنقاص وزن" / "بناء عضل"
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.fit_settings (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  units text not null default 'metric',   -- 'metric' | 'imperial'
  week_start smallint not null default 6,  -- 6 = Saturday (Arabic week)
  water_goal_ml integer not null default 2000,
  prefs jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ===========================================================================
-- Monthly planning
-- ===========================================================================
create table if not exists public.fit_months (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  label text not null,
  start_date date not null,
  end_date date not null,
  goal text,
  status fit_month_status not null default 'draft',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_months_owner_idx on public.fit_months (owner_id, start_date desc);

create table if not exists public.fit_workout_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  month_id uuid references public.fit_months (id) on delete set null,
  name text not null,
  description text,
  start_date date,
  end_date date,
  goal text,
  level text,                     -- مبتدئ / متوسط / متقدم
  days_per_week smallint,
  notes text,
  status fit_plan_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_workout_plans_owner_idx on public.fit_workout_plans (owner_id, created_at desc);

create table if not exists public.fit_nutrition_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  month_id uuid references public.fit_months (id) on delete set null,
  name text not null,
  start_date date,
  end_date date,
  kcal_target numeric(8,2),
  protein_g numeric(8,2),
  carbs_g numeric(8,2),
  fat_g numeric(8,2),
  water_ml integer,
  notes text,
  status fit_plan_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_nutrition_plans_owner_idx on public.fit_nutrition_plans (owner_id, created_at desc);

-- ===========================================================================
-- Workouts
-- ===========================================================================
create table if not exists public.fit_exercises (     -- personal exercise library
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  muscle text,
  secondary_muscle text,
  category text,
  equipment text,
  difficulty text,
  instructions text,
  media_url text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_exercises_owner_idx on public.fit_exercises (owner_id, name);

create table if not exists public.fit_workout_days (  -- a day inside a plan's week
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan_id uuid not null references public.fit_workout_plans (id) on delete cascade,
  weekday smallint not null,       -- 0..6
  kind fit_day_kind not null default 'workout',
  title text,
  notes text,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_workout_days_plan_idx on public.fit_workout_days (plan_id, weekday, sort);

create table if not exists public.fit_workout_exercises (  -- planned exercises of a day
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  workout_day_id uuid not null references public.fit_workout_days (id) on delete cascade,
  exercise_id uuid references public.fit_exercises (id) on delete set null,
  name_cache text not null,
  sets smallint,
  reps smallint,
  weight numeric(7,2),
  duration_sec integer,
  distance_m numeric(9,2),
  rest_sec integer,
  sort integer not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_workout_exercises_day_idx on public.fit_workout_exercises (workout_day_id, sort);

create table if not exists public.fit_workout_sessions (  -- an actual performed workout
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan_id uuid references public.fit_workout_plans (id) on delete set null,
  workout_day_id uuid references public.fit_workout_days (id) on delete set null,
  day date not null,
  started_at timestamptz,
  finished_at timestamptz,
  duration_sec integer,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_workout_sessions_owner_idx on public.fit_workout_sessions (owner_id, day desc);

create table if not exists public.fit_session_sets (     -- actual sets performed (never overwrites the plan)
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null references public.fit_workout_sessions (id) on delete cascade,
  exercise_name text not null,
  set_index smallint not null,
  planned_reps smallint,
  actual_reps smallint,
  planned_weight numeric(7,2),
  actual_weight numeric(7,2),
  done boolean not null default false,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists fit_session_sets_session_idx on public.fit_session_sets (session_id, set_index);

-- ===========================================================================
-- Nutrition
-- ===========================================================================
create table if not exists public.fit_foods (          -- personal food database
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  serving_size numeric(9,2) not null default 100,
  unit text not null default 'g',       -- g | ml | piece | cup | custom
  kcal numeric(9,2) not null default 0,
  protein_g numeric(8,2) not null default 0,
  carbs_g numeric(8,2) not null default 0,
  fat_g numeric(8,2) not null default 0,
  fiber_g numeric(8,2),
  sugar_g numeric(8,2),
  category text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_foods_owner_idx on public.fit_foods (owner_id, name);

create table if not exists public.fit_meals (          -- a planned meal template
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan_id uuid references public.fit_nutrition_plans (id) on delete set null,
  name text not null,
  meal_time text,
  category fit_meal_category not null default 'custom',
  notes text,
  image_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_meals_owner_idx on public.fit_meals (owner_id, created_at desc);

create table if not exists public.fit_meal_items (     -- foods inside a planned meal
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  meal_id uuid not null references public.fit_meals (id) on delete cascade,
  food_id uuid references public.fit_foods (id) on delete set null,
  name_cache text not null,
  qty numeric(9,2) not null default 1,
  unit text not null default 'g',
  kcal numeric(9,2) not null default 0,
  protein_g numeric(8,2) not null default 0,
  carbs_g numeric(8,2) not null default 0,
  fat_g numeric(8,2) not null default 0,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists fit_meal_items_meal_idx on public.fit_meal_items (meal_id, sort);

create table if not exists public.fit_food_logs (      -- actual food eaten (separate from the plan)
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  meal_category fit_meal_category not null default 'custom',
  food_id uuid references public.fit_foods (id) on delete set null,
  name text not null,
  qty numeric(9,2) not null default 1,
  unit text not null default 'g',
  kcal numeric(9,2) not null default 0,
  protein_g numeric(8,2) not null default 0,
  carbs_g numeric(8,2) not null default 0,
  fat_g numeric(8,2) not null default 0,
  logged_at timestamptz not null default now()
);
create index if not exists fit_food_logs_owner_idx on public.fit_food_logs (owner_id, day desc);

create table if not exists public.fit_water_logs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  ml integer not null check (ml > 0),
  logged_at timestamptz not null default now()
);
create index if not exists fit_water_logs_owner_idx on public.fit_water_logs (owner_id, day desc);

-- ===========================================================================
-- Tracking
-- ===========================================================================
create table if not exists public.fit_daily_logs (     -- per-day note + per-day water goal override
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  note text,
  water_goal_ml integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, day)
);

create table if not exists public.fit_weight_logs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  weight_kg numeric(6,2) not null,
  note text,
  created_at timestamptz not null default now(),
  unique (owner_id, day)
);
create index if not exists fit_weight_logs_owner_idx on public.fit_weight_logs (owner_id, day);

create table if not exists public.fit_body_measurements (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  chest numeric(6,2),
  waist numeric(6,2),
  hips numeric(6,2),
  arms numeric(6,2),
  thighs numeric(6,2),
  custom jsonb not null default '{}'::jsonb,
  note text,
  created_at timestamptz not null default now(),
  unique (owner_id, day)
);
create index if not exists fit_body_measurements_owner_idx on public.fit_body_measurements (owner_id, day);

create table if not exists public.fit_progress_photos (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  month_id uuid references public.fit_months (id) on delete set null,
  day date not null,
  storage_path text not null,     -- object in the private `fit-photos` bucket
  label text,
  created_at timestamptz not null default now()
);
create index if not exists fit_progress_photos_owner_idx on public.fit_progress_photos (owner_id, day desc);

-- ===========================================================================
-- System: reminders & notes
-- ===========================================================================
create table if not exists public.fit_reminders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  kind fit_reminder_kind not null,
  time_of_day text,               -- 'HH:MM' local
  days jsonb not null default '[]'::jsonb,  -- e.g. [6,0,1] weekdays
  enabled boolean not null default true,
  label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_reminders_owner_idx on public.fit_reminders (owner_id, kind);

create table if not exists public.fit_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date,
  title text,
  body text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fit_notes_owner_idx on public.fit_notes (owner_id, created_at desc);

-- ===========================================================================
-- updated_at triggers (tables that have updated_at)
-- ===========================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'fit_profiles','fit_settings','fit_months','fit_workout_plans','fit_nutrition_plans',
    'fit_exercises','fit_workout_days','fit_workout_exercises','fit_workout_sessions',
    'fit_foods','fit_meals','fit_daily_logs','fit_reminders','fit_notes'
  ]
  loop
    execute format('drop trigger if exists %1$s_updated_at on public.%1$s;', t);
    execute format('create trigger %1$s_updated_at before update on public.%1$s
                    for each row execute function public.set_updated_at();', t);
  end loop;
end $$;

-- ===========================================================================
-- Row Level Security — strictly owner-only on every table.
-- ===========================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'fit_profiles','fit_settings','fit_months','fit_workout_plans','fit_nutrition_plans',
    'fit_exercises','fit_workout_days','fit_workout_exercises','fit_workout_sessions','fit_session_sets',
    'fit_foods','fit_meals','fit_meal_items','fit_food_logs','fit_water_logs',
    'fit_daily_logs','fit_weight_logs','fit_body_measurements','fit_progress_photos',
    'fit_reminders','fit_notes'
  ]
  loop
    execute format('alter table public.%s enable row level security;', t);
    execute format('drop policy if exists %1$s_owner on public.%1$s;', t);
    execute format('create policy %1$s_owner on public.%1$s
                    for all using (owner_id = auth.uid())
                    with check (owner_id = auth.uid());', t);
  end loop;
end $$;

-- ===========================================================================
-- Private storage bucket for progress photos.
-- Objects live under a per-owner folder: "{owner_id}/filename". RLS on
-- storage.objects limits every operation to the owner's own folder.
-- ===========================================================================
insert into storage.buckets (id, name, public)
values ('fit-photos', 'fit-photos', false)
on conflict (id) do nothing;

drop policy if exists fit_photos_select on storage.objects;
create policy fit_photos_select on storage.objects
  for select using (
    bucket_id = 'fit-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists fit_photos_insert on storage.objects;
create policy fit_photos_insert on storage.objects
  for insert with check (
    bucket_id = 'fit-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists fit_photos_update on storage.objects;
create policy fit_photos_update on storage.objects
  for update using (
    bucket_id = 'fit-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists fit_photos_delete on storage.objects;
create policy fit_photos_delete on storage.objects
  for delete using (
    bucket_id = 'fit-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
