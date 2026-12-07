-- Prevent duplicate signups across Ghana Card / ID numbers, phone numbers, email addresses,
-- and payout accounts, and surface all new signups (including unverified/incomplete pros) in
-- the admin dashboard while preserving waitlist gates, Google OAuth, Didit KYC, and CBH hardening.

alter table public.siesie_profiles add column if not exists email text not null default '';

-- Backfill email safely without assuming auth.users has an email column in minimal test schemas.
update public.siesie_profiles p
set email = lower(trim(coalesce(to_jsonb(u)->>'email', u.raw_user_meta_data->>'email', '')))
from auth.users u
where u.id = p.id and p.email = '';

-- Ensure every worker profile has both siesie_workers and siesie_worker_private rows.
insert into public.siesie_workers(id)
select id from public.siesie_profiles where role = 'worker'
on conflict(id) do nothing;

insert into public.siesie_worker_private(id)
select id from public.siesie_workers
on conflict(id) do nothing;

create or replace function siesie_private.norm_phone(raw text) returns text language sql immutable set search_path = '' as $$
  with d as (select regexp_replace(coalesce(raw, ''), '\D', '', 'g') as v)
  select case
    when v ~ '^00233[0-9]{9}$' then '0' || substr(v, 6)
    when v ~ '^233[0-9]{9}$' then '0' || substr(v, 4)
    else v
  end from d;
$$;

create or replace function siesie_private.norm_doc_number(raw text) returns text language sql immutable set search_path = '' as $$
  with c as (
    select upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g')) as v
  )
  select case
    when v in ('', 'DIDITKYC', 'DIDITVERIFIEDID') then ''
    else v
  end from c;
$$;

create or replace function siesie_private.norm_email(raw text) returns text language sql immutable set search_path = '' as $$
  select lower(trim(coalesce(raw, '')));
$$;

create or replace function siesie_private.norm_payout_key(p jsonb) returns text language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p) is distinct from 'object' then ''
    when p->>'type' = 'momo' and siesie_private.norm_phone(p->>'number') <> '' then
      'momo:' || siesie_private.norm_phone(p->>'number')
    when p->>'type' = 'bank' and regexp_replace(coalesce(p->>'number', ''), '\D', '', 'g') <> '' then
      'bank:' || lower(trim(coalesce(p->>'bank', ''))) || ':' || regexp_replace(coalesce(p->>'number', ''), '\D', '', 'g')
    else ''
  end;
$$;

-- Trigger-based uniqueness (with transaction advisory locks) prevents concurrent
-- duplicate signups without breaking migrations on legacy rows. Raises default SQLSTATE P0001
-- so explainDbError() forwards the exact message to the user.
create or replace function siesie_private.enforce_unique_profile() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  norm_p text := siesie_private.norm_phone(new.phone);
  norm_e text := siesie_private.norm_email(new.email);
begin
  if norm_p <> '' then new.phone := norm_p; end if;
  new.email := norm_e;

  if norm_p <> '' and (tg_op = 'INSERT' or siesie_private.norm_phone(old.phone) is distinct from norm_p) then
    perform pg_advisory_xact_lock(hashtext('siesie:phone:' || norm_p));
    if exists(select 1 from public.siesie_profiles where id <> new.id and siesie_private.norm_phone(phone) = norm_p) then
      raise exception 'This phone number is already registered to another account. Log in instead.';
    end if;
  end if;

  if norm_e <> '' and (tg_op = 'INSERT' or siesie_private.norm_email(old.email) is distinct from norm_e) then
    perform pg_advisory_xact_lock(hashtext('siesie:email:' || norm_e));
    if exists(select 1 from public.siesie_profiles where id <> new.id and siesie_private.norm_email(email) = norm_e) then
      raise exception 'This email address is already registered. Log in instead.';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists siesie_profiles_unique on public.siesie_profiles;
create trigger siesie_profiles_unique
  before insert or update of phone, email on public.siesie_profiles
  for each row execute function siesie_private.enforce_unique_profile();

create or replace function siesie_private.enforce_unique_worker_private() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  norm_doc text := siesie_private.norm_doc_number(new.documents->>'number');
  payout_key text := siesie_private.norm_payout_key(new.payout);
  norm_momo text;
begin
  if norm_doc <> '' and (tg_op = 'INSERT' or siesie_private.norm_doc_number(old.documents->>'number') is distinct from norm_doc) then
    perform pg_advisory_xact_lock(hashtext('siesie:doc:' || norm_doc));
    if exists(select 1 from public.siesie_worker_private where id <> new.id and siesie_private.norm_doc_number(documents->>'number') = norm_doc) then
      raise exception 'This Ghana Card or ID number is already registered to another account.';
    end if;
    new.documents := jsonb_set(
      new.documents,
      '{number}',
      to_jsonb(upper(regexp_replace(translate(trim(coalesce(new.documents->>'number', '')), '–—−', '---'), '\s+', '', 'g'))),
      true
    );
  end if;

  if payout_key <> '' and (tg_op = 'INSERT' or siesie_private.norm_payout_key(old.payout) is distinct from payout_key) then
    perform pg_advisory_xact_lock(hashtext('siesie:payout:' || payout_key));
    if exists(select 1 from public.siesie_worker_private where id <> new.id and siesie_private.norm_payout_key(payout) = payout_key) then
      raise exception 'This payout account is already linked to another professional.';
    end if;
    if new.payout->>'type' = 'momo' then
      norm_momo := siesie_private.norm_phone(new.payout->>'number');
      if norm_momo <> '' then
        new.payout := jsonb_set(new.payout, '{number}', to_jsonb(norm_momo), true);
      end if;
    end if;
  end if;

  return new;
