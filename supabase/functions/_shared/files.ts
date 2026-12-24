/*
 * Deletes ID photos once an admin has decided (see supabase/migrations/202612240001_siesie_id_check.sql).
 *
 * The database queues the files when the decision is made. This takes them from the queue, deletes them
 * through the Storage API (SQL can't delete storage files) and tells the database which went. Deleting a
 * file that is already gone counts as done, so a file is never stuck. Whatever the queue says, only ID
 * check files in the private bucket (`<user id>/verification/<file>`) are deleted here.
 */

export interface QueuedFile {
  id: number;
  bucket: string;
  path: string;
}

export interface FileDeps {
  rpc: (action: "take" | "done" | "failed", input: Record<string, unknown>) => Promise<unknown>;
  remove: (bucket: string, paths: string[]) => Promise<{ error?: string }>;
  log?: (message: string) => void;
}

export const ID_FILES_BUCKET = "siesie-private";
const ID_FILE = /^[0-9a-fA-F-]{36}\/verification\/[^/]+$/;
const BATCH = 100;

export function isIdCheckFile(file: { bucket: string; path: string }) {
  return file.bucket === ID_FILES_BUCKET && ID_FILE.test(file.path);
}

export async function deleteQueuedFiles(deps: FileDeps, rounds = 5) {
  let deleted = 0;
  let failed = 0;
  for (let round = 0; round < rounds; round++) {
    const files = (await deps.rpc("take", { limit: BATCH })) as QueuedFile[] | null;
    if (!Array.isArray(files) || files.length === 0) break;
    const allowed = files.filter(isIdCheckFile);
    const failures = files.filter((f) => !isIdCheckFile(f)).map((f) => ({ id: f.id, error: "Not an ID check file, so it was left alone." }));
    if (allowed.length) {
      const { error } = await deps.remove(ID_FILES_BUCKET, allowed.map((f) => f.path));
      if (error) {
        deps.log?.(`Deleting ${allowed.length} ID files failed: ${error}`);
        failures.push(...allowed.map((f) => ({ id: f.id, error })));
      } else {
        await deps.rpc("done", { ids: allowed.map((f) => f.id) });
        deleted += allowed.length;
      }
    }
    if (failures.length) {
      await deps.rpc("failed", { items: failures });
      failed += failures.length;
    }
    if (files.length < BATCH) break;
  }
  return { deleted, failed };
}
