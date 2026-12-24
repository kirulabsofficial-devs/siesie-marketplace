/*
 * Phone calls from Siesie (see supabase/migrations/202612240003_voice_calls.sql).
 *
 * When a worker misses a Siesie call or gets a new job request, the database queues a call. This takes the
 * queue and asks Arkesel to phone the worker and play the matching recording from public/voice/. An
 * ordinary phone call reaches a phone with no internet. Arkesel's API plays an uploaded recording (it has
 * no text-to-speech), so the message can't say who called.
 */
import { ghanaPhone } from "./alerts.ts";

export type VoiceKind = "missed_call" | "new_request" | "test";

/** The recordings, served by the live site. Replace a file in public/voice/ to change what is said. */
export const VOICE_RECORDINGS: Record<VoiceKind, string> = {
  missed_call: "/voice/missed-call.mp3",
  new_request: "/voice/new-request.mp3",
  test: "/voice/test-call.mp3",
};

export const ARKESEL_VOICE_URL = "https://sms.arkesel.com/api/v2/sms/voice/send";

export interface QueuedCall {
  id: number;
  kind: string;
  /** 233XXXXXXXXX, or null when the worker no longer has a Ghana number. */
  phone: string | null;
}

export interface VoiceResult {
  id: number;
  ok?: boolean;
  campaignId?: string;
  error?: string;
  /** Worth trying again on the next run (the database allows 3 tries in 15 minutes). */
  retry?: boolean;
}

export interface VoiceDeps {
  rpc: (action: "voice_take" | "voice_done", input: Record<string, unknown>) => Promise<unknown>;
  fetch: typeof fetch;
  /** Calls are off until ARKESEL_API_KEY is set. */
  arkeselKey?: string;
  /** The live site, where the recordings are. */
  site: string;
  log?: (message: string) => void;
}

export class VoiceError extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) {
    super(message);
    this.retry = retry;
  }
}

const MAX_RECORDING = 2_000_000;
const recordings = new Map<string, Promise<Blob>>();

/** A recording from the site, kept while this function instance runs. A failed fetch is tried again next time. */
export function loadRecording(f: typeof fetch, site: string, path: string): Promise<Blob> {
  const url = new URL(path, site).toString();
  let recording = recordings.get(url);
  if (!recording) {
    recording = (async () => {
      let res: Response;
      try {
        res = await f(url, { signal: AbortSignal.timeout(10_000) });
      } catch {
        throw new VoiceError(`The recording ${path} could not be fetched from the site.`, true);
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      // The site answers unknown paths with its home page, which must never be played down a phone.
      if (!res.ok || !type.startsWith("audio/")) {
        await res.body?.cancel().catch(() => {});
        throw new VoiceError(`The recording ${path} is missing from the site (${res.status}, ${type || "no type"}).`, true);
      }
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength < 1_000 || bytes.byteLength > MAX_RECORDING) {
        throw new VoiceError(`The recording ${path} is ${bytes.byteLength} bytes, which can't be right.`, true);
      }
      return new Blob([bytes], { type });
    })();
    recordings.set(url, recording);
    recording.catch(() => recordings.delete(url));
  }
  return recording;
}

/** Asks Arkesel to phone one number and play the recording once. Returns Arkesel's campaign id. */
export async function callViaArkesel(f: typeof fetch, key: string, to: string, recording: Blob, fileName: string): Promise<string> {
  const form = new FormData();
  form.append("recipients[]", to);
  form.append("voice_file", recording, fileName);
  // Arkesel rings again after no answer unless told not to. One ring is enough: a text goes out too.
  form.append("retry", "false");
  let res: Response;
  try {
    res = await f(ARKESEL_VOICE_URL, {
      method: "POST",
      headers: { "api-key": key.trim(), Accept: "application/json" },
      body: form,
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    throw new VoiceError(`Arkesel could not be reached (${detail}).`.slice(0, 300), true);
  }
  const json = (await res.json().catch(() => null)) as {
    status?: string;
    message?: string;
    campaign_id?: string;
    data?: { campaign_id?: string };
  } | null;
  if (!res.ok || json?.status !== "success") {
    // 401 key, 402 balance, 403 gateway off, 422 bad request: trying again a minute later changes nothing.
    throw new VoiceError(`Arkesel ${res.status}: ${json?.message ?? "no confirmation"}`.slice(0, 300), res.status === 429 || res.status >= 500);
  }
  return String(json?.data?.campaign_id ?? json?.campaign_id ?? "arkesel_ok").slice(0, 100);
}

/** Makes the queued calls, one after another, and reports each back. */
export async function sendQueuedVoiceCalls(deps: VoiceDeps) {
  const summary = { called: 0, failed: 0, retry: 0 };
  if (!deps.arkeselKey) return { ...summary, off: true };
  const items = (await deps.rpc("voice_take", { limit: 10 })) as QueuedCall[] | null;
  if (!Array.isArray(items) || items.length === 0) return summary;
  const results: VoiceResult[] = [];
  for (const item of items) {
    const path = VOICE_RECORDINGS[item.kind as VoiceKind];
    const to = ghanaPhone(item.phone);
    if (!path || !to) {
      results.push({ id: item.id, error: path ? "The worker has no Ghana phone number." : `No recording for ${item.kind}.` });
      summary.failed++;
      continue;
    }
    try {
      const recording = await loadRecording(deps.fetch, deps.site, path);
      const campaignId = await callViaArkesel(deps.fetch, deps.arkeselKey, to, recording, path.split("/").pop()!);
      results.push({ id: item.id, ok: true, campaignId });
      summary.called++;
    } catch (error) {
      const retry = error instanceof VoiceError ? error.retry : true;
      const message = error instanceof Error ? error.message : String(error);
      results.push({ id: item.id, error: message, retry });
      if (retry) summary.retry++;
      else summary.failed++;
      // Phone numbers stay out of the logs.
      deps.log?.(`Voice call ${item.id} (${item.kind}) ${retry ? "will be tried again" : "failed"}: ${message}`);
    }
  }
  await deps.rpc("voice_done", { items: results });
  return summary;
}
