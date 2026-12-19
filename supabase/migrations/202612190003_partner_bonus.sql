-- A one-time bonus for Partner Managers. Run once, after 202612190002.
--
-- When a worker a partner brought has finished enough jobs (GH₵ 1,000 to start with), the partner
-- earns a bonus for that worker, once (GH₵ 20 to start with). It is paid with their share.
--
-- 1. Workers pay nothing for it. The commission and every worker's pay stay as they are: the
--    bonus comes out of what Siesie keeps.
-- 2. Admins set the amounts. The bonus can't be more than Siesie keeps from that much work, so
--    inventing jobs to collect it always costs more than it brings. 0 switches it off.
-- 3. A partner keeps the terms they were approved with until an admin changes them.
-- 4. Like the share, it is earned when a payout is sent, and taken back if that transfer fails
--    before the bonus was paid and the worker drops below the amount again.

alter table public.siesie_partner_settings
  add column bonus_amount numeric(8,2) not null default 20 check (bonus_amount between 0 and 500),
  add column bonus_after numeric(10,2) not null default 1000 check (bonus_after between 1 and 100000);
alter table public.siesie_partners
  add column bonus_amount numeric(8,2) not null default 20 check (bonus_amount between 0 and 500),
  add column bonus_after numeric(10,2) not null default 1000 check (bonus_after between 1 and 100000);

