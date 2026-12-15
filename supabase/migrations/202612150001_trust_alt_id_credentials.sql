-- Trust & verification upgrades:
-- 1. Alternate government IDs (Passport, Driver's License, Voter ID) and Team-Vetted NIA Slip path
--    with registered MoMo name confirmation, optional guarantor, and honest public verification tiers.
-- 2. Certified / Commercial Pro credentials submitted by workers and verified by admins.
-- 3. Cryptographically random 4-digit job arrival PIN (visible only to customer/admin after payment)
--    with server-validated worker check-in (`check_in`) for objective punctuality & no-show protection.
-- 4. Structured review tags (`tags`) and optional job-record review photos (`photos`).

create or replace function siesie_private.norm_doc_number(raw text) returns text language sql immutable set search_path = '' as $$
  with c as (
    select upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g')) as v
  )
  select case
    when v in (
      '', 'DIDITKYC', 'DIDITVERIFIEDID', 'PERSONAKYC', 'PERSONAVERIFIEDID',
      'ADMINVERIFIEDID', 'NIASLIPTEAMCHECK', 'TEAMVIDEOCHECK'
    ) then ''
    else v
  end from c;
$$;

-- Never expose `arrivalPin` to the worker, and never expose it before payment.
create or replace function siesie_private.job_view(j public.siesie_jobs) returns jsonb language sql stable set search_path = '' as $$
  with base as (
    select case
      when j.worker_id=auth.uid() and j.status in ('requested','quoted','declined','cancelled')
        then (j.data - 'location' - 'arrivalPin') || jsonb_build_object('address','Shared after payment')
      when (j.customer_id=auth.uid() or siesie_private.is_admin()) and j.status in ('in_progress','completed','confirmed','disputed','closed')
        then j.data
      else j.data - 'arrivalPin'
    end as d
  )
  select base.d
    || jsonb_build_object('id',j.id,'customerId',j.customer_id,'workerId',j.worker_id,'status',j.status,'createdAt',j.created_at)
  from base;
$$;

-- Preserve all fields from 202612140001_worker_referrals.sql and add safe public `verificationTier`
-- plus verified-only public `credentials` (full credentials visible to the worker and admins).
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
  || case when w.verification='verified' then jsonb_build_object('verificationTier',
      case
        when coalesce(priv.documents->>'docKind','')='nia_slip'
          or coalesce((priv.documents->>'manualOverride')::boolean, false)
          or lower(coalesce(priv.documents->>'documentType','')) in ('nia slip / team check','admin manual check','team video check')
          then 'vetted'
        when coalesce(priv.documents->>'docKind','') in ('passport','drivers_license','voter_id')
          or lower(coalesce(priv.documents->>'documentType','')) ~ '(passport|driver|voter)'
          then 'id'
        else 'ghana_card'
      end
    ) else '{}'::jsonb end
  || case when jsonb_typeof(w.data->'credentials')='array' then jsonb_build_object('credentials',
      case
        when own.yes then w.data->'credentials'
        else coalesce((
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'id', c->>'id',
            'kind', c->>'kind',
            'title', c->>'title',
            'issuer', c->>'issuer',
            'status', c->>'status',
            'verifiedAt', c->>'verifiedAt'
          )))
          from jsonb_array_elements(w.data->'credentials') c
          where c->>'status' = 'verified'
        ), '[]'::jsonb)
      end
    ) else '{}'::jsonb end
  || case when reply.stats is not null then jsonb_build_object('replyStats',reply.stats) else '{}'::jsonb end
  || case when own.yes and nullif(p.email,'') is not null then jsonb_build_object('email',p.email) else '{}'::jsonb end
  || case when own.yes then jsonb_build_object(
      'referralCode',w.referral_code,
      'referredByWorkerId',w.referred_by_worker_id,
      'referralCount',ref.cnt,
      'referredWorkers',ref.list
    ) else '{}'::jsonb end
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
  cross join lateral (select siesie_private.worker_reply_stats(w.id) as stats) reply
  cross join lateral (
    select
      count(*)::int as cnt,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', rw.id,
            'name', rp.name,
            'joinedAt', rp.created_at,
            'verification', rw.verification
          )
          order by rp.created_at desc
        ),
        '[]'::jsonb
      ) as list
    from public.siesie_workers rw
    join public.siesie_profiles rp on rp.id = rw.id
    where rw.referred_by_worker_id = w.id
  ) ref
  where p.id=w.id;
$$;

