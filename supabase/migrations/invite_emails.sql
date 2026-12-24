-- Emails a group invite to people who have no account yet, and lets them sign up without an access code.
-- Run after group_admins.sql, then deploy functions/invite-email. Safe to re-run.
-- Only a hash of the address is kept, for 7 days, to limit how many emails can be sent.
create table if not exists public.invite_emails (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  sender uuid not null,
  mail_hash text not null,
  sent_at timestamptz not null default now()
);
create index if not exists invite_emails_sent on public.invite_emails (sent_at);
alter table public.invite_emails enable row level security;
revoke all on public.invite_emails from anon, authenticated;

-- Server only. Picks the open invites of a group that still need an email and marks them as sent.
-- Limits: once a week per person and group, 2 a day per person, 20 a day per sender, 50 a day in total.
create or replace function public.claim_invite_emails(gid uuid, uid uuid) returns table (id uuid, email text, group_name text, by_name text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare i record; hsh text; nid uuid; gname text; bname text;
begin
  if not public.can_manage(gid, uid) then raise exception 'not_admin'; end if;
  perform pg_advisory_xact_lock(727001);
  delete from public.invite_emails where sent_at < now() - interval '7 days';
  select g.name into gname from public.groups g where g.id = gid;
  select coalesce(nullif(trim(p.display_name), ''), 'Someone') into bname from public.profiles p where p.id = uid;
  for i in select v.email as mail from public.group_invites v where v.group_id = gid
             and not exists (select 1 from auth.users u where lower(u.email) = v.email) order by v.created_at loop
    hsh := encode(sha256(convert_to(i.mail, 'UTF8')), 'hex');
    continue when exists (select 1 from public.invite_emails e where e.group_id = gid and e.mail_hash = hsh);
    continue when (select count(*) from public.invite_emails e where e.mail_hash = hsh and e.sent_at > now() - interval '1 day') >= 2;
    exit when (select count(*) from public.invite_emails e where e.sender = uid and e.sent_at > now() - interval '1 day') >= 20;
    exit when (select count(*) from public.invite_emails e where e.sent_at > now() - interval '1 day') >= 50;
    insert into public.invite_emails (group_id, sender, mail_hash) values (gid, uid, hsh) returning invite_emails.id into nid;
    id := nid; email := i.mail; group_name := gname; by_name := coalesce(bname, 'Someone'); return next;
  end loop;
end $$;
revoke execute on function public.claim_invite_emails(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_invite_emails(uuid, uuid) to service_role;
grant select, delete on public.invite_emails to service_role;

-- Access codes are only asked for while admin_config.signup_codes is on, and not from someone with an open group invite.
create or replace function public.claim_access_code() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'access_code', '')));
begin
  if not (select signup_codes from public.admin_config where id = 1) then return new; end if;
  if exists (select 1 from public.group_invites i where i.email = lower(new.email)) then return new; end if;
  update public.access_codes set used_by = new.id, used_email = new.email, used_at = now()
   where code = c and used_by is null and used_at is null;
  if not found then raise exception 'invalid_access_code' using errcode = 'P0001'; end if;
  return new;
end $$;
