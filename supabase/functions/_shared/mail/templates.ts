/*
 * What each Siesie email says. The database queues an email with a kind and a snapshot
 * of the booking at that moment (see migration 202611070002_emails.sql); compose()
 * turns it into content for the layout.
 */
import type { EmailContent, Para } from "./layout.ts";

export const MAIL_KINDS = [
  "new_booking",
  "quote_received",
  "booking_declined",
  "booking_cancelled",
  "payment_receipt",
  "payment_secured",
  "work_completed",
  "dispute_opened",
  "dispute_resolved",
  "payout_receipt",
  "refund_receipt",
  "payment_unapplied",
  "verification_approved",
  "verification_rejected",
  "team_invite",
  "waitlist_joined",
  "missed_call",
  "support_case_resolved",
  "care_reminder",
  "partner_approved",
  "partner_declined",
  "partner_paid",
] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

export interface Recipient {
  name?: string | null;
}

// Kept in step with src/config.ts.
const SERVICES: Record<string, string> = { tiling: "Tiling", cleaning: "Cleaning", maintenance: "Home maintenance" };
const NETWORKS: Record<string, string> = { mtn: "MTN MoMo", telecel: "Telecel Cash", airteltigo: "AirtelTigo Money" };
const DISPUTE_REASONS: Record<string, string> = {
  unfinished: "the job isn't finished",
  poor_quality: "the work is poor quality",
  damage: "something was damaged",
  no_show: "the worker didn't show up",
  other: "something else went wrong",
};
const CUSTOMER_REASON = "You're getting this because you booked a worker on Siesie.";
const PRO_REASON = "You're getting this because you're a worker on Siesie.";

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const money = (v: unknown) => `GH₵ ${num(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
export const firstName = (name: unknown) => String(name ?? "").trim().split(/\s+/)[0] || "";
/** A new partner's way in: the sign-in page, already set to their email and on to their partner page. */
const partnerSignIn = (site: string, d: Record<string, any>) => `${site}/login?${new URLSearchParams({
  ...(d.alreadyHasAccount === true ? {} : { invite: "1" }), as: "customer", next: "/partner/hub", ...(d.email ? { email: String(d.email) } : {}),
})}`;

const ACCRA = "Africa/Accra";
/** "Sat 7 Nov 2026, 14:05" in Ghana time. */
export function when(iso: unknown) {
  const d = new Date(String(iso ?? ""));
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: ACCRA, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")}`;
}
/** "Thu 12 Nov 2026" for a calendar date. */
export function day(date: unknown) {
  const s = String(date ?? "");
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00Z` : s);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: ACCRA, weekday: "short", day: "numeric", month: "short", year: "numeric" }).formatToParts(d);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("year")}`;
}

function paidWith(p: Record<string, unknown> | undefined) {
  if (!p) return "Paystack";
  const payer = String(p.payer ?? "");
  if (p.channel === "card") return payer || "Card";
  const network = NETWORKS[String(p.network ?? "")] ?? "Mobile money";
  const digits = payer.match(/•+\s*\d+$/)?.[0];
  return digits ? `${network} ${digits}` : network;
}

const hi = (r: Recipient) => (firstName(r.name) ? `Hi ${firstName(r.name)},` : "Hello,");

