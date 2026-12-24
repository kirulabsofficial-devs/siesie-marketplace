// Push notifications: the encryption and signing (checked against RFC 8291's worked example and an
// independent decryptor), what each notification says, how the queue is sent, and what the service
// worker shows and opens.
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { base64urlDecode, base64urlEncode, encryptPayload, isPushEndpoint, sendPush, vapidAuthorization } from '../supabase/functions/_shared/webpush.ts';
import { composePush, sendQueuedPushes } from '../supabase/functions/_shared/push.ts';

const FCM = 'https://fcm.googleapis.com/fcm/send/abc123:APA91b-secret-token';

/** A browser's side of a subscription: its keys, and a decryptor written from the RFC with node:crypto. */
function browser() {
  const ecdh = createECDH('prime256v1');
  const publicKey = ecdh.generateKeys();
  const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16)));
  return {
    keys: { p256dh: publicKey.toString('base64url'), auth: auth.toString('base64url') },
    decrypt(body) {
      const bytes = Buffer.from(body);
      const salt = bytes.subarray(0, 16);
      assert.equal(bytes.readUInt32BE(16), 4096, 'Record size');
      const keyId = bytes.subarray(21, 21 + bytes[20]);
      const sealed = bytes.subarray(21 + bytes[20]);
      const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(keyId), auth, Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, keyId]), 32));
      const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
      const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      const padded = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
      let end = padded.length - 1;
      while (padded[end] === 0) end--;
      assert.equal(padded[end], 2, 'A single record ends with the last-record delimiter');
      return padded.subarray(0, end).toString('utf8');
    },
  };
}

async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = base64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey, privateKey: d, subject: 'mailto:support@siesie.app' };
}

test('Encryption matches the worked example in RFC 8291, byte for byte', async () => {
  const asPublic = base64urlDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: base64urlEncode(asPublic.slice(1, 33)), y: base64urlEncode(asPublic.slice(33)), ext: true };
  const serverKeys = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
  const body = await encryptPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    { salt: base64urlDecode('DGv6ra1nlYgDCS1FRnbzlw'), serverKeys },
  );
  assert.equal(base64urlEncode(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('A browser can decrypt what is sent to it, and every message uses fresh keys', async () => {
  const phone = browser();
  const message = JSON.stringify({ title: 'Incoming voice call', body: 'Ama Mensah is calling you on Siesie. Tap to answer. ✓' });
  const first = await encryptPayload(phone.keys, new TextEncoder().encode(message));
  const second = await encryptPayload(phone.keys, new TextEncoder().encode(message));
  assert.equal(phone.decrypt(first), message);
  assert.equal(phone.decrypt(second), message);
  assert.notDeepEqual(first.subarray(0, 16), second.subarray(0, 16), 'A new salt each time');
  assert.notDeepEqual(first.subarray(21, 86), second.subarray(21, 86), 'A new server key each time');
  assert.equal(first.length, 86 + Buffer.byteLength(message) + 1 + 16, 'Header, message, delimiter and tag, nothing else');
  await assert.rejects(encryptPayload({ ...phone.keys, auth: 'short' }, new Uint8Array(1)), /not valid/);
  await assert.rejects(encryptPayload(phone.keys, new Uint8Array(4000)), /too long/);
});

test('Each request is signed for its push service with VAPID, and the signature checks out', async () => {
  const keys = await vapidKeys();
  const now = Date.UTC(2026, 11, 24, 12);
  const header = await vapidAuthorization(FCM, keys, now);
  const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, keys.publicKey);
  const [head, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: now / 1000 + 12 * 3600, sub: 'mailto:support@siesie.app' });
  const verifier = await crypto.subtle.importKey('raw', base64urlDecode(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, base64urlDecode(signature), new TextEncoder().encode(`${head}.${claims}`)));
  await assert.rejects(vapidAuthorization(FCM, { ...keys, publicKey: 'AAAA' }), /VAPID_PUBLIC_KEY/);
});

