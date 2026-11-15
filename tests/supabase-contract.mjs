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
  for (const [who, id] of Object.entries(ids)) await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [id, JSON.stringify({ role: who.includes('Worker') || who === 'worker' ? 'worker' : who === 'admin' ? 'admin' : 'customer', name: who, phone: '0241234567', area: 'East Legon' })]);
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
    name: 'Real Worker', phone: '0241234567', services: ['tiling'], baseArea: 'East Legon', areas: ['East Legon'], serviceRadiusKm: 15, serviceCenter: { lat: 5.635291, lng: -0.159482 }, bio: 'Tiling kitchens and bathrooms with careful attention to detail.', yearsExperience: 4,
    pricing: { mode: 'quote', from: 100, to: 500, unit: 'per job' }, availability: { days: [1,2,3], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0241234567', name: 'Real Worker' },
    ghanaCardNumber: 'GHA-123456789-0', frontPhoto: photo('worker','verification','front'), selfie: photo('worker','verification','portrait'),
  };
  for (const name of ['front','portrait']) await as('worker', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.worker}/verification/${name}.jpg`]);
  await assert.rejects(action('customer','register_worker',workerInput));
  await action('worker','register_worker',workerInput);
  assert.equal((await snapshot('worker')).workers[0].verification,'pending');
  assert.deepEqual((await snapshot(null)).workers,[]);
  await assert.rejects(action('worker','verify_worker',{workerId:ids.worker,approve:true,note:''}), /Admin/);
  await action('admin','verify_worker',{workerId:ids.worker,approve:true,note:'Documents checked'});
  const publicWorker=(await snapshot(null)).workers[0];
  assert.equal(publicWorker.verification,'verified'); assert.equal(publicWorker.phone,''); assert.equal(publicWorker.ghanaCard,null); assert.equal(publicWorker.payout.number,'');
  assert.equal(publicWorker.serviceRadiusKm, 15);
  assert.deepEqual(publicWorker.serviceCenter, { lat: 5.64, lng: -0.16 }, 'Worker serviceCenter is coarsened to 2 decimal places publicly');
  await action('customer', 'set_location', { area: 'Spintex', location: { lat: 5.629512, lng: -0.101423, area: 'Spintex' } });
  const customerSelf = (await snapshot('customer')).customers.find((c) => c.id === ids.customer);
  assert.equal(customerSelf.area, 'Spintex');
  assert.equal(customerSelf.location.lat, 5.6295);
  assert.equal((await as('other', "select * from storage.objects where bucket_id='siesie-private'")).length,0);
  assert.equal((await as('admin', "select * from storage.objects where bucket_id='siesie-private'")).length,2);
  await assert.rejects(as('other', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.worker}/verification/forged.jpg`]), /row-level security/);
  pass('Worker registration and admin verification keep identity images, phone, payout and exact GPS data private');
  const jid='SS-ABCDEF12-3456';
  const booking={id:jid,workerId:ids.worker,customerId:ids.other,service:'tiling',title:'Retile the bathroom',scope:'Install new bathroom floor tiles and finish all edges.',area:'East Legon',address:'Private customer street address',location:{lat:5.6352,lng:-0.1594,area:'East Legon'},preferredDate:new Date(Date.now()+86400000).toISOString(),photos:[]};
  assert.equal(await action('customer','request_booking',booking),jid);
  assert.equal((await snapshot('customer')).jobs[0].customerId,ids.customer);
  assert.equal((await snapshot('customer')).jobs[0].location.lat,5.6352);
  assert.equal((await snapshot('worker')).jobs[0].address,'Shared after payment');
  assert.equal((await snapshot('worker')).jobs[0].location,undefined,'Exact customer booking location is hidden from worker before payment');
  assert.deepEqual((await snapshot('other')).jobs,[]);
  await assert.rejects(action('other','cancel',{jobId:jid}), /Booking unavailable/);
  await assert.rejects(action('customer','accept',{jobId:jid,amount:200,date:booking.preferredDate}), /not allowed/);
  await action('worker','accept',{jobId:jid,amount:200,date:booking.preferredDate,note:'Materials included'});
  assert.equal((await snapshot('customer')).jobs[0].status,'quoted');
  await assert.rejects(action('customer','recordPayment',{jobId:jid,amount:200}), /not allowed/);
  await assert.rejects(action('worker','complete',{jobId:jid,note:'Fake completion',photos:[]}), /not allowed/);
  await action('customer','cancel',{jobId:jid});
  assert.equal((await snapshot('worker')).jobs[0].status,'cancelled');
  await assert.rejects(action('worker','accept',{jobId:jid,amount:200,date:booking.preferredDate}), /not allowed/);
  pass('Bookings use the authenticated owner, enforce participant/state rules and reject client-forged payments');
  const c=(await chat('customer','/conversations',{peerId:ids.worker})).conversation;
  assert.equal((await chat('customer','/conversations',{peerId:ids.worker})).conversation.id,c.id);
  const message=(await chat('customer',`/conversations/${c.id}/messages`,{body:'Hello from a customer',clientId:'retry-1',senderId:ids.worker})).message;
  assert.equal(message.senderId,ids.customer);
  assert.equal((await chat('customer',`/conversations/${c.id}/messages`,{body:'Hello from a customer',clientId:'retry-1'})).message.id,message.id);
  await assert.rejects(chat('customer',`/conversations/${c.id}/messages`,{body:'Different retry',clientId:'retry-1'}), /already used/);
  await assert.rejects(chat('other',`/conversations/${c.id}/messages`), /unavailable/);
  await assert.rejects(chat('admin',`/conversations/${c.id}/messages`), /customer or professional/);
  assert.equal((await chat('worker','/conversations')).conversations[0].unreadCount,1);
  await chat('worker',`/conversations/${c.id}/read`,{messageId:message.id});
  assert.equal((await chat('worker','/conversations')).conversations[0].unreadCount,0);
  assert.equal((await chat('customer','/conversations')).conversations[0].peerReadCursor,message.sequence);
  await chat('worker',`/conversations/${c.id}/messages`,{body:'Hello from a professional',clientId:'reply'});
  const page=await chat('customer',`/conversations/${c.id}/messages`,null,0,1);
  assert.equal(page.messages.length,1); assert.equal(page.hasMore,true);
  pass('Shared messages enforce membership and sender identity, retries, unread counts, receipts and pagination');
  const callId=crypto.randomUUID();
  await assert.rejects(call('other','create',{callId,conversationId:c.id,mode:'voice'}), /conversation/);
  await assert.rejects(call('admin','sync'), /customer or pro/);
  const created=(await call('customer','create',{callId,conversationId:c.id,mode:'video'})).call;
  assert.equal(created.callerId,ids.customer); assert.equal(created.calleeId,ids.worker);
  assert.equal(created.deliveredAt,null,'Calling, not yet ringing on the other device');
  assert.equal((await call('customer','create',{callId,conversationId:c.id,mode:'video'})).call.id,callId);
  await assert.rejects(call('worker','create',{callId:crypto.randomUUID(),conversationId:c.id,mode:'voice'}), /already on a call/);
  assert.equal((await call('customer','sync',{callId})).call.deliveredAt,null,"The caller's own sync does not make it ring");
  assert.equal((await call('worker','sync')).call.id,callId);
  assert.ok((await call('customer','sync',{callId})).call.deliveredAt,'Once the callee has it, the caller sees it ringing');
  await assert.rejects(call('customer','accept',{callId}), /already been/);
  await assert.rejects(call('other','sync',{callId}), /unavailable/);
  const signal={callId,kind:'offer',clientId:crypto.randomUUID(),payload:{type:'offer',sdp:'test-offer'}};
  await call('customer','signal',signal); await call('customer','signal',signal);
  assert.equal((await call('worker','sync',{callId})).signals.length,0,'SDP is not exposed before accepting');
  await call('worker','accept',{callId});
  assert.equal((await call('worker','sync',{callId})).signals.length,1);
  assert.equal((await call('worker','sync',{callId,device:ids.otherWorker})).owned,false);
  assert.equal((await call('worker','sync',{callId,device:ids.otherWorker})).signals.length,0);
  await assert.rejects(call('worker','end',{callId,device:ids.otherWorker}), /another device/);
  await assert.rejects(call('worker','signal',{...signal,clientId:crypto.randomUUID()}), /sender/);
  await call('worker','signal',{callId,kind:'answer',clientId:crypto.randomUUID(),payload:{type:'answer',sdp:'test-answer'}});
  assert.equal((await call('customer','sync',{callId})).signals[0].kind,'answer');
  for(let i=0;i<3;i++) assert.equal((await call('customer','relay',{callId})).allowed,true);
  await assert.rejects(call('customer','relay',{callId}), /limit reached/);
  await call('worker','end',{callId});
  assert.equal((await call('customer','sync',{callId})).call.state,'ended');
  assert.equal((await db.query('select * from public.siesie_call_signals where call_id=$1',[callId])).rows.length,0);
  await assert.rejects(call('customer','signal',signal), /ended/);
  const reverseId=crypto.randomUUID();
  await call('worker','create',{callId:reverseId,conversationId:c.id,mode:'voice'});
  await call('customer','decline',{callId:reverseId});
  assert.equal((await call('worker','sync',{callId:reverseId})).call.state,'declined');
  const missedId=crypto.randomUUID();
  await call('customer','create',{callId:missedId,conversationId:c.id,mode:'voice'});
  await db.query("update public.siesie_calls set created_at=now()-interval '46 seconds' where id=$1",[missedId]);
  assert.equal((await call('worker','sync',{callId:missedId})).call.state,'missed');
  assert.ok((await snapshot('worker')).notices.some(n=>n.text.includes('Missed voice call')));
  const disconnectedId=crypto.randomUUID();
  await call('worker','create',{callId:disconnectedId,conversationId:c.id,mode:'voice'});
  await call('customer','accept',{callId:disconnectedId});
  await db.query("update public.siesie_calls set caller_seen=now()-interval '91 seconds' where id=$1",[disconnectedId]);
  assert.equal((await call('customer','sync',{callId:disconnectedId})).call.state,'ended');
  await assert.rejects(as('customer','select * from public.siesie_call_signals'), /permission denied/);
  pass('Both call directions enforce membership, device ownership, busy limits, signaling privacy, expiry and relay limits');

  const missedNotice=(await snapshot('worker')).notices.find(n=>n.text.includes('Missed voice call'));
  assert.equal(missedNotice.conversationId,c.id,'A missed call opens the conversation to call back');
  // A 2-minute call that ended normally, and one that dropped: timed to its last heartbeat, not the sweep.
  await db.query("update public.siesie_calls set accepted_at=now()-interval '125 seconds',ended_at=now()-interval '5 seconds',caller_seen=now()-interval '6 seconds',callee_seen=now()-interval '6 seconds' where id=$1",[callId]);
  await db.query("update public.siesie_calls set accepted_at=now()-interval '300 seconds',ended_at=now(),caller_seen=now()-interval '200 seconds',callee_seen=now()-interval '2 seconds' where id=$1",[disconnectedId]);
  const history=async(who)=>(await call(who,'history',{conversationId:c.id})).calls;
  const mine=await history('customer');
  assert.equal(mine.length,4); assert.deepEqual(mine.map(h=>h.state),['ended','declined','ended','missed'],'Newest first (the missed call was backdated above)');
  const byId=Object.fromEntries(mine.map(h=>[h.id,h]));
  assert.equal(byId[callId].outgoing,true); assert.equal(byId[callId].mode,'video'); assert.equal(byId[callId].seconds,120);
  assert.equal(byId[disconnectedId].outgoing,false); assert.equal(byId[disconnectedId].seconds,103,'A dropped call stops at the last heartbeat plus 3 seconds');
  assert.equal(byId[missedId].seconds,null); assert.equal(byId[reverseId].state,'declined');
  assert.equal((await history('worker')).find(h=>h.id===callId).outgoing,false,'Direction is from the viewer');
  await assert.rejects(call('other','history',{conversationId:c.id}), /unavailable/);
  await assert.rejects(call('admin','history',{conversationId:c.id}), /customer or pro/);
  pass('Calls show Calling until the other device rings; history lists both sides\' calls with honest durations; missed calls link to the chat');
  await assert.rejects(action('customer','settings',{commissionPct:0,confirmWindowHours:24}), /Admin/);
  await action('admin','settings',{commissionPct:12,confirmWindowHours:72});
  assert.equal((await snapshot('customer')).settings.commissionPct,12);
  await action('worker','read_notices',{userId:ids.customer});
  assert.ok((await snapshot('worker')).notices.every(n=>n.read));
  assert.ok((await snapshot('customer')).notices.some(n=>!n.read));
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
    title: 'Finished job', service: 'tiling', area: 'East Legon', events: [], quote: { amount: 200, commissionPct: 10 }, payment: { reference: 'sie_' + id.toLowerCase(), amount: 200 }, ...extra })]);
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
  assert.equal((await self('worker')).avatar, undefined, 'A pro never receives the customer photo path');
  assert.equal((await self('admin')).avatar, avatar);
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
  await assert.rejects(profile('worker', { name: 'Real Worker', phone: '0241234567', area: 'East Legon' }), /Customer access/);
  await assert.rejects(profile(null, valid), /permission denied/);
  await profile('customer', { ...valid, avatar: null });
  assert.equal((await self()).avatar, undefined, 'null removes the photo');
  await as('customer', "delete from storage.objects where bucket_id='siesie-private' and name=$1", [avatarPath]);
  assert.equal((await db.query("select count(*)::int as n from storage.objects where name=$1", [avatarPath])).rows[0].n, 0, 'Owners can delete their old photo');
  pass('Customers edit their own name, phone, area and photo; the photo must be their own upload and its path stays private');
  console.log(`Completed ${checks} Supabase contract groups.`);
} catch(error) { console.error(error.message); process.exitCode=1; }
finally { await db.close(); }
