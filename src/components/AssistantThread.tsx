import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeftIcon, ArrowsClockwiseIcon, CheckCircleIcon, FlagIcon, HeartIcon, ListChecksIcon, LockSimpleIcon, MagnifyingGlassIcon, PaperPlaneTiltIcon, SealCheckIcon, StarIcon, WalletIcon, WhatsappLogoIcon } from "@phosphor-icons/react";
import type { Answer } from "../../supabase/functions/_shared/assistant";
import { answerAssistant, askAssistantPayments, assistantJobChanged, markAssistantRead, messageAssistant, reportToAssistant, useAssistantThread } from "../data/assistant";
import { confirmCompletion, findWorker, openDispute, useDb } from "../data/store";
import { savePro } from "../data/home";
import type { AssistantAction, AssistantMessage, AssistantPrompt, DisputeReason, Feedback, IssueCategory, Job } from "../data/types";
import { BRAND, SERVICES } from "../config";
import { money } from "../lib/format";
import { cn } from "../lib/cn";
import { BrandMark } from "./Brand";
import { DisputeDialog } from "./JobParts";
import { useAction } from "./Toast";
import { Button, Dialog, LinkButton, statusLabel } from "./ui";

const time = (value: string) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (value: string) => new Date(value).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
const STAR_WORDS = ["", "Poor", "Not great", "Okay", "Good", "Excellent"];
const PAID: Job["status"][] = ["in_progress", "completed", "disputed", "confirmed", "closed"];
const whatsapp = (text: string) => `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
const firstName = (name?: string) => name?.trim().split(/\s+/)[0] ?? "your worker";
/** What the assistant learnt, as the dispute form's starting point. */
const DISPUTE_REASON: Record<IssueCategory, DisputeReason> = { unfinished: "unfinished", quality: "poor_quality", damage: "damage", punctuality: "other", price: "other", conduct: "other", other: "other" };

/** Siesie's round mark, standing in for an avatar wherever the assistant speaks. */
export function SiesieAvatar({ size = "md" }: { size?: "sm" | "md" }) {
  return <span className={cn("assistant-avatar", size === "sm" && "is-sm")} aria-hidden><BrandMark /></span>;
}

/** The mark that this thread is Siesie itself, not a pro or another customer. */
export function SiesieVerified({ iconOnly }: { iconOnly?: boolean }) {
  if (iconOnly) return <SealCheckIcon weight="fill" className="assistant-seal" aria-label="Siesie Verified" role="img" />;
  return <span className="assistant-badge"><SealCheckIcon weight="fill" aria-hidden />Siesie Verified</span>;
}

/** The customer's bookings that money has moved on, newest first. */
function usePaidJobs() {
  return useDb((d) => {
    const me = d.session?.role === "customer" ? d.session.userId : null;
    return d.jobs.filter((j) => j.customerId === me && PAID.includes(j.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

/** One retry key per distinct request, so resending after a dropped connection never doubles it. */
function useRetryKeys() {
  const keys = useRef(new Map<string, string>());
  return (request: unknown) => {
    const signature = JSON.stringify(request);
    if (!keys.current.has(signature)) keys.current.set(signature, crypto.randomUUID());
    return keys.current.get(signature)!;
  };
}

/**
 * Siesie Assistant's thread: check-ins after each job (star rating, then one-tap questions),
 * the buttons to release or hold the payment, payment questions, problem reports and free
 * text. The open question is answered in the dock below; otherwise the dock offers quick
 * replies and a message box.
 */
export function AssistantThreadView({ base }: { base: string }) {
  const { thread, loading, error } = useAssistantThread();
  const feedback = useDb((d) => d.feedback ?? []);
  const jobs = useDb((d) => d.jobs);
  const log = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState(false);
  const count = thread.messages.length;
  useEffect(() => { void markAssistantRead().catch(() => { /* read receipts are best effort */ }); }, [count]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [count, busy]);

  // Which booking each conversation is about: open ones from the thread, the rest from the snapshot.
  const jobOf = new Map<string, string>([...feedback.map((f) => [f.id, f.jobId] as const), ...thread.feedback.map((f) => [f.id, f.jobId] as const)]);
  const jobFor = (m: AssistantMessage) => (m.feedbackId ? jobs.find((j) => j.id === jobOf.get(m.feedbackId!)) : undefined);
  const open = thread.feedback.find((f) => f.status === "open");
  const pending = open && [...thread.messages].reverse().find((m) => m.feedbackId === open.id && m.sender === "assistant" && m.prompt && m.prompt.kind !== "actions" && m.prompt.step === open.step);
  // Links offered since the customer last wrote are not repeated as quick replies.
  const offered = new Set<string>();
  for (const m of [...thread.messages].reverse()) {
    if (m.sender === "customer") break;
    if (m.prompt?.kind === "actions") for (const a of m.prompt.actions) if (a.kind === "link") offered.add(a.href);
  }

  return (
    <section className="chat-thread assistant-thread" aria-label="Conversation with Siesie Assistant">
      <header className="chat-thread-header">
        <Link to={base} className="chat-icon-button chat-back" aria-label="Back to messages"><ArrowLeftIcon size={20} /></Link>
        <SiesieAvatar />
        <div className="chat-peer">
          <h2 className="assistant-title">Siesie Assistant <SiesieVerified /></h2>
          <p>Automated · replies straight away</p>
        </div>
      </header>
      <div className="chat-log" role="log" aria-label="Messages from Siesie Assistant" aria-live="polite" aria-relevant="additions" ref={log}>
        {loading && !count && <p className="chat-no-results" role="status">Opening your messages from Siesie…</p>}
        {error && !count && <p className="chat-error" role="alert">{error}</p>}
        {!loading && !error && !count && (
          <div className="chat-thread-empty">
            <SiesieAvatar />
            <p>Hi! I'm Siesie Assistant.</p>
            <span>When a worker finishes a job, I check in here before the payment is released. You can also ask about a payment or report a problem.</span>
          </div>
        )}
        {thread.messages.map((m, i) => {
          const prev = thread.messages[i - 1];
          const job = jobFor(m);
          const opensBlock = !!m.feedbackId && prev?.feedbackId !== m.feedbackId;
          return (
            <Line key={m.id} message={m} showDay={!prev || day(prev.createdAt) !== day(m.createdAt)}
              context={opensBlock && job ? <ContextChip message={m} job={job} /> : null}
              actions={m.sender === "assistant" && m.prompt?.kind === "actions" ? <ActionRow actions={m.prompt.actions} job={job} feedback={feedback.find((f) => f.id === m.feedbackId)} onReport={() => setReporting(true)} /> : null} />
          );
        })}
        {busy && <div className="assistant-line"><SiesieAvatar size="sm" /><span className="assistant-typing" role="status"><span /><span /><span /><span className="sr-only">Siesie is replying</span></span></div>}
      </div>
      <div className="assistant-dock">
        {pending?.prompt
          ? <AnswerPanel key={pending.id} message={pending} prompt={pending.prompt} onBusy={setBusy} />
          : <QuickReplies offered={offered} onBusy={setBusy} onReport={() => setReporting(true)} />}
        <p className="assistant-note">Siesie Assistant is automated. It reads what you write (with AI) to spot anything our team should follow up.</p>
      </div>
      <ReportPicker open={reporting} onClose={() => setReporting(false)} onBusy={setBusy} />
    </section>
  );
}

function ContextChip({ message, job }: { message: AssistantMessage; job: Job }) {
  const kind = message.prompt?.step === "rating" ? "Job check-in" : message.sender === "customer" ? "Issue report" : "Booking update";
  return <span className="assistant-context">{kind} · {SERVICES[job.service]?.label ?? "Booking"} · {job.area}</span>;
}

function Line({ message: m, showDay, context, actions }: { message: AssistantMessage; showDay: boolean; context: ReactNode; actions: ReactNode }) {
  const own = m.sender === "customer";
  const note = !own && m.prompt && (m.prompt.kind === "rating" || m.prompt.kind === "tags") ? m.prompt.note : undefined;
  return (
    <div>
      {showDay && <div className="chat-day">{day(m.createdAt)}</div>}
      {context && <div className={cn("assistant-context-row", own && "is-own")}>{context}</div>}
      <div className={cn("assistant-line", own && "is-own")}>
        {!own && <SiesieAvatar size="sm" />}
        <div className="assistant-bubble-stack">
          <article className={cn("chat-message assistant-message", own && "outgoing")} aria-label={`${own ? "You" : "Siesie Assistant"}, ${time(m.createdAt)}`}>
            <p>{m.body}</p>
            {note && <p className="assistant-prompt-note">{note}</p>}
            <div className="chat-message-meta"><time dateTime={m.createdAt}>{time(m.createdAt)}</time></div>
          </article>
          {actions}
        </div>
      </div>
    </div>
  );
}

/**
 * Buttons under an assistant message. Release and hold go through the booking's own confirm
 * and dispute actions, and show what has happened instead once the money has moved.
 */
function ActionRow({ actions, job, feedback, onReport }: { actions: AssistantAction[]; job?: Job; feedback?: Feedback; onReport: () => void }) {
  const run = useAction();
  const worker = useDb((d) => (job ? findWorker(d, job.workerId) : undefined));
  const saved = useDb((d) => !!job && !!d.savedPros?.some((s) => s.workerId === job.workerId && (!s.customerId || s.customerId === d.session?.userId)));
  const [releasing, setReleasing] = useState(false);
  const [holding, setHolding] = useState(false);
  const w = firstName(worker?.name);
  const amount = job?.payment?.amount ?? job?.quote?.amount ?? 0;
  const firstMoney = actions.findIndex((a) => a.kind === "release" || a.kind === "hold");
  const answers = feedback?.answers ?? {};
  const issue = answers.issue ?? (answers.tags?.includes("incomplete") ? "unfinished" : undefined);

  const item = (a: AssistantAction, i: number) => {
    const variant = i === firstMoney ? "primary" : "secondary";
    switch (a.kind) {
      case "link": return <LinkButton key={i} to={a.href} variant="secondary" size="sm">{a.label}</LinkButton>;
      case "support": return <a key={i} className="assistant-link-button" href={whatsapp(`Hello Siesie support${job ? `, about booking ${job.id} (“${job.title}”)` : ""}: `)} target="_blank" rel="noreferrer"><WhatsappLogoIcon size={18} weight="fill" aria-hidden />{a.label}</a>;
      case "report": return <Button key={i} size="sm" variant="secondary" onClick={onReport}>{a.label}</Button>;
      case "save":
        if (!job) return null;
        if (saved) return <Link key={i} className="assistant-state is-done" to="/account#trusted-pros"><HeartIcon size={16} weight="fill" aria-hidden />Saved to My Trusted Workers</Link>;
        return <Button key={i} size="sm" variant="secondary" onClick={() => void run(() => savePro(job.workerId, true), `${w} saved to My Trusted Workers.`)}><HeartIcon size={16} aria-hidden />{a.label}</Button>;
      case "release":
        if (!job) return null;
        if (job.status === "completed") return <Button key={i} size="sm" variant={variant} onClick={() => setReleasing(true)}>{a.label}</Button>;
        if (job.status === "confirmed" || job.status === "closed") return <span key={i} className="assistant-state is-done"><CheckCircleIcon size={16} weight="fill" aria-hidden />Payment released</span>;
        return null;
      case "hold":
        if (!job) return null;
        if (job.status === "completed" || job.status === "in_progress") return <Button key={i} size="sm" variant={variant} onClick={() => setHolding(true)}>{a.label}</Button>;
        if (job.status === "disputed") return <Link key={i} className="assistant-state is-held" to={`/jobs/${job.id}`}><LockSimpleIcon size={16} weight="fill" aria-hidden />Payment on hold · view the review</Link>;
        return null;
    }
  };

  return (
    <div className="assistant-actions">
      {actions.map(item)}
      {job && (
        <>
          <Dialog open={releasing} onClose={() => setReleasing(false)} title="Release the payment?">
            <p className="text-[1.0625rem] leading-relaxed">
              This confirms {w} finished “{job.title}” to your satisfaction and releases <span className="figure font-bold">{money(amount)}</span> to {w}. You can't undo it.
            </p>
            {feedback?.rating && !job.customerReview && (
              <p className="mt-3 flex items-center gap-2 rounded-[var(--radius-tile)] bg-grout p-3 text-[0.9375rem] text-ink-mid">
                <span className="inline-flex text-star" aria-hidden>{Array.from({ length: feedback.rating }, (_, n) => <StarIcon key={n} size={16} weight="fill" />)}</span>
                Your {feedback.rating}-star rating goes on {w}'s profile with it.
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button onClick={async () => { if (await run(() => confirmCompletion(job.id), `Released. ${w}'s payout is on its way.`)) { setReleasing(false); assistantJobChanged(); } }}>Yes, release {money(amount)}</Button>
              <Button variant="ghost" onClick={() => setReleasing(false)}>Not yet</Button>
            </div>
          </Dialog>
          <DisputeDialog open={holding} onClose={() => setHolding(false)} amount={amount} workerName={w}
            initialReason={issue ? DISPUTE_REASON[issue] : undefined} initialDetails={answers.details ?? answers.notes}
            onSubmit={async (reason, details, evidence) => {
              if (await run(() => openDispute(job.id, reason, details, evidence), "Payment on hold. Our team will review the job.")) { setHolding(false); assistantJobChanged(); }
            }} />
        </>
      )}
    </div>
  );
}

