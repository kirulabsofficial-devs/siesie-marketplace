-- Sends queued emails promptly. Run once in the Supabase SQL editor, after the
-- 202611070002_emails.sql migration, deploying the siesie-mail Edge Function, and
-- supabase/cron.sql (which creates the shared siesie_cron_secret this reuses).
-- Not a migration: pg_net, pg_cron and Vault are Supabase services, and the URL is
-- this project's.

-- 1. Straight after any email is queued, ask siesie-mail to send it. A failure here
--    never blocks the booking change that queued the email; the schedule catches up.
create or replace function siesie_private.kick_mail() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform net.http_post(
      url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-mail',
      headers := jsonb_build_object('Content-Type','application/json',
        'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
      body := '{"action":"flush"}'::jsonb,
      timeout_milliseconds := 30000);
  exception when others then null;
  end;
  return null;
end $$;
revoke all on function siesie_private.kick_mail() from public, anon, authenticated;
drop trigger if exists siesie_emails_kick on public.siesie_emails;
create trigger siesie_emails_kick after insert on public.siesie_emails
  for each statement execute function siesie_private.kick_mail();

-- 2. Every 5 minutes, send anything still waiting (retries, and anything the kick missed).
select cron.schedule('siesie-mail', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-mail',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
    body := '{"action":"flush"}'::jsonb,
    timeout_milliseconds := 60000);
$$);

-- To stop sending: select cron.unschedule('siesie-mail'); drop trigger siesie_emails_kick on public.siesie_emails;
-- What happened:   select kind, status, attempts, last_error, created_at from public.siesie_emails order by created_at desc limit 20;
