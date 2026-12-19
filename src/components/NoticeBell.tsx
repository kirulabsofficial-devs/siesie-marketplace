import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { BellIcon, SpeakerHighIcon, SpeakerSlashIcon } from "@phosphor-icons/react";
import { markNoticesRead, useDb } from "../data/store";
import { isPartnerHubNotice } from "../data/partners";
import { ago } from "../lib/format";
import { setNotificationSound, useNotificationSound } from "../lib/sounds";
import type { Notice } from "../data/types";

/** Gap kept between the panel and every edge of the screen. */
const EDGE = 16;
const PANEL_MAX = 352;

/**
 * Where the panel goes: under the bell, right-aligned to it, but always fully on screen.
 * On a phone that means edge to edge with a 16px gutter, whatever the bell's position.
 */
function placement(button: HTMLElement) {
  const rect = button.getBoundingClientRect();
  const viewport = document.documentElement.clientWidth;
  const width = Math.min(PANEL_MAX, viewport - EDGE * 2);
  const left = Math.min(Math.max(rect.right - width, EDGE), viewport - EDGE - width);
  const top = rect.bottom + 8;
  return { top, left, width, maxHeight: Math.max(160, Math.min(window.innerHeight * 0.7, window.innerHeight - top - EDGE)) };
}

/**
 * `jobBase` links each notice to its job page and `messageBase` a missed call to its
 * conversation; pass `linkFor` instead where notices belong to different pages (admins).
 */
export function NoticeBell({ userId, jobBase = "", messageBase, linkFor, onBrand }: { userId: string; jobBase?: string; messageBase?: string; linkFor?: (n: Notice) => string; onBrand?: boolean }) {
  const notices = useDb((d) => d.notices.filter((n) => n.to === userId).slice(0, 8));
  const unread = notices.filter((n) => !n.read).length;
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<ReturnType<typeof placement> | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const sound = useNotificationSound();

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  // Measure before paint so the panel never flashes in the wrong place.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const update = () => button.current && setPlace(placement(button.current));
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, { passive: true, capture: true });
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, { capture: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Pointer events cover mouse, touch and pen, so a tap outside closes it on phones too.
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!button.current?.contains(target) && !panel.current?.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(true); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const toggle = () => {
    setOpen((o) => !o);
    if (!open && unread) void Promise.resolve(markNoticesRead(userId)).catch((error) => window.dispatchEvent(new CustomEvent("siesie:error", { detail: error.message })));
  };

  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        className={onBrand ? "relative grid size-11 place-items-center rounded-[var(--radius-tile)] text-white hover:bg-white/10" : "header-icon"}
      >
        <BellIcon size={20} />
        {/* Small and tight to the bell's corner, cut out of the header by a 2px ring. */}
        {unread > 0 && <span className="figure absolute left-[calc(50%+3px)] top-[7px] grid h-4 min-w-4 place-items-center rounded-full bg-kiln px-1 text-[10px] font-bold leading-none text-white ring-2 ring-canvas">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {/* Portalled: the scrolled header's backdrop blur would otherwise trap a fixed panel inside it. */}
      {open && place && createPortal(
        <div
          ref={panel}
          id={panelId}
          role="region"
          aria-label="Notifications"
          className="animate-rise fixed z-50 flex flex-col overflow-hidden rounded-[var(--radius-tile)] bg-tile text-ink shadow-2xl ring-1 ring-grout-deep"
          style={{ top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-grout py-1 pl-4 pr-1.5">
            <p className="font-bold">Notifications</p>
            {/* A switch for the chime; calls always ring. Turning it on plays the chime once, as a sample. */}
            <button type="button" role="switch" aria-checked={sound} onClick={() => setNotificationSound(!sound)} title={sound ? "Notification sound is on" : "Notification sound is off"}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-bold text-ink-soft hover:bg-tile-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-brand">
              {sound ? <SpeakerHighIcon size={17} aria-hidden /> : <SpeakerSlashIcon size={17} aria-hidden />}
              Sound
            </button>
          </div>
          {notices.length === 0 ? (
            <p className="px-4 py-6 text-ink-soft">{linkFor ? "Nothing yet. Payouts, disputes and verifications that need you show up here." : "Nothing yet. Updates about your jobs show up here."}</p>
          ) : (
            <ul className="min-h-0 flex-1 divide-y divide-grout overflow-y-auto overscroll-contain">
              {notices.map((n) => (
                <li key={n.id}>
                  <Link to={n.link ?? (linkFor ? linkFor(n) : isPartnerHubNotice(n.text) ? "/partner/hub" : n.conversationId && messageBase ? `${messageBase}/${n.conversationId}` : n.jobId ? `${jobBase}/${n.jobId}` : jobBase)} onClick={() => close()} className="block px-4 py-3 hover:bg-tile-dim">
                    <p className="text-[0.9375rem] leading-snug">{n.text}</p>
                    <p className="mt-1 text-xs text-ink-soft">{ago(n.at)}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
