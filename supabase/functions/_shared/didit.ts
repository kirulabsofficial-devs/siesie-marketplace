/*
 * Didit Automated KYC & Biometric Identity Verification integration.
 *
 * All requests go to https://verification.didit.me/v3/... authenticated with the
 * server-side `x-api-key` header. Neither webhooks nor browser redirects are trusted
 * on their own: before updating a worker's verification state, we always fetch the
 * authoritative decision directly from Didit (`GET /v3/session/{session_id}/decision/`).
 */

import type { Rpc } from "./payments.ts";

export const DIDIT_BASE_URL = "https://verification.didit.me";

export interface DiditConfig {
  apiKey: string;
  workflowId?: string;
  webhookSecret?: string;
}

/** Validates Didit's X-Signature HMAC-SHA256 webhook header in constant time when a webhook secret is configured. */
export async function diditSignatureValid(secret: string, rawBody: string, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  const clean = signature.trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(clean)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  const given = clean.toLowerCase();
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export interface DiditDeps {
  rpc: Rpc;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

export class DiditError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

interface DiditWorkflow {
  uuid?: string;
  workflow_id?: string;
  workflow_type?: string;
  is_default?: boolean;
  is_archived?: boolean;
}

interface DiditSessionResponse {
  session_id?: string;
  url?: string;
  status?: string;
  workflow_id?: string;
  message?: string;
  detail?: string;
}

interface DiditIdVerification {
  status?: string;
  document_type?: string;
  document_number?: string;
  full_name?: string;
  first_name?: string;
  last_name?: string;
}

interface DiditDecisionResponse {
  session_id?: string;
  status?: string;
  vendor_data?: string;
  id_verifications?: DiditIdVerification[] | null;
  decision_trace?: {
    status_warnings?: Array<{ message?: string; code?: string }>;
  } | null;
  message?: string;
  detail?: string;
}

/** Resolves the configured workflow ID or discovers the default KYC workflow from Didit. */
export async function resolveDiditWorkflowId(f: typeof fetch, config: DiditConfig): Promise<string> {
  if (config.workflowId && config.workflowId.trim()) return config.workflowId.trim();
  let res: Response;
  try {
    res = await f(`${DIDIT_BASE_URL}/v3/workflows/`, {
      method: "GET",
      headers: {
        "x-api-key": config.apiKey.trim(),
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DiditError("Didit could not be reached. Please try again in a moment.", 502);
  }
  const json = (await res.json().catch(() => null)) as { results?: DiditWorkflow[]; detail?: string; message?: string } | null;
  if (!res.ok || !Array.isArray(json?.results) || json.results.length === 0) {
    throw new DiditError(`Didit workflows unavailable (${res.status}).`, 502);
  }
  const active = json.results.filter((w) => !w.is_archived);
  const chosen =
    active.find((w) => w.is_default && w.workflow_type === "kyc") ??
    active.find((w) => w.workflow_type === "kyc") ??
    active[0] ??
    json.results[0];
  const id = chosen?.workflow_id || chosen?.uuid;
  if (!id) throw new DiditError("No active Didit KYC workflow found.", 502);
  return id;
}

/** Creates a hosted Didit KYC verification session for a professional and records it in the database. */
export async function createDiditSession(
  deps: DiditDeps,
  config: DiditConfig,
  input: { workerId: string; callbackUrl: string },
) {
  const f = deps.fetch ?? fetch;
  const workflowId = await resolveDiditWorkflowId(f, config);
  let res: Response;
  try {
    res = await f(`${DIDIT_BASE_URL}/v3/session/`, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey.trim(),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        workflow_id: workflowId,
        vendor_data: input.workerId,
        callback: input.callbackUrl,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DiditError("Didit could not be reached. Please try again in a moment.", 502);
  }
  const json = (await res.json().catch(() => null)) as DiditSessionResponse | null;
  if (!res.ok || !json?.session_id || !json?.url) {
    throw new DiditError(
      `Didit session could not start: ${json?.detail || json?.message || `HTTP ${res.status}`}`,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }
  await deps.rpc("record_session", {
    workerId: input.workerId,
    sessionId: json.session_id,
    sessionUrl: json.url,
    workflowId,
    status: json.status || "Not Started",
  });
  return {
    sessionId: json.session_id,
    url: json.url,
    status: json.status || "Not Started",
  };
}

/**
 * Queries Didit's authoritative `/v3/session/{session_id}/decision/` endpoint and updates
 * the worker's verification state in Postgres. If `expectedWorkerId` is provided (browser
 * check), ensures the session belongs to that worker.
 */
export async function verifyDiditSession(
  deps: DiditDeps,
  config: DiditConfig,
  input: { sessionId?: string; expectedWorkerId?: string },
) {
  const f = deps.fetch ?? fetch;
  let sessionId = input.sessionId?.trim() || "";

  if (!sessionId && input.expectedWorkerId) {
    const current = (await deps.rpc("get_session", { workerId: input.expectedWorkerId })) as {
      sessionId?: string | null;
      verification?: string;
      diditStatus?: string | null;
    } | null;
    if (!current?.sessionId) {
      return {
        verification: current?.verification ?? "not_submitted",
        diditStatus: current?.diditStatus ?? "Not Started",
        sessionId: null,
      };
    }
    sessionId = current.sessionId;
  }

  if (!/^[A-Za-z0-9-]{8,100}$/.test(sessionId)) {
    throw new DiditError("Invalid Didit verification session ID.", 400);
  }

  let res: Response;
  try {
    res = await f(`${DIDIT_BASE_URL}/v3/session/${encodeURIComponent(sessionId)}/decision/`, {
      method: "GET",
      headers: {
        "x-api-key": config.apiKey.trim(),
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DiditError("Didit could not be reached to confirm your verification.", 502);
  }

  const decision = (await res.json().catch(() => null)) as DiditDecisionResponse | null;
  if (!res.ok || !decision?.session_id) {
    throw new DiditError(
      `Could not retrieve Didit verification decision (${res.status}).`,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }

  const vendorWorkerId = decision.vendor_data?.trim() || undefined;
  if (input.expectedWorkerId && (!vendorWorkerId || vendorWorkerId !== input.expectedWorkerId)) {
    throw new DiditError("This verification session belongs to another account.", 403);
  }

  const idDoc = Array.isArray(decision.id_verifications) && decision.id_verifications.length > 0
    ? decision.id_verifications[0]
    : null;
  const fullName =
    idDoc?.full_name?.trim() ||
    [idDoc?.first_name?.trim(), idDoc?.last_name?.trim()].filter(Boolean).join(" ") ||
    undefined;
  const warningReason = decision.decision_trace?.status_warnings?.[0]?.message || undefined;

  const applied = (await deps.rpc("apply_decision", {
    workerId: input.expectedWorkerId || vendorWorkerId || null,
    sessionId: decision.session_id,
    diditStatus: decision.status || "In Progress",
    documentType: idDoc?.document_type || null,
    documentNumber: idDoc?.document_number || null,
    fullName: fullName || null,
    reason: warningReason || null,
  })) as {
    workerId: string;
    verification: string;
    diditStatus: string;
    sessionId: string;
  };

  return applied;
}
