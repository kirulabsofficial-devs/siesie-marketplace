import { createDiditSession, DiditError, diditSignatureValid, verifyDiditSession } from "../_shared/didit.ts";
import { alertConfig, alertDeps, allowedNow, browserHeaders, DbError, diditConfig, diditDeps, failure, mailConfig, mailDeps, userFrom } from "../_shared/edge.ts";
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
    const raw = await req.text();
    if (raw.length > 50_000) throw new DbError("Request is too large.", false);
    let body: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(raw || "{}");
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      throw new DbError("Send a JSON request.", false);
    }

    // Webhook call from Didit (no browser user session, or explicit webhook payload with session_id)
    if (!user && typeof body.session_id === "string") {
      if (config.webhookSecret) {
        const sig = req.headers.get("x-signature") ?? req.headers.get("x-didit-signature");
        if (!(await diditSignatureValid(config.webhookSecret, raw, sig))) {
          return Response.json({ error: "Invalid webhook signature." }, { status: 401 });
        }
      }
      const cleanSessionId = body.session_id.trim();
      if (!/^[A-Za-z0-9-]{8,100}$/.test(cleanSessionId)) {
        return Response.json({ error: "Invalid verification session ID." }, { status: 400 });
      }
      if (!(await allowedNow(`didit-webhook:${cleanSessionId}`, 10))) {
        return Response.json({ ok: true, throttled: true }, { status: 200 });
      }
      const result = await verifyDiditSession(deps, config, { sessionId: cleanSessionId });
      if (result.verification === "verified" || result.verification === "rejected") {
        await Promise.allSettled([
          flushEmails(mailDeps(), mailConfig()),
          sendAdminAlerts(alertDeps(), alertConfig()),
        ]);
      }
      return Response.json({ ok: true, verification: result.verification, diditStatus: result.diditStatus }, { status: 200 });
    }

    if (!allowed) return reply(403, { error: "Origin is not allowed." });
    if (!user) return reply(401, { error: "Log in to your professional account to verify your identity." });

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
      // One line per failure, so Didit outages and integration changes show up in the function logs.
      console.error(`didit-verification: ${error.status} ${error.message}`);
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    return failure(error, headers);
  }
});
