-- Security & business-logic hardening from the Claude-BugHunter audit (CBH-01 through CBH-06):
--
-- 1. CBH-01: Prevent cross-account Didit verification session reuse and duplicate verified
--    Government ID / Ghana Card numbers across multiple worker accounts.
-- 2. CBH-02: Enforce the waitlist private-preview access gate across all authenticated RPCs
--    (siesie_action, siesie_chat, siesie_home, siesie_update_profile, siesie_assistant).
-- 3. CBH-03: Harden waitlist IP throttling against spoofed X-Forwarded-For headers (preferring
--    cf-connecting-ip / rightmost proxy IP) and add a global per-minute waitlist ceiling to
--    prevent Arkesel SMS / Resend email pumping.
-- 4. CBH-04: Enforce waitlist access, worker role checks on the public siesie-portfolio bucket,
--    and a per-user object cap (60 files) on storage.objects uploads.
-- 5. CBH-05 & CBH-06: Sanitize control characters / angle brackets from job titles and support
--    recurring maintenance schedule actions & 30-minute backup worker switching in siesie_action.

-- 1. Unique Didit session binding per worker account (CBH-01)
create unique index if not exists siesie_worker_private_didit_session
  on public.siesie_worker_private ((documents->>'diditSessionId'))
  where documents->>'diditSessionId' is not null;

-- 2. Unified private-preview access gate for authenticated RPCs (CBH-02)
create or replace function siesie_private.assert_access() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is not null and siesie_private.app_mode()='waitlist' and not siesie_private.has_access(auth.uid()) then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
end $$;
revoke all on function siesie_private.assert_access() from public,anon,authenticated;

-- 3. Storage upload gate: waitlist check, worker-only public portfolio bucket, and per-user file cap (CBH-04)
create or replace function public.siesie_can_upload_file(bucket text, path text) returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and split_part(path,'/',1)=auth.uid()::text
    and (siesie_private.app_mode()='live' or siesie_private.has_access(auth.uid()))
    and (select count(*) from storage.objects o where split_part(o.name,'/',1)=auth.uid()::text) < 60
    and (
      (bucket='siesie-private' and split_part(path,'/',2) in ('verification','jobs','avatar'))
      or (bucket='siesie-portfolio' and split_part(path,'/',2) in ('portfolio','avatar')
          and exists(select 1 from public.siesie_profiles p where p.id=auth.uid() and p.role='worker'))
    );
$$;
revoke all on function public.siesie_can_upload_file(text,text) from public,anon;
grant execute on function public.siesie_can_upload_file(text,text) to authenticated;

alter policy siesie_private_upload on storage.objects
  with check(bucket_id='siesie-private' and split_part(name,'/',2) in ('verification','jobs') and public.siesie_can_upload_file(bucket_id,name));
alter policy siesie_private_avatar_upload on storage.objects
  with check(bucket_id='siesie-private' and split_part(name,'/',2)='avatar' and public.siesie_can_upload_file(bucket_id,name));
alter policy siesie_portfolio_upload on storage.objects
  with check(bucket_id='siesie-portfolio' and split_part(name,'/',2)='portfolio' and public.siesie_can_upload_file(bucket_id,name));
alter policy siesie_portfolio_avatar_upload on storage.objects
  with check(bucket_id='siesie-portfolio' and split_part(name,'/',2)='avatar' and public.siesie_can_upload_file(bucket_id,name));

