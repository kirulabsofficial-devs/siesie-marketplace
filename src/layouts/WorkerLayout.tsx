import { useEffect } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { BriefcaseIcon, ChatCircleIcon, SignOutIcon, TrayIcon, UserIcon, WalletIcon } from "@phosphor-icons/react";
import { Brand } from "../components/Brand";
import { DemoBar } from "../components/DemoBar";
import { NoticeBell } from "../components/NoticeBell";
import { TabDock, type DockTab } from "../components/TabDock";
import { SiteFooter } from "../components/SiteFooter";
import { Avatar } from "../components/ui";
import { ThemeToggle } from "../components/ThemeSwitcher";
import { findWorker, signOut, useDb } from "../data/store";
import { useUnreadChats } from "../data/chat";
import { cn } from "../lib/cn";
import { firstName } from "../lib/format";
import { useScrolled } from "../lib/motion";

export function WorkerLayout() {
  const session = useDb((d) => d.session)!;
  const worker = useDb((d) => findWorker(d, session.userId));
  const requests = useDb((d) => d.jobs.filter((j) => j.workerId === session.userId && j.status === "requested").length);
  const disputes = useDb((d) => d.jobs.filter((j) => j.workerId === session.userId && j.status === "disputed").length);
  const { pathname } = useLocation();
  const scrolled = useScrolled(8);
  const unreadChats = useUnreadChats();
  const isMessages = pathname.startsWith("/work/messages");
  const inConversation = pathname.startsWith("/work/messages/");

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  const tabs: DockTab[] = [
    { to: "/work", label: "Requests", icon: TrayIcon, end: true, badge: requests, badgeLabel: "new" },
    { to: "/work/jobs", label: "Jobs", icon: BriefcaseIcon, badge: disputes, urgent: true, badgeLabel: "disputed" },
    { to: "/work/messages", label: "Messages", icon: ChatCircleIcon, badge: unreadChats, badgeLabel: "unread" },
    { to: "/work/earnings", label: "Earnings", icon: WalletIcon },
    { to: "/work/profile", label: "Profile", icon: UserIcon },
  ];

  const activeIndex = tabs.findIndex((tab) => tab.end ? pathname === tab.to : pathname.startsWith(tab.to));

  return (
    <div className={cn("flex min-h-dvh flex-col bg-canvas text-ink", isMessages && "messages-shell")}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-tile focus:px-4 focus:py-2 focus:font-bold focus:shadow-[var(--shadow-lift)]"
      >
        Skip to content
      </a>
      <DemoBar />

      <header className={cn("app-header worker-header", scrolled && "is-scrolled")}>
        <div className="app-header-inner">
          <Brand to="/work" suffix="Worker" />

          {/* Desktop keeps a real nav bar; phones use the dock at the bottom. */}
          <nav className="hidden gap-1 lg:flex" aria-label="Worker">
            {tabs.map((t) => (
              <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => cn("public-nav-link gap-2", isActive && "is-active")}>
                {t.label}
                {!!t.badge && <span className={cn("grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs font-bold", t.urgent ? "bg-kiln text-white" : "bg-brand-fill text-on-brand")}>{t.badge}</span>}
              </NavLink>
            ))}
          </nav>

          {/* One icon language in the header: 20px regular glyphs on 44px targets, no rings. */}
          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
            <ThemeToggle tone="plain" />
            <NoticeBell userId={session.userId} jobBase="/work/jobs" messageBase="/work/messages" />
            {worker && <Avatar name={worker.name} id={worker.id} src={worker.avatar} size="sm" className="mx-1 hidden sm:block" />}
            <button type="button" onClick={signOut} className="header-action" aria-label={`Log out${worker ? ` ${firstName(worker.name)}` : ""}`}>
              <SignOutIcon size={20} />
              <span className="hidden sm:inline">Log out</span>
            </button>
          </div>
        </div>
      </header>

      <main key={isMessages ? "messages" : pathname} id="main" className={isMessages ? "messages-main" : "animate-page mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-10"}>
        <Outlet />
      </main>

      {!isMessages && <SiteFooter compact className="dock-clearance lg:pb-[22px]" columns={[]} />}

      <TabDock tabs={tabs} activeIndex={activeIndex} label="Worker" className={cn("lg:hidden", inConversation && "hidden md:block")} />
    </div>
  );
}
