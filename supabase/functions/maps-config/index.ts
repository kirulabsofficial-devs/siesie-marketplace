import { listedOrigins, originAllowed } from "../_shared/origin.ts";
import { findMapsKey } from "../_shared/maps.ts";

// Hands the site its Google Maps browser key.
//
// The key lives in Edge Function secrets (any name containing "MAP", for example
// GOOGLE_MAPS_API_KEY). The browser needs it to draw the map, so it is public by design;
// restrict it in Google Cloud to this site's addresses and to the Maps JavaScript API.
// Only origins in SITE_ORIGINS are answered, and only a secret that is clearly the Maps
// key can ever be returned (see _shared/maps.ts).
//
// No login is needed: visitors can open the map before they have an account.
Deno.serve((req: Request) => {
  const origin = req.headers.get("Origin") || "";
  const allowed = originAllowed(origin, listedOrigins(Deno.env.get("SITE_ORIGINS")));
  const headers = { "Content-Type": "application/json", "Vary": "Origin",
    "Access-Control-Allow-Origin": allowed ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
  const reply = (status: number, body: Record<string, unknown>, cache = "no-store") =>
    Response.json(body, { status, headers: { ...headers, "Cache-Control": cache } });
  if (!allowed) return reply(403, { error: "Origin is not allowed." });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "GET" && req.method !== "POST") return reply(405, { error: "Use GET or POST." });
  const key = findMapsKey(Deno.env.toObject());
  if (!key) return reply(503, { error: "Google Maps has not been configured." });
  // The browser keeps the answer for an hour, so a visit costs at most one request.
  return reply(200, { key }, "private, max-age=3600");
});
