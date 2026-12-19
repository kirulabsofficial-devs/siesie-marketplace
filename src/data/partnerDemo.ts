import { normalizePhone } from "../lib/validation";
import { round2 } from "../lib/format";
import { isPartnerCode } from "../lib/workerReferrals";
import type { Db, MomoNetwork } from "./types";
import type { PartnerApplication, PartnerApplicationInput, PartnerHub, PartnerOverview, PartnerPayout } from "./partners";

/*
 * Partner Managers in the prototype: the same rules as migration 202612190001, kept in this
 * browser. Everyone here is a made-up sample. The live app never reads this file's data.
 */

const KEY = "siesie.partners.v1";
const DAY = 86400_000;

interface DemoPartner {
  id: string; code: string; userId?: string; name: string; email: string; phone: string; businessName: string;
  city: PartnerApplicationInput["city"]; area: string; status: "active" | "paused"; sharePct: number; payout?: PartnerPayout; joinedAt: string;
}
interface DemoPayment { id: string; partnerId: string; amount: number; jobs: number; destination: string; reference: string; at: string }
interface DemoEarning { jobId: string; partnerId: string; workerId: string; commission: number; sharePct: number; amount: number; at: string; paymentId?: string }
interface DemoState {
  sharePct: number; open: boolean;
  applications: PartnerApplication[]; partners: DemoPartner[]; payments: DemoPayment[]; earnings: DemoEarning[];
  workers: Record<string, { partnerId: string; at: string }>;
}

function seed(now = Date.now()): DemoState {
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const partner: DemoPartner = {
    id: "pm_ama", code: "PM-OWUSU7", userId: "c_ama", name: "Ama Owusu", email: "ama@example.com", phone: "0244123456",
    businessName: "Owusu Building Supplies", city: "Accra", area: "East Legon and Madina", status: "active", sharePct: 20,
    payout: { network: "mtn", number: "0244123456", name: "Ama Owusu" }, joinedAt: ago(200),
  };
  return {
    sharePct: 20, open: true,
    partners: [partner],
    workers: {
      w_yaw: { partnerId: partner.id, at: ago(180) }, w_selorm: { partnerId: partner.id, at: ago(150) },
      w_akosua: { partnerId: partner.id, at: ago(110) }, w_emmanuel: { partnerId: partner.id, at: ago(95) },
      w_nana: { partnerId: partner.id, at: ago(1) },
    },
    earnings: [], payments: [],
    applications: [
      { id: "pa_1", name: "Daniel Tetteh", email: "daniel@example.com", phone: "0245550191", businessName: "Tetteh Hardware Enterprise", registrationNo: "C0045550191", city: "Tema", area: "Ashaiman", workersKnown: 30, note: "Plumbers and masons buy from my shop every week. I can help them sign up at the counter.", status: "new", createdAt: ago(0.2) },
      { id: "pa_2", name: "Mavis Appiah", email: "mavis@example.com", phone: "0205550192", businessName: "Appiah Printing Press", registrationNo: "BN205550192", city: "Accra", area: "Dansoman", workersKnown: 12, status: "new", createdAt: ago(1.4) },
      { id: "pa_0", name: partner.name, email: partner.email, phone: partner.phone, businessName: partner.businessName, registrationNo: "C0024412345", city: partner.city, area: partner.area, status: "approved", createdAt: ago(204), decidedAt: ago(200) },
    ],
  };
}

let state: DemoState | null = null;
function read(): DemoState {
  if (state) return state;
  try { const raw = localStorage.getItem(KEY); if (raw) state = JSON.parse(raw) as DemoState; } catch { /* a fresh sample is fine */ }
  return (state ??= seed());
}
const listeners = new Set<() => void>();
function write() {
  try { localStorage.setItem(KEY, JSON.stringify(read())); } catch { /* kept in memory for this visit */ }
  listeners.forEach((fn) => fn());
}
export const subscribeDemoPartners = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const demoNewApplications = () => read().applications.filter((a) => a.status === "new").length;
export function resetPartnerDemo() {
  state = seed();
  try { localStorage.removeItem(KEY); } catch { /* storage may be disabled */ }
  listeners.forEach((fn) => fn());
}

/** Credits a newly registered worker to the partner whose code they used. Returns the partner's account to notify. */
export function creditDemoPartner(code: string, workerId: string, phone: string): string | undefined {
  if (!isPartnerCode(code)) return undefined;
  const s = read();
  const partner = s.partners.find((p) => p.code === code && p.status === "active");
  if (!partner || s.workers[workerId] || partner.userId === workerId || partner.phone === phone) return undefined;
  s.workers[workerId] = { partnerId: partner.id, at: new Date().toISOString() };
  write();
  return partner.userId;
}

