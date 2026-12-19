import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CaretDownIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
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
        <p>© {new Date().getFullYear()} {BRAND.name}™ · Dekiru Company Limited (Kirulabs)</p>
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
          <Link to="/search" className="footer-close-cta">Find a worker <ArrowRightIcon size={18} aria-hidden /></Link>
        </div>
      </div>

      <div className="footer-body">
        <div className="footer-inner footer-grid">
          <div className="footer-brand">
            <Brand />
            <p className="footer-description">
              {LIVE_BACKEND ? "Find Ghana Card–verified workers. Request quotes and keep your conversations in one place." : "Ghana's verified home services platform. Every payment is held until you confirm the work."}
            </p>
            {newsletter && !LIVE_BACKEND && <JournalSignup />}
            <div className="footer-contacts">
              <div className="flex items-center gap-2.5">
                <a
                  href={`https://wa.me/${BRAND.supportWhatsApp.replace(/\D/g, "")}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="WhatsApp Siesie support"
                  title="WhatsApp Siesie support"
                  className="inline-flex size-10 items-center justify-center rounded-full border border-grout-deep bg-tile text-ink transition-colors hover:border-brand hover:text-brand"
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" className="size-5" aria-hidden="true">
                    <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2Zm5.82 14.26c-.24.68-1.41 1.3-1.97 1.38-.51.08-1.16.11-1.88-.12-.44-.14-1-.33-1.72-.64-3.03-1.31-5.01-4.36-5.16-4.56-.15-.2-1.23-1.64-1.23-3.13 0-1.49.78-2.22 1.06-2.53.28-.3.6-.38.8-.38.2 0 .4 0 .58.01.18.01.43-.07.67.51.25.6.84 2.06.91 2.21.08.15.13.33.03.53-.1.2-.15.33-.3.5-.15.18-.32.4-.45.53-.15.15-.31.31-.13.61.18.3.79 1.3 1.7 2.11 1.17 1.04 2.15 1.36 2.45 1.51.3.15.48.13.66-.08.18-.2.76-.88.96-1.19.2-.3.4-.25.68-.15.28.1 1.77.83 2.07.98.3.15.51.23.58.35.08.13.08.73-.17 1.41Z" />
                  </svg>
                </a>
                <a
                  href={BRAND.instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Follow ${BRAND.instagramHandle} on Instagram`}
                  title={`Follow ${BRAND.instagramHandle} on Instagram`}
                  className="inline-flex size-10 items-center justify-center rounded-full border border-grout-deep bg-tile text-ink transition-colors hover:border-brand hover:text-brand"
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" className="size-5" aria-hidden="true">
                    <path d="M12 2.16c3.2 0 3.58.01 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.05 1.17-.25 1.8-.41 2.23a3.72 3.72 0 0 1-.9 1.38c-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.27.06-1.65.07-4.85.07s-3.58-.01-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.72 3.72 0 0 1-1.38-.9 3.72 3.72 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23-.06-1.27-.07-1.65-.07-4.85s.01-3.58.07-4.85c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41 1.27-.06 1.65-.07 4.85-.07ZM12 0C8.74 0 8.33.01 7.05.07 5.78.13 4.9.33 4.14.63c-.79.31-1.46.72-2.13 1.39A5.88 5.88 0 0 0 .63 4.14C.33 4.9.13 5.78.07 7.05.01 8.33 0 8.74 0 12s.01 3.67.07 4.95c.06 1.27.26 2.15.56 2.91.31.79.72 1.46 1.39 2.13a5.88 5.88 0 0 0 2.12 1.38c.76.3 1.64.5 2.91.56 1.28.06 1.69.07 4.95.07s3.67-.01 4.95-.07c1.27-.06 2.15-.26 2.91-.56a5.88 5.88 0 0 0 2.13-1.38 5.88 5.88 0 0 0 1.38-2.13c.3-.76.5-1.64.56-2.91.06-1.28.07-1.69.07-4.95s-.01-3.67-.07-4.95c-.06-1.27-.26-2.15-.56-2.91a5.88 5.88 0 0 0-1.38-2.12A5.88 5.88 0 0 0 19.86.63C19.1.33 18.22.13 16.95.07 15.67.01 15.26 0 12 0Zm0 5.84A6.16 6.16 0 1 0 18.16 12 6.16 6.16 0 0 0 12 5.84Zm0 10.16A4 4 0 1 1 16 12a4 4 0 0 1-4 4Zm6.41-11.85a1.44 1.44 0 1 0 1.44 1.44 1.44 1.44 0 0 0-1.44-1.44Z" />
                  </svg>
                </a>
              </div>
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
          <p>© {new Date().getFullYear()} {BRAND.name}™ · Dekiru Company Limited (Kirulabs).{!LIVE_BACKEND && " Payments protected by Paystack."}</p>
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
        toast("Thanks. We'll let you know when new workers join your area.");
      }}
    >
      <label htmlFor="footer-email">New workers in your area</label>
      <div>
        <input id="footer-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="your@email.com" autoComplete="email" />
        <button type="submit" aria-label="Subscribe"><ArrowRightIcon className="size-4" aria-hidden /></button>
      </div>
    </form>
  );
}
