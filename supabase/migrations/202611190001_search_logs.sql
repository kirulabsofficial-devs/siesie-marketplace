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