test('Only the push services browsers use are ever sent to', () => {
  for (const ok of [FCM, 'https://updates.push.services.mozilla.com/wpush/v2/gAAAA', 'https://web.push.apple.com/QH3r', 'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA', 'https://android.googleapis.com/gcm/send/x']) assert.ok(isPushEndpoint(ok), ok);
  for (const bad of ['http://fcm.googleapis.com/fcm/send/x', 'https://evil.example/fcm', 'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://notify.windows.com.evil.example/x', 'not a url', '']) assert.ok(!isPushEndpoint(bad), bad);
});

test('Sending: the right headers, and what each push service answer means for the device', async () => {
  const keys = await vapidKeys();
  const phone = browser();
  const target = { endpoint: FCM, ...phone.keys };
  const calls = [];
  const answering = (status, text = '') => async (url, init) => { calls.push({ url, init }); return new Response(text, { status }); };
  const message = { ttl: 45, urgency: 'high', topic: 'abc123', payload: { title: 'Hi' } };
  assert.deepEqual(await sendPush(answering(201), target, message, keys), { result: 'ok', status: 201 });
  const { url, init } = calls[0];
  assert.equal(url, FCM);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(init.headers['Content-Type'], 'application/octet-stream');
  assert.equal(init.headers.TTL, '45');
  assert.equal(init.headers.Urgency, 'high');
  assert.equal(init.headers.Topic, 'abc123');
  assert.match(init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
  assert.deepEqual(JSON.parse(phone.decrypt(init.body)), { title: 'Hi' });
  await sendPush(answering(201), target, { ...message, topic: null }, keys);
  assert.equal(calls[1].init.headers.Topic, undefined, 'No topic, no header');
  assert.equal((await sendPush(answering(410, 'push subscription has unsubscribed or expired'), target, message, keys)).result, 'gone');
  assert.equal((await sendPush(answering(404), target, message, keys)).result, 'gone');
  assert.deepEqual(await sendPush(answering(429, 'slow down'), target, message, keys), { result: 'failed', status: 429, error: 'HTTP 429: slow down' });
  assert.equal((await sendPush(async () => { throw new Error('network down'); }, target, message, keys)).error, 'network down');
  const before = calls.length;
  assert.equal((await sendPush(answering(201), { ...target, endpoint: 'https://evil.example/collect' }, message, keys)).result, 'gone');
  assert.equal((await sendPush(answering(201), { ...target, p256dh: 'BAAA' }, message, keys)).result, 'gone', 'Keys that cannot work are forgotten');
  assert.equal(calls.length, before, 'Neither was sent anywhere');
});

test('What each notification says, and where tapping it goes', () => {
  const call = composePush('call', { callId: 'c-1', conversationId: 'conv-1', mode: 'voice', from: 'Ama Mensah', role: 'worker', expiresAt: 1798100000000 });
  assert.deepEqual(call, {
    kind: 'call', title: 'Incoming voice call', body: 'Ama Mensah is calling you on Siesie. Tap to answer.',
    url: '/work/messages/conv-1', tag: 'call-c-1', expiresAt: 1798100000000,
    missed: { title: 'Missed voice call', body: 'Ama Mensah called you on Siesie. Tap to call back or send a message.' },
  });
  assert.equal(composePush('call', { callId: 'c-2', conversationId: 'conv-1', mode: 'video', from: 'Kofi', role: 'customer' }).title, 'Incoming video call');
  assert.equal(composePush('call', { callId: 'c-2', conversationId: 'conv-1', role: 'customer' }).url, '/messages/conv-1', "A customer's chat is under /messages");
  assert.deepEqual(composePush('missed_call', { callId: 'c-1', conversationId: 'conv-1', mode: 'voice', from: 'Ama Mensah', role: 'worker' }), {
    kind: 'missed_call', title: 'Missed voice call', body: 'Ama Mensah called you on Siesie. Tap to call back or send a message.', url: '/work/messages/conv-1', tag: 'call-c-1',
  });
  assert.deepEqual(composePush('new_request', { jobId: 'SS-ABCDEF12-3456', title: 'Retile the bathroom', area: 'East Legon', customer: 'Ama' }), {
    kind: 'new_request', title: 'New job request', body: 'Ama in East Legon sent you a request: "Retile the bathroom". Tap to send your quote.',
    url: '/work/jobs/SS-ABCDEF12-3456', tag: 'job-SS-ABCDEF12-3456',
  });
  assert.equal(composePush('new_request', { jobId: 'J1' }).body, 'A customer sent you a request. Tap to send your quote.');
  assert.equal(composePush('test', { role: 'worker' }).url, '/work/profile');
  assert.equal(composePush('test', { role: 'customer' }).url, '/account');
  const odd = composePush('call', { callId: 'c-3', conversationId: '../admin?x=1', from: '<b>Ama</b>\nMensah' + 'x'.repeat(200) });
  assert.equal(odd.url, '/messages/..%2Fadmin%3Fx%3D1', 'Ids cannot leave their page');
  assert.ok(!/[<>\n]/.test(odd.body) && odd.body.length < 160);
  assert.equal(composePush('call', { callId: 'c-4' }).body, 'Someone is calling you on Siesie. Tap to answer.');
  assert.equal(composePush('sms', {}), null);
  const all = ['call', 'missed_call', 'new_request', 'test'].map((kind) => JSON.stringify(composePush(kind, { from: 'A', customer: 'B', title: 'C', area: 'D' })));
  assert.ok(all.every((words) => !/\b(pros?|professionals?)\b/i.test(words)), 'People are called workers');
});

test('The queue: each device is sent its own copy, and gone or failing devices are reported back', async () => {
  const keys = await vapidKeys();
  const phone = browser();
  const laptop = browser();
  const old = browser();
  const devices = [
    { id: 11, endpoint: FCM, ...phone.keys },
    { id: 12, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/laptop', ...laptop.keys },
    { id: 13, endpoint: 'https://web.push.apple.com/old-phone', ...old.keys },
  ];
  const queue = [[
    { id: 1, kind: 'call', data: { callId: 'c-1', conversationId: 'conv-1', mode: 'voice', from: 'Ama', role: 'worker', expiresAt: 1 }, topic: 'c1', urgency: 'high', ttl: 40, subscriptions: devices },
    { id: 2, kind: 'mystery', data: {}, topic: null, urgency: 'normal', ttl: 60, subscriptions: [devices[0]] },
    { id: 3, kind: 'test', data: { role: 'worker' }, topic: null, urgency: 'high', ttl: 300, subscriptions: [] },
  ]];
  const rpcs = [];
  const logs = [];
  const sent = [];
  const result = await sendQueuedPushes({
    rpc: async (action, input) => { rpcs.push([action, input]); return action === 'take' ? queue.shift() ?? [] : { ok: true }; },
    fetch: async (url, init) => {
      sent.push({ url, init });
      return new Response('', { status: url.includes('apple') ? 410 : url.includes('mozilla') ? 503 : 201 });
    },
    vapid: keys,
    log: (line) => logs.push(line),
  });
  assert.deepEqual(result, { sent: 1, failed: 1, gone: 1 });
  assert.equal(sent.length, 3, 'The unknown kind and the item without devices sent nothing');
  const toPhone = sent.find((s) => s.url === FCM);
  assert.equal(toPhone.init.headers.TTL, '40');
  assert.equal(toPhone.init.headers.Topic, 'c1');
  assert.equal(JSON.parse(phone.decrypt(toPhone.init.body)).title, 'Incoming voice call');
  assert.equal(JSON.parse(laptop.decrypt(sent.find((s) => s.url.includes('mozilla')).init.body)).url, '/work/messages/conv-1');
  assert.deepEqual(rpcs[0], ['take', { limit: 50 }]);
  const [action, done] = rpcs[1];
  assert.equal(action, 'done');
  assert.deepEqual(done.items, [{ id: 1, sent: 1, failed: 2 }, { id: 2, sent: 0, failed: 1 }, { id: 3, sent: 0, failed: 0 }]);
  assert.deepEqual(done.ok, [11]);
  assert.deepEqual(done.gone, [13]);
  assert.deepEqual(done.failed, [12]);
  assert.equal(rpcs.length, 2, 'A short batch means the queue is empty');
  assert.ok(logs.some((line) => line.includes('web.push.apple.com') && line.includes('gone')));
  assert.ok(logs.every((line) => !line.includes('old-phone') && !line.includes('APA91b')), 'Push addresses are secret and never logged');
});

// The service worker, run in a sandbox with the browser parts it uses.
const workerSource = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
function serviceWorker(windows = []) {
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: 'https://siesie.app' },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting() {},
    clients: { matchAll: async () => windows, openWindow: async (url) => { opened.push(url); }, claim: async () => {} },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
  };
  vm.runInContext(workerSource, vm.createContext({ self, caches: {}, URL, Date, Number, fetch: () => {} }));
  const fire = async (type, event) => {
    let work;
    listeners[type]({ ...event, waitUntil: (promise) => { work = promise; } });
    await work;
  };
  const push = (notice) => fire('push', { data: { json: () => (typeof notice === 'function' ? notice() : notice) } });
  return { fire, push, shown, opened };
}
const ringing = (expiresAt = Date.now() + 40_000) => composePush('call', { callId: 'c-1', conversationId: 'conv-1', mode: 'voice', from: 'Ama Mensah', role: 'worker', expiresAt });

