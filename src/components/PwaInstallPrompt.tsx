import { useEffect, useState } from "react";
import { CheckCircleIcon, DeviceMobileIcon, DesktopTowerIcon, DownloadSimpleIcon, ExportIcon, PlusSquareIcon, SparkleIcon, XIcon } from "@phosphor-icons/react";
import { BRAND } from "../config";
import { KenteBand } from "./Kente";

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
      className="pwa-popup-enter fixed right-3 bottom-20 left-3 z-50 mx-auto max-w-md sm:right-5 sm:bottom-5 sm:left-auto sm:mx-0 sm:w-[23.5rem]"
    >
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-brand-edge bg-tile text-ink shadow-[var(--shadow-lift)] ring-1 ring-black/5">
        <KenteBand className="h-2 w-full" />

        <div className="p-4 sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="pwa-icon-float relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-2xl border border-grout-deep bg-white shadow-[var(--shadow-flush)]">
                <img src="/icon-192.png" alt={`${BRAND.name} app icon`} className="size-10 object-contain" />
              </div>
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 rounded-full bg-brand-wash px-2.5 py-0.5 text-[11px] font-extrabold text-brand">
                  <SparkleIcon weight="fill" className="size-3" aria-hidden />
                  Highly recommended
                </span>
                <h2 className="display-narrow mt-1 text-base leading-snug text-ink">
                  {isMobile ? `Add ${BRAND.name} to Home Screen` : `Install ${BRAND.name} Web App`}
                </h2>
              </div>
            </div>

            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss install recommendation"
              className="press -mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-grout hover:text-ink"
            >
              <XIcon className="size-4" aria-hidden />
            </button>
          </div>

          {installed ? (
            <div className="mt-3 flex items-center gap-2 rounded-xl bg-celadon-wash px-3.5 py-2.5 text-xs font-bold text-celadon-deep">
              <CheckCircleIcon weight="fill" className="size-4 shrink-0" aria-hidden />
              <span>{BRAND.name} is installed on your device!</span>
            </div>
          ) : (
            <>
              <p className="mt-2.5 text-xs leading-relaxed text-ink-soft">
                {platform === "ios"
                  ? "Launch Siesie full-screen from your iPhone or iPad Home Screen for 1-tap booking & instant job updates."
                  : platform === "android"
                    ? "Install the Siesie app on your phone for 1-tap access, faster loading & real-time booking updates."
                    : "Add Siesie to your desktop or dock for instant 1-click access and a distraction-free app window."}
              </p>

              {showSteps && (
                <div className="mt-3.5 rounded-xl border border-grout-deep bg-grout/70 p-3 text-xs text-ink-mid">
                  {platform === "ios" ? (
                    <ol className="flex flex-col gap-2">
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">1</span>
                        <span>
                          Tap the <strong className="text-ink">Share</strong> button{" "}
                          <ExportIcon className="inline size-3.5 text-brand" aria-hidden /> in Safari&apos;s bar.
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">2</span>
                        <span>
                          Choose <strong className="text-ink">Add to Home Screen</strong>{" "}
                          <PlusSquareIcon className="inline size-3.5 text-brand" aria-hidden />.
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">3</span>
                        <span>
                          Tap <strong className="text-ink">Add</strong> in the top corner.
                        </span>
                      </li>
                    </ol>
                  ) : platform === "android" ? (
                    <ol className="flex flex-col gap-2">
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">1</span>
                        <span>
                          Tap your browser menu <strong className="text-ink">⋮</strong> in the top corner.
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">2</span>
                        <span>
                          Tap <strong className="text-ink">Add to Home screen</strong> or <strong className="text-ink">Install app</strong>.
                        </span>
                      </li>
                    </ol>
                  ) : (
                    <ol className="flex flex-col gap-2">
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">1</span>
                        <span>
                          Click the <strong className="text-ink">Install</strong> icon in your browser&apos;s address bar (or menu <strong className="text-ink">⋮</strong>).
                        </span>
                      </li>
                      <li className="flex items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-fill text-[11px] font-bold text-white">2</span>
                        <span>
                          Select <strong className="text-ink">Install Siesie</strong> or <strong className="text-ink">Add to Dock</strong>.
                        </span>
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
                    className="press inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-full bg-brand-fill px-4 text-xs font-extrabold text-white shadow-[var(--shadow-brand)] transition-colors hover:bg-brand-hover"
                  >
                    {isMobile ? (
                      <DeviceMobileIcon weight="bold" className="size-4" aria-hidden />
                    ) : (
                      <DesktopTowerIcon weight="bold" className="size-4" aria-hidden />
                    )}
                    <span>
                      {deferredPrompt
                        ? isMobile
                          ? "Add to Home Screen"
                          : "Install Web App"
                        : isMobile
                          ? "Add to Home Screen"
                          : "Install Web App"}
                    </span>
                    <DownloadSimpleIcon weight="bold" className="size-3.5" aria-hidden />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={dismiss}
                    className="press inline-flex min-h-10 flex-1 items-center justify-center rounded-full bg-brand-fill px-4 text-xs font-extrabold text-white shadow-[var(--shadow-brand)] hover:bg-brand-hover"
                  >
                    Got it
                  </button>
                )}

                <button
                  type="button"
                  onClick={dismiss}
                  className="press inline-flex min-h-10 items-center justify-center rounded-full border border-line-strong bg-tile px-3.5 text-xs font-bold text-ink-soft hover:bg-grout hover:text-ink"
                >
                  Later
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
