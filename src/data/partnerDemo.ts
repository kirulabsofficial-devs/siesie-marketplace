import { normalizePhone } from "../lib/validation";
import { money, round2 } from "../lib/format";
import { siesieKeeps } from "../lib/partnerBonus";
import { isPartnerCode } from "../lib/workerReferrals";
import type { Db, MomoNetwork } from "./types";
import type { PartnerApplication, PartnerApplicationInput, PartnerHub, PartnerOverview, PartnerPayout } from "./partners";

/*
 * Partner Managers in the prototype: the same rules as migrations 202612190001 and
 * 202612190003, kept in this browser. Everyone here is a made-up sample. The live app never reads this file's data.
 */

const KEY = "siesie.partners.v2";
const DAY = 86400_000;

interface DemoPartner {
  id: string; code: string; userId?: string; name: string; email: string; phone: string; businessName: string;
  city: PartnerApplicationInput["city"]; area: string; status: "active" | "paused"; sharePct: number; bonusAmount: number; bonusAfter: number; payout?: PartnerPayout; joinedAt: string;
}
interface DemoPayment { id: string; partnerId: string; amount: number; jobs: number; bonuses: number; destination: string; reference: string; at: string }
interface DemoEarning { jobId: string; partnerId: string; workerId: string; commission: number; sharePct: number; amount: number; gross: number; at: string; paymentId?: string }
interface DemoBonus { workerId: string; partnerId: string; amount: number; after: number; at: string; paymentId?: string }
interface DemoState {
  sharePct: number; bonusAmount: number; bonusAfter: number; open: boolean;
  applications: PartnerApplication[]; partners: DemoPartner[]; payments: DemoPayment[]; earnings: DemoEarning[]; bonuses: DemoBonus[];
  workers: Record<string, { partnerId: string; at: string }>;
}

