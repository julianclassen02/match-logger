-- Delete my own account: everything the person owns goes with it. Lineup read costs are kept for the usage total, without the email.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); mail text; mine uuid[];
begin
  if me is null then raise exception 'not_signed_in'; end if;
  select lower(u.email) into mail from auth.users u where u.id = me;
  if not found then raise exception 'not_signed_in'; end if;
  mine := array(select g.id from public.groups g where g.owner_id = me);
  delete from public.groups where owner_id = me;
  update public.matches m set group_ids = array(select x from unnest(m.group_ids) x where x <> all(mine)) where m.group_ids && mine and m.user_id <> me;
  delete from public.group_invites where email = mail;
  delete from public.match_shares where email = mail;
  update public.lineup_reads set email = 'deleted account' where user_id = me;
  update public.access_codes set used_email = null where used_by = me;
  delete from public.matches where user_id = me;
  delete from auth.users where id = me;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
