// Reads and tightens Supabase Auth's security settings for the live project, through the
// Management API. Nothing changes without --apply.
//
//   npm run supabase:auth            shows the current settings and what would change
//   npm run supabase:auth -- --apply makes the changes
//
// Needs SUPABASE_ACCESS_TOKEN in .env (Supabase dashboard → Account → Access tokens). The
// project comes from VITE_SUPABASE_URL. Secrets in the settings are never printed.
const apply = process.argv.includes('--apply');
const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = (process.env.VITE_SUPABASE_URL ?? '').match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (!token || !ref) {
  console.error('Add SUPABASE_ACCESS_TOKEN (and VITE_SUPABASE_URL) to .env first. Create a token at Supabase dashboard → Account → Access tokens.');
  process.exit(1);
}
const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

/** The settings that matter for sign-in security, and what Siesie wants them to be. */
const WANT = {
  // The same rules as the sign-up form (src/lib/authSecurity.ts): 10+ characters, lower and upper case, a digit.
  password_min_length: 10,
  password_required_characters: 'abcdefghijklmnopqrstuvwxyz:ABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789',
  // New accounts confirm their email: sign-up then answers the same whether or not an address is registered.
  mailer_autoconfirm: false,
  // Changing an email address needs a confirmation from both the old and the new address.
  mailer_secure_email_change_enabled: true,
  // A refresh token works once (with a short grace for flaky networks); a stolen, reused one ends the session.
  refresh_token_rotation_enabled: true,
  security_refresh_token_reuse_interval: 10,
  ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        external_google_enabled: true,
        external_google_client_id: process.env.GOOGLE_CLIENT_ID.trim(),
        external_google_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
      }
    : {}),
};
/** Shown for reference; per-address limits stay at Supabase's defaults (mobile networks share addresses). */
const SHOW = ['jwt_exp', 'rate_limit_email_sent', 'rate_limit_verify', 'rate_limit_token_refresh', 'rate_limit_otp', 'security_captcha_enabled', 'security_captcha_provider', 'password_hibp_enabled', 'sessions_timebox', 'sessions_inactivity_timeout'];

const response = await fetch(url, { headers });
if (!response.ok) { console.error(`Couldn't read the settings: ${response.status} ${await response.text()}`); process.exit(1); }
const current = await response.json();
const changes = Object.fromEntries(Object.entries(WANT).filter(([k, v]) => k in current && current[k] !== v));
console.log('Sign-in security settings for', ref);
for (const k of Object.keys(WANT)) console.log(`  ${k}: ${JSON.stringify(current[k])}${k in changes ? `  →  ${JSON.stringify(changes[k])}` : k in current ? '  (ok)' : '  (not offered on this project)'}`);
for (const k of SHOW) if (k in current) console.log(`  ${k}: ${JSON.stringify(current[k])}`);
if (!Object.keys(changes).length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log('\nDry run. Run again with --apply to make these changes.'); process.exit(0); }
const patch = await fetch(url, { method: 'PATCH', headers, body: JSON.stringify(changes) });
if (!patch.ok) { console.error(`The change was refused: ${patch.status} ${await patch.text()}`); process.exit(1); }
const after = await patch.json();
console.log('\nApplied:');
for (const k of Object.keys(changes)) console.log(`  ${k}: ${JSON.stringify(after[k])}`);
