-- Arkesel SMS integration across all Siesie notification flows:
-- 1. Adds recipient_phone and SMS tracking columns (sms_status, sms_sent_at, sms_provider_id,
--    sms_error) to public.siesie_emails and returns 'phone' in public.siesie_mail('claim') so
--    siesie-mail delivers an Arkesel SMS alongside every transactional email (bookings, quotes,
--    escrow payments, work completion, payouts, refunds, disputes, verifications, team invites,
--    waitlist sign-ups, missed calls, support cases, and home care reminders).
-- 2. Queues a 'waitlist_joined' notification (with email and Ghana phone number) when someone
--    joins the waitlist in public.siesie_join_waitlist.
-- 3. Queues 'missed_call', 'support_case_resolved', and 'care_reminder' notifications when
--    those notices are created in public.siesie_notices.

alter table public.siesie_emails add column if not exists recipient_phone text;
alter table public.siesie_emails add column if not exists sms_status text check (sms_status is null or sms_status in ('sent','failed','skipped'));
alter table public.siesie_emails add column if not exists sms_sent_at timestamptz;
alter table public.siesie_emails add column if not exists sms_provider_id text;
alter table public.siesie_emails add column if not exists sms_error text;

drop function if exists siesie_private.queue_email_to(text,text,jsonb,text);
create or replace function siesie_private.queue_email_to(addr text, k text, d jsonb, dedupe text default null, ph text default null) returns void language sql security definer set search_path = '' as $$
  insert into public.siesie_emails(user_id,recipient_email,recipient_phone,kind,data,dedupe_key)
  values(null,nullif(lower(trim(coalesce(addr,''))),''),nullif(trim(coalesce(ph,'')),''),k,coalesce(d,'{}'::jsonb),dedupe)
  on conflict (dedupe_key) do update
    set status='queued',attempts=0,claimed_at=null,last_error=null,
        recipient_email=coalesce(excluded.recipient_email,public.siesie_emails.recipient_email),
        recipient_phone=coalesce(excluded.recipient_phone,public.siesie_emails.recipient_phone),
        data=excluded.data,created_at=now()
    where public.siesie_emails.status in ('failed','skipped','sent');
$$;
revoke all on function siesie_private.queue_email_to(text,text,jsonb,text,text) from public,anon,authenticated;

create or replace function public.siesie_mail(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; r jsonb;
begin
  if action='claim' then
    update public.siesie_emails set status='failed',last_error=coalesce(last_error,'Not sent within 3 days.')
      where status in ('queued','sending') and created_at<now()-interval '3 days';
    with picked as (
      select e.id from public.siesie_emails e
      where (e.status='queued' or (e.status='sending' and e.claimed_at<now()-interval '10 minutes')) and e.attempts<6
      order by e.created_at limit least(greatest(coalesce((input->>'limit')::integer,20),1),100)
      for update skip locked
    ), claimed as (
      update public.siesie_emails e set status='sending',claimed_at=now(),attempts=e.attempts+1
      from picked where e.id=picked.id
      returning e.id,e.kind,e.data,e.user_id,e.recipient_email,e.recipient_phone,e.sent_at,e.created_at
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,
      'kind',c.kind,
      'data',c.data,
      'email',coalesce(c.recipient_email,u.email),
      'phone',coalesce(c.recipient_phone,p.phone,c.data->>'phone'),
      'name',coalesce(p.name,c.data->>'name'),
      'emailSent',(c.sent_at is not null)
    ) order by c.created_at),'[]')
      into result
      from claimed c
      left join public.siesie_profiles p on p.id=c.user_id
      left join auth.users u on u.id=c.user_id;
    return result;
  elsif action='finish' then
    for r in select value from jsonb_array_elements(coalesce(input->'results','[]'::jsonb)) loop
      update public.siesie_emails set
        status=case
          when (r->>'ok')::boolean and coalesce((r->>'smsRetry')::boolean,false) and attempts<6 then 'queued'
          when (r->>'ok')::boolean then 'sent'
          when (r->>'skipped')::boolean then 'skipped'
          when coalesce((r->>'permanent')::boolean,false) or attempts>=6 then 'failed'
          else 'queued' end,
        sent_at=case when (r->>'ok')::boolean then coalesce(sent_at,now()) else sent_at end,
        provider_id=coalesce(r->>'providerId',provider_id),
        last_error=case when (r->>'ok')::boolean then null else left(r->>'error',300) end,
        sms_status=case when (r->>'smsOk')::boolean then 'sent' when r ? 'smsError' then 'failed' else sms_status end,
        sms_sent_at=case when (r->>'smsOk')::boolean then now() else sms_sent_at end,
        sms_provider_id=coalesce(r->>'smsProviderId',sms_provider_id),
        sms_error=case when (r->>'smsOk')::boolean then null when r ? 'smsError' then left(r->>'smsError',300) else sms_error end
      where id=(r->>'id')::uuid and status='sending';
    end loop;
    return 'null';
  end if;
  raise exception 'Unknown mail action.';
