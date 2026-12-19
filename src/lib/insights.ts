import type { Customer, Db, Feedback, FeedbackTag, Job, ServiceId, SupportCase, Worker } from "../data/types";

/*
 * Customer insights for the admin team, computed from what the platform already records:
 * bookings, reviews, Siesie Assistant's check-ins and support cases. Every figure can be
 * traced back to rows an admin can open; nothing is modelled or guessed.
 */

const DAY = 86_400_000;
/** Bookings someone paid for: the ones that count as using Siesie. */
const PAID: Job["status"][] = ["in_progress", "completed", "confirmed", "disputed", "closed"];
/** Bookings that finished. */
const DONE: Job["status"][] = ["confirmed", "closed"];
/** A customer with no booking in this long counts as inactive. */
export const INACTIVE_DAYS = 60;

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const daysSince = (iso: string, now: number) => Math.floor((now - Date.parse(iso)) / DAY);
const tally = <K extends string>(keys: readonly K[], values: (K | undefined)[]) => keys.map((key) => ({ key, count: values.filter((v) => v === key).length }));

export interface Satisfaction {
  /** From the check-ins: the stars customers gave Siesie Assistant. */
  averageRating: number | null;
  ratings: number;
  /** Stars 1–5: how many check-ins gave each. */
  distribution: { stars: number; count: number }[];
  happyShare: number | null;
  /** "Would you book the pro again?": Definitely, Maybe, No. */
  rebook: { key: "yes" | "maybe" | "no"; count: number }[];
  rebookYes: number | null;
  rebookNo: number | null;
  tidiness: { key: "spotless" | "mostly" | "needs_improvement"; count: number }[];
  priceClarity: { key: "clear" | "unclear" | "issue"; count: number }[];
  tags: { key: FeedbackTag; count: number }[];
  /** Public reviews on bookings, however they were given. */
  reviews: number;
  /** Check-ins finished, of those started. */
  conversationsDone: number;
  conversationsStarted: number;
}
/** A check-in an admin should look at: three stars or fewer, a reported problem, or written words read as unresolved. */
export interface FollowUp {
  feedback: Feedback;
  job: Job;
  /** Where the money is, which decides how soon someone should call. */
  money: "held" | "working" | "on_hold" | "released";
  /** Hours until a held payment releases on its own. */
  hoursLeft: number | null;
  openCase: SupportCase | null;
  reasons: string[];
}
export interface ProviderRow {
  worker: Worker;
  jobsDone: number;
  averageRating: number | null;
  reviews: number;
  /** Customers who booked this pro more than once, of all their customers. */
  repeatShare: number | null;
  /** Support cases and low check-ins about this pro. */
  complaints: number;
  wouldBookAgain: number | null;
}
export type Likelihood = "high" | "medium" | "low";
export interface CustomerRow {
  customer: Customer;
  bookings: number;
  lastBooking: string | null;
  daysSinceLast: number | null;
  favouriteService: ServiceId | null;
  lastRating: number | null;
  openComplaint: boolean;
  score: number;
  likelihood: Likelihood;
  /** Why the score is what it is, in plain words, strongest first. */
  reasons: string[];
}
export interface Insights {
  satisfaction: Satisfaction;
  followUps: FollowUp[];
  providers: ProviderRow[];
  customers: CustomerRow[];
  customerTotals: { total: number; booked: number; repeat: number; repeatShare: number | null; active: number; inactive: number; neverBooked: number; averageBookings: number | null; medianDaysBetween: number | null };
  services: { service: ServiceId; bookings: number }[];
  cases: { open: SupportCase[]; resolved: SupportCase[]; urgentOpen: number; medianHoursToResolve: number | null };
}

/**
 * How likely a customer is to book again, from what they actually did: how recently and
 * how often they booked, how the last job went, whether they said they'd rebook, and
 * whether a complaint is still open. A transparent points score, not a prediction model.
 */
