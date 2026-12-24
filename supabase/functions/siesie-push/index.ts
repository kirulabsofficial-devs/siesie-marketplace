import { sendQueuedPushes } from "../_shared/push.ts";
import { ConfigError, pushDeps, sameSecret } from "../_shared/edge.ts";

// Sends push notifications: a call ringing, a missed call, a new booking request, or a test.
// Called by the pg_net kick as soon as one is queued, and every minute by pg_cron
// (supabase/push.sql), with the shared SIESIE_CRON_SECRET. Nothing else can call it.
Deno.serve(async (req: Request) => {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (req.method !== "POST") return Response.json({ error: "Not allowed." }, { status: 405, headers });
  const secret = Deno.env.get("SIESIE_CRON_SECRET");
  if (!secret || !sameSecret(req.headers.get("x-siesie-cron"), secret)) {
    return Response.json({ error: "Not allowed." }, { status: 403, headers });
  }
  try {
    return Response.json(await sendQueuedPushes(pushDeps()), { headers });
  } catch (error) {
    console.error(error);
    const message = error instanceof ConfigError ? error.message : "Sending notifications failed. New ones are sent on the next run.";
    return Response.json({ error: message }, { status: 500, headers });
  }
});