/** Shortcuts for when no question is open, and a box to write anything else. */
function QuickReplies({ offered, onBusy, onReport }: { offered: Set<string>; onBusy: (busy: boolean) => void; onReport: () => void }) {
  const paid = usePaidJobs();
  const last = paid[0];
  const worker = useDb((d) => (last ? findWorker(d, last.workerId) : undefined));
  const key = useRetryKeys();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async (request: { ask: "payments" } | { text: string }) => {
    if (sending) return;
    setSending(true); onBusy(true); setError("");
    try {
      if ("ask" in request) await askAssistantPayments(key(request));
      else { await messageAssistant(request.text, key(request)); setText(""); }
    } catch (e) { setError(e instanceof Error ? e.message : "That didn't send. Please try again."); }
    finally { setSending(false); onBusy(false); }
  };
  const submit = () => { const body = text.trim(); if (body) void send({ text: body }); };

  return (
    <div className="assistant-answer">
      <div className="assistant-chips" role="group" aria-label="Suggestions">
        {last && worker && !offered.has(`/workers/${last.workerId}`) && <Link className="assistant-chip" to={`/workers/${last.workerId}`}><ArrowsClockwiseIcon size={16} aria-hidden />Book {firstName(worker.name)} again</Link>}
        {last && !offered.has(`/search?service=${last.service}`) && <Link className="assistant-chip" to={`/search?service=${last.service}`}><MagnifyingGlassIcon size={16} aria-hidden />Find another {SERVICES[last.service]?.worker.toLowerCase() ?? "worker"}</Link>}
        <button type="button" className="assistant-chip" disabled={sending} onClick={() => void send({ ask: "payments" })}><WalletIcon size={16} aria-hidden />Check my escrow status</button>
        <Link className="assistant-chip" to="/account#home-todo"><ListChecksIcon size={16} aria-hidden />My home to-do list</Link>
        {paid.length > 0 && <button type="button" className="assistant-chip" disabled={sending} onClick={onReport}><FlagIcon size={16} aria-hidden />Report an issue</button>}
      </div>
      <form className="chat-input-row" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <textarea aria-label="Message Siesie Assistant" placeholder="Ask about a payment or a job" maxLength={1000} rows={1} value={text} disabled={sending}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <button type="submit" disabled={sending || !text.trim()} aria-label="Send message"><PaperPlaneTiltIcon size={19} /></button>
      </form>
      {error && <p className="chat-error" role="alert">{error}</p>}
    </div>
  );
}

