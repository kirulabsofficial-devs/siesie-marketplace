import { Link } from "react-router";
import { ArrowRightIcon, CoinsIcon, MoneyIcon, PaperPlaneTiltIcon, ScalesIcon, SealCheckIcon, WalletIcon } from "@phosphor-icons/react";
import { SERVICES } from "../../config";
import { escrowState, useDb } from "../../data/store";
import { Avatar, EmptyState, PageHeader, Tile } from "../../components/ui";
import { ago, dateTime, money, phone as fmtPhone } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { VerificationPill } from "./AdminRecords";
import { AdminJobRow, Metrics } from "./shared";

export function AdminOverview() {
  useTitle("Platform overview · Siesie");
  const db = useDb((d) => d);
  const paid = db.jobs.filter((j) => j.payment);
  const sum = (states: string[]) => paid.filter((j) => states.includes(escrowState(j))).reduce((s, j) => s + j.payment!.amount, 0);

  const verifiedWorkers = [...db.workers]
    .filter((w) => w.verification === "verified")
    .sort((a, b) => {
      const aTime = a.ghanaCard?.verifiedAt ?? a.ghanaCard?.submittedAt ?? a.joinedAt ?? "";
      const bTime = b.ghanaCard?.verifiedAt ?? b.ghanaCard?.submittedAt ?? b.joinedAt ?? "";
      return bTime.localeCompare(aTime);
    });

  const tasks = [
    { title: "Didit ID verifications", body: "Automated KYC logs and verified pros.", count: verifiedWorkers.length, href: "/admin/verifications", icon: SealCheckIcon, urgent: false },
    { title: "Release payouts", body: "Confirmed jobs ready for payout.", count: db.jobs.filter((j) => j.status === "confirmed").length, href: "/admin/payouts", icon: PaperPlaneTiltIcon, urgent: false },
    { title: "Resolve disputes", body: "Active disputes with held funds.", count: db.jobs.filter((j) => j.status === "disputed").length, href: "/admin/disputes", icon: ScalesIcon, urgent: true },
  ];

  const ref = useReveal<HTMLDivElement>();

  const awaitingVerification = db.workers.filter((w) => w.verification === "pending" || w.verification === "not_submitted").length;
  const counts = [
    { n: verifiedWorkers.length, label: "verified workers" },
    { n: awaitingVerification, label: "awaiting verification" },
    { n: db.customers.length, label: "customers" },
    { n: db.jobs.filter((j) => ["confirmed", "closed"].includes(j.status) && escrowState(j) !== "refunded").length, label: "completed jobs" },
  ];

  const recentSignups = [
    ...db.customers.map((c) => ({
      id: c.id,
      name: c.name,
      role: "customer" as const,
      avatar: c.avatar,
      area: c.area,
      phone: c.phone,
      joinedAt: c.joinedAt,
      verification: undefined,
    })),
    ...db.workers.map((w) => ({
      id: w.id,
      name: w.name,
      role: "worker" as const,
      avatar: w.avatar,
      area: w.baseArea || w.areas[0] || "",
      phone: w.phone,
      joinedAt: w.joinedAt,
      verification: w.verification,
    })),
  ]
    .sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? ""))
    .slice(0, 6);

  return (
    <div ref={ref}>
      <PageHeader title="Platform overview" lead="Marketplace activity, escrow balances and verifications." />

      <Metrics
        items={[
          { label: "Payments collected · GMV", value: money(sum(["held", "disputed", "released", "refunded", "split"])), note: "Gross collections before refunds and fees", tone: "brand", icon: <MoneyIcon className="size-4.5" aria-hidden /> },
          { label: "Held for jobs", value: money(sum(["held"])), note: "Includes confirmed payouts awaiting release", tone: "held", icon: <WalletIcon className="size-4.5" aria-hidden /> },
          { label: "Frozen in disputes", value: money(sum(["disputed"])), tone: "alert", icon: <ScalesIcon className="size-4.5" aria-hidden /> },
          { label: "Commission earned", value: money(paid.reduce((s, j) => s + (j.payout?.status === "sent" ? j.payout.commission : 0), 0)), note: "Fees on completed transfers only", tone: "released", icon: <CoinsIcon className="size-4.5" aria-hidden /> },
        ]}
      />

      <dl data-reveal="fade" className="mt-6 flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {counts.map((c) => (
          <div key={c.label} className="flex items-baseline gap-1.5">
            <dt className="sr-only">{c.label}</dt>
            <dd className="figure font-bold text-ink">{c.n}</dd>
            <span className="text-ink-soft">{c.label}</span>
          </div>
        ))}
      </dl>

      <h2 className="display-narrow mt-9 mb-4 text-xl">Operations &amp; verification</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {tasks.map((task, i) => (
          <Link
            key={task.href}
            to={task.href}
            data-reveal="pop"
            style={{ ["--i" as string]: i }}
            className="surface-flat surface-flat-link group flex flex-col p-4 sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              {/* The icon carries the status colour itself; no tinted box. */}
              <task.icon size={22} className={task.urgent && task.count ? "text-kiln-deep" : "text-icon-soft"} />
              <span className={task.urgent && task.count ? "tag figure border-kiln/40 bg-kiln-wash text-kiln-deep" : "tag figure"}>{task.count}</span>
            </div>
            <h3 className="display-narrow mt-3 text-lg">{task.title}</h3>
            <p className="mt-1.5 flex-1 text-sm text-ink-soft">{task.body}</p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-brand">
              Open
              <ArrowRightIcon className="size-4 transition-transform duration-[var(--dur-quick)] group-hover:translate-x-0.5" aria-hidden />
            </span>
          </Link>
        ))}
      </div>

      <Tile data-reveal className="mt-8 p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="display-narrow text-xl">Verified professionals · Didit KYC</h2>
            <p className="mt-0.5 text-xs text-ink-soft">Professionals automatically verified via Didit ID &amp; biometric check.</p>
          </div>
          <Link to="/admin/verifications" className="press -mr-2 inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm font-bold text-brand hover:bg-brand-wash">
            All verifications
            <ArrowRightIcon className="size-4" aria-hidden />
          </Link>
        </div>
        <div className="mt-3 divide-y divide-grout">
          {verifiedWorkers.slice(0, 4).map((w) => {
            const verifiedTime = w.ghanaCard?.verifiedAt ?? w.ghanaCard?.submittedAt;
            return (
              <div key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-2 last:pb-0">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={w.name} src={w.avatar} id={w.id} size="md" />
                  <div className="min-w-0">
                    <Link to={`/workers/${w.id}`} className="font-bold text-ink hover:text-brand hover:underline">
                      {w.name}
                    </Link>
                    <p className="text-xs text-ink-soft">
                      {w.services.length ? w.services.map((s) => SERVICES[s]?.label ?? s).join(" · ") : "Profile incomplete"}{w.baseArea ? ` · ${w.baseArea}` : ""}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {verifiedTime && <span className="text-xs text-ink-faint">{dateTime(verifiedTime)}</span>}
                  <span className="inline-flex items-center gap-1 rounded-full border border-celadon/40 bg-celadon-wash px-2.5 py-0.5 text-xs font-extrabold text-celadon-deep">
                    <SealCheckIcon className="size-3.5" aria-hidden />
                    Verified by Didit
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Tile>

      <Tile data-reveal className="mt-8 p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="display-narrow text-xl">Recent sign-ups</h2>
          <Link to="/admin/signups" className="press -mr-2 inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm font-bold text-brand hover:bg-brand-wash">
            All sign-ups
            <ArrowRightIcon className="size-4" aria-hidden />
          </Link>
        </div>
        {!recentSignups.length ? (
          <EmptyState title="No sign-ups yet." body="New customer and professional sign-ups appear here right away." />
        ) : (
          <div className="mt-2 divide-y divide-grout">
            {recentSignups.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-2 last:pb-0">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={item.name} src={item.avatar} id={item.id} size="sm" />
                  <div className="min-w-0">
                    <p className="font-bold">
                      {item.role === "worker" ? (
                        <Link to={`/admin/verifications?worker=${item.id}`} className="text-brand transition-colors hover:underline">
                          {item.name}
                        </Link>
                      ) : (
                        item.name
                      )}
                    </p>
                    <p className="text-sm text-ink-soft">
                      <span className="figure">{item.phone ? fmtPhone(item.phone) : "No phone"}</span>
                      {item.area && <> · {item.area}</>}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-brand-wash px-2.5 py-0.5 text-xs font-bold text-brand">
                    {item.role === "worker" ? "Professional" : "Customer"}
                  </span>
                  {item.verification && <VerificationPill status={item.verification} />}
                  <span className="text-xs text-ink-faint">{item.joinedAt ? ago(item.joinedAt) : "—"}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Tile>

      <Tile data-reveal className="mt-8 p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="display-narrow text-xl">Recent jobs</h2>
          <Link to="/admin/transactions" className="press -mr-2 inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm font-bold text-brand hover:bg-brand-wash">
            All transactions
            <ArrowRightIcon className="size-4" aria-hidden />
          </Link>
        </div>
        {[...db.jobs]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 6)
          .map((j) => (
            <AdminJobRow key={j.id} job={j} href={j.status === "disputed" ? `/admin/disputes/${j.id}` : undefined} />
          ))}
      </Tile>
    </div>
  );
}
