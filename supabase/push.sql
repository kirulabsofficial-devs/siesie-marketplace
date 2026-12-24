-- Sends push notifications straight away. Run once in the Supabase SQL editor, after the
-- 202612240002_push_notifications.sql migration, setting the VAPID secrets, deploying the siesie-push
-- Edge Function, and supabase/cron.sql (which creates the shared siesie_cron_secret this reuses).
-- Not a migration: pg_net, pg_cron and Vault are Supabase services, and the URL is this project's.

-- 1. As soon as a notification is queued (a call starting, a missed call, a new request, a test), ask
--    siesie-push to send it. A failure here never blocks the call or booking that queued it.
create or replace function siesie_private.kick_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform net.http_post(
      url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-push',
      headers := jsonb_build_object('Content-Type','application/json',
        'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 20000);
  exception when others then null;
  end;
  return null;
end $$;
revoke all on function siesie_private.kick_push() from public, anon, authenticated;
drop trigger if exists siesie_push_queue_kick on siesie_private.push_queue;
create trigger siesie_push_queue_kick after insert on siesie_private.push_queue
  for each statement execute function siesie_private.kick_push();

-- 1b. The same for a phone call to a worker (202612240003_voice_calls.sql). Run after that migration.
drop trigger if exists siesie_voice_queue_kick on siesie_private.voice_queue;
create trigger siesie_voice_queue_kick after insert on siesie_private.voice_queue
  for each statement execute function siesie_private.kick_push();

-- 2. Every minute, send anything the kick missed. A call that has stopped ringing is never sent late.
select cron.schedule('siesie-push', '* * * * *', $$
  select net.http_post(
    url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-push',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
$$);

-- To stop:         select cron.unschedule('siesie-push'); drop trigger siesie_push_queue_kick on siesie_private.push_queue;
--                  drop trigger siesie_voice_queue_kick on siesie_private.voice_queue;
-- Phone calls:     select id, kind, status, attempts, created_at, campaign_id, error from siesie_private.voice_queue order by id desc limit 20;
-- What was sent:   select id, kind, created_at, taken_at, sent, failed from siesie_private.push_queue order by id desc limit 20;
-- Devices:         select count(*), count(*) filter (where last_ok_at is not null) as delivered_to from siesie_private.push_subscriptions;
