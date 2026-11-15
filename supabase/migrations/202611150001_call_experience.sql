-- Calling experience: "Ringing" (the other device has the call), call history with
-- durations, and missed-call notices that open the conversation to call back.
-- siesie_call is unchanged except for the three marked additions.

alter table public.siesie_calls add column if not exists delivered_at timestamptz;
alter table public.siesie_notices add column if not exists conversation_id uuid references public.siesie_conversations(id) on delete set null;

create or replace function siesie_private.call_view(c public.siesie_calls) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',c.id,'conversationId',c.conversation_id,'callerId',c.caller_id,'calleeId',c.callee_id,
    'mode',c.mode,'state',c.state,'createdAt',c.created_at,'acceptedAt',c.accepted_at,'deliveredAt',c.delivered_at,'endedAt',c.ended_at,
    'peerName',(select name from public.siesie_profiles where id=case when auth.uid()=c.caller_id then c.callee_id else c.caller_id end));
$$;

create or replace function public.siesie_call(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); device uuid:=(input->>'device')::uuid; cid uuid:=(input->>'callId')::uuid;
  c public.siesie_calls; conv public.siesie_conversations; peer uuid; expired public.siesie_calls;
  sig public.siesie_call_signals; k text:=input->>'kind'; signal_payload jsonb:=input->'payload';
