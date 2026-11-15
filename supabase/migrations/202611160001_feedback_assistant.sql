-- Siesie Assistant: Siesie's own thread in a customer's Messages, and support cases.
--
-- When a pro marks a job done, the payment is still held: Siesie checks in then, so a
-- problem is caught before any money moves. A star rating, then one-tap questions that
-- adapt to the answers and to where the money is; the last message offers to release the
-- payment (and post the stars) or hold it for review, through the booking's own confirm and
-- dispute actions. The thread also answers "where's my payment?", takes problem reports on
-- any paid booking, and reads free text.
--
-- The rules live in supabase/functions/_shared/assistant.ts and run in the siesie-assistant
-- Edge Function, which writes through siesie_assistant_service (service role only).
-- Customers read their thread through siesie_assistant; admins resolve support cases.
--
-- The star rating is the booking's public review (job data customerReview), posted when the
-- payment is released (or straight away if it already was): one rating per booking whichever
-- way it is given. Everything else the customer answers or writes stays private to Siesie.

create table public.siesie_feedback (
  id uuid primary key default gen_random_uuid(),
  job_id text not null unique references public.siesie_jobs(id) on delete cascade,
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  worker_id uuid not null references public.siesie_profiles(id) on delete cascade,
  status text not null default 'open' check (status in ('queued','open','done')),
  step text not null default 'rating' check (step in ('rating','tidiness','price','again','extras','issue','details','support','done')),
  rating smallint check (rating between 1 and 5),
  -- tidiness, priceClarity, rebook, tags, notes, issue, details, support, reported, flagged
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers)='object'),
  sentiment text check (sentiment in ('positive','neutral','negative')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.siesie_feedback(customer_id,created_at desc);
create index on public.siesie_feedback(worker_id);

create table public.siesie_assistant_messages (
  id uuid primary key default gen_random_uuid(),
  sequence bigint generated always as identity unique,
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  -- Set on messages about a booking's check-in; null on payment questions and free text.
  feedback_id uuid references public.siesie_feedback(id) on delete cascade,
  sender text not null check (sender in ('assistant','customer')),
  body text not null check (length(body) between 1 and 2000),
  -- A question or buttons: { step, kind: rating|choice|text|tags|actions, ... } for the interface to render.
  prompt jsonb check (prompt is null or jsonb_typeof(prompt)='object'),
  client_id text check (client_id is null or length(client_id) between 1 and 100),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique(customer_id,client_id)
);
create index on public.siesie_assistant_messages(customer_id,sequence);

create table public.siesie_support_cases (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique default ('SC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6))),
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  worker_id uuid references public.siesie_profiles(id) on delete set null,
  job_id text references public.siesie_jobs(id) on delete set null,
  feedback_id uuid references public.siesie_feedback(id) on delete set null,
  category text not null check (category in ('unfinished','quality','punctuality','damage','price','conduct','other')),
  summary text not null check (length(summary) between 1 and 2000),
  urgency text not null default 'normal' check (urgency in ('normal','high')),
  status text not null default 'open' check (status in ('open','resolved')),
  resolution text check (resolution is null or length(resolution) between 10 and 1000),
  resolved_at timestamptz,
  resolved_by uuid references public.siesie_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.siesie_support_cases(status,created_at desc);
-- One open case per conversation; a later report after a resolved case opens a new one.
create unique index siesie_support_cases_one_open on public.siesie_support_cases(feedback_id) where status='open';

-- Notices can point anywhere in the app (the Siesie thread, the insights page).
alter table public.siesie_notices add column if not exists link text check (link is null or (link ~ '^/[A-Za-z0-9/#?=&_.-]*$' and length(link)<=200));

alter table public.siesie_feedback enable row level security;
alter table public.siesie_assistant_messages enable row level security;
alter table public.siesie_support_cases enable row level security;
revoke all on public.siesie_feedback,public.siesie_assistant_messages,public.siesie_support_cases from anon,authenticated;

create function siesie_private.first_name(full_name text) returns text language sql immutable set search_path='' as $$
  select coalesce(nullif(split_part(trim(full_name),' ',1),''),'there');
$$;
-- Money reads as the app shows it (GH₵ 1,800.00), with a space that never breaks so the amount stays on one line.
create function siesie_private.feedback_cedis(amount numeric) returns text language sql immutable set search_path='' as $$
  select replace(siesie_private.cedis(amount),' ',chr(160));
$$;
-- Where the customer's money is, in the assistant's words (Money in assistant.ts).
create function siesie_private.feedback_money(status text) returns text language sql immutable set search_path='' as $$
  select case status when 'completed' then 'held' when 'in_progress' then 'working' when 'disputed' then 'on_hold' else 'released' end;
$$;

-- What the assistant knows about a booking (FeedbackContext in assistant.ts).
create function siesie_private.feedback_ctx(j public.siesie_jobs) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'customerFirst',(select siesie_private.first_name(name) from public.siesie_profiles where id=j.customer_id),
    'workerFirst',(select siesie_private.first_name(name) from public.siesie_profiles where id=j.worker_id),
    'workerId',j.worker_id,'service',j.data->>'service','jobTitle',coalesce(j.data->>'title','your job'),
    'existingRating',(j.data#>>'{customerReview,rating}')::int,
    'amount',coalesce((j.data#>>'{payment,amount}')::numeric,(j.data#>>'{quote,amount}')::numeric),
    'money',siesie_private.feedback_money(j.status));
$$;

-- The assistant's first message about a booking. Kept word for word with openingMessages()
-- in supabase/functions/_shared/assistant.ts, which the prototype uses.
create function siesie_private.feedback_opening(f public.siesie_feedback) returns void language plpgsql security definer set search_path='' as $$
declare j public.siesie_jobs; customer_name text; worker_name text;
begin
  select * into j from public.siesie_jobs where id=f.job_id;
  select siesie_private.first_name(name) into customer_name from public.siesie_profiles where id=f.customer_id;
  select siesie_private.first_name(name) into worker_name from public.siesie_profiles where id=f.worker_id;
  insert into public.siesie_assistant_messages(customer_id,feedback_id,sender,body,prompt) values(f.customer_id,f.id,'assistant',
    'Hi '||customer_name||'! 👋 '||worker_name||' has finished “'||coalesce(j.data->>'title','your job')||'”. How well did '||worker_name||' do the job?',
    jsonb_build_object('step','rating','kind','rating','note','1 is poor, 5 is excellent. Your stars appear on '||worker_name||'''s profile; anything you write stays with Siesie.'));
end $$;

-- Releasing the payment posts the stars the customer gave the assistant, unless they already
-- reviewed the booking: the customer confirming, or the inspection window closing.
create function siesie_private.feedback_review_on_release() returns trigger language plpgsql security definer set search_path='' as $$
declare given smallint;
begin
  if new.data ? 'customerReview' then return new; end if;
  select rating into given from public.siesie_feedback where job_id=new.id and rating is not null;
  if given is null then return new; end if;
  new.data := new.data||jsonb_build_object('customerReview',jsonb_build_object('rating',given,'text','','at',now()),
    'events',coalesce(new.data->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Review posted')));
  insert into public.siesie_notices(user_id,text,job_id) values(new.worker_id,'Review posted',new.id);
  return new;
end $$;
create trigger siesie_jobs_feedback_review before update of status on public.siesie_jobs
  for each row when (new.status='confirmed' and old.status is distinct from 'confirmed') execute function siesie_private.feedback_review_on_release();

-- A job marked done starts a check-in (so does a confirmed one that never had one). One at a
-- time: while one is open, the next waits its turn. Once a check-in has started, the thread
-- is told when the payment is released or put on hold, however that happened.
create function siesie_private.feedback_on_job_status() returns trigger language plpgsql security definer set search_path='' as $$
declare f public.siesie_feedback; busy boolean; worker_name text; title text := coalesce(new.data->>'title','your job'); amount numeric := (new.data#>>'{payment,amount}')::numeric; body text;
begin
  select * into f from public.siesie_feedback where job_id=new.id;
  if f.id is null then
    if new.status not in ('completed','confirmed') then return null; end if;
    busy := exists(select 1 from public.siesie_feedback where customer_id=new.customer_id and status='open');
    insert into public.siesie_feedback(job_id,customer_id,worker_id,status) values(new.id,new.customer_id,new.worker_id,case when busy then 'queued' else 'open' end) returning * into f;
    if f.status='open' then perform siesie_private.feedback_opening(f); end if;
    return null;
  end if;
  if f.status='queued' then return null; end if;
  select siesie_private.first_name(name) into worker_name from public.siesie_profiles where id=new.worker_id;
  if new.status='confirmed' then
    body := case when (new.data->>'autoConfirmed')::boolean
      then 'The inspection window on “'||title||'” has closed, so '||worker_name||'''s payment'||coalesce(' of '||siesie_private.feedback_cedis(amount),'')||' was released.'
      else 'Payment released: '||coalesce(siesie_private.feedback_cedis(amount),'the payment')||' is on its way to '||worker_name||'.' end
      ||case when new.data ? 'customerReview' and not (old.data ? 'customerReview') then ' Your stars are on '||worker_name||'''s profile.' else '' end;
  elsif new.status='disputed' then
    body := 'Payment on hold. Our team will review “'||title||'” before any money moves, usually within one working day. You can add photos and follow the review on your booking page.';
  else return null;
  end if;
  insert into public.siesie_assistant_messages(customer_id,feedback_id,sender,body) values(new.customer_id,f.id,'assistant',body);
  return null;
end $$;
create trigger siesie_jobs_feedback after update of status on public.siesie_jobs
  for each row when (new.status is distinct from old.status and new.status in ('completed','confirmed','disputed')) execute function siesie_private.feedback_on_job_status();

create function siesie_private.assistant_thread(uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'messages',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',m.id,'sequence',m.sequence,'feedbackId',m.feedback_id,'sender',m.sender,'body',m.body,'prompt',m.prompt,'readAt',m.read_at,'createdAt',m.created_at)) order by m.sequence)
      from (select * from public.siesie_assistant_messages where customer_id=uid order by sequence desc limit 200) m),'[]'::jsonb),
    'feedback',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'jobId',f.job_id,'workerId',f.worker_id,'status',f.status,'step',f.step,'rating',f.rating) order by f.created_at)
      from public.siesie_feedback f where f.customer_id=uid and f.status in ('open','queued')),'[]'::jsonb));
$$;

-- Customers read their Siesie thread and mark it read; admins resolve support cases.
create function public.siesie_assistant(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; sc public.siesie_support_cases; title text;
begin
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

-- Saves the customer's line and the assistant's replies. A retried client id was refused before this.
create function siesie_private.assistant_say(uid uuid,fid uuid,client text,echo text,messages jsonb) returns void language plpgsql security definer set search_path='' as $$
declare m jsonb;
begin
  if length(coalesce(client,''))=0 or length(coalesce(echo,'')) not between 1 and 2000 then raise exception 'Invalid answer.'; end if;
  if jsonb_typeof(coalesce(messages,'[]'::jsonb))<>'array' or jsonb_array_length(coalesce(messages,'[]'::jsonb))>6 then raise exception 'Invalid answer.'; end if;
  insert into public.siesie_assistant_messages(customer_id,feedback_id,sender,body,client_id,read_at) values(uid,fid,'customer',echo,client,now());
  for m in select value from jsonb_array_elements(coalesce(messages,'[]'::jsonb)) loop
    insert into public.siesie_assistant_messages(customer_id,feedback_id,sender,body,prompt) values(uid,fid,'assistant',m->>'body',case when jsonb_typeof(m->'prompt')='object' then m->'prompt' end);
  end loop;
end $$;

-- The Edge Function's door. Service role only.
--   load / load_job  a conversation and what the assistant knows about the booking
--   inbox            the customer's bookings with money in them, for payment questions
--   apply            one answer to the open question
--   report           reopen (or start) a booking's conversation to report a problem
--   say              a payment question or free-text message, and the reply
create function public.siesie_assistant_service(action text,input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare f public.siesie_feedback; j public.siesie_jobs; uid uuid:=(input->>'customerId')::uuid; c jsonb; nxt public.siesie_feedback; sc public.siesie_support_cases; review int; admin_row record;
begin
  if octet_length(input::text)>20000 then raise exception 'Request is too large.'; end if;
  if uid is null or not exists(select 1 from public.siesie_profiles where id=uid and role='customer') then raise exception 'Customer access required.' using errcode='42501'; end if;
  -- The same request sent twice (a retry) changes nothing.
  if action in ('apply','report','say') and exists(select 1 from public.siesie_assistant_messages where customer_id=uid and client_id=input->>'clientId') then return siesie_private.assistant_thread(uid); end if;

  if action='inbox' then
    return jsonb_build_object('customerFirst',(select siesie_private.first_name(name) from public.siesie_profiles where id=uid),
      'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'title',coalesce(x.data->>'title','your job'),'status',x.status,
        'amount',(x.data#>>'{payment,amount}')::numeric,'confirmBy',x.data->>'confirmBy','workerFirst',siesie_private.first_name(p.name),'workerId',x.worker_id,
        'service',x.data->>'service','createdAt',x.created_at) order by x.created_at desc)
        from (select * from public.siesie_jobs where customer_id=uid and status in ('in_progress','completed','disputed','confirmed','closed') order by created_at desc limit 20) x
        join public.siesie_profiles p on p.id=x.worker_id),'[]'::jsonb));
  elsif action='say' then
    perform siesie_private.assistant_say(uid,null,input->>'clientId',input->>'echo',input->'messages');
    return siesie_private.assistant_thread(uid);
  elsif action in ('load_job','report') then
    select * into j from public.siesie_jobs where id=input->>'jobId' and customer_id=uid for update;
    if j.id is null or j.status not in ('in_progress','completed','disputed','confirmed','closed') then raise exception 'Choose one of your paid bookings.'; end if;
    select * into f from public.siesie_feedback where job_id=j.id for update;
    if action='load_job' then
      return jsonb_build_object('ctx',siesie_private.feedback_ctx(j),'state',case when f.id is null then null else jsonb_build_object('id',f.id,'jobId',f.job_id,'status',f.status,'step',f.step,'rating',f.rating,'answers',f.answers,
        'hasCase',exists(select 1 from public.siesie_support_cases where feedback_id=f.id and status='open')) end);
    end if;
    if exists(select 1 from public.siesie_feedback where customer_id=uid and status='open') then raise exception 'Answer the open question in your Siesie thread first.'; end if;
    c := input->'patch';
    if c->>'step' is distinct from 'issue' or jsonb_typeof(c->'answers')<>'object' then raise exception 'Invalid report.'; end if;
    if f.id is null then
      insert into public.siesie_feedback(job_id,customer_id,worker_id,status,step,answers) values(j.id,uid,j.worker_id,'open','issue',c->'answers') returning * into f;
    else
      update public.siesie_feedback set status='open',step='issue',answers=answers||(c->'answers'),updated_at=now() where id=f.id returning * into f;
    end if;
    perform siesie_private.assistant_say(uid,f.id,input->>'clientId',input->>'echo',input->'messages');
    return siesie_private.assistant_thread(uid);
  end if;

  select * into f from public.siesie_feedback where id=(input->>'feedbackId')::uuid and customer_id=uid for update;
  if f.id is null then raise exception 'Conversation unavailable.' using errcode='42501'; end if;
  select * into j from public.siesie_jobs where id=f.job_id;
  if action='load' then
    return jsonb_build_object('ctx',siesie_private.feedback_ctx(j),
      'state',jsonb_build_object('id',f.id,'jobId',f.job_id,'status',f.status,'step',f.step,'rating',f.rating,'answers',f.answers,
        'hasCase',exists(select 1 from public.siesie_support_cases where feedback_id=f.id and status='open')));
  elsif action<>'apply' then raise exception 'Unknown assistant service action.';
  end if;
  if f.status<>'open' or f.step is distinct from input->>'expectedStep' then raise exception 'This question has already been answered.'; end if;
  c := input->'patch';
  if coalesce(c->>'status','open') not in ('open','done') or (c ? 'rating' and (c->>'rating')::int not between 1 and 5) then raise exception 'Invalid feedback update.'; end if;
  perform siesie_private.assistant_say(uid,f.id,input->>'clientId',input->>'echo',input->'messages');
  update public.siesie_feedback set step=coalesce(c->>'step',step),status=coalesce(c->>'status',status),
    rating=coalesce((c->>'rating')::smallint,rating),answers=answers||coalesce(c->'answers','{}'::jsonb),
    sentiment=coalesce(c->>'sentiment',sentiment),updated_at=now() where id=f.id returning * into f;
  -- Stars given after the payment was released become the review straight away (before then,
  -- releasing the payment posts them), unless the customer already reviewed the booking.
  review := (input->>'review')::int;
  if review between 1 and 5 and not (j.data ? 'customerReview') and j.status in ('confirmed','closed') then
    update public.siesie_jobs set data=jsonb_set(data,'{customerReview}',jsonb_build_object('rating',review,'text','','at',now()))
      || jsonb_build_object('events',coalesce(data->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by','customer','text','Review posted')))
      where id=j.id;
    insert into public.siesie_notices(user_id,text,job_id) values(f.worker_id,'Review posted',j.id);
  end if;
  if jsonb_typeof(input->'supportCase')='object' and not exists(select 1 from public.siesie_support_cases where feedback_id=f.id and status='open') then
    insert into public.siesie_support_cases(customer_id,worker_id,job_id,feedback_id,category,summary,urgency)
      values(uid,f.worker_id,j.id,f.id,input#>>'{supportCase,category}',left(input#>>'{supportCase,summary}',2000),coalesce(input#>>'{supportCase,urgency}','normal')) returning * into sc;
    insert into public.siesie_assistant_messages(customer_id,feedback_id,sender,body,prompt) values(uid,f.id,'assistant',
      'I''ve opened support case '||sc.reference||'. Our support team will contact you within one working day.',
      jsonb_build_object('step','done','kind','actions','actions',jsonb_build_array(jsonb_build_object('kind','link','label','View your booking','href','/jobs/'||j.id))));
    for admin_row in select id from public.siesie_profiles where role='admin' loop
      insert into public.siesie_notices(user_id,text,job_id,link) values(admin_row.id,
        case when sc.urgency='high' then 'Urgent support case ' else 'New support case ' end||sc.reference||' ('||sc.category||') on “'||coalesce(j.data->>'title',j.id)||'”.',j.id,'/admin/insights#cases');
    end loop;
  end if;
  -- When a conversation finishes, the next booking waiting for feedback gets its turn.
  if f.status='done' then
    select * into nxt from public.siesie_feedback where customer_id=uid and status='queued' order by created_at limit 1 for update;
    if nxt.id is not null then
      update public.siesie_feedback set status='open',updated_at=now() where id=nxt.id returning * into nxt;
      perform siesie_private.feedback_opening(nxt);
    end if;
  end if;
  return siesie_private.assistant_thread(uid);
end $$;

-- Snapshot: as in 202611150001, plus notice links, and feedback and support cases (a
-- customer sees their own; admins see all; pros see neither).
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when p.id=auth.uid() or siesie_private.is_admin() then p.avatar else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'conversationId',n.conversation_id,'link',n.link,'at',n.created_at,'read',n.read)) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id),
    'feedback',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',f.id,'jobId',f.job_id,'customerId',f.customer_id,'workerId',f.worker_id,'status',f.status,'step',f.step,'rating',f.rating,'answers',f.answers,'sentiment',f.sentiment,'createdAt',f.created_at,'updatedAt',f.updated_at)) order by f.created_at desc)
      from public.siesie_feedback f where f.customer_id=auth.uid() or siesie_private.is_admin()),'[]'),
    'supportCases',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s.id,'reference',s.reference,'customerId',s.customer_id,'workerId',s.worker_id,'jobId',s.job_id,'feedbackId',s.feedback_id,'category',s.category,'summary',s.summary,'urgency',s.urgency,'status',s.status,'resolution',s.resolution,'resolvedAt',s.resolved_at,'createdAt',s.created_at)) order by s.created_at desc)
      from public.siesie_support_cases s where s.customer_id=auth.uid() or siesie_private.is_admin()),'[]')
  );
$$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_assistant(text,jsonb) from public,anon;
grant execute on function public.siesie_assistant(text,jsonb) to authenticated;
revoke all on function public.siesie_assistant_service(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_assistant_service(text,jsonb) to service_role;
