-- Match Logger schema. Already applied to the match-logger Supabase project; kept here for reference.
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  broadcaster text not null default '',
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  home text not null default 'Home',
  away text not null default 'Away',
  lineups jsonb not null default '[]'::jsonb,
  periods jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index matches_user_idx on public.matches(user_id, created_at desc);

create table public.events (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tc double precision,
  period text,
  min_label text not null default '-',
  min_val integer,
  who text not null default '',
  kind text not null default 'other' check (kind in ('player','team','other')),
  team smallint,
  number smallint,
  what text not null default '',
  evs text not null default '',
  created_at timestamptz not null default now()
);
create index events_match_idx on public.events(match_id, created_at);
create index events_user_idx on public.events(user_id);

alter table public.profiles enable row level security;
alter table public.matches enable row level security;
alter table public.events enable row level security;

create policy "own profile read" on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "own profile insert" on public.profiles for insert to authenticated with check (id = (select auth.uid()));
create policy "own profile update" on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "own matches" on public.matches for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own events" on public.events for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.matches m where m.id = match_id and m.user_id = (select auth.uid())));

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, broadcaster)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'display_name', ''),
          coalesce(new.raw_user_meta_data->>'broadcaster', ''));
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- added later: competition rules per match
alter table public.matches
  add column competition text not null default '',
  add column has_et boolean not null default false,
  add column has_pens boolean not null default false;

-- added later: time-of-day timecode offset and kick-off/half-time marker rows
alter table public.matches add column tc_offset_min integer not null default 0;
alter table public.events drop constraint if exists events_kind_check;
alter table public.events add constraint events_kind_check check (kind in ('player','team','other','marker'));

-- added later: positive / negative per row (null = worked out from the description)
alter table public.events add column tone text check (tone in ('pos','neg','none'));

-- added later: when the AP ended the session
alter table public.matches add column ended_at timestamptz;

-- added later: running score kept in step with the log (h, a = goals; ph, pa = shoot-out)
alter table public.matches add column score jsonb not null default '{"h":0,"a":0}'::jsonb;
