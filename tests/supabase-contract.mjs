import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const ids = {
  customer: '10000000-0000-4000-8000-000000000001',
  other: '10000000-0000-4000-8000-000000000002',
  worker: '20000000-0000-4000-8000-000000000001',
  otherWorker: '20000000-0000-4000-8000-000000000002',
  admin: '30000000-0000-4000-8000-000000000001',
};
let checks = 0;
const pass = (name) => { checks++; console.log('PASS ' + name); };
async function as(who, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [ids[who] || '']);
    return (await tx.query(sql, params)).rows;
  });
}
const action = async (who, name, input) => (await as(who, 'select public.siesie_action($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result;
const snapshot = async (who) => (await as(who, 'select public.siesie_snapshot() as result'))[0].result;
const chat = async (who, route, input = null, after = 0, limit = 100) => (await as(who, 'select public.siesie_chat($1,$2::jsonb,$3,$4) as result', [route, input === null ? null : JSON.stringify(input), after, limit]))[0].result;
const call = async (who, action, input = {}) => (await as(who, 'select public.siesie_call($1,$2::jsonb) as result', [action, JSON.stringify({ device: ids[who], ...input })]))[0].result;
try {
  // The managed auth/storage schemas are supplied by Supabase in deployment.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated;
    grant execute on function auth.uid() to anon,authenticated;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated;
    grant select,insert,update,delete on storage.objects to anon,authenticated;
  `);
  for (const file of (await readdir('supabase/migrations')).sort()) await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));
  pass('All migrations apply to an empty PostgreSQL database');
  // A fresh database starts in waitlist mode. These groups exercise the open marketplace; the waitlist group switches back.
  assert.equal((await db.query('select public.siesie_mode() as m')).rows[0].m, 'waitlist', 'Waitlist is the default');
  await db.query("update public.siesie_platform_config set value='live' where key='application_mode'");
  const phones = { customer: '0241000001', other: '0241000002', worker: '0241000003', otherWorker: '0241000004', admin: '0241000005' };
  for (const [who, id] of Object.entries(ids)) await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [id, JSON.stringify({ role: who.includes('Worker') || who === 'worker' ? 'worker' : who === 'admin' ? 'admin' : 'customer', name: who, phone: phones[who], area: 'East Legon' })]);
  assert.equal((await snapshot('admin')).session.role, 'customer', 'User metadata cannot grant admin access');
  await db.query("update public.siesie_profiles set role='admin' where id=$1", [ids.admin]);
  const guest = await snapshot(null);
  assert.equal(guest.session, null); assert.deepEqual(guest.jobs, []); assert.deepEqual(guest.workers, []);
  await assert.rejects(as(null, 'select * from public.siesie_profiles'), /permission denied/);
  await assert.rejects(as('customer', "update public.siesie_profiles set role='admin'"), /permission denied/);
  await assert.rejects(as('customer', 'select siesie_private.is_admin()'), /permission denied/);
  pass('Fresh database has no demo identities; guests and users cannot read tables or promote themselves');
  const photo = (user, folder, file) => `storage://siesie-private/${ids[user]}/${folder}/${file}.jpg`;
  const workerInput = {
    name: 'Real Worker', phone: '0241000003', services: ['tiling'], baseArea: 'East Legon', areas: ['East Legon'], serviceRadiusKm: 15, serviceCenter: { lat: 5.635291, lng: -0.159482 }, bio: 'Tiling kitchens and bathrooms with careful attention to detail.', yearsExperience: 4,
    pricing: { mode: 'quote', from: 100, to: 500, unit: 'per job' }, availability: { days: [1, 2, 3], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0241000003', name: 'Real Worker' },
    ghanaCardNumber: 'GHA-123456789-0',
  };
  const idFiles = async (who, names) => { for (const name of names) await as(who, "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids[who]}/verification/${name}.jpg`]); };
  const submitId = async (who, input) => (await as(who, 'select public.siesie_submit_identity($1::jsonb) as r', [JSON.stringify(input)]))[0].r;
  const faceCheck = (who, selfie = 'portrait') => ({
    selfie: photo(who, 'verification', selfie),
    livenessFrames: [photo(who, 'verification', 'left'), photo(who, 'verification', 'right')],
    liveness: { method: 'camera', challenges: ['turn_right', 'blink', 'turn_left'], seconds: 21 },
  });
  const sentIdNotices = async (name) => Number((await db.query("select count(*) from public.siesie_notices n join public.siesie_profiles p on p.id=n.user_id where p.role='admin' and n.text=$1", [`${name} sent their ID for verification.`])).rows[0].count);
  await idFiles('worker', ['front', 'portrait', 'left', 'right']);
  await assert.rejects(action('customer', 'register_worker', workerInput));
  await assert.rejects(
    action('worker', 'register_worker', { ...workerInput, frontPhoto: photo('worker', 'verification', 'front'), selfie: photo('worker', 'verification', 'portrait') }),
    /Verify your ID/, 'ID photos only come in through the ID check',
  );
  await action('worker', 'register_worker', workerInput);
  let ownCard = (await snapshot('worker')).workers[0];
  assert.equal(ownCard.verification, 'pending');
  assert.equal(ownCard.ghanaCard.provider, 'siesie');
  assert.equal(ownCard.ghanaCard.selfie, undefined);
  assert.equal(await sentIdNotices('Real Worker'), 0, 'Signing up alone does not tell admins an ID was sent');
  pass('Signing up leaves a worker waiting to send their ID, and ID photos cannot come in with the sign-up');

  const idInput = { docKind: 'ghana_card', documentNumber: 'gha 123456789 0', frontPhoto: photo('worker', 'verification', 'front'), ...faceCheck('worker') };
  await assert.rejects(submitId(null, idInput), /permission denied/);
  await assert.rejects(submitId('customer', idInput), /Worker account required/);
  await assert.rejects(submitId('worker', { ...idInput, liveness: { ...idInput.liveness, challenges: ['blink', 'blink', 'turn_left'] } }), /face check first/, 'Each challenge once');
  await assert.rejects(submitId('worker', { ...idInput, liveness: { ...idInput.liveness, seconds: 0 } }), /face check first/);
  await assert.rejects(submitId('worker', { ...idInput, livenessFrames: [idInput.livenessFrames[0]] }), /face check first/, 'Both head turns are needed');
  await assert.rejects(submitId('worker', { ...idInput, livenessFrames: [idInput.selfie, idInput.livenessFrames[1]] }), /Upload your photos/, 'One photo cannot stand in for two');
  await assert.rejects(submitId('worker', { ...idInput, livenessFrames: [idInput.livenessFrames[0], photo('worker', 'verification', 'never_uploaded')] }), /Upload your photos/);
  await assert.rejects(submitId('worker', { ...idInput, frontPhoto: photo('otherWorker', 'verification', 'front') }), /Upload your photos/, "Someone else's files can't be used");
  await assert.rejects(submitId('worker', { ...idInput, frontPhoto: undefined }), /photo of your Ghana Card/);
  await assert.rejects(submitId('worker', { ...idInput, selfie: undefined }), /face check first/);
  await assert.rejects(submitId('worker', { ...idInput, documentNumber: '12345' }), /GHA-123456789-0/);
  await assert.rejects(submitId('worker', { ...idInput, docKind: 'library_card' }), /supported ID/);
  await assert.rejects(submitId('worker', { ...idInput, liveness: { method: 'trust_me' } }), /face check or a video call/);
  await assert.rejects(submitId('worker', { ...idInput, docKind: 'voter_id', documentNumber: 'V1234567' }), /Mobile Money/);
  await submitId('worker', idInput);
  ownCard = (await snapshot('worker')).workers[0].ghanaCard;
  assert.equal(ownCard.provider, 'siesie');
  assert.equal(ownCard.number, 'GHA-123456789-0');
  assert.equal(ownCard.documentType, 'Ghana Card');
  assert.equal(ownCard.livenessFrames.length, 2);
  assert.deepEqual(ownCard.liveness.challenges, ['turn_right', 'blink', 'turn_left']);
  assert.equal(ownCard.liveness.method, 'camera');
  assert.ok(ownCard.liveness.passedAt);
  assert.equal(await sentIdNotices('Real Worker'), 1, 'Admins hear once that the ID was sent');
  await assert.rejects(submitId('worker', idInput), /already with our team/);
  await assert.rejects(action('worker', 'resubmit_verification', { workerId: ids.worker, docKind: 'ghana_card', ghanaCardNumber: 'GHA-123456789-0', frontPhoto: idInput.frontPhoto, selfie: idInput.selfie }), /Verify your ID/);
  pass("Siesie's ID check takes an ID photo, a selfie and both head turns from the worker's own uploads, and checks the face-check answers");

  assert.deepEqual((await snapshot(null)).workers, []);
  await assert.rejects(action('worker', 'verify_worker', { workerId: ids.worker, approve: true, note: '' }), /Admin/);
  await action('admin', 'verify_worker', { workerId: ids.worker, approve: true, note: 'Documents checked' });
  const publicWorker = (await snapshot(null)).workers[0];
  assert.equal(publicWorker.verification, 'verified'); assert.equal(publicWorker.phone, ''); assert.equal(publicWorker.ghanaCard, null); assert.equal(publicWorker.payout.number, '');
  assert.equal(publicWorker.serviceRadiusKm, 15);
  assert.deepEqual(publicWorker.serviceCenter, { lat: 5.64, lng: -0.16 }, 'Worker serviceCenter is coarsened to 2 decimal places publicly');
  await action('customer', 'set_location', { area: 'Spintex', location: { lat: 5.629512, lng: -0.101423, area: 'Spintex' } });
  const customerSelf = (await snapshot('customer')).customers.find((c) => c.id === ids.customer);
  assert.equal(customerSelf.area, 'Spintex');
  assert.equal(customerSelf.location.lat, 5.6295);
  assert.equal((await as('other', "select * from storage.objects where bucket_id='siesie-private'")).length, 0);
  assert.equal((await as('admin', "select * from storage.objects where bucket_id='siesie-private'")).length, 4, 'The files stay until siesie-files deletes them');
  await assert.rejects(as('other', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.worker}/verification/forged.jpg`]), /row-level security/);
  pass('Worker registration and admin verification keep identity images, phone, payout and exact GPS data private');

  // Once an admin decides, the ID photos leave the record and their files are queued for deletion.
  const decided = (await snapshot('admin')).workers.find((w) => w.id === ids.worker).ghanaCard;
  assert.equal(decided.provider, 'siesie', 'Approval keeps the Siesie ID check as the provider');
  assert.equal(decided.frontPhoto, undefined); assert.equal(decided.selfie, undefined); assert.equal(decided.livenessFrames, undefined);
  assert.ok(decided.imagesDeletedAt);
  assert.equal(decided.number, 'GHA-123456789-0', 'The number stays, to stop a second sign-up with the same ID');
  assert.equal(decided.liveness.method, 'camera');
  const queuedFiles = async () => (await db.query('select id, bucket, path, attempts, deleted_at, last_error from siesie_private.file_deletions order by path')).rows;
  assert.deepEqual((await queuedFiles()).map((f) => f.path), ['front', 'left', 'portrait', 'right'].map((n) => `${ids.worker}/verification/${n}.jpg`));
  assert.ok((await queuedFiles()).every((f) => f.bucket === 'siesie-private' && f.deleted_at === null));
  await assert.rejects(as('admin', 'select * from siesie_private.file_deletions'), /permission denied/);
  await assert.rejects(as('admin', "select public.siesie_file_queue('take','{}'::jsonb)"), /permission denied/);
  await assert.rejects(as('worker', "select public.siesie_file_queue('done','{\"ids\":[1]}'::jsonb)"), /permission denied/);
  // Only ID check files can be queued, whatever reference is passed.
  await db.query("select siesie_private.queue_file_deletion($1,'test')", [`storage://siesie-private/${ids.worker}/jobs/SS-1/photo.jpg`]);
  await db.query("select siesie_private.queue_file_deletion($1,'test')", [`storage://siesie-portfolio/${ids.worker}/verification/x.jpg`]);
  await db.query("select siesie_private.queue_file_deletion($1,'test')", [`storage://siesie-private/${ids.worker}/verification/../avatar/a.jpg`]);
  assert.equal((await queuedFiles()).length, 4);
  const fileQueue = async (act, input = {}) => db.transaction(async (tx) => {
    await tx.exec('set local role service_role');
    return (await tx.query('select public.siesie_file_queue($1,$2::jsonb) as r', [act, JSON.stringify(input)])).rows[0].r;
  });
  const taken = await fileQueue('take', { limit: 10 });
  assert.equal(taken.length, 4);
  assert.deepEqual(await fileQueue('take'), [], 'A file just taken waits before it is tried again');
  await fileQueue('done', { ids: taken.slice(0, 3).map((f) => f.id) });
  await fileQueue('failed', { items: [{ id: taken[3].id, error: 'Storage was busy' }] });
  let rows = await queuedFiles();
  assert.equal(rows.filter((f) => f.deleted_at).length, 3);
  assert.equal(rows.find((f) => f.id === taken[3].id).last_error, 'Storage was busy');
  await db.query("update siesie_private.file_deletions set tried_at=now()-interval '6 minutes' where id=$1", [taken[3].id]);
  assert.deepEqual((await fileQueue('take')).map((f) => f.id), [taken[3].id], 'A failed file is tried again later');
  await fileQueue('done', { ids: [taken[3].id] });
  assert.ok((await queuedFiles()).every((f) => f.deleted_at && f.attempts >= 1));
  pass('Approving an ID check strips the ID photo, selfie and face-check frames from the record and queues the files for deletion, through a service-only queue');

  // Duplicate sign-up & verification prevention, ID-check placeholder non-collision, and admin sign-up visibility
  const checkSignup = async (who, input) => (await as(who, 'select public.siesie_check_signup($1::jsonb) as r', [JSON.stringify(input)]))[0].r;
  assert.equal((await checkSignup(null, { phone: '+233 24 100 0003' })).ok, false);
  assert.equal((await checkSignup(null, { ghanaCardNumber: 'gha 123456789 0' })).ok, false);
  assert.equal((await checkSignup(null, { payout: { type: 'momo', network: 'mtn', number: '+233241000003', name: 'Dup' } })).ok, false);
  assert.equal((await checkSignup(null, { phone: '0241999001', ghanaCardNumber: 'GHA-999000111-2', payout: { type: 'momo', network: 'mtn', number: '0241999001', name: 'Fresh' } })).ok, true);
  await assert.rejects(db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', ['40000000-0000-4000-8000-000000000099', JSON.stringify({ name: 'Dup Phone', phone: '+233 24 100 0001', role: 'customer' })]), /already registered/);
  for (const name of ['front', 'portrait']) await as('otherWorker', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.otherWorker}/verification/${name}.jpg`]);
  const otherWorkerBase = {
    name: 'Other Worker', phone: '0241000004', services: ['plumbing'], baseArea: 'Osu', areas: ['Osu'], serviceRadiusKm: 10, serviceCenter: { lat: 5.56, lng: -0.18 },
    bio: 'Experienced plumber covering Osu and Airport Residential.', yearsExperience: 5,
    pricing: { mode: 'quote', from: 100, to: 400, unit: 'per job' }, availability: { days: [1, 2], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0241000004', name: 'Other Worker' },
    ghanaCardNumber: 'GHA-222333444-5',
  };
  await assert.rejects(action('otherWorker', 'register_worker', { ...otherWorkerBase, ghanaCardNumber: 'gha 123456789 0' }), /Ghana Card or ID/);
  await assert.rejects(action('otherWorker', 'register_worker', { ...otherWorkerBase, phone: '+233 24 100 0003' }), /phone number/);
  await assert.rejects(action('otherWorker', 'register_worker', { ...otherWorkerBase, payout: { type: 'momo', network: 'mtn', number: '0241000003', name: 'Other Worker' } }), /payout account/);
  // Persona's old function stays in the database for now, still for the service role only.
  await assert.rejects(as('otherWorker', "select public.siesie_persona('get_inquiry', '{}'::jsonb)"), /permission denied/);
  // Placeholder numbers (older checks, NIA slips) must never count as a duplicate ID.
  for (const placeholder of ['Persona KYC', 'Persona Verified ID', 'Didit KYC', 'NIA Slip / Team Check']) {
    assert.equal((await db.query('select siesie_private.norm_doc_number($1) as n', [placeholder])).rows[0].n, '');
  }
  // Nobody sends an ID before setting up a worker profile.
  await idFiles('otherWorker', ['left', 'right']);
  await assert.rejects(submitId('otherWorker', { docKind: 'ghana_card', documentNumber: 'GHA-222333444-5', frontPhoto: photo('otherWorker', 'verification', 'front'), ...faceCheck('otherWorker') }), /Finish setting up/);
  const adminSnapshot = await snapshot('admin');
  assert.ok(adminSnapshot.workers.some((w) => w.id === ids.otherWorker && w.verification === 'not_submitted'), 'Admins see unsubmitted new worker sign-ups');
  assert.ok(adminSnapshot.customers.some((c) => c.id === ids.customer) && adminSnapshot.customers.some((c) => c.id === ids.other), 'Admins see all customer sign-ups');
  pass('Duplicate sign-up/ID/phone/payout guards and admin dashboard sign-up visibility work cleanly');
  const jid = 'SS-ABCDEF12-3456';
  const booking = { id: jid, workerId: ids.worker, customerId: ids.other, service: 'tiling', title: 'Retile the bathroom', scope: 'Install new bathroom floor tiles and finish all edges.', area: 'East Legon', address: 'Private customer street address', location: { lat: 5.6352, lng: -0.1594, area: 'East Legon' }, preferredDate: new Date(Date.now() + 86400000).toISOString(), photos: [] };
  assert.equal(await action('customer', 'request_booking', booking), jid);
  assert.equal((await snapshot('customer')).jobs[0].customerId, ids.customer);
  assert.equal((await snapshot('customer')).jobs[0].location.lat, 5.6352);
  assert.equal((await snapshot('worker')).jobs[0].address, 'Shared after payment');
  assert.equal((await snapshot('worker')).jobs[0].location, undefined, 'Exact customer booking location is hidden from worker before payment');
  assert.deepEqual((await snapshot('other')).jobs, []);
  await assert.rejects(action('other', 'cancel', { jobId: jid }), /Booking unavailable/);
  await assert.rejects(action('customer', 'accept', { jobId: jid, amount: 200, date: booking.preferredDate }), /not allowed/);
  await action('worker', 'accept', { jobId: jid, amount: 200, date: booking.preferredDate, note: 'Materials included' });
  assert.equal((await snapshot('customer')).jobs[0].status, 'quoted');
  await assert.rejects(action('customer', 'recordPayment', { jobId: jid, amount: 200 }), /not allowed/);
  await assert.rejects(action('worker', 'complete', { jobId: jid, note: 'Fake completion', photos: [] }), /not allowed/);
  await action('customer', 'cancel', { jobId: jid });
  assert.equal((await snapshot('worker')).jobs[0].status, 'cancelled');
  await assert.rejects(action('worker', 'accept', { jobId: jid, amount: 200, date: booking.preferredDate }), /not allowed/);
  pass('Bookings use the authenticated owner, enforce participant/state rules and reject client-forged payments');
  const c = (await chat('customer', '/conversations', { peerId: ids.worker })).conversation;
  assert.equal((await chat('customer', '/conversations', { peerId: ids.worker })).conversation.id, c.id);
  const message = (await chat('customer', `/conversations/${c.id}/messages`, { body: 'Hello from a customer', clientId: 'retry-1', senderId: ids.worker })).message;
  assert.equal(message.senderId, ids.customer);
  assert.equal((await chat('customer', `/conversations/${c.id}/messages`, { body: 'Hello from a customer', clientId: 'retry-1' })).message.id, message.id);
  await assert.rejects(chat('customer', `/conversations/${c.id}/messages`, { body: 'Different retry', clientId: 'retry-1' }), /already used/);
  await assert.rejects(chat('other', `/conversations/${c.id}/messages`), /unavailable/);
  await assert.rejects(chat('admin', `/conversations/${c.id}/messages`), /customer or worker/);
  assert.equal((await chat('worker', '/conversations')).conversations[0].unreadCount, 1);
  await chat('worker', `/conversations/${c.id}/read`, { messageId: message.id });
  assert.equal((await chat('worker', '/conversations')).conversations[0].unreadCount, 0);
  assert.equal((await chat('customer', '/conversations')).conversations[0].peerReadCursor, message.sequence);
  await chat('worker', `/conversations/${c.id}/messages`, { body: 'Hello from a worker', clientId: 'reply' });
  const page = await chat('customer', `/conversations/${c.id}/messages`, null, 0, 1);
  assert.equal(page.messages.length, 1); assert.equal(page.hasMore, true);
  pass('Shared messages enforce membership and sender identity, retries, unread counts, receipts and pagination');
  const callId = crypto.randomUUID();
  await assert.rejects(call('other', 'create', { callId, conversationId: c.id, mode: 'voice' }), /conversation/);
  await assert.rejects(call('admin', 'sync'), /customer or worker/);
  const created = (await call('customer', 'create', { callId, conversationId: c.id, mode: 'video' })).call;
  assert.equal(created.callerId, ids.customer); assert.equal(created.calleeId, ids.worker);
  assert.equal(created.deliveredAt, null, 'Calling, not yet ringing on the other device');
  assert.equal((await call('customer', 'create', { callId, conversationId: c.id, mode: 'video' })).call.id, callId);
  await assert.rejects(call('worker', 'create', { callId: crypto.randomUUID(), conversationId: c.id, mode: 'voice' }), /already on a call/);
  assert.equal((await call('customer', 'sync', { callId })).call.deliveredAt, null, "The caller's own sync does not make it ring");
  assert.equal((await call('worker', 'sync')).call.id, callId);
  assert.ok((await call('customer', 'sync', { callId })).call.deliveredAt, 'Once the callee has it, the caller sees it ringing');
  await assert.rejects(call('customer', 'accept', { callId }), /already been/);
  await assert.rejects(call('other', 'sync', { callId }), /unavailable/);
  const signal = { callId, kind: 'offer', clientId: crypto.randomUUID(), payload: { type: 'offer', sdp: 'test-offer' } };
  await call('customer', 'signal', signal); await call('customer', 'signal', signal);
  assert.equal((await call('worker', 'sync', { callId })).signals.length, 0, 'SDP is not exposed before accepting');
  await call('worker', 'accept', { callId });
  assert.equal((await call('worker', 'sync', { callId })).signals.length, 1);
  assert.equal((await call('worker', 'sync', { callId, device: ids.otherWorker })).owned, false);
  assert.equal((await call('worker', 'sync', { callId, device: ids.otherWorker })).signals.length, 0);
  await assert.rejects(call('worker', 'end', { callId, device: ids.otherWorker }), /another device/);
  await assert.rejects(call('worker', 'signal', { ...signal, clientId: crypto.randomUUID() }), /sender/);
  await call('worker', 'signal', { callId, kind: 'answer', clientId: crypto.randomUUID(), payload: { type: 'answer', sdp: 'test-answer' } });
  assert.equal((await call('customer', 'sync', { callId })).signals[0].kind, 'answer');
  for (let i = 0; i < 3; i++) assert.equal((await call('customer', 'relay', { callId })).allowed, true);
  await assert.rejects(call('customer', 'relay', { callId }), /limit reached/);
  await call('worker', 'end', { callId });
  assert.equal((await call('customer', 'sync', { callId })).call.state, 'ended');
  assert.equal((await db.query('select * from public.siesie_call_signals where call_id=$1', [callId])).rows.length, 0);
  await assert.rejects(call('customer', 'signal', signal), /ended/);
  const reverseId = crypto.randomUUID();
  await call('worker', 'create', { callId: reverseId, conversationId: c.id, mode: 'voice' });
  await call('customer', 'decline', { callId: reverseId });
  assert.equal((await call('worker', 'sync', { callId: reverseId })).call.state, 'declined');
  const missedId = crypto.randomUUID();
  await call('customer', 'create', { callId: missedId, conversationId: c.id, mode: 'voice' });
  await db.query("update public.siesie_calls set created_at=now()-interval '46 seconds' where id=$1", [missedId]);
  assert.equal((await call('worker', 'sync', { callId: missedId })).call.state, 'missed');
  assert.ok((await snapshot('worker')).notices.some(n => n.text.includes('Missed voice call')));
  const disconnectedId = crypto.randomUUID();
  await call('worker', 'create', { callId: disconnectedId, conversationId: c.id, mode: 'voice' });
  await call('customer', 'accept', { callId: disconnectedId });
  await db.query("update public.siesie_calls set caller_seen=now()-interval '91 seconds' where id=$1", [disconnectedId]);
  assert.equal((await call('customer', 'sync', { callId: disconnectedId })).call.state, 'ended');
  await assert.rejects(as('customer', 'select * from public.siesie_call_signals'), /permission denied/);
  pass('Both call directions enforce membership, device ownership, busy limits, signaling privacy, expiry and relay limits');

  const missedNotice = (await snapshot('worker')).notices.find(n => n.text.includes('Missed voice call'));
  assert.equal(missedNotice.conversationId, c.id, 'A missed call opens the conversation to call back');
  // A 2-minute call that ended normally, and one that dropped: timed to its last heartbeat, not the sweep.
  await db.query("update public.siesie_calls set accepted_at=now()-interval '125 seconds',ended_at=now()-interval '5 seconds',caller_seen=now()-interval '6 seconds',callee_seen=now()-interval '6 seconds' where id=$1", [callId]);
  await db.query("update public.siesie_calls set accepted_at=now()-interval '300 seconds',ended_at=now(),caller_seen=now()-interval '200 seconds',callee_seen=now()-interval '2 seconds' where id=$1", [disconnectedId]);
  const history = async (who) => (await call(who, 'history', { conversationId: c.id })).calls;
  const mine = await history('customer');
  assert.equal(mine.length, 4); assert.deepEqual(mine.map(h => h.state), ['ended', 'declined', 'ended', 'missed'], 'Newest first (the missed call was backdated above)');
  const byId = Object.fromEntries(mine.map(h => [h.id, h]));
  assert.equal(byId[callId].outgoing, true); assert.equal(byId[callId].mode, 'video'); assert.equal(byId[callId].seconds, 120);
  assert.equal(byId[disconnectedId].outgoing, false); assert.equal(byId[disconnectedId].seconds, 103, 'A dropped call stops at the last heartbeat plus 3 seconds');
  assert.equal(byId[missedId].seconds, null); assert.equal(byId[reverseId].state, 'declined');
  assert.equal((await history('worker')).find(h => h.id === callId).outgoing, false, 'Direction is from the viewer');
  await assert.rejects(call('other', 'history', { conversationId: c.id }), /unavailable/);
  await assert.rejects(call('admin', 'history', { conversationId: c.id }), /customer or worker/);
  pass('Calls show Calling until the other device rings; history lists both sides\' calls with honest durations; missed calls link to the chat');
  await assert.rejects(action('customer', 'settings', { commissionPct: 0, confirmWindowHours: 24 }), /Admin/);
  assert.equal((await snapshot('customer')).settings.commissionPct, 5, 'A new database starts at 5%');
  await action('admin', 'settings', { commissionPct: 12, confirmWindowHours: 72 });
  assert.equal((await snapshot('customer')).settings.commissionPct, 12);
  await action('worker', 'read_notices', { userId: ids.customer });
  assert.ok((await snapshot('worker')).notices.every(n => n.read));
  assert.ok((await snapshot('customer')).notices.some(n => !n.read));
  pass('Admin settings and per-user notification updates are restricted');

  // ── Hardening (202611130001_hardening.sql, 202611130002_money_checks.sql) ──
  const service = async (sql, params = []) => db.transaction(async (tx) => { await tx.exec('set local role service_role'); return (await tx.query(sql, params)).rows; });
  const throttle = async (key, seconds) => (await service('select public.siesie_throttle($1,$2) as ok', [key, seconds]))[0].ok;
  assert.equal(await throttle('payouts:test', 60), true);
  assert.equal(await throttle('payouts:test', 60), false, 'A second use inside the window is refused');
  assert.equal(await throttle('payouts:other', 60), true, 'Keys are independent');
  await db.query("update public.siesie_throttles set at=now()-interval '61 seconds' where key='payouts:test'");
  assert.equal(await throttle('payouts:test', 60), true, 'The window reopens');
  await assert.rejects(as('customer', "select public.siesie_throttle('payouts:test',60)"), /permission denied/);
  await assert.rejects(as('customer', 'select * from public.siesie_throttles'), /permission denied/);

  const request = (n) => action('customer', 'request_booking', { ...booking, id: `SS-LIMIT${String(n).padStart(4, '0')}-0001` });
  let made = Number((await db.query('select count(*)::int as n from public.siesie_jobs where customer_id=$1', [ids.customer])).rows[0].n);
  let next = 0;
  for (let i = 0; i < 10; i++) { await request(++next); made++; }
  await assert.rejects(request(++next), /10 requests waiting for a reply/);
  await action('customer', 'cancel', { jobId: 'SS-LIMIT0001-0001' });
  await request(++next); made++;
  // Withdrawing and re-sending cannot be used to get around the hourly limit.
  while (made < 30) { const id = `SS-LIMIT${String(next).padStart(4, '0')}-0001`; await action('customer', 'cancel', { jobId: id }); await request(++next); made++; }
  await action('customer', 'cancel', { jobId: `SS-LIMIT${String(next).padStart(4, '0')}-0001` });
  await assert.rejects(request(++next), /lot of booking requests/);
  await db.query("update public.siesie_jobs set created_at=now()-interval '2 hours' where customer_id=$1", [ids.customer]);
  await db.query("update public.siesie_jobs set status='cancelled' where customer_id=$1 and status='requested'", [ids.customer]);
  await request(++next);

  for (let i = 0; i < 29; i++) await chat('customer', `/conversations/${c.id}/messages`, { body: `Quick message ${i}`, clientId: `burst-${i}` });
  await assert.rejects(chat('customer', `/conversations/${c.id}/messages`, { body: 'One too many', clientId: 'burst-over' }), /very quickly/);
  assert.equal((await chat('customer', `/conversations/${c.id}/messages`, { body: 'Hello from a customer', clientId: 'retry-1' })).message.id, message.id, 'Retrying a sent message is never rate limited');
  assert.equal((await chat('worker', `/conversations/${c.id}/messages`, { body: 'The limit is per sender', clientId: 'other-side' })).message.senderId, ids.worker);
  await db.query("update public.siesie_messages set created_at=now()-interval '2 minutes' where sender_id=$1", [ids.customer]);
  await chat('customer', `/conversations/${c.id}/messages`, { body: 'Back to normal', clientId: 'burst-after' });
  assert.equal((await chat('customer', `/conversations/${c.id}/messages`, null, 0, 100)).messages.length, 33, 'Reading still returns every message');
  pass('Throttles, booking requests and messages are rate limited per account; retries and the other person are unaffected');

  await db.query("insert into public.siesie_notices(user_id,text,created_at) select $1,'Notice '||g,now()-make_interval(secs=>150-g) from generate_series(1,150) g", [ids.other]);
  assert.equal((await snapshot('other')).notices.length, 100, 'The snapshot returns the 100 most recent notices');
  assert.equal((await snapshot('other')).notices[0].text, 'Notice 150');
  const paid = (id, extra) => db.query('insert into public.siesie_jobs(id,customer_id,worker_id,status,data) values($1,$2,$3,$4,$5)', [id, ids.other, ids.worker, 'closed', JSON.stringify({
    title: 'Finished job', service: 'tiling', area: 'East Legon', events: [], quote: { amount: 200, commissionPct: 10 }, payment: { reference: 'sie_' + id.toLowerCase(), amount: 200 }, ...extra
  })]);
  await paid('SS-STATS0001-0001', { payout: { gross: 200, commission: 20, net: 180, status: 'sent' }, customerReview: { rating: 5, text: 'Great' } });
  await paid('SS-STATS0002-0001', { refund: { amount: 200 }, dispute: { resolution: { outcome: 'refund', toWorker: 0, toCustomer: 200 } }, customerReview: { rating: 1, text: 'No show' } });
  const stats = (await snapshot('admin')).workers.find((w) => w.id === ids.worker);
  assert.equal(stats.jobsDone, 1, 'A job refunded in full is not a job done');
  assert.equal(stats.reviewCount, 2); assert.equal(stats.rating, 3);
  assert.equal(stats.serviceRadiusKm, 15); assert.equal(stats.serviceCenter.lat, 5.64, 'Public coordinates stay coarsened');
  assert.equal((await snapshot('other')).workers.find((w) => w.id === ids.worker).ghanaCard, null, 'Identity documents stay private');
  pass('Snapshots stay bounded; a job refunded in full is not counted as done, and profiles keep the same fields');

  const edit = (id, sql) => db.query(`update public.siesie_jobs set ${sql} where id=$1`, [id]);
  await assert.rejects(edit('SS-STATS0001-0001', `data=jsonb_set(data,'{payout,net}','999')`), /siesie_jobs_payout_amounts/);
  await assert.rejects(edit('SS-STATS0001-0001', `data=jsonb_set(data,'{payout,gross}','250')`), /siesie_jobs_payout_amounts/);
  await assert.rejects(edit('SS-STATS0001-0001', `data=jsonb_set(data,'{payment,amount}','150')`), /siesie_jobs_payment_amount/);
  await assert.rejects(edit('SS-STATS0002-0001', `data=jsonb_set(data,'{refund,amount}','201')`), /siesie_jobs_refund_amount/);
  await assert.rejects(edit('SS-STATS0001-0001', `data=jsonb_set(data,'{quote,amount}','0')`), /siesie_jobs_(quote|payment)_amount/);
  await assert.rejects(edit(jid, `status='in_progress'`), /siesie_jobs_paid_states/);
  await assert.rejects(edit('SS-STATS0002-0001', `data=jsonb_set(data,'{payment,reference}','"sie_ss-stats0001-0001"')`), /siesie_jobs_payment_reference/);
  await edit('SS-STATS0001-0001', `data=jsonb_set(data,'{payout}',data->'payout'||'{"manual":true,"reference":"MP1.ABC"}')`);
  await paid('SS-STATS0003-0001', { payout: { gross: 200, commission: 20, net: 180, status: 'queued' } });
  await assert.rejects(edit('SS-STATS0003-0001', `data=jsonb_set(data,'{payout}',data->'payout'||'{"manual":true,"reference":"mp1.abc"}')`), /siesie_jobs_manual_payout_reference/);
  pass('The database refuses amounts that do not add up, unpaid work, and payments or transfers recorded twice');

  const staleCall = crypto.randomUUID(), oldCall = crypto.randomUUID();
  await db.query("insert into public.siesie_calls(id,conversation_id,caller_id,callee_id,mode,caller_device,created_at) values($1,$2,$3,$4,'voice',$5,now()-interval '3 hours')", [staleCall, c.id, ids.customer, ids.worker, crypto.randomUUID()]);
  await db.query("insert into public.siesie_call_signals(call_id,sender_id,client_id,kind,payload) values($1,$2,$3,'offer','{}')", [staleCall, ids.customer, crypto.randomUUID()]);
  await db.query("insert into public.siesie_calls(id,conversation_id,caller_id,callee_id,mode,state,caller_device,created_at) values($1,$2,$3,$4,'voice','ended',$5,now()-interval '100 days')", [oldCall, c.id, ids.customer, ids.worker, crypto.randomUUID()]);
  await db.query("insert into public.siesie_notices(user_id,text,read,created_at) values($1,'Old and read',true,now()-interval '100 days'),($1,'Old but unread',false,now()-interval '100 days'),($1,'Ancient',false,now()-interval '400 days')", [ids.customer]);
  await assert.rejects(as('customer', 'select public.siesie_maintenance()'), /permission denied/);
  const cleaned = (await service('select public.siesie_maintenance() as result'))[0].result;
  assert.equal(cleaned.callsClosed, 1); assert.ok(cleaned.callSignals >= 1); assert.equal(cleaned.calls, 1); assert.equal(cleaned.notices, 2);
  assert.equal((await db.query('select state from public.siesie_calls where id=$1', [staleCall])).rows[0].state, 'missed');
  assert.equal((await db.query('select count(*)::int as n from public.siesie_calls where id=$1', [oldCall])).rows[0].n, 0);
  const kept = (await db.query('select text from public.siesie_notices where user_id=$1', [ids.customer])).rows.map((r) => r.text);
  assert.ok(kept.includes('Old but unread')); assert.ok(!kept.includes('Old and read')); assert.ok(!kept.includes('Ancient'));
  assert.equal((await db.query('select count(*)::int as n from public.siesie_jobs')).rows[0].n > 30, true, 'Bookings are never removed');
  pass('Retention clears finished calls, old notices and nothing else; only the service role can run it');

  const avatarPath = `${ids.customer}/avatar/${crypto.randomUUID()}.jpeg`;
  const avatar = `storage://siesie-private/${avatarPath}`;
  const profile = (who, input) => as(who, 'select public.siesie_update_profile($1::jsonb) as result', [JSON.stringify(input)]);
  const self = async (who = 'customer') => (await snapshot(who)).customers.find((x) => x.id === ids.customer);
  await as('customer', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [avatarPath]);
  await assert.rejects(as('customer', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.other}/avatar/forged.jpeg`]), /row-level security/);
  await assert.rejects(as('customer', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.customer}/elsewhere/photo.jpeg`]), /row-level security/);
  await profile('customer', { name: '  Ama   Owusu ', phone: '+233 24 412 3456', area: 'Osu', avatar });
  const saved = await self();
  assert.equal(saved.name, 'Ama Owusu'); assert.equal(saved.phone, '0244123456'); assert.equal(saved.area, 'Osu'); assert.equal(saved.avatar, avatar);
  assert.equal((await self('worker')).avatar, avatar, 'A worker the customer has a booking with sees their photo');
  assert.equal((await self('admin')).avatar, avatar);
  assert.equal((await snapshot('other')).customers.some((x) => x.id === ids.customer), false, 'Other customers never see them');
  const canLoad = async (who) => (await as(who, "select count(*)::int as n from storage.objects where bucket_id='siesie-private' and name=$1", [avatarPath]))[0].n;
  assert.deepEqual([await canLoad('customer'), await canLoad('worker'), await canLoad('admin'), await canLoad('other')], [1, 1, 1, 0], 'Only the owner, their worker and admins can load the file');
  await profile('customer', { name: 'Ama Owusu', phone: '0244123456', area: 'Osu' });
  assert.equal((await self()).avatar, avatar, 'Leaving the photo out keeps it');
  await profile('customer', { area: 'Labone' });
  assert.deepEqual([(await self()).name, (await self()).phone, (await self()).area], ['Ama Owusu', '0244123456', 'Labone'], 'Fields left out keep their values');
  const valid = { name: 'Ama Owusu', phone: '0244123456', area: 'Osu' };
  await assert.rejects(profile('customer', { ...valid, avatar: `storage://siesie-private/${ids.other}/avatar/${crypto.randomUUID()}.jpeg` }), /Upload your photo/);
  await assert.rejects(profile('customer', { ...valid, avatar: `storage://siesie-private/${ids.customer}/avatar/${crypto.randomUUID()}.jpeg` }), /Upload your photo/);
  await assert.rejects(profile('customer', { ...valid, avatar: 'https://example.com/me.jpg' }), /Upload your photo/);
  await assert.rejects(profile('customer', { ...valid, name: 'A' }), /full name/);
  await assert.rejects(profile('customer', { ...valid, phone: '12345' }), /Ghana mobile/);
  await assert.rejects(profile('customer', { ...valid, role: 'admin' }), /Unexpected profile field/);
  await assert.rejects(profile('worker', { name: 'Real Worker', phone: '0241000003', area: 'East Legon' }), /Unexpected profile field/, 'Workers change only their photo here');
  await assert.rejects(profile('admin', { avatar: null }), /Customer or worker access/);
  await assert.rejects(profile(null, valid), /permission denied/);
  await assert.rejects(profile('customer', { ...valid, name: '<>' }), /full name/, 'Markup characters are removed before the length check');
  await profile('customer', { ...valid, avatar: null });
  assert.equal((await self()).avatar, undefined, 'null removes the photo');
  await as('customer', "delete from storage.objects where bucket_id='siesie-private' and name=$1", [avatarPath]);
  assert.equal((await db.query("select count(*)::int as n from storage.objects where name=$1", [avatarPath])).rows[0].n, 0, 'Owners can delete their old photo');
  // Professionals: only their photo, kept in their own folder of the public bucket, shown with their profile.
  const proPath = `${ids.worker}/avatar/${crypto.randomUUID()}.webp`;
  const proAvatar = `storage://siesie-portfolio/${proPath}`;
  const proPhoto = async (who) => (await snapshot(who)).workers.find((w) => w.id === ids.worker)?.avatar;
  await assert.rejects(as('worker', "insert into storage.objects(bucket_id,name) values('siesie-portfolio',$1)", [`${ids.customer}/avatar/forged.webp`]), /row-level security/);
  await assert.rejects(profile('worker', { avatar: proAvatar }), /Upload your photo/, 'Only a file they uploaded');
  await as('worker', "insert into storage.objects(bucket_id,name) values('siesie-portfolio',$1)", [proPath]);
  await assert.rejects(profile('worker', { avatar: `storage://siesie-private/${ids.worker}/avatar/${crypto.randomUUID()}.jpeg` }), /Upload your photo/, 'A worker photo lives in the public bucket');
  await assert.rejects(profile('customer', { avatar: proAvatar }), /Upload your photo/, 'Nobody can use someone else\'s photo');
  assert.equal(await proPhoto('worker'), undefined);
  await profile('worker', { avatar: proAvatar });
  assert.deepEqual([await proPhoto('worker'), await proPhoto('customer'), await proPhoto('admin')], [proAvatar, proAvatar, proAvatar]);
  await profile('worker', { avatar: null });
  assert.equal(await proPhoto('customer'), undefined, 'Removing it removes it for everyone');
  await as('worker', "delete from storage.objects where bucket_id='siesie-portfolio' and name=$1", [proPath]);
  assert.equal((await db.query("select count(*)::int as n from storage.objects where name=$1", [proPath])).rows[0].n, 0, 'Workers can delete their old photo');
  pass('Customers edit their own name, phone, area and photo, seen only by them, their workers and admins; workers set their own public photo; each photo must be the person\'s own upload');

  // Photos of past work: 5 at most however they are added, removed only by the worker they belong to, files included.
  const workPhoto = (n, who = 'worker') => ({ id: `ph_${n}`, caption: '', src: `storage://siesie-portfolio/${ids[who]}/portfolio/${n}.jpeg` });
  const portfolio = async (who) => (await snapshot(who)).workers.find((w) => w.id === ids.worker).portfolio.map((p) => p.id);
  const removeWork = (who, id) => as(who, 'select public.siesie_remove_portfolio_photo($1)', [id]);
  await assert.rejects(action('worker', 'portfolio', { workerId: ids.worker, photo: workPhoto(1) }), /Upload your photos/, 'Only a file they uploaded');
  for (let n = 1; n <= 6; n++) await as('worker', "insert into storage.objects(bucket_id,name) values('siesie-portfolio',$1)", [`${ids.worker}/portfolio/${n}.jpeg`]);
  for (let n = 1; n <= 5; n++) await action('worker', 'portfolio', { workerId: ids.worker, photo: workPhoto(n) });
  await assert.rejects(action('worker', 'portfolio', { workerId: ids.worker, photo: workPhoto(6) }), /up to 5 photos/);
  assert.deepEqual(await portfolio(null), ['ph_5', 'ph_4', 'ph_3', 'ph_2', 'ph_1'], 'Visitors see all five, newest first');
  await removeWork('otherWorker', 'ph_3'); await removeWork('customer', 'ph_3'); await removeWork('worker', 'ph_unknown');
  assert.equal((await portfolio(null)).length, 5, 'Nobody can remove another worker\'s photo');
  await assert.rejects(removeWork(null, 'ph_3'), /permission denied/);
  await removeWork('worker', 'ph_3');
  assert.deepEqual(await portfolio(null), ['ph_5', 'ph_4', 'ph_2', 'ph_1'], 'The rest keep their order');
  await as('otherWorker', "delete from storage.objects where bucket_id='siesie-portfolio'");
  const workFiles = async () => (await db.query("select count(*)::int as n from storage.objects where bucket_id='siesie-portfolio' and name like $1", [`${ids.worker}/portfolio/%`])).rows[0].n;
  assert.equal(await workFiles(), 6, 'Nobody can delete another worker\'s files');
  await as('worker', "delete from storage.objects where bucket_id='siesie-portfolio' and name=$1", [`${ids.worker}/portfolio/3.jpeg`]);
  assert.equal(await workFiles(), 5, 'Workers can delete the file of a photo they removed');
  await action('worker', 'portfolio', { workerId: ids.worker, photo: workPhoto(6) });
  // Someone who had more before the limit keeps them, can still save and remove, and can't add.
  await db.exec('alter table public.siesie_workers disable trigger siesie_workers_portfolio_limit');
  await db.query("update public.siesie_workers set data=jsonb_set(data,'{portfolio}',$1::jsonb) where id=$2", [JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((n) => workPhoto(n))), ids.worker]);
  await db.exec('alter table public.siesie_workers enable trigger siesie_workers_portfolio_limit');
  await db.query("update public.siesie_workers set data=data||'{\"yearsExperience\":5}' where id=$1", [ids.worker]);
  await assert.rejects(action('worker', 'portfolio', { workerId: ids.worker, photo: workPhoto(6) }), /up to 5 photos/);
  await removeWork('worker', 'ph_7');
  assert.equal((await portfolio(null)).length, 6);
  for (let n = 1; n <= 6; n++) await removeWork('worker', `ph_${n}`);
  assert.deepEqual(await portfolio('worker'), []);
  pass('Workers show up to 5 photos of their work, and only they can remove them or delete the files');

  // Siesie Assistant: a job marked done opens a check-in while the payment is held; answers arrive through the service role.
  const paidJob = (id, title) => db.query('insert into public.siesie_jobs(id,customer_id,worker_id,status,data) values($1,$2,$3,$4,$5)', [id, ids.other, ids.worker, 'in_progress', JSON.stringify({
    title, service: 'plumbing', area: 'East Legon', events: [], quote: { amount: 300, commissionPct: 10 }, payment: { reference: 'sie_' + id.toLowerCase(), amount: 300 }
  })]);
  const setStatus = (id, next, extra = {}) => db.query('update public.siesie_jobs set status=$2,data=data||$3::jsonb where id=$1', [id, next, JSON.stringify(extra)]);
  await paidJob('SS-FEEDBK01-0001', 'Fix the kitchen tap'); await paidJob('SS-FEEDBK02-0001', 'Unblock the shower'); await paidJob('SS-FEEDBK03-0001', 'Replace the cistern');
  await setStatus('SS-FEEDBK01-0001', 'completed', { confirmBy: new Date(Date.now() + 48 * 3600_000).toISOString() });
  const thread = async (who = 'other') => (await as(who, "select public.siesie_assistant('thread') as result"))[0].result;
  let t1 = await thread();
  assert.equal(t1.messages.length, 1); assert.equal(t1.messages[0].sender, 'assistant');
  assert.equal(t1.messages[0].body, 'Hi other! 👋 Real has finished “Fix the kitchen tap”. How well did Real do the job?', 'Word for word with openingMessages()');
  assert.equal(t1.messages[0].prompt.kind, 'rating');
  await setStatus('SS-FEEDBK02-0001', 'completed');
  t1 = await thread();
  assert.equal(t1.messages.length, 1, 'One conversation at a time: the second booking waits');
  assert.deepEqual(t1.feedback.map((f) => f.status), ['open', 'queued']);
  const [open, queued] = t1.feedback;
  await assert.rejects(as('worker', "select public.siesie_assistant('thread')"), /Customer access/);
  await assert.rejects(as('other', "select public.siesie_assistant_service('load',$1::jsonb)", [JSON.stringify({ customerId: ids.other, feedbackId: open.id })]), /permission denied/);
  const svc = async (name, input) => (await service('select public.siesie_assistant_service($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result;
  const loaded = await svc('load', { customerId: ids.other, feedbackId: open.id });
  assert.deepEqual([loaded.state.step, loaded.ctx.workerFirst, loaded.ctx.customerFirst, loaded.ctx.jobTitle, loaded.ctx.existingRating, loaded.ctx.money, Number(loaded.ctx.amount)], ['rating', 'Real', 'other', 'Fix the kitchen tap', null, 'held', 300]);
  await assert.rejects(svc('load', { customerId: ids.customer, feedbackId: open.id }), /unavailable/, "Someone else's conversation");
  await assert.rejects(svc('load', { customerId: ids.worker, feedbackId: open.id }), /Customer access/, 'Only customers have a thread');
  const rate = {
    customerId: ids.other, feedbackId: open.id, expectedStep: 'rating', clientId: 'answer-1', echo: '★★☆☆☆ 2 out of 5',
    patch: { step: 'issue', status: 'open', rating: 2, sentiment: 'negative', answers: {} }, review: 2,
    messages: [{ body: "I'm sorry it didn't go well." }, { body: 'What went wrong?', prompt: { step: 'issue', kind: 'choice', options: [{ value: 'unfinished', label: 'Work left unfinished' }] } }]
  };
  let applied = await svc('apply', rate);
  assert.equal(applied.messages.length, 4);
  assert.equal((await db.query("select data->'customerReview' as r from public.siesie_jobs where id='SS-FEEDBK01-0001'")).rows[0].r, null, 'While the payment is held, the stars wait for its release');
  assert.equal((await svc('apply', rate)).messages.length, 4, 'A retry with the same key changes nothing');
  await assert.rejects(svc('apply', { ...rate, clientId: 'answer-2' }), /already been answered/);
  await assert.rejects(svc('apply', { ...rate, clientId: 'answer-2b', expectedStep: 'issue', patch: { step: 'teleport', status: 'open', answers: {} } }), /check constraint/, 'Only known steps');
  // The customer holds the payment from the thread: the booking's own dispute action, and the thread hears about it.
  await action('other', 'dispute', { jobId: 'SS-FEEDBK01-0001', reason: 'unfinished', details: 'The tap still drips after the visit.', evidence: [] });
  t1 = await thread();
  assert.match(t1.messages.at(-1).body, /^Payment on hold\. Our team will review “Fix the kitchen tap” before any money moves/);
  await svc('apply', {
    ...rate, clientId: 'answer-3', expectedStep: 'issue', echo: 'Work left unfinished', review: undefined,
    patch: { step: 'details', status: 'open', answers: { issue: 'unfinished' } }, messages: [{ body: 'Tell us what happened.', prompt: { step: 'details', kind: 'text', placeholder: '', required: true } }]
  });
  applied = await svc('apply', {
    ...rate, clientId: 'answer-4', expectedStep: 'details', echo: 'The tap still drips.', review: undefined,
    patch: { step: 'done', status: 'done', answers: { issue: 'unfinished', details: 'The tap still drips.', flagged: { category: 'unfinished', urgency: 'normal' } }, sentiment: 'negative' },
    messages: [{ body: 'Thank you. This booking is already with our team for review.' }]
  });
  assert.match(applied.messages.at(-1).body, /How well did Real do the job\?/, 'The waiting booking gets its turn');
  assert.deepEqual(applied.feedback.map((f) => [f.id, f.status]), [[queued.id, 'open']]);
  await assert.rejects(svc('apply', { ...rate, clientId: 'answer-5', expectedStep: 'done' }), /already been answered/, 'A finished conversation takes no more answers');
  // The second booking: five stars while held, then the customer releases the payment and the stars go up with it.
  await svc('apply', {
    customerId: ids.other, feedbackId: queued.id, expectedStep: 'rating', clientId: 'answer-6', echo: '★★★★★ 5 out of 5', review: 5,
    patch: { step: 'tidiness', status: 'open', rating: 5, sentiment: 'positive', answers: {} }, messages: [{ body: 'Brilliant, thank you!' }]
  });
  await action('other', 'confirm', { jobId: 'SS-FEEDBK02-0001' });
  const releasedJob = (await db.query("select data from public.siesie_jobs where id='SS-FEEDBK02-0001'")).rows[0].data;
  assert.equal(releasedJob.customerReview.rating, 5, 'Releasing the payment posts the stars');
  assert.ok(releasedJob.events.some((e) => e.text === 'Review posted'));
  assert.ok((await snapshot('worker')).notices.some((n) => n.text === 'Review posted' && n.jobId === 'SS-FEEDBK02-0001'));
  assert.equal((await thread()).messages.at(-1).body, "Payment released: GH₵ 300.00 is on its way to Real. Your stars are on Real's profile.");
  await assert.rejects(action('other', 'review', { jobId: 'SS-FEEDBK02-0001', rating: 1, text: 'again' }), /already reviewed/, 'One rating per booking');
  // A job whose inspection window closes on its own.
  await setStatus('SS-FEEDBK03-0001', 'completed');
  await setStatus('SS-FEEDBK03-0001', 'confirmed', { autoConfirmed: true });
  assert.equal((await svc('load_job', { customerId: ids.other, jobId: 'SS-FEEDBK03-0001' })).state.status, 'queued', 'Still waiting its turn: no lines in the thread yet');
  // Payments and free text: the customer's line and the reply, saved once.
  const inbox = await svc('inbox', { customerId: ids.other });
  assert.equal(inbox.customerFirst, 'other');
  assert.deepEqual(inbox.jobs.filter((j) => j.id.startsWith('SS-FEEDBK')).map((j) => [j.id, j.status, Number(j.amount), j.workerFirst]).sort(), [['SS-FEEDBK01-0001', 'disputed', 300, 'Real'], ['SS-FEEDBK02-0001', 'confirmed', 300, 'Real'], ['SS-FEEDBK03-0001', 'confirmed', 300, 'Real']]);
  const say = { customerId: ids.other, clientId: 'say-1', echo: 'Check my escrow status', messages: [{ body: "Here's where your money is:" }] };
  const before = (await thread()).messages.length;
  await svc('say', say); await svc('say', say);
  t1 = await thread();
  assert.equal(t1.messages.length, before + 2, 'A retried question is saved once');
  assert.deepEqual(t1.messages.slice(-2).map((m) => [m.sender, m.feedbackId ?? null]), [['customer', null], ['assistant', null]]);
  await assert.rejects(svc('say', { ...say, clientId: 'say-2', messages: Array.from({ length: 7 }, () => ({ body: 'x' })) }), /Invalid answer/);
  // Reporting a problem on a released booking reopens it; once the money has gone, the problem becomes a support case.
  await assert.rejects(svc('load_job', { customerId: ids.customer, jobId: 'SS-FEEDBK02-0001' }), /paid bookings/, "Someone else's booking");
  const report = {
    customerId: ids.other, jobId: 'SS-FEEDBK02-0001', clientId: 'report-1', echo: 'Report a problem with “Unblock the shower”',
    patch: { step: 'issue', status: 'open', answers: { reported: true } }, messages: [{ body: 'What went wrong?', prompt: { step: 'issue', kind: 'choice', options: [] } }]
  };
  await assert.rejects(svc('report', report), /open question/, 'The second check-in is still open');
  await svc('apply', {
    customerId: ids.other, feedbackId: queued.id, expectedStep: 'tidiness', clientId: 'answer-7', echo: 'Yes, spotless',
    patch: { step: 'done', status: 'done', answers: { tidiness: 'spotless' } }, messages: [{ body: 'Thanks!' }]
  });
  const third = (await thread()).feedback.find((f) => f.jobId === 'SS-FEEDBK03-0001');
  await svc('apply', {
    customerId: ids.other, feedbackId: third.id, expectedStep: 'rating', clientId: 'answer-8', echo: '★★★★☆ 4 out of 5', review: 4,
    patch: { step: 'done', status: 'done', rating: 4, answers: {} }, messages: [{ body: 'Thanks!' }]
  });
  assert.equal((await db.query("select data->'customerReview'->>'rating' as r from public.siesie_jobs where id='SS-FEEDBK03-0001'")).rows[0].r, '4', 'Stars given after the release are posted straight away');
  applied = await svc('report', report);
  assert.equal((await svc('report', report)).messages.length, applied.messages.length, 'A retried report changes nothing');
  assert.equal(applied.feedback.find((f) => f.id === queued.id)?.step, 'issue', 'The same conversation reopens at "what went wrong?"');
  await svc('apply', { customerId: ids.other, feedbackId: queued.id, expectedStep: 'issue', clientId: 'answer-9', echo: 'Work left unfinished', patch: { step: 'details', status: 'open', answers: { issue: 'unfinished' } }, messages: [] });
  applied = await svc('apply', {
    customerId: ids.other, feedbackId: queued.id, expectedStep: 'details', clientId: 'answer-10', echo: 'The drain is blocked again.',
    patch: { step: 'done', status: 'done', answers: { details: 'The drain is blocked again.' } }, messages: [{ body: "Thank you for telling us. We'll take it from here." }],
    supportCase: { category: 'unfinished', summary: 'The drain is blocked again.', urgency: 'normal' }
  });
  assert.ok(applied.messages.some((m) => /^I've opened support case SC-[A-Z0-9]{6}\. Our support team will contact you within one working day\.$/.test(m.body)));
  const caseRow = (await snapshot('admin')).supportCases.find((s) => s.feedbackId === queued.id);
  assert.equal(caseRow.status, 'open'); assert.equal(caseRow.category, 'unfinished'); assert.equal(caseRow.jobId, 'SS-FEEDBK02-0001');
  assert.ok((await snapshot('admin')).notices.some((n) => n.link === '/admin/insights#cases' && n.text.includes(caseRow.reference)));
  assert.deepEqual((await snapshot('worker')).feedback, [], 'Workers never see what customers wrote'); assert.deepEqual((await snapshot('worker')).supportCases, []);
  assert.deepEqual((await snapshot('customer')).supportCases, [], 'Nor do other customers');
  const own = await snapshot('other');
  assert.equal(own.feedback.length, 3); assert.equal(own.supportCases.length, 1);
  assert.equal(own.feedback.find((f) => f.id === open.id).answers.details, 'The tap still drips.');
  const resolve = (who, input) => as(who, "select public.siesie_assistant('resolve_case',$1::jsonb) as result", [JSON.stringify(input)]);
  await assert.rejects(resolve('other', { caseId: caseRow.id, resolution: 'Fixed by the customer themselves.' }), /Admin access/);
  await assert.rejects(resolve('admin', { caseId: caseRow.id, resolution: 'ok' }), /10–1,000/);
  await resolve('admin', { caseId: caseRow.id, resolution: 'Plumber returned on Tuesday and cleared the trap.' });
  await assert.rejects(resolve('admin', { caseId: caseRow.id, resolution: 'Plumber returned on Tuesday and cleared the trap.' }), /already resolved/);
  assert.ok((await snapshot('other')).notices.some((n) => n.text.startsWith(`Siesie support resolved your case ${caseRow.reference} about “Unblock the shower”: Plumber returned`)));
  await svc('report', { ...report, clientId: 'report-2' });
  await svc('apply', {
    customerId: ids.other, feedbackId: queued.id, expectedStep: 'issue', clientId: 'answer-11', echo: 'Something else', patch: { step: 'done', status: 'done', answers: {} }, messages: [],
    supportCase: { category: 'other', summary: 'It happened a third time.', urgency: 'normal' }
  });
  assert.equal((await snapshot('admin')).supportCases.filter((s) => s.feedbackId === queued.id).length, 2, 'After a case is resolved, a new report can open another');
  await as('other', "select public.siesie_assistant('read')");
  assert.ok((await thread()).messages.every((m) => m.readAt), 'Reading the thread marks it read');
  await assert.rejects(as(null, "select public.siesie_assistant('thread')"), /permission denied/);
  pass('Siesie Assistant checks in when a job is done (one at a time) while the payment is held; releasing posts the stars, holds and releases reach the thread, reports reopen a booking, answers go through the service role only, and only the customer and admins see them');
  // Home care: My Trusted Pros, the Home To-Do list, reminders (from a check-in or set by hand) and recognition tiers.
  const home = async (who, name, input = {}) => (await as(who, 'select public.siesie_home($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result;
  await assert.rejects(home('worker', 'save_pro', { workerId: ids.worker }), /Customer access/);
  await assert.rejects(home(null, 'save_pro', { workerId: ids.worker }), /permission denied/);
  await home('other', 'save_pro', { workerId: ids.worker, saved: true }); await home('other', 'save_pro', { workerId: ids.worker, saved: true });
  assert.deepEqual((await snapshot('other')).savedPros.map((s) => s.workerId), [ids.worker], 'Saving twice keeps one');
  assert.deepEqual((await snapshot('customer')).savedPros, [], "Another customer's saved workers stay private");
  await assert.rejects(home('other', 'save_pro', { workerId: '20000000-0000-4000-8000-000000000099', saved: true }), /verified worker/);
  await home('other', 'save_pro', { workerId: ids.worker, saved: false });
  assert.deepEqual((await snapshot('other')).savedPros, []);
  const todoId = await home('other', 'todo_add', { title: '  Fix the guest bathroom tap ', service: 'plumbing' });
  await assert.rejects(home('other', 'todo_add', { title: 'x' }), /up to 120/);
  await assert.rejects(home('other', 'todo_add', { title: 'Paint the hall', service: 'rocket_science' }), /service from the list/);
  await home('other', 'todo_update', { id: todoId, status: 'done' });
  const todo = (await snapshot('other')).todos.find((t) => t.id === todoId);
  assert.deepEqual([todo.title, todo.service, todo.status, !!todo.doneAt], ['Fix the guest bathroom tap', 'plumbing', 'done', true]);
  await assert.rejects(home('customer', 'todo_update', { id: todoId, status: 'open' }), /no longer on your list/, "Someone else's item");
  await home('other', 'todo_delete', { id: todoId });
  assert.deepEqual((await snapshot('other')).todos, []);
  // A reminder asked for in a check-in lands on the Home Care Schedule with the pro and the booking.
  const cistern = (await snapshot('other')).feedback.find((f) => f.jobId === 'SS-FEEDBK03-0001');
  await db.query(`update public.siesie_jobs set data=jsonb_set(data,'{service}','"cleaning"') where id='SS-FEEDBK03-0001'`);
  await db.query(`update public.siesie_feedback set answers=answers||'{"reminder":"2w"}' where id=$1`, [cistern.id]);
  assert.deepEqual((await snapshot('other')).reminders.map((r) => [r.service, r.cadence, r.workerId, r.jobId]), [['cleaning', '2w', ids.worker, 'SS-FEEDBK03-0001']]);
  await home('other', 'reminder_set', { service: 'cleaning', cadence: '1m' });
  await home('other', 'reminder_set', { service: 'gardening', cadence: '3m' });
  await assert.rejects(home('other', 'reminder_set', { service: 'gardening', cadence: 'daily' }), /how often/);
  let reminders = (await snapshot('other')).reminders;
  assert.deepEqual(reminders.map((r) => [r.service, r.cadence]).sort(), [['cleaning', '1m'], ['gardening', '3m']], 'One reminder per service');
  assert.equal(reminders.find((r) => r.service === 'cleaning').workerId, ids.worker, 'Changing how often keeps the worker');
  // A due reminder arrives once, in the Siesie thread with a notice, then moves to its next date.
  await db.query("update public.siesie_care_reminders set next_due=current_date-40 where service='cleaning'");
  const beforeDue = (await thread()).messages.length;
  assert.equal(await home('other', 'due'), 1); assert.equal(await home('other', 'due'), 0, 'Each reminder arrives once');
  const reminded = await thread();
  assert.equal(reminded.messages.length, beforeDue + 1);
  assert.equal(reminded.messages.at(-1).body, "Hi other! Here's the reminder you asked for: it's time to book cleaning again. Real did it last time.");
  assert.deepEqual(reminded.messages.at(-1).prompt.actions.map((a) => a.href), [`/book/${ids.worker}?again=SS-FEEDBK03-0001`, '/search?service=cleaning', '/account#home-care']);
  assert.ok((await snapshot('other')).notices.some((n) => n.text === 'Reminder: time to book cleaning again.' && n.link === '/messages/siesie'));
  assert.ok((await snapshot('other')).reminders.find((r) => r.service === 'cleaning').nextDue > new Date().toISOString().slice(0, 10), 'The next reminder is in the future');
  await home('other', 'reminder_set', { service: 'gardening', cadence: 'off' });
  assert.deepEqual((await snapshot('other')).reminders.map((r) => r.service), ['cleaning']);
  assert.deepEqual((await snapshot('worker')).reminders, [], 'Workers never see reminders');
  const known = (await snapshot('worker')).customers.find((c) => c.id === ids.other);
  assert.ok(known.completedBookings >= 2, 'A worker sees how many bookings their customer has finished (their tier)');
  pass('Customers keep their own trusted workers, to-do list and reminders; check-in answers become reminders; due reminders arrive once in the Siesie thread; workers see a customer\'s tier but none of the rest');
  // Waitlist mode: anyone can read the mode; only an admin switches it (audited); guests and
  // accounts without early access get no data and can't book; sign-ups need an invite; and
  // anyone can join the waitlist, which only admins can read.
  const platform = async (who, name, input = {}) => (await as(who, 'select public.siesie_platform($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result;
  const mode = async () => (await as(null, 'select public.siesie_mode() as m'))[0].m;
  assert.equal(await mode(), 'live');
  await assert.rejects(platform('customer', 'set_mode', { mode: 'waitlist' }), /Admin access/);
  await assert.rejects(platform('worker', 'overview'), /Admin access/);
  await assert.rejects(as(null, 'select public.siesie_platform($1,$2::jsonb)', ['set_mode', JSON.stringify({ mode: 'live' })]), /permission denied/);
  await assert.rejects(as('admin', "update public.siesie_platform_config set value='live'"), /permission denied/, 'Not even an admin writes the table directly');
  await assert.rejects(as(null, 'select * from public.siesie_platform_config'), /permission denied/);
  await assert.rejects(platform('admin', 'set_mode', { mode: 'open' }), /waitlist or live/);
  assert.deepEqual(await platform('admin', 'set_mode', { mode: 'waitlist' }), { mode: 'waitlist' });
  assert.equal(await mode(), 'waitlist');
  let overview = await platform('admin', 'overview');
  assert.equal(overview.mode, 'waitlist'); assert.equal(overview.updatedBy, 'admin');
  assert.deepEqual([overview.audit[0].action, overview.audit[0].details, overview.audit[0].actor], ['application_mode', { from: 'live', to: 'waitlist' }, 'admin']);
  const guestView = await snapshot(null);
  assert.equal(guestView.mode, 'waitlist'); assert.deepEqual(guestView.workers, []); assert.equal(guestView.session, null);
  const outsiderView = await snapshot('customer');
  assert.equal(outsiderView.session.access, false); assert.deepEqual(outsiderView.jobs, []); assert.deepEqual(outsiderView.notices, []);
  const adminView = await snapshot('admin');
  assert.equal(adminView.session.access, true); assert.equal(adminView.mode, 'waitlist'); assert.ok(adminView.jobs.length > 0, 'Admins keep the whole app');
  await assert.rejects(action('customer', 'request_booking', { ...booking, id: 'SS-WAITLIST01-0001' }), /private preview/, 'No booking without early access');
  await assert.rejects(chat('customer', '/contacts'), /private preview/, 'No chat contact enumeration without early access (CBH-02)');
  await assert.rejects(home('customer', 'save_pro', { workerId: ids.worker, saved: true }), /private preview/, 'No home-care mutations without early access (CBH-02)');
  await assert.rejects(profile('customer', { area: 'Osu' }), /private preview/, 'No profile updates without early access (CBH-02)');
  await platform('admin', 'set_access', { userId: ids.customer, access: true });
  assert.equal((await snapshot('customer')).session.access, true, 'Early access opens the app');
  assert.ok((await snapshot('customer')).jobs.length > 0);
  await assert.rejects(platform('admin', 'set_access', { userId: ids.admin, access: false }), /Admins always/);
  await platform('admin', 'set_access', { userId: ids.customer, access: false });
  // Sign-ups: refused during the waitlist unless an admin invited the email.
  await db.exec('alter table auth.users add column if not exists email text');
  await assert.rejects(db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', ['40000000-0000-4000-8000-000000000001', 'stranger@example.com', JSON.stringify({ name: 'Stranger' })]), /private preview/);
  await assert.rejects(platform('admin', 'invite', { email: 'not-an-email' }), /valid email/);
  await platform('admin', 'invite', { email: 'New.Tester@Example.com' });
  const queuedInvite = (await db.query("select kind, recipient_email, status, data from public.siesie_emails where kind='team_invite' and recipient_email='new.tester@example.com'")).rows[0];
  assert.ok(queuedInvite, 'Inviting a teammate queues a team_invite email');
  assert.equal(queuedInvite.status, 'queued');
  assert.equal(queuedInvite.data.email, 'new.tester@example.com');
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', ['40000000-0000-4000-8000-000000000002', 'new.tester@example.com', JSON.stringify({ name: 'New Tester', role: 'worker' })]);
  assert.deepEqual((await db.query("select role,early_access from public.siesie_profiles where id='40000000-0000-4000-8000-000000000002'")).rows[0], { role: 'worker', early_access: true }, 'An invited account is part of the team');
  overview = await platform('admin', 'overview');
  assert.ok(overview.invites.find((i) => i.email === 'new.tester@example.com').usedAt);
  assert.ok(overview.team.some((m) => m.name === 'New Tester'));
  // Joining the waitlist: open to anyone, checked by the database, read only by admins.
  const join = (input, ip) => db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query("select set_config('request.headers',$1,true)", [JSON.stringify({ 'x-forwarded-for': ip })]);
    return (await tx.query('select public.siesie_join_waitlist($1::jsonb) as r', [JSON.stringify(input)])).rows[0].r;
  });
  const entry = { name: 'Akosua Mensah', email: 'Akosua@Example.com', phone: '+233 24 123 4567', city: 'Accra', area: 'Osu', role: 'customer', services: ['plumbing', 'cleaning'], answer: 'A leaking kitchen tap', clientId: 'wl-1' };
  assert.deepEqual(await join(entry, '10.0.0.1'), { status: 'joined' });
  assert.deepEqual(await join(entry, '10.0.0.2'), { status: 'joined' }, 'A retried submission is recognised, not doubled');
  assert.deepEqual(await join({ ...entry, clientId: 'wl-2', email: 'someone.else@example.com' }, '10.0.0.3'), { status: 'already' }, 'Same phone: already on the list, without saying whose');
  assert.deepEqual(await join({ ...entry, clientId: 'wl-3', phone: '0209998887' }, '10.0.0.4'), { status: 'already' }, 'Same email');
  await assert.rejects(join({ ...entry, clientId: 'wl-4', email: 'bad', phone: '0241111111' }, '10.0.0.5'), /valid email/);
  await assert.rejects(join({ ...entry, clientId: 'wl-5', email: 'x@example.com', phone: '12345' }, '10.0.0.6'), /Ghana phone/);
  await assert.rejects(join({ ...entry, clientId: 'wl-6', email: 'p@example.com', phone: '0201112223', role: 'provider', services: [] }, '10.0.0.7'), /services you offer/);
  await assert.rejects(join({ ...entry, clientId: 'wl-7', email: 'q@example.com', phone: '0201112224', services: ['rocket_science'] }, '10.0.0.8'), /from the list/);
  await assert.rejects(join({ ...entry, clientId: 'wl-8', email: 'r@example.com', phone: '0201112225', city: 'Lagos' }, '10.0.0.9'), /where you are/);
  assert.deepEqual(await join({ ...entry, clientId: 'wl-9', name: 'Kojo Mensah', email: 'kojo@example.com', phone: '0551234567', role: 'provider', services: ['tiling'], experienceYears: '7', answer: '' }, '10.0.0.10'), { status: 'joined' });
  await assert.rejects(join({ ...entry, clientId: 'wl-10', email: 's@example.com', phone: '0201112226' }, '10.0.0.10'), /One moment/, 'One sign-up every few seconds from one address');
  await assert.rejects(join({ ...entry, clientId: 'wl-10b', email: 'spoof@example.com', phone: '0201112227' }, '198.51.100.99, 10.0.0.10'), /One moment/, 'Prepending a fake X-Forwarded-For IP cannot bypass the throttle (CBH-03)');
  await assert.rejects(as('customer', 'select * from public.siesie_waitlist'), /permission denied/);
  await assert.rejects(as(null, 'select * from public.siesie_waitlist'), /permission denied/);
  await assert.rejects(platform('customer', 'waitlist'), /Admin access/);
  const list = await platform('admin', 'waitlist');
  assert.deepEqual(list.map((w) => [w.email, w.phone, w.role]), [['kojo@example.com', '0551234567', 'provider'], ['akosua@example.com', '0241234567', 'customer']], 'Stored tidy: lower-case email, local phone format');
  assert.equal(list[0].experienceYears, 7);
  overview = await platform('admin', 'overview');
  assert.deepEqual([overview.waitlist.total, overview.waitlist.customers, overview.waitlist.providers], [2, 1, 1]);
  assert.ok(overview.waitlist.services.some((s) => s.service === 'plumbing' && s.count === 1));
  // Back to live: everyone's app returns, and the switch is in the audit trail.
  await platform('admin', 'set_mode', { mode: 'live' });
  assert.equal(await mode(), 'live');
  assert.ok((await snapshot('customer')).jobs.length > 0);
  assert.ok((await snapshot(null)).workers.length > 0, 'Guests see verified workers again');
  assert.deepEqual((await platform('admin', 'overview')).audit.filter((a) => a.action === 'application_mode').map((a) => a.details.to), ['live', 'waitlist']);
  pass('Waitlist mode: the mode is public and only admins switch it (audited); guests and accounts without early access get no data and cannot book; sign-ups need an invite; anyone can join the waitlist and only admins can read it');
  // Sign-up details from a script are cleaned; a phone number that isn't a Ghana mobile is refused; nobody signs up as an admin.
  await assert.rejects(db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', ['40000000-0000-4000-8000-000000000003', 'bot@example.com', JSON.stringify({ name: 'Bot', phone: '12345', role: 'customer' })]), /Ghana mobile/);
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', ['40000000-0000-4000-8000-000000000004', 'kofi@example.com', JSON.stringify({ name: ' <b>Kofi</b>\u0007   Mensah ', phone: '+233 24 912 3456', area: ' Osu<script> ', role: 'admin' })]);
  assert.deepEqual((await db.query("select role,name,phone,area from public.siesie_profiles where id='40000000-0000-4000-8000-000000000004'")).rows[0], { role: 'customer', name: 'bKofi/b Mensah', phone: '0249123456', area: 'Osuscript' });
  pass('Sign-up details are cleaned and checked by the database, whatever sends them');
  // Search telemetry: anyone adds an anonymous search; nothing personal is kept; only admins read the totals.
  const logSearch = async (who, input) => (await as(who, 'select public.siesie_log_search($1::jsonb) as ok', [JSON.stringify(input)]))[0].ok;
  assert.equal(await logSearch(null, { query: 'Leaking pipes call 024 123 4567 ama@example.com', service: 'plumbing', area: 'Osu', results: 3 }), true);
  assert.equal(await logSearch('customer', { query: 'overgrown edges', service: 'gardening', area: 'East Legon', results: 0 }), true);
  assert.equal(await logSearch(null, { query: 'Overgrown   edges', service: 'gardening', area: 'East Legon', results: 0 }), true);
  assert.equal(await logSearch(null, { query: 'socket sparking', service: 'rocket_science', area: '0241234567', results: 0 }), true, 'An unknown service or a number for a place is dropped, not the search');
  assert.equal(await logSearch(null, { query: '   ', results: 1 }), false, 'Nothing to keep');
  assert.equal(await logSearch(null, { query: 'tap', results: 'many' }), false);
  await assert.rejects(as(null, 'select * from public.siesie_search_logs'), /permission denied/);
  await assert.rejects(as('customer', 'insert into public.siesie_search_logs(query,results_count) values($1,1)', ['x']), /permission denied/);
  const searchRows = (await db.query('select query,matched_service,area,results_count from public.siesie_search_logs order by id')).rows;
  assert.deepEqual(searchRows[0], { query: 'leaking pipes call', matched_service: 'plumbing', area: 'Osu', results_count: 3 }, 'No phone number or email is kept');
  assert.deepEqual(searchRows.at(-1), { query: 'socket sparking', matched_service: null, area: null, results_count: 0 });
  await assert.rejects(as('customer', 'select public.siesie_search_insights(30)'), /Admin access/);
  await assert.rejects(as(null, 'select public.siesie_search_insights(30)'), /permission denied/);
  const demand = (await as('admin', 'select public.siesie_search_insights(30) as r'))[0].r;
  assert.deepEqual([demand.days, demand.total, demand.zero], [30, 4, 3]);
  assert.deepEqual(demand.queries[0], { query: 'overgrown edges', count: 2, zero: 2, service: 'gardening' }, 'Spacing and case do not split a search');
  assert.deepEqual(demand.unmet[0], { query: 'overgrown edges', service: 'gardening', area: 'East Legon', count: 2 });
  assert.deepEqual(demand.areas, [{ area: 'East Legon', count: 2 }]);
  assert.deepEqual(demand.services, [{ service: 'gardening', count: 2, zero: 2 }, { service: 'plumbing', count: 1, zero: 0 }]);
  pass('Search telemetry: anyone adds an anonymous search; phone numbers, emails and unknown values are never kept; only admins read the demand and where workers are missing');

  // Worker referral program: unique codes, private visibility, self-referral blocked, 3 referrals unlock Storefront QR.
  const workerSelfSnap = (await snapshot('worker')).workers.find((w) => w.id === ids.worker);
  const publicRefView = (await snapshot(null)).workers.find((w) => w.id === ids.worker);
  const customerRefView = (await snapshot('customer')).workers.find((w) => w.id === ids.worker);
  assert.match(workerSelfSnap.referralCode, /^PRO-[A-Z0-9]{6}$/, 'Worker receives an automatic PRO-XXXXXX referral code');
  assert.equal(workerSelfSnap.referralCount, 0);
  assert.deepEqual(workerSelfSnap.referredWorkers, []);
  assert.equal(publicRefView.referralCode, undefined, 'Public snapshot hides worker referral code');
  assert.equal(customerRefView.referralCount, undefined, 'Customer snapshot hides worker referral count');

  // Self-referral must never credit the worker.
  await action('worker', 'claim_worker_role', { referralCode: workerSelfSnap.referralCode });
  assert.equal((await snapshot('worker')).workers.find((w) => w.id === ids.worker).referralCount, 0, 'Self-referral is ignored');

  // 1st referral via email sign-up metadata (normalized from lowercase without hyphen).
  const refIds = {
    r1: '50000000-0000-4000-8000-000000000001',
    r2: '50000000-0000-4000-8000-000000000002',
    r3: '50000000-0000-4000-8000-000000000003',
  };
  ids.r1 = refIds.r1; ids.r2 = refIds.r2; ids.r3 = refIds.r3;
  await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [
    refIds.r1,
    JSON.stringify({ role: 'worker', name: 'Kojo Mensah', phone: '0249100001', area: 'East Legon', referralCode: workerSelfSnap.referralCode.replace('-', '').toLowerCase() }),
  ]);
  assert.equal((await snapshot('worker')).workers.find((w) => w.id === ids.worker).referralCount, 1);

  // 2nd referral via Google OAuth flow (customer -> claim_worker_role with referralCode).
  await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [
    refIds.r2,
    JSON.stringify({ role: 'customer', name: 'Esi Boateng', phone: '0249100002', area: 'Osu' }),
  ]);
  await action('r2', 'claim_worker_role', { referralCode: workerSelfSnap.referralCode });
  assert.equal((await snapshot('worker')).workers.find((w) => w.id === ids.worker).referralCount, 2);

  // Referring worker attribution cannot be overwritten once set.
  const otherWorkerCode = (await snapshot('otherWorker')).workers.find((w) => w.id === ids.otherWorker).referralCode;
  await action('r2', 'claim_worker_role', { referralCode: otherWorkerCode });
  assert.equal((await snapshot('otherWorker')).workers.find((w) => w.id === ids.otherWorker).referralCount, 0, 'Existing referral attribution is immutable');

  // 3rd referral via register_worker unlocks Storefront QR code and notifies the referrer.
  await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [
    refIds.r3,
    JSON.stringify({ role: 'worker', name: 'Nii Lartey', phone: '0249100003', area: 'Spintex' }),
  ]);
  await action('r3', 'register_worker', {
    name: 'Nii Lartey', phone: '0249100003', services: ['plumbing'], baseArea: 'Spintex', areas: ['Spintex'],
    bio: 'Reliable residential plumber for leaks, pumps, and kitchen fittings.', yearsExperience: 3,
    pricing: { mode: 'quote', from: 120, to: 450, unit: 'per job' }, availability: { days: [1, 2, 3, 4, 5], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0249100003', name: 'Nii Lartey' },
    referralCode: workerSelfSnap.referralCode,
  });
  const unlockedWorkerSnap = (await snapshot('worker')).workers.find((w) => w.id === ids.worker);
  assert.equal(unlockedWorkerSnap.referralCount, 3, '3 distinct referred workers reach the Storefront QR unlock target');
  assert.equal(unlockedWorkerSnap.referredWorkers.length, 3);
  const unlockNotices = (await db.query("select text from public.siesie_notices where user_id=$1 and text like '%Storefront QR code is now unlocked%'", [ids.worker])).rows;
  assert.equal(unlockNotices.length, 1, 'Referrer receives unlock notification on reaching 3 worker referrals');
  pass('Worker referral program assigns unique codes, blocks self-referrals, keeps attribution private and immutable, and unlocks Storefront QR at 3 referrals');

  // Admin manual verification override when the ID check doesn't go through.
  await action('admin', 'verify_worker', { workerId: ids.otherWorker, approve: false, note: 'No ID check came through yet.' });
  assert.equal((await snapshot('admin')).workers.find((w) => w.id === ids.otherWorker).verification, 'rejected');
  await assert.rejects(
    action('admin', 'verify_worker', { workerId: ids.otherWorker, approve: true, note: '' }),
    /at least 10 characters/,
    'Manual override without an ID check requires an audit note',
  );
  await assert.rejects(
    action('admin', 'verify_worker', { workerId: ids.otherWorker, approve: true, note: 'Checked Ghana Card in person.', ghanaCardNumber: 'GHA-123456789-0' }),
    /already registered/,
    'Admin override still blocks duplicate Ghana Card numbers',
  );
  await action('admin', 'verify_worker', { workerId: ids.otherWorker, approve: true, note: 'Checked Ghana Card in person at office.' });
  const overridden = (await snapshot('admin')).workers.find((w) => w.id === ids.otherWorker);
  assert.equal(overridden.verification, 'verified');
  assert.equal(overridden.ghanaCard.provider, 'manual');
  assert.equal(overridden.ghanaCard.manualOverride, true);
  // A second worker with not_submitted status can also be manually verified without placeholder ID collision.
  await action('admin', 'verify_worker', { workerId: refIds.r1, approve: true, note: 'Verified via phone and physical Ghana Card.' });
  assert.equal((await snapshot('admin')).workers.find((w) => w.id === refIds.r1).verification, 'verified');
  // Non-admins still cannot verify, and admins can revoke with a reason; audit entries are recorded.
  await assert.rejects(action('worker', 'verify_worker', { workerId: refIds.r2, approve: true, note: 'Trying self verify' }), /Admin/);
  await action('admin', 'verify_worker', { workerId: refIds.r1, approve: false, note: 'Revoking after test account check.' });
  assert.equal((await snapshot('admin')).workers.find((w) => w.id === refIds.r1).verification, 'rejected');
  const auditRows = (await db.query("select action, details from public.siesie_admin_audit where action in ('verify_worker_approve','verify_worker_decline')")).rows;
  assert.ok(auditRows.some((r) => r.action === 'verify_worker_approve' && r.details.manualOverride === true), 'Manual override approval is recorded in siesie_admin_audit');
  assert.ok(auditRows.some((r) => r.action === 'verify_worker_decline' && r.details.workerId === refIds.r1), 'Admin revoke/decline is recorded in siesie_admin_audit');
  pass('Admins can manually verify pending, declined, or unsubmitted workers when the ID check does not go through, with audit logging and duplicate-ID protection');

  // Alternate IDs (Passport & NIA Slip/Team Check), honest verification tiers, commercial credentials,
  // 4-digit arrival PIN security, and structured review tags.
  for (const who of ['r1', 'r2']) await db.query('update public.siesie_workers set data=data||$2::jsonb where id=$1', [ids[who], JSON.stringify({ services: ['tiling'] })]);
  await idFiles('r1', ['pass_front', 'pass_selfie', 'left', 'right']);
  const passport = { docKind: 'passport', documentNumber: 'g765 4321', frontPhoto: photo('r1', 'verification', 'pass_front'), ...faceCheck('r1', 'pass_selfie') };
  await assert.rejects(submitId('r1', { ...passport, docKind: 'ghana_card', documentNumber: 'GHA-123456789-0' }), /already registered/, 'One ID, one account');
  await submitId('r1', passport);
  assert.equal(await sentIdNotices('Kojo Mensah'), 1, 'Sent after being sent back: the status change tells admins, once');
  await action('admin', 'verify_worker', { workerId: ids.r1, approve: true, note: 'Passport checked cleanly.' });
  const passportCard = (await snapshot('admin')).workers.find((w) => w.id === ids.r1).ghanaCard;
  assert.equal(passportCard.number, 'G7654321'); assert.equal(passportCard.documentType, 'Passport'); assert.equal(passportCard.selfie, undefined);
  const guestPassportPro = (await snapshot(null)).workers.find((w) => w.id === ids.r1);
  assert.equal(guestPassportPro.verificationTier, 'id', 'Passport-verified worker exposes honest "id" tier publicly');
  assert.equal(guestPassportPro.ghanaCard, null, 'Private ID details remain hidden publicly');

  // NIA Slip / Team Video Check requires MoMo confirmation + selfie; exposes honest "vetted" tier publicly.
  // Without the face check (here a video call instead), an admin calls first and says so in the note.
  await idFiles('r2', ['selfie_only', 'selfie_two']);
  const niaSlip = { docKind: 'nia_slip', selfie: photo('r2', 'verification', 'selfie_only'), livenessFrames: [], liveness: { method: 'video_call' }, momoNameConfirmed: false };
  await assert.rejects(submitId('r2', niaSlip), /Mobile Money/);
  await assert.rejects(submitId('r2', { ...niaSlip, momoNameConfirmed: true, livenessFrames: [photo('r2', 'verification', 'selfie_two')] }), /face check or a video call/);
  await submitId('r2', { ...niaSlip, momoNameConfirmed: true, guarantorName: 'Kwame Boateng', guarantorPhone: '0245556677' });
  assert.equal(await sentIdNotices('Esi Boateng'), 1);
  await action('admin', 'verify_worker', { workerId: ids.r2, approve: false, note: 'The selfie is too dark, please take another.' });
  const sentBack = (await snapshot('admin')).workers.find((w) => w.id === ids.r2).ghanaCard;
  assert.equal(sentBack.selfie, undefined, 'Sending back deletes the photos too');
  assert.ok(sentBack.imagesDeletedAt);
  assert.ok((await queuedFiles()).some((f) => f.path === `${ids.r2}/verification/selfie_only.jpg` && !f.deleted_at));
  await submitId('r2', { ...niaSlip, selfie: photo('r2', 'verification', 'selfie_two'), momoNameConfirmed: true, guarantorName: 'Kwame Boateng', guarantorPhone: '0245556677' });
  await assert.rejects(action('admin', 'verify_worker', { workerId: ids.r2, approve: true, note: '' }), /video call/);
  await action('admin', 'verify_worker', { workerId: ids.r2, approve: true, note: 'Completed 2-min WhatsApp video check & MoMo match.' });
  assert.equal((await snapshot('admin')).workers.find((w) => w.id === ids.r2).ghanaCard.provider, 'siesie');
  assert.equal((await snapshot(null)).workers.find((w) => w.id === ids.r2).verificationTier, 'vetted');

  // Certified / Commercial Pro credentials stay hidden until verified and never leak document photos publicly.
  await as('worker', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.worker}/verification/ec_license.jpg`]);
  await action('worker', 'submit_credential', {
    workerId: ids.worker,
    kind: 'energy_commission',
    title: 'Energy Commission Certified Electrician',
    issuer: 'Energy Commission of Ghana',
    reference: 'EC-2026-991',
    photo: photo('worker', 'verification', 'ec_license'),
  });
  const beforeCertApprove = (await snapshot(null)).workers.find((w) => w.id === ids.worker);
  assert.equal((beforeCertApprove.credentials ?? []).length, 0, 'Pending credentials are not public');
  const pendingCred = (await snapshot('admin')).workers.find((w) => w.id === ids.worker).credentials[0];
  await assert.rejects(action('worker', 'review_credential', { workerId: ids.worker, credentialId: pendingCred.id, approve: true }), /Admin/);
  await action('admin', 'review_credential', { workerId: ids.worker, credentialId: pendingCred.id, approve: true, note: 'Checked license registry.' });
  const afterCertApprove = (await snapshot(null)).workers.find((w) => w.id === ids.worker);
  assert.equal(afterCertApprove.credentials.length, 1);
  assert.equal(afterCertApprove.credentials[0].title, 'Energy Commission Certified Electrician');
  assert.equal(afterCertApprove.credentials[0].photo, undefined, 'Private credential scan is never leaked publicly');

  // Arrival Check-in PIN privacy & validation + structured review tags.
  const pinJobId = 'SS-20261215-ARRPIN001';
  const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  await action('customer', 'request_booking', {
    id: pinJobId,
    workerId: ids.worker,
    service: 'tiling',
    title: 'Kitchen tile check-in test',
    scope: 'Replace six cracked porcelain tiles cleanly in the main kitchen area.',
    area: 'East Legon',
    address: 'East Legon, House 12',
    preferredDate: tomorrow,
    photos: [],
  });
  // Before payment, neither customer nor worker sees the arrival PIN.
  assert.equal((await snapshot('customer')).jobs.find((j) => j.id === pinJobId).arrivalPin, undefined);
  assert.equal((await snapshot('worker')).jobs.find((j) => j.id === pinJobId).arrivalPin, undefined);
  await action('worker', 'accept', { jobId: pinJobId, amount: 300, date: tomorrow, note: 'Ready at 9am.' });
  await db.query("update public.siesie_jobs set status='in_progress', data = data || jsonb_build_object('payment', jsonb_build_object('reference','ref_pin_1','amount',300,'channel','momo','network','mtn','payer','024***001','paidAt',now())) where id=$1", [pinJobId]);
  const paidForCust = (await snapshot('customer')).jobs.find((j) => j.id === pinJobId);
  const paidForWork = (await snapshot('worker')).jobs.find((j) => j.id === pinJobId);
  assert.match(paidForCust.arrivalPin, /^\d{4}$/, 'Customer sees 4-digit arrival PIN after payment');
  assert.equal(paidForWork.arrivalPin, undefined, 'Worker NEVER receives the arrival PIN in job_view');
  await assert.rejects(action('worker', 'check_in', { jobId: pinJobId, pin: '0000' === paidForCust.arrivalPin ? '9999' : '0000' }), /does not match/);
  await action('worker', 'check_in', { jobId: pinJobId, pin: paidForCust.arrivalPin });
  assert.ok((await snapshot('customer')).jobs.find((j) => j.id === pinJobId).checkedInAt, 'Check-in timestamp recorded');
  await action('worker', 'complete', { jobId: pinJobId, note: 'All tiles replaced.', photos: [] });
  await action('customer', 'confirm', { jobId: pinJobId });
  await action('customer', 'review', { jobId: pinJobId, rating: 5, text: 'Super neat work.', tags: ['on_time', 'careful', 'invalid_tag_ignored'] });
  const pubReview = (await snapshot(null)).reviews.find((r) => r.workerId === ids.worker && r.text === 'Super neat work.');
  assert.deepEqual(pubReview.tags.sort(), ['careful', 'on_time'], 'Valid review tags are saved and exposed publicly while invalid tags are dropped');
  pass('Alternate IDs, honest verification tiers, certified credentials, arrival check-in PIN, and structured review tags work securely');

  // Partner Managers: anyone applies, an admin decides, partners are credited once for the new
  // workers they bring, and earn a share of Siesie's commission when a worker's payout is sent.
  {
  const asAnon = (sql, params, ip) => db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query("select set_config('request.headers',$1,true)", [JSON.stringify({ 'x-forwarded-for': ip })]);
    return (await tx.query(sql, params)).rows[0].r;
  });
  const apply = (input, ip) => asAnon('select public.siesie_apply_partner($1::jsonb) as r', [JSON.stringify(input)], ip);
  const programme = () => asAnon('select public.siesie_partner_programme() as r', [], '10.9.0.1');
  const partner = async (who, name = 'me', input = {}) => (await as(who, 'select public.siesie_partner($1,$2::jsonb) as r', [name, JSON.stringify(input)]))[0].r;
  const partnerAdmin = async (who, name, input = {}) => (await as(who, 'select public.siesie_partner_admin($1,$2::jsonb) as r', [name, JSON.stringify(input)]))[0].r;
  const form = { name: 'Nana Yeboah', email: 'Nana@Example.com', phone: '+233 24 777 0001', businessName: 'Yeboah <b>Hardware</b>', registrationNo: 'c00 1234 5678', city: 'Tema', area: 'Community 1', workersKnown: '25', note: 'I supply tilers and plumbers.', hasOffice: true, hasSmartphone: true, freeForWorkers: true, clientId: 'pm-1' };
  assert.deepEqual(await programme(), { open: true, sharePct: 20, bonusAmount: 20, bonusAfter: 1000, commissionPct: (await snapshot('admin')).settings.commissionPct });
  await platform('admin', 'set_mode', { mode: 'waitlist' });
  for (const [change, message, ip] of [
    [{ email: 'bad' }, /valid email/], [{ phone: '123' }, /Ghana phone/], [{ registrationNo: 'abcdefgh' }, /TIN/], [{ city: 'Lagos' }, /where your business/], [{ area: '' }, /area or district/],
    [{ hasOffice: false }, /office or shop/], [{ hasSmartphone: 'yes' }, /smartphone/], [{ freeForWorkers: undefined }, /free for workers/],
  ].map((row, i) => [...row, `10.9.1.${i}`])) await assert.rejects(apply({ ...form, ...change, clientId: `bad-${ip}` }, ip), message);
  assert.deepEqual(await apply(form, '10.9.2.1'), { status: 'received' }, 'Applications are open in waitlist mode');
  assert.deepEqual(await apply(form, '10.9.2.2'), { status: 'received' }, 'A resent form is recognised');
  assert.deepEqual(await apply({ ...form, clientId: 'pm-2', email: 'other@example.com' }, '10.9.2.3'), { status: 'already' }, 'Same phone');
  assert.deepEqual(await apply({ ...form, clientId: 'pm-3', name: 'Second Person', email: 'second@example.com', phone: '0247770002' }, '10.9.2.4'), { status: 'received' });
  await assert.rejects(apply({ ...form, clientId: 'pm-4', email: 'third@example.com', phone: '0247770003' }, '10.9.2.4'), /One moment/, 'Applications are throttled by address');
  for (const table of ['settings', 'applications', 'payments', 'earnings', 'bonuses']) await assert.rejects(as('admin', `select * from public.siesie_partner_${table}`), /permission denied/);
  await assert.rejects(as('customer', 'select * from public.siesie_partners'), /permission denied/);
  await assert.rejects(partnerAdmin('customer', 'overview'), /Admin access/);
  await assert.rejects(as(null, "select public.siesie_partner_admin('overview')"), /permission denied/);
  await assert.rejects(as(null, "select public.siesie_partner('me')"), /permission denied/);
  let partners = await partnerAdmin('admin', 'overview');
  const [second, nana] = partners.applications;
  assert.deepEqual([nana.name, nana.email, nana.phone, nana.businessName, nana.registrationNo, nana.workersKnown, nana.status], ['Nana Yeboah', 'nana@example.com', '0247770001', 'Yeboah bHardware/b', 'C0012345678', 25, 'new']);
  assert.ok((await snapshot('admin')).notices.some((n) => n.text.startsWith('Partner application from Nana Yeboah')), 'Admins hear about an application');
  const alertPaths = (await db.transaction(async (tx) => { await tx.exec('set local role service_role'); return (await tx.query("select public.siesie_alerts('claim') as r")).rows[0].r; })).flatMap((a) => a.notices).filter((n) => n.text.startsWith('Partner application'));
  assert.ok(alertPaths.length && alertPaths.every((n) => n.path === '/admin/partners'), 'The alert links to the partners page');
  await assert.rejects(partnerAdmin('admin', 'decline', { applicationId: second.id, reason: 'no' }), /short reason/);
  await partnerAdmin('admin', 'decline', { applicationId: second.id, reason: 'We already have a partner in Community 1.' });
  await assert.rejects(partnerAdmin('admin', 'approve', { applicationId: second.id }), /already been answered/);
  assert.deepEqual(await apply({ ...form, clientId: 'pm-5', name: 'Second Person', email: 'second@example.com', phone: '0247770002' }, '10.9.2.5'), { status: 'received' }, 'A declined applicant can apply again');
  // The bonus is off for this partner to begin with, so the share can be checked on its own.
  await partnerAdmin('admin', 'settings', { sharePct: 20, bonusAmount: 0 });
  const { code: pmCode, partnerId } = await partnerAdmin('admin', 'approve', { applicationId: nana.id });
  assert.match(pmCode, /^PM-[A-Z0-9]{6}$/);
  await assert.rejects(partnerAdmin('admin', 'approve', { applicationId: nana.id }), /already been answered/);
  const partnerMail = (await db.query("select kind,recipient_email,recipient_phone,data from public.siesie_emails where kind like 'partner_%' order by kind")).rows;
  assert.deepEqual(partnerMail.map((m) => [m.kind, m.recipient_email, m.recipient_phone]), [['partner_approved', 'nana@example.com', '0247770001'], ['partner_declined', 'second@example.com', null]]);
  assert.equal(partnerMail[0].data.code, pmCode);

  // Waitlist mode: a worker's place on the list remembers the partner; a customer's doesn't.
  const wlWorker = { ...entry, clientId: 'wl-pm-1', name: 'Yaw Darko', email: 'yaw.darko@example.com', phone: '0249200001', role: 'provider', services: ['plumbing'], partnerCode: pmCode.toLowerCase() };
  assert.deepEqual(await join(wlWorker, '10.9.3.1'), { status: 'joined' });
  await join({ ...entry, clientId: 'wl-pm-2', name: 'Abena Customer', email: 'abena.c@example.com', phone: '0249200002', partnerCode: pmCode }, '10.9.3.2');
  await join({ ...wlWorker, clientId: 'wl-pm-3', email: 'nana.two@example.com', phone: '0247770001' }, '10.9.3.3');
  assert.deepEqual((await db.query('select name from public.siesie_waitlist where partner_id=$1', [partnerId])).rows, [{ name: 'Yaw Darko' }], 'Only workers count, and never the partner');

  // The invited email creates an account in waitlist mode, and is linked to the partner only by that email.
  Object.assign(ids, { nana: '60000000-0000-4000-8000-000000000001', yaw: '60000000-0000-4000-8000-000000000002', self: '60000000-0000-4000-8000-000000000003', ekow: '60000000-0000-4000-8000-000000000004' });
  const signUp = (who, email, meta) => db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [ids[who], email, JSON.stringify({ area: 'Osu', ...meta })]);
  await signUp('nana', 'nana@example.com', { name: 'Nana Yeboah', role: 'customer', phone: '0247770001' });
  assert.deepEqual([(await partner('customer')).partner, (await partner('customer')).application], [null, null]);
  await assert.rejects(partner('customer', 'payout', { network: 'mtn', number: '0241000001', name: 'X Y' }), /not a Partner Manager/);
  let hub = (await partner('nana')).partner;
  assert.deepEqual([hub.code, hub.sharePct, hub.due, hub.paid, hub.waitlisted, hub.workers], [pmCode, 20, 0, 0, 1, []]);
  assert.equal((await db.query('select user_id from public.siesie_partners where id=$1', [partnerId])).rows[0].user_id, ids.nana);
  await platform('admin', 'set_mode', { mode: 'live' });

  // Signing up: through the waitlist, or straight through the link. Never the partner, never a pro already at work, never twice.
  await signUp('yaw', 'yaw.darko@example.com', { name: 'Yaw Darko', role: 'worker', phone: '0249200001' });
  await signUp('ekow', 'ekow@example.com', { name: 'Ekow Addo', role: 'worker', phone: '0249200004', referralCode: pmCode.replace('-', '').toLowerCase() });
  await signUp('self', 'nana.other@example.com', { name: 'Nana Again', role: 'worker', phone: '0249200003' });
  await db.query("update public.siesie_partners set phone='0249200003' where id=$1", [partnerId]);
  await action('self', 'claim_worker_role', { referralCode: pmCode });
  await action('worker', 'claim_worker_role', { referralCode: pmCode });
  await action('r1', 'claim_worker_role', { referralCode: pmCode });
  const refsBefore = (await snapshot('worker')).workers.find((w) => w.id === ids.worker).referralCount;
  await action('ekow', 'claim_worker_role', { referralCode: workerSelfSnap.referralCode });
  assert.equal((await snapshot('worker')).workers.find((w) => w.id === ids.worker).referralCount, refsBefore, "A partner's recruit can't be claimed by a worker as well");
  hub = (await partner('nana')).partner;
  assert.deepEqual(hub.workers.map((w) => w.name).sort(), ['Ekow Addo', 'Yaw Darko'], 'Not the partner, not working workers, not another worker\'s recruit');
  assert.equal(hub.waitlisted, 0);
  assert.equal(JSON.stringify(hub).includes('0249200001'), false, 'Partners never receive a phone number');
  assert.ok((await snapshot('nana')).notices.some((n) => n.text === 'Ekow joined Siesie with your partner link.'));
  assert.equal(JSON.stringify((await snapshot('ekow')).workers).includes(pmCode), false);

  // Earning: 20% of the commission when the payout is sent; undone if the transfer fails; counted once.
  const paidJob = async (id, worker, commission, gross = 1000) => {
    await db.query("insert into public.siesie_jobs(id,customer_id,worker_id,status,data) values($1,$2,$3,'closed',$4)", [id, ids.customer, ids[worker], JSON.stringify({ title: 'Partner job', payment: { reference: `pay-${id}`, amount: gross }, payout: { gross, commission, net: Math.round((gross - commission) * 100) / 100, status: 'queued' } })]);
    const set = (status) => db.query("update public.siesie_jobs set data=jsonb_set(data,'{payout,status}',to_jsonb($2::text)) where id=$1", [id, status]);
    await set('sent');
    return set;
  };
  const setYaw = await paidJob('SS-PARTNER-1', 'yaw', 50);
  await paidJob('SS-PARTNER-2', 'ekow', 33.33);
  await paidJob('SS-PARTNER-3', 'r1', 100);
  hub = (await partner('nana')).partner;
  assert.equal(hub.due, 16.67, '20% of 50 and 33.33, nothing from other workers');
  assert.deepEqual(hub.earnings.map((e) => [e.worker, e.commission, e.sharePct, e.amount, e.paidAt]).sort(), [['Ekow Addo', 33.33, 20, 6.67, null], ['Yaw Darko', 50, 20, 10, null]]);
  await setYaw('failed'); assert.equal((await partner('nana')).partner.due, 6.67, 'A failed transfer takes the earning back');
  await setYaw('sent'); await setYaw('sent'); assert.equal((await partner('nana')).partner.due, 16.67);
  await partnerAdmin('admin', 'settings', { sharePct: 25, open: false });
  assert.equal((await partner('nana')).partner.sharePct, 20, 'A new default share leaves existing partners alone');
  await assert.rejects(apply({ ...form, clientId: 'pm-6', email: 'late@example.com', phone: '0247770009' }, '10.9.2.9'), /closed/);
  await assert.rejects(partnerAdmin('admin', 'settings', { sharePct: 80 }), /up to 50%/);
  await partnerAdmin('admin', 'update', { partnerId, status: 'paused' });
  await paidJob('SS-PARTNER-4', 'yaw', 40);
  assert.equal((await partner('nana')).partner.due, 16.67, 'Nothing is earned while paused');
  await partnerAdmin('admin', 'update', { partnerId, status: 'active', sharePct: 10 });
  await paidJob('SS-PARTNER-5', 'yaw', 40);
  assert.equal((await partner('nana')).partner.due, 20.67, 'A changed share applies to later jobs only');

  // Paying: to the partner's own MoMo, for exactly what is due, once per transaction.
  await assert.rejects(partnerAdmin('admin', 'pay', { partnerId, amount: 20.67, reference: 'MP240001' }), /mobile money details/);
  await assert.rejects(partner('nana', 'payout', { network: 'mtn', number: '0302000000', name: 'Nana Yeboah' }), /mobile money number/);
  await partner('nana', 'payout', { network: 'mtn', number: '+233 24 777 0001', name: 'Nana Yeboah' });
  await assert.rejects(partnerAdmin('admin', 'pay', { partnerId, amount: 16.67, reference: 'MP240001' }), /now GH₵ 20.67/);
  await assert.rejects(partnerAdmin('nana', 'pay', { partnerId, amount: 20.67, reference: 'MP240001' }), /Admin access/);
  assert.deepEqual(await partnerAdmin('admin', 'pay', { partnerId, amount: 20.67, reference: 'MP240001' }), { amount: 20.67 });
  await assert.rejects(partnerAdmin('admin', 'pay', { partnerId, amount: 20.67, reference: 'MP240002' }), /Nothing is due/);
  hub = (await partner('nana')).partner;
  assert.deepEqual([hub.due, hub.paid, hub.payments.length, hub.payments[0].destination], [0, 20.67, 1, 'MTN MoMo 0247770001 (Nana Yeboah)']);
  await setYaw('failed'); await setYaw('sent');
  assert.equal((await partner('nana')).partner.due, 0, 'A job already paid out is never paid twice');
  await paidJob('SS-PARTNER-6', 'ekow', 10);
  await assert.rejects(partnerAdmin('admin', 'pay', { partnerId, amount: 1, reference: 'mp240001' }), /already recorded/);
  partners = await partnerAdmin('admin', 'overview');
  const row = partners.partners.find((p) => p.id === partnerId);
  assert.deepEqual([row.workers, row.verified, row.jobs, row.due, row.paid, row.signedIn, partners.open, partners.sharePct], [2, 0, 4, 1, 20.67, true, false, 25]);
  const auditTrail = (await platform('admin', 'overview')).audit.map((a) => a.action);
  for (const step of ['partner_approve', 'partner_decline', 'partner_settings', 'partner_update', 'partner_pay']) assert.ok(auditTrail.includes(step), `${step} is audited`);
  pass('Partner Managers: anyone applies, only admins decide, new workers are credited once and privately, the share follows the commission on sent payouts, and payments are exact, unique and audited');

  // The one-time bonus: paid by Siesie out of its commission, once for each worker, when their finished jobs reach the amount.
  // Checked at GH₵ 600 here, so the amount an admin sets is what counts, not the starting GH₵ 1,000.
  const me = async () => (await partner('nana')).partner;
  const workerRow = async (name) => (await me()).workers.find((w) => w.name === name);
  assert.deepEqual([(await me()).bonusAmount, (await me()).bonuses], [0, []], 'No bonus while it is off');
  await db.query('update public.siesie_settings set commission_pct=5');
  await assert.rejects(partnerAdmin('admin', 'settings', { sharePct: 20, bonusAmount: 25, bonusAfter: 600 }), /Siesie keeps GH₵ 24.00 from GH₵ 600.00 of jobs, so a GH₵ 25.00 bonus is too high/);
  await assert.rejects(partnerAdmin('admin', 'settings', { sharePct: 50, bonusAmount: 20, bonusAfter: 600 }), /too high/, 'A bigger share leaves less for the bonus');
  await assert.rejects(partnerAdmin('admin', 'settings', { sharePct: 20, bonusAmount: -1 }), /Set a bonus/);
  await assert.rejects(partnerAdmin('admin', 'settings', { sharePct: 20, bonusAmount: 5, bonusAfter: 0 }), /finished jobs a worker needs/);
  await partnerAdmin('admin', 'settings', { sharePct: 20, bonusAmount: 24, bonusAfter: 600 });
  assert.equal((await me()).bonusAmount, 0, 'New settings leave existing partners alone');
  await partnerAdmin('admin', 'update', { partnerId, sharePct: 20, bonusAmount: 20, bonusAfter: 600 });
  const dueBefore = (await me()).due;

  ids.adwoa = '60000000-0000-4000-8000-000000000005';
  await signUp('adwoa', 'adwoa@example.com', { name: 'Adwoa Sarpong', role: 'worker', phone: '0249200005', referralCode: pmCode });
  await paidJob('SS-BONUS-1', 'adwoa', 17.5, 350);
  assert.deepEqual([(await workerRow('Adwoa Sarpong')).finished, (await workerRow('Adwoa Sarpong')).bonus, (await me()).due], [350, 0, dueBefore + 3.5], 'Only the share before GH₵ 600');
  const second250 = await paidJob('SS-BONUS-2', 'adwoa', 12.5, 250);
  hub = await me();
  assert.deepEqual([(await workerRow('Adwoa Sarpong')).bonus, (await workerRow('Adwoa Sarpong')).earned, hub.due], [20, 26, dueBefore + 26], 'GH₵ 6 share and GH₵ 20 bonus at GH₵ 600');
  assert.deepEqual(hub.bonuses.map((b) => [b.worker, b.amount, b.after, b.paidAt]), [['Adwoa Sarpong', 20, 600, null]]);
  assert.deepEqual((await db.query("select (data#>>'{payout,net}')::float8 as net from public.siesie_jobs where id like 'SS-BONUS-%' order by id")).rows.map((r) => r.net), [332.5, 237.5], "The worker is paid 95% of every job, bonus or not");
  assert.ok((await snapshot('nana')).notices.some((n) => n.text === 'You earned a GH₵ 20.00 bonus: Adwoa has finished GH₵ 600.00 of jobs.'));
  await second250('failed');
  assert.deepEqual([(await workerRow('Adwoa Sarpong')).bonus, (await me()).due], [0, dueBefore + 3.5], 'A failed transfer takes the bonus back');
  await second250('sent'); await paidJob('SS-BONUS-3', 'adwoa', 50, 1000);
  assert.deepEqual([(await me()).bonuses.length, (await me()).due], [1, dueBefore + 36], 'One bonus for a worker, however much they earn');
  await second250('failed');
  assert.equal((await workerRow('Adwoa Sarpong')).bonus, 20, 'It stays while the other jobs are enough');
  await second250('sent');

  // Jobs finished before the bonus was switched on count, and nothing is earned while a partner is paused.
  await partnerAdmin('admin', 'update', { partnerId, status: 'paused' });
  await paidJob('SS-BONUS-4', 'yaw', 5, 100);
  assert.equal((await me()).bonuses.length, 1);
  await partnerAdmin('admin', 'update', { partnerId, status: 'active' });
  await paidJob('SS-BONUS-5', 'yaw', 5, 100);
  assert.deepEqual((await me()).bonuses.map((b) => b.worker).sort(), ['Adwoa Sarpong', 'Yaw Darko']);

  // Paid together with the share, in one transfer, once.
  const bonusRow = (await partnerAdmin('admin', 'overview')).partners.find((p) => p.id === partnerId);
  assert.deepEqual([bonusRow.due, bonusRow.bonusDue, bonusRow.bonusAfter], [dueBefore + 57, 40, 600]);
  await partnerAdmin('admin', 'pay', { partnerId, amount: bonusRow.due, reference: 'MP240009' });
  hub = await me();
  assert.deepEqual([hub.due, hub.payments[0].amount, hub.payments[0].jobs, hub.payments[0].bonuses, hub.bonuses.every((b) => b.paidAt)], [0, dueBefore + 57, 5, 2, true]);
  assert.equal((await db.query("select data from public.siesie_emails where kind='partner_paid' order by created_at desc limit 1")).rows[0].data.bonuses, 2);
  await second250('failed'); await second250('sent');
  assert.deepEqual([(await me()).due, (await me()).bonuses.length], [0, 2], 'A paid bonus is never paid twice');

  // If Siesie's commission is cut, the old terms can stay or be paused, but new ones must fit.
  await db.query('update public.siesie_settings set commission_pct=3');
  await assert.rejects(partnerAdmin('admin', 'update', { partnerId, sharePct: 25 }), /too high/);
  await partnerAdmin('admin', 'update', { partnerId, sharePct: 20, bonusAmount: 20, bonusAfter: 600, status: 'paused' });
  await partnerAdmin('admin', 'update', { partnerId, status: 'active', bonusAmount: 0 });
  await db.query('update public.siesie_settings set commission_pct=5');
  // No business certificate: the application is taken, and can't be approved until an admin has verified them on WhatsApp.
  await partnerAdmin('admin', 'settings', { sharePct: 20, open: true });
  const uncertified = { ...form, clientId: 'pm-6', name: 'Esi Mensima', email: 'esi.shop@example.com', phone: '0247770006', businessName: 'Esi Provisions' };
  await assert.rejects(apply({ ...uncertified, registrationNo: '' }, '10.9.6.1'), /TIN/, 'A certificate number is only skipped by saying there is none');
  assert.deepEqual(await apply({ ...uncertified, registered: false, registrationNo: 'C0099999999' }, '10.9.6.2'), { status: 'received' });
  const esi = (await partnerAdmin('admin', 'overview')).applications.find((a) => a.name === 'Esi Mensima');
  assert.equal(esi.registrationNo, undefined, 'A number typed before answering "No" is not kept');
  assert.ok((await snapshot('admin')).notices.some((n) => /^Partner application from Esi Mensima .*verify them on WhatsApp\.$/.test(n.text)), 'Admins are told to verify them on WhatsApp');
  for (const verifiedOnWhatsApp of [undefined, false, 'true']) await assert.rejects(partnerAdmin('admin', 'approve', { applicationId: esi.id, verifiedOnWhatsApp }), /Verify them on WhatsApp/);
  assert.match((await partnerAdmin('admin', 'approve', { applicationId: esi.id, verifiedOnWhatsApp: true })).code, /^PM-/);
  assert.equal((await partnerAdmin('admin', 'overview')).applications.find((a) => a.id === esi.id).decisionNote, 'No business certificate. Verified on WhatsApp.');
  assert.deepEqual((await db.query("select details->>'verifiedOn' as how from public.siesie_admin_audit where action='partner_approve' order by created_at")).rows.map((r) => r.how), ['certificate', 'whatsapp'], 'How each partner was verified is in the admin log');
  pass('A partner without a business certificate can apply, and is approved only after being verified on WhatsApp');
  pass("The partner bonus: earned once at the finished total, taken back if a payout fails, paid with the share, and always inside Siesie's commission while the worker's pay stays the same");
  }

  // Push notifications: devices, what calls and requests queue, and the queue the Edge Function sends.
  {
    const push = async (who, pushAction, input = {}) => (await as(who, 'select public.siesie_push($1,$2::jsonb) as r', [pushAction, JSON.stringify(input)]))[0].r;
    const pushQueue = (queueAction, input = {}) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query('select public.siesie_push_queue($1,$2::jsonb) as r', [queueAction, JSON.stringify(input)])).rows[0].r;
    });
    const device = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}:APA91b`, p256dh: 'B' + 'A'.repeat(86), auth: 'C'.repeat(22) });
    const waiting = async () => (await db.query('select kind, data, topic, ttl, urgency from siesie_private.push_queue where user_id=$1 and taken_at is null order by id', [ids.worker])).rows;
    const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);
    const missedNotices = () => count("select count(*) as n from public.siesie_notices where user_id=$1 and text like 'Missed % call from %'", [ids.worker]);
    const missedEmails = () => count("select count(*) as n from public.siesie_emails where user_id=$1 and kind='missed_call'", [ids.worker]);
    const callerName = (await db.query('select name from public.siesie_profiles where id=$1', [ids.customer])).rows[0].name;
    // Earlier calls move out of the 5-minute limit on new calls.
    await db.query("update public.siesie_calls set created_at=created_at-interval '10 minutes' where state not in ('ringing','accepted')");

    await assert.rejects(push(null, 'status'), /permission denied/);
    await assert.rejects(push('admin', 'status'), /customer or worker/);
    await assert.rejects(push('worker', 'ring_everyone'), /Unknown notification action/);
    for (const endpoint of ['https://evil.example/push', 'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com/x y']) {
      await assert.rejects(push('worker', 'subscribe', { ...device(1), endpoint }), /can't get notifications/, endpoint);
    }
    await assert.rejects(push('worker', 'subscribe', { ...device(1), p256dh: 'short' }), /didn't work/);
    await assert.rejects(push('worker', 'subscribe', { ...device(1), auth: 'x'.repeat(30) }), /didn't work/);
    assert.deepEqual(await push('worker', 'status', { endpoint: device(1).endpoint }), { on: false, devices: 0 });

    // Nobody who hasn't turned notifications on is queued anything; a caller hanging up before an answer is a missed call.
    await db.query("update public.siesie_emails set created_at=created_at-interval '11 minutes' where kind='missed_call'");
    const [noticesBefore, emailsBefore] = [await missedNotices(), await missedEmails()];
    const quietId = crypto.randomUUID();
    await call('customer', 'create', { callId: quietId, conversationId: c.id, mode: 'voice' });
    await call('customer', 'end', { callId: quietId });
    assert.equal((await call('worker', 'sync', { callId: quietId })).call.state, 'missed', 'Hanging up before an answer is a missed call, as on a phone');
    assert.equal(await missedNotices(), noticesBefore + 1, 'The person called is told');
    assert.equal(await missedEmails(), emailsBefore + 1, '...by email and text too');
    assert.equal(await count('select count(*) as n from siesie_private.push_queue'), 0);

    assert.deepEqual(await push('worker', 'subscribe', device(1)), { on: true, devices: 1 });
    assert.deepEqual(await push('worker', 'subscribe', device(1)), { on: true, devices: 1 }, 'Subscribing again changes nothing');
    for (let n = 2; n <= 7; n++) await push('worker', 'subscribe', device(n));
    const kept = (await db.query('select endpoint from siesie_private.push_subscriptions where user_id=$1 order by id', [ids.worker])).rows.map((r) => r.endpoint);
    assert.deepEqual(kept, [3, 4, 5, 6, 7].map((n) => device(n).endpoint), 'The 5 most recent devices are kept');
    await push('customer', 'subscribe', device(7));
    assert.equal((await push('worker', 'status', { endpoint: device(7).endpoint })).on, false, 'Logging into another account on the same phone moves the device');
    assert.deepEqual(await push('customer', 'status', { endpoint: device(7).endpoint }), { on: true, devices: 1 });
    assert.deepEqual(await push('customer', 'unsubscribe', { endpoint: device(7).endpoint }), { on: false, devices: 0 });
    await push('customer', 'unsubscribe', { endpoint: device(6).endpoint });
    assert.equal((await push('worker', 'status', { endpoint: device(6).endpoint })).on, true, "Only the device's own account can turn it off");
    await assert.rejects(as('worker', 'select * from siesie_private.push_subscriptions'), /permission denied/);
    await assert.rejects(as('worker', "select public.siesie_push_queue('take','{}')"), /permission denied/);
    pass('Notifications: only browser push services and well-formed keys are accepted, 5 devices per person, a device follows whoever logs in, and only its account can turn it off');

    // A call rings every device; answered or declined, that's the end of it.
    const ringId = crypto.randomUUID();
    await call('customer', 'create', { callId: ringId, conversationId: c.id, mode: 'video' });
    let queued = await waiting();
    assert.equal(queued.length, 1);
    const { expiresAt, ...ringing } = queued[0].data;
    assert.deepEqual([queued[0].kind, queued[0].urgency, queued[0].ttl, queued[0].topic], ['call', 'high', 45, ringId.replaceAll('-', '')]);
    assert.deepEqual(ringing, { callId: ringId, conversationId: c.id, mode: 'video', from: callerName, role: 'worker' });
    assert.ok(Math.abs(Number(expiresAt) - (Date.now() + 45_000)) < 10_000, 'It stops ringing when the call does');
    await call('worker', 'accept', { callId: ringId });
    await call('worker', 'end', { callId: ringId });
    const declinedId = crypto.randomUUID();
    await call('customer', 'create', { callId: declinedId, conversationId: c.id, mode: 'voice' });
    await call('worker', 'decline', { callId: declinedId });
    assert.deepEqual((await waiting()).map((q) => q.kind), ['call', 'call'], 'An answered or declined call is never a missed call');

    // Missed: the caller hung up, or nobody answered in 45 seconds. Each replaces its ringing notification.
    const hangUpId = crypto.randomUUID();
    await call('customer', 'create', { callId: hangUpId, conversationId: c.id, mode: 'voice' });
    await call('customer', 'end', { callId: hangUpId });
    const timeoutId = crypto.randomUUID();
    await call('customer', 'create', { callId: timeoutId, conversationId: c.id, mode: 'voice' });
    await db.query("update public.siesie_calls set created_at=now()-interval '46 seconds' where id=$1", [timeoutId]);
    assert.equal((await call('worker', 'sync', { callId: timeoutId })).call.state, 'missed');
    queued = await waiting();
    assert.deepEqual(queued.slice(2).map((q) => [q.kind, q.topic]), [
      ['call', hangUpId.replaceAll('-', '')], ['missed_call', hangUpId.replaceAll('-', '')],
      ['call', timeoutId.replaceAll('-', '')], ['missed_call', timeoutId.replaceAll('-', '')],
    ]);
    assert.deepEqual([queued[3].urgency, queued[3].ttl, queued[3].data.from, queued[3].data.expiresAt], ['normal', 86400, callerName, undefined]);
    assert.equal(await missedNotices(), noticesBefore + 3);
    assert.equal(await missedEmails(), emailsBefore + 1, 'Missed calls in a burst send one email and text, not one each');
    pass('A call rings the worker\'s devices for as long as it rings; hanging up early or no answer leaves a missed call in its place, and missed-call texts are not repeated within 10 minutes');

    // A new request tells the worker.
    const requestId = 'SS-PUSH0001-0001';
    assert.equal(await action('customer', 'request_booking', { ...booking, id: requestId, title: 'Fix the kitchen tiles', area: 'Osu' }), requestId);
    const request = (await waiting()).at(-1);
    assert.deepEqual([request.kind, request.urgency, request.ttl, request.topic], ['new_request', 'high', 86400, null]);
    assert.deepEqual(request.data, { jobId: requestId, title: 'Fix the kitchen tiles', area: 'Osu', customer: callerName.split(' ')[0] });
    pass('A new booking request tells the worker who asked, for what and where');

    // The queue: each notification is taken once, with every device and the seconds it is still worth delivering.
    const taken = await pushQueue('take', { limit: 100 });
    assert.equal(taken.length, 7);
    assert.ok(taken.every((t) => t.subscriptions.length === 4 && t.subscriptions.every((s) => s.endpoint.startsWith('https://fcm.googleapis.com/') && s.p256dh && s.auth)));
    assert.ok(taken.filter((t) => t.kind === 'call').every((t) => t.ttl >= 1 && t.ttl <= 45));
    assert.deepEqual(await pushQueue('take'), [], 'Each is taken once');
    await db.query("insert into siesie_private.push_queue(user_id,kind,data,ttl,urgency,expires_at) values($1,'call','{}',45,'high',now()-interval '1 second')", [ids.worker]);
    assert.deepEqual(await pushQueue('take'), [], 'A call that has stopped ringing is not sent');
    const subs = (await db.query('select id from siesie_private.push_subscriptions where user_id=$1 order by id', [ids.worker])).rows.map((r) => Number(r.id));
    await pushQueue('done', { items: [{ id: taken[0].id, sent: 2, failed: 2 }], ok: [subs[0]], gone: [subs[1]], failed: [subs[2]] });
    assert.deepEqual((await db.query('select sent, failed from siesie_private.push_queue where id=$1', [taken[0].id])).rows[0], { sent: 2, failed: 2 });
    const state = async () => (await db.query('select id, failures, last_ok_at is not null as ok from siesie_private.push_subscriptions where user_id=$1 order by id', [ids.worker])).rows.map((r) => [Number(r.id), r.failures, r.ok]);
    assert.deepEqual(await state(), [[subs[0], 0, true], [subs[2], 1, false], [subs[3], 0, false]], 'A device its push service says is gone is forgotten');
    for (let i = 0; i < 4; i++) await pushQueue('done', { failed: [subs[2]] });
    assert.deepEqual((await state()).map(([id]) => id), [subs[0], subs[3]], '...and so is one that fails 5 times in a row');
    await assert.rejects(pushQueue('flush'), /Unknown push queue action/);

    // A test reaches only the device that asked, a few times at most.
    await assert.rejects(push('worker', 'test', { endpoint: device(4).endpoint }), /Turn on notifications on this device first/);
    await push('worker', 'test', { endpoint: device(6).endpoint });
    const [check] = await pushQueue('take');
    assert.deepEqual([check.kind, check.data, check.ttl, check.subscriptions.map((s) => s.endpoint)], ['test', { role: 'worker' }, 300, [device(6).endpoint]]);
    await push('worker', 'test', { endpoint: device(6).endpoint });
    await push('worker', 'test', { endpoint: device(6).endpoint });
    await assert.rejects(push('worker', 'test', { endpoint: device(6).endpoint }), /wait a few minutes/);
    await db.query("update siesie_private.push_queue set created_at=created_at-interval '4 days'");
    await pushQueue('take');
    assert.equal(await count('select count(*) as n from siesie_private.push_queue'), 0, 'The record of what was sent is cleared after 3 days');
    pass('The push queue: taken once with every device, expired calls skipped, gone and failing devices forgotten, tests to one device and rate-limited, records cleared');
  }

  // Phone calls from Siesie: who is phoned and when, the worker's switch and test, and the queue the Edge Function works through.
  {
    const push = async (who, pushAction, input = {}) => (await as(who, 'select public.siesie_push($1,$2::jsonb) as r', [pushAction, JSON.stringify(input)]))[0].r;
    const voiceQueue = (queueAction, input = {}) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query('select public.siesie_push_queue($1,$2::jsonb) as r', [queueAction, JSON.stringify(input)])).rows[0].r;
    });
    const noon = '2026-12-24T12:00:00Z';
    const queueVoice = async (who, kind, at = noon) => (await db.query('select siesie_private.queue_voice($1,$2,$3) as ok', [ids[who], kind, at])).rows[0].ok;
    const quiet = async (at) => (await db.query('select siesie_private.voice_quiet($1) as q', [at])).rows[0].q;
    const voiceCalls = async (who) => (await db.query('select kind, status from siesie_private.voice_queue where user_id=$1 order by id', [ids[who]])).rows.map((r) => r.kind);
    const reset = () => db.exec('delete from siesie_private.voice_queue; delete from siesie_private.voice_off;');
    await reset();

    // Who and when.
    assert.deepEqual(await Promise.all(['2026-12-24T05:59:00Z', '2026-12-24T06:00:00Z', '2026-12-24T20:59:00Z', '2026-12-24T21:00:00Z'].map(quiet)), [true, false, false, true], 'No calls from 9 pm to 6 am');
    assert.equal(await queueVoice('customer', 'new_request'), false, 'Only workers are phoned');
    assert.equal(await queueVoice('worker', 'new_request', '2026-12-24T22:00:00Z'), false, 'Not at night');
    assert.equal(await queueVoice('worker', 'test', '2026-12-24T22:00:00Z'), true, 'A test the worker asks for comes even at night');
    assert.equal(await queueVoice('worker', 'new_request'), true);
    assert.equal(await queueVoice('worker', 'missed_call'), false, 'At most one call every 10 minutes');
    assert.equal(await queueVoice('worker', 'test'), true, 'Tests don\'t count towards the 10 minutes');
    await db.query("update siesie_private.voice_queue set created_at=created_at-interval '11 minutes'");
    assert.equal(await queueVoice('worker', 'missed_call'), true);
    assert.deepEqual(await voiceCalls('worker'), ['test', 'new_request', 'test', 'missed_call']);
    const otherPhone = (await db.query('select phone from public.siesie_profiles where id=$1', [ids.otherWorker])).rows[0].phone;
    await db.query("update public.siesie_profiles set phone='+44 20 7946 0000' where id=$1", [ids.otherWorker]);
    assert.equal(await queueVoice('otherWorker', 'new_request'), false, 'Only a Ghana number is phoned');
    pass('Phone calls: only workers with a Ghana number, never from 9 pm to 6 am, at most one every 10 minutes; tests always');

    // The triggers: a missed call to a worker and a new request phone the worker; a missed call to a customer doesn't.
    // The clock decides day or night, so each is checked with the night rule set to day, then to night.
    const quietDef = (await db.query("select pg_get_functiondef('siesie_private.voice_quiet(timestamptz)'::regprocedure) as d")).rows[0].d;
    const setNight = (night) => db.exec(`create or replace function siesie_private.voice_quiet(at timestamptz) returns boolean language sql immutable set search_path = '' as $$ select ${night} $$;`);
    const missAndRequest = async (n) => {
      await db.query("update public.siesie_calls set created_at=created_at-interval '10 minutes' where state not in ('ringing','accepted')");
      const hangUp = crypto.randomUUID();
      await call('customer', 'create', { callId: hangUp, conversationId: c.id, mode: 'voice' });
      await call('customer', 'end', { callId: hangUp });
      const afterCall = await voiceCalls('worker');
      await db.query("update siesie_private.voice_queue set created_at=created_at-interval '11 minutes'");
      const id = `SS-VOICE00${n}-0001`;
      assert.equal(await action('customer', 'request_booking', { ...booking, id, title: 'Fix the bathroom tiles', area: 'Osu' }), id);
      return [afterCall, await voiceCalls('worker')];
    };
    try {
      await reset();
      await setNight(false);
      assert.deepEqual(await missAndRequest(1), [['missed_call'], ['missed_call', 'new_request']], 'By day, a missed call and a new request phone the worker');
      await db.query("update public.siesie_calls set created_at=created_at-interval '10 minutes' where state not in ('ringing','accepted')");
      const toCustomer = crypto.randomUUID();
      await call('worker', 'create', { callId: toCustomer, conversationId: c.id, mode: 'voice' });
      await call('worker', 'end', { callId: toCustomer });
      assert.deepEqual(await voiceCalls('customer'), [], 'Customers are never phoned');
      await reset();
      await setNight(true);
      assert.deepEqual(await missAndRequest(2), [[], []], 'At night, neither phones the worker');
    } finally {
      await db.exec(quietDef);
    }
    assert.equal(await quiet('2026-12-24T22:00:00Z'), true, 'The night rule is back as it was');
    pass('By day a missed call and a new request phone the worker, at night they don\'t, and customers are never phoned');

    // The worker's switch and test call.
    await reset();
    await assert.rejects(push(null, 'voice_status'), /permission denied/);
    await assert.rejects(push('customer', 'voice_status'), /for workers/);
    assert.deepEqual(await push('worker', 'voice_status'), { on: true, number: true }, 'On until the worker turns it off');
    await assert.rejects(push('worker', 'voice', {}), /Choose on or off/);
    await assert.rejects(push('worker', 'voice', { on: 'no' }), /Choose on or off/);
    assert.deepEqual(await push('worker', 'voice', { on: false }), { on: false, number: true });
    assert.equal(await queueVoice('worker', 'new_request'), false, 'Nothing is queued for a worker who turned calls off');
    await assert.rejects(push('worker', 'voice_test'), /Turn on phone calls first/);
    assert.deepEqual(await push('worker', 'voice', { on: true }), { on: true, number: true });
    assert.deepEqual(await push('worker', 'voice_test'), { on: true, number: true });
    await push('worker', 'voice_test');
    await assert.rejects(push('worker', 'voice_test'), /2 test calls an hour/);
    assert.deepEqual(await voiceCalls('worker'), ['test', 'test']);
    assert.deepEqual(await push('otherWorker', 'voice_status'), { on: true, number: false });
    await assert.rejects(push('otherWorker', 'voice_test'), /Add a Ghana phone number/);
    await db.query('update public.siesie_profiles set phone=$1 where id=$2', [otherPhone, ids.otherWorker]);
    await assert.rejects(as('worker', 'select * from siesie_private.voice_queue'), /permission denied/);
    await assert.rejects(as('worker', 'select * from siesie_private.voice_off'), /permission denied/);
    await assert.rejects(as('worker', "select public.siesie_push_queue('voice_take','{}')"), /permission denied/);
    pass('Phone calls: a worker turns them off and on and asks for a test call (2 an hour); customers and other accounts can\'t reach the queue');

    // The queue: each call taken once with the number to phone, tried up to 3 times, never repeated once accepted.
    await reset();
    for (let i = 0; i < 3; i++) await queueVoice('worker', 'test');
    const taken = await voiceQueue('voice_take');
    assert.deepEqual(taken.map((t) => [t.kind, t.phone]), [['test', '233241000003'], ['test', '233241000003'], ['test', '233241000003']]);
    assert.deepEqual(await voiceQueue('voice_take'), [], 'Each call is taken once');
    await voiceQueue('voice_done', { items: [
      { id: taken[0].id, ok: true, campaignId: 'C5f17ced633b3b' },
      { id: taken[1].id, error: 'Arkesel 500: busy', retry: true },
      { id: taken[2].id, error: 'Arkesel 402: Insufficient balance or invalid coverage!' },
    ] });
    const rows = async () => (await db.query('select id, status, attempts, campaign_id, error from siesie_private.voice_queue order by id')).rows;
    assert.deepEqual((await rows()).map((r) => [r.status, r.attempts, r.campaign_id, r.error]), [
      ['sent', 1, 'C5f17ced633b3b', null], ['queued', 1, null, 'Arkesel 500: busy'], ['failed', 1, null, 'Arkesel 402: Insufficient balance or invalid coverage!'],
    ]);
    await voiceQueue('voice_done', { items: [{ id: taken[0].id, error: 'late report', retry: true }] });
    assert.equal((await rows())[0].status, 'sent', 'A call Arkesel accepted is never tried again');
    for (let attempt = 2; attempt <= 3; attempt++) {
      const [again] = await voiceQueue('voice_take');
      assert.equal(again.id, taken[1].id);
      await voiceQueue('voice_done', { items: [{ id: again.id, error: 'Arkesel 500: busy', retry: true }] });
    }
    assert.deepEqual((await rows())[1].status, 'failed', 'Three tries at most');
    await queueVoice('worker', 'test');
    await db.query("update siesie_private.voice_queue set created_at=now()-interval '16 minutes' where status='queued'");
    assert.deepEqual(await voiceQueue('voice_take'), [], 'A call waiting more than 15 minutes is too late');
    assert.equal((await rows()).at(-1).status, 'expired');
    await queueVoice('worker', 'test');
    await voiceQueue('voice_take');
    await db.query("update siesie_private.voice_queue set tried_at=now()-interval '6 minutes' where status='calling'");
    await voiceQueue('voice_take');
    assert.deepEqual([(await rows()).at(-1).status, (await rows()).at(-1).error], ['failed', 'Stopped while calling, so not tried again.'], 'A call stuck while calling is not repeated: Arkesel may have phoned');
    await db.query("update siesie_private.voice_queue set created_at=created_at-interval '4 days'");
    await voiceQueue('voice_take');
    assert.equal((await db.query('select count(*)::int as n from siesie_private.voice_queue')).rows[0].n, 0, 'The record of calls is cleared after 3 days');
    pass('The phone-call queue: taken once with the number, accepted calls never repeated, 3 tries at most, late and stuck calls dropped, records cleared');
  }

  // Comments and one phrase about a certificate aside, no message from the database says "pro" or "professional".
  const said = (await db.query("select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','siesie_private')")).rows
    .flatMap(({ proname, prosrc }) => prosrc.split('\n').filter((line) => !/^\s*--/.test(line) && /\b(pros?|professionals?)\b/i.test(line.replace('Your professional credential', '').replace(/PRO-|\^PRO/g, ''))).map((line) => `${proname}: ${line.trim()}`));
  assert.deepEqual(said, [], 'People are called workers in every database message');
  pass('Database messages and alerts say "worker"');

  console.log(`Completed ${checks} Supabase contract groups.`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await db.close(); }
