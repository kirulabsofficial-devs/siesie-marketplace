// Writes Siesie's sign-up and password-reset emails to supabase/templates/ for
// Supabase → Authentication → Emails → Templates. Paste each file into the template's
// message body (source view) and use the subject printed here.
//   node scripts/build-auth-emails.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { authEmails } from '../supabase/functions/_shared/mail/auth.ts';
import { siesieBrand } from '../supabase/functions/_shared/mail/outbox.ts';

const out = new URL('../supabase/templates/', import.meta.url);
await mkdir(out, { recursive: true });
for (const t of authEmails(siesieBrand('https://siesie.app'))) {
  await writeFile(new URL(`${t.id}.html`, out), `${t.html}\n`);
  console.log(`supabase/templates/${t.id}.html  →  "${t.supabase}"  (subject: ${t.subject})`);
}
