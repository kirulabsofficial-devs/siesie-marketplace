-- Account settings: customers edit their name, phone, neighbourhood and profile photo.
-- The photo is stored in the private bucket under <user id>/avatar/. Only its owner and
-- admins are sent its path, so nobody else is ever asked to sign a URL they cannot read.

alter table public.siesie_profiles add column if not exists avatar text;

-- Customers may add and remove files in their own avatar folder, and nowhere else new.
create policy siesie_private_avatar_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-private' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
create policy siesie_private_avatar_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-private' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');

create function public.siesie_update_profile(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; next_name text; next_phone text; next_area text; next_avatar text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid() for update;
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
  if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from jsonb_object_keys(input) k where k not in ('name','phone','area','avatar')) then raise exception 'Unexpected profile field.'; end if;
  -- Every field is optional: one that is left out keeps its current value.
  next_name := actor.name; next_phone := actor.phone; next_area := actor.area; next_avatar := actor.avatar;
  if input ? 'name' then
    next_name := regexp_replace(trim(coalesce(input->>'name','')), '\s+', ' ', 'g');
    if length(next_name) not between 2 and 100 then raise exception 'Enter your full name (2–100 characters).'; end if;
  end if;
  if input ? 'phone' then
    next_phone := regexp_replace(regexp_replace(coalesce(input->>'phone',''), '\D', '', 'g'), '^233', '0');
    if next_phone !~ '^0[235][0-9]{8}$' then raise exception 'Enter a Ghana mobile number, like 024 123 4567.'; end if;
  end if;
  if input ? 'area' then
    next_area := trim(coalesce(input->>'area',''));
    if length(next_area) not between 2 and 100 then raise exception 'Choose your neighbourhood.'; end if;
  end if;
  -- null removes the photo; a path must be a file the actor uploaded to their own avatar folder.
  if input ? 'avatar' then
    next_avatar := input->>'avatar';
    if next_avatar is not null and (
      next_avatar !~ ('^storage://siesie-private/' || actor.id::text || '/avatar/[A-Za-z0-9-]+\.(jpeg|png|webp)$')
      or not exists(select 1 from storage.objects o where o.bucket_id='siesie-private' and o.name=substring(next_avatar from length('storage://siesie-private/')+1))
    ) then raise exception 'Upload your photo before saving.'; end if;
  end if;
  update public.siesie_profiles set name=next_name, phone=next_phone, area=next_area, avatar=next_avatar where id=actor.id;
  return 'null';
end $$;

-- Snapshot: unchanged from 202611130001_hardening except the customer's own photo path.
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when p.id=auth.uid() or siesie_private.is_admin() then p.avatar else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_update_profile(jsonb) from public,anon;
grant execute on function public.siesie_update_profile(jsonb) to authenticated;