/** "Report an issue": which booking it's about. The thread then asks what went wrong. */
function ReportPicker({ open, onClose, onBusy }: { open: boolean; onClose: () => void; onBusy: (busy: boolean) => void }) {
  const paid = usePaidJobs().slice(0, 8);
  const workers = useDb((d) => d.workers);
  const key = useRetryKeys();
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { if (open) setError(""); }, [open]);
  const pick = async (jobId: string) => {
    if (sending) return;
    setSending(jobId); onBusy(true); setError("");
    try { await reportToAssistant(jobId, key({ report: jobId })); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : "That didn't send. Please try again."); }
    finally { setSending(null); onBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Which booking is it about?">
      {paid.length === 0 ? <p className="text-ink-soft">You have no paid bookings yet.</p> : (
        <ul className="grid gap-2">
          {paid.map((j) => (
            <li key={j.id}>
              <button type="button" className="assistant-pick" disabled={!!sending} aria-busy={sending === j.id || undefined} onClick={() => void pick(j.id)}>
                <span className="font-bold text-ink">{j.title}</span>
                <span className="text-sm text-ink-soft">{firstName(workers.find((w) => w.id === j.workerId)?.name)} · {statusLabel(j.status)} · {day(j.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="chat-error mt-3" role="alert">{error}</p>}
    </Dialog>
  );
}

/** Answers the open question. The retry key stays the same for the same answer, so a resend never doubles it. */
function AnswerPanel({ message, prompt, onBusy }: { message: AssistantMessage; prompt: AssistantPrompt; onBusy: (busy: boolean) => void }) {
  const feedbackId = message.feedbackId!;
  const existing = useDb((d) => {
    const jobId = d.feedback?.find((f) => f.id === feedbackId)?.jobId;
    return jobId ? d.jobs.find((j) => j.id === jobId)?.customerReview?.rating ?? null : null;
  });
  const [stars, setStars] = useState(0);
  const [text, setText] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const key = useRetryKeys();
  const send = async (answer: Answer) => {
    if (sending) return;
    setSending(true); onBusy(true); setError("");
    try { await answerAssistant(feedbackId, prompt.step, answer, key(answer)); }
    catch (e) { setError(e instanceof Error ? e.message : "Your answer didn't send. Please try again."); }
    finally { setSending(false); onBusy(false); }
  };

  return (
    <div className="assistant-answer" aria-busy={sending || undefined}>
      {prompt.kind === "rating" && (existing ? (
        <div className="assistant-rating-done">
          <p>You rated this booking <strong>{existing} out of 5</strong> on the booking page.</p>
          <Button size="sm" busy={sending} onClick={() => void send({ rating: existing })}>Continue</Button>
        </div>
      ) : (
        <fieldset className="assistant-rating">
          <legend className="sr-only">Your rating, from one star (poor) to five stars (excellent)</legend>
          <div className="assistant-stars">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className={cn("assistant-star", n <= stars && "is-on")}>
                <input type="radio" name={`stars-${feedbackId}`} value={n} checked={stars === n} onChange={() => setStars(n)} className="sr-only" />
                <StarIcon size={34} weight={n <= stars ? "fill" : "regular"} />
                <span className="sr-only">{n} star{n > 1 ? "s" : ""}, {STAR_WORDS[n]}</span>
              </label>
            ))}
          </div>
          <span className="assistant-star-word" aria-hidden>{stars ? STAR_WORDS[stars] : "Tap a star"}</span>
          <Button size="sm" disabled={!stars} busy={sending} onClick={() => void send({ rating: stars })}>Send rating</Button>
        </fieldset>
      ))}
      {prompt.kind === "choice" && (
        <div className="assistant-choices" role="group" aria-label={message.body}>
          {prompt.options.map((o) => <button key={o.value} type="button" className="assistant-choice" disabled={sending} onClick={() => void send({ choice: o.value })}>{o.label}</button>)}
        </div>
      )}
      {prompt.kind === "tags" && (
        <form className="assistant-tags" onSubmit={(e) => { e.preventDefault(); if (tags.length || text.trim()) void send({ tags, ...(text.trim() ? { text } : {}) }); }}>
          <div className="assistant-chips" role="group" aria-label={message.body}>
            {prompt.options.map((o) => {
              const on = tags.includes(o.value);
              return <button key={o.value} type="button" className={cn("assistant-chip", on && "is-on")} aria-pressed={on} disabled={sending}
                onClick={() => setTags((t) => (on ? t.filter((x) => x !== o.value) : [...t, o.value]))}>{on && <CheckCircleIcon size={16} weight="fill" aria-hidden />}{o.label}</button>;
            })}
          </div>
          <textarea className="field assistant-tags-text" aria-label="Anything else, in your own words (optional)" placeholder={prompt.placeholder} maxLength={1000} rows={2} value={text} disabled={sending} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={!tags.length && !text.trim()} busy={sending}>Send</Button>
            <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => void send({ skip: true })}>Nothing to add</Button>
          </div>
        </form>
      )}
      {prompt.kind === "text" && (
        <form className="chat-input-row assistant-text" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send({ text }); }}>
          <textarea aria-label={message.body} placeholder={prompt.placeholder} maxLength={1000} rows={2} value={text} disabled={sending} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (text.trim()) void send({ text }); } }} />
          <button type="submit" disabled={sending || !text.trim()} aria-label="Send answer"><PaperPlaneTiltIcon size={19} /></button>
          {!prompt.required && <button type="button" className="assistant-skip" disabled={sending} onClick={() => void send({ skip: true })}>Skip</button>}
        </form>
      )}
      {error && <p className="chat-error" role="alert">{error}</p>}
    </div>
  );
}
