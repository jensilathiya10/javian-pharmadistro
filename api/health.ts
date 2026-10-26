import { handler } from "./_lib/server";

/**
 * GET /api/health — lightweight, read-only, no secrets in the response.
 * Reports whether server env vars are present and whether Supabase's public auth health endpoint answers.
 * NOTE: this is a health probe, not a keep-alive. See docs/free-tier.md before assuming it prevents project pausing.
 */
export default handler(async (_req, res) => {
  const configured = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SUPABASE_PUBLISHABLE_KEY);
  let supabaseReachable: boolean | null = null;
  if (process.env.SUPABASE_URL) {
    try {
      const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/health`, {
        headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY ?? "" }, signal: AbortSignal.timeout(4000),
      });
      supabaseReachable = r.ok;
    } catch { supabaseReachable = false; }
  }
  res.status(200).json({ ok: configured && supabaseReachable !== false, configured, supabaseReachable, time: new Date().toISOString() });
});