test('Service worker: a call rings and buzzes until answered, as one notification per call', async () => {
  const sw = serviceWorker();
  await sw.push(ringing());
  const [{ title, options }] = sw.shown;
  assert.equal(title, 'Incoming voice call');
  assert.equal(options.body, 'Ama Mensah is calling you on Siesie. Tap to answer.');
  assert.equal(options.tag, 'call-c-1');
  assert.equal(options.requireInteraction, true);
  assert.equal(options.renotify, true);
  assert.equal(options.silent, false);
  assert.ok(Array.isArray(options.vibrate) && options.vibrate.length > 4);
  assert.equal(options.data.url, '/work/messages/conv-1');
  assert.equal(options.icon, '/icon-192.png');
});

test('Service worker: a call that arrives after it stopped ringing, and a missed call, show as missed', async () => {
  const sw = serviceWorker();
  await sw.push(ringing(Date.now() - 1000));
  assert.equal(sw.shown[0].title, 'Missed voice call');
  assert.equal(sw.shown[0].options.body, 'Ama Mensah called you on Siesie. Tap to call back or send a message.');
  assert.equal(sw.shown[0].options.requireInteraction, false);
  assert.equal(sw.shown[0].options.vibrate, undefined);
  await sw.push(composePush('missed_call', { callId: 'c-1', conversationId: 'conv-1', mode: 'voice', from: 'Ama Mensah', role: 'worker' }));
  assert.equal(sw.shown[1].options.tag, 'call-c-1', 'It takes the place of the ringing notification');
  assert.equal(sw.shown[1].options.renotify, false, '...quietly');
});

