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