begin
  if actor is null or not exists(select 1 from public.siesie_profiles where id=actor and role in ('customer','worker')) then raise exception 'Log in as a customer or pro to call.' using errcode='42501'; end if;
  if device is null or coalesce(octet_length(input::text),0)>80000 then raise exception 'Invalid call request.'; end if;
  -- Sorted participant locks serialize call creation, including opposite-direction calls.
  if action='create' then
    select * into conv from public.siesie_conversations where id=(input->>'conversationId')::uuid and actor in (customer_id,worker_id);
    if conv.id is null then raise exception 'Open a conversation with this person first.' using errcode='42501'; end if;
    peer:=case when actor=conv.customer_id then conv.worker_id else conv.customer_id end;
    perform pg_advisory_xact_lock(hashtextextended(least(actor,peer)::text,13));
    perform pg_advisory_xact_lock(hashtextextended(greatest(actor,peer)::text,13));
  end if;
  for expired in update public.siesie_calls set state=case when state='ringing' then 'missed' else 'ended' end,ended_at=now()
    where (actor in (caller_id,callee_id) or peer in (caller_id,callee_id)) and state in ('ringing','accepted') and (
      (state='ringing' and created_at<now()-interval '45 seconds') or caller_seen<now()-interval '90 seconds' or
      (state='accepted' and callee_seen<now()-interval '90 seconds') or created_at<now()-interval '1 hour') returning * loop
    delete from public.siesie_call_signals where call_id=expired.id;
    -- (1) The notice names the conversation, so it opens the chat to call back.
    if expired.state='missed' then insert into public.siesie_notices(user_id,text,conversation_id) values(expired.callee_id,'Missed '||expired.mode||' call from '||(select name from public.siesie_profiles where id=expired.caller_id),expired.conversation_id); end if;
  end loop;
  -- (2) Call history for one conversation: the latest 50 calls. A call that dropped is
  -- timed to the last heartbeat, not to when the sweep noticed.
  if action='history' then
    select * into conv from public.siesie_conversations where id=(input->>'conversationId')::uuid and actor in (customer_id,worker_id);
    if conv.id is null then raise exception 'Conversation unavailable.' using errcode='42501'; end if;
    return jsonb_build_object('calls',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'mode',h.mode,'state',h.state,'outgoing',h.caller_id=actor,
      'createdAt',h.created_at,'acceptedAt',h.accepted_at,'endedAt',h.ended_at,
      'seconds',case when h.accepted_at is not null and h.ended_at is not null then greatest(0,floor(extract(epoch from
        least(h.ended_at,least(h.caller_seen,coalesce(h.callee_seen,h.caller_seen))+interval '3 seconds')-h.accepted_at)))::integer end) order by h.created_at desc)
      from (select * from public.siesie_calls where conversation_id=conv.id order by created_at desc limit 50) h),'[]'::jsonb));
  end if;
  if action='create' then
    select * into c from public.siesie_calls where id=cid;
    if c.id is not null then
      if c.caller_id=actor and c.caller_device=device and c.conversation_id=conv.id and c.mode=input->>'mode' then return jsonb_build_object('call',siesie_private.call_view(c),'signals','[]'::jsonb,'owned',true); end if;
      raise exception 'Call identifier already used.';
    end if;
    if exists(select 1 from public.siesie_calls where state in ('ringing','accepted') and (actor in (caller_id,callee_id) or peer in (caller_id,callee_id))) then raise exception 'One of you is already on a call. Try again shortly.'; end if;
    if (select count(*) from public.siesie_calls where caller_id=actor and created_at>now()-interval '5 minutes')>=8 then raise exception 'Please wait a few minutes before calling again.'; end if;
    insert into public.siesie_calls(id,conversation_id,caller_id,callee_id,mode,caller_device) values(cid,conv.id,actor,peer,input->>'mode',device) returning * into c;
  else
    if cid is null and action='sync' then
      select * into c from public.siesie_calls where actor in (caller_id,callee_id) and state in ('ringing','accepted') order by created_at desc limit 1;
    else
      select * into c from public.siesie_calls where id=cid and actor in (caller_id,callee_id) for update;
    end if;
    if c.id is null then
      if action='sync' and cid is null then return jsonb_build_object('call',null,'signals','[]'::jsonb,'owned',false); end if;
      raise exception 'Call unavailable.' using errcode='42501';
    end if;
    if action='accept' then
      if c.callee_id<>actor or c.state<>'ringing' then raise exception 'This call has already been answered or ended.'; end if;
      update public.siesie_calls set state='accepted',callee_device=device,callee_seen=now(),accepted_at=now(),delivered_at=coalesce(delivered_at,now()) where id=c.id returning * into c;
    elsif action='decline' then
      if c.callee_id<>actor or c.state<>'ringing' then raise exception 'This call has already been answered or ended.'; end if;
      update public.siesie_calls set state='declined',ended_at=now() where id=c.id returning * into c;
    elsif action in ('end','signal','relay') then
      if (actor=c.caller_id and device<>c.caller_device) or (actor=c.callee_id and device is distinct from c.callee_device) then raise exception 'This call is open on another device.' using errcode='42501'; end if;
      if action='end' then
        update public.siesie_calls set state='ended',ended_at=now() where id=c.id and state in ('ringing','accepted') returning * into expired;
        if expired.id is not null then c:=expired; end if;
      else
        if c.state not in ('ringing','accepted') then raise exception 'This call has ended.'; end if;
        if action='relay' then
          if (actor=c.caller_id and c.caller_relays>=3) or (actor=c.callee_id and c.callee_relays>=3) then raise exception 'Call connection limit reached. Start a new call.'; end if;
          update public.siesie_calls set caller_relays=caller_relays+case when actor=caller_id then 1 else 0 end,callee_relays=callee_relays+case when actor=callee_id then 1 else 0 end where id=c.id;
          return jsonb_build_object('allowed',true);
        end if;
        if k not in ('offer','answer','candidate') or k is null or jsonb_typeof(signal_payload) is distinct from 'object' then raise exception 'Invalid call signal.'; end if;
        if (k='offer' and actor<>c.caller_id) or (k='answer' and (actor<>c.callee_id or c.state<>'accepted')) then raise exception 'Invalid call signal sender.' using errcode='42501'; end if;
        if (k in ('offer','answer') and (signal_payload->>'type' is distinct from k or length(coalesce(signal_payload->>'sdp','')) not between 1 and 65000)) or
           (k='candidate' and length(coalesce(signal_payload->>'candidate','')) not between 1 and 4000) then raise exception 'Invalid call signal payload.'; end if;
        select * into sig from public.siesie_call_signals where call_id=c.id and sender_id=actor and client_id=(input->>'clientId')::uuid;
        if sig.sequence is not null then
          if sig.kind<>k or sig.payload<>signal_payload then raise exception 'Signal key already used.'; end if;
        else
          if (select count(*) from public.siesie_call_signals where call_id=c.id and sender_id=actor)>=200 then raise exception 'Too many call signals.'; end if;
          insert into public.siesie_call_signals(call_id,sender_id,client_id,kind,payload) values(c.id,actor,(input->>'clientId')::uuid,k,signal_payload);
        end if;
      end if;
    elsif action<>'sync' then raise exception 'Unknown call action.';
    end if;
  end if;
  if c.state in ('declined','ended','missed') then delete from public.siesie_call_signals where call_id=c.id;
  elsif action='sync' then
    -- (3) The callee's device has the ringing call: the caller now sees "Ringing".
    update public.siesie_calls set caller_seen=case when actor=caller_id and device=caller_device then now() else caller_seen end,
      callee_seen=case when actor=callee_id and device=callee_device then now() else callee_seen end,
      delivered_at=case when actor=callee_id and state='ringing' then coalesce(delivered_at,now()) else delivered_at end
      where id=c.id returning * into c;
  end if;
  return jsonb_build_object('call',siesie_private.call_view(c),
    'owned',case when actor=c.caller_id then device=c.caller_device else device is not distinct from c.callee_device end,
    'signals',coalesce((select jsonb_agg(jsonb_build_object('sequence',sequence,'kind',kind,'payload',payload) order by sequence)
      from public.siesie_call_signals where call_id=c.id and sender_id<>actor and sequence>coalesce((input->>'after')::bigint,0)
        and (device=c.caller_device and actor=c.caller_id or device=c.callee_device and actor=c.callee_id)),'[]'));
end $$;

-- Snapshot: unchanged from 202611140001 except that notices carry their conversation.
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when p.id=auth.uid() or siesie_private.is_admin() then p.avatar else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'conversationId',n.conversation_id,'at',n.created_at,'read',n.read)) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

revoke all on function siesie_private.call_view(public.siesie_calls) from public,anon,authenticated;
revoke all on function public.siesie_call(text,jsonb) from public,anon;
grant execute on function public.siesie_call(text,jsonb) to authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