test('Service worker: with Siesie on screen, notifications are quiet (the app rings itself)', async () => {
  const sw = serviceWorker([{ visibilityState: 'visible', postMessage() {}, focus: async () => {} }]);
  await sw.push(ringing());
  assert.equal(sw.shown[0].options.silent, true);
  assert.equal(sw.shown[0].options.vibrate, undefined, 'A silent notification may not vibrate');
  await sw.push(composePush('new_request', { jobId: 'SS-1', title: 'Retile', area: 'Osu', customer: 'Ama' }));
  assert.equal(sw.shown[1].title, 'New job request');
  assert.equal(sw.shown[1].options.renotify, true);
});

test('Service worker: unreadable or hostile messages still show a plain notification that stays on Siesie', async () => {
  const sw = serviceWorker();
  await sw.push(() => { throw new SyntaxError('not JSON'); });
  assert.deepEqual([sw.shown[0].title, sw.shown[0].options.body, sw.shown[0].options.data.url, sw.shown[0].options.tag], ['Siesie', '', '/', undefined]);
  assert.equal(sw.shown[0].options.renotify, undefined, 'No renotify without a tag (browsers refuse it)');
  await sw.push({ kind: 'test', title: 'Hi', body: 'There', url: 'https://evil.example/steal' });
  assert.equal(sw.shown[1].options.data.url, '/');
  await sw.fire('push', { data: null });
  assert.equal(sw.shown[2].title, 'Siesie');
});

