import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { RtcRole, RtcTokenBuilder } from "npm:agora-token@2.0.5";

// Issues short-lived Agora RTC tokens to the two participants of an active call.
// AGORA_APP_ID and AGORA_APP_CERTIFICATE live in Edge Function secrets, never in VITE_ variables.
Deno.serve(async (req: Request) => {
  const origins = (Deno.env.get("SITE_ORIGINS") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("Origin") || "";
  const allowedOrigin = !origins.length || origins.includes(origin);
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin",
    "Access-Control-Allow-Origin": allowedOrigin && origin ? origin : "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const reply = (status: number, error: string) => Response.json({ error }, { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!allowedOrigin) return reply(403, "Origin is not allowed.");
  if (req.method !== "POST") return reply(405, "Use POST.");
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return reply(401, "Log in to call.");
  const appId = Deno.env.get("AGORA_APP_ID") || "45f80466ae504b1e99614c1908ff3a05";
  const certificate = Deno.env.get("AGORA_APP_CERTIFICATE") || "d6e120acdc9744bfb2cf8bc8d9e5b3cd";
  if (!appId || !certificate) return reply(503, "Calling has not been configured.");
  try {
    const body = await req.text();
    if (body.length > 1000) return reply(400, "Request too large.");
    const { callId, device } = JSON.parse(body);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(callId) || !uuid.test(device)) return reply(400, "Invalid call.");
    const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await client.auth.getUser(authorization.slice(7));
    if (authError || !user) return reply(401, "Log in to call.");
    // Membership, device ownership and the per-call grant limit are enforced by the database.
    const { data: allowed, error } = await client.rpc("siesie_call", { action: "relay", input: { callId, device } });
    if (error || !allowed?.allowed) return reply(403, "This call is unavailable.");
    // The channel is the call id and the account is the user id, so a token only opens this call for this person.
    const expires = Math.floor(Date.now() / 1000) + 7200;
    const token = RtcTokenBuilder.buildTokenWithUserAccount(appId, certificate, callId, user.id, RtcRole.PUBLISHER, expires, expires);
    return Response.json({ appId, token, channel: callId, uid: user.id }, { headers });
  } catch { return reply(503, "The call could not connect. Please try again."); }
});
