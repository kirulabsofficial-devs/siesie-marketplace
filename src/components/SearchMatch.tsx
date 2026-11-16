import { ArrowsClockwiseIcon, XIcon } from "@phosphor-icons/react";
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
const singularWorker = (service: ServiceId) => SERVICES[service].worker.split(" / ").map(lower).join(" or ");

/**
 * What the search understood: the service it matched for the customer's words, why, and
 * the other services it could mean. Picking one narrows the results to it; the words stay.
 */
export function SearchMatch({ reading, chosen, count, onChoose, onClear, className }: {
  reading: QueryReading; chosen: ServiceId | null; count: number;
  onChoose: (service: ServiceId) => void; onClear: () => void; className?: string;
}) {
  if (!reading.text) return null;
  const weak = !reading.service && !reading.ambiguous && reading.candidates.length === 1 ? reading.candidates[0].service : null;
  const matched = chosen ?? reading.service ?? weak;
  const others = reading.candidates.map((c) => c.service).filter((s) => s !== matched);
  const quote = `“${reading.text}”`;
  const clear = <button type="button" className="search-match-clear" onClick={onClear} aria-label={`Clear the search ${quote}`}><XIcon size={16} aria-hidden /></button>;
  const chips = (list: ServiceId[], label: string) => list.length > 0 && (
    <div className="search-match-options" role="group" aria-label={label}>
      {list.map((s) => <button key={s} type="button" className="search-match-option" onClick={() => onChoose(s)}><ServiceIcon service={s} size={18} />{SERVICES[s].label}</button>)}
    </div>
  );

  if (matched) {
    return (
      <div className={cn("search-match", className)} role="status">
        <span className="search-match-icon" aria-hidden><ServiceIcon service={matched} size={36} fill /></span>
        <div className="search-match-text">
          <p className="search-match-title">{count} {count === 1 ? singularWorker(matched) : pluralWorker(matched)} for {quote}</p>
          <p className="search-match-why">
            {chosen ? `${SERVICES[matched].label}, as you chose` : weak ? `Closest service: ${SERVICES[matched].label}` : `Matched to ${SERVICES[matched].label}`}
            {!chosen && reading.matchedWords.length > 0 && <> from “{reading.matchedWords.join(" ")}”</>}
            {reading.corrected && !chosen && <> · spelling corrected</>}
            {reading.area && <> · near {reading.area}</>}
          </p>
          {others.length > 0 && <p className="search-match-alt"><ArrowsClockwiseIcon size={14} aria-hidden />Not the right trade?</p>}
          {chips(others, "Other services that fit")}
        </div>
        {clear}
      </div>
    );
  }
  if (reading.ambiguous) {
    return (
      <div className={cn("search-match", "is-choice", className)} role="status">
        <div className="search-match-text">
          <p className="search-match-title">{quote} could be a few things</p>
          <p className="search-match-why">Showing {count} {count === 1 ? "pro" : "pros"} across these trades. Choose one to narrow it down.</p>
          {chips(reading.candidates.map((c) => c.service), "Choose a service")}
        </div>
        {clear}
      </div>
    );
  }
  return (
    <div className={cn("search-match", "is-plain", className)} role="status">
      <div className="search-match-text">
        <p className="search-match-title">{count ? `${count} ${count === 1 ? "pro" : "pros"} matching ${quote}` : `No service matched ${quote}`}</p>
        <p className="search-match-why">{count ? "By name, neighbourhood or profile." : "Describe the problem, like “leaking pipe”, “sparking socket” or “overgrown grass”, or choose a service below."}</p>
      </div>
      {clear}
    </div>
  );
}
