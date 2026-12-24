# Live release status

## Push notifications for calls and new requests: 24 December 2026

- **What it is:** a worker turns on notifications for their phone. A call then rings it and a new request shows on it, even with Siesie closed; an unanswered call turns into a missed call. A caller hanging up before an answer now counts as a missed call, and missed-call emails and texts go out at most once every 10 minutes per person. See section 16 of `SUPABASE-LIVE.md`.
- **Database:** `202612240002_push_notifications` applied in one transaction, after a read-only check (the line it patches in `siesie_call` matched exactly once, the missed-call email function matched the repository, none of the new objects existed, no call was in progress) and a rolled-back run on production with a made-up customer and worker: a non-push address was refused, hanging up early gave a missed call, and the worker's queue held the ring, the missed call and the new request.
- **Verified afterwards:** `siesie_call` patched, both new tables have RLS on, both triggers enabled, signed-out callers can't use `siesie_push`, only the service role can use the queue; accounts (27), workers (11), jobs (9) and the live mode unchanged.
- **Secrets:** `VAPID_PUBLIC_KEY` (the key in `src/lib/push.ts`), `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` set, after checking the private key signs for that public key.
- **Edge Functions:** `siesie-push` deployed; without the cron secret it answers 403. `supabase/push.sql` run: notifications are sent as soon as they are queued, and every minute. One call made the way the schedule does returned `{"sent":0,"failed":0,"gone":0}`.
- **Frontend:** goes live with the push to `main`. Still to check on a real phone: turn notifications on from the profile, send a test, then close Siesie and take a call.

## Siesie's own ID check, in place of Persona: 24 December 2026

- **What it is:** workers photograph their ID and do a face check on their phone. A Siesie admin compares them, and the photos are deleted automatically as soon as the admin decides. See section 15 of `SUPABASE-LIVE.md`.
- **Database:** `202612240001_siesie_id_check` applied in one transaction, after a read-only check (each line it patches in `siesie_action` matched exactly once, and none of the new objects existed) and a rolled-back run on production with a made-up worker and admin.
- **Verified afterwards:** the patched `siesie_action` and the new functions match the repository; signed-out callers can't send an ID; only the service role can use the deletion queue; accounts, workers, jobs and the live mode are unchanged.
- **Edge Functions:** `siesie-files` deployed. `supabase/files.sql` run: deletions start straight away and run every 15 minutes. One call made the way the schedule does returned `{"deleted":0,"failed":0}`.
- **Persona removed (24 December 2026):** the `persona-verification` function was deleted (its address now returns 404), and the `PERSONA_API_KEY` and `PERSONA_TEMPLATE_ID` secrets were removed. Before that, a check confirmed nothing in the app, the database or the scheduled jobs called it. One worker had an unfinished Persona check (status "created", from 19 December). The app treats that as not sent, so they can use Siesie's own check. No Persona webhook had been set up. The `didit-verification` function and the `DIDIT_API_KEY` and `DIDIT_WORKFLOW_ID` secrets are still there, because one worker is still pending from a Didit check.
- **Old ID photos deleted (24 December 2026):** one worker was verified before this change, and their ID photo and selfie were still in storage. The SQL in section 15 queued both files, and `siesie-files` deleted them on the first try. Now no decided worker has ID photos on record or in storage.
- **Frontend:** goes live with the push to `main`.

## Photos of past work, up to 5: 21 December 2026

- **What it is:** workers add and remove up to 5 photos of their work on Your profile. See section 13 of `SUPABASE-LIVE.md`.
- **Database:** `202612210001_portfolio_photos` applied in one transaction, after a read-only check (none of the new objects existed, and no worker had photos yet) and a rolled-back run on production.
- **Verified afterwards:** both new functions match the repository, signed-out callers can't remove photos, and accounts, jobs, worker records and the live mode are unchanged.
- **Frontend:** goes live with the push to `main`.

## Partner sign-up in steps, no certificate needed, "worker" everywhere: 19 December 2026

