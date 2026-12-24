-- Run once in your Supabase SQL editor. Review first.
-- Atomic setup: a failure rolls back all changes. No demo users or payments are seeded.
begin;

-- 202609210001_marketplace.sql
-- Siesie live data. No sample identities, jobs, documents or payments are seeded.
create schema if not exists siesie_private;
revoke all on schema siesie_private from public;

create table public.siesie_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('customer','worker','admin')),
  name text not null check (length(name) between 2 and 100),
  phone text not null default '', area text not null default '',
  created_at timestamptz not null default now()
);
create table public.siesie_workers (
  id uuid primary key references public.siesie_profiles(id) on delete cascade,
  verification text not null default 'not_submitted' check (verification in ('not_submitted','pending','verified','rejected')),
  verification_note text, data jsonb not null default '{}'::jsonb
);
create table public.siesie_worker_private (
  id uuid primary key references public.siesie_workers(id) on delete cascade,
  payout jsonb not null default '{}'::jsonb,
  documents jsonb
);
create table public.siesie_jobs (
  id text primary key,
  customer_id uuid not null references public.siesie_profiles(id),
  worker_id uuid not null references public.siesie_workers(id),
  status text not null default 'requested' check (status in ('requested','quoted','declined','cancelled','in_progress','completed','confirmed','disputed','closed')),
  data jsonb not null,
  created_at timestamptz not null default now(),
  check (customer_id <> worker_id)
);
create index on public.siesie_jobs(customer_id, created_at desc);
create index on public.siesie_jobs(worker_id, created_at desc);
create table public.siesie_settings (
  id boolean primary key default true check (id),
  commission_pct numeric not null default 10 check (commission_pct between 0 and 30),
  confirm_window_hours integer not null default 48 check (confirm_window_hours between 24 and 168)
);
insert into public.siesie_settings(id) values (true);
create table public.siesie_notices (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references public.siesie_profiles(id) on delete cascade,
  text text not null, job_id text references public.siesie_jobs(id), created_at timestamptz not null default now(), read boolean not null default false
);
create index on public.siesie_notices(user_id, created_at desc);
create table public.siesie_conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.siesie_profiles(id),
  worker_id uuid not null references public.siesie_workers(id),
  created_at timestamptz not null default now(), unique(customer_id,worker_id)
);
create table public.siesie_messages (
  id uuid primary key default gen_random_uuid(), sequence bigint generated always as identity unique,
  conversation_id uuid not null references public.siesie_conversations(id) on delete cascade,
  sender_id uuid not null references public.siesie_profiles(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  client_id text not null check (length(client_id) between 1 and 100),
  created_at timestamptz not null default now(), unique(conversation_id,sender_id,client_id)
);
create index on public.siesie_messages(conversation_id,sequence);
create table public.siesie_read_cursors (
  conversation_id uuid not null references public.siesie_conversations(id) on delete cascade,
  user_id uuid not null references public.siesie_profiles(id), sequence bigint not null default 0,
  read_at timestamptz not null default now(), primary key(conversation_id,user_id)
);

-- Direct browser writes are denied. The narrowly scoped RPCs below validate
-- membership, roles and state transitions inside the database transaction.
do $$ declare t text; begin
  foreach t in array array['profiles','workers','worker_private','jobs','settings','notices','conversations','messages','read_cursors'] loop
    execute format('alter table public.siesie_%I enable row level security',t);
    execute format('revoke all on public.siesie_%I from anon, authenticated',t);
  end loop;
end $$;

create function siesie_private.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.siesie_profiles where id=auth.uid() and role='admin');
$$;
create function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare r text; n text;
begin
  r := case when new.raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end;
  n := left(trim(coalesce(new.raw_user_meta_data->>'name','')),100);
  if length(n)<2 then n := 'New member'; end if;
  insert into public.siesie_profiles(id,role,name,phone,area)
    values(new.id,r,n,left(coalesce(new.raw_user_meta_data->>'phone',''),30),left(coalesce(new.raw_user_meta_data->>'area',''),100));
  if r='worker' then
    insert into public.siesie_workers(id) values(new.id);
    insert into public.siesie_worker_private(id) values(new.id);
  end if;
  return new;
end $$;
create trigger siesie_new_account after insert on auth.users for each row execute function siesie_private.new_account();

-- Also provision profiles for accounts created before this migration was applied.
insert into public.siesie_profiles(id,role,name,phone,area)
select id,case when raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end,
  case when length(trim(coalesce(raw_user_meta_data->>'name','')))<2 then 'New member' else left(trim(raw_user_meta_data->>'name'),100) end,
  left(coalesce(raw_user_meta_data->>'phone',''),30),left(coalesce(raw_user_meta_data->>'area',''),100)
from auth.users on conflict(id) do nothing;
insert into public.siesie_workers(id) select id from public.siesie_profiles where role='worker' on conflict(id) do nothing;
insert into public.siesie_worker_private(id) select id from public.siesie_workers on conflict(id) do nothing;

create function siesie_private.job_view(j public.siesie_jobs) returns jsonb language sql stable set search_path = '' as $$
  select j.data || jsonb_build_object('id',j.id,'customerId',j.customer_id,'workerId',j.worker_id,'status',j.status,'createdAt',j.created_at)
    || case when j.worker_id=auth.uid() and j.status in ('requested','quoted','declined','cancelled') then jsonb_build_object('address','Shared after payment') else '{}'::jsonb end;
$$;
create function siesie_private.worker_view(w public.siesie_workers) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',w.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,
    'joinedAt',p.created_at,'verification',w.verification,'verificationNote',case when p.id=auth.uid() or siesie_private.is_admin() then w.verification_note else null end,
    'services',coalesce(w.data->'services','[]'),'areas',coalesce(w.data->'areas','[]'),'baseArea',coalesce(w.data->>'baseArea',p.area),'bio',coalesce(w.data->>'bio',''),
    'pricing',coalesce(w.data->'pricing','{"mode":"quote","from":100,"to":500,"unit":"per job"}'),
    'availability',coalesce(w.data->'availability','{"days":[],"note":""}'),'yearsExperience',coalesce(w.data->'yearsExperience','0'),
    'portfolio',coalesce(w.data->'portfolio','[]'),
    'payout',case when p.id=auth.uid() or siesie_private.is_admin() then priv.payout else '{"type":"momo","network":"mtn","number":"","name":""}'::jsonb end,
    'ghanaCard',case when p.id=auth.uid() or siesie_private.is_admin() then priv.documents else null end,
    'rating', (select round(avg((j.data#>>'{customerReview,rating}')::numeric),1) from public.siesie_jobs j where j.worker_id=w.id and j.status in ('confirmed','closed')),
    'reviewCount',(select count(*) from public.siesie_jobs j where j.worker_id=w.id and j.data ? 'customerReview'),
    'jobsDone',(select count(*) from public.siesie_jobs j where j.worker_id=w.id and j.status in ('confirmed','closed'))
  ) from public.siesie_profiles p join public.siesie_worker_private priv on priv.id=p.id where p.id=w.id;
$$;
create function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at)) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc) from public.siesie_notices n where n.user_id=auth.uid()),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours) from public.siesie_settings where id)
  );
$$;

create function siesie_private.check_photos(photos jsonb, folder text, bucket text default 'siesie-private') returns void language plpgsql set search_path = '' as $$
declare p jsonb; prefix text := 'storage://'||bucket||'/'||auth.uid()||'/'||folder||'/';
begin
  if jsonb_typeof(photos) is distinct from 'array' then raise exception 'Add up to six photos.'; end if;
  if jsonb_array_length(photos)>6 then raise exception 'Add up to six photos.'; end if;
  for p in select value from jsonb_array_elements(photos) loop
    if coalesce(p->>'src','') not like prefix||'%' or length(p->>'caption')>200 then raise exception 'Upload your photos before submitting.'; end if;
    if not exists(select 1 from storage.objects o where o.bucket_id=bucket and o.name=substring(p->>'src' from length('storage://'||bucket||'/')+1)) then raise exception 'Upload your photos before submitting.'; end if;
  end loop;
