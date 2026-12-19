-- A business certificate is no longer needed to apply as a Partner Manager. Someone without one is verified
-- on WhatsApp instead: an admin has to say they have done it before the application can be approved, and the
-- answer is kept with the application and in the admin log. Forward only. Run once, after 202612190004.

alter table public.siesie_partner_applications alter column registration_no drop not null;

-- As in 202612190001, with "registered": false for an applicant who has no certificate.
create or replace function public.siesie_apply_partner(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  ip text := coalesce(
    nullif(trim(coalesce(headers->>'cf-connecting-ip','')),''),
    nullif(trim(coalesce(headers->>'x-real-ip','')),''),
    nullif(trim(regexp_replace(coalesce(headers->>'x-forwarded-for',''), '^.*,', '')),''),
    'unknown'
  );
  e text := lower(trim(coalesce(input->>'email','')));
  p text := regexp_replace(coalesce(input->>'phone',''),'\D','','g');
  person text := regexp_replace(regexp_replace(trim(coalesce(input->>'name','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  business text := regexp_replace(regexp_replace(trim(coalesce(input->>'businessName','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  place text := regexp_replace(regexp_replace(trim(coalesce(input->>'area','')),'[[:cntrl:]<>]','','g'),'\s+',' ','g');
  reg text := regexp_replace(upper(coalesce(input->>'registrationNo','')),'[^A-Z0-9/-]','','g');
  -- Only a clear "no" means there is no certificate: a page opened before this change doesn't send the answer.
  certified boolean := input->'registered' is distinct from 'false'::jsonb;
begin
  if octet_length(coalesce(input,'{}')::text) > 4000 then raise exception 'Request is too large.'; end if;
  if exists(select 1 from public.siesie_partner_applications where client_id=input->>'clientId') then return jsonb_build_object('status','received'); end if;
  if not (select applications_open from public.siesie_partner_settings) then raise exception 'Partner Manager applications are closed at the moment.'; end if;
  if p ~ '^233[2-9][0-9]{8}$' then p := '0'||substr(p,4); end if;
  if length(person) not between 2 and 100 then raise exception 'Add your full name.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(e) > 200 then raise exception 'Enter a valid email address.'; end if;
  if p !~ '^0[2-9][0-9]{8}$' then raise exception 'Enter a Ghana phone number, like 024 123 4567.'; end if;
  if length(business) not between 2 and 120 then raise exception 'Add the name of your business.'; end if;
  if not certified then reg := null;
  elsif length(reg) not between 6 and 30 or reg !~ '[0-9]' then raise exception 'Enter your business TIN or registration number.'; end if;
  if coalesce(input->>'city','') not in ('Accra','Tema','Kumasi','Elsewhere') then raise exception 'Choose where your business is.'; end if;
  if length(place) not between 2 and 100 then raise exception 'Add the area or district you would cover.'; end if;
  if input->'hasOffice' is distinct from 'true'::jsonb then raise exception 'Partner Managers need an office or shop in the area they cover.'; end if;
  if input->'hasSmartphone' is distinct from 'true'::jsonb then raise exception 'Partner Managers need a smartphone with internet.'; end if;
  if input->'freeForWorkers' is distinct from 'true'::jsonb then raise exception 'Joining Siesie is free for workers. Agree never to charge them.'; end if;
  if exists(select 1 from public.siesie_partner_applications where status<>'declined' and (email=e or phone=p)) then return jsonb_build_object('status','already'); end if;
  if (select count(*) from public.siesie_partner_applications where created_at > now() - interval '1 minute') >= 20 then
    raise exception 'One moment, then try again.';
  end if;
  if not public.siesie_throttle('partner:'||left(ip,100),5) then raise exception 'One moment, then try again.'; end if;
  insert into public.siesie_partner_applications(name,email,phone,business_name,registration_no,city,area,workers_known,note,client_id)
    values(person,e,p,business,reg,input->>'city',place,
      case when coalesce(input->>'workersKnown','') ~ '^[0-9]{1,4}$' then least((input->>'workersKnown')::integer,5000) end,
      nullif(left(trim(coalesce(input->>'note','')),500),''),
      nullif(left(coalesce(input->>'clientId',''),100),''));
  perform siesie_private.notify_admins('Partner application from '||person||' ('||business||', '||place||').'||case when certified then '' else ' No business certificate: verify them on WhatsApp.' end,null);
  return jsonb_build_object('status','received');
exception when unique_violation then
  return jsonb_build_object('status','already');
end $$;

-- As in 202612190003, with the WhatsApp check before an applicant without a certificate is approved.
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
    if app.registration_no is null and input->'verifiedOnWhatsApp' is distinct from 'true'::jsonb then
      raise exception 'This applicant has no business certificate. Verify them on WhatsApp, then approve.';
    end if;
    if exists(select 1 from public.siesie_partners where email=app.email) then raise exception 'That email already belongs to a Partner Manager.'; end if;
    loop
      new_code := 'PM-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
      exit when not exists(select 1 from public.siesie_partners where code=new_code);
    end loop;
    update public.siesie_partner_applications set status='approved',decision_note=case when app.registration_no is null then 'No business certificate. Verified on WhatsApp.' end,decided_by=actor.id,decided_at=now() where id=app.id;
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
    insert into public.siesie_admin_audit(actor_id,action,details) values(actor.id,'partner_approve',jsonb_build_object('business',app.business_name,'email',app.email,'code',new_code,'sharePct',s.share_pct,'verifiedOn',case when app.registration_no is null then 'whatsapp' else 'certificate' end));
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
