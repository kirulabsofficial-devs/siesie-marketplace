-- Customer reviews on a pro's public profile.
--
-- A pro's rating and review count (siesie_private.worker_view) count every review, but the
-- snapshot only carried the jobs the viewer took part in, so a visitor saw "4.8 · 12 reviews"
-- above "No reviews yet". The snapshot now also carries the newest 20 reviews of each verified
-- pro: the same reviews the count counts, and only what the profile shows. That is the stars,
-- the words, the date, the service and the reviewer's first name: no surname, customer id, job
-- id, address, area or job title. Customers are told when they review that it shows on the
-- pro's profile.
--
-- Everything else in the snapshot is unchanged from 202611200001.
create or replace function siesie_private.siesie_full_snapshot() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version',3,
    'session',(select jsonb_build_object('userId',id,'role',role) from public.siesie_profiles where id=auth.uid()),
    'customers',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.id,'name',p.name,'phone',case when p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid() and j.status in ('in_progress','completed','confirmed','disputed','closed')) then p.phone else '' end,'area',p.area,'joinedAt',p.created_at,'location',case when p.id=auth.uid() or siesie_private.is_admin() then p.location else null end,'avatar',case when siesie_private.can_see_avatar(p.id::text) then p.avatar else null end,
      'completedBookings',(select count(*) from public.siesie_jobs j where j.customer_id=p.id and j.status in ('confirmed','closed'))))) from public.siesie_profiles p where p.role='customer' and (p.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.customer_id=p.id and j.worker_id=auth.uid()) or exists(select 1 from public.siesie_conversations c where c.customer_id=p.id and c.worker_id=auth.uid()))),'[]'),
    'workers',coalesce((select jsonb_agg(siesie_private.worker_view(w)) from public.siesie_workers w where w.verification='verified' or w.id=auth.uid() or siesie_private.is_admin() or exists(select 1 from public.siesie_jobs j where j.worker_id=w.id and j.customer_id=auth.uid())),'[]'),
    'admins',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'phone',phone)) from public.siesie_profiles where role='admin' and id=auth.uid()),'[]'),
    'jobs',coalesce((select jsonb_agg(siesie_private.job_view(j) order by j.created_at desc) from public.siesie_jobs j where auth.uid() in (j.customer_id,j.worker_id) or siesie_private.is_admin()),'[]'),
    'notices',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',n.id,'to',n.user_id,'text',n.text,'jobId',n.job_id,'conversationId',n.conversation_id,'link',n.link,'at',n.created_at,'read',n.read)) order by n.created_at desc)
      from (select * from public.siesie_notices where user_id=auth.uid() order by created_at desc limit 100) n),'[]'),
    'settings',(select jsonb_build_object('commissionPct',commission_pct,'confirmWindowHours',confirm_window_hours,'payoutMode',payout_mode) from public.siesie_settings where id),
    'feedback',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',f.id,'jobId',f.job_id,'customerId',f.customer_id,'workerId',f.worker_id,'status',f.status,'step',f.step,'rating',f.rating,'answers',f.answers,'sentiment',f.sentiment,'createdAt',f.created_at,'updatedAt',f.updated_at)) order by f.created_at desc)
      from public.siesie_feedback f where f.customer_id=auth.uid() or siesie_private.is_admin()),'[]'),
    'supportCases',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s.id,'reference',s.reference,'customerId',s.customer_id,'workerId',s.worker_id,'jobId',s.job_id,'feedbackId',s.feedback_id,'category',s.category,'summary',s.summary,'urgency',s.urgency,'status',s.status,'resolution',s.resolution,'resolvedAt',s.resolved_at,'createdAt',s.created_at)) order by s.created_at desc)
      from public.siesie_support_cases s where s.customer_id=auth.uid() or siesie_private.is_admin()),'[]'),
    'savedPros',coalesce((select jsonb_agg(jsonb_build_object('workerId',s.worker_id,'createdAt',s.created_at) order by s.created_at desc)
      from public.siesie_saved_pros s where s.customer_id=auth.uid()),'[]'),
    'todos',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',t.id,'title',t.title,'service',t.service,'status',t.status,'createdAt',t.created_at,'doneAt',t.done_at)) order by t.created_at desc)
      from public.siesie_home_todos t where t.customer_id=auth.uid()),'[]'),
    'reminders',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',r.id,'service',r.service,'workerId',r.worker_id,'jobId',r.job_id,'cadence',r.cadence,'nextDue',r.next_due,'createdAt',r.created_at)) order by r.next_due)
      from public.siesie_care_reminders r where r.customer_id=auth.uid()),'[]'),
    -- Public reviews. Values pass through as stored, without casts, so one odd row can never break the snapshot.
    'reviews',coalesce((select jsonb_agg(r.review order by r.worker_id, r.at desc) from public.siesie_workers w
      cross join lateral (
        select w.id as worker_id, at.value as at, jsonb_strip_nulls(jsonb_build_object(
          'workerId',w.id,
          'rating',j.data#>'{customerReview,rating}',
          'text',nullif(btrim(j.data#>>'{customerReview,text}'),''),
          'at',at.value,
          'service',case when siesie_private.service_label(j.data->>'service') is not null then j.data->>'service' end,
          'name',case when c.name is null or c.name='New member' then null else nullif(split_part(btrim(c.name),' ',1),'') end)) as review
        from public.siesie_jobs j left join public.siesie_profiles c on c.id=j.customer_id
        -- Every review is dated when it is posted; the booking's own date covers any that aren't.
        cross join lateral (select coalesce(j.data#>>'{customerReview,at}',to_jsonb(j.created_at)#>>'{}') as value) at
        where j.worker_id=w.id and j.data ? 'customerReview'
        order by at.value desc limit 20) r
      where w.verification='verified'),'[]')
  );
$$;

revoke all on all functions in schema siesie_private from public,anon,authenticated;
