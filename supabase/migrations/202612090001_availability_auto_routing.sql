-- Pro availability and automatic request routing.
--
-- 1. Working hours: availability.hours = {"start":"HH:MM","end":"HH:MM"} (Accra time), validated
--    in check_worker. No hours means any time on a working day.
-- 2. "Available now" = verified, the pro's own switch (availability.online) not off, today is a
--    working day and the time is inside their hours.
-- 3. replyStats on every pro: median minutes from a request reaching them to their first reply,
--    over the last 90 days. The app shows a fast-reply note at 30 minutes or less over 3+ requests.
-- 4. A request can only move to a pro who covers the service and area and hasn't had it before.
--    Every move records the previous pro in triedWorkerIds and stamps assignedAt.
-- 5. siesie_private.siesie_route_unanswered(): requests with autoBackupMatch that the pro hasn't
--    answered in 30 minutes go to the best available pro, at most twice. Scheduled by the
--    siesie-request-routing job in supabase/cron.sql.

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
  if (d->'availability') ? 'hours' and (
      jsonb_typeof(d#>'{availability,hours}') is distinct from 'object'
      or coalesce(d#>>'{availability,hours,start}','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(d#>>'{availability,hours,end}','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or (d#>>'{availability,hours,start}') >= (d#>>'{availability,hours,end}')
    ) then raise exception 'Set working hours with the finish time after the start time.'; end if;
end $$;

-- Accra is UTC+0 all year (no daylight saving), so UTC day and time are Accra's.
create or replace function siesie_private.worker_available_now(w public.siesie_workers, at timestamptz default now()) returns boolean language sql stable set search_path = '' as $$
  select coalesce(w.verification='verified', false)
    and coalesce(w.data#>>'{availability,online}','true')<>'false'
    and exists(select 1 from jsonb_array_elements_text(case when jsonb_typeof(w.data#>'{availability,days}')='array' then w.data#>'{availability,days}' else '[]'::jsonb end) day
      where day=extract(dow from at at time zone 'UTC')::int::text)
    and (jsonb_typeof(w.data#>'{availability,hours}') is distinct from 'object'
      or (to_char(at at time zone 'UTC','HH24:MI') >= (w.data#>>'{availability,hours,start}')
        and to_char(at at time zone 'UTC','HH24:MI') < (w.data#>>'{availability,hours,end}')));
$$;

-- Whether a pro offers the job's service and covers its area (listed area, or within their radius of the pin).
create or replace function siesie_private.worker_covers(w public.siesie_workers, job jsonb) returns boolean language sql stable set search_path = '' as $$
  select coalesce(w.id is not null and w.verification='verified' and (w.data->'services' ? (job->>'service')) is true and (
    (w.data->'areas' ? (job->>'area')) is true or (
      jsonb_typeof(job->'location') is not distinct from 'object' and jsonb_typeof(w.data->'serviceCenter') is not distinct from 'object'
      and siesie_private.haversine_km((w.data#>>'{serviceCenter,lat}')::numeric,(w.data#>>'{serviceCenter,lng}')::numeric,(job#>>'{location,lat}')::numeric,(job#>>'{location,lng}')::numeric) <= coalesce((w.data->>'serviceRadiusKm')::numeric, 15)
    )
  ), false);
$$;

-- Median minutes to first reply (accept or decline) over the last 90 days, or null with no replies.
create or replace function siesie_private.worker_reply_stats(wid uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select case when count(*)>0 then jsonb_build_object('medianMins',round(percentile_cont(0.5) within group (order by mins))::int,'count',count(*)) end
  from (
    select greatest(extract(epoch from (r.at - s.since))/60, 0) as mins
    from public.siesie_jobs j
    cross join lateral (select coalesce((j.data->>'assignedAt')::timestamptz, j.created_at) as since) s
    cross join lateral (
      select min((e->>'at')::timestamptz) as at
      from jsonb_array_elements(case when jsonb_typeof(j.data->'events')='array' then j.data->'events' else '[]'::jsonb end) e
      where e->>'by'='worker' and (e->>'at')::timestamptz >= s.since
    ) r
    where j.worker_id=wid and s.since > now() - interval '90 days' and r.at is not null
  ) x;
$$;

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
  || case when reply.stats is not null then jsonb_build_object('replyStats',reply.stats) else '{}'::jsonb end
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
  cross join lateral (select siesie_private.worker_reply_stats(w.id) as stats) reply
  where p.id=w.id;
$$;

-- Every move of a waiting request: only to a pro who covers it and hasn't had it, and remember who had it.
create or replace function siesie_private.job_handoff() returns trigger language plpgsql set search_path = '' as $$
declare w public.siesie_workers;
begin
  if new.worker_id is not distinct from old.worker_id or old.status<>'requested' then return new; end if;
  select * into w from public.siesie_workers where id=new.worker_id;
  if (coalesce(old.data->'triedWorkerIds','[]'::jsonb) ? new.worker_id::text) or not siesie_private.worker_covers(w, new.data) then
    raise exception 'Choose a backup professional who covers this area and hasn''t had this request.';
  end if;
  new.data := jsonb_set(
    jsonb_set(new.data,'{triedWorkerIds}',coalesce(new.data->'triedWorkerIds','[]'::jsonb)||to_jsonb(old.worker_id::text)),
    '{assignedAt}',to_jsonb(now()));
  return new;
end $$;

drop trigger if exists siesie_jobs_handoff on public.siesie_jobs;
create trigger siesie_jobs_handoff before update of worker_id on public.siesie_jobs
  for each row execute function siesie_private.job_handoff();

-- Run by pg_cron every 5 minutes. Returns how many requests moved.
create or replace function siesie_private.siesie_route_unanswered() returns integer language plpgsql security definer set search_path = '' as $$
declare
  j public.siesie_jobs;
  nxt public.siesie_workers;
  waited text;
  nxt_name text;
  title text;
  moved integer := 0;
begin
  for j in
    select * from public.siesie_jobs
    where status='requested' and data->>'autoBackupMatch'='true'
      and coalesce(data->>'routingDone','false')<>'true'
      and coalesce((data->>'autoRoutes')::int,0) < 2
      and coalesce((data->>'assignedAt')::timestamptz, created_at) <= now() - interval '30 minutes'
    order by created_at
    for update skip locked
  loop
    title := coalesce(j.data->>'title', j.id);
    waited := coalesce((select nullif(split_part(name,' ',1),'') from public.siesie_profiles where id=j.worker_id), 'Your pro');
    select w.* into nxt
    from public.siesie_workers w
    cross join lateral (select siesie_private.worker_reply_stats(w.id) as rs) reply
    cross join lateral (
      select avg((x.data#>>'{customerReview,rating}')::numeric) as rating, count(*) filter (where x.status in ('confirmed','closed')) as done
      from public.siesie_jobs x where x.worker_id=w.id and x.status in ('confirmed','closed')
    ) stats
    where w.id<>j.worker_id
      and not (coalesce(j.data->'triedWorkerIds','[]'::jsonb) ? w.id::text)
      and siesie_private.worker_covers(w, j.data)
      and siesie_private.worker_available_now(w)
    order by coalesce((reply.rs->>'medianMins')::numeric, 1e9), stats.rating desc nulls last, stats.done desc, w.id
    limit 1;

    if nxt.id is null then
      update public.siesie_jobs set data=jsonb_set(data||'{"routingDone":true}'::jsonb,'{events}',
          coalesce(data->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',now(),'by','system','text','No other available pro to pass the request to. Still waiting on '||waited)))
        where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values(j.customer_id,
        waited||' hasn''t replied to “'||title||'” yet and no other pro is available right now. We''ll keep it with '||waited||'.', j.id);
    else
      nxt_name := coalesce((select nullif(split_part(name,' ',1),'') from public.siesie_profiles where id=nxt.id), 'another pro');
      update public.siesie_jobs set worker_id=nxt.id,
        data=jsonb_set(jsonb_set(data,'{autoRoutes}',to_jsonb(coalesce((data->>'autoRoutes')::int,0)+1)),'{events}',
          coalesce(data->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',now(),'by','system','text','No reply from '||waited||' in 30 mins. Sent to '||nxt_name)))
        where id=j.id;
      insert into public.siesie_notices(user_id,text,job_id) values
        (nxt.id,'New booking request: “'||title||'”. The first pro didn''t reply in time, so it''s yours to quote.',j.id),
        (j.customer_id,waited||' didn''t reply within 30 mins, so we sent “'||title||'” to '||nxt_name||'.',j.id),
        (j.worker_id,'“'||title||'” went to another pro after 30 mins without a reply.',j.id);
      moved := moved + 1;
    end if;
  end loop;
  return moved;
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
