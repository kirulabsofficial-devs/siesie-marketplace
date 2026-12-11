# Response to the web application assessment of 10 December 2026

This answers each finding in the initial assessment of siesie.app, dated 10 December 2026. For each one it gives what was wrong, what changed and what is still open. The changes are on branch `fix/security-report-2026-12-10`.

## 3.2 Identity verification

**"Identity verified successfully" appeared before any verification.** Confirmed: this was a bug. The *Verify ID with Didit* button on the requests page and the *Verify identity* button on the profile page showed the success message as soon as a Didit session was created. That happened before the browser had even reached Didit. The server's own record was correct throughout: the account stayed unverified, which is why *Check status* asked for verification again.

Fixed: both pages now use one component, `src/components/IdentityVerification.tsx`. It says "Opening Didit…" when a session starts. It reports "verified" only after the server has fetched Didit's decision itself and recorded the account as verified (`src/lib/verification.ts`, covered by `tests/auth-security.test.mjs`). Every other Didit status gets a plain message: not started, in progress, in review, expired or declined. If Didit returns no usable link, the pro now sees an error instead of nothing happening.

**404 from "Join with Ghana Card" at the bottom of the page.** That link opens `/join`, the sign-up form for new pros. A signed-in pro who had already signed up was shown the whole sign-up form again. Submitting it was refused with "Your profile has already been submitted", and it never reached the Didit check that `/work` offers.

Fixed: `/join` now sends each visitor to the right place. A pro who has already signed up goes to their workspace, where the ID check is. Admins go to the admin area. A customer account that can't become a pro account (because it already has bookings) gets an explanation and a sign-out button, instead of loading forever.

We couldn't reproduce a literal HTTP 404: siesie.app serves `/join` with status 200, and the app's own missing-page screen doesn't show "404". If the tester can share the exact URL or a screenshot, we'll confirm it's covered.

**Is verification enforced?** Yes, on the server, for professionals. The database refuses a booking request to an unverified pro. It refuses a quote from an unverified pro, and keeps unverified pros out of search, profiles and the map. None of that depends on the browser.

Customers aren't asked for an ID. They pay the agreed quote up front, through Paystack, into a hold. The money moves only when they confirm the work, or when the inspection window ends without a dispute. So a customer can't receive money from a pro through Siesie.

The policy is now stated where pros sign up: create an account, then verify your ID before customers can find or book you.

## 3.3 Dependence on Didit

Added:
- **Manual fallback.** If Didit can't be reached, or declines someone, the pro can send their Ghana Card number, a photo of the card and a selfie. An admin reviews them in Admin → Verifications, sees the photos side by side, and approves or sends them back with a note. A warning shows when Didit previously declined the same person. The server already enforces the rest: both photos are required, the card number format is checked, and a card number registered to another account is refused.
- **Monitoring.** Every Didit failure is now logged by the `didit-verification` function, so outages show up in its Supabase logs.

Already in place: Didit's webhooks and the browser's return are never trusted on their own. The server always fetches the decision from Didit with its own key. It checks that the session belongs to the signed-in pro, and refuses an ID number already used by another verified pro.

## 3.4 A phone is needed for Didit

This is how Didit works: the live selfie needs a camera, so on a computer Didit shows a QR code to finish on a phone. Pros are now told this before they start: on the sign-up form, on the account screen and on the verification panel. Pros who can't use Didit can use the manual route above, which accepts photos uploaded from a computer.

## 3.5 Pros could only sign up with Google

Confirmed, and it was only the sign-up screen that enforced it: the database already accepted email sign-ups for pros. Pros can now sign up with any email address and a password, or with Google.

Email sign-ups need a confirmed address, a strong password (10+ characters, mixed case and a number, checked in the browser and by Supabase Auth) and a password reset link sent by email. A Google account can also set a password through *Forgot your password?*, so access doesn't depend on Google alone.

Duplicate accounts: the server already refuses a second account with the same email address, phone number, ID number or payout account. Didit's identity check ties each verified pro to one real ID. The admin overview already counts verified pros, pros waiting for verification and customers separately, rather than reporting raw sign-ups.

## 3.6 Escrow not found

Escrow is built and running on the live site. A customer pays the agreed quote through Paystack. The money is held while the work happens. It's released to the pro when the customer confirms, or when the 48-hour inspection window ends without a dispute. A dispute freezes it until an admin decides.

It only appears inside a booking once a pro has sent a quote, which is further than the assessment went, and the live home page doesn't advertise it. A walkthrough with test accounts can be arranged for a dedicated payment assessment, as section 3.6 recommends.

## 3.7 "#" in addresses

There are two sources, and neither is a vulnerability. The first is links to sections of the home page, such as `/#how-it-works`. The second is the moment after Google sign-in, when Supabase briefly puts the session in the address fragment and removes it straight away.

## Hosting

siesie.app's headers were checked on 11 December 2026: `X-Frame-Options: DENY`, a `frame-ancestors 'none'` policy, `nosniff`, a referrer policy, a permissions policy and HSTS. Builds now carry the same headers whichever way they're deployed. That covers the drag-and-drop Vercel config, which had none before, and new `_headers` and `_redirects` files for Cloudflare Pages or Netlify.

## Still to do

- Deploy the updated `didit-verification` function and the new site build.
- Set `DIDIT_WEBHOOK_SECRET` in Supabase and in Didit's console, so Didit's webhooks are signed. Webhooks are already re-checked against Didit's API, so this adds a layer rather than closing a hole.
- A pro whose Didit session was started but never finished can't use the manual route yet, because the database treats them as "in progress". Allowing that needs a small database change.
- A dedicated assessment of payments and of signed-in areas (sections 3.6 and 6, priority 5), with test accounts.
