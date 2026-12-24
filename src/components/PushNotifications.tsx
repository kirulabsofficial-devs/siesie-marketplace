import { useCallback, useEffect, useState } from "react";
import { BellRingingIcon, PhoneIncomingIcon, XIcon } from "@phosphor-icons/react";
import { LIVE_BACKEND } from "../data/runtime";
import {
  readPushStatus, readVoiceStatus, setVoiceCalls, testPush, testVoiceCall, turnOffPush, turnOnPush,
  type PushStatus, type VoiceStatus,
} from "../lib/push";
import { cn } from "../lib/cn";
import { Button, Tile } from "./ui";
import { useToast } from "./Toast";

const BLOCKED = "Notifications are blocked for Siesie in this browser. Allow them in your browser's site settings for siesie.app, then turn them on here.";
const INSTALL_FIRST = "On iPhone and iPad, add Siesie to your Home Screen first: tap the Share button, then Add to Home Screen. Open Siesie from your Home Screen and turn notifications on there.";
const UNSUPPORTED = "This browser can't get notifications. Use Chrome, Edge, Firefox or Safari to turn them on.";
const DISMISS_KEY = "siesie.push.prompt.dismissed";

function usePush(userId: string) {
  const toast = useToast();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    readPushStatus().then((s) => { if (live) setStatus(s); }, () => { if (live) setStatus("off"); });
    return () => { live = false; };
  }, [userId]);
  const act = useCallback(async (work: () => Promise<PushStatus | void>, done?: (s: PushStatus | void) => string | null) => {
    setBusy(true);
    try {
      const next = await work();
      if (next) setStatus(next);
      const message = done?.(next);
      if (message) toast(message, next === "on" || next === "off" || next === undefined ? "success" : "error");
    } catch (error) {
      toast(error instanceof Error ? error.message : "That didn't work. Try again.", "error");
    } finally { setBusy(false); }
  }, [toast]);
  const turnOn = () => act(() => turnOnPush(userId), (s) =>
    s === "on" ? "Notifications are on. Calls and new requests will reach this device." : s === "blocked" ? BLOCKED : null);
  return { status, busy, turnOn, act };
}

/**
 * On the Requests page: a worker who hasn't turned notifications on is asked once per visit.
 * Hidden once they are on, blocked, or can't work in this browser.
 */
export function PushPrompt({ userId }: { userId: string }) {
  const { status, busy, turnOn } = usePush(userId);
  const [dismissed, setDismissed] = useState(() => { try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; } });
  if (!LIVE_BACKEND || dismissed || (status !== "off" && status !== "install-first")) return null;
  const dismiss = () => { setDismissed(true); try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* shown again next visit */ } };
  return (
    <Tile flat className="mb-6 flex items-start gap-3 p-4 sm:p-5" aria-labelledby="push-prompt-h">
      <BellRingingIcon size={24} className="mt-0.5 shrink-0 text-icon" aria-hidden />
      <div className="min-w-0 flex-1">
        <h2 id="push-prompt-h" className="font-bold">Don't miss calls and new requests</h2>
        <p className="mt-1 text-sm text-ink-soft">
          {status === "install-first" ? INSTALL_FIRST : "Turn on notifications and your phone will ring when a customer calls, and tell you the moment a new request comes in, even when Siesie is closed."}
        </p>
        {status === "off" && <Button className="mt-3" size="sm" busy={busy} onClick={() => void turnOn()}>Turn on notifications</Button>}
      </div>
      <button type="button" className="header-action shrink-0" aria-label="Not now" onClick={dismiss}><XIcon size={18} /></button>
    </Tile>
  );
}