-- 4. Hardened waitlist sign-up throttle against X-Forwarded-For spoofing & SMS pumping (CBH-03)
create or replace function public.siesie_join_waitlist(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  ip text := coalesce(
    nullif(trim(coalesce(headers->>'cf-connecting-ip','')),''),
    nullif(trim(coalesce(headers->>'x-real-ip','')),''),
    nullif(trim(regexp_replace(coalesce(headers->>'x-forwarded-for',''), '^.*,', '')),''),
    'unknown'
  );
  e text := lower(trim(coalesce(input->>'email','')));
  p text := regexp_replace(coalesce(input->>'phone',''),'\D','','g');
  clean_name text := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  svc text[]; bad text;
begin
  if octet_length(coalesce(input,'{}')::text) > 4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from public.siesie_waitlist where client_id=input->>'clientId') then return jsonb_build_object('status','joined'); end if;
  if p ~ '^233[2-9][0-9]{8}$' then p := '0'||substr(p,4); end if;
  if length(clean_name) not between 2 and 100 then raise exception 'Add your full name.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(e) > 200 then raise exception 'Enter a valid email address.'; end if;
  if p !~ '^0[2-9][0-9]{8}$' then raise exception 'Enter a Ghana phone number, like 024 123 4567.'; end if;
  if coalesce(input->>'city','') not in ('Accra','Tema','Kumasi','Elsewhere') then raise exception 'Choose where you are.'; end if;
  if coalesce(input->>'role','') not in ('customer','provider') then raise exception 'Choose whether you need help at home or offer a service.'; end if;
  if jsonb_typeof(coalesce(input->'services','[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(input->'services','[]'::jsonb)) > 20 then raise exception 'Choose up to 20 services.'; end if;
  select array_agg(distinct s) into svc from jsonb_array_elements_text(coalesce(input->'services','[]'::jsonb)) s;
  select s into bad from unnest(coalesce(svc,'{}')) s where siesie_private.service_label(s) is null limit 1;
  if bad is not null then raise exception 'Choose services from the list.'; end if;
  if input->>'role'='provider' and coalesce(array_length(svc,1),0) = 0 then raise exception 'Choose the services you offer.'; end if;
  if exists(select 1 from public.siesie_waitlist where email=e or phone=p) then return jsonb_build_object('status','already'); end if;
  if (select count(*) from public.siesie_waitlist where created_at > now() - interval '1 minute') >= 30 then
    raise exception 'One moment, then try again.';
  end if;
  if not public.siesie_throttle('waitlist:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_waitlist(name,email,phone,city,area,role,services,answer,experience_years,client_id)
    values(clean_name,e,p,input->>'city',nullif(left(trim(coalesce(input->>'area','')),100),''),input->>'role',coalesce(svc,'{}'),
      nullif(left(trim(coalesce(input->>'answer','')),300),''),
      case when input->>'role'='provider' and coalesce(input->>'experienceYears','') ~ '^[0-9]{1,2}$' then (input->>'experienceYears')::smallint end,
      nullif(left(coalesce(input->>'clientId',''),100),''));
  perform siesie_private.queue_email_to(
    e,
    'waitlist_joined',
    jsonb_build_object('name',clean_name,'city',input->>'city','area',nullif(left(trim(coalesce(input->>'area','')),100),''),'role',input->>'role'),
    'waitlist:'||e,
    p
  );
  return jsonb_build_object('status','joined');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;
grant execute on function public.siesie_join_waitlist(jsonb) to anon,authenticated;

-- 5. Enforce private-preview gate on siesie_chat, siesie_home, siesie_update_profile, and siesie_assistant (CBH-02)
create or replace function public.siesie_chat(route text,input jsonb default null,after_sequence bigint default 0,page_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; c public.siesie_conversations; m public.siesie_messages;
  peer uuid; cid uuid; customer uuid; worker uuid; suffix text; messages jsonb;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role not in ('customer','worker') then raise exception 'Log in as a customer or professional to use messaging.' using errcode='42501'; end if;
  if route='/contacts' and input is null then
    return jsonb_build_object('userId',actor.id,'contacts',coalesce((select jsonb_agg(siesie_private.contact_view(p.id) order by p.name) from public.siesie_profiles p where
      (actor.role='customer' and p.role='worker' and (exists(select 1 from public.siesie_workers w where w.id=p.id and w.verification='verified') or exists(select 1 from public.siesie_jobs j where j.customer_id=actor.id and j.worker_id=p.id) or exists(select 1 from public.siesie_conversations conv where conv.customer_id=actor.id and conv.worker_id=p.id))) or
      (actor.role='worker' and p.role='customer' and (exists(select 1 from public.siesie_jobs j where j.worker_id=actor.id and j.customer_id=p.id) or exists(select 1 from public.siesie_conversations conv where conv.worker_id=actor.id and conv.customer_id=p.id)))),'[]'));
  elsif route='/conversations' and input is null then
    return jsonb_build_object('userId',actor.id,'conversations',coalesce((select jsonb_agg(siesie_private.conversation_view(item) order by coalesce((select max(created_at) from public.siesie_messages msg where msg.conversation_id=item.id),item.created_at) desc) from public.siesie_conversations item where actor.id in (item.customer_id,item.worker_id)),'[]'));
  elsif route='/conversations' and input is not null then
    peer:=(input->>'peerId')::uuid;
    customer:=case when actor.role='customer' then actor.id else peer end;
    worker:=case when actor.role='worker' then actor.id else peer end;
    if not exists(select 1 from public.siesie_profiles where id=customer and role='customer') or not exists(select 1 from public.siesie_workers where id=worker) or not (
      (actor.role='customer' and exists(select 1 from public.siesie_workers where id=worker and verification='verified'))
      or exists(select 1 from public.siesie_jobs where customer_id=customer and worker_id=worker)
      or exists(select 1 from public.siesie_conversations where customer_id=customer and worker_id=worker)
    ) then raise exception 'You cannot contact this account.' using errcode='42501'; end if;
    if actor.role='customer' and not exists(select 1 from public.siesie_conversations where customer_id=customer and worker_id=worker)
      and (select count(*) from public.siesie_conversations where customer_id=actor.id and created_at>now()-interval '1 hour')>=30 then
      raise exception 'You have started a lot of conversations in a short time. Please try again in an hour.';
    end if;
    insert into public.siesie_conversations(customer_id,worker_id) values(customer,worker) on conflict(customer_id,worker_id) do nothing;
    select * into c from public.siesie_conversations where customer_id=customer and worker_id=worker;
    return jsonb_build_object('conversation',siesie_private.conversation_view(c));
  end if;
  if route !~ '^/conversations/[a-f0-9-]{36}(/(messages|read))?$' then raise exception 'Conversation unavailable.'; end if;
  cid:=split_part(route,'/',3)::uuid; suffix:=split_part(route,'/',4);
  if input is null then
    select * into c from public.siesie_conversations where id=cid and actor.id in (customer_id,worker_id);
  else
    select * into c from public.siesie_conversations where id=cid and actor.id in (customer_id,worker_id) for update;
  end if;
  if c.id is null then raise exception 'Conversation unavailable.' using errcode='42501'; end if;
  if suffix='' and input is null then return jsonb_build_object('conversation',siesie_private.conversation_view(c));
  elsif suffix='messages' and input is null then
    if after_sequence<0 or page_limit not between 1 and 100 then raise exception 'Invalid message cursor or page size.'; end if;
    select coalesce(jsonb_agg(siesie_private.message_view(item) order by item.sequence),'[]') into messages from (select * from public.siesie_messages where conversation_id=cid and sequence>after_sequence order by sequence limit page_limit) item;
    return jsonb_build_object('messages',messages,'nextCursor',coalesce((messages->-1->>'sequence')::bigint,after_sequence),'hasMore',exists(select 1 from public.siesie_messages where conversation_id=cid and sequence>coalesce((messages->-1->>'sequence')::bigint,after_sequence)));
  elsif suffix='messages' and input is not null then
    if length(trim(coalesce(input->>'body',''))) not between 1 and 2000 or length(coalesce(input->>'clientId','')) not between 1 and 100 then raise exception 'Enter a message of up to 2,000 characters.'; end if;
    if not exists(select 1 from public.siesie_messages where conversation_id=cid and sender_id=actor.id and client_id=input->>'clientId')
      and (select count(*) from public.siesie_messages where sender_id=actor.id and created_at>now()-interval '1 minute')>=30 then
      raise exception 'You are sending messages very quickly. Wait a moment and try again.';
    end if;
    insert into public.siesie_messages(conversation_id,sender_id,body,client_id) values(cid,actor.id,trim(input->>'body'),input->>'clientId') on conflict(conversation_id,sender_id,client_id) do nothing;
    select * into m from public.siesie_messages where conversation_id=cid and sender_id=actor.id and client_id=input->>'clientId';
    if m.body<>trim(input->>'body') then raise exception 'This message key was already used.'; end if;
    return jsonb_build_object('message',siesie_private.message_view(m));
  elsif suffix='read' and input is not null then
    select * into m from public.siesie_messages where id=(input->>'messageId')::uuid and conversation_id=cid;
    if m.id is null then raise exception 'Read cursor must refer to a message in this conversation.'; end if;
    insert into public.siesie_read_cursors(conversation_id,user_id,sequence) values(cid,actor.id,m.sequence)
      on conflict(conversation_id,user_id) do update set sequence=excluded.sequence,read_at=now() where public.siesie_read_cursors.sequence<excluded.sequence;
    return jsonb_build_object('conversation',siesie_private.conversation_view(c));
  end if;
  raise exception 'Action unavailable.';
end $$;
revoke all on function public.siesie_chat(text,jsonb,bigint,integer) from public;
grant execute on function public.siesie_chat(text,jsonb,bigint,integer) to authenticated;

create or replace function public.siesie_home(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; tid uuid; svc text; every text; r public.siesie_care_reminders; label text; worker_first text; delivered integer := 0; due date;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
  if octet_length(coalesce(input,'{}')::text)>4000 then raise exception 'Request is too large.'; end if;

  if action='save_pro' then
    if not exists(select 1 from public.siesie_workers where id=(input->>'workerId')::uuid and verification='verified') then raise exception 'Choose a verified pro.'; end if;
    if coalesce((input->>'saved')::boolean,true) then
      if (select count(*) from public.siesie_saved_pros where customer_id=actor.id)>=100 then raise exception 'You can save up to 100 pros.'; end if;
      insert into public.siesie_saved_pros(customer_id,worker_id) values(actor.id,(input->>'workerId')::uuid) on conflict do nothing;
    else
      delete from public.siesie_saved_pros where customer_id=actor.id and worker_id=(input->>'workerId')::uuid;
    end if;
    return 'null';

  elsif action='todo_add' then
    svc := nullif(input->>'service','');
    if length(trim(coalesce(input->>'title',''))) not between 2 and 120 then raise exception 'Write what needs doing (up to 120 characters).'; end if;
    if svc is not null and siesie_private.service_label(svc) is null then raise exception 'Choose a service from the list.'; end if;
    if (select count(*) from public.siesie_home_todos where customer_id=actor.id and status='open')>=50 then raise exception 'Your list is full. Tick off or remove something first.'; end if;
    insert into public.siesie_home_todos(customer_id,title,service) values(actor.id,trim(input->>'title'),svc) returning id into tid;
    return to_jsonb(tid);

  elsif action='todo_update' then
    svc := nullif(input->>'service','');
    if input ? 'title' and length(trim(coalesce(input->>'title',''))) not between 2 and 120 then raise exception 'Write what needs doing (up to 120 characters).'; end if;
    if input ? 'service' and svc is not null and siesie_private.service_label(svc) is null then raise exception 'Choose a service from the list.'; end if;
    if input ? 'status' and input->>'status' not in ('open','done') then raise exception 'Invalid status.'; end if;
    update public.siesie_home_todos set
      title=case when input ? 'title' then trim(input->>'title') else title end,
      service=case when input ? 'service' then svc else siesie_home_todos.service end,
      status=coalesce(input->>'status',status),
      done_at=case when input->>'status'='done' then coalesce(done_at,now()) when input->>'status'='open' then null else done_at end
      where id=(input->>'id')::uuid and customer_id=actor.id returning id into tid;
    if tid is null then raise exception 'That item is no longer on your list.'; end if;
    return 'null';

  elsif action='todo_delete' then
    delete from public.siesie_home_todos where id=(input->>'id')::uuid and customer_id=actor.id;
    return 'null';

  elsif action='reminder_set' then
    svc := input->>'service'; every := nullif(input->>'cadence','');
    if siesie_private.service_label(svc) is null then raise exception 'Choose a service from the list.'; end if;
    if every is null or every='off' then
      delete from public.siesie_care_reminders cr where cr.customer_id=actor.id and cr.service=svc;
      return 'null';
    end if;
    if every not in ('2w','1m','3m') then raise exception 'Choose how often.'; end if;
    insert into public.siesie_care_reminders(customer_id,service,worker_id,job_id,cadence,next_due)
      values(actor.id,svc,
        (select w.id from public.siesie_workers w where w.id=nullif(input->>'workerId','')::uuid and w.verification='verified'),
        (select j.id from public.siesie_jobs j where j.id=input->>'jobId' and j.customer_id=actor.id),
        every,current_date+siesie_private.cadence_interval(every))
      on conflict (customer_id,service) do update set cadence=excluded.cadence,
        worker_id=coalesce(excluded.worker_id,siesie_care_reminders.worker_id),job_id=coalesce(excluded.job_id,siesie_care_reminders.job_id),
        next_due=excluded.next_due,updated_at=now();
    return 'null';

  elsif action='due' then
    for r in select * from public.siesie_care_reminders where customer_id=actor.id and next_due<=current_date order by next_due for update loop
      label := lower(siesie_private.service_label(r.service));
      select siesie_private.first_name(name) into worker_first from public.siesie_profiles p join public.siesie_workers w on w.id=p.id where p.id=r.worker_id and w.verification='verified';
      insert into public.siesie_assistant_messages(customer_id,sender,body,prompt) values(actor.id,'assistant',
        'Hi '||siesie_private.first_name(actor.name)||'! Here''s the reminder you asked for: it''s time to book '||label||' again.'
          ||coalesce(' '||worker_first||' did it last time.',''),
        jsonb_build_object('step','done','kind','actions','actions',
          case when worker_first is not null then jsonb_build_array(jsonb_build_object('kind','link','label','Book '||worker_first||' again','href','/book/'||r.worker_id||coalesce('?again='||r.job_id,''))) else '[]'::jsonb end
          ||jsonb_build_array(jsonb_build_object('kind','link','label','Find a worker','href','/search?service='||r.service),
            jsonb_build_object('kind','link','label','Change reminders','href','/account#home-care'))));
      insert into public.siesie_notices(user_id,text,link) values(actor.id,'Reminder: time to book '||label||' again.','/messages/siesie');
      due := r.next_due;
      while due<=current_date loop due := due+siesie_private.cadence_interval(r.cadence); end loop;
      update public.siesie_care_reminders set next_due=due,updated_at=now() where id=r.id;
      delivered := delivered+1;
    end loop;
    return to_jsonb(delivered);
  end if;
  raise exception 'Unknown request.';
end $$;
revoke all on function public.siesie_home(text,jsonb) from public,anon;
grant execute on function public.siesie_home(text,jsonb) to authenticated;

create or replace function public.siesie_update_profile(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; next_name text; next_phone text; next_area text; next_avatar text; bucket text;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id=auth.uid() for update;
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role not in ('customer','worker') then raise exception 'Customer or professional access required.' using errcode='42501'; end if;
  if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from jsonb_object_keys(input) k where k not in ('name','phone','area','avatar') or (actor.role='worker' and k<>'avatar')) then raise exception 'Unexpected profile field.'; end if;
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
revoke all on function public.siesie_update_profile(jsonb) from public,anon;
grant execute on function public.siesie_update_profile(jsonb) to authenticated;

create or replace function public.siesie_assistant(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; sc public.siesie_support_cases; title text;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if action='thread' then
    if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
    return siesie_private.assistant_thread(actor.id);
  elsif action='read' then
    if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
    update public.siesie_assistant_messages set read_at=now() where customer_id=actor.id and sender='assistant' and read_at is null;
    return 'null';
  elsif action='resolve_case' then
    if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
    if length(trim(coalesce(input->>'resolution',''))) not between 10 and 1000 then raise exception 'Say how the case was resolved (10–1,000 characters).'; end if;
    update public.siesie_support_cases set status='resolved',resolution=trim(input->>'resolution'),resolved_at=now(),resolved_by=actor.id
      where id=(input->>'caseId')::uuid and status='open' returning * into sc;
    if sc.id is null then raise exception 'This case is already resolved or does not exist.'; end if;
    select data->>'title' into title from public.siesie_jobs where id=sc.job_id;
    insert into public.siesie_notices(user_id,text,job_id,link) values(sc.customer_id,
      'Siesie support resolved your case '||sc.reference||coalesce(' about “'||title||'”','')||': '||left(sc.resolution,300),sc.job_id,'/messages/siesie');
    return to_jsonb(sc.id);
  end if;
  raise exception 'Unknown assistant action.';
end $$;
revoke all on function public.siesie_assistant(text,jsonb) from public,anon;
grant execute on function public.siesie_assistant(text,jsonb) to authenticated;

-- 6. Hardened siesie_action & siesie_didit (CBH-01, CBH-02, CBH-05, CBH-06)
create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean; card_num text; clean_title text;
  sched jsonb; visit_num integer; total_visits integer; visit_note text; next_id text; next_cycle integer; next_date text;
  backup_worker public.siesie_workers;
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
      if (input->>'approve')::boolean and docs->>'number' is not null and docs->>'number' not in ('Didit KYC','Didit Verified ID')
        and exists(select 1 from public.siesie_worker_private priv join public.siesie_workers wk on wk.id=priv.id where priv.id<>wid and wk.verification='verified' and upper(trim(coalesce(priv.documents->>'number','')))=upper(trim(docs->>'number'))) then
        raise exception 'This identity document is already registered to another verified worker account.' using errcode='23505';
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
        if coalesce(input#>>'{payout,type}','') not in ('momo','bank') or length(trim(coalesce(input#>>'{payout,name}','')))<2 or coalesce(input#>>'{payout,number}','') !~ '^[+0-9]{6,20}$' then raise exception 'Complete your payout details.'; end if;
        update public.siesie_workers set data=d where id=wid;
        update public.siesie_worker_private set payout=input->'payout' where id=wid;
        if action='register_worker' then
          if length(trim(coalesce(input->>'name','')))<2 or coalesce(input->>'phone','') !~ '^0[235][0-9]{8}$' then raise exception 'Add a valid name and Ghana phone number.'; end if;
          update public.siesie_profiles set name=regexp_replace(regexp_replace(trim(input->>'name'),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),phone=input->>'phone',area=input->>'baseArea' where id=wid;
        end if;
      end if;
      if action in ('register_worker','resubmit_verification') then
        select documents into docs from public.siesie_worker_private where id=wid;
        card_num := nullif(upper(trim(coalesce(input->>'ghanaCardNumber',''))),'');
        if card_num is not null and exists(select 1 from public.siesie_worker_private priv join public.siesie_workers wk on wk.id=priv.id where priv.id<>wid and wk.verification='verified' and upper(trim(coalesce(priv.documents->>'number','')))=card_num) then
          raise exception 'This Ghana Card is already registered to another verified worker account.' using errcode='23505';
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
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;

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
    doc_num := nullif(upper(trim(coalesce(input->>'documentNumber',''))),'');
    verified_name := nullif(trim(coalesce(input->>'fullName','')),'');
    reason := nullif(trim(coalesce(input->>'reason','')),'');

    if st='Approved' and doc_num is not null and exists(
      select 1 from public.siesie_worker_private priv
      join public.siesie_workers wk on wk.id=priv.id
      where priv.id<>wid and wk.verification='verified'
        and upper(trim(coalesce(priv.documents->>'number','')))=doc_num
    ) then
      raise exception 'This identity document is already registered to another verified worker account.' using errcode='23505';
    end if;

    docs := coalesce(docs,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'provider','didit',
      'diditSessionId',coalesce(sid,docs->>'diditSessionId'),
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
      'sessionId',coalesce(sid,docs->>'diditSessionId')
    );
  end if;

  raise exception 'Unknown Didit action.';
end $$;
revoke all on function public.siesie_didit(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_didit(text,jsonb) to service_role;
