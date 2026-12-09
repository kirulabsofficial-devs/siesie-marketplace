import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { ArrowLeftIcon, MagnifyingGlassIcon, SealCheckIcon, XIcon } from "@phosphor-icons/react";
import { SERVICES } from "../config";
import type { ServiceId, Worker } from "../data/types";
import { useDb, workerStats } from "../data/store";
import { isWorkerAvailableNow } from "../lib/geo";
import { logSearch } from "../data/searchLog";
import { compareRelevance, rankWorkers, readAsTyped, readQuery, SUGGESTED_PROBLEMS, trustScore, type RelevanceFacts } from "../lib/serviceSearch";
import { priceFrom } from "../lib/pricing";
import { cn } from "../lib/cn";
import { Avatar } from "./ui";
import { ServiceIcon } from "./ServiceRail";
import { proProfileHref } from "./ProCard";
import { pluralWorker } from "./SearchMatch";

type Option =
  | { kind: "service"; service: ServiceId; why: string }
  | { kind: "pro"; worker: Worker; service: ServiceId }
  | { kind: "problem"; text: string; service: ServiceId | null }
  | { kind: "search"; text: string };
interface Group { key: "problems" | "services" | "pros" | "search"; label: string; options: Option[] }

const NARROW = "(max-width: 640px)";
const subscribeNarrow = (fn: () => void) => { const m = window.matchMedia(NARROW); m.addEventListener("change", fn); return () => m.removeEventListener("change", fn); };
/** Phones get a full-screen sheet so the keyboard never covers the suggestions. */
const useNarrow = () => useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);

/** What to suggest for the words so far: the trade, the best verified pros for it, or problems to try. */
function useSuggestions(text: string, area: string | null) {
  const typed = text.trim();
  const reading = useMemo(() => readAsTyped(text), [text]);
  const ranked = useDb((d) => {
    if (!typed) return [];
    const day = new Date().getDay();
    return rankWorkers(d.workers.filter((w) => w.verification === "verified"), reading)
      .map((r) => {
        const stats = workerStats(d, r.worker.id);
        const facts: RelevanceFacts = {
          tier: r.tier, mentions: r.mentions, score: r.score,
          local: area && (r.worker.baseArea === area || r.worker.areas.includes(area)) ? 2 : 0,
          trust: trustScore(stats.rating, stats.reviews, stats.jobsDone),
          availability: isWorkerAvailableNow(r.worker) ? 2 : r.worker.availability.days.includes(day) ? 1 : 0,
          distanceKm: null,
        };
        return { ...r, facts };
      })
      .sort((a, b) => compareRelevance(a.facts, b.facts));
  });
  const groups: Group[] = [];
  if (!typed) {
    groups.push({ key: "problems", label: "Common problems", options: SUGGESTED_PROBLEMS.map((p) => ({ kind: "problem", text: p, service: readQuery(p).service })) });
    return { groups, reading, total: 0 };
  }
  const services = reading.service ? [reading.service] : reading.candidates.map((c) => c.service).slice(0, reading.ambiguous ? 3 : 1);
  const words = reading.matchedWords.join(" ");
  if (services.length) {
    const why = reading.service ? `Matches “${words}”${reading.corrected ? " · spelling corrected" : ""}` : reading.ambiguous ? `Could be this, for “${words}”` : "Closest match";
    groups.push({ key: "services", label: services.length > 1 ? "Services that fit" : "Service", options: services.map((service) => ({ kind: "service", service, why })) });
  }
  const pros = ranked.slice(0, 3);
  if (pros.length) groups.push({ key: "pros", label: "Verified pros", options: pros.map((r) => ({ kind: "pro", worker: r.worker as Worker, service: r.service ?? r.worker.services[0] })) });
  groups.push({ key: "search", label: "Search", options: [{ kind: "search", text: typed }] });
  return { groups, reading, total: ranked.length };
}

export interface SearchComboboxProps {
  /** The input's id, for the page's own label. */
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** A search on the words as typed. */
  onSearch: (text: string) => void;
  /** The customer chose a service for their words. */
  onService: (service: ServiceId, text: string) => void;
  /** The neighbourhood chosen on the page, which pros in it rank first. */
  area?: string | null;
  placeholder?: string;
  /** The search's name, read out for the sheet on phones. */
  label: string;
  /** Draws the page's own field (its form, icon and buttons) around the input. */
  field: (input: ReactNode) => ReactNode;
  className?: string;
}

