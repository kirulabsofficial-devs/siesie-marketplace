import { flushEmails } from "../_shared/mail/outbox.ts";
import { mailConfig, mailDeps, sameSecret } from "../_shared/edge.ts";

// Sends queued customer and pro emails through Resend. Called by the pg_net kick
// whenever an email is queued and every 5 minutes by pg_cron (supabase/mail.sql),
// both with the shared cron secret. Nothing else can call it.
Deno.serve(async (req: Request) => {
  const secret = Deno.env.get("SIESIE_CRON_SECRET");
  if (req.method !== "POST" || !secret || !sameSecret(req.headers.get("x-siesie-cron"), secret)) {
    return new Response("Not allowed.", { status: 403 });
  }
  try {
    return Response.json(await flushEmails(mailDeps(), mailConfig()));
  } catch (error) {
    console.error(error);
    return Response.json({ error: "The email run failed. Queued emails are retried on the next run." }, { status: 500 });
  }
});
