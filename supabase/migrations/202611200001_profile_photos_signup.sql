-- Profile photos for customers and professionals, shown in chat; and stricter sign-up checks.
--
-- Photos. Customers keep theirs in the private bucket (<id>/avatar/), seen only by themselves,
-- admins, and the pros they have a booking or a conversation with. Professionals keep theirs in
-- the public bucket (<id>/avatar/), like their portfolio, because their profile is public.
-- Both buckets already accept only JPEG, PNG and WebP up to 5 MB. The browser re-draws every
-- photo as a square JPEG before upload, which drops EXIF data such as location.

-- Who may see someone's photo: themselves, admins, and the other side of a booking or a conversation.
create function siesie_private.can_see_avatar(owner text) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    owner=auth.uid()::text or siesie_private.is_admin()
    or exists(select 1 from public.siesie_jobs j where (j.customer_id::text=owner and j.worker_id=auth.uid()) or (j.worker_id::text=owner and j.customer_id=auth.uid()))
    or exists(select 1 from public.siesie_conversations c where (c.customer_id::text=owner and c.worker_id=auth.uid()) or (c.worker_id::text=owner and c.customer_id=auth.uid()))
  );
$$;
revoke all on function siesie_private.can_see_avatar(text) from public,anon,authenticated;

-- Private files: as before, plus a customer's photo for the people allowed to see it.
create or replace function public.siesie_can_read_file(path text) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    split_part(path,'/',1)=auth.uid()::text or siesie_private.is_admin() or
    (split_part(path,'/',2)='jobs' and exists(select 1 from public.siesie_jobs j where j.id=split_part(path,'/',3) and auth.uid() in (j.customer_id,j.worker_id))) or
    (split_part(path,'/',2)='avatar' and siesie_private.can_see_avatar(split_part(path,'/',1)))
  );
$$;

