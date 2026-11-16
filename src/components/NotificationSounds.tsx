import { useEffect, useRef } from "react";
import { useDb } from "../data/store";
import { useChatState, useUnreadChats } from "../data/chat";
import { useAssistantUnread } from "../data/assistant";
import { useCallState } from "../data/calls";
import { playChime } from "../lib/sounds";

/** After sign-in, what is already unread is old news: wait for it to load before chiming. */
const SETTLE_MS = 6000;

/**
 * Chimes when something new arrives for the signed-in person: a notification, a message, or
 * a word from Siesie Assistant. What was already unread when the page opened stays quiet, as
 * does anything during a call (the call has the person's attention).
 */
export function NotificationSounds() {
  const userId = useDb((d) => d.session?.userId ?? null);
  const notices = useDb((d) => (userId ? d.notices.filter((n) => n.to === userId && !n.read).length : 0));
  const chats = useUnreadChats();
  const assistant = useAssistantUnread();
  const { loading } = useChatState();
  const { phase } = useCallState();
  const total = notices + chats + assistant;
  const seen = useRef<{ user: string | null; total: number; since: number }>({ user: null, total: 0, since: 0 });

  useEffect(() => {
    const before = seen.current;
    if (before.user !== userId) { seen.current = { user: userId, total, since: Date.now() }; return; }
    seen.current = { ...before, total };
    const settled = !loading && Date.now() - before.since > SETTLE_MS;
    if (userId && settled && total > before.total && phase === "idle") playChime();
  }, [userId, total, loading, phase]);

  return null;
}
