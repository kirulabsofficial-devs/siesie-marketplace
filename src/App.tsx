import { useEffect, type ComponentType, type ReactNode } from "react";
import { createBrowserRouter, createHashRouter, Navigate, Outlet, useLocation, useRouteError } from "react-router";
import { RouterProvider } from "react-router/dom";
import type { Role } from "./data/types";
import { clearLiveState, getDb, refreshSession, signOut, sweepExpiredWindows, useDb, useSessionState } from "./data/store";
import { LIVE_BACKEND } from "./data/runtime";
import { supabase } from "./data/supabase";
import { ToastProvider } from "./components/Toast";
import { CallOverlay } from "./components/CallOverlay";
import { NotificationSounds } from "./components/NotificationSounds";
import { PwaInstallPrompt } from "./components/PwaInstallPrompt";
import { installSoundUnlock } from "./lib/sounds";
import { startChatSync } from "./data/chat";
import { startAssistantSync } from "./data/assistant";
import { startHomeCare } from "./data/home";
import { PRIVATE_PREVIEW_MESSAGE, setPlatformNotice, startModeSync, useAppMode } from "./data/platform";
import { Waitlist } from "./pages/Waitlist";
import { isStaleCode, reloadForUpdate } from "./lib/updates";
import { getPendingWorkerReferral } from "./lib/workerReferrals";
import { PublicLayout } from "./layouts/PublicLayout";
import { Landing } from "./pages/Landing";
import { Search } from "./pages/Search";
import { NearbyMap } from "./pages/NearbyMap";
import { WorkerProfile } from "./pages/WorkerProfile";
import { BookingRequest } from "./pages/BookingRequest";
import { Login } from "./pages/Login";
import { Messages } from "./pages/Messages";
import { NotFound } from "./pages/NotFound";
import { CustomerJobs } from "./pages/customer/CustomerJobs";
import { CustomerJob } from "./pages/customer/CustomerJob";
import { Account } from "./pages/Account";

function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const session = useDb((d) => d.session);
  const { ready, error } = useSessionState();
  const { pathname, search } = useLocation();
  if (!ready) return <h1 className="session-loading" role="status">Opening your workspace…</h1>;
  if (error && !session) return <div className="session-loading" role="alert">{error}<button className="message-link" onClick={() => void refreshSession()}>Try again</button></div>;
  if (session?.role !== role) {
    return <Navigate to={`/login?as=${role}&next=${encodeURIComponent(pathname + search)}`} replace />;
  }
  return <>{children}</>;
}

/** Open to anyone in waitlist mode: the team sign-in, the legal pages and the Partner Manager pages. */
const OPEN_PAGES = new Set(["/login", "/terms", "/privacy", "/waitlist", "/partner", "/partners", "/partner/apply", "/partner/hub"]);

/**
 * Waitlist mode: the gate in front of every page. Until the server has said which mode
 * Siesie is in (and who is signed in), nothing but a neutral splash is drawn, so no one
 * glimpses the app. In waitlist mode the public gets the waitlist page, the team sign-in,
 * the legal pages and the Partner Manager page; everything else goes to the waitlist. Admins and accounts with early
 * access use the app as normal. An account without access is signed out with a note.
 * The server enforces the same rules (siesie_snapshot, sign-up and write triggers).
 */
function ModeGate({ children }: { children: ReactNode }) {
  const { mode } = useAppMode();
  const session = useDb((d) => d.session);
  const { ready } = useSessionState();
  const { pathname, search } = useLocation();
  const turnedAway = LIVE_BACKEND && mode === "waitlist" && session?.access === false;
  useEffect(() => {
    if (!turnedAway) return;
    setPlatformNotice(PRIVATE_PREVIEW_MESSAGE);
    void signOut();
  }, [turnedAway]);
  if (!LIVE_BACKEND || mode === "live") return <>{children}</>;
  if (mode === null || !ready) return <h1 className="session-loading" role="status">Opening Siesie…</h1>;
  if (session && session.access !== false) return <>{children}</>;
  if (pathname === "/") return <Waitlist />;
  if (OPEN_PAGES.has(pathname)) return <>{children}</>;
  // A Partner Manager's invite link: accounts can't be created yet, so it leads to the waitlist, which keeps the code.
  if (pathname === "/join" && getPendingWorkerReferral(search)) return <Navigate to="/#join" replace />;
  return <Navigate to="/" replace />;
}

