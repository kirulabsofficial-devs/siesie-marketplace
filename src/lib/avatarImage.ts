import { LIVE_BACKEND } from "../data/runtime";

/**
 * Centre-crops a photo to a square and scales it down to a small JPEG, so an avatar
 * is a few dozen KB: light enough for the prototype's browser storage and quick to
 * upload on a phone connection. Throws if the browser cannot decode the file.
 */
export async function squareAvatar(file: File, size = LIVE_BACKEND ? 512 : 320): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("unreadable"));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error("empty");
    const out = Math.min(size, side);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = out;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no canvas");
    g.imageSmoothingQuality = "high";
    // A white ground, so a transparent PNG doesn't turn black as a JPEG.
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, out, out);
    g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
