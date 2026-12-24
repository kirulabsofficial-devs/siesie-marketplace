-- Push notifications: a call rings a worker's phone, and a new request tells them about it, even
-- when Siesie is closed.
--
-- A worker turns on notifications on their phone or computer. The browser gives us an address at its
-- push service (Google, Mozilla, Apple or Microsoft) and two keys, kept here. When a call starts or a
-- request arrives, a trigger queues a notification; the siesie-push Edge Function encrypts it for
-- each of the person's devices and hands it to their push service. supabase/push.sql sends the queue
-- straight away and every minute. Nothing is queued for someone who hasn't turned notifications on.
--
-- 1. siesie_private.push_subscriptions: the devices that asked for notifications.
-- 2. siesie_private.push_queue: what to send. A call only rings while it is ringing; a missed call,
--    a new request or a test can wait a day for a phone that is off.
-- 3. public.siesie_push(action, input): turn notifications on or off for this device, check them,
--    or send a test. public.siesie_push_queue (service role only) is how the Edge Function takes
--    the queue and reports back; addresses a push service says are gone are deleted.
-- 4. Triggers: a new call rings the person called; a call that stops ringing without an answer
--    becomes a missed call; a new booking request tells the worker.
-- 5. siesie_call: when the caller hangs up before anyone answers, it is a missed call (as on a phone),
--    so the person called is told, not only when it rang for the full 45 seconds.
-- 6. Missed-call emails and texts: at most one every 10 minutes per person, now that hanging up early
--    counts as a missed call.

-- 1. Devices. An address belongs to one account at a time: logging into another account on the same
--    phone moves it there. Five devices per person; the oldest goes first.
create table if not exists siesie_private.push_subscriptions(
  id bigint generated always as identity primary key,
  user_id uuid not null references public.siesie_profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_ok_at timestamptz,
  failures integer not null default 0
);
create index if not exists push_subscriptions_user on siesie_private.push_subscriptions(user_id);
alter table siesie_private.push_subscriptions enable row level security;
revoke all on table siesie_private.push_subscriptions from public, anon, authenticated;

