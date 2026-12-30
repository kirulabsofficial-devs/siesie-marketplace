# Connect Siesie to Supabase

The live code supports email/password accounts, customer and worker roles, shared bookings and quotes, private messages, read receipts, notifications, worker verification and private image uploads. The customer and worker inboxes also support bidirectional voice/video calls with incoming-call dialogs across the app, accept/decline, mute, camera toggle and hang-up.

**Changes on 13 November 2026 that need deploying** (details in [LIVE-RELEASE.md](LIVE-RELEASE.md)): call tokens are again signed only by the `call-ice` function, which now requires its two Agora secrets; two new migrations add rate limits, retention and money checks; the payment functions gained a per-person cooldown. Until `call-ice` is redeployed with `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` set, calls from the new frontend will report "Calling is temporarily unavailable".

**Connection status (22 September 2026):** project `hecxnbeeaziwjpixvwtx` and its public key are configured in ignored `.env.local`. All three database migrations are installed remotely; all 15 SQL function bodies match the tested source and all Siesie tables have RLS enabled. Public snapshot access succeeds, while anonymous access to profiles, messages and calls is rejected. The `call-ice` Edge Function is deployed. Site URL, login redirects and `SITE_ORIGINS` are configured for `https://siesie.app`. TURN credentials and custom SMTP still need setup, and the live frontend still needs deployment. Automated integration tests use an isolated local PostgreSQL database and simulated Auth HTTP responses; they are not evidence of live email delivery or Internet call reliability.

## 1. Database and accounts

**The current project is already installed through the SQL editor. Do not rerun the installation.** SQL editor installation does not populate the CLI migration-history table. Before managing this project with `supabase db push`, reconcile its migration history with the three applied migrations using the CLI repair workflow, after checking the remote schema. Make subsequent changes through new forward-only migrations.

For a new, empty Supabase project, link it with the Supabase CLI and apply the migrations in this repository:

```powershell
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

Alternatively, execute each file in `supabase/migrations` in filename order in the project's SQL editor. Apply each migration only once. The migrations create new Siesie tables; they do not import demo users, bookings or messages. Use an empty project or review naming conflicts first.

In Supabase Authentication:

- Enable email/password sign-in and email confirmation. Set a password minimum of 10 characters.
- Set the Site URL to the final HTTPS Vercel URL. Add `https://YOUR_DOMAIN/login**` to allowed redirect URLs; add your exact local development URL only if needed. Both confirmation and password reset return to `/login`.
- Configure a custom SMTP sender before inviting public users. Supabase's default mail service is limited and does not deliver freely to arbitrary users.
- Create real customer and worker accounts through the site's login page. Workers submit their profiles and identity photos before an admin can approve public listing.

An admin must be granted manually by a trusted project owner. After that person signs up, find their UUID in Authentication and run:

```sql
update public.siesie_profiles set role = 'admin'
where id = 'THE_VERIFIED_ADMIN_USER_UUID' and role = 'customer';
```

Account metadata cannot grant admin access. No admin account or password is seeded. Admins can review verification documents and bookings but cannot read private customer–worker chats or call signaling.

## 2. Live frontend on Vercel

Add these public values in Vercel → Project Settings → Environment Variables:

```text
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

A legacy public `anon` key is also accepted. Never use a secret/service-role key, database password, TURN token or payment secret here: Vite variables are included in the browser bundle. Local development uses the same values in ignored `.env.local`.

The root `vercel.json` now selects `npm run build:live` and `live-dist`, with SPA rewrites for direct links. Redeploy after adding the variables and applying the migrations. The build can never switch to demo authentication.

Which project a build talks to is decided in one place, `vite.config.ts`:

- **Production build** (`npm run build:live`, Vercel): uses the two variables. If neither is set it uses the production project's public details and prints a warning, so a deployment does not fail over a missing dashboard setting. Setting only one of the two is an error.
- **Development server** (`npm run dev:live`): starts only when both variables are in `.env.local` (or `.env`). It never falls back to production, so local work cannot reach real accounts unless you point it there on purpose. For day-to-day development, point it at a separate Supabase project.

For Vercel Drop, run `npm run build:live` locally with those values, then upload **live-dist** (also packaged as `Siesie-Live-Vercel.zip`). It contains the static site and routing configuration; your laptop is not the backend. The old `Siesie-Vercel.zip`/`vercel-dist` remain prototypes and do not contain the live integration.

The explicit prototype remains available via `npm run build:vercel`, or CLI deployment with `vercel --local-config vercel.prototype.json`. `npm run dev` still runs the local SQLite demo. Use `npm run dev:live` for Supabase development.

## 3. Voice and video calls

Supabase stores the call itself: invitation, ringing, accept/decline, device ownership, heartbeats and expiry. **Agora RTC** carries the audio and video. Each call is its own Agora channel (the call ID), and each participant joins with their user ID as the Agora account.

Create an Agora project with **App ID + App Certificate** (secured mode), then set these **Supabase Edge Function secrets** in the dashboard:

```text
AGORA_APP_ID=your-agora-app-id
AGORA_APP_CERTIFICATE=your-agora-app-certificate
SITE_ORIGINS=https://YOUR_DOMAIN
```

`SITE_ORIGINS` accepts comma-separated exact origins for approved production/preview deployments. Listing a site with or without `www.` allows both forms (`https://siesie.app` also allows `https://www.siesie.app`); any other address, including each Vercel preview URL you want calls and payments to work on, must be listed. For local testing include `http://localhost:5178` or `http://127.0.0.1:5178` as used. If `SITE_ORIGINS` is empty, every browser request is refused. Agora usage beyond its free monthly minutes is charged by Agora.

**The App Certificate is a signing secret.** Anyone who has it can create a token for any call. It belongs in Edge Function secrets and nowhere else: not in a `VITE_` variable, not in the repository, not in browser code. `call-ice` has no built-in value; without both secrets it answers 503 and calls are unavailable. The App ID is public; `VITE_AGORA_APP_ID` is an optional frontend fallback. `npm run test:consistency` fails if a certificate or App ID is ever written into `src/` or `supabase/functions/` again.

> **Rotate the certificate that was in the code.** On 12 November 2026 the App Certificate was committed to this repository and compiled into the live browser build. Treat it as public, including in the repository's history. In the [Agora Console](https://console.agora.io), open the project's certificate settings and replace it: enable a secondary certificate, make it the primary, then delete the old one. Save the new value as the `AGORA_APP_CERTIFICATE` secret and redeploy `call-ice`. Until this is done, the old certificate still opens calls for anyone who copied it.

Deploy the authenticated token function:

```powershell
supabase functions deploy call-ice
```

Keep JWT verification enabled. The function validates the current user and requires an active call belonging to that user/device before issuing a two-hour Agora token that only opens that call's channel for that user. It limits token grants to three per participant per call. Calls end after one hour. Call invitations time out after 45 seconds. A missing participant heartbeat ends the call after 90 seconds. Starting calls is limited to eight attempts in five minutes per account.

