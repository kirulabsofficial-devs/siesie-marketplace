import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { CalendarCheckIcon, ChatCircleIcon, ListIcon, MapPinIcon, SignOutIcon, XIcon } from "@phosphor-icons/react";
import { Brand } from "../components/Brand";
import { DemoBar } from "../components/DemoBar";
import { NoticeBell } from "../components/NoticeBell";
import { BottomNav } from "../components/BottomNav";
import { SiteFooter } from "../components/SiteFooter";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { Avatar, Dialog } from "../components/ui";
import { currentUserName, findCustomer, signOut, useDb } from "../data/store";
import { useUnreadChats } from "../data/chat";
import { useAssistantUnread } from "../data/assistant";
import { AREAS, SERVICES } from "../config";
import type { ServiceId } from "../data/types";
import { cn } from "../lib/cn";
import { firstName } from "../lib/format";
import { useScrolled } from "../lib/motion";
import { LIVE_BACKEND } from "../data/runtime";
import { useAppMode } from "../data/platform";
import { WaitlistHeader } from "../pages/Waitlist";

const FOOTER_SERVICES: ServiceId[] = ["cleaning", "tiling", "plumbing", "electrical", "carpentry", "maintenance"];

export function PublicLayout() {
  const session = useDb((d) => d.session);
  const name = useDb(currentUserName);
  const photo = useDb((d) => (d.session?.role === "customer" ? findCustomer(d, d.session.userId)?.avatar : undefined));
  const { pathname, hash, search } = useLocation();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [areaModal, setAreaModal] = useState(false);
  const [currentArea, setCurrentArea] = useState(() => {
    try {
      const saved = localStorage.getItem("selected_area");
      return saved && AREAS.includes(saved) ? saved : "East Legon";
    } catch {
      return "East Legon";
    }
  });

  const scrolled = useScrolled(12);

  useEffect(() => {
    setMenu(false);
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);

  const selectArea = (a: string) => {
    setCurrentArea(a);
    try {
      localStorage.setItem("selected_area", a);
    } catch { /* the choice still applies for this visit */ }
    setAreaModal(false);
    if (pathname.startsWith("/search") || pathname.startsWith("/map")) {
      const next = new URLSearchParams(search);
      next.set("area", a);
      navigate(`${pathname.startsWith("/map") ? "/map" : "/search"}?${next}`);
    }
  };

  const links = [
    { to: "/search", label: "Find a worker" },
    { to: "/map", label: "Map" },
    { to: "/#how-it-works", label: "How it works" },
    { to: "/join", label: "For workers" },
  ];

  const signedInCustomer = session?.role === "customer";
  const unreadChats = useUnreadChats() + useAssistantUnread();
  const isMessages = pathname.startsWith("/messages");
  const home = session?.role === "worker" ? "/work" : session?.role === "admin" ? "/admin" : null;

  // Waitlist mode, someone without access (the team sign-in or a legal page): no app chrome to wander into.
  const preview = useAppMode().mode === "waitlist" && LIVE_BACKEND && !(session && session.access !== false);
  // Worker sign-up and the partner application: no menus, tabs or footer to wander into half-way. Answers so far are kept on the device.
  const joining = pathname === "/join";
  if (joining || pathname === "/partner/apply") {
    return (
      <div className="public-shell flex min-h-dvh flex-col bg-canvas text-ink">
        <header className="public-header">
          <div className="public-header-inner">
            <Brand />
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              {joining && !session && <Link to="/login?as=worker" className="inline-flex min-h-11 items-center px-2.5 text-[15px] font-bold text-brand hover:underline">Log in</Link>}
              <Link to={joining ? "/" : "/partner"} className="header-ghost">Exit</Link>
            </div>
          </div>
        </header>
        <DemoBar />
        <main id="main" className="flex flex-1 flex-col"><Outlet /></main>
      </div>
    );
  }
  if (preview) {
    return (
      <div className="public-shell flex min-h-dvh flex-col bg-canvas text-ink">
        <WaitlistHeader links={[{ to: "/#join", label: "Join the waitlist" }, { to: "/partner", label: "Become a Partner Manager" }]} />
        <main id="main" className="animate-page flex-1"><Outlet /></main>
      </div>
    );
  }

  return (
    <div className={cn("public-shell flex min-h-dvh flex-col bg-canvas text-ink", isMessages && "messages-shell")}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-tile focus:px-4 focus:py-2 focus:font-bold focus:shadow-[var(--shadow-lift)]">
        Skip to content
      </a>

      <header className={cn("public-header", scrolled && "is-scrolled")}>
        <div className="public-header-inner">
          <div className="flex min-w-0 items-center gap-3 lg:gap-5">
            <Brand />
            {/* The neighbourhood is the most consulted piece of context in a local marketplace, so it stays in view. */}
            <button type="button" onClick={() => setAreaModal(true)} className="location-pill">
              <MapPinIcon className="size-4 shrink-0 text-brand" aria-hidden />
              <span className="truncate">{currentArea}</span>
              <span className="location-pill-change" aria-hidden>Change</span>
              <span className="sr-only">, change your neighbourhood</span>
            </button>
          </div>

          <nav className="public-nav" aria-label="Main">
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} className={({ isActive }) => cn("public-nav-link", isActive && !l.to.includes("#") && "is-active")}>
                {l.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            <ThemeToggle className="hidden sm:block" tone="plain" />
            {signedInCustomer ? (
              <>
                <Link to="/messages" className="header-icon hidden lg:grid" aria-label={`Messages${unreadChats ? `, ${unreadChats} unread` : ""}`}>
                  <ChatCircleIcon size={20} aria-hidden />
                  {unreadChats > 0 && <span className="header-count">{unreadChats > 9 ? "9+" : unreadChats}</span>}
                </Link>
                <Link to="/jobs" className="header-icon hidden lg:grid" aria-label="Bookings">
                  <CalendarCheckIcon size={20} aria-hidden />
                </Link>
                <NoticeBell userId={session!.userId} jobBase="/jobs" messageBase="/messages" />
                <Link to="/account" className="account-chip">
                  <Avatar name={name || "Member"} id={session!.userId} src={photo} size="sm" />
                  <span className="hidden lg:inline">{name ? firstName(name) : "Account"}</span>
                  <span className="sr-only">Your account</span>
                </Link>
                <button type="button" onClick={signOut} className="header-action hidden lg:inline-flex"><SignOutIcon size={20} />Log out</button>
              </>
            ) : home ? (
              <Link to={home} className="header-cta">Dashboard</Link>
            ) : (
              <>
                <Link to="/login" className="header-ghost">Log in</Link>
                <Link to="/join" className="header-cta hidden sm:inline-flex">Join as a worker</Link>
              </>
            )}

            <button className="header-icon lg:hidden" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-controls="mobile-menu" aria-label={menu ? "Close menu" : "Open menu"}>
              {menu ? <XIcon className="size-5" aria-hidden /> : <ListIcon className="size-5" aria-hidden />}
            </button>
          </div>
        </div>

        {menu && (
          <nav id="mobile-menu" className="mobile-menu animate-drawer lg:hidden" aria-label="Mobile">
            <button type="button" onClick={() => { setMenu(false); setAreaModal(true); }} className="mobile-menu-link">
              <MapPinIcon className="size-5 text-brand" aria-hidden />
              <span className="flex-1">{currentArea}</span>
              <span className="text-sm font-semibold text-brand">Change</span>
            </button>
            {links.map((l) => (
              <Link key={l.to} to={l.to} onClick={() => setMenu(false)} className="mobile-menu-link">{l.label}</Link>
            ))}
            <div className="mobile-menu-row">
              <span>Appearance</span>
              <ThemeToggle />
            </div>
            {signedInCustomer ? (
              <>
                <Link to="/account" onClick={() => setMenu(false)} className="mobile-menu-link">Your account</Link>
                <Link to="/jobs" onClick={() => setMenu(false)} className="mobile-menu-link">My bookings</Link>
                <Link to="/messages" onClick={() => setMenu(false)} className="mobile-menu-link">Messages{unreadChats ? ` (${unreadChats} unread)` : ""}</Link>
                <button onClick={() => { setMenu(false); signOut(); }} className="mobile-menu-link text-kiln-deep">
                  <SignOutIcon className="size-5" aria-hidden />
                  Log out
                </button>
              </>
            ) : !home && (
              <div className="mobile-menu-actions">
                <Link to="/login" onClick={() => setMenu(false)} className="header-ghost">Log in or sign up</Link>
                <Link to="/join" onClick={() => setMenu(false)} className="header-cta">Join as a worker</Link>
              </div>
            )}
          </nav>
        )}
      </header>
      <DemoBar />

      {/* Keyed on pathname only, so typing in search (which changes the query string) does not restart the transition and steal focus. */}
      <main key={isMessages ? "messages" : pathname} id="main" className={isMessages ? "messages-main" : "animate-page flex-1"}>
        <Outlet />
      </main>

      <BottomNav />

      <Dialog open={areaModal} onClose={() => setAreaModal(false)} title="Where's home?">
        <p className="mb-4 text-[0.9375rem] text-ink-soft">Choose your neighbourhood in Greater Accra, Tema or Kumasi and we'll show the verified workers closest to you.</p>
        <div className="grid max-h-80 grid-cols-1 gap-2 overflow-y-auto pr-1 min-[400px]:grid-cols-2">
          {AREAS.map((area) => (
            <button
              key={area}
              type="button"
              onClick={() => selectArea(area)}
              aria-pressed={currentArea === area}
              className={cn(
                "press flex min-h-12 items-center gap-2 rounded-xl border px-3 text-left text-sm font-semibold",
                currentArea === area ? "border-brand bg-brand-wash text-brand" : "border-line-strong bg-tile text-ink-mid hover:bg-tile-dim",
              )}
            >
              <MapPinIcon className={cn("size-4 shrink-0", currentArea === area ? "text-brand" : "text-ink-faint")} aria-hidden />
              <span className="truncate">{area}</span>
            </button>
          ))}
        </div>
      </Dialog>

      {!isMessages && (
        <SiteFooter
          className="public-footer dock-clearance"
          tagline="Verified artisans, transparent prices, and your booking kept together from first message to finished job."
          columns={[
            { title: "Services", links: [...FOOTER_SERVICES.map((s) => ({ label: SERVICES[s].label, to: `/search?service=${s}` })), { label: "All services", to: "/search" }] },
            { title: "For workers", links: [{ label: "Join with Ghana Card", to: "/join" }, { label: "Worker sign in", to: "/login?as=worker" }, { label: "Become a Partner Manager", to: "/partner" }] },
            {
              title: "Company",
              links: [
                { label: "Find a worker", to: "/search" },
                { label: "How it works", to: "/#how-it-works" },
                ...(LIVE_BACKEND ? [] : [{ label: "Escrow protection", to: "/#how-payment-works" }]),
                { label: "Terms of Service", to: "/terms" },
                { label: "Privacy Policy", to: "/privacy" },
              ],
            },
          ]}
        />
      )}
    </div>
  );
}
