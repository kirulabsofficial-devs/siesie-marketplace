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