/**
 * The search box with instant suggestions: as the words are typed, the trade they point to,
 * the best verified pros for it nearby, and a plain search. Empty, it offers common problems.
 * A combobox (arrow keys, Enter, Escape, screen-reader announcements); on phones it opens a
 * full-screen sheet. Everything is matched in the browser, so it answers as fast as you type.
 */
export function SearchCombobox({ id, value, onChange, onSearch, onService, area = null, placeholder, label, field, className }: SearchComboboxProps) {
  const navigate = useNavigate();
  const narrow = useNarrow();
  const listId = `${id}-suggestions`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sheetInputRef = useRef<HTMLInputElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  /** Focus is coming back from a choice: don't reopen. */
  const quiet = useRef(false);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [active, setActive] = useState(-1);
  const { groups, reading, total } = useSuggestions(value, area);
  const options = groups.flatMap((g) => g.options);
  const shown = sheet || open;

  useEffect(() => setActive(-1), [value]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { const t = e.target as Node; if (!wrapRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  useEffect(() => {
    if (!sheet) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => { root.style.overflow = before; };
  }, [sheet]);
  // The dropdown hangs from the page, not the field's container (the home hero clips what overflows it),
  // so it follows the field as the page scrolls or the sticky bar moves.
  useLayoutEffect(() => {
    if (!open || sheet) return;
    let frame = 0;
    const measure = () => {
      const r = wrapRef.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(Math.max(r.width, 340), window.innerWidth - 24);
      setPlace({ top: r.bottom + 6, left: Math.min(Math.max(12, r.left), window.innerWidth - width - 12), width, maxHeight: Math.max(240, window.innerHeight - r.bottom - 18) });
    };
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("resize", later);
    window.addEventListener("scroll", later, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", later); window.removeEventListener("scroll", later, true); };
  }, [open, sheet]);
  // Turned to landscape or resized while the sheet is open: carry on in the dropdown.
  useEffect(() => {
    if (!narrow && sheet) { setSheet(false); setOpen(true); quiet.current = true; inputRef.current?.focus(); }
  }, [narrow, sheet]);

  // Inside the tap that opened it, so phones bring the keyboard up for the sheet's field.
  const openSheet = () => { flushSync(() => setSheet(true)); sheetInputRef.current?.focus(); };
  const close = (refocus: boolean) => {
    setOpen(false); setSheet(false); setActive(-1);
    if (refocus) { quiet.current = true; inputRef.current?.focus({ preventScroll: true }); }
  };
  const pick = (option: Option) => {
    const text = value.trim();
    if (option.kind === "pro") {
      close(false);
      logSearch({ query: text, service: reading.service, area, results: total });
      navigate(proProfileHref(option.worker, option.service, reading.candidates.length ? text : ""));
      return;
    }
    close(true);
    if (option.kind === "problem") { onChange(option.text); onSearch(option.text); }
    else if (option.kind === "search") onSearch(option.text);
    else onService(option.service, text);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const inSheet = e.currentTarget === sheetInputRef.current;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown) { if (narrow) openSheet(); else setOpen(true); return; }
      const n = options.length;
      if (n) setActive((i) => (e.key === "ArrowDown" ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
    } else if (e.key === "Enter") {
      if (narrow && !inSheet) { e.preventDefault(); openSheet(); return; }
      if (shown && active >= 0 && options[active]) { e.preventDefault(); pick(options[active]); return; }
      // No suggestion chosen: the words themselves. In the sheet there's no page form to submit.
      if (inSheet) { e.preventDefault(); pick({ kind: "search", text: value.trim() }); return; }
      setOpen(false);
    } else if (e.key === "Escape" && shown) {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") setOpen(false);
  };
  const comboProps = {
    role: "combobox" as const, type: "text", inputMode: "search" as const, enterKeyHint: "search" as const, autoComplete: "off", spellCheck: false, maxLength: 120,
    value, placeholder, onKeyDown,
    "aria-autocomplete": "list" as const, "aria-expanded": shown, "aria-controls": shown ? listId : undefined,
    "aria-activedescendant": shown && active >= 0 ? `${listId}-${active}` : undefined,
  };

  const counts = { services: groups.find((g) => g.key === "services")?.options.length ?? 0, pros: groups.find((g) => g.key === "pros")?.options.length ?? 0 };
  const announcement = !shown ? "" : !value.trim()
    ? `${SUGGESTED_PROBLEMS.length} common problems to try.`
    : `${counts.services ? `${counts.services === 1 && reading.service ? SERVICES[reading.service].label : `${counts.services} services`} suggested, ` : "No service matched, "}${counts.pros} verified ${counts.pros === 1 ? "pro" : "pros"}. Use the arrow keys to choose.`;

  let index = 0;
  const list = (
    <div id={listId} role="listbox" aria-label={`Suggestions for ${label.toLowerCase()}`} className="sx-list">
      {groups.map((g) => (
        <div key={g.key} role="group" aria-labelledby={g.key === "search" ? undefined : `${listId}-${g.key}`} aria-label={g.key === "search" ? "Search" : undefined} className={cn("sx-group", `is-${g.key}`)}>
          {g.key !== "search" && <p id={`${listId}-${g.key}`} className="sx-group-label">{g.label}</p>}
          {g.options.map((o) => {
            const i = index++;
            return (
              <div key={o.kind === "pro" ? o.worker.id : o.kind === "service" ? o.service : `${o.kind}-${o.text}`} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                className={cn("sx-option", `is-${o.kind}`, i === active && "is-active")}
                onPointerDown={(e) => e.preventDefault()} onPointerMove={() => { if (i !== active) setActive(i); }} onClick={() => pick(o)}>
                <OptionBody option={o} />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );

  const input = (
    <input ref={inputRef} id={id} {...comboProps}
      // On phones this field only opens the sheet; typing happens there.
      readOnly={narrow} aria-haspopup={narrow ? "dialog" : "listbox"}
      onChange={(e) => { onChange(e.target.value); setOpen(true); }}
      onFocus={() => { if (quiet.current) { quiet.current = false; return; } if (!narrow) setOpen(true); }}
      onClick={() => { if (narrow) openSheet(); else setOpen(true); }} />
  );

  return (
    <div ref={wrapRef} className={cn("sx", className)} onBlur={(e) => { if (!wrapRef.current?.contains(e.relatedTarget as Node)) setOpen(false); }}>
      {field(input)}
      {open && !sheet && place && createPortal(<div ref={popRef} className="sx-pop" style={place}>{list}</div>, document.body)}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      {sheet && createPortal(
        <div className="sx-sheet" role="dialog" aria-modal="true" aria-label={label}>
          <div className="sx-sheet-bar">
            <button type="button" className="sx-sheet-back" onClick={() => close(true)} aria-label="Close search"><ArrowLeftIcon size={22} aria-hidden /></button>
            <div className="sx-sheet-field">
              <MagnifyingGlassIcon size={19} aria-hidden />
              <input ref={sheetInputRef} id={`${id}-sheet`} aria-label={label} {...comboProps} onChange={(e) => onChange(e.target.value)} />
              {value && <button type="button" className="sx-sheet-clear" aria-label="Clear search" onPointerDown={(e) => e.preventDefault()} onClick={() => { onChange(""); sheetInputRef.current?.focus(); }}><XIcon size={18} aria-hidden /></button>}
            </div>
          </div>
          <div className="sx-sheet-body">{list}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function OptionBody({ option: o }: { option: Option }) {
  if (o.kind === "service") {
    return (
      <>
        <span className="sx-icon" aria-hidden><ServiceIcon service={o.service} size={36} fill /></span>
        <span className="sx-text"><strong>{SERVICES[o.service].label}</strong><small>{o.why}</small></span>
        <span className="sx-meta is-link">All {pluralWorker(o.service)}</span>
      </>
    );
  }
  if (o.kind === "pro") {
    const w = o.worker;
    return (
      <>
        <Avatar name={w.name} id={w.id} src={w.avatar} size="sm" />
        <span className="sx-text">
          <strong>{w.name}<SealCheckIcon size={15} weight="fill" aria-hidden /><span className="sr-only">, Ghana Card verified</span></strong>
          <small>{SERVICES[o.service].label} · {w.baseArea}</small>
        </span>
        <span className="sx-meta"><small>From</small><span className="figure">{priceFrom(w)}</span></span>
      </>
    );
  }
  if (o.kind === "problem") {
    return (
      <>
        <span className="sx-icon" aria-hidden>{o.service ? <ServiceIcon service={o.service} size={28} fill /> : <MagnifyingGlassIcon size={18} />}</span>
        <span className="sx-text"><strong>{o.text}</strong>{o.service && <small>{SERVICES[o.service].label}</small>}</span>
      </>
    );
  }
  return (
    <>
      <span className="sx-glyph" aria-hidden><MagnifyingGlassIcon size={18} /></span>
      <span className="sx-text"><strong>Search for “{o.text}”</strong></span>
    </>
  );
}
