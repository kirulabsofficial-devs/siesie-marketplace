import { XIcon } from "@phosphor-icons/react";
import { SERVICES } from "../config";
import type { ServiceId } from "../data/types";
import type { QueryReading } from "../lib/serviceSearch";
import { cn } from "../lib/cn";
import { ServiceIcon } from "./ServiceRail";

const lower = (w: string) => (/^[A-Z]{2}/.test(w) ? w : w[0].toLowerCase() + w.slice(1));
/** "Plumber" → "plumbers", "AC technician" → "AC technicians", "Photographer / Videographer" → "photographers and videographers". */
export function pluralWorker(service: ServiceId) {
  return SERVICES[service].worker.split(" / ").map((w) => `${lower(w)}s`).join(" and ");
}

/**
 * What the search understood, in one calm line: "Showing gardeners for “overgrown edges” in
 * East Legon", why, and the other trades it could mean as plain links. Choosing one narrows the
 * results to it; the words stay.
 */
export function SearchMatch({ reading, chosen, count, area, onChoose, onClear, className }: {
  reading: QueryReading; chosen: ServiceId | null; count: number; area?: string | null;
  onChoose: (service: ServiceId) => void; onClear: () => void; className?: string;
}) {
  if (!reading.text) return null;
  const weak = !reading.service && !reading.ambiguous && reading.candidates.length === 1 ? reading.candidates[0].service : null;
  const matched = chosen ?? reading.service ?? weak;
  const others = reading.candidates.map((c) => c.service).filter((s) => s !== matched);
  const place = area ?? reading.area;
  const where = place ? <> in {place}</> : null;
  const words = `“${reading.text}”`;
  const clear = <button type="button" className="search-match-clear" onClick={onClear} aria-label={`Clear the search “${reading.text}”`}><XIcon size={15} aria-hidden />Clear</button>;
  const links = (list: ServiceId[]) => list.map((s) => (
    <button key={s} type="button" className="search-match-link" onClick={() => onChoose(s)}><ServiceIcon service={s} size={18} />{SERVICES[s].label}</button>
  ));

  if (matched) {
    // Picked a trade other than the one the words point to (from the rail, the filters or "Not the right trade?").
    const overridden = !!chosen && chosen !== reading.service && chosen !== weak;
    const who = pluralWorker(matched);
    return (
      <div className={cn("search-match", className)} role="status">
        <span className="search-match-icon" aria-hidden><ServiceIcon service={matched} size={36} fill /></span>
        <div className="search-match-text">
          {/* With nothing to show, the line names the search and the panel below says what to do next. */}
          <p className="search-match-title">{count ? <>Showing {who}</> : who[0].toUpperCase() + who.slice(1)} for {words}{where}</p>
          <p className="search-match-why">
            <span>{overridden ? `${SERVICES[matched].label}, as you chose` : weak ? `Closest service: ${SERVICES[matched].label}` : SERVICES[matched].label}</span>
            {!overridden && reading.matchedWords.length > 0 && <><span className="dot" aria-hidden />{weak ? "from" : "matched from"} “{reading.matchedWords.join(" ")}”</>}
            {reading.corrected && !overridden && <><span className="dot" aria-hidden />spelling corrected</>}
          </p>
          {others.length > 0 && <div className="search-match-alt"><span>Not the right trade?</span>{links(others)}</div>}
        </div>
        {clear}
      </div>
    );
  }
  if (reading.ambiguous) {
    return (
      <div className={cn("search-match", className)} role="status">
        <div className="search-match-text">
          <p className="search-match-title">{words} could be a few trades{where}</p>
          <p className="search-match-why">Showing workers for each. Choose one to narrow it down.</p>
          <div className="search-match-alt">{links(reading.candidates.map((c) => c.service))}</div>
        </div>
        {clear}
      </div>
    );
  }
  return (
    <div className={cn("search-match", className)} role="status">
      <div className="search-match-text">
        <p className="search-match-title">{count ? <>Showing workers matching {words}{where}</> : <>No service matched {words}</>}</p>
        <p className="search-match-why">{count ? "By name, neighbourhood or profile." : "Describe the problem in your own words, like “leaking pipe”, “sparking socket” or “overgrown grass”."}</p>
      </div>
      {clear}
    </div>
  );
}