/** Returns null for a kind this version doesn't know, so the email is marked failed rather than sent half-empty. */
export function compose(kind: string, d: Record<string, any>, r: Recipient, site: string): EmailContent | null {
  const title = String(d.title ?? "your booking");
  const jobId = String(d.jobId ?? "");
  const service = SERVICES[String(d.service ?? "")] ?? "Home service";
  const customer = String(d.customerName ?? "The customer");
  const cFirst = firstName(customer) || "The customer";
  const worker = String(d.workerName ?? "Your worker");
  const wFirst = firstName(worker) || "your worker";
  const customerJob = `${site}/jobs/${encodeURIComponent(jobId)}`;
  const proJob = `${site}/work/jobs/${encodeURIComponent(jobId)}`;
  const ref = jobId ? `${jobId} · ${service}` : undefined;
  const pct = num(d.quote?.commissionPct ?? d.commissionPct);

  switch (kind) {
    case "new_booking": {
      const area = String(d.area ?? "");
      const date = day(d.preferredDate);
      return {
        subject: `New request: ${title}`,
        preheader: `${cFirst} in ${area} wants ${service.toLowerCase()}${date ? `, ideally ${date}` : ""}. Send your price to accept.`,
        category: "booking",
        ref,
        title: "New job request",
        greeting: hi(r),
        body: [
          [`${cFirst} in ${area} has sent you a job: `, { b: title }, "."],
          "Accept it with your price and start date, or decline if you can't take it. The customer pays Siesie before you start, and you'll see their address once they've paid.",
        ],
        note: d.scope ? { by: `${cFirst}'s description`, text: String(d.scope) } : undefined,
        slip: { heading: "Job details", number: jobId, rows: [{ label: "Service", value: service }, { label: "Area", value: area }, ...(date ? [{ label: "Preferred date", value: date }] : [])] },
        action: { label: "Set your price", href: proJob },
        reason: PRO_REASON,
      };
    }
    case "quote_received": {
      const amount = money(d.quote?.amount);
      const date = day(d.quote?.date);
      return {
        subject: `${wFirst} sent you a price for ${title}`,
        preheader: `${amount}${date ? `, starting ${date}` : ""}. Pay to confirm the booking.`,
        category: "booking",
        ref,
        title: "Your price is ready",
        greeting: hi(r),
        body: [
          [`${worker} can do `, { b: title }, " for ", { b: amount }, date ? `, starting ${date}.` : "."],
          `Pay through Siesie to confirm the booking. We hold your money and only release it to ${wFirst} after you've checked the work and confirmed it's done.`,
        ],
        note: d.quote?.note ? { by: `${wFirst}'s note`, text: String(d.quote.note) } : undefined,
        slip: { heading: "Quote", number: jobId, rows: [{ label: "Worker", value: worker }, { label: "Job", value: title }, ...(date ? [{ label: "Start date", value: date }] : [])], total: { label: "Price", value: amount } },
        action: { label: "Review and pay", href: customerJob },
        after: ["Not right for you? You can withdraw the request from the booking page. You haven't paid anything yet."],
        reason: CUSTOMER_REASON,
      };
    }
    case "booking_declined": {
      const params = new URLSearchParams({ ...(d.service ? { service: String(d.service) } : {}), ...(d.area ? { area: String(d.area) } : {}) });
      return {
        subject: `${wFirst} can't take ${title}`,
        preheader: "You haven't been charged. You can send the job to another verified worker.",
        category: "booking",
        ref,
        title: "This worker can't take it",
        greeting: hi(r),
        body: [
          [`${worker} declined your request for `, { b: title }, "."],
          `You haven't been charged. Other verified workers${d.area ? ` in ${d.area}` : ""} can take it, and sending the same request to one of them takes a minute.`,
        ],
        note: d.reason ? { by: `${wFirst}'s reason`, text: String(d.reason) } : undefined,
        action: { label: "Find another worker", href: `${site}/search${params.toString() ? `?${params}` : ""}` },
        reason: CUSTOMER_REASON,
      };
    }
    case "booking_cancelled":
      return {
        subject: `${cFirst} withdrew ${title}`,
        preheader: "There's nothing more to do on this one.",
        category: "booking",
        ref,
        title: "Request withdrawn",
        greeting: hi(r),
        body: [[`${cFirst} withdrew the request for `, { b: title }, ", so there's nothing more to do on it."], d.wasQuoted ? "No payment was made, and the price you sent no longer applies." : "No payment was made."],
        action: { label: "See your jobs", href: `${site}/work/jobs` },
        reason: PRO_REASON,
      };
    case "payment_receipt": {
      const amount = money(d.payment?.amount);
      return {
        subject: `Receipt: ${amount} for ${title}`,
        preheader: `Paid ${when(d.payment?.paidAt)}. Siesie holds it until you confirm the work.`,
        category: "payment",
        ref,
        title: "Payment received",
        greeting: hi(r),
        body: [
          ["We've received your payment for ", { b: title }, `. ${wFirst} has been told to go ahead.`],
          "Siesie holds the money until you confirm the work is done. If something isn't right, open a dispute from the booking and the payment stays on hold while we sort it out.",
        ],
        slip: {
          heading: "Receipt",
          number: jobId,
          stamp: { text: "Paid", ink: "green" },
          rows: [
            { label: "Job", value: title },
            { label: "Worker", value: worker },
            { label: "Paid with", value: paidWith(d.payment) },
            { label: "Date", value: when(d.payment?.paidAt) },
            { label: "Paystack reference", value: String(d.payment?.reference ?? ""), code: true },
          ],
          total: { label: "Total paid", value: amount },
        },
        action: { label: "View booking", href: customerJob },
        after: ["Keep this email as your receipt."],
        reason: "You're getting this because you paid for a booking on Siesie.",
      };
    }
    case "payment_secured": {
      const gross = num(d.payment?.amount);
      const fee = round2((gross * pct) / 100);
      const date = day(d.quote?.date);
      return {
        subject: `Paid: you can start ${title}`,
        preheader: `${cFirst} paid ${money(gross)}. The address is now in the booking.`,
        category: "payment",
        ref,
        title: "You can start the job",
        greeting: hi(r),
        body: [
          [`${cFirst} has paid for `, { b: title }, ". Siesie is holding the money until the work is confirmed."],
          `The address is now in the booking. When you finish, mark the job complete in Siesie so ${cFirst} can check it and release your payment.`,
        ],
        slip: {
          heading: "Your earnings",
          number: jobId,
          rows: [...(date ? [{ label: "Start date", value: date }] : []), { label: "Agreed price", value: money(gross) }, { label: `Siesie fee (${pct}%)`, value: `− ${money(fee)}` }],
          total: { label: "You'll receive", value: money(gross - fee) },
        },
        action: { label: "Open the job", href: proJob },
        reason: PRO_REASON,
      };
    }
    case "work_completed": {
      const by = when(d.confirmBy);
      return {
        subject: `Check the work: ${title}`,
        preheader: `${wFirst} marked it complete. Please confirm by ${by}.`,
        category: "booking",
        ref,
        title: "Time to check the work",
        greeting: hi(r),
        body: [
          [`${worker} has marked `, { b: title }, " as complete."],
          ["Please check it and confirm by ", { b: by }, `. Confirming releases the payment to ${wFirst}. If we don't hear from you by then, it's released automatically.`],
          "If something isn't right, open a dispute before then. The payment stays on hold while we look into it.",
        ],
        note: d.note ? { by: `${wFirst}'s note`, text: String(d.note) } : undefined,
        action: { label: "Check and confirm", href: customerJob },
        reason: CUSTOMER_REASON,
      };
    }
    case "dispute_opened":
      return {
        subject: `Problem reported on ${title}`,
        preheader: "The payment is on hold. Add your side so the decision is fair.",
        category: "dispute",
        ref,
        title: "A problem was reported",
        greeting: hi(r),
        body: [
          [`${cFirst} reported a problem with `, { b: title }, `: ${DISPUTE_REASONS[String(d.reason)] ?? "something went wrong"}.`],
          "The payment is on hold until a Siesie admin decides. Add your side, with photos if you have them, so the decision is fair to you.",
        ],
        note: d.details ? { by: `${cFirst}'s description`, text: String(d.details) } : undefined,
        action: { label: "Add your side", href: proJob },
        reason: PRO_REASON,
      };
    case "dispute_resolved": {
      const res = d.resolution ?? {};
      const toCustomer = num(res.toCustomer);
      const toWorker = num(res.toWorker);
      const fee = round2((toWorker * pct) / 100);
      const forCustomer = d.to !== "worker";
      const intro: Para = ["We've reviewed the dispute on ", { b: title }, "."];
      let outcome: Para;
      if (forCustomer) {
        outcome = toWorker === 0
          ? ["You'll get a full refund of ", { b: money(toCustomer) }, " to the account you paid from."]
          : toCustomer === 0
            ? [`The payment goes to ${wFirst} in full.`]
            : [{ b: money(toCustomer) }, ` is being refunded to you, and ${money(toWorker)} goes to ${wFirst}.`];
      } else {
        outcome = toWorker === 0
          ? ["The customer gets a full refund, so there's no payout for this job."]
          : toCustomer === 0
            ? ["You're paid in full: ", { b: money(toWorker - fee) }, " after Siesie's fee."]
            : ["You'll receive ", { b: money(toWorker - fee) }, ` after Siesie's fee, and ${money(toCustomer)} is refunded to the customer.`];
      }
      const next = forCustomer
        ? toCustomer > 0 ? "Refunds can take a few working days to reach you, depending on your bank or network. We'll email you when it's processed." : "There's nothing more you need to do."
        : toWorker > 0 ? "We'll email you a receipt when your payout is sent." : "There's nothing more you need to do.";
      return {
        subject: `Decision on ${title}`,
        preheader: `${forCustomer ? (toWorker === 0 ? `Full refund of ${money(toCustomer)}.` : toCustomer === 0 ? `Payment released to ${wFirst}.` : `${money(toCustomer)} refunded to you.`) : toWorker === 0 ? "Full refund to the customer." : `${money(toWorker - fee)} to you after the fee.`} Read the reasons.`,
        category: "dispute",
        ref,
        title: "The dispute is resolved",
        greeting: hi(r),
        body: [intro, outcome, next],
        note: res.note ? { by: "Siesie's decision", text: String(res.note) } : undefined,
        slip: {
          heading: "Decision",
          number: jobId,
          rows: [
            { label: forCustomer ? "Refund to you" : "Refund to customer", value: money(toCustomer) },
            { label: forCustomer ? `Payment to ${wFirst}` : "Payment to you", value: money(toWorker) },
            ...(!forCustomer && toWorker > 0 ? [{ label: `Siesie fee (${pct}%)`, value: `− ${money(fee)}` }] : []),
          ],
          total: !forCustomer && toWorker > 0 ? { label: "You'll receive", value: money(toWorker - fee) } : undefined,
        },
        action: { label: "View booking", href: forCustomer ? customerJob : proJob },
        reason: forCustomer ? CUSTOMER_REASON : PRO_REASON,
      };
    }
    case "payout_receipt": {
      const po = d.payout ?? {};
      const manual = po.manual === true;
      const destination = String(po.destination ?? "your payout account");
      const reference = String(po.reference ?? "");
      return {
        subject: `Payout sent: ${money(po.net)} for ${title}`,
        preheader: `Sent to ${destination}.${manual && reference ? ` Transaction ID ${reference}.` : ""}`,
        category: "payout",
        ref,
        title: "Payout sent",
        greeting: hi(r),
        body: [
          ["We've sent your payment for ", { b: title }, ` to ${destination}.`],
          manual ? "The transaction ID is below, so you can match it with the message from your network or bank." : "Paystack has confirmed the transfer.",
        ],
        slip: {
          heading: "Payout receipt",
          number: jobId,
          stamp: { text: "Sent", ink: "green" },
          rows: [
            { label: "Job", value: title },
            { label: "Agreed price", value: money(po.gross) },
            { label: `Siesie fee${pct ? ` (${pct}%)` : ""}`, value: `− ${money(po.commission)}` },
            { label: "Sent to", value: destination },
            { label: "Date", value: when(po.sentAt) },
            ...(reference ? [{ label: manual ? "Transaction ID" : "Transfer reference", value: reference, code: true }] : []),
          ],
          total: { label: "You received", value: money(po.net) },
        },
        action: { label: "See your earnings", href: `${site}/work/earnings` },
        after: ["Keep this email as your receipt."],
        reason: PRO_REASON,
      };
    }
    case "refund_receipt": {
      const amount = money(d.refund?.amount);
      const destination = String(d.refund?.destination ?? "the account you paid from");
      return {
        subject: `Refund processed: ${amount} for ${title}`,
        preheader: `Back to ${destination}. It can take a few working days to show.`,
        category: "refund",
        ref,
        title: "Refund processed",
        greeting: hi(r),
        body: [["We've refunded ", { b: amount }, " for ", { b: title }, ` to ${destination}.`], "Depending on your bank or network, it can take a few working days to show in your account."],
        slip: {
          heading: "Refund receipt",
          number: jobId,
          stamp: { text: "Refunded", ink: "blue" },
          rows: [
            { label: "Job", value: title },
            { label: "Refunded to", value: destination },
            { label: "Date", value: when(d.processedAt) },
            ...(d.payment?.reference ? [{ label: "Original payment", value: String(d.payment.reference), code: true }] : []),
          ],
          total: { label: "Refunded", value: amount },
        },
        action: { label: "View booking", href: customerJob },
        after: ["Keep this email as your receipt."],
        reason: CUSTOMER_REASON,
      };
    }
    case "payment_unapplied": {
      const amount = money(d.amount);
      return {
        subject: `We're refunding a payment for ${title}`,
        preheader: `${amount} couldn't be applied to the booking, so it's being refunded in full.`,
        category: "refund",
        ref: jobId || undefined,
        title: "We're refunding this payment",
        greeting: hi(r),
        body: [
          ["We received ", { b: amount }, " for ", { b: title }, ", but couldn't apply it to the booking. This happens when a booking has already been paid, was withdrawn, or its price changed."],
          "We've started a full refund to the account you paid from, so you don't need to do anything. Depending on your bank or network, it can take a few working days to arrive.",
        ],
        slip: { heading: "Refund", number: jobId, stamp: { text: "Refunding", ink: "blue" }, rows: [{ label: "Paystack reference", value: String(d.reference ?? ""), code: true }], total: { label: "Amount", value: amount } },
        action: { label: "View booking", href: customerJob },
        reason: "You're getting this because you made a payment on Siesie.",
      };
    }
    case "verification_approved":
      return {
        subject: "You're verified on Siesie",
        preheader: "Your profile is live. Customers in your areas can now book you.",
        category: "account",
        title: "You're verified",
        greeting: hi(r),
        body: ["Your ID checks out. Your profile is now live, and customers in your areas can find and book you.", "Keep your prices, areas and availability up to date so the right requests come to you."],
        action: { label: "Review your profile", href: `${site}/work/profile` },
        reason: PRO_REASON,
      };
    case "verification_rejected":
      return {
        subject: "Your Siesie verification needs a fix",
        preheader: "We couldn't approve it yet. Here's what to change.",
        category: "account",
        title: "One fix and you're there",
        greeting: hi(r),
        body: ["We couldn't approve your verification yet. Here's what needs changing:"],
        note: d.note ? { by: "From the Siesie team", text: String(d.note) } : undefined,
        action: { label: "Fix and resubmit", href: `${site}/work` },
        after: ["Send it again from your Siesie dashboard and we'll review it as soon as it arrives."],
        reason: PRO_REASON,
      };
    case "team_invite": {
      const invitedEmail = String(d.email ?? "").trim();
      const invitedBy = firstName(d.invitedBy) || "A Siesie admin";
      const existing = d.alreadyHasAccount === true;
      const params = new URLSearchParams({
        ...(existing ? {} : { invite: "1" }),
        ...(invitedEmail ? { email: invitedEmail } : {}),
      });
      const href = `${site}/login${params.toString() ? `?${params}` : ""}`;
      return {
        subject: "You're invited to Siesie",
        preheader: existing
          ? `${invitedBy} gave your Siesie account early access.`
          : `${invitedBy} invited you to create your Siesie account for early access.`,
        category: "account",
        title: "You're invited to Siesie",
        greeting: hi(r),
        body: existing
          ? [
              `${invitedBy} has given your Siesie account early access during our private preview.`,
              "Sign in with your email address and password below to open the app.",
            ]
          : [
              `${invitedBy} has invited you to join Siesie during our private preview.`,
              [
                "Use the button below to create your account with ",
                { b: invitedEmail || "this email address" },
                ". Your account will have early access as soon as you sign up.",
              ],
            ],
        action: { label: existing ? "Sign in to Siesie" : "Create your account", href },
        after: ["If the button doesn't work, paste this link into your browser:", [{ a: href, href }]],
        reason: "You're getting this because a Siesie admin invited this address to the Siesie private preview.",
      };
    }
    case "waitlist_joined": {
      const city = String(d.city ?? "Ghana");
      const area = String(d.area ?? "").trim();
      const place = [area, city].filter(Boolean).join(", ");
      const isPro = d.role === "provider";
      return {
        subject: "You're on the Siesie waitlist",
        preheader: `We'll let you know as soon as Siesie opens in ${place}.`,
        category: "account",
        title: "You're on the list",
        greeting: hi(r),
        body: [
          `Thank you for joining the Siesie waitlist${place ? ` in ${place}` : ""}.`,
          isPro
            ? "Workers on the waitlist are invited to verify their Ghana Card first, so your profile is ready for the first customer bookings when we open in your area."
            : "We'll message you as soon as verified workers are ready for bookings in your area, and not before.",
        ],
        action: { label: "Visit Siesie", href: site },
        reason: "You're getting this because you joined the waitlist on siesie.app.",
      };
    }
    case "partner_approved": {
      const code = String(d.code ?? "").trim();
      const existing = d.alreadyHasAccount === true;
      return {
        subject: "You're a Siesie Partner Manager",
        preheader: `Your partner code is ${code}. Your link and your workers are on your partner page.`,
        category: "account",
        title: "Welcome, Partner Manager",
        greeting: hi(r),
        body: [
          [`We've approved ${String(d.businessName ?? "your business")} as the Siesie Partner Manager for ${String(d.area ?? "your area")}. Your partner code is `, { b: code }, "."],
          `You earn ${num(d.sharePct)}% of Siesie's commission each time a worker who joined with your link finishes a job and is paid.${num(d.bonusAmount) > 0 ? ` You also get a one-time bonus of ${money(d.bonusAmount)} for each of them who finishes ${money(d.bonusAfter)} of jobs.` : ""} It comes out of our commission, never out of the worker's pay.`,
          "Joining Siesie is free for workers. Please never charge anyone to register, verify or get jobs.",
          existing
            ? "Sign in with this email address to get your link and add the mobile money account we should pay."
            : "Create your account with this email address to get your link and add the mobile money account we should pay.",
        ],
        action: { label: existing ? "Open your partner page" : "Create your account", href: partnerSignIn(site, d) },
        reason: "You're getting this because you applied to be a Siesie Partner Manager.",
      };
    }
    case "partner_declined":
      return {
        subject: "Your Partner Manager application",
        preheader: "We can't take your application further at the moment.",
        category: "account",
        title: "Your Partner Manager application",
        greeting: hi(r),
        body: [
          `Thank you for applying to be a Siesie Partner Manager${d.businessName ? ` with ${d.businessName}` : ""}. We can't take your application further at the moment.`,
          [{ b: "Our reason: " }, String(d.reason ?? "")],
          "You're welcome to apply again if this changes.",
        ],
        action: { label: "About Partner Managers", href: `${site}/partner` },
        reason: "You're getting this because you applied to be a Siesie Partner Manager.",
      };
    case "partner_paid": {
      const jobs = num(d.jobs);
      const bonuses = num(d.bonuses);
      const what = [
        jobs > 0 ? `your share of ${jobs} finished ${jobs === 1 ? "job" : "jobs"} by the workers you brought to Siesie` : "",
        bonuses > 0 ? `${bonuses} worker ${bonuses === 1 ? "bonus" : "bonuses"}` : "",
      ].filter(Boolean).join(", plus ");
      return {
        subject: `${money(d.amount)} sent for your Partner Manager share`,
        preheader: `${money(d.amount)} is on its way to ${String(d.destination ?? "your mobile money account")}.`,
        category: "account",
        title: "Your share has been sent",
        greeting: hi(r),
        body: [
          [`We sent `, { b: money(d.amount) }, ` to ${String(d.destination ?? "your mobile money account")}. It is ${what}.`],
          ["Transaction ID: ", { b: String(d.reference ?? "") }],
        ],
        action: { label: "See your earnings", href: `${site}/partner/hub` },
        reason: "You're getting this because you're a Siesie Partner Manager.",
      };
    }
    case "missed_call": {
      const text = String(d.text ?? "You missed a call on Siesie.");
      const convId = String(d.conversationId ?? "").trim();
      const href = convId ? `${site}/messages/${encodeURIComponent(convId)}` : `${site}/messages`;
      return {
        subject: text,
        preheader: "Open Siesie to read messages or call back.",
        category: "booking",
        title: "Missed call",
        greeting: hi(r),
        body: [text, "Open your conversation in Siesie to send a message or call back."],
        action: { label: "Open conversation", href },
        reason: "You're getting this because someone called you in Siesie.",
      };
    }
    case "support_case_resolved": {
      const text = String(d.text ?? "Siesie support resolved your case.");
      return {
        subject: "Siesie support update",
        preheader: text,
        category: "account",
        title: "Your support case is resolved",
        greeting: hi(r),
        body: [text],
        action: { label: "Open Siesie Assistant", href: `${site}/messages/siesie` },
        reason: CUSTOMER_REASON,
      };
    }
    case "care_reminder": {
      const text = String(d.text ?? "Time to book your home service again.");
      return {
        subject: text,
        preheader: "Here's the home care reminder you asked for on Siesie.",
        category: "booking",
        title: "Home care reminder",
        greeting: hi(r),
        body: [text, "Open Siesie to rebook your trusted worker in a tap."],
        action: { label: "Open Siesie", href: `${site}/messages/siesie` },
        reason: "You're getting this because you asked for a home care reminder on Siesie.",
      };
    }
  }
  return null;
}

