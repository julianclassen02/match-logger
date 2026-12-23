-- Groups: finished logs shared with a production team. Run after paid_plans.sql. Safe to re-run.
-- Other people's logs are only ever read through the functions below, so the rules on matches and events stay "own rows only".
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  owner_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique default substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 24),
  created_at timestamptz not null default now()
);
create index if not exists groups_owner on public.groups (owner_id);
alter table public.groups enable row level security;

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists group_members_user on public.group_members (user_id);
alter table public.group_members enable row level security;

alter table public.matches add column if not exists group_id uuid references public.groups(id) on delete set null;
alter table public.matches add column if not exists share_notes boolean not null default false;
create index if not exists matches_group on public.matches (group_id, created_at desc) where group_id is not null;

create or replace function public.in_group(gid uuid, uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.group_members g where g.group_id = gid and g.user_id = uid);
$$;

-- A match can only be put into a group its logger belongs to. Anything else is saved unshared rather than refused.
-- A log that is already in a group stays there after its logger leaves.
create or replace function public.match_check_group() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.group_id is null or public.in_group(new.group_id, new.user_id) then return new; end if;
  if tg_op = 'UPDATE' then
    if old.group_id = new.group_id then return new; end if;
  elsif exists (select 1 from public.matches m where m.id = new.id and m.user_id = new.user_id and m.group_id = new.group_id) then
    return new;  -- the app saves with upsert
  end if;
  new.group_id := null;
  return new;
end $$;
drop trigger if exists match_check_group on public.matches;
create trigger match_check_group before insert or update on public.matches for each row execute function public.match_check_group();

create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'owner', g.owner_id = auth.uid(), 'code', g.code,
    'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', coalesce(nullif(p.display_name, ''), 'No name'), 'owner', m.user_id = g.owner_id, 'me', m.user_id = auth.uid()) order by m.user_id <> g.owner_id, m.joined_at)
                from public.group_members m left join public.profiles p on p.id = m.user_id where m.group_id = g.id)) order by g.created_at desc), '[]'::jsonb)
  from public.groups g where public.in_group(g.id, auth.uid());
$$;

create or replace function public.create_group(gname text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid; n text := trim(regexp_replace(coalesce(gname, ''), '\s+', ' ', 'g'));
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if char_length(n) not between 1 and 40 then raise exception 'bad_name'; end if;
  if (select count(*) from public.groups g where g.owner_id = auth.uid()) >= 20 then raise exception 'too_many_groups'; end if;
  insert into public.groups (name, owner_id) values (n, auth.uid()) returning id into gid;
  insert into public.group_members (group_id, user_id) values (gid, auth.uid());
  return gid;
end $$;

create or replace function public.group_preview(gcode text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', g.id, 'name', g.name, 'by', coalesce(p.display_name, ''), 'joined', public.in_group(g.id, auth.uid()))
  from public.groups g left join public.profiles p on p.id = g.owner_id where g.code = gcode and auth.uid() is not null;
$$;

create or replace function public.join_group(gcode text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select g.id into gid from public.groups g where g.code = gcode;
  if gid is null then raise exception 'bad_link'; end if;
  if public.in_group(gid, auth.uid()) then return gid; end if;
  if (select count(*) from public.group_members m where m.group_id = gid) >= 100 then raise exception 'group_full'; end if;
  insert into public.group_members (group_id, user_id) values (gid, auth.uid()) on conflict do nothing;
  return gid;
end $$;

create or replace function public.reset_group_link(gid uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare c text;
begin
  update public.groups set code = substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 24)
   where id = gid and owner_id = auth.uid() returning code into c;
  if c is null then raise exception 'not_owner'; end if;
  return c;
end $$;

-- Leave a group, or remove someone as its owner. Removing someone also changes the invite link, so the old one stops working.
create or replace function public.remove_group_member(gid uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare own uuid := (select g.owner_id from public.groups g where g.id = gid);
begin
  if own is null or uid = own or auth.uid() is null or (auth.uid() <> uid and auth.uid() <> own) then raise exception 'not_allowed'; end if;
  delete from public.group_members where group_id = gid and user_id = uid;
  if auth.uid() = own then perform public.reset_group_link(gid); end if;
end $$;

-- Deleting a group stops the sharing. Everyone keeps their own logs.
create or replace function public.delete_group(gid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.groups where id = gid and owner_id = auth.uid();
  if not found then raise exception 'not_owner'; end if;
end $$;

-- Finished logs in a group, newest first. Notes are only included when the logger chose to share them.
create or replace function public.group_matches(gid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'home', m.home, 'away', m.away, 'competition', m.competition, 'score', m.score,
    'lineups', jsonb_build_array(jsonb_build_object('ct', m.lineups->0->'ct'), jsonb_build_object('ct', m.lineups->1->'ct')),
    'notes', case when m.share_notes then m.notes else '' end, 'created_at', m.created_at, 'ended_at', m.ended_at,
    'by', coalesce(nullif(p.display_name, ''), 'No name'), 'mine', m.user_id = auth.uid()) order by m.created_at desc), '[]'::jsonb)
  from public.matches m left join public.profiles p on p.id = m.user_id
  where m.group_id = gid and m.ended_at is not null and public.in_group(gid, auth.uid());
$$;

create or replace function public.group_events(mid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(e) - 'user_id' order by e.created_at), '[]'::jsonb)
  from public.events e join public.matches m on m.id = e.match_id
  where e.match_id = mid and m.group_id is not null and m.ended_at is not null and public.in_group(m.group_id, auth.uid());
$$;

revoke execute on function public.in_group(uuid, uuid), public.match_check_group() from public, anon, authenticated;
revoke execute on function public.my_groups(), public.create_group(text), public.group_preview(text), public.join_group(text), public.reset_group_link(uuid), public.remove_group_member(uuid, uuid), public.delete_group(uuid), public.group_matches(uuid), public.group_events(uuid) from public, anon;
grant execute on function public.my_groups(), public.create_group(text), public.group_preview(text), public.join_group(text), public.reset_group_link(uuid), public.remove_group_member(uuid, uuid), public.delete_group(uuid), public.group_matches(uuid), public.group_events(uuid) to authenticated;
