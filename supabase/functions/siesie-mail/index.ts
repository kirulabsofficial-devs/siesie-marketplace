import { sendAdminAlerts } from "../_shared/alerts.ts";
import { flushEmails } from "../_shared/mail/outbox.ts";
import { alertConfig, alertDeps, browserHeaders, mailConfig, mailDeps, sameSecret, service, userFrom } from "../_shared/edge.ts";

// Sends queued customer, pro, waitlist, and team invitation emails (Resend) and SMS (Arkesel),
// as well as any pending admin alert emails and SMS.
// Called by:
// 1. The pg_net kick whenever an email/notice is queued and every 5 minutes by pg_cron (supabase/mail.sql)
//    using the shared SIESIE_CRON_SECRET.
// 2. An authenticated Siesie admin in the browser.
Deno.serve(async (req: Request) => {
  const { allowed, headers } = browserHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return new Response("Not allowed.", { status: 405, headers });

  const secret = Deno.env.get("SIESIE_CRON_SECRET");
  const cronHeader = req.headers.get("x-siesie-cron");
  const isCron = Boolean(secret && sameSecret(cronHeader, secret));

  if (!isCron) {
    if (!allowed) return Response.json({ error: "Not allowed." }, { status: 403, headers });
    const user = await userFrom(req);
    if (!user) return Response.json({ error: "Log in to continue." }, { status: 401, headers });
    const { data: profile } = await service().from("siesie_profiles").select("role").eq("id", user.id).maybeSingle();
    if (profile?.role !== "admin") {
      return Response.json({ error: "Admin access required." }, { status: 403, headers });
    }
  }

  try {
    const mail = await flushEmails(mailDeps(), mailConfig());
    const alerts = await sendAdminAlerts(alertDeps(), alertConfig()).catch((err) => {
      console.error("Admin alerts failed:", err);
      return null;
    });
    return Response.json(alerts && alerts.admins > 0 ? { ...mail, alerts } : mail, { headers });
  } catch (error) {
    console.error(error);
    return Response.json({ error: "The email/SMS run failed. Queued items are retried on the next run." }, { status: 500, headers });
  }
});
