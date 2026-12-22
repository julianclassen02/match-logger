-- Paid plans: session packs, session counting, one live match per account. Dormant until admin_config.paid_live is on (testers excepted).
alter table public.admin_config add column if not exists paid_live boolean not null default false;
alter table public.admin_config add column if not exists signup_codes boolean not null default true;
alter table public.matches add column if not exists closed_remote boolean not null default false;

create table if not exists public.paid_testers (email text primary key);
alter table public.paid_testers enable row level security;

create table if not exists public.promo_codes (code text primary key, free_sessions integer not null, active boolean not null default true);
alter table public.promo_codes enable row level security;
insert into public.promo_codes values ('FREE10', 10, true) on conflict do nothing;

create table if not exists public.session_packs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  sessions integer not null check (sessions > 0),
  used integer not null default 0 check (used >= 0 and used <= sessions),
  source text not null check (source in ('free', 'purchase')),
  stripe_session_id text unique,
  payment_intent text,
  amount_pence integer,
  consent_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz,          -- null = never (free sessions); purchases last 12 months
  refunded_at timestamptz
);
create index if not exists session_packs_user on public.session_packs (user_id);
create index if not exists session_packs_pi on public.session_packs (payment_intent);
alter table public.session_packs enable row level security;

create table if not exists public.session_uses (
  match_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  pack_id uuid not null references public.session_packs(id) on delete cascade,
  used_at timestamptz not null default now()
);
create index if not exists session_uses_user on public.session_uses (user_id);
create index if not exists session_uses_pack on public.session_uses (pack_id);
alter table public.session_uses enable row level security;

create or replace function public.is_paid(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users u where u.id = uid
    and not exists (select 1 from public.admins a where a.email = lower(u.email))
    and ((select c.paid_live from public.admin_config c where c.id = 1)
      or exists (select 1 from public.paid_testers t where t.email = lower(u.email))));
$$;

create or replace function public.credits_for(uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_paid(uid) then (
    select jsonb_build_object('left', coalesce(sum(p.sessions - p.used), 0), 'expires', min(p.expires_at))
    from public.session_packs p
    where p.user_id = uid and p.used < p.sessions and p.refunded_at is null and (p.expires_at is null or p.expires_at > now())
  ) end;
$$;

-- A new match takes one session, from the pack that runs out first. One live match per account.
create or replace function public.match_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare pid uuid;
begin
  if exists (select 1 from public.matches m where m.id = new.id) then return new; end if;  -- the app saves with upsert
  if not public.is_paid(new.user_id) then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  if new.ended_at is null and exists (select 1 from public.matches m where m.user_id = new.user_id and m.ended_at is null) then
    raise exception 'active_elsewhere' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.session_uses u where u.match_id = new.id and u.user_id = new.user_id) then return new; end if;
  select p.id into pid from public.session_packs p
   where p.user_id = new.user_id and p.used < p.sessions and p.refunded_at is null and (p.expires_at is null or p.expires_at > now())
   order by p.expires_at asc nulls last, p.created_at limit 1;
  if pid is null then raise exception 'no_sessions' using errcode = 'P0001'; end if;
  update public.session_packs set used = used + 1 where id = pid;
  insert into public.session_uses (match_id, user_id, pack_id) values (new.id, new.user_id, pid);
  return new;
end $$;
drop trigger if exists match_before_insert on public.matches;
create trigger match_before_insert before insert on public.matches for each row execute function public.match_before_insert();

create or replace function public.return_session(mid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pid uuid;
begin
  delete from public.session_uses where match_id = mid returning pack_id into pid;
  if pid is not null then update public.session_packs set used = greatest(used - 1, 0) where id = pid; end if;
end $$;

-- Left before kick-off: the session goes back.
create or replace function public.match_after_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.periods = '{}'::jsonb then perform public.return_session(old.id); end if;
  return null;
end $$;
drop trigger if exists match_after_delete on public.matches;
create trigger match_after_delete after delete on public.matches for each row execute function public.match_after_delete();

-- A match ended from another device stays ended, but late logs from the first device are still saved.
create or replace function public.match_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.closed_remote then new.closed_remote := true; new.ended_at := old.ended_at; return new; end if;
  if old.ended_at is not null and new.ended_at is null and public.is_paid(new.user_id)
     and exists (select 1 from public.matches m where m.user_id = new.user_id and m.ended_at is null and m.id <> new.id) then
    raise exception 'active_elsewhere' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists match_before_update on public.matches;
create trigger match_before_update before update on public.matches for each row execute function public.match_before_update();

-- "End that match" in the app.
create or replace function public.end_live_matches() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  for r in update public.matches set ended_at = now(), closed_remote = true, updated_at = now()
            where user_id = auth.uid() and ended_at is null returning id, periods loop
    n := n + 1;
    if r.periods = '{}'::jsonb then perform public.return_session(r.id); end if;
  end loop;
  return n;
end $$;

-- New accounts get 5 free sessions, or what their promo code gives.
create or replace function public.grant_free_sessions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'promo_code', ''))); n integer := 5;
begin
  if c <> '' then
    n := (select p.free_sessions from public.promo_codes p where p.code = c and p.active);
    if n is null then raise exception 'invalid_promo_code' using errcode = 'P0001'; end if;
  end if;
  insert into public.session_packs (user_id, sessions, source) values (new.id, n, 'free');
  return new;
end $$;
drop trigger if exists on_auth_user_free_sessions on auth.users;
create trigger on_auth_user_free_sessions after insert on auth.users for each row execute function public.grant_free_sessions();

-- Access codes are only asked for while admin_config.signup_codes is on.
create or replace function public.claim_access_code() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'access_code', '')));
begin
  if not (select signup_codes from public.admin_config where id = 1) then return new; end if;
  update public.access_codes set used_by = new.id, used_email = new.email, used_at = now()
   where code = c and used_by is null and used_at is null;
  if not found then raise exception 'invalid_access_code' using errcode = 'P0001'; end if;
  return new;
end $$;

insert into public.session_packs (user_id, sessions, source)
select u.id, 5, 'free' from auth.users u where not exists (select 1 from public.session_packs p where p.user_id = u.id);

revoke execute on function public.is_paid(uuid), public.credits_for(uuid), public.return_session(uuid), public.match_before_insert(), public.match_after_delete(), public.match_before_update(), public.grant_free_sessions(), public.claim_access_code(), public.end_live_matches() from public, anon, authenticated;
grant execute on function public.is_paid(uuid), public.credits_for(uuid) to service_role;
grant execute on function public.end_live_matches() to authenticated;