-- What the customer paid for the job, so a worker's finished total can be added up.
alter table public.siesie_partner_earnings add column gross numeric(12,2) not null default 0;
update public.siesie_partner_earnings e set gross=coalesce((j.data#>>'{payout,gross}')::numeric,0) from public.siesie_jobs j where j.id=e.job_id;
create index on public.siesie_partner_earnings(worker_id);

create table public.siesie_partner_bonuses (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.siesie_partners(id),
  -- One bonus for each worker, ever.
  worker_id uuid unique references public.siesie_workers(id) on delete set null,
  amount numeric(8,2) not null check (amount > 0),
  -- The finished total that earned it.
  after numeric(10,2) not null,
  payment_id uuid references public.siesie_partner_payments(id),
  created_at timestamptz not null default now()
);
create index on public.siesie_partner_bonuses(partner_id,created_at desc);
alter table public.siesie_partner_bonuses enable row level security;
revoke all on public.siesie_partner_bonuses from public,anon,authenticated;

alter table public.siesie_partner_payments add column bonuses integer not null default 0 check (bonuses >= 0);
alter table public.siesie_partner_payments drop constraint siesie_partner_payments_jobs_check;
alter table public.siesie_partner_payments add constraint siesie_partner_payments_jobs_check check (jobs >= 0 and jobs+bonuses > 0);

-- The bonus has to fit inside what Siesie keeps: its commission on that much work, less the
-- partner's share of it.
create function siesie_private.check_partner_bonus(share numeric, bonus numeric, after numeric) returns void language plpgsql stable security definer set search_path = '' as $$
declare fee numeric; keeps numeric;
begin
  if bonus is null or bonus < 0 or bonus > 500 then raise exception 'Set a bonus between GH₵ 0 and GH₵ 500.'; end if;
  if after is null or after < 1 or after > 100000 then raise exception 'Set the finished jobs a worker needs, between GH₵ 1 and GH₵ 100,000.'; end if;
  if bonus = 0 then return; end if;
  fee := round(after*coalesce((select commission_pct from public.siesie_settings limit 1),5)/100,2);
  keeps := fee-round(fee*share/100,2);
  if bonus > keeps then
    raise exception 'Siesie keeps % from % of jobs, so a % bonus is too high. Lower the bonus, or ask for more finished jobs.',
      siesie_private.cedis(keeps),siesie_private.cedis(after),siesie_private.cedis(bonus);
  end if;
end $$;

-- As in 202612190001, and the worker's finished total decides the bonus.
create or replace function siesie_private.partner_earning() returns trigger language plpgsql security definer set search_path = '' as $$
declare pm public.siesie_partners; st text := new.data#>>'{payout,status}'; was text; fee numeric; share numeric; finished numeric;
begin
  if tg_op='UPDATE' then was := old.data#>>'{payout,status}'; end if;
  if st is not distinct from was then return null; end if;
  if st='sent' then
    select p.* into pm from public.siesie_workers w join public.siesie_partners p on p.id=w.partner_id where w.id=new.worker_id and p.status='active';
    if pm.id is null then return null; end if;
    fee := round(coalesce((new.data#>>'{payout,commission}')::numeric,0),2);
    share := round(fee*pm.share_pct/100,2);
    if share <= 0 then return null; end if;
    -- Two payouts to one worker at the same moment: the second waits, then counts the first.
    perform pg_advisory_xact_lock(hashtext('siesie:pbonus:'||new.worker_id::text));
    insert into public.siesie_partner_earnings(job_id,partner_id,worker_id,commission,share_pct,amount,gross)
      values(new.id,pm.id,new.worker_id,fee,pm.share_pct,share,round(coalesce((new.data#>>'{payout,gross}')::numeric,0),2)) on conflict(job_id) do nothing;
    if pm.bonus_amount <= 0 then return null; end if;
    select coalesce(sum(gross),0) into finished from public.siesie_partner_earnings where partner_id=pm.id and worker_id=new.worker_id;
    if finished < pm.bonus_after then return null; end if;
    insert into public.siesie_partner_bonuses(partner_id,worker_id,amount,after) values(pm.id,new.worker_id,pm.bonus_amount,pm.bonus_after) on conflict(worker_id) do nothing;
    if found and pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'You earned a '||siesie_private.cedis(pm.bonus_amount)||' bonus: '
        ||coalesce((select nullif(split_part(p.name,' ',1),'') from public.siesie_profiles p where p.id=new.worker_id),'a worker you brought')||' has finished '||siesie_private.cedis(pm.bonus_after)||' of jobs.');
    end if;
  elsif was='sent' then
    if new.worker_id is not null then perform pg_advisory_xact_lock(hashtext('siesie:pbonus:'||new.worker_id::text)); end if;
    delete from public.siesie_partner_earnings where job_id=new.id and payment_id is null;
    delete from public.siesie_partner_bonuses b where b.worker_id=new.worker_id and b.payment_id is null
      and b.after > (select coalesce(sum(e.gross),0) from public.siesie_partner_earnings e where e.partner_id=b.partner_id and e.worker_id=b.worker_id);
  end if;
  return null;
end $$;

create or replace function public.siesie_partner_programme() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open',s.applications_open,'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,
    'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5))
  from public.siesie_partner_settings s;
$$;

-- As in 202612190001, with each worker's finished total and bonus.
create or replace function siesie_private.partner_view(pm public.siesie_partners) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code',pm.code,'name',pm.name,'businessName',pm.business_name,'city',pm.city,'area',pm.area,
    'status',pm.status,'sharePct',pm.share_pct,'bonusAmount',pm.bonus_amount,'bonusAfter',pm.bonus_after,'joinedAt',pm.created_at,
    'payout',case when pm.payout ? 'number' then pm.payout end,
    'due',coalesce((select sum(amount) from public.siesie_partner_earnings where partner_id=pm.id and payment_id is null),0)
      +coalesce((select sum(amount) from public.siesie_partner_bonuses where partner_id=pm.id and payment_id is null),0),
    'paid',coalesce((select sum(amount) from public.siesie_partner_payments where partner_id=pm.id),0),
    'waitlisted',(select count(*) from public.siesie_waitlist w where w.partner_id=pm.id and not exists(select 1 from public.siesie_profiles p where p.email=w.email or siesie_private.norm_phone(p.phone)=w.phone)),
    -- Enough to help each worker along: no phone numbers, IDs, customers or job details.
    'workers',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',p.name,'joinedAt',coalesce(w.partner_linked_at,p.created_at),'verification',w.verification,
        'services',coalesce(w.data->'services','[]'::jsonb),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),
        'finished',coalesce((select sum(gross) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),0),
        'bonus',coalesce((select b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.worker_id=w.id),0),
        'earned',coalesce((select sum(amount) from public.siesie_partner_earnings e where e.partner_id=pm.id and e.worker_id=w.id),0)
          +coalesce((select b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.worker_id=w.id),0)) order by coalesce(w.partner_linked_at,p.created_at) desc)
      from public.siesie_workers w join public.siesie_profiles p on p.id=w.id where w.partner_id=pm.id),'[]'::jsonb),
    'earnings',coalesce((select jsonb_agg(jsonb_build_object('worker',coalesce(p.name,'A worker'),'commission',e.commission,'sharePct',e.share_pct,'amount',e.amount,'at',e.created_at,'paidAt',y.paid_at) order by e.created_at desc)
      from (select * from public.siesie_partner_earnings where partner_id=pm.id order by created_at desc limit 100) e
      left join public.siesie_profiles p on p.id=e.worker_id left join public.siesie_partner_payments y on y.id=e.payment_id),'[]'::jsonb),
    'bonuses',coalesce((select jsonb_agg(jsonb_build_object('worker',coalesce(p.name,'A worker'),'amount',b.amount,'after',b.after,'at',b.created_at,'paidAt',y.paid_at) order by b.created_at desc)
      from (select * from public.siesie_partner_bonuses where partner_id=pm.id order by created_at desc limit 100) b
      left join public.siesie_profiles p on p.id=b.worker_id left join public.siesie_partner_payments y on y.id=b.payment_id),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('amount',amount,'jobs',jobs,'bonuses',bonuses,'destination',destination,'reference',reference,'at',paid_at) order by paid_at desc)
      from public.siesie_partner_payments where partner_id=pm.id),'[]'::jsonb));