-- Professionals may add and remove files in their own public avatar folder, and nowhere else new.
create policy siesie_portfolio_avatar_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
create policy siesie_portfolio_avatar_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
-- Deleting through the storage API needs the row to be visible: owners can see their own avatar files.
-- (Everyone else loads the photo by its public URL, which doesn't read this table.)
create policy siesie_portfolio_avatar_read on storage.objects for select to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');

-- Customers edit their details and photo here; professionals only their photo (the rest of a
-- pro's profile has its own form). A photo must be a file the person uploaded to their own folder.
create or replace function public.siesie_update_profile(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; next_name text; next_phone text; next_area text; next_avatar text; bucket text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid() for update;
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role not in ('customer','worker') then raise exception 'Customer or professional access required.' using errcode='42501'; end if;
  if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from jsonb_object_keys(input) k where k not in ('name','phone','area','avatar') or (actor.role='worker' and k<>'avatar')) then raise exception 'Unexpected profile field.'; end if;
  -- Every field is optional: one that is left out keeps its current value.
  next_name := actor.name; next_phone := actor.phone; next_area := actor.area; next_avatar := actor.avatar;
  if input ? 'name' then
    next_name := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')), '[[:cntrl:]<>]', '', 'g'), '\s+', ' ', 'g');
    if length(next_name) not between 2 and 100 then raise exception 'Enter your full name (2–100 characters).'; end if;
  end if;
  if input ? 'phone' then
    next_phone := regexp_replace(regexp_replace(coalesce(input->>'phone',''), '\D', '', 'g'), '^233', '0');
    if next_phone !~ '^0[235][0-9]{8}$' then raise exception 'Enter a Ghana mobile number, like 024 123 4567.'; end if;
  end if;
  if input ? 'area' then
    next_area := regexp_replace(trim(coalesce(input->>'area','')), '[[:cntrl:]<>]', '', 'g');
    if length(next_area) not between 2 and 100 then raise exception 'Choose your neighbourhood.'; end if;
  end if;
  -- null removes the photo. Customers' photos are private, professionals' public.
  if input ? 'avatar' then
    bucket := case when actor.role='worker' then 'siesie-portfolio' else 'siesie-private' end;
    next_avatar := input->>'avatar';
    if next_avatar is not null and (
      next_avatar !~ ('^storage://' || bucket || '/' || actor.id::text || '/avatar/[A-Za-z0-9-]+\.(jpeg|png|webp)$')
      or not exists(select 1 from storage.objects o where o.bucket_id=bucket and o.name=substring(next_avatar from length('storage://' || bucket || '/')+1))
    ) then raise exception 'Upload your photo before saving.'; end if;
  end if;
  update public.siesie_profiles set name=next_name, phone=next_phone, area=next_area, avatar=next_avatar where id=actor.id;
  return 'null';
end $$;

create or replace function siesie_private.worker_view(w public.siesie_workers) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',w.id,'name',p.name,
    'phone',case when own.yes or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,
    'joinedAt',p.created_at,'verification',w.verification,
    'verificationNote',case when own.yes then w.verification_note else null end,
    'services',coalesce(w.data->'services','[]'),'areas',coalesce(w.data->'areas','[]'),'baseArea',coalesce(w.data->>'baseArea',p.area),'bio',coalesce(w.data->>'bio',''),
    'pricing',coalesce(w.data->'pricing','{"mode":"quote","from":100,"to":500,"unit":"per job"}'),
    'availability',coalesce(w.data->'availability','{"days":[],"note":""}'),'yearsExperience',coalesce(w.data->'yearsExperience','0'),
    'portfolio',coalesce(w.data->'portfolio','[]'),
    'payout',case when own.yes then priv.payout else '{"type":"momo","network":"mtn","number":"","name":""}'::jsonb end,
    'ghanaCard',case when own.yes then priv.documents else null end,
    'rating',stats.rating,'reviewCount',stats.reviews,'jobsDone',stats.done
  )
  -- Public coordinates stay coarsened to two decimal places (about 1.1 km).
  || case when p.avatar like 'storage://siesie-portfolio/%' then jsonb_build_object('avatar',p.avatar) else '{}'::jsonb end
  || case when (w.data->>'serviceRadiusKm') is not null then jsonb_build_object('serviceRadiusKm',(w.data->>'serviceRadiusKm')::numeric) else '{}'::jsonb end
  || case when jsonb_typeof(w.data->'serviceCenter')='object' and (w.data#>>'{serviceCenter,lat}') is not null and (w.data#>>'{serviceCenter,lng}') is not null
      then jsonb_build_object('serviceCenter',jsonb_build_object('lat',round((w.data#>>'{serviceCenter,lat}')::numeric,2),'lng',round((w.data#>>'{serviceCenter,lng}')::numeric,2)))
      else '{}'::jsonb end
  from public.siesie_profiles p
  join public.siesie_worker_private priv on priv.id=p.id
  cross join lateral (select coalesce(p.id=auth.uid(),false) or siesie_private.is_admin() as yes) own
  cross join lateral (
    select round(avg((j.data#>>'{customerReview,rating}')::numeric) filter (where j.status in ('confirmed','closed')),1) as rating,
      count(*) filter (where j.data ? 'customerReview') as reviews,
      count(*) filter (where j.status in ('confirmed','closed') and j.data#>>'{dispute,resolution,outcome}' is distinct from 'refund') as done
    from public.siesie_jobs j where j.worker_id=w.id
  ) stats
  where p.id=w.id;
$$;

-- The snapshot: unchanged except that pros see the photo (and name) of customers they have a booking
-- or a conversation with. Future snapshot changes go here too, never in public.siesie_snapshot().
create or replace function siesie_private.siesie_full_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when siesie_private.can_see_avatar(p.id::text) then p.avatar else null end,
      'completedBookings',(select count(*) from public.siesie_jobs j where j.customer_id=p.id and j.status in ('confirmed','closed'))))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()) or exists(select 1 from public.siesie_conversations c where c.customer_id=p.id and c.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'conversationId',n.conversation_id,'link',n.link,'at',n.created_at,'read',n.read)) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id),
    'feedback',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',f.id,'jobId',f.job_id,'customerId',f.customer_id,'workerId',f.worker_id,'status',f.status,'step',f.step,'rating',f.rating,'answers',f.answers,'sentiment',f.sentiment,'createdAt',f.created_at,'updatedAt',f.updated_at)) order by f.created_at desc)
      from public.siesie_feedback f where f.customer_id=auth.uid() or siesie_private.is_admin()),'[]'),
    'supportCases',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s.id,'reference',s.reference,'customerId',s.customer_id,'workerId',s.worker_id,'jobId',s.job_id,'feedbackId',s.feedback_id,'category',s.category,'summary',s.summary,'urgency',s.urgency,'status',s.status,'resolution',s.resolution,'resolvedAt',s.resolved_at,'createdAt',s.created_at)) order by s.created_at desc)
      from public.siesie_support_cases s where s.customer_id=auth.uid() or siesie_private.is_admin()),'[]'),
    'savedPros',coalesce((select jsonb_agg(jsonb_build_object('workerId',s.worker_id,'createdAt',s.created_at) order by s.created_at desc)
      from public.siesie_saved_pros s where s.customer_id=auth.uid()),'[]'),
    'todos',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',t.id,'title',t.title,'service',t.service,'status',t.status,'createdAt',t.created_at,'doneAt',t.done_at)) order by t.created_at desc)
      from public.siesie_home_todos t where t.customer_id=auth.uid()),'[]'),
    'reminders',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',r.id,'service',r.service,'workerId',r.worker_id,'jobId',r.job_id,'cadence',r.cadence,'nextDue',r.next_due,'createdAt',r.created_at)) order by r.next_due)
      from public.siesie_care_reminders r where r.customer_id=auth.uid()),'[]')
  );
$$;

create or replace function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare r text; n text; ph text; ar text; signup_email text := lower(to_jsonb(new)->>'email'); invited boolean;
begin
  invited := signup_email is not null and exists(select 1 from public.siesie_team_invites i where i.email=signup_email);
  if siesie_private.app_mode()='waitlist' and not invited then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
  r := case when new.raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end;
  -- Whatever a script sends, only clean text is kept: no control characters or angle brackets, single spaces.
  n := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
  if length(n)<2 then n := 'New member'; end if;
  ar := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
  -- A phone number, when given, must be a Ghana mobile number (accounts an admin makes may have none).
  ph := regexp_replace(regexp_replace(coalesce(new.raw_user_meta_data->>'phone',''),'\D','','g'),'^233','0');
  if ph<>'' and ph !~ '^0[235][0-9]{8}$' then raise exception 'Enter a Ghana mobile number, like 024 123 4567.' using errcode='22023'; end if;
  insert into public.siesie_profiles(id,role,name,phone,area,early_access)
    values(new.id,r,n,ph,ar,invited);
  if r='worker' then
    insert into public.siesie_workers(id) values(new.id);
    insert into public.siesie_worker_private(id) values(new.id);
  end if;
  if invited then update public.siesie_team_invites i set used_at=coalesce(i.used_at,now()) where i.email=signup_email; end if;
  return new;
end $$;
