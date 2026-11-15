import { useState } from "react";
import { PhoneIcon } from "@phosphor-icons/react";
import { startCall, useCallState } from "../data/calls";
import { startConversation } from "../data/chat";
import { LIVE_BACKEND } from "../data/runtime";
import { cn } from "../lib/cn";
import { useToast } from "./Toast";

/**
 * An in-app voice call from a booking: opens (or reuses) the conversation with the other
 * person and rings them. Calls run on live accounts only; the prototype has no call server.
 */
export function CallButton({ peerId, peerName, className }: { peerId: string; peerName: string; className?: string }) {
  const call = useCallState();
  const toast = useToast();
  const [opening, setOpening] = useState(false);
  if (!LIVE_BACKEND) return null;
  const first = peerName.trim().split(/\s+/)[0] || "them";
  return (
    <button type="button" className={cn("message-link", className)} disabled={opening || !!call.call || call.busy}
      onClick={async () => {
        setOpening(true);
        try { await startCall(await startConversation(peerId), "voice"); }
        catch (e) { toast(e instanceof Error ? e.message : "The call could not start. Please try again.", "error"); }
        finally { setOpening(false); }
      }}>
      <PhoneIcon size={17} aria-hidden />Call {first} in the app
    </button>
  );
}