If `call-ice` refuses or fails, the call ends with "Calling is temporarily unavailable" and the browser console names the reason the function gave (origin not allowed, not configured, not signed in). There is no other way to obtain a token. A direct WebRTC connection signalled through Supabase is used only when the function returns ICE servers instead of a token, which the automated browser tests do.

The other person's voice is played by Agora's own player and their picture by the call window. The Agora SDK is downloaded when a call starts, not with the first page. While no call is active, each open page checks for an incoming call every three seconds; during a call it checks every 1.5 seconds.

`npm run test:agora` makes a real voice and video call between two browsers through your Agora project, using `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` from the environment or the ignored `.env`. Run it after changing the secrets or the call code. It simulates Supabase, so it does not check the deployed function, its secrets or `SITE_ORIGINS`; test those with two signed-in devices.

Customers open **Messages**, choose a worker, then tap the phone or camera button. Workers use the same buttons in their customer conversations. Both participants must be signed in with the site open. Incoming calls show a dialog on any page. This version has no background push notifications, closed-browser ringing, call recording or PSTN/telephone dialing. Browsers may pause background tabs; a visible tab is the reliable path. Permission prompts are shown only when initiating or accepting a call. Decline, hang-up, logout and page exit release camera/microphone tracks. A reload does not resume an answered call on a different device.

**On the call screen** the other person is named with their role ("Tiler · Siesie Worker" or "Customer"), a *Ghana Card verified* badge for verified workers, and the booking the call is about ("In-app Siesie call · Linked to booking #SS-…"). A dropped connection shows an amber *Reconnecting…* banner. After a call, the summary offers *Call again* and *Message*; if a call could not start (no microphone permission, no network) it offers *Message instead*, *Try again* and, where Siesie already shares the number (a paid booking), *Call their phone*. Customers and workers can also call from the booking page (*Call [name] in the app*).

## 4. Payments with Paystack

Customers pay the agreed quote on Paystack's own checkout page, by mobile money or card. The booking shows as paid only after the server checks the charge with Paystack. When the customer confirms the work, or the inspection window closes with no dispute, the worker is owed the quote less the commission. The commission is set in Admin → Commission and rules (5% by default) and fixed on each quote when the worker sends it. Databases set up before 19 December 2026 started at 10%: run `supabase/migrations/202612190002_commission_five_percent.sql`, or enter 5 on that page.

How the worker gets paid depends on the payout mode:

- **Manual (the default).** For a Paystack **Starter** account, which is what an unregistered business gets. Paystack can't send transfers from a Starter account. It settles every payment to Siesie's own bank or MoMo account the next day. Admins get a notification for each payout due. In **Admin → Payouts**, each one shows the worker's full MoMo or bank details. Send the money yourself, then record the transaction ID from the confirmation message. The worker is notified and sees that ID in their earnings. Each transaction ID can be recorded only once.
- **Paystack.** For a **Registered** business. The money is held in Siesie's Paystack balance, and the worker is sent their share automatically by Paystack Transfer. The commission stays in the balance.

Siesie pays Paystack's fees out of its commission: customers pay exactly the quote and workers get exactly the quote less commission. At the time of writing Paystack charges 1.95% per local payment, GHS 1 per mobile money transfer and GHS 8 per bank transfer, so a 5% commission leaves Siesie about 3% before any Partner Manager share. A bank transfer costs more than that on small jobs: below about GH₵ 260, Siesie pays more in fees than it earns. Check Paystack's current Ghana pricing.

- A payment that arrives for a booking that can no longer take it (withdrawn, already paid, wrong amount) is refunded in full automatically.
- An admin's dispute decision refunds the customer's share through Paystack. The worker's share, less commission, is sent automatically (Paystack mode) or added to Admin → Payouts (manual mode).
- Paystack mode only: a failed or reversed transfer alerts admins and waits in Admin → Payouts for a retry once the cause is fixed. Each retry uses a new transfer reference. A transfer that got no answer from Paystack is checked with Paystack before anything is sent again, so a timeout cannot pay a worker twice.

### Paystack account

- **Starter (unregistered) accounts** can collect payments and refund them. They cannot send transfers or keep a balance, and they have a lifetime collection limit (GHS 30,000 when this was written; check the Compliance page). Use manual mode. Because the money reaches your own account the next day, keep enough there to cover refunds and the payouts you owe. Paystack takes refunds out of later settlements.
- **Registered businesses** can keep a balance and send transfers. Use Paystack mode. In Settings → Preferences, set the payout schedule to **Settled to Balance**, or Paystack settles everything to your bank and you must top up the balance before workers can be paid. Turn off **OTP for transfers**, or Paystack holds every payout waiting for a code (Siesie marks those payouts failed with an explanation). Paystack's Ghana terms have required a transfer from the balance at least every 90 days; confirm the current rule with Paystack.
- Start with **test mode** keys. Only the secret key is used. The public key (`pk_…`) is not needed because checkout happens on Paystack's page.

### Setup

1. In the SQL editor, run `supabase/migrations/202610170001_paystack.sql`, then `supabase/migrations/202611060001_manual_payouts.sql`, each once. On the existing project run only these files, not `install.sql`. The second one starts the project in manual mode.
2. In Edge Function secrets, add `PAYSTACK_SECRET_KEY` with your `sk_test_…` key. `SITE_ORIGINS` is already set for calls and is reused. Never put the secret key in a `VITE_` variable, a chat or the repository.
3. Deploy the functions:

```powershell
supabase functions deploy paystack-checkout
supabase functions deploy paystack-webhook --no-verify-jwt
supabase functions deploy paystack-payouts --no-verify-jwt
```

4. In Paystack → Settings → API Keys & Webhooks, set the webhook URL to `https://hecxnbeeaziwjpixvwtx.supabase.co/functions/v1/paystack-webhook`.
5. Run `supabase/cron.sql` in the SQL editor. It schedules the payout run every 10 minutes and shows a generated secret. Save that value as the Edge Function secret `SIESIE_CRON_SECRET`. This is needed in both modes, because the same run confirms jobs whose inspection window has closed and alerts admins about payouts due.
6. Test end to end with Paystack's test cards and test mobile money numbers: pay, confirm the work, then record a test payout in Admin → Payouts (manual mode) or check the transfer in Paystack's test dashboard (Paystack mode).
7. To go live, replace `PAYSTACK_SECRET_KEY` with the `sk_live_…` key and set the same webhook URL under the live keys. The frontend does not change.

### Switching to automatic payouts

Once the business is registered and Paystack has upgraded the account, set up the balance and transfer options above, then run in the SQL editor:

```sql
update public.siesie_settings set payout_mode = 'paystack' where id;
```

Payouts already waiting in Admin → Payouts are then sent by the next payout run. To go back, set `payout_mode = 'manual'`. Payouts already being sent are still checked with Paystack.

