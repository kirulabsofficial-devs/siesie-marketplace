import { useId, useRef, useState } from "react";
import { CameraPlusIcon, XIcon } from "@phosphor-icons/react";
import type { Photo, Worker } from "../data/types";
import { addPortfolioPhoto, removePortfolioPhoto } from "../data/store";
import { cn } from "../lib/cn";
import { plural, uid } from "../lib/format";
import { AVATAR_TYPES, MAX_PORTFOLIO_PHOTOS } from "../lib/validation";
import { toThumb } from "./PhotoPicker";
import { PhotoTile } from "./PhotoTile";
import { useToast } from "./Toast";
import { Button, Dialog, Tile } from "./ui";

/**
 * A worker's photos of past work, shown on their public profile. Each saves as soon as it's chosen.
 * They are re-drawn in the browser first (toThumb), which drops EXIF data such as where they were taken.
 * The file name is not kept: customers would read it as the photo's caption.
 */
export function PortfolioEditor({ worker, className }: { worker: Worker; className?: string }) {
  const toast = useToast();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState("");
  const [removing, setRemoving] = useState<Photo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const photos = worker.portfolio;
  const room = MAX_PORTFOLIO_PHOTOS - photos.length;

  async function add(list: FileList | null) {
    const chosen = [...(list ?? [])];
    if (input.current) input.current.value = "";
    if (!chosen.length) return;
    const files = chosen.filter((f) => (AVATAR_TYPES as readonly string[]).includes(f.type)).slice(0, room);
    if (!files.length) { setError("Choose a JPG, PNG or WebP photo."); return; }
    setError("");
    let saved = 0;
    let problem = files.length === chosen.length ? "" : chosen.length > room
      ? `You can show ${MAX_PORTFOLIO_PHOTOS} photos, so we added ${files.length} of the ${chosen.length} you chose.`
      : "Some of those files weren't JPG, PNG or WebP photos, so we left them out.";
    try {
      // The newest goes first, so saving in reverse keeps the order they were picked in.
      for (const file of files.reverse()) {
        setSaving(files.length > 1 ? `Saving ${saved + 1} of ${files.length}…` : "Saving…");
        const src = await toThumb(file).catch(() => { throw new Error("One of those photos couldn't be opened. Try another JPG or PNG."); });
        await addPortfolioPhoto(worker.id, { id: uid("ph"), caption: "", src });
        saved++;
      }
    } catch (e) {
      problem = e instanceof Error ? e.message : "Your photo couldn't be saved. Please try again.";
    } finally { setSaving(""); }
    setError(problem);
    if (saved) toast(saved === 1 ? "Photo added to your profile." : `${saved} photos added to your profile.`);
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setError("");
    try {
      await removePortfolioPhoto(worker.id, removing.id);
      toast("Photo removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your photo couldn't be removed. Please try again.");
    } finally { setBusy(false); setRemoving(null); }
  }

  return (
    <Tile flat aria-labelledby={`${id}-title`} className={cn("p-5 sm:p-7", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`${id}-title`} className="text-xl font-bold">Photos of your work</h2>
        <p className="shrink-0 text-sm text-ink-soft"><span className="figure font-bold text-ink">{photos.length}</span> of {MAX_PORTFOLIO_PHOTOS}</p>
      </div>
      <p id={`${id}-hint`} className="mt-1 text-sm text-ink-soft">Customers see them on your profile, and the first one in search. Show finished jobs you did yourself.</p>
      <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {photos.map((p, i) => (
          <li key={p.id} className="relative overflow-hidden rounded-[14px]">
            <PhotoTile photo={p} />
            <button type="button" disabled={!!saving} onClick={() => setRemoving(p)} aria-label={`Remove photo ${i + 1}${p.caption ? `: ${p.caption}` : ""}`} className="group absolute right-0 top-0 grid size-11 place-items-center rounded-bl-[14px] focus-visible:outline-3 focus-visible:outline-brand focus-visible:outline-offset-[-3px] disabled:opacity-50">
              <span className="grid size-7 place-items-center rounded-full bg-black/70 text-white transition-colors group-hover:bg-black"><XIcon size={16} weight="bold" aria-hidden /></span>
            </button>
          </li>
        ))}
        {room > 0 && (
          <li>
            <label aria-busy={!!saving || undefined} className="grid aspect-[4/3] cursor-pointer place-items-center rounded-[14px] border-2 border-dashed border-grout-deep bg-tile p-2 text-center text-sm font-bold text-ink-soft hover:border-ink-soft hover:text-ink has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-brand">
              <span className="flex flex-col items-center gap-1"><CameraPlusIcon size={26} aria-hidden /><span role="status">{saving || "Add photos"}</span></span>
              <input ref={input} type="file" accept={AVATAR_TYPES.join(",")} multiple className="sr-only" disabled={!!saving} aria-describedby={`${id}-hint`} onChange={(e) => void add(e.target.files)} />
            </label>
          </li>
        )}
      </ul>
      {room <= 0 && <p className="mt-3 text-sm text-ink-soft">{room === 0 ? `That's all ${MAX_PORTFOLIO_PHOTOS}. Remove one to add another.` : `The limit is now ${MAX_PORTFOLIO_PHOTOS}. Remove ${plural(1 - room, "photo")} to add a new one.`}</p>}
      {error && <p role="alert" className="mt-3 text-sm font-bold text-kiln-deep">{error}</p>}

      <Dialog open={!!removing} onClose={() => { if (!busy) setRemoving(null); }} title="Remove this photo?">
        {removing && <PhotoTile photo={removing} showCaption={false} className="rounded-[14px]" />}
        <p className="mt-3 text-ink-soft">Customers will no longer see it on your profile.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button type="button" variant="danger" busy={busy} disabled={busy} onClick={() => void remove()}>Remove photo</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setRemoving(null)}>Keep it</Button>
        </div>
      </Dialog>
    </Tile>
  );
}
