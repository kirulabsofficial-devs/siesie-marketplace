import { useEffect, useState } from "react";
import { CheckCircleIcon, XIcon } from "@phosphor-icons/react";
import { BRAND } from "../config";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

const DISMISS_KEY = "siesie.pwa.dismissed.v1";
let globalDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptSubscribers = new Set<(e: BeforeInstallPromptEvent | null) => void>();

function notifyPromptSubscribers(next: BeforeInstallPromptEvent | null) {
  globalDeferredPrompt = next;
  promptSubscribers.forEach((fn) => fn(next));
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    notifyPromptSubscribers(event as BeforeInstallPromptEvent);
  });
  window.addEventListener("appinstalled", () => {
    notifyPromptSubscribers(null);
  });
  // Register the PWA service worker for real users so Chrome/Edge/Android enable native Add to Home Screen.
  if (!navigator.webdriver && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    });
  }
}

export function openPwaInstallPrompt() {
  window.dispatchEvent(new CustomEvent("siesie:open-pwa-prompt"));
}

function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: fullscreen)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

function detectPlatform(): "ios" | "android" | "desktop" {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIos) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

export function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => globalDeferredPrompt);
  const [open, setOpen] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [installed, setInstalled] = useState(() => isStandaloneMode());
  const platform = detectPlatform();

  useEffect(() => {
    const onPrompt = (next: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(next);
      if (next && !isStandaloneMode() && !navigator.webdriver) {
        try {
          if (sessionStorage.getItem(DISMISS_KEY) !== "1") setOpen(true);
        } catch {
          setOpen(true);
        }
      }
    };
    promptSubscribers.add(onPrompt);
    const onInstalled = () => {
      setInstalled(true);
      setShowSteps(false);
      setTimeout(() => setOpen(false), 2400);
    };
    const onManualOpen = () => {
      setShowSteps(false);
      setOpen(true);
    };
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("siesie:open-pwa-prompt", onManualOpen);
    return () => {
      promptSubscribers.delete(onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      window.removeEventListener("siesie:open-pwa-prompt", onManualOpen);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || isStandaloneMode()) return;
    // Skip auto-popup inside automated Playwright test runs unless explicitly requested.
    const forced = Boolean((window as { __forcePwaPrompt?: boolean }).__forcePwaPrompt);
    if (navigator.webdriver && !forced) return;
    try {
      if (!forced && sessionStorage.getItem(DISMISS_KEY) === "1") return;
    } catch {
      /* sessionStorage unavailable */
    }
    const timer = window.setTimeout(() => {
      if (!isStandaloneMode()) setOpen(true);
    }, 1100);
    return () => window.clearTimeout(timer);
  }, []);

  if (!open) return null;

  function dismiss() {
    setOpen(false);
    setShowSteps(false);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
  }

  async function handlePrimaryAction() {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === "accepted") {
          notifyPromptSubscribers(null);
          setInstalled(true);
          setTimeout(() => setOpen(false), 2000);
          return;
        }
      } catch {
        /* fall through to step-by-step instructions */
      }
    }
    setShowSteps(true);
  }

  const isMobile = platform === "ios" || platform === "android";

  return (
    <aside
      aria-label={`Install ${BRAND.name} web app`}
      className="pwa-popup-enter fixed right-3 bottom-20 left-3 z-50 mx-auto max-w-sm sm:right-5 sm:bottom-5 sm:left-auto sm:mx-0 sm:w-[21.5rem]"
    >
      <div className="rounded-2xl border border-line bg-tile p-4 text-ink shadow-[var(--shadow-lift)]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-white">
              <img src="/icon-192.png" alt={`${BRAND.name} app icon`} className="size-8 object-contain" />
            </div>
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
                <span className="size-1.5 rounded-full bg-brand" aria-hidden />
                Recommended
              </span>
              <h2 className="mt-0.5 text-sm font-bold leading-snug text-ink">
                {isMobile ? `Add ${BRAND.name} to Home Screen` : `Install ${BRAND.name}`}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss install prompt"
            className="press -mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-grout hover:text-ink"
          >
            <XIcon className="size-4" aria-hidden />
          </button>
        </div>

        {installed ? (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-celadon-wash px-3 py-2 text-xs font-semibold text-celadon-deep">
            <CheckCircleIcon weight="fill" className="size-4 shrink-0" aria-hidden />
            <span>{BRAND.name} is installed on your device.</span>
          </div>
        ) : (
          <>
            <p className="mt-2.5 text-xs leading-relaxed text-ink-soft">
              {isMobile
                ? "Open Siesie from your home screen for faster booking."
                : "Open Siesie in its own window from your desktop."}
            </p>

            {showSteps && (
              <div className="mt-3 rounded-xl border border-line bg-canvas p-3 text-xs leading-relaxed text-ink-mid">
                {platform === "ios" ? (
                  <ol className="list-decimal space-y-1.5 pl-4">
                    <li>
                      Tap <strong className="text-ink">Share</strong> in Safari&apos;s toolbar.
                    </li>
                    <li>
                      Choose <strong className="text-ink">Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong className="text-ink">Add</strong>.
                    </li>
                  </ol>
                ) : platform === "android" ? (
                  <ol className="list-decimal space-y-1.5 pl-4">
                    <li>
                      Tap the browser menu (<strong className="text-ink">⋮</strong>) in the top corner.
                    </li>
                    <li>
                      Tap <strong className="text-ink">Add to Home screen</strong> or <strong className="text-ink">Install app</strong>.
                    </li>
                  </ol>
                ) : (
                  <ol className="list-decimal space-y-1.5 pl-4">
                    <li>
                      Click the <strong className="text-ink">Install</strong> icon in your address bar (or menu <strong className="text-ink">⋮</strong>).
                    </li>
                    <li>
                      Select <strong className="text-ink">Install Siesie</strong> or <strong className="text-ink">Add to Dock</strong>.
                    </li>
                  </ol>
                )}
              </div>
            )}

            <div className="mt-3.5 flex items-center gap-2">
              {!showSteps ? (
                <button
                  type="button"
                  onClick={handlePrimaryAction}
                  className="press inline-flex min-h-9 flex-1 items-center justify-center rounded-xl bg-brand-fill px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-hover"
                >
                  {isMobile ? "Add to Home Screen" : "Install"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={dismiss}
                  className="press inline-flex min-h-9 flex-1 items-center justify-center rounded-xl bg-brand-fill px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-hover"
                >
                  Done
                </button>
              )}

              <button
                type="button"
                onClick={dismiss}
                className="press inline-flex min-h-9 items-center justify-center rounded-xl px-3 text-xs font-semibold text-ink-soft transition-colors hover:bg-grout hover:text-ink"
              >
                Later
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
