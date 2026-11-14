import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CaretDownIcon, ChatCircleIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { BRAND } from "../config";
import { Brand } from "./Brand";
import { KenteBand } from "./Kente";
import { useToast } from "./Toast";
import { cn } from "../lib/cn";
import { LIVE_BACKEND } from "../data/runtime";

export interface FooterColumn {
  title: string;
  links: Array<{ label: string; to: string }>;
}

/**
 * Site footer.
 *
 * The public site ends on a slim kente seam, a closing line in the deep forest
 * panel, then the useful links. The work and admin areas pass `compact` and get a
 * single quiet row instead: operational screens shouldn't end on a brand moment.
 */
export function SiteFooter({
  columns,
  newsletter,
  className,
  tagline,
  compact,
}: {
  columns: FooterColumn[];
  /** Marketing sign-up. Only the public prototype shows it. */
  newsletter?: boolean;
  className?: string;
  tagline?: ReactNode;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <footer className={cn("app-footer", className)}>
        <p>© {new Date().getFullYear()} {BRAND.name} · Accra, Tema and Kumasi</p>
        <nav aria-label="Footer">
          <a href={`https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">WhatsApp support</a>
          <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </nav>
      </footer>
    );
  }

  return (
    <footer className={cn("site-footer mt-auto", className)}>
      <KenteBand className="footer-kente" />
      <div className="footer-close hero-brand on-brand">
        <div className="footer-inner">
          <p className="footer-close-title">Your home. Sorted.</p>
          {tagline && <p className="footer-close-copy">{tagline}</p>}
          <Link to="/search" className="footer-close-cta">Find a pro <ArrowRightIcon size={18} aria-hidden /></Link>
        </div>
      </div>

      <div className="footer-body">
        <div className="footer-inner footer-grid">
          <div className="footer-brand">
            <Brand />
            <p className="footer-description">
              {LIVE_BACKEND ? "Find Ghana Card–verified home professionals. Request quotes and keep your conversations in one place." : "Ghana's verified home services platform. Every payment is held until you confirm the work."}
            </p>
            {newsletter && !LIVE_BACKEND && <JournalSignup />}
            <div className="footer-contacts">
              <a href={`https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">
                <ChatCircleIcon className="size-4 shrink-0" aria-hidden />
                <span><strong>{BRAND.supportWhatsApp}</strong> <small>WhatsApp</small></span>
              </a>
              <a href={`mailto:${BRAND.supportEmail}`}>
                <EnvelopeSimpleIcon className="size-4 shrink-0" aria-hidden />
                <strong>{BRAND.supportEmail}</strong>
              </a>
            </div>
          </div>

          <div className="footer-links">
            {columns.map((col) => (
              <nav key={col.title} aria-label={col.title}>
                <FooterGroup title={col.title}>
                  <ul>
                    {col.links.map((l) => (
                      <li key={l.to + l.label}>
                        <Link to={l.to}>{l.label}</Link>
                      </li>
                    ))}
                  </ul>
                </FooterGroup>
              </nav>
            ))}
          </div>
        </div>

        <div className="footer-inner footer-copyright">
          <p>© {new Date().getFullYear()} {BRAND.name}. Made for homes in Accra, Tema and Kumasi.{!LIVE_BACKEND && " Payments protected by Paystack."}</p>
          <div>
            <Link to="/terms">Terms of Service</Link>
            <Link to="/privacy">Privacy Policy</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}

/** A link group: always open on wide screens, an accordion on phones so the footer stays short. */
function FooterGroup({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="footer-group">
      <h2 className="footer-group-title">{title}</h2>
      <button className="footer-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{title}<CaretDownIcon size={18} aria-hidden /></button>
      <div id={id} className={cn("footer-group-body", open && "is-open")}>{children}</div>
    </div>
  );
}

/** Prototype sign-up: confirms locally and sends nothing anywhere. */
function JournalSignup() {
  const toast = useToast();
  const [email, setEmail] = useState("");
  return (
    <form
      className="footer-signup"
      onSubmit={(e) => {
        e.preventDefault();
        if (!email.trim()) return;
        setEmail("");
        toast("Thanks. We'll let you know when new pros join your area.");
      }}
    >
      <label htmlFor="footer-email">New pros in your area</label>
      <div>
        <input id="footer-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="your@email.com" autoComplete="email" />
        <button type="submit" aria-label="Subscribe"><ArrowRightIcon className="size-4" aria-hidden /></button>
      </div>
    </form>
  );
}
