import { useId, useRef, useState } from "react";
import { CameraIcon } from "@phosphor-icons/react";
import { Avatar, Button, Tile } from "./ui";
import { useToast } from "./Toast";
import { squareAvatar } from "../lib/avatarImage";
import { AVATAR_MAX_BYTES, AVATAR_TYPES } from "../lib/validation";

/**
 * A profile photo, for customers (Account) and professionals (Your profile). It saves as soon
 * as it's chosen; the details form beside it has its own Save.
 *
 * Only JPEG, PNG or WebP under 5 MB is accepted. The photo is then re-drawn as a small square
 * JPEG in the browser (squareAvatar), which also drops EXIF data such as where it was taken,
 * before anything is uploaded. The storage buckets enforce the same types and size.
 */
export function ProfilePhoto({ person, subtitle, note, save }: {
  person: { id: string; name: string; avatar?: string };
  subtitle: string;
  /** Who can see the photo, in a sentence. */
  note: string;
  /** Saves the new photo (a data URL), or removes it (null). */
  save: (avatar: string | null) => Promise<unknown>;
}) {
  const toast = useToast();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState("");
  const shown = preview ?? person.avatar;

  async function choose(file: File | undefined) {
    setError("");
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) { setError("Choose a JPG, PNG or WebP photo."); return; }
    if (file.size > AVATAR_MAX_BYTES) { setError(`That photo is ${(file.size / 1024 / 1024).toFixed(1)} MB. Choose one under 5 MB.`); return; }
    let next: string;
    try { next = await squareAvatar(file); }
    catch { setError("That photo couldn't be opened. Try another JPG or PNG."); return; }
    setPreview(next);
    setBusy("upload");
    try {
      await save(next);
      toast("Your photo is saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your photo couldn't be saved. Please try again.");
    } finally {
      setPreview(null);
      setBusy(null);
    }
  }

  async function remove() {
    setError("");
    setBusy("remove");
    try {
      await save(null);
      toast("Photo removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your photo couldn't be removed. Please try again.");
    } finally { setBusy(null); }
  }

  return (
    <Tile as="section" aria-labelledby={`${inputId}-title`} className="p-5 sm:p-6">
      <h2 id={`${inputId}-title`} className="sr-only">Profile photo</h2>
      <div className="flex items-center gap-4 sm:gap-5">
        <label htmlFor={inputId} className="account-avatar" aria-label={shown ? "Change your profile photo" : "Add a profile photo"}>
          <Avatar name={person.name} id={person.id} src={shown} size="2xl" className={busy ? "opacity-60" : undefined} />
          <span className="account-avatar-badge"><CameraIcon size={16} weight="bold" /></span>
          <input
            ref={input}
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            disabled={!!busy}
            aria-describedby={`${inputId}-hint${error ? ` ${inputId}-error` : ""}`}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </label>
        <div className="min-w-0">
          <p className="display-narrow truncate text-xl text-ink">{person.name}</p>
          <p className="mt-0.5 truncate text-sm text-ink-soft">{subtitle}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {/* type="button": inside a form these must never submit it. */}
            <Button type="button" size="sm" variant="secondary" busy={busy === "upload"} disabled={!!busy} onClick={() => input.current?.click()}>
              {busy === "upload" ? "Saving…" : shown ? "Change photo" : "Add photo"}
            </Button>
            {person.avatar && !preview && (
              <Button type="button" size="sm" variant="ghost" busy={busy === "remove"} disabled={!!busy} onClick={() => void remove()}>Remove</Button>
            )}
          </div>
        </div>
      </div>
      <p id={`${inputId}-hint`} className="mt-4 text-sm text-ink-soft">JPG, PNG or WebP, up to 5 MB. {note}</p>
      {error && <p id={`${inputId}-error`} role="alert" className="animate-rise mt-2 text-sm font-bold text-kiln-deep">{error}</p>}
    </Tile>
  );
}
