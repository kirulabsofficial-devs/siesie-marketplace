-- Siesie's own ID check, in place of Persona.
--
-- A worker photographs their ID and does a face check on their phone (look straight, blink, turn left,
-- turn right, in a random order). The app sends the ID photo, the selfie and the two head-turn frames,
-- and a Siesie admin compares them. A worker whose phone can't do the face check sends a selfie and an
-- admin video-calls them on WhatsApp instead. The other documents stay: Passport, Driver's License,
-- Voter ID, and an NIA slip with a team video check.
--
-- As soon as an admin approves or sends a submission back, the ID photo, selfie and face-check frames
-- leave the worker's record and their files are queued for deletion. The files themselves are deleted by
-- the siesie-files Edge Function through the Storage API (Supabase doesn't let SQL delete storage files);
-- supabase/files.sql makes that happen straight away and every 15 minutes. The document number stays,
-- so nobody can sign up twice with the same ID.
--
-- 1. public.siesie_submit_identity(input): a worker sends their ID for review.
-- 2. siesie_private.file_deletions, the queue of files to delete, and public.siesie_file_queue (service
--    role only), which the Edge Function uses to take, finish or fail queued files.
-- 3. A trigger that strips the images from a worker's record once a decision is made.
-- 4. siesie_action: the review keeps "siesie" as the provider, asks for a note about the video call when
--    nobody did the face check, and ID photos can no longer be sent any other way.
-- 5. Admins are told someone sent their ID when they actually send it, not when they sign up.
-- 6. Workers can delete their own uploads in verification/, so the app can clean up a failed send.

-- 2. The deletion queue. Rows stay after the file is deleted, as a record of when it was.
create table if not exists siesie_private.file_deletions(
  id bigint generated always as identity primary key,
  bucket text not null,
  path text not null,
  reason text not null default '',
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  tried_at timestamptz,
  last_error text,
  deleted_at timestamptz,
  unique(bucket, path)
);
alter table siesie_private.file_deletions enable row level security;
revoke all on table siesie_private.file_deletions from public, anon, authenticated;

-- Queues a private file (a storage://siesie-private/... reference) for deletion. Anything else is ignored.
create or replace function siesie_private.queue_file_deletion(ref text, why text) returns void language plpgsql security definer set search_path = '' as $$
declare name text := substring(coalesce(ref, '') from '^storage://siesie-private/(.+)$');
begin
  if name is null or name !~ '^[0-9a-fA-F-]{36}/verification/[^/]+$' then return; end if;
  insert into siesie_private.file_deletions(bucket, path, reason) values('siesie-private', name, left(coalesce(why, ''), 100))
    on conflict(bucket, path) do nothing;
end $$;
revoke all on function siesie_private.queue_file_deletion(text, text) from public, anon, authenticated;

-- Every ID image reference in a documents object: the ID photo, the selfie and the face-check frames.
create or replace function siesie_private.identity_images(docs jsonb) returns setof text language sql immutable set search_path = '' as $$
  select ref from (
    select docs->>'frontPhoto' as ref
    union all select docs->>'selfie'
    union all select jsonb_array_elements_text(case when jsonb_typeof(docs->'livenessFrames') = 'array' then docs->'livenessFrames' else '[]'::jsonb end)
  ) refs where ref is not null and ref <> '';
$$;
revoke all on function siesie_private.identity_images(jsonb) from public, anon, authenticated;

-- 3. Once an admin decides, the images leave the record and their files are queued for deletion.
create or replace function siesie_private.forget_identity_images() returns trigger language plpgsql security definer set search_path = '' as $$
declare docs jsonb; ref text;
begin
  if new.verification in ('verified', 'rejected') and old.verification is distinct from new.verification then
    select documents into docs from public.siesie_worker_private where id = new.id for update;
    if docs ? 'frontPhoto' or docs ? 'selfie' or docs ? 'livenessFrames' then
      for ref in select siesie_private.identity_images(docs) loop
        perform siesie_private.queue_file_deletion(ref, 'ID check decided');
      end loop;
      update public.siesie_worker_private
        set documents = (docs - 'frontPhoto' - 'selfie' - 'livenessFrames') || jsonb_build_object('imagesDeletedAt', now()::text)
        where id = new.id;
    end if;
  end if;
  return null;
end $$;
revoke all on function siesie_private.forget_identity_images() from public, anon, authenticated;
drop trigger if exists siesie_workers_forget_identity_images on public.siesie_workers;
create trigger siesie_workers_forget_identity_images after update of verification on public.siesie_workers
  for each row execute function siesie_private.forget_identity_images();

-- take:   up to `limit` files waiting to be deleted. A file taken in the last 5 minutes waits, so two runs
--         don't both take it and a failure isn't retried at once; it is given up after 8 tries.
-- done:   { ids: [...] } were deleted.
-- failed: { items: [{ id, error }] } couldn't be deleted this time.
create or replace function public.siesie_file_queue(action text, input jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare lim integer := least(greatest(coalesce(case when input->>'limit' ~ '^[0-9]{1,4}$' then (input->>'limit')::integer end, 50), 1), 200);
  result jsonb; item jsonb;
begin
  if action = 'take' then
    with picked as (
      select f.id from siesie_private.file_deletions f
      where f.deleted_at is null and f.attempts < 8 and (f.tried_at is null or f.tried_at < now() - interval '5 minutes')
      order by f.id limit lim for update skip locked
    ), taken as (
      update siesie_private.file_deletions f set attempts = f.attempts + 1, tried_at = now()
      from picked where f.id = picked.id
      returning f.id, f.bucket, f.path
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'bucket', bucket, 'path', path) order by id), '[]') into result from taken;
    return result;
  elsif action = 'done' then
    update siesie_private.file_deletions set deleted_at = now(), last_error = null
      where deleted_at is null and id in (
        select value::bigint from jsonb_array_elements_text(case when jsonb_typeof(input->'ids') = 'array' then input->'ids' else '[]' end) where value ~ '^[0-9]{1,18}$'
      );
    return 'null';
  elsif action = 'failed' then
    for item in select value from jsonb_array_elements(case when jsonb_typeof(input->'items') = 'array' then input->'items' else '[]' end) loop
      if coalesce(item->>'id', '') ~ '^[0-9]{1,18}$' then
        update siesie_private.file_deletions set last_error = left(coalesce(item->>'error', 'Unknown error'), 300)
          where id = (item->>'id')::bigint and deleted_at is null;
      end if;
    end loop;
    return 'null';
  end if;
  raise exception 'Unknown action.';
end $$;
revoke all on function public.siesie_file_queue(text, jsonb) from public, anon, authenticated;
grant execute on function public.siesie_file_queue(text, jsonb) to service_role;

-- 1. A worker sends their ID for review.
create or replace function public.siesie_submit_identity(input jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor public.siesie_profiles; w public.siesie_workers; old_docs jsonb; docs jsonb;
  doc_kind text := trim(coalesce(input->>'docKind', ''));
  raw_doc text := nullif(trim(coalesce(input->>'documentNumber', '')), '');
  method text := coalesce(input#>>'{liveness,method}', '');
  frames jsonb := coalesce(input->'livenessFrames', '[]'::jsonb);
  challenges jsonb := input#>'{liveness,challenges}';
  secs integer;
  front text := nullif(trim(coalesce(input->>'frontPhoto', '')), '');
  selfie text := nullif(trim(coalesce(input->>'selfie', '')), '');
  momo_ok boolean := coalesce(input->'momoNameConfirmed' = 'true'::jsonb, false);
  card_num text; card_key text; doc_label text; guar_name text; guar_phone text;
  images text[]; ref text;
begin
  perform siesie_private.assert_access();
  select * into actor from public.siesie_profiles where id = auth.uid();
  if actor.id is null then raise exception 'Log in to continue.' using errcode = '42501'; end if;
  if actor.role <> 'worker' then raise exception 'Worker account required.' using errcode = '42501'; end if;
  if octet_length(coalesce(input, '{}')::text) > 8000 then raise exception 'Request is too large.'; end if;

  select * into w from public.siesie_workers where id = actor.id for update;
  if w.id is null then raise exception 'Worker account not found.'; end if;
  select documents into old_docs from public.siesie_worker_private where id = actor.id for update;
  if w.verification = 'verified' then raise exception 'You''re already verified.'; end if;
  if w.verification = 'pending' and old_docs->>'selfie' is not null then raise exception 'Your ID is already with our team.'; end if;
  if w.verification = 'pending' and lower(coalesce(old_docs->>'personaStatus', old_docs->>'diditStatus', '')) in ('completed', 'needs_review', 'approved', 'passed') then
    raise exception 'Your ID is already being reviewed.';
  end if;
  if jsonb_typeof(w.data->'services') is distinct from 'array' or jsonb_array_length(w.data->'services') = 0 then
    raise exception 'Finish setting up your worker profile first.';
  end if;

  -- The document and its number, checked as when signing up.
  if doc_kind not in ('ghana_card', 'passport', 'drivers_license', 'voter_id', 'nia_slip') then
    raise exception 'Choose a supported ID document type.';
  end if;
  if doc_kind = 'ghana_card' then
    card_num := regexp_replace(upper(regexp_replace(translate(coalesce(raw_doc, ''), '–—−', '---'), '\s+', '', 'g')), '^GHA-?([0-9]{9})-?([0-9])$', 'GHA-\1-\2');
    if card_num !~ '^GHA-[0-9]{9}-[0-9]$' then raise exception 'Use the Ghana Card format GHA-123456789-0.'; end if;
  elsif doc_kind in ('passport', 'drivers_license', 'voter_id') then
    card_num := upper(regexp_replace(translate(coalesce(raw_doc, ''), '–—−', '---'), '\s+', '', 'g'));
    if card_num !~ '^[A-Z0-9/-]{5,24}$' then raise exception 'Enter a valid document number (5–24 letters or numbers).'; end if;
  else
    card_num := nullif(upper(left(regexp_replace(coalesce(raw_doc, ''), '[[:cntrl:]<>]', '', 'g'), 30)), '');
  end if;
  card_key := nullif(siesie_private.norm_doc_number(card_num), '');
  if card_key is not null and exists(
    select 1 from public.siesie_worker_private priv where priv.id <> actor.id and siesie_private.norm_doc_number(priv.documents->>'number') = card_key
  ) then
    raise exception 'This Ghana Card or ID number is already registered to another account.';
  end if;
  doc_label := case doc_kind
    when 'passport' then 'Passport'
    when 'drivers_license' then 'Driver''s License'
    when 'voter_id' then 'Voter ID'
    when 'nia_slip' then 'NIA Slip / Team Check'
    else 'Ghana Card'
  end;

  -- The photos: an ID photo (optional for an NIA slip), a selfie, and two head turns from the face check.
  if front is null and doc_kind <> 'nia_slip' then raise exception 'Add a photo of your %.', doc_label; end if;
  if selfie is null then raise exception 'Finish the face check first.'; end if;
  if method = 'camera' then
    if jsonb_typeof(frames) is distinct from 'array' or jsonb_array_length(frames) <> 2
      or exists(select 1 from jsonb_array_elements(frames) f where jsonb_typeof(f) <> 'string') then
      raise exception 'Finish the face check first.';
    end if;
    if jsonb_typeof(challenges) is distinct from 'array' or jsonb_array_length(challenges) <> 3
      or (select count(distinct c) from jsonb_array_elements_text(challenges) c where c in ('blink', 'turn_left', 'turn_right')) <> 3 then
      raise exception 'Finish the face check first.';
    end if;
    secs := case when input#>>'{liveness,seconds}' ~ '^[0-9]{1,4}$' then (input#>>'{liveness,seconds}')::integer end;
    if secs is null or secs not between 1 and 600 then raise exception 'Finish the face check first.'; end if;
  elsif method = 'video_call' then
    if jsonb_typeof(frames) is distinct from 'array' or jsonb_array_length(frames) <> 0 then raise exception 'Choose the face check or a video call.'; end if;
  else
    raise exception 'Choose the face check or a video call.';
  end if;
  images := array_remove(array[front, selfie] || array(select jsonb_array_elements_text(frames)), null);
  if (select count(distinct x) from unnest(images) x) <> cardinality(images) then raise exception 'Upload your photos before submitting.'; end if;
  perform siesie_private.check_photos((select jsonb_agg(jsonb_build_object('src', x)) from unnest(images) x), 'verification');

  if doc_kind in ('voter_id', 'nia_slip') and not momo_ok then
    raise exception 'Confirm that your payout Mobile Money account is registered in your own legal name.';
  end if;
  if doc_kind = 'nia_slip' then
    guar_name := nullif(left(regexp_replace(trim(coalesce(input->>'guarantorName', '')), '[[:cntrl:]<>]', '', 'g'), 100), '');
    guar_phone := nullif(siesie_private.norm_phone(input->>'guarantorPhone'), '');
    if guar_phone is not null and guar_phone !~ '^0[235][0-9]{8}$' then raise exception 'Enter a valid Ghana mobile number for your guarantor.'; end if;
  end if;

  -- Images from an earlier attempt that weren't deleted yet go now: only this submission is kept.
  for ref in select siesie_private.identity_images(coalesce(old_docs, '{}')) loop
    if not (ref = any(images)) then perform siesie_private.queue_file_deletion(ref, 'Replaced by a new ID check'); end if;
  end loop;

  docs := jsonb_strip_nulls(jsonb_build_object(
    'provider', 'siesie',
    'docKind', doc_kind,
    'documentType', doc_label,
    'number', coalesce(card_num, case when doc_kind = 'nia_slip' then 'NIA Slip / Team Check' end),
    'submittedAt', now()::text,
    'frontPhoto', front,
    'selfie', selfie,
    'livenessFrames', case when method = 'camera' then frames end,
    'liveness', jsonb_strip_nulls(jsonb_build_object(
      'method', method,
      'challenges', case when method = 'camera' then challenges end,
      'seconds', secs,
      'passedAt', case when method = 'camera' then now()::text end
    )),
    'momoNameConfirmed', case when momo_ok then true end,
    'guarantorName', guar_name,
    'guarantorPhone', guar_phone
  ));
  insert into public.siesie_worker_private(id, documents) values(actor.id, docs)
    on conflict(id) do update set documents = excluded.documents;
  if w.verification = 'pending' then
    -- Already pending since signing up, so the status trigger won't fire: tell the admins here.
    perform siesie_private.notify_admins(actor.name || ' sent their ID for verification.', null);
  end if;
  update public.siesie_workers set verification = 'pending', verification_note = null where id = actor.id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.siesie_submit_identity(jsonb) from public, anon;
grant execute on function public.siesie_submit_identity(jsonb) to authenticated;

-- 4. siesie_action, patched in place: its current definition is put back with these lines changed, so
--    nothing else in it moves. Each change has to match exactly once, or the migration stops. Running it
--    twice changes nothing.
do $siesie_id_check$
declare
  patches constant text[] := array[
    -- The review keeps "siesie" as the provider of a Siesie ID check.
    $p$'provider', case when provider_passed then docs->>'provider' else 'manual' end,$p$,
    $p$'provider', case when provider_passed or (has_photos and docs->>'provider'='siesie') then docs->>'provider' else 'manual' end,$p$,
    -- Without a face check (a video call, an NIA slip, or an older submission), the admin says when they called.
    $p$doc_label := coalesce($p$,
    $p$if has_photos and (coalesce(docs->>'docKind',doc_kind)='nia_slip' or coalesce(docs#>>'{liveness,method}','')<>'camera') and length(clean_note) < 10 then raise exception 'Say when you did the WhatsApp video call, in a short note (at least 10 characters).'; end if;
        doc_label := coalesce($p$,
    -- ID photos only come in through siesie_submit_identity.
    $p$if w.verification not in ('rejected','not_submitted') then raise exception 'This submission is already under review.'; end if;$p$,
    $p$raise exception 'Send your ID from the Verify your ID page in the app.';$p$,
    $p$if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then$p$,
    $p$if (input ? 'frontPhoto' and input->>'frontPhoto' is not null) or (input ? 'selfie' and input->>'selfie' is not null) then
          raise exception 'Send your ID from the Verify your ID page in the app.';$p$,
    -- Signing up no longer starts a Persona check: the worker sends their ID next.
    $p$'provider','persona',$p$,
    $p$'provider','siesie',$p$,
    $p$'number',coalesce(card_num,docs->>'number','Persona KYC'),$p$,
    $p$'number',coalesce(card_num,nullif(docs->>'number','Persona KYC')),$p$
  ];
  def text;
  hits integer;
begin
  def := pg_get_functiondef('public.siesie_action(text,jsonb)'::regprocedure);
  for i in 1 .. array_length(patches, 1) / 2 loop
    if position(patches[2 * i] in def) > 0 then continue; end if;
    hits := (length(def) - length(replace(def, patches[2 * i - 1], ''))) / length(patches[2 * i - 1]);
    if hits <> 1 then
      raise exception 'siesie_action has changed: expected one "%", found %.', patches[2 * i - 1], hits;
    end if;
    def := replace(def, patches[2 * i - 1], patches[2 * i]);
  end loop;
  execute def;
end $siesie_id_check$;

-- 5. "Sent their ID" means a submission with photos is waiting, not that someone signed up.
create or replace function siesie_private.notice_verification_requested() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.verification = 'pending' and (tg_op = 'INSERT' or old.verification is distinct from 'pending')
    and exists(select 1 from public.siesie_worker_private p where p.id = new.id and p.documents ? 'selfie') then
    perform siesie_private.notify_admins(coalesce((select name from public.siesie_profiles where id = new.id), 'A worker') || ' sent their ID for verification.', null);
  end if;
  return null;
end $$;
revoke all on function siesie_private.notice_verification_requested() from public, anon, authenticated;

-- 6. Deleting through the storage API needs the row to be visible too; siesie_private_read already lets
--    the owner see their own files.
drop policy if exists siesie_private_verification_delete on storage.objects;
create policy siesie_private_verification_delete on storage.objects for delete to authenticated
  using(bucket_id = 'siesie-private' and split_part(name, '/', 1) = auth.uid()::text and split_part(name, '/', 2) = 'verification');
