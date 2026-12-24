import assert from 'node:assert/strict';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { applyCharge, processPayouts, recordPayout, startCheckout } from '../supabase/functions/_shared/payments.ts';
import { handleRequest } from '../supabase/functions/_shared/assistant.ts';
import { deleteQueuedFiles } from '../supabase/functions/_shared/files.ts';
import { composePush } from '../supabase/functions/_shared/push.ts';
import { compose } from '../supabase/functions/_shared/mail/templates.ts';

// Isolated integration test: real PostgreSQL migrations, real UI and browser
// WebRTC; mocked Supabase HTTP auth/storage and local ICE instead of paid TURN.
// The payment Edge Functions run their real shared logic against a fake Paystack.
// This does not verify deployed Supabase, Paystack, email delivery or cross-network TURN.
process.env.VITE_SUPABASE_URL = 'https://siesie-test.supabase.co';
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_only';
const db = new PGlite();
const customer = '10000000-0000-4000-8000-000000000001';
const worker = '20000000-0000-4000-8000-000000000001';
const users = new Map();
let server, browser, lastPage, base;
// Fake Paystack: a checkout counts as paid once the browser has visited its page.
const paidCheckouts = new Map();
const paystack = async (method, path, body) => {
  const route = path.split('?')[0];
  if (method === 'POST' && route === '/transaction/initialize') { paidCheckouts.set(body.reference, { amount: body.amount, callback: body.callback_url, paid: false }); return { authorization_url: 'https://checkout.paystack.com/' + body.reference }; }
  if (method === 'GET' && route.startsWith('/transaction/verify/')) {
    const reference = route.split('/').at(-1), checkout = paidCheckouts.get(reference);
    return { reference, status: checkout?.paid ? 'success' : 'abandoned', amount: checkout?.amount ?? 0, currency: 'GHS', channel: 'mobile_money', authorization: { bank: 'MTN', last4: '4567' }, paid_at: new Date().toISOString() };
  }
  if (method === 'GET' && route === '/bank') return [{ name: 'MTN Mobile Money', code: 'MTN' }];
  if (method === 'POST' && route === '/transferrecipient') return { recipient_code: 'RCP_test' };
  if (method === 'POST' && route === '/transfer') return { reference: body.reference, status: 'success', transfer_code: 'TRF_test' };
  throw new Error('Unexpected Paystack call ' + method + ' ' + path);
};
const payments = {
  paystack,
  rpc: async (name, input) => db.transaction(async tx => { await tx.exec('set local role service_role'); return (await tx.query('select public.siesie_payments($1,$2::jsonb) as result', [name, JSON.stringify(input)])).rows[0].result; }),
};
// Siesie Assistant's Edge Function: the real shared rules over the service-role door; keyword rules stand in for Claude.
const assistantService = async (action, input) => db.transaction(async tx => { await tx.exec('set local role service_role'); return (await tx.query('select public.siesie_assistant_service($1,$2::jsonb) as result', [action, JSON.stringify(input)])).rows[0].result; });
const assistantDeps = {
  load: (customerId, feedbackId) => assistantService('load', { customerId, feedbackId }),
  loadJob: (customerId, jobId) => assistantService('load_job', { customerId, jobId }),
  inbox: (customerId) => assistantService('inbox', { customerId }),
  apply: (input) => assistantService('apply', input),
  report: (input) => assistantService('report', input),
  say: (input) => assistantService('say', input),
  log: () => { },
};
const errors = [];
const samplePhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3foAAAAASUVORK5CYII=', 'base64');
const formSubmissions = [];
// Uploaded files by storage path. failUploads makes the next ones fail, as a dropped connection would;
// dropUpload makes only the nth upload from now fail.
const files = new Map();
let failUploads = 0, dropUpload = 0;
async function as(id, sql, params = []) {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${id ? 'authenticated' : 'anon'}`);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [id || '']);
    return (await tx.query(sql, params)).rows;
  });
}
const jwt = id => ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'test-signature'].join('.');
function account(id, email, name, role, phone = '0241234567') {
  const user = { id, email, role: 'authenticated', aud: 'authenticated', created_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: { name, role, phone, area: 'East Legon' } };
  users.set(id, user); return user;
}
const session = user => ({ access_token: jwt(user.id), refresh_token: 'test-refresh-' + user.id, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user });
const rpc = async (id, name, body) => {
  const routes = {
    siesie_snapshot: ['select public.siesie_snapshot() as result', []],
    siesie_chat: ['select public.siesie_chat($1,$2::jsonb,$3,$4) as result', [body.route, body.input == null ? null : JSON.stringify(body.input), body.after_sequence ?? 0, body.page_limit ?? 100]],
    siesie_action: ['select public.siesie_action($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input)]],
    siesie_call: ['select public.siesie_call($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input)]],
    siesie_assistant: ['select public.siesie_assistant($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input ?? {})]],
    siesie_mode: ['select public.siesie_mode() as result', []],
    siesie_join_waitlist: ['select public.siesie_join_waitlist($1::jsonb) as result', [JSON.stringify(body.input)]],
    siesie_platform: ['select public.siesie_platform($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input ?? {})]],
    siesie_partner_programme: ['select public.siesie_partner_programme() as result', []],
    siesie_apply_partner: ['select public.siesie_apply_partner($1::jsonb) as result', [JSON.stringify(body.input)]],
    siesie_partner: ['select public.siesie_partner($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input ?? {})]],
    siesie_partner_admin: ['select public.siesie_partner_admin($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input ?? {})]],
    siesie_remove_portfolio_photo: ['select public.siesie_remove_portfolio_photo($1) as result', [body.photo_id]],
    siesie_check_signup: ['select public.siesie_check_signup($1::jsonb) as result', [JSON.stringify(body.input ?? {})]],
    siesie_submit_identity: ['select public.siesie_submit_identity($1::jsonb) as result', [JSON.stringify(body.input ?? {})]],
    siesie_push: ['select public.siesie_push($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input ?? {})]],
  };
  assert.ok(routes[name], `Unexpected RPC: ${name}`);
  return (await as(id, ...routes[name]))[0].result;
};
async function context(using = browser) {
  const ctx = await using.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone', 'camera'] });
  await ctx.addInitScript(() => {
    window.__media = []; window.__pcs = [];
    // Every note of a ringtone or chime starts oscillators: counting them tells us what is sounding.
    window.__notes = 0;
    const startNote = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) { window.__notes++; return startNote.apply(this, args); };
    const media = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => { const stream = await media(constraints); window.__media.push(stream); return stream; };
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer {
      constructor(config) { super({ ...config, iceServers: [], iceTransportPolicy: 'all' }); window.__pcs.push(this); }
    };
  });
  await ctx.route('https://siesie-test.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };
    const respond = (data, status = 200) => route.fulfill({ status, headers, body: JSON.stringify(data) });
    if (req.method() === 'OPTIONS') return respond({});
    let id = null;
    const token = req.headers().authorization?.slice(7);
    if (token?.includes('.')) { try { id = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub; } catch { } }
    let body = {}; try { body = req.postDataJSON() || {}; } catch { }
    try {
      if (url.pathname === '/auth/v1/token') {
        const user = [...users.values()].find(u => u.email === body.email);
        return user && body.password === 'TestPassword123!' ? respond(session(user)) : respond({ msg: 'Invalid login credentials' }, 400);
      }
      if (url.pathname === '/auth/v1/signup') {
        const emailLower = String(body.email || '').trim().toLowerCase();
        if ([...users.values()].some(u => String(u.email || '').trim().toLowerCase() === emailLower)) {
          return respond({ message: 'User already registered', error: 'User already registered' }, 400);
        }
        const uid = crypto.randomUUID(); const user = account(uid, body.email, body.data.name, body.data.role, body.data.phone);
        await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [uid, body.email, JSON.stringify(body.data)]);
        return respond(session(user));
      }
      if (url.pathname === '/auth/v1/user') return users.has(id) ? respond(users.get(id)) : respond({ msg: 'Invalid token' }, 401);
      if (url.pathname === '/auth/v1/logout') return respond({});
      if (req.method() === 'POST' && url.pathname.startsWith('/storage/v1/object/siesie-')) {
        if (failUploads > 0 || (dropUpload > 0 && --dropUpload === 0)) { failUploads = Math.max(0, failUploads - 1); return respond({ statusCode: '500', error: 'Internal', message: 'The connection dropped.' }, 500); }
        const [, bucket, name] = decodeURIComponent(url.pathname).match(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/);
        // As that person, so the real storage rules decide whether the upload is allowed.
        await as(id, 'insert into storage.objects(bucket_id,name) values($1,$2)', [bucket, name]);
        files.set(bucket + '/' + name, true);
        return respond({ Id: name, Key: bucket + '/' + name });
      }
      if (req.method() === 'POST' && url.pathname.startsWith('/storage/v1/object/sign/')) {
        const [, bucket, name] = decodeURIComponent(url.pathname).match(/^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/);
        const seen = await as(id, 'select 1 from storage.objects where bucket_id=$1 and name=$2', [bucket, name]);
        return seen.length ? respond({ signedURL: '/object/sign/' + bucket + '/' + name + '?token=test' }) : respond({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400);
      }
      if (req.method() === 'DELETE' && url.pathname.startsWith('/storage/v1/object/')) {
        const bucket = url.pathname.split('/').at(-1), gone = [];
        for (const name of body.prefixes) for (const row of await as(id, 'delete from storage.objects where bucket_id=$1 and name=$2 returning name', [bucket, name])) { files.delete(bucket + '/' + row.name); gone.push(row); }
        return respond(gone);
      }
      if (req.method() === 'GET' && (url.pathname.startsWith('/storage/v1/object/sign/') || files.has(decodeURIComponent(url.pathname).replace('/storage/v1/object/public/', '')))) return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body: samplePhoto });
      if (url.pathname.startsWith('/rest/v1/rpc/')) return respond(await rpc(id, url.pathname.split('/').at(-1), body));
      if (url.pathname === '/functions/v1/paystack-checkout') {
        if (!users.has(id)) return respond({ error: 'Log in to pay.' }, 401);
        if (typeof body.verify === 'string') return respond(await applyCharge(payments, body.verify));
        return respond({ url: (await startCheckout(payments, { jobId: body.jobId, userId: id, email: users.get(id).email, origin: base })).url });
      }
      if (url.pathname === '/functions/v1/paystack-payouts') {
        if (body.action === 'record') { await recordPayout(payments, { jobId: body.jobId, adminId: id, reference: body.reference }); return respond({ ok: true }); }
        await processPayouts(payments); return respond({ ok: true });
      }
      if (url.pathname === '/functions/v1/siesie-assistant') {
        if (!users.has(id)) return respond({ error: 'Log in to continue.' }, 401);
        return respond(await handleRequest(assistantDeps, id, body));
      }
      if (url.pathname === '/functions/v1/call-ice') {
        await rpc(id, 'siesie_call', { action: 'relay', input: body });
        return respond({ iceServers: [{ urls: 'stun:127.0.0.1:9' }] });
      }
      throw new Error('Unexpected API route ' + url.pathname);
    } catch (error) { if (process.env.DEBUG_TEST) console.error('API test error', url.pathname, error.message); return respond({ message: error.message, error: error.message, code: error.code || 'TEST' }, 400); }
  });
  // FormSubmit: record what would be emailed to support@siesie.app; nothing leaves the test.
  await ctx.route('https://formsubmit.co/**', async route => { formSubmissions.push(route.request().postDataJSON()); return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ success: 'true' }) }); });
  // Paying on Paystack's page: mark it paid and send the browser back, as Paystack does.
  await ctx.route('https://checkout.paystack.com/**', async route => {
    const checkout = paidCheckouts.get(new URL(route.request().url()).pathname.slice(1));
    if (!checkout) return route.fulfill({ status: 404, body: 'Unknown checkout' });
    checkout.paid = true;
    return route.fulfill({ status: 302, headers: { location: checkout.callback } });
  });
  return ctx;
}
const stopped = async page => page.waitForFunction(() => window.__media.every(s => s.getTracks().every(t => t.readyState === 'ended')));
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to anon,authenticated; grant execute on function auth.uid() to anon,authenticated;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));
    alter table storage.objects enable row level security; grant usage on schema storage to anon,authenticated;
    grant select,insert,update,delete on storage.objects to anon,authenticated;`);
  for (const file of (await readdir('supabase/migrations')).sort()) await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));
  // A fresh database starts in waitlist mode; the marketplace flows run live, and the waitlist scenario switches back.
  await db.query("update public.siesie_platform_config set value='live' where key='application_mode'");
  for (const user of [account(customer, 'customer@example.test', 'Test Customer', 'customer', '0241234561'), account(worker, 'worker@example.test', 'Test Worker', 'worker', '0241234563')]) {
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [user.id, user.email, JSON.stringify(user.user_metadata)]);
  }
  await db.query("update public.siesie_workers set verification='verified',data=$1 where id=$2", [JSON.stringify({ services: ['tiling'], areas: ['East Legon'], baseArea: 'East Legon', bio: 'Experienced worker for bathroom tiling projects.', yearsExperience: 4, pricing: { mode: 'quote', from: 100, to: 500, unit: 'per job' }, availability: { days: [1, 2, 3], note: '' }, portfolio: [] }), worker]);
  const conversation = (await rpc(customer, 'siesie_chat', { route: '/conversations', input: { peerId: worker } })).conversation.id;
  await mkdir('test-results', { recursive: true });
  // The test camera shows no face, so the face tracker is a stand-in driven by window.__fakeFace.
  const fakeFaceTracker = fileURLToPath(new URL('./fixtures/fake-tasks-vision.mjs', import.meta.url));
  await build({ mode: 'live', logLevel: 'error', resolve: { alias: [{ find: /^@mediapipe\/tasks-vision$/, replacement: fakeFaceTracker }] }, build: { outDir: 'test-results/live-build', emptyOutDir: true } });
  server = await preview({ mode: 'live', logLevel: 'error', build: { outDir: 'test-results/live-build' }, preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const a = await context(), b = await context();
  const customerPage = await a.newPage(), proPage = await b.newPage();
  for (const page of [customerPage, proPage]) page.on('pageerror', error => errors.push(error.message));
  await customerPage.goto(base + '/');
  await customerPage.getByRole('link', { name: 'Bookings', exact: true }).click();
  await customerPage.waitForURL('**/login?**');
  await customerPage.getByRole('button', { name: 'New to Siesie? Create an account', exact: true }).waitFor();
  console.log('PASS Guest booking navigation leads to real account login/signup');
  for (const [page, email, path] of [[customerPage, 'customer@example.test', `/messages/${conversation}`], [proPage, 'worker@example.test', `/work/messages/${conversation}`]]) {
    lastPage = page;
    await page.goto(base + `/login?as=${email.startsWith('worker') ? 'worker' : 'customer'}&next=${encodeURIComponent(path)}`);
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill('TestPassword123!');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForURL(base + path);
    await page.getByRole('textbox', { name: 'Write a message', exact: true }).waitFor();
  }
  await customerPage.getByRole('textbox', { name: 'Write a message', exact: true }).fill('A real shared database message');
  await customerPage.getByRole('button', { name: 'Send message', exact: true }).click();
  await proPage.getByRole('log').getByText('A real shared database message', { exact: true }).waitFor();
  console.log('PASS Independent logins and shared conversations use the live database RPCs');
  await customerPage.goto(base + `/book/${worker}`);
  await customerPage.getByLabel('What needs doing?', { exact: true }).fill('Retile our bathroom');
  await customerPage.getByLabel('Details', { exact: true }).fill('Replace the bathroom floor tiles and finish the edges neatly.');
  await customerPage.getByLabel('Area', { exact: true }).selectOption('East Legon');
  await customerPage.getByLabel('Preferred date', { exact: true }).fill(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  await customerPage.getByLabel('Address or landmark', { exact: true }).fill('14 Private Test Street');
  await customerPage.locator('button[type=submit][form=booking-form]').click();
  await customerPage.waitForURL('**/jobs/SS-*');
  const jobId = customerPage.url().split('/').at(-1);
  await proPage.goto(base + `/work/jobs/${jobId}`);
  await proPage.getByRole('button', { name: 'Accept and set price', exact: true }).click();
  await proPage.getByLabel('Your price for the whole job', { exact: true }).fill('350');
  await proPage.getByRole('button', { name: 'Send price to Test', exact: true }).click();
  await proPage.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal((await proPage.locator('body').innerText()).includes('14 Private Test Street'), false);
  await customerPage.reload();
  await customerPage.getByRole('button', { name: /^Pay / }).click();
  await customerPage.getByRole('button', { name: 'Continue to Paystack', exact: true }).waitFor();
  await customerPage.screenshot({ path: 'test-results/live-paystack-dialog.png' });
  assert.equal((await db.query('select status from public.siesie_jobs where id=$1', [jobId])).rows[0].status, 'quoted');
  console.log('PASS Booking and quote flow syncs across accounts; addresses stay private and checkout starts only on Paystack');
  await customerPage.getByRole('button', { name: 'Continue to Paystack', exact: true }).click();
  await customerPage.waitForURL(new RegExp(`/jobs/${jobId}\\?payment=sie_[0-9a-f]{32}$`));
  await customerPage.getByRole('heading', { name: 'Test is doing the job', exact: true }).waitFor();
  await customerPage.waitForURL(base + `/jobs/${jobId}`);
  await customerPage.getByText('Payment received. Siesie is holding it until you confirm the work.').waitFor();
  await customerPage.screenshot({ path: 'test-results/live-paystack-paid.png' });
  const paidJob = (await db.query('select status,data from public.siesie_jobs where id=$1', [jobId])).rows[0];
  assert.equal(paidJob.status, 'in_progress'); assert.equal(paidJob.data.payment.amount, 350); assert.equal(paidJob.data.payment.payer, 'MoMo ••• 567');
  await proPage.goto(base + `/work/jobs/${jobId}`);
  await proPage.getByText('14 Private Test Street').first().waitFor();
  console.log('PASS Paying on Paystack returns to the job, which shows as paid only after the server verifies it; the address is then shared');
  await customerPage.goto(base + `/messages/${conversation}`);
  await proPage.goto(base + '/work/jobs');
  // Browsers only play sound once the page has been touched, as a pro's open page would have been.
  await proPage.getByRole('heading', { level: 1 }).first().click();
  await customerPage.getByRole('button', { name: 'Voice call Test Worker', exact: true }).click();
  await customerPage.getByRole('status').filter({ hasText: /^Ringing…$/ }).waitFor();
  await proPage.getByRole('status').filter({ hasText: /^Incoming voice call$/ }).waitFor();
  const notes = p => p.evaluate(() => window.__notes);
  const [ringAt, backAt] = [await notes(proPage), await notes(customerPage)];
  await proPage.waitForTimeout(4500);
  assert.ok(await notes(proPage) - ringAt >= 39, 'The ringtone comes round again while the call rings');
  assert.ok(await notes(customerPage) > backAt, 'The caller hears a ringback while the other phone rings');
  await proPage.screenshot({ path: 'test-results/live-call-incoming.png' });
  await customerPage.screenshot({ path: 'test-results/live-call-ringing.png' });
  await proPage.getByRole('button', { name: 'Accept', exact: true }).click();
  await Promise.all([customerPage, proPage].map(p => p.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor()));
  const answered = [await notes(proPage), await notes(customerPage)];
  await proPage.waitForTimeout(4500);
  assert.deepEqual([await notes(proPage), await notes(customerPage)], answered, 'Answering stops the ringtone and the ringback');
  await customerPage.getByLabel(/^Call time \d+:\d\d$/).waitFor();
  await customerPage.getByRole('button', { name: 'Mute microphone', exact: true }).click();
  assert.equal(await customerPage.evaluate(() => window.__media.at(-1).getAudioTracks()[0].enabled), false);
  assert.equal(await customerPage.getByRole('button', { name: 'Unmute microphone', exact: true }).getAttribute('aria-pressed'), 'true');
  // Actual RTP flows between two PeerConnections; no fake connection state.
  const audioIn = page => page.evaluate(async () => [...(await window.__pcs.at(-1).getStats()).values()].filter(s => s.type === 'inbound-rtp' && s.kind === 'audio').reduce((n, s) => n + s.packetsReceived, 0));
  await customerPage.waitForFunction(async () => [...(await window.__pcs.at(-1).getStats()).values()].some(s => s.type === 'inbound-rtp' && s.kind === 'audio' && s.packetsReceived > 0));
  await customerPage.locator('.call-quality').waitFor({ timeout: 15000 });
  await customerPage.screenshot({ path: 'test-results/live-call-connected.png' });
  await customerPage.setViewportSize({ width: 1280, height: 800 }); await customerPage.screenshot({ path: 'test-results/live-call-connected-desktop.png' }); await customerPage.setViewportSize({ width: 390, height: 844 });
  // Minimised, the call carries on: the bar shows, sound keeps arriving, and it comes back.
  await customerPage.getByRole('button', { name: 'Minimise call', exact: true }).click();
  await customerPage.getByRole('region', { name: 'Ongoing call' }).waitFor();
  assert.equal(await customerPage.locator('dialog.call-screen').count(), 0);
  const before = await audioIn(customerPage);
  await customerPage.waitForFunction(async n => [...(await window.__pcs.at(-1).getStats()).values()].filter(s => s.type === 'inbound-rtp' && s.kind === 'audio').reduce((m, s) => m + s.packetsReceived, 0) > n + 20, before);
  await customerPage.screenshot({ path: 'test-results/live-call-minimised.png' });
  await customerPage.getByRole('button', { name: 'Open call', exact: true }).click();
  await customerPage.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor();
  await customerPage.waitForTimeout(1200);
  await customerPage.getByRole('button', { name: 'End call', exact: true }).click();
  await proPage.getByText('Call ended', { exact: true }).waitFor();
  await customerPage.locator('.call-notice-meta').filter({ hasText: /^\d+:\d\d$/ }).waitFor();
  await stopped(customerPage); await stopped(proPage);
  await customerPage.locator('.chat-call-row').filter({ hasText: /Outgoing voice call\s*\d+:\d\d/ }).waitFor();
  console.log('PASS Customer-to-pro audio: Calling → Ringing on delivery, the ringtone and a ringback until answered, Connected with a timer and quality, mute, minimise keeps the sound, restore, hang-up summary and history row');
  await proPage.goto(base + `/work/messages/${conversation}`);
  await proPage.getByRole('button', { name: 'Video call Test Customer', exact: true }).click();
  await customerPage.getByRole('button', { name: 'Accept', exact: true }).click();
  await Promise.all([customerPage, proPage].map(p => p.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor()));
  await customerPage.waitForFunction(() => { const video = document.querySelector('.call-remote-video'); return video?.videoWidth > 0; });
  await customerPage.locator('.call-pip video').waitFor();
  assert.equal(await customerPage.getByRole('button', { name: 'Switch camera', exact: true }).count(), 0, 'One fake camera: no flip control');
  await customerPage.setViewportSize({ width: 1280, height: 800 }); await customerPage.waitForTimeout(300); await customerPage.screenshot({ path: 'test-results/live-video-call-desktop.png' }); await customerPage.setViewportSize({ width: 390, height: 844 });
  await proPage.getByRole('button', { name: 'Turn camera off', exact: true }).click();
  assert.equal(await proPage.evaluate(() => window.__media.at(-1).getVideoTracks()[0].enabled), false);
  await customerPage.screenshot({ path: 'test-results/live-video-call.png' });
  await proPage.getByRole('button', { name: 'End call', exact: true }).click();
  await customerPage.getByText('Call ended', { exact: true }).waitFor();
  await stopped(customerPage); await stopped(proPage);
  console.log('PASS Pro-to-customer video connects, renders remote frames and supports camera off and hang-up');
  await customerPage.getByRole('button', { name: 'Voice call Test Worker', exact: true }).click();
  await proPage.getByRole('button', { name: 'Decline', exact: true }).click();
  lastPage = customerPage;
  await customerPage.getByText('Call declined', { exact: true }).waitFor();
  await stopped(customerPage); await stopped(proPage);
  await customerPage.locator('.chat-call-row').filter({ hasText: 'Outgoing voice call · Declined' }).getByRole('button', { name: 'Call back' }).waitFor();
  // Missed: nobody answers within the ringing window. The pro is told who called and can call back or open the chat.
  await proPage.goto(base + '/work/jobs');
  await customerPage.getByRole('button', { name: 'Voice call Test Worker', exact: true }).click();
  await proPage.getByRole('status').filter({ hasText: /^Incoming voice call$/ }).waitFor();
  lastPage = proPage;
  await db.query("update public.siesie_calls set created_at=now()-interval '46 seconds' where state='ringing'");
  await proPage.getByText('Missed voice call from Test Customer', { exact: true }).waitFor();
  await customerPage.getByText('No answer. Try a message instead.', { exact: true }).waitFor();
  await proPage.getByRole('button', { name: 'Call back', exact: true }).waitFor();
  await proPage.screenshot({ path: 'test-results/live-call-missed.png' });
  await proPage.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await proPage.getByRole('button', { name: /^Notifications/ }).click();
  await proPage.getByRole('link', { name: /Missed voice call from Test Customer/ }).click();
  await proPage.waitForURL(base + `/work/messages/${conversation}`);
  await proPage.locator('.chat-call-row.is-missed').filter({ hasText: 'Missed voice call' }).waitFor();
  await proPage.screenshot({ path: 'test-results/live-call-history.png' });
  await stopped(customerPage); await stopped(proPage);
  console.log('PASS Declined and missed calls: the caller sees the outcome, the worker gets a missed-call notice with Call back that opens the chat, and both threads keep the history');
  // Calling from a booking: the call screen names the booking, and the pro sees who is calling about what.
  await customerPage.goto(base + '/jobs/' + jobId);
  await customerPage.getByRole('button', { name: 'Call Test in the app', exact: true }).click();
  await customerPage.locator('.call-booking').filter({ hasText: 'Linked to booking #' + jobId }).waitFor();
  await customerPage.locator('.call-verified').filter({ hasText: 'Ghana Card verified' }).waitFor();
  await proPage.getByRole('status').filter({ hasText: /^Incoming voice call$/ }).waitFor();
  await proPage.locator('.call-role').filter({ hasText: 'Customer' }).waitFor();
  await customerPage.screenshot({ path: 'test-results/live-call-from-booking.png' });
  await proPage.getByRole('button', { name: 'Decline', exact: true }).click();
  await customerPage.getByText('Call declined', { exact: true }).waitFor();
  await customerPage.locator('.call-notice').getByRole('button', { name: 'Call again', exact: true }).waitFor();
  await stopped(customerPage); await stopped(proPage);
  await customerPage.locator('.call-notice').getByRole('button', { name: 'Dismiss', exact: true }).click();
  await customerPage.goto(base + `/messages/${conversation}`);
  console.log('PASS Calling from a booking: the call screen shows the worker is Ghana Card verified and links the booking; the outcome offers Call again and Message');
  lastPage = customerPage;
  await customerPage.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied by test', 'NotAllowedError'); }; });
  await customerPage.getByRole('button', { name: 'Video call Test Worker', exact: true }).click();
  await customerPage.getByRole('alert').filter({ hasText: 'Microphone access is needed to place a call' }).waitFor();
  await customerPage.locator('.call-notice').getByRole('link', { name: 'Message instead', exact: true }).waitFor();
  await stopped(customerPage);
  assert.ok(await customerPage.evaluate(() => !Object.keys(localStorage).some(k => k === 'siesie.static-prototype.v1')));
  await customerPage.getByRole('button', { name: 'Open menu', exact: true }).click();
  await customerPage.locator('#mobile-menu').getByRole('button', { name: 'Log out', exact: true }).click();
  await customerPage.waitForURL(base + '/');
  assert.equal(await customerPage.getByRole('textbox', { name: 'Write a message', exact: true }).count(), 0);
  await customerPage.goto(base + '/login?next=/jobs');
  await customerPage.getByRole('button', { name: 'New to Siesie? Create an account', exact: true }).click();
  await customerPage.getByLabel('Email address', { exact: true }).fill('new@example.test');
  await customerPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await customerPage.getByLabel('Your name', { exact: true }).fill('New Customer');
  await customerPage.getByLabel('Phone number', { exact: true }).fill('+233241234561');
  await customerPage.getByLabel('Your area', { exact: true }).selectOption('East Legon');
  // A guessable password is turned down before anything is sent; duplicate phones are rejected; a strong unique signup goes through.
  await customerPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await customerPage.getByRole('alert').filter({ hasText: 'That password is easy to guess.' }).waitFor();
  await customerPage.screenshot({ path: 'test-results/live-signup-password.png', fullPage: true });
  await customerPage.getByLabel('Password', { exact: true }).fill('Kente-Sunrise-2026');
  await customerPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await customerPage.getByRole('alert').filter({ hasText: /already registered/i }).waitFor();
  await customerPage.getByLabel('Phone number', { exact: true }).fill('0241234568');
  await customerPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await customerPage.waitForURL(base + '/jobs');
  await customerPage.getByText('No bookings yet.', { exact: true }).waitFor();
  await customerPage.reload();
  await customerPage.getByText('No bookings yet.', { exact: true }).waitFor();
  console.log('PASS New account form provisions an isolated customer profile and retains the session on reload');
  // Manual payouts (the default until Paystack Transfers are enabled): an admin sends the money and records it.
  const admin = '30000000-0000-4000-8000-000000000001';
  const adminUser = account(admin, 'admin@example.test', 'Test Admin', 'customer', '0241234567');
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [admin, adminUser.email, JSON.stringify(adminUser.user_metadata)]);
  await db.query("update public.siesie_profiles set role='admin' where id=$1", [admin]);
  const incompletePro = '20000000-0000-4000-8000-000000000009';
  const incompleteUser = account(incompletePro, 'incomplete.pro@example.test', 'Incomplete Worker', 'worker', '0241234569');
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [incompletePro, incompleteUser.email, JSON.stringify(incompleteUser.user_metadata)]);
  await db.query(`update public.siesie_worker_private set payout='{"type":"momo","network":"mtn","number":"0241234563","name":"Test Worker"}' where id=$1`, [worker]);
  await rpc(worker, 'siesie_action', { action: 'complete', input: { jobId, note: 'Bathroom floor finished', photos: [] } });
  // Siesie Assistant checks in while the payment is held; the customer rates the job and releases the payment from the thread.
  const helpPage = await (await context()).newPage();
  helpPage.on('pageerror', error => errors.push(error.message));
  lastPage = helpPage;
  await helpPage.goto(base + '/login?as=customer&next=' + encodeURIComponent('/messages/siesie'));
  await helpPage.getByLabel('Email address', { exact: true }).fill('customer@example.test');
  await helpPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await helpPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await helpPage.waitForURL(base + '/messages/siesie');
  const helpLog = helpPage.getByRole('log', { name: 'Messages from Siesie Assistant' });
  await helpLog.getByText('Hi Test! 👋 Test has finished “Retile our bathroom”. How well did Test do the job?', { exact: true }).waitFor();
  await helpPage.locator('.assistant-star').nth(4).click();
  await helpPage.getByRole('button', { name: 'Send rating', exact: true }).click();
  await helpLog.getByText('Did Test arrive on time and leave your space tidy?', { exact: true }).waitFor();
  for (const answer of ['Yes, spotless', 'Yes, transparent', 'Definitely']) { await helpPage.getByRole('button', { name: answer, exact: true }).click(); await helpLog.getByText(answer, { exact: true }).waitFor(); }
  await helpPage.getByRole('button', { name: 'Great communication', exact: true }).click();
  await helpPage.getByRole('button', { name: 'Send', exact: true }).click();
  await helpLog.getByRole('button', { name: 'Release payment & post review', exact: true }).click();
  await helpPage.getByRole('dialog').getByRole('button', { name: 'Yes, release GH₵ 350.00', exact: true }).click();
  await helpLog.getByText("Payment released: GH₵ 350.00 is on its way to Test. Your stars are on Test's profile.", { exact: true }).waitFor();
  const rated = (await db.query('select f.answers,j.status,j.data from public.siesie_feedback f join public.siesie_jobs j on j.id=f.job_id where j.id=$1', [jobId])).rows[0];
  assert.equal(rated.status, 'confirmed'); assert.equal(rated.data.customerReview.rating, 5);
  assert.deepEqual(rated.answers, { tidiness: 'spotless', priceClarity: 'clear', rebook: 'yes', tags: ['communication'] });
  await helpPage.getByRole('button', { name: 'Check my escrow status', exact: true }).click();
  await helpLog.getByText(/^Here's where your money is:/).waitFor();
  await helpPage.screenshot({ path: 'test-results/live-siesie-assistant.png' });
  console.log('PASS Siesie Assistant checks in when the job is done, takes one-tap answers through its Edge Function, and releases the payment with the stars');
  assert.equal((await processPayouts(payments)).claimed, 0);
  const adminPage = await (await context()).newPage();
  adminPage.on('pageerror', error => errors.push(error.message));
  lastPage = adminPage;
  await adminPage.goto(base + '/login');
  await adminPage.getByRole('button', { name: /Continue as worker/i }).waitFor();
  await adminPage.getByRole('button', { name: /Continue as customer/i }).click();
  await adminPage.getByLabel('Email address', { exact: true }).fill('admin@example.test');
  await adminPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await adminPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await adminPage.waitForURL(base + '/admin');
  await adminPage.getByRole('heading', { name: 'Recent sign-ups', exact: true }).waitFor();
  await adminPage.getByText('New Customer', { exact: true }).first().waitFor();
  await adminPage.getByText('Incomplete Worker', { exact: true }).first().waitFor();
  await adminPage.goto(base + '/admin/signups');
  await adminPage.getByRole('heading', { name: 'Sign-ups & accounts', exact: true }).waitFor();
  await adminPage.getByText('New Customer', { exact: true }).first().waitFor();
  await adminPage.getByText('Incomplete Worker', { exact: true }).first().waitFor();
  await adminPage.goto(base + '/admin/verifications');
  await adminPage.locator('label').filter({ hasText: /Not submitted/ }).click();
  await adminPage.getByText('Incomplete Worker', { exact: true }).first().waitFor();
  await adminPage.goto(base + '/admin');
  await adminPage.getByRole('button', { name: 'Notifications, 1 unread', exact: true }).click();
  await adminPage.getByRole('link', { name: /^Send GH₵ 332\.50 to the worker for “Retile our bathroom”, then record the transaction in Payouts\./ }).click();
  await adminPage.waitForURL(base + '/admin/payouts');
  await adminPage.getByRole('button', { name: 'Notifications', exact: true }).waitFor();
  await adminPage.getByRole('heading', { name: 'Payouts to send', exact: true }).waitFor();
  await adminPage.getByText('MTN Mobile Money · 0241234563 · Test Worker').first().waitFor();
  await adminPage.getByRole('button', { name: 'Record payout', exact: true }).click();
  const recordDialog = adminPage.getByRole('dialog');
  assert.equal(await recordDialog.getByRole('button', { name: 'Record payout', exact: true }).isDisabled(), true);
  await recordDialog.getByLabel('Transaction ID', { exact: true }).fill('MP261106.1200.B00001');
  await adminPage.screenshot({ path: 'test-results/live-manual-payout.png' });
  await recordDialog.getByRole('button', { name: 'Record payout', exact: true }).click();
  await adminPage.getByText('Every payout has been sent.', { exact: true }).waitFor();
  const settled = (await db.query('select status,data from public.siesie_jobs where id=$1', [jobId])).rows[0];
  assert.equal(settled.status, 'closed'); assert.equal(settled.data.payout.manual, true);
  assert.equal(settled.data.payout.reference, 'MP261106.1200.B00001'); assert.equal(settled.data.payout.net, 332.5);
  console.log('PASS Manual payouts show admins the full payout details and record the transaction ID, closing the job');
  // Waitlist mode, end to end on the real migrations and the live build.
  lastPage = adminPage;
  await adminPage.goto(base + '/admin/availability');
  await adminPage.getByRole('heading', { name: 'Live mode' }).waitFor();
  await adminPage.getByRole('button', { name: 'Switch to waitlist mode', exact: true }).click();
  await adminPage.getByRole('dialog').getByRole('button', { name: 'Yes, switch to waitlist', exact: true }).click();
  await adminPage.getByRole('heading', { name: 'Waitlist mode' }).waitFor();
  assert.equal((await db.query('select public.siesie_mode() as m')).rows[0].m, 'waitlist');
  assert.equal((await db.query("select details->>'to' as t from public.siesie_admin_audit where action='application_mode' order by created_at desc limit 1")).rows[0].t, 'waitlist', 'The switch is audited');
  await adminPage.screenshot({ path: 'test-results/live-availability-waitlist.png' });
  const guestCtx = await context();
  const guestPage = await guestCtx.newPage();
  guestPage.on('pageerror', error => errors.push(error.message));
  lastPage = guestPage;
  for (const path of ['/search', '/admin', '/work', '/jobs', '/messages', '/account', '/map', '/book/' + worker, '/join']) {
    await guestPage.goto(base + path);
    await guestPage.waitForURL(base + '/');
    await guestPage.getByRole('heading', { level: 1, name: 'Your home, sorted.', exact: true }).waitFor();
    assert.equal(await guestPage.locator('.pro-card, .public-header').count(), 0, `No app chrome or workers at ${path}`);
  }
  const waitlistForm = guestPage.locator('form.waitlist-form');
  // The pros band's action takes you to the form with the role already chosen.
  await guestPage.getByRole('button', { name: 'Join as a worker' }).click();
  assert.ok(await waitlistForm.getByRole('radio', { name: 'A worker' }).isChecked(), 'Joining from the workers band pre-selects the role');
  await waitlistForm.getByText('A customer', { exact: true }).click();
  assert.ok(await waitlistForm.getByRole('radio', { name: 'A customer' }).isChecked());
  await guestPage.getByRole('button', { name: 'Join the waitlist' }).first().click();
  await waitlistForm.getByRole('button', { name: 'Join the waitlist', exact: true }).click();
  await waitlistForm.getByText('Add your full name.').waitFor();
  await waitlistForm.getByLabel('Full name').fill('Akosua Mensah');
  await waitlistForm.getByLabel('Email address').fill('akosua@example.test');
  await waitlistForm.getByLabel('Phone number').fill('024 123 4567');
  await waitlistForm.getByLabel(/Neighbourhood/).fill('Osu');
  await waitlistForm.getByRole('button', { name: 'Plumbing', exact: true }).click();
  await waitlistForm.getByLabel(/What home job/).fill('A leaking kitchen tap');
  await guestPage.screenshot({ path: 'test-results/live-waitlist-form.png', fullPage: true });
  await waitlistForm.getByRole('button', { name: 'Join the waitlist', exact: true }).click();
  await guestPage.getByText("You're on the list, Akosua!").waitFor();
  const saved = (await db.query("select name,phone,city,area,role,services from public.siesie_waitlist where email='akosua@example.test'")).rows[0];
  assert.deepEqual(saved, { name: 'Akosua Mensah', phone: '0241234567', city: 'Accra', area: 'Osu', role: 'customer', services: ['plumbing'] });
  assert.equal(formSubmissions.length, 1, 'Emailed once through FormSubmit');
  assert.equal(formSubmissions[0].Name, 'Akosua Mensah'); assert.equal(formSubmissions[0].Services, 'Plumbing'); assert.equal(formSubmissions[0]._replyto, 'akosua@example.test');
  assert.ok(!JSON.stringify(formSubmissions[0]).match(/password|token/i), 'Nothing secret goes to FormSubmit');
  await guestPage.reload();
  await waitlistForm.getByLabel('Full name').fill('Akosua M');
  await waitlistForm.getByLabel('Email address').fill('AKOSUA@example.test');
  await waitlistForm.getByLabel('Phone number').fill('0551112223');
  await waitlistForm.getByRole('button', { name: 'Join the waitlist', exact: true }).click();
  await guestPage.getByText("You're already on the list, Akosua.").waitFor();
  assert.equal(formSubmissions.length, 1, 'No second email for someone already on the list');
  console.log('PASS Waitlist mode: an admin switches it with confirmation (audited); every app URL shows the waitlist; the form validates, saves to the database and emails support once');
  // The team's way in: an account without early access is turned away; an uninvited sign-up is refused.
  await guestPage.getByRole('link', { name: 'Sign in.', exact: true }).click();
  await guestPage.waitForURL(base + '/login');
  await guestPage.getByRole('heading', { name: 'Team sign-in' }).waitFor();
  await guestPage.getByLabel('Email address', { exact: true }).fill('customer@example.test');
  await guestPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await guestPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await guestPage.waitForURL(base + '/');
  await guestPage.getByText('Siesie is currently in private preview. Join the waitlist for early access.').waitFor();
  await guestPage.goto(base + '/jobs'); await guestPage.waitForURL(base + '/');
  await guestPage.goto(base + '/login');
  await guestPage.getByRole('button', { name: 'Invited to the team? Create your account', exact: true }).click();
  await guestPage.getByLabel('Email address', { exact: true }).fill('stranger@example.test');
  await guestPage.getByLabel('Password', { exact: true }).fill('Kente-Sunrise-2026');
  await guestPage.getByLabel('Your name', { exact: true }).fill('Random Stranger');
  await guestPage.getByLabel('Phone number', { exact: true }).fill('0241234500');
  await guestPage.getByLabel('Your area', { exact: true }).selectOption('Osu');
  await guestPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await guestPage.getByRole('alert').filter({ hasText: 'private preview' }).waitFor();
  assert.equal((await db.query("select count(*)::int as n from auth.users where email='stranger@example.test'")).rows[0].n, 0, 'No account was created');
  // Early access lets the same customer in.
  await adminPage.reload();
  await adminPage.getByLabel('An existing account').selectOption({ label: 'Test Customer · Customer' });
  await adminPage.getByRole('button', { name: 'Give early access', exact: true }).click();
  await adminPage.locator('.availability-team').getByText('Test Customer').waitFor();
  await guestPage.goto(base + '/login');
  await guestPage.getByLabel('Email address', { exact: true }).fill('customer@example.test');
  // A wrong password and an unknown address get the same answer.
  await guestPage.getByLabel('Password', { exact: true }).fill('Not-The-Password-1');
  await guestPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await guestPage.getByRole('alert').filter({ hasText: /^Invalid email or password\.$/ }).waitFor();
  await guestPage.getByLabel('Email address', { exact: true }).fill('nobody@example.test');
  await guestPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await guestPage.getByRole('alert').filter({ hasText: /^Invalid email or password\.$/ }).waitFor();
  await guestPage.getByLabel('Email address', { exact: true }).fill('customer@example.test');
  await guestPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await guestPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await guestPage.waitForURL(base + '/jobs');
  await guestPage.getByRole('heading', { name: 'My bookings' }).waitFor();
  console.log('PASS Team sign-in: an account without early access is signed out with the private-preview message, an uninvited sign-up is refused, and early access opens the real app');
  // Partner Managers, still in waitlist mode: apply on the public page, get approved, open the emailed link, bring a worker.
  const bossPage = await (await context()).newPage(); lastPage = bossPage;
  bossPage.on('pageerror', error => errors.push(error.message));
  // Without an answer about the programme, the page says so instead of offering a form that can't be sent.
  const programmeUrl = '**/rest/v1/rpc/siesie_partner_programme';
  await bossPage.route(programmeUrl, route => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' }, body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }) }));
  await bossPage.goto(base + '/partner');
  await bossPage.getByRole('heading', { name: "We can't take applications right now" }).waitFor();
  assert.equal(await bossPage.getByRole('link', { name: 'Start your application' }).count(), 0);
  await bossPage.goto(base + '/partner/apply');
  await bossPage.getByRole('heading', { name: "We can't take applications right now" }).waitFor();
  await bossPage.unroute(programmeUrl);
  await bossPage.goto(base + '/partner');
  await bossPage.getByRole('heading', { level: 1, name: 'Become a Siesie Partner Manager' }).waitFor();
  await bossPage.getByText('You earn', { exact: true }).waitFor();
  await bossPage.getByText('You also get a GH₵ 20 bonus for each worker you bring, once, when they have finished GH₵ 1,000 of jobs.').waitFor();
  await bossPage.screenshot({ path: 'test-results/live-partner-page.png', fullPage: true });
  // The application: one question per screen, checked as it goes, kept through a reload and sent once.
  await bossPage.getByRole('link', { name: 'Start your application' }).click();
  const applyAsks = title => bossPage.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  const applyNext = (name = 'Next') => bossPage.getByRole('button', { name, exact: true }).click();
  await applyAsks('How do we reach you?');
  assert.equal(await bossPage.getByLabel('Business or shop name').count(), 0, 'One question at a time');
  await applyNext();
  await bossPage.getByText('Add your full name.').waitFor();
  assert.ok(await bossPage.getByLabel('Your full name').evaluate(el => el === document.activeElement), 'The first field with a problem is focused');
  await bossPage.getByLabel('Your full name').fill('Kofi Antwi');
  await bossPage.getByLabel('Phone number').fill('+233 24 555 0101');
  await bossPage.getByLabel('Email address').fill('Kofi@example.test');
  await applyNext(); await applyAsks("What's your business?");
  await bossPage.goBack(); await applyAsks('How do we reach you?');
  assert.equal(await bossPage.getByLabel('Your full name').inputValue(), 'Kofi Antwi', "Back from the second question reaches the first, though its address had no step");
  await applyNext(); await applyAsks("What's your business?");
  await bossPage.getByLabel('Business or shop name').fill('Antwi Paint');
  await applyNext(); await bossPage.getByText('Enter your business TIN or registration number.').waitFor();
  await bossPage.getByLabel('TIN or registration number').fill('C0012345678');
  await applyNext(); await applyAsks('Where would you help workers?');
  // A later step can't be opened from the address before the earlier questions are answered.
  await bossPage.goto(base + '/partner/apply?step=send');
  await applyAsks('Where would you help workers?');
  await bossPage.getByLabel('Area or district').fill('Madina');
  await applyNext();
  await bossPage.getByText('Partner Managers need an office or shop in their area.').waitFor();
  await bossPage.getByLabel('I have an office or shop in this area.').check();
  await applyNext(); await applyAsks('Do you know skilled workers?');
  await bossPage.goBack(); await applyAsks('Where would you help workers?');
  assert.equal(await bossPage.getByLabel('Area or district').inputValue(), 'Madina', "The phone's Back button goes back one question and keeps the answer");
  await applyNext(); await applyAsks('Do you know skilled workers?');
  await applyNext('Skip for now'); await applyAsks('Is everything right?');
  await bossPage.reload(); await applyAsks('Is everything right?');
  await bossPage.getByRole('button', { name: 'Edit business', exact: true }).click(); await applyAsks("What's your business?");
  await bossPage.getByLabel('Business or shop name').fill('Antwi Paints');
  // No certificate after all: the number is no longer asked for, and WhatsApp takes its place.
  await bossPage.getByText('No', { exact: true }).click();
  await bossPage.getByText("That's fine. We'll verify you on WhatsApp after you apply.").waitFor();
  assert.equal(await bossPage.getByLabel('TIN or registration number').count(), 0);
  await applyNext('Save'); await applyAsks('Is everything right?');
  await bossPage.getByText('No certificate: verify on WhatsApp').waitFor();
  await applyNext('Send application');
  await bossPage.getByText('Please agree to this before you send.').waitFor();
  assert.equal((await db.query('select count(*)::int as n from public.siesie_partner_applications')).rows[0].n, 0, 'Nothing is sent before the two promises');
  for (const promise of ['I will never charge a worker to join Siesie.', 'I have a smartphone with internet.']) await bossPage.getByLabel(promise).check();
  await bossPage.screenshot({ path: 'test-results/live-partner-apply.png', fullPage: true });
  assert.equal(await bossPage.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'No sideways scroll on a phone');
  // A dropped connection keeps everything, and sending again is the same application.
  const applyUrl = '**/rest/v1/rpc/siesie_apply_partner';
  await bossPage.route(applyUrl, route => route.abort());
  await applyNext('Send application');
  await bossPage.locator('.ob-problem').waitFor();
  await bossPage.unroute(applyUrl);
  await applyNext('Send application');
  await bossPage.getByText('Thank you, Kofi. We have your application.').waitFor();
  const verifyLink = new URL(await bossPage.getByRole('link', { name: 'Verify on WhatsApp' }).getAttribute('href'));
  assert.equal(verifyLink.host + verifyLink.pathname, 'wa.me/233592636296');
  assert.equal(verifyLink.searchParams.get('text'), "Hello Siesie, I have applied to be a Partner Manager. My name is Kofi Antwi and my phone number is 024 555 0101. I don't have a business certificate. Please verify me here.");
  await bossPage.screenshot({ path: 'test-results/live-partner-sent.png', fullPage: true });
  const application = (await db.query('select email,phone,business_name,registration_no,area,workers_known,note from public.siesie_partner_applications')).rows;
  assert.deepEqual(application, [{ email: 'kofi@example.test', phone: '0245550101', business_name: 'Antwi Paints', registration_no: null, area: 'Madina', workers_known: null, note: null }]);
  assert.equal(await bossPage.evaluate(() => sessionStorage.getItem('siesie.partner-apply.v1')), null, 'Nothing stays on the phone once it is sent');
  lastPage = adminPage;
  await adminPage.goto(base + '/admin/partners');
  await adminPage.getByRole('heading', { name: 'Antwi Paints' }).waitFor();
  await adminPage.screenshot({ path: 'test-results/live-partner-admin.png', fullPage: true });
  // The bonus can't be set higher than what Siesie keeps from that much work.
  const bonusField = adminPage.getByLabel('Bonus for each worker (GH₵)'), saveTerms = adminPage.getByRole('button', { name: 'Save settings', exact: true });
  await bonusField.fill('100');
  await adminPage.getByText('This bonus is more than we keep from').waitFor();
  assert.ok(await saveTerms.isDisabled());
  await bonusField.fill('18');
  await saveTerms.click();
  await adminPage.getByText('Programme settings saved.').waitFor();
  assert.equal((await db.query('select bonus_amount::float8 as n from public.siesie_partner_settings')).rows[0].n, 18);
  assert.ok((await adminPage.getByRole('link', { name: 'WhatsApp', exact: true }).getAttribute('href')).startsWith('https://wa.me/233245550101?text=Hello%20Kofi'), 'An admin can message the applicant');
  await adminPage.getByRole('button', { name: 'Approve', exact: true }).click();
  const approveNow = adminPage.getByRole('dialog').getByRole('button', { name: 'Approve partner', exact: true });
  assert.ok(await approveNow.isDisabled(), 'Not before they are verified');
  await adminPage.getByLabel('I have verified Kofi Antwi on WhatsApp.').check();
  await approveNow.click();
  await adminPage.getByText('No applications waiting.').waitFor();
  const partnerRow = async () => (await db.query("select id,code,user_id from public.siesie_partners where email='kofi@example.test'")).rows[0];
  const { id: partnerId, code: partnerCode } = await partnerRow();
  assert.match(partnerCode, /^PM-[A-Z0-9]{6}$/);
  const approval = (await db.query("select kind,data from public.siesie_emails where kind='partner_approved' and recipient_email='kofi@example.test'")).rows[0];
  assert.match(JSON.stringify(compose(approval.kind, approval.data, { name: 'Kofi Antwi' }, base)), /one-time bonus of GH₵ 18\.00 for each of them who finishes GH₵ 1,000\.00 of jobs/);
  lastPage = bossPage;
  await bossPage.goto(compose(approval.kind, approval.data, { name: 'Kofi Antwi' }, base).action.href);
  await bossPage.getByRole('heading', { name: 'Create your partner account' }).waitFor();
  assert.equal(await bossPage.getByLabel('Email address', { exact: true }).inputValue(), 'kofi@example.test', 'The emailed link fills in the address they applied with');
  assert.equal(await bossPage.getByRole('group', { name: 'Account type' }).count(), 0, 'A partner is never asked to choose between customer and worker');
  await bossPage.getByLabel('Password', { exact: true }).fill('Kente-Sunrise-2026');
  await bossPage.getByLabel('Your name', { exact: true }).fill('Kofi Antwi');
  await bossPage.getByLabel('Phone number', { exact: true }).fill('0245550101');
  await bossPage.getByLabel('Your area', { exact: true }).selectOption('Osu');
  await bossPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await bossPage.waitForURL(base + '/partner/hub');
  await bossPage.getByRole('heading', { level: 1, name: 'Antwi Paints' }).waitFor();
  assert.ok((await partnerRow()).user_id, 'The new account is joined to the partner by its email address');
  await bossPage.getByText(`/join?ref=${partnerCode}`).waitFor();
  await bossPage.getByLabel('Mobile money number').fill('024 555 0101');
  await bossPage.getByRole('button', { name: 'Save details', exact: true }).click();
  await bossPage.getByText('MTN Mobile Money · 0245550101').waitFor();
  // Their link, while accounts are closed: the worker lands on the waitlist form, and the place on the list is the partner's.
  const recruitPage = await (await context()).newPage(); lastPage = recruitPage;
  recruitPage.on('pageerror', error => errors.push(error.message));
  await recruitPage.goto(base + '/join?ref=' + partnerCode.toLowerCase());
  await recruitPage.waitForURL(base + '/#join');
  const recruitForm = recruitPage.locator('form.waitlist-form');
  await recruitForm.getByText(`You're joining with a Siesie Partner Manager (${partnerCode}).`).waitFor();
  assert.ok(await recruitForm.getByRole('radio', { name: 'A worker' }).isChecked(), "A partner's link is for workers");
  await recruitForm.getByLabel('Full name').fill('Yaw Darko');
  await recruitForm.getByLabel('Email address').fill('yaw@example.test');
  await recruitForm.getByLabel('Phone number').fill('0245550102');
  await recruitForm.getByLabel(/Neighbourhood|Area|area/).first().fill('Madina');
  await recruitForm.getByRole('button', { name: 'Plumbing', exact: true }).click();
  await recruitPage.screenshot({ path: 'test-results/live-partner-waitlist.png', fullPage: true });
  await recruitForm.getByRole('button', { name: 'Join the waitlist', exact: true }).click();
  await recruitPage.getByText("You're on the list, Yaw!").waitFor();
  assert.equal((await db.query("select partner_id from public.siesie_waitlist where email='yaw@example.test'")).rows[0].partner_id, partnerId);
  lastPage = bossPage;
  await bossPage.reload();
  await bossPage.getByText('1 more on the waitlist').waitFor();
  console.log('PASS Partner Managers in waitlist mode: apply, approve, open the emailed link, create the account, add mobile money, and a worker who uses their link joins the waitlist as theirs');
  lastPage = adminPage;
  await adminPage.goto(base + '/admin/availability');
  // Back to live: the public marketplace returns without a release.
  await adminPage.getByRole('button', { name: 'Switch to live mode', exact: true }).click();
  await adminPage.getByRole('dialog').getByRole('button', { name: 'Yes, go live', exact: true }).click();
  await adminPage.getByRole('heading', { name: 'Live mode' }).waitFor();
  const publicPage = await (await context()).newPage();
  publicPage.on('pageerror', error => errors.push(error.message));
  await publicPage.goto(base + '/search');
  await publicPage.locator('.pro-card').first().waitFor();
  assert.equal(new URL(publicPage.url()).pathname, '/search');
  console.log('PASS Live mode: switching back opens the marketplace to the public again, with no redeploy');
  // The same link once Siesie is open: the worker creates an account and appears on the partner's page.
  const openPage = await (await context()).newPage(); lastPage = openPage;
  openPage.on('pageerror', error => errors.push(error.message));
  await openPage.goto(base + '/join?ref=' + partnerCode);
  await openPage.waitForURL(url => url.pathname === '/login');
  if (await openPage.getByRole('button', { name: 'New to Siesie? Create an account', exact: true }).isVisible()) await openPage.getByRole('button', { name: 'New to Siesie? Create an account', exact: true }).click();
  assert.equal(await openPage.getByLabel('Invite code').inputValue(), partnerCode, "The partner's code is filled in");
  await openPage.getByText('Joining is free: nobody should ask you for money.').waitFor();
  await openPage.getByLabel('Email address', { exact: true }).fill('ekow@example.test');
  await openPage.getByLabel('Password', { exact: true }).fill('Kente-Sunrise-2026');
  await openPage.getByLabel('Your name', { exact: true }).fill('Ekow Addo');
  await openPage.getByLabel('Phone number', { exact: true }).fill('0245550103');
  await openPage.getByLabel('Your area', { exact: true }).selectOption('Osu');
  await openPage.getByRole('button', { name: 'Create account', exact: true }).click();
  await openPage.waitForURL(url => url.pathname === '/join');
  assert.equal((await db.query("select w.partner_id from public.siesie_workers w join auth.users u on u.id=w.id where u.email='ekow@example.test'")).rows[0].partner_id, partnerId);
  lastPage = bossPage;
  await bossPage.goto(base + '/partner/hub');
  await bossPage.getByText('Ekow Addo', { exact: true }).waitFor();
  await bossPage.getByText('Needs to finish the ID check').waitFor();
  await bossPage.getByText('You get a GH₵ 18 bonus for each worker, once, when they have finished GH₵ 1,000 of jobs.').waitFor();
  assert.equal(await bossPage.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'No sideways scroll on a phone');
  await bossPage.screenshot({ path: 'test-results/live-partner-hub.png', fullPage: true });
  console.log("PASS Partner Managers in live mode: a worker who signs up through the link appears on the partner's page");
  // A new worker signs up, sends their ID through Siesie's own check, and goes live once an admin approves.
  const pro = '20000000-0000-4000-8000-0000000000e9';
  const newProUser = account(pro, 'newpro@example.test', 'Efua Newpro', 'worker', '0241234577');
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [pro, newProUser.email, JSON.stringify(newProUser.user_metadata)]);
  const newProPage = await (await context()).newPage(); lastPage = newProPage;
  newProPage.on('pageerror', error => errors.push(error.message));
  await newProPage.goto(base + '/login?as=worker&next=/join');
  await newProPage.getByLabel('Email address', { exact: true }).fill(newProUser.email);
  await newProPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await newProPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await newProPage.waitForURL(url => url.pathname === '/join');
  // One question per screen. The account already has a name and phone number, so neither is asked again.
  const next = () => newProPage.getByRole('button', { name: 'Next', exact: true }).click();
  const asks = title => newProPage.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  await asks('What work do you do?');
  await newProPage.getByText('Step 1 of 7', { exact: true }).waitFor();
  await next();
  await newProPage.getByText('Choose at least one service.', { exact: true }).waitFor();
  await newProPage.getByLabel('Search for your trade').fill('tiler');
  await newProPage.getByRole('checkbox', { name: 'Tiling' }).check();
  await next(); await asks('Where do you work?');
  await newProPage.getByLabel('Your area', { exact: true }).selectOption('East Legon');
  await next(); await asks('Tell customers about your work');
  await newProPage.getByLabel('Years of experience').fill('6');
  await newProPage.getByLabel('About your work').fill('Careful tiling for kitchens and bathrooms across Accra.');
  await next(); await asks('What do you charge?');
  await newProPage.getByLabel('Small job').fill('200');
  await newProPage.getByLabel('Big job').fill('1500');
  await next(); await asks('Do you have a certificate?');
  await newProPage.getByRole('button', { name: 'Skip for now', exact: true }).waitFor();
  await newProPage.locator('input[type="file"]').setInputFiles({ name: 'certificate.png', mimeType: 'image/png', buffer: samplePhoto });
  await newProPage.getByLabel('Title on the certificate').fill('NVTI Tiling Certificate II');
  await next(); await asks('Where should we send your money?');
  assert.equal(await newProPage.getByLabel('Mobile money number').inputValue(), '0241234577', 'The number they gave is filled in');
  await next(); await asks('Is everything right?');
  await newProPage.getByText('Next is a short ID check', { exact: false }).waitFor();
  const kept = await newProPage.evaluate(() => localStorage.getItem('siesie.join.v1'));
  assert.ok(kept && !kept.includes('0241234577') && !kept.includes('data:image'), 'The draft on the device holds no phone or payment number and no certificate photo');
  await newProPage.screenshot({ path: 'test-results/join-review.png', fullPage: true });
  // The photo fails to upload: the profile is safe, nothing is lost, and trying again is one tap.
  failUploads = 1;
  await newProPage.getByRole('button', { name: 'Continue to ID check', exact: true }).click();
  await newProPage.getByRole('heading', { name: "Your profile is saved, but a certificate didn't send." }).waitFor();
  await newProPage.screenshot({ path: 'test-results/join-certificate-unsent.png' });
  assert.equal((await db.query("select data->>'yearsExperience' years from public.siesie_workers where id=$1", [pro])).rows[0].years, '6');
  assert.equal(await newProPage.evaluate(() => localStorage.getItem('siesie.join.v1')), null, 'The draft is cleared once the profile is saved');
  await newProPage.getByRole('button', { name: 'Try again', exact: true }).click();
  await newProPage.waitForURL(url => url.pathname === '/verify-id');
  const credentials = (await db.query("select data->'credentials' c from public.siesie_workers where id=$1", [pro])).rows[0].c;
  assert.deepEqual(credentials.map(c => [c.kind, c.title, c.status]), [['nvti_cotvet', 'NVTI Tiling Certificate II', 'pending']]);
  assert.ok(files.has(credentials[0].photo.replace('storage://', '')), 'The photo is in private storage');
  console.log('PASS Worker sign-up, one question at a time: errors in place, no number or photo kept on the device, and a certificate that fails to upload can be sent again without losing the profile');

  // Siesie's ID check: a photo of the ID, then the face check, done as the screen asks.
  const verification = async () => (await db.query('select verification from public.siesie_workers where id=$1', [pro])).rows[0].verification;
  const idFilesOf = () => [...files.keys()].filter(f => f.startsWith(`siesie-private/${pro}/verification/`) && !f.endsWith(credentials[0].photo.split('/').at(-1)));
  assert.equal(await verification(), 'pending', 'Signed up, ID not sent yet');
  assert.ok(!(await rpc(null, 'siesie_snapshot', {})).workers.some(w => w.id === pro), 'Customers cannot see a worker before their ID is checked');
  await asks('Which ID will you use?');
  await next();
  await newProPage.getByText('Use the Ghana Card format GHA-123456789-0.', { exact: true }).waitFor();
  await newProPage.getByLabel('Ghana Card number').fill('gha 765432109 8');
  await next(); await asks('Take a photo of your Ghana Card');
  await next();
  await newProPage.getByText('Take a photo of your Ghana Card.', { exact: true }).waitFor();
  await newProPage.locator('input[type="file"]').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: samplePhoto });
  await newProPage.getByRole('img', { name: 'Your photo of your Ghana Card' }).waitFor();
  await next(); await asks('Now a quick face check');
  await next();
  await newProPage.getByText('Finish the face check first.', { exact: true }).waitFor();
  await newProPage.getByRole('button', { name: 'Start the face check', exact: true }).click();
  await newProPage.getByText('Finish the face check first.', { exact: true }).waitFor({ state: 'detached' });
  const setFace = f => newProPage.evaluate(face => { window.__fakeFace = face; }, { faces: 1, yaw: 0, eyes: [0.05, 0.05], ...f });
  const prompt = newProPage.locator('.lv-prompt'), faceDone = newProPage.getByText('Face check done', { exact: true });
  await prompt.waitFor();
  await setFace({ faces: 2 });
  await newProPage.getByText('Only you should be in the picture.', { exact: true }).waitFor();
  await newProPage.screenshot({ path: 'test-results/id-check-face.png' });
  const asked = [];
  for (const until = Date.now() + 60_000; !(await faceDone.isVisible());) {
    assert.ok(Date.now() < until, 'The face check finishes');
    const now = (await prompt.textContent({ timeout: 500 }).catch(() => '')) ?? '';
    if (now && asked.at(-1) !== now) asked.push(now);
    if (now.includes('Blink')) { await setFace({ eyes: [0.85, 0.8] }); await newProPage.waitForTimeout(320); await setFace({}); }
    else if (now.includes('to your left')) await setFace({ yaw: 0.6 });
    else if (now.includes('to your right')) await setFace({ yaw: -0.6 });
    else await setFace({});
    await newProPage.waitForTimeout(120);
  }
  assert.equal(asked[0], 'Look straight at the camera');
  assert.deepEqual(asked.slice(1).sort(), ['Blink slowly', 'Turn your head to your left', 'Turn your head to your right']);
  await newProPage.getByRole('img', { name: 'Your photo from the face check' }).waitFor();
  const tracker = await newProPage.evaluate(() => window.__faceTracker);
  assert.equal(tracker.options.baseOptions.modelAssetPath, '/models/face_landmarker.task', 'The model comes from Siesie itself');
  assert.equal(tracker.options.runningMode, 'VIDEO');
  assert.ok(tracker.closed, 'The face tracker is closed once the check is done');
  await stopped(newProPage);
  await next(); await asks('Ready to send?');
  await newProPage.getByRole('button', { name: 'Send to Siesie', exact: true }).click();
  await newProPage.getByText("Tick this to send your photos to Siesie's team.", { exact: true }).waitFor();
  await newProPage.getByLabel(/Siesie's team may look at these photos/).check();
  await newProPage.screenshot({ path: 'test-results/id-check-review.png', fullPage: true });
  // The connection drops halfway: what was sent is deleted again, and sending again works.
  dropUpload = 2;
  await newProPage.getByRole('button', { name: 'Send to Siesie', exact: true }).click();
  await newProPage.getByText('The connection dropped.', { exact: false }).waitFor();
  assert.deepEqual(idFilesOf(), [], 'Photos sent before the failure are deleted again');
  assert.equal(await verification(), 'pending');
  await newProPage.getByRole('button', { name: 'Send to Siesie', exact: true }).click();
  await newProPage.getByRole('heading', { name: 'Your ID is with our team' }).waitFor();
  await newProPage.screenshot({ path: 'test-results/id-check-sent.png' });
  assert.equal(idFilesOf().length, 4, 'The ID photo, the selfie and both head turns');
  const sentDocs = (await db.query('select documents from public.siesie_worker_private where id=$1', [pro])).rows[0].documents;
  assert.equal(sentDocs.provider, 'siesie');
  assert.equal(sentDocs.number, 'GHA-765432109-8');
  assert.equal(sentDocs.liveness.method, 'camera');
  assert.deepEqual(sentDocs.liveness.challenges, asked.slice(1).map(t => t.includes('Blink') ? 'blink' : t.includes('left') ? 'turn_left' : 'turn_right'), 'The order the worker was asked in');
  assert.equal(sentDocs.livenessFrames.length, 2);
  assert.ok(!(await rpc(null, 'siesie_snapshot', {})).workers.some(w => w.id === pro), 'Still hidden from customers until an admin decides');
  await newProPage.goto(base + '/work');
  await newProPage.getByText('Your ID is with our team').first().waitFor();
  console.log("PASS Siesie's ID check: an ID photo, then a face check that follows a random order of challenges, sent to the team; a failed send leaves nothing behind");

  lastPage = adminPage;
  await adminPage.goto(base + '/admin/verifications?worker=' + pro);
  await adminPage.getByRole('heading', { name: 'ID check (Ghana Card)' }).waitFor();
  await adminPage.getByText(/^Face check passed on their phone: .*, in \d+ seconds$/).first().waitFor();
  for (const name of ['Ghana Card sent by Efua Newpro', 'Selfie of Efua Newpro', 'Efua Newpro turned to their left', 'Efua Newpro turned to their right']) {
    await adminPage.getByRole('img', { name, exact: true }).waitFor();
  }
  await adminPage.getByText('These photos are deleted as soon as you approve or send this back.').waitFor();
  await adminPage.getByText('NVTI Tiling Certificate II', { exact: true }).waitFor();
  await adminPage.getByRole('img', { name: 'NVTI Tiling Certificate II document' }).waitFor();
  await adminPage.screenshot({ path: 'test-results/id-check-admin.png', fullPage: true });
  await adminPage.getByRole('button', { name: 'Approve', exact: true }).click();
  await adminPage.getByRole('heading', { name: 'ID check (Ghana Card)' }).waitFor({ state: 'detached' });
  assert.equal(await verification(), 'verified');
  assert.ok((await rpc(null, 'siesie_snapshot', {})).workers.some(w => w.id === pro), 'Once approved, customers can find the worker');
  const approvedDocs = (await db.query('select documents from public.siesie_worker_private where id=$1', [pro])).rows[0].documents;
  assert.ok(!approvedDocs.frontPhoto && !approvedDocs.selfie && !approvedDocs.livenessFrames && approvedDocs.imagesDeletedAt, 'The record keeps no ID photos');
  // siesie-files, with the real shared logic: the files go through the Storage API.
  const deleted = await deleteQueuedFiles({
    rpc: (action, input) => db.transaction(async tx => { await tx.exec('set local role service_role'); return (await tx.query('select public.siesie_file_queue($1,$2::jsonb) as result', [action, JSON.stringify(input)])).rows[0].result; }),
    remove: async (bucket, paths) => { for (const path of paths) { await db.query('delete from storage.objects where bucket_id=$1 and name=$2', [bucket, path]); files.delete(bucket + '/' + path); } return {}; },
  });
  assert.deepEqual(deleted, { deleted: 4, failed: 0 });
  assert.deepEqual(idFilesOf(), [], 'The ID photos are gone from storage');
  assert.ok(files.has(credentials[0].photo.replace('storage://', '')), 'The certificate photo is left alone');
  await adminPage.goto(base + '/admin/verifications?worker=' + pro);
  await adminPage.getByText(/^Deleted .*, after the decision$/).waitFor();
  await adminPage.getByText('Siesie ID check: ID photo and face check', { exact: true }).waitFor();
  await adminPage.screenshot({ path: 'test-results/id-check-decided.png' });
  await adminPage.keyboard.press('Escape');
  console.log('PASS An admin compares the ID with the selfie and head turns, approves, and the ID photos leave the record and storage automatically');
  // Photos of past work: saved as they're chosen, 5 at most, and removable with their files.
  lastPage = newProPage;
  const shots = (n) => Array.from({ length: n }, (_, i) => ({ name: `IMG_000${i}.png`, mimeType: 'image/png', buffer: samplePhoto }));
  const savedWork = async () => (await db.query("select data->'portfolio' p from public.siesie_workers where id=$1", [pro])).rows[0].p;
  const workFiles = () => [...files.keys()].filter(f => f.startsWith(`siesie-portfolio/${pro}/portfolio/`));
  await newProPage.goto(base + '/work/profile');
  const work = newProPage.getByRole('region', { name: 'Photos of your work' });
  await work.getByText('0 of 5').waitFor();
  failUploads = 1;
  await work.locator('input[type="file"]').setInputFiles(shots(1));
  await work.getByRole('alert').filter({ hasText: 'The connection dropped.' }).waitFor();
  assert.equal((await savedWork())?.length ?? 0, 0);
  await work.locator('input[type="file"]').setInputFiles(shots(2));
  await work.getByText('2 of 5').waitFor();
  await work.getByText('Add photos', { exact: true }).waitFor();
  await work.locator('input[type="file"]').setInputFiles(shots(4));
  await work.getByText("That's all 5. Remove one to add another.").waitFor();
  await work.getByText('we added 3 of the 4 you chose').waitFor();
  assert.equal(await work.locator('input[type="file"]').count(), 0, 'No way to pick a sixth');
  assert.deepEqual((await savedWork()).map(p => p.caption), ['', '', '', '', ''], 'File names are not shown to customers');
  assert.equal(workFiles().length, 5);
  await work.scrollIntoViewIfNeeded(); await newProPage.screenshot({ path: 'test-results/portfolio-full.png' });
  const second = (await savedWork())[1];
  await work.getByRole('button', { name: 'Remove photo 2', exact: true }).click();
  await newProPage.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
  await work.getByRole('button', { name: 'Remove photo 2', exact: true }).click();
  await newProPage.screenshot({ path: 'test-results/portfolio-remove.png' });
  await newProPage.getByRole('dialog').getByRole('button', { name: 'Remove photo', exact: true }).click();
  await work.getByText('4 of 5').waitFor();
  assert.ok(!(await savedWork()).some(p => p.id === second.id) && !workFiles().includes(second.src.replace('storage://', '')), 'The photo and its file are both gone');
  await newProPage.goto(base + '/workers/' + pro);
  await newProPage.getByText('4 photos', { exact: true }).waitFor();
  await newProPage.getByRole('button', { name: 'Open photo 1 of 4' }).click();
  await newProPage.getByRole('dialog', { name: /photo 1 of 4/ }).waitFor();
  await newProPage.screenshot({ path: 'test-results/portfolio-public.png' });
  console.log('PASS Workers add up to 5 photos of their work and remove them, files included; customers see them on the public profile');
  // Notifications: a worker turns them on for their phone, sends a test, and the real service worker shows a push.
  // Headless Chromium's shell has no notifications at all, so this runs in full Chromium (new headless mode).
  const pushBrowser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
  const proContext = await context(pushBrowser);
  await proContext.grantPermissions(['notifications'], { origin: base });
  await proContext.addInitScript(() => {
    // Headless Chromium has no push service: this stands in for the browser's side of a subscription, kept as a browser keeps it.
    const saved = () => JSON.parse(localStorage.getItem('test.push') || 'null');
    const subscription = (state) => state && {
      endpoint: state.endpoint,
      options: { applicationServerKey: Uint8Array.from(atob(state.key), (c) => c.charCodeAt(0)).buffer, userVisibleOnly: true },
      toJSON: () => ({ endpoint: state.endpoint, expirationTime: null, keys: { p256dh: 'B' + 'A'.repeat(86) + '==', auth: 'C'.repeat(22) } }),
      unsubscribe: async () => { localStorage.removeItem('test.push'); return true; },
    };
    PushManager.prototype.getSubscription = async () => subscription(saved());
    PushManager.prototype.subscribe = async (options) => {
      const state = { endpoint: 'https://fcm.googleapis.com/fcm/send/efua-phone:APA91b', key: btoa(String.fromCharCode(...new Uint8Array(options.applicationServerKey))), visible: options.userVisibleOnly };
      localStorage.setItem('test.push', JSON.stringify(state));
      return subscription(state);
    };
  });
  const pushPage = await proContext.newPage(); lastPage = pushPage;
  pushPage.on('pageerror', error => errors.push(error.message));
  await pushPage.goto(base + '/login?as=worker&next=/work');
  await pushPage.getByLabel('Email address', { exact: true }).fill(newProUser.email);
  await pushPage.getByLabel('Password', { exact: true }).fill('TestPassword123!');
  await pushPage.getByRole('button', { name: 'Log in', exact: true }).click();
  await pushPage.waitForURL(url => url.pathname === '/work');
  const phone = 'https://fcm.googleapis.com/fcm/send/efua-phone:APA91b';
  const devicesOf = async () => (await db.query('select endpoint from siesie_private.push_subscriptions where user_id=$1', [pro])).rows.map((r) => r.endpoint);
  const siesieKey = (await readFile('src/lib/push.ts', 'utf8')).match(/"(B[A-Za-z0-9_-]{86})"/)[1];
  await pushPage.goto(base + '/work');
  const pushPrompt = pushPage.getByRole('region', { name: "Don't miss calls and new requests" });
  await pushPrompt.getByRole('button', { name: 'Turn on notifications' }).waitFor();
  await pushPage.screenshot({ path: 'test-results/push-prompt.png' });
  await pushPage.goto(base + '/work/profile');
  const alerts = pushPage.getByRole('region', { name: 'Calls and requests on this device' });
  await alerts.getByText('Off on this device.').waitFor();
  await alerts.getByRole('button', { name: 'Turn on notifications' }).click();
  await alerts.getByText(/^This device gets your calls and new requests\./).waitFor();
  await pushPage.getByText('Notifications are on. Calls and new requests will reach this device.').waitFor();
  assert.deepEqual(await devicesOf(), [phone]);
  const subscribed = await pushPage.evaluate(() => JSON.parse(localStorage.getItem('test.push')));
  assert.equal(subscribed.visible, true, 'Every push shows a notification');
  assert.equal(Buffer.from(subscribed.key, 'base64').toString('base64url'), siesieKey, "Subscribed with Siesie's public key");
  await alerts.getByRole('button', { name: 'Send a test notification' }).click();
  await pushPage.getByText('Test sent. It should arrive on this device in a few seconds.').waitFor();
  assert.deepEqual((await db.query('select kind, endpoint from siesie_private.push_queue where user_id=$1', [pro])).rows, [{ kind: 'test', endpoint: phone }]);
  await alerts.scrollIntoViewIfNeeded(); await pushPage.screenshot({ path: 'test-results/push-settings.png' });
  // Phone calls from Siesie: on until the worker turns them off, and a test call when they ask.
  const voice = pushPage.getByRole('region', { name: 'Phone calls from Siesie' });
  await voice.getByText('On', { exact: true }).waitFor();
  await voice.getByRole('button', { name: 'Turn off phone calls' }).click();
  await pushPage.getByText('Phone calls from Siesie are off.').waitFor();
  await voice.getByText('Off. You still get texts, emails and notifications.').waitFor();
  assert.equal((await db.query('select count(*)::int as n from siesie_private.voice_off where user_id=$1', [pro])).rows[0].n, 1);
  await voice.getByRole('button', { name: 'Turn on phone calls' }).click();
  await pushPage.getByText('Phone calls from Siesie are on.').waitFor();
  await voice.getByRole('button', { name: 'Call me now to test' }).click();
  await pushPage.getByText(/^Calling .+ now\. Pick up to hear the message\.$/).waitFor();
  assert.deepEqual((await db.query('select kind, status from siesie_private.voice_queue where user_id=$1', [pro])).rows, [{ kind: 'test', status: 'queued' }]);
  await voice.scrollIntoViewIfNeeded(); await pushPage.screenshot({ path: 'test-results/voice-settings.png' });
  // A real push, delivered to the real service worker by Chromium.
  const cdp = await proContext.newCDPSession(pushPage);
  const registrations = new Map();
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: list }) => { for (const r of list) registrations.set(r.registrationId, r); });
  await cdp.send('ServiceWorker.enable');
  let registration;
  for (let i = 0; i < 50 && !registration; i++) { registration = [...registrations.values()].find((r) => r.scopeURL === base + '/' && !r.isDeleted); if (!registration) await pushPage.waitForTimeout(100); }
  assert.ok(registration, 'The service worker is registered');
  const request = composePush('new_request', { jobId: 'SS-TEST0001-0001', title: 'Retile the bathroom', area: 'East Legon', customer: 'Ama' });
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: registration.registrationId, data: JSON.stringify(request) });
  let shown = null;
  for (let i = 0; i < 50 && !shown; i++) {
    shown = await pushPage.evaluate(async () => {
      const notices = await (await navigator.serviceWorker.getRegistration('/')).getNotifications();
      return notices.length ? notices.map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: n.data?.url, silent: n.silent })) : null;
    });
    if (!shown) await pushPage.waitForTimeout(100);
  }
  assert.deepEqual(shown, [{ title: 'New job request', body: 'Ama in East Legon sent you a request: "Retile the bathroom". Tap to send your quote.', tag: 'job-SS-TEST0001-0001', url: '/work/jobs/SS-TEST0001-0001', silent: true }], 'Shown quietly, as Siesie is on screen');
  await cdp.detach();
  // Tapping it moves the open Siesie to the request; nothing outside Siesie opens.
  await pushPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'siesie:open', url: '/work/jobs' } })));
  await pushPage.waitForURL((url) => url.pathname === '/work/jobs');
  await pushPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'siesie:open', url: '//evil.example/' } })));
  await pushPage.goto(base + '/work');
  await pushPage.getByRole('heading', { name: 'Your requests' }).waitFor();
  assert.equal(await pushPrompt.count(), 0, 'No prompt once notifications are on');
  // If the device drops off the account, opening Siesie puts it back.
  await db.query('delete from siesie_private.push_subscriptions where user_id=$1', [pro]);
  await pushPage.reload();
  for (let i = 0; i < 50 && !(await devicesOf()).length; i++) await pushPage.waitForTimeout(100);
  assert.deepEqual(await devicesOf(), [phone]);
  await pushPage.goto(base + '/work/profile');
  await alerts.getByRole('button', { name: 'Turn off' }).click();
  await alerts.getByText('Off on this device.').waitFor();
  assert.deepEqual(await devicesOf(), []);
  assert.equal(await pushPage.evaluate(() => localStorage.getItem('test.push')), null, 'The browser subscription goes too');
  await alerts.getByRole('button', { name: 'Turn on notifications' }).click();
  await alerts.getByText(/^This device gets your calls and new requests\./).waitFor();
  await pushPage.getByRole('button', { name: /^Log out/ }).first().click();
  await pushPage.waitForURL((url) => url.pathname === '/');
  assert.deepEqual(await devicesOf(), [], "After logging out, this phone doesn't get the account's calls");
  } finally { await pushBrowser.close(); }
  console.log('PASS Workers turn on notifications for calls and new requests, test them, and turn them off; a push shows on the real service worker; logging out takes the device off');
  assert.deepEqual(errors, []);
  console.log('PASS Incoming calls across pages, decline, permission denial, logout, cleanup and live/demo separation; no browser errors');
} catch (error) { console.error(error); if (lastPage) { await lastPage.screenshot({ path: 'test-results/live-failure.png' }).catch(() => { }); console.error('Page at failure: ' + lastPage.url()); console.error(await lastPage.locator('body').innerText().catch(e => '(could not read the page: ' + e.message + ')')); } process.exitCode = 1; }
finally { await browser?.close(); await new Promise(resolve => server ? server.httpServer.close(resolve) : resolve()); await db.close(); }
