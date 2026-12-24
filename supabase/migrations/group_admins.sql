-- Share a match with several groups, optional "everyone is an admin", and groups created together with their invites.
-- Run after group_invites.sql. Safe to re-run.
alter table public.groups add column if not exists all_admin boolean not null default false;
alter table public.matches add column if not exists group_ids uuid[] not null default '{}';
update public.matches set group_ids = array[group_id] where group_id is not null and group_ids = '{}';
create index if not exists matches_group_ids on public.matches using gin (group_ids);
-- matches.group_id is no longer used; it stays so an app tab that has not been refreshed can still save.

-- The owner, or any member while "everyone is an admin" is on.
create or replace function public.can_manage(gid uuid, uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.groups g where g.id = gid and (g.owner_id = uid or (g.all_admin and public.in_group(gid, uid))));
$$;

-- Keeps only groups the logger belongs to, plus any the match is already in (logs stay after someone leaves).
create or replace function public.match_check_group() returns trigger
language plpgsql security definer set search_path = '' as $$
declare had uuid[];
begin
  if coalesce(cardinality(new.group_ids), 0) = 0 then new.group_ids := '{}'; return new; end if;
  if tg_op = 'UPDATE' then had := old.group_ids; else select m.group_ids into had from public.matches m where m.id = new.id and m.user_id = new.user_id; end if;
  new.group_ids := array(select distinct g from unnest(new.group_ids[1:20]) g
    where public.in_group(g, new.user_id) or (g = any(coalesce(had, '{}')) and exists (select 1 from public.groups x where x.id = g)));
  return new;
end $$;

create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'owner', g.owner_id = auth.uid(), 'admin', public.can_manage(g.id, auth.uid()), 'all_admin', g.all_admin,
    'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', coalesce(nullif(p.display_name, ''), 'No name'), 'owner', m.user_id = g.owner_id, 'me', m.user_id = auth.uid()) order by m.user_id <> g.owner_id, m.joined_at)
                from public.group_members m left join public.profiles p on p.id = m.user_id where m.group_id = g.id),
    'invited', case when public.can_manage(g.id, auth.uid()) then (select coalesce(jsonb_agg(i.email order by i.created_at), '[]'::jsonb) from public.group_invites i where i.group_id = g.id) else '[]'::jsonb end) order by g.created_at desc), '[]'::jsonb)
  from public.groups g where public.in_group(g.id, auth.uid());
$$;

create or replace function public.invite_to_group(gid uuid, mail text) returns void
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, '')));
begin
  if not public.can_manage(gid, auth.uid()) then raise exception 'not_admin'; end if;
  if char_length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_email'; end if;
  if exists (select 1 from public.group_members m join auth.users u on u.id = m.user_id where m.group_id = gid and lower(u.email) = e) then raise exception 'already_member'; end if;
  if (select count(*) from public.group_members m where m.group_id = gid) + (select count(*) from public.group_invites i where i.group_id = gid) >= 100 then raise exception 'group_full'; end if;
  insert into public.group_invites (group_id, email) values (gid, e) on conflict do nothing;
end $$;

create or replace function public.cancel_invite(gid uuid, mail text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_manage(gid, auth.uid()) then raise exception 'not_admin'; end if;
  delete from public.group_invites where group_id = gid and email = lower(trim(coalesce(mail, '')));
end $$;

-- All or nothing: the group, its admin setting and its first invites.
drop function if exists public.create_group(text);
create or replace function public.create_group(gname text, everyone_admin boolean, mails text[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid; e text; n text := trim(regexp_replace(coalesce(gname, ''), '\s+', ' ', 'g'));
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if char_length(n) not between 1 and 40 then raise exception 'bad_name'; end if;
  if (select count(*) from public.groups g where g.owner_id = auth.uid()) >= 20 then raise exception 'too_many_groups'; end if;
  insert into public.groups (name, owner_id, all_admin) values (n, auth.uid(), coalesce(everyone_admin, false)) returning id into gid;
  insert into public.group_members (group_id, user_id) values (gid, auth.uid());
  foreach e in array coalesce(mails, '{}') loop
    if lower(trim(e)) is distinct from (select lower(u.email) from auth.users u where u.id = auth.uid()) then perform public.invite_to_group(gid, e); end if;
  end loop;
  return gid;
end $$;

create or replace function public.set_group_admins(gid uuid, everyone boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.groups set all_admin = coalesce(everyone, false) where id = gid and owner_id = auth.uid();
  if not found then raise exception 'not_owner'; end if;
end $$;

-- Leave, or be removed by an admin. Nobody can remove the owner.
create or replace function public.remove_group_member(gid uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare own uuid := (select g.owner_id from public.groups g where g.id = gid);
begin
  if own is null or uid = own or auth.uid() is null or (auth.uid() <> uid and not public.can_manage(gid, auth.uid())) then raise exception 'not_allowed'; end if;
  delete from public.group_members where group_id = gid and user_id = uid;
end $$;

create or replace function public.delete_group(gid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.groups where id = gid and owner_id = auth.uid();
  if not found then raise exception 'not_owner'; end if;
  update public.matches set group_ids = array_remove(group_ids, gid) where gid = any(group_ids);
end $$;

create or replace function public.group_matches(gid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'home', m.home, 'away', m.away, 'competition', m.competition, 'score', m.score,
    'lineups', jsonb_build_array(jsonb_build_object('ct', m.lineups->0->'ct'), jsonb_build_object('ct', m.lineups->1->'ct')),
    'notes', case when m.share_notes then m.notes else '' end, 'created_at', m.created_at, 'ended_at', m.ended_at,
    'by', coalesce(nullif(p.display_name, ''), 'No name'), 'mine', m.user_id = auth.uid()) order by m.created_at desc), '[]'::jsonb)
  from public.matches m left join public.profiles p on p.id = m.user_id
  where m.group_ids @> array[gid] and m.ended_at is not null and public.in_group(gid, auth.uid());
$$;

create or replace function public.group_events(mid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(e) - 'user_id' order by e.created_at), '[]'::jsonb)
  from public.events e join public.matches m on m.id = e.match_id
  where e.match_id = mid and m.ended_at is not null and exists (select 1 from unnest(m.group_ids) g where public.in_group(g, auth.uid()));
$$;

revoke execute on function public.can_manage(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.create_group(text, boolean, text[]), public.set_group_admins(uuid, boolean) from public, anon;
grant execute on function public.create_group(text, boolean, text[]), public.set_group_admins(uuid, boolean) to authenticated;
