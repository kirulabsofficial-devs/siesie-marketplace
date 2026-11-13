import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/*
 * The production project's public connection details. Both values are shipped in every
 * browser bundle anyway; no secret belongs here.
 *
 * A production build (`vite build --mode live`) falls back to them, so a deployment never
 * breaks because a dashboard variable is missing. The development server never does:
 * `npm run dev:live` only starts once .env.local names the project to use, so local work
 * cannot reach real accounts by accident.
 */
const PRODUCTION = {
  url: "https://hecxnbeeaziwjpixvwtx.supabase.co",
  key: "sb_publishable_lj3U1n77bDbJasrEEEdx3A_celLe2L9",
};

export default defineConfig(({ mode, command, isPreview }) => {
  const define: Record<string, string> = {};
  if (mode === "live") {
    const env = loadEnv(mode, ".", "VITE_");
    const given = Boolean(env.VITE_SUPABASE_URL || env.VITE_SUPABASE_PUBLISHABLE_KEY);
    if (given && !(env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY)) {
      throw new Error("Set both VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, or neither.");
    }
    if (!given && command === "serve" && !isPreview) {
      throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local before running the live site locally (see .env.example). The development server never falls back to the production project.");
    }
    if (!given && command === "build") console.warn("\nNo VITE_SUPABASE_ variables set: building against the production Supabase project.\n");
    const url = env.VITE_SUPABASE_URL || PRODUCTION.url;
    const key = env.VITE_SUPABASE_PUBLISHABLE_KEY || PRODUCTION.key;
    if (!url.startsWith("https://") || !key) throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY before building the live site.");
    let publicKey = key.startsWith("sb_publishable_");
    if (key.split(".").length === 3) {
      try { publicKey = JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role === "anon"; } catch { publicKey = false; }
    }
    if (!publicKey) throw new Error("Use the public Supabase publishable/anon key, never a secret or service-role key in VITE_ variables.");
    // The app reads these two names; this is the only place their values are decided.
    define["import.meta.env.VITE_SUPABASE_URL"] = JSON.stringify(url);
    define["import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY"] = JSON.stringify(key);
  }
  return {
  plugins: [react(), tailwindcss()],
  define,
  server: { port: 5178 },
  preview: { port: 5178 },
  };
});
