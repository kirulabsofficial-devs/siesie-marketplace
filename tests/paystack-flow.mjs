// End-to-end Paystack flows: the Edge Functions' shared logic against the real
// migrations in PGlite, with a scripted fake of the Paystack API.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyCharge, handleWebhook, PaystackError, processPayouts, recordPayout, resolveDispute, retryPayout, startCheckout, bankCode } from '../supabase/functions/_shared/payments.ts';
import { ghanaPhone, sendAdminAlerts } from '../supabase/functions/_shared/alerts.ts';
import { deleteQueuedFiles, isIdCheckFile } from '../supabase/functions/_shared/files.ts';
import { flushEmails } from '../supabase/functions/_shared/mail/outbox.ts';

const SECRET = 'sk_test_siesie_flow';
const db = new PGlite();
const ids = {
  customer: '10000000-0000-4000-8000-000000000001',
  other: '10000000-0000-4000-8000-000000000002',
  worker: '20000000-0000-4000-8000-000000000001',
  admin: '30000000-0000-4000-8000-000000000001',
};
let checks = 0;
const pass = (name) => { checks++; console.log('PASS ' + name); };
async function as(who, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${who === 'service' ? 'service_role' : who ? 'authenticated' : 'anon'}`);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [ids[who] || '']);
    return (await tx.query(sql, params)).rows;
  });
}
const action = async (who, name, input) => (await as(who, 'select public.siesie_action($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result;
const job = async (id) => (await db.query('select status,data from public.siesie_jobs where id=$1', [id])).rows[0];
const notices = async (who) => (await db.query('select text from public.siesie_notices where user_id=$1', [ids[who]])).rows.map((r) => r.text);

// ── Fake Paystack ───────────────────────────────────────────────────────────
const paystack = {
  calls: [], transactions: new Map(), transfers: new Map(), refunds: [], recipients: 0,
  transferPlan: [], // per POST /transfer: 'success' | 'pending' | 'otp' | 'insufficient' | 'timeout-sent' | 'timeout-lost'
  pay(reference, pesewas, status = 'success') {
    this.transactions.set(reference, { reference, amount: pesewas, currency: 'GHS', status, channel: 'mobile_money', authorization: { bank: 'MTN', last4: '4567' }, paid_at: '2026-10-17T09:00:00.000Z' });
  },
  async call(method, path, body) {
    this.calls.push({ method, path, body });
    const [route, query = ''] = path.split('?');
    if (method === 'POST' && route === '/transaction/initialize') return { authorization_url: `https://checkout.paystack.com/${body.reference}`, reference: body.reference };
    if (method === 'GET' && route.startsWith('/transaction/verify/')) {
      const tx = this.transactions.get(route.slice('/transaction/verify/'.length));
      if (!tx) throw new PaystackError('Transaction reference not found', 400, false);
      return tx;
    }
    if (method === 'POST' && route === '/refund') { this.refunds.push(body); return { id: this.refunds.length, status: 'pending' }; }
    if (method === 'GET' && route === '/bank') {
      return query.includes('mobile_money')
        ? [{ name: 'MTN Mobile Money', code: 'MTN' }, { name: 'Vodafone Cash', code: 'VOD' }, { name: 'AirtelTigo Money', code: 'ATL' }]
        : [{ name: 'GCB Bank Limited', code: '040100' }, { name: 'Ecobank Ghana Limited', code: '130100' }, { name: 'CalBank PLC', code: '140100' }];
    }
    if (method === 'POST' && route === '/transferrecipient') return { recipient_code: `RCP_${++this.recipients}`, details: body };
    if (method === 'POST' && route === '/transfer') {
      if (this.transfers.has(body.reference)) throw new PaystackError('Duplicate Transfer Reference', 400, false);
      const plan = this.transferPlan.shift() ?? 'success';
      if (plan === 'insufficient') throw new PaystackError('Your balance is not enough to fulfil this request', 400, false);
      if (plan === 'timeout-lost') throw new PaystackError('Paystack could not be reached.', 0, true);
      const transfer = { reference: body.reference, amount: body.amount, status: plan === 'timeout-sent' ? 'success' : plan, transfer_code: `TRF_${this.transfers.size + 1}` };
      this.transfers.set(body.reference, transfer);
      if (plan === 'timeout-sent') throw new PaystackError('Paystack could not be reached.', 0, true);
      return transfer;
    }
    if (method === 'GET' && route.startsWith('/transfer/verify/')) {
      const transfer = this.transfers.get(route.slice('/transfer/verify/'.length));
      if (!transfer) throw new PaystackError('Transfer not found', 404, false);
      return transfer;
    }
    throw new Error(`Unexpected Paystack call ${method} ${path}`);
  },
  count(method, route) { return this.calls.filter((c) => c.method === method && c.path.split('?')[0] === route).length; },
};
const deps = {
  rpc: async (name, input) => (await as('service', 'select public.siesie_payments($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result,
  paystack: (method, path, body) => paystack.call(method, path, body),
};
const sign = (body) => createHmac('sha512', SECRET).update(body).digest('hex');
const webhook = (event, data, signature) => { const raw = JSON.stringify({ event, data }); return handleWebhook(deps, SECRET, raw, signature ?? sign(raw)); };

let bookings = 0;
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
async function quotedJob(amount = 200) {
  const id = `SS-FLOW${String(++bookings).padStart(4, '0')}-0001`;
  await action('customer', 'request_booking', { id, workerId: ids.worker, service: 'tiling', title: `Tiling job ${bookings}`, scope: 'Retile the kitchen floor and finish the edges neatly.', area: 'East Legon', address: 'Private street address', preferredDate: tomorrow, photos: [] });
  await action('worker', 'accept', { jobId: id, amount, date: tomorrow, note: '' });
  return id;
}
async function paidJob(amount = 200) {
  const id = await quotedJob(amount);
  const { reference } = await startCheckout(deps, { jobId: id, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  paystack.pay(reference, amount * 100);
  assert.equal((await applyCharge(deps, reference)).outcome, 'recorded');
  return id;
}
async function completedJob(amount = 200) {
  const id = await paidJob(amount);
  await action('worker', 'complete', { jobId: id, note: 'All done', photos: [] });
  return id;
}

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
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
  // A fresh database starts in waitlist mode; this test exercises the open marketplace.
  await db.query("update public.siesie_platform_config set value='live' where key='application_mode'");
  const phones = { customer: '0241234561', other: '0241234562', worker: '0241234563', admin: '0241234567' };
  for (const [who, id] of Object.entries(ids)) await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$3,$2)', [id, JSON.stringify({ role: who === 'worker' ? 'worker' : 'customer', name: who, phone: phones[who], area: 'East Legon' }), `${who}@example.com`]);
  await db.query("update public.siesie_profiles set role='admin' where id=$1", [ids.admin]);
  await action('worker', 'register_worker', {
    name: 'Kwame Mensah', phone: '0241234563', services: ['tiling'], baseArea: 'East Legon', areas: ['East Legon'], bio: 'Tiling kitchens and bathrooms with careful attention to detail.', yearsExperience: 4,
    pricing: { mode: 'quote', from: 100, to: 500, unit: 'per job' }, availability: { days: [1, 2, 3], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0241234563', name: 'Kwame Mensah' },
    ghanaCardNumber: 'GHA-123456789-0',
  });
  // Then sends their ID through Siesie's check (the files and data the app would send).
  const idFile = (name) => `storage://siesie-private/${ids.worker}/verification/${name}.jpg`;
  for (const name of ['front', 'portrait', 'left', 'right']) await as('worker', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [`${ids.worker}/verification/${name}.jpg`]);
  await as('worker', 'select public.siesie_submit_identity($1::jsonb)', [JSON.stringify({
    docKind: 'ghana_card', documentNumber: 'GHA-123456789-0', frontPhoto: idFile('front'), selfie: idFile('portrait'),
    livenessFrames: [idFile('left'), idFile('right')], liveness: { method: 'camera', challenges: ['turn_left', 'turn_right', 'blink'], seconds: 25 },
  })]);
  await action('admin', 'verify_worker', { workerId: ids.worker, approve: true, note: 'Documents checked' });
  // New projects start in manual mode (Paystack Starter). The automatic groups below switch to Paystack Transfers.
  assert.equal((await db.query('select payout_mode from public.siesie_settings')).rows[0].payout_mode, 'manual');
  await db.query("update public.siesie_settings set payout_mode='paystack' where id");

  // ── Collection ────────────────────────────────────────────────────────────
  await assert.rejects(as('customer', "select public.siesie_payments('confirm_due','{}')"), /permission denied/);
  await assert.rejects(as(null, "select public.siesie_payments('confirm_due','{}')"), /permission denied/);
  await assert.rejects(as('customer', 'select * from public.siesie_checkouts'), /permission denied/);
  const j1 = await quotedJob(200);
  await assert.rejects(startCheckout(deps, { jobId: j1, userId: ids.other, email: 'x@example.com', origin: 'https://siesie.app' }), /Booking unavailable/);
  const checkout = await startCheckout(deps, { jobId: j1, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  const init = paystack.calls.at(-1).body;
  assert.equal(init.amount, 20000); assert.equal(init.currency, 'GHS'); assert.deepEqual(init.channels, ['mobile_money', 'card']);
  assert.equal(init.callback_url, `https://siesie.app/jobs/${j1}?payment=${checkout.reference}`);
  assert.equal(checkout.url, `https://checkout.paystack.com/${checkout.reference}`);
  pass('Only the server can touch payment state; checkout belongs to the customer and charges the quote in pesewas');

  assert.equal((await applyCharge(deps, checkout.reference)).outcome, 'not_paid');
  assert.equal(await webhook('charge.success', { reference: checkout.reference }, 'f'.repeat(128)), 401);
  paystack.pay(checkout.reference, 20000, 'abandoned');
  assert.equal(await webhook('charge.success', { reference: checkout.reference }), 200);
  assert.equal((await job(j1)).status, 'quoted', 'A signed event is re-verified; Paystack said the charge did not succeed');
  paystack.pay(checkout.reference, 20000);
  assert.equal(await webhook('charge.success', { reference: checkout.reference }), 200);
  let row = await job(j1);
  assert.equal(row.status, 'in_progress');
  assert.deepEqual({ ...row.data.payment, paidAt: undefined }, { reference: checkout.reference, amount: 200, channel: 'momo', network: 'mtn', payer: 'MoMo ••• 567', paidAt: undefined });
  assert.equal(await webhook('charge.success', { reference: checkout.reference }), 200);
  assert.equal((await applyCharge(deps, checkout.reference)).outcome, 'handled');
  assert.equal((await job(j1)).data.events.filter((e) => e.text.startsWith('Payment of')).length, 1, 'Replays apply the payment once');
  assert.ok((await notices('worker')).some((t) => t.startsWith('Payment secured')));
  pass('Payments apply only after a signed event or customer return is re-verified with Paystack, exactly once');

  const j2 = await quotedJob(150);
  const first = await startCheckout(deps, { jobId: j2, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  const second = await startCheckout(deps, { jobId: j2, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  paystack.pay(first.reference, 15000); paystack.pay(second.reference, 15000);
  assert.equal((await applyCharge(deps, first.reference)).outcome, 'recorded');
  assert.equal((await applyCharge(deps, second.reference)).outcome, 'refund');
  assert.deepEqual(paystack.refunds.at(-1), { transaction: second.reference });
  assert.equal((await db.query('select status from public.siesie_checkouts where reference=$1', [second.reference])).rows[0].status, 'refunded');
  const j3 = await quotedJob(120);
  const short = await startCheckout(deps, { jobId: j3, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  paystack.pay(short.reference, 1000);
  assert.equal((await applyCharge(deps, short.reference)).outcome, 'refund');
  assert.equal((await job(j3)).status, 'quoted');
  const j4 = await quotedJob(90);
  const late = await startCheckout(deps, { jobId: j4, userId: ids.customer, email: 'customer@example.com', origin: 'https://siesie.app' });
  await action('customer', 'cancel', { jobId: j4 });
  paystack.pay(late.reference, 9000);
  assert.equal((await applyCharge(deps, late.reference)).outcome, 'refund');
  assert.equal((await job(j4)).status, 'cancelled');
  assert.equal(paystack.refunds.length, 3);
  pass('Second payments, wrong amounts and payments for withdrawn bookings are refunded in full, never applied');

  // ── Payouts ───────────────────────────────────────────────────────────────
  await action('worker', 'complete', { jobId: j1, note: 'Floor finished', photos: [] });
  await action('customer', 'confirm', { jobId: j1 });
  assert.deepEqual([(await job(j1)).data.payout.gross, (await job(j1)).data.payout.commission, (await job(j1)).data.payout.net], [200, 10, 190]);
  paystack.transferPlan.push('pending');
  let summary = await processPayouts(deps);
  assert.equal(summary.processing, 1);
  const recipient = paystack.calls.find((c) => c.path === '/transferrecipient').body;
  assert.deepEqual(recipient, { type: 'mobile_money', name: 'Kwame Mensah', account_number: '0241234563', bank_code: 'MTN', currency: 'GHS' });
  const transfer = paystack.calls.find((c) => c.path === '/transfer').body;
  assert.deepEqual(transfer, { source: 'balance', amount: 19000, recipient: 'RCP_1', reference: `${j1.toLowerCase()}-p1`, currency: 'GHS', reason: `Siesie payout for ${j1}` });
  row = await job(j1);
  assert.equal(row.status, 'confirmed'); assert.equal(row.data.payout.status, 'sending'); assert.equal(row.data.payout.destination, 'MoMo 024 ••• 563');
  assert.equal((await processPayouts(deps)).claimed, 0, 'A transfer in flight is not sent twice');
  assert.equal(await webhook('transfer.success', { reference: `${j1.toLowerCase()}-p1`, transfer_code: 'TRF_1' }), 200);
  row = await job(j1);
  assert.equal(row.status, 'closed'); assert.equal(row.data.payout.status, 'sent');
  assert.ok((await notices('worker')).some((t) => t.startsWith('GH₵ 190.00 sent to MoMo 024 ••• 563')));
  assert.equal(await webhook('transfer.success', { reference: `${j1.toLowerCase()}-p1` }), 200);
  assert.equal((await job(j1)).data.events.filter((e) => e.text.startsWith('Payout of')).length, 1);
  pass('Confirming queues 90% for the worker; Siesie keeps 10% and the transfer closes the job once, on Paystack\'s word');

  const j5 = await completedJob(300);
  await action('customer', 'confirm', { jobId: j5 });
  paystack.transferPlan.push('insufficient');
  summary = await processPayouts(deps);
  assert.equal(summary.failed, 1);
  row = await job(j5);
  assert.equal(row.data.payout.status, 'failed'); assert.match(row.data.payout.failure, /balance is not enough/);
  assert.ok((await notices('admin')).some((t) => t.includes('failed: Your balance is not enough')));
  assert.equal(paystack.count('POST', '/transferrecipient'), 1, 'The recipient is reused while payout details are unchanged');
  await assert.rejects(retryPayout(deps, { jobId: j5, adminId: ids.customer }), /Admin access required/);
  summary = await retryPayout(deps, { jobId: j5, adminId: ids.admin });
  assert.equal(summary.sent, 1);
  row = await job(j5);
  assert.equal(row.status, 'closed'); assert.equal(row.data.payout.reference, `${j5.toLowerCase()}-p2`);
  await assert.rejects(retryPayout(deps, { jobId: j5, adminId: ids.admin }), /Only a failed payout/);
  pass('A failed transfer alerts admins; only an admin can retry it, under a new transfer reference');

  const j6 = await completedJob(100);
  await action('customer', 'confirm', { jobId: j6 });
  paystack.transferPlan.push('timeout-sent');
  assert.equal((await processPayouts(deps)).unresolved, 1);
  assert.equal((await job(j6)).data.payout.status, 'sending');
  assert.equal((await processPayouts(deps)).claimed, 0);
  await db.query(`update public.siesie_jobs set data=jsonb_set(data,'{payout,claimedAt}',to_jsonb(now()-interval '11 minutes')) where id=$1`, [j6]);
  assert.equal((await processPayouts(deps)).sent, 1);
  assert.equal(paystack.calls.filter((c) => c.path === '/transfer' && c.body.reference === `${j6.toLowerCase()}-p1`).length, 1, 'An unanswered transfer that went through is never sent again');
  assert.equal((await job(j6)).status, 'closed');
  const j7 = await completedJob(100);
  await action('customer', 'confirm', { jobId: j7 });
  paystack.transferPlan.push('timeout-lost');
  assert.equal((await processPayouts(deps)).unresolved, 1);
  await db.query(`update public.siesie_jobs set data=jsonb_set(data,'{payout,claimedAt}',to_jsonb(now()-interval '11 minutes')) where id=$1`, [j7]);
  assert.equal((await processPayouts(deps)).sent, 1);
  assert.equal(paystack.transfers.get(`${j7.toLowerCase()}-p1`).status, 'success');
  pass('Unanswered transfers are checked with Paystack before any resend, so a timeout never pays twice');

  const j8 = await completedJob(250);
  await db.query(`update public.siesie_jobs set data=jsonb_set(data,'{confirmBy}',to_jsonb(now()-interval '1 minute')) where id=$1`, [j8]);
  summary = await processPayouts(deps);
  assert.equal(summary.confirmed, 1); assert.equal(summary.sent, 1);
  row = await job(j8);
  assert.equal(row.status, 'closed'); assert.equal(row.data.autoConfirmed, true); assert.equal(row.data.payout.net, 237.5);
  pass('An inspection window that runs out confirms the job and pays the worker automatically');

  const j9 = await paidJob(200);
  await action('customer', 'dispute', { jobId: j9, reason: 'poor_quality', details: 'Several tiles are loose and uneven.', evidence: [] });
  await assert.rejects(resolveDispute(deps, { jobId: j9, adminId: ids.worker, toWorker: 200, note: 'Trying to pay myself the full amount.' }), /Admin access required/);
  await assert.rejects(resolveDispute(deps, { jobId: j9, adminId: ids.admin, toWorker: 250, note: 'More than the customer paid here.' }), /between zero and the held amount/);
  const result = await resolveDispute(deps, { jobId: j9, adminId: ids.admin, toWorker: 120, note: 'Half the floor needs redoing; split agreed by phone.' });
  assert.equal(result.refunded, true); assert.equal(result.payouts.sent, 1);
  const paid = await job(j9);
  assert.deepEqual(paystack.refunds.at(-1), { transaction: paid.data.payment.reference, amount: 8000 });
  assert.equal(paid.status, 'closed'); assert.equal(paid.data.dispute.resolution.outcome, 'split');
  assert.equal(paid.data.refund.amount, 80); assert.equal(paid.data.refund.status, 'pending');
  assert.equal(paid.data.payout.net, 114); assert.equal(paid.data.payout.status, 'sent');
  assert.equal(await webhook('refund.processed', { transaction_reference: paid.data.payment.reference, id: 3 }), 200);
  assert.equal((await job(j9)).data.refund.status, 'processed');
  await assert.rejects(resolveDispute(deps, { jobId: j9, adminId: ids.admin, toWorker: 0, note: 'A second decision on the same case.' }), /already been resolved/);
  pass('Dispute decisions refund the customer\'s share through Paystack and pay the worker the rest less commission');

  await db.query(`update public.siesie_worker_private set payout='{"type":"bank","bank":"GCB Bank","number":"1234567890123","name":"Kwame Mensah"}' where id=$1`, [ids.worker]);
  const j10 = await completedJob(400);
  await action('customer', 'confirm', { jobId: j10 });
  assert.equal((await processPayouts(deps)).sent, 1);
  assert.deepEqual(paystack.calls.filter((c) => c.path === '/transferrecipient').at(-1).body, { type: 'ghipss', name: 'Kwame Mensah', account_number: '1234567890123', bank_code: '040100', currency: 'GHS' });
  assert.equal((await job(j10)).data.payout.destination, 'GCB Bank ••0123');
  assert.equal(bankCode('Ecobank Ghana', [{ name: 'Ecobank Ghana Limited', code: '130100' }, { name: 'GCB Bank Limited', code: '040100' }]), '130100');
  assert.equal(bankCode('Unknown Savings', [{ name: 'GCB Bank Limited', code: '040100' }]), null);
  pass('Changed payout details get a new Paystack recipient; bank names map to Paystack bank codes');

  // ── Manual payouts (Paystack Starter accounts can't send Transfers) ────────
  await db.query("update public.siesie_settings set payout_mode='manual' where id");
  const transfersBefore = paystack.count('POST', '/transfer');
  const m1 = await completedJob(200);
  await action('customer', 'confirm', { jobId: m1 });
  const m1Title = (await job(m1)).data.title;
  assert.equal((await processPayouts(deps)).claimed, 0);
  await processPayouts(deps);
  assert.equal((await notices('admin')).filter((t) => t === `Send GH₵ 190.00 to the worker for “${m1Title}”, then record the transaction in Payouts.`).length, 1, 'Admins are told once per payout');
  row = await job(m1);
  assert.equal(row.status, 'confirmed'); assert.equal(row.data.payout.status, 'queued');
  await assert.rejects(recordPayout(deps, { jobId: m1, adminId: ids.customer, reference: 'MP261106.1200.A00001' }), /Admin access required/);
  await assert.rejects(recordPayout(deps, { jobId: m1, adminId: ids.admin, reference: 'x' }), /transaction ID/);
  await recordPayout(deps, { jobId: m1, adminId: ids.admin, reference: 'MP261106.1200.A00001' });
  row = await job(m1);
  assert.equal(row.status, 'closed'); assert.equal(row.data.payout.status, 'sent'); assert.equal(row.data.payout.manual, true);
  assert.equal(row.data.payout.reference, 'MP261106.1200.A00001'); assert.equal(row.data.payout.destination, 'GCB Bank ••0123');
  assert.ok((await notices('worker')).includes(`GH₵ 190.00 sent to GCB Bank ••0123 for “${m1Title}”. Transaction ID MP261106.1200.A00001.`));
  await assert.rejects(recordPayout(deps, { jobId: m1, adminId: ids.admin, reference: 'MP261106.1200.A00002' }), /No payout is waiting/);

  const m2 = await completedJob(100);
  await db.query(`update public.siesie_jobs set data=jsonb_set(data,'{confirmBy}',to_jsonb(now()-interval '1 minute')) where id=$1`, [m2]);
  summary = await processPayouts(deps);
  assert.equal(summary.confirmed, 1); assert.equal(summary.claimed, 0);
  await assert.rejects(recordPayout(deps, { jobId: m2, adminId: ids.admin, reference: 'mp261106.1200.a00001' }), /already recorded/);

  const m3 = await paidJob(200);
  await action('customer', 'dispute', { jobId: m3, reason: 'poor_quality', details: 'Half the tiles are cracked already.', evidence: [] });
  const decided = await resolveDispute(deps, { jobId: m3, adminId: ids.admin, toWorker: 100, note: 'Half the floor was done properly; split agreed.' });
  assert.equal(decided.refunded, true); assert.equal(decided.payouts.claimed, 0);
  assert.deepEqual(paystack.refunds.at(-1), { transaction: (await job(m3)).data.payment.reference, amount: 10000 });
  assert.equal((await job(m3)).data.payout.status, 'queued');
  await recordPayout(deps, { jobId: m3, adminId: ids.admin, reference: 'MP261106.1200.A00003' });
  assert.equal((await job(m3)).data.payout.status, 'sent');
  assert.equal(paystack.count('POST', '/transfer'), transfersBefore, 'Manual mode never sends a Paystack Transfer');

  await db.query("update public.siesie_settings set payout_mode='paystack' where id");
  assert.equal((await as('admin', 'select public.siesie_snapshot() as s'))[0].s.settings.payoutMode, 'paystack');
  await assert.rejects(recordPayout(deps, { jobId: m2, adminId: ids.admin, reference: 'MP261106.1200.A00004' }), /sent through Paystack/);
  assert.equal((await processPayouts(deps)).sent, 1, 'Switching to Paystack sends the payouts still waiting');
  assert.equal((await job(m2)).status, 'closed');
  pass('Manual mode queues payouts for admins to send, tells them once, and records each transaction ID exactly once');

  // ── Admin notices and alerts ──────────────────────────────────────────────
  const j9Title = (await job(j9)).data.title;
  let adminTexts = await notices('admin');
  assert.equal(adminTexts.filter((t) => /sent their ID for verification\.$/.test(t)).length, 1);
  assert.equal(adminTexts.filter((t) => t === `New dispute on “${j9Title}”. The payment is on hold until an admin decides.`).length, 1, 'One notice per dispute, however often the job changes afterwards');
  await assert.rejects(as('customer', "select public.siesie_alerts('claim','{}')"), /permission denied/);
  await assert.rejects(as(null, "select public.siesie_alerts('claim','{}')"), /permission denied/);
  const outbox = []; let down = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body), channel = url.includes('resend') ? 'email' : 'sms';
    outbox.push({ url, channel, headers: init.headers, body });
    if (down.includes(channel)) return new Response(JSON.stringify({ message: 'Provider down' }), { status: 503 });
    return channel === 'email' ? Response.json({ id: 'em_' + outbox.length }) : Response.json({ status: 'success', data: [{ recipient: body.recipients[0], id: 'sms_' + outbox.length }] });
  };
  const alertDeps = { rpc: async (name, input) => (await as('service', 'select public.siesie_alerts($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result, fetch: fakeFetch };
  const alertConfig = { siteUrl: 'https://siesie.app', resendKey: 're_test', emailFrom: 'Siesie <alerts@siesie.app>', arkeselKey: 'ark_test', smsSender: 'Siesie' };
  const unalerted = async () => Number((await db.query('select count(*) from public.siesie_notices where user_id=$1 and alerted_at is null', [ids.admin])).rows[0].count);
  const waiting = await unalerted();
  assert.ok(waiting >= 5);
  assert.deepEqual(await sendAdminAlerts(alertDeps, { siteUrl: 'https://siesie.app' }), { admins: 0, email: 0, sms: 0, failed: 0 });
  assert.equal(await unalerted(), waiting, 'Nothing is claimed until a channel is configured');
  assert.deepEqual(await sendAdminAlerts(alertDeps, alertConfig), { admins: 1, email: 1, sms: 1, failed: 0 });
  const [email, sms] = outbox;
  assert.equal(email.url, 'https://api.resend.com/emails'); assert.equal(email.headers.Authorization, 'Bearer re_test'); assert.match(email.headers['Idempotency-Key'], /^siesie-alert-[0-9a-f]{64}$/);
  assert.deepEqual(email.body.to, ['admin@example.com']); assert.equal(email.body.from, 'Siesie <alerts@siesie.app>');
  assert.equal(email.body.subject, `Siesie: ${waiting} things need your attention`);
  assert.ok(email.body.text.includes(`New dispute on “${j9Title}”`) && email.body.text.includes(`https://siesie.app/admin/disputes/${j9}`));
  assert.ok(email.body.text.includes('https://siesie.app/admin/verifications'));
  assert.equal(sms.url, 'https://sms.arkesel.com/api/v2/sms/send'); assert.equal(sms.headers['api-key'], 'ark_test');
  assert.equal(sms.body.sender, 'Siesie'); assert.deepEqual(sms.body.recipients, ['233241234567']);
  assert.ok(sms.body.message.length <= 160 && /^[\x20-\x7E]+$/.test(sms.body.message), 'One plain-text SMS part');
  assert.ok(sms.body.message.startsWith(`Siesie admin: ${waiting} new alerts. Latest: `) && sms.body.message.endsWith(' siesie.app/admin'));
  assert.equal(await unalerted(), 0);
  assert.deepEqual(await sendAdminAlerts(alertDeps, alertConfig), { admins: 0, email: 0, sms: 0, failed: 0 }, 'Each notice is alerted once');

  const a1 = await paidJob(120);
  await action('customer', 'dispute', { jobId: a1, reason: 'poor_quality', details: 'The grout is already cracking badly.', evidence: [] });
  down = ['email', 'sms'];
  assert.deepEqual(await sendAdminAlerts(alertDeps, alertConfig), { admins: 1, email: 0, sms: 0, failed: 1 });
  assert.equal(await unalerted(), 1, 'An alert no channel delivered is released for the next run');
  down = [];
  outbox.length = 0;
  assert.deepEqual(await sendAdminAlerts(alertDeps, alertConfig), { admins: 1, email: 1, sms: 1, failed: 0 });
  const a1Title = (await job(a1)).data.title;
  assert.equal(outbox[0].body.subject, `Siesie: New dispute on “${a1Title}”. The payment is on hold until an admin decides.`);
  assert.equal(outbox[1].body.message, `Siesie admin: New dispute on "${a1Title}". The payment is on hold until an admin decides. siesie.app/admin`);
  await db.query("select siesie_private.notify_admins('Refunding unapplied payment sie_test (GH₵ 90.00) needs attention.', null)");
  down = ['email'];
  assert.deepEqual(await sendAdminAlerts(alertDeps, alertConfig), { admins: 1, email: 0, sms: 1, failed: 0 });
  assert.equal(await unalerted(), 0, 'An alert that reached the admin by SMS is not repeated by email');
  assert.match(outbox.at(-1).body.message, /\(GHS 90\.00\)/);
  assert.equal(ghanaPhone('+233 24 123 4567'), '233241234567'); assert.equal(ghanaPhone('024-123-4567'), '233241234567'); assert.equal(ghanaPhone('12345'), null);
  pass('Admins are notified of disputes and verifications, and alerted once by email and SMS, retrying only undelivered alerts');

  // ── Customer and pro emails ───────────────────────────────────────────────
  const declinedId = `SS-FLOW${String(++bookings).padStart(4, '0')}-0001`;
  await action('customer', 'request_booking', { id: declinedId, workerId: ids.worker, service: 'tiling', title: 'Patio tiles', scope: 'Lay tiles on the small patio at the back of the house.', area: 'East Legon', address: 'Private street address', preferredDate: tomorrow, photos: [] });
  await action('worker', 'decline', { jobId: declinedId, reason: 'Fully booked this month.' });
  await db.query("update public.siesie_workers set verification='pending' where id=$1", [ids.worker]);
  await action('admin', 'verify_worker', { workerId: ids.worker, approve: false, note: 'The Ghana Card photo is blurry, please retake it.' });
  await assert.rejects(as('customer', 'select * from public.siesie_emails'), /permission denied/);
  await assert.rejects(as('customer', "select public.siesie_mail('claim','{}')"), /permission denied/);
  const queue = async () => (await db.query('select id, kind, user_id, job_id, data, status, attempts, last_error from public.siesie_emails order by created_at, kind')).rows;
  const kindsFor = (rows, jobId) => rows.filter((r) => r.job_id === jobId).map((r) => r.kind).sort();
  let mail = await queue();
  assert.deepEqual(kindsFor(mail, j1), ['new_booking', 'payment_receipt', 'payment_secured', 'payout_receipt', 'quote_received', 'work_completed'], 'One email per key moment, even though webhooks were replayed');
  assert.deepEqual(kindsFor(mail, j2), ['new_booking', 'payment_receipt', 'payment_secured', 'payment_unapplied', 'quote_received']);
  assert.deepEqual(kindsFor(mail, j4), ['booking_cancelled', 'new_booking', 'payment_unapplied', 'quote_received']);
  assert.deepEqual(kindsFor(mail, j9), ['dispute_opened', 'dispute_resolved', 'dispute_resolved', 'new_booking', 'payment_receipt', 'payment_secured', 'payout_receipt', 'quote_received', 'refund_receipt']);
  assert.deepEqual(kindsFor(mail, declinedId), ['booking_declined', 'new_booking']);
  assert.deepEqual(mail.filter((r) => !r.job_id).map((r) => r.kind), ['verification_approved', 'verification_rejected']);
  const receipt = mail.find((r) => r.job_id === j1 && r.kind === 'payment_receipt');
  assert.equal(receipt.user_id, ids.customer); assert.equal(receipt.data.payment.amount, 200); assert.equal(receipt.data.workerName, 'Kwame Mensah');
  assert.equal(mail.find((r) => r.job_id === j1 && r.kind === 'new_booking').user_id, ids.worker);
  assert.equal(mail.find((r) => r.job_id === j9 && r.kind === 'refund_receipt').data.refund.amount, 80);

  const resend = { sent: [], plan: [] }; // per send: 'ok' | 500 | 422
  const resendFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    resend.sent.push({ url, headers: init.headers, body });
    const outcome = resend.plan.shift() ?? 'ok';
    if (outcome !== 'ok') return new Response(JSON.stringify({ message: outcome === 422 ? 'Invalid `to` field.' : 'Internal error' }), { status: outcome });
    return Response.json({ id: `re_${resend.sent.length}` });
  };
  const mailDeps = { rpc: async (name, input) => (await as('service', 'select public.siesie_mail($1,$2::jsonb) as result', [name, JSON.stringify(input)]))[0].result, fetch: resendFetch, pause: async () => { } };
  const mailConfig = { resendKey: 're_test', from: 'Siesie <hello@siesie.app>', replyTo: 'support@siesie.app', site: 'https://siesie.app' };
  assert.deepEqual(await flushEmails(mailDeps, { ...mailConfig, resendKey: undefined }), { claimed: 0, sent: 0, skipped: 0, retry: 0, failed: 0 }, 'Nothing is claimed until Resend is configured');
  await db.query("update auth.users set email=null where id=$1", [ids.other]);
  await db.query("select siesie_private.queue_email($1,'quote_received',null,'{}'::jsonb)", [ids.other]);
  await db.query("select siesie_private.queue_email($1,'mystery',null,'{}'::jsonb)", [ids.customer]);
  await db.query("select siesie_private.queue_email($1,'verification_approved',null,'{}'::jsonb)", [ids.worker]);
  await db.query("update public.siesie_emails set created_at=now()-interval '4 days' where kind='verification_approved' and data='{}'::jsonb");
  resend.plan.push(500, 422);
  let flushed = await flushEmails(mailDeps, mailConfig);
  assert.equal(flushed.claimed, 20); assert.equal(flushed.retry, 1); assert.equal(flushed.failed, 1); assert.equal(flushed.sent, 18);
  mail = await queue();
  assert.equal(mail.filter((r) => r.status === 'queued' && r.attempts === 1).length, 1, 'A 500 goes back in the queue');
  assert.match(mail.find((r) => r.status === 'failed' && r.last_error?.startsWith('Resend 422')).last_error, /Invalid/);
  assert.equal(mail.find((r) => r.kind === 'verification_approved' && Object.keys(r.data).length === 0).status, 'failed', 'Emails older than 3 days are given up on');
  while ((flushed = await flushEmails(mailDeps, mailConfig)).claimed) { }
  mail = await queue();
  assert.equal(mail.find((r) => r.user_id === ids.other).status, 'skipped');
  assert.equal(mail.find((r) => r.kind === 'mystery').status, 'failed');
  assert.ok(mail.every((r) => ['sent', 'skipped', 'failed'].includes(r.status)));
  const firstSend = resend.sent[0];
  assert.equal(firstSend.url, 'https://api.resend.com/emails'); assert.equal(firstSend.headers.Authorization, 'Bearer re_test');
  assert.equal(new Set(resend.sent.map((s) => s.headers['Idempotency-Key'])).size, resend.sent.length - 1, 'The retried email reuses its idempotency key');
  assert.equal(firstSend.body.from, 'Siesie <hello@siesie.app>'); assert.equal(firstSend.body.reply_to, 'support@siesie.app');
  const sentReceipt = resend.sent.find((s) => s.body.tags[0].value === 'payment_receipt');
  assert.deepEqual(sentReceipt.body.to, ['customer@example.com']);
  assert.match(sentReceipt.body.subject, /^Receipt: GH₵ \d/);
  assert.ok(sentReceipt.body.html.includes('https://siesie.app/email/kente-strip.png') && sentReceipt.body.html.includes('https://siesie.app/jobs/'));
  assert.ok(sentReceipt.body.text.includes('Total paid: GH₵'));
  const payoutMail = resend.sent.find((s) => s.body.tags[0].value === 'payout_receipt' && s.body.subject.includes('GH₵ 190.00'));
  assert.deepEqual(payoutMail.body.to, ['worker@example.com']); assert.ok(payoutMail.body.html.includes('/work/earnings'));
  for (const s of resend.sent) {
    assert.ok(!/undefined|NaN|\[object Object\]/.test(s.body.html + s.body.text + s.body.subject), `No placeholder leaks in ${s.body.tags[0].value}`);
    assert.ok(Buffer.byteLength(s.body.html) < 60_000, 'Under Gmail\'s clipping size');
  }
  // An SMS that fails is tried again on its own: the person never gets the same email twice.
  const texted = []; let smsDown = true;
  const bothFetch = async (url, init) => {
    const channel = url.includes('resend') ? 'email' : 'sms'; texted.push(channel);
    if (channel === 'email') return Response.json({ id: 'em_once' });
    return smsDown ? new Response(JSON.stringify({ message: 'Provider down' }), { status: 503 }) : Response.json({ status: 'success', data: [{ id: 'sms_later' }] });
  };
  const bothConfig = { ...mailConfig, arkeselKey: 'ark_test', smsSender: 'Siesie' };
  await db.query("select siesie_private.queue_email($1,'verification_approved',null,'{\"smsTest\":true}'::jsonb)", [ids.worker]);
  await flushEmails({ ...mailDeps, fetch: bothFetch }, bothConfig);
  smsDown = false;
  await flushEmails({ ...mailDeps, fetch: bothFetch }, bothConfig);
  assert.deepEqual(texted, ['email', 'sms', 'sms'], 'Only the SMS is sent again');
  const both = (await db.query("select status,sms_status from public.siesie_emails where data->>'smsTest'='true'")).rows;
  assert.deepEqual(both, [{ status: 'sent', sms_status: 'sent' }]);
  await db.query("update public.siesie_emails set status='sending', claimed_at=now()-interval '11 minutes' where kind='booking_declined'");
  assert.equal((await flushEmails(mailDeps, mailConfig)).claimed, 1, 'A send that never reported back is picked up again');
  const arkesel = { sent: [] };
  const arkeselFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes('arkesel.com')) {
      arkesel.sent.push({ url, headers: init.headers, body });
      return Response.json({ status: 'success', data: [{ id: `ark_${arkesel.sent.length}`, recipient: body.recipients?.[0] }] });
    }
    return resendFetch(url, init);
  };
  await db.query("insert into public.siesie_notices(user_id,job_id,text) values ($1,$2,'Missed voice call from Ama Boateng.')", [ids.worker, j1]);
  const smsFlushed = await flushEmails({ ...mailDeps, fetch: arkeselFetch }, { ...mailConfig, arkeselKey: 'ark_test', smsSender: 'Siesie' });
  assert.equal(smsFlushed.sent, 1, 'Missed call notice triggers both email and Arkesel SMS');
  assert.equal(arkesel.sent.length, 1);
  assert.equal(arkesel.sent[0].url, 'https://sms.arkesel.com/api/v2/sms/send');
  assert.equal(arkesel.sent[0].headers['api-key'], 'ark_test');
  assert.deepEqual(arkesel.sent[0].body.recipients, ['233241234563']);
  assert.ok(arkesel.sent[0].body.message.includes('Missed voice call from Ama Boateng'));
  const missedRow = (await db.query("select status, sms_status, sms_provider_id from public.siesie_emails where kind='missed_call'")).rows[0];
  assert.equal(missedRow.status, 'sent');
  assert.equal(missedRow.sms_status, 'sent');
  assert.equal(missedRow.sms_provider_id, 'ark_1');
  pass('Customers and workers are emailed and texted via Arkesel once at each key moment, with receipts, retries and nothing sent twice');

  // ── Google OAuth worker role promotion & Siesie's ID check ──
  const googleProId = '40000000-0000-4000-8000-000000000001';
  ids.googlePro = googleProId;
  await db.query(
    'insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
    [googleProId, 'googlepro@example.com', JSON.stringify({ full_name: 'Kofi Mensah (Google)' })],
  );
  // Google OAuth creates a default customer profile first; claim_worker_role promotes it cleanly.
  assert.equal((await db.query('select role from public.siesie_profiles where id=$1', [googleProId])).rows[0].role, 'customer');
  await action('googlePro', 'claim_worker_role', {});
  assert.equal((await db.query('select role from public.siesie_profiles where id=$1', [googleProId])).rows[0].role, 'worker');
  await action('googlePro', 'register_worker', {
    name: 'Kofi Mensah', phone: '0249998877', services: ['plumbing'], baseArea: 'East Legon', areas: ['East Legon'],
    bio: 'Master plumber with 8 years of residential pipe and fixture repair experience.', yearsExperience: 8,
    pricing: { mode: 'quote', from: 120, to: 450, unit: 'per job' }, availability: { days: [1, 2, 3, 4, 5], note: '' },
    payout: { type: 'momo', network: 'mtn', number: '0249998877', name: 'Kofi Mensah' },
  });
  // Kofi sends his ID through Siesie's own check: an ID photo, a selfie and two head turns.
  const kofiFile = (name) => `${googleProId}/verification/${name}.jpg`;
  for (const name of ['front', 'selfie', 'left', 'right']) await as('googlePro', "insert into storage.objects(bucket_id,name) values('siesie-private',$1)", [kofiFile(name)]);
  await as('googlePro', 'select public.siesie_submit_identity($1::jsonb)', [JSON.stringify({
    docKind: 'ghana_card', documentNumber: 'GHA-987654321-1',
    frontPhoto: `storage://siesie-private/${kofiFile('front')}`, selfie: `storage://siesie-private/${kofiFile('selfie')}`,
    livenessFrames: [`storage://siesie-private/${kofiFile('left')}`, `storage://siesie-private/${kofiFile('right')}`],
    liveness: { method: 'camera', challenges: ['blink', 'turn_left', 'turn_right'], seconds: 18 },
  })]);
  assert.ok((await notices('admin')).includes('Kofi Mensah sent their ID for verification.'), 'Admins are told when the ID arrives');
  await action('admin', 'verify_worker', { workerId: googleProId, approve: true, note: 'Ghana Card and face check match.' });
  const kofiDocs = (await db.query('select documents from public.siesie_worker_private where id=$1', [googleProId])).rows[0].documents;
  assert.equal(kofiDocs.provider, 'siesie');
  assert.equal(kofiDocs.number, 'GHA-987654321-1');
  assert.equal(kofiDocs.selfie, undefined);
  assert.ok(kofiDocs.imagesDeletedAt);
  pass('Google OAuth worker promotion and Siesie\'s ID check activate the worker on an admin\'s approval and notify admins');

  // siesie-files deletes the queued files through the Storage API and records it.
  const kofiObjects = async () => (await db.query("select name from storage.objects where bucket_id='siesie-private' and name like $1 order by name", [`${googleProId}/%`])).rows.map((r) => r.name);
  const removed = [];
  let storageDown = true;
  const fileDeps = {
    rpc: async (act, input) => (await as('service', 'select public.siesie_file_queue($1,$2::jsonb) as result', [act, JSON.stringify(input)]))[0].result,
    remove: async (bucket, paths) => {
      if (storageDown) return { error: 'Storage is unavailable' };
      removed.push(...paths.map((path) => `${bucket}/${path}`));
      await db.query('delete from storage.objects where bucket_id=$1 and name = any($2)', [bucket, paths]);
      return {};
    },
  };
  // A row that isn't an ID check file is never deleted, even if it reaches the queue.
  await db.query("insert into siesie_private.file_deletions(bucket,path,reason) values('siesie-private',$1,'test')", [`${ids.customer}/jobs/SS-1/photo.jpg`]);
  assert.deepEqual(await deleteQueuedFiles(fileDeps), { deleted: 0, failed: 9 }, 'Storage being down fails the run and keeps the files queued');
  assert.equal((await kofiObjects()).length, 4);
  storageDown = false;
  assert.deepEqual(await deleteQueuedFiles(fileDeps), { deleted: 0, failed: 0 }, 'Failed files wait before the next try');
  await db.query("update siesie_private.file_deletions set tried_at=now()-interval '6 minutes'");
  assert.deepEqual(await deleteQueuedFiles(fileDeps), { deleted: 8, failed: 1 }, "Kwame's and Kofi's photos go; the other file is left alone");
  assert.deepEqual(await kofiObjects(), []);
  assert.deepEqual(removed.filter((r) => r.includes(googleProId)).sort(), ['front', 'left', 'right', 'selfie'].map((n) => `siesie-private/${kofiFile(n)}`));
  assert.equal(removed.length, 8);
  const fileRows = (await db.query('select path, deleted_at, last_error from siesie_private.file_deletions order by id')).rows;
  assert.ok(fileRows.filter((f) => f.path.includes('/verification/')).every((f) => f.deleted_at && !f.last_error));
  assert.match(fileRows.find((f) => f.path.includes('/jobs/')).last_error, /Not an ID check file/);
  assert.equal(isIdCheckFile({ bucket: 'siesie-portfolio', path: kofiFile('front') }), false);
  assert.equal(isIdCheckFile({ bucket: 'siesie-private', path: `${googleProId}/verification/../avatar/a.jpg` }), false);
  pass('siesie-files deletes ID photos after the decision through the Storage API, retries later when storage fails, and never touches other files');

  console.log(`Completed ${checks} Paystack flow groups.`);
} catch (error) { console.error(error); process.exitCode = 1; }
finally { await db.close(); }