function seed(now = Date.now()): DemoState {
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const partner: DemoPartner = {
    id: "pm_ama", code: "PM-OWUSU7", userId: "c_ama", name: "Ama Owusu", email: "ama@example.com", phone: "0244123456",
    businessName: "Owusu Building Supplies", city: "Accra", area: "East Legon and Madina", status: "active", sharePct: 20, bonusAmount: 20, bonusAfter: 1000,
    payout: { network: "mtn", number: "0244123456", name: "Ama Owusu" }, joinedAt: ago(200),
  };
  return {
    sharePct: 20, bonusAmount: 20, bonusAfter: 1000, open: true,
    partners: [partner],
    workers: {
      w_yaw: { partnerId: partner.id, at: ago(180) }, w_selorm: { partnerId: partner.id, at: ago(150) },
      w_akosua: { partnerId: partner.id, at: ago(110) }, w_emmanuel: { partnerId: partner.id, at: ago(95) },
      w_nana: { partnerId: partner.id, at: ago(1) },
    },
    earnings: [], bonuses: [], payments: [],
    applications: [
      { id: "pa_1", name: "Daniel Tetteh", email: "daniel@example.com", phone: "0245550191", businessName: "Tetteh Hardware Enterprise", registrationNo: "C0045550191", city: "Tema", area: "Ashaiman", workersKnown: 30, note: "Plumbers and masons buy from my shop every week. I can help them sign up at the counter.", status: "new", createdAt: ago(0.2) },
      { id: "pa_2", name: "Mavis Appiah", email: "mavis@example.com", phone: "0205550192", businessName: "Appiah Printing Press", city: "Accra", area: "Dansoman", workersKnown: 12, status: "new", createdAt: ago(1.4) },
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

/** Adds the share, and any bonus, for each payout sent since the last look, as the database trigger does when a payout is sent. */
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
    s.earnings.push({ jobId: job.id, partnerId: partner.id, workerId: job.workerId, commission: job.payout.commission, sharePct: partner.sharePct, amount, gross: job.payout.gross, at });
    changed = true;
  }
  for (const [workerId, link] of Object.entries(s.workers)) {
    const partner = s.partners.find((p) => p.id === link.partnerId);
    if (!partner || partner.status !== "active" || partner.bonusAmount <= 0 || s.bonuses.some((b) => b.workerId === workerId)) continue;
    let finished = 0;
    const reached = s.earnings.filter((e) => e.workerId === workerId && e.amount > 0).sort((a, b) => a.at.localeCompare(b.at)).find((e) => (finished = round2(finished + e.gross)) >= partner.bonusAfter);
    if (!reached) continue;
    s.bonuses.push({ workerId, partnerId: partner.id, amount: partner.bonusAmount, after: partner.bonusAfter, at: reached.at });
    changed = true;
  }
  // The sample partner has been paid once already, for the older jobs.
  if (first && s.partners[0]?.id === "pm_ama") {
    const cutoff = new Date(Date.now() - 36 * DAY).toISOString();
    const old = s.earnings.filter((e) => e.at < cutoff && e.amount > 0);
    const oldBonuses = s.bonuses.filter((b) => b.at < cutoff);
    if (old.length) {
      const p = s.partners[0];
      s.payments.push({ id: "pp_1", partnerId: p.id, amount: round2([...old, ...oldBonuses].reduce((n, e) => n + e.amount, 0)), jobs: old.length, bonuses: oldBonuses.length, destination: destination(p.payout)!, reference: "MP261112.0914.B20417", at: new Date(Date.now() - 34 * DAY).toISOString() });
      [...old, ...oldBonuses].forEach((e) => { e.paymentId = "pp_1"; });
    }
  }
  if (changed) write();
  return s;
}

const NETWORKS: Record<MomoNetwork, string> = { mtn: "MTN MoMo", telecel: "Telecel Cash", airteltigo: "AirtelTigo Money" };
const destination = (p?: PartnerPayout) => (p ? `${NETWORKS[p.network]} ${p.number} (${p.name})` : undefined);
const unpaid = (rows: { partnerId: string; amount: number; paymentId?: string }[], id: string) => round2(rows.filter((e) => e.partnerId === id && !e.paymentId).reduce((n, e) => n + e.amount, 0));
const due = (s: DemoState, id: string) => round2(unpaid(s.earnings, id) + unpaid(s.bonuses, id));
const paid = (s: DemoState, id: string) => round2(s.payments.filter((p) => p.partnerId === id).reduce((n, p) => n + p.amount, 0));
const fail = (message: string): never => { throw new Error(message); };

export const demoProgramme = (db: Db) => ({ open: read().open, sharePct: read().sharePct, bonusAmount: read().bonusAmount, bonusAfter: read().bonusAfter, commissionPct: db.settings.commissionPct });

export function demoApply(input: PartnerApplicationInput): { status: "received" | "already" } {
  const s = read();
  if (!s.open) fail("Partner Manager applications are closed at the moment.");
  const email = input.email.trim().toLowerCase();
  const phone = normalizePhone(input.phone);
  if (s.applications.some((a) => a.status !== "declined" && (a.email === email || a.phone === phone))) return { status: "already" };
  s.applications.unshift({
    id: `pa_${Date.now()}`, name: input.name.trim(), email, phone, businessName: input.businessName.trim(), ...(input.registered ? { registrationNo: input.registrationNo.trim().toUpperCase() } : {}),
    city: input.city, area: input.area.trim(), ...(input.workersKnown ? { workersKnown: Number(input.workersKnown) } : {}), ...(input.note.trim() ? { note: input.note.trim() } : {}),
    status: "new", createdAt: new Date().toISOString(),
  });
  write();
  return { status: "received" };
}

function hub(db: Db, s: DemoState, p: DemoPartner): PartnerHub {
  const own = s.earnings.filter((e) => e.partnerId === p.id && e.amount > 0).sort((a, b) => b.at.localeCompare(a.at));
  const workerName = (id: string) => db.workers.find((w) => w.id === id)?.name ?? "A worker";
  const paidAt = (paymentId?: string) => s.payments.find((y) => y.id === paymentId)?.at ?? null;
  return {
    code: p.code, name: p.name, businessName: p.businessName, city: p.city, area: p.area, status: p.status, sharePct: p.sharePct, bonusAmount: p.bonusAmount, bonusAfter: p.bonusAfter, joinedAt: p.joinedAt,
    payout: p.payout ?? null, due: due(s, p.id), paid: paid(s, p.id), waitlisted: 0,
    workers: Object.entries(s.workers).filter(([, link]) => link.partnerId === p.id).flatMap(([id, link]) => {
      const w = db.workers.find((item) => item.id === id);
      const mine = own.filter((e) => e.workerId === id);
      const bonus = s.bonuses.find((b) => b.workerId === id && b.partnerId === p.id)?.amount ?? 0;
      return w ? [{ id, name: w.name, joinedAt: link.at, verification: w.verification, services: w.services, jobs: mine.length, finished: round2(mine.reduce((n, e) => n + e.gross, 0)), bonus, earned: round2(mine.reduce((n, e) => n + e.amount, bonus)) }] : [];
    }).sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)),
    earnings: own.map((e) => ({ worker: workerName(e.workerId), commission: e.commission, sharePct: e.sharePct, amount: e.amount, at: e.at, paidAt: paidAt(e.paymentId) })),
    bonuses: s.bonuses.filter((b) => b.partnerId === p.id).sort((a, b) => b.at.localeCompare(a.at)).map((b) => ({ worker: workerName(b.workerId), amount: b.amount, after: b.after, at: b.at, paidAt: paidAt(b.paymentId) })),
    payments: s.payments.filter((y) => y.partnerId === p.id).map(({ amount, jobs, bonuses, destination: to, reference, at }) => ({ amount, jobs, bonuses, destination: to, reference, at })).sort((a, b) => b.at.localeCompare(a.at)),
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
    sharePct: s.sharePct, bonusAmount: s.bonusAmount, bonusAfter: s.bonusAfter, commissionPct: db.settings.commissionPct, open: s.open,
    applications: structuredClone(s.applications).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    partners: s.partners.map((p) => {
      const ids = Object.entries(s.workers).filter(([, link]) => link.partnerId === p.id).map(([id]) => id);
      return {
        id: p.id, code: p.code, name: p.name, email: p.email, phone: p.phone, businessName: p.businessName, city: p.city, area: p.area, status: p.status, sharePct: p.sharePct, bonusAmount: p.bonusAmount, bonusAfter: p.bonusAfter,
        joinedAt: p.joinedAt, signedIn: Boolean(p.userId), destination: destination(p.payout) ?? null, workers: ids.length,
        verified: db.workers.filter((w) => ids.includes(w.id) && w.verification === "verified").length,
        jobs: s.earnings.filter((e) => e.partnerId === p.id && e.amount > 0).length, due: due(s, p.id), bonusDue: unpaid(s.bonuses, p.id), paid: paid(s, p.id),
      };
    }).sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)),
  };
}

