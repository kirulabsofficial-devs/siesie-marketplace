/*
 * Persona identity verification (hosted flow).
 *
 * The server creates an inquiry with the secret `PERSONA_API_KEY` and sends the professional to
 * Persona's one-time link. Neither Persona's webhook nor the browser coming back is trusted on its
 * own: before a worker's verification state changes, the server fetches the inquiry from
 * `GET /api/v1/inquiries/{id}` and passes Persona's own status to the database.
 *
 * Only "approved" marks a professional verified. "completed" means the person finished the flow,
 * not that they passed: it waits for Persona's workflow (or a Siesie admin) to decide.
 *
 * With a sandbox key (`persona_sandbox_…`) Persona only simulates the check: nobody's ID is read,
 * and every inquiry returns the same sample document. Those pros are recorded as "Simulated ID",
 * without the sample's name or number. Anyone can make a simulated check pass, so a sandbox
 * "approved" is stored as "needs_review": a Siesie admin decides who is verified.
 */

import type { Rpc } from "./payments.ts";

export const PERSONA_BASE_URL = "https://api.withpersona.com/api/v1";
const INQUIRY_ID = /^inq_[A-Za-z0-9]{6,64}$/;
const PERSONA_LINK = /^https:\/\/([a-z0-9-]+\.)*withpersona\.com\//;

export interface PersonaConfig {
  apiKey: string;
  templateId: string;
  webhookSecret?: string;
}

export const SIMULATED_ID = "Simulated ID";

/** Persona's sandbox keys say so themselves, so no separate setting can disagree with the key. */
export function isSandbox(config: PersonaConfig) {
  return config.apiKey.trim().startsWith("persona_sandbox_");
}