$$;

-- As in 202612190001, with the bonus in the settings, each partner's terms, what is due and payments.
create or replace function public.siesie_partner_admin(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; s public.siesie_partner_settings; app public.siesie_partner_applications; pm public.siesie_partners;
  pct numeric; new_code text; existing boolean := false; owed numeric; ids text[]; bonus numeric; after numeric; bonus_owed numeric; bonus_ids uuid[]; ref text; dest text; pay_id uuid; why text;
begin
  select * into actor from public.siesie_profiles where id=auth.uid();
  if actor.id is null or actor.role <> 'admin' then raise exception 'Admin access required.' using errcode='42501'; end if;
  select * into s from public.siesie_partner_settings;
  if action='overview' then
    return jsonb_build_object(
      'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'open',s.applications_open,
      'commissionPct',coalesce((select commission_pct from public.siesie_settings limit 1),5),
      'applications',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',a.id,'name',a.name,'email',a.email,'phone',a.phone,'businessName',a.business_name,'registrationNo',a.registration_no,
        'city',a.city,'area',a.area,'workersKnown',a.workers_known,'note',a.note,'status',a.status,'decisionNote',a.decision_note,'createdAt',a.created_at,'decidedAt',a.decided_at)) order by a.created_at desc)
        from (select * from public.siesie_partner_applications x order by (x.status='new') desc,x.created_at desc limit 500) a),'[]'::jsonb),
      'partners',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'email',p.email,'phone',p.phone,'businessName',p.business_name,'city',p.city,'area',p.area,
        'status',p.status,'sharePct',p.share_pct,'bonusAmount',p.bonus_amount,'bonusAfter',p.bonus_after,'joinedAt',p.created_at,'signedIn',p.user_id is not null,
        'destination',siesie_private.partner_destination(p.payout),
        'workers',(select count(*) from public.siesie_workers w where w.partner_id=p.id),
        'verified',(select count(*) from public.siesie_workers w where w.partner_id=p.id and w.verification='verified'),
        'jobs',(select count(*) from public.siesie_partner_earnings e where e.partner_id=p.id),
        'due',coalesce((select sum(e.amount) from public.siesie_partner_earnings e where e.partner_id=p.id and e.payment_id is null),0)
          +coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'bonusDue',coalesce((select sum(b.amount) from public.siesie_partner_bonuses b where b.partner_id=p.id and b.payment_id is null),0),
        'paid',coalesce((select sum(y.amount) from public.siesie_partner_payments y where y.partner_id=p.id),0)) order by p.created_at desc)
        from public.siesie_partners p),'[]'::jsonb));

  elsif action='settings' then
    pct := round((input->>'sharePct')::numeric,2);
    if pct is null or pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),s.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),s.bonus_after);
    if (pct,bonus,after) is distinct from (s.share_pct,s.bonus_amount,s.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partner_settings set share_pct=pct,bonus_amount=bonus,bonus_after=after,applications_open=coalesce((input->>'open')::boolean,applications_open),updated_at=now(),updated_by=actor.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_settings',jsonb_build_object('sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'open',coalesce((input->>'open')::boolean,s.applications_open)));
    return 'null';

  elsif action in ('approve','decline') then
    select * into app from public.siesie_partner_applications where id=(input->>'applicationId')::uuid for update;
    if app.id is null then raise exception 'That application no longer exists.'; end if;
    if app.status <> 'new' then raise exception 'This application has already been answered.'; end if;
    if action='decline' then
      why := left(trim(coalesce(input->>'reason','')),300);
      if length(why) < 10 then raise exception 'Give a short reason. It is sent to the applicant.'; end if;
      update public.siesie_partner_applications set status='declined',decision_note=why,decided_by=actor.id,decided_at=now() where id=app.id;
      perform siesie_private.queue_email_to(app.email,'partner_declined',jsonb_build_object('name',app.name,'businessName',app.business_name,'reason',why),'partner_declined:'||app.id,null);
      insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_decline',jsonb_build_object('business',app.business_name,'email',app.email));
      return 'null';
    end if;
    if exists(select 1 from public.siesie_partners where email=app.email) then raise exception 'That email already belongs to a Partner Manager.'; end if;
    loop
      new_code := 'PM-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
      exit when not exists(select 1 from public.siesie_partners where code=new_code);
    end loop;
    update public.siesie_partner_applications set status='approved',decided_by=actor.id,decided_at=now() where id=app.id;
    insert into public.siesie_partners(application_id,code,name,email,phone,business_name,city,area,share_pct,bonus_amount,bonus_after)
      values(app.id,new_code,app.name,app.email,app.phone,app.business_name,app.city,app.area,s.share_pct,s.bonus_amount,s.bonus_after) returning * into pm;
    -- Lets this email create an account, or use the one it has, while Siesie is in waitlist mode.
    insert into public.siesie_team_invites(email,invited_by) values(app.email,actor.id) on conflict(email) do nothing;
    update public.siesie_profiles p set early_access=true from auth.users u where u.id=p.id and lower(to_jsonb(u)->>'email')=app.email;
    existing := found;
    if existing then update public.siesie_team_invites set used_at=coalesce(used_at,now()) where email=app.email; end if;
    perform siesie_private.queue_email_to(app.email,'partner_approved',
      jsonb_build_object('name',app.name,'email',app.email,'businessName',app.business_name,'area',app.area,'code',new_code,'sharePct',s.share_pct,'bonusAmount',s.bonus_amount,'bonusAfter',s.bonus_after,'alreadyHasAccount',existing),
      'partner_approved:'||pm.id,app.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_approve',jsonb_build_object('business',app.business_name,'email',app.email,'code',new_code,'sharePct',s.share_pct));
    return jsonb_build_object('partnerId',pm.id,'code',new_code);

  elsif action='update' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    pct := coalesce(round((input->>'sharePct')::numeric,2),pm.share_pct);
    if pct <= 0 or pct > 50 then raise exception 'Set a share above 0%% and up to 50%% of Siesie''s commission.'; end if;
    if coalesce(input->>'status',pm.status) not in ('active','paused') then raise exception 'Choose active or paused.'; end if;
    bonus := coalesce(round((input->>'bonusAmount')::numeric,2),pm.bonus_amount);
    after := coalesce(round((input->>'bonusAfter')::numeric,2),pm.bonus_after);
    -- Only new terms are checked, so a partner can always be paused.
    if (pct,bonus,after) is distinct from (pm.share_pct,pm.bonus_amount,pm.bonus_after) then perform siesie_private.check_partner_bonus(pct,bonus,after); end if;
    update public.siesie_partners set share_pct=pct,bonus_amount=bonus,bonus_after=after,status=coalesce(input->>'status',status) where id=pm.id;
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_update',jsonb_build_object('business',pm.business_name,'code',pm.code,'sharePct',pct,'bonusAmount',bonus,'bonusAfter',after,'status',coalesce(input->>'status',pm.status)));
    return 'null';

  elsif action='pay' then
    select * into pm from public.siesie_partners where id=(input->>'partnerId')::uuid for update;
    if pm.id is null then raise exception 'That partner no longer exists.'; end if;
    dest := siesie_private.partner_destination(pm.payout);
    if dest is null then raise exception '% has not added their mobile money details yet.',pm.business_name; end if;
    select sum(due.amount),array_agg(due.job_id) into owed,ids
      from (select e.job_id,e.amount from public.siesie_partner_earnings e where e.partner_id=pm.id and e.payment_id is null for update) due;
    select sum(due.amount),array_agg(due.id) into bonus_owed,bonus_ids
      from (select b.id,b.amount from public.siesie_partner_bonuses b where b.partner_id=pm.id and b.payment_id is null for update) due;
    owed := coalesce(owed,0)+coalesce(bonus_owed,0);
    if owed <= 0 then raise exception 'Nothing is due to this partner.'; end if;
    -- The admin sent the figure on their screen: if more has been earned since, they look again first.
    if round((input->>'amount')::numeric,2) is distinct from owed then raise exception 'The amount due is now %. Check it before you record a payment.',siesie_private.cedis(owed); end if;
    ref := trim(coalesce(input->>'reference',''));
    if length(ref) not between 4 and 100 then raise exception 'Enter the transaction ID of the payment you sent.'; end if;
    if exists(select 1 from public.siesie_partner_payments where lower(reference)=lower(ref)) then raise exception 'That transaction ID is already recorded for another payment.'; end if;
    insert into public.siesie_partner_payments(partner_id,amount,jobs,bonuses,destination,reference,paid_by) values(pm.id,owed,coalesce(cardinality(ids),0),coalesce(cardinality(bonus_ids),0),dest,ref,actor.id) returning id into pay_id;
    update public.siesie_partner_earnings set payment_id=pay_id where job_id=any(ids);
    update public.siesie_partner_bonuses set payment_id=pay_id where id=any(bonus_ids);
    if pm.user_id is not null then
      insert into public.siesie_notices(user_id,text) values(pm.user_id,'Your Partner Manager share of '||siesie_private.cedis(owed)||' was sent to '||dest||'.');
    end if;
    perform siesie_private.queue_email_to(pm.email,'partner_paid',jsonb_build_object('name',pm.name,'amount',owed,'jobs',coalesce(cardinality(ids),0),'bonuses',coalesce(cardinality(bonus_ids),0),'destination',dest,'reference',ref),'partner_paid:'||pay_id,pm.phone);
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_pay',jsonb_build_object('business',pm.business_name,'code',pm.code,'amount',owed,'reference',ref));
    return jsonb_build_object('amount',owed);
  end if;
  raise exception 'Unknown request.';
end $$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
