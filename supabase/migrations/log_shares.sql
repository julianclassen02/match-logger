-- One-off sharing of a finished log by email address, and emails to invited people who have no account yet.
-- Run after group_admins.sql, then deploy functions/invite-email. Safe to re-run.
create table if not exists public.match_shares (
  match_id uuid not null references public.matches(id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  created_at timestamptz not null default now(),
  primary key (match_id, email)
);
create index if not exists match_shares_email on public.match_shares (email);
alter table public.match_shares enable row level security;
revoke all on public.match_shares from anon, authenticated;

-- Always answers the same way whether or not the address has an account.
create or replace function public.share_match(mid uuid, mail text) returns void
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, '')));
begin
  if not exists (select 1 from public.matches m where m.id = mid and m.user_id = auth.uid() and m.ended_at is not null) then raise exception 'not_owner'; end if;
  if char_length(e) > 254 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_email'; end if;
  if e = (select lower(u.email) from auth.users u where u.id = auth.uid()) then raise exception 'own_email'; end if;
  if (select count(*) from public.match_shares s where s.match_id = mid) >= 20 then raise exception 'too_many'; end if;
  insert into public.match_shares (match_id, email) values (mid, e) on conflict do nothing;
end $$;

create or replace function public.unshare_match(mid uuid, mail text) returns void
language sql security definer set search_path = '' as $$
  delete from public.match_shares s using public.matches m
   where s.match_id = mid and m.id = mid and m.user_id = auth.uid() and s.email = lower(trim(coalesce(mail, '')));
$$;

-- Who the signed-in person has shared their own logs with: { match id: [addresses] }.
create or replace function public.my_shares() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(x.match_id, x.mails), '{}'::jsonb) from (
    select s.match_id, jsonb_agg(s.email order by s.created_at) mails from public.match_shares s join public.matches m on m.id = s.match_id
     where m.user_id = auth.uid() group by s.match_id) x;
$$;

create or replace function public.shared_with_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'home', m.home, 'away', m.away, 'competition', m.competition, 'score', m.score,
    'lineups', jsonb_build_array(jsonb_build_object('ct', m.lineups->0->'ct'), jsonb_build_object('ct', m.lineups->1->'ct')),
    'notes', case when m.share_notes then m.notes else '' end, 'created_at', m.created_at, 'ended_at', m.ended_at,
    'by', coalesce(nullif(p.display_name, ''), 'No name'), 'mine', false, 'at', s.created_at) order by m.created_at desc), '[]'::jsonb)
  from public.match_shares s join public.matches m on m.id = s.match_id left join public.profiles p on p.id = m.user_id
  where s.email = public.my_email() and m.ended_at is not null;
$$;

-- The person it was shared with takes it off their own list.
create or replace function public.drop_shared(mid uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.match_shares s where s.match_id = mid and s.email = public.my_email();
$$;

create or replace function public.group_events(mid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(e) - 'user_id' order by e.created_at), '[]'::jsonb)
  from public.events e join public.matches m on m.id = e.match_id
  where e.match_id = mid and m.ended_at is not null and (exists (select 1 from unnest(m.group_ids) g where public.in_group(g, auth.uid()))
    or exists (select 1 from public.match_shares s where s.match_id = mid and s.email = public.my_email()));
$$;

revoke execute on function public.share_match(uuid, text), public.unshare_match(uuid, text), public.my_shares(), public.shared_with_me(), public.drop_shared(uuid) from public, anon;
grant execute on function public.share_match(uuid, text), public.unshare_match(uuid, text), public.my_shares(), public.shared_with_me(), public.drop_shared(uuid) to authenticated;

-- Emails. Only a hash of the address is kept, for 7 days, to limit how many can be sent.
create table if not exists public.invite_emails (
  id uuid primary key default gen_random_uuid(),
  ref uuid not null,
  sender uuid not null,
  mail_hash text not null,
  sent_at timestamptz not null default now()
);
create index if not exists invite_emails_sent on public.invite_emails (sent_at);
alter table public.invite_emails enable row level security;
revoke all on public.invite_emails from anon, authenticated;

-- Server only. Picks the open invites of a group, or the shares of a match, that still need an email and marks them as sent.
-- Limits: once a week per person and group or match, 2 a day per person, 20 a day per sender, 50 a day in total.
create or replace function public.claim_invite_emails(ref_id uuid, uid uuid) returns table (id uuid, email text, kind text, title text, by_name text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare i record; hsh text; nid uuid; k text; t text; bname text;
begin
  if public.can_manage(ref_id, uid) then
    k := 'group'; select g.name into t from public.groups g where g.id = ref_id;
  else
    select 'log', m.home || ' ' || coalesce(m.score->>'h', '0') || '–' || coalesce(m.score->>'a', '0') || ' ' || m.away into k, t
      from public.matches m where m.id = ref_id and m.user_id = uid and m.ended_at is not null;
    if k is null then raise exception 'not_allowed'; end if;
  end if;
  perform pg_advisory_xact_lock(727001);
  delete from public.invite_emails where sent_at < now() - interval '7 days';
  select nullif(trim(p.display_name), '') into bname from public.profiles p where p.id = uid;
  for i in select v.mail from (select gi.email as mail, gi.created_at as at from public.group_invites gi where k = 'group' and gi.group_id = ref_id
             union all select s.email, s.created_at from public.match_shares s where k = 'log' and s.match_id = ref_id) v
           where not exists (select 1 from auth.users u where lower(u.email) = v.mail) order by v.at loop
    hsh := encode(sha256(convert_to(i.mail, 'UTF8')), 'hex');
    continue when exists (select 1 from public.invite_emails e where e.ref = ref_id and e.mail_hash = hsh);
    continue when (select count(*) from public.invite_emails e where e.mail_hash = hsh and e.sent_at > now() - interval '1 day') >= 2;
    exit when (select count(*) from public.invite_emails e where e.sender = uid and e.sent_at > now() - interval '1 day') >= 20;
    exit when (select count(*) from public.invite_emails e where e.sent_at > now() - interval '1 day') >= 50;
    insert into public.invite_emails (ref, sender, mail_hash) values (ref_id, uid, hsh) returning invite_emails.id into nid;
    id := nid; email := i.mail; kind := k; title := t; by_name := coalesce(bname, 'Someone'); return next;
  end loop;
end $$;
revoke execute on function public.claim_invite_emails(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_invite_emails(uuid, uuid) to service_role;
grant select, delete on public.invite_emails to service_role;

-- Access codes are only asked for while admin_config.signup_codes is on, and not from someone with an open group invite or a log shared with them.
create or replace function public.claim_access_code() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c text := upper(trim(coalesce(new.raw_user_meta_data->>'access_code', '')));
begin
  if not (select signup_codes from public.admin_config where id = 1) then return new; end if;
  if exists (select 1 from public.group_invites i where i.email = lower(new.email))
     or exists (select 1 from public.match_shares s where s.email = lower(new.email)) then return new; end if;
  update public.access_codes set used_by = new.id, used_email = new.email, used_at = now()
   where code = c and used_by is null and used_at is null;
  if not found then raise exception 'invalid_access_code' using errcode = 'P0001'; end if;
  return new;
end $$;
