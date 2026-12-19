-- Siesie's commission is now 5% of the job price (it was 10%). Run once, after 202612190001.
--
-- Only new quotes use it. Every quote already sent carries the rate the worker saw when they
-- sent it, and is paid at that rate. Admin → Commission and rules can change it again.
alter table public.siesie_settings alter column commission_pct set default 5;
update public.siesie_settings set commission_pct=5 where commission_pct is distinct from 5;
