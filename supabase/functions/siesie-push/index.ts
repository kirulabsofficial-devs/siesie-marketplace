import { sendQueuedPushes } from "../_shared/push.ts";
import { sendQueuedVoiceCalls } from "../_shared/voice.ts";
import { ConfigError, pushDeps, sameSecret, voiceDeps } from "../_shared/edge.ts";

// Sends push notifications (a call ringing, a missed call, a new booking request, a test) and makes the
// phone calls Arkesel places for workers (a missed call, a new request, a test).
// Called by the pg_net kick as soon as one is queued, and every minute by pg_cron
// (supabase/push.sql), with the shared SIESIE_CRON_SECRET. Nothing else can call it.
// Push and phone calls run side by side: one failing or not set up never holds up the other.
Deno.serve(async (req: Request) => {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (req.method !== "POST") return Response.json({ error: "Not allowed." }, { status: 405, headers });
  const secret = Deno.env.get("SIESIE_CRON_SECRET");
  if (!secret || !sameSecret(req.headers.get("x-siesie-cron"), secret)) {
    return Response.json({ error: "Not allowed." }, { status: 403, headers });
  }
  const run = <T>(work: () => Promise<T>) => Promise.resolve().then(work);
  const [push, voice] = await Promise.allSettled([
    run(() => sendQueuedPushes(pushDeps())),
    run(() => sendQueuedVoiceCalls(voiceDeps())),
  ]);
  const failure = (reason: unknown, fallback: string) => {
    console.error(reason);
    return { error: reason instanceof ConfigError ? reason.message : fallback };
  };
  const body = {
    ...(push.status === "fulfilled" ? push.value : failure(push.reason, "Sending notifications failed. New ones are sent on the next run.")),
    voice: voice.status === "fulfilled" ? voice.value : failure(voice.reason, "Making phone calls failed. Waiting calls are tried on the next run."),
  };
  const status = push.status === "rejected" && voice.status === "rejected" ? 500 : 200;
  return Response.json(body, { status, headers });
});