/** Shown in place of a page that failed to render or load, instead of a blank screen. */
function RouteError() {
  const error = useRouteError();
  const stale = isStaleCode(error);
  // A new release replaced the files this tab was using: reload once to pick it up.
  useEffect(() => { if (stale) reloadForUpdate(); }, [stale]);
  return <div className="session-loading" role="alert">{stale ? "Siesie has been updated. Reloading this page…" : "Something went wrong on this page."}<button className="message-link" onClick={() => window.location.reload()}>{stale ? "Reload now" : "Try again"}</button></div>;
}

if (typeof window !== "undefined") {
  void refreshSession();
}

/*
 * The customer journey (browse, book, pay, message) ships in the first download. The
 * admin area, the professional workspace and the legal pages are each fetched the first
 * time they are opened, so a customer on a slow connection never pays for them.
 */
const adminArea = () => import("./routes/admin");
const workerArea = () => import("./routes/worker");
const legalPages = () => import("./routes/legal");
const partnerPages = () => import("./routes/partner");

/**
 * Shown while a page's file arrives on first load, styled like the existing "Opening your
 * workspace…" state. `data-route-loading` lets tests wait for the real page: a quiet
 * network is not enough, because the page's file is requested after the app has started.
 */
const loading = <h1 className="session-loading" role="status" data-route-loading>Opening…</h1>;
function page<M>(load: () => Promise<M>, name: { [K in keyof M]: M[K] extends ComponentType ? K : never }[keyof M]) {
  return { lazy: async () => ({ Component: (await load())[name] as ComponentType }), hydrateFallbackElement: loading };
}

/*
 * A browser router assumes the app owns the whole path. When the build is
 * served from a sub-path — a static preview host, a shared demo link — it would
 * try to match that host's path against these routes and land on NotFound.
 * Demo builds opt into a hash router, which is immune to where it is mounted.
 */
const createRouter = import.meta.env.VITE_HASH_ROUTER === "1" ? createHashRouter : createBrowserRouter;

