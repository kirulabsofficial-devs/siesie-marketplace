import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { RtcRole, RtcTokenBuilder } from "npm:agora-token@2.0.5";
import { listedOrigins, originAllowed } from "../_shared/origin.ts";
import { callCredentials } from "../_shared/agora.ts";

// Issues short-lived Agora RTC tokens to the two participants of an active call.
//
// AGORA_APP_ID and AGORA_APP_CERTIFICATE come from Edge Function secrets and nowhere else.
// The certificate signs tokens: anyone who has it can open any call, so it must never be
// written into this file, a VITE_ variable, the repository or browser code. If either
// secret is missing the function answers 503 rather than falling back to a built-in value.

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin") || "";
  const allowed = originAllowed(origin, listedOrigins(Deno.env.get("SITE_ORIGINS")));
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin",
    "Access-Control-Allow-Origin": allowed ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const reply = (status: number, error: string) => Response.json({ error }, { status, headers });
  if (!allowed) return reply(403, "Origin is not allowed.");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, "Use POST.");
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return reply(401, "Log in to call.");
  const appId = Deno.env.get("AGORA_APP_ID");
  const certificate = Deno.env.get("AGORA_APP_CERTIFICATE");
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
    const { data: grant, error } = await client.rpc("siesie_call", { action: "relay", input: { callId, device } });
    if (error || !grant?.allowed) return reply(403, "This call is unavailable.");
    return Response.json(callCredentials({ RtcTokenBuilder, RtcRole }, appId, certificate, callId, user.id), { headers });
  } catch (error) {
    console.error("call-ice failed:", error);
    return reply(503, "The call could not connect. Please try again.");
  }
});
