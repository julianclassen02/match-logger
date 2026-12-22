-- Timecode app: full database setup (matches the live project as of version 9.8).
-- Run once in the Supabase SQL editor on a fresh project. Safe to re-run.
-- Access codes themselves are NOT in this file: add them yourself with
--   insert into public.access_codes(code) values ('ABCD-EFGH');

-- ============ profiles ============
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  broadcaster text not null default '',          -- unused, kept for old rows
  settings jsonb not null default '{}'::jsonb,   -- theme, hotkeys, learnt descriptions
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "own profile read" on public.profiles;
drop policy if exists "own profile insert" on public.profiles;
drop policy if exists "own profile update" on public.profiles;
create policy "own profile read" on public.profiles for select using (id = (select auth.uid()));
create policy "own profile insert" on public.profiles for insert with check (id = (select auth.uid()));
create policy "own profile update" on public.profiles for update using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- ============ matches ============
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  home text not null default 'Home',
  away text not null default 'Away',
  competition text not null default '',
  has_et boolean not null default false,
  has_pens boolean not null default false,
  tc_offset_min integer not null default 0,
  lineups jsonb not null default '[]'::jsonb,    -- [{players, formation, ct, subs}, {...}]
  periods jsonb not null default '{}'::jsonb,
  score jsonb not null default '{"h": 0, "a": 0}'::jsonb,
  notes text not null default '',               -- the Space notepad
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists matches_user_idx on public.matches (user_id, created_at desc);
alter table public.matches enable row level security;
drop policy if exists "own matches" on public.matches;
create policy "own matches" on public.matches for all
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ============ events (log rows) ============
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tc double precision,
  period text,
  min_label text not null default '-',
  min_val integer,
  who text not null default '',
  kind text not null default 'other' check (kind in ('player', 'team', 'other', 'marker')),
  team smallint,
  number smallint,
  what text not null default '',
  evs text not null default '',
  tone text check (tone in ('pos', 'neg', 'none')),
  created_at timestamptz not null default now()
);
create index if not exists events_match_idx on public.events (match_id, created_at);
create index if not exists events_user_idx on public.events (user_id);
alter table public.events enable row level security;
drop policy if exists "own events" on public.events;
create policy "own events" on public.events for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.matches m where m.id = events.match_id and m.user_id = (select auth.uid())));

-- ============ feedback (Settings > Feedback; emailed by the send-feedback function) ============
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  email text not null default '',
  message text not null check (char_length(message) between 1 and 500),
  email_status text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists feedback_user_time on public.feedback (user_id, created_at desc);
alter table public.feedback enable row level security;
drop policy if exists "own feedback insert" on public.feedback;
drop policy if exists "own feedback read" on public.feedback;
drop policy if exists "own feedback update" on public.feedback;
create policy "own feedback insert" on public.feedback for insert with check (user_id = auth.uid());
create policy "own feedback read" on public.feedback for select using (user_id = auth.uid());
create policy "own feedback update" on public.feedback for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ============ admin and usage (server-only: RLS on with no policies, so only edge functions can read them) ============
create table if not exists public.admins (email text primary key);
alter table public.admins enable row level security;
insert into public.admins(email) values ('julianclassen02@gmail.com') on conflict do nothing;

create table if not exists public.lineup_reads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  email text not null default '',
  session_id text,                               -- one per match; the monthly cap counts distinct sessions
  images integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists lineup_reads_time on public.lineup_reads (created_at desc);
alter table public.lineup_reads enable row level security;

create table if not exists public.admin_config (
  id integer primary key default 1 check (id = 1),
  balance_usd numeric not null default 5,
  balance_set_at timestamptz not null default now(),
  topup_usd numeric not null default 5,
  monthly_limit integer not null default 30,     -- sessions (matches with an import) per non-admin account per month
  usd_per_gbp numeric not null default 1.30      -- unused
);
alter table public.admin_config enable row level security;
insert into public.admin_config(id) values (1) on conflict do nothing;

-- ============ access codes (one per new account) ============
create table if not exists public.access_codes (
  code text primary key,
  created_at timestamptz not null default now(),
  used_by uuid,
  used_email text,
  used_at timestamptz
);
alter table public.access_codes enable row level security;

-- Sign-up is refused unless the access_code sent with it is unused; it is then marked as used by that account.
create or replace function public.claim_access_code() returns trigger
language plpgsql security definer set search_path = public as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'access_code', '')));
begin
  update public.access_codes set used_by = new.id, used_email = new.email, used_at = now()
   where code = c and used_by is null and used_at is null;
  if not found then
    raise exception 'invalid_access_code' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.claim_access_code() from public, anon, authenticated;
drop trigger if exists require_access_code on auth.users;
create trigger require_access_code before insert on auth.users
  for each row execute function public.claim_access_code();

-- A profile row for every new account.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, broadcaster)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', ''), coalesce(new.raw_user_meta_data->>'broadcaster', ''));
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Edge functions (supabase/functions): read-lineup, send-feedback, admin-stats, create-checkout, stripe-webhook.
-- Paid plans: run supabase/migrations/paid_plans.sql after this file.
-- Secrets they need: STRIPE_SECRET_KEY, ANTHROPIC_API_KEY, RESEND_API_KEY, FEEDBACK_TO.