type DemoTerms = { sharePct: number; bonusAmount: number; bonusAfter: number };
/** New terms from the admin's form, checked as the database does: the bonus has to fit inside what Siesie keeps. */
function terms(db: Db, input: Record<string, unknown>, now: DemoTerms): DemoTerms {
  const pick = (key: keyof DemoTerms) => (input[key] === undefined ? now[key] : round2(Number(input[key])));
  const next = { sharePct: pick("sharePct"), bonusAmount: pick("bonusAmount"), bonusAfter: pick("bonusAfter") };
  if (!(next.sharePct > 0 && next.sharePct <= 50)) fail("Set a share above 0% and up to 50% of Siesie's commission.");
  if (next.sharePct === now.sharePct && next.bonusAmount === now.bonusAmount && next.bonusAfter === now.bonusAfter) return next;
  if (!(next.bonusAmount >= 0 && next.bonusAmount <= 500)) fail("Set a bonus between GH₵ 0 and GH₵ 500.");
  if (!(next.bonusAfter >= 1 && next.bonusAfter <= 100000)) fail("Set the finished jobs a worker needs, between GH₵ 1 and GH₵ 100,000.");
  const keeps = siesieKeeps(next.bonusAfter, db.settings.commissionPct, next.sharePct);
  if (next.bonusAmount > keeps) fail(`Siesie keeps ${money(keeps)} from ${money(next.bonusAfter)} of jobs, so a ${money(next.bonusAmount)} bonus is too high. Lower the bonus, or ask for more finished jobs.`);
  return next;
}

