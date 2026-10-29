import type { ApiRequest as VercelRequest, ApiResponse as VercelResponse } from "./types";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// Server-only module (the leading underscore stops Vercel exposing it as a route). Never import from src/.
const envSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
});

export function loadEnv() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Names only — never echo values.
    const missing = parsed.error.issues.map((i) => i.path.join("."));
    throw new HttpError(500, `Server is not configured (missing/invalid: ${missing.join(", ")})`);
  }
  return parsed.data;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Client acting AS the caller: RLS applies exactly as it does in the browser. */
export function userClient(req: VercelRequest): { client: SupabaseClient; token: string } {
  const env = loadEnv();
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Missing bearer token");
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  return { client, token };
}

/** Privileged client. Use only after the caller's rights have been verified through userClient(). */
export function adminClient(): SupabaseClient {
  const env = loadEnv();
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Best-effort limiter. Serverless instances are ephemeral and not shared, so this only blunts bursts from one warm instance;
// it is NOT a security boundary. Use Vercel WAF / Supabase auth rate limits for hard limits.
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max = 20, windowMs = 60_000) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new HttpError(429, "Too many requests. Please wait a moment.");
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
}

export function handler(fn: (req: VercelRequest, res: VercelResponse) => Promise<unknown>) {
  return async (req: VercelRequest, res: VercelResponse) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
      console.error("api error", e instanceof Error ? e.message : "unknown"); // no stack/values in logs sent to clients
      return res.status(500).json({ error: "Unexpected server error" });
    }
  };
}
