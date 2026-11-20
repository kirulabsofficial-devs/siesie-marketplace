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