end $$;
revoke all on function public.siesie_mail(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_mail(text,jsonb) to service_role;

-- Queue SMS/email for missed voice/video calls, resolved support cases, and due care reminders.
create or replace function siesie_private.email_notice_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.text like 'Missed % call from %' then
    perform siesie_private.queue_email(new.user_id,'missed_call',new.job_id,
      jsonb_build_object('text',new.text,'conversationId',new.conversation_id),'missed_call:'||new.id::text);
  elsif new.text like 'Siesie support resolved your case %' then
    perform siesie_private.queue_email(new.user_id,'support_case_resolved',new.job_id,
      jsonb_build_object('text',new.text),'support_resolved:'||new.id::text);
  elsif new.text like 'Reminder: time to book %' then
    perform siesie_private.queue_email(new.user_id,'care_reminder',new.job_id,
      jsonb_build_object('text',new.text),'care_reminder:'||new.id::text);
  end if;
  return null;
end $$;
revoke all on function siesie_private.email_notice_events() from public,anon,authenticated;
drop trigger if exists siesie_notices_emails on public.siesie_notices;
create trigger siesie_notices_emails after insert on public.siesie_notices
  for each row execute function siesie_private.email_notice_events();

-- Queue waitlist confirmation email & Arkesel SMS when someone joins the waitlist.
create or replace function public.siesie_join_waitlist(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  ip text := coalesce(nullif(split_part(coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-forwarded-for',''),',',1),''),'unknown');
  e text := lower(trim(coalesce(input->>'email','')));
  p text := regexp_replace(coalesce(input->>'phone',''),'\D','','g');
  svc text[]; bad text;
begin
  if octet_length(coalesce(input,'{}')::text) > 4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from public.siesie_waitlist where client_id=input->>'clientId') then return jsonb_build_object('status','joined'); end if;
  if p ~ '^233[2-9][0-9]{8}$' then p := '0'||substr(p,4); end if;
  if length(trim(coalesce(input->>'name',''))) not between 2 and 100 then raise exception 'Add your full name.'; end if;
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
  if not public.siesie_throttle('waitlist:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_waitlist(name,email,phone,city,area,role,services,answer,experience_years,client_id)
    values(trim(input->>'name'),e,p,input->>'city',nullif(left(trim(coalesce(input->>'area','')),100),''),input->>'role',coalesce(svc,'{}'),
      nullif(left(trim(coalesce(input->>'answer','')),300),''),
      case when input->>'role'='provider' and coalesce(input->>'experienceYears','') ~ '^[0-9]{1,2}$' then (input->>'experienceYears')::smallint end,
      nullif(left(coalesce(input->>'clientId',''),100),''));
  perform siesie_private.queue_email_to(
    e,
    'waitlist_joined',
    jsonb_build_object('name',trim(input->>'name'),'city',input->>'city','area',nullif(left(trim(coalesce(input->>'area','')),100),''),'role',input->>'role'),
    'waitlist:'||e,
    p
  );
  return jsonb_build_object('status','joined');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;
grant execute on function public.siesie_join_waitlist(jsonb) to anon,authenticated;

-- Attach recipient phone (from profile or waitlist entry) when queuing team_invite so invited teammates also receive an Arkesel SMS.
create or replace function public.siesie_platform(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; current_mode text; next_mode text; target public.siesie_profiles; e text; ph text; existing_account boolean := false;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role <> 'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
  current_mode := siesie_private.app_mode();
  if action='overview' then
    return jsonb_build_object(
      'mode',current_mode,
      'updatedAt',(select updated_at from public.siesie_platform_config where key='application_mode'),
      'updatedBy',(select p.name from public.siesie_platform_config c join public.siesie_profiles p on p.id=c.updated_by where c.key='application_mode'),
      'team',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'role',role) order by role,name) from public.siesie_profiles where role='admin' or early_access),'[]'),
      'invites',coalesce((select jsonb_agg(jsonb_build_object('email',email,'createdAt',created_at,'usedAt',used_at) order by created_at desc) from public.siesie_team_invites),'[]'),
      'audit',coalesce((select jsonb_agg(jsonb_build_object('action',a.action,'details',a.details,'at',a.created_at,'actor',p.name) order by a.created_at desc)
        from (select * from public.siesie_admin_audit order by created_at desc limit 30) a left join public.siesie_profiles p on p.id=a.actor_id),'[]'),
      'waitlist',jsonb_build_object(
        'total',(select count(*) from public.siesie_waitlist),
        'customers',(select count(*) from public.siesie_waitlist where role='customer'),
        'providers',(select count(*) from public.siesie_waitlist where role='provider'),
        'lastWeek',(select count(*) from public.siesie_waitlist where created_at > now() - interval '7 days'),
        'services',coalesce((select jsonb_agg(jsonb_build_object('service',s,'count',n) order by n desc) from (select unnest(services) s,count(*) n from public.siesie_waitlist group by 1) x),'[]'),
        'places',coalesce((select jsonb_agg(jsonb_build_object('place',place,'count',n) order by n desc) from (select coalesce(area,city) place,count(*) n from public.siesie_waitlist group by 1 order by 2 desc limit 12) x),'[]')));
  elsif action='waitlist' then
    return coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',id,'name',name,'email',email,'phone',phone,'city',city,'area',area,'role',role,'services',services,
      'answer',answer,'experienceYears',experience_years,'createdAt',created_at)) order by created_at desc)
      from (select * from public.siesie_waitlist order by created_at desc limit least(greatest(coalesce((input->>'limit')::int,200),1),5000)) w),'[]');
  elsif action='set_mode' then
    next_mode := input->>'mode';
    if next_mode not in ('waitlist','live') then raise exception 'Choose waitlist or live.'; end if;
    if next_mode = current_mode then return jsonb_build_object('mode',current_mode); end if;
    update public.siesie_platform_config set value=next_mode,updated_at=now(),updated_by=actor.id where key='application_mode';
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'application_mode',jsonb_build_object('from',current_mode,'to',next_mode));
    return jsonb_build_object('mode',next_mode);
  elsif action='set_access' then
    select * into target from public.siesie_profiles where id=(input->>'userId')::uuid;
    if target.id is null then raise exception 'That account no longer exists.'; end if;
    if target.role='admin' then raise exception 'Admins always have access.'; end if;
    update public.siesie_profiles set early_access=coalesce((input->>'access')::boolean,false) where id=target.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'early_access',jsonb_build_object('userId',target.id,'name',target.name,'access',coalesce((input->>'access')::boolean,false)));
    return 'null';
  elsif action in ('invite','uninvite') then
    e := lower(trim(coalesce(input->>'email','')));
    if e !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(e) > 200 then raise exception 'Enter a valid email address.'; end if;
    if action='invite' then
      insert into public.siesie_team_invites(email,invited_by) values(e,actor.id) on conflict(email) do nothing;
      update public.siesie_profiles p set early_access=true
        from auth.users u where u.id=p.id and lower(to_jsonb(u)->>'email')=e;
      existing_account := found;
      if existing_account then
        update public.siesie_team_invites set used_at=coalesce(used_at,now()) where email=e;
      end if;
      ph := coalesce(
        nullif(trim(coalesce(input->>'phone','')),''),
        (select p.phone from public.siesie_profiles p join auth.users u on u.id=p.id where lower(to_jsonb(u)->>'email')=e and p.phone is not null and trim(p.phone)<>'' limit 1),
        (select w.phone from public.siesie_waitlist w where w.email=e and w.phone is not null and trim(w.phone)<>'' limit 1)
      );
      perform siesie_private.queue_email_to(
        e,
        'team_invite',
        jsonb_build_object('email',e,'invitedBy',actor.name,'alreadyHasAccount',existing_account),
        'team_invite:'||e,
        ph
      );
    else
      delete from public.siesie_team_invites where email=e;
    end if;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'team_'||action,jsonb_build_object('email',e));
    return 'null';
  end if;
  raise exception 'Unknown request.';
end $$;
revoke all on function public.siesie_platform(text,jsonb) from public,anon;
grant execute on function public.siesie_platform(text,jsonb) to authenticated;
