-- Deleting an account needs the password and a 6-digit code sent to the account's email. Codes last 15 minutes and 5 tries; only a hash is kept.
create table if not exists public.delete_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  tries integer not null default 0,
  sent timestamptz[] not null default '{}'
);
alter table public.delete_codes enable row level security;
revoke all on public.delete_codes from anon, authenticated;
grant select, insert, update, delete on public.delete_codes to service_role;

-- Server only: stores a new code. One a minute, 5 a day.
create or replace function public.save_delete_code(uid uuid, code text) returns text
language plpgsql security definer set search_path = '' as $$
declare s timestamptz[];
begin
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 7));
  s := array(select x from public.delete_codes d, unnest(d.sent) x where d.user_id = uid and x > now() - interval '1 day');
  if exists (select 1 from unnest(s) x where x > now() - interval '1 minute') then return 'wait'; end if;
  if cardinality(s) >= 5 then return 'limit'; end if;
  insert into public.delete_codes (user_id, code_hash, expires_at, tries, sent)
    values (uid, encode(sha256(convert_to(uid::text || code, 'UTF8')), 'hex'), now() + interval '15 minutes', 0, s || now())
    on conflict (user_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at, tries = 0, sent = excluded.sent;
  return 'ok';
end $$;
revoke execute on function public.save_delete_code(uuid, text) from public, anon, authenticated;
grant execute on function public.save_delete_code(uuid, text) to service_role;

-- Called by the signed-in person with the code from the email.
create or replace function public.delete_account_with_code(code text) returns text
language plpgsql security definer set search_path = '' as $$
declare d public.delete_codes;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into d from public.delete_codes c where c.user_id = auth.uid() for update;
  if not found or d.expires_at < now() or d.tries >= 5 then return 'expired'; end if;
  if d.code_hash <> encode(sha256(convert_to(auth.uid()::text || coalesce(code, ''), 'UTF8')), 'hex') then
    update public.delete_codes set tries = tries + 1 where user_id = auth.uid();
    return case when d.tries >= 4 then 'expired' else 'wrong' end;
  end if;
  perform public.delete_my_account();
  return 'ok';
end $$;
revoke execute on function public.delete_account_with_code(text) from public, anon;
grant execute on function public.delete_account_with_code(text) to authenticated;

-- No longer callable without the code.
revoke execute on function public.delete_my_account() from authenticated;