-- 2. The queue. Rows are a short record of what was sent and are cleared after 3 days.
create table if not exists siesie_private.push_queue(
  id bigint generated always as identity primary key,
  user_id uuid not null references public.siesie_profiles(id) on delete cascade,
  kind text not null check (kind in ('call','missed_call','new_request','test')),
  data jsonb not null default '{}'::jsonb,
  -- Only this device (a test), or every device the person has.
  endpoint text,
  -- A later notification with the same topic replaces one the push service is still holding.
  topic text check (topic is null or topic ~ '^[A-Za-z0-9_-]{1,32}$'),
  ttl integer not null check (ttl between 1 and 86400),
  urgency text not null check (urgency in ('high','normal')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  taken_at timestamptz,
  sent integer,
  failed integer
);
create index if not exists push_queue_waiting on siesie_private.push_queue(id) where taken_at is null;
alter table siesie_private.push_queue enable row level security;
revoke all on table siesie_private.push_queue from public, anon, authenticated;

create or replace function siesie_private.queue_push(uid uuid, k text, d jsonb, ttl_s integer, urg text, topic_ text default null, ep text default null)
returns void language sql security definer set search_path = '' as $$
  insert into siesie_private.push_queue(user_id,kind,data,endpoint,topic,ttl,urgency,expires_at)
  select uid,k,d,ep,topic_,ttl_s,urg,now()+make_interval(secs=>ttl_s)
  where exists(select 1 from siesie_private.push_subscriptions s where s.user_id=uid and (ep is null or s.endpoint=ep));
$$;
revoke all on function siesie_private.queue_push(uuid,text,jsonb,integer,text,text,text) from public, anon, authenticated;

-- 3. For the app: this device's notifications.
--    subscribe {endpoint, p256dh, auth}, unsubscribe {endpoint}, status {endpoint}, test {endpoint}.
--    Only the push services browsers use are accepted, so Siesie never sends to any other address.
create or replace function public.siesie_push(action text, input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  ep text := nullif(input->>'endpoint','');
  host text;
begin
  if actor is null or not exists(select 1 from public.siesie_profiles where id=actor and role in ('customer','worker')) then
    raise exception 'Log in as a customer or worker to get notifications.' using errcode='42501';
  end if;
  if octet_length(coalesce(input,'{}'::jsonb)::text) > 4000 then raise exception 'Request is too large.'; end if;
  if action='subscribe' then
    perform siesie_private.assert_access();
    host := lower(substring(coalesce(ep,'') from '^https://([^/?#:@]+)(?:[/?#]|$)'));
    if ep is null or length(ep) > 1024 or ep ~ '[[:space:][:cntrl:]]' or host is null
      or host !~ '^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$' then
      raise exception 'This browser can''t get notifications from Siesie. Try Chrome, Edge, Firefox or Safari.';
    end if;
    -- The browser's public key (65 bytes, uncompressed) and its 16-byte secret, base64url without padding.
    if coalesce(input->>'p256dh','') !~ '^B[A-Za-z0-9_-]{86}$' or coalesce(input->>'auth','') !~ '^[A-Za-z0-9_-]{22}$' then
      raise exception 'Turning on notifications didn''t work. Please try again.';
    end if;
    insert into siesie_private.push_subscriptions as s(user_id,endpoint,p256dh,auth) values(actor,ep,input->>'p256dh',input->>'auth')
      on conflict (endpoint) do update set user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,failures=0,updated_at=now(),
        created_at=case when s.user_id=excluded.user_id then s.created_at else now() end;
    delete from siesie_private.push_subscriptions where user_id=actor and id not in
      (select id from siesie_private.push_subscriptions where user_id=actor order by updated_at desc, id desc limit 5);
  elsif action='unsubscribe' then
    delete from siesie_private.push_subscriptions where user_id=actor and endpoint=ep;
  elsif action='test' then
    perform siesie_private.assert_access();
    if ep is null or not exists(select 1 from siesie_private.push_subscriptions where user_id=actor and endpoint=ep) then
      raise exception 'Turn on notifications on this device first.';
    end if;
    if (select count(*) from siesie_private.push_queue where user_id=actor and kind='test' and created_at > now()-interval '10 minutes') >= 3 then
      raise exception 'Please wait a few minutes before sending another test.';
    end if;
    perform siesie_private.queue_push(actor,'test',jsonb_build_object('role',(select role from public.siesie_profiles where id=actor)),300,'high',null,ep);
  elsif action<>'status' then
    raise exception 'Unknown notification action.';
  end if;
  return jsonb_build_object(
    'on', ep is not null and exists(select 1 from siesie_private.push_subscriptions where user_id=actor and endpoint=ep),
    'devices', (select count(*) from siesie_private.push_subscriptions where user_id=actor));
end $$;
revoke all on function public.siesie_push(text,jsonb) from public, anon;
grant execute on function public.siesie_push(text,jsonb) to authenticated;

-- For the siesie-push Edge Function only.
--   take {limit}: up to 100 waiting notifications that haven't expired, each with the devices to send
--     it to and how many seconds it is still worth delivering. Each is taken once: a call that failed to
--     ring is not worth ringing a minute later.
--   done {items:[{id,sent,failed}], ok:[device ids], gone:[device ids], failed:[device ids]}: a push
--     service said gone, so the device is forgotten; after 5 failures in a row it is forgotten too.
create or replace function public.siesie_push_queue(action text, input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
  picked bigint[];
begin
  if action='take' then
    n := least(greatest(coalesce((input->>'limit')::integer,50),1),100);
    delete from siesie_private.push_queue where created_at < now()-interval '3 days';
    select array_agg(id order by id) into picked from (
      select id from siesie_private.push_queue where taken_at is null and expires_at > now() order by id limit n for update skip locked) due;
    if picked is null then return '[]'::jsonb; end if;
    update siesie_private.push_queue set taken_at=now() where id=any(picked);
    return coalesce((select jsonb_agg(jsonb_build_object(
        'id',q.id,'kind',q.kind,'data',q.data,'topic',q.topic,'urgency',q.urgency,
        'ttl',greatest(1,least(q.ttl,ceil(extract(epoch from q.expires_at-now()))::integer)),
        'subscriptions',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth) order by s.id)
          from siesie_private.push_subscriptions s where s.user_id=q.user_id and (q.endpoint is null or s.endpoint=q.endpoint)),'[]'::jsonb)
      ) order by q.id) from siesie_private.push_queue q where q.id=any(picked)),'[]'::jsonb);
  elsif action='done' then
    update siesie_private.push_queue q set sent=(i.v->>'sent')::integer,failed=(i.v->>'failed')::integer
      from jsonb_array_elements(coalesce(input->'items','[]'::jsonb)) as i(v) where q.id=(i.v->>'id')::bigint;
    update siesie_private.push_subscriptions set failures=0,last_ok_at=now()
      where id in (select x::bigint from jsonb_array_elements_text(coalesce(input->'ok','[]'::jsonb)) as t(x));
    delete from siesie_private.push_subscriptions
      where id in (select x::bigint from jsonb_array_elements_text(coalesce(input->'gone','[]'::jsonb)) as t(x));
    update siesie_private.push_subscriptions set failures=failures+1
      where id in (select x::bigint from jsonb_array_elements_text(coalesce(input->'failed','[]'::jsonb)) as t(x));
    delete from siesie_private.push_subscriptions where failures >= 5;
    return jsonb_build_object('ok',true);
  end if;
  raise exception 'Unknown push queue action.';
