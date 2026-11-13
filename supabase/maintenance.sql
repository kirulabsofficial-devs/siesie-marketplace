-- Daily housekeeping. Run once in the Supabase SQL editor, after the
-- 202611130001_hardening.sql migration and supabase/cron.sql (which enables pg_cron).
-- Not a migration: pg_cron is a Supabase service.
--
-- Every night this finishes calls nobody came back to and removes:
--   * connection details of finished calls, and call records older than 90 days;
--   * notices that were read more than 90 days ago, or are over a year old;
--   * the delivery log of emails sent more than 180 days ago.
-- Bookings, payments, payouts, refunds, messages and accounts are never touched.
--
-- Check the periods against your privacy notice before scheduling. To use others:
--   select public.siesie_maintenance('{"noticeDays":120,"callDays":60,"emailDays":365}');

-- See what a run would be working with first (optional, changes nothing):
--   select (select count(*) from public.siesie_notices) as notices,
--          (select count(*) from public.siesie_calls) as calls,
--          (select count(*) from public.siesie_emails) as emails;

select cron.schedule('siesie-maintenance', '23 3 * * *', $$ select public.siesie_maintenance(); $$);

-- To stop it:   select cron.unschedule('siesie-maintenance');
-- Recent runs:  select status, return_message, start_time from cron.job_run_details
--               where jobid = (select jobid from cron.job where jobname = 'siesie-maintenance')
--               order by start_time desc limit 10;
