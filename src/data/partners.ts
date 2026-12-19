import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { LIVE_BACKEND } from "./runtime";
import { getDb, useDb } from "./store";
import { requireSupabase } from "./supabase";
import { rpc } from "./supabaseStore";
import { demoAdmin, demoApply, demoMine, demoNewApplications, demoOverview, demoPayout, demoProgramme, subscribeDemoPartners } from "./partnerDemo";
import type { MomoNetwork, ServiceId, VerificationStatus } from "./types";

/*
 * Partner Managers: local businesses that bring workers onto Siesie and earn a share of our
 * commission on those workers' jobs. The rules live in the database (migrations 202612190001 and
 * 202612190003): who may apply, who a worker counts for, what is earned and what has been paid. The browser
 * only asks and shows. The prototype keeps its own sample copy (partnerDemo.ts).
 */

/** Paid once for each worker, when their finished jobs reach `bonusAfter` (GH₵). An amount of 0 means no bonus. */
export interface PartnerBonusTerms { bonusAmount: number; bonusAfter: number }
export interface PartnerProgramme extends PartnerBonusTerms { open: boolean; sharePct: number; commissionPct: number }
export interface PartnerApplicationInput {
  name: string; email: string; phone: string; businessName: string;
  /** Has a business certificate. Without one, `registrationNo` is ignored and an admin verifies them on WhatsApp. */
  registered: boolean; registrationNo: string;
  city: "Accra" | "Tema" | "Kumasi" | "Elsewhere"; area: string; workersKnown: string; note: string;
  hasOffice: boolean; hasSmartphone: boolean; freeForWorkers: boolean;
}
export interface PartnerApplication {
  id: string; name: string; email: string; phone: string; businessName: string;
  /** Missing when they have no business certificate. */
  registrationNo?: string; city: PartnerApplicationInput["city"]; area: string;
  workersKnown?: number; note?: string; status: "new" | "approved" | "declined"; decisionNote?: string; createdAt: string; decidedAt?: string;
}
export interface PartnerPayout { network: MomoNetwork; number: string; name: string }
export interface PartnerWorker {
  id: string; name: string; joinedAt: string; verification: VerificationStatus; services: ServiceId[]; jobs: number;
  /** What customers paid for this worker's jobs so far: it counts towards the bonus. */
  finished: number;
  /** The one-time bonus earned for this worker, or 0. */
  bonus: number;
  /** Share and bonus together. */
  earned: number;
}
export interface PartnerHub extends PartnerBonusTerms {
  code: string; name: string; businessName: string; city: string; area: string; status: "active" | "paused"; sharePct: number; joinedAt: string;
  payout: PartnerPayout | null; due: number; paid: number;
  /** Workers who joined the waitlist with this partner's link and have no account yet. */
  waitlisted: number;
  workers: PartnerWorker[];
  earnings: { worker: string; commission: number; sharePct: number; amount: number; at: string; paidAt: string | null }[];
  bonuses: { worker: string; amount: number; after: number; at: string; paidAt: string | null }[];
  payments: { amount: number; jobs: number; bonuses: number; destination: string; reference: string; at: string }[];
}
export interface MyPartner { partner: PartnerHub | null; application: { status: PartnerApplication["status"]; at: string } | null }
export interface PartnerRow extends PartnerBonusTerms {
  id: string; code: string; name: string; email: string; phone: string; businessName: string; city: string; area: string; status: "active" | "paused"; sharePct: number; joinedAt: string;
  signedIn: boolean; destination: string | null; workers: number; verified: number; jobs: number;
  /** Everything unpaid. `bonusDue` is the part of it that is bonuses. */
  due: number; bonusDue: number; paid: number;
}
export interface PartnerOverview extends PartnerBonusTerms { sharePct: number; commissionPct: number; open: boolean; applications: PartnerApplication[]; partners: PartnerRow[] }

// ── Applying ───────────────────────────────────────────────────────────────

export const partnerProgramme = async () => (LIVE_BACKEND ? rpc<PartnerProgramme>("siesie_partner_programme") : demoProgramme(getDb()));
export const applyAsPartner = async (input: PartnerApplicationInput, clientId: string) =>
  LIVE_BACKEND ? rpc<{ status: "received" | "already" }>("siesie_apply_partner", { input: { ...input, clientId } }) : demoApply(input);

// ── The partner's own page ─────────────────────────────────────────────────

export const myPartner = async () => (LIVE_BACKEND ? rpc<MyPartner>("siesie_partner", { action: "me", input: {} }) : demoMine(getDb()));
export const savePartnerPayout = async (payout: PartnerPayout) =>
  LIVE_BACKEND ? rpc<MyPartner>("siesie_partner", { action: "payout", input: { ...payout } }) : demoPayout(getDb(), payout);

// ── Admins ─────────────────────────────────────────────────────────────────

export const partnerOverview = async () => (LIVE_BACKEND ? rpc<PartnerOverview>("siesie_partner_admin", { action: "overview", input: {} }) : demoOverview(getDb()));
type AdminAction = "settings" | "approve" | "decline" | "update" | "pay";
async function admin(action: AdminAction, input: Record<string, unknown>) {
  if (!LIVE_BACKEND) return demoAdmin(getDb(), action, input);
  await rpc("siesie_partner_admin", { action, input });
  // Answers and payments email the partner: send now instead of waiting for the five-minute run.
  if (action === "approve" || action === "decline" || action === "pay") {
    await requireSupabase().functions.invoke("siesie-mail", { body: { action: "flush" } }).catch(() => null);
  }
}
export type PartnerTerms = PartnerBonusTerms & { sharePct: number };
export const savePartnerSettings = (settings: PartnerTerms & { open: boolean }) => admin("settings", { ...settings });
/** `verifiedOnWhatsApp` is required for an applicant who has no business certificate. */
export const approvePartner = (applicationId: string, verifiedOnWhatsApp: boolean) => admin("approve", { applicationId, verifiedOnWhatsApp });
export const declinePartner = (applicationId: string, reason: string) => admin("decline", { applicationId, reason });
export const updatePartner = (partnerId: string, patch: Partial<PartnerTerms> & { status?: "active" | "paused" }) => admin("update", { partnerId, ...patch });
export const payPartner = (partnerId: string, amount: number, reference: string) => admin("pay", { partnerId, amount, reference });

/** Applications waiting for an admin, for the navigation. Live: the unread notices that announced them. */
export function usePartnerQueue() {
  const demo = useSyncExternalStore(subscribeDemoPartners, () => (LIVE_BACKEND ? 0 : demoNewApplications()));
  const notices = useDb((d) => d.notices.filter((n) => !n.read && isPartnerNotice(n.text)).length);
  return LIVE_BACKEND ? notices : demo;
}
/** The database words every new-application notice this way (siesie_apply_partner). */
export const isPartnerNotice = (text: string) => text.startsWith("Partner application from ");
/** Notices for partners themselves: a worker joined with their link, a bonus was earned, or their share was sent. */
export const isPartnerHubNotice = (text: string) => text.endsWith(" joined Siesie with your partner link.") || text.startsWith("Your Partner Manager share of ") || /^You earned a GH₵ [\d,.]+ bonus: /.test(text);

/** Loads once, again when the person returns to the tab, and whenever `reload` is called. */
export function useRemote<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try { setData(await load()); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "That didn't load. Check your connection and try again."); }
    // `load` is a module function, the same on every render.
  }, []);
  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);
  return { data, error, reload, setData };
}