end $$;
revoke all on function public.siesie_push_queue(text,jsonb) from public, anon, authenticated;
grant execute on function public.siesie_push_queue(text,jsonb) to service_role;

-- 4. What rings and what tells. The topic is the call's id, so a missed call replaces the ringing one.
create or replace function siesie_private.push_call_events() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  role_ text;
  caller text;
  details jsonb;
begin
  if tg_op='INSERT' and new.state<>'ringing' then return null; end if;
  if tg_op='UPDATE' and not (old.state='ringing' and new.state='missed') then return null; end if;
  select case when c.worker_id=new.callee_id then 'worker' else 'customer' end into role_ from public.siesie_conversations c where c.id=new.conversation_id;
  select name into caller from public.siesie_profiles where id=new.caller_id;
  details := jsonb_build_object('callId',new.id,'conversationId',new.conversation_id,'mode',new.mode,
    'from',coalesce(nullif(trim(caller),''),'Someone'),'role',coalesce(role_,'customer'));
  if tg_op='INSERT' then
    perform siesie_private.queue_push(new.callee_id,'call',
      details||jsonb_build_object('expiresAt',floor(extract(epoch from new.created_at+interval '45 seconds')*1000)),
      45,'high',replace(new.id::text,'-',''));
  else
    perform siesie_private.queue_push(new.callee_id,'missed_call',details,86400,'normal',replace(new.id::text,'-',''));
  end if;
  return null;
end $$;
revoke all on function siesie_private.push_call_events() from public, anon, authenticated;
drop trigger if exists siesie_calls_push on public.siesie_calls;
create trigger siesie_calls_push after insert or update of state on public.siesie_calls
  for each row execute function siesie_private.push_call_events();

create or replace function siesie_private.push_job_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='requested' then
    perform siesie_private.queue_push(new.worker_id,'new_request',jsonb_build_object(
      'jobId',new.id,'title',left(coalesce(new.data->>'title',''),80),'area',left(coalesce(new.data->>'area',''),60),
      'customer',(select split_part(trim(name),' ',1) from public.siesie_profiles where id=new.customer_id)),
      86400,'high',null);
  end if;
  return null;
end $$;
revoke all on function siesie_private.push_job_events() from public, anon, authenticated;
drop trigger if exists siesie_jobs_push on public.siesie_jobs;
create trigger siesie_jobs_push after insert on public.siesie_jobs
  for each row execute function siesie_private.push_job_events();

-- 5. siesie_call, patched in place like siesie_action in 202612240001: this one line changes, so nothing
--    else in it moves. It has to match exactly once, or the migration stops. Running it twice changes nothing.
do $siesie_push$
declare
  old_line constant text := $p$update public.siesie_calls set state='ended',ended_at=now() where id=c.id and state in ('ringing','accepted') returning * into expired;$p$;
  new_line constant text := $p$update public.siesie_calls set state=case when state='ringing' and actor=caller_id then 'missed' else 'ended' end,ended_at=now() where id=c.id and state in ('ringing','accepted') returning * into expired;
        if expired.state='missed' then insert into public.siesie_notices(user_id,text,conversation_id) values(expired.callee_id,'Missed '||expired.mode||' call from '||(select name from public.siesie_profiles where id=expired.caller_id),expired.conversation_id); end if;$p$;
  def text;
  hits integer;
begin
  def := pg_get_functiondef('public.siesie_call(text,jsonb)'::regprocedure);
  if position(new_line in def) > 0 then return; end if;
  hits := (length(def) - length(replace(def, old_line, ''))) / length(old_line);
  if hits <> 1 then raise exception 'siesie_call has changed: expected one "%", found %.', old_line, hits; end if;
  execute replace(def, old_line, new_line);
end $siesie_push$;

-- 6. Missed calls, resolved support cases and care reminders still go out by email and text; a burst of
--    missed calls from someone ringing and hanging up sends one, not one each.
create or replace function siesie_private.email_notice_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.text like 'Missed % call from %' then
    if not exists(select 1 from public.siesie_emails where user_id=new.user_id and kind='missed_call' and created_at > now()-interval '10 minutes') then
      perform siesie_private.queue_email(new.user_id,'missed_call',new.job_id,
        jsonb_build_object('text',new.text,'conversationId',new.conversation_id),'missed_call:'||new.id::text);
    end if;
  elsif new.text like 'Siesie support resolved your case %' then
    perform siesie_private.queue_email(new.user_id,'support_case_resolved',new.job_id,
      jsonb_build_object('text',new.text),'support_resolved:'||new.id::text);
  elsif new.text like 'Reminder: time to book %' then
    perform siesie_private.queue_email(new.user_id,'care_reminder',new.job_id,
      jsonb_build_object('text',new.text),'care_reminder:'||new.id::text);
  end if;
  return null;
end $$;
revoke all on function siesie_private.email_notice_events() from public, anon, authenticated;
