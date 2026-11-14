import { useState } from "react";
import { useDb, releasePayout, retryPayout, recordPayout, manualPayouts, findWorker } from "../../data/store";
import { Button, DefinitionRow, Dialog, EmptyState, Field, PageHeader, Tile } from "../../components/ui";
import { Receipt } from "../../components/JobParts";
import { useAction, useToast } from "../../components/Toast";
import { simulateTransfer, TEST_MODE } from "../../payments/paystack";
import { MOMO_NETWORKS } from "../../config";
import { dateTime, money } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { useReveal } from "../../lib/motion";
import { FlaskIcon, InfoIcon } from "@phosphor-icons/react";
import type { Job, PayoutAccount } from "../../data/types";

// Live payouts send themselves through Paystack; this page shows the ones still in flight
// and lets an admin retry a failed transfer once the cause is fixed. In manual mode
// (Paystack Starter accounts can't send transfers) admins send each payout themselves
// and record the MoMo or bank transaction ID here.
const LIVE_STATUS: Record<"queued" | "sending" | "failed", { label: string; tone: string }> = {
  queued: { label: "Waiting to send", tone: "bg-ochre-wash text-ochre-deep" },
  sending: { label: "Sending through Paystack", tone: "bg-brand-wash text-brand" },
  failed: { label: "Transfer failed", tone: "bg-kiln-wash text-kiln-deep" },
};
const TRANSACTION_ID = /^[A-Za-z0-9][A-Za-z0-9 ._/:#-]{3,59}$/;

/** Where to send the money by hand: the worker's current payout details, in full. Admins only. */
function sendTo(p: PayoutAccount | undefined) {
  if (!p?.number) return "No payout details on file";
  return p.type === "momo" ? `${MOMO_NETWORKS[p.network]?.label ?? "Mobile money"} · ${p.number} · ${p.name}` : `${p.bank} · ${p.number} · ${p.name}`;
}

export function AdminPayouts() {
  useTitle("Payouts · Siesie");
  const db = useDb((d) => d);
  const manual = manualPayouts(db);
  const [selected, setSelected] = useState<string | null>(null);
  const [transactionId, setTransactionId] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useAction();
  const toast = useToast();
  const jobs = db.jobs
    .filter((j) => (TEST_MODE ? j.status === "confirmed" && j.payout?.status === "queued" : j.payout && j.payout.status !== "sent"))
    .sort((a, b) => a.payout!.queuedAt.localeCompare(b.payout!.queuedAt));
  const job = jobs.find((j) => j.id === selected);
  const recording = manual && job?.payout!.status === "queued";
  const listRef = useReveal<HTMLDivElement>([jobs.length]);
  function open(id: string) {
    setTransactionId("");
    setSelected(id);
  }
  async function release() {
    if (!job || busy) return;
    setBusy(true);
    try {
      if (recording) {
        if (await run(() => recordPayout(job.id, transactionId), "Payout recorded. The worker has been told.")) setSelected(null);
        return;
      }
      if (!TEST_MODE) {
        if (await run(() => retryPayout(job.id), "Payout sent back to Paystack.")) setSelected(null);
        return;
      }
      const ref = await simulateTransfer();
      if (await run(() => releasePayout(job.id, ref), "Test payout recorded.")) setSelected(null);
    } catch (e) { toast(e instanceof Error ? e.message : "Transfer failed. Try again.", "error"); }
    finally { setBusy(false); }
  }
  const failed = jobs.filter((j) => j.payout!.status === "failed").length;
  const total = money(jobs.reduce((s, j) => s + j.payout!.net, 0));
  const lead = TEST_MODE
    ? `${jobs.length} queued payouts · ${total} to workers. Review the destination before releasing each payment.`
    : manual
      ? `${jobs.length} payouts to send · ${total} to workers. Send each one by mobile money or bank transfer, then record its transaction ID here.`
      : `${jobs.length} payouts in progress · ${total} to workers. Paystack sends each one automatically.${failed ? ` ${failed} failed and need a retry.` : ""}`;
  const action = (j: Job) => (TEST_MODE ? "Review payout" : manual && j.payout!.status === "queued" ? "Record payout" : j.payout!.status === "failed" ? "Review and retry" : null);
  return <div ref={listRef}>
    <PageHeader title={TEST_MODE ? "Payouts to release" : manual ? "Payouts to send" : "Payouts"} lead={lead} />
    {TEST_MODE && <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-ochre/40 bg-ochre-wash px-3.5 py-2 text-sm font-bold text-ochre-deep"><FlaskIcon className="size-4 shrink-0" aria-hidden />Test mode: releases simulate a transfer. No money is sent.</p>}
    {manual && <p className="mb-6 flex max-w-3xl items-start gap-2.5 rounded-[var(--radius-tile)] border border-brand-edge bg-brand-wash p-4 text-sm text-ink-mid"><InfoIcon className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />Manual payouts. Paystack settles customer payments to Siesie's account, but it can't send transfers until the business is registered. Send each worker their share yourself, then record it so they're notified.</p>}
    {!jobs.length ? <EmptyState title={TEST_MODE ? "No payouts waiting." : "Every payout has been sent."} body={TEST_MODE ? "Customer confirmations and expired inspection windows add jobs to this queue." : manual ? "Confirmed jobs appear here until you record the payout you sent." : "Confirmed jobs appear here only while Paystack is sending the money, or if a transfer fails."} /> : <div className="grid gap-4 xl:grid-cols-2">{jobs.map((j, i) => {
      const label = action(j);
      return <Tile className="flex flex-col p-5 sm:p-6" key={j.id} data-reveal="pop" style={{ ["--i" as string]: Math.min(i, 8) }}>
        <p className="reference text-xs text-ink-faint">{j.id}</p><h2 className="display-narrow mt-1 text-lg">{j.title}</h2><p className="mt-1 text-ink-soft">{findWorker(db, j.workerId)?.name}</p>
        {!TEST_MODE && <LiveStatus job={j} manual={manual} />}
        <dl className="mt-4 divide-y divide-grout"><DefinitionRow term="Agreed amount">{money(j.payout!.gross)}</DefinitionRow><DefinitionRow term="Commission">{money(j.payout!.commission)}</DefinitionRow><DefinitionRow term="Send to worker">{money(j.payout!.net)}</DefinitionRow><DefinitionRow term="Destination">{manual ? sendTo(findWorker(db, j.workerId)?.payout) : j.payout!.destination}</DefinitionRow></dl>
        <p className="mt-3 text-sm text-ink-soft">{j.dispute?.resolution ? "Dispute decision" : j.autoConfirmed ? "Inspection window elapsed" : "Confirmed by customer"} · {dateTime(j.confirmedAt ?? j.payout!.queuedAt)}</p>
        {label && <Button className="mt-5 self-start" onClick={() => open(j.id)}>{label}</Button>}
      </Tile>;
    })}</div>}
    <Dialog open={!!job} onClose={() => { if (!busy) setSelected(null); }} title={TEST_MODE ? "Review payout" : recording ? "Record payout" : "Retry payout"}>
      {job && (recording ? <form onSubmit={(e) => { e.preventDefault(); if (TRANSACTION_ID.test(transactionId.trim())) void release(); }}>
        <p className="mb-2">Send <strong className="figure">{money(job.payout!.net)}</strong> for {job.title} to:</p>
        <p className="mb-4 rounded-[var(--radius-tile)] bg-ochre-wash p-3 font-bold text-ochre-deep">{sendTo(findWorker(db, job.workerId)?.payout)}</p>
        <p className="mb-4 text-[0.9375rem] text-ink-soft">Check the name the network shows before you confirm the transfer. Record it only after the money has gone. This can't be undone.</p>
        <Field label="Transaction ID" hint="From the MoMo or bank confirmation message. The worker sees it too.">{(p) => <input {...p} className="field figure" autoComplete="off" maxLength={60} required value={transactionId} onChange={(e) => setTransactionId(e.target.value)} />}</Field>
        <div className="mt-5"><Receipt job={job} perspective="admin" /></div>
        <Button type="submit" className="mt-5 w-full" busy={busy} disabled={!TRANSACTION_ID.test(transactionId.trim())}>Record payout</Button>
      </form> : <>
        <p className="mb-4">{TEST_MODE ? "Release" : "Send"} <strong>{money(job.payout!.net)}</strong> to <strong>{job.payout!.destination}</strong> for {job.title}{TEST_MODE ? "." : " again."}</p>
        {!TEST_MODE && job.payout!.failure && <p className="mb-4 rounded-[var(--radius-tile)] bg-kiln-wash p-3 text-[0.9375rem] text-kiln-deep"><strong>Last attempt:</strong> {job.payout!.failure} Fix the cause first, such as the worker's payout details or your Paystack balance.</p>}
        <Receipt job={job} perspective="admin" />
        <Button className="mt-5 w-full" busy={busy} onClick={release}>{TEST_MODE ? "Simulate payout release" : "Retry payout"}</Button>
      </>)}
    </Dialog>
  </div>;
}

function LiveStatus({ job, manual }: { job: Job; manual: boolean }) {
  const status = manual && job.payout!.status === "queued" ? { label: "Waiting for you to send", tone: LIVE_STATUS.queued.tone } : LIVE_STATUS[job.payout!.status as keyof typeof LIVE_STATUS];
  if (!status) return null;
  return <div className="mt-3">
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${status.tone}`}>{status.label}</span>
    {job.payout!.status === "failed" && job.payout!.failure && <p className="mt-2 text-sm text-kiln-deep">{job.payout!.failure}</p>}
  </div>;
}