const gsmClean = (s: string) =>
  s
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/GH₵\s?/g, "GHS ")
    .replace(/₵/g, "GHS ")
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const ghs = (v: unknown) => `GHS ${num(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Concise 160-character GSM-7 SMS text for Arkesel delivery across all Siesie notification kinds.
 */
export function composeSms(kind: string, d: Record<string, any>, r: Recipient, site: string): string | null {
  const host = site.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const title = gsmClean(String(d.title ?? "your booking")).slice(0, 42);
  const jobId = String(d.jobId ?? "").trim();
  const cFirst = gsmClean(firstName(d.customerName) || "A customer");
  const wFirst = gsmClean(firstName(d.workerName) || "Your worker");
  const rFirst = gsmClean(firstName(r.name));
  const hiSms = rFirst ? `Hi ${rFirst}, ` : "";
  const customerUrl = jobId ? `${host}/jobs/${jobId}` : `${host}/jobs`;
  const proUrl = jobId ? `${host}/work/jobs/${jobId}` : `${host}/work`;

  let raw = "";
  switch (kind) {
    case "new_booking": {
      const area = gsmClean(String(d.area ?? ""));
      raw = `Siesie: ${hiSms}new job request from ${cFirst}${area ? ` in ${area}` : ""} (${title}). Send your quote: ${proUrl}`;
      break;
    }
    case "quote_received": {
      const amount = ghs(d.quote?.amount);
      raw = `Siesie: ${hiSms}${wFirst} quoted ${amount} for "${title}". Review & pay to confirm: ${customerUrl}`;
      break;
    }
    case "booking_declined":
      raw = `Siesie: ${hiSms}${wFirst} can't take "${title}". You haven't been charged. Find another worker: ${host}/search`;
      break;
    case "booking_cancelled":
      raw = `Siesie: ${hiSms}${cFirst} withdrew "${title}". No payment was made. See your jobs: ${host}/work/jobs`;
      break;
    case "payment_receipt": {
      const amount = ghs(d.payment?.amount);
      raw = `Siesie: Payment of ${amount} received for "${title}". Held in escrow until you confirm the work: ${customerUrl}`;
      break;
    }
    case "payment_secured": {
      const amount = ghs(d.payment?.amount);
      raw = `Siesie: ${cFirst} paid ${amount} for "${title}". Funds are held in escrow - you can start the job: ${proUrl}`;
      break;
    }
    case "work_completed":
      raw = `Siesie: ${wFirst} marked "${title}" complete. Please inspect and confirm to release payment: ${customerUrl}`;
      break;
    case "dispute_opened":
      raw = `Siesie: ${cFirst} reported an issue on "${title}". Payment is on hold. Add your response: ${proUrl}`;
      break;
    case "dispute_resolved": {
      const forCustomer = d.to !== "worker";
      raw = `Siesie: Dispute decision recorded for "${title}". View details: ${forCustomer ? customerUrl : proUrl}`;
      break;
    }
    case "payout_receipt": {
      const net = ghs(d.payout?.net);
      const dest = gsmClean(String(d.payout?.destination ?? "your account"));
      raw = `Siesie: Payout of ${net} sent to ${dest} for "${title}". Earnings: ${host}/work/earnings`;
      break;
    }
    case "refund_receipt": {
      const amount = ghs(d.refund?.amount);
      raw = `Siesie: Refund of ${amount} processed for "${title}". View booking: ${customerUrl}`;
      break;
    }
    case "payment_unapplied": {
      const amount = ghs(d.amount);
      raw = `Siesie: Your unapplied payment of ${amount} for "${title}" is being refunded in full: ${customerUrl}`;
      break;
    }
    case "verification_approved":
      raw = `Siesie: ${hiSms}your Ghana Card verification is approved! Your profile is now live to customers: ${host}/work`;
      break;
    case "verification_rejected":
      raw = `Siesie: ${hiSms}your verification needs a quick update before approval. Check details: ${host}/work`;
      break;
    case "team_invite": {
      const invitedEmail = String(d.email ?? "").trim();
      const existing = d.alreadyHasAccount === true;
      raw = existing
        ? `Siesie: ${hiSms}your Siesie account now has early access. Sign in at ${host}/login`
        : `Siesie: ${hiSms}you're invited to Siesie! Create your team account at ${host}/login?invite=1${invitedEmail ? `&email=${encodeURIComponent(invitedEmail)}` : ""}`;
      break;
    }
    case "waitlist_joined": {
      const city = gsmClean(String(d.city ?? "Ghana"));
      raw = `Siesie: ${hiSms}you're on the Siesie waitlist for ${city}! We'll message you as soon as early access opens near you. ${host}`;
      break;
    }
    case "partner_approved":
      raw = `Siesie: ${hiSms}you're approved as a Partner Manager. Your code: ${gsmClean(String(d.code ?? ""))}. Open ${host}/partner/hub with this email address.`;
      break;
    case "partner_paid":
      raw = `Siesie: ${ghs(d.amount)} sent for your Partner Manager share. Transaction ID ${gsmClean(String(d.reference ?? "")).slice(0, 40)}. ${host}/partner/hub`;
      break;
    case "missed_call": {
      const text = gsmClean(String(d.text ?? "You missed a call on Siesie"));
      raw = `Siesie: ${text}. Open Siesie to reply or call back: ${host}/messages`;
      break;
    }
    case "support_case_resolved": {
      const text = gsmClean(String(d.text ?? "Your support case has been resolved"));
      raw = `Siesie: ${text.slice(0, 110)} ${host}/messages/siesie`;
      break;
    }
    case "care_reminder": {
      const text = gsmClean(String(d.text ?? "Time to book your home service again"));
      raw = `Siesie: ${hiSms}${text}. Book in a tap: ${host}/messages/siesie`;
      break;
    }
    default:
      return null;
  }

  const cleaned = gsmClean(raw);
  return cleaned.length <= 160 ? cleaned : cleaned.slice(0, 157).trimEnd() + "...";
}
