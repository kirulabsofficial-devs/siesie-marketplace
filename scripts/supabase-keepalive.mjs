// Prevents the free-tier Supabase project from pausing after 7 days of inactivity.
//
// Based on r/Supabase ("How to prevent a free project from pausing"):
//   - Supabase pauses free projects after 7 days without Postgres database activity.
//   - Pinging the project root URL, /auth/v1/health, or an Edge Function that does not query
//     Postgres will NOT reset the inactivity timer.
//   - The keep-alive must hit PostgREST (/rest/v1/rpc/... or /rest/v1/<table>) so Postgres
//     actually parses and executes SQL against its tables.
//
// Usage:
//   npm run supabase:keepalive                        # one-shot ping (for GitHub Actions / cron)
//   npm run supabase:keepalive -- --daemon            # continuous background loop (every 72h)
//   npm run supabase:keepalive -- --interval-hours=48 # continuous loop with custom interval
//   npm run supabase:keepalive -- --json              # machine-readable JSON output
//
// Environment variables (optional; defaults to Siesie's production project from vite.config.ts):
//   SUPABASE_URL / VITE_SUPABASE_URL
//   SUPABASE_KEY / SUPABASE_SERVICE_ROLE_KEY / VITE_SUPABASE_PUBLISHABLE_KEY
//   SUPABASE_KEEPALIVE_TABLE  (optional table name to SELECT 1 row from via /rest/v1/<table>?select=*&limit=1)

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Load .env if present so the script works standalone without --env-file
function loadDotEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadDotEnv();

const DEFAULT_SUPABASE_URL = 'https://hecxnbeeaziwjpixvwtx.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_lj3U1n77bDbJasrEEEdx3A_celLe2L9';

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  DEFAULT_SUPABASE_URL
).replace(/\/+$/, '');

const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  DEFAULT_SUPABASE_KEY;

const CUSTOM_TABLE = (process.env.SUPABASE_KEEPALIVE_TABLE || '').trim();

const args = process.argv.slice(2);
const isDaemon = args.includes('--daemon');
const isJson = args.includes('--json');
const intervalArg = args.find((a) => a.startsWith('--interval-hours='));
const intervalHours = intervalArg ? Math.max(1, Number(intervalArg.split('=')[1]) || 72) : 72;

function headers() {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    'User-Agent': 'siesie-supabase-keepalive/1.0',
  };
}

async function runStep(name, url, init) {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      ...init,
      headers: { ...headers(), ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
    const latencyMs = Math.round(performance.now() - started);
    const text = await response.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // keep raw text
    }
    return {
      name,
      ok: response.ok,
      status: response.status,
      latencyMs,
      data,
    };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    return {
      name,
      ok: false,
      status: 0,
      latencyMs,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function pingSupabase() {
  const timestamp = new Date().toISOString();
  const projectRef = SUPABASE_URL.match(/^https:\/\/([a-z0-9]+)\.supabase\.co/i)?.[1] ?? SUPABASE_URL;

  const steps = [];

  // 1. Query public.siesie_platform_config in Postgres via public.siesie_mode() RPC
  steps.push(
    await runStep('postgres_rpc_siesie_mode', `${SUPABASE_URL}/rest/v1/rpc/siesie_mode`, {
      method: 'POST',
      body: '{}',
    })
  );

  // 2. Query siesie_private.app_mode() & public.siesie_profiles in Postgres via public.siesie_snapshot() RPC
  steps.push(
    await runStep('postgres_rpc_siesie_snapshot', `${SUPABASE_URL}/rest/v1/rpc/siesie_snapshot`, {
      method: 'POST',
      body: '{}',
    })
  );

  // 3. Execute PL/pgSQL function public.siesie_log_search({}) in Postgres (no-op return false, zero data pollution)
  steps.push(
    await runStep('postgres_plpgsql_siesie_log_search', `${SUPABASE_URL}/rest/v1/rpc/siesie_log_search`, {
      method: 'POST',
      body: JSON.stringify({ input: {} }),
    })
  );

  // 4. Optional custom table SELECT if SUPABASE_KEEPALIVE_TABLE is configured
  if (CUSTOM_TABLE) {
    steps.push(
      await runStep(
        `postgres_table_${CUSTOM_TABLE}`,
        `${SUPABASE_URL}/rest/v1/${encodeURIComponent(CUSTOM_TABLE)}?select=*&limit=1`,
        { method: 'GET' }
      )
    );
  }

  // 5. Touch GoTrue Auth settings endpoint to keep Auth service warm alongside Postgres
  steps.push(
    await runStep('auth_settings_ping', `${SUPABASE_URL}/auth/v1/settings`, {
      method: 'GET',
    })
  );

  const postgresSteps = steps.filter((s) => s.name.startsWith('postgres_'));
  const postgresSuccessCount = postgresSteps.filter((s) => s.ok).length;
  const ok = postgresSuccessCount > 0;
  const appMode = steps.find((s) => s.name === 'postgres_rpc_siesie_mode' && s.ok)?.data ?? 'unknown';

  const summary = {
    ok,
    timestamp,
    projectRef,
    url: SUPABASE_URL,
    appMode,
    postgresQueriesSucceeded: `${postgresSuccessCount}/${postgresSteps.length}`,
    steps: steps.map((s) => ({
      name: s.name,
      ok: s.ok,
      status: s.status,
      latencyMs: s.latencyMs,
      ...(s.error ? { error: s.error } : {}),
    })),
  };

  if (isJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[${timestamp}] Supabase Keep-Alive — project: ${projectRef} (${SUPABASE_URL})`);
    for (const step of steps) {
      const badge = step.ok ? 'OK  ' : 'FAIL';
      const detail = step.error ? ` (${step.error})` : '';
      console.log(`  [${badge}] ${step.name.padEnd(36)} HTTP ${String(step.status).padEnd(4)} ${step.latencyMs}ms${detail}`);
    }
    console.log(`  Result: ${ok ? 'ACTIVE' : 'FAILED'} | App mode: ${JSON.stringify(appMode)} | Postgres checks: ${postgresSuccessCount}/${postgresSteps.length}`);
  }

  return summary;
}

async function main() {
  const first = await pingSupabase();
  if (!isDaemon) {
    if (!first.ok) process.exit(1);
    return;
  }

  const intervalMs = intervalHours * 60 * 60 * 1000;
  if (!isJson) {
    console.log(`Daemon mode active: next Postgres keep-alive ping in ${intervalHours} hours.`);
  }
  setInterval(() => {
    pingSupabase().catch((err) => {
      console.error('Keep-alive ping error:', err);
    });
  }, intervalMs);
}

main();
