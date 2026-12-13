import { createPersonaInquiry, inquiryIdFromWebhook, isInquiryId, PersonaError, personaSignatureValid, verifyPersonaInquiry } from "../_shared/persona.ts";
import { alertConfig, alertDeps, allowedNow, browserHeaders, DbError, failure, mailConfig, mailDeps, personaConfig, personaDeps, userFrom } from "../_shared/edge.ts";
import { sendAdminAlerts } from "../_shared/alerts.ts";
import { flushEmails } from "../_shared/mail/outbox.ts";

// Persona identity verification:
// 1. A signed-in professional calls `action: "create_session"` to get a Persona one-time link,
//    or `action: "check_session"` on coming back, to confirm Persona's decision.
// 2. Persona's webhooks POST here too. Every webhook and browser check fetches the inquiry from
//    Persona with the server-side `PERSONA_API_KEY` before a worker's verification changes.
// 3. When a worker becomes verified or rejected, the worker's email/SMS and the admin alerts go
//    out straight away.
Deno.serve(async (req: Request) => {
  const { origin, allowed, headers } = browserHeaders(req);
  const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  const decided = async (verification: string) => {
    if (verification === "verified" || verification === "rejected") {
      await Promise.allSettled([flushEmails(mailDeps(), mailConfig()), sendAdminAlerts(alertDeps(), alertConfig())]);
    }
  };

  try {
    const config = personaConfig();
    const deps = personaDeps();
    const raw = await req.text();
    if (raw.length > 200_000) throw new DbError("Request is too large.", false);
    let body: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(raw || "{}");
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      throw new DbError("Send a JSON request.", false);
    }

    // Webhook from Persona: signed, no browser session.
    if (req.headers.has("Persona-Signature") || (body.data && !body.action)) {
      if (config.webhookSecret && !(await personaSignatureValid(config.webhookSecret, raw, req.headers.get("Persona-Signature")))) {
        return Response.json({ error: "Invalid webhook signature." }, { status: 401 });
      }
      const inquiryId = inquiryIdFromWebhook(body);
      if (!inquiryId) return Response.json({ ok: true, ignored: true }, { status: 200 });
      if (!(await allowedNow(`persona-webhook:${inquiryId}`, 10))) {
        return Response.json({ ok: true, throttled: true }, { status: 200 });
      }
      const result = await verifyPersonaInquiry(deps, config, { inquiryId });
      await decided(result.verification);
      return Response.json({ ok: true, verification: result.verification, status: result.status }, { status: 200 });
    }

    if (!allowed) return reply(403, { error: "Origin is not allowed." });
    const user = await userFrom(req);
    if (!user) return reply(401, { error: "Log in to your professional account to verify your identity." });

    const action = typeof body.action === "string" ? body.action : "check_session";

    if (action === "create_session") {
      if (!(await allowedNow(`persona-create:${user.id}`, 3))) {
        return reply(429, { error: "One moment, then try again." });
      }
      const rawRedirect = typeof body.callbackUrl === "string" ? body.callbackUrl : "";
      const redirectUrl = origin && rawRedirect.startsWith(origin + "/") ? rawRedirect : `${origin || "https://siesie.app"}/work?persona=1`;
      return reply(200, await createPersonaInquiry(deps, config, { workerId: user.id, redirectUrl }));
    }

    if (action === "check_session") {
      const inquiryId = isInquiryId(body.inquiryId) ? body.inquiryId : undefined;
      const result = await verifyPersonaInquiry(deps, config, { inquiryId, expectedWorkerId: user.id });
      await decided(result.verification);
      return reply(200, result);
    }

    return reply(400, { error: "Unknown verification action." });
  } catch (error) {
    if (error instanceof PersonaError) {
      // One line per failure, so Persona outages and integration changes show up in the function logs.
      console.error(`persona-verification: ${error.status} ${error.message}`);
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    return failure(error, headers);
  }
});