/** Adds a share for each payout sent since the last look, as the database trigger does when a payout is sent. */
function settle(db: Db) {
  const s = read();
  const first = !s.earnings.length && !s.payments.length;
  let changed = false;
  for (const job of db.jobs) {
    const link = s.workers[job.workerId];
    if (!link || job.payout?.status !== "sent" || s.earnings.some((e) => e.jobId === job.id)) continue;
    const partner = s.partners.find((p) => p.id === link.partnerId);
    const at = job.payout.sentAt ?? job.createdAt;
    if (!partner || at < link.at) continue;
    // Jobs paid while a partner is paused are noted at zero, so they are never picked up later.
    const amount = partner.status === "active" ? round2(job.payout.commission * partner.sharePct / 100) : 0;
    s.earnings.push({ jobId: job.id, partnerId: partner.id, workerId: job.workerId, commission: job.payout.commission, sharePct: partner.sharePct, amount, at });
    changed = true;
  }
  // The sample partner has been paid once already, for the older jobs.
  if (first && s.partners[0]?.id === "pm_ama") {
    const cutoff = new Date(Date.now() - 36 * DAY).toISOString();
    const old = s.earnings.filter((e) => e.at < cutoff && e.amount > 0);
    if (old.length) {
      const p = s.partners[0];
      s.payments.push({ id: "pp_1", partnerId: p.id, amount: round2(old.reduce((n, e) => n + e.amount, 0)), jobs: old.length, destination: destination(p.payout)!, reference: "MP261112.0914.B20417", at: new Date(Date.now() - 34 * DAY).toISOString() });
      old.forEach((e) => { e.paymentId = "pp_1"; });
    }
  }
  if (changed) write();
  return s;
}

const NETWORKS: Record<MomoNetwork, string> = { mtn: "MTN MoMo", telecel: "Telecel Cash", airteltigo: "AirtelTigo Money" };
const destination = (p?: PartnerPayout) => (p ? `${NETWORKS[p.network]} ${p.number} (${p.name})` : undefined);
const due = (s: DemoState, id: string) => round2(s.earnings.filter((e) => e.partnerId === id && !e.paymentId).reduce((n, e) => n + e.amount, 0));
const paid = (s: DemoState, id: string) => round2(s.payments.filter((p) => p.partnerId === id).reduce((n, p) => n + p.amount, 0));
const fail = (message: string): never => { throw new Error(message); };

export const demoProgramme = (db: Db) => ({ open: read().open, sharePct: read().sharePct, commissionPct: db.settings.commissionPct });

export function demoApply(input: PartnerApplicationInput): { status: "received" | "already" } {
  const s = read();
  if (!s.open) fail("Partner Manager applications are closed at the moment.");
  const email = input.email.trim().toLowerCase();
  const phone = normalizePhone(input.phone);
  if (s.applications.some((a) => a.status !== "declined" && (a.email === email || a.phone === phone))) return { status: "already" };
  s.applications.unshift({
    id: `pa_${Date.now()}`, name: input.name.trim(), email, phone, businessName: input.businessName.trim(), registrationNo: input.registrationNo.trim().toUpperCase(),
    city: input.city, area: input.area.trim(), ...(input.workersKnown ? { workersKnown: Number(input.workersKnown) } : {}), ...(input.note.trim() ? { note: input.note.trim() } : {}),
    status: "new", createdAt: new Date().toISOString(),
  });
  write();
  return { status: "received" };
}

function hub(db: Db, s: DemoState, p: DemoPartner): PartnerHub {
  const own = s.earnings.filter((e) => e.partnerId === p.id && e.amount > 0).sort((a, b) => b.at.localeCompare(a.at));
  return {
    code: p.code, name: p.name, businessName: p.businessName, city: p.city, area: p.area, status: p.status, sharePct: p.sharePct, joinedAt: p.joinedAt,
    payout: p.payout ?? null, due: due(s, p.id), paid: paid(s, p.id), waitlisted: 0,
    workers: Object.entries(s.workers).filter(([, link]) => link.partnerId === p.id).flatMap(([id, link]) => {
      const w = db.workers.find((item) => item.id === id);
      const mine = own.filter((e) => e.workerId === id);
      return w ? [{ id, name: w.name, joinedAt: link.at, verification: w.verification, services: w.services, jobs: mine.length, earned: round2(mine.reduce((n, e) => n + e.amount, 0)) }] : [];
    }).sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)),
    earnings: own.map((e) => ({ worker: db.workers.find((w) => w.id === e.workerId)?.name ?? "A worker", commission: e.commission, sharePct: e.sharePct, amount: e.amount, at: e.at, paidAt: s.payments.find((y) => y.id === e.paymentId)?.at ?? null })),
    payments: s.payments.filter((y) => y.partnerId === p.id).map(({ amount, jobs, destination: to, reference, at }) => ({ amount, jobs, destination: to, reference, at })).sort((a, b) => b.at.localeCompare(a.at)),
  };
}

