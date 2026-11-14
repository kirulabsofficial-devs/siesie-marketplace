import { NavLink } from "react-router";
import type { Icon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

export interface DockTab {
  to: string;
  label: string;
  /** A Phosphor icon: drawn filled when the tab is active, regular otherwise. */
  icon: Icon;
  end?: boolean;
  /** Count shown on the tab. Falsy values render nothing. */
  badge?: number;
  /** Badge means something is wrong or overdue rather than merely waiting. */
  urgent?: boolean;
}

/**
 * Floating tab dock for the pro area. Same rules as the customer bar: at most five
 * destinations, labels always visible, crisp 2D icons (filled when active), one
 * highlight that slides between tabs, and enough bottom inset to clear the home indicator.
 */
export function TabDock({ tabs, activeIndex, label, className }: { tabs: DockTab[]; activeIndex: number; label: string; className?: string }) {
  return (
    <div className={cn("bottom-safe pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3", className)}>
      <nav
        aria-label={label}
        className="glass-dock pointer-events-auto relative grid w-full max-w-[440px] rounded-[26px] p-1.5"
        style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      >
        {activeIndex >= 0 && (
          <span
            aria-hidden
            className="absolute inset-y-1.5 left-1.5 rounded-[20px] bg-brand-wash transition-transform duration-[var(--dur-move)] ease-[var(--ease-set)]"
            style={{ width: `calc((100% - 0.75rem) / ${tabs.length})`, transform: `translateX(calc(${activeIndex} * 100%))` }}
          />
        )}

        {tabs.map((t, i) => {
          const active = i === activeIndex;
          const TabIcon = t.icon;
          return (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              aria-current={active ? "page" : undefined}
              className={cn("press relative z-10 flex min-h-14 flex-col items-center justify-center gap-1 rounded-[20px]", active ? "text-nav-active" : "text-nav-idle hover:text-ink")}
            >
              <span className="relative">
                <TabIcon size={24} weight={active ? "fill" : "regular"} aria-hidden />
                {!!t.badge && (
                  <span
                    className={cn(
                      "absolute -top-1.5 -right-2.5 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[11px] font-bold leading-none ring-2 ring-tile",
                      t.urgent ? "bg-kiln text-white" : "bg-brand-fill text-on-brand",
                    )}
                  >
                    {t.badge > 9 ? "9+" : t.badge}
                  </span>
                )}
              </span>
              <span className={cn("text-xs leading-none", active ? "font-bold" : "font-semibold")}>{t.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