end $$;

drop trigger if exists siesie_worker_private_unique on public.siesie_worker_private;
create trigger siesie_worker_private_unique
  before insert or update of documents, payout on public.siesie_worker_private
  for each row execute function siesie_private.enforce_unique_worker_private();

-- Preserve waitlist gate, team invites, Google OAuth metadata, input cleaning, and canonical email/phone.
create or replace function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  r text;
  n text;
  ph text;
  ar text;
  signup_email text := siesie_private.norm_email(coalesce(to_jsonb(new)->>'email', new.raw_user_meta_data->>'email', ''));
  invited boolean;
  raw_name text;
begin
  invited := signup_email <> '' and exists(select 1 from public.siesie_team_invites i where i.email = signup_email);
  if siesie_private.app_mode() = 'waitlist' and not invited then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode = '42501';
  end if;
  r := case when new.raw_user_meta_data->>'role' = 'worker' then 'worker' else 'customer' end;
  raw_name := coalesce(
    nullif(trim(coalesce(new.raw_user_meta_data->>'name', '')), ''),
    nullif(trim(coalesce(new.raw_user_meta_data->>'full_name', '')), ''),
    nullif(split_part(coalesce(signup_email, ''), '@', 1), '')
  );
  n := left(regexp_replace(regexp_replace(trim(coalesce(raw_name, '')), '[[:cntrl:]<>]', '', 'g'), '\s+', ' ', 'g'), 100);
  if length(n) < 2 then n := 'New member'; end if;
  ar := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'area', '')), '[[:cntrl:]<>]', '', 'g'), '\s+', ' ', 'g'), 100);
  ph := left(siesie_private.norm_phone(coalesce(new.raw_user_meta_data->>'phone', '')), 30);
  if ph <> '' and ph !~ '^0[235][0-9]{8}$' then
    raise exception 'Enter a Ghana mobile number, like 024 123 4567.' using errcode = '22023';
  end if;
  insert into public.siesie_profiles(id, role, name, phone, area, early_access, email)
    values(new.id, r, n, ph, ar, invited, left(signup_email, 254));
  if r = 'worker' then
    insert into public.siesie_workers(id) values(new.id) on conflict(id) do nothing;
    insert into public.siesie_worker_private(id) values(new.id) on conflict(id) do nothing;
  end if;
  if invited then
    update public.siesie_team_invites i set used_at = coalesce(i.used_at, now()) where i.email = signup_email;
  end if;
  return new;
end $$;

