import { useId, useState } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CheckIcon } from "@phosphor-icons/react";
import { BRAND } from "../../config";
import { partnerProgramme, useRemote, type PartnerProgramme } from "../../data/partners";
import { SERVICE_PHOTOS } from "../../data/serviceData";
import { commissionOn, money, moneyShort, round2 } from "../../lib/format";
import { useTitle } from "../../lib/hooks";
import "../../styles/partner.css";

const whatsapp = `https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`;

/** "20%", "12.5%": no needless decimals. */
const percent = (n: number) => `${Number(n.toFixed(2))}%`;

/** Public page: what a Partner Manager does, how they earn and who can apply. The application itself is /partner/apply. */
export function BecomePartner() {
  useTitle("Become a Siesie Partner Manager");
  const { data, error } = useRemote(partnerProgramme);
  const share = data ? percent(data.sharePct) : "a share";
  const closed = !!data && !data.open;
  const bonus = data && data.bonusAmount > 0 ? { amount: moneyShort(data.bonusAmount), after: moneyShort(data.bonusAfter) } : null;
  return (
    <div className="pm-page">
      <section className="pm-wrap pm-hero" aria-labelledby="pm-title">
        <div className="self-center">
          <h1 id="pm-title">Become a Siesie Partner Manager</h1>
          <p className="pm-lede">Bring the skilled workers you know onto Siesie and help them sign up. You earn {share} of our commission every time one of them finishes a job{bonus && <>, plus {bonus.amount} once each worker has finished {bonus.after} of jobs</>}.</p>
          <div className="pm-actions">
            {!closed && <ApplyLink>Apply now</ApplyLink>}
            <Link to="/partner/hub" className="pm-link text-[15px]">Already a partner? Open your page</Link>
          </div>
          <p className="pm-quiet mt-5">Free to apply. Starting in Accra and Tema.</p>
        </div>
        {(data || !error) && <JobSplit programme={data} />}
      </section>

      <section className="pm-wrap pm-do" aria-labelledby="pm-do-title">
        <div className="pm-do-photo">
          <img src={SERVICE_PHOTOS["svc-maintenance"]} alt="An electrician in a hard hat wiring a meter" loading="lazy" decoding="async" />
        </div>
        <div>
          <h2 id="pm-do-title">What you do</h2>
          <ol className="pm-steps">
            <li><span aria-hidden>1</span><h3>Find good workers near you</h3><p>Plumbers, cleaners, electricians, tilers, painters: people you would send to your own family's house.</p></li>
            <li><span aria-hidden>2</span><h3>Sign them up on their own phones</h3><p>They open your partner link, and you help them add their services, prices and photos. The account and the password are theirs.</p></li>
            <li><span aria-hidden>3</span><h3>Stand by them</h3><p>Show them how to answer a request, send a quote and get paid. When they are stuck, they know where your office is.</p></li>
          </ol>
          <p className="pm-aside">Siesie does the rest: we check every worker's ID, bring the customers, keep payments safe, pay the workers and settle any dispute. You never hold anyone's ID card or money.</p>
        </div>
      </section>

      <div className="pm-wrap pm-pair">
        <section aria-labelledby="pm-earn-title">
          <h2 id="pm-earn-title">How you earn</h2>
          <ul className="pm-list">
            <Item>You earn {data ? <>{share} of Siesie's commission</> : "a share of Siesie's commission"} on each job finished and paid out to a worker who joined with your link.</Item>
            <Item>It keeps going for as long as you are an active partner, not only on a worker's first job.</Item>
            {bonus && <Item>You also get a {bonus.amount} bonus for each worker you bring, once, when they have finished {bonus.after} of jobs.</Item>}
            <Item>{bonus ? "Your share and your bonuses come" : "Your share comes"} out of our commission. The worker's pay is the same with or without you.</Item>
            <Item>We add it up and send it to your mobile money every month. You can follow every cedi on your partner page.</Item>
          </ul>
        </section>
        <section aria-labelledby="pm-who-title">
          <h2 id="pm-who-title">Who can apply</h2>
          <ul className="pm-list">
            <Item>You own or run a business or shop. No business certificate? You can still apply, and we verify you on WhatsApp.</Item>
            <Item>You have an office or shop in the area you want to cover, where workers can come to you.</Item>
            <Item>You have a smartphone with internet.</Item>
            <Item>You know skilled workers, or know how to find them.</Item>
          </ul>
        </section>
      </div>

      <section className="pm-rule on-brand" aria-labelledby="pm-rule-title">
        <div className="pm-wrap">
          <h2 id="pm-rule-title">Never charge a worker to join.</h2>
          <p>Siesie is free for workers to join. A Partner Manager never asks a worker for money to register, to be verified or to get jobs. Partners who do lose their place.</p>
        </div>
      </section>

      {closed || (error && !data)
        ? <ApplicationsClosed reason={closed ? "closed" : "offline"} id="apply" />
        : (
          <section id="apply" className="pm-wrap pm-apply" aria-labelledby="pm-apply-title">
            <div>
              <h2 id="pm-apply-title">Ready to apply?</h2>
              <p className="pm-lede">Five short steps. If your business is registered, have your TIN or registration number with you. If it isn't, we verify you on WhatsApp.</p>
              <div className="pm-actions"><ApplyLink>Start your application</ApplyLink></div>
              <p className="pm-quiet mt-5">Questions first? <a href={whatsapp} target="_blank" rel="noopener noreferrer">Ask us on WhatsApp</a> or write to <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.</p>
            </div>
            <NextSteps />
          </section>
        )}
    </div>
  );
}

function ApplyLink({ children }: { children: React.ReactNode }) {
  return <Link to="/partner/apply" className="header-cta gap-2 !min-h-[52px] !px-6 !text-base">{children}<ArrowRightIcon size={18} aria-hidden /></Link>;
}

/** What happens after someone applies. */
export function NextSteps() {
  return (
    <ol className="pm-next">
      <li><span aria-hidden>1</span>We read your application, then verify you by phone or on WhatsApp.</li>
      <li><span aria-hidden>2</span>If you are approved, your partner link comes by email and text.</li>
      <li><span aria-hidden>3</span>You can start signing up workers the same day.</li>
    </ol>
  );
}

/** Said instead of offering an application that could not be sent. */
export function ApplicationsClosed({ reason, id }: { reason: "closed" | "offline"; id?: string }) {
  return (
    <section id={id} className="pm-wrap pm-done" role="status">
      <h2>{reason === "closed" ? "Applications are closed at the moment" : "We can't take applications right now"}</h2>
      <p>{reason === "closed" ? "We are working with the partners we have. Message us on WhatsApp and we'll tell you when applications open again." : "Please try again later, or message us on WhatsApp and we'll help you apply."}</p>
      <a href={whatsapp} target="_blank" rel="noopener noreferrer" className="pm-link">Message us on WhatsApp</a>
    </section>
  );
}

function Item({ children }: { children: React.ReactNode }) {
  return <li><CheckIcon size={18} weight="bold" aria-hidden /><span>{children}</span></li>;
}

/** One job, taken apart: the worker's pay, Siesie's commission, and the partner's share inside it. */
function JobSplit({ programme }: { programme: PartnerProgramme | null }) {
  const [price, setPrice] = useState(500);
  const id = useId();
  if (!programme) return <div className="pm-split skeleton min-h-[420px]" aria-hidden />;
  const { commissionPct, sharePct } = programme;
  const { commission, net } = commissionOn(price, commissionPct);
  const yours = round2(commission * sharePct / 100);
  return (
    <section className="pm-split" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="sr-only">How one job is shared</h2>
      <div className="pm-split-price">
        <label htmlFor={id}>A customer pays</label>
        <output htmlFor={id} className="figure">{money(price)}</output>
      </div>
      <input id={id} type="range" min={100} max={3000} step={50} value={price} onChange={(e) => setPrice(Number(e.target.value))} aria-valuetext={money(price)} />
      <div aria-hidden>
        <div className="pm-bar"><span className="is-worker" style={{ flexGrow: 100 - commissionPct }} /><span className="is-siesie" style={{ flexGrow: commissionPct }} /></div>
        {/* The commission, opened up to full width so the partner's part of it can be seen. */}
        <svg className="pm-opens" viewBox="0 0 100 34" preserveAspectRatio="none"><path d={`M${100 - commissionPct} 0H100V34H0Z`} fill="currentColor" /></svg>
        <div className="pm-bar"><span className="is-siesie" style={{ flexGrow: 100 - sharePct }} /><span className="is-partner" style={{ flexGrow: sharePct }} /></div>
      </div>
      <dl className="pm-legend mt-4">
        <div className="is-worker"><dt>The worker is paid</dt><dd className="figure">{money(net)}</dd></div>
        <div className="is-siesie"><dt>Siesie keeps</dt><dd className="figure">{money(round2(commission - yours))}</dd></div>
        <div className="is-partner"><dt>You earn</dt><dd className="figure">{money(yours)}</dd></div>
      </dl>
      <p className="pm-split-note">An example, at our {percent(commissionPct)} commission and your {percent(sharePct)} share of it. What you earn depends on the jobs your workers finish.</p>
    </section>
  );
}
