# How the Tech Works

### <mark style="color:$tint;">The Core Question: Why Haven’t Classifieds or Generic Gig Apps Solved This?</mark>

Classified boards and social media listings push all the risk onto the homeowner: anyone can post a phone number, addresses are shared over unencrypted chats, and payments happen in cash with zero escrow. Conversely, heavyweight Western home-service platforms assume credit-card-only households, postcode databases that don't match Ghanaian neighbourhoods, and complex bidding wars that frustrate local artisans.

Siesie takes a **localized, security-first, purpose-built** approach engineered specifically for African cities.

***

### <mark style="color:$tint;">High‑Level System Architecture</mark>

```
                    ┌───────────────────────────────────┐
                    │     Siesie Web & Mobile PWA       │
                    │  (React 19 + TypeScript + Vite)   │
                    └─────────────────┬─────────────────┘
                                      │
              ┌───────────────────────┼───────────────────────┐
              │                       │                       │
    ┌─────────▼─────────┐   ┌─────────▼─────────┐   ┌─────────▼─────────┐
    │  Supabase Auth &  │   │  PostgreSQL RLS   │   │   Edge Functions  │
    │ Siesie ID check   │   │  & Security RPCs  │   │  (Deno Runtime)   │
    └─────────┬─────────┘   └─────────┬─────────┘   └─────────┬─────────┘
              │                       │                       │
    ┌─────────▼─────────┐   ┌─────────▼─────────┐   ┌─────────▼─────────┐
    │ • Google OAuth    │   │ • siesie_snapshot │   │ • Paystack Escrow │
    │ • Face check      │   │ • siesie_action   │   │ • MoMo Payouts    │
    │ • Anti-bot & Rate │   │ • siesie_chat     │   │ • Agora WebRTC ICE│
    │   Limit Hardening │   │ • siesie_call     │   │ • Siesie Assistant│
    └───────────────────┘   └───────────────────┘   └───────────────────┘
```

***

### <mark style="color:$tint;">Security, Privacy & Reliability</mark>

* **Database-Enforced Address Privacy** – A customer's street address and landmark are stripped at the database layer (`siesie_private`) and are never transmitted to the worker's device until the job's escrow payment is verified on the server (`status = 'in_progress'`).
* **Server-Verified Paystack Escrow & MoMo Payouts** – The browser never marks a job as paid. Checkout happens on Paystack, and our Edge Function verifies the cryptographic transaction signature and amount directly with Paystack before advancing the job state.
* **In-App WebRTC Audio & Video Calling** – Customers and workers can place voice and video calls inside the app using ephemeral TURN/ICE credentials (`call-ice` Edge Function) with live packet-quality telemetry and linked booking context.
* **Push Notifications for Calls and New Requests** – A worker who turns on notifications gets an incoming call and a new job request on their phone even when Siesie is closed (`siesie-push` Edge Function, standard Web Push with each message encrypted for the device). An unanswered call becomes a missed call with a way to call back.
* **Phone Calls for Workers Without Internet** – When a worker misses a Siesie call or gets a new job request, Arkesel phones their number and plays a short recorded message, so it reaches a phone with no data (between 6 am and 9 pm, at most one call every 10 minutes, and workers can turn it off).
* **Siesie Assistant (Automated Post-Job Check-In)** – When a worker marks a job complete, Siesie Assistant messages the customer to check tidiness, price transparency, and star rating—releasing escrow automatically upon confirmation or opening a protected dispute review if help is needed.
* **Live / Waitlist Instant Switch** – Admins can toggle the entire platform between **Waitlist Mode** (with team-only early access) and **Live Public Marketplace Mode** via an audited Postgres RPC (`siesie_platform`) with zero redeployment.
