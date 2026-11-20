-- Google OAuth sign-up support for customers and workers, plus automated Didit KYC
-- identity verification for workers and instant admin dashboard notifications when a
-- worker is verified by Didit.

-- 1. Support Google OAuth user metadata (full_name / name / email prefix) on sign-up.
create or replace function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare r text; n text; ph text; ar text; signup_email text := lower(to_jsonb(new)->>'email'); invited boolean; raw_name text;
begin
  invited := signup_email is not null and exists(select 1 from public.siesie_team_invites i where i.email=signup_email);
  if siesie_private.app_mode()='waitlist' and not invited then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
  r := case when new.raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end;
  raw_name := coalesce(
    nullif(trim(coalesce(new.raw_user_meta_data->>'name','')),''),
    nullif(trim(coalesce(new.raw_user_meta_data->>'full_name','')),''),
    nullif(split_part(coalesce(signup_email,''),'@',1),'')
  );
  n := left(regexp_replace(regexp_replace(trim(coalesce(raw_name,'')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
  if length(n)<2 then n := 'New member'; end if;
  ar := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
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

-- 2. Update siesie_action to:
--    - Allow a newly created Google OAuth account (with no customer bookings) to claim the
--      'worker' role (`claim_worker_role`) when signing up as a professional with Google.
--    - Allow `register_worker` without manual ID/portrait photo uploads when verifying via Didit,
--      while preserving photo validation when `frontPhoto` and `selfie` are supplied.
create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean; card_num text;
begin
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
        if coalesce(input#>>'{payout,type}','') not in ('momo','bank') or length(trim(coalesce(input#>>'{payout,name}','')))<2 or coalesce(input#>>'{payout,number}','') !~ '^[+0-9]{6,20}$' then raise exception 'Complete your payout details.'; end if;
        update public.siesie_workers set data=d where id=wid;
        update public.siesie_worker_private set payout=input->'payout' where id=wid;
        if action='register_worker' then
          if length(trim(coalesce(input->>'name','')))<2 or coalesce(input->>'phone','') !~ '^0[235][0-9]{8}$' then raise exception 'Add a valid name and Ghana phone number.'; end if;
          update public.siesie_profiles set name=trim(input->>'name'),phone=input->>'phone',area=input->>'baseArea' where id=wid;
        end if;
      end if;
      if action in ('register_worker','resubmit_verification') then
        select documents into docs from public.siesie_worker_private where id=wid;
        card_num := nullif(upper(trim(coalesce(input->>'ghanaCardNumber',''))),'');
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
        update public.siesie_worker_private set documents=docs where id=wid;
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
    if coalesce(jid,'') !~ '^SS-[A-Z0-9-]{12,36}$' or length(trim(coalesce(input->>'title',''))) not between 4 and 200 or length(trim(coalesce(input->>'scope',''))) not between 20 and 4000 or length(trim(coalesce(input->>'address',''))) not between 4 and 500 or coalesce((input->>'preferredDate')::date,'1900-01-01')<current_date then raise exception 'Complete the job title, details, address and date.'; end if;
    perform siesie_private.check_photos(coalesce(input->'photos','[]'),'jobs/'||jid);
    d := (select jsonb_object_agg(key,value) from jsonb_each(input) where key in ('service','title','scope','area','address','preferredDate','photos'));
    if jsonb_typeof(input->'location')='object' and (input#>>'{location,lat}') is not null and (input#>>'{location,lng}') is not null then
      lat := round((input#>>'{location,lat}')::numeric, 4);
      lng := round((input#>>'{location,lng}')::numeric, 4);
      if lat between -90 and 90 and lng between -180 and 180 then
        d := d || jsonb_build_object('location',jsonb_build_object('lat',lat,'lng',lng,'area',coalesce(input#>>'{location,area}',input->>'area')));
      end if;
    end if;
    d := d || jsonb_build_object('events',jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Booking requested')));
    insert into public.siesie_jobs(id,customer_id,worker_id,data) values(jid,actor.id,w.id,d);
    insert into public.siesie_notices(user_id,text,job_id) values(w.id,'New booking request: '||(input->>'title'),jid);
    return to_jsonb(jid);
  end if;
  select * into j from public.siesie_jobs where id=jid for update;
  if j.id is null or actor.id not in (j.customer_id,j.worker_id) then raise exception 'Booking unavailable.' using errcode='42501'; end if;
  d := j.data; next_status := j.status; other := case when actor.id=j.customer_id then j.worker_id else j.customer_id end;
  if action='cancel' and actor.id=j.customer_id and j.status in ('requested','quoted') then next_status:='cancelled'; event:='Request withdrawn';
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

-- 3. Service-role RPC for Didit KYC sessions and verification decisions.
--    When Didit approves a worker's ID & biometric liveness check:
--    - Marks the worker as 'verified' automatically
--    - Stores Didit audit metadata (sessionId, documentType, documentNumber, verifiedAt)
--    - Notifies the worker (in-app notice + transactional email & Arkesel SMS)
--    - Notifies all admins on the dashboard (in-app notice + admin alert email & Arkesel SMS)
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
begin
  if action='record_session' then
    wid := (input->>'workerId')::uuid;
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
      'diditSessionId',input->>'sessionId',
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
    return jsonb_build_object('workerId',wid,'sessionId',input->>'sessionId','verification',(select verification from public.siesie_workers where id=wid));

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
      select id into wid from public.siesie_worker_private where documents->>'diditSessionId' = input->>'sessionId' limit 1;
    end if;
    if wid is null then raise exception 'No professional found for this Didit verification session.'; end if;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Professional account not found.'; end if;
    select * into p from public.siesie_profiles where id=wid;
    select documents into docs from public.siesie_worker_private where id=wid;

    st := coalesce(input->>'diditStatus','In Progress');
    doc_type := nullif(trim(coalesce(input->>'documentType','')),'');
    doc_num := nullif(trim(coalesce(input->>'documentNumber','')),'');
    verified_name := nullif(trim(coalesce(input->>'fullName','')),'');
    reason := nullif(trim(coalesce(input->>'reason','')),'');

    docs := coalesce(docs,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'provider','didit',
      'diditSessionId',coalesce(input->>'sessionId',docs->>'diditSessionId'),
      'diditStatus',st,
      'documentType',coalesce(doc_type,docs->>'documentType','Government ID'),
      'number',coalesce(doc_num,nullif(docs->>'number','Didit KYC'),'Didit Verified ID'),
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
      'sessionId',coalesce(input->>'sessionId',docs->>'diditSessionId')
    );
  end if;

  raise exception 'Unknown Didit action.';
end $$;

revoke all on function public.siesie_didit(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_didit(text,jsonb) to service_role;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;
