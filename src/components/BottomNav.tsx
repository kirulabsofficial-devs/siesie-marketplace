import { useLocation } from "react-router";
import { CalendarCheckIcon, ChatCircleIcon, HouseIcon, MagnifyingGlassIcon, UserIcon } from "@phosphor-icons/react";
import { useDb } from "../data/store";
import { useUnreadChats } from "../data/chat";
import { useAssistantUnread } from "../data/assistant";
import { cn } from "../lib/cn";
import { TabDock, type DockTab } from "./TabDock";

/**
 * The customer tab bar for phones (the pro area has its own tabs on the same bar).
 *
 * Five destinations is the ceiling for a bottom bar: past that, targets get too
 * narrow to hit reliably with a thumb. Labels stay visible at every state, so
 * nobody has to decode a row of bare icons. The map is one tap from Explore.
 */
export function BottomNav() {
  const session = useDb((d) => d.session);
  // Messages counts both chats with pros and anything new from Siesie.
  const unreadChats = useUnreadChats() + useAssistantUnread();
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

  const tabs: (DockTab & { active: boolean })[] = [
    { to: "/", label: "Home", icon: HouseIcon, active: pathname === "/" },
    { to: "/search", label: "Explore", icon: MagnifyingGlassIcon, active: pathname.startsWith("/search") || pathname.startsWith("/map") },
    { to: jobsHref, label: "Bookings", icon: CalendarCheckIcon, active: pathname.startsWith("/jobs") || pathname.startsWith("/work/jobs"), badge: activeJobs, badgeLabel: "open" },
    { to: inboxHref, label: "Messages", icon: ChatCircleIcon, active: pathname.startsWith("/messages") || pathname.startsWith("/work/messages"), badge: unreadChats, badgeLabel: "unread" },
    { to: profileHref, label: "Account", icon: UserIcon, active: pathname.startsWith("/account") || pathname.startsWith("/admin") || pathname.startsWith("/work/profile") },
  ];

  return <TabDock tabs={tabs} activeIndex={tabs.findIndex((t) => t.active)} label="Primary" className={cn("lg:hidden", pathname.startsWith("/messages/") && "hidden")} />;
}
