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
