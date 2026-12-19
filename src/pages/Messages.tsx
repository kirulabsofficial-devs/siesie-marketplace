import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeftIcon, ArrowUpRightIcon, CalendarBlankIcon, CaretRightIcon, ChatCircleIcon, ChatsCircleIcon, CheckIcon, ChecksIcon, MagnifyingGlassIcon, PaperPlaneTiltIcon, PhoneIcon, PhoneIncomingIcon, PhoneOutgoingIcon, PhoneXIcon, PlusIcon, VideoCameraIcon } from "@phosphor-icons/react";
import { Avatar, Dialog, StatusPill } from "../components/ui";
import { escrowState, findCustomer, findWorker, useDb } from "../data/store";
import type { Db } from "../data/types";
import type { Job } from "../data/types";
import { ESCROW_LABEL } from "../components/MoneyTrack";
import { money, date as shortDate } from "../lib/format";
import { markConversationRead, MESSAGE_LIMIT, refreshChat, sendMessage, startConversation, unreadIn, useActiveConversation, useChatState, useConversations, type Conversation } from "../data/chat";
import { cn } from "../lib/cn";
import { LIVE_BACKEND, STATIC_PROTOTYPE } from "../data/runtime";
import { callDuration, callHistory, onCallEnded, startCall, useCallState, type CallRecord } from "../data/calls";
import { useAssistantThread } from "../data/assistant";
import { AssistantThreadView, SiesieAvatar, SiesieVerified } from "../components/AssistantThread";

const time = (value: string) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const date = (value: string) => new Date(value).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

/** Someone's profile photo, if they have one and you may see it; the Avatar shows their initials otherwise. */
const photoIn = (d: Db, id?: string) => (id ? findWorker(d, id)?.avatar ?? findCustomer(d, id)?.avatar : undefined);

