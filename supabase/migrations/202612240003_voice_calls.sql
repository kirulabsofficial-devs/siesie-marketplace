-- Phone calls from Siesie: when a worker misses a Siesie call or gets a new job request, Arkesel phones
-- their number and plays a short recorded message (public/voice/). An ordinary phone call reaches a
-- phone with no internet, where a push notification can't. Texts, emails and push notifications still
-- go out as before.
--
-- 1. siesie_private.voice_off: workers who turned the calls off. They are on until a worker turns them off.
-- 2. siesie_private.voice_queue: who to phone, with which message, and what Arkesel said.
-- 3. siesie_private.queue_voice(uid, kind): only for a worker with a Ghana phone number who hasn't turned
--    the calls off; never between 9 pm and 6 am; at most one call every 10 minutes for each worker.
--    A test call that the worker asks for skips the night and 10-minute rules.
-- 4. The push triggers also queue a call, for a missed Siesie call and for a new job request.
-- 5. public.siesie_push: voice_status, voice {on} and voice_test (2 an hour), for workers.
-- 6. public.siesie_push_queue: voice_take and voice_done, for the siesie-push Edge Function. A call is
--    tried at most 3 times in 15 minutes, and never again once Arkesel has accepted it.

-- 1. Workers who turned the calls off.
create table if not exists siesie_private.voice_off(
  user_id uuid primary key references public.siesie_profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table siesie_private.voice_off enable row level security;
revoke all on table siesie_private.voice_off from public, anon, authenticated;

-- 2. The queue. Rows are a short record of each call and are cleared after 3 days.
create table if not exists siesie_private.voice_queue(
  id bigint generated always as identity primary key,
  user_id uuid not null references public.siesie_profiles(id) on delete cascade,
  kind text not null check (kind in ('missed_call','new_request','test')),
  status text not null default 'queued' check (status in ('queued','calling','sent','failed','expired')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  tried_at timestamptz,
  campaign_id text,
  error text
);
create index if not exists voice_queue_waiting on siesie_private.voice_queue(id) where status='queued';
create index if not exists voice_queue_user on siesie_private.voice_queue(user_id, created_at);
alter table siesie_private.voice_queue enable row level security;
revoke all on table siesie_private.voice_queue from public, anon, authenticated;

-- 3. Who can be phoned, and when.
-- The worker's number as Arkesel takes it (233XXXXXXXXX), or null without a Ghana number. The same rule
-- as ghanaPhone in supabase/functions/_shared/alerts.ts.
create or replace function siesie_private.voice_number(uid uuid) returns text language sql stable security definer set search_path = '' as $$
  select case when d ~ '^0[2-5][0-9]{8}$' then '233'||substr(d,2) when d ~ '^233[2-5][0-9]{8}$' then d end
  from (select regexp_replace(coalesce(phone,''),'\D','','g') as d from public.siesie_profiles where id=uid and role='worker') p;
$$;
revoke all on function siesie_private.voice_number(uuid) from public, anon, authenticated;

-- Night is 9 pm to 6 am. Ghana keeps UTC all year.
create or replace function siesie_private.voice_quiet(at timestamptz) returns boolean language sql immutable set search_path = '' as $$
  select extract(hour from at at time zone 'UTC') not between 6 and 20;
$$;
revoke all on function siesie_private.voice_quiet(timestamptz) from public, anon, authenticated;

-- Queues a call, or returns false when the rules above say no. "at" is only for tests of the night rule.
create or replace function siesie_private.queue_voice(uid uuid, k text, at timestamptz default now()) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if uid is null or siesie_private.voice_number(uid) is null then return false; end if;
  if exists(select 1 from siesie_private.voice_off where user_id=uid) then return false; end if;
  -- Two requests at the same moment still make one call.
  perform pg_advisory_xact_lock(hashtext('siesie_voice:'||uid::text));
  if k<>'test' then
    if siesie_private.voice_quiet(at) then return false; end if;
    if exists(select 1 from siesie_private.voice_queue where user_id=uid and kind<>'test' and created_at > now()-interval '10 minutes') then
      return false;
    end if;
  end if;
  insert into siesie_private.voice_queue(user_id,kind) values(uid,k);
  return true;
end $$;
revoke all on function siesie_private.queue_voice(uuid,text,timestamptz) from public, anon, authenticated;

-- 4. The push triggers from 202612240002, each with one more line: a missed call or a new job request
--    also phones the worker.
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
    if role_='worker' then perform siesie_private.queue_voice(new.callee_id,'missed_call'); end if;
  end if;
  return null;
end $$;
revoke all on function siesie_private.push_call_events() from public, anon, authenticated;

create or replace function siesie_private.push_job_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='requested' then
    perform siesie_private.queue_push(new.worker_id,'new_request',jsonb_build_object(
      'jobId',new.id,'title',left(coalesce(new.data->>'title',''),80),'area',left(coalesce(new.data->>'area',''),60),
      'customer',(select split_part(trim(name),' ',1) from public.siesie_profiles where id=new.customer_id)),
      86400,'high',null);
    perform siesie_private.queue_voice(new.worker_id,'new_request');
  end if;
  return null;
end $$;
revoke all on function siesie_private.push_job_events() from public, anon, authenticated;

-- 5. siesie_push from 202612240002, with the voice actions added before the device ones. Only workers
--    get these calls. Turning them off always works; turning them on or asking for a test needs access.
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
  if action in ('voice_status','voice','voice_test') then
    if not exists(select 1 from public.siesie_profiles where id=actor and role='worker') then
      raise exception 'Phone calls from Siesie are for workers.';
    end if;
    if action='voice' then
      if jsonb_typeof(input->'on') is distinct from 'boolean' then raise exception 'Choose on or off.'; end if;
      if (input->>'on')::boolean then
        perform siesie_private.assert_access();
        delete from siesie_private.voice_off where user_id=actor;
      else
        insert into siesie_private.voice_off(user_id) values(actor) on conflict (user_id) do nothing;
      end if;
    elsif action='voice_test' then
      perform siesie_private.assert_access();
      if siesie_private.voice_number(actor) is null then raise exception 'Add a Ghana phone number to your profile first.'; end if;
      if exists(select 1 from siesie_private.voice_off where user_id=actor) then raise exception 'Turn on phone calls first.'; end if;
      if (select count(*) from siesie_private.voice_queue where user_id=actor and kind='test' and created_at > now()-interval '1 hour') >= 2 then
        raise exception 'You can have 2 test calls an hour. Please try again later.';
      end if;
      perform siesie_private.queue_voice(actor,'test');
    end if;
    return jsonb_build_object(
      'on', not exists(select 1 from siesie_private.voice_off where user_id=actor),
      'number', siesie_private.voice_number(actor) is not null);
  end if;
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

-- 6. siesie_push_queue from 202612240002, with the voice queue added.
--   voice_take {limit}: up to 20 calls to make, each with the number to phone. A call waiting more than
--     15 minutes is too late and is dropped. One stuck "calling" for 5 minutes is not tried again: Arkesel
--     may already have phoned.
--   voice_done {items:[{id, ok, campaignId, error, retry}]}: accepted, failed for good, or tried again on
--     the next run, up to 3 tries.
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
  elsif action='voice_take' then
    n := least(greatest(coalesce((input->>'limit')::integer,10),1),20);
    delete from siesie_private.voice_queue where created_at < now()-interval '3 days';
    update siesie_private.voice_queue set status='expired' where status='queued' and created_at < now()-interval '15 minutes';
    update siesie_private.voice_queue set status='failed',error=coalesce(error,'Stopped while calling, so not tried again.')
      where status='calling' and tried_at < now()-interval '5 minutes';
    select array_agg(id order by id) into picked from (
      select id from siesie_private.voice_queue where status='queued' order by id limit n for update skip locked) due;
    if picked is null then return '[]'::jsonb; end if;
    update siesie_private.voice_queue set status='calling',attempts=attempts+1,tried_at=now() where id=any(picked);
    return coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'kind',q.kind,'phone',siesie_private.voice_number(q.user_id)) order by q.id)
      from siesie_private.voice_queue q where q.id=any(picked)),'[]'::jsonb);
  elsif action='voice_done' then
    update siesie_private.voice_queue q set
        status=case when (i.v->>'ok')::boolean then 'sent'
                    when coalesce((i.v->>'retry')::boolean,false) and q.attempts<3 then 'queued'
                    else 'failed' end,
        campaign_id=case when (i.v->>'ok')::boolean then left(i.v->>'campaignId',100) end,
        error=case when (i.v->>'ok')::boolean then null else left(coalesce(i.v->>'error','No reason given.'),300) end
      from jsonb_array_elements(coalesce(input->'items','[]'::jsonb)) as i(v)
      where q.id=(i.v->>'id')::bigint and q.status='calling';
    return jsonb_build_object('ok',true);
  end if;
  raise exception 'Unknown push queue action.';
end $$;
revoke all on function public.siesie_push_queue(text,jsonb) from public, anon, authenticated;
grant execute on function public.siesie_push_queue(text,jsonb) to service_role;
