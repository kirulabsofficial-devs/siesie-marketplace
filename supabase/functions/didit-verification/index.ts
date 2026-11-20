import { createDiditSession, DiditError, verifyDiditSession } from "../_shared/didit.ts";
import { alertConfig, alertDeps, allowedNow, browserHeaders, diditConfig, diditDeps, failure, mailConfig, mailDeps, readJson, userFrom } from "../_shared/edge.ts";
import { sendAdminAlerts } from "../_shared/alerts.ts";
import { flushEmails } from "../_shared/mail/outbox.ts";

// Didit KYC Verification Edge Function:
// 1. Authenticated workers call `action: "create_session"` to start a hosted Didit KYC session,
//    or `action: "check_session"` on return from Didit to confirm the decision.
// 2. Didit webhooks can also POST directly here with `{ session_id }`. Every webhook or browser
//    check re-queries `GET https://verification.didit.me/v3/session/{session_id}/decision/`
//    using the server-side `DIDIT_API_KEY` before marking a worker verified.
// 3. When a worker transitions to `verified`, immediately flushes the worker confirmation
//    email/SMS and the admin alert email/SMS.
Deno.serve(async (req: Request) => {
  const { origin, allowed, headers } = browserHeaders(req);
  const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  try {
    const config = diditConfig();
    const deps = diditDeps();
    const user = await userFrom(req);
    const body = await readJson(req, 50_000);

    // Webhook call from Didit (no browser user session, or explicit webhook payload with session_id)
    if (!user && typeof body.session_id === "string") {
      const result = await verifyDiditSession(deps, config, { sessionId: body.session_id });
      if (result.verification === "verified" || result.verification === "rejected") {
        await Promise.allSettled([
          flushEmails(mailDeps(), mailConfig()),
          sendAdminAlerts(alertDeps(), alertConfig()),
        ]);
      }
      return Response.json({ ok: true, ...result }, { status: 200 });
    }

    if (!allowed) return reply(403, { error: "Origin is not allowed." });
    if (!user) return reply(401, { error: "Log in with your Google professional account to verify your identity." });

    const action = typeof body.action === "string" ? body.action : "check_session";

    if (action === "create_session") {
      if (!(await allowedNow(`didit-create:${user.id}`, 3))) {
        return reply(429, { error: "One moment, then try starting verification again." });
      }
      const rawCallback = typeof body.callbackUrl === "string" ? body.callbackUrl : "";
      const safeCallback =
        rawCallback.startsWith(origin + "/") ? rawCallback : `${origin || "https://siesie.app"}/work?didit=1`;
      const session = await createDiditSession(deps, config, {
        workerId: user.id,
        callbackUrl: safeCallback,
      });
      return reply(200, session);
    }

    if (action === "check_session") {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
      const result = await verifyDiditSession(deps, config, {
        sessionId,
        expectedWorkerId: user.id,
      });
      if (result.verification === "verified" || result.verification === "rejected") {
        await Promise.allSettled([
          flushEmails(mailDeps(), mailConfig()),
          sendAdminAlerts(alertDeps(), alertConfig()),
        ]);
      }
      return reply(200, result);
    }

    return reply(400, { error: "Unknown verification action." });
  } catch (error) {
    if (error instanceof DiditError) {
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    return failure(error, headers);
  }
});