export function Messages() {
  const db = useDb((d) => d);
  const session = db.session!;
  const customer = session.role === "customer";
  const base = customer ? "/messages" : "/work/messages";
  const { id } = useParams();
  // Customers have one more thread: Siesie checking in after their bookings.
  const assistantOpen = customer && id === "siesie";
  useActiveConversation(assistantOpen ? undefined : id);
  const { thread: assistant } = useAssistantThread();
  const assistantLast = assistant.messages.at(-1);
  const assistantUnread = assistant.messages.filter((m) => m.sender === "assistant" && !m.readAt).length;
  const { contacts, loading, error: connectionError } = useChatState();
  const [params] = useSearchParams();
  const target = params.get("to");
  const navigate = useNavigate();
  const conversations = useConversations();
  const conversation = conversations.find((c) => c.id === id);
  const [search, setSearch] = useState("");
  const [picking, setPicking] = useState(false);
  const [contactSearch, setContactSearch] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    // Mobile keyboards can shrink the visual viewport without changing 100dvh.
    const viewport = window.visualViewport;
    const resize = () => {
      if (viewport?.scale === 1) document.documentElement.style.setProperty("--messages-height", `${viewport.height}px`);
    };
    resize();
    viewport?.addEventListener("resize", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      document.documentElement.style.removeProperty("--messages-height");
    };
  }, []);
  const peerFor = (c: Conversation) => c.peer;
  const photoOf = useDb((d) => (id?: string) => photoIn(d, id));
  const peer = conversation && peerFor(conversation);
  const [opening, setOpening] = useState(false);
  const open = async (peerId: string) => {
    if (opening) return;
    setOpening(true);
    try { const next = await startConversation(peerId); setPicking(false); setError(""); navigate(`${base}/${next}`, { replace: !!target }); }
    catch (e) { setError((e as Error).message); }
    finally { setOpening(false); }
  };

  useEffect(() => {
    let cancelled = false;
    if (target) void startConversation(target).then((next) => { if (!cancelled) navigate(base + "/" + next, { replace: true }); }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [target, base, navigate, session.userId]);

  return <div className={cn("messages-page", id && "has-conversation")}>
    <aside className="chat-sidebar" aria-label="Conversations">
      <div className="chat-list-heading">
        <div><p className="chat-eyebrow">GOOD WORK STARTS HERE</p><h1>Messages<span>.</span></h1></div>
        <button className="chat-icon-button chat-new" onClick={() => { setError(""); setPicking(true); }} aria-label="New conversation"><PlusIcon size={21} /></button>
      </div>
      <label className="chat-search"><MagnifyingGlassIcon size={17} aria-hidden /><input aria-label="Search conversations" placeholder="Search conversations" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      {error && !picking && <p className="chat-error" role="alert">{error}</p>}
      {connectionError && <p className="chat-error" role="alert">{connectionError} <button className="underline" onClick={() => void refreshChat(true)}>Try again</button></p>}
      {loading && <p className="chat-no-results" role="status">Opening your inbox…</p>}
      <div className="chat-list">
        {customer && "siesie assistant".includes(search.toLowerCase().trim()) && (
          <Link to={`${base}/siesie`} className={cn("chat-list-item is-siesie", assistantOpen && "selected")} aria-current={assistantOpen ? "page" : undefined}>
            <SiesieAvatar />
            <span className="chat-list-copy"><span className="chat-list-name">Siesie Assistant <SiesieVerified iconOnly /><span className="assistant-pin">Pinned</span></span><span className="chat-preview">{assistantLast ? `${assistantLast.sender === "customer" ? "You: " : ""}${assistantLast.body}` : "Checks in after each job · payments · problems"}</span></span>
            <span className="chat-list-meta"><time dateTime={assistantLast?.createdAt}>{assistantLast ? new Date(assistantLast.createdAt).toLocaleDateString([], { month: "short", day: "numeric" }) : ""}</time>{assistantUnread > 0 && <span className="chat-unread">{assistantUnread}<span className="sr-only"> unread messages</span></span>}</span>
          </Link>
        )}
        {conversations.filter((c) => peerFor(c)?.name.toLowerCase().includes(search.toLowerCase())).map((c) => {
          const person = peerFor(c);
          const last = c.lastMessage;
          const unread = unreadIn(c, session.userId);
          return <Link key={c.id} to={`${base}/${c.id}`} className={cn("chat-list-item", c.id === id && "selected")} aria-current={c.id === id ? "page" : undefined}>
            <Avatar name={person?.name || "Member"} src={photoOf(person?.id)} size="sm" />
            <span className="chat-list-copy"><span className="chat-list-name">{person?.name || "Member"}</span><span className="chat-preview">{last ? `${last.senderId === session.userId ? "You: " : ""}${last.body}` : "Say hello and discuss the details"}</span></span>
            <span className="chat-list-meta"><time dateTime={last?.createdAt || c.createdAt}>{last ? new Date(last.createdAt).toLocaleDateString([], { month: "short", day: "numeric" }) : "New"}</time>{unread > 0 && <span className="chat-unread">{unread}<span className="sr-only"> unread messages</span></span>}</span>
          </Link>;
        })}
        {!loading && !conversations.length && <div className="chat-list-empty"><ChatCircleIcon size={32} weight="duotone" /><h2>A little hello. A great start.</h2><p>{customer ? "Ask a worker about your project, availability or the details." : "Keep your customers in the loop, from first question to finished job."}</p><button onClick={() => setPicking(true)}>Start a conversation <ArrowUpRightIcon size={16} aria-hidden /></button></div>}
        {!!conversations.length && !conversations.some((c) => peerFor(c)?.name.toLowerCase().includes(search.toLowerCase())) && <p className="chat-no-results">No conversations match “{search}”.</p>}
      </div>
      <div className="chat-local-note"><span className="prototype-dot" />{connectionError ? "Reconnecting…" : STATIC_PROTOTYPE ? "Demo messages · saved in this browser" : "Private conversation · shared across sessions"}</div>
    </aside>

    {assistantOpen ? <AssistantThreadView base={base} /> : conversation && peer ? <ConversationView key={`${session.userId}:${conversation.id}`} conversation={conversation} peer={peer} base={base} customer={customer} userId={session.userId} /> :
      <section className="chat-welcome" aria-label="Message workspace">
        {id && <Link to={base} className="message-link"><ArrowLeftIcon size={17} />All messages</Link>}
        <ChatsCircleIcon size={56} weight="duotone" className="chat-welcome-icon" />
        <p className="chat-eyebrow">LET’S TALK ABOUT THE DETAILS</p>
        <h2>{id ? "Conversation unavailable" : <>A conversation away<br />from a job well done.</>}</h2>
        <p>{id ? "This conversation isn’t available to your account. Choose a conversation or start a new one." : "Questions, plans and progress. Keep everything in one place with your " + (customer ? "worker." : "customer.")}</p>
        <button className="message-link" onClick={() => setPicking(true)}><PlusIcon size={17} />New conversation</button>
      </section>}

    <Dialog open={picking} onClose={() => setPicking(false)} title={customer ? "Message a worker" : "Message a customer"}>
      <p className="mb-4 text-sm text-ink-soft">{customer ? "Find your worker and get the conversation started." : "Choose a customer from your jobs."}</p>
      <label className="chat-search"><MagnifyingGlassIcon size={17} aria-hidden /><input aria-label="Search contacts" placeholder="Search by name" value={contactSearch} onChange={(e) => setContactSearch(e.target.value)} /></label>
      {error && <p role="alert" className="chat-error">{error}</p>}
      <div className="chat-contacts">
        {contacts.filter((p) => p.name.toLowerCase().includes(contactSearch.toLowerCase())).map((p) => <button key={p.id} disabled={opening} onClick={() => void open(p.id)}>
          <Avatar name={p.name} src={photoOf(p.id)} size="sm" /><span><strong>{p.name}</strong><small>{p.services.length ? p.services.join(" · ") : p.area}</small></span><ArrowUpRightIcon size={17} aria-hidden />
        </button>)}
        {!contacts.some((p) => p.name.toLowerCase().includes(contactSearch.toLowerCase())) && <p className="chat-no-results">{contacts.length ? "No matching contacts." : "Your customers will appear here when you receive a job request."}</p>}
      </div>
    </Dialog>
  </div>;
}

function ConversationView({ conversation, peer, base, customer, userId }: {
  conversation: Conversation; peer: { id: string; name: string }; base: string; customer: boolean; userId: string;
}) {
  const callState = useCallState();
  const calls = useCallHistory(conversation.id);
  const peerPhoto = useDb((d) => photoIn(d, peer.id));
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const pendingSend = useRef<{ body: string; key: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const nearBottom = useRef(true);
  const unread = unreadIn(conversation, userId);
  const latestMessage = conversation.messages.at(-1)?.id;
  useEffect(() => {
    const read = () => {
      if (unread && latestMessage && nearBottom.current && document.visibilityState === "visible" && document.hasFocus()) {
        void markConversationRead(conversation.id, latestMessage).catch((e: Error) => setError(e.message));
      }
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    const element = log.current;
    element?.addEventListener("scrollend", read);
    return () => { window.removeEventListener("focus", read); document.removeEventListener("visibilitychange", read); element?.removeEventListener("scrollend", read); };
  }, [conversation.id, unread, latestMessage]);
  useEffect(() => {
    if (nearBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [conversation.messages.length, calls.length]);
  // Messages and finished calls on one timeline, oldest first.
  const timeline = [
    ...conversation.messages.map((m) => ({ kind: "message" as const, at: m.createdAt, id: m.id, m })),
    ...calls.filter((c) => c.state !== "ringing" && c.state !== "accepted").map((c) => ({ kind: "call" as const, at: c.createdAt, id: c.id, c })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const callBack = (mode: CallRecord["mode"]) => void startCall(conversation.id, mode);
  const canCall = !callState.call && !callState.busy;
  const submit = async () => {
    if (sending || !body.trim()) return;
    setSending(true);
    if (pendingSend.current?.body !== body) pendingSend.current = { body, key: crypto.randomUUID() };
    try { await sendMessage(conversation.id, body, pendingSend.current.key); setBody(""); pendingSend.current = null; setError(""); nearBottom.current = true; input.current?.focus(); }
    catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  };
  return <section className="chat-thread" aria-label={`Conversation with ${peer.name}`}>
    <header className="chat-thread-header">
      <Link to={base} className="chat-icon-button chat-back" aria-label="Back to messages"><ArrowLeftIcon size={20} /></Link>
      <Avatar name={peer.name} src={peerPhoto} size="sm" /><div className="chat-peer"><h2>{peer.name}</h2><p>{customer ? "Your worker" : "Your customer"}</p></div>
      {LIVE_BACKEND && <div className="chat-call-buttons" aria-label="Call this person">
        <button className="chat-icon-button" disabled={!!callState.call || callState.busy} onClick={() => void startCall(conversation.id, "voice")} aria-label={`Voice call ${peer.name}`} title="Voice call"><PhoneIcon size={20} /></button>
        <button className="chat-icon-button" disabled={!!callState.call || callState.busy} onClick={() => void startCall(conversation.id, "video")} aria-label={`Video call ${peer.name}`} title="Video call"><VideoCameraIcon size={21} /></button>
      </div>}
      <Link className="chat-profile-link" to={customer ? `/workers/${peer.id}` : "/work/jobs"}>{customer ? "View profile" : "Your jobs"}<ArrowUpRightIcon size={15} aria-hidden /></Link>
    </header>
    <BookingSummary peerId={peer.id} userId={userId} customer={customer} />
    <div className="chat-log" role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions" ref={log} onScroll={() => {
      const el = log.current; if (el) nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }}>
      {!timeline.length && <div className="chat-thread-empty"><ChatCircleIcon size={32} weight="duotone" className="text-icon-soft" /><p>Say hello to {peer.name.split(" ")[0]}.</p><span>{customer ? "Share what you have in mind for your project." : "Ask about the job or share a quick update."}</span></div>}
      {timeline.map((item, i) => {
        const day = date(item.at);
        const dayBreak = (i === 0 || date(timeline[i - 1].at) !== day) && <div className="chat-day">{day}</div>;
        if (item.kind === "call") return <div key={item.id}>{dayBreak}<CallRow call={item.c} onCallBack={canCall ? callBack : undefined} /></div>;
        const m = item.m;
        const own = m.senderId === userId;
        return <div key={m.id}>
          {dayBreak}
          <article className={cn("chat-message", own && "outgoing")} aria-label={`${own ? "You" : peer.name}, ${time(m.createdAt)}`}>
            <p>{m.body}</p><div className="chat-message-meta"><time dateTime={m.createdAt}>{time(m.createdAt)}</time>{own && <span>{m.readAt ? <ChecksIcon size={13} aria-hidden /> : <CheckIcon size={13} aria-hidden />}{m.readAt ? "Read" : "Sent"}</span>}</div>
          </article>
        </div>;
      })}
    </div>
    <form className="chat-composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {error && <p className="chat-error" role="alert">{error}</p>}
      <div className="chat-input-row"><textarea ref={input} disabled={sending} aria-label="Write a message" placeholder={`Message ${peer.name.split(" ")[0]}…`} value={body} maxLength={MESSAGE_LIMIT} rows={2} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (body.trim()) submit(); }
      }} /><button type="submit" disabled={sending || !body.trim()} aria-label="Send message"><PaperPlaneTiltIcon size={19} aria-hidden /></button></div>
      <div className="chat-composer-hint"><span>Enter to send · Shift + Enter for a new line</span><span>{body.length}/{MESSAGE_LIMIT}</span></div>
    </form>
  </section>;
}


/** This conversation's calls (live accounts only), refreshed whenever a call in it ends. */
function useCallHistory(conversationId: string) {
  const [calls, setCalls] = useState<CallRecord[]>([]);
  useEffect(() => {
    if (!LIVE_BACKEND) return;
    let alive = true;
    const load = () => void callHistory(conversationId).then((list) => { if (alive) setCalls(list); }).catch(() => { /* history is a nicety; the chat still works */ });
    load();
    // The server closes the call first; a beat later its history row is final.
    const off = onCallEnded((id) => { if (id === conversationId) setTimeout(load, 700); });
    return () => { alive = false; off(); };
  }, [conversationId]);
  return calls;
}

/** One finished call in the thread: direction, kind, length or outcome, and a way to call back. */
function CallRow({ call, onCallBack }: { call: CallRecord; onCallBack?: (mode: CallRecord["mode"]) => void }) {
  const kind = call.mode === "video" ? "video call" : "voice call";
  const missedByMe = !call.outgoing && call.state === "missed";
  const unanswered = call.outgoing && (call.state === "missed" || call.state === "declined");
  const Glyph = missedByMe ? PhoneXIcon : call.outgoing ? PhoneOutgoingIcon : PhoneIncomingIcon;
  const label = missedByMe ? `Missed ${kind}`
    : call.state === "missed" ? `${call.outgoing ? "Outgoing" : "Incoming"} ${kind} · No answer`
    : call.state === "declined" ? (call.outgoing ? `Outgoing ${kind} · Declined` : `You declined a ${kind}`)
    : `${call.outgoing ? "Outgoing" : "Incoming"} ${kind}`;
  return (
    <div className={cn("chat-call-row", missedByMe && "is-missed")}>
      <div>
        <Glyph size={16} weight={missedByMe ? "bold" : "regular"} />
        <strong>{label}</strong>
        {call.seconds !== null && <span className="figure">{callDuration(call.seconds)}</span>}
        <time dateTime={call.createdAt}>{time(call.createdAt)}</time>
        {(missedByMe || unanswered) && onCallBack && <button type="button" onClick={() => onCallBack(call.mode)}>Call back</button>}
      </div>
    </div>
  );
}

const CLOSED: Job["status"][] = ["closed", "cancelled", "declined"];

/**
 * The booking this conversation is about, pinned above the thread: scope, date, quote
 * and where the money is, so nobody has to scroll back to find them. Picks the most
 * recent open booking between the two people, or the latest one if all are closed.
 */
function BookingSummary({ peerId, userId, customer }: { peerId: string; userId: string; customer: boolean }) {
  const job = useDb((d) => {
    const shared = d.jobs.filter((j) => (customer ? j.customerId === userId && j.workerId === peerId : j.workerId === userId && j.customerId === peerId));
    const sorted = [...shared].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sorted.find((j) => !CLOSED.includes(j.status)) ?? sorted[0];
  });
  if (!job) return null;
  const href = customer ? `/jobs/${job.id}` : `/work/jobs/${job.id}`;
  const amount = job.payment?.amount ?? job.quote?.amount;
  const moneyState = escrowState(job);
  const payNow = customer && job.status === "quoted";
  return (
    <Link to={href} className="chat-booking" aria-label={`Booking: ${job.title}. Open the booking`}>
      <span className="chat-booking-main">
        <span className="chat-booking-title">{job.title}</span>
        <span className="chat-booking-meta">
          <StatusPill status={job.status} />
          <span><CalendarBlankIcon size={14} aria-hidden />{shortDate(job.preferredDate)}</span>
        </span>
      </span>
      <span className="chat-booking-money">
        {amount !== undefined ? <><strong className="figure">{money(amount)}</strong><small>{moneyState === "unpaid" ? (job.quote ? "Quoted" : "Awaiting quote") : ESCROW_LABEL[moneyState]}</small></> : <small>Awaiting quote</small>}
      </span>
      <span className={cn("chat-booking-go", payNow && "is-pay")}>{payNow ? "Review & pay" : "Open"}<CaretRightIcon size={16} aria-hidden /></span>
    </Link>
  );
}
