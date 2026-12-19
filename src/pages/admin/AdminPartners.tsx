import { useState, type FormEvent } from "react";
import { HandCoinsIcon, HandshakeIcon, HardHatIcon, TrayIcon, WhatsappLogoIcon } from "@phosphor-icons/react";
import { Button, ChoiceChip, DefinitionRow, Dialog, EmptyState, Field, LinkButton, PageHeader, Tile } from "../../components/ui";
import { useAction } from "../../components/Toast";
import { approvePartner, declinePartner, partnerOverview, payPartner, savePartnerSettings, updatePartner, useRemote, type PartnerApplication, type PartnerBonusTerms, type PartnerOverview, type PartnerRow } from "../../data/partners";
import { ago, commissionOn, date, firstName, money, moneyShort, phone as formatPhone, round2 } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import { whatsAppChat } from "../../lib/partnerApplication";
import { siesieKeeps } from "../../lib/partnerBonus";
import { Metrics } from "./shared";
import "../../styles/partner.css";

const TRANSACTION_ID = /^[A-Za-z0-9][A-Za-z0-9 ._/:#-]{3,59}$/;

/** Partner Managers: answer applications, see who brings workers in, and record what they are paid. */
export function AdminPartners() {
  useTitle("Partner Managers · Siesie");
  const { data, error, reload } = useRemote(partnerOverview);
  if (!data) {
    return <div><PageHeader title="Partner Managers" /><p className="text-ink-soft" role={error ? "alert" : "status"}>{error || "Loading partners…"}{error && <Button className="ml-3" size="sm" variant="secondary" onClick={() => void reload()}>Try again</Button>}</p></div>;
  }
  const waiting = data.applications.filter((a) => a.status === "new");
  const answered = data.applications.filter((a) => a.status !== "new");
  const due = data.partners.reduce((n, p) => n + p.due, 0);
  return (
    <div>
      <PageHeader title="Partner Managers" lead="Local businesses that bring workers onto Siesie and earn a share of our commission on those workers' jobs. Workers never pay for it." />
      <Metrics items={[
        { label: "New applications", value: String(waiting.length), tone: "brand", icon: <TrayIcon aria-hidden /> },
        { label: "Active partners", value: String(data.partners.filter((p) => p.status === "active").length), tone: "brand", icon: <HandshakeIcon aria-hidden /> },
        { label: "Workers they brought", value: String(data.partners.reduce((n, p) => n + p.workers, 0)), note: `${data.partners.reduce((n, p) => n + p.verified, 0)} verified`, icon: <HardHatIcon aria-hidden /> },
        { label: "Due to partners", value: money(due), note: `${money(data.partners.reduce((n, p) => n + p.paid, 0))} paid so far`, icon: <HandCoinsIcon aria-hidden /> },
      ]} />

      <section className="mt-9" aria-labelledby="pm-queue">
        <h2 id="pm-queue" className="display-narrow mb-3 text-xl">Applications to answer</h2>
        {!waiting.length
          ? <EmptyState title="No applications waiting." body={data.open ? "New ones appear here, and admins get a notice." : "Applications are closed. Open them below when you want more partners."} />
          : <div className="grid gap-4 xl:grid-cols-2">{waiting.map((a) => <Application key={a.id} item={a} terms={data} reload={reload} />)}</div>}
      </section>

      <Partners data={data} reload={reload} />
      <Settings data={data} reload={reload} />

      {answered.length > 0 && (
        <details className="mt-9">
          <summary className="cursor-pointer font-bold text-brand">Answered applications ({answered.length})</summary>
          <ul className="mt-3">
            {answered.map((a) => (
              <li key={a.id} className="pm-row">
                <div className="min-w-0"><p className="font-bold">{a.businessName} <span className="font-normal text-ink-soft">· {a.name}, {a.area}</span></p>{a.decisionNote && <p className="text-sm text-ink-soft">{a.decisionNote}</p>}</div>
                <p className="shrink-0 text-right text-sm text-ink-soft"><span className="font-bold text-ink">{a.status === "approved" ? "Approved" : "Declined"}</span><br />{a.decidedAt && date(a.decidedAt, true)}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Application({ item, terms, reload }: { item: PartnerApplication; terms: PartnerOverview; reload: () => Promise<void> }) {
  const run = useAction();
  const [asking, setAsking] = useState<"approve" | "decline" | null>(null);
  const [reason, setReason] = useState("");
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const certified = !!item.registrationNo;
  async function answer(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const ok = asking === "approve"
      ? await run(() => approvePartner(item.id, verified), `${item.businessName} is now a Partner Manager. Their link is on its way by email and text.`)
      : await run(() => declinePartner(item.id, reason), `Declined. We've told ${item.name} why.`);
    setBusy(false);
    if (ok) { setAsking(null); await reload(); }
  }
  return (
    <Tile className="flex flex-col p-5 sm:p-6">
      <h3 className="display-narrow text-lg">{item.businessName}</h3>
      <p className="text-ink-soft">{item.area}, {item.city === "Elsewhere" ? "outside our cities" : item.city} · {ago(item.createdAt)}</p>
      <dl className="mt-3 divide-y divide-grout">
        <DefinitionRow term="Contact">{item.name}</DefinitionRow>
        <DefinitionRow term="Phone"><a className="figure text-brand underline underline-offset-2" href={`tel:${item.phone}`}>{formatPhone(item.phone)}</a></DefinitionRow>
        <DefinitionRow term="Email"><a className="break-all text-brand underline underline-offset-2" href={`mailto:${item.email}`}>{item.email}</a></DefinitionRow>
        {certified
          ? <DefinitionRow term="TIN or registration number"><span className="figure">{item.registrationNo}</span></DefinitionRow>
          : <DefinitionRow term="Business certificate">None. Verify on WhatsApp.</DefinitionRow>}
        {item.workersKnown !== undefined && <DefinitionRow term="Skilled workers they know">{item.workersKnown}</DefinitionRow>}
      </dl>
      {item.note && <p className="mt-3 rounded-[var(--radius-tile)] bg-tile-dim p-3 text-[0.9375rem] text-ink-mid">{item.note}</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button onClick={() => setAsking("approve")}>Approve</Button>
        <LinkButton variant="secondary" target="_blank" rel="noopener noreferrer" to={whatsAppChat(item.phone, `Hello ${firstName(item.name)}, this is Siesie. Thank you for applying to be a Partner Manager. We'd like to verify you here on WhatsApp. Is now a good time?`)}><WhatsappLogoIcon size={20} aria-hidden />WhatsApp</LinkButton>
        <Button variant="danger" onClick={() => setAsking("decline")}>Decline</Button>
      </div>
      <Dialog open={!!asking} onClose={() => { if (!busy) setAsking(null); }} title={asking === "decline" ? `Decline ${item.businessName}?` : `Approve ${item.businessName}?`}>
        <form onSubmit={answer} className="grid gap-4">
          {asking === "approve" ? (
            <>
              <p>They start on {terms.sharePct}% of our commission{terms.bonusAmount > 0 && <>, plus {moneyShort(terms.bonusAmount)} once for each worker who finishes {moneyShort(terms.bonusAfter)} of jobs</>}. Their partner link goes to them by email and text. They can create a Siesie account even while Siesie is in waitlist mode.</p>
              <p className="rounded-[var(--radius-tile)] bg-grout p-3 text-sm text-ink-mid">{certified
                ? "Before you approve: call or WhatsApp them, check the business registration number, and confirm the office."
                : "They have no business certificate. Before you approve, video call them on WhatsApp and ask to see their Ghana Card and their shop or office."}</p>
              {!certified && <div className="pm-checks"><label><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /><span>I have verified {item.name} on WhatsApp.</span></label></div>}
            </>
          ) : (
            <Field label="Reason" hint="We send this to the applicant.">{(p) => <textarea {...p} className="field !min-h-24" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy} variant={asking === "decline" ? "danger" : "primary"} disabled={asking === "decline" ? reason.trim().length < 10 : !certified && !verified}>{asking === "decline" ? "Decline application" : "Approve partner"}</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setAsking(null)}>Cancel</Button>
          </div>
        </form>
      </Dialog>
    </Tile>
  );
}

function Partners({ data, reload }: { data: PartnerOverview; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<{ partner: PartnerRow; mode: "pay" | "edit" } | null>(null);
  return (
    <section className="mt-9" aria-labelledby="pm-partners">
      <h2 id="pm-partners" className="display-narrow mb-3 text-xl">Partners</h2>
      {!data.partners.length ? <EmptyState title="No partners yet." body="Approve an application to add the first one." /> : (
        <div className="admin-table">
          <div className="admin-table-head admin-cols-partners" aria-hidden><span>Business</span><span>Workers</span><span>Jobs</span><span>Due</span><span /></div>
          {data.partners.map((p) => (
            <div key={p.id} className="admin-table-row admin-cols-partners">
              <div className="min-w-0">
                <p className="font-bold">{p.businessName}{p.status === "paused" && <span className="ml-2 rounded-full bg-kiln-wash px-2 py-0.5 text-xs text-kiln-deep">Paused</span>}</p>
                <p className="text-sm text-ink-soft">{p.name} · {formatPhone(p.phone)}</p>
                <p className="text-sm text-ink-soft">{p.area} · <span className="figure">{p.code}</span> · {p.sharePct}%{!p.signedIn && " · hasn't signed in yet"}</p>
              </div>
              <p><span className="admin-cell-label">Workers </span>{p.workers} <span className="text-ink-soft">({p.verified} verified)</span></p>
              <p className="figure"><span className="admin-cell-label">Jobs </span>{p.jobs}</p>
              <p className="figure font-bold"><span className="admin-cell-label font-normal">Due </span>{money(p.due)}</p>
              <div className="flex flex-wrap gap-2 lg:justify-end">
                {p.due > 0 && <Button size="sm" onClick={() => setOpen({ partner: p, mode: "pay" })}>Record payment</Button>}
                <Button size="sm" variant="secondary" onClick={() => setOpen({ partner: p, mode: "edit" })}>Edit</Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.mode === "pay" ? "Record a payment" : open?.partner.businessName ?? ""}>
        {open && (open.mode === "pay"
          ? <Pay partner={open.partner} done={async () => { setOpen(null); await reload(); }} refresh={async () => { await reload(); setOpen(null); }} />
          : <Edit partner={open.partner} commissionPct={data.commissionPct} done={async () => { setOpen(null); await reload(); }} />)}
      </Dialog>
    </section>
  );
}

function Pay({ partner, done, refresh }: { partner: PartnerRow; done: () => Promise<void>; refresh: () => Promise<void> }) {
  const run = useAction();
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = TRANSACTION_ID.test(reference.trim());
  if (!partner.destination) return <p>{partner.businessName} hasn't added their mobile money details yet. Ask them to add them on their partner page. The {money(partner.due)} stays due until then.</p>;
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault();
      if (!valid || busy) return;
      setBusy(true);
      const ok = await run(() => payPartner(partner.id, partner.due, reference), `${money(partner.due)} recorded. ${partner.name} has been told.`);
      setBusy(false);
      // If the figure moved on since this page loaded, close and show the new one.
      await (ok ? done() : reference && refresh());
    }}>
      <div>
        <p className="mb-2">Send <strong className="figure">{money(partner.due)}</strong>{partner.bonusDue > 0 && <> ({money(round2(partner.due - partner.bonusDue))} share and {money(partner.bonusDue)} bonus)</>} to:</p>
        <p className="rounded-[var(--radius-tile)] bg-ochre-wash p-3 font-bold text-ochre-deep">{partner.destination}</p>
      </div>
      <p className="text-[0.9375rem] text-ink-soft">Check the name the network shows before you confirm the transfer. Record it only after the money has gone. This can't be undone.</p>
      <Field label="Transaction ID" hint="From the MoMo confirmation message. The partner sees it too.">{(p) => <input {...p} className="field figure" autoComplete="off" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} />}</Field>
      <Button type="submit" busy={busy} disabled={!valid}>Record payment</Button>
    </form>
  );
}

/** The one-time bonus, with what it leaves Siesie. The database refuses a bonus bigger than Siesie's part. */
function useBonus(start: PartnerBonusTerms, commissionPct: number, share: string) {
  const [amount, setAmount] = useState(String(start.bonusAmount));
  const [after, setAfter] = useState(String(start.bonusAfter));
  const value = { bonusAmount: Number(amount), bonusAfter: Number(after) };
  const typed = amount.trim() !== "" && after.trim() !== "" && value.bonusAmount >= 0 && value.bonusAmount <= 500 && value.bonusAfter >= 1 && value.bonusAfter <= 100000;
  const left = round2(siesieKeeps(value.bonusAfter, commissionPct, Number(share)) - value.bonusAmount);
  const tooHigh = typed && value.bonusAmount > 0 && left < 0;
  const changed = value.bonusAmount !== start.bonusAmount || value.bonusAfter !== start.bonusAfter;
  const fields = (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 sm:items-end">
        <Field label="Bonus for each worker (GH₵)">{(p) => <input {...p} type="number" className="field figure" min="0" max="500" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
        <Field label="Once they finish jobs worth (GH₵)">{(p) => <input {...p} type="number" className="field figure" min="1" max="100000" step="any" value={after} onChange={(e) => setAfter(e.target.value)} />}</Field>
      </div>
      {!typed
        ? <p className="text-sm font-bold text-kiln-deep" role="alert">Enter a bonus up to GH₵ 500, and the worth of jobs to finish first.</p>
        : tooHigh
          ? <p className="text-sm font-bold text-kiln-deep" role="alert">This bonus is more than we keep from {money(value.bonusAfter)} of jobs ({money(round2(left + value.bonusAmount))}). Lower it, or ask for more finished jobs.</p>
          : <p className="text-sm text-ink-soft">{value.bonusAmount === 0
              ? "0 means no bonus."
              : <>Paid once for each worker, out of our {commissionPct}% commission. From {money(value.bonusAfter)} of jobs we take {money(commissionOn(value.bonusAfter, commissionPct).commission)} and keep {money(left)} after the share and the bonus, before Paystack's fees.</>}</p>}
    </div>
  );
  return { value, changed, ok: typed && !tooHigh, fields };
}

function Edit({ partner, commissionPct, done }: { partner: PartnerRow; commissionPct: number; done: () => Promise<void> }) {
  const run = useAction();
  const [share, setShare] = useState(String(partner.sharePct));
  const [status, setStatus] = useState(partner.status);
  const bonus = useBonus(partner, commissionPct, share);
  // Terms that aren't being changed never stop an admin from pausing a partner.
  const valid = share.trim() !== "" && Number(share) > 0 && Number(share) <= 50 && (bonus.ok || (!bonus.changed && Number(share) === partner.sharePct));
  return (
    <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); if (valid && await run(() => updatePartner(partner.id, { sharePct: Number(share), ...bonus.value, status }), `${partner.businessName} updated.`)) await done(); }}>
      <dl className="divide-y divide-grout">
        <DefinitionRow term="Partner since">{date(partner.joinedAt, true)}</DefinitionRow>
        <DefinitionRow term="Email"><span className="break-all">{partner.email}</span></DefinitionRow>
        <DefinitionRow term="Paid so far">{money(partner.paid)}</DefinitionRow>
        <DefinitionRow term="Mobile money">{partner.destination ?? "Not added yet"}</DefinitionRow>
      </dl>
      <Field label="Share of our commission (%)" hint="Applies to jobs paid from now on. Earlier earnings don't change.">{(p) => <input {...p} type="number" className="field figure" min="0.5" max="50" step="0.5" value={share} onChange={(e) => setShare(e.target.value)} />}</Field>
      {bonus.fields}
      <fieldset>
        <legend className="mb-2 text-sm font-bold">Status</legend>
        <div className="flex flex-wrap gap-2">
          <ChoiceChip type="radio" name="partner-status" checked={status === "active"} onChange={() => setStatus("active")}>Active</ChoiceChip>
          <ChoiceChip type="radio" name="partner-status" checked={status === "paused"} onChange={() => setStatus("paused")}>Paused</ChoiceChip>
        </div>
        <p className="mt-2 text-sm text-ink-soft">While paused, new sign-ups and new jobs don't count. What is already due stays due.</p>
      </fieldset>
      <Button type="submit" disabled={!valid}>Save changes</Button>
    </form>
  );
}

function Settings({ data, reload }: { data: PartnerOverview; reload: () => Promise<void> }) {
  const run = useAction();
  const [share, setShare] = useState(String(data.sharePct));
  const [open, setOpen] = useState(data.open);
  const bonus = useBonus(data, data.commissionPct, share);
  const newTerms = bonus.changed || Number(share) !== data.sharePct;
  const valid = share.trim() !== "" && Number(share) > 0 && Number(share) <= 50 && (bonus.ok || !newTerms);
  const dirty = newTerms || open !== data.open;
  return (
    <section className="mt-9" aria-labelledby="pm-settings">
      <h2 id="pm-settings" className="display-narrow mb-3 text-xl">Programme settings</h2>
      <Tile className="max-w-2xl p-5 sm:p-6">
        <form className="grid gap-5" onSubmit={async (e) => { e.preventDefault(); if (valid && await run(() => savePartnerSettings({ sharePct: Number(share), ...bonus.value, open }), "Programme settings saved.")) await reload(); }}>
          <Field label="Starting share of our commission (%)" hint="The share and the bonus are shown on the public page and given to each new partner. Partners you already have keep theirs.">{(p) => <input {...p} type="number" className="field figure sm:max-w-40" min="0.5" max="50" step="0.5" value={share} onChange={(e) => setShare(e.target.value)} />}</Field>
          {bonus.fields}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 font-bold"><input type="checkbox" className="size-5 accent-brand-fill" checked={open} onChange={(e) => setOpen(e.target.checked)} />Accept new applications</label>
          <Button type="submit" className="self-start justify-self-start" disabled={!valid || !dirty}>Save settings</Button>
        </form>
      </Tile>
    </section>
  );
}