export function returnScore(input: { daysSinceLast: number | null; bookings: number; lastRating: number | null; rebook: Feedback["answers"]["rebook"] | undefined; openComplaint: boolean }) {
  const parts: [number, string][] = [];
  const d = input.daysSinceLast;
  if (d === null) parts.push([0, "Hasn't booked yet"]);
  else if (d <= 30) parts.push([35, "Booked in the last month"]);
  else if (d <= INACTIVE_DAYS) parts.push([25, `Booked ${d} days ago`]);
  else if (d <= 120) parts.push([10, `Quiet for ${d} days`]);
  else parts.push([0, `Quiet for ${d} days`]);
  if (input.bookings >= 3) parts.push([30, `${input.bookings} bookings`]);
  else if (input.bookings === 2) parts.push([20, "Booked twice"]);
  else if (input.bookings === 1) parts.push([10, "One booking"]);
  if (input.lastRating !== null) parts.push(input.lastRating >= 5 ? [20, "Rated the last job 5 stars"] : input.lastRating === 4 ? [15, "Rated the last job 4 stars"] : input.lastRating === 3 ? [5, "Rated the last job 3 stars"] : [-10, `Rated the last job ${input.lastRating} star${input.lastRating === 1 ? "" : "s"}`]);
  if (input.rebook === "yes") parts.push([15, "Said they'd book the worker again"]);
  else if (input.rebook === "maybe") parts.push([5, "Might book the worker again"]);
  else if (input.rebook === "no") parts.push([-15, "Wants a different worker next time"]);
  if (input.openComplaint) parts.push([-20, "Has an open support case"]);
  const score = Math.max(0, Math.min(100, parts.reduce((s, [p]) => s + p, 0)));
  const likelihood: Likelihood = score >= 65 ? "high" : score >= 40 ? "medium" : "low";
  const reasons = [...parts].sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).map(([, r]) => r);
  return { score, likelihood, reasons };
}

const TAG_KEYS: FeedbackTag[] = ["communication", "clean", "on_time", "fair_price", "late", "incomplete", "mess"];
const moneyOf = (status: Job["status"]): FollowUp["money"] => status === "completed" ? "held" : status === "in_progress" ? "working" : status === "disputed" ? "on_hold" : "released";