- **Partner sign-up:** `/partner/apply` asks one question per screen. A business certificate is optional, and applicants can be verified on WhatsApp. See section 14 of `SUPABASE-LIVE.md`.
- **Back button:** the phone's Back button now reaches the first question in the worker and partner sign-ups.
- **Wording:** people who do the work are called workers in the app, emails, texts and database messages. The `PRO-` referral codes and the address `/admin/professionals` stay the same, so nothing already shared breaks. Older notices and booking histories keep their original words.
- **Database:** `202612190004_say_worker` and `202612190005_partner_without_certificate` applied in one transaction, after a read-only check and a rolled-back run on production.
- **Edge Functions:** `siesie-mail`, `siesie-assistant` and `persona-verification` redeployed. The live assistant was an older copy, from 15 November.
- **Frontend:** goes live with the push to `main`.

## Partner Manager bonus: 19 December 2026

- **What it is:** GH₵ 20 for a partner, once for each worker they brought, when that worker has finished GH₵ 1,000 of jobs. It comes out of Siesie's commission. Workers still pay 5%. See section 14 of `SUPABASE-LIVE.md`.
- **Database:** `202612190003_partner_bonus` applied in one transaction, after a read-only check (the four functions it replaces matched the repository, and there were no partners yet) and a rolled-back run on production.
- **Verified afterwards:** the new functions match the repository, `siesie_partner_bonuses` has RLS on, and the commission, accounts, jobs and waitlist are unchanged.
- **Email function:** `siesie-mail` redeployed. The approval and payment messages mention the bonus.
- **Frontend:** goes live with the push to `main`.

## Step-by-step worker sign-up, 5% commission, Partner Managers: 19 December 2026

- **Frontend:** goes live with the push to `main`. Workers sign up at `/join` one question at a time, with an optional certificate photo that an admin checks in Admin → Verifications. The sign-up needs no database change.
- **Commission:** 5%. The live setting already said 5 when it was read on 19 December, so `202612190002_commission_five_percent` only changes the starting value for a new database.
- **Database:** `202612190001_partner_managers` and `202612190002_commission_five_percent` applied in one transaction, after a read-only check (none of the new objects existed, and all 77 existing functions matched the repository) and a rolled-back run on production.
- **Verified afterwards:** the programme answers visitors with a 20% share of a 5% commission; the five partner tables have RLS on and no direct access; the partner and admin functions refuse signed-out callers; the visitor snapshot still loads; accounts, jobs, waitlist and the live mode are unchanged.
- **Email function:** `siesie-mail` redeployed with the three partner messages. The version it replaced, from 20 November, had SMS retry fixes that were never committed. They are now in `supabase/functions/_shared/mail/outbox.ts`, with a test. Compare a function with `supabase functions download` before replacing it.

## Security hardening and duplicate sign-up rules: deployed on 13 December 2026

