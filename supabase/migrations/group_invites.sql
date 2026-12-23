-- In-app group invites by email, replacing invite links. Run after groups.sql. Safe to re-run.
create table if not exists public.group_invites (
  group_id uuid not null references public.groups(id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  created_at timestamptz not null default now(),
  primary key (group_id, email)
);
create index if not exists group_invites_email on public.group_invites (email);
alter table public.group_invites enable row level security;

-- The signed-in person's own address, only once it is confirmed.
create or replace function public.my_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
$$;

-- Pending addresses are shown to the group's owner only.
create or replace function public.my_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'owner', g.owner_id = auth.uid(),
    'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', coalesce(nullif(p.display_name, ''), 'No name'), 'owner', m.user_id = g.owner_id, 'me', m.user_id = auth.uid()) order by m.user_id <> g.owner_id, m.joined_at)
                from public.group_members m left join public.profiles p on p.id = m.user_id where m.group_id = g.id),
    'invited', case when g.owner_id = auth.uid() then (select coalesce(jsonb_agg(i.email order by i.created_at), '[]'::jsonb) from public.group_invites i where i.group_id = g.id) else '[]'::jsonb end) order by g.created_at desc), '[]'::jsonb)
  from public.groups g where public.in_group(g.id, auth.uid());
$$;

-- Always answers the same way whether or not the address has an account.
create or replace function public.invite_to_group(gid uuid, mail text) returns void
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, '')));
begin
  if not exists (select 1 from public.groups g where g.id = gid and g.owner_id = auth.uid()) then raise exception 'not_owner'; end if;
  if char_length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_email'; end if;
  if exists (select 1 from public.group_members m join auth.users u on u.id = m.user_id where m.group_id = gid and lower(u.email) = e) then raise exception 'already_member'; end if;
  if (select count(*) from public.group_members m where m.group_id = gid) + (select count(*) from public.group_invites i where i.group_id = gid) >= 100 then raise exception 'group_full'; end if;
  insert into public.group_invites (group_id, email) values (gid, e) on conflict do nothing;
end $$;

create or replace function public.cancel_invite(gid uuid, mail text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.groups g where g.id = gid and g.owner_id = auth.uid()) then raise exception 'not_owner'; end if;
  delete from public.group_invites where group_id = gid and email = lower(trim(coalesce(mail, '')));
end $$;

create or replace function public.my_invites() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'by', coalesce(nullif(p.display_name, ''), 'Someone'), 'at', i.created_at) order by i.created_at), '[]'::jsonb)
  from public.group_invites i join public.groups g on g.id = i.group_id left join public.profiles p on p.id = g.owner_id
  where i.email = public.my_email();
$$;

create or replace function public.answer_invite(gid uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.group_invites where group_id = gid and email = public.my_email();
  if not found then raise exception 'no_invite'; end if;
  if accept then insert into public.group_members (group_id, user_id) values (gid, auth.uid()) on conflict do nothing; end if;
end $$;

create or replace function public.remove_group_member(gid uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare own uuid := (select g.owner_id from public.groups g where g.id = gid);
begin
  if own is null or uid = own or auth.uid() is null or (auth.uid() <> uid and auth.uid() <> own) then raise exception 'not_allowed'; end if;
  delete from public.group_members where group_id = gid and user_id = uid;
end $$;

-- invite links are gone
drop function if exists public.group_preview(text);
drop function if exists public.join_group(text);
drop function if exists public.reset_group_link(uuid);
alter table public.groups drop column if exists code;

revoke execute on function public.my_email() from public, anon, authenticated;
revoke execute on function public.invite_to_group(uuid, text), public.cancel_invite(uuid, text), public.my_invites(), public.answer_invite(uuid, boolean) from public, anon;
grant execute on function public.invite_to_group(uuid, text), public.cancel_invite(uuid, text), public.my_invites(), public.answer_invite(uuid, boolean) to authenticated;
