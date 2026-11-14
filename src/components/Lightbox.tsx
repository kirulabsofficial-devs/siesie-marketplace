import { useEffect, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, XIcon } from "@phosphor-icons/react";
import type { Photo } from "../data/types";
import { SERVICE_PHOTOS } from "../data/serviceData";
import { PhotoTile } from "./PhotoTile";

/**
 * Portfolio grid that opens into a full-screen viewer. The viewer is a native modal
 * <dialog>, so focus stays inside it and Escape closes it; arrow keys and swipes move
 * between photos.
 */
export function PortfolioGallery({ photos, owner }: { photos: Photo[]; owner: string }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!photos.length) return null;
  return (
    <>
      <ul className="portfolio-grid">
        {photos.map((p, i) => (
          <li key={p.id} className={i === 0 && photos.length > 2 ? "is-lead" : undefined}>
            <button type="button" onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1} of ${photos.length}${p.caption ? `: ${p.caption}` : ""}`}>
              <PhotoTile photo={p} className="size-full" />
            </button>
          </li>
        ))}
      </ul>
      {open !== null && <Lightbox photos={photos} index={open} owner={owner} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}

function Lightbox({ photos, index, owner, onIndex, onClose }: { photos: Photo[]; index: number; owner: string; onIndex: (i: number) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const touch = useRef<number | null>(null);
  const photo = photos[index];
  const src = photo.src || SERVICE_PHOTOS[photo.id];
  const go = (step: number) => onIndex((index + step + photos.length) % photos.length);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);

  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-label={`${owner}'s work, photo ${index + 1} of ${photos.length}`}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => { if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); }}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => { if (touch.current === null) return; const dx = e.changedTouches[0].clientX - touch.current; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); touch.current = null; }}
    >
      <div className="lightbox-bar">
        <span className="figure">{index + 1} / {photos.length}</span>
        <button type="button" onClick={onClose} aria-label="Close photos" autoFocus><XIcon size={22} aria-hidden /></button>
      </div>
      <figure key={photo.id} className="lightbox-figure animate-fade">
        {src ? <img src={src} alt={photo.caption || `Work by ${owner}`} /> : <PhotoTile photo={photo} showCaption={false} className="lightbox-fallback" />}
        {photo.caption && <figcaption>{photo.caption}</figcaption>}
      </figure>
      {photos.length > 1 && (
        <>
          <button type="button" className="lightbox-nav is-prev" onClick={() => go(-1)} aria-label="Previous photo"><CaretLeftIcon size={26} aria-hidden /></button>
          <button type="button" className="lightbox-nav is-next" onClick={() => go(1)} aria-label="Next photo"><CaretRightIcon size={26} aria-hidden /></button>
        </>
      )}
    </dialog>
  );
}
