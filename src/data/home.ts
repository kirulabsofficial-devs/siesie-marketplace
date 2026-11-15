import { refreshAssistant } from "./assistant";
import { LIVE_BACKEND } from "./runtime";
import {
  addTodoLocally, deleteTodoLocally, deliverDueRemindersLocally, getDb, refreshSession, saveProLocally, setReminderLocally, subscribe, updateTodoLocally, useDb,
} from "./store";
import { rpc } from "./supabaseStore";
import type { Cadence, CareReminder, Db, HomeTodo, Job, ServiceId, Worker } from "./types";

/*
 * Reasons to come back that cost nothing: the pros a customer already trusts, the jobs
 * they've noted down, reminders they asked for, and recognition for being a regular.
 * Live accounts go through siesie_home(); the prototype runs the same rules locally.
 */

async function home(action: string, input: Record<string, unknown>) {
  const result = await rpc<unknown>("siesie_home", { action, input });
  await refreshSession();
  return result;
}

export const savePro = (workerId: string, saved: boolean) => (LIVE_BACKEND ? home("save_pro", { workerId, saved }) : saveProLocally(workerId, saved));
export const addTodo = (title: string, service?: ServiceId) => (LIVE_BACKEND ? home("todo_add", { title, service: service ?? null }) : addTodoLocally(title, service));
export const updateTodo = (id: string, patch: { title?: string; service?: ServiceId | null; status?: "open" | "done" }) => (LIVE_BACKEND ? home("todo_update", { id, ...patch }) : updateTodoLocally(id, patch));
export const deleteTodo = (id: string) => (LIVE_BACKEND ? home("todo_delete", { id }) : deleteTodoLocally(id));
export const setReminder = (service: ServiceId, cadence: Cadence | null, workerId?: string, jobId?: string) =>
  (LIVE_BACKEND ? home("reminder_set", { service, cadence: cadence ?? "off", workerId: workerId ?? null, jobId: jobId ?? null }) : setReminderLocally(service, cadence, workerId, jobId));

/** Delivers reminders that fell due, once per sign-in. They land in the Siesie thread with a notice. */
async function deliverDue() {
  if (!LIVE_BACKEND) { deliverDueRemindersLocally(); return; }
  const delivered = await rpc<number>("siesie_home", { action: "due", input: {} });
  if (delivered > 0) { void refreshAssistant(); void refreshSession(); }
}
export function startHomeCare() {
  let doneFor: string | null = null;
  const run = () => {
    const s = getDb().session;
    if (s?.role !== "customer" || doneFor === s.userId) return;
    doneFor = s.userId;
    void deliverDue().catch(() => { doneFor = null; });
  };
  const changed = () => { doneFor = null; run(); };
  run();
  const unsubscribe = subscribe(run);
  window.addEventListener("siesie:account-changed", changed);
  return () => { unsubscribe(); window.removeEventListener("siesie:account-changed", changed); };
}

const FINISHED: Job["status"][] = ["confirmed", "closed"];
/** When the work was signed off: confirmed, else marked done, else booked. */
export const finishedAt = (j: Job) => j.confirmedAt ?? j.completedAt ?? j.createdAt;
const mine = <T extends { customerId?: string }>(rows: T[] | undefined, me: string | undefined) => (rows ?? []).filter((r) => !r.customerId || r.customerId === me);

/** A pro the customer has used or saved, with what they last did together. */
export interface TrustedPro { worker: Worker; saved: boolean; lastJob: Job | null; lastRating: number | null; jobs: number }

/** The signed-in customer's pros (saved first, then by last booking), to-dos and reminders. */
export function useMyHome() {
  return useDb((d) => myHome(d));
}
export function myHome(d: Db) {
  const me = d.session?.role === "customer" ? d.session.userId : undefined;
  const saved = new Set(mine(d.savedPros, me).map((s) => s.workerId));
  const finished = d.jobs.filter((j) => j.customerId === me && FINISHED.includes(j.status)).sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)));
  const ids = [...new Set([...saved, ...finished.map((j) => j.workerId)])];
  const pros: TrustedPro[] = ids.flatMap((id) => {
    const worker = d.workers.find((w) => w.id === id && w.verification === "verified");
    if (!worker) return [];
    const theirs = finished.filter((j) => j.workerId === id);
    return [{ worker, saved: saved.has(id), lastJob: theirs[0] ?? null, lastRating: theirs.find((j) => j.customerReview)?.customerReview?.rating ?? null, jobs: theirs.length }];
  }).sort((a, b) => Number(b.saved) - Number(a.saved) || (b.lastJob ? finishedAt(b.lastJob) : "").localeCompare(a.lastJob ? finishedAt(a.lastJob) : ""));
  const customer = d.customers.find((c) => c.id === me);
  return {
    me,
    pros,
    saved,
    todos: mine(d.todos, me) as HomeTodo[],
    reminders: (mine(d.reminders, me) as CareReminder[]).sort((a, b) => a.nextDue.localeCompare(b.nextDue)),
    completed: customer?.completedBookings ?? finished.length,
    lastFinished: finished[0] ?? null,
  };
}

/** "Book again" in two taps: the booking form opens filled in from the last job with this pro. */
export const bookAgainHref = (p: TrustedPro) => `/book/${p.worker.id}${p.lastJob ? `?again=${encodeURIComponent(p.lastJob.id)}` : ""}`;
