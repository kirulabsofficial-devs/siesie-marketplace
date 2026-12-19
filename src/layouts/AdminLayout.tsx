import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ArrowSquareOutIcon, BroadcastIcon, CalendarCheckIcon, ChartBarIcon, GaugeIcon, GearIcon, HandshakeIcon, HardHatIcon, ListIcon, PaperPlaneTiltIcon, ReceiptIcon, ScalesIcon, SealCheckIcon, SignOutIcon, UserPlusIcon, UsersIcon, XIcon } from "@phosphor-icons/react";
import { Brand } from "../components/Brand";
import { DemoBar } from "../components/DemoBar";
import { NoticeBell } from "../components/NoticeBell";
import { SiteFooter } from "../components/SiteFooter";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { getDb, refreshSession, signOut, useDb } from "../data/store";
import { isPartnerNotice, usePartnerQueue } from "../data/partners";
import { cn } from "../lib/cn";
import type { Notice } from "../data/types";

/** Admin notices open the page where the admin acts on them. */
function adminLink(n: Notice) {
  if (!n.jobId) return isPartnerNotice(n.text) ? "/admin/partners" : "/admin/verifications";
  const job = getDb().jobs.find((j) => j.id === n.jobId);
  if (job?.payout && job.payout.status !== "sent") return "/admin/payouts";
  if (job?.dispute) return `/admin/disputes/${job.id}`;
  return "/admin/transactions";
}

type Item = { to: string; label: string; icon: typeof GaugeIcon; end?: boolean; count?: number; urgent?: boolean };

/**
 * Operations HQ. Dense and calm: no editorial styling, grouped navigation, counts on
 * the queues that need someone, and every figure drawn from real records.
 */
export function AdminLayout() {
  const userId = useDb((d) => d.session?.userId);
  const counts = useDb((d) => ({
    // Unread ID verification notices on the admin dashboard.
    verify: d.notices.filter((n) => !n.read && !n.jobId && /verified/i.test(n.text)).length,
    // Includes payouts from dispute decisions, whose jobs are already closed.
    payouts: d.jobs.filter((j) => j.payout && j.payout.status !== "sent").length,
    disputes: d.jobs.filter((j) => j.status === "disputed").length,
    // Open support cases, and low check-ins whose payment is still held (someone should call before it releases).
    cases: (d.supportCases ?? []).filter((c) => c.status === "open").length
      + (d.feedback ?? []).filter((f) => f.rating !== undefined && f.rating <= 3 && d.jobs.some((j) => j.id === f.jobId && j.status === "completed")).length,
    urgentCases: (d.supportCases ?? []).some((c) => c.status === "open" && c.urgency === "high")
      || (d.feedback ?? []).some((f) => f.rating !== undefined && f.rating <= 3 && d.jobs.some((j) => j.id === f.jobId && j.status === "completed")),
  }));
  const partnerApplications = usePartnerQueue();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
    void refreshSession();
  }, [pathname]);

  const groups: { title: string; items: Item[] }[] = [
    { title: "", items: [{ to: "/admin", label: "Overview", icon: GaugeIcon, end: true }] },
    {
      title: "Queues",
      items: [
        { to: "/admin/verifications", label: "Verifications", icon: SealCheckIcon, count: counts.verify },
        { to: "/admin/partners", label: "Partner Managers", icon: HandshakeIcon, count: partnerApplications },
        { to: "/admin/payouts", label: "Payouts to release", icon: PaperPlaneTiltIcon, count: counts.payouts },
        { to: "/admin/disputes", label: "Disputes", icon: ScalesIcon, count: counts.disputes, urgent: true },
        { to: "/admin/insights", label: "Customer insights", icon: ChartBarIcon, count: counts.cases, urgent: counts.urgentCases },
      ],
    },
    {
      title: "Records",
      items: [
        { to: "/admin/signups", label: "Sign-ups", icon: UserPlusIcon },
        { to: "/admin/bookings", label: "Bookings", icon: CalendarCheckIcon },
        { to: "/admin/professionals", label: "Professionals", icon: HardHatIcon },
        { to: "/admin/customers", label: "Customers", icon: UsersIcon },
        { to: "/admin/transactions", label: "Escrow & payments", icon: ReceiptIcon },
      ],
    },
    { title: "Settings", items: [{ to: "/admin/availability", label: "Application availability", icon: BroadcastIcon }, { to: "/admin/settings", label: "Commission and rules", icon: GearIcon }] },
  ];

  const nav = (
    <nav className="admin-nav" aria-label="Admin">
      {groups.map((g) => (
        <div key={g.title || "main"} className="admin-nav-group">
          {g.title && <p className="admin-nav-title">{g.title}</p>}
          {g.items.map((it) => (
            <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => cn("admin-nav-link", isActive && "is-active")}>
              <it.icon className="size-[18px] shrink-0" aria-hidden />
              <span className="flex-1">{it.label}</span>
              {!!it.count && <span className={cn("admin-nav-count", it.urgent && "is-urgent")}>{it.count}</span>}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-tile focus:px-4 focus:py-2 focus:font-bold focus:shadow-[var(--shadow-lift)]">
        Skip to content
      </a>
      <DemoBar />

      <div className="flex flex-1">
        {/* The rail stretches with the page; only its contents stick, so the colour never stops short. */}
        <aside className="admin-rail hidden lg:block">
          <div className="admin-rail-inner">
            <div className="px-2 pb-5"><Brand to="/admin" suffix="Admin" /></div>
            {nav}
            <div className="mt-auto flex flex-col gap-1 border-t border-line pt-3">
              <Link to="/" className="admin-nav-link"><ArrowSquareOutIcon className="size-[18px]" aria-hidden />Public site</Link>
              <button onClick={signOut} className="admin-nav-link"><SignOutIcon className="size-[18px]" aria-hidden />Log out</button>
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="app-header">
            <div className="app-header-inner !max-w-none">
              <div className="lg:hidden"><Brand to="/admin" suffix="Admin" /></div>
              <div className="ml-auto flex items-center gap-1.5">
                <ThemeToggle tone="plain" />
                {userId && <NoticeBell userId={userId} linkFor={adminLink} />}
                <button className="header-icon lg:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="admin-menu" aria-label={open ? "Close menu" : "Open menu"}>
                  {open ? <XIcon className="size-5" aria-hidden /> : <ListIcon className="size-5" aria-hidden />}
                </button>
              </div>
            </div>
            {open && (
              <div id="admin-menu" className="animate-drawer border-t border-line bg-tile p-3 lg:hidden">
                {nav}
                <button onClick={signOut} className="admin-nav-link mt-2 w-full border-t border-line pt-2"><SignOutIcon className="size-[18px]" aria-hidden />Log out</button>
              </div>
            )}
          </header>

          <main key={pathname} id="main" className="animate-page mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-16 sm:px-8 sm:py-10">
            <Outlet />
          </main>

          <SiteFooter compact columns={[]} />
        </div>
      </div>
    </div>
  );
}