export interface PersonaDeps {
  rpc: Rpc;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

export class PersonaError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export function isInquiryId(value: unknown): value is string {
  return typeof value === "string" && INQUIRY_ID.test(value.trim());
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks Persona's `Persona-Signature` header: one or more space-separated `t=<time>,v1=<hex>`
 * sets (two while a secret is being rotated). Each v1 is HMAC-SHA256 of `<t>.<raw body>`.
 */
export async function personaSignatureValid(secret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!header) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  for (const set of header.trim().split(/\s+/)) {
    const parts = Object.fromEntries(set.split(",").map((kv) => {
      const at = kv.indexOf("=");
      return at < 0 ? [kv, ""] : [kv.slice(0, at).trim(), kv.slice(at + 1).trim()];
    }));
    const t = parts.t;
    const given = (parts.v1 ?? "").toLowerCase();
    if (!t || !/^[0-9a-f]{64}$/.test(given)) continue;
    const expected = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${t}.${rawBody}`))));
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
    if (diff === 0) return true;
  }
  return false;
}

/** The inquiry id a Persona webhook event is about, if it is an inquiry event. */
export function inquiryIdFromWebhook(body: unknown): string | null {
  const attrs = (body as { data?: { attributes?: { name?: unknown; payload?: { data?: { id?: unknown; type?: unknown } } } } })?.data?.attributes;
  const name = typeof attrs?.name === "string" ? attrs.name : "";
  const id = attrs?.payload?.data?.id;
  if (!name.startsWith("inquiry.") || !isInquiryId(id)) return null;
  return id.trim();
}

function headers(config: PersonaConfig, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${config.apiKey.trim()}`,
    Accept: "application/json",
    "Key-Inflection": "kebab",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function personaMessage(json: unknown): string | undefined {
  const errors = (json as { errors?: Array<{ title?: string; details?: string }> } | null)?.errors;
  return errors?.[0]?.details || errors?.[0]?.title || undefined;
}

/** Creates a Persona inquiry for a professional, records it, and returns Persona's one-time link. */
export async function createPersonaInquiry(
  deps: PersonaDeps,
  config: PersonaConfig,
  input: { workerId: string; redirectUrl: string },
) {
  const f = deps.fetch ?? fetch;
  const templateId = config.templateId.trim();
  let res: Response;
  try {
    res = await f(`${PERSONA_BASE_URL}/inquiries`, {
      method: "POST",
      headers: headers(config, true),
      body: JSON.stringify({
        data: {
          attributes: {
            // Older Persona templates start "tmpl_"; inquiry templates start "itmpl_".
            [templateId.startsWith("tmpl_") ? "template-id" : "inquiry-template-id"]: templateId,
            "redirect-uri": input.redirectUrl,
          },
        },
        meta: {
          "auto-create-account-reference-id": input.workerId,
          "auto-create-one-time-link": true,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new PersonaError("Persona could not be reached. Please try again in a moment.", 502);
  }
  const json = (await res.json().catch(() => null)) as {
    data?: { id?: string; attributes?: { status?: string } };
    meta?: Record<string, unknown>;
  } | null;
  const inquiryId = json?.data?.id;
  const link = json?.meta?.["one-time-link"];
  if (!res.ok || !isInquiryId(inquiryId)) {
    throw new PersonaError(
      `Persona could not start the ID check: ${personaMessage(json) || `HTTP ${res.status}`}`,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }
  if (typeof link !== "string" || !PERSONA_LINK.test(link)) {
    throw new PersonaError("Persona didn't send a verification link. Please try again in a moment.", 502);
  }
  const status = json?.data?.attributes?.status || "created";
  await deps.rpc("record_inquiry", { workerId: input.workerId, inquiryId, status });
  return { inquiryId, url: link, status };
}

interface PersonaIncluded {
  type?: string;
  attributes?: Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  // Inquiry `fields` hold `{ type, value }` objects.
  const inner = (value as { value?: unknown } | null)?.value;
  return typeof inner === "string" && inner.trim() ? inner.trim() : undefined;
}

const ID_CLASSES: Record<string, string> = {
  id: "National ID card",
  pp: "Passport",
  dl: "Driver's licence",
  rp: "Residence permit",
  visa: "Visa",
};

/** The document details Persona read from the government ID, preferring a verification that passed. */
export function governmentId(inquiry: { attributes?: Record<string, unknown> }, included: PersonaIncluded[] = []) {
  const ids = included.filter((item) => /government-id/.test(item.type ?? ""));
  const best = ids.find((item) => item.attributes?.status === "passed") ?? ids[0];
  const a = best?.attributes ?? {};
  // Persona keeps field names as the template wrote them (`name_first`), whatever `Key-Inflection` says.
  const fields = (inquiry.attributes?.fields ?? {}) as Record<string, unknown>;
  const first = text(a["name-first"]) ?? text(fields.name_first);
  const last = text(a["name-last"]) ?? text(fields.name_last);
  const idClass = text(a["id-class"]) ?? text(fields.identification_class) ?? text(fields.selected_id_class);
  return {
    documentNumber: text(a["identification-number"]) ?? text(a["document-number"]) ?? text(fields.identification_number) ?? null,
    documentType: idClass ? ID_CLASSES[idClass.toLowerCase()] ?? "Government ID" : null,
    fullName: [first, last].filter(Boolean).join(" ") || null,
  };
}

/**
 * Fetches the inquiry from Persona and records Persona's status for the worker. With
 * `expectedWorkerId` (a signed-in professional), the database only accepts an inquiry that
 * Siesie created for that same account.
 */
export async function verifyPersonaInquiry(
  deps: PersonaDeps,
  config: PersonaConfig,
  input: { inquiryId?: string; expectedWorkerId?: string },
) {
  const f = deps.fetch ?? fetch;
  let inquiryId = input.inquiryId?.trim() || "";

  if (!inquiryId && input.expectedWorkerId) {
    const current = (await deps.rpc("get_inquiry", { workerId: input.expectedWorkerId })) as {
      inquiryId?: string | null;
      verification?: string;
      status?: string | null;
    } | null;
    if (!current?.inquiryId) {
      return { verification: current?.verification ?? "not_submitted", status: current?.status ?? null, inquiryId: null };
    }
    inquiryId = current.inquiryId;
  }

  if (!isInquiryId(inquiryId)) throw new PersonaError("Invalid Persona inquiry.", 400);

  let res: Response;
  try {
    res = await f(`${PERSONA_BASE_URL}/inquiries/${encodeURIComponent(inquiryId)}?include=verifications`, {
      method: "GET",
      headers: headers(config),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new PersonaError("Persona could not be reached to confirm your ID check.", 502);
  }
  const json = (await res.json().catch(() => null)) as {
    data?: { id?: string; attributes?: Record<string, unknown> };
    included?: PersonaIncluded[];
  } | null;
  if (!res.ok || json?.data?.id !== inquiryId) {
    throw new PersonaError(
      `Could not retrieve the Persona inquiry (${res.status}).`,
      res.status >= 400 && res.status < 500 ? 400 : 502,
    );
  }

  const attrs = json.data.attributes ?? {};
  const simulated = isSandbox(config);
  const decided = typeof attrs.status === "string" ? attrs.status.toLowerCase() : "pending";
  const status = simulated && decided === "approved" ? "needs_review" : decided;
  const doc = simulated
    ? { documentNumber: null, documentType: SIMULATED_ID, fullName: null }
    : governmentId(json.data, Array.isArray(json.included) ? json.included : []);

  return (await deps.rpc("apply_decision", {
    workerId: input.expectedWorkerId ?? null,
    inquiryId,
    status,
    documentType: doc.documentType,
    documentNumber: doc.documentNumber,
    fullName: doc.fullName,
  })) as { workerId: string | null; verification: string; status: string; inquiryId: string; ignored?: boolean };
}
