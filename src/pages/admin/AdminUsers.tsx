import { useState } from "react";
import { Link } from "react-router";
import { BriefcaseIcon, SealCheckIcon, UserIcon, UserPlusIcon, UsersIcon, WarningIcon } from "@phosphor-icons/react";
import { SERVICES } from "../../config";
import { useDb } from "../../data/store";
import type { VerificationStatus } from "../../data/types";
import { Avatar, ChoiceChip, EmptyState, Field, PageHeader, Tile } from "../../components/ui";
import { ago, dateTime, phone as fmtPhone } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { VerificationPill } from "./AdminRecords";
import { findDuplicateMatches, Metrics } from "./shared";

type AccountFilter = "all" | "recent" | "customers" | "workers" | "incomplete";

interface AccountRow {
  id: string;
  role: "customer" | "worker";
  name: string;
  phone: string;
  email?: string;
  avatar?: string;
  area: string;
  joinedAt: string;
  verification?: VerificationStatus;
  ghanaCardNumber?: string;
  servicesLabel?: string;
  warnings: string[];
}

const WEEK_MS = 7 * 86400_000;

export function AdminUsers() {
  useTitle("Sign-ups & accounts · Siesie");
  const db = useDb((d) => d);
  const [filter, setFilter] = useState<AccountFilter>("all");
  const [query, setQuery] = useState("");
  const now = Date.now();

  const accounts: AccountRow[] = [
    ...db.customers.map((c) => ({
      id: c.id,
      role: "customer" as const,
      name: c.name,
      phone: c.phone,
      email: c.email,
      avatar: c.avatar,
      area: c.area,
      joinedAt: c.joinedAt,
      warnings: findDuplicateMatches(db, c.id),
    })),
    ...db.workers.map((w) => ({
      id: w.id,
      role: "worker" as const,
      name: w.name,
      phone: w.phone,
      email: w.email,
      avatar: w.avatar,
      area: w.baseArea || w.areas[0] || "",
      joinedAt: w.joinedAt,
      verification: w.verification,
      ghanaCardNumber: w.ghanaCard?.number,
      servicesLabel: w.services.length ? w.services.map((s) => SERVICES[s]?.label ?? s).join(" · ") : "Profile not submitted yet",
      warnings: findDuplicateMatches(db, w.id),
    })),
  ].sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? ""));

  const isRecent = (iso: string) => {
    const ts = Date.parse(iso);
    return Number.isFinite(ts) && now - ts <= WEEK_MS;
  };

  const recentCount = accounts.filter((a) => isRecent(a.joinedAt)).length;
  const incompletePros = db.workers.filter((w) => w.verification === "not_submitted").length;
  const pendingPros = db.workers.filter((w) => w.verification === "pending").length;

  const q = query.trim().toLowerCase();
  const filtered = accounts.filter((item) => {
    if (filter === "recent" && !isRecent(item.joinedAt)) return false;
    if (filter === "customers" && item.role !== "customer") return false;
    if (filter === "workers" && item.role !== "worker") return false;
    if (filter === "incomplete" && !(item.role === "worker" && item.verification === "not_submitted")) return false;
    if (!q) return true;
    return [item.name, item.phone, item.email, item.area, item.ghanaCardNumber, item.servicesLabel]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const listRef = useReveal<HTMLDivElement>([filter, filtered.length]);

  const filters: Array<{ id: AccountFilter; label: string; count: number }> = [
    { id: "all", label: "All accounts", count: accounts.length },
    { id: "recent", label: "New (7 days)", count: recentCount },
    { id: "customers", label: "Customers", count: db.customers.length },
    { id: "workers", label: "Professionals", count: db.workers.length },
    { id: "incomplete", label: "Incomplete pros", count: incompletePros },
  ];

  return (
    <div ref={listRef}>
      <PageHeader
        title="Sign-ups & accounts"
        lead="Every customer and professional account on Siesie, newest first — including professionals who haven't completed Didit ID verification yet."
      />

      <Metrics
        items={[
          { label: "Total accounts", value: String(accounts.length), note: "Customers and professionals", tone: "brand", icon: <UsersIcon className="size-4.5" aria-hidden /> },
          { label: "New in last 7 days", value: String(recentCount), note: "Recent sign-ups", tone: "held", icon: <UserPlusIcon className="size-4.5" aria-hidden /> },
          { label: "Customers", value: String(db.customers.length), icon: <UserIcon className="size-4.5" aria-hidden /> },
          { label: "Professionals", value: String(db.workers.length), note: `${pendingPros} in progress · ${incompletePros} incomplete`, tone: "released", icon: <SealCheckIcon className="size-4.5" aria-hidden /> },
        ]}
      />

      <div className="mt-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-wrap gap-2">
          {filters.map((f) => (
            <ChoiceChip key={f.id} type="radio" name="account-filter" checked={filter === f.id} onChange={() => setFilter(f.id)}>
              {f.label} · {f.count}
            </ChoiceChip>
          ))}
        </div>
        <Field label="Search accounts" className="md:w-72">
          {(p) => (
            <input
              {...p}
              className="field"
              type="search"
              placeholder="Name, phone, email, ID"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </Field>
      </div>

      <div className="mt-6 flex flex-col gap-3">
        {!filtered.length ? (
          <EmptyState title="No matching accounts." body="New customer and professional sign-ups appear here automatically." />
        ) : (
          filtered.map((item, i) => (
            <Tile key={item.id} data-reveal style={{ ["--i" as string]: Math.min(i, 8) }} className="p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  <Avatar name={item.name} src={item.avatar} id={item.id} size="md" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="display-narrow text-base text-ink">{item.name}</h2>
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-wash px-2.5 py-0.5 text-xs font-bold text-brand">
                        {item.role === "worker" ? <BriefcaseIcon className="size-3" aria-hidden /> : <UserIcon className="size-3" aria-hidden />}
                        {item.role === "worker" ? "Professional" : "Customer"}
                      </span>
                      {item.verification && <VerificationPill status={item.verification} />}
                      {item.warnings.length > 0 && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-kiln/30 bg-kiln-wash px-2.5 py-0.5 text-xs font-bold text-kiln-deep"
                          title={item.warnings.join("; ")}
                        >
                          <WarningIcon className="size-3" aria-hidden />
                          Duplicate detail
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-ink-soft">
                      <span className="figure">{item.phone ? fmtPhone(item.phone) : "No phone"}</span>
                      {item.email && <> · <span className="break-all">{item.email}</span></>}
                      {item.area && <> · {item.area}</>}
                    </p>
                    {item.role === "worker" && (
                      <p className="mt-1 text-xs text-ink-faint">
                        {item.servicesLabel}
                        {item.ghanaCardNumber && <> · <span className="figure font-bold text-ink-soft">{item.ghanaCardNumber}</span></>}
                      </p>
                    )}
                    {item.warnings.length > 0 && (
                      <p className="mt-1.5 text-xs font-bold text-kiln-deep">
                        {item.warnings.join(" · ")}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <div className="text-right text-xs text-ink-soft">
                    <p className="font-bold text-ink">{item.joinedAt ? ago(item.joinedAt, now) : "—"}</p>
                    {item.joinedAt && <p className="figure">{dateTime(item.joinedAt)}</p>}
                  </div>
                  {item.role === "worker" && (
                    <Link
                      to={`/admin/verifications?worker=${item.id}`}
                      className="press inline-flex min-h-9 items-center rounded-full bg-brand-wash px-3.5 text-xs font-bold text-brand hover:bg-brand hover:text-white"
                    >
                      Review
                    </Link>
                  )}
                </div>
              </div>
            </Tile>
          ))
        )}
      </div>
    </div>
  );
}