## 5. Admin notifications and alerts

Everyone gets notifications inside the site, under the bell in the top bar. While the site is open, it checks for new ones every 20 seconds and whenever the tab regains focus. Admins are notified when:

- a payout is due (manual mode) or a Paystack transfer fails;
- a customer opens a dispute;
- a worker sends their ID for verification;
- a refund needs attention.

Each admin notification opens the page where the admin deals with it.

Admins can also get these by **email** and **SMS**, so nobody has to keep the site open. The payout run checks every 10 minutes, and also right after a customer confirms a job. It sends each admin one email and/or one text summarising notifications from the last day that they haven't been alerted about. If neither channel delivers an alert, the next run tries again. An alert that got through by either channel is not repeated. Emails go to the admin's login address, and texts go to the phone number on their profile (Ghana numbers only).

Each channel is off until its secret is set. Add these under Edge Functions → Secrets:

| Secret | Value |
| --- | --- |
| `RESEND_API_KEY` | API key from [Resend](https://resend.com) → API Keys (sending access is enough). |
| `ALERT_EMAIL_FROM` | Optional. Defaults to `Siesie <alerts@siesie.app>`. The domain must be verified in Resend → Domains (add the DNS records it shows wherever siesie.app's DNS is managed). |
| `ARKESEL_API_KEY` | API key from [Arkesel](https://arkesel.com) → SMS API. |
| `ARKESEL_SENDER_ID` | Optional. Defaults to `Siesie`. It must be a sender ID Arkesel has approved for your account. |

Alert texts are kept to one 160-character SMS, so each alert costs one SMS credit per admin. No redeploy is needed after adding the secrets. The next payout run uses them, and the run's response in `net._http_response` includes an `alerts` count.

## 6. Emails to customers and workers

Siesie emails people at the key moments of a booking, from `Siesie <hello@siesie.app>` through Resend (the same `RESEND_API_KEY` as admin alerts). Replies go to the support address.

| Who | Email |
| --- | --- |
| Worker | New job request, request withdrawn, paid (you can start), problem reported, dispute decision, payout receipt, verification approved or needs a fix |
| Customer | Price received, worker can't take it, payment receipt, check the work, dispute decision, refund receipt, refund of a payment the booking couldn't take |

Database triggers add each email to `public.siesie_emails` in the same transaction as the booking change, with a snapshot of the details at that moment. The `siesie-mail` Edge Function renders and sends them, straight away through a pg_net trigger and every 5 minutes through pg_cron. Each email is sent at most once (Resend's idempotency key is the email's id). Failures are retried up to 6 times over 3 days.

Setup, after section 4's `cron.sql`:

1. Run `supabase/migrations/202611070002_emails.sql` once.
2. `supabase functions deploy siesie-mail --no-verify-jwt`
3. Run `supabase/mail.sql` in the SQL editor.

Optional secrets: `MAIL_FROM` (default `Siesie <hello@siesie.app>`) and `MAIL_REPLY_TO` (default the support email in `src/config.ts`). To see what was sent: `select kind, status, attempts, last_error, created_at from public.siesie_emails order by created_at desc limit 20;`

**Design.** Every email is a card with a kente strip down its left edge, woven from the logo's warp and weft blocks. Receipts sit on a printed slip with a stamp. The layout is in `supabase/functions/_shared/mail/layout.ts` and the wording in `templates.ts`. `npm run email:preview` renders every email with sample data to `test-results/email-previews/` (open `index.html`). The images live in `public/email/` (`npm run email:assets` rebuilds them) and are loaded from `https://siesie.app/email/`.

### Sign-up and password-reset emails

Supabase's built-in mailer only allows a few emails an hour, so send Auth emails through Resend too:

1. In Resend, create another API key with **Sending access** for siesie.app, named something like `supabase-auth`.
2. In Supabase → Authentication → Emails → **SMTP Settings**, enable custom SMTP:
   - Sender email `no-reply@siesie.app`, sender name `Siesie`
   - Host `smtp.resend.com`, port `465`, username `resend`, password: that API key
3. Under **Templates**, open **Confirm signup**. Set the subject to `Confirm your email for Siesie` and replace the message body with the whole of `supabase/templates/confirm-signup.html`. Do the same for **Reset password**, with the subject `Reset your Siesie password` and `supabase/templates/reset-password.html`.
4. Under Authentication → **Rate Limits**, raise the email limit to suit your sign-ups (custom SMTP starts at 30 an hour).
5. Under Authentication → **URL Configuration**, make sure the Site URL and redirect URLs include the domain people use, for example `https://siesie.app/login**` and `https://www.siesie.app/login**`.

`npm run email:auth` regenerates the two template files after a design change.

## 7. Limits, housekeeping and money checks

Added on 13 November 2026. In the SQL editor run `supabase/migrations/202611130001_hardening.sql`, then `supabase/migrations/202611130002_money_checks.sql`, each once, after every earlier migration. Then redeploy `paystack-checkout`, `paystack-payouts` (`--no-verify-jwt`), `siesie-mail` (`--no-verify-jwt`) and `call-ice`, which share the updated code.

**Limits per account**

| What | Limit | Message shown |
| --- | --- | --- |
| Booking requests waiting for a worker's answer | 10 at once | "You have 10 requests waiting for a reply…" |
| Booking requests sent | 30 an hour | "That is a lot of booking requests in a short time…" |
| New messages | 30 a minute (retries of a sent message don't count) | "You are sending messages very quickly…" |
| New conversations started by a customer | 30 an hour | "You have started a lot of conversations…" |
| Payout queue nudges (`paystack-payouts`, action `process`) | 1 every 10 seconds | none; the scheduled run covers it |
| Payment re-checks (`paystack-checkout`, `verify`) | 1 every 2 seconds | none; answered "not paid yet" |

The last two use `public.siesie_throttle`, which only the service role can call. If that function is missing the Edge Functions carry on without the cooldown, so the functions can be deployed before or after the migration.

**Money checks.** The second migration makes the database itself refuse a booking whose amounts don't add up: a payment that differs from the quote, a payout whose commission and net don't sum to the amount released or that exceeds what was paid, a refund larger than the payment, or work started without a recorded payment. One Paystack payment can belong to one booking, and one manual transaction ID can settle one payout even if two admins record at the same moment. If an existing row breaks a rule the migration is refused and nothing in it is applied; look at that row before trying again. The first migration does not depend on the second.

**Housekeeping.** `public.siesie_maintenance()` finishes calls nobody came back to and removes finished calls' connection details, call records older than 90 days, notices read more than 90 days ago (any notice after a year), and the delivery log of emails sent over 180 days ago. Bookings, payments, payouts, refunds, messages and accounts are never touched. Nothing runs it until you schedule it: check the periods against your privacy notice, then run `supabase/maintenance.sql` once. The periods can be changed there.

**Friendlier errors.** Only messages written by Siesie's own SQL functions are shown to people. Anything else from the database (a date that would not parse, a broken rule, a timeout) is logged by the Edge Functions and replaced with a plain sentence. The rule is in `supabase/functions/_shared/errors.ts` and is shared with the browser.

**Lighter polling.** An open inbox still checks for messages every two seconds. Other pages check every six seconds for the unread badge, and the contact list is fetched only when an inbox opens. Reading a conversation no longer locks its row. The snapshot returns a person's 100 most recent notices. This reduces load; it does not replace push delivery, which would need Supabase Realtime.

## 8. Google Maps for the nearby-workers map

The Map page (`/map`) draws on Google Maps when a key is available, and on Siesie's own built-in map otherwise. Everything on the page works on either; Google adds real streets, satellite view, a full-screen map and "Search this area".

**The key.** Keep it in Edge Function secrets under a name containing `MAP` (`GOOGLE_MAPS_API_KEY` is the convention). The `maps-config` function hands it to the site, because the browser needs it to draw the map. That makes a Maps browser key public by design: what protects it is its restrictions in [Google Cloud](https://console.cloud.google.com/google/maps-apis/credentials), so set both:

- **Application restriction → Websites:** `https://siesie.app/*` and `https://www.siesie.app/*` (plus `http://localhost:5178/*` if you test locally).
- **API restriction:** Maps JavaScript API only.

The Google Cloud project also needs the **Maps JavaScript API enabled** and **billing turned on**; without either, Google refuses the key.

**Deploy.**

```powershell
supabase functions deploy maps-config --no-verify-jwt
```

It needs no login (visitors can open the map before they have an account) and only answers the addresses in `SITE_ORIGINS`. It can only ever return a secret whose name mentions `MAP` and whose value looks like a Google API key, so no other secret can leave through it. The browser keeps the answer for the session.

**If something is wrong** the page quietly shows the built-in map and the browser console says why: no key found, Google unreachable, or Google refused the key (wrong website restriction, API not enabled, no billing). Check with `curl -H "Origin: https://siesie.app" https://YOUR_PROJECT_REF.supabase.co/functions/v1/maps-config`: 200 with a key means the function is fine and any remaining problem is on the Google side.

**Local use.** The test builds have no backend to ask, so they use the built-in map. To see Google Maps there, set `VITE_GOOGLE_MAPS_API_KEY` in `.env.local`. `npm run test:map` drives the Google map in a browser (markers, zoom, satellite, full screen, "Search this area"); with no key it uses Google's watermarked keyless preview, which ignores the custom map colours.

**Cost.** Each visit to the Map page that loads Google counts as one map load against the Google Maps Platform quota. Other pages never load it.

## 9. Siesie Assistant (customer check-ins and support)

Siesie Assistant is Siesie's own thread, pinned at the top of every customer's Messages and marked **Siesie Verified**. Workers never see it, and never see what customers tell it.

**When it speaks.** When a worker marks a job done, the payment is still held: the assistant checks in then, so a problem is caught before any money moves. One conversation runs at a time; the next booking waits its turn. It asks for 1–5 stars, then one-tap questions that adapt to the answers:

- 4–5 stars: on time and tidy? (Yes, spotless / Mostly / Needs improvement), was the price clear? (Yes, transparent / Slightly unclear / Issue with price), would you book the worker again? (Definitely / Maybe / No, match me with someone else), then optional tags and a note.
- 1–3 stars: it says straight away that the payment is still held, then asks what went wrong, what happened, and whether they'd rebook.

**The last message acts on the money.** While the payment is held it offers **Release payment & post review** or, if anything was wrong, **Hold payment & open a review** (the booking's existing dispute, filled in from the answers), **Release payment anyway** and **Message Siesie support** (WhatsApp). Both buttons call the same `confirm` and `dispute` actions as the booking page, and show what happened instead once the money has moved, wherever it was moved from. Once the money has gone, a problem that is still not put right opens a **support case** (`SC-…`) for the admin team instead.

**Reviews.** The stars become the booking's public review when the payment is released (by the customer, from the thread or the booking page, or when the inspection window closes), or straight away if it already was. One rating per booking, however it is given. Everything else the customer answers or writes stays private to Siesie.

**Outside a check-in** the customer can tap *Book [worker] again*, *Find another [service] worker*, *Check my escrow status* (every payment, in plain words) or *Report an issue* (choose a booking; the thread asks what went wrong), or just type. Replies are templates built from the customer's own bookings; nothing is invented.

**Claude.** The `siesie-assistant` Edge Function uses Claude Haiku (`claude-haiku-5-5`) for two small jobs: reading what a customer writes (is a problem still unresolved? how urgent?) and working out what a typed message is asking for. It never decides money, never writes payment details and never promises outcomes. Without a key, or when Claude is unavailable, keyword rules make the same decisions, so the assistant always works.

```powershell
# Optional: lets Claude read written answers. Set from .env through a temporary file, never pasted into chat.
supabase secrets set --env-file <temporary file containing ANTHROPIC_API_KEY=...>
supabase functions deploy siesie-assistant
```

`ANTHROPIC_API_KEY` belongs in Edge Function secrets only: never in a `VITE_` variable, the repository or browser code.

**Admins** get **Customer insights** (`/admin/insights`): check-in rating, repeat booking rate, rebook intent (Definitely vs No), how tidy and how clear the price was, the tags customers pick, **low ratings to follow up** (held payments first, with the hours left before they release, a call button and a link to the booking or its review), support cases to resolve (the customer is told the resolution), how each worker is doing, and which customers have gone quiet. Every figure comes from recorded bookings and answers.

**Data.** `202611160001_feedback_assistant` adds `siesie_feedback` (one row per booking: rating, structured answers, status), `siesie_assistant_messages` and `siesie_support_cases`, all behind RLS with no direct browser access. Customers read their thread through `siesie_assistant('thread')`; only the Edge Function (service role) can write to it, through `siesie_assistant_service`, and each request carries a retry key so a resend after a dropped connection is saved once.

## 10. Coming back to Siesie: Trusted Workers, Home To-Do, reminders and tiers

The reasons to come back cost nothing: no discounts, points or money.

- **My Trusted Workers.** The heart on a worker (search results, profiles, the Book again cards) saves them to the customer's account, on every device. Workers a customer has finished a booking with are included automatically. Explore shows them as a **Book again** strip, and the Account page lists them.
- **Book again in two taps.** *Book again* opens the request form filled in from the last booking with that worker (service, title, details, area, address and map pin); only the date is new.
- **Home To-Do.** On the Account page customers note small jobs ("Fix the guest bathroom tap"); Siesie guesses the service from the words, and each item has *Find a worker*.
- **Home Care Schedule.** After a happy check-in for cleaning, AC servicing, gardening, pest control or laundry, Siesie Assistant asks "Want a reminder to book this again?" (in 2 weeks, a month or 3 months). Customers can also add, change or stop reminders on the Account page. When one falls due it arrives in the customer's Siesie thread, with a notice and a *Book [worker] again* button, the next time they open Siesie. Nothing is sent by text, email or call.
- **One next-job suggestion.** After a finished job that is often followed by another (tiling or painting, then a deep clean; plumbing, then a maintenance check; moving, then furniture assembly), Bookings shows one quiet card. It disappears once dismissed or once that service is booked.
- **Recognition tiers.** Member, Regular (2 finished bookings) and Trusted (5). The customer sees theirs on the Account page; workers see "Regular customer · 3 finished" on requests and jobs. Workers see only the tier and count, never the customer's other bookings.

**Data.** `202611170001_home_care` adds `siesie_saved_pros`, `siesie_home_todos` and `siesie_care_reminders` (RLS on, no direct browser access), the customer-only `siesie_home` function (save, to-do, reminders, and delivering due reminders), and the reminder question in check-ins. The snapshot gains the customer's own saved workers, to-dos and reminders, and each visible customer's finished-booking count.

## 11. Waitlist mode and live mode

One site, two operating modes, switched by an admin at **Admin → Application availability** without a release.

- **Waitlist mode** (the default for a new database): the public sees the waitlist page at `/` and can join it. Every other address goes to the waitlist. The team signs in from the footer link "Already part of the Siesie team? Sign in." (`/login`). Only admins and accounts given early access can use the app.
- **Live mode**: the marketplace is open to everyone, as before.

**Enforced by the database, not the browser.** The mode is a row in `siesie_platform_config` (RLS on, no write grants). Anyone can read it through `siesie_mode()`. Only `siesie_platform('set_mode')` can change it, and it checks the caller is an admin and writes the change to `siesie_admin_audit`. While in waitlist mode:
- `siesie_snapshot()` gives guests and accounts without early access the mode and nothing else;
- new accounts are refused unless an admin invited the email (the account trigger);
- accounts without early access can't create bookings, conversations, messages or calls (triggers on those tables).

The browser draws nothing until it knows the mode, and treats any error or unexpected answer as waitlist.

**Who can use the app during the waitlist:** admins always; existing accounts an admin gives early access; and new team members an admin invites by email, who then create their account from the team sign-in. An account without access that signs in is signed straight out with "Siesie is currently in private preview. Join the waitlist for early access."

**The waitlist form** saves to `siesie_waitlist` through `siesie_join_waitlist()`, which validates the details, recognises a resent form, says "already on the list" for a repeated email or phone number without saying whose it is, and limits each address to one sign-up every few seconds. Only admins can read the list: totals, customer/provider split, services, places, the latest sign-ups and a CSV download are on the Application availability page.

Each new sign-up is also emailed to support@siesie.app through **FormSubmit** (`https://formsubmit.co/ajax/support@siesie.app`). Nothing secret is sent. The database is the record: if the email can't be sent the sign-up still counts, and if the database can't be reached but the email goes through, it still counts, so a lead is only lost if both fail, and then the person is asked to try again.

> **Activate FormSubmit once.** The first submission makes FormSubmit send an activation email to support@siesie.app. Click its link; until then sign-ups are saved in the database but not emailed. FormSubmit then offers a random alias to use in place of the address, which keeps it out of the page's code.

`/waitlist` shows the waitlist page in either mode, so admins can preview it while Siesie is live.

## 12. Search suggestions and search demand

**Matching happens in the browser.** The snapshot already holds every verified worker, so `src/lib/serviceSearch.ts` reads the words (stems, synonyms and Ghanaian terms for all 20 services, common misspellings, unfinished words completed as they're typed) and ranks workers with no round trip: suggestions keep up with typing on a slow connection. Order for "Best match": how well the worker fits the words (named, leads with the trade, offers it on the side, profile mentions it), then the neighbourhood, then trust from real reviews and finished jobs, then who is free today. No rating is ever invented: a worker without reviews sits at a neutral middle for ordering only. A server-side search (`pg_trgm`, full-text, embeddings) is only worth adding once the snapshot stops carrying every worker.

**Search demand** (`202611190001_search_logs`). Each settled search on Explore, and each worker chosen from the suggestions, adds one anonymous row to `siesie_search_logs` through `siesie_log_search()`: the words in lower case with email addresses and phone or account numbers removed (by the browser and again by the database), the matched service, the neighbourhood and how many workers were shown. No account, IP address or device is kept. The table has RLS on and no grants; anyone may call the function, which drops anything malformed, accepts at most 240 rows a minute in total, and deletes rows older than 180 days. Only admins can read the totals, through `siesie_search_insights(days)`, shown under **Admin → Customer insights → What customers search for**: top searches, searches no worker answered (where to recruit), demand by trade, and neighbourhoods that came up empty.

## 13. Profile photos, and sign-in security

**Profile photos** (`202611200001_profile_photos_signup`). Customers set theirs on Account and workers on Your profile, with the same control (`src/components/ProfilePhoto.tsx`). Only JPEG, PNG or WebP under 5 MB is accepted; the browser re-draws the photo as a small square JPEG, which also drops EXIF data such as location, and both storage buckets enforce the same types and size. The old file is deleted when a photo is replaced or removed.

- A customer's photo lives in the private bucket (`<id>/avatar/`) and is seen only by them, admins, and the workers they have a booking or a conversation with (`siesie_private.can_see_avatar`, used by the snapshot and the storage read policy).
- A worker's photo lives in the public bucket (`<id>/avatar/`), like their portfolio, because their profile is public.
- `siesie_update_profile` accepts a photo only if it is the person's own upload in the right bucket; workers can change only their photo there.
- Chat shows the photos in the conversation list, the thread header and the new-message picker; anyone without one shows initials.

**Photos of past work** (`202612210001_portfolio_photos`). Workers add up to 5 on Your profile (`src/components/PortfolioEditor.tsx`). Each saves as soon as it's chosen and shows on their public profile straight away, newest first; the first is also the cover on their profile and card. Nobody reviews them before they appear.

- The browser re-draws each photo as a JPEG, which drops EXIF data such as location, and the file name is not kept.
- Files live in the public bucket (`<id>/portfolio/`). A trigger on `siesie_workers` holds the limit of 5 however a photo is added. A worker who already had more keeps them, and can add again once under the limit.
- `siesie_remove_portfolio_photo` takes a photo off the caller's own profile, and the storage rules let them delete that file.
- To change the limit, change both the trigger and `MAX_PORTFOLIO_PHOTOS` in `src/lib/validation.ts`.

**Sign-in security.** Signing in, signing up and password resets go from the browser straight to Supabase Auth, so the guards that stop a determined script are Supabase Auth settings, not app code:

| Setting | Value | Where |
| --- | --- | --- |
| Password rules | 10+ characters, lower and upper case, a digit | `npm run supabase:auth -- --apply`, or Authentication → Providers → Email |
| Confirm email | On (sign-up then answers the same whether or not an address is registered) | same |
| Secure email change | On | same |
| Refresh token rotation | On, 10-second reuse window | same |
| Per-address rate limits | Supabase defaults (sign-in and sign-up: 30 per 5 minutes per address). Mobile networks in Ghana put many people behind one address, so tighter limits would lock out real customers. | Authentication → Rate limits |
| CAPTCHA (Cloudflare Turnstile) | Off until a site key and secret exist; then add the site key to the app and the secret in Authentication → Attack protection | not set up yet |
| Leaked-password check | Recommended; needs a paid Supabase plan | Authentication → Attack protection |
| Per-account lockout | Needs the Password Verification hook (Teams plan and above) | not available on the current plan |

`npm run supabase:auth` reads the current values and shows what it would change; `-- --apply` changes them. It needs `SUPABASE_ACCESS_TOKEN` in `.env` (dashboard → Account → Access tokens) and prints no secrets.

In the app (`src/lib/authSecurity.ts`, `src/pages/LiveLogin.tsx`): the same password rules before anything is sent, emails normalised and checked, names stripped of control characters and angle brackets, a failed login always says "Invalid email or password", a failed sign-up never says an address is taken, a wait that grows after three failed logins in a browser (15 seconds, doubling, up to 5 minutes), a hidden honeypot field (filled in only by bots, which then get a normal-looking answer and nothing is sent), and a minimum time to fill the form. These slow people and simple bots; the Supabase settings above stop scripts that skip the page.

The database checks every new account whatever sent it (`siesie_private.new_account`): the name and area are cleaned, a phone number must be a Ghana mobile number, and nobody can sign up as an admin.

**Sessions.** Supabase keeps the session in the browser and sends the access token in an `Authorization` header, never in a cookie, so cross-site request forgery doesn't apply. Access tokens last an hour and refresh tokens rotate. Keeping tokens in HttpOnly cookies would need a server of our own in front of Supabase; the site is static. The response headers (`vercel.json`) forbid framing the site, MIME sniffing and cross-site referrers, and limit camera, microphone and location to Siesie itself; Vercel adds HSTS.

## 14. Partner Managers

Added on 19 December 2026. Local businesses read about it at `/partner` and apply at `/partner/apply`, one question per screen. An admin answers under **Admin → Partner Managers**. Each partner gets a link and a code (`PM-` and six characters) and earns a share of Siesie's commission on jobs done by the workers they bring.

To switch it on, in this order:

1. In the SQL editor run `supabase/migrations/202612190001_partner_managers.sql` once, after every earlier migration.
2. Run `supabase/migrations/202612190003_partner_bonus.sql` once, after `202612190002`. Then run `202612190004_say_worker.sql`: it changes only wording, so that messages and alerts say "worker". Last, run `202612190005_partner_without_certificate.sql`. Until it has run, the form's "No certificate" answer is refused.
3. `supabase functions deploy siesie-mail --no-verify-jwt`, so the approval, decline and payment emails can be sent.
4. Redeploy the site. The pages need the new database functions, so do this last.

How it works:

- **Verifying applicants.** A business certificate (TIN or registration number) is optional. Everyone gets a **Verify on WhatsApp** button once they have applied, and the admin page has a **WhatsApp** button that messages the applicant. Someone without a certificate can't be approved until the admin ticks that they were verified on WhatsApp. The database checks this too, and the admin log records it. A video call showing their Ghana Card and their shop is enough. Don't keep photos of ID cards in WhatsApp.
- **The share.** 20% of Siesie's commission to start with. At a 5% commission that is GH₵ 10 on a GH₵ 1,000 job. Change it under Admin → Partner Managers → Programme settings. The public page shows the new figure at once. Partners who are already approved keep the share they were approved with, unless you edit that partner.
- **The bonus.** A partner also gets GH₵ 20, once for each worker, when that worker has finished GH₵ 1,000 of jobs. Siesie pays it out of its commission: the worker still pays 5% and nothing more. At GH₵ 1,000 Siesie takes GH₵ 50, the share is GH₵ 10, the bonus is GH₵ 20 and GH₵ 20 is left, which about covers Paystack's fees (GH₵ 19.50 to take GH₵ 1,000, plus GH₵ 1 for each MoMo payout). So Siesie roughly breaks even on a worker's first GH₵ 1,000 and earns from the jobs after it. Both amounts are under Programme settings, and 0 switches the bonus off. A bonus higher than what Siesie keeps from that much work is refused, so inventing jobs to collect it can't pay. If you lower the commission later, check the bonus too. The page warns you when it no longer fits.
- **Which workers count.** A worker who signs up with the link, or joins the waitlist with it and later creates an account with the same email address. They count for one partner only. The partner's own account, workers who have already had a job, and workers another worker referred do not count.
- **When a share is earned.** When the worker's payout is marked as sent. If that transfer later fails, the unpaid share is removed again, and so is an unpaid bonus if the worker drops below the amount.
- **Paying partners.** Siesie does not send this money automatically. Once a month, send each partner what is due (share and bonuses together) by mobile money, then choose **Record payment** and enter the transaction ID. A payment can't be recorded twice or for a different amount.
- **Pausing.** New sign-ups and new jobs stop counting. What is already due stays due.
- **Waitlist mode.** The `/partner` page, applications and partner accounts all work. A partner's link leads to the waitlist form and the code is kept with that worker's place.
- **Privacy.** Partners see their workers' names, services, ID-check status and job totals. They never see phone numbers, ID documents, customers or addresses. Applications hold a name, phone number, email address and business registration number, and only admins can read them. The privacy policy should say so.

## 15. Siesie's ID check (in place of Persona)

Built on 24 December 2026 and live on production since then: all the steps below were done that day, including removing Persona and deleting the older photos. After signing up at `/join`, a worker goes to `/verify-id`, which asks one thing per screen:

1. **Which ID.** Ghana Card, passport, driver's license, voter ID, or an NIA slip (checked by the team on a video call). Plus the number. A voter ID or NIA slip also needs the worker to confirm their payout MoMo is in their own name.
2. **A photo of the ID.** Optional for an NIA slip.
3. **A face check on their phone.** About 20 seconds: look straight, then blink, turn left and turn right, in a random order. It runs on the phone with Google's MediaPipe face tracker (`src/lib/faceTracker.ts`; the rules are in `src/lib/liveness.ts`). The engine comes with the build and the model is served from `/models/face_landmarker.task`, so nothing goes to Google. Three photos are sent: the straight look and both head turns. If the camera is blocked, busy or missing, or the check fails twice, the worker can send a selfie and be checked on a WhatsApp video call instead. On a computer with no camera, a QR code opens `/verify-id` on their phone.
4. **Review and consent.** Then **Send to Siesie**, which uploads the photos to `siesie-private/<user id>/verification/` and calls `siesie_submit_identity`. If an upload fails halfway, the app deletes what it already sent.

**What admins see** (Admin → Verifications): the ID photo, the selfie and both head turns side by side, which challenges were done and how long it took. Approve when it is the same person in all of them and the ID looks genuine. With no face check (a video call, an NIA slip, or an older submission), video-call the worker on WhatsApp first: approving then needs a note of at least 10 characters saying when.

**Deleting the photos.** The moment an admin approves or sends a check back, a trigger takes the ID photo, selfie and face-check frames off the worker's record, notes when (`imagesDeletedAt`) and queues the files in `siesie_private.file_deletions`. The `siesie-files` Edge Function deletes them through the Storage API (SQL can't delete storage files), straight away through a pg_net trigger and again every 15 minutes. A file that won't delete is tried again after 5 minutes, up to 8 times. The queue rows stay as a record of when each file went. The ID type and number stay for as long as the account exists, so the same ID can't be used for a second account.

**What the face check proves, and what it doesn't.** A printed photo can't blink, and turning a flat photo doesn't move the nose towards one cheek the way a head does, so it stops the easy tricks. It runs on the worker's phone, though, so someone who changes the app could fake its answers. That is why an admin still compares the photos before anyone is verified. Head-turn directions have so far only been checked with synthetic faces in tests: try it on a real phone before relying on it.

To switch it on, in this order:

1. In the SQL editor run `supabase/migrations/202612240001_siesie_id_check.sql` once, after every earlier migration. It patches `siesie_action` in place and stops with an error if the function differs from the repository.
2. `supabase functions deploy siesie-files --no-verify-jwt`. It uses the `SIESIE_CRON_SECRET` the other functions already have.
3. In the SQL editor run `supabase/files.sql` once.
4. Redeploy the site.
5. `supabase functions delete persona-verification`, and remove the `PERSONA_API_KEY` (or `PERSONA_ID`), `PERSONA_TEMPLATE_ID` and `PERSONA_WEBHOOK_SECRET` secrets. Turn off the webhook in Persona's dashboard, if there is one. The `siesie_persona` SQL function stays for now: nothing calls it, and only the service role can.

Photos from before this change, on workers who were already decided, are not deleted by the migration. To delete them too, run this once (it queues their files the same way). On production it was run on 24 December 2026 and deleted the photos of the one worker affected:

```sql
do $$
declare r record; ref text;
begin
  for r in select p.id, p.documents from public.siesie_worker_private p join public.siesie_workers w on w.id = p.id
           where w.verification in ('verified', 'rejected') and (p.documents ? 'frontPhoto' or p.documents ? 'selfie' or p.documents ? 'livenessFrames') loop
    for ref in select siesie_private.identity_images(r.documents) loop
      perform siesie_private.queue_file_deletion(ref, 'Decided before the Siesie ID check');
    end loop;
    update public.siesie_worker_private set documents = (r.documents - 'frontPhoto' - 'selfie' - 'livenessFrames') || jsonb_build_object('imagesDeletedAt', now()::text) where id = r.id;
  end loop;
end $$;
```

Not covered yet: photos uploaded to `verification/` and never sent (the worker closed the app mid-send and the app's own cleanup didn't run). Nothing deletes those yet.

The face tracker is Apache-2.0 (`@mediapipe/tasks-vision` 1.5.0). The model is Google's `face_landmarker.task`, float16 version 1 (sha256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`), from `storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/`. The privacy policy describes the check and when photos are deleted.

## 16. Push notifications: calls ring, and new requests arrive, with Siesie closed

Built on 24 December 2026 and live on production since then. Before this, a call only rang while the worker had Siesie open, and a new request reached them by email and text only.

**For a worker.** On the Requests page a card asks them to **Turn on notifications**; their profile has the same switch (**Calls and requests on this device**), a **Send a test notification** button and **Turn off**. Each phone or computer is turned on separately, up to 5 per person. Then:

- **A call** shows "Incoming voice call · Ama Mensah is calling you on Siesie. Tap to answer." with the phone's notification sound, and keeps buzzing on Android until it's answered or stops. Tapping it opens the conversation, where the call is already ringing. If the caller hangs up or nobody answers in 45 seconds, it turns into "Missed voice call". A phone that was off and gets it late sees only the missed call.
- **A new request** shows "New job request · Ama in East Legon sent you a request: "Retile the bathroom". Tap to send your quote." and opens the job.
- With Siesie on screen, the notification is silent: the app rings and chimes itself.

What a web notification can't do: play a ringtone on a loop the way WhatsApp does (that needs a native app), or reach an iPhone unless Siesie was added to the Home Screen (iOS 16.4 or later) and turned on from there. The app tells iPhone users this.

**How it works.** The browser subscribes at its push service (Google for Chrome, Edge on Android and most Android browsers; Mozilla; Apple; Microsoft) with Siesie's public VAPID key, and `siesie_push` keeps the address and keys in `siesie_private.push_subscriptions`. Only those four push services are accepted. Triggers queue a notification in `siesie_private.push_queue` when a call starts, a call is missed, or a booking request arrives (nothing is queued for someone with notifications off). The `siesie-push` Edge Function encrypts each one for each device (RFC 8291, so the push service can't read it), signs it with the private key (RFC 8292), and sends it with a time limit: a call is only delivered while it is still ringing. A device its push service says is gone, or that fails 5 times in a row, is forgotten. `public/sw.js` shows what arrives. Logging out takes the device off the account, and logging into another account on the same phone moves it there only when that person turns notifications on. The code has no outside packages (`supabase/functions/_shared/webpush.ts`) and is checked against RFC 8291's worked example.

**Calls now count as missed when the caller hangs up first**, as on a phone. The person called gets the in-app notice, the push, and the existing missed-call email and text. To keep that from becoming a flood, missed-call emails and texts go out at most once every 10 minutes per person.

To switch it on, in this order:

1. In the SQL editor run `supabase/migrations/202612240002_push_notifications.sql` once, after every earlier migration. It patches one line of `siesie_call` in place and stops with an error if the function differs from the repository.
2. Set the Edge Function secrets `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (`mailto:support@siesie.app`). The public key must be the one in `src/lib/push.ts` (or `VITE_PUSH_PUBLIC_KEY`, if set): browsers subscribe with that key, and push services refuse messages signed by any other. To make a new pair, generate a P-256 key and store the public key as 65 bytes base64url and the private key as its 32-byte `d`, base64url. Changing the pair later means everyone turns notifications on again.
3. `supabase functions deploy siesie-push --no-verify-jwt`. It uses the `SIESIE_CRON_SECRET` the other functions already have.
4. In the SQL editor run `supabase/push.sql` once: sends each notification as soon as it is queued, and every minute as a back-up.
5. Redeploy the site.
6. On a phone: log in as a worker, turn notifications on from the profile, tap **Send a test notification**, then close Siesie and have someone call you.

What was sent: `select id, kind, created_at, taken_at, sent, failed from siesie_private.push_queue order by id desc limit 20;` (rows are cleared after 3 days). If nothing arrives, the `siesie-push` logs name the push service and its answer.

## 17. Phone calls from Siesie, for workers with no internet

Built on 24 December 2026. A push notification needs mobile data or Wi-Fi; an ordinary phone call doesn't. So when a worker misses a Siesie call or gets a new job request, Arkesel phones their number and plays a short recorded message:

- **Missed call** (`public/voice/missed-call.mp3`): "Hello, this is Siesie. A customer just tried to call you on Siesie. Please open the Siesie app to call them back…"
- **New request** (`public/voice/new-request.mp3`): "Hello, this is Siesie. You have a new job request on Siesie. Please open the Siesie app to see the request and send your quote…"
- **Test** (`public/voice/test-call.mp3`), when the worker taps **Call me now to test**.

The text, email and push notification still go out too. The rules:

- Workers only, and only with a Ghana number on their profile. Customers are never phoned.
- Never between 9 pm and 6 am. Ghana keeps UTC all year.
- At most one call every 10 minutes for each worker. Tests don't count, and a worker can have 2 test calls an hour.
- On until the worker turns it off on their profile (**Phone calls from Siesie** → **Turn off phone calls**).
- Arkesel rings once, with no second try after no answer. If Arkesel can't take the call, it is tried again on the next run, up to 3 times within 15 minutes, then dropped. A call Arkesel accepted is never made twice.

**The recordings.** Arkesel's voice API plays an uploaded MP3 or WAV; it has no text-to-speech. So the message can't say who called. The current files were generated with Kokoro-82M (`af_heart`, phone-band EQ) pronouncing "Siesie" naturally ("See-eh-see-eh"). To change one, record a short MP3 (under 2 MB; 10 to 20 seconds keeps the cost down), put it in `public/voice/` with the same name and push to `main`. The `siesie-push` function fetches it from the live site and refuses anything that isn't audio.

**Cost.** Arkesel charges GHS 0.15 a minute from the Main Balance, per second and for answered calls only, so a 15-second message costs about GHS 0.04. Voice uses the Main Balance, not SMS credits: if calls fail with `Arkesel 402: Insufficient balance`, top up the Main Balance.

**How it works.** `siesie_private.queue_voice` checks the rules and adds a row to `siesie_private.voice_queue`. The push triggers call it for a worker's missed call and for a new request. `siesie-push` takes the queue (`siesie_push_queue` `voice_take` and `voice_done`), sends the recording to `POST https://sms.arkesel.com/api/v2/sms/voice/send` with the `ARKESEL_API_KEY` the texts already use, and records Arkesel's campaign id or its error. Push and phone calls run side by side, so one failing never holds up the other.

To switch it on, in this order:

1. In the SQL editor run `supabase/migrations/202612240003_voice_calls.sql` once, after `202612240002`.
2. Redeploy the site, so `/voice/*.mp3` is served.
3. `supabase functions deploy siesie-push --no-verify-jwt`.
4. Run section 1b of `supabase/push.sql` (the `siesie_voice_queue_kick` trigger), so a call goes out straight away rather than on the next minute's run.
5. Log in as a worker with your own number and tap **Call me now to test**.

What was called: `select id, kind, status, attempts, created_at, campaign_id, error from siesie_private.voice_queue order by id desc limit 20;` (cleared after 3 days).

## Security and data behavior

- Default-deny RLS and revoked direct browser table privileges; explicit security-definer RPCs enforce authenticated roles, ownership, membership and state transitions. Function search paths are fixed.
- Identity images and booking/dispute images are in a private bucket. Access is limited to the owner, relevant booking participants (job images only), and admins. Signed URLs last five minutes. ID photos are deleted once an admin decides (section 15). Public portfolio images go in a separate bucket.
- Live job, document and profile data stay in memory. Only the Supabase login session is persisted by the Auth SDK; demo state never authorizes a live request.
- Chat and call signaling are polled while the app is open; push notifications (section 16) reach a worker whose app is closed. No Realtime publication needs to be enabled. Active call signals are deleted when a participant ends the call or either participant next observes expiry. Signals for expired calls that neither party reopens, and old call metadata, are cleared by the scheduled housekeeping in section 7.
- One device can own each side of an answered call. Other tabs cannot send signals, obtain relay credentials or end that device's call.
- Browsers never record a payment, payout or refund. Only Edge Functions holding the service-role key can call `siesie_payments`, and they act only on Paystack's answers: webhooks must carry a valid signature, every charge is re-verified with Paystack, and each update applies once however often Paystack retries. The one exception is a manual payout: it is recorded on a signed-in admin's word, through the same Edge Function, and only while the payout is waiting in manual mode. Checkout and transfer tables are not readable from the browser.
- Payouts and refunds rely on Paystack's records for reconciliation. Compare Paystack's transactions and transfers with Admin → Transactions regularly.

## Verification

```powershell
npm run typecheck
npm run test:consistency
npm run test:liveness
npm run test:push
npm run test:supabase
npm run test:payments
npm run test:live
npm run test:agora
npm test
npm run test:vercel
```

`npm run test:fast` runs the first four and the local API tests in under a minute. GitHub Actions (`.github/workflows/ci.yml`) runs everything except `test:agora` on each push to `main` and each pull request.

`test:consistency` checks that the service list is the same in the frontend, the local server and the SQL; that every area has coordinates; that `install.sql` matches the migrations; and that no signing secret or production address is written into shipped code. `test:supabase` runs real PostgreSQL migrations and permission/state checks in PGlite, including the rate limits, money checks and housekeeping. `test:payments` runs the payment Edge Functions' shared logic against those migrations and a scripted fake Paystack: checkout, webhook signatures, replays, refunds, payouts, failed and unanswered transfers, expired inspection windows and dispute splits. `test:live` builds the live frontend using explicitly fake test connection values in `test-results/live-build`, mocks Supabase HTTP auth, and routes RPCs to that local database. It checks independent account sessions, shared messages, the Paystack checkout round trip, both call directions, real browser audio/video packets on loopback, media controls, decline and cleanup. Its test-only ICE override does not enter the shipped app. Never deploy `test-results/live-build`.

After connecting the real services, test sign-up + email confirmation + password reset, worker registration + document approval, shared bookings/messages, and calls in both directions on two devices on different networks. Check decline, denied permissions, logout during a call, offline recovery, protected deep links, and cross-account private-file access. Check that `call-ice` issues a token on every address people use (with and without `www.`). These deployment checks remain outstanding.

References: [Supabase email/password authentication](https://supabase.com/docs/guides/auth/passwords), [SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp), [API keys](https://supabase.com/docs/guides/getting-started/api-keys), [Edge Function authentication](https://supabase.com/docs/guides/functions/auth).
