import type { ServiceId } from "../data/types";

/*
 * Recognition tiers: Member, Regular, Trusted. No points, discounts or money: a tier is
 * recognition for finishing bookings, and pros see it on requests, so a regular customer's
 * request stands out.
 */
export type Tier = "member" | "regular" | "trusted";
export const TIERS: Record<Tier, { label: string; from: number; what: string }> = {
  member: { label: "Member", from: 0, what: "Welcome to Siesie." },
  regular: { label: "Regular", from: 2, what: "Pros see you're a Regular customer when you send a request." },
  trusted: { label: "Trusted", from: 5, what: "Pros see you're a Trusted customer, with five or more finished bookings." },
};
export function tierFor(completed: number): { tier: Tier; label: string; next: { label: string; remaining: number } | null } {
  const tier: Tier = completed >= TIERS.trusted.from ? "trusted" : completed >= TIERS.regular.from ? "regular" : "member";
  const next = tier === "member" ? TIERS.regular : tier === "regular" ? TIERS.trusted : null;
  return { tier, label: TIERS[tier].label, next: next ? { label: next.label, remaining: next.from - completed } : null };
}

/**
 * One helpful next job after a finished one: work that often follows. Shown as a single
 * quiet card, never more than one.
 */
export const NEXT_JOB: Partial<Record<ServiceId, { service: ServiceId; title: string; why: string }>> = {
  tiling: { service: "cleaning", title: "Post-work deep clean", why: "Tiling leaves fine dust everywhere. A cleaner can get the room back to normal." },
  painting: { service: "cleaning", title: "Post-work deep clean", why: "Paint jobs leave drips and dust. A cleaner can get the room back to normal." },
  roofing: { service: "cleaning", title: "Clean-up after the roof work", why: "Roof work leaves debris in the compound and gutters." },
  plumbing: { service: "maintenance", title: "Whole-home maintenance check", why: "While a pro is round, a handyman can check the rest: sockets, locks, leaks." },
  electrical: { service: "appliance_repair", title: "Check your appliances", why: "After electrical work, it's a good time to have appliances checked and serviced." },
  moving: { service: "handyman", title: "Furniture assembly", why: "New place? A furniture installer can put beds, wardrobes and shelves together." },
  interior_design: { service: "painting", title: "A fresh coat of paint", why: "A new look often starts with the walls." },
};
