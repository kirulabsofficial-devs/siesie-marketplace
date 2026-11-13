/*
 * Which database errors are safe and useful to show a person. One rule, shared by the
 * browser client (src/data/supabaseStore.ts) and the Edge Functions. Plain TypeScript
 * with no imports, so both Vite and Deno can load it.
 *
 * Our SQL functions raise their own messages: `raise exception` gives SQLSTATE P0001, and
 * they use errcode 42501 for "you may not do this". Those are written for people. Every
 * other code is PostgreSQL itself talking (a value that would not cast, a constraint, a
 * timeout), which means nothing to a customer and can describe the schema, so it is replaced.
 */

export interface DbFault {
  message: string;
  code?: string | null;
}
export interface Explained {
  message: string;
  /** The person is not allowed to do this (HTTP 403). */
  forbidden: boolean;
  /** A fault on our side that the person cannot correct (HTTP 500); worth logging. */
  internal: boolean;
}

export function explainDbError(error: DbFault): Explained {
  const code = error.code || "";
  if (code === "P0001") return { message: error.message, forbidden: false, internal: false };
  if (code === "42501") {
    // PostgreSQL's own refusals name tables and functions; ours are ordinary sentences.
    const own = !/^permission denied for /i.test(error.message);
    return { message: own ? error.message : "You don’t have access to that.", forbidden: true, internal: false };
  }
  // 22xxx: a date, number or id could not be read. 23502/23514: a required or checked value was wrong.
  if (code.startsWith("22") || code === "23502" || code === "23514") {
    return { message: "Some of those details aren’t valid. Check them and try again.", forbidden: false, internal: false };
  }
  if (code === "23505") return { message: "That has already been recorded. Refresh to check before trying again.", forbidden: false, internal: false };
  return { message: "Something went wrong on our side. Please try again.", forbidden: false, internal: true };
}
