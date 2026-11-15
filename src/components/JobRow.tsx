import { Link } from "react-router";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { Job } from "../data/types";
import { SERVICES } from "../config";
import { escrowState } from "../data/store";
import { MoneyGlyph } from "./MoneyTrack";
import { StatusPill } from "./ui";
import { ServiceIcon } from "./ServiceRail";
import { money } from "../lib/format";
import { cn } from "../lib/cn";

/** `flat` (the pro workspace): a hairline card that answers hover with its border, no shadow or lift. */
export function JobRow({ job, href, counterpart, hint, urgent, flat }: { job: Job; href: string; counterpart: string; hint?: string; urgent?: boolean; flat?: boolean }) {
  const amount = job.payment?.amount ?? job.quote?.amount;
  return (
    <Link
      to={href}
      className={cn(
        "group relative grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2.5 overflow-hidden sm:grid-cols-[1fr_auto_auto]",
        flat ? "surface-flat surface-flat-link p-4" : "card-press rounded-[var(--radius-card)] border bg-tile p-4 shadow-[var(--shadow-tile)] sm:p-5",
        flat ? urgent && "border-brand-edge" : urgent ? "border-brand-edge" : "border-line hover:border-brand-edge",
      )}
    >
      {/* Urgent rows get an edge mark rather than a full ring, so a list of
          them still reads as a list instead of a wall of outlines. */}
      {urgent && <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-brand-fill" />}

      <div className={cn("min-w-0", urgent && "pl-2")}>
        <p className="truncate text-[1.0625rem] font-bold text-ink transition-colors group-hover:text-brand">{job.title}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-ink-soft">
          <span className="inline-flex items-center gap-1.5"><ServiceIcon service={job.service} size={20} />{SERVICES[job.service].label}</span>
          <span aria-hidden>·</span><span>{counterpart}</span>
          <span aria-hidden>·</span><span className="reference">{job.id}</span>
        </p>
        {hint && <p className={cn("mt-1.5 text-[0.9375rem] font-bold", urgent ? "text-brand" : "text-ink-mid")}>{hint}</p>}
      </div>

      <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-3 sm:col-span-1 sm:row-start-auto sm:flex-col sm:items-end sm:gap-1.5">
        <StatusPill status={job.status} />
        {amount !== undefined && (
          <span className="inline-flex items-center gap-2 text-sm">
            <MoneyGlyph state={escrowState(job)} />
            <span className="figure font-bold text-ink">{money(amount)}</span>
          </span>
        )}
      </div>

      <CaretRightIcon className="col-start-2 row-start-1 size-5 text-ink-faint transition-transform duration-[var(--dur-quick)] group-hover:translate-x-0.5 sm:col-start-3" aria-hidden />
    </Link>
  );
}

export function JobGroup({ title, children, count }: { title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="mt-8 first:mt-0">
      <h2 className="display-narrow mb-3 flex items-baseline gap-2 text-base">
        {title}
        <span className="figure text-sm font-normal text-ink-soft">{count}</span>
      </h2>
      <ul className="grid gap-3">{children}</ul>
    </section>
  );
}