test('Service worker: tapping opens the page in the Siesie already open, or opens Siesie', async () => {
  const messages = [];
  let focused = 0;
  const open = serviceWorker([{ visibilityState: 'hidden', postMessage: (m) => messages.push(m), focus: async () => { focused++; } }]);
  let closed = 0;
  await open.fire('notificationclick', { notification: { data: { url: '/work/jobs/SS-1' }, close: () => { closed++; } } });
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [{ type: 'siesie:open', url: '/work/jobs/SS-1' }], 'Made in the sandbox, so compared as JSON');
  assert.equal(focused, 1);
  assert.equal(closed, 1);
  assert.deepEqual(open.opened, []);
  const closedApp = serviceWorker([]);
  await closedApp.fire('notificationclick', { notification: { data: { url: '/work/messages/conv-1' }, close() {} } });
  assert.deepEqual(closedApp.opened, ['/work/messages/conv-1']);
  await closedApp.fire('notificationclick', { notification: { data: { url: '//evil.example/x' }, close() {} } });
  assert.equal(closedApp.opened[1], '/', 'Only pages on Siesie open');
});

// Phone calls from Siesie (supabase/functions/_shared/voice.ts): Arkesel phones the worker and plays a recording.
const { ARKESEL_VOICE_URL, VOICE_RECORDINGS, VoiceError, callViaArkesel, loadRecording, sendQueuedVoiceCalls } = await import('../supabase/functions/_shared/voice.ts');
const mp3 = () => new Uint8Array(5_000).fill(7);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('Phone calls: Arkesel is asked to phone one number once, with the recording uploaded', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, init }); return reply(200, { status: 'success', message: 'Voice SMS request sent successfully!', data: { campaign_id: 'C5f17ced633b3b', recipients: ['233241000003'] } }); };
  const recording = new Blob([mp3()], { type: 'audio/mpeg' });
  assert.equal(await callViaArkesel(f, ' key-123 ', '233241000003', recording, 'missed-call.mp3'), 'C5f17ced633b3b');
  const [{ url, init }] = seen;
  assert.equal(url, ARKESEL_VOICE_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['api-key'], 'key-123');
  assert.ok(init.body instanceof FormData);
  assert.deepEqual(init.body.getAll('recipients[]'), ['233241000003']);
  assert.equal(init.body.get('retry'), 'false', 'One ring: Arkesel does not ring again after no answer');
  const file = init.body.get('voice_file');
  assert.equal(file.name, 'missed-call.mp3');
  assert.equal(file.size, 5_000);
  assert.equal(await callViaArkesel(async () => reply(200, { status: 'success', campaign_id: 'C1' }), 'k', '233241000003', recording, 'a.mp3'), 'C1', 'The campaign id is read from either place Arkesel puts it');
});

test('Phone calls: what each Arkesel answer means, and which are worth trying again', async () => {
  const recording = new Blob([mp3()], { type: 'audio/mpeg' });
  const outcome = async (f) => { try { await callViaArkesel(f, 'k', '233241000003', recording, 'a.mp3'); return 'ok'; } catch (e) { assert.ok(e instanceof VoiceError); return [e.message, e.retry]; } };
  assert.deepEqual(await outcome(async () => reply(402, { status: 'error', message: 'Insufficient balance or invalid coverage!' })), ['Arkesel 402: Insufficient balance or invalid coverage!', false]);
  assert.deepEqual(await outcome(async () => reply(401, { status: 'error', message: 'Authentication failed' })), ['Arkesel 401: Authentication failed', false]);
  assert.deepEqual(await outcome(async () => reply(422, { status: 'error', message: 'The recipients field is required.' })), ['Arkesel 422: The recipients field is required.', false]);
  assert.deepEqual(await outcome(async () => reply(200, { status: 'error', message: 'Inactive SMS Gateway!' })), ['Arkesel 200: Inactive SMS Gateway!', false]);
  assert.deepEqual(await outcome(async () => reply(500, { status: 'error', message: 'SMS request failed!' })), ['Arkesel 500: SMS request failed!', true]);
  assert.deepEqual(await outcome(async () => reply(429, {})), ['Arkesel 429: no confirmation', true]);
  const [unreachable, retry] = await outcome(async () => { throw new TypeError('fetch failed'); });
  assert.match(unreachable, /^Arkesel could not be reached/);
  assert.equal(retry, true);
});

