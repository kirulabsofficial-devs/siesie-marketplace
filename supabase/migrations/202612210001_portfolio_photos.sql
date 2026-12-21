-- Photos of a worker's past work: up to 5, and the worker can take them down again.
--
-- 1. A profile can't grow past 5 photos, whichever way one is added. A worker who already had more keeps
--    them, and can add a new one once they are under the limit.
-- 2. A worker removes a photo from their own profile.
-- 3. A worker deletes the files of their own portfolio, so removed photos don't use up their file allowance.

create function siesie_private.limit_portfolio() returns trigger language plpgsql set search_path = '' as $$
declare photos integer := jsonb_array_length(coalesce(new.data->'portfolio','[]'));
begin
  if photos > 5 and photos > jsonb_array_length(coalesce(old.data->'portfolio','[]')) then
    raise exception 'You can show up to 5 photos of your work. Remove one to add another.';
  end if;
  return new;
end $$;
revoke all on function siesie_private.limit_portfolio() from public,anon,authenticated;
create trigger siesie_workers_portfolio_limit before update of data on public.siesie_workers
  for each row execute function siesie_private.limit_portfolio();

-- Only ever the caller's own profile. A photo that is already gone is not an error.
create function public.siesie_remove_portfolio_photo(photo_id text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform siesie_private.assert_access();
  if auth.uid() is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  update public.siesie_workers w set data=jsonb_set(w.data,'{portfolio}',coalesce(
    (select jsonb_agg(p.photo order by p.place) from jsonb_array_elements(w.data->'portfolio') with ordinality as p(photo,place) where p.photo->>'id' is distinct from photo_id),
    '[]'))
  where w.id=auth.uid() and w.data->'portfolio' @> jsonb_build_array(jsonb_build_object('id',photo_id));
end $$;
revoke all on function public.siesie_remove_portfolio_photo(text) from public,anon;
grant execute on function public.siesie_remove_portfolio_photo(text) to authenticated;

-- Deleting through the storage API needs the row to be visible too, as for profile photos (202611200001).
create policy siesie_portfolio_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='portfolio');
create policy siesie_portfolio_read on storage.objects for select to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='portfolio');
