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
