-- Groups of up to 50 people, and an optional join link per group. Run after log_shares.sql. Safe to re-run.
alter table public.groups add column if not exists link_token text;
alter table public.groups add column if not exists link_signups int not null default 0;  -- accounts opened through the link without an access code
create unique index if not exists groups_link_token on public.groups (link_token);

create or replace function public.group_size(gid uuid) returns int
language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.group_members m where m.group_id = gid) + (select count(*) from public.group_invites i where i.group_id = gid))::int;
$$;
revoke execute on function public.group_size(uuid) from public, anon, authenticated;

create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'owner', g.owner_id = auth.uid(), 'admin', public.can_manage(g.id, auth.uid()), 'all_admin', g.all_admin,
    'link', case when public.can_manage(g.id, auth.uid()) then g.link_token end,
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
  perform 1 from public.groups g where g.id = gid for update;
  if exists (select 1 from public.group_members m join auth.users u on u.id = m.user_id where m.group_id = gid and lower(u.email) = e) then raise exception 'already_member'; end if;
  if exists (select 1 from public.group_invites i where i.group_id = gid and i.email = e) then return; end if;
  if public.group_size(gid) >= 50 then raise exception 'group_full'; end if;
  insert into public.group_invites (group_id, email) values (gid, e);
end $$;

-- Turns the link on (keeping the one there is) or off. An old link never works again.
create or replace function public.group_link(gid uuid, make boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if not public.can_manage(gid, auth.uid()) then raise exception 'not_admin'; end if;
  update public.groups g set link_token = case when make then coalesce(g.link_token, replace(gen_random_uuid()::text, '-', '')) end where g.id = gid returning g.link_token into t;
  return t;
end $$;

create or replace function public.link_preview(tok text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', g.id, 'name', g.name, 'by', coalesce(nullif(p.display_name, ''), 'Someone'), 'member', public.in_group(g.id, auth.uid()),
    'full', public.group_size(g.id) >= 50 and not exists (select 1 from public.group_invites i where i.group_id = g.id and i.email = public.my_email()))
  from public.groups g left join public.profiles p on p.id = g.owner_id where g.link_token = tok and auth.uid() is not null;
$$;

create or replace function public.join_by_link(tok text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select g.id into gid from public.groups g where g.link_token = tok for update;
  if gid is null then raise exception 'no_link'; end if;
  if public.in_group(gid, auth.uid()) then return gid; end if;
  delete from public.group_invites i where i.group_id = gid and i.email = public.my_email();
  if public.group_size(gid) >= 50 then raise exception 'group_full'; end if;
  insert into public.group_members (group_id, user_id) values (gid, auth.uid());
  return gid;
end $$;
revoke execute on function public.group_link(uuid, boolean), public.link_preview(text), public.join_by_link(text) from public, anon;
grant execute on function public.group_link(uuid, boolean), public.link_preview(text), public.join_by_link(text) to authenticated;

-- Access codes: also not needed by someone signing up through a group link, for up to 50 new accounts per group.
create or replace function public.claim_access_code() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'access_code', '')));
begin
  if not (select signup_codes from public.admin_config where id = 1) then return new; end if;
  if exists (select 1 from public.group_invites i where i.email = lower(new.email))
     or exists (select 1 from public.match_shares s where s.email = lower(new.email)) then return new; end if;
  update public.groups set link_signups = link_signups + 1 where link_token = new.raw_user_meta_data->>'join_token' and link_signups < 50;
  if found then return new; end if;
  update public.access_codes set used_by = new.id, used_email = new.email, used_at = now()
   where code = c and used_by is null and used_at is null;
  if not found then raise exception 'invalid_access_code' using errcode = 'P0001'; end if;
  return new;
end $$;
