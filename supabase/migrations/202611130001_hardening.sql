-- Hardening: rate limits, lighter polling, bounded notices, retention and consistent
-- worker statistics. Forward-only; apply once after 202611120002_geolocation.sql.
--
-- Nothing here changes what a booking, payment or payout does. It limits how fast
-- one account can create work for everyone else, stops read requests from taking
-- row locks, and adds the indexes the scheduled jobs and call checks rely on.

-- 1. Indexes ----------------------------------------------------------------
create index if not exists siesie_messages_sender_recent on public.siesie_messages(sender_id, created_at desc);
create index if not exists siesie_conversations_worker on public.siesie_conversations(worker_id);
create index if not exists siesie_jobs_status on public.siesie_jobs(status);
-- Refund updates look a job up by its payment reference.
create index if not exists siesie_jobs_payment_reference on public.siesie_jobs((data#>>'{payment,reference}')) where data ? 'payment';
-- The payout run looks for payouts that still need sending or checking.
create index if not exists siesie_jobs_payout_open on public.siesie_jobs((data#>>'{payout,status}')) where data#>>'{payout,status}' in ('queued','sending','failed');
-- Every open page asks "is anyone calling me?" every few seconds.
create index if not exists siesie_calls_active_caller on public.siesie_calls(caller_id) where state in ('ringing','accepted');
create index if not exists siesie_calls_active_callee on public.siesie_calls(callee_id) where state in ('ringing','accepted');
create index if not exists siesie_notices_unalerted on public.siesie_notices(created_at) where alerted_at is null;

-- 2. Cooldowns for Edge Functions --------------------------------------------
-- One row per key (for example "payouts:<user id>"). siesie_throttle returns true
-- when the key has not been used within the window, and records this use.
create table public.siesie_throttles (
  key text primary key check (length(key) between 1 and 200),
  at timestamptz not null default now()
);
alter table public.siesie_throttles enable row level security;
revoke all on public.siesie_throttles from anon, authenticated;

create function public.siesie_throttle(throttle_key text, window_seconds integer) returns boolean language plpgsql security definer set search_path = '' as $$
declare hit boolean;
begin
  if throttle_key is null or length(throttle_key) not between 1 and 200 or window_seconds is null or window_seconds not between 1 and 86400 then
    raise exception 'Invalid throttle.';
  end if;
  insert into public.siesie_throttles as t(key,at) values(throttle_key,now())
    on conflict(key) do update set at=now() where t.at<now()-make_interval(secs=>window_seconds)
    returning true into hit;
  return coalesce(hit,false);
end $$;
revoke all on function public.siesie_throttle(text,integer) from public,anon,authenticated;
grant execute on function public.siesie_throttle(text,integer) to service_role;

-- 3. Booking requests ---------------------------------------------------------
-- Every request notifies and emails a professional. A customer can have ten waiting
-- for an answer at once, and send thirty in any hour.
create function siesie_private.limit_booking_requests() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.siesie_jobs where customer_id=new.customer_id and status='requested')>=10 then
    raise exception 'You have 10 requests waiting for a reply. Wait for a pro to answer, or withdraw one, before sending another.';
  end if;
  if (select count(*) from public.siesie_jobs where customer_id=new.customer_id and created_at>now()-interval '1 hour')>=30 then
    raise exception 'That is a lot of booking requests in a short time. Please try again in an hour.';
  end if;
  return new;
end $$;
create trigger siesie_jobs_request_limit before insert on public.siesie_jobs
  for each row execute function siesie_private.limit_booking_requests();

-- 4. Messaging ---------------------------------------------------------------
-- Same behaviour as before, with three changes:
--   * reading a conversation no longer locks its row (inboxes poll every few seconds);
--   * a person can send 30 new messages a minute (retries of a sent message don't count);
--   * a customer can start 30 new conversations an hour.
create or replace function public.siesie_chat(route text,input jsonb default null,after_sequence bigint default 0,page_limit integer default 100)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; c public.siesie_conversations; m public.siesie_messages;
  peer uuid; cid uuid; customer uuid; worker uuid; suffix text; messages jsonb;
begin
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

-- 5. Worker profiles ----------------------------------------------------------
-- Same fields as before. The three statistics now come from one pass over the worker's
-- jobs instead of four, and "jobs done" no longer counts a job that was refunded in
-- full, as in the test builds. Ratings are unchanged: a review left on a refunded job
-- still counts here (the test builds leave it out; which is right is a product decision).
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

-- 6. Snapshot -------------------------------------------------------------------
-- Unchanged except that it returns a person's 100 most recent notices instead of every
-- notice they have ever had. The app re-reads this every 20 seconds.
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

-- 7. Retention ------------------------------------------------------------------
-- Clears data that has no further use. Nothing runs it until it is scheduled
-- (supabase/maintenance.sql), and each period can be overridden:
--   select public.siesie_maintenance('{"noticeDays":120,"callDays":60,"emailDays":365}');
-- Bookings, payments, payouts, refunds, messages and accounts are never touched.
create function public.siesie_maintenance(input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  notice_days integer := least(greatest(coalesce((input->>'noticeDays')::integer,90),30),3650);
  call_days integer := least(greatest(coalesce((input->>'callDays')::integer,90),7),3650);
  email_days integer := least(greatest(coalesce((input->>'emailDays')::integer,180),30),3650);
  n_closed integer; n_signals integer; n_calls integer; n_notices integer; n_emails integer; n_throttles integer;
begin
  -- Calls nobody came back to are finished, so their connection details can go.
  update public.siesie_calls set state=case when state='ringing' then 'missed' else 'ended' end,ended_at=now()
    where state in ('ringing','accepted') and created_at<now()-interval '2 hours';
  get diagnostics n_closed = row_count;
  delete from public.siesie_call_signals s using public.siesie_calls c where c.id=s.call_id and c.state not in ('ringing','accepted');
  get diagnostics n_signals = row_count;
  delete from public.siesie_calls where state not in ('ringing','accepted') and created_at<now()-make_interval(days=>call_days);
  get diagnostics n_calls = row_count;
  -- Read notices after the period; unread ones after four times as long.
  delete from public.siesie_notices where (read and created_at<now()-make_interval(days=>notice_days)) or created_at<now()-make_interval(days=>notice_days*4);
  get diagnostics n_notices = row_count;
  delete from public.siesie_emails where status in ('sent','skipped','failed') and created_at<now()-make_interval(days=>email_days);
  get diagnostics n_emails = row_count;
  delete from public.siesie_throttles where at<now()-interval '1 day';
  get diagnostics n_throttles = row_count;
  return jsonb_build_object('callsClosed',n_closed,'callSignals',n_signals,'calls',n_calls,'notices',n_notices,'emails',n_emails,'throttles',n_throttles);
end $$;
revoke all on function public.siesie_maintenance(jsonb) from public,anon,authenticated;
grant execute on function public.siesie_maintenance(jsonb) to service_role;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_chat(text,jsonb,bigint,integer) from public;
grant execute on function public.siesie_chat(text,jsonb,bigint,integer) to authenticated;
