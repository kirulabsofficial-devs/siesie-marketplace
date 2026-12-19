import type { ServiceId } from "../data/types";

/*
 * Simple Unified Siesie Loyalty & Referral Tiers:
 * - Member (0-1 bookings): Refer a friend for GH₵ 25 off, or finish 2 bookings to unlock GH₵ 25 off repeat jobs.
 * - Regular (2-4 bookings): Get GH₵ 25 off when you book again or refer a friend.
 * - Trusted (5+ bookings): Get GH₵ 25 off repeat bookings & priority pro response.
 */
export type Tier = "member" | "regular" | "trusted";
export const TIERS: Record<Tier, { label: string; from: number; what: string; perk: string }> = {
  member: {
    label: "Member",
    from: 0,
    what: "Welcome to Siesie.",
    perk: "Get GH₵ 25 off when you refer a friend, or finish 2 bookings to unlock GH₵ 25 off repeat jobs.",
  },
  regular: {
    label: "Regular",
    from: 2,
    what: "Workers see you're a Regular customer when you send a request.",
    perk: "Get GH₵ 25 off when you book again or refer a friend.",
  },
  trusted: {
    label: "Trusted",
    from: 5,
    what: "Workers see you're a Trusted customer, with five or more finished bookings.",
    perk: "Get GH₵ 25 off repeat bookings & referrals, plus priority worker matching.",
  },
};
export function tierFor(completed: number): { tier: Tier; label: string; next: { label: string; remaining: number } | null; perk: string } {
  const tier: Tier = completed >= TIERS.trusted.from ? "trusted" : completed >= TIERS.regular.from ? "regular" : "member";
  const next = tier === "member" ? TIERS.regular : tier === "regular" ? TIERS.trusted : null;
  return {
    tier,
    label: TIERS[tier].label,
    next: next ? { label: next.label, remaining: next.from - completed } : null,
    perk: TIERS[tier].perk,
  };
}

/**
 * One helpful next job after a finished one: work that often follows.
 * Covers all 20 Siesie home services so every completed booking suggests a relevant follow-up.
 */
export const NEXT_JOB: Partial<Record<ServiceId, { service: ServiceId; title: string; why: string }>> = {
  tiling: { service: "cleaning", title: "Post-work deep clean", why: "Tiling leaves fine dust everywhere. A cleaner can get the room back to normal." },
  painting: { service: "cleaning", title: "Post-work deep clean", why: "Paint jobs leave drips and dust. A cleaner can get the room back to normal." },
  roofing: { service: "cleaning", title: "Clean-up after the roof work", why: "Roof work leaves debris in the compound and gutters." },
  plumbing: { service: "maintenance", title: "Whole-home maintenance check", why: "While a worker is round, a handyman can check the rest: sockets, locks, leaks." },
  electrical: { service: "appliance_repair", title: "Check your appliances", why: "After electrical work, it's a good time to have appliances checked and serviced." },
  moving: { service: "handyman", title: "Furniture assembly", why: "New place? A furniture installer can put beds, wardrobes and shelves together." },
  interior_design: { service: "painting", title: "A fresh coat of paint", why: "A new look often starts with the walls." },
  cleaning: { service: "pest_control", title: "Preventive pest treatment", why: "A freshly deep-cleaned home is the ideal time to seal out pests for the season." },
  air_conditioning: { service: "electrical", title: "Breaker & voltage stability check", why: "Keep your serviced AC protected with a quick distribution board and stabilizer check." },
  appliance_repair: { service: "electrical", title: "Socket & surge protection check", why: "Faulty sockets often strain appliances. An electrician can test the circuit." },
  carpentry: { service: "painting", title: "Varnish & wall touch-up", why: "Finish off new woodwork or fitted cabinets with a clean coat of paint." },
  gardening: { service: "pest_control", title: "Outdoor compound pest barrier", why: "After trimming hedges and lawns, an outdoor treatment keeps mosquitoes and ants away." },
  pest_control: { service: "cleaning", title: "Sanitizing home clean", why: "After a pest treatment settles, a thorough clean refreshes every room." },
  security: { service: "electrical", title: "Backup power & lighting check", why: "Pair your CCTV or smart locks with reliable security lighting and wiring." },
  welding: { service: "painting", title: "Anti-rust coat & gate painting", why: "Protect fresh metalwork and gates from rust with a weatherproof finish." },
  handyman: { service: "cleaning", title: "Quick tidy-up & room refresh", why: "Once installations and mountings are done, a cleaner leaves the room spotless." },
  laundry: { service: "cleaning", title: "Bedroom & wardrobe deep clean", why: "Pair fresh laundry with a clean bedroom, mattress vacuum and wardrobe refresh." },
  beauty: { service: "photography", title: "Portrait or event photoshoot", why: "Looking your best? Book a verified photographer for your event or portraits." },
  photography: { service: "beauty", title: "At-home grooming & makeup", why: "Preparing for another shoot or event? Book an at-home beauty worker." },
  maintenance: { service: "air_conditioning", title: "Seasonal AC filter & gas service", why: "Round out your home maintenance by getting your air conditioners serviced." },
};
