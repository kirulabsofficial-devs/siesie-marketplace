import { useEffect, useSyncExternalStore } from "react";
import type { Answer } from "../../supabase/functions/_shared/assistant";
import type { AssistantMessage, Feedback } from "./types";
import { LIVE_BACKEND } from "./runtime";
import { answerFeedbackLocally, askPaymentsLocally, getDb, markFeedbackReadLocally, messageAssistantLocally, refreshSession, reportProblemLocally, useDb } from "./store";
import { requireSupabase } from "./supabase";
import { rpc } from "./supabaseStore";

/*
 * The customer's Siesie Assistant thread: check-ins after each job, payment questions,
 * problem reports and free text. Live accounts read it with siesie_assistant('thread') and
 * write through the siesie-assistant Edge Function (where Claude reads written answers).
 * The prototype keeps it in the browser store and runs the same rules locally.
 */

export interface AssistantThread {
  messages: AssistantMessage[];
  /** Conversations still open or waiting their turn. */
  feedback: Pick<Feedback, "id" | "jobId" | "workerId" | "status" | "step" | "rating">[];
}
interface LiveState { thread: AssistantThread | null; loading: boolean; error: string }

let live: LiveState = { thread: null, loading: false, error: "" };
const listeners = new Set<() => void>();
const setLive = (patch: Partial<LiveState>) => { live = { ...live, ...patch }; listeners.forEach((fn) => fn()); };
const useLive = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => live);

/** Fetches a live customer's thread. Quiet on failure after the first load: the last copy stays. */
export async function refreshAssistant() {
  if (!LIVE_BACKEND || getDb().session?.role !== "customer") return;
  if (!live.thread) setLive({ loading: true });
  try { setLive({ thread: await rpc<AssistantThread>("siesie_assistant", { action: "thread" }), loading: false, error: "" }); }
  catch (error) { setLive({ loading: false, error: live.thread ? "" : (error as Error).message }); }
}

/**
 * Keeps a live customer's thread fresh: on sign-in, every 30 seconds while the page is
 * visible, and when they come back to it. Prototype threads update with the store.
 */
export function startAssistantSync() {
  if (!LIVE_BACKEND) return () => {};
  const tick = () => { if (document.visibilityState === "visible") void refreshAssistant(); };
  const changed = () => { live = { thread: null, loading: false, error: "" }; listeners.forEach((fn) => fn()); void refreshAssistant(); };
  void refreshAssistant();
  const timer = setInterval(tick, 30_000);
  window.addEventListener("focus", tick);
  window.addEventListener("siesie:account-changed", changed);
  return () => { clearInterval(timer); window.removeEventListener("focus", tick); window.removeEventListener("siesie:account-changed", changed); };
}

/** The thread to show: live from the server, prototype from the store. */
export function useAssistantThread(): { thread: AssistantThread; loading: boolean; error: string } {
  const liveState = useLive();
  const local = useDb((d) => {
    const me = d.session?.userId;
    const mine = new Set((d.feedback ?? []).filter((f) => f.customerId === me).map((f) => f.id));
    return {
      messages: (d.assistant ?? []).filter((m) => (m.customerId ? m.customerId === me : !!m.feedbackId && mine.has(m.feedbackId))),
      feedback: (d.feedback ?? []).filter((f) => f.customerId === me && f.status !== "done"),
    };
  });
  useEffect(() => { if (LIVE_BACKEND && !live.thread && !live.loading) void refreshAssistant(); }, []);
  if (!LIVE_BACKEND) return { thread: local, loading: false, error: "" };
  return { thread: liveState.thread ?? { messages: [], feedback: [] }, loading: liveState.loading, error: liveState.error };
}

/** Unread assistant messages, for the Messages badge and the pinned row. */
export function useAssistantUnread() {
  const { thread } = useAssistantThread();
  return thread.messages.filter((m) => m.sender === "assistant" && !m.readAt).length;
}

/**
 * One request to the siesie-assistant Edge Function. A retry key makes a resend after a
 * dropped connection safe: the server recognises it and returns the thread as it is.
 */
async function invoke(body: Record<string, unknown>, clientId: string) {
  const { data, error } = await requireSupabase().functions.invoke<AssistantThread>("siesie-assistant", { body: { ...body, clientId } });
  if (error || !data) {
    const reply = await (error as { context?: Response } | null)?.context?.json?.().catch(() => null);
    throw new Error(reply?.error ?? "That didn't send. Check your connection and try again.");
  }
  setLive({ thread: data, error: "" });
}

/** Answers the open question. */
export async function answerAssistant(feedbackId: string, step: string, answer: Answer, clientId: string = crypto.randomUUID()) {
  if (!LIVE_BACKEND) { answerFeedbackLocally(feedbackId, answer); return; }
  await invoke({ action: "answer", feedbackId, step, answer }, clientId);
  // A star rating can become the booking's review, and a case shows on the booking: refresh both.
  void refreshSession();
}

/** "Report an issue" on one of the customer's paid bookings. */
export async function reportToAssistant(jobId: string, clientId: string = crypto.randomUUID()) {
  if (!LIVE_BACKEND) { reportProblemLocally(jobId); return; }
  await invoke({ action: "report", jobId }, clientId);
}

/** "Check my escrow status". */
export async function askAssistantPayments(clientId: string = crypto.randomUUID()) {
  if (!LIVE_BACKEND) { askPaymentsLocally(); return; }
  await invoke({ action: "ask", topic: "payments" }, clientId);
}

/** A message the customer typed outside a question. */
export async function messageAssistant(text: string, clientId: string = crypto.randomUUID()) {
  if (!LIVE_BACKEND) { messageAssistantLocally(text); return; }
  await invoke({ action: "message", text }, clientId);
}

/**
 * The job status changed elsewhere (released or held from the thread or the booking page):
 * the server added a line to the thread, so fetch it.
 */
export function assistantJobChanged() {
  if (LIVE_BACKEND) void refreshAssistant();
}

export async function markAssistantRead() {
  const me = getDb().session?.userId;
  if (!me) return;
  if (!LIVE_BACKEND) { markFeedbackReadLocally(me); return; }
  if (!live.thread?.messages.some((m) => m.sender === "assistant" && !m.readAt)) return;
  await rpc("siesie_assistant", { action: "read" });
  const now = new Date().toISOString();
  setLive({ thread: live.thread && { ...live.thread, messages: live.thread.messages.map((m) => (m.sender === "assistant" && !m.readAt ? { ...m, readAt: now } : m)) } });
}
