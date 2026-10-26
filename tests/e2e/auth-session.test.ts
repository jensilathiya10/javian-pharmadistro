import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, beforeAll } from "vitest";

/**
 * Runs against the LOCAL stack (scripts/local-stack.mjs: emulated sign-in + the real PostgREST). Skipped when the stack is not running.
 * What this proves: how the API layer treats missing, expired, forged and tampered tokens. What it cannot prove: the behaviour of real Supabase Auth
 * (password hashing, refresh rotation, server-side logout), which the emulator does not implement. Those must be re-checked on a real project.
 */
const URL_ = "http://localhost:54321";
const secretFile = ".local-jwt-secret";
let up = false, anon = "", owner = "", billing = "", orgId = "";

const env = () => existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const sign = (payload: object, secret: string) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64(payload); return `${h}.${p}.${createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url")}`; };
const call = (path: string, token: string | null, body?: object, method = "POST") =>
  fetch(`${URL_}${path}`, { method, headers: { apikey: anon, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const login = async (email: string, password: string) => {
  const r = await call("/auth/v1/token?grant_type=password", null, { email, password });
  return { status: r.status, json: (await r.json()) as { access_token?: string; refresh_token?: string; user?: { id: string } } };
};

beforeAll(async () => {
  try { up = (await fetch(`${URL_}/rest/v1/`, { signal: AbortSignal.timeout(2000) })).status < 500; } catch { up = false; }
  anon = /VITE_SUPABASE_(?:PUBLISHABLE|ANON)_KEY=(\S+)/.exec(env())?.[1] ?? "";
  if (!up || !anon || !existsSync(secretFile)) { up = false; return; }
  owner = (await login("demo@javian.test", "Demo@12345")).json.access_token ?? "";
  billing = (await login("billing@javian.test", "Billing@12345")).json.access_token ?? "";
  const orgs = await (await call("/rest/v1/organizations?select=id", owner, undefined, "GET")).json();
  orgId = orgs[0]?.id ?? "";
  if (!owner || !billing || !orgId) up = false;
}, 30000);

const secret = () => readFileSync(secretFile, "utf8").trim();
const whoCan = async (token: string | null) => (await call("/rest/v1/rpc/my_permissions", token, { p_org: orgId })).status;

describe.runIf(true)("sign-in and session handling against the local stack", () => {
  const t = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!up) return ctx.skip(); await fn(); });

  t("a wrong password is refused with the same status as an unknown user, and no token is issued", async () => {
    const a = await login("demo@javian.test", "wrong-password"), b = await login("nobody@javian.test", "whatever-1");
    expect(a.status).toBeGreaterThanOrEqual(400); expect(b.status).toBe(a.status);
    expect(a.json.access_token).toBeUndefined();
  });
  t("a valid session reaches the data and keeps working across many calls (persistence)", async () => {
    for (let i = 0; i < 5; i++) expect(await whoCan(owner)).toBe(200);
  });
  t("a refresh token yields a new working session", async () => {
    const l = await login("demo@javian.test", "Demo@12345");
    const r = await call("/auth/v1/token?grant_type=refresh_token", null, { refresh_token: l.json.refresh_token });
    const j = (await r.json()) as { access_token?: string };
    expect(r.status).toBe(200);
    expect(await whoCan(j.access_token ?? "")).toBe(200);
  });
  t("no token, a garbage token, an expired token and a token signed with another secret are all refused", async () => {
    const now = Math.floor(Date.now() / 1000);
    const base = { sub: "00000000-0000-4000-8000-000000000001", role: "authenticated", aud: "authenticated" };
    expect(await whoCan(null)).toBeGreaterThanOrEqual(401);
    expect(await whoCan("not.a.jwt")).toBe(401);
    expect(await whoCan(sign({ ...base, iat: now - 7200, exp: now - 3600 }, secret()))).toBe(401);            // expired
    expect(await whoCan(sign({ ...base, iat: now, exp: now + 3600 }, "some-other-secret-value-0123456789"))).toBe(401);   // forged
  });
  t("editing the role claim inside a token breaks its signature", async () => {
    const [h, p, s] = owner.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    const tampered = `${h}.${b64({ ...claims, role: "service_role" })}.${s}`;
    expect(await whoCan(tampered)).toBe(401);
  });
  t("a valid token for a user who is not in the business gets no permissions and no data", async () => {
    const other = (await login("other@javian.test", "Other@12345")).json.access_token ?? "";
    const perms = await (await call("/rest/v1/rpc/my_permissions", other, { p_org: orgId })).json();
    expect(Array.isArray(perms) ? perms : []).toEqual([]);
    const inv = await (await call("/rest/v1/invoices?select=id", other, undefined, "GET")).json();
    expect(inv).toEqual([]);
  });
  t("role limits hold over HTTP: billing cannot read purchase costs or change permissions", async () => {
    const batches = await call("/rest/v1/batches?select=purchase_cost", billing, undefined, "GET");
    expect(batches.status).toBeGreaterThanOrEqual(400);
    const grant = await call("/rest/v1/rpc/set_user_permission", billing, { p_org: orgId, p_user: "00000000-0000-4000-8000-000000000001", p_permission: "cost.view", p_allowed: true });
    expect(grant.status).toBeGreaterThanOrEqual(400);
  });
  t("signed-out callers cannot run business functions", async () => {
    const r = await call("/rest/v1/rpc/refresh_notifications", null, { p_org: orgId });
    expect(r.status).toBeGreaterThanOrEqual(401);
  });
});
