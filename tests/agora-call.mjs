import assert from 'node:assert/strict';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import agoraToken from 'agora-token';
import { callCredentials } from '../supabase/functions/_shared/agora.ts';

// A real voice and video call between two browsers over Agora.
//
// tests/live-browser.mjs covers the call flow with a local connection and no Agora. This
// one covers what that cannot: tokens built exactly as the call-ice function builds them
// are accepted by Agora, both people join, and sound and picture arrive in both directions.
//
// It needs AGORA_APP_ID and AGORA_APP_CERTIFICATE, from the environment or the ignored
// .env file, and an Internet connection. Each run uses under a minute of Agora usage.
// Without the two values it skips. Supabase is simulated as in live-browser.mjs; the
// deployed call-ice function, its secrets and its allowed origins are not checked here.
async function setting(name) {
  if (process.env[name]) return process.env[name];
  for (const file of ['.env.local', '.env']) {
    try {
      const match = (await readFile(file, 'utf8')).match(new RegExp(`^${name}=(.*)$`, 'm'));
      if (match?.[1].trim()) return match[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* no such file */ }
  }
  return '';
}
const appId = await setting('AGORA_APP_ID'), certificate = await setting('AGORA_APP_CERTIFICATE');
if (!appId || !certificate) {
  console.log('SKIP Real Agora call: set AGORA_APP_ID and AGORA_APP_CERTIFICATE in .env to run it.');
  process.exit(0);
}

process.env.VITE_SUPABASE_URL = 'https://siesie-test.supabase.co';
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_only';
const db = new PGlite();
const customer = '10000000-0000-4000-8000-000000000001';
const worker = '20000000-0000-4000-8000-000000000001';
const users = new Map();
const errors = [];
let server, browser, lastPage, base, tokens = 0;
const WAIT = 60_000;

async function as(id, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${id ? 'authenticated' : 'anon'}`);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [id || '']);
    return (await tx.query(sql, params)).rows;
  });
}
const jwt = (id) => ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'test-signature'].join('.');
function account(id, email, name, role) {
  const user = { id, email, role: 'authenticated', aud: 'authenticated', created_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: { name, role, phone: '0241234567', area: 'East Legon' } };
  users.set(id, user); return user;
}
const session = (user) => ({ access_token: jwt(user.id), refresh_token: 'test-refresh-' + user.id, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user });
const rpc = async (id, name, body) => {
  const routes = {
    siesie_snapshot: ['select public.siesie_snapshot() as result', []],
    siesie_chat: ['select public.siesie_chat($1,$2::jsonb,$3,$4) as result', [body.route, body.input == null ? null : JSON.stringify(body.input), body.after_sequence ?? 0, body.page_limit ?? 100]],
    siesie_action: ['select public.siesie_action($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input)]],
    siesie_call: ['select public.siesie_call($1,$2::jsonb) as result', [body.action, JSON.stringify(body.input)]],
  };
  assert.ok(routes[name], `Unexpected RPC: ${name}`);
  return (await as(id, ...routes[name]))[0].result;
};
async function context() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone', 'camera'] });
  await ctx.addInitScript(() => {
    window.__media = []; window.__pcs = [];
    const media = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => { const stream = await media(constraints); window.__media.push(stream); return stream; };
    // Record Agora's connections without altering them, to read what actually arrived.
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer { constructor(...args) { super(...args); window.__pcs.push(this); } };
  });
  // Only Supabase is simulated. Everything Agora needs goes to the real network.
  await ctx.route('https://siesie-test.supabase.co/**', async (route) => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };
    const respond = (data, status = 200) => route.fulfill({ status, headers, body: JSON.stringify(data) });
    if (req.method() === 'OPTIONS') return respond({});
    let id = null;
    const token = req.headers().authorization?.slice(7);
    if (token?.includes('.')) { try { id = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub; } catch { /* not a session token */ } }
    let body = {}; try { body = req.postDataJSON() || {}; } catch { /* no body */ }
    try {
      if (url.pathname === '/auth/v1/token') {
        const user = [...users.values()].find((u) => u.email === body.email);
        return user && body.password === 'TestPassword123!' ? respond(session(user)) : respond({ msg: 'Invalid login credentials' }, 400);
      }
      if (url.pathname === '/auth/v1/user') return users.has(id) ? respond(users.get(id)) : respond({ msg: 'Invalid token' }, 401);
      if (url.pathname === '/auth/v1/logout') return respond({});
      if (url.pathname.startsWith('/rest/v1/rpc/')) return respond(await rpc(id, url.pathname.split('/').at(-1), body));
      if (url.pathname === '/functions/v1/call-ice') {
        // What the Edge Function does: the database decides, then the shared code signs.
        if (!users.has(id)) return respond({ error: 'Log in to call.' }, 401);
        const grant = await rpc(id, 'siesie_call', { action: 'relay', input: body });
        if (!grant?.allowed) return respond({ error: 'This call is unavailable.' }, 403);
        tokens++;
        return respond(callCredentials(agoraToken, appId, certificate, body.callId, id));
      }
      throw new Error('Unexpected API route ' + url.pathname);
    } catch (error) { if (process.env.DEBUG_TEST) console.error('API test error', url.pathname, error.message); return respond({ message: error.message, error: error.message, code: error.code || 'TEST' }, 400); }
  });
  return ctx;
}
const connected = (page) => page.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor({ timeout: WAIT });
const stopped = (page) => page.waitForFunction(() => window.__media.every((s) => s.getTracks().every((t) => t.readyState === 'ended')), null, { timeout: WAIT });
/** Sound or picture really arriving: packets counted by the browser on one of Agora's connections. */
const receiving = (page, kind) => page.waitForFunction(async (wanted) => {
  for (const pc of window.__pcs) {
    if (pc.connectionState === 'closed') continue;
    for (const stat of (await pc.getStats()).values()) if (stat.type === 'inbound-rtp' && stat.kind === wanted && stat.packetsReceived > 0) return true;
  }
  return false;
}, kind, { timeout: WAIT });
const remotePicture = (page) => page.waitForFunction(() => document.querySelector('.call-remote-video')?.videoWidth > 0, null, { timeout: WAIT });

try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to anon,authenticated; grant execute on function auth.uid() to anon,authenticated;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));
    alter table storage.objects enable row level security; grant usage on schema storage to anon,authenticated;
    grant select,insert,update,delete on storage.objects to anon,authenticated;`);
  for (const file of (await readdir('supabase/migrations')).sort()) await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));
  // A fresh database starts in waitlist mode; this test exercises the open marketplace.
  await db.query("update public.siesie_platform_config set value='live' where key='application_mode'");
  for (const user of [account(customer, 'customer@example.test', 'Test Customer', 'customer'), account(worker, 'worker@example.test', 'Test Worker', 'worker')]) {
    await db.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', [user.id, JSON.stringify(user.user_metadata)]);
  }
  await db.query("update public.siesie_workers set verification='verified',data=$1 where id=$2", [JSON.stringify({ services: ['tiling'], areas: ['East Legon'], baseArea: 'East Legon', bio: 'Experienced worker for bathroom tiling projects.', yearsExperience: 4, pricing: { mode: 'quote', from: 100, to: 500, unit: 'per job' }, availability: { days: [1, 2, 3], note: '' }, portfolio: [] }), worker]);
  const conversation = (await rpc(customer, 'siesie_chat', { route: '/conversations', input: { peerId: worker } })).conversation.id;
  await mkdir('test-results', { recursive: true });
  await build({ mode: 'live', logLevel: 'error', build: { outDir: 'test-results/agora-build', emptyOutDir: true } });
  server = await preview({ mode: 'live', logLevel: 'error', build: { outDir: 'test-results/agora-build' }, preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const customerPage = await (await context()).newPage(), proPage = await (await context()).newPage();
  for (const page of [customerPage, proPage]) page.on('pageerror', (error) => errors.push(error.message));
  for (const [page, email, path] of [[customerPage, 'customer@example.test', `/messages/${conversation}`], [proPage, 'worker@example.test', `/work/messages/${conversation}`]]) {
    lastPage = page;
    await page.goto(base + `/login?as=${email.startsWith('worker') ? 'worker' : 'customer'}&next=${encodeURIComponent(path)}`);
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill('TestPassword123!');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForURL(base + path);
    await page.getByRole('textbox', { name: 'Write a message', exact: true }).waitFor();
  }

  // Video, professional to customer.
  lastPage = proPage;
  await proPage.getByRole('button', { name: 'Video call Test Customer', exact: true }).click();
  await customerPage.getByRole('button', { name: 'Accept', exact: true }).click({ timeout: WAIT });
  await Promise.all([connected(customerPage), connected(proPage)]);
  assert.equal(tokens, 2, 'Each person was issued one token for the call');
  await Promise.all([remotePicture(customerPage), remotePicture(proPage)]);
  await Promise.all([receiving(customerPage, 'video'), receiving(proPage, 'video'), receiving(customerPage, 'audio'), receiving(proPage, 'audio')]);
  for (const page of [customerPage, proPage]) {
    assert.equal(await page.evaluate(() => document.querySelector('.call-remote-video').srcObject.getAudioTracks().length), 0, 'The overlay shows the picture only; Agora plays the sound once');
    assert.equal(await page.evaluate(() => document.querySelector('.call-local-video')?.videoWidth > 0), true, 'Your own camera preview is showing');
  }
  await customerPage.screenshot({ path: 'test-results/agora-video-call.png' });
  console.log('PASS Video over Agora: server-issued tokens are accepted and both people see and hear each other');

  await proPage.getByRole('button', { name: 'Turn camera off', exact: true }).click();
  await customerPage.locator('.call-remote-video').waitFor({ state: 'detached', timeout: WAIT });
  assert.equal(await customerPage.getByRole('status').filter({ hasText: /^Connected$/ }).count(), 1, 'Turning a camera off does not drop the call');
  await proPage.getByRole('button', { name: 'Turn camera on', exact: true }).click();
  await remotePicture(customerPage);
  // A picture that is switched off again while it is still being attached must not end the call.
  for (const name of ['Turn camera off', 'Turn camera on', 'Turn camera off', 'Turn camera on']) await proPage.getByRole('button', { name, exact: true }).click();
  await remotePicture(customerPage);
  await customerPage.getByRole('button', { name: 'Mute microphone', exact: true }).click();
  assert.equal(await customerPage.evaluate(() => window.__media.at(-1).getAudioTracks()[0].enabled), false);
  await customerPage.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
  assert.equal(await proPage.getByRole('status').filter({ hasText: /^Connected$/ }).count(), 1);
  console.log('PASS Camera off and on, rapid toggling and mute all keep the call up; the picture comes back');

  await proPage.getByRole('button', { name: 'End call', exact: true }).click();
  await customerPage.getByText('Call ended', { exact: true }).waitFor({ timeout: WAIT });
  await stopped(customerPage); await stopped(proPage);
  console.log('PASS Hanging up ends the call for both people and releases both cameras and microphones');

  // Voice, customer to professional.
  lastPage = customerPage;
  await customerPage.getByRole('button', { name: 'Voice call Test Worker', exact: true }).click();
  await proPage.getByRole('button', { name: 'Accept', exact: true }).click({ timeout: WAIT });
  await Promise.all([connected(customerPage), connected(proPage)]);
  await Promise.all([receiving(customerPage, 'audio'), receiving(proPage, 'audio')]);
  assert.equal(await customerPage.locator('.call-remote-video').count(), 0);
  assert.equal(tokens, 4);
  await customerPage.getByRole('button', { name: 'End call', exact: true }).click();
  await proPage.getByText('Call ended', { exact: true }).waitFor({ timeout: WAIT });
  await stopped(customerPage); await stopped(proPage);
  console.log('PASS Voice over Agora connects in the other direction, carries sound both ways and hangs up cleanly');

  assert.deepEqual(errors, []);
  console.log('PASS No browser errors during real Agora calls');
} catch (error) { console.error(error); if (lastPage) console.error(await lastPage.locator('body').innerText().catch(() => '')); process.exitCode = 1; }
finally { await browser?.close(); await new Promise((resolve) => server ? server.httpServer.close(resolve) : resolve()); await db.close(); }
