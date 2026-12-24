import { deleteQueuedFiles } from "../_shared/files.ts";
import { fileDeps, sameSecret } from "../_shared/edge.ts";

// Deletes ID photos after an admin has approved or sent back a worker's ID check.
// Called by the pg_net kick as soon as files are queued, and every 15 minutes by pg_cron
// (supabase/files.sql), with the shared SIESIE_CRON_SECRET. Nothing else can call it.
Deno.serve(async (req: Request) => {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (req.method !== "POST") return Response.json({ error: "Not allowed." }, { status: 405, headers });
  const secret = Deno.env.get("SIESIE_CRON_SECRET");
  if (!secret || !sameSecret(req.headers.get("x-siesie-cron"), secret)) {
    return Response.json({ error: "Not allowed." }, { status: 403, headers });
  }
  try {
    return Response.json(await deleteQueuedFiles(fileDeps()), { headers });
  } catch (error) {
    console.error(error);
    return Response.json({ error: "Deleting ID photos failed. They are tried again on the next run." }, { status: 500, headers });
  }
});
