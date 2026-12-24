import { requireSupabase } from "./supabase";
import type { Db, PayoutAccount, Photo } from "./types";
import { explainDbError } from "../../supabase/functions/_shared/errors";

export const emptyLiveDb = (): Db => ({ version: 3, customers: [], workers: [], admins: [], jobs: [], notices: [], settings: { commissionPct: 5, confirmWindowHours: 48 }, session: null, feedback: [], supportCases: [], savedPros: [], todos: [], reminders: [] });
/** Wording a person can act on. Raw PostgreSQL and network errors never reach the screen. */
function rpcMessage(error: { message: string; code?: string }, status: number) {
  if (status === 401) return "Your session has ended. Please log in again.";
  // Status 0: the request never got an answer (offline, or it timed out).
  if (!status) return "Cannot reach Siesie. Check your connection and try again.";
  return explainDbError(error).message;
}
export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error, status } = await requireSupabase().rpc(name, args);
  if (error && status === 401) window.dispatchEvent(new Event("siesie:session-expired"));
  if (error) throw new Error(rpcMessage(error, status));
  return data as T;
}
export async function checkLiveSignup(input: {
  email?: string;
  phone?: string;
  ghanaCardNumber?: string;
  payout?: PayoutAccount;
}): Promise<{ ok: boolean; field?: string; message?: string }> {
  return rpc<{ ok: boolean; field?: string; message?: string }>("siesie_check_signup", { input });
}
// Storage paths are kept in the database. Expiring signed URLs exist only in memory.
const signed = new Map<string, { url: string; expires: number }>();
const original = new Map<string, string>();
async function resolveImage(value: string): Promise<string> {
  if (!value.startsWith("storage://")) return value;
  const [, bucket, path] = value.match(/^storage:\/\/([^/]+)\/(.+)$/) || [];
  if (!bucket || !path) return "";
  if (bucket === "siesie-portfolio") {
    const url = requireSupabase().storage.from(bucket).getPublicUrl(path).data.publicUrl;
    original.set(url, value);
    return url;
  }
  const cached = signed.get(value);
  if (cached && cached.expires > Date.now()) return cached.url;
  try {
    const { data, error } = await requireSupabase().storage.from(bucket).createSignedUrl(path, 300);
    if (error || !data?.signedUrl) {
      console.warn("Unable to sign private image:", path, error?.message);
      return "";
    }
    signed.set(value, { url: data.signedUrl, expires: Date.now() + 240_000 });
    original.set(data.signedUrl, value);
    return data.signedUrl;
  } catch (err) {
    console.warn("Unable to sign private image:", path, err);
    return "";
  }
}
async function hydrate(value: unknown, field = ""): Promise<unknown> {
  // A profile photo that can't be signed shows initials instead; it must never block the whole snapshot.
  if (typeof value === "string" && field === "avatar") return resolveImage(value).then((url) => url || undefined).catch(() => undefined);
  if (typeof value === "string") return ["src", "frontPhoto", "selfie", "photo"].includes(field) ? resolveImage(value) : value;
  // The face-check frames are a list of storage paths, signed like any other photo.
  if (Array.isArray(value)) return Promise.all(value.map((item) => hydrate(item, field === "livenessFrames" ? "src" : "")));
  if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await hydrate(item, key)])));
  return value;
}
export function clearLiveImages() { signed.clear(); original.clear(); }
export async function liveSnapshot(): Promise<Db> {
  // Supabase validates the access token on the RPC. A temporary network error
  // must not destroy a valid local auth session.
  return await hydrate(await rpc<Db>("siesie_snapshot")) as Db;
}
export async function uploadImage(src: string | undefined, folder: string, publicPhoto = false): Promise<string | undefined> {
  if (!src) return undefined;
  if (original.has(src)) return original.get(src);
  if (src.startsWith("storage://")) return src;
  if (!src.startsWith("data:image/")) throw new Error("Choose a new JPG or PNG photo.");
  const client = requireSupabase();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new Error("Log in before uploading a photo.");
  const blob = await (await fetch(src)).blob();
  if (!["image/jpeg", "image/png", "image/webp"].includes(blob.type) || blob.size > 5 * 1024 * 1024) throw new Error("Choose a JPG, PNG or WebP image smaller than 5 MB.");
  const bucket = publicPhoto ? "siesie-portfolio" : "siesie-private";
  const path = `${user.id}/${folder}/${crypto.randomUUID()}.${blob.type.split("/")[1]}`;
  const { error: uploadError } = await client.storage.from(bucket).upload(path, blob, { contentType: blob.type, upsert: false });
  if (uploadError) throw new Error(uploadError.message);
  return `storage://${bucket}/${path}`;
}
/** The storage:// path behind a signed URL from the last snapshot, if it is one. */
export const storagePath = (src: string | undefined) => (src ? original.get(src) ?? (src.startsWith("storage://") ? src : undefined) : undefined);

/** Best effort: removes a file the person no longer uses. A failure leaves an orphan, never an error. */
export async function removeImage(path: string | undefined) {
  const [, bucket, name] = path?.match(/^storage:\/\/([^/]+)\/(.+)$/) || [];
  if (bucket && name) await requireSupabase().storage.from(bucket).remove([name]).catch(() => undefined);
}
export async function uploadPhotos(photos: Photo[], folder: string, publicPhoto = false): Promise<Photo[]> {
  return Promise.all(photos.map(async (photo) => ({ id: photo.id, caption: photo.caption, src: await uploadImage(photo.src, folder, publicPhoto) })));
}
export async function liveAction<T>(action: string, input: Record<string, unknown>): Promise<T> {
  const payload = { ...input };
  const jobId = String(payload.jobId || payload.id || "");
  for (const key of ["photos", "evidence"]) if (Array.isArray(payload[key])) payload[key] = await uploadPhotos(payload[key] as Photo[], `jobs/${jobId}`);
  if (action === "register_worker" || action === "resubmit_verification") {
    payload.frontPhoto = await uploadImage(payload.frontPhoto as string | undefined, "verification");
    payload.selfie = await uploadImage(payload.selfie as string | undefined, "verification");
  }
  if (action === "submit_credential" && typeof payload.photo === "string") {
    payload.photo = await uploadImage(payload.photo, "verification");
  }
  if (action === "portfolio") payload.photo = (await uploadPhotos([payload.photo as Photo], "portfolio", true))[0];
  return rpc<T>("siesie_action", { action, input: payload });
}
