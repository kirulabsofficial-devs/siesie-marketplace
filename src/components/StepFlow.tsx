import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { cn } from "../lib/cn";
import { KenteBand } from "./Kente";
import { Button } from "./ui";
import "../styles/onboarding.css";

/*
 * One question per screen, for signing up as a worker (/join) and applying as a Partner Manager
 * (/partner/apply). The step is in the address, so the phone's own Back button goes back one question.
 */

/** Where the person is. `ready` says a step is answered; nobody can open one with earlier questions unanswered. */
export function useStepFlow<S extends string>(steps: readonly S[], ready: (step: S) => boolean) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const last = steps.length - 1;
  const unanswered = steps.findIndex((s) => !ready(s));
  const firstOpen = unanswered < 0 ? last : unanswered;
  const asked = steps.indexOf(params.get("step") as S);
  const index = asked < 0 ? firstOpen : Math.min(asked, firstOpen);
  const editing = params.get("edit") === "1" && index !== last;

  // Which way the next screen slides in.
  const [shown, setShown] = useState({ index, dir: 0 });
  if (shown.index !== index) setShown({ index, dir: index > shown.index ? 1 : -1 });

  function go(to: S, edit = false, replace = false) {
    const next = new URLSearchParams(params);
    next.set("step", to);
    if (edit) next.set("edit", "1"); else next.delete("edit");
    setParams(next, { replace, state: { inFlow: true } });
  }
  function back() {
    if ((state as { inFlow?: boolean } | null)?.inFlow) navigate(-1);
    else go(editing ? steps[last] : steps[index - 1], false, true);
  }
  // The address always names the question on screen. Without that, going back to an address with no step,
  // or with one that can't be opened yet, would land on the question the person just left.
  useEffect(() => {
    if (asked === index) return;
    const next = new URLSearchParams(params);
    next.set("step", steps[index]);
    next.delete("edit");
    setParams(next, { replace: true, state });
  });
  /** On to the next question, or back to the summary after changing one answer. */
  const advance = () => { if (editing) back(); else go(steps[index + 1]); };
  return { step: steps[index], index, count: steps.length, dir: shown.dir, editing, go, back, advance };
}

/** The frame around a question: progress, heading, the fields, and Back and Next. */
export function StepScreen({ flow, label, title, lead, errors, problem, sending, next, quietNext, final, aside, onSubmit, children }: {
  flow: Pick<ReturnType<typeof useStepFlow>, "step" | "index" | "count" | "dir" | "back">;
  /** What the progress bar measures, for screen readers. */
  label: string;
  title: string;
  lead: ReactNode;
  /** Changes whenever a check finds something: the first field with a problem is focused. */
  errors: object;
  problem: string;
  sending: boolean;
  /** The words on the main button. */
  next: string;
  /** Nothing has been filled in, so going on is a way to skip. */
  quietNext?: boolean;
  /** The summary: on a phone the aside is shown only here. */
  final: boolean;
  aside: ReactNode;
  onSubmit: (event: FormEvent) => void;
  children: ReactNode;
}) {
  const { step, index, count, dir, back } = flow;
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [errors]);
  return (
    <>
      <div className="ob-progress" role="progressbar" aria-label={label} aria-valuemin={1} aria-valuemax={count} aria-valuenow={index + 1} aria-valuetext={`Step ${index + 1} of ${count}`}>
        <span style={{ clipPath: `inset(0 ${100 - ((index + 1) / count) * 100}% 0 0)` }}><KenteBand className="ob-kente" /></span>
      </div>
      <div className={cn("ob", final && "is-review")}>
        <form ref={form} className="ob-form" onSubmit={onSubmit} noValidate aria-busy={sending || undefined}>
          <div key={step} className="ob-step" style={{ "--ob-dir": dir } as CSSProperties}>
            <p className="ob-count">Step {index + 1} of {count}</p>
            <h1 ref={heading} tabIndex={-1}>{title}</h1>
            <p className="ob-lead">{lead}</p>
            <div className="ob-body">{children}</div>
            {problem && <p className="ob-problem" role="alert">{problem}</p>}
          </div>
          <div className="ob-actions">
            {index > 0 && <Button type="button" variant="secondary" size="lg" disabled={sending} onClick={back}>Back</Button>}
            <Button type="submit" size="lg" variant={quietNext ? "secondary" : "primary"} busy={sending} className="ob-next">{next}</Button>
          </div>
        </form>
        {aside}
      </div>
    </>
  );
}

/** A few choices side by side, one of them always on. */
export function Switch<T extends string>({ label, name, value, options, onChange, showLabel }: { label: string; name: string; value: T; options: [T, string][]; onChange: (next: T) => void; showLabel?: boolean }) {
  return (
    <fieldset>
      <legend className={showLabel ? "mb-1.5 text-sm font-bold text-ink" : "sr-only"}>{label}</legend>
      <div className="ob-switch">
        {options.map(([id, text]) => <label key={id}><input type="radio" name={name} className="sr-only" checked={value === id} onChange={() => onChange(id)} /><span>{text}</span></label>)}
      </div>
    </fieldset>
  );
}

/** The summary before sending: each answer with its own Edit. */
export function Answers<S extends string>({ rows, edit }: { rows: [S, string, ReactNode][]; edit: (step: S) => void }) {
  return (
    <dl className="ob-review">
      {rows.map(([id, term, detail]) => (
        <div key={id}><dt>{term}</dt><dd>{detail}</dd><button type="button" onClick={() => edit(id)}>Edit<span className="sr-only"> {term.toLowerCase()}</span></button></div>
      ))}
    </dl>
  );
}