test('Phone calls: a recording comes from the site once, and the home page is never taken for one', async () => {
  let fetches = 0;
  const audio = async () => { fetches++; return new Response(mp3(), { headers: { 'Content-Type': 'audio/mpeg' } }); };
  const first = await loadRecording(audio, 'https://cache.example', '/voice/new-request.mp3');
  assert.equal(first.type, 'audio/mpeg');
  assert.equal(first.size, 5_000);
  await loadRecording(audio, 'https://cache.example', '/voice/new-request.mp3');
  assert.equal(fetches, 1, 'Kept while the function runs');
  const page = async () => new Response('<!doctype html><title>Siesie</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  await assert.rejects(loadRecording(page, 'https://spa.example', '/voice/missed-call.mp3'), (e) => e instanceof VoiceError && e.retry && /missing from the site \(200, text\/html\)/.test(e.message));
  await assert.rejects(loadRecording(async () => new Response(new Uint8Array(10), { headers: { 'Content-Type': 'audio/mpeg' } }), 'https://tiny.example', '/voice/test-call.mp3'), /can't be right/);
  await assert.rejects(loadRecording(async () => { throw new TypeError('offline'); }, 'https://down.example', '/voice/test-call.mp3'), /could not be fetched/);
  assert.equal((await loadRecording(audio, 'https://down.example', '/voice/test-call.mp3')).size, 5_000, 'A failed fetch is not kept: the next run fetches again');
});

test('Phone calls: the queue is worked through, each call reported back, and no phone number is logged', async () => {
  const calls = [];
  const done = [];
  const logs = [];
  const f = async (url, init) => {
    if (String(url).startsWith('https://siesie.example/voice/')) return new Response(mp3(), { headers: { 'Content-Type': 'audio/mpeg' } });
    calls.push({ to: init.body.get('recipients[]'), file: init.body.get('voice_file').name });
    return calls.length === 1 ? reply(200, { status: 'success', data: { campaign_id: 'C-ok' } }) : reply(402, { status: 'error', message: 'Insufficient balance or invalid coverage!' });
  };
  const rpc = async (action, input) => {
    if (action === 'voice_take') {
      assert.deepEqual(input, { limit: 10 });
      return [
        { id: 1, kind: 'missed_call', phone: '233241000003' },
        { id: 2, kind: 'new_request', phone: null },
        { id: 3, kind: 'ring_everyone', phone: '233241000003' },
        { id: 4, kind: 'new_request', phone: '0241000004' },
      ];
    }
    done.push(input);
    return { ok: true };
  };
  const summary = await sendQueuedVoiceCalls({ rpc, fetch: f, arkeselKey: 'k', site: 'https://siesie.example', log: (m) => logs.push(m) });
  assert.deepEqual(summary, { called: 1, failed: 3, retry: 0 });
  assert.deepEqual(calls, [{ to: '233241000003', file: 'missed-call.mp3' }, { to: '233241000004', file: 'new-request.mp3' }]);
  assert.deepEqual(done, [{ items: [
    { id: 1, ok: true, campaignId: 'C-ok' },
    { id: 2, error: 'The worker has no Ghana phone number.' },
    { id: 3, error: 'No recording for ring_everyone.' },
    { id: 4, error: 'Arkesel 402: Insufficient balance or invalid coverage!', retry: false },
  ] }]);
  assert.ok(logs.length === 1 && !/\d{9}/.test(logs.join(' ')), 'Logs name the call, never the number');
  let asked = false;
  assert.deepEqual(await sendQueuedVoiceCalls({ rpc: async () => { asked = true; return []; }, fetch: f, site: 'https://siesie.example' }), { called: 0, failed: 0, retry: 0, off: true });
  assert.equal(asked, false, 'Without an Arkesel key nothing is taken from the queue');
});

test('Phone calls: every message has a recording in public/voice, and each is a short MP3', async () => {
  for (const [kind, path] of Object.entries(VOICE_RECORDINGS)) {
    const bytes = await readFile(new URL('../public' + path, import.meta.url));
    assert.ok(bytes.length > 10_000 && bytes.length < 500_000, `${kind}: ${bytes.length} bytes`);
    const id3 = bytes.subarray(0, 3).toString('latin1') === 'ID3';
    const frame = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
    assert.ok(id3 || frame, `${kind} is an MP3`);
  }
});