end $$;
create function siesie_private.check_worker(d jsonb) returns void language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(d->'services') is distinct from 'array' or jsonb_typeof(d->'areas') is distinct from 'array' or jsonb_typeof(d#>'{availability,days}') is distinct from 'array' then raise exception 'Choose services, areas and available days.'; end if;
  if d->>'yearsExperience' is null or d#>>'{pricing,from}' is null or d#>>'{pricing,to}' is null
    or coalesce(d#>>'{pricing,mode}','') not in ('quote','fixed') or coalesce(d->>'baseArea','')='' then raise exception 'Complete your experience and pricing.'; end if;
  if exists(select 1 from jsonb_array_elements_text(d#>'{availability,days}') day where day !~ '^[0-6]$') or jsonb_array_length(d->'areas') not between 1 and 100 then raise exception 'Choose valid areas and working days.'; end if;
  if length(trim(coalesce(d->>'bio','')))<20 or length(d->>'bio')>1200 or jsonb_array_length(coalesce(d->'services','[]')) not between 1 and 3
    or exists(select 1 from jsonb_array_elements_text(d->'services') s where s not in ('tiling','cleaning','maintenance'))
    or not (coalesce(d->'areas','[]') ? (d->>'baseArea'))
    or (d->>'yearsExperience')::numeric not between 0 and 60
    or (d#>>'{pricing,from}')::numeric not between 0.01 and 1000000
    or (d#>>'{pricing,to}')::numeric not between (d#>>'{pricing,from}')::numeric and 1000000
    or length(trim(coalesce(d#>>'{pricing,unit}','')))=0
    or jsonb_array_length(coalesce(d#>'{availability,days}','[]')) not between 1 and 7
    then raise exception 'Complete the services, areas, experience, pricing and availability fields.'; end if;
end $$;
create function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if octet_length(input::text)>100000 then raise exception 'Request is too large.'; end if;
  select * into cfg from public.siesie_settings where id;
  if action='read_notices' then
    update public.siesie_notices set read=true where user_id=actor.id; return 'null';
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
      if (input->>'approve')::boolean and (docs->>'frontPhoto' is null or docs->>'selfie' is null) then raise exception 'Both identity photos are required.'; end if;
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
        d := w.data || (select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(input) where key in ('services','areas','baseArea','bio','pricing','availability','yearsExperience'));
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
        if coalesce(input->>'ghanaCardNumber','') !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
        select documents into docs from public.siesie_worker_private where id=wid;
        docs := coalesce(docs,'{}') || jsonb_strip_nulls(jsonb_build_object('number',input->>'ghanaCardNumber','submittedAt',now(),'frontPhoto',input->>'frontPhoto','selfie',input->>'selfie'));
        perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',docs->>'frontPhoto'),jsonb_build_object('src',docs->>'selfie')),'verification');
        update public.siesie_worker_private set documents=docs where id=wid;
        update public.siesie_workers set verification='pending',verification_note=null where id=wid;
      end if;
    end if;
    return to_jsonb(wid);
  elsif action='request_booking' then
    if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
    select * into w from public.siesie_workers where id=(input->>'workerId')::uuid and verification='verified' for share;
    if w.id is null or (w.data->'services' ? (input->>'service')) is not true or (w.data->'areas' ? (input->>'area')) is not true then raise exception 'Choose a verified worker who covers this service and area.'; end if;
    jid := input->>'id';
    if coalesce(jid,'') !~ '^SS-[A-Z0-9-]{12,36}$' or length(trim(coalesce(input->>'title',''))) not between 4 and 200 or length(trim(coalesce(input->>'scope',''))) not between 20 and 4000 or length(trim(coalesce(input->>'address',''))) not between 4 and 500 or coalesce((input->>'preferredDate')::date,'1900-01-01')<current_date then raise exception 'Complete the job title, details, address and date.'; end if;
    perform siesie_private.check_photos(coalesce(input->'photos','[]'),'jobs/'||jid);
    d := (select jsonb_object_agg(key,value) from jsonb_each(input) where key in ('service','title','scope','area','address','preferredDate','photos'));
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

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;


-- 202609210002_messaging_storage.sql
create function siesie_private.contact_view(uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',p.id,'role',p.role,'name',p.name,'area',p.area,'services',coalesce(w.data->'services','[]'))
    from public.siesie_profiles p left join public.siesie_workers w on w.id=p.id where p.id=uid;
$$;
create function siesie_private.message_view(m public.siesie_messages) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',m.id,'sequence',m.sequence,'senderId',m.sender_id,'body',m.body,'createdAt',m.created_at);
$$;
create function siesie_private.conversation_view(c public.siesie_conversations) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',c.id,'customerId',c.customer_id,'workerId',c.worker_id,'createdAt',c.created_at,
    'peer',siesie_private.contact_view(case when c.customer_id=auth.uid() then c.worker_id else c.customer_id end),
    'lastMessage',(select siesie_private.message_view(m) from public.siesie_messages m where m.conversation_id=c.id order by sequence desc limit 1),
    'readCursor',coalesce((select sequence from public.siesie_read_cursors where conversation_id=c.id and user_id=auth.uid()),0),
    'peerReadCursor',coalesce((select sequence from public.siesie_read_cursors where conversation_id=c.id and user_id<>auth.uid()),0),
    'peerReadAt',(select read_at from public.siesie_read_cursors where conversation_id=c.id and user_id<>auth.uid()),
    'unreadCount',(select count(*) from public.siesie_messages m where m.conversation_id=c.id and sender_id<>auth.uid() and sequence>coalesce((select sequence from public.siesie_read_cursors where conversation_id=c.id and user_id=auth.uid()),0)));
$$;
create function public.siesie_chat(route text,input jsonb default null,after_sequence bigint default 0,page_limit integer default 100)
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
    insert into public.siesie_conversations(customer_id,worker_id) values(customer,worker) on conflict(customer_id,worker_id) do nothing;
    select * into c from public.siesie_conversations where customer_id=customer and worker_id=worker;
    return jsonb_build_object('conversation',siesie_private.conversation_view(c));
  end if;
  if route !~ '^/conversations/[a-f0-9-]{36}(/(messages|read))?$' then raise exception 'Conversation unavailable.'; end if;
  cid:=split_part(route,'/',3)::uuid; suffix:=split_part(route,'/',4);
  select * into c from public.siesie_conversations where id=cid and actor.id in (customer_id,worker_id) for update;
  if c.id is null then raise exception 'Conversation unavailable.' using errcode='42501'; end if;
  if suffix='' and input is null then return jsonb_build_object('conversation',siesie_private.conversation_view(c));
  elsif suffix='messages' and input is null then
    if after_sequence<0 or page_limit not between 1 and 100 then raise exception 'Invalid message cursor or page size.'; end if;
    select coalesce(jsonb_agg(siesie_private.message_view(item) order by item.sequence),'[]') into messages from (select * from public.siesie_messages where conversation_id=cid and sequence>after_sequence order by sequence limit page_limit) item;
    return jsonb_build_object('messages',messages,'nextCursor',coalesce((messages->-1->>'sequence')::bigint,after_sequence),'hasMore',exists(select 1 from public.siesie_messages where conversation_id=cid and sequence>coalesce((messages->-1->>'sequence')::bigint,after_sequence)));
  elsif suffix='messages' and input is not null then
    if length(trim(coalesce(input->>'body',''))) not between 1 and 2000 or length(coalesce(input->>'clientId','')) not between 1 and 100 then raise exception 'Enter a message of up to 2,000 characters.'; end if;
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
revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_chat(text,jsonb,bigint,integer) from public;
grant execute on function public.siesie_chat(text,jsonb,bigint,integer) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('siesie-private','siesie-private',false,5242880,array['image/jpeg','image/png','image/webp']),
 ('siesie-portfolio','siesie-portfolio',true,5242880,array['image/jpeg','image/png','image/webp']);
create function public.siesie_can_read_file(path text) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    split_part(path,'/',1)=auth.uid()::text or siesie_private.is_admin() or
    (split_part(path,'/',2)='jobs' and exists(select 1 from public.siesie_jobs j where j.id=split_part(path,'/',3) and auth.uid() in (j.customer_id,j.worker_id)))
  );
$$;
revoke all on function public.siesie_can_read_file(text) from public;
grant execute on function public.siesie_can_read_file(text) to authenticated;
create policy siesie_private_read on storage.objects for select to authenticated
  using(bucket_id='siesie-private' and public.siesie_can_read_file(name));
create policy siesie_private_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-private' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2) in ('verification','jobs'));
create policy siesie_portfolio_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='portfolio');


-- 202609210003_calls.sql
-- Signaling only: audio and video travel over WebRTC, never through these tables.
create table public.siesie_calls (
  id uuid primary key,
  conversation_id uuid not null references public.siesie_conversations(id) on delete cascade,
  caller_id uuid not null references public.siesie_profiles(id),
  callee_id uuid not null references public.siesie_profiles(id),
  mode text not null check (mode in ('voice','video')),
  state text not null default 'ringing' check (state in ('ringing','accepted','declined','ended','missed')),
  caller_device uuid not null, callee_device uuid,
  caller_seen timestamptz not null default now(), callee_seen timestamptz,
  caller_relays integer not null default 0, callee_relays integer not null default 0,
  created_at timestamptz not null default now(), accepted_at timestamptz, ended_at timestamptz,
  check (caller_id<>callee_id)
);
create index on public.siesie_calls(caller_id,created_at desc);
create index on public.siesie_calls(callee_id,created_at desc);
create table public.siesie_call_signals (
  sequence bigint generated always as identity primary key,
  call_id uuid not null references public.siesie_calls(id) on delete cascade,
  sender_id uuid not null references public.siesie_profiles(id),
  client_id uuid not null, kind text not null check (kind in ('offer','answer','candidate')),
  payload jsonb not null, unique(call_id,sender_id,client_id)
);
create unique index on public.siesie_call_signals(call_id,kind) where kind in ('offer','answer');
alter table public.siesie_calls enable row level security;
alter table public.siesie_call_signals enable row level security;
revoke all on public.siesie_calls,public.siesie_call_signals from anon,authenticated;

create function siesie_private.call_view(c public.siesie_calls) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',c.id,'conversationId',c.conversation_id,'callerId',c.caller_id,'calleeId',c.callee_id,
    'mode',c.mode,'state',c.state,'createdAt',c.created_at,'acceptedAt',c.accepted_at,
    'peerName',(select name from public.siesie_profiles where id=case when auth.uid()=c.caller_id then c.callee_id else c.caller_id end));
$$;
create function public.siesie_call(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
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
    if expired.state='missed' then insert into public.siesie_notices(user_id,text) values(expired.callee_id,'Missed '||expired.mode||' call from '||(select name from public.siesie_profiles where id=expired.caller_id)); end if;
  end loop;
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
      update public.siesie_calls set state='accepted',callee_device=device,callee_seen=now(),accepted_at=now() where id=c.id returning * into c;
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
    update public.siesie_calls set caller_seen=case when actor=caller_id and device=caller_device then now() else caller_seen end,
      callee_seen=case when actor=callee_id and device=callee_device then now() else callee_seen end where id=c.id;
  end if;
  return jsonb_build_object('call',siesie_private.call_view(c),
    'owned',case when actor=c.caller_id then device=c.caller_device else device is not distinct from c.callee_device end,
    'signals',coalesce((select jsonb_agg(jsonb_build_object('sequence',sequence,'kind',kind,'payload',payload) order by sequence)
      from public.siesie_call_signals where call_id=c.id and sender_id<>actor and sequence>coalesce((input->>'after')::bigint,0)
        and (device=c.caller_device and actor=c.caller_id or device=c.callee_device and actor=c.callee_id)),'[]'));
end $$;
revoke all on function siesie_private.call_view(public.siesie_calls) from public,anon,authenticated;
revoke all on function public.siesie_call(text,jsonb) from public,anon;
grant execute on function public.siesie_call(text,jsonb) to authenticated;


-- 202610170001_paystack.sql
-- Paystack collection, payouts and refunds.
--
-- Money only moves on Paystack's word. Browsers start a checkout through the
-- paystack-checkout Edge Function; every state change below is made by Edge
-- Functions holding the service-role key, after Paystack has confirmed it.
-- Siesie keeps the commission pinned on the quote: the worker is sent the payout's
-- net amount and the rest stays in the Paystack balance. Paystack's own fees come
-- out of that commission, so customers pay exactly the quote.

alter table public.siesie_worker_private add column paystack_recipient jsonb;

create table public.siesie_checkouts (
  reference text primary key check (reference ~ '^sie_[0-9a-f]{32}$'),
  job_id text not null references public.siesie_jobs(id),
  customer_id uuid not null references public.siesie_profiles(id),
  amount numeric not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending','paid','refund_due','refunded')),
  created_at timestamptz not null default now(), settled_at timestamptz
);
create index on public.siesie_checkouts(job_id, created_at desc);
create table public.siesie_transfers (
  reference text primary key,
  job_id text not null references public.siesie_jobs(id),
  amount numeric not null check (amount > 0),
  status text not null default 'sending' check (status in ('sending','processing','success','failed','reversed')),
  transfer_code text, failure text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on public.siesie_transfers(job_id);
alter table public.siesie_checkouts enable row level security;
alter table public.siesie_transfers enable row level security;
revoke all on public.siesie_checkouts, public.siesie_transfers from anon, authenticated;

create function siesie_private.add_event(d jsonb, actor text, msg text) returns jsonb language sql set search_path = '' as $$
  select jsonb_set(d,'{events}',coalesce(d->'events','[]')||jsonb_build_array(jsonb_build_object('at',now(),'by',actor,'text',msg)));
$$;
create function siesie_private.cedis(amount numeric) returns text language sql immutable set search_path = '' as $$
  select 'GH₵ '||to_char(amount,'FM999,999,990.00');
$$;
create function siesie_private.payout_destination(p jsonb) returns text language sql immutable set search_path = '' as $$
  select case when p->>'type'='momo' then 'MoMo '||left(coalesce(p->>'number',''),3)||' ••• '||right(coalesce(p->>'number',''),3)
    else coalesce(nullif(p->>'bank',''),'Bank')||' ••'||right(coalesce(p->>'number',''),4) end;
$$;
create function siesie_private.queue_payout(d jsonb, gross numeric, destination text) returns jsonb language sql set search_path = '' as $$
  with pct as (select coalesce((d#>>'{quote,commissionPct}')::numeric,(select commission_pct from public.siesie_settings where id)) as v)
  select d||jsonb_build_object('payout',jsonb_build_object('reference',gen_random_uuid(),'gross',gross,
    'commission',round(gross*pct.v/100,2),'net',gross-round(gross*pct.v/100,2),
    'destination',destination,'status','queued','queuedAt',now(),'attempts',0)) from pct;
$$;
create function siesie_private.notify_admins(msg text, jid text) returns void language sql set search_path = '' as $$
  insert into public.siesie_notices(user_id,text,job_id) select id,msg,jid from public.siesie_profiles where role='admin';
$$;

create function public.siesie_payments(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare j public.siesie_jobs; c public.siesie_checkouts; t public.siesie_transfers; priv public.siesie_worker_private;
  d jsonb; amount numeric; w numeric; back numeric; ref text; st text; outcome text; summary text; title text;
  result jsonb := '[]'; n integer := 0;
begin
  if action='begin_checkout' then
    select * into j from public.siesie_jobs where id=input->>'jobId' for update;
    if j.id is null or j.customer_id::text is distinct from lower(input->>'userId') then raise exception 'Booking unavailable.' using errcode='42501'; end if;
    if j.status<>'quoted' then raise exception 'This booking is not waiting for payment.'; end if;
    if (select count(*) from public.siesie_checkouts where job_id=j.id and created_at>now()-interval '1 hour')>=10 then raise exception 'Too many payment attempts. Please wait an hour and try again.'; end if;
    amount := round((j.data#>>'{quote,amount}')::numeric,2);
    ref := 'sie_'||replace(gen_random_uuid()::text,'-','');
    insert into public.siesie_checkouts(reference,job_id,customer_id,amount) values(ref,j.id,j.customer_id,amount);
    return jsonb_build_object('reference',ref,'amount',amount);

  -- Paystack verified a successful charge. Applies it once, or marks it for a full
  -- refund when the booking can no longer take it (withdrawn, already paid, wrong amount).
  elsif action='charge_success' then
    select * into c from public.siesie_checkouts where reference=input->>'reference' for update;
    if c.reference is null then return jsonb_build_object('outcome','unknown'); end if;
    if c.status<>'pending' then return jsonb_build_object('outcome','handled','status',c.status); end if;
    amount := round((input->>'amount')::numeric,2);
    select * into j from public.siesie_jobs where id=c.job_id for update;
    title := '“'||(j.data->>'title')||'”';
    if input->>'currency' is distinct from 'GHS' or amount is distinct from c.amount or j.status<>'quoted'
      or round((j.data#>>'{quote,amount}')::numeric,2) is distinct from c.amount then
      update public.siesie_checkouts set status='refund_due',settled_at=now() where reference=c.reference;
      insert into public.siesie_notices(user_id,text,job_id) values(c.customer_id,'A payment for '||title||' could not be applied to the booking, so it is being refunded in full.',j.id);
      return jsonb_build_object('outcome','refund','reference',c.reference);
    end if;
    d := j.data||jsonb_build_object('payment',jsonb_strip_nulls(jsonb_build_object('reference',c.reference,'amount',c.amount,
      'channel',case when input->>'channel'='card' then 'card' else 'momo' end,
      'network',case when input->>'network' in ('mtn','telecel','airteltigo') then input->>'network' end,
      'payer',left(coalesce(nullif(input->>'payer',''),'Paystack'),40),
      'paidAt',coalesce(to_jsonb(nullif(input->>'paidAt','')),to_jsonb(now())))));
    d := siesie_private.add_event(d,'system','Payment of '||siesie_private.cedis(c.amount)||' received through Paystack. Siesie holds it until the work is confirmed.');
    update public.siesie_jobs set data=d,status='in_progress' where id=j.id;
    update public.siesie_checkouts set status='paid',settled_at=now() where reference=c.reference;
    insert into public.siesie_notices(user_id,text,job_id) values
      (j.worker_id,'Payment secured for '||title||'. You can start the job.',j.id),
      (j.customer_id,'Payment received for '||title||'. Siesie holds it until you confirm the work.',j.id);
    return jsonb_build_object('outcome','recorded','jobId',j.id);

  -- Refund progress for a payment reference: orphaned checkouts and dispute refunds.
  elsif action='refund_update' then
    st := input->>'status';
    if st is null or st not in ('pending','processing','processed','failed','check') then raise exception 'Unknown refund status.'; end if;
    if st not in ('failed','check') then
      update public.siesie_checkouts set status='refunded',settled_at=now() where reference=input->>'reference' and status='refund_due';
    end if;
    for j in select * from public.siesie_jobs where data#>>'{payment,reference}'=input->>'reference' and data ? 'refund' for update loop
      continue when j.data#>>'{refund,status}'='processed' and st<>'processed';
      d := jsonb_set(j.data,'{refund}',((j.data->'refund')-'failure')||jsonb_strip_nulls(jsonb_build_object('status',st,'providerId',input->>'refundId',
        'failure',case when st in ('failed','check') then left(coalesce(input->>'failure','Paystack did not confirm the refund.'),300) end)));
      update public.siesie_jobs set data=d where id=j.id;
      if st in ('failed','check') then
        perform siesie_private.notify_admins('The refund for “'||(j.data->>'title')||'” needs attention: '||coalesce(left(input->>'failure',200),'Paystack did not confirm it.'),j.id);
      end if;
      n := n+1;
    end loop;
    if st in ('failed','check') and n=0 then
      select * into c from public.siesie_checkouts where reference=input->>'reference';
      if c.reference is not null then
        perform siesie_private.notify_admins('Refunding unapplied payment '||c.reference||' ('||siesie_private.cedis(c.amount)||') needs attention: '||coalesce(left(input->>'failure',200),'Paystack did not confirm it.'),c.job_id);
      end if;
    end if;
    return to_jsonb(n);

  -- Inspection windows that ran out without a dispute count as confirmed.
  elsif action='confirm_due' then
    for j in select * from public.siesie_jobs where status='completed' and (data->>'confirmBy')::timestamptz<=now() and data#>>'{payment,amount}' is not null
        order by created_at for update skip locked loop
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := siesie_private.queue_payout(j.data||jsonb_build_object('confirmedAt',j.data->'confirmBy','autoConfirmed',true),(j.data#>>'{payment,amount}')::numeric,siesie_private.payout_destination(priv.payout));
      d := siesie_private.add_event(d,'system','The inspection window closed with no problem reported. Payout queued.');
      update public.siesie_jobs set data=d,status='confirmed' where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values
        (j.worker_id,'The inspection window on “'||(j.data->>'title')||'” closed with no problem reported. Your payout is on its way.',j.id),
        (j.customer_id,'The inspection window on “'||(j.data->>'title')||'” closed, so the payment is being released to your pro.',j.id);
      n := n+1;
    end loop;
    return to_jsonb(n);

  -- Claims queued payouts for sending, plus sends that never reported back. A new
  -- attempt gets a new transfer reference; a stale one keeps its reference so the
  -- Edge Function can ask Paystack what happened before sending anything again.
  elsif action='claim_payouts' then
    for j in select * from public.siesie_jobs where status in ('confirmed','closed')
        and (data#>>'{payout,status}'='queued' or (data#>>'{payout,status}'='sending' and (data#>>'{payout,claimedAt}')::timestamptz<now()-interval '10 minutes'))
        order by created_at limit least(greatest(coalesce((input->>'limit')::integer,20),1),50) for update skip locked loop
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := j.data;
      if d#>>'{payout,status}'='queued' then
        d := jsonb_set(d,'{payout,attempts}',to_jsonb(coalesce((d#>>'{payout,attempts}')::integer,0)+1));
        ref := lower(j.id)||'-p'||(d#>>'{payout,attempts}');
        insert into public.siesie_transfers(reference,job_id,amount) values(ref,j.id,(d#>>'{payout,net}')::numeric);
      else
        ref := d#>>'{payout,transferRef}';
      end if;
      d := jsonb_set(d,'{payout}',((d->'payout')-'failure')||jsonb_build_object('status','sending','transferRef',ref,'claimedAt',now(),'destination',siesie_private.payout_destination(priv.payout)));
      update public.siesie_jobs set data=d where id=j.id;
      result := result||jsonb_build_array(jsonb_build_object('jobId',j.id,'workerId',j.worker_id,'reference',ref,'amount',(d#>>'{payout,net}')::numeric,
        'stale',j.data#>>'{payout,status}'='sending','payout',priv.payout,
        'recipient',case when priv.paystack_recipient->'payout'=priv.payout then priv.paystack_recipient->>'code' end));
    end loop;
    return result;

  -- Caches the Paystack recipient for the payout details it was created from.
  elsif action='save_recipient' then
    update public.siesie_worker_private set paystack_recipient=jsonb_build_object('code',input->>'code','payout',input->'payout')
      where id::text=lower(input->>'workerId') and payout=input->'payout';
    return 'null';

  elsif action='transfer_update' then
    st := input->>'status';
    if st is null or st not in ('processing','success','failed','reversed') then raise exception 'Unknown transfer status.'; end if;
    select * into t from public.siesie_transfers where reference=input->>'reference' for update;
    if t.reference is null then return jsonb_build_object('outcome','unknown'); end if;
    if t.status=st or t.status='reversed' or (t.status='success' and st<>'reversed') or (t.status='failed' and st<>'success') then
      return jsonb_build_object('outcome','handled');
    end if;
    update public.siesie_transfers set status=st,transfer_code=coalesce(input->>'transferCode',transfer_code),updated_at=now(),
      failure=case when st in ('failed','reversed') then left(coalesce(input->>'failure','Paystack did not complete the transfer.'),300) end
      where reference=t.reference;
    if st='processing' then return jsonb_build_object('outcome','processing'); end if;
    select * into j from public.siesie_jobs where id=t.job_id for update;
    title := '“'||(j.data->>'title')||'”';
    if j.data#>>'{payout,transferRef}' is distinct from t.reference then
      perform siesie_private.notify_admins('Paystack reported '||st||' for an earlier payout attempt on '||title||' ('||t.reference||'). Check the Paystack dashboard.',j.id);
      return jsonb_build_object('outcome','earlier_attempt');
    end if;
    if st='success' then
      d := jsonb_set(j.data,'{payout}',(j.data->'payout')||jsonb_build_object('status','sent','sentAt',now(),'reference',t.reference));
      d := siesie_private.add_event(d,'system','Payout of '||siesie_private.cedis(t.amount)||' sent to '||(d#>>'{payout,destination}')||'.');
      update public.siesie_jobs set data=d,status=case when status='confirmed' then 'closed' else status end where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,siesie_private.cedis(t.amount)||' sent to '||(d#>>'{payout,destination}')||' for '||title||'.',j.id);
      return jsonb_build_object('outcome','sent');
    end if;
    d := jsonb_set(j.data,'{payout}',((j.data->'payout')-'sentAt')||jsonb_build_object('status','failed','failure',left(coalesce(input->>'failure','Paystack did not complete the transfer.'),300)));
    d := siesie_private.add_event(d,'system','The payout transfer '||case when st='reversed' then 'was reversed' else 'failed' end||'. Siesie will retry after checking the details.');
    update public.siesie_jobs set data=d,status=case when status='closed' and j.data#>'{dispute,resolution}' is null then 'confirmed' else status end where id=j.id;
    perform siesie_private.notify_admins('The payout for '||title||' '||case when st='reversed' then 'was reversed' else 'failed' end||': '||coalesce(left(input->>'failure',200),'no reason given')||'.',j.id);
    insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,'Your payout for '||title||' did not go through. Check your payout details in your profile. Siesie will retry.',j.id);
    return jsonb_build_object('outcome','failed');

  elsif action in ('retry_payout','resolve_dispute') then
    if not exists(select 1 from public.siesie_profiles where id::text=lower(input->>'adminId') and role='admin') then raise exception 'Admin access required.' using errcode='42501'; end if;
    select * into j from public.siesie_jobs where id=input->>'jobId' for update;
    if j.id is null then raise exception 'Booking unavailable.'; end if;
    if action='retry_payout' then
      if j.data#>>'{payout,status}' is distinct from 'failed' then raise exception 'Only a failed payout can be retried.'; end if;
      d := siesie_private.add_event(jsonb_set(j.data,'{payout,status}','"queued"'),'admin','Payout retry requested.');
      update public.siesie_jobs set data=d where id=j.id;
      return 'null';
    end if;
    if j.status<>'disputed' then raise exception 'This dispute has already been resolved.'; end if;
    amount := (j.data#>>'{payment,amount}')::numeric;
    w := round((input->>'toWorker')::numeric,2);
    if amount is null or w is null or w<0 or w>amount then raise exception 'The worker allocation must be between zero and the held amount.'; end if;
    if length(trim(coalesce(input->>'note','')))<15 then raise exception 'Explain the decision in at least 15 characters.'; end if;
    back := amount-w;
    outcome := case when back=0 then 'release' when w=0 then 'refund' else 'split' end;
    summary := case outcome when 'release' then 'full release of '||siesie_private.cedis(w)||' to the worker'
      when 'refund' then 'full refund of '||siesie_private.cedis(back)
      else siesie_private.cedis(w)||' to the worker and '||siesie_private.cedis(back)||' refunded' end;
    d := jsonb_set(j.data,'{dispute,resolution}',jsonb_build_object('outcome',outcome,'toWorker',w,'toCustomer',back,'note',left(trim(input->>'note'),1200),'at',now()));
    if w>0 then
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := siesie_private.queue_payout(d,w,siesie_private.payout_destination(priv.payout));
    end if;
    if back>0 then
      d := d||jsonb_build_object('refund',jsonb_build_object('reference',j.data#>>'{payment,reference}','amount',back,'destination',coalesce(j.data#>>'{payment,payer}','Original payment method'),'at',now(),'status','pending'));
    end if;
    d := siesie_private.add_event(d,'admin','Dispute resolved: '||summary||'.');
    update public.siesie_jobs set data=d,status='closed' where id=j.id;
    insert into public.siesie_notices(user_id,text,job_id) values
      (j.customer_id,'Your dispute on “'||(j.data->>'title')||'” is resolved: '||summary||'.',j.id),
      (j.worker_id,'The dispute on “'||(j.data->>'title')||'” is resolved: '||summary||'.',j.id);
    return jsonb_build_object('payout',w>0,'refund',case when back>0 then jsonb_build_object('reference',j.data#>>'{payment,reference}','amount',back,'full',w=0) end);
  end if;
  raise exception 'Unknown payment action.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_payments(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_payments(text,jsonb) to service_role;


-- 202611060001_manual_payouts.sql
-- Manual payouts for Paystack Starter accounts.
--
-- Paystack only lets registered businesses send Transfers or keep a balance. A
-- Starter account still collects payments (settled to the owner's account the next
-- day), so in 'manual' mode Siesie queues each worker's share as before, tells
-- admins, and an admin records the MoMo or bank transaction after sending it.
-- Switch to automatic Paystack Transfers once the business is registered:
--   update public.siesie_settings set payout_mode='paystack' where id;

alter table public.siesie_settings add column payout_mode text not null default 'manual' check (payout_mode in ('manual','paystack'));

create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at)) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc) from public.siesie_notices n where n.user_id=auth.uid()),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

create or replace function public.siesie_payments(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare j public.siesie_jobs; c public.siesie_checkouts; t public.siesie_transfers; priv public.siesie_worker_private;
  d jsonb; amount numeric; w numeric; back numeric; ref text; st text; outcome text; summary text; title text;
  result jsonb := '[]'; n integer := 0; manual boolean;
begin
  if action='begin_checkout' then
    select * into j from public.siesie_jobs where id=input->>'jobId' for update;
    if j.id is null or j.customer_id::text is distinct from lower(input->>'userId') then raise exception 'Booking unavailable.' using errcode='42501'; end if;
    if j.status<>'quoted' then raise exception 'This booking is not waiting for payment.'; end if;
    if (select count(*) from public.siesie_checkouts where job_id=j.id and created_at>now()-interval '1 hour')>=10 then raise exception 'Too many payment attempts. Please wait an hour and try again.'; end if;
    amount := round((j.data#>>'{quote,amount}')::numeric,2);
    ref := 'sie_'||replace(gen_random_uuid()::text,'-','');
    insert into public.siesie_checkouts(reference,job_id,customer_id,amount) values(ref,j.id,j.customer_id,amount);
    return jsonb_build_object('reference',ref,'amount',amount);

  -- Paystack verified a successful charge. Applies it once, or marks it for a full
  -- refund when the booking can no longer take it (withdrawn, already paid, wrong amount).
  elsif action='charge_success' then
    select * into c from public.siesie_checkouts where reference=input->>'reference' for update;
    if c.reference is null then return jsonb_build_object('outcome','unknown'); end if;
    if c.status<>'pending' then return jsonb_build_object('outcome','handled','status',c.status); end if;
    amount := round((input->>'amount')::numeric,2);
    select * into j from public.siesie_jobs where id=c.job_id for update;
    title := '“'||(j.data->>'title')||'”';
    if input->>'currency' is distinct from 'GHS' or amount is distinct from c.amount or j.status<>'quoted'
      or round((j.data#>>'{quote,amount}')::numeric,2) is distinct from c.amount then
      update public.siesie_checkouts set status='refund_due',settled_at=now() where reference=c.reference;
      insert into public.siesie_notices(user_id,text,job_id) values(c.customer_id,'A payment for '||title||' could not be applied to the booking, so it is being refunded in full.',j.id);
      return jsonb_build_object('outcome','refund','reference',c.reference);
    end if;
    d := j.data||jsonb_build_object('payment',jsonb_strip_nulls(jsonb_build_object('reference',c.reference,'amount',c.amount,
      'channel',case when input->>'channel'='card' then 'card' else 'momo' end,
      'network',case when input->>'network' in ('mtn','telecel','airteltigo') then input->>'network' end,
      'payer',left(coalesce(nullif(input->>'payer',''),'Paystack'),40),
      'paidAt',coalesce(to_jsonb(nullif(input->>'paidAt','')),to_jsonb(now())))));
    d := siesie_private.add_event(d,'system','Payment of '||siesie_private.cedis(c.amount)||' received through Paystack. Siesie holds it until the work is confirmed.');
    update public.siesie_jobs set data=d,status='in_progress' where id=j.id;
    update public.siesie_checkouts set status='paid',settled_at=now() where reference=c.reference;
    insert into public.siesie_notices(user_id,text,job_id) values
      (j.worker_id,'Payment secured for '||title||'. You can start the job.',j.id),
      (j.customer_id,'Payment received for '||title||'. Siesie holds it until you confirm the work.',j.id);
    return jsonb_build_object('outcome','recorded','jobId',j.id);

  -- Refund progress for a payment reference: orphaned checkouts and dispute refunds.
  elsif action='refund_update' then
    st := input->>'status';
    if st is null or st not in ('pending','processing','processed','failed','check') then raise exception 'Unknown refund status.'; end if;
    if st not in ('failed','check') then
      update public.siesie_checkouts set status='refunded',settled_at=now() where reference=input->>'reference' and status='refund_due';
    end if;
    for j in select * from public.siesie_jobs where data#>>'{payment,reference}'=input->>'reference' and data ? 'refund' for update loop
      continue when j.data#>>'{refund,status}'='processed' and st<>'processed';
      d := jsonb_set(j.data,'{refund}',((j.data->'refund')-'failure')||jsonb_strip_nulls(jsonb_build_object('status',st,'providerId',input->>'refundId',
        'failure',case when st in ('failed','check') then left(coalesce(input->>'failure','Paystack did not confirm the refund.'),300) end)));
      update public.siesie_jobs set data=d where id=j.id;
      if st in ('failed','check') then
        perform siesie_private.notify_admins('The refund for “'||(j.data->>'title')||'” needs attention: '||coalesce(left(input->>'failure',200),'Paystack did not confirm it.'),j.id);
      end if;
      n := n+1;
    end loop;
    if st in ('failed','check') and n=0 then
      select * into c from public.siesie_checkouts where reference=input->>'reference';
      if c.reference is not null then
        perform siesie_private.notify_admins('Refunding unapplied payment '||c.reference||' ('||siesie_private.cedis(c.amount)||') needs attention: '||coalesce(left(input->>'failure',200),'Paystack did not confirm it.'),c.job_id);
      end if;
    end if;
    return to_jsonb(n);

  -- Inspection windows that ran out without a dispute count as confirmed.
  elsif action='confirm_due' then
    for j in select * from public.siesie_jobs where status='completed' and (data->>'confirmBy')::timestamptz<=now() and data#>>'{payment,amount}' is not null
        order by created_at for update skip locked loop
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := siesie_private.queue_payout(j.data||jsonb_build_object('confirmedAt',j.data->'confirmBy','autoConfirmed',true),(j.data#>>'{payment,amount}')::numeric,siesie_private.payout_destination(priv.payout));
      d := siesie_private.add_event(d,'system','The inspection window closed with no problem reported. Payout queued.');
      update public.siesie_jobs set data=d,status='confirmed' where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values
        (j.worker_id,'The inspection window on “'||(j.data->>'title')||'” closed with no problem reported. Your payout is on its way.',j.id),
        (j.customer_id,'The inspection window on “'||(j.data->>'title')||'” closed, so the payment is being released to your pro.',j.id);
      n := n+1;
    end loop;
    return to_jsonb(n);

  -- Claims queued payouts for sending, plus sends that never reported back. A new
  -- attempt gets a new transfer reference; a stale one keeps its reference so the
  -- Edge Function can ask Paystack what happened before sending anything again.
  -- In manual mode queued payouts are never claimed: admins are told once about
  -- each one and send it themselves. Stale sends from before a switch are still checked.
  elsif action='claim_payouts' then
    manual := (select payout_mode from public.siesie_settings where id)='manual';
    if manual then
      for j in select * from public.siesie_jobs where status in ('confirmed','closed') and data#>>'{payout,status}'='queued'
          and not (data->'payout' ? 'notifiedAt') order by created_at for update skip locked loop
        update public.siesie_jobs set data=jsonb_set(j.data,'{payout,notifiedAt}',to_jsonb(now())) where id=j.id;
        perform siesie_private.notify_admins('Send '||siesie_private.cedis((j.data#>>'{payout,net}')::numeric)||' to the worker for “'||(j.data->>'title')||'”, then record the transaction in Payouts.',j.id);
      end loop;
    end if;
    for j in select * from public.siesie_jobs where status in ('confirmed','closed')
        and ((not manual and data#>>'{payout,status}'='queued') or (data#>>'{payout,status}'='sending' and (data#>>'{payout,claimedAt}')::timestamptz<now()-interval '10 minutes'))
        order by created_at limit least(greatest(coalesce((input->>'limit')::integer,20),1),50) for update skip locked loop
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := j.data;
      if d#>>'{payout,status}'='queued' then
        d := jsonb_set(d,'{payout,attempts}',to_jsonb(coalesce((d#>>'{payout,attempts}')::integer,0)+1));
        ref := lower(j.id)||'-p'||(d#>>'{payout,attempts}');
        insert into public.siesie_transfers(reference,job_id,amount) values(ref,j.id,(d#>>'{payout,net}')::numeric);
      else
        ref := d#>>'{payout,transferRef}';
      end if;
      d := jsonb_set(d,'{payout}',((d->'payout')-'failure')||jsonb_build_object('status','sending','transferRef',ref,'claimedAt',now(),'destination',siesie_private.payout_destination(priv.payout)));
      update public.siesie_jobs set data=d where id=j.id;
      result := result||jsonb_build_array(jsonb_build_object('jobId',j.id,'workerId',j.worker_id,'reference',ref,'amount',(d#>>'{payout,net}')::numeric,
        'stale',j.data#>>'{payout,status}'='sending','payout',priv.payout,
        'recipient',case when priv.paystack_recipient->'payout'=priv.payout then priv.paystack_recipient->>'code' end));
    end loop;
    return result;

  -- Caches the Paystack recipient for the payout details it was created from.
  elsif action='save_recipient' then
    update public.siesie_worker_private set paystack_recipient=jsonb_build_object('code',input->>'code','payout',input->'payout')
      where id::text=lower(input->>'workerId') and payout=input->'payout';
    return 'null';

  elsif action='transfer_update' then
    st := input->>'status';
    if st is null or st not in ('processing','success','failed','reversed') then raise exception 'Unknown transfer status.'; end if;
    select * into t from public.siesie_transfers where reference=input->>'reference' for update;
    if t.reference is null then return jsonb_build_object('outcome','unknown'); end if;
    if t.status=st or t.status='reversed' or (t.status='success' and st<>'reversed') or (t.status='failed' and st<>'success') then
      return jsonb_build_object('outcome','handled');
    end if;
    update public.siesie_transfers set status=st,transfer_code=coalesce(input->>'transferCode',transfer_code),updated_at=now(),
      failure=case when st in ('failed','reversed') then left(coalesce(input->>'failure','Paystack did not complete the transfer.'),300) end
      where reference=t.reference;
    if st='processing' then return jsonb_build_object('outcome','processing'); end if;
    select * into j from public.siesie_jobs where id=t.job_id for update;
    title := '“'||(j.data->>'title')||'”';
    if j.data#>>'{payout,transferRef}' is distinct from t.reference then
      perform siesie_private.notify_admins('Paystack reported '||st||' for an earlier payout attempt on '||title||' ('||t.reference||'). Check the Paystack dashboard.',j.id);
      return jsonb_build_object('outcome','earlier_attempt');
    end if;
    if st='success' then
      d := jsonb_set(j.data,'{payout}',(j.data->'payout')||jsonb_build_object('status','sent','sentAt',now(),'reference',t.reference));
      d := siesie_private.add_event(d,'system','Payout of '||siesie_private.cedis(t.amount)||' sent to '||(d#>>'{payout,destination}')||'.');
      update public.siesie_jobs set data=d,status=case when status='confirmed' then 'closed' else status end where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,siesie_private.cedis(t.amount)||' sent to '||(d#>>'{payout,destination}')||' for '||title||'.',j.id);
      return jsonb_build_object('outcome','sent');
    end if;
    d := jsonb_set(j.data,'{payout}',((j.data->'payout')-'sentAt')||jsonb_build_object('status','failed','failure',left(coalesce(input->>'failure','Paystack did not complete the transfer.'),300)));
    d := siesie_private.add_event(d,'system','The payout transfer '||case when st='reversed' then 'was reversed' else 'failed' end||'. Siesie will retry after checking the details.');
    update public.siesie_jobs set data=d,status=case when status='closed' and j.data#>'{dispute,resolution}' is null then 'confirmed' else status end where id=j.id;
    perform siesie_private.notify_admins('The payout for '||title||' '||case when st='reversed' then 'was reversed' else 'failed' end||': '||coalesce(left(input->>'failure',200),'no reason given')||'.',j.id);
    insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,'Your payout for '||title||' did not go through. Check your payout details in your profile. Siesie will retry.',j.id);
    return jsonb_build_object('outcome','failed');

  elsif action in ('retry_payout','record_payout','resolve_dispute') then
    if not exists(select 1 from public.siesie_profiles where id::text=lower(input->>'adminId') and role='admin') then raise exception 'Admin access required.' using errcode='42501'; end if;
    select * into j from public.siesie_jobs where id=input->>'jobId' for update;
    if j.id is null then raise exception 'Booking unavailable.'; end if;
    if action='retry_payout' then
      if j.data#>>'{payout,status}' is distinct from 'failed' then raise exception 'Only a failed payout can be retried.'; end if;
      d := siesie_private.add_event(jsonb_set(j.data,'{payout,status}','"queued"'),'admin','Payout retry requested.');
      update public.siesie_jobs set data=d where id=j.id;
      return 'null';
    end if;
    -- Manual mode: an admin sent the worker's share outside Paystack and records it.
    if action='record_payout' then
      if (select payout_mode from public.siesie_settings where id)<>'manual' then raise exception 'Payouts are sent through Paystack. Retry a failed payout instead.'; end if;
      ref := trim(coalesce(input->>'reference',''));
      if ref !~ '^[A-Za-z0-9][A-Za-z0-9 ._/:#-]{3,59}$' then raise exception 'Enter the transaction ID from the MoMo or bank confirmation.'; end if;
      if j.status not in ('confirmed','closed') or j.data#>>'{payout,status}' is distinct from 'queued' then raise exception 'No payout is waiting to be sent for this job.'; end if;
      if exists(select 1 from public.siesie_jobs where id<>j.id and data#>>'{payout,manual}'='true' and lower(data#>>'{payout,reference}')=lower(ref)) then
        raise exception 'That transaction ID is already recorded for another payout.';
      end if;
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      amount := (j.data#>>'{payout,net}')::numeric;
      d := jsonb_set(j.data,'{payout}',((j.data->'payout')-'failure')||jsonb_build_object('status','sent','sentAt',now(),'reference',ref,'manual',true,
        'sentBy',lower(input->>'adminId'),'destination',siesie_private.payout_destination(priv.payout)));
      d := siesie_private.add_event(d,'admin','Payout of '||siesie_private.cedis(amount)||' sent to '||(d#>>'{payout,destination}')||'. Transaction '||ref||'.');
      update public.siesie_jobs set data=d,status=case when status='confirmed' then 'closed' else status end where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values(j.worker_id,siesie_private.cedis(amount)||' sent to '||(d#>>'{payout,destination}')||' for “'||(j.data->>'title')||'”. Transaction ID '||ref||'.',j.id);
      return jsonb_build_object('outcome','sent');
    end if;
    if j.status<>'disputed' then raise exception 'This dispute has already been resolved.'; end if;
    amount := (j.data#>>'{payment,amount}')::numeric;
    w := round((input->>'toWorker')::numeric,2);
    if amount is null or w is null or w<0 or w>amount then raise exception 'The worker allocation must be between zero and the held amount.'; end if;
    if length(trim(coalesce(input->>'note','')))<15 then raise exception 'Explain the decision in at least 15 characters.'; end if;
    back := amount-w;
    outcome := case when back=0 then 'release' when w=0 then 'refund' else 'split' end;
    summary := case outcome when 'release' then 'full release of '||siesie_private.cedis(w)||' to the worker'
      when 'refund' then 'full refund of '||siesie_private.cedis(back)
      else siesie_private.cedis(w)||' to the worker and '||siesie_private.cedis(back)||' refunded' end;
    d := jsonb_set(j.data,'{dispute,resolution}',jsonb_build_object('outcome',outcome,'toWorker',w,'toCustomer',back,'note',left(trim(input->>'note'),1200),'at',now()));
    if w>0 then
      select * into priv from public.siesie_worker_private where id=j.worker_id;
      d := siesie_private.queue_payout(d,w,siesie_private.payout_destination(priv.payout));
    end if;
    if back>0 then
      d := d||jsonb_build_object('refund',jsonb_build_object('reference',j.data#>>'{payment,reference}','amount',back,'destination',coalesce(j.data#>>'{payment,payer}','Original payment method'),'at',now(),'status','pending'));
    end if;
    d := siesie_private.add_event(d,'admin','Dispute resolved: '||summary||'.');
    update public.siesie_jobs set data=d,status='closed' where id=j.id;
    insert into public.siesie_notices(user_id,text,job_id) values
      (j.customer_id,'Your dispute on “'||(j.data->>'title')||'” is resolved: '||summary||'.',j.id),
      (j.worker_id,'The dispute on “'||(j.data->>'title')||'” is resolved: '||summary||'.',j.id);
    return jsonb_build_object('payout',w>0,'refund',case when back>0 then jsonb_build_object('reference',j.data#>>'{payment,reference}','amount',back,'full',w=0) end);
  end if;
  raise exception 'Unknown payment action.';
end $$;

revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_payments(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_payments(text,jsonb) to service_role;


-- 202611070001_admin_alerts.sql
-- Admin notifications and alerts.
--
-- Admins now hear about new disputes and verification requests, as well as the
-- payout and refund notices the payment functions already send. The scheduled
-- payout run (paystack-payouts) also emails and texts each admin a short summary
-- of notices they haven't been alerted about, when RESEND_API_KEY and/or
-- ARKESEL_API_KEY are set. Only service-role Edge Functions can claim alerts.

alter table public.siesie_notices add column alerted_at timestamptz;
-- Notices from before alerts existed are never sent.
update public.siesie_notices set alerted_at=now() where user_id in (select id from public.siesie_profiles where role='admin');

create function siesie_private.notice_dispute_opened() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='disputed' and old.status is distinct from 'disputed' then
    perform siesie_private.notify_admins('New dispute on “'||(new.data->>'title')||'”. The payment is on hold until an admin decides.',new.id);
  end if;
  return null;
end $$;
create trigger siesie_jobs_dispute_notice after update of status on public.siesie_jobs
  for each row execute function siesie_private.notice_dispute_opened();

create function siesie_private.notice_verification_requested() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.verification='pending' and (tg_op='INSERT' or old.verification is distinct from 'pending') then
    perform siesie_private.notify_admins(coalesce((select name from public.siesie_profiles where id=new.id),'A professional')||' sent their ID for verification.',null);
  end if;
  return null;
end $$;
create trigger siesie_workers_verification_notice after insert or update of verification on public.siesie_workers
  for each row execute function siesie_private.notice_verification_requested();

-- claim:   marks admin notices from the last day as alerted and returns them per admin,
--          with where to send the alert and which admin page each notice belongs to.
-- release: un-marks notices whose alert could not be delivered, so the next run retries.
create function public.siesie_alerts(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if action='claim' then
    with claimed as (
      update public.siesie_notices n set alerted_at=now()
      where n.alerted_at is null and n.created_at>now()-interval '1 day'
        and n.user_id in (select id from public.siesie_profiles where role='admin')
      returning n.id,n.user_id,n.text,n.job_id,n.created_at
    )
    select coalesce(jsonb_agg(jsonb_build_object('userId',p.id,'name',p.name,'phone',p.phone,'email',u.email,
      'notices',(select jsonb_agg(jsonb_build_object('id',c.id,'text',c.text,'at',c.created_at,'path',
          case when c.job_id is null then '/admin/verifications'
            when j.data#>>'{payout,status}' in ('queued','sending','failed') then '/admin/payouts'
            when j.data ? 'dispute' then '/admin/disputes/'||j.id
            else '/admin/transactions' end) order by c.created_at)
        from claimed c left join public.siesie_jobs j on j.id=c.job_id where c.user_id=p.id))),'[]')
    into result
    from public.siesie_profiles p join auth.users u on u.id=p.id
    where p.id in (select user_id from claimed);
    return result;
  elsif action='release' then
    update public.siesie_notices set alerted_at=null
      where id in (select value::uuid from jsonb_array_elements_text(coalesce(input->'ids','[]')));
    return 'null';
  end if;
  raise exception 'Unknown alert action.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_alerts(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_alerts(text,jsonb) to service_role;


-- 202611070002_emails.sql
-- Emails to customers and pros at the key moments of a booking.
--
-- Triggers queue an email (a kind plus a snapshot of the booking at that moment) in the
-- same transaction as the change, so nothing is emailed about a change that rolled back.
-- The siesie-mail Edge Function renders and sends the queue through Resend: straight
-- away when supabase/mail.sql's pg_net kick is installed, and every 5 minutes by pg_cron.
-- Only service-role Edge Functions can read or update the queue.

create table public.siesie_emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.siesie_profiles(id) on delete cascade,
  kind text not null,
  job_id text references public.siesie_jobs(id) on delete set null,
  data jsonb not null default '{}'::jsonb,
  -- One email per moment, however often a trigger sees it.
  dedupe_key text unique,
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','skipped')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  claimed_at timestamptz, sent_at timestamptz, provider_id text, last_error text
);
create index on public.siesie_emails(status, created_at);
alter table public.siesie_emails enable row level security;
revoke all on public.siesie_emails from anon, authenticated;

create function siesie_private.queue_email(uid uuid, k text, jid text, d jsonb, dedupe text default null) returns void language sql security definer set search_path = '' as $$
  insert into public.siesie_emails(user_id,kind,job_id,data,dedupe_key) values(uid,k,jid,d,dedupe) on conflict (dedupe_key) do nothing;
$$;

create function siesie_private.email_job_events() returns trigger language plpgsql security definer set search_path = '' as $$
declare n jsonb := new.data; o jsonb := '{}'::jsonb; os text; base jsonb;
begin
  if tg_op='UPDATE' then o := old.data; os := old.status; end if;
  base := jsonb_build_object('jobId',new.id,'title',n->>'title','service',n->>'service','area',n->>'area',
    'customerName',(select name from public.siesie_profiles where id=new.customer_id),
    'workerName',(select name from public.siesie_profiles where id=new.worker_id));
  if tg_op='INSERT' then
    perform siesie_private.queue_email(new.worker_id,'new_booking',new.id,base||jsonb_build_object('preferredDate',n->>'preferredDate','scope',left(n->>'scope',700)),'new_booking:'||new.id);
    return null;
  end if;
  if new.status='quoted' and os='requested' then
    perform siesie_private.queue_email(new.customer_id,'quote_received',new.id,base||jsonb_build_object('quote',n->'quote'),'quote:'||new.id);
  end if;
  if new.status='declined' and os is distinct from 'declined' then
    perform siesie_private.queue_email(new.customer_id,'booking_declined',new.id,base||jsonb_build_object('reason',n->>'declineReason'),'declined:'||new.id);
  end if;
  if new.status='cancelled' and os is distinct from 'cancelled' then
    perform siesie_private.queue_email(new.worker_id,'booking_cancelled',new.id,base||jsonb_build_object('wasQuoted',os='quoted'),'cancelled:'||new.id);
  end if;
  if n ? 'payment' and not (o ? 'payment') then
    perform siesie_private.queue_email(new.customer_id,'payment_receipt',new.id,base||jsonb_build_object('payment',n->'payment','quote',n->'quote'),'payment:'||coalesce(n#>>'{payment,reference}',new.id));
    perform siesie_private.queue_email(new.worker_id,'payment_secured',new.id,base||jsonb_build_object('payment',n->'payment','quote',n->'quote'),'secured:'||coalesce(n#>>'{payment,reference}',new.id));
  end if;
  if new.status='completed' and os is distinct from 'completed' then
    perform siesie_private.queue_email(new.customer_id,'work_completed',new.id,base||jsonb_build_object('confirmBy',n->>'confirmBy','note',left(n->>'completionNote',1200)),'completed:'||new.id||':'||coalesce(n->>'completedAt',''));
  end if;
  if new.status='disputed' and os is distinct from 'disputed' then
    perform siesie_private.queue_email(new.worker_id,'dispute_opened',new.id,base||jsonb_build_object('reason',n#>>'{dispute,reason}','details',left(n#>>'{dispute,details}',1200)),'dispute:'||new.id);
  end if;
  if n#>'{dispute,resolution}' is not null and o#>'{dispute,resolution}' is null then
    perform siesie_private.queue_email(new.customer_id,'dispute_resolved',new.id,base||jsonb_build_object('resolution',n#>'{dispute,resolution}','quote',n->'quote','to','customer'),'resolved:'||new.id||':customer');
    perform siesie_private.queue_email(new.worker_id,'dispute_resolved',new.id,base||jsonb_build_object('resolution',n#>'{dispute,resolution}','quote',n->'quote','to','worker'),'resolved:'||new.id||':worker');
  end if;
  if n#>>'{payout,status}'='sent' and o#>>'{payout,status}' is distinct from 'sent' then
    perform siesie_private.queue_email(new.worker_id,'payout_receipt',new.id,base||jsonb_build_object('payout',n->'payout','quote',n->'quote'),'payout:'||new.id||':'||coalesce(n#>>'{payout,reference}',''));
  end if;
  if n#>>'{refund,status}'='processed' and o#>>'{refund,status}' is distinct from 'processed' then
    perform siesie_private.queue_email(new.customer_id,'refund_receipt',new.id,base||jsonb_build_object('refund',n->'refund','payment',n->'payment','processedAt',now()),'refund:'||new.id);
  end if;
  return null;
end $$;
create trigger siesie_jobs_emails after insert or update on public.siesie_jobs
  for each row execute function siesie_private.email_job_events();

-- A payment the booking couldn't take (already paid, withdrawn, wrong amount) is refunded in full.
create function siesie_private.email_checkout_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='refund_due' and old.status is distinct from 'refund_due' then
    perform siesie_private.queue_email(new.customer_id,'payment_unapplied',new.job_id,jsonb_build_object('jobId',new.job_id,
      'title',(select data->>'title' from public.siesie_jobs where id=new.job_id),'amount',new.amount,'reference',new.reference),'unapplied:'||new.reference);
  end if;
  return null;
end $$;
create trigger siesie_checkouts_emails after update of status on public.siesie_checkouts
  for each row execute function siesie_private.email_checkout_events();

create function siesie_private.email_verification_events() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.verification in ('verified','rejected') and old.verification is distinct from new.verification then
    perform siesie_private.queue_email(new.id,case when new.verification='verified' then 'verification_approved' else 'verification_rejected' end,null,
      jsonb_build_object('name',(select name from public.siesie_profiles where id=new.id),'note',new.verification_note));
  end if;
  return null;
end $$;
create trigger siesie_workers_emails after update of verification on public.siesie_workers
  for each row execute function siesie_private.email_verification_events();

-- claim:  takes up to `limit` emails to send (and sends that never reported back), with
--         the recipient's address and name. Emails older than 3 days are given up on.
-- finish: records each result. A retryable failure goes back in the queue, up to 6 tries.
create function public.siesie_mail(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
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
      returning e.id,e.kind,e.data,e.user_id,e.created_at
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,'data',c.data,'email',u.email,'name',p.name) order by c.created_at),'[]')
      into result
      from claimed c join public.siesie_profiles p on p.id=c.user_id left join auth.users u on u.id=c.user_id;
    return result;
  elsif action='finish' then
    for r in select value from jsonb_array_elements(coalesce(input->'results','[]'::jsonb)) loop
      update public.siesie_emails set
        status=case when (r->>'ok')::boolean then 'sent' when (r->>'skipped')::boolean then 'skipped'
          when coalesce((r->>'permanent')::boolean,false) or attempts>=6 then 'failed' else 'queued' end,
        sent_at=case when (r->>'ok')::boolean then now() else sent_at end,
        provider_id=coalesce(r->>'providerId',provider_id),
        last_error=case when (r->>'ok')::boolean then null else left(r->>'error',300) end
      where id=(r->>'id')::uuid and status='sending';
    end loop;
    return 'null';
  end if;
  raise exception 'Unknown mail action.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_mail(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_mail(text,jsonb) to service_role;


-- 202611120001_services_update.sql
-- Update siesie_private.check_worker to support expanded marketplace service lines.
create or replace function siesie_private.check_worker(d jsonb) returns void language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(d->'services') is distinct from 'array' or jsonb_typeof(d->'areas') is distinct from 'array' or jsonb_typeof(d#>'{availability,days}') is distinct from 'array' then raise exception 'Choose services, areas and available days.'; end if;
  if d->>'yearsExperience' is null or d#>>'{pricing,from}' is null or d#>>'{pricing,to}' is null
    or coalesce(d#>>'{pricing,mode}','') not in ('quote','fixed') or coalesce(d->>'baseArea','')='' then raise exception 'Complete your experience and pricing.'; end if;
  if exists(select 1 from jsonb_array_elements_text(d#>'{availability,days}') day where day !~ '^[0-6]$') or jsonb_array_length(d->'areas') not between 1 and 100 then raise exception 'Choose valid areas and working days.'; end if;
  if length(trim(coalesce(d->>'bio','')))<20 or length(d->>'bio')>1200 or jsonb_array_length(coalesce(d->'services','[]')) not between 1 and 5
    or exists(select 1 from jsonb_array_elements_text(d->'services') s where s not in (
      'tiling','cleaning','maintenance','plumbing','electrical','painting','carpentry','air_conditioning',
      'appliance_repair','gardening','moving','pest_control','security','welding','interior_design',
      'roofing','handyman','laundry','beauty','photography'
    ))
    or not (coalesce(d->'areas','[]') ? (d->>'baseArea'))
    or (d->>'yearsExperience')::numeric not between 0 and 60
    or (d#>>'{pricing,from}')::numeric not between 0.01 and 1000000
    or (d#>>'{pricing,to}')::numeric not between (d#>>'{pricing,from}')::numeric and 1000000
    or length(trim(coalesce(d#>>'{pricing,unit}','')))=0
    or jsonb_array_length(coalesce(d#>'{availability,days}','[]')) not between 1 and 7
    then raise exception 'Complete the services, areas, experience, pricing and availability fields.'; end if;
end $$;


-- 202611120002_geolocation.sql
-- Geolocation support for customers, workers and service bookings.
-- Worker public coordinates are coarsened to 2 decimal places (~1.1 km) so exact
-- live GPS coordinates are never exposed publicly. Customer booking coordinates
-- remain private until payment is confirmed, matching booking addresses.

alter table public.siesie_profiles add column if not exists location jsonb;

create or replace function siesie_private.haversine_km(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric) returns numeric language sql immutable set search_path = '' as $$
  select round((6371 * 2 * asin(sqrt(least(1.0, greatest(0.0,
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  )))))::numeric, 1);
$$;

create or replace function siesie_private.job_view(j public.siesie_jobs) returns jsonb language sql stable set search_path = '' as $$
  select (case when j.worker_id=auth.uid() and j.status in ('requested','quoted','declined','cancelled')
      then (j.data - 'location') || jsonb_build_object('address','Shared after payment')
      else j.data end)
    || jsonb_build_object('id',j.id,'customerId',j.customer_id,'workerId',j.worker_id,'status',j.status,'createdAt',j.created_at);
$$;

create or replace function siesie_private.worker_view(w public.siesie_workers) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id',w.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,
    'joinedAt',p.created_at,'verification',w.verification,'verificationNote',case when p.id=auth.uid() or siesie_private.is_admin() then w.verification_note else null end,
    'services',coalesce(w.data->'services','[]'),'areas',coalesce(w.data->'areas','[]'),'baseArea',coalesce(w.data->>'baseArea',p.area),'bio',coalesce(w.data->>'bio',''),
    'serviceRadiusKm',case when w.data ? 'serviceRadiusKm' then (w.data->>'serviceRadiusKm')::numeric else null end,
    'serviceCenter',case when jsonb_typeof(w.data->'serviceCenter')='object' and (w.data#>>'{serviceCenter,lat}') is not null and (w.data#>>'{serviceCenter,lng}') is not null
      then jsonb_build_object('lat',round((w.data#>>'{serviceCenter,lat}')::numeric,2),'lng',round((w.data#>>'{serviceCenter,lng}')::numeric,2))
      else null end,
    'pricing',coalesce(w.data->'pricing','{"mode":"quote","from":100,"to":500,"unit":"per job"}'),
    'availability',coalesce(w.data->'availability','{"days":[],"note":""}'),'yearsExperience',coalesce(w.data->'yearsExperience','0'),
    'portfolio',coalesce(w.data->'portfolio','[]'),
    'payout',case when p.id=auth.uid() or siesie_private.is_admin() then priv.payout else '{"type":"momo","network":"mtn","number":"","name":""}'::jsonb end,
    'ghanaCard',case when p.id=auth.uid() or siesie_private.is_admin() then priv.documents else null end,
    'rating', (select round(avg((j.data#>>'{customerReview,rating}')::numeric),1) from public.siesie_jobs j where j.worker_id=w.id and j.status in ('confirmed','closed')),
    'reviewCount',(select count(*) from public.siesie_jobs j where j.worker_id=w.id and j.data ? 'customerReview'),
    'jobsDone',(select count(*) from public.siesie_jobs j where j.worker_id=w.id and j.status in ('confirmed','closed'))
  )) || jsonb_build_object(
    'verificationNote',case when p.id=auth.uid() or siesie_private.is_admin() then w.verification_note else null end,
    'ghanaCard',case when p.id=auth.uid() or siesie_private.is_admin() then priv.documents else null end,
    'rating', (select round(avg((j.data#>>'{customerReview,rating}')::numeric),1) from public.siesie_jobs j where j.worker_id=w.id and j.status in ('confirmed','closed'))
  ) from public.siesie_profiles p join public.siesie_worker_private priv on priv.id=p.id where p.id=w.id;
$$;

create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc) from public.siesie_notices n where n.user_id=auth.uid()),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

create or replace function siesie_private.check_worker(d jsonb) returns void language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(d->'services') is distinct from 'array' or jsonb_typeof(d->'areas') is distinct from 'array' or jsonb_typeof(d#>'{availability,days}') is distinct from 'array' then raise exception 'Choose services, areas and available days.'; end if;
  if d->>'yearsExperience' is null or d#>>'{pricing,from}' is null or d#>>'{pricing,to}' is null
    or coalesce(d#>>'{pricing,mode}','') not in ('quote','fixed') or coalesce(d->>'baseArea','')='' then raise exception 'Complete your experience and pricing.'; end if;
  if exists(select 1 from jsonb_array_elements_text(d#>'{availability,days}') day where day !~ '^[0-6]$') or jsonb_array_length(d->'areas') not between 1 and 100 then raise exception 'Choose valid areas and working days.'; end if;
  if (d ? 'serviceRadiusKm') and ((d->>'serviceRadiusKm') is null or (d->>'serviceRadiusKm')::numeric not between 1 and 100) then raise exception 'Choose an operating radius between 1 km and 100 km.'; end if;
  if (d ? 'serviceCenter') and (jsonb_typeof(d->'serviceCenter') is distinct from 'object' or (d#>>'{serviceCenter,lat}') is null or (d#>>'{serviceCenter,lng}') is null or (d#>>'{serviceCenter,lat}')::numeric not between -90 and 90 or (d#>>'{serviceCenter,lng}')::numeric not between -180 and 180) then raise exception 'Choose a valid service location.'; end if;
  if length(trim(coalesce(d->>'bio','')))<20 or length(d->>'bio')>1200 or jsonb_array_length(coalesce(d->'services','[]')) not between 1 and 5
    or exists(select 1 from jsonb_array_elements_text(d->'services') s where s not in (
      'tiling','cleaning','maintenance','plumbing','electrical','painting','carpentry','air_conditioning',
      'appliance_repair','gardening','moving','pest_control','security','welding','interior_design',
      'roofing','handyman','laundry','beauty','photography'
    ))
    or not (coalesce(d->'areas','[]') ? (d->>'baseArea'))
    or (d->>'yearsExperience')::numeric not between 0 and 60
    or (d#>>'{pricing,from}')::numeric not between 0.01 and 1000000
    or (d#>>'{pricing,to}')::numeric not between (d#>>'{pricing,from}')::numeric and 1000000
    or length(trim(coalesce(d#>>'{pricing,unit}','')))=0
    or jsonb_array_length(coalesce(d#>'{availability,days}','[]')) not between 1 and 7
    then raise exception 'Complete the services, areas, experience, pricing and availability fields.'; end if;
end $$;

create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if octet_length(input::text)>100000 then raise exception 'Request is too large.'; end if;
  select * into cfg from public.siesie_settings where id;
  if action='read_notices' then
    update public.siesie_notices set read=true where user_id=actor.id; return 'null';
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
      if (input->>'approve')::boolean and (docs->>'frontPhoto' is null or docs->>'selfie' is null) then raise exception 'Both identity photos are required.'; end if;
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
        if coalesce(input->>'ghanaCardNumber','') !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
        select documents into docs from public.siesie_worker_private where id=wid;
        docs := coalesce(docs,'{}') || jsonb_strip_nulls(jsonb_build_object('number',input->>'ghanaCardNumber','submittedAt',now(),'frontPhoto',input->>'frontPhoto','selfie',input->>'selfie'));
        perform siesie_private.check_photos(jsonb_build_array(jsonb_build_object('src',docs->>'frontPhoto'),jsonb_build_object('src',docs->>'selfie')),'verification');
        update public.siesie_worker_private set documents=docs where id=wid;
        update public.siesie_workers set verification='pending',verification_note=null where id=wid;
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

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;


-- 202611130001_hardening.sql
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


-- 202611130002_money_checks.sql
-- Money rules the database now enforces itself.
--
-- A booking's quote, payment, payout and refund live inside siesie_jobs.data. The SQL
-- functions already calculate them correctly; these constraints make sure nothing else
-- (a future function, a manual edit, two requests arriving together) can store amounts
-- that don't add up, apply one payment to two bookings, or record one transfer twice.
--
-- Kept separate from 202611130001_hardening.sql on purpose: if an existing row breaks
-- one of these rules the whole file is refused and nothing in it is applied. That is a
-- finding to look into, not something to force through. The first file does not depend
-- on this one.

alter table public.siesie_jobs
  add constraint siesie_jobs_quote_amount check (
    not (data ? 'quote') or (data#>>'{quote,amount}')::numeric between 0.01 and 1000000),
  add constraint siesie_jobs_payment_amount check (
    not (data ? 'payment') or (
      (data#>>'{payment,amount}')::numeric > 0
      and (data#>>'{payment,amount}')::numeric = (data#>>'{quote,amount}')::numeric)),
  -- What the worker is sent plus Siesie's commission is exactly the amount being released,
  -- and never more than the customer paid.
  add constraint siesie_jobs_payout_amounts check (
    not (data ? 'payout') or (
      (data#>>'{payout,gross}')::numeric > 0
      and (data#>>'{payout,commission}')::numeric >= 0
      and (data#>>'{payout,net}')::numeric >= 0
      and (data#>>'{payout,gross}')::numeric = (data#>>'{payout,commission}')::numeric + (data#>>'{payout,net}')::numeric
      and (data#>>'{payout,gross}')::numeric <= (data#>>'{payment,amount}')::numeric)),
  add constraint siesie_jobs_refund_amount check (
    not (data ? 'refund') or (
      (data#>>'{refund,amount}')::numeric > 0
      and (data#>>'{refund,amount}')::numeric <= (data#>>'{payment,amount}')::numeric)),
  -- Work only starts, finishes or closes on a booking that has a recorded payment.
  add constraint siesie_jobs_paid_states check (
    status not in ('in_progress','completed','confirmed','disputed','closed') or data ? 'payment');

-- One Paystack payment belongs to one booking. Replaces the plain lookup index.
drop index if exists public.siesie_jobs_payment_reference;
create unique index siesie_jobs_payment_reference on public.siesie_jobs((data#>>'{payment,reference}')) where data ? 'payment';

-- A MoMo or bank transaction ID can settle one manual payout. siesie_payments already
-- checks this; the index makes it hold when two admins record at the same moment.
create unique index siesie_jobs_manual_payout_reference on public.siesie_jobs(lower(data#>>'{payout,reference}')) where data#>>'{payout,manual}'='true';


-- 202611140001_account_profile.sql
-- Account settings: customers edit their name, phone, neighbourhood and profile photo.
-- The photo is stored in the private bucket under <user id>/avatar/. Only its owner and
-- admins are sent its path, so nobody else is ever asked to sign a URL they cannot read.

alter table public.siesie_profiles add column if not exists avatar text;

-- Customers may add and remove files in their own avatar folder, and nowhere else new.
create policy siesie_private_avatar_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-private' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
create policy siesie_private_avatar_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-private' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');

create function public.siesie_update_profile(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; next_name text; next_phone text; next_area text; next_avatar text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid() for update;
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role<>'customer' then raise exception 'Customer access required.' using errcode='42501'; end if;
  if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from jsonb_object_keys(input) k where k not in ('name','phone','area','avatar')) then raise exception 'Unexpected profile field.'; end if;
  -- Every field is optional: one that is left out keeps its current value.
  next_name := actor.name; next_phone := actor.phone; next_area := actor.area; next_avatar := actor.avatar;
  if input ? 'name' then
    next_name := regexp_replace(trim(coalesce(input->>'name','')), '\s+', ' ', 'g');
    if length(next_name) not between 2 and 100 then raise exception 'Enter your full name (2–100 characters).'; end if;
  end if;
  if input ? 'phone' then
    next_phone := regexp_replace(regexp_replace(coalesce(input->>'phone',''), '\D', '', 'g'), '^233', '0');
    if next_phone !~ '^0[235][0-9]{8}$' then raise exception 'Enter a Ghana mobile number, like 024 123 4567.'; end if;
  end if;
  if input ? 'area' then
    next_area := trim(coalesce(input->>'area',''));
    if length(next_area) not between 2 and 100 then raise exception 'Choose your neighbourhood.'; end if;
  end if;
  -- null removes the photo; a path must be a file the actor uploaded to their own avatar folder.
  if input ? 'avatar' then
    next_avatar := input->>'avatar';
    if next_avatar is not null and (
      next_avatar !~ ('^storage://siesie-private/' || actor.id::text || '/avatar/[A-Za-z0-9-]+\.(jpeg|png|webp)$')
      or not exists(select 1 from storage.objects o where o.bucket_id='siesie-private' and o.name=substring(next_avatar from length('storage://siesie-private/')+1))
    ) then raise exception 'Upload your photo before saving.'; end if;
  end if;
  update public.siesie_profiles set name=next_name, phone=next_phone, area=next_area, avatar=next_avatar where id=actor.id;
  return 'null';
end $$;

-- Snapshot: unchanged from 202611130001_hardening except the customer's own photo path.
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when p.id=auth.uid() or siesie_private.is_admin() then p.avatar else null end))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'at',n.created_at,'read',n.read) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id)
  );
$$;

revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_update_profile(jsonb) from public,anon;
grant execute on function public.siesie_update_profile(jsonb) to authenticated;


-- 202611150001_call_experience.sql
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


-- 202611160001_feedback_assistant.sql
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


-- 202611170001_home_care.sql
-- Coming back to Siesie: My Trusted Pros, the Home To-Do list, Home Care Schedule
-- reminders, and recognition tiers. No discounts, points or money: the reasons to return
-- are the pros a customer already trusts, the jobs they've noted down, and a reminder they
-- asked for.
--
-- Reminders are asked for in Siesie Assistant's check-in ("Want a reminder to book this
-- again?") or set in the account. When one falls due it arrives in the customer's Siesie
-- thread, with a notice, the next time they open Siesie (siesie_home('due')): nothing is
-- sent outside the app.

create table public.siesie_saved_pros (
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  worker_id uuid not null references public.siesie_profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (customer_id,worker_id)
);

create table public.siesie_home_todos (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  title text not null check (length(title) between 2 and 120),
  service text,
  status text not null default 'open' check (status in ('open','done')),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index on public.siesie_home_todos(customer_id,created_at desc);

create table public.siesie_care_reminders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.siesie_profiles(id) on delete cascade,
  service text not null,
  worker_id uuid references public.siesie_profiles(id) on delete set null,
  job_id text references public.siesie_jobs(id) on delete set null,
  cadence text not null check (cadence in ('2w','1m','3m')),
  next_due date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id,service)
);
create index on public.siesie_care_reminders(customer_id,next_due);

alter table public.siesie_saved_pros enable row level security;
alter table public.siesie_home_todos enable row level security;
alter table public.siesie_care_reminders enable row level security;
revoke all on public.siesie_saved_pros,public.siesie_home_todos,public.siesie_care_reminders from anon,authenticated;

-- The check-in can now ask for a reminder.
alter table public.siesie_feedback drop constraint if exists siesie_feedback_step_check;
alter table public.siesie_feedback add constraint siesie_feedback_step_check check (step in ('rating','tidiness','price','again','extras','reminder','issue','details','support','done'));

-- Service names as customers read them. Kept in line with SERVICES in src/config.ts by test:consistency.
create function siesie_private.service_label(service text) returns text language sql immutable set search_path='' as $$
  select case service
    when 'tiling' then 'Tiling' when 'cleaning' then 'Cleaning' when 'maintenance' then 'Home maintenance'
    when 'plumbing' then 'Plumbing' when 'electrical' then 'Electrical services' when 'painting' then 'Painting'
    when 'carpentry' then 'Carpentry' when 'air_conditioning' then 'Air conditioning' when 'appliance_repair' then 'Appliance repair'
    when 'gardening' then 'Gardening and landscaping' when 'moving' then 'Moving and relocation' when 'pest_control' then 'Pest control'
    when 'security' then 'Security systems' when 'welding' then 'Welding and metalwork' when 'interior_design' then 'Interior decoration'
    when 'roofing' then 'Roofing' when 'handyman' then 'Furniture assembly and installation' when 'laundry' then 'Laundry and ironing'
    when 'beauty' then 'Beauty and grooming' when 'photography' then 'Photography and videography'
  end;
$$;
create function siesie_private.cadence_interval(cadence text) returns interval language sql immutable set search_path='' as $$
  select case cadence when '2w' then interval '14 days' when '1m' then interval '1 month' when '3m' then interval '3 months' end;
$$;
create function siesie_private.cadence_words(cadence text) returns text language sql immutable set search_path='' as $$
  select case cadence when '2w' then 'every 2 weeks' when '1m' then 'every month' when '3m' then 'every 3 months' end;
$$;

-- "Want a reminder to book this again?" answered in a check-in becomes a reminder.
create function siesie_private.feedback_reminder() returns trigger language plpgsql security definer set search_path='' as $$
declare j public.siesie_jobs; c text := new.answers->>'reminder';
begin
  if c is null or c not in ('2w','1m','3m') or c is not distinct from old.answers->>'reminder' then return null; end if;
  select * into j from public.siesie_jobs where id=new.job_id;
  if j.id is null or siesie_private.service_label(j.data->>'service') is null then return null; end if;
  insert into public.siesie_care_reminders(customer_id,service,worker_id,job_id,cadence,next_due)
    values(new.customer_id,j.data->>'service',new.worker_id,j.id,c,current_date+siesie_private.cadence_interval(c))
    on conflict (customer_id,service) do update set cadence=excluded.cadence,worker_id=excluded.worker_id,job_id=excluded.job_id,next_due=excluded.next_due,updated_at=now();
  return null;
end $$;
create trigger siesie_feedback_reminder after update of answers on public.siesie_feedback
  for each row execute function siesie_private.feedback_reminder();

-- A customer's own pros, to-dos and reminders, and delivering reminders that are due.
create function public.siesie_home(action text,input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; tid uuid; svc text; every text; r public.siesie_care_reminders; label text; worker_first text; delivered integer := 0; due date;
begin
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
    -- Reminders that fell due since the customer last opened Siesie, each delivered once.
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

-- Snapshot: as in 202611160001, plus each visible customer's finished bookings (their
-- recognition tier: a pro sees "Regular customer"), and the customer's own saved pros,
-- to-dos and reminders.
create or replace function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when p.id=auth.uid() or siesie_private.is_admin() then p.avatar else null end,
      'completedBookings',(select count(*) from public.siesie_jobs j where j.customer_id=p.id and j.status in ('confirmed','closed'))))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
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

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_home(text,jsonb) from public,anon;
grant execute on function public.siesie_home(text,jsonb) to authenticated;


-- 202611180001_waitlist_mode.sql
-- Waitlist mode and live mode: one site, two operating modes, switched by an admin.
--
-- waitlist (the safe default): the public sees the waitlist page and can join it. New
--   accounts can't be created unless an admin invited that email. Only admins and accounts
--   given early access can use the app: everyone else gets an empty snapshot, and their
--   attempts to book, message or call are refused here, not just hidden in the browser.
-- live: the marketplace is open to everyone, as before.
--
-- The mode is a row only the admin function can change (RLS on, no write grants), readable
-- by anyone through siesie_mode(). Every change is written to the admin audit log.

create table public.siesie_platform_config (
  key text primary key check (key in ('application_mode')),
  value text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.siesie_profiles(id) on delete set null,
  constraint siesie_platform_mode check (key <> 'application_mode' or value in ('waitlist','live'))
);
insert into public.siesie_platform_config(key,value) values ('application_mode','waitlist');

create table public.siesie_admin_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.siesie_profiles(id) on delete set null,
  action text not null check (length(action) between 1 and 60),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index on public.siesie_admin_audit(created_at desc);

-- Team members and testers who may use the app while it's in waitlist mode. Admins always can.
alter table public.siesie_profiles add column if not exists early_access boolean not null default false;

-- New team members: an admin invites the email, then that person can create an account during the waitlist.
create table public.siesie_team_invites (
  email text primary key check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 200),
  invited_by uuid references public.siesie_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create table public.siesie_waitlist (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 100),
  email text not null unique check (email = lower(email) and length(email) <= 200),
  phone text not null unique check (phone ~ '^0[2-9][0-9]{8}$'),
  city text not null check (city in ('Accra','Tema','Kumasi','Elsewhere')),
  area text check (area is null or length(area) <= 100),
  role text not null check (role in ('customer','provider')),
  services text[] not null default '{}',
  answer text check (answer is null or length(answer) <= 300),
  experience_years smallint check (experience_years is null or experience_years between 0 and 60),
  client_id text unique check (client_id is null or length(client_id) between 1 and 100),
  created_at timestamptz not null default now()
);
create index on public.siesie_waitlist(created_at desc);

alter table public.siesie_platform_config enable row level security;
alter table public.siesie_admin_audit enable row level security;
alter table public.siesie_team_invites enable row level security;
alter table public.siesie_waitlist enable row level security;
revoke all on public.siesie_platform_config,public.siesie_admin_audit,public.siesie_team_invites,public.siesie_waitlist from anon,authenticated;

-- Anything unexpected reads as waitlist: the site fails closed, never open.
create function siesie_private.app_mode() returns text language sql stable security definer set search_path='' as $$
  select case when (select value from public.siesie_platform_config where key='application_mode')='live' then 'live' else 'waitlist' end;
$$;
create function siesie_private.has_access(uid uuid) returns boolean language sql stable security definer set search_path='' as $$
  select uid is not null and exists(select 1 from public.siesie_profiles where id=uid and (role='admin' or early_access));
$$;
-- The mode, for anyone, before they sign in.
create function public.siesie_mode() returns text language sql stable security definer set search_path='' as $$
  select siesie_private.app_mode();
$$;

-- Sign-ups during the waitlist: only invited emails. An invited account gets early access.
create or replace function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare r text; n text; signup_email text := lower(to_jsonb(new)->>'email'); invited boolean;
begin
  invited := signup_email is not null and exists(select 1 from public.siesie_team_invites i where i.email=signup_email);
  if siesie_private.app_mode()='waitlist' and not invited then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
  r := case when new.raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end;
  n := left(trim(coalesce(new.raw_user_meta_data->>'name','')),100);
  if length(n)<2 then n := 'New member'; end if;
  insert into public.siesie_profiles(id,role,name,phone,area,early_access)
    values(new.id,r,n,left(coalesce(new.raw_user_meta_data->>'phone',''),30),left(coalesce(new.raw_user_meta_data->>'area',''),100),invited);
  if r='worker' then
    insert into public.siesie_workers(id) values(new.id);
    insert into public.siesie_worker_private(id) values(new.id);
  end if;
  if invited then update public.siesie_team_invites i set used_at=coalesce(i.used_at,now()) where i.email=signup_email; end if;
  return new;
end $$;

-- During the waitlist, accounts without early access can't book, message or call, whichever
-- route they try. Service-role work (payments, housekeeping) has no signed-in user and passes.
create function siesie_private.require_access() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is not null and siesie_private.app_mode()='waitlist' and not siesie_private.has_access(auth.uid()) then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
  return new;
end $$;
create trigger siesie_jobs_access before insert on public.siesie_jobs for each row execute function siesie_private.require_access();
create trigger siesie_conversations_access before insert on public.siesie_conversations for each row execute function siesie_private.require_access();
create trigger siesie_messages_access before insert on public.siesie_messages for each row execute function siesie_private.require_access();
create trigger siesie_calls_access before insert on public.siesie_calls for each row execute function siesie_private.require_access();

-- Joining the waitlist: open to anyone, checked here. A second sign-up with the same email or
-- phone is told it's already on the list, without saying whose; a retried request is recognised.
create function public.siesie_join_waitlist(input jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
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
  -- One sign-up every few seconds from the same address stops scripts, not people.
  if not public.siesie_throttle('waitlist:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_waitlist(name,email,phone,city,area,role,services,answer,experience_years,client_id)
    values(trim(input->>'name'),e,p,input->>'city',nullif(left(trim(coalesce(input->>'area','')),100),''),input->>'role',coalesce(svc,'{}'),
      nullif(left(trim(coalesce(input->>'answer','')),300),''),
      case when input->>'role'='provider' and coalesce(input->>'experienceYears','') ~ '^[0-9]{1,2}$' then (input->>'experienceYears')::smallint end,
      nullif(left(coalesce(input->>'clientId',''),100),''));
  return jsonb_build_object('status','joined');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;

-- Application availability, for admins: the mode, who can use Siesie during the waitlist,
-- invitations, the waitlist itself, and the audit trail.
create function public.siesie_platform(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; current_mode text; next_mode text; target public.siesie_profiles; e text;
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
    if action='invite' then insert into public.siesie_team_invites(email,invited_by) values(e,actor.id) on conflict(email) do nothing;
    else delete from public.siesie_team_invites where email=e; end if;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'team_'||action,jsonb_build_object('email',e));
    return 'null';
  end if;
  raise exception 'Unknown request.';
end $$;

-- Snapshot: in live mode, or for admins and accounts with early access, everything as in
-- 202611170001 plus the mode and the account's access. Anyone else during the waitlist gets
-- the mode, their session marked without access, and no data at all.
--
-- From here on, change what the snapshot contains in siesie_private.siesie_full_snapshot();
-- public.siesie_snapshot() is the gate in front of it (test:consistency checks it stays so).
alter function public.siesie_snapshot() rename to siesie_full_snapshot;
alter function public.siesie_full_snapshot() set schema siesie_private;
create function public.siesie_snapshot() returns jsonb language sql stable security definer set search_path='' as $$
  select case when siesie_private.app_mode()='live' or siesie_private.has_access(auth.uid())
    then siesie_private.siesie_full_snapshot()
      || jsonb_build_object('mode',siesie_private.app_mode(),
        'session',(select jsonb_build_object('userId',id,'role',role,'access',true) from public.siesie_profiles where id=auth.uid()))
    else jsonb_build_object('version',3,'mode','waitlist',
      'session',(select jsonb_build_object('userId',id,'role',role,'access',false) from public.siesie_profiles where id=auth.uid()),
      'customers','[]'::jsonb,'workers','[]'::jsonb,'admins','[]'::jsonb,'jobs','[]'::jsonb,'notices','[]'::jsonb,
      'settings',jsonb_build_object('commissionPct',10,'confirmWindowHours',48),
      'feedback','[]'::jsonb,'supportCases','[]'::jsonb,'savedPros','[]'::jsonb,'todos','[]'::jsonb,'reminders','[]'::jsonb)
  end;
$$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_snapshot() from public;
grant execute on function public.siesie_snapshot() to anon,authenticated;
revoke all on function public.siesie_mode() from public;
grant execute on function public.siesie_mode() to anon,authenticated;
revoke all on function public.siesie_join_waitlist(jsonb) from public;
grant execute on function public.siesie_join_waitlist(jsonb) to anon,authenticated;
revoke all on function public.siesie_platform(text,jsonb) from public,anon;
grant execute on function public.siesie_platform(text,jsonb) to authenticated;


-- 202611190001_search_logs.sql
-- Search telemetry: what customers look for, and where no pro answered.
--
-- Anonymous by design. A row is the words (lower case, with email addresses and phone or
-- account numbers removed), the service they matched, the neighbourhood, and how many pros
-- were shown. No account, no IP address, no device. Anyone may add a row through
-- siesie_log_search(); only admins read the totals, through siesie_search_insights().

create table public.siesie_search_logs (
  id bigint generated always as identity primary key,
  query text check (query is null or length(query) between 1 and 120),
  matched_service text check (matched_service is null or length(matched_service) <= 40),
  area text check (area is null or length(area) <= 100),
  results_count integer not null check (results_count between 0 and 10000),
  created_at timestamptz not null default now(),
  check (query is not null or matched_service is not null)
);
create index on public.siesie_search_logs(created_at desc);
alter table public.siesie_search_logs enable row level security;
revoke all on public.siesie_search_logs from anon,authenticated;

-- The same rule the browser applies, so nothing personal is kept even from a hand-made request.
create function siesie_private.clean_search(raw text) returns text language sql immutable set search_path='' as $$
  select nullif(trim(left(trim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(raw,'')),
    '\S+@\S+',' ','g'),
    '\+?\d[\d\s-]{5,}\d',' ','g'),
    '\s+',' ','g')),120)),'');
$$;

create function public.siesie_log_search(input jsonb) returns boolean language plpgsql security definer set search_path='' as $$
declare
  q text := siesie_private.clean_search(input->>'query');
  svc text := nullif(input->>'service','');
  a text := nullif(trim(coalesce(input->>'area','')),'');
  n integer;
begin
  -- Telemetry never fails a search: anything malformed is simply not kept.
  if octet_length(coalesce(input,'{}')::text) > 1000 then return false; end if;
  if svc is not null and siesie_private.service_label(svc) is null then svc := null; end if;
  if q is null and svc is null then return false; end if;
  -- A neighbourhood name ("East Legon", "Tema Comm. 25", "Kumasi – Ahodwo"), never a number someone typed.
  if a is not null and (length(a) > 100 or a !~ '^[[:alpha:]][[:alpha:][:digit:][:space:].''–-]*$' or a ~ '[0-9]{4,}') then a := null; end if;
  if coalesce(input->>'results','') !~ '^[0-9]{1,5}$' then return false; end if;
  n := least((input->>'results')::integer,10000);
  -- A ceiling on the whole table, not on anyone in particular: a flood can't drown the real searches.
  if (select count(*) from public.siesie_search_logs where created_at > now() - interval '1 minute') >= 240 then return false; end if;
  insert into public.siesie_search_logs(query,matched_service,area,results_count) values(q,svc,a,n);
  -- Six months is plenty to see what people need; older rows go.
  if random() < 0.01 then delete from public.siesie_search_logs where created_at < now() - interval '180 days'; end if;
  return true;
end $$;

-- For admins: the most common searches, the ones no pro answered (where more pros are
-- needed), demand per service, and the neighbourhoods searches came up empty in.
create function public.siesie_search_insights(days integer default 30) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  span integer := least(greatest(coalesce(days,30),1),365);
  since timestamptz := now() - make_interval(days => span);
begin
  if not exists(select 1 from public.siesie_profiles where id=auth.uid() and role='admin') then
    raise exception 'Admin access required.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'days',span,
    'total',(select count(*) from public.siesie_search_logs where created_at>=since),
    'zero',(select count(*) from public.siesie_search_logs where created_at>=since and results_count=0),
    'queries',coalesce((select jsonb_agg(jsonb_build_object('query',query,'count',n,'zero',z,'service',svc) order by n desc,query) from (
      select query,count(*) n,count(*) filter (where results_count=0) z,mode() within group (order by matched_service) svc
      from public.siesie_search_logs where created_at>=since and query is not null group by query order by count(*) desc,query limit 15) x),'[]'),
    'unmet',coalesce((select jsonb_agg(jsonb_build_object('query',query,'service',matched_service,'area',area,'count',n) order by n desc,query) from (
      select query,matched_service,area,count(*) n
      from public.siesie_search_logs where created_at>=since and results_count=0 group by 1,2,3 order by count(*) desc,1 limit 15) x),'[]'),
    'services',coalesce((select jsonb_agg(jsonb_build_object('service',matched_service,'count',n,'zero',z) order by n desc,matched_service) from (
      select matched_service,count(*) n,count(*) filter (where results_count=0) z
      from public.siesie_search_logs where created_at>=since and matched_service is not null group by 1) x),'[]'),
    'areas',coalesce((select jsonb_agg(jsonb_build_object('area',area,'count',n) order by n desc,area) from (
      select area,count(*) n
      from public.siesie_search_logs where created_at>=since and results_count=0 and area is not null group by 1 order by count(*) desc,1 limit 12) x),'[]'));
end $$;

revoke all on function siesie_private.clean_search(text) from public,anon,authenticated;
revoke all on function public.siesie_log_search(jsonb) from public;
grant execute on function public.siesie_log_search(jsonb) to anon,authenticated;
revoke all on function public.siesie_search_insights(integer) from public,anon;
grant execute on function public.siesie_search_insights(integer) to authenticated;


-- 202611200001_profile_photos_signup.sql
-- Profile photos for customers and professionals, shown in chat; and stricter sign-up checks.
--
-- Photos. Customers keep theirs in the private bucket (<id>/avatar/), seen only by themselves,
-- admins, and the pros they have a booking or a conversation with. Professionals keep theirs in
-- the public bucket (<id>/avatar/), like their portfolio, because their profile is public.
-- Both buckets already accept only JPEG, PNG and WebP up to 5 MB. The browser re-draws every
-- photo as a square JPEG before upload, which drops EXIF data such as location.

-- Who may see someone's photo: themselves, admins, and the other side of a booking or a conversation.
create function siesie_private.can_see_avatar(owner text) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    owner=auth.uid()::text or siesie_private.is_admin()
    or exists(select 1 from public.siesie_jobs j where (j.customer_id::text=owner and j.worker_id=auth.uid()) or (j.worker_id::text=owner and j.customer_id=auth.uid()))
    or exists(select 1 from public.siesie_conversations c where (c.customer_id::text=owner and c.worker_id=auth.uid()) or (c.worker_id::text=owner and c.customer_id=auth.uid()))
  );
$$;
revoke all on function siesie_private.can_see_avatar(text) from public,anon,authenticated;

-- Private files: as before, plus a customer's photo for the people allowed to see it.
create or replace function public.siesie_can_read_file(path text) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    split_part(path,'/',1)=auth.uid()::text or siesie_private.is_admin() or
    (split_part(path,'/',2)='jobs' and exists(select 1 from public.siesie_jobs j where j.id=split_part(path,'/',3) and auth.uid() in (j.customer_id,j.worker_id))) or
    (split_part(path,'/',2)='avatar' and siesie_private.can_see_avatar(split_part(path,'/',1)))
  );
$$;

-- Professionals may add and remove files in their own public avatar folder, and nowhere else new.
create policy siesie_portfolio_avatar_upload on storage.objects for insert to authenticated
  with check(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
create policy siesie_portfolio_avatar_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');
-- Deleting through the storage API needs the row to be visible: owners can see their own avatar files.
-- (Everyone else loads the photo by its public URL, which doesn't read this table.)
create policy siesie_portfolio_avatar_read on storage.objects for select to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='avatar');

-- Customers edit their details and photo here; professionals only their photo (the rest of a
-- pro's profile has its own form). A photo must be a file the person uploaded to their own folder.
create or replace function public.siesie_update_profile(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; next_name text; next_phone text; next_area text; next_avatar text; bucket text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid() for update;
  if actor.id is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  if actor.role not in ('customer','worker') then raise exception 'Customer or professional access required.' using errcode='42501'; end if;
  if jsonb_typeof(input) is distinct from 'object' or octet_length(input::text)>4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from jsonb_object_keys(input) k where k not in ('name','phone','area','avatar') or (actor.role='worker' and k<>'avatar')) then raise exception 'Unexpected profile field.'; end if;
  -- Every field is optional: one that is left out keeps its current value.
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
  -- null removes the photo. Customers' photos are private, professionals' public.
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
  || case when p.avatar like 'storage://siesie-portfolio/%' then jsonb_build_object('avatar',p.avatar) else '{}'::jsonb end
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

-- The snapshot: unchanged except that pros see the photo (and name) of customers they have a booking
-- or a conversation with. Future snapshot changes go here too, never in public.siesie_snapshot().
create or replace function siesie_private.siesie_full_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when siesie_private.can_see_avatar(p.id::text) then p.avatar else null end,
      'completedBookings',(select count(*) from public.siesie_jobs j where j.customer_id=p.id and j.status in ('confirmed','closed'))))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()) or exists(select 1 from public.siesie_conversations c where c.customer_id=p.id and c.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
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

create or replace function siesie_private.new_account() returns trigger language plpgsql security definer set search_path = '' as $$
declare r text; n text; ph text; ar text; signup_email text := lower(to_jsonb(new)->>'email'); invited boolean;
begin
  invited := signup_email is not null and exists(select 1 from public.siesie_team_invites i where i.email=signup_email);
  if siesie_private.app_mode()='waitlist' and not invited then
    raise exception 'Siesie is currently in private preview. Join the waitlist for early access.' using errcode='42501';
  end if;
  r := case when new.raw_user_meta_data->>'role'='worker' then 'worker' else 'customer' end;
  -- Whatever a script sends, only clean text is kept: no control characters or angle brackets, single spaces.
  n := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
  if length(n)<2 then n := 'New member'; end if;
  ar := left(regexp_replace(regexp_replace(trim(coalesce(new.raw_user_meta_data->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g'),100);
  -- A phone number, when given, must be a Ghana mobile number (accounts an admin makes may have none).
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


-- 202611210001_team_invite_emails.sql
-- Team invitation emails and instant early-access promotion for existing accounts.
--
-- 1. Allows public.siesie_emails to queue an email to an external recipient_email (such as a
--    newly invited teammate who has not created their account yet), while keeping user_id for
--    all account-bound booking and verification emails.
-- 2. Updates siesie_platform('invite') to:
--    - Immediately grant early_access = true if the invited email already has a profile.
--    - Queue a 'team_invite' email in public.siesie_emails so siesie-mail delivers the
--      invitation link straight to their inbox.
-- 3. Updates siesie_private.has_access(uid) so an account whose email is in siesie_team_invites
--    is recognised as having early access immediately.

alter table public.siesie_emails alter column user_id drop not null;
alter table public.siesie_emails add column if not exists recipient_email text;

create or replace function siesie_private.queue_email_to(addr text, k text, d jsonb, dedupe text default null) returns void language sql security definer set search_path = '' as $$
  insert into public.siesie_emails(user_id,recipient_email,kind,data,dedupe_key)
  values(null,lower(trim(addr)),k,coalesce(d,'{}'::jsonb),dedupe)
  on conflict (dedupe_key) do update
    set status='queued',attempts=0,claimed_at=null,last_error=null,data=excluded.data,created_at=now()
    where public.siesie_emails.status in ('failed','skipped','sent');
$$;
revoke all on function siesie_private.queue_email_to(text,text,jsonb,text) from public,anon,authenticated;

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
      returning e.id,e.kind,e.data,e.user_id,e.recipient_email,e.created_at
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,
      'kind',c.kind,
      'data',c.data,
      'email',coalesce(c.recipient_email,u.email),
      'name',coalesce(p.name,c.data->>'name')
    ) order by c.created_at),'[]')
      into result
      from claimed c
      left join public.siesie_profiles p on p.id=c.user_id
      left join auth.users u on u.id=c.user_id;
    return result;
  elsif action='finish' then
    for r in select value from jsonb_array_elements(coalesce(input->'results','[]'::jsonb)) loop
      update public.siesie_emails set
        status=case when (r->>'ok')::boolean then 'sent' when (r->>'skipped')::boolean then 'skipped'
          when coalesce((r->>'permanent')::boolean,false) or attempts>=6 then 'failed' else 'queued' end,
        sent_at=case when (r->>'ok')::boolean then now() else sent_at end,
        provider_id=coalesce(r->>'providerId',provider_id),
        last_error=case when (r->>'ok')::boolean then null else left(r->>'error',300) end
      where id=(r->>'id')::uuid and status='sending';
    end loop;
    return 'null';
  end if;
  raise exception 'Unknown mail action.';
end $$;
revoke all on function public.siesie_mail(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_mail(text,jsonb) to service_role;

create or replace function siesie_private.has_access(uid uuid) returns boolean language sql stable security definer set search_path='' as $$
  select uid is not null and exists(
    select 1 from public.siesie_profiles p
    left join auth.users u on u.id=p.id
    where p.id=uid and (
      p.role='admin'
      or p.early_access
      or (lower(to_jsonb(u)->>'email') is not null and exists(select 1 from public.siesie_team_invites i where i.email=lower(to_jsonb(u)->>'email')))
    )
  );
$$;
revoke all on function siesie_private.has_access(uuid) from public,anon,authenticated;

create or replace function public.siesie_platform(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.siesie_profiles; current_mode text; next_mode text; target public.siesie_profiles; e text; existing_account boolean := false;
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
      perform siesie_private.queue_email_to(
        e,
        'team_invite',
        jsonb_build_object('email',e,'invitedBy',actor.name,'alreadyHasAccount',existing_account),
        'team_invite:'||e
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


-- 202611210002_arkesel_sms.sql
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


-- 202611210003_google_oauth_didit_verification.sql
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


-- 202611220001_bughunter_hardening.sql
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


-- 202612060001_signup_dedupe_and_admin_visibility.sql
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


-- 202612110001_persona_verification.sql
-- Persona replaces Didit for professionals' identity checks.
--
-- 1. Placeholder document numbers written while a Persona check runs never count as a real ID
--    number, so they can't collide in the duplicate-ID checks.
-- 2. siesie_action: a pro who signs up without photos is waiting on Persona, and admins can
--    approve a Persona-checked pro without the manual-upload photos (as they could for Didit).
-- 3. public.siesie_persona (service role only), called by the persona-verification Edge Function:
--      record_inquiry  binds a new Persona inquiry to the professional who started it
--      get_inquiry     the professional's latest inquiry and its last known status
--      apply_decision  stores the status the server fetched from Persona. Only "approved" verifies.
--    An inquiry Siesie did not start for that account is never applied to it.
-- Didit's records (diditSessionId, diditStatus) stay on pros it already verified.

create or replace function siesie_private.norm_doc_number(raw text) returns text language sql immutable set search_path = '' as $$
  with c as (
    select upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g')) as v
  )
  select case
    when v in ('', 'DIDITKYC', 'DIDITVERIFIEDID', 'PERSONAKYC', 'PERSONAVERIFIEDID') then ''
    else v
  end from c;
$$;

create unique index if not exists siesie_worker_private_persona_inquiry
  on public.siesie_worker_private ((documents->>'personaInquiryId'))
  where documents->>'personaInquiryId' is not null;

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
      if (input->>'approve')::boolean and (docs->>'frontPhoto' is null or docs->>'selfie' is null) and coalesce(docs->>'provider','') not in ('didit','persona') then raise exception 'Both identity photos are required.'; end if;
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

create or replace function public.siesie_persona(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  wid uuid;
  owner uuid;
  w public.siesie_workers;
  p public.siesie_profiles;
  docs jsonb;
  ids jsonb;
  latest boolean;
  st text := lower(trim(coalesce(input->>'status','')));
  doc_type text := nullif(trim(coalesce(input->>'documentType','')),'');
  doc_raw text := nullif(trim(coalesce(input->>'documentNumber','')),'');
  doc_num text;
  verified_name text := nullif(trim(coalesce(input->>'fullName','')),'');
  note text;
  iid text := nullif(trim(coalesce(input->>'inquiryId','')),'');
begin
  if iid is not null and iid !~ '^inq_[A-Za-z0-9]{6,64}$' then raise exception 'Invalid Persona inquiry.'; end if;
  if nullif(input->>'workerId','') is not null then
    if (input->>'workerId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'Invalid account.';
    end if;
    wid := (input->>'workerId')::uuid;
  end if;
  if st !~ '^[a-z_]{0,40}$' then raise exception 'Invalid Persona status.'; end if;

  if action='record_inquiry' then
    if wid is null or iid is null then raise exception 'Account and inquiry are required.'; end if;
    select id into owner from public.siesie_worker_private
      where documents->>'personaInquiryId'=iid or coalesce(documents->'personaInquiryIds','[]'::jsonb) ? iid limit 1;
    if owner is not null and owner<>wid then
      raise exception 'This verification belongs to another account.' using errcode='42501';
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
    select coalesce(documents,'{}'::jsonb) into docs from public.siesie_worker_private where id=wid;
    -- The last ten inquiries this pro started, newest last: Persona can decide an older one late.
    select coalesce(jsonb_agg(v order by n),'[]'::jsonb) into ids from (
      select v, n from jsonb_array_elements_text(
        case when jsonb_typeof(docs->'personaInquiryIds')='array' then docs->'personaInquiryIds' else '[]'::jsonb end
      ) with ordinality as e(v,n)
      where v<>iid order by n desc limit 9
    ) recent;
    docs := docs || jsonb_build_object(
      'provider','persona',
      'personaInquiryId',iid,
      'personaInquiryIds',ids || to_jsonb(iid),
      'personaStatus',coalesce(nullif(st,''),'created'),
      'number',case when siesie_private.norm_doc_number(docs->>'number')='' then 'Persona KYC' else docs->>'number' end,
      'submittedAt',coalesce(docs->>'submittedAt',now()::text)
    );
    update public.siesie_worker_private set documents=docs where id=wid;
    if w.verification in ('not_submitted','rejected') then
      update public.siesie_workers set verification='pending',verification_note='Identity check in progress.' where id=wid;
    end if;
    return jsonb_build_object('workerId',wid,'inquiryId',iid,'verification',(select verification from public.siesie_workers where id=wid));

  elsif action='get_inquiry' then
    select * into w from public.siesie_workers where id=wid;
    if w.id is null then raise exception 'Professional account not found.'; end if;
    select documents into docs from public.siesie_worker_private where id=wid;
    return jsonb_build_object(
      'workerId',w.id,
      'verification',w.verification,
      'inquiryId',docs->>'personaInquiryId',
      'status',docs->>'personaStatus'
    );

  elsif action='apply_decision' then
    if iid is null then raise exception 'Persona inquiry is required.'; end if;
    select id into owner from public.siesie_worker_private
      where documents->>'personaInquiryId'=iid or coalesce(documents->'personaInquiryIds','[]'::jsonb) ? iid limit 1;
    if owner is null or (wid is not null and owner<>wid) then
      if wid is not null then raise exception 'This verification belongs to another account.' using errcode='42501'; end if;
      -- A webhook for an inquiry Siesie didn't start (another environment, or a test): change nothing.
      return jsonb_build_object('workerId',null,'verification','not_submitted','status',st,'inquiryId',iid,'ignored',true);
    end if;
    wid := owner;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Professional account not found.'; end if;
    select * into p from public.siesie_profiles where id=wid;
    select coalesce(documents,'{}'::jsonb) into docs from public.siesie_worker_private where id=wid;
    latest := docs->>'personaInquiryId' = iid;
    if st='' then st := 'pending'; end if;

    doc_num := nullif(siesie_private.norm_doc_number(doc_raw),'');
    if doc_num is not null and exists(
      select 1 from public.siesie_worker_private priv
      where priv.id<>wid and siesie_private.norm_doc_number(priv.documents->>'number')=doc_num
    ) then
      raise exception 'This Ghana Card or ID number is already registered to another account.';
    end if;

    docs := docs || jsonb_strip_nulls(jsonb_build_object(
      'provider','persona',
      'personaInquiryId',case when st='approved' then iid end,
      'personaStatus',case when latest or st='approved' then st end,
      'documentType',coalesce(doc_type,docs->>'documentType','Government ID'),
      'number',coalesce(
        case when doc_num is not null then regexp_replace(upper(regexp_replace(translate(doc_raw,'–—−','---'),'\s+','','g')),'^GHA-?([0-9]{9})-?([0-9])$','GHA-\1-\2') end,
        case when siesie_private.norm_doc_number(docs->>'number')<>'' then docs->>'number' end,
        case when st='approved' then 'Persona Verified ID' else 'Persona KYC' end
      ),
      'verifiedName',coalesce(verified_name,docs->>'verifiedName'),
      'submittedAt',coalesce(docs->>'submittedAt',now()::text),
      'verifiedAt',case when st='approved' then coalesce(docs->>'verifiedAt',now()::text) else docs->>'verifiedAt' end
    ));
    update public.siesie_worker_private set documents=docs where id=wid;

    if st='approved' then
      if w.verification<>'verified' then
        update public.siesie_workers
          set verification='verified',
              verification_note='Verified by Persona ('||coalesce(doc_type,'Government ID')||').'
          where id=wid;
        insert into public.siesie_notices(user_id,text)
          values(wid,'Your ID is verified. Your profile is now live and visible to customers.');
        perform siesie_private.notify_admins(
          coalesce(p.name,'A professional')||' passed the Persona ID check ('||coalesce(doc_type,'Government ID')||') and is now live.',
          null
        );
      end if;
    elsif latest and st in ('declined','failed','expired') then
      if w.verification<>'verified' then
        note := case when st='expired'
          then 'Your ID check expired before it was finished. Start a new one.'
          else 'Persona couldn''t verify your ID. Try again with a clear photo of your ID and a well-lit selfie.' end;
        update public.siesie_workers set verification='rejected',verification_note=note where id=wid;
        if w.verification<>'rejected' then
          insert into public.siesie_notices(user_id,text) values(wid,note);
        end if;
      end if;
    elsif latest and w.verification='not_submitted' then
      update public.siesie_workers set verification='pending',verification_note='Identity check in progress.' where id=wid;
    end if;

    return jsonb_build_object(
      'workerId',wid,
      'verification',(select verification from public.siesie_workers where id=wid),
      'status',st,
      'inquiryId',iid
    );
  end if;

  raise exception 'Unknown Persona action.';
end $$;

revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;
revoke all on function public.siesie_persona(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_persona(text,jsonb) to service_role;


-- 202612130001_keep_public_reviews.sql
-- Keep customers' public reviews in the snapshot.
--
-- 202612060001 redefined siesie_full_snapshot() without the `reviews` list that production has
-- had since 202611210001_public_reviews. This is 202612060001's version with that list put back,
-- unchanged: each verified pro's newest 20 reviews, with the stars, words, date, service and the
-- reviewer's first name only.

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
    -- Public reviews. Values pass through as stored, without casts, so one odd row can never break the snapshot.
    'reviews',coalesce((select jsonb_agg(r.review order by r.worker_id, r.at desc) from public.siesie_workers w
      cross join lateral (
        select w.id as worker_id, at.value as at, jsonb_strip_nulls(jsonb_build_object(
          'workerId',w.id,
          'rating',j.data#>'{customerReview,rating}',
          'text',nullif(btrim(j.data#>>'{customerReview,text}'),''),
          'at',at.value,
          'service',case when siesie_private.service_label(j.data->>'service') is not null then j.data->>'service' end,
          'name',case when c.name is null or c.name='New member' then null else nullif(split_part(btrim(c.name),' ',1),'') end)) as review
        from public.siesie_jobs j left join public.siesie_profiles c on c.id=j.customer_id
        -- Every review is dated when it is posted; the booking's own date covers any that aren't.
        cross join lateral (select coalesce(j.data#>>'{customerReview,at}',to_jsonb(j.created_at)#>>'{}') as value) at
        where j.worker_id=w.id and j.data ? 'customerReview'
        order by at.value desc limit 20) r
      where w.verification='verified'),'[]')
  );
$$;
revoke all on function siesie_private.siesie_full_snapshot() from public,anon,authenticated;


-- 202612140001_worker_referrals.sql
-- Worker referral program and Storefront QR code unlock.
--
-- 1. Every professional gets a unique referral code (PRO-XXXXXX) on public.siesie_workers.
-- 2. New workers can join with a referrer's code via email sign-up metadata, Google OAuth
--    claim_worker_role, or register_worker. Self-referrals are blocked and attribution is set once.
-- 3. Referrers are notified on each sign-up and unlock their personal Storefront QR code once
--    3 or more workers have signed up with their invite link.
-- 4. Referral details (code, count, referred worker list) are only exposed to the worker
--    themselves and admins in siesie_private.worker_view().

alter table public.siesie_workers add column if not exists referral_code text;
alter table public.siesie_workers add column if not exists referred_by_worker_id uuid references public.siesie_workers(id) on delete set null;

alter table public.siesie_workers drop constraint if exists siesie_workers_no_self_referral;
alter table public.siesie_workers add constraint siesie_workers_no_self_referral
  check (referred_by_worker_id is null or referred_by_worker_id <> id);

create or replace function siesie_private.norm_worker_referral_code(raw text) returns text language sql immutable set search_path = '' as $$
  with cleaned as (
    select regexp_replace(upper(trim(coalesce(raw, ''))), '[^A-Z0-9-]', '', 'g') as v
  )
  select case
    when v ~ '^PRO-[A-Z0-9]{4,12}$' then v
    when v ~ '^PRO[A-Z0-9]{4,12}$' then 'PRO-' || substr(v, 4)
    else ''
  end from cleaned;
$$;

create or replace function siesie_private.assign_worker_referral_code() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  candidate text;
begin
  if coalesce(trim(new.referral_code), '') = '' then
    candidate := 'PRO-' || upper(substr(replace(new.id::text, '-', ''), 1, 6));
    if exists(select 1 from public.siesie_workers where upper(referral_code) = candidate and id <> new.id) then
      candidate := 'PRO-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    end if;
    new.referral_code := candidate;
  else
    new.referral_code := upper(trim(new.referral_code));
  end if;
  return new;
end $$;

drop trigger if exists siesie_workers_referral_code on public.siesie_workers;
create trigger siesie_workers_referral_code
  before insert or update of referral_code on public.siesie_workers
  for each row execute function siesie_private.assign_worker_referral_code();

update public.siesie_workers
set referral_code = 'PRO-' || upper(substr(replace(id::text, '-', ''), 1, 6))
where coalesce(trim(referral_code), '') = '';

create unique index if not exists siesie_workers_referral_code_uidx
  on public.siesie_workers (upper(referral_code))
  where referral_code is not null;

create index if not exists siesie_workers_referred_by_idx
  on public.siesie_workers (referred_by_worker_id)
  where referred_by_worker_id is not null;

create or replace function siesie_private.attach_worker_referral(wid uuid, raw_code text) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  code text := siesie_private.norm_worker_referral_code(raw_code);
  ref_id uuid;
  cnt integer;
  new_name text;
begin
  if wid is null or code = '' then return false; end if;

  select id into ref_id
  from public.siesie_workers
  where upper(referral_code) = code and id <> wid
  limit 1;

  if ref_id is null then return false; end if;

  perform pg_advisory_xact_lock(hashtext('siesie:wref:' || ref_id::text));

  update public.siesie_workers
  set referred_by_worker_id = ref_id
  where id = wid and referred_by_worker_id is null;

  if not found then return false; end if;

  select count(*)::int into cnt
  from public.siesie_workers
  where referred_by_worker_id = ref_id;

  select coalesce(nullif(split_part(name, ' ', 1), ''), 'A new worker') into new_name
  from public.siesie_profiles
  where id = wid;

  insert into public.siesie_notices(user_id, text) values (
    ref_id,
    case
      when cnt = 3 then new_name || ' signed up with your referral link (3/3). Your personal Storefront QR code is now unlocked.'
      when cnt < 3 then new_name || ' signed up with your referral link (' || cnt || '/3 toward your Storefront QR code).'
      else new_name || ' signed up with your referral link (' || cnt || ' workers referred).'
    end
  );

  return true;
end $$;

-- Preserve all waitlist, team-invite, Google OAuth, and deduplication logic from 202612060001
-- and attach any worker referral code passed in sign-up metadata.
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
    perform siesie_private.attach_worker_referral(new.id, new.raw_user_meta_data->>'referralCode');
  end if;
  if invited then
    update public.siesie_team_invites i set used_at = coalesce(i.used_at, now()) where i.email = signup_email;
  end if;
  return new;
end $$;

-- Preserve all fields from 202612060001 and include private referral data for the worker and admins.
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

-- Preserve all actions from 202612110001 and attach worker referralCode in claim_worker_role and register_worker.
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
  elsif action in ('register_worker','update_worker','portfolio','verify_worker','resubmit_verification') then
    wid := case when action='register_worker' then actor.id else (input->>'workerId')::uuid end;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Worker not found.'; end if;
    if action='verify_worker' then
      if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
      if w.verification<>'pending' then raise exception 'This submission has already been reviewed.'; end if;
      select documents into docs from public.siesie_worker_private where id=wid;
      if (input->>'approve')::boolean and (docs->>'frontPhoto' is null or docs->>'selfie' is null) and coalesce(docs->>'provider','') not in ('didit','persona') then raise exception 'Both identity photos are required.'; end if;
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
          perform siesie_private.attach_worker_referral(wid, input->>'referralCode');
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

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;


-- 202612140002_admin_manual_verify_override.sql
-- Allow admins to manually verify workers even when Persona verification fails, expires,
-- is declined, or was never completed — while preserving duplicate Ghana Card protection
-- and recording an audit trail in public.siesie_admin_audit.

create or replace function siesie_private.norm_doc_number(raw text) returns text language sql immutable set search_path = '' as $$
  with c as (
    select upper(regexp_replace(coalesce(raw, ''), '[^A-Za-z0-9]', '', 'g')) as v
  )
  select case
    when v in ('', 'DIDITKYC', 'DIDITVERIFIEDID', 'PERSONAKYC', 'PERSONAVERIFIEDID', 'ADMINVERIFIEDID') then ''
    else v
  end from c;
$$;

-- Preserve every action from 202612140001_worker_referrals.sql and upgrade verify_worker
-- so admins can approve pending, rejected, or not_submitted workers (and revoke verified
-- workers) with an audited note and optional Ghana Card number.
create or replace function public.siesie_action(action text,input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; j public.siesie_jobs; cfg public.siesie_settings;
  jid text := input->>'jobId'; d jsonb; amount numeric; other uuid; next_status text; event text; docs jsonb; wid uuid;
  loc jsonb; lat numeric; lng numeric; covers boolean; card_num text; card_key text; clean_title text;
  sched jsonb; visit_num integer; total_visits integer; visit_note text; next_id text; next_cycle integer; next_date text;
  backup_worker public.siesie_workers;
  norm_phone text; payout_obj jsonb;
  has_photos boolean; provider_passed boolean; is_simulated boolean; clean_note text; is_override boolean;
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
  elsif action in ('register_worker','update_worker','portfolio','verify_worker','resubmit_verification') then
    wid := case when action='register_worker' then actor.id else (input->>'workerId')::uuid end;
    select * into w from public.siesie_workers where id=wid for update;
    if w.id is null then raise exception 'Worker not found.'; end if;
    if action='verify_worker' then
      if actor.role<>'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
      select coalesce(documents,'{}'::jsonb) into docs from public.siesie_worker_private where id=wid;
      clean_note := left(regexp_replace(trim(coalesce(input->>'note','')),'[[:cntrl:]]','','g'), 500);
      if (input->>'approve')::boolean then
        if w.verification='verified' then raise exception 'This worker is already verified.'; end if;
        if nullif(trim(coalesce(input->>'ghanaCardNumber','')),'') is not null then
          card_num := regexp_replace(upper(regexp_replace(translate(trim(input->>'ghanaCardNumber'),'–—−','---'),'\s+','','g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
          if card_num !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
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
        has_photos := docs->>'frontPhoto' is not null and docs->>'selfie' is not null;
        provider_passed := coalesce(docs->>'provider','') in ('didit','persona')
          and lower(coalesce(docs->>'personaStatus', docs->>'diditStatus', '')) in ('approved','completed','passed');
        is_simulated := coalesce(docs->>'documentType','') = 'Simulated ID';
        is_override := not has_photos and not provider_passed and not is_simulated;
        if is_override and length(clean_note) < 10 then
          raise exception 'Add a short note (at least 10 characters) explaining how you verified this worker.';
        end if;
        docs := docs || jsonb_strip_nulls(jsonb_build_object(
          'provider', case when provider_passed then docs->>'provider' else 'manual' end,
          'number', coalesce(card_num, nullif(docs->>'number',''), 'Admin Verified ID'),
          'documentType', coalesce(nullif(docs->>'documentType',''), 'Admin manual check'),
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
          perform siesie_private.attach_worker_referral(wid, input->>'referralCode');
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

revoke all on all functions in schema siesie_private from public,anon,authenticated;
revoke all on function public.siesie_action(text,jsonb) from public;
grant execute on function public.siesie_action(text,jsonb) to authenticated;


-- 202612150001_trust_alt_id_credentials.sql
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


-- 202612190001_partner_managers.sql
-- Siesie Partner Managers.
--
-- A Partner Manager is a local business that brings skilled workers onto Siesie, helps them
-- sign up on their own phones, and earns a share of Siesie's commission on the jobs those
-- workers finish.
--
-- 1. Anyone can apply (siesie_apply_partner), in waitlist mode too. Admins hear about it.
-- 2. An admin approves or declines (siesie_partner_admin). Approval creates the partner, with
--    its own code (PM-XXXXXX) and its own share, and lets that email create an account.
-- 3. A worker who signs up, or joins the waitlist, with that code belongs to the partner. A
--    worker counts for one partner or one referring pro, once, and only before their first job.
-- 4. When a worker's payout is sent, the partner earns share_pct of Siesie's commission on it.
--    Nothing comes out of the worker's pay. Admins send the money and record it here.
-- 5. Siesie still does every ID check. Partners never see phone numbers, IDs or customers.

create table public.siesie_partner_settings (
  id boolean primary key default true check (id),
  share_pct numeric(5,2) not null default 20 check (share_pct > 0 and share_pct <= 50),
  applications_open boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.siesie_profiles(id) on delete set null
);
insert into public.siesie_partner_settings(id) values (true);

create table public.siesie_partner_applications (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 100),
  email text not null check (email = lower(email) and length(email) <= 200),
  phone text not null check (phone ~ '^0[2-9][0-9]{8}$'),
  business_name text not null check (length(business_name) between 2 and 120),
  registration_no text not null check (length(registration_no) between 6 and 30),
  city text not null check (city in ('Accra','Tema','Kumasi','Elsewhere')),
  area text not null check (length(area) between 2 and 100),
  workers_known integer check (workers_known is null or workers_known between 0 and 5000),
  note text check (note is null or length(note) <= 500),
  status text not null default 'new' check (status in ('new','approved','declined')),
  decision_note text check (decision_note is null or length(decision_note) <= 300),
  decided_by uuid references public.siesie_profiles(id) on delete set null,
  decided_at timestamptz,
  client_id text unique check (client_id is null or length(client_id) between 1 and 100),
  created_at timestamptz not null default now()
);
-- One open or approved application per person. Someone who was declined can apply again.
create unique index siesie_partner_applications_email on public.siesie_partner_applications(email) where status <> 'declined';
create unique index siesie_partner_applications_phone on public.siesie_partner_applications(phone) where status <> 'declined';
create index on public.siesie_partner_applications(status, created_at desc);

create table public.siesie_partners (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null unique references public.siesie_partner_applications(id),
  user_id uuid unique references public.siesie_profiles(id) on delete set null,
  code text not null unique check (code ~ '^PM-[A-Z0-9]{6}$'),
  name text not null, email text not null unique, phone text not null,
  business_name text not null, city text not null, area text not null,
  status text not null default 'active' check (status in ('active','paused')),
  -- Each partner keeps the share they were approved at until an admin changes it.
  share_pct numeric(5,2) not null check (share_pct > 0 and share_pct <= 50),
  payout jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.siesie_partner_payments (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.siesie_partners(id),
  amount numeric(12,2) not null check (amount > 0),
  jobs integer not null check (jobs > 0),
  destination text not null,
  reference text not null check (length(reference) between 4 and 100),
  paid_by uuid references public.siesie_profiles(id) on delete set null,
  paid_at timestamptz not null default now()
);
create unique index siesie_partner_payments_reference on public.siesie_partner_payments(lower(reference));
create index on public.siesie_partner_payments(partner_id, paid_at desc);

create table public.siesie_partner_earnings (
  job_id text primary key references public.siesie_jobs(id),
  partner_id uuid not null references public.siesie_partners(id),
  worker_id uuid references public.siesie_workers(id) on delete set null,
  commission numeric(12,2) not null,
  share_pct numeric(5,2) not null,
  amount numeric(12,2) not null check (amount > 0),
  payment_id uuid references public.siesie_partner_payments(id),
  created_at timestamptz not null default now()
);
create index on public.siesie_partner_earnings(partner_id, created_at desc);

alter table public.siesie_workers add column partner_id uuid references public.siesie_partners(id) on delete set null;
alter table public.siesie_workers add column partner_linked_at timestamptz;
create index on public.siesie_workers(partner_id) where partner_id is not null;
alter table public.siesie_waitlist add column partner_id uuid references public.siesie_partners(id) on delete set null;
create index on public.siesie_waitlist(partner_id) where partner_id is not null;

alter table public.siesie_partner_settings enable row level security;
alter table public.siesie_partner_applications enable row level security;
alter table public.siesie_partners enable row level security;
alter table public.siesie_partner_payments enable row level security;
alter table public.siesie_partner_earnings enable row level security;
revoke all on public.siesie_partner_settings,public.siesie_partner_applications,public.siesie_partners,public.siesie_partner_payments,public.siesie_partner_earnings from anon,authenticated;

-- Crediting a worker to a partner ---------------------------------------------------------

create function siesie_private.norm_partner_code(raw text) returns text language sql immutable set search_path = '' as $$
  with cleaned as (select regexp_replace(upper(trim(coalesce(raw,''))),'[^A-Z0-9]','','g') as v)
  select case when v ~ '^PM[A-Z0-9]{6}$' then 'PM-'||substr(v,3) else '' end from cleaned;
$$;

create function siesie_private.credit_partner(wid uuid, pid uuid) returns boolean language plpgsql security definer set search_path = '' as $$
declare pm public.siesie_partners; p public.siesie_profiles;
begin
  select * into pm from public.siesie_partners where id=pid and status='active';
  select * into p from public.siesie_profiles where id=wid;
  if pm.id is null or p.id is null then return false; end if;
  -- A partner can't be their own recruit.
  if pm.user_id=wid or pm.email=siesie_private.norm_email(p.email) or pm.phone=siesie_private.norm_phone(p.phone) then return false; end if;
  -- Partners are paid for bringing workers in, not for pros who already work through Siesie.
  if exists(select 1 from public.siesie_jobs where worker_id=wid) then return false; end if;
  update public.siesie_workers set partner_id=pm.id,partner_linked_at=now()
    where id=wid and partner_id is null and referred_by_worker_id is null;
  if not found then return false; end if;
  if pm.user_id is not null then
    insert into public.siesie_notices(user_id,text) values(pm.user_id,coalesce(nullif(split_part(p.name,' ',1),''),'A new worker')||' joined Siesie with your partner link.');
  end if;
  return true;
end $$;

-- Sign-up, Google sign-up and registration all pass their code here. Partner codes (PM-) go to
-- the partner. Pro codes (PRO-) work as before, except that a partner's recruit stays theirs.
create or replace function siesie_private.attach_worker_referral(wid uuid, raw_code text) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  code text := siesie_private.norm_worker_referral_code(raw_code);
  partner_code text := siesie_private.norm_partner_code(raw_code);
  ref_id uuid;
  cnt integer;
  new_name text;
begin
  if wid is null then return false; end if;
  if partner_code <> '' then
    return siesie_private.credit_partner(wid,(select pm.id from public.siesie_partners pm where pm.code=partner_code));
  end if;
  if code = '' then return false; end if;

  select id into ref_id
  from public.siesie_workers
  where upper(referral_code) = code and id <> wid
  limit 1;

  if ref_id is null then return false; end if;

  perform pg_advisory_xact_lock(hashtext('siesie:wref:' || ref_id::text));

  update public.siesie_workers
  set referred_by_worker_id = ref_id
  where id = wid and referred_by_worker_id is null and partner_id is null;

  if not found then return false; end if;

  select count(*)::int into cnt
  from public.siesie_workers
  where referred_by_worker_id = ref_id;

  select coalesce(nullif(split_part(name, ' ', 1), ''), 'A new worker') into new_name
  from public.siesie_profiles
  where id = wid;

  insert into public.siesie_notices(user_id, text) values (
    ref_id,
    case
      when cnt = 3 then new_name || ' signed up with your referral link (3/3). Your personal Storefront QR code is now unlocked.'
      when cnt < 3 then new_name || ' signed up with your referral link (' || cnt || '/3 toward your Storefront QR code).'
      else new_name || ' signed up with your referral link (' || cnt || ' workers referred).'
    end
  );

  return true;
end $$;

-- Someone who joined the waitlist through a partner is credited when they create their account.
create function siesie_private.credit_waitlist_partner() returns trigger language plpgsql security definer set search_path = '' as $$
declare pid uuid;
begin
  select w.partner_id into pid from public.siesie_waitlist w join public.siesie_profiles p on p.id=new.id
    where w.partner_id is not null and (w.email=siesie_private.norm_email(p.email) or w.phone=siesie_private.norm_phone(p.phone))
    order by w.created_at limit 1;
  if pid is not null then perform siesie_private.credit_partner(new.id,pid); end if;
  return null;
end $$;
create trigger siesie_workers_waitlist_partner after insert on public.siesie_workers
  for each row execute function siesie_private.credit_waitlist_partner();

-- As in 202611220001, and a worker's partner code is kept with their place on the list.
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
  svc text[]; bad text; pid uuid;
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
  if input->>'role'='provider' then
    select id into pid from public.siesie_partners where code=siesie_private.norm_partner_code(input->>'partnerCode') and status='active' and email<>e and phone<>p;
  end if;
  insert into public.siesie_waitlist(name,email,phone,city,area,role,services,answer,experience_years,client_id,partner_id)
    values(clean_name,e,p,input->>'city',nullif(left(trim(coalesce(input->>'area','')),100),''),input->>'role',coalesce(svc,'{}'),
      nullif(left(trim(coalesce(input->>'answer','')),300),''),
      case when input->>'role'='provider' and coalesce(input->>'experienceYears','') ~ '^[0-9]{1,2}$' then (input->>'experienceYears')::smallint end,
      nullif(left(coalesce(input->>'clientId',''),100),''),pid);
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

-- Earning ---------------------------------------------------------------------------------

-- The share is earned when the worker's own payout is sent. If that transfer then fails, the
-- earning goes with it (unless it was already paid out) and returns when the payout is resent.
create function siesie_private.partner_earning() returns trigger language plpgsql security definer set search_path = '' as $$
declare pm public.siesie_partners; st text := new.data#>>'{payout,status}'; was text; fee numeric; share numeric;
begin
  if tg_op='UPDATE' then was := old.data#>>'{payout,status}'; end if;
  if st is not distinct from was then return null; end if;
  if st='sent' then
    select p.* into pm from public.siesie_workers w join public.siesie_partners p on p.id=w.partner_id where w.id=new.worker_id and p.status='active';
    if pm.id is null then return null; end if;
    fee := round(coalesce((new.data#>>'{payout,commission}')::numeric,0),2);
    share := round(fee*pm.share_pct/100,2);
    if share > 0 then
      insert into public.siesie_partner_earnings(job_id,partner_id,worker_id,commission,share_pct,amount)
        values(new.id,pm.id,new.worker_id,fee,pm.share_pct,share) on conflict(job_id) do nothing;
    end if;
  elsif was='sent' then
    delete from public.siesie_partner_earnings where job_id=new.id and payment_id is null;
  end if;
  return null;
end $$;
create trigger siesie_jobs_partner_earning after insert or update of data on public.siesie_jobs
  for each row execute function siesie_private.partner_earning();

-- What anyone can read, and applying ------------------------------------------------------

create function public.siesie_partner_programme() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open',s.applications_open,'sharePct',s.share_pct,'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5))
  from public.siesie_partner_settings s;
$$;
revoke all on function public.siesie_partner_programme() from public;
grant execute on function public.siesie_partner_programme() to anon,authenticated;

create function public.siesie_apply_partner(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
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
  person text := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  business text := regexp_replace(regexp_replace(trim(coalesce(input->>'businessName','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  place text := regexp_replace(regexp_replace(trim(coalesce(input->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  reg text := regexp_replace(upper(coalesce(input->>'registrationNo','')),'[^A-Z0-9/-]','','g');
begin
  if octet_length(coalesce(input,'{}')::text) > 4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from public.siesie_partner_applications where client_id=input->>'clientId') then return jsonb_build_object('status','received'); end if;
  if not (select applications_open from public.siesie_partner_settings) then raise exception 'Partner Manager applications are closed at the moment.'; end if;
  if p ~ '^233[2-9][0-9]{8}$' then p := '0'||substr(p,4); end if;
  if length(person) not between 2 and 100 then raise exception 'Add your full name.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(e) > 200 then raise exception 'Enter a valid email address.'; end if;
  if p !~ '^0[2-9][0-9]{8}$' then raise exception 'Enter a Ghana phone number, like 024 123 4567.'; end if;
  if length(business) not between 2 and 120 then raise exception 'Add the name of your business.'; end if;
  if length(reg) not between 6 and 30 or reg !~ '[0-9]' then raise exception 'Enter your business TIN or registration number.'; end if;
  if coalesce(input->>'city','') not in ('Accra','Tema','Kumasi','Elsewhere') then raise exception 'Choose where your business is.'; end if;
  if length(place) not between 2 and 100 then raise exception 'Add the area or district you would cover.'; end if;
  if input->'hasOffice' is distinct from 'true'::jsonb then raise exception 'Partner Managers need an office or shop in the area they cover.'; end if;
  if input->'hasSmartphone' is distinct from 'true'::jsonb then raise exception 'Partner Managers need a smartphone with internet.'; end if;
  if input->'freeForWorkers' is distinct from 'true'::jsonb then raise exception 'Joining Siesie is free for workers. Agree never to charge them.'; end if;
  if exists(select 1 from public.siesie_partner_applications where status<>'declined' and (email=e or phone=p)) then return jsonb_build_object('status','already'); end if;
  if (select count(*) from public.siesie_partner_applications where created_at > now() - interval '1 minute') >= 20 then
    raise exception 'One moment, then try again.';
  end if;
  if not public.siesie_throttle('partner:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_partner_applications(name,email,phone,business_name,registration_no,city,area,workers_known,note,client_id)
    values(person,e,p,business,reg,input->>'city',place,
      case when coalesce(input->>'workersKnown','') ~ '^[0-9]{1,4}$' then least((input->>'workersKnown')::integer,5000) end,
      nullif(left(trim(coalesce(input->>'note','')),500),''),
      nullif(left(coalesce(input->>'clientId',''),100),''));
  perform siesie_private.notify_admins('Partner application from '||person||' ('||business||', '||place||').',null);
  return jsonb_build_object('status','received');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;
revoke all on function public.siesie_apply_partner(jsonb) from public;
grant execute on function public.siesie_apply_partner(jsonb) to anon,authenticated;

-- The partner's own page ------------------------------------------------------------------

create function siesie_private.partner_destination(pay jsonb) returns text language sql immutable set search_path = '' as $$
  select case pay->>'network' when 'mtn' then 'MTN MoMo ' when 'telecel' then 'Telecel Cash ' when 'airteltigo' then 'AirtelTigo Money ' end||(pay->>'number')||' ('||(pay->>'name')||')';
$$;

create function siesie_private.partner_view(pm public.siesie_partners) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code',pm.code,'name',pm.name,'businessName',pm.business_name,'city',pm.city,'area',pm.area,
    'status',pm.status,'sharePct',pm.share_pct,'joinedAt',pm.created_at,
    'payout',case when pm.payout ? 'number' then pm.payout end,
    'due',coalesce((select sum(amount) from public.siesie_partner_earnings where partner_id=pm.id and payment_id is null),0),
    'paid',coalesce((select sum(amount) from public.siesie_partner_payments where partner_id=pm.id),0),
    'waitlisted',(select count(*) from public.siesie_waitlist w where w.partner_id=pm.id and not exists(select 1 from public.siesie_profiles p where p.email=w.email or siesie_private.norm_phone(p.phone)=w.phone)),
    -- Enough to help each worker along: no phone numbers, IDs, customers or job details.
    'workers',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',p.name,'joinedAt',coalesce(w.partner_linked_at,p.created_at),'verification',w.verification,
        'services',coalesce(w.data->'services','[]'::jsonb),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),
        'earned',coalesce((select sum(amount) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),0)) order by coalesce(w.partner_linked_at,p.created_at) desc)
      from public.siesie_workers w join public.siesie_profiles p on p.id=w.id where w.partner_id=pm.id),'[]'::jsonb),
    'earnings',coalesce((select jsonb_agg(jsonb_build_object('worker',coalesce(p.name,'A worker'),'commission',e.commission,'sharePct',e.share_pct,'amount',e.amount,'at',e.created_at,'paidAt',y.paid_at) order by e.created_at desc)
      from (select * from public.siesie_partner_earnings where partner_id=pm.id order by created_at desc limit 100) e
      left join public.siesie_profiles p on p.id=e.worker_id left join public.siesie_partner_payments y on y.id=e.payment_id),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('amount',amount,'jobs',jobs,'destination',destination,'reference',reference,'at',paid_at) order by paid_at desc)
      from public.siesie_partner_payments where partner_id=pm.id),'[]'::jsonb));
$$;

-- me:     the signed-in partner's page, or where their application stands.
-- payout: where Siesie sends their share.
create function public.siesie_partner(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); pm public.siesie_partners; e text; num text; holder text;
begin
  if uid is null then raise exception 'Log in to open your partner page.' using errcode='42501'; end if;
  select * into pm from public.siesie_partners where user_id=uid;
  if pm.id is null then
    -- Approved by email: the first account that has confirmed that address is the partner's.
    select lower(to_jsonb(u)->>'email') into e from auth.users u
      where u.id=uid and (not (to_jsonb(u) ? 'email_confirmed_at') or to_jsonb(u)->>'email_confirmed_at' is not null);
    if e is not null then update public.siesie_partners set user_id=uid where email=e and user_id is null returning * into pm; end if;
  end if;
  if action='me' then
    if pm.id is not null then return jsonb_build_object('partner',siesie_private.partner_view(pm)); end if;
    return jsonb_build_object('partner',null,'application',
      (select jsonb_build_object('status',a.status,'at',a.created_at) from public.siesie_partner_applications a where a.email=e order by a.created_at desc limit 1));
  elsif action='payout' then
    if pm.id is null then raise exception 'This account is not a Partner Manager account.' using errcode='42501'; end if;
    num := siesie_private.norm_phone(input->>'number');
    holder := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
    if coalesce(input->>'network','') not in ('mtn','telecel','airteltigo') then raise exception 'Choose your mobile money network.'; end if;
    -- 03 numbers are landlines: they can't receive mobile money.
    if num !~ '^0[25][0-9]{8}$' then raise exception 'Enter a Ghana mobile money number, like 024 123 4567.'; end if;
    if length(holder) not between 2 and 100 then raise exception 'Add the name on the mobile money account.'; end if;
    update public.siesie_partners set payout=jsonb_build_object('network',input->>'network','number',num,'name',holder,'updatedAt',now()) where id=pm.id returning * into pm;
    return jsonb_build_object('partner',siesie_private.partner_view(pm));
  end if;
  raise exception 'Unknown request.';
end $$;
revoke all on function public.siesie_partner(text,jsonb) from public,anon;
grant execute on function public.siesie_partner(text,jsonb) to authenticated;

-- Admins ----------------------------------------------------------------------------------

-- overview: the settings, every application and every partner with what they are owed.
-- settings: the share new partners start on, and whether applications are open.
-- approve, decline: answer an application. update: pause a partner or change their share.
-- pay:      record the money an admin has sent for everything due to one partner.
create function public.siesie_partner_admin(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; s public.siesie_partner_settings; app public.siesie_partner_applications; pm public.siesie_partners;
  pct numeric; new_code text; existing boolean := false; owed numeric; ids text[]; ref text; dest text; pay_id uuid; why text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role <> 'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
  select * into s from public.siesie_partner_settings;
  if action='overview' then
    return jsonb_build_object(
      'sharePct',s.share_pct,'open',s.applications_open,
      'applications',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',a.id,'name',a.name,'email',a.email,'phone',a.phone,'businessName',a.business_name,'registrationNo',a.registration_no,
        'city',a.city,'area',a.area,'workersKnown',a.workers_known,'note',a.note,'status',a.status,'decisionNote',a.decision_note,'createdAt',a.created_at,'decidedAt',a.decided_at)) order by a.created_at desc)
        from (select * from public.siesie_partner_applications x order by (x.status='new') desc,x.created_at desc limit 500) a),'[]'::jsonb),
      'partners',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'email',p.email,'phone',p.phone,'businessName',p.business_name,'city',p.city,'area',p.area,
        'status',p.status,'sharePct',p.share_pct,'joinedAt',p.created_at,'signedIn',p.user_id is not null,
        'destination',siesie_private.partner_destination(p.payout),
        'workers',(select count(*) from public.siesie_workers w where w.partner_id=p.id),
        'verified',(select count(*) from public.siesie_workers w where w.partner_id=p.id and w.verification='verified'),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=p.id),
        'due',coalesce((select sum(e.amount) from public.siesie_partner_earnings e where e.partner_id=p.id and e.payment_id is null),0),
        'paid',coalesce((select sum(y.amount) from public.siesie_partner_payments y where y.partner_id=p.id),0)) order by p.created_at desc)
        from public.siesie_partners p),'[]'::jsonb));

  elsif action='settings' then
    pct := round((input->>'sharePct')::numeric,2);
    if pct is null or pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    update public.siesie_partner_settings set share_pct=pct,applications_open=coalesce((input->>'open')::boolean,applications_open),updated_at=now(),updated_by=actor.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_settings',jsonb_build_object('sharePct',pct,'open',coalesce((input->>'open')::boolean,s.applications_open)));
    return 'null';

  elsif action in ('approve','decline') then
    select * into app from public.siesie_partner_applications where id=(input->>'applicationId')::uuid for update;
    if app.id is null then raise exception 'That application no longer exists.'; end if;
    if app.status <> 'new' then raise exception 'This application has already been answered.'; end if;
    if action='decline' then
      why := left(trim(coalesce(input->>'reason','')),300);
      if length(why) < 10 then raise exception 'Give a short reason. It is sent to the applicant.'; end if;
      update public.siesie_partner_applications set status='declined',decision_note=why,decided_by=actor.id,decided_at=now() where id=app.id;
      perform siesie_private.queue_email_to(app.email,'partner_declined',jsonb_build_object('name',app.name,'businessName',app.business_name,'reason',why),'partner_declined:'||app.id,null);
      insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_decline',jsonb_build_object('business',app.business_name,'email',app.email));
      return 'null';
    end if;
    if exists(select 1 from public.siesie_partners where email=app.email) then raise exception 'That email already belongs to a Partner Manager.'; end if;
    loop
      new_code := 'PM-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
      exit when not exists(select 1 from public.siesie_partners where code=new_code);
    end loop;
    update public.siesie_partner_applications set status='approved',decided_by=actor.id,decided_at=now() where id=app.id;
    insert into public.siesie_partners(application_id,code,name,email,phone,business_name,city,area,share_pct)
      values(app.id,new_code,app.name,app.email,app.phone,app.business_name,app.city,app.area,s.share_pct) returning * into pm;
    -- Lets this email create an account, or use the one it has, while Siesie is in waitlist mode.
    insert into public.siesie_team_invites(email,invited_by) values(app.email,actor.id) on conflict(email) do nothing;
    update public.siesie_profiles p set early_access=true from auth.users u where u.id=p.id and lower(to_jsonb(u)->>'email')=app.email;
    existing := found;
    if existing then update public.siesie_team_invites set used_at=coalesce(used_at,now()) where email=app.email; end if;
    perform siesie_private.queue_email_to(app.email,'partner_approved',
      jsonb_build_object('name',app.name,'email',app.email,'businessName',app.business_name,'area',app.area,'code',new_code,'sharePct',s.share_pct,'alreadyHasAccount',existing),
      'partner_approved:'||pm.id,app.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_approve',jsonb_build_object('business',app.business_name,'email',app.email,'code',new_code,'sharePct',s.share_pct));
    return jsonb_build_object('partnerId',pm.id,'code',new_code);

  elsif action='update' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    pct := coalesce(round((input->>'sharePct')::numeric,2),pm.share_pct);
    if pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    if coalesce(input->>'status',pm.status) not in ('active','paused') then raise exception 'Choose active or paused.'; end if;
    update public.siesie_partners set share_pct=pct,status=coalesce(input->>'status',status) where id=pm.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_update',jsonb_build_object('business',pm.business_name,'code',pm.code,'sharePct',pct,'status',coalesce(input->>'status',pm.status)));
    return 'null';

  elsif action='pay' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    dest := siesie_private.partner_destination(pm.payout);
    if dest is null then raise exception '% has not added their mobile money details yet.',pm.business_name; end if;
    select sum(due.amount),array_agg(due.job_id) into owed,ids
      from (select e.job_id,e.amount from public.siesie_partner_earnings e where e.partner_id=pm.id and e.payment_id is null for update) due;
    if coalesce(owed,0) <= 0 then raise exception 'Nothing is due to this partner.'; end if;
    -- The admin sent the figure on their screen: if more has been earned since, they look again first.
    if round((input->>'amount')::numeric,2) is distinct from owed then raise exception 'The amount due is now %. Check it before you record a payment.',siesie_private.cedis(owed); end if;
    ref := trim(coalesce(input->>'reference',''));
    if length(ref) not between 4 and 100 then raise exception 'Enter the transaction ID of the payment you sent.'; end if;
    if exists(select 1 from public.siesie_partner_payments where lower(reference)=lower(ref)) then raise exception 'That transaction ID is already recorded for another payment.'; end if;
    insert into public.siesie_partner_payments(partner_id,amount,jobs,destination,reference,paid_by) values(pm.id,owed,array_length(ids,1),dest,ref,actor.id) returning id into pay_id;
    update public.siesie_partner_earnings set payment_id=pay_id where job_id=any(ids);
    if pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'Your Partner Manager share of '||siesie_private.cedis(owed)||' was sent to '||dest||'.');
    end if;
    perform siesie_private.queue_email_to(pm.email,'partner_paid',jsonb_build_object('name',pm.name,'amount',owed,'jobs',array_length(ids,1),'destination',dest,'reference',ref),'partner_paid:'||pay_id,pm.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_pay',jsonb_build_object('business',pm.business_name,'code',pm.code,'amount',owed,'reference',ref));
    return jsonb_build_object('amount',owed);
  end if;
  raise exception 'Unknown request.';
end $$;
revoke all on function public.siesie_partner_admin(text,jsonb) from public,anon;
grant execute on function public.siesie_partner_admin(text,jsonb) to authenticated;

-- As in 202611070001, but a new partner application opens the partners page, not verifications.
create or replace function public.siesie_alerts(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if action='claim' then
    with claimed as (
      update public.siesie_notices n set alerted_at=now()
      where n.alerted_at is null and n.created_at>now()-interval '1 day'
        and n.user_id in (select id from public.siesie_profiles where role='admin')
      returning n.id,n.user_id,n.text,n.job_id,n.created_at
    )
    select coalesce(jsonb_agg(jsonb_build_object('userId',p.id,'name',p.name,'phone',p.phone,'email',u.email,
      'notices',(select jsonb_agg(jsonb_build_object('id',c.id,'text',c.text,'at',c.created_at,'path',
          case when c.job_id is null and c.text like 'Partner application from %' then '/admin/partners'
            when c.job_id is null then '/admin/verifications'
            when j.data#>>'{payout,status}' in ('queued','sending','failed') then '/admin/payouts'
            when j.data ? 'dispute' then '/admin/disputes/'||j.id
            else '/admin/transactions' end) order by c.created_at)
        from claimed c left join public.siesie_jobs j on j.id=c.job_id where c.user_id=p.id))),'[]')
    into result
    from public.siesie_profiles p join auth.users u on u.id=p.id
    where p.id in (select user_id from claimed);
    return result;
  elsif action='release' then
    update public.siesie_notices set alerted_at=null
      where id in (select value::uuid from jsonb_array_elements_text(coalesce(input->'ids','[]')));
    return 'null';
  end if;
  raise exception 'Unknown alert action.';
end $$;
revoke all on function public.siesie_alerts(text,jsonb) from public,anon,authenticated;
grant execute on function public.siesie_alerts(text,jsonb) to service_role;

revoke all on all functions in schema siesie_private from public,anon,authenticated;


-- 202612190002_commission_five_percent.sql
-- Siesie's commission is now 5% of the job price (it was 10%). Run once, after 202612190001.
--
-- Only new quotes use it. Every quote already sent carries the rate the worker saw when they
-- sent it, and is paid at that rate. Admin → Commission and rules can change it again.
alter table public.siesie_settings alter column commission_pct set default 5;
update public.siesie_settings set commission_pct=5 where commission_pct is distinct from 5;


-- 202612190003_partner_bonus.sql
-- A one-time bonus for Partner Managers. Run once, after 202612190002.
--
-- When a worker a partner brought has finished enough jobs (GH₵ 1,000 to start with), the partner
-- earns a bonus for that worker, once (GH₵ 20 to start with). It is paid with their share.
--
-- 1. Workers pay nothing for it. The commission and every worker's pay stay as they are: the
--    bonus comes out of what Siesie keeps.
-- 2. Admins set the amounts. The bonus can't be more than Siesie keeps from that much work, so
--    inventing jobs to collect it always costs more than it brings. 0 switches it off.
-- 3. A partner keeps the terms they were approved with until an admin changes them.
-- 4. Like the share, it is earned when a payout is sent, and taken back if that transfer fails
--    before the bonus was paid and the worker drops below the amount again.

alter table public.siesie_partner_settings
  add column bonus_amount numeric(8,2) not null default 20 check (bonus_amount between 0 and 500),
  add column bonus_after numeric(10,2) not null default 1000 check (bonus_after between 1 and 100000);
alter table public.siesie_partners
  add column bonus_amount numeric(8,2) not null default 20 check (bonus_amount between 0 and 500),
  add column bonus_after numeric(10,2) not null default 1000 check (bonus_after between 1 and 100000);

-- What the customer paid for the job, so a worker's finished total can be added up.
alter table public.siesie_partner_earnings add column gross numeric(12,2) not null default 0;
update public.siesie_partner_earnings e set gross=coalesce((j.data#>>'{payout,gross}')::numeric,0) from public.siesie_jobs j where j.id=e.job_id;
create index on public.siesie_partner_earnings(worker_id);

create table public.siesie_partner_bonuses (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.siesie_partners(id),
  -- One bonus for each worker, ever.
  worker_id uuid unique references public.siesie_workers(id) on delete set null,
  amount numeric(8,2) not null check (amount > 0),
  -- The finished total that earned it.
  after numeric(10,2) not null,
  payment_id uuid references public.siesie_partner_payments(id),
  created_at timestamptz not null default now()
);
create index on public.siesie_partner_bonuses(partner_id,created_at desc);
alter table public.siesie_partner_bonuses enable row level security;
revoke all on public.siesie_partner_bonuses from public,anon,authenticated;

alter table public.siesie_partner_payments add column bonuses integer not null default 0 check (bonuses >= 0);
alter table public.siesie_partner_payments drop constraint siesie_partner_payments_jobs_check;
alter table public.siesie_partner_payments add constraint siesie_partner_payments_jobs_check check (jobs >= 0 and jobs+bonuses > 0);

-- The bonus has to fit inside what Siesie keeps: its commission on that much work, less the
-- partner's share of it.
create function siesie_private.check_partner_bonus(share numeric, bonus numeric, after numeric) returns void language plpgsql stable security definer set search_path = '' as $$
declare fee numeric; keeps numeric;
begin
  if bonus is null or bonus < 0 or bonus > 500 then raise exception 'Set a bonus between GH₵ 0 and GH₵ 500.'; end if;
  if after is null or after < 1 or after > 100000 then raise exception 'Set the finished jobs a worker needs, between GH₵ 1 and GH₵ 100,000.'; end if;
  if bonus = 0 then return; end if;
  fee := round(after*coalesce((select commission_pct from public.siesie_settings limit 1),5)/100,2);
  keeps := fee-round(fee*share/100,2);
  if bonus > keeps then
    raise exception 'Siesie keeps % from % of jobs, so a % bonus is too high. Lower the bonus, or ask for more finished jobs.',
      siesie_private.cedis(keeps),siesie_private.cedis(after),siesie_private.cedis(bonus);
  end if;
end $$;

-- As in 202612190001, and the worker's finished total decides the bonus.
create or replace function siesie_private.partner_earning() returns trigger language plpgsql security definer set search_path = '' as $$
declare pm public.siesie_partners; st text := new.data#>>'{payout,status}'; was text; fee numeric; share numeric; finished numeric;
begin
  if tg_op='UPDATE' then was := old.data#>>'{payout,status}'; end if;
  if st is not distinct from was then return null; end if;
  if st='sent' then
    select p.* into pm from public.siesie_workers w join public.siesie_partners p on p.id=w.partner_id where w.id=new.worker_id and p.status='active';
    if pm.id is null then return null; end if;
    fee := round(coalesce((new.data#>>'{payout,commission}')::numeric,0),2);
    share := round(fee*pm.share_pct/100,2);
    if share <= 0 then return null; end if;
    -- Two payouts to one worker at the same moment: the second waits, then counts the first.
    perform pg_advisory_xact_lock(hashtext('siesie:pbonus:'||new.worker_id::text));
    insert into public.siesie_partner_earnings(job_id,partner_id,worker_id,commission,share_pct,amount,gross)
      values(new.id,pm.id,new.worker_id,fee,pm.share_pct,share,round(coalesce((new.data#>>'{payout,gross}')::numeric,0),2)) on conflict(job_id) do nothing;
    if pm.bonus_amount <= 0 then return null; end if;
    select coalesce(sum(gross),0) into finished from public.siesie_partner_earnings where partner_id=pm.id and worker_id=new.worker_id;
    if finished < pm.bonus_after then return null; end if;
    insert into public.siesie_partner_bonuses(partner_id,worker_id,amount,after) values(pm.id,new.worker_id,pm.bonus_amount,pm.bonus_after) on conflict(worker_id) do nothing;
    if found and pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'You earned a '||siesie_private.cedis(pm.bonus_amount)||' bonus: '
        ||coalesce((select nullif(split_part(p.name,' ',1),'') from public.siesie_profiles p where p.id=new.worker_id),'a worker you brought')||' has finished '||siesie_private.cedis(pm.bonus_after)||' of jobs.');
    end if;
  elsif was='sent' then
    if new.worker_id is not null then perform pg_advisory_xact_lock(hashtext('siesie:pbonus:'||new.worker_id::text)); end if;
    delete from public.siesie_partner_earnings where job_id=new.id and payment_id is null;
    delete from public.siesie_partner_bonuses b where b.worker_id=new.worker_id and b.payment_id is null
      and b.after > (select coalesce(sum(e.gross),0) from public.siesie_partner_earnings e where e.partner_id=b.partner_id and e.worker_id=b.worker_id);
  end if;
  return null;
end $$;

create or replace function public.siesie_partner_programme() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open',s.applications_open,'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,
    'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5))
  from public.siesie_partner_settings s;
$$;

-- As in 202612190001, with each worker's finished total and bonus.
create or replace function siesie_private.partner_view(pm public.siesie_partners) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code',pm.code,'name',pm.name,'businessName',pm.business_name,'city',pm.city,'area',pm.area,
    'status',pm.status,'sharePct',pm.share_pct,'bonusAmount',pm.bonus_amount,'bonusAfter',pm.bonus_after,'joinedAt',pm.created_at,
    'payout',case when pm.payout ? 'number' then pm.payout end,
    'due',coalesce((select sum(amount) from public.siesie_partner_earnings where partner_id=pm.id and payment_id is null),0)
      +coalesce((select sum(amount) from public.siesie_partner_bonuses where partner_id=pm.id and payment_id is null),0),
    'paid',coalesce((select sum(amount) from public.siesie_partner_payments where partner_id=pm.id),0),
    'waitlisted',(select count(*) from public.siesie_waitlist w where w.partner_id=pm.id and not exists(select 1 from public.siesie_profiles p where p.email=w.email or siesie_private.norm_phone(p.phone)=w.phone)),
    -- Enough to help each worker along: no phone numbers, IDs, customers or job details.
    'workers',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',p.name,'joinedAt',coalesce(w.partner_linked_at,p.created_at),'verification',w.verification,
        'services',coalesce(w.data->'services','[]'::jsonb),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),
        'finished',coalesce((select sum(gross) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),0),
        'bonus',coalesce((select b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.worker_id=w.id),0),
        'earned',coalesce((select sum(amount) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),0)
          +coalesce((select b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.worker_id=w.id),0)) order by coalesce(w.partner_linked_at,p.created_at) desc)
      from public.siesie_workers w join public.siesie_profiles p on p.id=w.id where w.partner_id=pm.id),'[]'::jsonb),
    'earnings',coalesce((select jsonb_agg(jsonb_build_object('worker',coalesce(p.name,'A worker'),'commission',e.commission,'sharePct',e.share_pct,'amount',e.amount,'at',e.created_at,'paidAt',y.paid_at) order by e.created_at desc)
      from (select * from public.siesie_partner_earnings where partner_id=pm.id order by created_at desc limit 100) e
      left join public.siesie_profiles p on p.id=e.worker_id left join public.siesie_partner_payments y on y.id=e.payment_id),'[]'::jsonb),
    'bonuses',coalesce((select jsonb_agg(jsonb_build_object('worker',coalesce(p.name,'A worker'),'amount',b.amount,'after',b.after,'at',b.created_at,'paidAt',y.paid_at) order by b.created_at desc)
      from (select * from public.siesie_partner_bonuses where partner_id=pm.id order by created_at desc limit 100) b
      left join public.siesie_profiles p on p.id=b.worker_id left join public.siesie_partner_payments y on y.id=b.payment_id),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('amount',amount,'jobs',jobs,'bonuses',bonuses,'destination',destination,'reference',reference,'at',paid_at) order by paid_at desc)
      from public.siesie_partner_payments where partner_id=pm.id),'[]'::jsonb));
$$;

-- As in 202612190001, with the bonus in the settings, each partner's terms, what is due and payments.
create or replace function public.siesie_partner_admin(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; s public.siesie_partner_settings; app public.siesie_partner_applications; pm public.siesie_partners;
  pct numeric; new_code text; existing boolean := false; owed numeric; ids text[]; bonus numeric; after numeric; bonus_owed numeric; bonus_ids uuid[]; ref text; dest text; pay_id uuid; why text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role <> 'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
  select * into s from public.siesie_partner_settings;
  if action='overview' then
    return jsonb_build_object(
      'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'open',s.applications_open,
      'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5),
      'applications',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',a.id,'name',a.name,'email',a.email,'phone',a.phone,'businessName',a.business_name,'registrationNo',a.registration_no,
        'city',a.city,'area',a.area,'workersKnown',a.workers_known,'note',a.note,'status',a.status,'decisionNote',a.decision_note,'createdAt',a.created_at,'decidedAt',a.decided_at)) order by a.created_at desc)
        from (select * from public.siesie_partner_applications x order by (x.status='new') desc,x.created_at desc limit 500) a),'[]'::jsonb),
      'partners',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'email',p.email,'phone',p.phone,'businessName',p.business_name,'city',p.city,'area',p.area,
        'status',p.status,'sharePct',p.share_pct,'bonusAmount',p.bonus_amount,'bonusAfter',p.bonus_after,'joinedAt',p.created_at,'signedIn',p.user_id is not null,
        'destination',siesie_private.partner_destination(p.payout),
        'workers',(select count(*) from public.siesie_workers w where w.partner_id=p.id),
        'verified',(select count(*) from public.siesie_workers w where w.partner_id=p.id and w.verification='verified'),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=p.id),
        'due',coalesce((select sum(e.amount) from public.siesie_partner_earnings e where e.partner_id=p.id and e.payment_id is null),0)
          +coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'bonusDue',coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'paid',coalesce((select sum(y.amount) from public.siesie_partner_payments y where y.partner_id=p.id),0)) order by p.created_at desc)
        from public.siesie_partners p),'[]'::jsonb));

  elsif action='settings' then
    pct := round((input->>'sharePct')::numeric,2);
    if pct is null or pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),s.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),s.bonus_after);
    if (pct,bonus,after) is distinct from (s.share_pct,s.bonus_amount,s.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partner_settings set share_pct=pct,bonus_amount=bonus,bonus_after=after,applications_open=coalesce((input->>'open')::boolean,applications_open),updated_at=now(),updated_by=actor.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_settings',jsonb_build_object('sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'open',coalesce((input->>'open')::boolean,s.applications_open)));
    return 'null';

  elsif action in ('approve','decline') then
    select * into app from public.siesie_partner_applications where id=(input->>'applicationId')::uuid for update;
    if app.id is null then raise exception 'That application no longer exists.'; end if;
    if app.status <> 'new' then raise exception 'This application has already been answered.'; end if;
    if action='decline' then
      why := left(trim(coalesce(input->>'reason','')),300);
      if length(why) < 10 then raise exception 'Give a short reason. It is sent to the applicant.'; end if;
      update public.siesie_partner_applications set status='declined',decision_note=why,decided_by=actor.id,decided_at=now() where id=app.id;
      perform siesie_private.queue_email_to(app.email,'partner_declined',jsonb_build_object('name',app.name,'businessName',app.business_name,'reason',why),'partner_declined:'||app.id,null);
      insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_decline',jsonb_build_object('business',app.business_name,'email',app.email));
      return 'null';
    end if;
    if exists(select 1 from public.siesie_partners where email=app.email) then raise exception 'That email already belongs to a Partner Manager.'; end if;
    loop
      new_code := 'PM-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
      exit when not exists(select 1 from public.siesie_partners where code=new_code);
    end loop;
    update public.siesie_partner_applications set status='approved',decided_by=actor.id,decided_at=now() where id=app.id;
    insert into public.siesie_partners(application_id,code,name,email,phone,business_name,city,area,share_pct,bonus_amount,bonus_after)
      values(app.id,new_code,app.name,app.email,app.phone,app.business_name,app.city,app.area,s.share_pct,s.bonus_amount,s.bonus_after) returning * into pm;
    -- Lets this email create an account, or use the one it has, while Siesie is in waitlist mode.
    insert into public.siesie_team_invites(email,invited_by) values(app.email,actor.id) on conflict(email) do nothing;
    update public.siesie_profiles p set early_access=true from auth.users u where u.id=p.id and lower(to_jsonb(u)->>'email')=app.email;
    existing := found;
    if existing then update public.siesie_team_invites set used_at=coalesce(used_at,now()) where email=app.email; end if;
    perform siesie_private.queue_email_to(app.email,'partner_approved',
      jsonb_build_object('name',app.name,'email',app.email,'businessName',app.business_name,'area',app.area,'code',new_code,'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'alreadyHasAccount',existing),
      'partner_approved:'||pm.id,app.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_approve',jsonb_build_object('business',app.business_name,'email',app.email,'code',new_code,'sharePct',s.share_pct));
    return jsonb_build_object('partnerId',pm.id,'code',new_code);

  elsif action='update' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    pct := coalesce(round((input->>'sharePct')::numeric,2),pm.share_pct);
    if pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    if coalesce(input->>'status',pm.status) not in ('active','paused') then raise exception 'Choose active or paused.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),pm.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),pm.bonus_after);
    -- Only new terms are checked, so a partner can always be paused.
    if (pct,bonus,after) is distinct from (pm.share_pct,pm.bonus_amount,pm.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partners set share_pct=pct,bonus_amount=bonus,bonus_after=after,status=coalesce(input->>'status',status) where id=pm.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_update',jsonb_build_object('business',pm.business_name,'code',pm.code,'sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'status',coalesce(input->>'status',pm.status)));
    return 'null';

  elsif action='pay' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    dest := siesie_private.partner_destination(pm.payout);
    if dest is null then raise exception '% has not added their mobile money details yet.',pm.business_name; end if;
    select sum(due.amount),array_agg(due.job_id) into owed,ids
      from (select e.job_id,e.amount from public.siesie_partner_earnings e where e.partner_id=pm.id and e.payment_id is null for update) due;
    select sum(due.amount),array_agg(due.id) into bonus_owed,bonus_ids
      from (select b.id,b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.payment_id is null for update) due;
    owed := coalesce(owed,0)+coalesce(bonus_owed,0);
    if owed <= 0 then raise exception 'Nothing is due to this partner.'; end if;
    -- The admin sent the figure on their screen: if more has been earned since, they look again first.
    if round((input->>'amount')::numeric,2) is distinct from owed then raise exception 'The amount due is now %. Check it before you record a payment.',siesie_private.cedis(owed); end if;
    ref := trim(coalesce(input->>'reference',''));
    if length(ref) not between 4 and 100 then raise exception 'Enter the transaction ID of the payment you sent.'; end if;
    if exists(select 1 from public.siesie_partner_payments where lower(reference)=lower(ref)) then raise exception 'That transaction ID is already recorded for another payment.'; end if;
    insert into public.siesie_partner_payments(partner_id,amount,jobs,bonuses,destination,reference,paid_by) values(pm.id,owed,coalesce(cardinality(ids),0),coalesce(cardinality(bonus_ids),0),dest,ref,actor.id) returning id into pay_id;
    update public.siesie_partner_earnings set payment_id=pay_id where job_id=any(ids);
    update public.siesie_partner_bonuses set payment_id=pay_id where id=any(bonus_ids);
    if pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'Your Partner Manager share of '||siesie_private.cedis(owed)||' was sent to '||dest||'.');
    end if;
    perform siesie_private.queue_email_to(pm.email,'partner_paid',jsonb_build_object('name',pm.name,'amount',owed,'jobs',coalesce(cardinality(ids),0),'bonuses',coalesce(cardinality(bonus_ids),0),'destination',dest,'reference',ref),'partner_paid:'||pay_id,pm.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_pay',jsonb_build_object('business',pm.business_name,'code',pm.code,'amount',owed,'reference',ref));
    return jsonb_build_object('amount',owed);
  end if;
  raise exception 'Unknown request.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;


-- 202612190004_say_worker.sql
-- Siesie says "worker" everywhere: never "pro" or "professional". This changes only the words people read in
-- messages and alerts. Each function keeps its rules, owner, permissions and search path, because its own
-- current definition is put back with those phrases replaced. Running it twice changes nothing.

do $say_worker$
declare
  phrases constant text[] := array[
    'register as a professional.',                     'register as a worker.',
    'verified backup professional in this service',    'verified backup worker in this service',
    'cannot switch to professional accounts.',         'cannot switch to worker accounts.',
    'to verified backup pro''',                        'to verified backup worker''',
    'Log in as a customer or pro to call.',            'Log in as a customer or worker to call.',
    'Log in as a customer or professional to use',     'Log in as a customer or worker to use',
    'Customer or professional access required.',       'Customer or worker access required.',
    'already linked to another professional.',         'already linked to another worker.',
    'Professional account not found.',                 'Worker account not found.',
    'Professional account required.',                  'Worker account required.',
    'No professional found for this',                  'No worker found for this',
    '''A professional''',                              '''A worker''',
    'Choose a verified pro.',                          'Choose a verified worker.',
    'You can save up to 100 pros.',                    'You can save up to 100 workers.',
    'is being released to your pro.',                  'is being released to your worker.',
    'Wait for a pro to answer',                        'Wait for a worker to answer'
  ];
  fn record;
  said text;
begin
  for fn in
    select pg_get_functiondef(p.oid) as definition
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'siesie_private') and p.prokind = 'f' and p.prosrc ~* '\m(pros?|professionals?)\M'
  loop
    said := fn.definition;
    for i in 1 .. array_length(phrases, 1) / 2 loop
      said := replace(said, phrases[2 * i - 1], phrases[2 * i]);
    end loop;
    if said <> fn.definition then execute said; end if;
  end loop;
end $say_worker$;


-- 202612190005_partner_without_certificate.sql
-- A business certificate is no longer needed to apply as a Partner Manager. Someone without one is verified
-- on WhatsApp instead: an admin has to say they have done it before the application can be approved, and the
-- answer is kept with the application and in the admin log. Forward only. Run once, after 202612190004.

alter table public.siesie_partner_applications alter column registration_no drop not null;

-- As in 202612190001, with "registered": false for an applicant who has no certificate.
create or replace function public.siesie_apply_partner(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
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
  person text := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  business text := regexp_replace(regexp_replace(trim(coalesce(input->>'businessName','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  place text := regexp_replace(regexp_replace(trim(coalesce(input->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  reg text := regexp_replace(upper(coalesce(input->>'registrationNo','')),'[^A-Z0-9/-]','','g');
  -- Only a clear "no" means there is no certificate: a page opened before this change doesn't send the answer.
  certified boolean := input->'registered' is distinct from 'false'::jsonb;
begin
  if octet_length(coalesce(input,'{}')::text) > 4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from public.siesie_partner_applications where client_id=input->>'clientId') then return jsonb_build_object('status','received'); end if;
  if not (select applications_open from public.siesie_partner_settings) then raise exception 'Partner Manager applications are closed at the moment.'; end if;
  if p ~ '^233[2-9][0-9]{8}$' then p := '0'||substr(p,4); end if;
  if length(person) not between 2 and 100 then raise exception 'Add your full name.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(e) > 200 then raise exception 'Enter a valid email address.'; end if;
  if p !~ '^0[2-9][0-9]{8}$' then raise exception 'Enter a Ghana phone number, like 024 123 4567.'; end if;
  if length(business) not between 2 and 120 then raise exception 'Add the name of your business.'; end if;
  if not certified then reg := null;
  elsif length(reg) not between 6 and 30 or reg !~ '[0-9]' then raise exception 'Enter your business TIN or registration number.'; end if;
  if coalesce(input->>'city','') not in ('Accra','Tema','Kumasi','Elsewhere') then raise exception 'Choose where your business is.'; end if;
  if length(place) not between 2 and 100 then raise exception 'Add the area or district you would cover.'; end if;
  if input->'hasOffice' is distinct from 'true'::jsonb then raise exception 'Partner Managers need an office or shop in the area they cover.'; end if;
  if input->'hasSmartphone' is distinct from 'true'::jsonb then raise exception 'Partner Managers need a smartphone with internet.'; end if;
  if input->'freeForWorkers' is distinct from 'true'::jsonb then raise exception 'Joining Siesie is free for workers. Agree never to charge them.'; end if;
  if exists(select 1 from public.siesie_partner_applications where status<>'declined' and (email=e or phone=p)) then return jsonb_build_object('status','already'); end if;
  if (select count(*) from public.siesie_partner_applications where created_at > now() - interval '1 minute') >= 20 then
    raise exception 'One moment, then try again.';
  end if;
  if not public.siesie_throttle('partner:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_partner_applications(name,email,phone,business_name,registration_no,city,area,workers_known,note,client_id)
    values(person,e,p,business,reg,input->>'city',place,
      case when coalesce(input->>'workersKnown','') ~ '^[0-9]{1,4}$' then least((input->>'workersKnown')::integer,5000) end,
      nullif(left(trim(coalesce(input->>'note','')),500),''),
      nullif(left(coalesce(input->>'clientId',''),100),''));
  perform siesie_private.notify_admins('Partner application from '||person||' ('||business||', '||place||').'||case when certified then '' else ' No business certificate: verify them on WhatsApp.' end,null);
  return jsonb_build_object('status','received');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;

-- As in 202612190003, with the WhatsApp check before an applicant without a certificate is approved.
create or replace function public.siesie_partner_admin(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; s public.siesie_partner_settings; app public.siesie_partner_applications; pm public.siesie_partners;
  pct numeric; new_code text; existing boolean := false; owed numeric; ids text[]; bonus numeric; after numeric; bonus_owed numeric; bonus_ids uuid[]; ref text; dest text; pay_id uuid; why text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role <> 'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
  select * into s from public.siesie_partner_settings;
  if action='overview' then
    return jsonb_build_object(
      'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'open',s.applications_open,
      'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5),
      'applications',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',a.id,'name',a.name,'email',a.email,'phone',a.phone,'businessName',a.business_name,'registrationNo',a.registration_no,
        'city',a.city,'area',a.area,'workersKnown',a.workers_known,'note',a.note,'status',a.status,'decisionNote',a.decision_note,'createdAt',a.created_at,'decidedAt',a.decided_at)) order by a.created_at desc)
        from (select * from public.siesie_partner_applications x order by (x.status='new') desc,x.created_at desc limit 500) a),'[]'::jsonb),
      'partners',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'email',p.email,'phone',p.phone,'businessName',p.business_name,'city',p.city,'area',p.area,
        'status',p.status,'sharePct',p.share_pct,'bonusAmount',p.bonus_amount,'bonusAfter',p.bonus_after,'joinedAt',p.created_at,'signedIn',p.user_id is not null,
        'destination',siesie_private.partner_destination(p.payout),
        'workers',(select count(*) from public.siesie_workers w where w.partner_id=p.id),
        'verified',(select count(*) from public.siesie_workers w where w.partner_id=p.id and w.verification='verified'),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=p.id),
        'due',coalesce((select sum(e.amount) from public.siesie_partner_earnings e where e.partner_id=p.id and e.payment_id is null),0)
          +coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'bonusDue',coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'paid',coalesce((select sum(y.amount) from public.siesie_partner_payments y where y.partner_id=p.id),0)) order by p.created_at desc)
        from public.siesie_partners p),'[]'::jsonb));

  elsif action='settings' then
    pct := round((input->>'sharePct')::numeric,2);
    if pct is null or pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),s.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),s.bonus_after);
    if (pct,bonus,after) is distinct from (s.share_pct,s.bonus_amount,s.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partner_settings set share_pct=pct,bonus_amount=bonus,bonus_after=after,applications_open=coalesce((input->>'open')::boolean,applications_open),updated_at=now(),updated_by=actor.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_settings',jsonb_build_object('sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'open',coalesce((input->>'open')::boolean,s.applications_open)));
    return 'null';

  elsif action in ('approve','decline') then
    select * into app from public.siesie_partner_applications where id=(input->>'applicationId')::uuid for update;
    if app.id is null then raise exception 'That application no longer exists.'; end if;
    if app.status <> 'new' then raise exception 'This application has already been answered.'; end if;
    if action='decline' then
      why := left(trim(coalesce(input->>'reason','')),300);
      if length(why) < 10 then raise exception 'Give a short reason. It is sent to the applicant.'; end if;
      update public.siesie_partner_applications set status='declined',decision_note=why,decided_by=actor.id,decided_at=now() where id=app.id;
      perform siesie_private.queue_email_to(app.email,'partner_declined',jsonb_build_object('name',app.name,'businessName',app.business_name,'reason',why),'partner_declined:'||app.id,null);
      insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_decline',jsonb_build_object('business',app.business_name,'email',app.email));
      return 'null';
    end if;
    if app.registration_no is null and input->'verifiedOnWhatsApp' is distinct from 'true'::jsonb then
      raise exception 'This applicant has no business certificate. Verify them on WhatsApp, then approve.';
    end if;
    if exists(select 1 from public.siesie_partners where email=app.email) then raise exception 'That email already belongs to a Partner Manager.'; end if;
    loop
      new_code := 'PM-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
      exit when not exists(select 1 from public.siesie_partners where code=new_code);
    end loop;
    update public.siesie_partner_applications set status='approved',decision_note=case when app.registration_no is null then 'No business certificate. Verified on WhatsApp.' end,decided_by=actor.id,decided_at=now() where id=app.id;
    insert into public.siesie_partners(application_id,code,name,email,phone,business_name,city,area,share_pct,bonus_amount,bonus_after)
      values(app.id,new_code,app.name,app.email,app.phone,app.business_name,app.city,app.area,s.share_pct,s.bonus_amount,s.bonus_after) returning * into pm;
    -- Lets this email create an account, or use the one it has, while Siesie is in waitlist mode.
    insert into public.siesie_team_invites(email,invited_by) values(app.email,actor.id) on conflict(email) do nothing;
    update public.siesie_profiles p set early_access=true from auth.users u where u.id=p.id and lower(to_jsonb(u)->>'email')=app.email;
    existing := found;
    if existing then update public.siesie_team_invites set used_at=coalesce(used_at,now()) where email=app.email; end if;
    perform siesie_private.queue_email_to(app.email,'partner_approved',
      jsonb_build_object('name',app.name,'email',app.email,'businessName',app.business_name,'area',app.area,'code',new_code,'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'alreadyHasAccount',existing),
      'partner_approved:'||pm.id,app.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_approve',jsonb_build_object('business',app.business_name,'email',app.email,'code',new_code,'sharePct',s.share_pct,'verifiedOn',case when app.registration_no is null then 'whatsapp' else 'certificate' end));
    return jsonb_build_object('partnerId',pm.id,'code',new_code);

  elsif action='update' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    pct := coalesce(round((input->>'sharePct')::numeric,2),pm.share_pct);
    if pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    if coalesce(input->>'status',pm.status) not in ('active','paused') then raise exception 'Choose active or paused.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),pm.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),pm.bonus_after);
    -- Only new terms are checked, so a partner can always be paused.
    if (pct,bonus,after) is distinct from (pm.share_pct,pm.bonus_amount,pm.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partners set share_pct=pct,bonus_amount=bonus,bonus_after=after,status=coalesce(input->>'status',status) where id=pm.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_update',jsonb_build_object('business',pm.business_name,'code',pm.code,'sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'status',coalesce(input->>'status',pm.status)));
    return 'null';

  elsif action='pay' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    dest := siesie_private.partner_destination(pm.payout);
    if dest is null then raise exception '% has not added their mobile money details yet.',pm.business_name; end if;
    select sum(due.amount),array_agg(due.job_id) into owed,ids
      from (select e.job_id,e.amount from public.siesie_partner_earnings e where e.partner_id=pm.id and e.payment_id is null for update) due;
    select sum(due.amount),array_agg(due.id) into bonus_owed,bonus_ids
      from (select b.id,b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.payment_id is null for update) due;
    owed := coalesce(owed,0)+coalesce(bonus_owed,0);
    if owed <= 0 then raise exception 'Nothing is due to this partner.'; end if;
    -- The admin sent the figure on their screen: if more has been earned since, they look again first.
    if round((input->>'amount')::numeric,2) is distinct from owed then raise exception 'The amount due is now %. Check it before you record a payment.',siesie_private.cedis(owed); end if;
    ref := trim(coalesce(input->>'reference',''));
    if length(ref) not between 4 and 100 then raise exception 'Enter the transaction ID of the payment you sent.'; end if;
    if exists(select 1 from public.siesie_partner_payments where lower(reference)=lower(ref)) then raise exception 'That transaction ID is already recorded for another payment.'; end if;
    insert into public.siesie_partner_payments(partner_id,amount,jobs,bonuses,destination,reference,paid_by) values(pm.id,owed,coalesce(cardinality(ids),0),coalesce(cardinality(bonus_ids),0),dest,ref,actor.id) returning id into pay_id;
    update public.siesie_partner_earnings set payment_id=pay_id where job_id=any(ids);
    update public.siesie_partner_bonuses set payment_id=pay_id where id=any(bonus_ids);
    if pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'Your Partner Manager share of '||siesie_private.cedis(owed)||' was sent to '||dest||'.');
    end if;
    perform siesie_private.queue_email_to(pm.email,'partner_paid',jsonb_build_object('name',pm.name,'amount',owed,'jobs',coalesce(cardinality(ids),0),'bonuses',coalesce(cardinality(bonus_ids),0),'destination',dest,'reference',ref),'partner_paid:'||pay_id,pm.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_pay',jsonb_build_object('business',pm.business_name,'code',pm.code,'amount',owed,'reference',ref));
    return jsonb_build_object('amount',owed);
  end if;
  raise exception 'Unknown request.';
end $$;


-- 202612210001_portfolio_photos.sql
-- Photos of a worker's past work: up to 5, and the worker can take them down again.
--
-- 1. A profile can't grow past 5 photos, whichever way one is added. A worker who already had more keeps
--    them, and can add a new one once they are under the limit.
-- 2. A worker removes a photo from their own profile.
-- 3. A worker deletes the files of their own portfolio, so removed photos don't use up their file allowance.

create function siesie_private.limit_portfolio() returns trigger language plpgsql set search_path = '' as $$
declare photos integer := jsonb_array_length(coalesce(new.data->'portfolio','[]'));
begin
  if photos > 5 and photos > jsonb_array_length(coalesce(old.data->'portfolio','[]')) then
    raise exception 'You can show up to 5 photos of your work. Remove one to add another.';
  end if;
  return new;
end $$;
revoke all on function siesie_private.limit_portfolio() from public,anon,authenticated;
create trigger siesie_workers_portfolio_limit before update of data on public.siesie_workers
  for each row execute function siesie_private.limit_portfolio();

-- Only ever the caller's own profile. A photo that is already gone is not an error.
create function public.siesie_remove_portfolio_photo(photo_id text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform siesie_private.assert_access();
  if auth.uid() is null then raise exception 'Log in to continue.' using errcode='42501'; end if;
  update public.siesie_workers w set data=jsonb_set(w.data,'{portfolio}',coalesce(
    (select jsonb_agg(p.photo order by p.place) from jsonb_array_elements(w.data->'portfolio') with ordinality as p(photo,place) where p.photo->>'id' is distinct from photo_id),
    '[]'))
  where w.id=auth.uid() and w.data->'portfolio' @> jsonb_build_array(jsonb_build_object('id',photo_id));
end $$;
revoke all on function public.siesie_remove_portfolio_photo(text) from public,anon;
grant execute on function public.siesie_remove_portfolio_photo(text) to authenticated;

-- Deleting through the storage API needs the row to be visible too, as for profile photos (202611200001).
create policy siesie_portfolio_delete on storage.objects for delete to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='portfolio');
create policy siesie_portfolio_read on storage.objects for select to authenticated
  using(bucket_id='siesie-portfolio' and split_part(name,'/',1)=auth.uid()::text and split_part(name,'/',2)='portfolio');


-- 202612240001_siesie_id_check.sql
-- Siesie's own ID check, in place of Persona.
--
-- A worker photographs their ID and does a face check on their phone (look straight, blink, turn left,
-- turn right, in a random order). The app sends the ID photo, the selfie and the two head-turn frames,
-- and a Siesie admin compares them. A worker whose phone can't do the face check sends a selfie and an
-- admin video-calls them on WhatsApp instead. The other documents stay: Passport, Driver's License,
-- Voter ID, and an NIA slip with a team video check.
--
-- As soon as an admin approves or sends a submission back, the ID photo, selfie and face-check frames
-- leave the worker's record and their files are queued for deletion. The files themselves are deleted by
-- the siesie-files Edge Function through the Storage API (Supabase doesn't let SQL delete storage files);
-- supabase/files.sql makes that happen straight away and every 15 minutes. The document number stays,
-- so nobody can sign up twice with the same ID.
--
-- 1. public.siesie_submit_identity(input): a worker sends their ID for review.
-- 2. siesie_private.file_deletions, the queue of files to delete, and public.siesie_file_queue (service
--    role only), which the Edge Function uses to take, finish or fail queued files.
-- 3. A trigger that strips the images from a worker's record once a decision is made.
-- 4. siesie_action: the review keeps "siesie" as the provider, asks for a note about the video call when
--    nobody did the face check, and ID photos can no longer be sent any other way.
-- 5. Admins are told someone sent their ID when they actually send it, not when they sign up.
-- 6. Workers can delete their own uploads in verification/, so the app can clean up a failed send.

-- 2. The deletion queue. Rows stay after the file is deleted, as a record of when it was.
create table if not exists siesie_private.file_deletions(
  id bigint generated always as identity primary key,
  bucket text not null,
  path text not null,
  reason text not null default '',
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  tried_at timestamptz,
  last_error text,
  deleted_at timestamptz,
  unique(bucket, path)
);
alter table siesie_private.file_deletions enable row level security;
revoke all on table siesie_private.file_deletions from public, anon, authenticated;

-- Queues a private file (a storage://siesie-private/... reference) for deletion. Anything else is ignored.
create or replace function siesie_private.queue_file_deletion(ref text, why text) returns void language plpgsql security definer set search_path = '' as $$
declare name text := substring(coalesce(ref, '') from '^storage://siesie-private/(.+)$');
begin
  if name is null or name !~ '^[0-9a-fA-F-]{36}/verification/[^/]+$' then return; end if;
  insert into siesie_private.file_deletions(bucket, path, reason) values('siesie-private', name, left(coalesce(why, ''), 100))
    on conflict(bucket, path) do nothing;
end $$;
revoke all on function siesie_private.queue_file_deletion(text, text) from public, anon, authenticated;

-- Every ID image reference in a documents object: the ID photo, the selfie and the face-check frames.
create or replace function siesie_private.identity_images(docs jsonb) returns setof text language sql immutable set search_path = '' as $$
  select ref from (
    select docs->>'frontPhoto' as ref
    union all select docs->>'selfie'
    union all select jsonb_array_elements_text(case when jsonb_typeof(docs->'livenessFrames') = 'array' then docs->'livenessFrames' else '[]'::jsonb end)
  ) refs where ref is not null and ref <> '';
$$;
revoke all on function siesie_private.identity_images(jsonb) from public, anon, authenticated;

-- 3. Once an admin decides, the images leave the record and their files are queued for deletion.
create or replace function siesie_private.forget_identity_images() returns trigger language plpgsql security definer set search_path = '' as $$
declare docs jsonb; ref text;
begin
  if new.verification in ('verified', 'rejected') and old.verification is distinct from new.verification then
    select documents into docs from public.siesie_worker_private where id = new.id for update;
    if docs ? 'frontPhoto' or docs ? 'selfie' or docs ? 'livenessFrames' then
      for ref in select siesie_private.identity_images(docs) loop
        perform siesie_private.queue_file_deletion(ref, 'ID check decided');
      end loop;
      update public.siesie_worker_private
        set documents = (docs - 'frontPhoto' - 'selfie' - 'livenessFrames') || jsonb_build_object('imagesDeletedAt', now()::text)
        where id = new.id;
    end if;
  end if;
  return null;
end $$;
revoke all on function siesie_private.forget_identity_images() from public, anon, authenticated;
drop trigger if exists siesie_workers_forget_identity_images on public.siesie_workers;
create trigger siesie_workers_forget_identity_images after update of verification on public.siesie_workers
  for each row execute function siesie_private.forget_identity_images();

-- take:   up to `limit` files waiting to be deleted. A file taken in the last 5 minutes waits, so two runs
--         don't both take it and a failure isn't retried at once; it is given up after 8 tries.
-- done:   { ids: [...] } were deleted.
-- failed: { items: [{ id, error }] } couldn't be deleted this time.
create or replace function public.siesie_file_queue(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare lim integer := least(greatest(coalesce(case when input->>'limit' ~ '^[0-9]{1,4}$' then (input->>'limit')::integer end, 50), 1), 200);
  result jsonb; item jsonb;
begin
  if action = 'take' then
    with picked as (
      select f.id from siesie_private.file_deletions f
      where f.deleted_at is null and f.attempts < 8 and (f.tried_at is null or f.tried_at < now() - interval '5 minutes')
      order by f.id limit lim for update skip locked
    ), taken as (
      update siesie_private.file_deletions f set attempts = f.attempts + 1, tried_at = now()
      from picked where f.id = picked.id
      returning f.id, f.bucket, f.path
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'bucket', bucket, 'path', path) order by id), '[]') into result from taken;
    return result;
  elsif action = 'done' then
    update siesie_private.file_deletions set deleted_at = now(), last_error = null
      where deleted_at is null and id in (
        select value::bigint from jsonb_array_elements_text(case when jsonb_typeof(input->'ids') = 'array' then input->'ids' else '[]' end) where value ~ '^[0-9]{1,18}$'
      );
    return 'null';
  elsif action = 'failed' then
    for item in select value from jsonb_array_elements(case when jsonb_typeof(input->'items') = 'array' then input->'items' else '[]' end) loop
      if coalesce(item->>'id', '') ~ '^[0-9]{1,18}$' then
        update siesie_private.file_deletions set last_error = left(coalesce(item->>'error', 'Unknown error'), 300)
          where id = (item->>'id')::bigint and deleted_at is null;
      end if;
    end loop;
    return 'null';
  end if;
  raise exception 'Unknown action.';
end $$;
revoke all on function public.siesie_file_queue(text, jsonb) from public, anon, authenticated;
grant execute on function public.siesie_file_queue(text, jsonb) to service_role;

-- 1. A worker sends their ID for review.
create or replace function public.siesie_submit_identity(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; old_docs jsonb; docs jsonb;
  doc_kind text := trim(coalesce(input->>'docKind', ''));
  raw_doc text := nullif(trim(coalesce(input->>'documentNumber', '')), '');
  method text := coalesce(input#>>'{liveness,method}', '');
  frames jsonb := coalesce(input->'livenessFrames', '[]'::jsonb);
  challenges jsonb := input#>'{liveness,challenges}';
  secs integer;
  front text := nullif(trim(coalesce(input->>'frontPhoto', '')), '');
  selfie text := nullif(trim(coalesce(input->>'selfie', '')), '');
  momo_ok boolean := coalesce(input->'momoNameConfirmed' = 'true'::jsonb, false);
  card_num text; card_key text; doc_label text; guar_name text; guar_phone text;
  images text[]; ref text;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id = auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode = '42501'; end if;
  if actor.role <> 'worker' then raise exception 'Worker account required.' using errcode = '42501'; end if;
  if octet_length(coalesce(input, '{}')::text) > 8000 then raise exception 'Request is too large.'; end if;

  select * into w from public.siesie_workers where id = actor.id for update;
  if w.id is null then raise exception 'Worker account not found.'; end if;
  select documents into old_docs from public.siesie_worker_private where id = actor.id for update;
  if w.verification = 'verified' then raise exception 'You''re already verified.'; end if;
  if w.verification = 'pending' and old_docs->>'selfie' is not null then raise exception 'Your ID is already with our team.'; end if;
  if w.verification = 'pending' and lower(coalesce(old_docs->>'personaStatus', old_docs->>'diditStatus', '')) in ('completed', 'needs_review', 'approved', 'passed') then
    raise exception 'Your ID is already being reviewed.';
  end if;
  if jsonb_typeof(w.data->'services') is distinct from 'array' or jsonb_array_length(w.data->'services') = 0 then
    raise exception 'Finish setting up your worker profile first.';
  end if;

  -- The document and its number, checked as when signing up.
  if doc_kind not in ('ghana_card', 'passport', 'drivers_license', 'voter_id', 'nia_slip') then
    raise exception 'Choose a supported ID document type.';
  end if;
  if doc_kind = 'ghana_card' then
    card_num := regexp_replace(upper(regexp_replace(translate(coalesce(raw_doc, ''), '–—−', '---'), '\s+', '', 'g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
    if card_num !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
  elsif doc_kind in ('passport', 'drivers_license', 'voter_id') then
    card_num := upper(regexp_replace(translate(coalesce(raw_doc, ''), '–—−', '---'), '\s+', '', 'g'));
    if card_num !~ '^[A-Z0-9/-]{5,24}$' then raise exception 'Enter a valid document number (5–24 letters or numbers).'; end if;
  else
    card_num := nullif(upper(left(regexp_replace(coalesce(raw_doc, ''), '[[:cntrl:]<>]', '', 'g'), 30)), '');
  end if;
  card_key := nullif(siesie_private.norm_doc_number(card_num), '');
  if card_key is not null and exists(
    select 1 from public.siesie_worker_private priv where priv.id <> actor.id and siesie_private.norm_doc_number(priv.documents->>'number') = card_key
  ) then
    raise exception 'This Ghana Card or ID number is already registered to another account.';
  end if;
  doc_label := case doc_kind
    when 'passport' then 'Passport'
    when 'drivers_license' then 'Driver''s License'
    when 'voter_id' then 'Voter ID'
    when 'nia_slip' then 'NIA Slip / Team Check'
    else 'Ghana Card'
  end;

  -- The photos: an ID photo (optional for an NIA slip), a selfie, and two head turns from the face check.
  if front is null and doc_kind <> 'nia_slip' then raise exception 'Add a photo of your %.', doc_label; end if;
  if selfie is null then raise exception 'Finish the face check first.'; end if;
  if method = 'camera' then
    if jsonb_typeof(frames) is distinct from 'array' or jsonb_array_length(frames) <> 2
      or exists(select 1 from jsonb_array_elements(frames) f where jsonb_typeof(f) <> 'string') then
      raise exception 'Finish the face check first.';
    end if;
    if jsonb_typeof(challenges) is distinct from 'array' or jsonb_array_length(challenges) <> 3
      or (select count(distinct c) from jsonb_array_elements_text(challenges) c where c in ('blink', 'turn_left', 'turn_right')) <> 3 then
      raise exception 'Finish the face check first.';
    end if;
    secs := case when input#>>'{liveness,seconds}' ~ '^[0-9]{1,4}$' then (input#>>'{liveness,seconds}')::integer end;
    if secs is null or secs not between 1 and 600 then raise exception 'Finish the face check first.'; end if;
  elsif method = 'video_call' then
    if jsonb_typeof(frames) is distinct from 'array' or jsonb_array_length(frames) <> 0 then raise exception 'Choose the face check or a video call.'; end if;
  else
    raise exception 'Choose the face check or a video call.';
  end if;
  images := array_remove(array[front, selfie] || array(select jsonb_array_elements_text(frames)), null);
  if (select count(distinct x) from unnest(images) x) <> cardinality(images) then raise exception 'Upload your photos before submitting.'; end if;
  perform siesie_private.check_photos((select jsonb_agg(jsonb_build_object('src', x)) from unnest(images) x), 'verification');

  if doc_kind in ('voter_id', 'nia_slip') and not momo_ok then
    raise exception 'Confirm that your payout Mobile Money account is registered in your own legal name.';
  end if;
  if doc_kind = 'nia_slip' then
    guar_name := nullif(left(regexp_replace(trim(coalesce(input->>'guarantorName', '')), '[[:cntrl:]<>]', '', 'g'), 100), '');
    guar_phone := nullif(siesie_private.norm_phone(input->>'guarantorPhone'), '');
    if guar_phone is not null and guar_phone !~ '^0[235][0-9]{8}$' then raise exception 'Enter a valid Ghana mobile number for your guarantor.'; end if;
  end if;

  -- Images from an earlier attempt that weren't deleted yet go now: only this submission is kept.
  for ref in select siesie_private.identity_images(coalesce(old_docs, '{}')) loop
    if not (ref = any(images)) then perform siesie_private.queue_file_deletion(ref, 'Replaced by a new ID check'); end if;
  end loop;

  docs := jsonb_strip_nulls(jsonb_build_object(
    'provider', 'siesie',
    'docKind', doc_kind,
    'documentType', doc_label,
    'number', coalesce(card_num, case when doc_kind = 'nia_slip' then 'NIA Slip / Team Check' end),
    'submittedAt', now()::text,
    'frontPhoto', front,
    'selfie', selfie,
    'livenessFrames', case when method = 'camera' then frames end,
    'liveness', jsonb_strip_nulls(jsonb_build_object(
      'method', method,
      'challenges', case when method = 'camera' then challenges end,
      'seconds', secs,
      'passedAt', case when method = 'camera' then now()::text end
    )),
    'momoNameConfirmed', case when momo_ok then true end,
    'guarantorName', guar_name,
    'guarantorPhone', guar_phone
  ));
  insert into public.siesie_worker_private(id, documents) values(actor.id, docs)
    on conflict(id) do update set documents = excluded.documents;
  if w.verification = 'pending' then
    -- Already pending since signing up, so the status trigger won't fire: tell the admins here.
    perform siesie_private.notify_admins(actor.name || ' sent their ID for verification.', null);
  end if;
  update public.siesie_workers set verification = 'pending', verification_note = null where id = actor.id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.siesie_submit_identity(jsonb) from public, anon;
grant execute on function public.siesie_submit_identity(jsonb) to authenticated;

-- 4. siesie_action, patched in place: its current definition is put back with these lines changed, so
--    nothing else in it moves. Each change has to match exactly once, or the migration stops. Running it
--    twice changes nothing.
do $siesie_id_check$
declare
  patches constant text[] := array[
    -- The review keeps "siesie" as the provider of a Siesie ID check.
    $p$'provider', case when provider_passed then docs->>'provider' else 'manual' end,$p$,
    $p$'provider', case when provider_passed or (has_photos and docs->>'provider'='siesie') then docs->>'provider' else 'manual' end,$p$,
    -- Without a face check (a video call, an NIA slip, or an older submission), the admin says when they called.
    $p$doc_label := coalesce($p$,
    $p$if has_photos and (coalesce(docs->>'docKind',doc_kind)='nia_slip' or coalesce(docs#>>'{liveness,method}','')<>'camera') and length(clean_note) < 10 then raise exception 'Say when you did the WhatsApp video call, in a short note (at least 10 characters).'; end if;
        doc_label := coalesce($p$,
    -- ID photos only come in through siesie_submit_identity.
    $p$if w.verification not in ('rejected','not_submitted') then raise exception 'This submission is already under review.'; end if;$p$,
    $p$raise exception 'Send your ID from the Verify your ID page in the app.';$p$,
    $p$if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then$p$,
    $p$if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then
          raise exception 'Send your ID from the Verify your ID page in the app.';$p$,
    -- Signing up no longer starts a Persona check: the worker sends their ID next.
    $p$'provider','persona',$p$,
    $p$'provider','siesie',$p$,
    $p$'number',coalesce(card_num,docs->>'number','Persona KYC'),$p$,
    $p$'number',coalesce(card_num,nullif(docs->>'number','Persona KYC')),$p$
  ];
  def text;
  hits integer;
begin
  def := pg_get_functiondef('public.siesie_action(text,jsonb)'::regprocedure);
  for i in 1 .. array_length(patches, 1) / 2 loop
    if position(patches[2 * i] in def) > 0 then continue; end if;
    hits := (length(def) - length(replace(def, patches[2 * i - 1], ''))) / length(patches[2 * i - 1]);
    if hits <> 1 then
      raise exception 'siesie_action has changed: expected one "%", found %.', patches[2 * i - 1], hits;
    end if;
    def := replace(def, patches[2 * i - 1], patches[2 * i]);
  end loop;
  execute def;
end $siesie_id_check$;

-- 5. "Sent their ID" means a submission with photos is waiting, not that someone signed up.
create or replace function siesie_private.notice_verification_requested() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.verification = 'pending' and (tg_op = 'INSERT' or old.verification is distinct from 'pending')
    and exists(select 1 from public.siesie_worker_private p where p.id = new.id and p.documents ? 'selfie') then
    perform siesie_private.notify_admins(coalesce((select name from public.siesie_profiles where id = new.id), 'A worker') || ' sent their ID for verification.', null);
  end if;
  return null;
end $$;
revoke all on function siesie_private.notice_verification_requested() from public, anon, authenticated;

-- 6. Deleting through the storage API needs the row to be visible too; siesie_private_read already lets
--    the owner see their own files.
drop policy if exists siesie_private_verification_delete on storage.objects;
create policy siesie_private_verification_delete on storage.objects for delete to authenticated
  using(bucket_id = 'siesie-private' and split_part(name, '/', 1) = auth.uid()::text and split_part(name, '/', 2) = 'verification');


-- 202612240002_push_notifications.sql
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


-- 202612240003_voice_calls.sql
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


commit;
