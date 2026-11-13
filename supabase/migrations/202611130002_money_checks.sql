-- Money rules the database now enforces itself.
--
-- A booking's quote, payment, payout and refund live inside siesie_jobs.data. The SQL
-- functions already calculate them correctly; these constraints make sure nothing else
-- (a future function, a manual edit, two requests arriving together) can store amounts
-- that don't add up, apply one payment to two bookings, or record one transfer twice.
--
-- Kept separate from 202611130001_hardening.sql on purpose: if an existing row breaks
-- one of these rules the whole file is refused and nothing in it is applied. That is a
-- finding to look into, not something to force through. The first file does not depend
-- on this one.

alter table public.siesie_jobs
  add constraint siesie_jobs_quote_amount check (
    not (data ? 'quote') or (data#>>'{quote,amount}')::numeric between 0.01 and 1000000),
  add constraint siesie_jobs_payment_amount check (
    not (data ? 'payment') or (
      (data#>>'{payment,amount}')::numeric > 0
      and (data#>>'{payment,amount}')::numeric = (data#>>'{quote,amount}')::numeric)),
  -- What the worker is sent plus Siesie's commission is exactly the amount being released,
  -- and never more than the customer paid.
  add constraint siesie_jobs_payout_amounts check (
    not (data ? 'payout') or (
      (data#>>'{payout,gross}')::numeric > 0
      and (data#>>'{payout,commission}')::numeric >= 0
      and (data#>>'{payout,net}')::numeric >= 0
      and (data#>>'{payout,gross}')::numeric = (data#>>'{payout,commission}')::numeric + (data#>>'{payout,net}')::numeric
      and (data#>>'{payout,gross}')::numeric <= (data#>>'{payment,amount}')::numeric)),
  add constraint siesie_jobs_refund_amount check (
    not (data ? 'refund') or (
      (data#>>'{refund,amount}')::numeric > 0
      and (data#>>'{refund,amount}')::numeric <= (data#>>'{payment,amount}')::numeric)),
  -- Work only starts, finishes or closes on a booking that has a recorded payment.
  add constraint siesie_jobs_paid_states check (
    status not in ('in_progress','completed','confirmed','disputed','closed') or data ? 'payment');

-- One Paystack payment belongs to one booking. Replaces the plain lookup index.
drop index if exists public.siesie_jobs_payment_reference;
create unique index siesie_jobs_payment_reference on public.siesie_jobs((data#>>'{payment,reference}')) where data ? 'payment';

-- A MoMo or bank transaction ID can settle one manual payout. siesie_payments already
-- checks this; the index makes it hold when two admins record at the same moment.
create unique index siesie_jobs_manual_payout_reference on public.siesie_jobs(lower(data#>>'{payout,reference}')) where data#>>'{payout,manual}'='true';
