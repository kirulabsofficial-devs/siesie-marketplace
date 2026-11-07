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
