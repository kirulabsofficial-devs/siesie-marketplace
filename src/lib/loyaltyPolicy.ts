import type { BookingFrequency, Customer, Job, ServiceId } from "../data/types";
import { tierFor, type Tier } from "./tiers";
import { round2 } from "./format";

/**
 * Simple Unified Siesie Loyalty & Referral Policy:
 * One easy rule for every customer:
 * - Refer a friend -> Your friend gets GH₵ 25 off their first booking, and you get GH₵ 25 off yours.
 * - Book again (Regular/Trusted or Recurring Plan) -> Get GH₵ 25 off your repeat booking.
 * - Protected by Siesie Escrow + 48-hour workmanship warranty.
 */

export const REWARD_CEDIS = 25;
export const MIN_ORDER_FOR_REWARD_CEDIS = 120;

export interface LoyaltyPolicyBreakdown {
  tier: Tier;
  tierLabel: string;
  isRepeatWithWorker: boolean;
  isRecurringPlan: boolean;
  frequency: BookingFrequency;
  visitsPerCycle: number;
  rewardCedis: number;
  minOrderCedis: number;
  discountCedis: number;
  payableCedis: number;
  warrantyHours: number;
  headline: string;
  perks: string[];
}

export const FREQUENCY_META: Record<
  BookingFrequency,
  { label: string; short: string; defaultVisits: number; cycleLabel: string; badge?: string }
> = {
  once: {
    label: "One-time job",
    short: "Single visit",
    defaultVisits: 1,
    cycleLabel: "Single escrow payment",
  },
  daily: {
    label: "Daily maintenance (Mon–Fri / 7 days)",
    short: "Daily maintenance",
    defaultVisits: 5,
    cycleLabel: "Weekly escrow · 1 check-in per week",
    badge: "GH₵ 25 off weekly plan",
  },
  weekly: {
    label: "Weekly schedule (1–3 days/week)",
    short: "Weekly plan",
    defaultVisits: 2,
    cycleLabel: "Weekly escrow · Auto backup worker",
    badge: "GH₵ 25 off plan",
  },
  biweekly: {
    label: "Every 2 weeks",
    short: "Bi-weekly care",
    defaultVisits: 1,
    cycleLabel: "Per-visit escrow · Priority slot",
    badge: "GH₵ 25 repeat reward",
  },
  monthly: {
    label: "Monthly maintenance",
    short: "Monthly care",
    defaultVisits: 1,
    cycleLabel: "Monthly escrow · Priority slot",
    badge: "GH₵ 25 repeat reward",
  },
};

export const RECURRING_FRIENDLY_SERVICES: ServiceId[] = [
  "cleaning",
  "gardening",
  "laundry",
  "air_conditioning",
  "pest_control",
  "maintenance",
  "beauty",
  "plumbing",
  "electrical",
  "appliance_repair",
];

export function evaluateLoyaltyPolicy(input: {
  completedBookings: number;
  isRepeatWithWorker?: boolean;
  frequency?: BookingFrequency;
  visitsPerCycle?: number;
  quoteAmount?: number;
}): LoyaltyPolicyBreakdown {
  const { tier, label: tierLabel } = tierFor(input.completedBookings);
  const frequency: BookingFrequency = input.frequency ?? "once";
  const isRecurringPlan = frequency !== "once";
  const isRepeatWithWorker = Boolean(input.isRepeatWithWorker);
  const visitsPerCycle =
    input.visitsPerCycle && input.visitsPerCycle > 0
      ? input.visitsPerCycle
      : FREQUENCY_META[frequency].defaultVisits;

  const rawAmount = input.quoteAmount ?? 0;
  const eligible = isRepeatWithWorker || isRecurringPlan || tier !== "member";
  const discountCedis = eligible && rawAmount >= MIN_ORDER_FOR_REWARD_CEDIS ? REWARD_CEDIS : 0;
  const payableCedis = Math.max(0, round2(rawAmount - discountCedis));
  const warrantyHours = 48;

  const headline = eligible
    ? `GH₵ ${REWARD_CEDIS} Loyalty & Referral Reward active on this booking`
    : `Refer a friend or complete 2 bookings to get GH₵ ${REWARD_CEDIS} off`;

  const perks: string[] = [
    `Get GH₵ ${REWARD_CEDIS} off when you refer a friend or book again`,
    `48-hour Siesie Escrow warranty: money only moves when the work is done`,
    isRecurringPlan
      ? `Weekly escrow cycle (${visitsPerCycle} visit${visitsPerCycle === 1 ? "" : "s"}/week): confirm once a week and skip a day anytime`
      : `Digital receipt and home service record saved automatically`,
  ];

  return {
    tier,
    tierLabel,
    isRepeatWithWorker,
    isRecurringPlan,
    frequency,
    visitsPerCycle,
    rewardCedis: REWARD_CEDIS,
    minOrderCedis: MIN_ORDER_FOR_REWARD_CEDIS,
    discountCedis,
    payableCedis,
    warrantyHours,
    headline,
    perks,
  };
}

/** Deterministic, human-friendly referral code for a customer ("AMA-EAST-25"). */
export function customerReferralCode(customer: Pick<Customer, "id" | "name" | "area">) {
  const first = (customer.name.trim().split(/\s+/)[0] || "SIESIE").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6);
  const area = (customer.area || "GH").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
  const suffix = customer.id.replace(/[^a-zA-Z0-9]/g, "").slice(-2).toUpperCase() || "25";
  return `${first}-${area}-${suffix}`;
}

/** Deterministic warranty certificate number for an escrow-protected booking. */
export function jobWarrantyCertificateId(job: Pick<Job, "id">) {
  return `WRT-${job.id.replace(/^SS-/, "")}`;
}
