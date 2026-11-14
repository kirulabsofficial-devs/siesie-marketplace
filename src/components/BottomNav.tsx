import { NavLink, useLocation } from "react-router";
import { CalendarCheckIcon, ChatCircleIcon, HouseIcon, MagnifyingGlassIcon, UserIcon } from "@phosphor-icons/react";
import { useDb } from "../data/store";
import { useUnreadChats } from "../data/chat";
import { cn } from "../lib/cn";

/**
 * Floating tab bar for phones.
 *
 * Five destinations is the ceiling for a bottom bar: past that, targets get too
 * narrow to hit reliably with a thumb. Labels stay visible at every state, so
 * nobody has to decode a row of bare icons. Icons are crisp 2D Phosphor glyphs,
 * filled for the active tab. The map is one tap from Explore.
 */
export function BottomNav() {
  const session = useDb((d) => d.session);
  const unreadChats = useUnreadChats();
  const activeJobs = useDb((d) => {
    if (!session) return 0;
    if (session.role === "customer") return d.jobs.filter((j) => j.customerId === session.userId && !["closed", "cancelled", "declined"].includes(j.status)).length;
    if (session.role === "worker") return d.jobs.filter((j) => j.workerId === session.userId && !["closed", "declined", "cancelled"].includes(j.status)).length;
    return 0;
  });

  const { pathname } = useLocation();

  // Screens that need the bottom edge for their own primary action, or the sign-in flow.
  const hideDock = pathname.startsWith("/workers/") || pathname.startsWith("/book/") || pathname.startsWith("/login") || pathname.startsWith("/join");
  if (hideDock) return null;

  const jobsHref = session?.role === "worker" ? "/work/jobs" : session?.role === "customer" ? "/jobs" : "/login?as=customer&next=/jobs";
  const inboxHref = session?.role === "worker" ? "/work/messages" : session?.role === "customer" ? "/messages" : "/login?as=customer&next=/messages";
  // Customers and signed-out visitors get the Account screen (which offers log in); pros and admins their own profile.
  const profileHref = session?.role === "worker" ? "/work/profile" : session?.role === "admin" ? "/admin" : "/account";

  const tabs = [
    { key: "home", to: "/", label: "Home", Icon: HouseIcon, active: pathname === "/" },
    { key: "explore", to: "/search", label: "Explore", Icon: MagnifyingGlassIcon, active: pathname.startsWith("/search") || pathname.startsWith("/map") },
    { key: "jobs", to: jobsHref, label: "Bookings", Icon: CalendarCheckIcon, active: pathname.startsWith("/jobs") || pathname.startsWith("/work/jobs"), badge: activeJobs },
    { key: "inbox", to: inboxHref, label: "Messages", Icon: ChatCircleIcon, active: pathname.startsWith("/messages") || pathname.startsWith("/work/messages"), badge: unreadChats },
    { key: "account", to: profileHref, label: "Account", Icon: UserIcon, active: pathname.startsWith("/account") || pathname.startsWith("/admin") || pathname.startsWith("/work/profile") },
  ];
  const activeIndex = tabs.findIndex((t) => t.active);

  return (
    <div className={cn("bottom-safe pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3 lg:hidden", pathname.startsWith("/messages/") && "hidden")}>
      <nav aria-label="Primary" className="glass-dock pointer-events-auto relative grid w-full max-w-[440px] grid-cols-5 rounded-[26px] p-1.5">
        {/* One highlight that slides, so the move reads as the same object relocating. */}
        {activeIndex >= 0 && (
          <span
            aria-hidden
            className="absolute inset-y-1.5 left-1.5 w-[calc((100%-0.75rem)/5)] rounded-[20px] bg-brand-wash transition-transform duration-[var(--dur-move)] ease-[var(--ease-set)]"
            style={{ transform: `translateX(calc(${activeIndex} * 100%))` }}
          />
        )}
        {tabs.map(({ key, to, label, Icon, active, badge }) => (
          <NavLink
            key={key}
            to={to}
            aria-current={active ? "page" : undefined}
            className={cn("press relative z-10 flex min-h-14 flex-col items-center justify-center gap-1 rounded-[20px]", active ? "text-nav-active" : "text-nav-idle hover:text-ink")}
          >
            <span className="relative">
              <Icon size={24} weight={active ? "fill" : "regular"} aria-hidden />
              {badge ? (
                <span className="absolute -top-1.5 -right-2.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand-fill px-1 text-[11px] font-bold leading-none text-on-brand ring-2 ring-tile">
                  {badge > 9 ? "9+" : badge}
                  <span className="sr-only">{key === "inbox" ? " unread" : " open"}</span>
                </span>
              ) : null}
            </span>
            <span className={cn("text-xs leading-none", active ? "font-bold" : "font-semibold")}>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
