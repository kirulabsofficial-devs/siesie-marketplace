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