/** What an admin does. Same checks, same words as siesie_partner_admin. */
export function demoAdmin(db: Db, action: "settings" | "approve" | "decline" | "update" | "pay", input: Record<string, unknown>) {
  if (db.session?.role !== "admin") fail("Admin access required.");
  const s = settle(db);
  const at = new Date().toISOString();
  if (action === "settings") { Object.assign(s, terms(db, input, s)); s.open = (input.open as boolean | undefined) ?? s.open; }
  else if (action === "approve" || action === "decline") {
    const a = s.applications.find((x) => x.id === input.applicationId) ?? fail("That application no longer exists.");
    if (a.status !== "new") fail("This application has already been answered.");
    if (action === "decline") {
      const reason = String(input.reason ?? "").trim();
      if (reason.length < 10) fail("Give a short reason. It is sent to the applicant.");
      Object.assign(a, { status: "declined", decisionNote: reason, decidedAt: at });
    } else {
      if (!a.registrationNo && input.verifiedOnWhatsApp !== true) fail("This applicant has no business certificate. Verify them on WhatsApp, then approve.");
      let code: string;
      do code = `PM-${crypto.randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`; while (s.partners.some((p) => p.code === code));
      Object.assign(a, { status: "approved", decidedAt: at, ...(a.registrationNo ? {} : { decisionNote: "No business certificate. Verified on WhatsApp." }) });
      s.partners.push({ id: `pm_${a.id}`, code, name: a.name, email: a.email, phone: a.phone, businessName: a.businessName, city: a.city, area: a.area, status: "active", sharePct: s.sharePct, bonusAmount: s.bonusAmount, bonusAfter: s.bonusAfter, joinedAt: at });
    }
  } else {
    const p = s.partners.find((x) => x.id === input.partnerId) ?? fail("That partner no longer exists.");
    if (action === "update") { Object.assign(p, terms(db, input, p)); p.status = (input.status as DemoPartner["status"] | undefined) ?? p.status; }
    else {
      const to = destination(p.payout) ?? fail(`${p.businessName} has not added their mobile money details yet.`);
      const owed = due(s, p.id);
      const reference = String(input.reference ?? "").trim();
      if (owed <= 0) fail("Nothing is due to this partner.");
      if (round2(Number(input.amount)) !== owed) fail("The amount due has changed. Check it before you record a payment.");
      if (reference.length < 4) fail("Enter the transaction ID of the payment you sent.");
      if (s.payments.some((y) => y.reference.toLowerCase() === reference.toLowerCase())) fail("That transaction ID is already recorded for another payment.");
      const open = s.earnings.filter((e) => e.partnerId === p.id && !e.paymentId && e.amount > 0);
      const openBonuses = s.bonuses.filter((b) => b.partnerId === p.id && !b.paymentId);
      const id = `pp_${Date.now()}`;
      s.payments.push({ id, partnerId: p.id, amount: owed, jobs: open.length, bonuses: openBonuses.length, destination: to, reference, at });
      [...open, ...openBonuses].forEach((e) => { e.paymentId = id; });
    }
  }
  write();
}
