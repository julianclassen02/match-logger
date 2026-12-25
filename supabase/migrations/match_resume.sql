-- Which device is logging a live match, and when it was last heard from. Another device can only take over after 2 quiet minutes.
create table if not exists public.match_live (
  match_id uuid primary key references public.matches(id) on delete cascade,
  device text not null check (char_length(device) between 8 and 64),
  seen_at timestamptz not null default now()
);
alter table public.match_live enable row level security;
revoke all on public.match_live from anon, authenticated;

-- A match without a device on record comes from an older version of the site: 15 quiet minutes there.
create or replace function public.match_idle(mid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select l.seen_at < now() - interval '2 minutes' from public.match_live l where l.match_id = mid),
    (select m.updated_at < now() - interval '15 minutes' and not exists (select 1 from public.events e where e.match_id = mid and e.created_at > now() - interval '15 minutes')
       from public.matches m where m.id = mid), false);
$$;
revoke execute on function public.match_idle(uuid) from public, anon, authenticated;

-- Sent every 30 seconds by the device that is logging, and before it saves the match after a gap.
create or replace function public.match_ping(mid uuid, dev text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m record; d text; n integer;
begin
  select x.ended_at, x.updated_at into m from public.matches x where x.id = mid and x.user_id = auth.uid();
  if not found then return '{"s":"new"}'::jsonb; end if;
  if m.ended_at is null then insert into public.match_live (match_id, device) values (mid, dev) on conflict (match_id) do nothing; end if;
  select l.device into d from public.match_live l where l.match_id = mid for update;
  if m.ended_at is not null then return jsonb_build_object('s', 'ended', 'other', d is not null and d <> dev, 'u', m.updated_at); end if;
  if d <> dev then return '{"s":"taken"}'::jsonb; end if;
  update public.match_live set seen_at = now() where match_id = mid;
  select count(*) into n from public.events e where e.match_id = mid;
  return jsonb_build_object('s', 'ok', 'n', n);
end $$;

create or replace function public.idle_matches() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(m.id), '[]'::jsonb) from public.matches m where m.user_id = auth.uid() and m.ended_at is null and public.match_idle(m.id);
$$;

create or replace function public.match_resume(mid uuid, dev text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.matches;
begin
  select * into r from public.matches m where m.id = mid and m.user_id = auth.uid() for update;
  if not found then raise exception 'no_match'; end if;
  if r.ended_at is not null then raise exception 'match_ended'; end if;
  perform 1 from public.match_live l where l.match_id = mid for update;
  if not public.match_idle(mid) then raise exception 'still_active'; end if;
  insert into public.match_live (match_id, device) values (mid, dev) on conflict (match_id) do update set device = excluded.device, seen_at = now();
  return to_jsonb(r);
end $$;
revoke execute on function public.match_ping(uuid, text), public.idle_matches(), public.match_resume(uuid, text) from public, anon;
grant execute on function public.match_ping(uuid, text), public.idle_matches(), public.match_resume(uuid, text) to authenticated;