-- Pre-flight duplicate check before auth.signUp or photo uploads; returns only ok/field/message (no PII).
create or replace function public.siesie_check_signup(input jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  norm_e text := siesie_private.norm_email(input->>'email');
  norm_p text := siesie_private.norm_phone(input->>'phone');
  norm_doc text := siesie_private.norm_doc_number(input->>'ghanaCardNumber');
  payout_key text := siesie_private.norm_payout_key(input->'payout');
begin
  if siesie_private.app_mode() = 'waitlist' and uid is null
    and (norm_e = '' or not exists(select 1 from public.siesie_team_invites i where i.email = norm_e)) then
    return jsonb_build_object('ok', true);
  end if;

  if norm_e <> '' then
    if exists(select 1 from public.siesie_profiles p where (uid is null or p.id <> uid) and siesie_private.norm_email(p.email) = norm_e)
      or exists(select 1 from auth.users u where (uid is null or u.id <> uid) and siesie_private.norm_email(coalesce(to_jsonb(u)->>'email', u.raw_user_meta_data->>'email', '')) = norm_e) then
      return jsonb_build_object('ok', false, 'field', 'email', 'message', 'This email address is already registered. Log in instead.');
    end if;
  end if;

  if norm_p <> '' then
    if exists(select 1 from public.siesie_profiles p where (uid is null or p.id <> uid) and siesie_private.norm_phone(p.phone) = norm_p) then
      return jsonb_build_object('ok', false, 'field', 'phone', 'message', 'This phone number is already registered to another account. Log in instead.');
    end if;
  end if;

  if norm_doc <> '' then
    if exists(select 1 from public.siesie_worker_private wp where (uid is null or wp.id <> uid) and siesie_private.norm_doc_number(wp.documents->>'number') = norm_doc) then
      return jsonb_build_object('ok', false, 'field', 'ghanaCardNumber', 'message', 'This Ghana Card or ID number is already registered to another account.');
    end if;
  end if;

  if payout_key <> '' then
    if exists(select 1 from public.siesie_worker_private wp where (uid is null or wp.id <> uid) and siesie_private.norm_payout_key(wp.payout) = payout_key) then
      return jsonb_build_object('ok', false, 'field', 'payout', 'message', 'This payout account is already linked to another professional.');
    end if;
  end if;

  return jsonb_build_object('ok', true);
end $$;

-- Update worker_view (left join so incomplete pros always appear) and siesie_full_snapshot()
-- (public.siesie_snapshot() remains the waitlist gate from 202611180001).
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
    'payout',case when own.yes then coalesce(nullif(priv.payout,'{}'::jsonb),'{"type":"momo","network":"mtn","number":"","name":""}'::jsonb) else '{"type":"momo","network":"mtn","number":"","name":""}'::jsonb end,
    'ghanaCard',case when own.yes then priv.documents else null end,
    'rating',stats.rating,'reviewCount',stats.reviews,'jobsDone',stats.done
  )
  || case when own.yes and nullif(p.email,'') is not null then jsonb_build_object('email',p.email) else '{}'::jsonb end
  || case when p.avatar like 'storage://siesie-portfolio/%' then jsonb_build_object('avatar',p.avatar) else '{}'::jsonb end
  || case when (w.data->>'serviceRadiusKm') is not null then jsonb_build_object('serviceRadiusKm',(w.data->>'serviceRadiusKm')::numeric) else '{}'::jsonb end
  || case when jsonb_typeof(w.data->'serviceCenter')='object' and (w.data#>>'{serviceCenter,lat}') is not null and (w.data#>>'{serviceCenter,lng}') is not null
      then jsonb_build_object('serviceCenter',jsonb_build_object('lat',round((w.data#>>'{serviceCenter,lat}')::numeric,2),'lng',round((w.data#>>'{serviceCenter,lng}')::numeric,2)))
      else '{}'::jsonb end
  from public.siesie_profiles p
  left join public.siesie_worker_private priv on priv.id=p.id
  cross join lateral (select coalesce(p.id=auth.uid(),false) or siesie_private.is_admin() as yes) own
  cross join lateral (
    select round(avg((j.data#>>'{customerReview,rating}')::numeric) filter (where j.status in ('confirmed','closed')),1) as rating,
      count(*) filter (where j.data ? 'customerReview') as reviews,
      count(*) filter (where j.status in ('confirmed','closed') and j.data#>>'{dispute,resolution,outcome}' is distinct from 'refund') as done
    from public.siesie_jobs j where j.worker_id=w.id
  ) stats
  where p.id=w.id;
$$;

create or replace function siesie_private.siesie_full_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',p.id,'name',p.name,
      'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,
      'email',case when p.id=auth.uid() or siesie_private.is_admin() then nullif(p.email,'') else null end,
      'area',p.area,'joinedAt',p.created_at,
      'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,
      'avatar',case when siesie_private.can_see_avatar(p.id::text) then p.avatar else null end,
      'completedBookings',(select count(*) from public.siesie_jobs j where j.customer_id=p.id and j.status in ('confirmed','closed'))
    )) order by p.created_at desc) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()) or exists(select 1 from public.siesie_conversations c where c.customer_id=p.id and c.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w) order by p.created_at desc) from public.siesie_workers w join public.siesie_profiles p on p.id=w.id where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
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

-- Hardened siesie_action & siesie_didit preserving CBH-01..06 + canonical duplicate enforcement.
create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean; card_num text; card_key text; clean_title text;
  sched jsonb; visit_num integer; total_visits integer; visit_note text; next_id text; next_cycle integer; next_date text;
  backup_worker public.siesie_workers;
  norm_phone text; payout_obj jsonb;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if octet_length(input::text)>100000 then raise exception 'Request is too large.'; end if;
  select * into cfg from public.siesie_settings where id;
  if action='read_notices' then
    update public.siesie_notices set read=true where user_id=actor.id; return 'null';
  elsif action='claim_worker_role' then
    if actor.role='admin' then raise exception 'Admin accounts cannot switch to professional accounts.' using errcode='42501'; end if;
    if actor.role='customer' then
      if exists(select 1 from public.siesie_jobs where customer_id=actor.id) then
        raise exception 'This customer account already has bookings. Use a separate Google account to register as a professional.' using errcode='42501';
      end if;
      update public.siesie_profiles set role='worker' where id=actor.id;
    end if;
    insert into public.siesie_workers(id) values(actor.id) on conflict(id) do nothing;
    insert into public.siesie_worker_private(id) values(actor.id) on conflict(id) do nothing;
    return to_jsonb(actor.id);
  elsif action='set_location' then
    if length(trim(coalesce(input->>'area',''))) not between 2 and 100 then raise exception 'Choose a supported area.'; end if;
    loc := null;
    if jsonb_typeof(input->'location')='object' and (input#>>'{location,lat}') is not null and (input#>>'{location,lng}') is not null then
      lat := round((input#>>'{location,lat}')::numeric, 4);
      lng := round((input#>>'{location,lng}')::numeric, 4);
      if lat not between -90 and 90 or lng not between -180 and 180 then raise exception 'Invalid coordinates.'; end if;
      loc := jsonb_build_object('lat',lat,'lng',lng,'area',trim(input->>'area'),'updatedAt',now());
    end if;
    update public.siesie_profiles set area=trim(input->>'area'), location=coalesce(loc, location) where id=actor.id;
    return 'null';
  elsif action='settings' then
    if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
    update public.siesie_settings set commission_pct=(input->>'commissionPct')::numeric, confirm_window_hours=(input->>'confirmWindowHours')::integer where id;
    return 'null';
  elsif action in ('register_worker','update_worker','portfolio','verify_worker','resubmit_verification') then
    wid := case when action='register_worker' then actor.id else (input->>'workerId')::uuid end;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Worker not found.'; end if;
    if action='verify_worker' then
      if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
      if w.verification<>'pending' then raise exception 'This submission has already been reviewed.'; end if;
      select documents into docs from public.siesie_worker_private where id=wid;
      if (input->>'approve')::boolean and (docs->>'frontPhoto' is null or docs->>'selfie' is null) and coalesce(docs->>'provider','')<>'didit' then raise exception 'Both identity photos are required.'; end if;
      if (input->>'approve')::boolean and siesie_private.norm_doc_number(docs->>'number') <> ''
        and exists(select 1 from public.siesie_worker_private priv where priv.id<>wid and siesie_private.norm_doc_number(priv.documents->>'number')=siesie_private.norm_doc_number(docs->>'number')) then
        raise exception 'This Ghana Card or ID number is already registered to another account.';
      end if;
      if not (input->>'approve')::boolean and length(trim(coalesce(input->>'note','')))<10 then raise exception 'Explain what needs correcting.'; end if;
      update public.siesie_workers set verification=case when (input->>'approve')::boolean then 'verified' else 'rejected' end,verification_note=input->>'note' where id=wid;
      insert into public.siesie_notices(user_id,text) values(wid,case when (input->>'approve')::boolean then 'Your profile is verified and visible to customers.' else 'Please update your verification: '||(input->>'note') end);
    else
      if actor.role<>'worker' or actor.id<>wid then raise exception 'You can only edit your own profile.' using errcode='42501'; end if;
      if action='portfolio' then
        perform siesie_private.check_photos(jsonb_build_array(input->'photo'),'portfolio','siesie-portfolio');
        update public.siesie_workers set data=jsonb_set(data,'{portfolio}',jsonb_build_array(input->'photo')||coalesce(data->'portfolio','[]')) where id=wid;
      elsif action='resubmit_verification' then
        if w.verification not in ('rejected','not_submitted') then raise exception 'This submission is already under review.'; end if;
      else
        if action='register_worker' and w.verification not in ('not_submitted','rejected') then raise exception 'Your profile has already been submitted.'; end if;
        d := w.data || (select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(input) where key in ('services','areas','baseArea','bio','pricing','availability','yearsExperience','serviceRadiusKm','serviceCenter'));
        if jsonb_typeof(d->'serviceCenter')='object' and (d#>>'{serviceCenter,lat}') is not null and (d#>>'{serviceCenter,lng}') is not null then
          d := jsonb_set(d,'{serviceCenter}',jsonb_build_object('lat',round((d#>>'{serviceCenter,lat}')::numeric,2),'lng',round((d#>>'{serviceCenter,lng}')::numeric,2)));
        end if;
        perform siesie_private.check_worker(d);
        payout_obj := input->'payout';
        if coalesce(payout_obj->>'type','')='momo' then
          payout_obj := jsonb_set(payout_obj,'{number}',to_jsonb(siesie_private.norm_phone(payout_obj->>'number')),true);
        end if;
        if coalesce(payout_obj->>'type','') not in ('momo','bank') or length(trim(coalesce(payout_obj->>'name','')))<2 or coalesce(payout_obj->>'number','') !~ '^[+0-9]{6,20}$' then raise exception 'Complete your payout details.'; end if;
        update public.siesie_workers set data=d where id=wid;
        insert into public.siesie_worker_private(id,payout) values(wid,payout_obj)
          on conflict(id) do update set payout=excluded.payout;
        if action='register_worker' then
          norm_phone := siesie_private.norm_phone(input->>'phone');
          if length(trim(coalesce(input->>'name','')))<2 or norm_phone !~ '^0[235][0-9]{8}$' then raise exception 'Add a valid name and Ghana phone number.'; end if;
          update public.siesie_profiles set name=regexp_replace(regexp_replace(trim(input->>'name'),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),phone=norm_phone,area=input->>'baseArea' where id=wid;
        end if;
      end if;
      if action in ('register_worker','resubmit_verification') then
        select documents into docs from public.siesie_worker_private where id=wid;
        card_key := nullif(siesie_private.norm_doc_number(input->>'ghanaCardNumber'),'');
        if card_key is not null then
          card_num := regexp_replace(upper(regexp_replace(translate(trim(coalesce(input->>'ghanaCardNumber','')),'–—−','---'),'\s+','','g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
        else
          card_num := null;
        end if;
        if card_key is not null and exists(select 1 from public.siesie_worker_private priv where priv.id<>wid and siesie_private.norm_doc_number(priv.documents->>'number')=card_key) then
          raise exception 'This Ghana Card or ID number is already registered to another account.';
        end if;
        if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then
          if coalesce(card_num,'') !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
          docs := coalesce(docs,'{}') || jsonb_strip_nulls(jsonb_build_object('number',card_num,'submittedAt',now(),'frontPhoto',input->>'frontPhoto','selfie',input->>'selfie'));
          perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',docs->>'frontPhoto'),jsonb_build_object('src',docs->>'selfie')),'verification');
        else
          if card_num is not null and card_num !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
          docs := coalesce(docs,'{}') || jsonb_strip_nulls(jsonb_build_object(
            'provider','didit',
            'number',coalesce(card_num,docs->>'number','Didit KYC'),
            'submittedAt',coalesce(docs->>'submittedAt',now()::text)
          ));
        end if;
        insert into public.siesie_worker_private(id,documents) values(wid,docs)
          on conflict(id) do update set documents=excluded.documents;
        if w.verification <> 'verified' then
          update public.siesie_workers set verification='pending',verification_note=null where id=wid;
        end if;
      end if;
    end if;
    return to_jsonb(wid);
  elsif action='request_booking' then
    if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
    select * into w from public.siesie_workers where id=(input->>'workerId')::uuid and verification='verified' for share;
    covers := w.id is not null and (w.data->'services' ? (input->>'service')) is true and (
      (w.data->'areas' ? (input->>'area')) is true or (
        jsonb_typeof(input->'location')='object' and jsonb_typeof(w.data->'serviceCenter')='object'
        and siesie_private.haversine_km((w.data#>>'{serviceCenter,lat}')::numeric,(w.data#>>'{serviceCenter,lng}')::numeric,(input#>>'{location,lat}')::numeric,(input#>>'{location,lng}')::numeric) <= coalesce((w.data->>'serviceRadiusKm')::numeric, 15)
      )
    );
    if not covers then raise exception 'Choose a verified worker who covers this service and area.'; end if;
    jid := input->>'id';
    clean_title := regexp_replace(regexp_replace(trim(coalesce(input->>'title','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
    if coalesce(jid,'') !~ '^SS-[A-Z0-9-]{12,36}$' or length(clean_title) not between 4 and 200 or length(trim(coalesce(input->>'scope',''))) not between 20 and 4000 or length(trim(coalesce(input->>'address',''))) not between 4 and 500 or coalesce((input->>'preferredDate')::date,'1900-01-01')<current_date then raise exception 'Complete the job title, details, address and date.'; end if;
    perform siesie_private.check_photos(coalesce(input->'photos','[]'),'jobs/'||jid);
    d := (select jsonb_object_agg(key,value) from jsonb_each(input) where key in ('service','scope','area','address','preferredDate','photos'))
      || jsonb_build_object('title',clean_title);
    if jsonb_typeof(input->'schedule')='object' and coalesce(input#>>'{schedule,frequency}','') in ('once','daily','weekly','biweekly','monthly') then
      d := d || jsonb_build_object('schedule',jsonb_build_object(
        'frequency',input#>>'{schedule,frequency}',
        'daysOfWeek',coalesce(input#>'{schedule,daysOfWeek}','[]'::jsonb),
        'timeSlot',coalesce(input#>>'{schedule,timeSlot}','morning'),
        'cycleNumber',greatest(coalesce((input#>>'{schedule,cycleNumber}')::integer,1),1),
        'visitsPerCycle',least(greatest(coalesce((input#>>'{schedule,visitsPerCycle}')::integer,1),1),31),
        'completedVisits','[]'::jsonb,
        'skippedDates','[]'::jsonb,
        'paused',false
      ));
    end if;
    if input ? 'autoBackupMatch' and jsonb_typeof(input->'autoBackupMatch')='boolean' then
      d := d || jsonb_build_object('autoBackupMatch',input->'autoBackupMatch');
    end if;
    if input ? 'repeatBooking' and jsonb_typeof(input->'repeatBooking')='boolean' then
      d := d || jsonb_build_object('repeatBooking',input->'repeatBooking');
    end if;
    if jsonb_typeof(input->'location')='object' and (input#>>'{location,lat}') is not null and (input#>>'{location,lng}') is not null then
      lat := round((input#>>'{location,lat}')::numeric, 4);
      lng := round((input#>>'{location,lng}')::numeric, 4);
      if lat between -90 and 90 and lng between -180 and 180 then
        d := d || jsonb_build_object('location',jsonb_build_object('lat',lat,'lng',lng,'area',coalesce(input#>>'{location,area}',input->>'area')));
      end if;
    end if;
    d := d || jsonb_build_object('events',jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Booking requested')));
    insert into public.siesie_jobs(id,customer_id,worker_id,data) values(jid,actor.id,w.id,d);
    insert into public.siesie_notices(user_id,text,job_id) values(w.id,'New booking request: '||clean_title,jid);
    return to_jsonb(jid);
  end if;
  select * into j from public.siesie_jobs where id=jid for update;
  if j.id is null or actor.id not in (j.customer_id,j.worker_id) then raise exception 'Booking unavailable.' using errcode='42501'; end if;
  d := j.data; next_status := j.status; other := case when actor.id=j.customer_id then j.worker_id else j.customer_id end;
  if action='cancel' and actor.id=j.customer_id and j.status in ('requested','quoted') then next_status:='cancelled'; event:='Request withdrawn';
  elsif action='switch_backup_worker' and actor.id=j.customer_id and j.status='requested' then
    select * into backup_worker from public.siesie_workers where id=(input->>'backupWorkerId')::uuid and verification='verified' for share;
    if backup_worker.id is null or backup_worker.id=j.worker_id or (backup_worker.data->'services' ? (j.data->>'service')) is not true then
      raise exception 'Choose a verified backup professional in this service.';
    end if;
    update public.siesie_jobs set worker_id=backup_worker.id,
      data=jsonb_set(d,'{events}',coalesce(d->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Switched request to verified backup pro')))
      where id=jid;
    insert into public.siesie_notices(user_id,text,job_id) values(backup_worker.id,'Fast-quote backup request: “'||coalesce(j.data->>'title',jid)||'”.',jid);
    return 'null';
  elsif action='log_recurring_visit' and actor.id=j.worker_id and j.status='in_progress' then
    sched := d->'schedule';
    if jsonb_typeof(sched)<>'object' or coalesce(sched->>'frequency','once')='once' then raise exception 'This booking is a one-time job.'; end if;
    visit_note := left(regexp_replace(trim(coalesce(input->>'note','Scheduled maintenance visit completed.')),'[[:cntrl:]]','','g'),400);
    if visit_note='' then visit_note := 'Scheduled maintenance visit completed.'; end if;
    visit_num := jsonb_array_length(coalesce(sched->'completedVisits','[]'::jsonb)) + 1;
    total_visits := greatest(coalesce((sched->>'visitsPerCycle')::integer,1),1);
    sched := jsonb_set(sched,'{completedVisits}',coalesce(sched->'completedVisits','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
      'id','vis_'||substr(replace(gen_random_uuid()::text,'-',''),1,10),
      'date',current_date::text,
      'note',visit_note,
      'at',now(),
      'byWorkerId',actor.id
    )));
    d := jsonb_set(d,'{schedule}',sched);
    event := 'Logged visit '||visit_num||' of '||total_visits||': '||visit_note;
  elsif action='skip_recurring_visit' and actor.id=j.customer_id then
    sched := d->'schedule';
    if jsonb_typeof(sched)<>'object' or coalesce(sched->>'frequency','once')='once' then raise exception 'This booking does not have a recurring schedule.'; end if;
    if coalesce(input->>'dateIso','') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Choose a valid visit date to skip.'; end if;
    if not (coalesce(sched->'skippedDates','[]'::jsonb) ? (input->>'dateIso')) then
      sched := jsonb_set(sched,'{skippedDates}',coalesce(sched->'skippedDates','[]'::jsonb)||jsonb_build_array(input->>'dateIso'));
      d := jsonb_set(d,'{schedule}',sched);
    end if;
    event := 'Skipped scheduled visit on '||(input->>'dateIso');
  elsif action='toggle_recurring_pause' and actor.id=j.customer_id then
    sched := d->'schedule';
    if jsonb_typeof(sched)<>'object' or coalesce(sched->>'frequency','once')='once' then raise exception 'This booking does not have a recurring schedule.'; end if;
    sched := jsonb_set(sched,'{paused}',to_jsonb(not coalesce((sched->>'paused')::boolean,false)));
    d := jsonb_set(d,'{schedule}',sched);
    event := case when (sched->>'paused')::boolean then 'Paused recurring maintenance schedule' else 'Resumed recurring maintenance schedule' end;
  elsif action='renew_recurring_cycle' and actor.id=j.customer_id then
    sched := d->'schedule';
    if jsonb_typeof(sched)<>'object' or coalesce(sched->>'frequency','once')='once' then raise exception 'Only recurring maintenance plans can be renewed as a cycle.'; end if;
    next_id := input->>'nextId';
    if coalesce(next_id,'') !~ '^SS-[A-Z0-9-]{12,36}$' then raise exception 'Invalid renewal booking identifier.'; end if;
    next_cycle := coalesce((sched->>'cycleNumber')::integer,1) + 1;
    next_date := (current_date + 1)::text;
    amount := coalesce((d#>>'{quote,amount}')::numeric,(d#>>'{payment,amount}')::numeric,250);
    clean_title := regexp_replace(coalesce(d->>'title','Recurring maintenance'),' · Cycle #\d+$','')||' · Cycle #'||next_cycle;
    sched := sched || jsonb_build_object('cycleNumber',next_cycle,'completedVisits','[]'::jsonb,'skippedDates','[]'::jsonb,'paused',false);
    insert into public.siesie_jobs(id,customer_id,worker_id,status,data)
    values(next_id,j.customer_id,j.worker_id,'quoted',jsonb_strip_nulls(jsonb_build_object(
      'service',d->>'service',
      'title',clean_title,
      'scope',d->>'scope',
      'address',d->>'address',
      'area',d->>'area',
      'location',d->'location',
      'preferredDate',next_date,
      'photos',coalesce(d->'photos','[]'::jsonb),
      'quote',jsonb_build_object('amount',amount,'date',next_date,'note','Recurring '||(sched->>'frequency')||' maintenance plan (Cycle #'||next_cycle||').','at',now(),'commissionPct',coalesce((d#>>'{quote,commissionPct}')::numeric,cfg.commission_pct)),
      'schedule',sched,
      'repeatBooking',true,
      'events',jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Renewed recurring maintenance plan for Cycle #'||next_cycle))
    )));
    insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,'Customer renewed Cycle #'||next_cycle||' for “'||clean_title||'”.',next_id);
    return to_jsonb(next_id);
  elsif action='accept' and actor.id=j.worker_id and j.status='requested' then
    if not exists(select 1 from public.siesie_workers where id=actor.id and verification='verified') then raise exception 'Verification is required before accepting jobs.'; end if;
    amount := round((input->>'amount')::numeric,2);
    if amount is null or amount not between 0.01 and 1000000 or coalesce((input->>'date')::date,'1900-01-01')<current_date then raise exception 'Enter a valid price and start date.'; end if;
    d := d || jsonb_build_object('quote',jsonb_build_object('amount',amount,'date',input->>'date','note',left(input->>'note',600),'at',now(),'commissionPct',cfg.commission_pct));
    next_status:='quoted'; event:='Quote received. Pay to confirm the booking.';
  elsif action='decline' and actor.id=j.worker_id and j.status='requested' then
    next_status:='declined'; event:='Request declined'; d:=d||jsonb_build_object('declineReason',left(input->>'reason',600));
  elsif action='complete' and actor.id=j.worker_id and j.status='in_progress' then
    perform siesie_private.check_photos(coalesce(input->'photos','[]'),'jobs/'||jid);
    d:=d||jsonb_build_object('completedAt',now(),'completionNote',left(input->>'note',1200),'completionPhotos',input->'photos','confirmBy',now()+make_interval(hours=>cfg.confirm_window_hours));
    next_status:='completed'; event:='Work marked complete. Please check the work.';
  elsif action='confirm' and actor.id=j.customer_id and j.status='completed' then
    amount:=(d#>>'{payment,amount}')::numeric;
    if amount is null then raise exception 'A verified payment is required.'; end if;
    d:=d||jsonb_build_object('confirmedAt',now(),'payout',jsonb_build_object('reference',gen_random_uuid(),'gross',amount,'commission',round(amount*(d#>>'{quote,commissionPct}')::numeric/100,2),'net',amount-round(amount*(d#>>'{quote,commissionPct}')::numeric/100,2),'destination','Verified payout account','status','queued','queuedAt',now()));
    next_status:='confirmed'; event:='Customer confirmed completion. Payout queued.';
  elsif action='dispute' and actor.id=j.customer_id and j.status in ('in_progress','completed') then
    if coalesce(input->>'reason','') not in ('unfinished','poor_quality','damage','no_show','other') or length(trim(coalesce(input->>'details',''))) not between 15 and 4000 then raise exception 'Choose a reason and explain the problem.'; end if;
    perform siesie_private.check_photos(coalesce(input->'evidence','[]'),'jobs/'||jid);
    d:=d||jsonb_build_object('dispute',jsonb_build_object('reason',input->>'reason','details',input->>'details','evidence',input->'evidence','openedAt',now()));
    next_status:='disputed'; event:='A dispute was opened. Payment release is paused.';
  elsif action='dispute_response' and actor.id=j.worker_id and j.status='disputed' then
    if length(trim(coalesce(input->>'text',''))) not between 15 and 4000 then raise exception 'Explain your side in at least 15 characters.'; end if;
    perform siesie_private.check_photos(coalesce(input->'evidence','[]'),'jobs/'||jid);
    d:=jsonb_set(d,'{dispute,workerResponse}',jsonb_build_object('text',input->>'text','evidence',input->'evidence','at',now())); event:='Worker responded to the dispute';
  elsif action='review' and j.status in ('confirmed','closed') then
    if coalesce(input->>'rating','') !~ '^[1-5]$' then raise exception 'Choose a rating from 1 to 5.'; end if;
    event:=case when actor.id=j.customer_id then 'customerReview' else 'workerReview' end;
    if d ? event then raise exception 'You already reviewed this booking.'; end if;
    d:=d||jsonb_build_object(event,jsonb_build_object('rating',(input->>'rating')::integer,'text',left(input->>'text',2000),'at',now())); event:='Review posted';
  else raise exception 'This action is not allowed for this booking.' using errcode='42501';
  end if;
  d:=jsonb_set(d,'{events}',coalesce(d->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by',actor.role,'text',event)));
  update public.siesie_jobs set data=d,status=next_status where id=jid;
  insert into public.siesie_notices(user_id,text,job_id) values(other,event,jid);
  return 'null';
end $$;

create or replace function public.siesie_didit(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  wid uuid;
  w public.siesie_workers;
  p public.siesie_profiles;
  docs jsonb;
  st text;
  doc_type text;
  doc_num text;
  verified_name text;
  reason text;
  sid text := nullif(trim(coalesce(input->>'sessionId','')),'');
begin
  if action='record_session' then
    wid := (input->>'workerId')::uuid;
    if sid is not null and exists(select 1 from public.siesie_worker_private where id<>wid and documents->>'diditSessionId'=sid) then
      raise exception 'This verification session belongs to another account.' using errcode='42501';
    end if;
    select * into p from public.siesie_profiles where id=wid for update;
    if p.id is null then raise exception 'Account not found.'; end if;
    if p.role='customer' and not exists(select 1 from public.siesie_jobs where customer_id=wid) then
      update public.siesie_profiles set role='worker' where id=wid;
    elsif p.role<>'worker' then
      raise exception 'Professional account required.' using errcode='42501';
    end if;
    insert into public.siesie_workers(id) values(wid) on conflict(id) do nothing;
    insert into public.siesie_worker_private(id) values(wid) on conflict(id) do nothing;
    select * into w from public.siesie_workers where id=wid for update;
    select documents into docs from public.siesie_worker_private where id=wid;
    docs := coalesce(docs,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'provider','didit',
      'diditSessionId',sid,
      'diditUrl',input->>'sessionUrl',
      'workflowId',input->>'workflowId',
      'diditStatus',coalesce(input->>'status','In Progress'),
      'number',coalesce(docs->>'number','Didit KYC'),
      'submittedAt',coalesce(docs->>'submittedAt',now()::text)
    ));
    update public.siesie_worker_private set documents=docs where id=wid;
    if w.verification='not_submitted' then
      update public.siesie_workers set verification='pending',verification_note='Didit identity verification in progress.' where id=wid;
    end if;
    return jsonb_build_object('workerId',wid,'sessionId',sid,'verification',(select verification from public.siesie_workers where id=wid));

  elsif action='get_session' then
    wid := (input->>'workerId')::uuid;
    select * into w from public.siesie_workers where id=wid;
    if w.id is null then raise exception 'Professional account not found.'; end if;
    select documents into docs from public.siesie_worker_private where id=wid;
    return jsonb_build_object(
      'workerId',w.id,
      'verification',w.verification,
      'sessionId',docs->>'diditSessionId',
      'diditStatus',docs->>'diditStatus',
      'documents',coalesce(docs,'{}'::jsonb)
    );

  elsif action='apply_decision' then
    if (input->>'workerId') is not null and (input->>'workerId') ~ '^[0-9a-fA-F-]{36}$' then
      wid := (input->>'workerId')::uuid;
    else
      select id into wid from public.siesie_worker_private where documents->>'diditSessionId' = sid limit 1;
    end if;
    if wid is null then raise exception 'No professional found for this Didit verification session.'; end if;
    if sid is not null and exists(select 1 from public.siesie_worker_private where id<>wid and documents->>'diditSessionId'=sid) then
      raise exception 'This verification session belongs to another account.' using errcode='42501';
    end if;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Professional account not found.'; end if;
    select * into p from public.siesie_profiles where id=wid;
    select documents into docs from public.siesie_worker_private where id=wid;

    st := coalesce(input->>'diditStatus','In Progress');
    doc_type := nullif(trim(coalesce(input->>'documentType','')),'');
    doc_num := nullif(siesie_private.norm_doc_number(input->>'documentNumber'),'');
    verified_name := nullif(trim(coalesce(input->>'fullName','')),'');
    reason := nullif(trim(coalesce(input->>'reason','')),'');

    if doc_num is not null and exists(
      select 1 from public.siesie_worker_private priv
      where priv.id<>wid
        and siesie_private.norm_doc_number(priv.documents->>'number')=doc_num
    ) then
      raise exception 'This Ghana Card or ID number is already registered to another account.';
    end if;

    docs := coalesce(docs,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'provider','didit',
      'diditSessionId',coalesce(sid,docs->>'diditSessionId'),
      'diditStatus',st,
      'documentType',coalesce(doc_type,docs->>'documentType','Government ID'),
      'number',coalesce(
        case when doc_num is not null then upper(regexp_replace(translate(trim(coalesce(input->>'documentNumber','')), '–—−', '---'), '\s+', '', 'g')) end,
        nullif(docs->>'number','Didit KYC'),
        'Didit Verified ID'
      ),
      'verifiedName',coalesce(verified_name,docs->>'verifiedName'),
      'submittedAt',coalesce(docs->>'submittedAt',now()::text),
      'verifiedAt',case when st='Approved' then coalesce(docs->>'verifiedAt',now()::text) else docs->>'verifiedAt' end
    ));
    update public.siesie_worker_private set documents=docs where id=wid;

    if st='Approved' then
      if w.verification <> 'verified' then
        update public.siesie_workers
          set verification='verified',
              verification_note='Verified automatically by Didit ('||coalesce(doc_type,'Government ID')||').'
          where id=wid;
        insert into public.siesie_notices(user_id,text)
          values(wid,'Your identity has been verified via Didit. Your profile is now live and visible to customers.');
        perform siesie_private.notify_admins(
          coalesce(p.name,'A professional')||' was verified via Didit ID verification ('||coalesce(doc_type,'Government ID')||') and is now live on the dashboard.',
          null
        );
      end if;
    elsif st in ('Declined','Expired','Abandoned') then
      if w.verification <> 'verified' then
        update public.siesie_workers
          set verification='rejected',
              verification_note=coalesce(reason,'Didit could not verify your identity document. Please start a new Didit verification session.')
          where id=wid;
        insert into public.siesie_notices(user_id,text)
          values(wid,'Didit identity verification was not approved: '||coalesce(reason,'Please retry with a clear government ID and live selfie.'));
      end if;
    elsif st in ('In Progress','In Review') and w.verification='not_submitted' then
      update public.siesie_workers
        set verification='pending',
            verification_note='Didit identity verification in progress.'
        where id=wid;
    end if;

    return jsonb_build_object(
      'workerId',wid,
      'verification',(select verification from public.siesie_workers where id=wid),
      'diditStatus',st,
      'sessionId',coalesce(sid,docs->>'diditSessionId')
    );
  end if;

  raise exception 'Unknown Didit action.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;
revoke all on function public.siesie_didit(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_didit(text,jsonb) to service_role;
revoke all on function public.siesie_check_signup(jsonb) from public;
grant execute on function public.siesie_check_signup(jsonb) to anon,authenticated;