export function computeInsights(db: Db, now = Date.now()): Insights {
  const feedback = db.feedback ?? [];
  const cases = db.supportCases ?? [];
  const reviewed = db.jobs.filter((j) => j.customerReview);
  const rated = feedback.filter((f) => f.rating);
  const rebookAnswers = feedback.map((f) => f.answers.rebook).filter(Boolean);

  const satisfaction: Satisfaction = {
    averageRating: mean(rated.map((f) => f.rating!)),
    ratings: rated.length,
    distribution: [5, 4, 3, 2, 1].map((stars) => ({ stars, count: rated.filter((f) => f.rating === stars).length })),
    happyShare: pct(rated.filter((f) => f.rating! >= 4).length, rated.length),
    rebook: tally(["yes", "maybe", "no"] as const, feedback.map((f) => f.answers.rebook)),
    rebookYes: pct(rebookAnswers.filter((v) => v === "yes").length, rebookAnswers.length),
    rebookNo: pct(rebookAnswers.filter((v) => v === "no").length, rebookAnswers.length),
    tidiness: tally(["spotless", "mostly", "needs_improvement"] as const, feedback.map((f) => f.answers.tidiness)),
    priceClarity: tally(["clear", "unclear", "issue"] as const, feedback.map((f) => f.answers.priceClarity)),
    tags: TAG_KEYS.map((key) => ({ key, count: feedback.filter((f) => f.answers.tags?.includes(key)).length })).sort((a, b) => b.count - a.count),
    reviews: reviewed.length,
    conversationsDone: feedback.filter((f) => f.status === "done").length,
    conversationsStarted: feedback.filter((f) => f.status !== "queued").length,
  };

  // Held payments first, soonest to release; then the rest, newest first.
  const followUps: FollowUp[] = feedback.flatMap((f) => {
    const job = db.jobs.find((j) => j.id === f.jobId);
    if (!job) return [];
    const a = f.answers;
    const reasons = [
      f.rating && f.rating <= 3 ? `${f.rating} star${f.rating === 1 ? "" : "s"}` : null,
      a.reported ? "Reported a problem" : null,
      a.flagged ? "Says it still isn't right" : null,
      a.priceClarity === "issue" ? "Issue with price" : null,
      a.tidiness === "needs_improvement" ? "Tidiness needs improvement" : null,
      a.rebook === "no" ? "Wants a different worker" : null,
    ].filter((r): r is string => !!r);
    const low = (f.rating !== undefined && f.rating <= 3) || a.reported || a.flagged;
    if (!low) return [];
    const money = moneyOf(job.status);
    const hoursLeft = money === "held" && job.confirmBy ? Math.max(0, Math.round((Date.parse(job.confirmBy) - now) / 3_600_000)) : null;
    return [{ feedback: f, job, money, hoursLeft, openCase: cases.find((c) => c.feedbackId === f.id && c.status === "open") ?? null, reasons }];
  }).sort((x, y) => (x.money === "held" ? 0 : 1) - (y.money === "held" ? 0 : 1) || (x.hoursLeft ?? 0) - (y.hoursLeft ?? 0) || y.feedback.updatedAt.localeCompare(x.feedback.updatedAt));

  const providers: ProviderRow[] = db.workers.map((worker) => {
    const theirs = db.jobs.filter((j) => j.workerId === worker.id);
    const done = theirs.filter((j) => DONE.includes(j.status));
    const ratings = theirs.filter((j) => j.customerReview).map((j) => j.customerReview!.rating);
    const byCustomer = new Map<string, number>();
    for (const j of theirs.filter((x) => PAID.includes(x.status))) byCustomer.set(j.customerId, (byCustomer.get(j.customerId) ?? 0) + 1);
    const theirRebook = feedback.filter((f) => f.workerId === worker.id).map((f) => f.answers.rebook).filter(Boolean);
    return {
      worker, jobsDone: done.length, averageRating: mean(ratings), reviews: ratings.length,
      repeatShare: pct([...byCustomer.values()].filter((n) => n > 1).length, byCustomer.size),
      complaints: cases.filter((c) => c.workerId === worker.id).length + followUps.filter((u) => u.feedback.workerId === worker.id && !cases.some((c) => c.feedbackId === u.feedback.id)).length,
      wouldBookAgain: pct(theirRebook.filter((v) => v === "yes").length, theirRebook.length),
    };
  }).filter((p) => p.jobsDone > 0 || p.complaints > 0)
    .sort((a, b) => b.complaints - a.complaints || (a.averageRating ?? 6) - (b.averageRating ?? 6) || b.jobsDone - a.jobsDone);

  const gaps: number[] = [];
  const customers: CustomerRow[] = db.customers.map((customer) => {
    const paid = db.jobs.filter((j) => j.customerId === customer.id && PAID.includes(j.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (let i = 1; i < paid.length; i++) gaps.push((Date.parse(paid[i].createdAt) - Date.parse(paid[i - 1].createdAt)) / DAY);
    const last = paid.at(-1) ?? null;
    const lastReviewed = [...paid].reverse().find((j) => j.customerReview);
    const lastFeedback = feedback.filter((f) => f.customerId === customer.id && f.answers.rebook).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const counts = new Map<ServiceId, number>();
    for (const j of paid) counts.set(j.service, (counts.get(j.service) ?? 0) + 1);
    const favouriteService = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const openComplaint = cases.some((c) => c.customerId === customer.id && c.status === "open");
    const daysSinceLast = last ? daysSince(last.createdAt, now) : null;
    const lastRating = lastReviewed?.customerReview?.rating ?? null;
    return { customer, bookings: paid.length, lastBooking: last?.createdAt ?? null, daysSinceLast, favouriteService, lastRating, openComplaint,
      ...returnScore({ daysSinceLast, bookings: paid.length, lastRating, rebook: lastFeedback?.answers.rebook, openComplaint }) };
  });

  const booked = customers.filter((c) => c.bookings > 0);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const serviceCounts = new Map<ServiceId, number>();
  for (const j of db.jobs.filter((x) => PAID.includes(x.status))) serviceCounts.set(j.service, (serviceCounts.get(j.service) ?? 0) + 1);
  const resolved = cases.filter((c) => c.status === "resolved" && c.resolvedAt);
  const hours = resolved.map((c) => (Date.parse(c.resolvedAt!) - Date.parse(c.createdAt)) / 3_600_000).sort((a, b) => a - b);

  return {
    satisfaction,
    followUps,
    providers,
    customers: booked.sort((a, b) => a.score - b.score || (b.daysSinceLast ?? 0) - (a.daysSinceLast ?? 0)),
    customerTotals: {
      total: customers.length, booked: booked.length,
      repeat: booked.filter((c) => c.bookings > 1).length,
      repeatShare: pct(booked.filter((c) => c.bookings > 1).length, booked.length),
      active: booked.filter((c) => (c.daysSinceLast ?? Infinity) <= INACTIVE_DAYS).length,
      inactive: booked.filter((c) => (c.daysSinceLast ?? 0) > INACTIVE_DAYS).length,
      neverBooked: customers.length - booked.length,
      averageBookings: mean(booked.map((c) => c.bookings)),
      medianDaysBetween: sortedGaps.length ? Math.round(sortedGaps[Math.floor(sortedGaps.length / 2)]) : null,
    },
    services: [...serviceCounts.entries()].map(([service, bookings]) => ({ service, bookings })).sort((a, b) => b.bookings - a.bookings),
    cases: {
      open: cases.filter((c) => c.status === "open").sort((a, b) => (a.urgency === b.urgency ? a.createdAt.localeCompare(b.createdAt) : a.urgency === "high" ? -1 : 1)),
      resolved: resolved.sort((a, b) => b.resolvedAt!.localeCompare(a.resolvedAt!)),
      urgentOpen: cases.filter((c) => c.status === "open" && c.urgency === "high").length,
      medianHoursToResolve: hours.length ? Math.round(hours[Math.floor(hours.length / 2)]) : null,
    },
  };
}