- **Database:** `202611220001_bughunter_hardening`, `202612060001_signup_dedupe_and_admin_visibility` and `202612130001_keep_public_reviews` applied in one transaction, after a rehearsal on a local copy and a rolled-back run on production. The third puts back the public `reviews` list that `202612060001` would have removed (production has had it since `202611210001_public_reviews`, PR #1).
- **Fixes live sign-up for pros:** the published site already called `siesie_check_signup`, which production did not have yet, so saving a pro profile failed.
- **Verified afterwards:** all 19 replaced functions match the repository, the visitor snapshot is unchanged, the sign-up check answers, and the upload and duplicate rules are in place.
- **Not applied:** `202612090001` (PR #2).

## Persona (simulated checks) replaces Didit: 13 December 2026

- **Database:** `supabase/migrations/202612110001_persona_verification.sql` adds `public.siesie_persona` (service role only), treats Persona's placeholder document numbers as "no number", and lets admins approve a Persona-checked pro without manual photos. Applied on 13 December 2026.
- **Edge Function:** `persona-verification` (JWT verification off, for Persona's webhooks). Deployed on 13 December 2026. Secrets: `PERSONA_API_KEY` (or `PERSONA_ID`), `PERSONA_TEMPLATE_ID` (`itmpl_…`), `PERSONA_WEBHOOK_SECRET` (not set: there is no webhook yet, so a decision is picked up when the pro comes back or taps Check status).
- **Sandbox for now:** with a `persona_sandbox_…` key, Persona simulates the check and reads nobody's ID. Whoever takes the check can make it pass, so a simulated pass only moves the pro to "waiting for your approval" in Admin → Verifications: an admin confirms who they are and approves. These pros show "Simulated ID" as their document type, with no name or number kept. When the live key is set, also set `PERSONA_SIMULATED` to false in `src/lib/verification.ts`. To find them: `select id from public.siesie_worker_private where documents->>'documentType' = 'Simulated ID'`.
- **Persona dashboard:** an inquiry template (government ID + selfie) with a workflow that approves or declines finished inquiries; only `approved` makes a pro verified. Allow the site's domain as a redirect. Webhook to `https://<project>.supabase.co/functions/v1/persona-verification` for the `inquiry.*` events.
- **After the switch:** the old `didit-verification` function can be deleted from the Supabase project. Pros Didit already verified stay verified.

## Didit verification function: deployed on 11 December 2026

- **Edge Function:** `didit-verification` deployed as version 3 (JWT verification still off, as Didit's webhooks need). The previous version dated from 20 November, so this deploy also brings the 30 November security patches: signed-webhook checking when `DIDIT_WEBHOOK_SECRET` is set, refusing a session whose owner Didit doesn't name, and per-account rate limits. It also adds the 11 December change: the new sign-in message, and a log line for every Didit failure.
- **Verified afterwards:** a signed-out call from siesie.app is refused with 401 and the new message.
- **Not yet live:** the site changes in PR #3 (the verification messages, the `/join` routing, email sign-up for pros, the manual ID check). They go live with the next site build. `DIDIT_WEBHOOK_SECRET` is still unset.

## Profile photos for pros, photos in chat, and sign-in hardening: deployed on 16 November 2026

- **Database:** `202611200001_profile_photos_signup` applied in one transaction after a read-only check that its new objects didn't exist. Verified afterwards: the photo-visibility helper (not callable directly), the three avatar storage policies, the updated file-read check, profile update, pro view and snapshot, the sign-up phone check with the waitlist gate kept, the existing customer photo untouched, the mode still waitlist.
- **Frontend:** pushed straight after, with the security headers in `vercel.json`.
- **Supabase Auth settings:** password rules set on 16 November 2026 (10+ characters, lower and upper case, a digit) with `npm run supabase:auth -- --apply`; email confirmation, secure email change and refresh-token rotation were already on. CAPTCHA, leaked-password checks and per-account lockouts are not set up (see SUPABASE-LIVE.md section 13).

Details in [SUPABASE-LIVE.md section 13](SUPABASE-LIVE.md#13-profile-photos-and-sign-in-security).

## Notification chime and call ringtone: deployed on 16 November 2026

Frontend only: no database or function changes. A short two-note chime for new notifications, messages and Siesie Assistant replies (not for what was already unread, not during a call; a Sound switch in the notification bell, remembered per device). A longer melodic ringtone that repeats every 4 seconds while a call rings (with a buzz on Android), and a quiet ringback for the caller; both stop when the call is answered, declined or missed. The tones are made by Web Audio in `src/lib/sounds.ts`, so there are no audio files. Browsers allow sound only after the page has been touched once.

## Search suggestions and search demand: deployed on 16 November 2026

- **Database:** `202611190001_search_logs` applied in one transaction after a read-only check that none of its objects existed. Verified afterwards: RLS on, no direct table access for guests or accounts, `siesie_log_search` callable by anyone, `siesie_search_insights` closed to guests (and admin-only inside), the private cleaner not callable, the mode still waitlist.
- **Frontend** (pushed straight after): instant suggestions on Home and Explore (the trade, verified pros, problems to try), a full-screen search sheet on phones, "Best match" ordered by fit, neighbourhood, trust and availability, a one-line context ("Showing gardeners for “overgrown edges” in East Legon"), and a way forward when nothing matches.

Details in [SUPABASE-LIVE.md section 12](SUPABASE-LIVE.md#12-search-suggestions-and-search-demand).

## Waitlist mode: deployed on 16 November 2026

- **Mode:** siesie.app starts in **waitlist mode**. Only the 2 admin accounts can use the app; the other 13 accounts get early access when an admin grants it (Admin → Application availability).
- **Database:** `202611180001_waitlist_mode` applied in one transaction after a read-only check that none of its objects existed. Verified afterwards: the four new tables with RLS on; anyone can read the mode and join the waitlist, but not read it or call the admin function; browsers can't write the mode; the four write guards, the gated snapshot and the gated sign-up are in place.
- **Frontend:** pushed straight after.
- **Still to do:** activate FormSubmit from the email it sends to support@siesie.app after the first sign-up; mention waitlist sign-ups and FormSubmit in the privacy policy.

Details in [SUPABASE-LIVE.md section 11](SUPABASE-LIVE.md#11-waitlist-mode-and-live-mode).

## Problem-based search: deployed on 16 November 2026

Frontend only: no database or function changes; deployed by pushing to main. Customers can describe the problem on Home, Explore and the Map ("leaking pipes", "sparking socket", "overgrown edges", "cracked bathroom floor") and see pros in the matching trade. The rules are in `src/lib/serviceSearch.ts` (word stems, synonyms and phrases for all 20 services, weighted scores, small typos forgiven); `npm run test:search` covers them. A clear match shows only that trade; a close call ("leak": plumbing or roofing) offers both; the matched trade and the customer's words carry on to the pro's profile and into the request.

## Call screen and coming back to Siesie: deployed on 15 November 2026

- **Database:** `202611170001_home_care` applied in one transaction after a read-only check that none of its objects existed. Verified afterwards: three new tables with RLS on, the reminder trigger, `siesie_home` callable by signed-in customers only (not guests, no direct table access), the reminder step allowed in check-ins, and the snapshot carrying saved pros, to-dos, reminders and finished-booking counts.
- **Function:** `siesie-assistant` redeployed with the new rules (reminder question, save the pro). Without a login it answers 401.
- **Frontend:** pushed after the database and function.

Details in [SUPABASE-LIVE.md section 10](SUPABASE-LIVE.md#10-coming-back-to-siesie-trusted-pros-home-to-do-reminders-and-tiers) and the call notes in section 3.

## Siesie Assistant: deployed on 15 November 2026

- **Database:** `202611160001_feedback_assistant` applied in one transaction after a read-only check that none of its objects existed. Verified afterwards: three new tables with RLS on, both job triggers, customers can read their thread, and only the service role can write to it.
- **Function:** `siesie-assistant` deployed with `verify_jwt = true`. Without a login it answers 401; it only allows the origins in `SITE_ORIGINS`.
- **Frontend:** pushed after the database and function.
- **Still optional:** `ANTHROPIC_API_KEY` as an Edge Function secret, so Claude Haiku reads written answers. Until then keyword rules decide; nothing else changes.

Details in [SUPABASE-LIVE.md section 9](SUPABASE-LIVE.md#9-siesie-assistant-customer-check-ins-and-support).

## Deployed on 14 November 2026

The release below is live, except where marked.

- **Frontend:** commits up to `918cf20` are on siesie.app (call fix, smaller first page, Map page with Google Maps and its built-in fallback).
- **Functions:** `call-ice`, `paystack-checkout`, `paystack-webhook`, `paystack-payouts`, `siesie-mail` redeployed and `maps-config` added. Each refuses unknown sites, missing logins, forged webhook signatures and missing cron secrets as intended.
- **Secrets:** `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` set. **The certificate is still the one that leaked**, so step 1 below is still outstanding. Then replace the secret with the new value.
- **Database:** `202611120001_services_update`, `202611120002_geolocation`, `202611130001_hardening` and `202611130002_money_checks` applied, in that order, each in its own transaction. None had been applied before. All 7 existing bookings passed the money rules. Scheduled payout and email runs return 200 afterwards.
- **Google Maps:** the key is found and served, but Google refuses to draw maps for it with `BillingNotEnabledMapError`. Enable billing on the key's Google Cloud project. Until then the Map page shows the built-in map; browsers that saw the refusal try Google again after 30 minutes.

Still outstanding: rotating the Agora certificate (step 1), Google Cloud billing and key restrictions, housekeeping (step 6, optional), and calls on two real devices (step 7).

## Release of 13 November 2026: what to deploy, in order

This release fixes how calls get their Agora tokens, adds rate limits, retention and money checks, and makes the first page much smaller.

1. **Rotate the Agora App Certificate.** The old one was committed on 12 November and compiled into the browser build, so treat it as public. Replace it in the Agora Console (see section 3 of [SUPABASE-LIVE.md](SUPABASE-LIVE.md)).
2. **Set the Edge Function secrets** `AGORA_APP_ID` and the new `AGORA_APP_CERTIFICATE`. `call-ice` no longer has built-in values and answers 503 without them. Check `SITE_ORIGINS` lists the site; `https://siesie.app` now also covers `https://www.siesie.app`.
3. **Apply the two new migrations** in the SQL editor, each once: `202611130001_hardening.sql`, then `202611130002_money_checks.sql`. First confirm that `202611120001_services_update.sql` and `202611120002_geolocation.sql` are applied; the new files build on them. If the second new file is refused, an existing booking breaks a money rule: stop and look at it. The first does not depend on it.
4. **Redeploy the functions**, which share updated code:

   ```powershell
   supabase functions deploy call-ice
   supabase functions deploy paystack-checkout
   supabase functions deploy paystack-webhook --no-verify-jwt
   supabase functions deploy paystack-payouts --no-verify-jwt
   supabase functions deploy siesie-mail --no-verify-jwt
   ```

5. **Deploy the frontend** (push to the branch Vercel builds, or upload `live-dist`). Do this after step 4: the new frontend only accepts tokens from `call-ice`, so with an old or unconfigured function calls report "Calling is temporarily unavailable". Messages, bookings and payments are unaffected by the order.
   For Google Maps on the Map page (added 13 November, section 8 of SUPABASE-LIVE.md), also run `supabase functions deploy maps-config --no-verify-jwt`, and restrict the key in Google Cloud to the site's addresses and the Maps JavaScript API. Until then the Map page shows the built-in map.
6. **Optional: schedule housekeeping** by running `supabase/maintenance.sql` once, after checking its retention periods against the privacy notice.
7. **Check on two signed-in devices**: a voice call and a video call in each direction, on every address people use. If a call fails, the browser console shows the reason `call-ice` gave.

Verified locally for this release: typecheck; 6 consistency checks; 13 local API tests; 11 database contract groups (including the new limits, money checks and housekeeping); 12 payment flow groups; the live browser journey (9 groups); the local and static-prototype browser journeys; and a real two-browser voice and video call through Agora using tokens built by the same code `call-ice` runs (`npm run test:agora`).

Not verified, because it needs the deployed services: the redeployed functions and their secrets, the migrations on the live database, `SITE_ORIGINS` for each address in use, and calls between two real devices on different networks.

## Status on 22 September 2026

## Verified locally

- TypeScript passes; the live Vercel build compiles using the supplied public Supabase connection.
- PostgreSQL migrations apply cleanly in an isolated PGlite database. Role enforcement, private storage policies, bookings, verification, message membership and both call directions pass.
- Two isolated Chromium sessions exchange messages and booking/quote updates. Voice and video calls send real media packets on loopback using fake capture devices. Mute, camera toggle, decline, permission denial and track cleanup pass.
- The existing local test API and browser journey suites pass (13 API tests, 9 browser groups). The static Vercel prototype still passes all four groups.
- Guest Home, Explore, Bookings, Messages and Account navigation remains available on mobile; private actions go through account login.

## Verified remotely

- Supabase `hecxnbeeaziwjpixvwtx` has all three Siesie migrations installed through the SQL editor. All 15 SQL function bodies match the local tested versions after whitespace/comment normalization. All Siesie tables have RLS enabled.
- Anonymous snapshot RPC returns 200 with no demo users or jobs. Anonymous chat, calls and direct profile reads are denied. Email signup requires confirmation.
- `call-ice` is deployed with JWT verification enabled. `SITE_ORIGINS` is set to `https://siesie.app`. The function checks the current user and call membership before issuing relay credentials.
- Remote call checks pass: production-origin preflight returns 204, an unapproved origin returns 403, and a request without a user session returns 401.
- Supabase Site URL is `https://siesie.app`; login callbacks are restricted to `https://siesie.app/login**`.
- Customer and pro emails went live on 7 November 2026:
  - `202611070002_emails.sql` is applied, `siesie-mail` and `paystack-payouts` are deployed, and `supabase/mail.sql` is installed. Emails send as soon as they're queued, and a schedule catches up every 5 minutes.
  - `siesie-mail` returns 403 without the cron secret, and a run started from the database returns 200.
  - Only the service role can read the email queue or run `siesie_mail`.
  - The owner set up Resend SMTP and both Auth templates in the dashboard the same day.
- Admin alerts: `202611070001_admin_alerts.sql` is applied, and email alerts reached both admins. `ARKESEL_API_KEY` is set, and both admin profiles have Ghana phone numbers.

## Remote setup still needed

- Sign in to the Vercel account that owns Siesie and deploy `live-dist` or the source with the root Vercel configuration. The new code is not yet published to the production domain. `Siesie-Live-Vercel.zip` contains the final tested live build. Vercel Drop creates new projects; use the CLI linked to the existing project when updating its current domain.
- Check that a real sign-up confirmation and a password reset arrive in the Siesie design and that their links return to `/login`. Set the Supabase Site URL to `https://siesie.app` and allow `https://siesie.app/login**` and `https://www.siesie.app/login**`, if that isn't done yet.
- Calls now use Agora instead of a TURN relay, so Cloudflare TURN is no longer needed. Set `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` in Supabase Edge Function secrets (see the 13 November release steps above).
- Reconcile CLI migration history before any future `supabase db push`; the existing schema was installed manually and must not be recreated.
- On two actual devices/networks, verify signup/confirmation/reset, verification image access, booking/quote updates, messages and relay-based voice/video calls. These remote checks are not yet complete.
- SMS alerts to admins: Arkesel must approve the sender ID `Siesie`, or set `ARKESEL_SENDER_ID` to one it has approved. Buy SMS credit. Until then, texts may fail, but email alerts still go out. See section 5 of SUPABASE-LIVE.md.
- Resend's free plan sends about 100 emails a day, shared by customer emails, admin alerts and Auth emails. Upgrade before bookings regularly approach that.
- Payments (added 17 October 2026; manual payouts for Paystack Starter accounts added 6 November 2026): run `supabase/migrations/202610170001_paystack.sql` and then `202611060001_manual_payouts.sql`, set `PAYSTACK_SECRET_KEY`, deploy the three payment functions, set the Paystack webhook URL and run `supabase/cron.sql`. See section 4 of SUPABASE-LIVE.md. The integration is tested locally against a fake Paystack only; run a full test-mode payment, payout and refund before switching to live keys.

## Recovery

The SQL editor bundle wraps all schema installation in a transaction. If it fails, do not deploy the live frontend; inspect the error, fix the bundle and retry after confirming rollback. After a successful installation, preserve the new data and apply forward-only corrective migrations rather than dropping tables.

Keep the previous Vercel deployment available. Roll back the frontend if account isolation fails, authentication cannot complete, or booking/message/call actions consistently error. Do not route signed-in users into demo accounts as a fallback. If a previous deployment is a demo, clearly identify it as a prototype with separate browser-local data.

Monitor Supabase Auth/API/function errors during first real-device tests. Calling failures should not prevent messages or bookings. Camera and microphone tracks must stop on hang-up, decline, logout and leaving the page. Keep Paystack on test keys until a test-mode payment, payout and refund have been checked in the Paystack dashboard. If live payouts misbehave, unschedule the payout job (`select cron.unschedule('siesie-payouts');`) and remove `PAYSTACK_SECRET_KEY`; checkout then fails safely with no money taken.
