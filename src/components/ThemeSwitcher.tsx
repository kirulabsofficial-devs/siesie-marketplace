import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from "@phosphor-icons/react";
import { setThemeMode, useThemeMode, type ThemeMode } from "../lib/theme";
import { cn } from "../lib/cn";

const OPTIONS: { id: ThemeMode; label: string; icon: typeof SunIcon }[] = [
  { id: "light", label: "Light", icon: SunIcon },
  { id: "dark", label: "Dark", icon: MoonIcon },
  { id: "system", label: "Match my device", icon: MonitorIcon },
];

/**
 * Light / dark / system switch. The button shows the mode in use; the menu offers all
 * three, so "follow my phone" is always one tap away.
 */
export function ThemeToggle({ className, tone = "surface" }: { className?: string; tone?: "surface" | "plain" }) {
  const { mode, resolved } = useThemeMode();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const Icon = resolved === "dark" ? MoonIcon : SunIcon;

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  return (
    <div className={cn("relative", className)} ref={wrap}>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Appearance: ${OPTIONS.find((o) => o.id === mode)!.label}`}
        title="Appearance"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "press grid size-11 place-items-center rounded-full text-ink-mid hover:bg-grout hover:text-ink",
          tone === "surface" && "border border-line-strong bg-tile",
        )}
      >
        <Icon className="size-[18px]" aria-hidden />
      </button>
      {open && (
        <div id={menuId} role="group" aria-label="Appearance" className="animate-drawer absolute right-0 top-[calc(100%+8px)] z-50 w-56 rounded-2xl border border-line bg-tile p-1.5 text-ink shadow-[var(--shadow-lift)]">
          {OPTIONS.map(({ id, label, icon: OptionIcon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => { setThemeMode(id); setOpen(false); trigger.current?.focus(); }}
              className={cn("press flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold", mode === id ? "bg-brand-wash text-brand" : "hover:bg-grout")}
            >
              <OptionIcon className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">{label}</span>
              {mode === id && <CheckIcon className="size-4" weight="bold" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
