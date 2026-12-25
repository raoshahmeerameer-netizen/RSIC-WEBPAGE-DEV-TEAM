-- Run once in Supabase before deploying the new dashboard.
-- It only adds two tables. Without it the dashboard still works, but the
-- People and History sections stay empty.

-- A personal password per team member. Only a hash is stored.
create table if not exists public.dashboard_people (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 2 and 60),
  role text not null check (role in ('admin', 'registration')),
  pass_hash text not null unique
);

-- Who changed what. Kept for 180 days; the server clears older rows.
create table if not exists public.admin_activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  who text not null,
  role text not null default '',
  action text not null,
  target text not null default '',
  changes jsonb
);
create index if not exists admin_activity_at_idx on public.admin_activity (at desc);

-- Locked like every other table: only the server's own key gets through.
alter table public.dashboard_people enable row level security;
alter table public.admin_activity enable row level security;
revoke all on public.dashboard_people, public.admin_activity from anon, authenticated;
