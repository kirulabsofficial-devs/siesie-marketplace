import { Link } from "react-router";
import type { Icon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

export interface DockTab {
  to: string;
  label: string;
  /** A Phosphor icon: drawn filled when the tab is active, regular otherwise. */
  icon: Icon;
  /** Active only on this exact path (the caller works out which tab is active). */
  end?: boolean;
  /** Count shown on the tab. Falsy values render nothing. */
  badge?: number;
  /** Badge means something is wrong or overdue rather than merely waiting. */
  urgent?: boolean;
  /** Spoken after the count, e.g. "unread". */
  badgeLabel?: string;
}

/**
 * The bottom tab bar, shared by customers and pros. At most five destinations,
 * labels always visible, a full-width frosted bar on a warm hairline, and no pill:
 * the active tab is a filled forest icon, a bold label and a 2px bar along the top
 * edge that slides between tabs. Clears the home indicator on its own.
 */
export function TabDock({ tabs, activeIndex, label, className }: { tabs: DockTab[]; activeIndex: number; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn("tab-bar", className)}>
      <div className="tab-bar-row" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {activeIndex >= 0 && (
          <span aria-hidden className="tab-bar-indicator" style={{ width: `${100 / tabs.length}%`, transform: `translateX(${activeIndex * 100}%)` }} />
        )}
        {tabs.map((t, i) => {
          const active = i === activeIndex;
          const TabIcon = t.icon;
          return (
            <Link
              key={t.label}
              to={t.to}
              aria-current={active ? "page" : undefined}
              className={cn("tab-bar-link press", active && "is-active")}
            >
              <span className="relative">
                <TabIcon size={22} weight={active ? "fill" : "regular"} />
                {!!t.badge && (
                  <span className={cn("tab-bar-badge", t.urgent && "is-urgent")}>
                    {t.badge > 9 ? "9+" : t.badge}
                    {t.badgeLabel && <span className="sr-only"> {t.badgeLabel}</span>}
                  </span>
                )}
              </span>
              <span>{t.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
