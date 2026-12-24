// Sign-in and sign-up protections in the browser: password rules, clean inputs, generic
// messages that reveal nothing about which accounts exist, and the wait after failed logins.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const {
  authMessage, cleanName, clearLoginFailures, isEmail, loginWait, normalizeEmail, passwordProblem, recordLoginFailure, waitText,
} = await import('../src/lib/authSecurity.ts');

test('new passwords: long enough, mixed case and a number, not guessable, not the email', () => {
  assert.equal(passwordProblem('Kente-Sunrise-2026', 'ama@example.com'), null);
  assert.equal(passwordProblem('Akwaaba2026x'), null);
  assert.match(passwordProblem('Short1a'), /at least 10/);
  assert.match(passwordProblem('alllowercase123'), /upper and lower case/);
  assert.match(passwordProblem('NoDigitsHereAtAll'), /at least one number/);
  assert.match(passwordProblem('TestPassword123!'), /easy to guess/);
  assert.match(passwordProblem('Qwerty12345678'), /easy to guess/);
  assert.match(passwordProblem('Akosua2026Home', 'akosua@example.com'), /email address/);
  assert.match(passwordProblem('Aa1' + 'x'.repeat(80)), /72 characters/);
});

test('emails and names are cleaned before they are sent', () => {
  assert.equal(normalizeEmail('  Ama.Owusu@Example.COM '), 'ama.owusu@example.com');
  for (const ok of ['ama@example.com', 'kofi.mensah+siesie@mail.co.uk', 'a_b@x-y.gh']) assert.ok(isEmail(ok), ok);
  for (const bad of ['ama', 'ama@', '@example.com', 'ama@example', 'ama@@example.com', 'ama example@x.com', 'ama@-x.com', `${'a'.repeat(250)}@x.com`]) assert.ok(!isEmail(bad), bad);
  assert.equal(cleanName('  <b>Kofi</b>\u0007   Mensah '), 'bKofi/b Mensah');
});

test('failed logins look the same whatever went wrong; sign-ups never reveal an existing account', () => {
  const credentials = Object.assign(new Error('Invalid login credentials'), { status: 400, code: 'invalid_credentials' });
  assert.equal(authMessage(credentials, 'login'), 'Invalid email or password.');
  assert.equal(authMessage(new Error('User not found'), 'login'), 'Invalid email or password.');
  assert.equal(authMessage(Object.assign(new Error('Email not confirmed'), { code: 'email_not_confirmed' }), 'login'), 'Confirm your email address first: open the link we sent you, then log in.');
  assert.equal(authMessage(new Error('User already registered'), 'signup'), "We couldn't create your account. Check your details and try again.");
  assert.equal(authMessage(new Error('Database error saving new user'), 'signup'), "We couldn't create your account. Check your details and try again.");
  assert.match(authMessage(Object.assign(new Error('Password is known to be weak'), { code: 'weak_password' }), 'signup'), /stronger password/);
  for (const mode of ['login', 'signup', 'forgot', 'reset']) {
    assert.equal(authMessage(Object.assign(new Error('Request rate limit reached'), { status: 429 }), mode), 'Too many attempts. Wait a few minutes, then try again.');
    assert.equal(authMessage(new Error('For security purposes, you can only request this after 42 seconds.'), mode), 'Too many attempts. Wait a few minutes, then try again.');
  }
  assert.equal(authMessage(new TypeError('Failed to fetch'), 'login'), "Can't reach Siesie. Check your connection and try again.");
  assert.equal(authMessage(new Error('New password should be different from the old password.'), 'reset'), "Choose a password you haven't used on Siesie before.");
});

test('after three failed logins each further one waits longer, up to five minutes; success clears it', () => {
  clearLoginFailures();
  assert.deepEqual([recordLoginFailure(), recordLoginFailure(), recordLoginFailure()], [0, 0, 0], 'three tries freely');
  assert.equal(recordLoginFailure(), 15_000);
  assert.equal(recordLoginFailure(), 30_000);
  assert.ok(loginWait() > 29_000 && loginWait() <= 30_000);
  for (let i = 0; i < 10; i++) recordLoginFailure();
  assert.equal(recordLoginFailure(), 300_000, 'never more than five minutes');
  clearLoginFailures();
  assert.equal(loginWait(), 0);
  assert.equal(waitText(15_000), '15 seconds');
  assert.equal(waitText(120_000), '2 minutes');
  assert.equal(waitText(60_000), '1 minute');
});

// Siesie's ID check: who can send their ID, whose ID is with the team, and when an admin must video-call
// first. The server holds the same rules (siesie_submit_identity and the review in siesie_action), and a
// worker is only ever shown as verified from the server's own "verified".
test('ID check state: who can send, who is waiting, and who needs a video call', async () => {
  const { canSendIdentity, identityWithTeam, needsVideoCall, ID_CHECK_NOTE } = await import('../src/lib/verification.ts');
  const w = (verification, ghanaCard) => ({ verification, ghanaCard });
  assert.equal(canSendIdentity(w('not_submitted')), true);
  assert.equal(canSendIdentity(w('rejected', { provider: 'siesie', liveness: { method: 'camera' } })), true, 'Sent back: send again');
  assert.equal(canSendIdentity(w('pending', { provider: 'siesie' })), true, 'Signed up, ID not sent yet');
  assert.equal(canSendIdentity(w('pending', { provider: 'persona', personaStatus: 'created' })), true, 'An unfinished Persona check is replaced');
  for (const status of ['completed', 'needs_review', 'approved']) {
    assert.equal(canSendIdentity(w('pending', { provider: 'persona', personaStatus: status })), false, `A finished Persona check (${status}) waits for an admin`);
  }
  assert.equal(canSendIdentity(w('pending', { provider: 'siesie', selfie: 'storage://siesie-private/x' })), false);
  assert.equal(canSendIdentity(w('verified', { provider: 'siesie' })), false);
  assert.equal(identityWithTeam(w('pending', { provider: 'siesie', selfie: 's' })), true);
  assert.equal(identityWithTeam(w('pending', { provider: 'siesie' })), false);
  assert.equal(identityWithTeam(w('verified', { selfie: 's' })), false);
  assert.equal(needsVideoCall(w('pending', { selfie: 's', docKind: 'ghana_card', liveness: { method: 'camera' } })), false);
  assert.equal(needsVideoCall(w('pending', { selfie: 's', docKind: 'ghana_card', liveness: { method: 'video_call' } })), true);
  assert.equal(needsVideoCall(w('pending', { selfie: 's', docKind: 'nia_slip', liveness: { method: 'camera' } })), true);
  assert.equal(needsVideoCall(w('pending', { selfie: 's', frontPhoto: 'f' })), true, 'An older submission without a face check');
  assert.equal(needsVideoCall(w('verified', { docKind: 'nia_slip' })), false, 'No photos, nothing to call about');
  assert.match(ID_CHECK_NOTE, /phone/);
});
