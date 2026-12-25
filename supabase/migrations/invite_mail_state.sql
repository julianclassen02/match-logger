-- Server only. How many invite emails this sender can still send today, and how many people on this group or log still wait for one.
create or replace function public.invite_mail_state(ref_id uuid, uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'left', greatest(0, least(20 - (select count(*) from public.invite_emails e where e.sender = uid and e.sent_at > now() - interval '1 day'),
                              50 - (select count(*) from public.invite_emails e where e.sent_at > now() - interval '1 day'))),
    'waiting', (select count(*) from (select i.email from public.group_invites i where i.group_id = ref_id union select s.email from public.match_shares s where s.match_id = ref_id) v
      where not exists (select 1 from auth.users u where lower(u.email) = v.email)
        and not exists (select 1 from public.invite_emails e where e.ref = ref_id and e.mail_hash = encode(sha256(convert_to(v.email, 'UTF8')), 'hex'))));
$$;
revoke execute on function public.invite_mail_state(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invite_mail_state(uuid, uuid) to service_role;