/** The signed-in account's partner, matched the first time by phone number (the prototype has no emails). */
function minePartner(db: Db, s: DemoState) {
  const userId = db.session?.userId;
  const phone = normalizePhone([...db.customers, ...db.workers].find((x) => x.id === userId)?.phone);
  const p = s.partners.find((x) => x.userId === userId) ?? s.partners.find((x) => !x.userId && x.phone === phone);
  if (p && userId && !p.userId) { p.userId = userId; write(); }
  return { p, phone };
}
export function demoMine(db: Db) {
  const s = settle(db);
  const { p, phone } = minePartner(db, s);
  if (p) return { partner: hub(db, s, p), application: null };
  const a = s.applications.find((x) => x.phone === phone);
  return { partner: null, application: a ? { status: a.status, at: a.createdAt } : null };
}
export function demoPayout(db: Db, payout: PartnerPayout) {
  const s = settle(db);
  const { p } = minePartner(db, s);
  if (!p) return fail("This account is not a Partner Manager account.");
  p.payout = { network: payout.network, number: normalizePhone(payout.number), name: payout.name.trim() };
  write();
  return { partner: hub(db, s, p), application: null };
}

export function demoOverview(db: Db): PartnerOverview {
  const s = settle(db);
  return {
    sharePct: s.sharePct, open: s.open,
    applications: structuredClone(s.applications).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    partners: s.partners.map((p) => {
      const ids = Object.entries(s.workers).filter(([, link]) => link.partnerId === p.id).map(([id]) => id);
      return {
        id: p.id, code: p.code, name: p.name, email: p.email, phone: p.phone, businessName: p.businessName, city: p.city, area: p.area, status: p.status, sharePct: p.sharePct,
        joinedAt: p.joinedAt, signedIn: Boolean(p.userId), destination: destination(p.payout) ?? null, workers: ids.length,
        verified: db.workers.filter((w) => ids.includes(w.id) && w.verification === "verified").length,
        jobs: s.earnings.filter((e) => e.partnerId === p.id && e.amount > 0).length, due: due(s, p.id), paid: paid(s, p.id),
      };
    }).sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)),
  };
}

/** What an admin does. Same checks, same words as siesie_partner_admin. */
export function demoAdmin(db: Db, action: "settings" | "approve" | "decline" | "update" | "pay", input: Record<string, unknown>) {
  if (db.session?.role !== "admin") fail("Admin access required.");
  const s = settle(db);
  const share = input.sharePct === undefined ? undefined : round2(Number(input.sharePct));
  if (share !== undefined && !(share > 0 && share <= 50)) fail("Set a share above 0% and up to 50% of Siesie's commission.");
  const at = new Date().toISOString();
  if (action === "settings") { s.sharePct = share ?? s.sharePct; s.open = (input.open as boolean | undefined) ?? s.open; }
  else if (action === "approve" || action === "decline") {
    const a = s.applications.find((x) => x.id === input.applicationId) ?? fail("That application no longer exists.");
    if (a.status !== "new") fail("This application has already been answered.");
    if (action === "decline") {
      const reason = String(input.reason ?? "").trim();
      if (reason.length < 10) fail("Give a short reason. It is sent to the applicant.");
      Object.assign(a, { status: "declined", decisionNote: reason, decidedAt: at });
    } else {
      let code: string;
      do code = `PM-${crypto.randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`; while (s.partners.some((p) => p.code === code));
      Object.assign(a, { status: "approved", decidedAt: at });
      s.partners.push({ id: `pm_${a.id}`, code, name: a.name, email: a.email, phone: a.phone, businessName: a.businessName, city: a.city, area: a.area, status: "active", sharePct: s.sharePct, joinedAt: at });
    }
  } else {
    const p = s.partners.find((x) => x.id === input.partnerId) ?? fail("That partner no longer exists.");
    if (action === "update") { p.sharePct = share ?? p.sharePct; p.status = (input.status as DemoPartner["status"] | undefined) ?? p.status; }
    else {
      const to = destination(p.payout) ?? fail(`${p.businessName} has not added their mobile money details yet.`);
      const owed = due(s, p.id);
      const reference = String(input.reference ?? "").trim();
      if (owed <= 0) fail("Nothing is due to this partner.");
      if (round2(Number(input.amount)) !== owed) fail("The amount due has changed. Check it before you record a payment.");
      if (reference.length < 4) fail("Enter the transaction ID of the payment you sent.");
      if (s.payments.some((y) => y.reference.toLowerCase() === reference.toLowerCase())) fail("That transaction ID is already recorded for another payment.");
      const open = s.earnings.filter((e) => e.partnerId === p.id && !e.paymentId && e.amount > 0);
      const id = `pp_${Date.now()}`;
      s.payments.push({ id, partnerId: p.id, amount: owed, jobs: open.length, destination: to, reference, at });
      open.forEach((e) => { e.paymentId = id; });
    }
  }
  write();
}