/** On the worker's profile: notifications for this device, on or off, with a test. */
export function PushSettings({ userId, className }: { userId: string; className?: string }) {
  const { status, busy, turnOn, act } = usePush(userId);
  if (!LIVE_BACKEND) return null;
  return (
    <Tile flat className={cn("p-5 sm:p-7", className)} aria-labelledby="push-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="push-h" className="flex items-center gap-2 text-xl font-bold">
            <BellRingingIcon size={22} className="text-icon" aria-hidden /> Calls and requests on this device
          </h2>
          <p className="mt-1 text-sm text-ink-soft">Your phone rings when a customer calls you, and tells you the moment a new request comes in, even when Siesie is closed.</p>
        </div>
        {status === "on" && <span className="rounded-full bg-celadon-wash px-2.5 py-0.5 text-xs font-bold text-celadon-deep">On</span>}
      </div>
      <div className="mt-4" role="status" aria-live="polite">
        {status === null && <p className="text-sm text-ink-soft">Checking this device…</p>}
        {status === "on" && <p className="text-sm text-ink">This device gets your calls and new requests. Calls use your phone's notification sound and vibration.</p>}
        {status === "off" && <p className="text-sm text-ink">Off on this device.</p>}
        {status === "blocked" && <p className="text-sm text-kiln-deep">{BLOCKED}</p>}
        {status === "install-first" && <p className="text-sm text-ink">{INSTALL_FIRST}</p>}
        {status === "unsupported" && <p className="text-sm text-ink">{UNSUPPORTED}</p>}
      </div>
      {(status === "off" || status === "on") && (
        <div className="mt-4 flex flex-wrap gap-2">
          {status === "off" && <Button busy={busy} onClick={() => void turnOn()}>Turn on notifications</Button>}
          {status === "on" && <>
            <Button variant="secondary" busy={busy} onClick={() => void act(() => testPush(), () => "Test sent. It should arrive on this device in a few seconds.")}>Send a test notification</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void act(() => turnOffPush(), () => "Notifications are off on this device.")}>Turn off</Button>
          </>}
        </div>
      )}
    </Tile>
  );
}

/**
 * On the worker's profile: Siesie phones them when they miss a call or get a new request, and plays a short
 * message. It reaches a phone with no internet. On until they turn it off; a test call shows what it's like.
 */
export function VoiceCallSettings({ phone, className }: { phone?: string; className?: string }) {
  const toast = useToast();
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!LIVE_BACKEND) return;
    let live = true;
    readVoiceStatus().then((s) => { if (live) setStatus(s); }, () => { if (live) setUnavailable(true); });
    return () => { live = false; };
  }, []);
  if (!LIVE_BACKEND) return null;
  const number = phone?.trim() || "your phone";
  const act = async (work: () => Promise<VoiceStatus>, message: string) => {
    setBusy(true);
    try {
      setStatus(await work());
      toast(message, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : "That didn't work. Try again.", "error");
    } finally { setBusy(false); }
  };
  return (
    <Tile flat className={cn("p-5 sm:p-7", className)} aria-labelledby="voice-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="voice-h" className="flex items-center gap-2 text-xl font-bold">
            <PhoneIncomingIcon size={22} className="text-icon" aria-hidden /> Phone calls from Siesie
          </h2>
          <p className="mt-1 text-sm text-ink-soft">
            When you miss a call on Siesie or get a new job request, Siesie phones {number} and plays a short message. It works without internet. Calls come between 6 am and 9 pm, at most one every 10 minutes.
          </p>
        </div>
        {status?.on && status.number && <span className="rounded-full bg-celadon-wash px-2.5 py-0.5 text-xs font-bold text-celadon-deep">On</span>}
      </div>
      <div className="mt-4" role="status" aria-live="polite">
        {!status && !unavailable && <p className="text-sm text-ink-soft">Checking…</p>}
        {unavailable && <p className="text-sm text-ink">Phone calls couldn't be checked. Refresh the page to try again.</p>}
        {status && !status.number && <p className="text-sm text-ink">Add a Ghana phone number to your profile to get these calls.</p>}
        {status?.number && !status.on && <p className="text-sm text-ink">Off. You still get texts, emails and notifications.</p>}
      </div>
      {status?.number && (
        <div className="mt-4 flex flex-wrap gap-2">
          {status.on ? <>
            <Button variant="secondary" busy={busy} onClick={() => void act(testVoiceCall, `Calling ${number} now. Pick up to hear the message.`)}>Call me now to test</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void act(() => setVoiceCalls(false), "Phone calls from Siesie are off.")}>Turn off phone calls</Button>
          </> : (
            <Button busy={busy} onClick={() => void act(() => setVoiceCalls(true), "Phone calls from Siesie are on.")}>Turn on phone calls</Button>
          )}
        </div>
      )}
    </Tile>
  );
}
