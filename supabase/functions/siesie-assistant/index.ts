import Anthropic from "npm:@anthropic-ai/sdk@1.3.0";
import { AssistantError, handleRequest, type AnalysisRequest, type AssistantDeps } from "../_shared/assistant.ts";
import { allowedNow, browserHeaders, dbError, DbError, failure, readJson, service, userFrom } from "../_shared/edge.ts";

// Siesie Assistant: takes one request from a signed-in customer (an answer to the open
// question, a problem report, "check my payments" or a free-text message), decides the
// reply (supabase/functions/_shared/assistant.ts) and saves it through
// siesie_assistant_service. Claude Haiku reads written answers and free text when
// ANTHROPIC_API_KEY is set; without it, or if Claude is unavailable, keyword rules decide.
//
// ANTHROPIC_API_KEY lives in Edge Function secrets only: never in VITE_ variables, this
// file, the repository or the browser.

function assistantDeps(): AssistantDeps {
  const db = service();
  const rpc = async (action: string, input: Record<string, unknown>) => {
    const { data, error } = await db.rpc("siesie_assistant_service", { action, input });
    if (error) throw dbError(error);
    return data;
  };
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  // One short call per written answer: fail fast and let the rules answer rather than keep the customer waiting.
  const anthropic = key ? new Anthropic({ apiKey: key, timeout: 15_000, maxRetries: 1 }) : null;
  return {
    load: (customerId, feedbackId) => rpc("load", { customerId, feedbackId }),
    loadJob: (customerId, jobId) => rpc("load_job", { customerId, jobId }),
    inbox: (customerId) => rpc("inbox", { customerId }),
    apply: (input) => rpc("apply", input as unknown as Record<string, unknown>),
    report: (input) => rpc("report", input as unknown as Record<string, unknown>),
    say: (input) => rpc("say", input as unknown as Record<string, unknown>),
    // analysisRequest() and intentRequest() are typed against MessageCreateParamsNonStreaming (checked with SDK 1.3.0).
    ...(anthropic ? { claude: (request: AnalysisRequest) => anthropic.messages.create(request) } : {}),
    log: (message) => console.error(message),
  };
}

Deno.serve(async (req: Request) => {
  const { allowed, headers } = browserHeaders(req);
  const reply = (status: number, body: unknown) => Response.json(body, { status, headers });
  if (!allowed) return reply(403, { error: "Origin is not allowed." });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });
  try {
    const user = await userFrom(req);
    if (!user) return reply(401, { error: "Log in to continue." });
    // Up to 1,000 characters of text, which can be four bytes each.
    const body = await readJson(req, 6000);
    // Answers come from taps and short typing; this only stops a stuck button or a script.
    if (!(await allowedNow(`assistant:${user.id}`, 1))) return reply(429, { error: "One moment, then try again." });
    return reply(200, await handleRequest(assistantDeps(), user.id, body));
  } catch (error) {
    if (error instanceof AssistantError) return failure(new DbError(error.message, false), headers);
    return failure(error, headers);
  }
});