-- Include structured review tags in public snapshot reviews.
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
      from public.siesie_care_reminders r where r.customer_id=auth.uid()),'[]'),
    'reviews',coalesce((select jsonb_agg(r.review order by r.worker_id, r.at desc) from public.siesie_workers w
      cross join lateral (
        select w.id as worker_id, at.value as at, jsonb_strip_nulls(jsonb_build_object(
          'workerId',w.id,
          'rating',j.data#>'{customerReview,rating}',
          'text',nullif(btrim(j.data#>>'{customerReview,text}'),''),
          'tags',case when jsonb_typeof(j.data#>'{customerReview,tags}')='array' then j.data#>'{customerReview,tags}' else null end,
          'at',at.value,
          'service',case when siesie_private.service_label(j.data->>'service') is not null then j.data->>'service' end,
          'name',case when c.name is null or c.name='New member' then null else nullif(split_part(btrim(c.name),' ',1),'') end)) as review
        from public.siesie_jobs j left join public.siesie_profiles c on c.id=j.customer_id
        cross join lateral (select coalesce(j.data#>>'{customerReview,at}',to_jsonb(j.created_at)#>>'{}') as value) at
        where j.worker_id=w.id and j.data ? 'customerReview'
        order by at.value desc limit 20) r
      where w.verification='verified'),'[]')
  );
$$;

create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean; card_num text; card_key text; clean_title text;
  sched jsonb; visit_num integer; total_visits integer; visit_note text; next_id text; next_cycle integer; next_date text;
  backup_worker public.siesie_workers;
  norm_phone text; payout_obj jsonb;
  has_photos boolean; provider_passed boolean; is_simulated boolean; clean_note text; is_override boolean;
  doc_kind text; doc_label text; raw_doc text; guar_name text; guar_phone text; momo_ok boolean;
  creds jsonb; cred_id text; cred_kind text; cred_title text; cred_issuer text; cred_ref text; cred_photo text;
  clean_tags jsonb; review_obj jsonb; given_pin text; expected_pin text;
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
    perform siesie_private.attach_worker_referral(actor.id, input->>'referralCode');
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
  elsif action in ('register_worker','update_worker','portfolio','verify_worker','resubmit_verification','submit_credential','review_credential') then
    wid := case when action='register_worker' then actor.id else (input->>'workerId')::uuid end;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Worker not found.'; end if;
    if action='verify_worker' then
      if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
      select coalesce(documents,'{}'::jsonb) into docs from public.siesie_worker_private where id=wid;
      clean_note := left(regexp_replace(trim(coalesce(input->>'note','')),'[[:cntrl:]]','','g'), 500);
      if (input->>'approve')::boolean then
        if w.verification='verified' then raise exception 'This worker is already verified.'; end if;
        doc_kind := coalesce(nullif(trim(coalesce(input->>'docKind','')),''), nullif(docs->>'docKind',''), 'ghana_card');
        if doc_kind not in ('ghana_card','passport','drivers_license','voter_id','nia_slip') then
          raise exception 'Choose a supported ID document type.';
        end if;
        raw_doc := nullif(trim(coalesce(input->>'documentNumber', input->>'ghanaCardNumber', '')), '');
        if raw_doc is not null then
          if doc_kind='ghana_card' then
            card_num := regexp_replace(upper(regexp_replace(translate(raw_doc,'–—−','---'),'\s+','','g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
            if card_num !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
          elsif doc_kind in ('passport','drivers_license','voter_id') then
            card_num := upper(regexp_replace(translate(raw_doc,'–—−','---'),'\s+','','g'));
            if card_num !~ '^[A-Z0-9/-]{5,24}$' then raise exception 'Enter a valid document number (5–24 letters or numbers).'; end if;
          else
            card_num := upper(left(regexp_replace(raw_doc,'[[:cntrl:]]','','g'), 30));
          end if;
        else
          card_num := null;
        end if;
        card_key := nullif(siesie_private.norm_doc_number(coalesce(card_num, docs->>'number')), '');
        if card_key is not null and exists(
          select 1 from public.siesie_worker_private priv
          where priv.id<>wid and siesie_private.norm_doc_number(priv.documents->>'number')=card_key
        ) then
          raise exception 'This Ghana Card or ID number is already registered to another account.';
        end if;
        has_photos := (docs->>'frontPhoto' is not null and docs->>'selfie' is not null)
          or (doc_kind='nia_slip' and docs->>'selfie' is not null);
        provider_passed := coalesce(docs->>'provider','') in ('didit','persona')
          and lower(coalesce(docs->>'personaStatus', docs->>'diditStatus', '')) in ('approved','completed','passed');
        is_simulated := coalesce(docs->>'documentType','') = 'Simulated ID';
        is_override := not has_photos and not provider_passed and not is_simulated;
        if is_override and length(clean_note) < 10 then
          raise exception 'Add a short note (at least 10 characters) explaining how you verified this worker.';
        end if;
        doc_label := coalesce(
          nullif(left(trim(coalesce(input->>'documentType','')), 60), ''),
          nullif(docs->>'documentType',''),
          case doc_kind
            when 'passport' then 'Passport'
            when 'drivers_license' then 'Driver''s License'
            when 'voter_id' then 'Voter ID'
            when 'nia_slip' then 'NIA Slip / Team Check'
            else case when is_override and card_num is null then 'Admin manual check' else 'Ghana Card' end
          end
        );
        docs := (docs - 'manualOverride') || jsonb_strip_nulls(jsonb_build_object(
          'provider', case when provider_passed then docs->>'provider' else 'manual' end,
          'docKind', doc_kind,
          'number', coalesce(card_num, nullif(docs->>'number',''), case when doc_kind='nia_slip' then 'NIA Slip / Team Check' else 'Admin Verified ID' end),
          'documentType', doc_label,
          'submittedAt', coalesce(docs->>'submittedAt', now()::text),
          'verifiedAt', now()::text,
          'verifiedByAdminId', actor.id::text,
          'manualOverride', case when is_override then true else null end
        ));
        insert into public.siesie_worker_private(id, documents) values(wid, docs)
          on conflict(id) do update set documents=excluded.documents;
        update public.siesie_workers
          set verification='verified',
              verification_note=coalesce(nullif(clean_note,''), 'Verified by a Siesie admin.')
          where id=wid;
        insert into public.siesie_admin_audit(actor_id, action, details) values(
          actor.id,
          'verify_worker_approve',
          jsonb_build_object(
            'workerId', wid,
            'previousStatus', w.verification,
            'personaStatus', docs->>'personaStatus',
            'docKind', doc_kind,
            'manualOverride', is_override,
            'note', clean_note
          )
        );
        insert into public.siesie_notices(user_id,text) values(wid,'Your profile is verified and visible to customers.');
      else
        if w.verification='rejected' then raise exception 'This submission has already been declined.'; end if;
        if length(clean_note)<10 then raise exception 'Explain what needs correcting.'; end if;
        update public.siesie_workers set verification='rejected',verification_note=clean_note where id=wid;
        insert into public.siesie_admin_audit(actor_id, action, details) values(
          actor.id,
          'verify_worker_decline',
          jsonb_build_object('workerId', wid, 'previousStatus', w.verification, 'note', clean_note)
        );
        insert into public.siesie_notices(user_id,text) values(wid,'Please update your verification: '||clean_note);
      end if;
    elsif action='review_credential' then
      if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
      cred_id := trim(coalesce(input->>'credentialId',''));
      clean_note := left(regexp_replace(trim(coalesce(input->>'note','')),'[[:cntrl:]]','','g'), 300);
      creds := coalesce(w.data->'credentials', '[]'::jsonb);
      if cred_id='' or not exists(select 1 from jsonb_array_elements(creds) c where c->>'id'=cred_id) then
        raise exception 'Credential not found.';
      end if;
      if not (input->>'approve')::boolean and length(clean_note) < 5 then
        raise exception 'Add a short note explaining why this credential was declined.';
      end if;
      creds := (
        select jsonb_agg(
          case when c->>'id'=cred_id then
            (c - 'note') || jsonb_strip_nulls(jsonb_build_object(
              'status', case when (input->>'approve')::boolean then 'verified' else 'rejected' end,
              'verifiedAt', case when (input->>'approve')::boolean then now()::text else null end,
              'note', nullif(clean_note,'')
            ))
          else c end
        )
        from jsonb_array_elements(creds) c
      );
      update public.siesie_workers set data=jsonb_set(data,'{credentials}',coalesce(creds,'[]'::jsonb)) where id=wid;
      insert into public.siesie_admin_audit(actor_id, action, details) values(
        actor.id,
        case when (input->>'approve')::boolean then 'credential_approve' else 'credential_decline' end,
        jsonb_build_object('workerId', wid, 'credentialId', cred_id, 'note', clean_note)
      );
      insert into public.siesie_notices(user_id,text) values(
        wid,
        case when (input->>'approve')::boolean
          then 'Your professional credential was verified and now shows on your profile.'
          else 'Your credential could not be verified: '||clean_note
        end
      );
    else
      if actor.role<>'worker' or actor.id<>wid then raise exception 'You can only edit your own profile.' using errcode='42501'; end if;
      if action='portfolio' then
        perform siesie_private.check_photos(jsonb_build_array(input->'photo'),'portfolio','siesie-portfolio');
        update public.siesie_workers set data=jsonb_set(data,'{portfolio}',jsonb_build_array(input->'photo')||coalesce(data->'portfolio','[]')) where id=wid;
      elsif action='submit_credential' then
        cred_kind := trim(coalesce(input->>'kind',''));
        if cred_kind not in ('energy_commission','nvti_cotvet','business_reg','liability_insurance','trade_cert') then
          raise exception 'Choose a valid credential type.';
        end if;
        cred_title := left(regexp_replace(trim(coalesce(input->>'title','')),'[[:cntrl:]<>]','','g'), 120);
        cred_issuer := nullif(left(regexp_replace(trim(coalesce(input->>'issuer','')),'[[:cntrl:]<>]','','g'), 100), '');
        cred_ref := nullif(left(regexp_replace(trim(coalesce(input->>'reference','')),'[[:cntrl:]<>]','','g'), 60), '');
        cred_photo := nullif(trim(coalesce(input->>'photo','')), '');
        if length(cred_title) < 3 then raise exception 'Enter the certification or license name.'; end if;
        if cred_photo is not null then
          perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src', cred_photo)), 'verification');
        end if;
        creds := coalesce(w.data->'credentials', '[]'::jsonb);
        if jsonb_array_length(creds) >= 6 then raise exception 'You can list up to 6 credentials.'; end if;
        cred_id := 'cred_'||substr(replace(gen_random_uuid()::text,'-',''),1,10);
        creds := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'id', cred_id,
          'kind', cred_kind,
          'title', cred_title,
          'issuer', cred_issuer,
          'reference', cred_ref,
          'photo', cred_photo,
          'status', 'pending',
          'submittedAt', now()::text
        ))) || creds;
        update public.siesie_workers set data=jsonb_set(data,'{credentials}',creds) where id=wid;
        perform siesie_private.notify_admins(actor.name||' submitted a credential for review: '||cred_title, null);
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
          perform siesie_private.attach_worker_referral(wid, input->>'referralCode');
        end if;
      end if;
      if action in ('register_worker','resubmit_verification') then
        select documents into docs from public.siesie_worker_private where id=wid;
        doc_kind := coalesce(nullif(trim(coalesce(input->>'docKind','')),''), 'ghana_card');
        if doc_kind not in ('ghana_card','passport','drivers_license','voter_id','nia_slip') then
          raise exception 'Choose a supported ID document type.';
        end if;
        raw_doc := nullif(trim(coalesce(input->>'documentNumber', input->>'ghanaCardNumber', '')), '');
        if raw_doc is not null then
          if doc_kind='ghana_card' then
            card_num := regexp_replace(upper(regexp_replace(translate(raw_doc,'–—−','---'),'\s+','','g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
          elsif doc_kind in ('passport','drivers_license','voter_id') then
            card_num := upper(regexp_replace(translate(raw_doc,'–—−','---'),'\s+','','g'));
          else
            card_num := upper(left(regexp_replace(raw_doc,'[[:cntrl:]]','','g'), 30));
          end if;
        else
          card_num := null;
        end if;
        card_key := nullif(siesie_private.norm_doc_number(card_num), '');
        if card_key is not null and exists(select 1 from public.siesie_worker_private priv where priv.id<>wid and siesie_private.norm_doc_number(priv.documents->>'number')=card_key) then
          raise exception 'This Ghana Card or ID number is already registered to another account.';
        end if;
        doc_label := case doc_kind
          when 'passport' then 'Passport'
          when 'drivers_license' then 'Driver''s License'
          when 'voter_id' then 'Voter ID'
          when 'nia_slip' then 'NIA Slip / Team Check'
          else 'Ghana Card'
        end;
        momo_ok := coalesce((input->>'momoNameConfirmed')::boolean, false);
        guar_name := nullif(left(regexp_replace(trim(coalesce(input->>'guarantorName','')),'[[:cntrl:]<>]','','g'), 100), '');
        guar_phone := nullif(siesie_private.norm_phone(input->>'guarantorPhone'), '');
        if guar_phone is not null and guar_phone !~ '^0[235][0-9]{8}$' then
          raise exception 'Enter a valid Ghana mobile number for your guarantor.';
        end if;
        if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then
          if doc_kind='ghana_card' then
            if coalesce(card_num,'') !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
            perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',input->>'frontPhoto'),jsonb_build_object('src',input->>'selfie')),'verification');
          elsif doc_kind in ('passport','drivers_license','voter_id') then
            if coalesce(card_num,'') !~ '^[A-Z0-9/-]{5,24}$' then raise exception 'Enter a valid document number (5–24 letters or numbers).'; end if;
            perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',input->>'frontPhoto'),jsonb_build_object('src',input->>'selfie')),'verification');
          else
            if not momo_ok then raise exception 'Confirm that your payout Mobile Money account is registered in your own legal name.'; end if;
            if nullif(input->>'selfie','') is null then raise exception 'Add a clear selfie so our team can verify you.'; end if;
            perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',input->>'selfie')),'verification');
            if nullif(input->>'frontPhoto','') is not null then
              perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',input->>'frontPhoto')),'verification');
            end if;
          end if;
          docs := (coalesce(docs,'{}') - 'manualOverride') || jsonb_strip_nulls(jsonb_build_object(
            'provider','manual',
            'docKind',doc_kind,
            'documentType',doc_label,
            'number',coalesce(card_num, case when doc_kind='nia_slip' then 'NIA Slip / Team Check' else null end),
            'submittedAt',now(),
            'frontPhoto',nullif(input->>'frontPhoto',''),
            'selfie',nullif(input->>'selfie',''),
            'momoNameConfirmed',case when momo_ok then true else null end,
            'guarantorName',guar_name,
            'guarantorPhone',guar_phone
          ));
        else
          if card_num is not null and doc_kind='ghana_card' and card_num !~ '^GHA-[0-9]{9}-[0-9]$' then
            raise exception 'Use the Ghana Card format GHA-123456789-0.';
          end if;
          docs := (coalesce(docs,'{}') - 'manualOverride') || jsonb_strip_nulls(jsonb_build_object(
            'provider','persona',
            'number',coalesce(card_num,docs->>'number','Persona KYC'),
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
      || jsonb_build_object(
        'title',clean_title,
        'arrivalPin',(1000 + floor(random() * 9000))::int::text
      );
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
  elsif action='check_in' and actor.id=j.worker_id and j.status='in_progress' then
    if d->>'checkedInAt' is not null then return 'null'; end if;
    given_pin := regexp_replace(trim(coalesce(input->>'pin','')), '\D', '', 'g');
    expected_pin := coalesce(d->>'arrivalPin', '');
    if expected_pin='' or given_pin <> expected_pin then
      raise exception 'That 4-digit arrival PIN does not match. Ask the customer for the PIN on their booking screen.';
    end if;
    d := d || jsonb_build_object('checkedInAt', now());
    event := 'Worker checked in on site with arrival PIN';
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
      'arrivalPin',(1000 + floor(random() * 9000))::int::text,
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
    clean_tags := null;
    if jsonb_typeof(input->'tags')='array' then
      select coalesce(jsonb_agg(distinct t), '[]'::jsonb) into clean_tags
      from jsonb_array_elements_text(input->'tags') t
      where t in ('on_time','careful','clean_finish','fair_price','great_comms','would_rebook');
      if jsonb_array_length(clean_tags) = 0 then clean_tags := null; end if;
    end if;
    if jsonb_typeof(input->'photos')='array' and jsonb_array_length(input->'photos') > 0 then
      if jsonb_array_length(input->'photos') > 2 then raise exception 'Attach up to 2 photos with a review.'; end if;
      perform siesie_private.check_photos(input->'photos', 'jobs/'||jid);
    end if;
    review_obj := jsonb_strip_nulls(jsonb_build_object(
      'rating',(input->>'rating')::integer,
      'text',left(coalesce(input->>'text',''),2000),
      'tags',clean_tags,
      'photos',case when jsonb_typeof(input->'photos')='array' and jsonb_array_length(input->'photos')>0 then input->'photos' else null end,
      'at',now()
    ));
    d:=d||jsonb_build_object(event, review_obj);
    event:='Review posted';
  else raise exception 'This action is not allowed for this booking.' using errcode='42501';
  end if;
  d:=jsonb_set(d,'{events}',coalesce(d->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by',actor.role,'text',event)));
  update public.siesie_jobs set data=d,status=next_status where id=jid;
  insert into public.siesie_notices(user_id,text,job_id) values(other,event,jid);
  return 'null';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;
