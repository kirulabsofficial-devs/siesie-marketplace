-- Deletes ID photos straight after an admin decides. Run once in the Supabase SQL editor, after the
-- 202612240001_siesie_id_check.sql migration, deploying the siesie-files Edge Function, and
-- supabase/cron.sql (which creates the shared siesie_cron_secret this reuses).
-- Not a migration: pg_net, pg_cron and Vault are Supabase services, and the URL is this project's.

-- 1. Straight after files are queued, ask siesie-files to delete them. A failure here never blocks the
--    admin's decision; the schedule catches up.
create or replace function siesie_private.kick_files() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform net.http_post(
      url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-files',
      headers := jsonb_build_object('Content-Type','application/json',
        'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000);
  exception when others then null;
  end;
  return null;
end $$;
revoke all on function siesie_private.kick_files() from public, anon, authenticated;
drop trigger if exists siesie_file_deletions_kick on siesie_private.file_deletions;
create trigger siesie_file_deletions_kick after insert on siesie_private.file_deletions
  for each statement execute function siesie_private.kick_files();

-- 2. Every 15 minutes, delete anything still waiting (retries, and anything the kick missed).
select cron.schedule('siesie-files', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/siesie-files',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-siesie-cron',(select decrypted_secret from vault.decrypted_secrets where name='siesie_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
$$);

-- To stop:         select cron.unschedule('siesie-files'); drop trigger siesie_file_deletions_kick on siesie_private.file_deletions;
-- What happened:   select bucket, path, reason, attempts, last_error, created_at, deleted_at from siesie_private.file_deletions order by id desc limit 20;
-- Still waiting:   select count(*) from siesie_private.file_deletions where deleted_at is null;
