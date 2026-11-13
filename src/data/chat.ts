import { useEffect, useSyncExternalStore } from "react";
import { getDb, refreshSession } from "./store";
import type { Role, Session } from "./types";
import { api } from "./api";

export interface ChatMessage { id: string; sequence: number; senderId: string; body: string; createdAt: string; readAt?: string }
export interface Contact { id: string; role: Role; name: string; area: string; services: string[] }
export interface Conversation {
  id: string; customerId: string; workerId: string; createdAt: string; peer: Contact;
  messages: ChatMessage[]; lastMessage: ChatMessage | null; unreadCount: number;
  readCursor: number; peerReadCursor: number; peerReadAt: string | null;
}
export const MESSAGE_LIMIT = 2000;
let state = { conversations: [] as Conversation[], contacts: [] as Contact[], loading: true, error: "" };
let generation = 0;
let activeId: string | undefined;
let flight: Promise<void> | null = null;
/*
 * How often to ask the server. An open inbox wants new messages within a couple of
 * seconds. Every other page only needs the unread badge, so it asks a third as often.
 * The contact list (who you could start a conversation with) changes rarely and can be
 * long, so it is only fetched when an inbox opens, and refreshed once a minute while open.
 */
const INBOX_INTERVAL = 2000;
const BADGE_INTERVAL = 6000;
const CONTACTS_TTL = 60_000;
/** Mounted Messages pages. */
let inboxes = 0;
/** When contacts were last loaded; 0 means they are due. */
let contactsAt = 0;
let reschedule: (() => void) | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const snapshot = () => state;
function reset() {
  generation++;
  activeId = undefined;
  contactsAt = 0;
  state = { conversations: [], contacts: [], loading: true, error: "" };
  emit();
}
window.addEventListener("siesie:account-changed", () => { reset(); void refreshChat(true); });

export function belongsTo(c: Conversation, session: Session | null) {
  return !!session && ((session.role === "customer" && c.customerId === session.userId) || (session.role === "worker" && c.workerId === session.userId));
}
export const unreadIn = (c: Conversation, _userId: string) => c.unreadCount;
export const useChatState = () => useSyncExternalStore(subscribe, snapshot);
export function useConversations() { return useChatState().conversations; }
export function useUnreadChats() { return useConversations().reduce((count, c) => count + c.unreadCount, 0); }
export function useActiveConversation(id?: string) {
  // Declared first so an opening inbox asks for fresh contacts in the refresh just below.
  useEffect(() => {
    inboxes++;
    contactsAt = 0;
    reschedule?.();
    return () => { inboxes--; reschedule?.(); };
  }, []);
  useEffect(() => {
    activeId = id;
    void refreshChat(true);
    return () => { if (activeId === id) activeId = undefined; };
  }, [id]);
}
export function startChatSync() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const refresh = () => { if (document.visibilityState === "visible") void refreshChat(); };
  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => { refresh(); schedule(); }, inboxes > 0 ? INBOX_INTERVAL : BADGE_INTERVAL);
  };
  refresh();
  schedule();
  reschedule = schedule;
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  return () => {
    stopped = true; clearTimeout(timer);
    if (reschedule === schedule) reschedule = null;
    window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh);
  };
}
export async function refreshChat(force = false): Promise<void> {
  if (flight) { if (!force) return flight; await flight; }
  const session = getDb().session;
  if (!session || session.role === "admin") { contactsAt = 0; state = { conversations: [], contacts: [], loading: false, error: "" }; emit(); return; }
  const ownGeneration = generation;
  const thread = activeId;
  const wantContacts = inboxes > 0 && (!contactsAt || Date.now() - contactsAt > CONTACTS_TTL);
  const work = async () => {
    try {
      const [list, contacts] = await Promise.all([
        api<{ userId: string; conversations: Conversation[] }>("/conversations"),
        wantContacts ? api<{ userId: string; contacts: Contact[] }>("/contacts") : null,
      ]);
      if (ownGeneration !== generation) return;
      // Tabs in one browser share a cookie. Reconcile identity before displaying another account's response.
      if (list.userId !== session.userId || (contacts && contacts.userId !== session.userId)) { reset(); void refreshSession(); return; }
      const next = list.conversations.map((c) => ({ ...c, messages: state.conversations.find((old) => old.id === c.id)?.messages || [] }));
      const current = next.find((c) => c.id === thread);
      if (current) {
        let after = current.messages.at(-1)?.sequence || 0;
        let hasMore = true;
        while (hasMore) {
          const page = await api<{ messages: ChatMessage[]; nextCursor: number; hasMore: boolean }>(`/conversations/${current.id}/messages?after=${after}&limit=100`);
          if (ownGeneration !== generation) return;
          current.messages = [...current.messages, ...page.messages];
          after = page.nextCursor; hasMore = page.hasMore;
        }
      }
      if (ownGeneration !== generation) return;
      for (const c of next) c.messages = c.messages.map((m) => ({ ...m, readAt: m.senderId === session.userId && m.sequence <= c.peerReadCursor ? c.peerReadAt || undefined : undefined }));
      if (contacts) contactsAt = Date.now();
      state = { conversations: next, contacts: contacts ? contacts.contacts : state.contacts, loading: false, error: "" }; emit();
    } catch (error) {
      if (ownGeneration !== generation) return;
      state = { ...state, loading: false, error: (error as Error).message }; emit();
    }
  };
  const promise = work(); flight = promise;
  await promise;
  if (flight === promise) flight = null;
}
export async function startConversation(peerId: string) {
  const result = await api<{ conversation: Conversation }>("/conversations", { peerId });
  await refreshChat(true);
  return result.conversation.id;
}
export async function sendMessage(id: string, text: string, clientId: string) {
  const result = await api<{ message: ChatMessage }>(`/conversations/${id}/messages`, { body: text.trim(), clientId });
  await refreshChat(true);
  return result.message.id;
}
export async function markConversationRead(id: string, messageId: string) {
  await api(`/conversations/${id}/read`, { messageId });
  await refreshChat(true);
}