const router = createRouter([{
  // The call overlay lives in the root route: it never unmounts between pages and can use links.
  element: <><ModeGate><Outlet /></ModeGate><PwaInstallPrompt /><CallOverlay /><NotificationSounds /></>,
  errorElement: <RouteError />,
  children: [
    // The waitlist page on its own address, so admins can preview it while Siesie is live.
    { path: "/waitlist", element: <Waitlist /> },
    {
      element: <PublicLayout />,
      children: [
        { path: "/", element: <Landing /> },
        { path: "/search", element: <Search /> },
        { path: "/map", element: <NearbyMap /> },
        { path: "/workers/:id", element: <WorkerProfile /> },
        { path: "/login", element: <Login /> },
        { path: "/join", ...page(workerArea, "WorkerJoin") },
        // Siesie's ID check. The page sends signed-out visitors to log in, and anyone else away.
        { path: "/verify-id", ...page(workerArea, "WorkerVerify") },
        { path: "/partner", ...page(partnerPages, "BecomePartner") },
        { path: "/partner/apply", ...page(partnerPages, "PartnerApply") },
        { path: "/partners", element: <Navigate to="/partner" replace /> },
        // Not behind RequireRole: a partner may hold a customer or a professional account. The server decides whose page it is.
        { path: "/partner/hub", ...page(partnerPages, "PartnerHub") },
        { path: "/terms", ...page(legalPages, "TermsOfService") },
        { path: "/terms-of-service", element: <Navigate to="/terms" replace /> },
        { path: "/privacy", ...page(legalPages, "PrivacyPolicy") },
        { path: "/privacy-policy", element: <Navigate to="/privacy" replace /> },
        // Not behind RequireRole: signed-out visitors get a log-in prompt, pros and admins are sent to their own profile.
        { path: "/account", element: <Account /> },
        { path: "/messages", element: <RequireRole role="customer"><Messages /></RequireRole> },
        { path: "/messages/:id", element: <RequireRole role="customer"><Messages /></RequireRole> },
        {
          path: "/book/:workerId",
          element: (
            <RequireRole role="customer">
              <BookingRequest />
            </RequireRole>
          ),
        },
        {
          path: "/jobs",
          element: (
            <RequireRole role="customer">
              <CustomerJobs />
            </RequireRole>
          ),
        },
        {
          path: "/jobs/:id",
          element: (
            <RequireRole role="customer">
              <CustomerJob />
            </RequireRole>
          ),
        },
        { path: "*", element: <NotFound /> },
      ],
    },
    {
      path: "/work",
      hydrateFallbackElement: loading,
      lazy: async () => {
        const { WorkerLayout } = await workerArea();
        return { element: <RequireRole role="worker"><WorkerLayout /></RequireRole> };
      },
      children: [
        { index: true, ...page(workerArea, "WorkerRequests") },
        { path: "jobs", ...page(workerArea, "WorkerJobs") },
        { path: "jobs/:id", ...page(workerArea, "WorkerJob") },
        { path: "earnings", ...page(workerArea, "WorkerEarnings") },
        { path: "profile", ...page(workerArea, "WorkerSettings") },
        { path: "messages", element: <Messages /> },
        { path: "messages/:id", element: <Messages /> },
      ],
    },
    {
      path: "/admin",
      hydrateFallbackElement: loading,
      lazy: async () => {
        const { AdminLayout } = await adminArea();
        return { element: <RequireRole role="admin"><AdminLayout /></RequireRole> };
      },
      children: [
        { index: true, ...page(adminArea, "AdminOverview") },
        { path: "signups", ...page(adminArea, "AdminUsers") },
        { path: "bookings", ...page(adminArea, "AdminBookings") },
        { path: "professionals", ...page(adminArea, "AdminProfessionals") },
        { path: "customers", ...page(adminArea, "AdminCustomers") },
        { path: "verifications", ...page(adminArea, "AdminVerifications") },
        { path: "partners", ...page(adminArea, "AdminPartners") },
        { path: "payouts", ...page(adminArea, "AdminPayouts") },
        { path: "disputes", ...page(adminArea, "AdminDisputes") },
        { path: "disputes/:id", ...page(adminArea, "AdminDispute") },
        { path: "transactions", ...page(adminArea, "AdminTransactions") },
        { path: "settings", ...page(adminArea, "AdminSettings") },
        { path: "insights", ...page(adminArea, "AdminInsights") },
        { path: "availability", ...page(adminArea, "AdminAvailability") },
      ],
    },
  ],
}]);

export function App() {
  useEffect(() => {
    const auth = supabase?.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && getDb().session?.userId !== session?.user.id)) clearLiveState();
      // Supabase auth callbacks must finish before making another auth request.
      setTimeout(() => void refreshSession(), 0);
    });
    const stopChat = startChatSync();
    const stopAssistant = startAssistantSync();
    const stopHomeCare = startHomeCare();
    const stopMode = startModeSync();
    const stopUnlock = installSoundUnlock();
    void refreshSession();
    const refresh = () => { if (document.visibilityState === "visible") void refreshSession(); };
    const logout = () => { void router.navigate("/", { replace: true, flushSync: true }); };
    // A tapped notification (public/sw.js) opens its page in the Siesie that is already open.
    const opened = (event: MessageEvent) => {
      const message = event.data as { type?: unknown; url?: unknown } | null;
      if (message?.type === "siesie:open" && typeof message.url === "string" && message.url.startsWith("/") && !message.url.startsWith("//")) void router.navigate(message.url);
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("siesie:logout", logout);
    navigator.serviceWorker?.addEventListener("message", opened);
    const sessionTimer = setInterval(refresh, 20_000);
    sweepExpiredWindows();
    const t = setInterval(sweepExpiredWindows, 60_000);
    return () => { auth?.data.subscription.unsubscribe(); stopChat(); stopAssistant(); stopHomeCare(); stopMode(); stopUnlock(); clearInterval(t); clearInterval(sessionTimer); window.removeEventListener("focus", refresh); window.removeEventListener("siesie:logout", logout); navigator.serviceWorker?.removeEventListener("message", opened); };
  }, []);

  return (
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>
  );
}
